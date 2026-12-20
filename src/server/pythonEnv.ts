import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PythonEnvironment } from '../shared/types.js';

function normKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getPythonBinInDir(dir: string): string | null {
  const candidates =
    process.platform === 'win32'
      ? [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'python.exe')]
      : [path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python'), path.join(dir, 'python3'), path.join(dir, 'python')];

  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      // skip
    }
  }
  return null;
}

function readPyvenvVersion(venvDir: string): string | undefined {
  const cfgPath = path.join(venvDir, 'pyvenv.cfg');
  try {
    if (!fs.existsSync(cfgPath)) return undefined;
    const text = fs.readFileSync(cfgPath, 'utf8');
    const m = text.match(/^version(?:_info)?\s*=\s*([^\r\n]+)/im);
    if (m) return m[1].trim().split(/\s+/)[0].replace(/\.(?:final|alpha|beta|candidate)\.\d+$/i, '');
  } catch {
    // ignore
  }
  return undefined;
}

function inferVenvDirFromPython(pythonPath: string): string | undefined {
  const binDir = path.dirname(pythonPath);
  const binBase = path.basename(binDir).toLowerCase();
  const parent = binBase === 'scripts' || binBase === 'bin' ? path.dirname(binDir) : binDir;

  if (
    fs.existsSync(path.join(parent, 'pyvenv.cfg')) ||
    fs.existsSync(path.join(parent, 'conda-meta'))
  ) {
    return parent;
  }
  return undefined;
}

function probePythonVersionFast(pythonPath: string, venvDir?: string): string | undefined {
  if (venvDir) {
    const fromCfg = readPyvenvVersion(venvDir);
    if (fromCfg) return fromCfg;
  }
  // Extract from path if standard Windows install like Python314
  const pathMatch = pythonPath.match(/python(\d)(\d{1,2})/i);
  try {
    const out = execFileSync(pythonPath, ['--version'], {
      timeout: 1500,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const m = out.match(/Python\s+([0-9.]+)/i);
    if (m) return m[1];
  } catch {
    // fallback
  }
  return pathMatch ? `${pathMatch[1]}.${pathMatch[2]}` : undefined;
}

export function resolvePythonInput(inputPath: string): {
  valid: boolean;
  pythonPath?: string;
  venvDir?: string;
  version?: string;
  error?: string;
} {
  const trimmed = inputPath.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return { valid: false, error: 'Empty path' };

  const resolved = path.resolve(trimmed);
  if (!fs.existsSync(resolved)) {
    return { valid: false, error: `Path does not exist: ${resolved}` };
  }

  const stat = fs.statSync(resolved);
  let pythonPath: string | null = null;
  let venvDir: string | undefined;

  if (stat.isDirectory()) {
    pythonPath = getPythonBinInDir(resolved);
    if (!pythonPath) {
      return { valid: false, error: `No python executable found inside directory: ${resolved}` };
    }
    venvDir = inferVenvDirFromPython(pythonPath) || resolved;
  } else {
    const base = path.basename(resolved).toLowerCase();
    if (!base.startsWith('python')) {
      return { valid: false, error: `Selected file does not look like a Python executable: ${base}` };
    }
    pythonPath = resolved;
    venvDir = inferVenvDirFromPython(resolved);
  }

  const version = probePythonVersionFast(pythonPath, venvDir);
  return { valid: true, pythonPath, venvDir, version };
}

export function discoverPythonEnvironments(
  workspaceRoot: string,
  configuredPath = 'auto',
): { environments: PythonEnvironment[]; active: PythonEnvironment | null } {
  const seen = new Set<string>();
  const envs: PythonEnvironment[] = [];

  const addEnv = (
    pythonPath: string,
    source: PythonEnvironment['source'],
    nameOverride?: string,
    venvDirOverride?: string,
    probeSystemVersion = false,
  ) => {
    const key = normKey(pythonPath);
    if (seen.has(key)) return;
    if (!fs.existsSync(pythonPath)) return;
    seen.add(key);

    const venvDir = venvDirOverride ?? inferVenvDirFromPython(pythonPath);
    const version = venvDir
      ? readPyvenvVersion(venvDir) || (probeSystemVersion ? probePythonVersionFast(pythonPath) : undefined)
      : probeSystemVersion
        ? probePythonVersionFast(pythonPath)
        : undefined;

    const name =
      nameOverride ||
      (venvDir ? path.basename(venvDir) : version ? `Python ${version}` : path.basename(pythonPath));

    envs.push({
      id: `${source}:${key}`,
      name,
      pythonPath: path.resolve(pythonPath),
      venvDir: venvDir ? path.resolve(venvDir) : undefined,
      version,
      source,
    });
  };

  // 0. If user explicitly configured a custom path, verify & include it first
  let customResolvedKey: string | null = null;
  if (configuredPath && configuredPath !== 'auto') {
    const check = resolvePythonInput(configuredPath);
    if (check.valid && check.pythonPath) {
      customResolvedKey = normKey(check.pythonPath);
      addEnv(
        check.pythonPath,
        'custom',
        check.venvDir ? path.basename(check.venvDir) : undefined,
        check.venvDir,
        true,
      );
    }
  }

  // 1. Workspace environments (.venv, venv, env, or any dir with pyvenv.cfg up to depth 2)
  const skipDirs = new Set(['node_modules', '.git', 'bin', 'obj', '.vs', '__pycache__', 'dist']);
  const scanWorkspace = (dir: string, depth: number) => {
    if (depth > 2) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      const full = path.join(dir, d.name);
      const isCommonVenv = ['.venv', 'venv', 'env', '.env', 'virtualenv'].includes(d.name.toLowerCase());
      const hasPyvenvCfg = fs.existsSync(path.join(full, 'pyvenv.cfg'));
      if (isCommonVenv || hasPyvenvCfg) {
        const py = getPythonBinInDir(full);
        if (py) {
          const relLabel = path.relative(workspaceRoot, full) || d.name;
          addEnv(py, 'workspace', relLabel.split(path.sep).join('/'), full, false);
          continue;
        }
      }
      if (!skipDirs.has(d.name)) {
        scanWorkspace(full, depth + 1);
      }
    }
  };
  scanWorkspace(workspaceRoot, 0);

  // 2. Active VIRTUAL_ENV env var
  if (process.env.VIRTUAL_ENV) {
    const py = getPythonBinInDir(process.env.VIRTUAL_ENV);
    if (py) addEnv(py, 'workspace', path.basename(process.env.VIRTUAL_ENV), process.env.VIRTUAL_ENV, false);
  }

  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';

  // 3. Poetry standard virtualenvs directories
  const poetryDirs =
    process.platform === 'win32'
      ? [
          path.join(localAppData, 'pypoetry', 'Cache', 'virtualenvs'),
          path.join(appData, 'pypoetry', 'virtualenvs'),
          path.join(home, '.cache', 'pypoetry', 'virtualenvs'),
        ]
      : process.platform === 'darwin'
        ? [
            process.env.POETRY_VIRTUALENVS_PATH || '',
            path.join(home, 'Library', 'Caches', 'pypoetry', 'virtualenvs'),
          ].filter(Boolean)
        : [
            process.env.POETRY_VIRTUALENVS_PATH || '',
            process.env.XDG_CACHE_HOME ? path.join(process.env.XDG_CACHE_HOME, 'pypoetry', 'virtualenvs') : '',
            path.join(home, '.cache', 'pypoetry', 'virtualenvs'),
          ].filter(Boolean);

  for (const pDir of poetryDirs) {
    if (!pDir || !fs.existsSync(pDir)) continue;
    try {
      for (const d of fs.readdirSync(pDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const full = path.join(pDir, d.name);
        const py = getPythonBinInDir(full);
        if (py) addEnv(py, 'poetry', d.name, full, false);
      }
    } catch {
      // skip
    }
  }

  // 4. Pipenv / virtualenvwrapper (~/.virtualenvs & WORKON_HOME)
  const pipenvDirs = [path.join(home, '.virtualenvs'), process.env.WORKON_HOME || ''].filter(Boolean);
  for (const vDir of pipenvDirs) {
    if (!fs.existsSync(vDir)) continue;
    try {
      for (const d of fs.readdirSync(vDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const full = path.join(vDir, d.name);
        const py = getPythonBinInDir(full);
        if (py) addEnv(py, 'pipenv', d.name, full, false);
      }
    } catch {
      // skip
    }
  }

  // 5. Conda / Miniconda / Anaconda / Miniforge
  const condaRoots = [
    process.env.CONDA_PREFIX || '',
    path.join(home, 'miniconda3'),
    path.join(home, 'anaconda3'),
    path.join(home, 'miniforge3'),
    path.join(home, 'mambaforge'),
    ...(process.platform === 'win32'
      ? [
          localAppData ? path.join(localAppData, 'miniconda3') : '',
          localAppData ? path.join(localAppData, 'anaconda3') : '',
          'C:\\ProgramData\\miniconda3',
          'C:\\ProgramData\\anaconda3',
        ]
      : ['/opt/conda', '/opt/miniconda3', '/opt/anaconda3', '/opt/miniforge3']),
  ].filter(Boolean);

  for (const cRoot of condaRoots) {
    if (!fs.existsSync(cRoot)) continue;
    const basePy = getPythonBinInDir(cRoot);
    if (basePy) addEnv(basePy, 'conda', `conda:${path.basename(cRoot)}`, cRoot, false);

    const envsSub = path.join(cRoot, 'envs');
    if (fs.existsSync(envsSub)) {
      try {
        for (const d of fs.readdirSync(envsSub, { withFileTypes: true })) {
          if (!d.isDirectory()) continue;
          const full = path.join(envsSub, d.name);
          const py = getPythonBinInDir(full);
          if (py) addEnv(py, 'conda', d.name, full, false);
        }
      } catch {
        // skip
      }
    }
  }

  // 6. Pyenv
  const pyenvDirs =
    process.platform === 'win32'
      ? [path.join(home, '.pyenv', 'pyenv-win', 'versions')]
      : [
          process.env.PYENV_ROOT ? path.join(process.env.PYENV_ROOT, 'versions') : '',
          path.join(home, '.pyenv', 'versions'),
        ].filter(Boolean);
  for (const peDir of pyenvDirs) {
    if (!fs.existsSync(peDir)) continue;
    try {
      for (const d of fs.readdirSync(peDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const full = path.join(peDir, d.name);
        const py = getPythonBinInDir(full);
        if (py) addEnv(py, 'pyenv', `pyenv:${d.name}`, full, false);
      }
    } catch {
      // skip
    }
  }

  // 7. System Python binaries from PATH and standard Windows install locations
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const sysBins = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  for (const dir of pathDirs) {
    // Skip Microsoft Store alias stub (WindowsApps\python.exe)
    if (dir.toLowerCase().includes('windowsapps')) continue;
    for (const bin of sysBins) {
      const full = path.join(dir, bin);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          addEnv(full, 'system', undefined, undefined, true);
        }
      } catch {
        // skip
      }
    }
  }

  if (process.platform === 'win32') {
    const winPyBases = [
      process.env.ProgramFiles || 'C:\\Program Files',
      localAppData ? path.join(localAppData, 'Programs', 'Python') : '',
    ].filter(Boolean);
    for (const base of winPyBases) {
      if (!fs.existsSync(base)) continue;
      try {
        for (const d of fs.readdirSync(base, { withFileTypes: true })) {
          if (!d.isDirectory() || !/^python\d+/i.test(d.name)) continue;
          const py = path.join(base, d.name, 'python.exe');
          if (fs.existsSync(py)) addEnv(py, 'system', undefined, undefined, true);
        }
      } catch {
        // skip
      }
    }
  }

  // Determine active environment
  let active: PythonEnvironment | null = null;
  if (customResolvedKey) {
    active = envs.find((e) => normKey(e.pythonPath) === customResolvedKey) || null;
  }
  if (!active) {
    // Priority: workspace venv -> matching poetry venv -> first poetry -> conda -> system
    const wsNameLower = path.basename(workspaceRoot).toLowerCase();
    active =
      envs.find((e) => e.source === 'workspace') ||
      envs.find((e) => e.source === 'poetry' && e.name.toLowerCase().includes(wsNameLower)) ||
      envs.find((e) => e.source === 'system') ||
      envs[0] ||
      null;
  }

  return { environments: envs, active };
}

/** Opens a native OS File or Folder picker dialog on the host machine */
export function browseForPythonOnHost(kind: 'file' | 'folder', initialDir: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const escapedDir = initialDir.replace(/'/g, "''");
      const psScript =
        kind === 'folder'
          ? `
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.TopMost = $true
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Select Python Virtual Environment Folder (e.g. .venv)'
$dlg.SelectedPath = '${escapedDir}'
if ($dlg.ShowDialog($form) -eq 'OK') { Write-Output $dlg.SelectedPath }
$form.Dispose()
`
          : `
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.TopMost = $true
$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = 'Select Python Executable (python.exe)'
$dlg.InitialDirectory = '${escapedDir}'
$dlg.Filter = 'Python Executable (python*.exe)|python*.exe|All files (*.*)|*.*'
if ($dlg.ShowDialog($form) -eq 'OK') { Write-Output $dlg.FileName }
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
      const appleScript =
        kind === 'folder'
          ? 'POSIX path of (choose folder with prompt "Select Python Virtual Environment Folder")'
          : 'POSIX path of (choose file with prompt "Select Python Executable")';
      const child = spawn('osascript', ['-e', appleScript], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', (c) => (out += c.toString('utf8')));
      child.on('exit', () => resolve(out.trim() || null));
      child.on('error', () => resolve(null));
      return;
    }

    const args = kind === 'folder' ? ['--file-selection', '--directory'] : ['--file-selection'];
    if (initialDir) {
      args.push(`--filename=${initialDir.endsWith('/') ? initialDir : initialDir + '/'}`);
    }
    const child = spawn('zenity', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c.toString('utf8')));
    child.on('exit', (code) => {
      if (code === 0 && out.trim()) {
        resolve(out.trim());
        return;
      }
      resolve(null);
    });
    child.on('error', () => {
      // Fallback to kdialog on KDE Plasma desktops
      const kArgs =
        kind === 'folder'
          ? ['--getexistingdirectory', initialDir || os.homedir()]
          : ['--getopenfilename', initialDir || os.homedir()];
      const kChild = spawn('kdialog', kArgs, { stdio: ['ignore', 'pipe', 'ignore'] });
      let kOut = '';
      kChild.stdout.on('data', (c) => (kOut += c.toString('utf8')));
      kChild.on('exit', () => resolve(kOut.trim() || null));
      kChild.on('error', () => resolve(null));
    });
  });
}
