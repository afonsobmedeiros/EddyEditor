import fs from 'node:fs';
import path from 'node:path';
import type { DebugLaunchProfile } from '../../shared/debugTypes.js';

export interface LaunchFilePayload {
  version: string;
  configurations: DebugLaunchProfile[];
}

export function getLaunchJsonPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, '.eddy', 'launch.json');
}

export function loadLaunchProfiles(workspaceRoot: string): DebugLaunchProfile[] {
  const filePath = getLaunchJsonPath(workspaceRoot);
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw) as Partial<LaunchFilePayload> | DebugLaunchProfile[];
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.configurations) ? parsed.configurations : [];
    return list
      .filter((item): item is DebugLaunchProfile => Boolean(item && typeof item === 'object' && item.name && item.type))
      .map((item, idx) => ({
        ...item,
        id: item.id || `profile-${idx + 1}`,
        request: item.request === 'attach' ? 'attach' : 'launch',
      }));
  } catch {
    return [];
  }
}

export function saveLaunchProfiles(workspaceRoot: string, profiles: DebugLaunchProfile[]): DebugLaunchProfile[] {
  const filePath = getLaunchJsonPath(workspaceRoot);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const normalized = profiles.map((p, idx) => ({
    ...p,
    id: p.id || `profile-${idx + 1}`,
    request: (p.request === 'attach' ? 'attach' : 'launch') as 'launch' | 'attach',
  }));
  const payload: LaunchFilePayload = {
    version: '0.2.0',
    configurations: normalized,
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return normalized;
}

export function expandVariables(
  value: string,
  workspaceRoot: string,
  activeFileAbs?: string,
): string {
  const fileAbs = activeFileAbs || '';
  const fileDir = fileAbs ? path.dirname(fileAbs) : workspaceRoot;
  const fileBase = fileAbs ? path.basename(fileAbs) : '';
  const fileNoExt = fileAbs ? path.basename(fileAbs, path.extname(fileAbs)) : '';

  return value
    .replace(/\$\{workspaceFolder\}/g, workspaceRoot)
    .replace(/\$\{file\}/g, fileAbs)
    .replace(/\$\{fileDirname\}/g, fileDir)
    .replace(/\$\{fileBasename\}/g, fileBase)
    .replace(/\$\{fileBasenameNoExtension\}/g, fileNoExt);
}

export function loadEnvFile(envFilePath: string): Record<string, string> {
  const result: Record<string, string> = {};
  try {
    if (!fs.existsSync(envFilePath)) return result;
    const raw = fs.readFileSync(envFilePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, '');
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key) result[key] = val;
    }
  } catch {
    // ignore unreadable .env
  }
  return result;
}

export function inferDebugLanguageFromFile(relPath?: string): string | null {
  if (!relPath) return null;
  const ext = path.extname(relPath).toLowerCase();
  if (ext === '.py' || ext === '.pyw' || ext === '.kv') return 'python';
  if (ext === '.cs' || ext === '.csproj' || ext === '.sln' || ext === '.slnx') return 'csharp';
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'javascript';
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') return 'typescript';
  if (ext === '.rb' || ext === '.rake') return 'ruby';
  return null;
}

export interface DotnetProjectInfo {
  csprojPath: string;
  assemblyName: string;
  isSdkStyle: boolean;
  isNetFramework: boolean;
  targetFrameworks: string[];
  isExecutable: boolean;
}

export function inspectDotnetProject(csprojPath: string): DotnetProjectInfo {
  const defaultAssembly = path.basename(csprojPath, path.extname(csprojPath));
  let assemblyName = defaultAssembly;
  let isSdkStyle = false;
  let isNetFramework = false;
  let targetFrameworks: string[] = [];
  let isExecutable = false;

  try {
    const xml = fs.readFileSync(csprojPath, 'utf8');
    isSdkStyle = /<Project\s+[^>]*Sdk\s*=/i.test(xml);

    const asmMatch = xml.match(/<AssemblyName>\s*([^<]+?)\s*<\/AssemblyName>/i);
    if (asmMatch) assemblyName = asmMatch[1].trim();

    const tfmsMatch = xml.match(/<TargetFrameworks>\s*([^<]+?)\s*<\/TargetFrameworks>/i);
    const tfmMatch = xml.match(/<TargetFramework>\s*([^<]+?)\s*<\/TargetFramework>/i);
    const tfVerMatch = xml.match(/<TargetFrameworkVersion>\s*([^<]+?)\s*<\/TargetFrameworkVersion>/i);

    if (tfmsMatch) {
      targetFrameworks = tfmsMatch[1].split(';').map((s) => s.trim()).filter(Boolean);
    } else if (tfmMatch) {
      targetFrameworks = [tfmMatch[1].trim()];
    } else if (tfVerMatch) {
      targetFrameworks = [tfVerMatch[1].trim()];
    }

    isNetFramework =
      !isSdkStyle ||
      (targetFrameworks.length > 0 && targetFrameworks.every((t) => /^(?:v?4\.\d|v?3\.\d|net4\d|net35)/i.test(t)));

    isExecutable =
      /Sdk\s*=\s*["']Microsoft\.NET\.Sdk\.(?:Web|Worker)["']/i.test(xml) ||
      /<OutputType>\s*(?:Exe|WinExe)\s*<\/OutputType>/i.test(xml);
  } catch {
    // ignore unreadable csproj
  }

  return {
    csprojPath,
    assemblyName,
    isSdkStyle,
    isNetFramework,
    targetFrameworks,
    isExecutable,
  };
}

export interface DotnetLaunchSettingsDefaults {
  profileName?: string;
  env: Record<string, string>;
  args: string[];
}

/**
 * Reads Visual Studio's Properties/launchSettings.json (first "Project" profile)
 * so ASPNETCORE_ENVIRONMENT, ASPNETCORE_URLS, and commandLineArgs match F5 in VS 2026!
 */
export function loadDotnetLaunchSettings(csprojPath: string): DotnetLaunchSettingsDefaults | null {
  const lsPath = path.join(path.dirname(csprojPath), 'Properties', 'launchSettings.json');
  try {
    if (!fs.existsSync(lsPath)) return null;
    const raw = fs.readFileSync(lsPath, 'utf8');
    const parsed = JSON.parse(raw) as {
      profiles?: Record<
        string,
        {
          commandName?: string;
          applicationUrl?: string;
          commandLineArgs?: string;
          environmentVariables?: Record<string, string>;
        }
      >;
    };
    const entries = Object.entries(parsed.profiles || {});
    const chosen = entries.find(([, p]) => p?.commandName === 'Project') || entries[0];
    if (!chosen) return null;
    const [profileName, prof] = chosen;
    const env: Record<string, string> = {};
    if (prof.applicationUrl) {
      env.ASPNETCORE_URLS = prof.applicationUrl;
    }
    if (prof.environmentVariables) {
      for (const [k, v] of Object.entries(prof.environmentVariables)) {
        if (v !== undefined && v !== null) env[k] = String(v);
      }
    }
    const args: string[] = [];
    if (typeof prof.commandLineArgs === 'string' && prof.commandLineArgs.trim()) {
      const m = prof.commandLineArgs.match(/(?:[^\s"]+|"[^"]*")+/g);
      if (m) args.push(...m.map((s) => s.replace(/^"|"$/g, '')));
    }
    return { profileName, env, args };
  } catch {
    return null;
  }
}

/**
 * Finds the nearest executable .csproj for a given .cs file or workspace root.
 * Prefers Web/Worker SDK / OutputType=Exe projects over class libraries!
 */
export function discoverExecutableCsproj(workspaceRoot: string, activeFileAbs?: string): string | null {
  const isExecutableProject = (csprojPath: string): boolean => inspectDotnetProject(csprojPath).isExecutable;

  // 1. Walk upward from active .cs file first
  if (activeFileAbs) {
    let cur = path.resolve(path.dirname(activeFileAbs));
    const rootAbs = path.resolve(workspaceRoot);
    const isWithinRoot = (p: string): boolean => {
      if (process.platform === 'win32') {
        const pl = p.toLowerCase();
        const rl = rootAbs.toLowerCase();
        return pl === rl || pl.startsWith(rl.endsWith(path.sep) ? rl : rl + path.sep);
      }
      return p === rootAbs || p.startsWith(rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep);
    };
    while (isWithinRoot(cur)) {
      try {
        const files = fs.readdirSync(cur).filter((f) => f.toLowerCase().endsWith('.csproj'));
        if (files.length > 0) {
          const candidate = path.join(cur, files[0]);
          if (isExecutableProject(candidate)) return candidate;
        }
      } catch {
        // ignore
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  // 2. Scan workspace up to depth 4 for all .csproj files
  const allCsprojs: string[] = [];
  const skip = new Set(['node_modules', '.git', 'bin', 'obj', '.vs', 'dist']);
  const scan = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!skip.has(e.name)) scan(full, depth + 1);
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.csproj')) {
        allCsprojs.push(full);
      }
    }
  };
  scan(workspaceRoot, 0);

  const exeProj = allCsprojs.find(isExecutableProject);
  return exeProj || allCsprojs[0] || null;
}

/**
 * Resolves the compiled Debug `.dll` path for a `.csproj` after `dotnet build`.
 * Supports single/multi-target frameworks, RID subfolders (win-x64), and platform folders (x64/AnyCPU).
 */
export function resolveBuiltDotnetDll(csprojPath: string): string | null {
  const projDir = path.dirname(csprojPath);
  const info = inspectDotnetProject(csprojPath);
  const dllName = `${info.assemblyName}.dll`;

  const candidateRoots = [
    path.join(projDir, 'bin', 'Debug'),
    path.join(projDir, 'bin', 'x64', 'Debug'),
    path.join(projDir, 'bin', 'arm64', 'Debug'),
    path.join(projDir, 'bin', 'AnyCPU', 'Debug'),
  ];

  // 1. Direct TFM match (prefer modern net* TFMs over net4* when multi-targeting)
  const sortedTfms = [...info.targetFrameworks].sort((a, b) => {
    const aNetCore = /^net\d+\./i.test(a) ? 1 : 0;
    const bNetCore = /^net\d+\./i.test(b) ? 1 : 0;
    return bNetCore - aNetCore || b.localeCompare(a, undefined, { numeric: true });
  });

  for (const binDebug of candidateRoots) {
    for (const tfm of sortedTfms) {
      const direct = path.join(binDebug, tfm, dllName);
      if (fs.existsSync(direct)) return direct;
      // Check RID subfolder (e.g. bin/Debug/net8.0/win-x64/App.dll)
      const tfmDir = path.join(binDebug, tfm);
      try {
        if (fs.existsSync(tfmDir)) {
          for (const sub of fs.readdirSync(tfmDir, { withFileTypes: true })) {
            if (!sub.isDirectory()) continue;
            const ridDll = path.join(tfmDir, sub.name, dllName);
            if (fs.existsSync(ridDll)) return ridDll;
          }
        }
      } catch {
        // ignore
      }
    }

    // 2. Fallback: scan any TFM subdir under bin/Debug
    try {
      if (fs.existsSync(binDebug)) {
        const tfmDirs = fs.readdirSync(binDebug, { withFileTypes: true }).filter((d) => d.isDirectory());
        for (const d of tfmDirs) {
          const candidate = path.join(binDebug, d.name, dllName);
          if (fs.existsSync(candidate)) return candidate;
          const subDir = path.join(binDebug, d.name);
          for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
            if (!sub.isDirectory()) continue;
            const ridDll = path.join(subDir, sub.name, dllName);
            if (fs.existsSync(ridDll)) return ridDll;
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Plug & Play zero-config profile builder when user hits F5 / Play without a custom launch.json profile.
 */
export function buildAutoPlugAndPlayProfile(
  workspaceRoot: string,
  activeFileRel?: string,
): DebugLaunchProfile | null {
  const lang = inferDebugLanguageFromFile(activeFileRel);
  const activeAbs = activeFileRel ? path.resolve(workspaceRoot, activeFileRel) : undefined;

  if (lang === 'python' && activeFileRel) {
    return {
      id: '__auto_python__',
      name: `Python: ${path.basename(activeFileRel)}`,
      type: 'python',
      request: 'launch',
      program: '${file}',
      cwd: '${fileDirname}',
      justMyCode: true,
    };
  }

  if ((lang === 'javascript' || lang === 'typescript') && activeFileRel) {
    return {
      id: '__auto_js__',
      name: `Node.js: ${path.basename(activeFileRel)}`,
      type: lang,
      request: 'launch',
      program: '${file}',
      cwd: '${fileDirname}',
    };
  }

  if (lang === 'ruby' && activeFileRel) {
    return {
      id: '__auto_ruby__',
      name: `Ruby: ${path.basename(activeFileRel)}`,
      type: 'ruby',
      request: 'launch',
      program: '${file}',
      cwd: '${fileDirname}',
    };
  }

  if (lang === 'csharp' || discoverExecutableCsproj(workspaceRoot, activeAbs)) {
    const csproj = discoverExecutableCsproj(workspaceRoot, activeAbs);
    if (csproj) {
      return {
        id: '__auto_csharp__',
        name: `.NET: ${path.basename(csproj, '.csproj')}`,
        type: 'csharp',
        request: 'launch',
        module: path.relative(workspaceRoot, csproj).split(path.sep).join('/'),
        cwd: path.dirname(csproj),
      };
    }
  }

  return null;
}
