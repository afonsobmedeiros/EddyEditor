import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RecentWorkspaceEntry } from '../shared/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface RegistryFileSchema {
  recent: Array<{
    path: string;
    name: string;
    lastOpenedAt: number;
    pinned?: boolean;
    kind?: 'folder' | 'solution';
    solutionPath?: string;
  }>;
  lastCloneParentDir?: string;
}

const MAX_RECENT = 24;

function getEddyHomeDir(): string {
  return process.env.EDDY_HOME_DIR || path.join(os.homedir(), '.eddy');
}

function getRegistryPath(): string {
  return path.join(getEddyHomeDir(), 'recent-workspaces.json');
}

function normKey(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function readRegistry(): RegistryFileSchema {
  try {
    const filePath = getRegistryPath();
    if (!fs.existsSync(filePath)) return { recent: [] };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<RegistryFileSchema>;
    const recent = Array.isArray(parsed.recent)
      ? parsed.recent.filter(
          (e): e is RegistryFileSchema['recent'][number] =>
            Boolean(e && typeof e.path === 'string' && e.path.trim().length > 0),
        )
      : [];
    return {
      recent,
      lastCloneParentDir: typeof parsed.lastCloneParentDir === 'string' ? parsed.lastCloneParentDir : undefined,
    };
  } catch {
    return { recent: [] };
  }
}

function writeRegistry(data: RegistryFileSchema): void {
  const filePath = getRegistryPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/** Fast, subprocess-free Git detection by inspecting .git/HEAD (walks up to 4 parents for monorepos) */
function detectGitFast(dirPath: string): { isGitRepo: boolean; gitBranch?: string } {
  try {
    let cur = dirPath;
    for (let i = 0; i < 5; i++) {
      const dotGit = path.join(cur, '.git');
      if (fs.existsSync(dotGit)) {
        let headFile = path.join(dotGit, 'HEAD');
        try {
          const st = fs.statSync(dotGit);
          if (st.isFile()) {
            const content = fs.readFileSync(dotGit, 'utf8');
            const m = content.match(/^gitdir:\s*(.+)$/im);
            if (m) {
              headFile = path.resolve(cur, m[1].trim(), 'HEAD');
            }
          }
          if (fs.existsSync(headFile)) {
            const head = fs.readFileSync(headFile, 'utf8').trim();
            const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/);
            if (refMatch) return { isGitRepo: true, gitBranch: refMatch[1] };
            if (/^[0-9a-f]{7,40}$/i.test(head)) return { isGitRepo: true, gitBranch: head.slice(0, 7) };
          }
        } catch {
          // ignore head read error
        }
        return { isGitRepo: true };
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch {
    // ignore
  }
  return { isGitRepo: false };
}

function isSolutionFilePath(p: string): boolean {
  const lower = p.toLowerCase();
  return lower.endsWith('.sln') || lower.endsWith('.slnx');
}

/** Fast, subprocess-free language/stack detection for Welcome Screen badges */
function detectWorkspaceLanguageFast(
  entryPath: string,
  kind: 'folder' | 'solution',
): { language?: string; languageId?: string } {
  if (kind === 'solution' || isSolutionFilePath(entryPath)) {
    return { language: 'C# / .NET', languageId: 'dotnet' };
  }
  try {
    const entries = fs.readdirSync(entryPath);
    const lowerSet = new Set(entries.map((e) => e.toLowerCase()));
    const hasExt = (ext: string) => entries.some((e) => e.toLowerCase().endsWith(ext));

    if (hasExt('.sln') || hasExt('.slnx') || hasExt('.csproj') || hasExt('.fsproj') || hasExt('.vbproj')) {
      return { language: 'C# / .NET', languageId: 'dotnet' };
    }
    if (lowerSet.has('tsconfig.json')) {
      return { language: 'TypeScript', languageId: 'typescript' };
    }
    if (lowerSet.has('package.json')) {
      return { language: 'JavaScript', languageId: 'javascript' };
    }
    if (
      lowerSet.has('pyproject.toml') ||
      lowerSet.has('requirements.txt') ||
      lowerSet.has('setup.py') ||
      lowerSet.has('pipfile') ||
      lowerSet.has('manage.py')
    ) {
      return { language: 'Python', languageId: 'python' };
    }
    if (lowerSet.has('go.mod')) {
      return { language: 'Go', languageId: 'go' };
    }
    if (lowerSet.has('cargo.toml')) {
      return { language: 'Rust', languageId: 'rust' };
    }
    if (lowerSet.has('pom.xml') || lowerSet.has('build.gradle') || lowerSet.has('build.gradle.kts')) {
      return { language: 'Java', languageId: 'java' };
    }
    if (lowerSet.has('composer.json')) {
      return { language: 'PHP', languageId: 'php' };
    }
    if (lowerSet.has('gemfile')) {
      return { language: 'Ruby', languageId: 'ruby' };
    }
    if (lowerSet.has('cmakelists.txt') || lowerSet.has('makefile')) {
      return { language: 'C / C++', languageId: 'cpp' };
    }
  } catch {
    // ignore unreadable directory
  }
  return {};
}

export function listRecentWorkspaces(): RecentWorkspaceEntry[] {
  const reg = readRegistry();
  const entries: RecentWorkspaceEntry[] = reg.recent.map((item) => {
    const kind: 'folder' | 'solution' =
      item.kind === 'solution' || isSolutionFilePath(item.path) ? 'solution' : 'folder';
    const solutionPath = kind === 'solution' ? item.solutionPath || item.path : undefined;
    const exists = fs.existsSync(item.path);
    const gitBaseDir = kind === 'solution' ? path.dirname(item.path) : item.path;
    const git = exists ? detectGitFast(gitBaseDir) : { isGitRepo: false };
    const lang = exists ? detectWorkspaceLanguageFast(item.path, kind) : kind === 'solution' ? { language: 'C# / .NET', languageId: 'dotnet' } : {};
    return {
      path: item.path,
      name: item.name || path.basename(item.path) || item.path,
      lastOpenedAt: item.lastOpenedAt || 0,
      pinned: Boolean(item.pinned),
      exists,
      isGitRepo: git.isGitRepo,
      gitBranch: git.gitBranch,
      kind,
      solutionPath,
      language: lang.language,
      languageId: lang.languageId,
    };
  });

  entries.sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    return (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0);
  });

  return entries;
}

export function recordRecentWorkspace(
  workspacePath: string,
  opts?: { kind?: 'folder' | 'solution'; solutionPath?: string },
): RecentWorkspaceEntry[] {
  const resolved = path.resolve(workspacePath);
  const kind: 'folder' | 'solution' =
    opts?.kind === 'solution' || isSolutionFilePath(resolved) ? 'solution' : 'folder';
  const solutionPath = kind === 'solution' ? path.resolve(opts?.solutionPath || resolved) : undefined;
  const key = normKey(resolved);
  const reg = readRegistry();
  const existing = reg.recent.find((r) => normKey(r.path) === key);

  const filtered = reg.recent.filter((r) => normKey(r.path) !== key);
  filtered.unshift({
    path: resolved,
    name: path.basename(resolved) || resolved,
    lastOpenedAt: Date.now(),
    pinned: existing?.pinned || false,
    kind,
    solutionPath,
  });

  // Preserve pinned items while capping total unpinned list size
  const pinned = filtered.filter((r) => r.pinned);
  const unpinned = filtered.filter((r) => !r.pinned).slice(0, Math.max(8, MAX_RECENT - pinned.length));
  reg.recent = [...pinned, ...unpinned];
  writeRegistry(reg);
  return listRecentWorkspaces();
}

export function removeRecentWorkspace(workspacePath: string): RecentWorkspaceEntry[] {
  const key = normKey(workspacePath);
  const reg = readRegistry();
  reg.recent = reg.recent.filter((r) => normKey(r.path) !== key);
  writeRegistry(reg);
  return listRecentWorkspaces();
}

export function togglePinRecentWorkspace(workspacePath: string): RecentWorkspaceEntry[] {
  const key = normKey(workspacePath);
  const reg = readRegistry();
  for (const item of reg.recent) {
    if (normKey(item.path) === key) {
      item.pinned = !item.pinned;
      break;
    }
  }
  writeRegistry(reg);
  return listRecentWorkspaces();
}

export function getDefaultCloneDir(): string {
  const reg = readRegistry();
  if (reg.lastCloneParentDir && fs.existsSync(reg.lastCloneParentDir)) {
    return reg.lastCloneParentDir;
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, 'Projects'),
    path.join(home, 'Projetos'),
    path.join(home, 'source', 'repos'),
    path.join(home, 'Documents', 'Projects'),
    home,
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return home;
}

export function setLastCloneParentDir(dirPath: string): void {
  const reg = readRegistry();
  reg.lastCloneParentDir = path.resolve(dirPath);
  writeRegistry(reg);
}

export function deriveRepoFolderName(repoUrl: string): string {
  const cleaned = repoUrl.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  // Handle git@host:org/repo.git, https://host/org/repo.git, or local Windows/POSIX paths
  const lastPart = cleaned.split(/[\\/:]/).pop() || '';
  return lastPart.replace(/\.git$/i, '').replace(/[<>:"|?*]/g, '').trim();
}

export interface CloneRepoOptions {
  url: string;
  parentDir: string;
  folderName?: string;
  branch?: string;
  shallow?: boolean;
}

export interface CloneRepoResult {
  path: string;
  folderName: string;
  output: string;
}

export function cloneGitRepository(opts: CloneRepoOptions): Promise<CloneRepoResult> {
  return new Promise((resolve, reject) => {
    const url = (opts.url || '').trim();
    if (!url) {
      reject(new Error('Repository URL is required.'));
      return;
    }
    if (url.startsWith('-')) {
      reject(new Error('Invalid repository URL.'));
      return;
    }
    const parentDir = path.resolve((opts.parentDir || '').trim() || getDefaultCloneDir());
    const rawFolder = (opts.folderName || '').trim() || deriveRepoFolderName(url);
    const safeFolder = rawFolder.replace(/[\\/]+/g, '').trim();
    if (!safeFolder || safeFolder === '.' || safeFolder === '..') {
      reject(new Error('Could not determine a valid destination folder name.'));
      return;
    }

    try {
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
      if (!fs.statSync(parentDir).isDirectory()) {
        reject(new Error(`Destination parent path is not a directory: ${parentDir}`));
        return;
      }
    } catch (err) {
      reject(new Error(`Cannot access destination folder "${parentDir}": ${(err as Error).message}`));
      return;
    }

    const targetDir = path.join(parentDir, safeFolder);
    if (fs.existsSync(targetDir)) {
      try {
        const entries = fs.readdirSync(targetDir);
        if (entries.length > 0) {
          reject(new Error(`Destination folder already exists and is not empty: ${targetDir}`));
          return;
        }
      } catch {
        reject(new Error(`Destination path already exists: ${targetDir}`));
        return;
      }
    }

    const args = ['clone'];
    if (opts.shallow) {
      args.push('--depth', '1');
    }
    const branch = (opts.branch || '').trim();
    if (branch && !branch.startsWith('-')) {
      args.push('--branch', branch);
    }
    args.push('--', url, targetDir);

    execFile(
      'git',
      args,
      {
        cwd: parentDir,
        timeout: 5 * 60_000,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) => {
        const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
        if (err) {
          const firstUsefulLine =
            stderr
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean)
              .find((l) => /fatal:|error:|could not|repository .* not found|permission denied|authentication/i.test(l)) ||
            stderr.trim() ||
            err.message;
          reject(new Error(firstUsefulLine));
          return;
        }
        setLastCloneParentDir(parentDir);
        resolve({
          path: targetDir,
          folderName: safeFolder,
          output: combined,
        });
      },
    );
  });
}

/** Opens a native OS Folder picker dialog on the host machine */
export function browseForFolderOnHost(title = 'Select Project Folder', initialDir?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const startDir = initialDir && fs.existsSync(initialDir) ? initialDir : getDefaultCloneDir();
    if (process.platform === 'win32') {
      const escapedDir = startDir.replace(/'/g, "''");
      const escapedTitle = title.replace(/'/g, "''");
      const psScript = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.TopMost = $true
$form.StartPosition = 'CenterScreen'
$form.Opacity = 0
$form.ShowInTaskbar = $false
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = '${escapedTitle}'
$dlg.UseDescriptionForTitle = $true
$dlg.ShowNewFolderButton = $true
$dlg.SelectedPath = '${escapedDir}'
if ($dlg.ShowDialog($form) -eq 'OK') { Write-Output $dlg.SelectedPath }
$form.Dispose()
`;
      const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      let out = '';
      child.stdout.on('data', (c) => (out += c.toString('utf8')));
      child.on('exit', () => resolve(out.trim() || null));
      child.on('error', () => resolve(null));
      return;
    }

    if (process.platform === 'darwin') {
      const safeTitle = title.replace(/"/g, '\\"');
      const appleScript = `POSIX path of (choose folder with prompt "${safeTitle}")`;
      const child = spawn('osascript', ['-e', appleScript], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', (c) => (out += c.toString('utf8')));
      child.on('exit', () => resolve(out.trim() || null));
      child.on('error', () => resolve(null));
      return;
    }

    const child = spawn('zenity', ['--file-selection', '--directory', `--title=${title}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c.toString('utf8')));
    child.on('exit', () => resolve(out.trim() || null));
    child.on('error', () => resolve(null));
  });
}

export function revealAbsolutePathOnHost(targetPath: string): void {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Folder does not exist: ${abs}`);
  }
  if (process.platform === 'win32') {
    const st = fs.statSync(abs);
    const args = st.isDirectory() ? [abs] : [`/select,${abs}`];
    spawn('explorer.exe', args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return;
  }
  if (process.platform === 'darwin') {
    spawn('open', [abs], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  spawn('xdg-open', [abs], { detached: true, stdio: 'ignore' }).unref();
}

/**
 * Creates a Desktop shortcut that opens Eddy directly into the Welcome Screen
 * (with no hardcoded default workspace folder) and without flashing a console window on Windows.
 */
export function createDesktopShortcut(): Promise<{ shortcutPath: string; launcherPath: string }> {
  return new Promise((resolve, reject) => {
    const cliEntry = path.resolve(__dirname, 'cli.js');
    const appRoot = path.resolve(__dirname, '..', '..');
    const iconCandidate = path.join(appRoot, 'assets', 'eddy.ico');
    const iconPath = fs.existsSync(iconCandidate) ? iconCandidate : '';

    if (process.platform === 'win32') {
      const launcherDir = path.join(getEddyHomeDir(), 'launcher');
      fs.mkdirSync(launcherDir, { recursive: true });
      const vbsPath = path.join(launcherDir, 'eddy-welcome.vbs');
      const nodeExe = process.execPath;
      const vbsContent = [
        'Set WshShell = CreateObject("WScript.Shell")',
        `cmd = """${nodeExe.replace(/"/g, '""')}"" ""${cliEntry.replace(/"/g, '""')}"" --welcome"`,
        'WshShell.Run cmd, 0, False',
        '',
      ].join('\r\n');
      fs.writeFileSync(vbsPath, vbsContent, 'utf8');

      const psEsc = (s: string) => s.replace(/'/g, "''");
      const psScript = `
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'Eddy.lnk'
$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($shortcutPath)
$sc.TargetPath = "$env:SystemRoot\\System32\\wscript.exe"
$sc.Arguments = '"${psEsc(vbsPath)}"'
$sc.WorkingDirectory = "$env:USERPROFILE"
$sc.Description = 'Eddy — Lightweight code editor (Welcome Screen)'
${iconPath ? `$sc.IconLocation = '${psEsc(iconPath)},0'` : ''}
$sc.Save()
Write-Output $shortcutPath
`;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-Command', psScript],
        { windowsHide: true, timeout: 15_000 },
        (err, stdout, stderr) => {
          if (err) {
            reject(new Error(stderr.trim() || err.message));
            return;
          }
          const shortcutPath = stdout.trim() || path.join(os.homedir(), 'Desktop', 'Eddy.lnk');
          resolve({ shortcutPath, launcherPath: vbsPath });
        },
      );
      return;
    }

    if (process.platform === 'linux') {
      let desktopDir = path.join(os.homedir(), 'Desktop');
      try {
        const xdgOut = execFileSync('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8', timeout: 2000 }).trim();
        if (xdgOut && path.isAbsolute(xdgOut)) {
          desktopDir = xdgOut;
        }
      } catch {
        // fallback to ~/Desktop
      }
      fs.mkdirSync(desktopDir, { recursive: true });
      const shortcutPath = path.join(desktopDir, 'Eddy.desktop');
      const iconSvg = path.join(appRoot, 'assets', 'eddy-256.png');
      const content = [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Eddy',
        'Comment=Lightweight, reading-focused code editor',
        `Exec="${process.execPath}" "${cliEntry}" --welcome`,
        fs.existsSync(iconSvg) ? `Icon=${iconSvg}` : '',
        'Terminal=false',
        'Categories=Development;TextEditor;',
        '',
      ]
        .filter(Boolean)
        .join('\n');
      fs.writeFileSync(shortcutPath, content, { mode: 0o755 });
      resolve({ shortcutPath, launcherPath: cliEntry });
      return;
    }

    reject(new Error(`Desktop shortcut creation is not automated on ${process.platform} yet.`));
  });
}
