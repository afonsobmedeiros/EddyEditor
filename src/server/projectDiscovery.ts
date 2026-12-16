import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  ActiveSolutionProject,
  ActiveSolutionView,
  DotnetProjectKind,
  MonorepoProjectItem,
  MonorepoProjectsResponse,
} from '../shared/types.js';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'bin',
  'obj',
  '.vs',
  '.idea',
  '.vscode',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  'packages',
  '.eddy',
  '.insights',
  'TestResults',
  '.next',
  '.nuxt',
  'coverage',
  '.gradle',
  'vendor',
]);

const SOLUTION_FOLDER_TYPE_GUID = '2150E333-8FDC-42A3-9474-1A3956D46DE8';

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function normKey(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getPinnedStorePath(): string {
  const homeDir = process.env.EDDY_HOME_DIR || path.join(os.homedir(), '.eddy');
  return path.join(homeDir, 'pinned-projects.json');
}

function readPinnedMap(): Record<string, string[]> {
  try {
    const file = getPinnedStorePath();
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((x): x is string => typeof x === 'string');
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePinnedMap(map: Record<string, string[]>): void {
  const file = getPinnedStorePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(map, null, 2) + '\n', 'utf8');
}

export function togglePinnedMonorepoProject(repoRoot: string, projectId: string): Set<string> {
  const map = readPinnedMap();
  const key = normKey(repoRoot);
  const current = new Set(map[key] || []);
  if (current.has(projectId)) current.delete(projectId);
  else current.add(projectId);
  map[key] = Array.from(current);
  writePinnedMap(map);
  return current;
}

export function findEnclosingGitRoot(startDir: string): string | null {
  if (!startDir) return null;
  let cur = path.resolve(startDir);
  while (true) {
    try {
      if (fs.existsSync(path.join(cur, '.git'))) {
        return cur;
      }
    } catch {
      // ignore unreadable ancestor
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function computeCommonAncestor(dirs: string[], lowerBoundDir?: string | null): string {
  const resolved = dirs.map((d) => path.resolve(d));
  if (resolved.length === 0) return lowerBoundDir ? path.resolve(lowerBoundDir) : process.cwd();
  if (resolved.length === 1) return resolved[0];

  const splitParts = resolved.map((d) => d.split(path.sep));
  const minLen = Math.min(...splitParts.map((p) => p.length));
  const common: string[] = [];

  for (let i = 0; i < minLen; i++) {
    const seg = splitParts[0][i];
    const segCmp = process.platform === 'win32' ? seg.toLowerCase() : seg;
    if (splitParts.every((parts) => (process.platform === 'win32' ? parts[i].toLowerCase() : parts[i]) === segCmp)) {
      common.push(seg);
    } else {
      break;
    }
  }

  let candidate = common.join(path.sep);
  if (process.platform === 'win32' && /^[A-Za-z]:$/.test(candidate)) {
    candidate += path.sep;
  }
  if (!candidate) {
    candidate = resolved[0];
  }

  // Never escape above enclosing git repo root if provided
  if (lowerBoundDir) {
    const bound = path.resolve(lowerBoundDir);
    const boundCmp = normKey(bound);
    const candCmp = normKey(candidate);
    if (candCmp !== boundCmp && !candCmp.startsWith(boundCmp + path.sep)) {
      return bound;
    }
  }

  return path.resolve(candidate);
}

interface RawSlnProject {
  name: string;
  absProjPath: string;
  absDirPath: string;
  exists: boolean;
}

function parseRawSolutionProjects(slnAbsPath: string): RawSlnProject[] {
  const slnDir = path.dirname(slnAbsPath);
  const ext = path.extname(slnAbsPath).toLowerCase();
  let content = '';
  try {
    content = fs.readFileSync(slnAbsPath, 'utf8');
  } catch {
    return [];
  }

  const projects: RawSlnProject[] = [];
  const seen = new Set<string>();

  if (ext === '.slnx') {
    const re = /<Project\b[^>]*\bPath\s*=\s*"([^"]+)"[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const relRaw = m[1].trim();
      if (!relRaw || /^https?:\/\//i.test(relRaw)) continue;
      const absProjPath = path.resolve(slnDir, relRaw.replace(/\\/g, path.sep));
      const key = normKey(absProjPath);
      if (seen.has(key)) continue;
      seen.add(key);
      const absDirPath = path.dirname(absProjPath);
      const name = path.basename(absProjPath, path.extname(absProjPath));
      projects.push({
        name,
        absProjPath,
        absDirPath,
        exists: fs.existsSync(absDirPath),
      });
    }
  } else {
    // Classic Visual Studio .sln format
    const re = /^Project\("\{([^}]+)\}"\)\s*=\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"\{([^}]+)\}"/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const typeGuid = m[1].trim().toUpperCase();
      const name = m[2].trim();
      const relRaw = m[3].trim();
      if (typeGuid === SOLUTION_FOLDER_TYPE_GUID) continue;
      if (!relRaw || /^https?:\/\//i.test(relRaw)) continue;
      // Ignore pure virtual items without a project file extension or directory
      const absProjPath = path.resolve(slnDir, relRaw.replace(/\\/g, path.sep));
      const key = normKey(absProjPath);
      if (seen.has(key)) continue;
      seen.add(key);
      let absDirPath = path.dirname(absProjPath);
      let exists = false;
      try {
        if (fs.existsSync(absProjPath) && fs.statSync(absProjPath).isDirectory()) {
          absDirPath = absProjPath;
          exists = true;
        } else {
          exists = fs.existsSync(absDirPath);
        }
      } catch {
        exists = false;
      }
      projects.push({
        name: name || path.basename(absProjPath, path.extname(absProjPath)),
        absProjPath,
        absDirPath,
        exists,
      });
    }
  }

  projects.sort((a, b) => a.name.localeCompare(b.name));
  return projects;
}

const PROJECT_KIND_LABELS: Record<DotnetProjectKind, string> = {
  webapi: 'Web API',
  web: 'Web App',
  winforms: 'Windows Forms',
  wpf: 'WPF',
  worker: 'Worker Service',
  console: 'Console App',
  test: 'Test Project',
  maui: 'MAUI / Mobile',
  classlib: 'Class Library',
  unknown: '.NET Project',
};

/**
 * Inspects a .csproj/.fsproj/.vbproj file (and light folder hints) to classify
 * the .NET project kind for Solution Explorer icons.
 */
function classifyDotnetProjectKind(absProjPath: string, absDirPath: string): {
  projectKind: DotnetProjectKind;
  projectKindLabel: string;
} {
  try {
    if (!fs.existsSync(absProjPath)) {
      return { projectKind: 'unknown', projectKindLabel: PROJECT_KIND_LABELS.unknown };
    }
    const xml = fs.readFileSync(absProjPath, 'utf8');
    const lower = xml.toLowerCase();

    // 1. Test projects
    if (
      /<istestproject>\s*true\s*<\/istestproject>/i.test(xml) ||
      /include="(microsoft\.net\.test\.sdk|xunit|nunit|mstest\.testframework)"/i.test(xml)
    ) {
      return { projectKind: 'test', projectKindLabel: PROJECT_KIND_LABELS.test };
    }

    // 2. Desktop / Mobile UI
    if (/<usemaui>\s*true\s*<\/usemaui>/i.test(xml)) {
      return { projectKind: 'maui', projectKindLabel: PROJECT_KIND_LABELS.maui };
    }
    if (/<usewindowsforms>\s*true\s*<\/usewindowsforms>/i.test(xml) || /system\.windows\.forms/i.test(xml)) {
      return { projectKind: 'winforms', projectKindLabel: PROJECT_KIND_LABELS.winforms };
    }
    if (/<usewpf>\s*true\s*<\/usewpf>/i.test(xml) || /presentationframework/i.test(xml)) {
      return { projectKind: 'wpf', projectKindLabel: PROJECT_KIND_LABELS.wpf };
    }

    // 3. Worker Service
    if (/sdk="microsoft\.net\.sdk\.worker"/i.test(xml)) {
      return { projectKind: 'worker', projectKindLabel: PROJECT_KIND_LABELS.worker };
    }

    // 4. Web / Web API (SDK-style or legacy System.Web / WebApplication)
    const isBlazor = /sdk="microsoft\.net\.sdk\.blazorwebassembly"/i.test(xml);
    const isRazorLib = /sdk="microsoft\.net\.sdk\.razor"/i.test(xml);
    const isWebSdk = /sdk="microsoft\.net\.sdk\.web"/i.test(xml);
    const isLegacyWeb =
      lower.includes('microsoft.webapplication.targets') ||
      lower.includes('<useiisexpress>true</useiisexpress>') ||
      lower.includes('system.web.mvc') ||
      lower.includes('system.web.http');

    if (isBlazor || isRazorLib) {
      return { projectKind: 'web', projectKindLabel: PROJECT_KIND_LABELS.web };
    }
    if (isWebSdk || isLegacyWeb) {
      const hasViewsOrPages =
        fs.existsSync(path.join(absDirPath, 'Views')) ||
        fs.existsSync(path.join(absDirPath, 'Pages')) ||
        fs.existsSync(path.join(absDirPath, 'Components')) ||
        fs.existsSync(path.join(absDirPath, 'wwwroot'));
      const looksLikeApi =
        /swashbuckle|microsoft\.aspnetcore\.openapi|nswag|system\.web\.http/i.test(xml) ||
        fs.existsSync(path.join(absDirPath, 'Controllers'));
      if (looksLikeApi && !hasViewsOrPages) {
        return { projectKind: 'webapi', projectKindLabel: PROJECT_KIND_LABELS.webapi };
      }
      return { projectKind: 'web', projectKindLabel: PROJECT_KIND_LABELS.web };
    }

    // 5. Console App vs Class Library
    const outputMatch = xml.match(/<OutputType>\s*([^<\s]+)\s*<\/OutputType>/i);
    const outputType = outputMatch ? outputMatch[1].toLowerCase() : '';
    if (outputType === 'exe') {
      return { projectKind: 'console', projectKindLabel: PROJECT_KIND_LABELS.console };
    }
    if (outputType === 'winexe') {
      return { projectKind: 'winforms', projectKindLabel: PROJECT_KIND_LABELS.winforms };
    }
    if (outputType === 'library' || /sdk="microsoft\.net\.sdk"/i.test(xml) || /\.(cs|fs|vb)proj$/i.test(absProjPath)) {
      return { projectKind: 'classlib', projectKindLabel: PROJECT_KIND_LABELS.classlib };
    }
  } catch {
    // ignore read errors
  }
  return { projectKind: 'unknown', projectKindLabel: PROJECT_KIND_LABELS.unknown };
}

export function resolveDotnetSolutionWorkspace(slnAbsPath: string): {
  workspaceRoot: string;
  solution: ActiveSolutionView;
} {
  const absSln = path.resolve(slnAbsPath);
  const slnDir = path.dirname(absSln);
  const repoRoot = findEnclosingGitRoot(slnDir);
  const rawProjects = parseRawSolutionProjects(absSln);

  const existingDirs = [slnDir];
  for (const p of rawProjects) {
    if (!p.exists) continue;
    // Keep directories bounded inside repoRoot when inside a Git repository
    if (repoRoot) {
      const repoCmp = normKey(repoRoot);
      const dirCmp = normKey(p.absDirPath);
      if (dirCmp !== repoCmp && !dirCmp.startsWith(repoCmp + path.sep)) {
        continue;
      }
    }
    existingDirs.push(p.absDirPath);
  }

  const workspaceRoot = computeCommonAncestor(existingDirs, repoRoot);

  const projects: ActiveSolutionProject[] = rawProjects
    .filter((p) => {
      const wsCmp = normKey(workspaceRoot);
      const dirCmp = normKey(p.absDirPath);
      return dirCmp === wsCmp || dirCmp.startsWith(wsCmp + path.sep);
    })
    .map((p) => {
      const relPath = toPosix(path.relative(workspaceRoot, p.absProjPath));
      const dirRelPath = toPosix(path.relative(workspaceRoot, p.absDirPath));
      const { projectKind, projectKindLabel } = classifyDotnetProjectKind(p.absProjPath, p.absDirPath);
      return {
        name: p.name,
        relPath,
        dirRelPath: dirRelPath === '.' ? '' : dirRelPath,
        projectFileName: path.basename(p.absProjPath),
        exists: p.exists,
        projectKind,
        projectKindLabel,
      };
    });

  const slnRelPath = toPosix(path.relative(workspaceRoot, absSln));
  return {
    workspaceRoot,
    solution: {
      name: path.basename(absSln),
      slnPath: absSln,
      slnRelPath,
      projects,
    },
  };
}

function quickCountSlnProjects(slnAbsPath: string): number {
  return parseRawSolutionProjects(slnAbsPath).length;
}

function inspectPackageJson(pkgPath: string): { name?: string; detail?: string } {
  try {
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      name?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...(raw.dependencies || {}), ...(raw.devDependencies || {}) };
    const hints: string[] = [];
    if (deps.next) hints.push('Next.js');
    else if (deps['@angular/core']) hints.push('Angular');
    else if (deps['@nestjs/core']) hints.push('NestJS');
    else if (deps.vite) hints.push('Vite');
    else if (deps.react) hints.push('React');
    else if (deps.vue) hints.push('Vue');
    else if (deps.express) hints.push('Express');
    if (deps.typescript) hints.push('TS');
    return {
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined,
      detail: hints.length > 0 ? hints.join(' · ') : 'Node.js',
    };
  } catch {
    return { detail: 'Node.js' };
  }
}

function inspectGoMod(goModPath: string): { name?: string } {
  try {
    const first = fs.readFileSync(goModPath, 'utf8').split(/\r?\n/).find((l) => l.trim().startsWith('module '));
    if (first) {
      const mod = first.trim().slice('module '.length).trim();
      return { name: mod.split('/').pop() || mod };
    }
  } catch {
    // ignore
  }
  return {};
}

interface CacheEntry {
  scannedAt: number;
  items: MonorepoProjectItem[];
}

const discoveryCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60_000;

export async function discoverMonorepoProjects(
  currentWorkspaceRoot: string,
  activeSolutionPath?: string | null,
  forceRefresh = false,
): Promise<MonorepoProjectsResponse> {
  const absCurrent = path.resolve(currentWorkspaceRoot);
  const gitRoot = findEnclosingGitRoot(absCurrent);
  const repoRoot = gitRoot || absCurrent;
  const repoName = path.basename(repoRoot) || repoRoot;
  const cacheKey = normKey(repoRoot);

  const pinnedMap = readPinnedMap();
  const pinnedSet = new Set(pinnedMap[cacheKey] || []);

  let rawItems: MonorepoProjectItem[] | null = null;
  const cached = discoveryCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.scannedAt < CACHE_TTL_MS) {
    rawItems = cached.items;
  }

  if (!rawItems) {
    const found: MonorepoProjectItem[] = [];
    const MAX_DEPTH = 5;
    const MAX_DIRS = 4000;
    let visitedDirs = 0;

    // Always include Repo Folder View as the top anchor item
    found.push({
      id: `folder::${normKey(repoRoot)}`,
      name: `Folder View (${repoName})`,
      ecosystem: 'folder',
      badge: 'Folder',
      dirPath: repoRoot,
      relPath: '',
      detail: repoRoot,
    });

    const queue: Array<{ dir: string; depth: number }> = [{ dir: repoRoot, depth: 0 }];

    while (queue.length > 0 && visitedDirs < MAX_DIRS) {
      const cur = queue.shift()!;
      visitedDirs++;

      let dirents: fs.Dirent[];
      try {
        dirents = await fsp.readdir(cur.dir, { withFileTypes: true });
      } catch {
        continue;
      }

      const relDir = toPosix(path.relative(repoRoot, cur.dir));
      const cleanRelDir = relDir === '.' ? '' : relDir;
      const folderName = path.basename(cur.dir) || repoName;

      let hasPythonMarker = false;
      let hasJavaMarker = false;
      let hasSlnInDir = false;

      for (const d of dirents) {
        if (d.isDirectory()) {
          if (cur.depth < MAX_DEPTH && !SKIP_DIRS.has(d.name) && !d.name.startsWith('.')) {
            queue.push({ dir: path.join(cur.dir, d.name), depth: cur.depth + 1 });
          }
          continue;
        }
        if (!d.isFile()) continue;

        const name = d.name;
        const lower = name.toLowerCase();
        const fullFile = path.join(cur.dir, name);

        if (lower.endsWith('.sln') || lower.endsWith('.slnx')) {
          hasSlnInDir = true;
          const projCount = quickCountSlnProjects(fullFile);
          found.push({
            id: `sln::${normKey(fullFile)}`,
            name,
            ecosystem: 'dotnet-sln',
            badge: lower.endsWith('.slnx') ? '.slnx' : '.sln',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: projCount > 0 ? `${projCount} project${projCount === 1 ? '' : 's'}` : '.NET Solution',
          });
        } else if (lower.endsWith('.csproj') || lower.endsWith('.fsproj') || lower.endsWith('.vbproj')) {
          found.push({
            id: `csproj::${normKey(fullFile)}`,
            name: path.basename(name, path.extname(name)),
            ecosystem: 'dotnet-proj',
            badge: path.extname(name).toLowerCase(),
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: name,
          });
        } else if (lower === 'package.json') {
          const info = inspectPackageJson(fullFile);
          found.push({
            id: `node::${normKey(cur.dir)}`,
            name: info.name || folderName,
            ecosystem: 'node',
            badge: 'Node',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: info.detail,
          });
        } else if (
          !hasPythonMarker &&
          (lower === 'pyproject.toml' || lower === 'manage.py' || lower === 'requirements.txt')
        ) {
          hasPythonMarker = true;
          found.push({
            id: `python::${normKey(cur.dir)}`,
            name: folderName,
            ecosystem: 'python',
            badge: 'Python',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: name,
          });
        } else if (lower === 'go.mod') {
          const info = inspectGoMod(fullFile);
          found.push({
            id: `go::${normKey(cur.dir)}`,
            name: info.name || folderName,
            ecosystem: 'go',
            badge: 'Go',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: 'go.mod',
          });
        } else if (lower === 'cargo.toml') {
          found.push({
            id: `rust::${normKey(cur.dir)}`,
            name: folderName,
            ecosystem: 'rust',
            badge: 'Rust',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: 'Cargo.toml',
          });
        } else if (!hasJavaMarker && (lower === 'pom.xml' || lower === 'build.gradle' || lower === 'build.gradle.kts')) {
          hasJavaMarker = true;
          found.push({
            id: `java::${normKey(cur.dir)}`,
            name: folderName,
            ecosystem: 'java',
            badge: lower === 'pom.xml' ? 'Maven' : 'Gradle',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: name,
          });
        } else if (lower === 'composer.json') {
          found.push({
            id: `php::${normKey(cur.dir)}`,
            name: folderName,
            ecosystem: 'php',
            badge: 'PHP',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: 'composer.json',
          });
        } else if (lower === 'gemfile') {
          found.push({
            id: `ruby::${normKey(cur.dir)}`,
            name: folderName,
            ecosystem: 'ruby',
            badge: 'Ruby',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: 'Gemfile',
          });
        } else if (lower === 'cmakelists.txt') {
          found.push({
            id: `cpp::${normKey(cur.dir)}`,
            name: folderName,
            ecosystem: 'cpp',
            badge: 'CMake',
            dirPath: cur.dir,
            relPath: cleanRelDir,
            projectFile: fullFile,
            projectFileName: name,
            detail: 'CMakeLists.txt',
          });
        }
      }

      // Silence unused variable lint
      void hasSlnInDir;
    }

    rawItems = found;
    discoveryCache.set(cacheKey, { scannedAt: Date.now(), items: rawItems });
  }

  const projects: MonorepoProjectItem[] = rawItems.map((item) => ({
    ...item,
    pinned: pinnedSet.has(item.id),
  }));

  projects.sort((a, b) => {
    if (a.ecosystem === 'folder' && b.ecosystem !== 'folder') return -1;
    if (b.ecosystem === 'folder' && a.ecosystem !== 'folder') return 1;
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    // Solutions first (closest to Visual Studio's switcher), then other ecosystems alphabetically
    const aRank = a.ecosystem === 'dotnet-sln' ? 0 : a.ecosystem === 'dotnet-proj' ? 2 : 1;
    const bRank = b.ecosystem === 'dotnet-sln' ? 0 : b.ecosystem === 'dotnet-proj' ? 2 : 1;
    if (aRank !== bRank) return aRank - bRank;
    return a.name.localeCompare(b.name);
  });

  return {
    isGitRepo: Boolean(gitRoot),
    repoRoot,
    repoName,
    currentRoot: absCurrent,
    activeSolutionPath: activeSolutionPath || null,
    projects,
  };
}
