import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DebugAdapterDefinition, DetectedDebugAdapter } from '../../shared/debugTypes.js';
import { discoverPythonEnvironments } from '../pythonEnv.js';

export const BUILTIN_DEBUG_ADAPTERS: DebugAdapterDefinition[] = [
  {
    id: 'debugpy',
    languageId: 'python',
    name: 'Python (debugpy)',
    transport: 'stdio',
    command: 'python',
    args: ['-m', 'debugpy.adapter'],
    builtIn: true,
    installHint: 'pip install debugpy',
  },
  {
    id: 'node-inspector',
    languageId: 'javascript',
    name: 'Node.js Inspector (Built-in)',
    transport: 'builtin-node',
    command: process.execPath,
    args: [],
    builtIn: true,
    installHint: 'Built into Node.js runtime',
  },
  {
    id: 'node-inspector-ts',
    languageId: 'typescript',
    name: 'Node.js Inspector TS (Built-in)',
    transport: 'builtin-node',
    command: process.execPath,
    args: [],
    builtIn: true,
    installHint: 'Built into Node.js 22+ runtime',
  },
  {
    id: 'netcoredbg',
    languageId: 'csharp',
    name: '.NET Core Debugger (netcoredbg)',
    transport: 'stdio',
    command: 'netcoredbg',
    args: ['--interpreter=vscode'],
    builtIn: true,
    installHint: 'Install Samsung netcoredbg (MIT) into ~/.eddy/tools/netcoredbg/ or PATH',
  },
  {
    id: 'rdbg',
    languageId: 'ruby',
    name: 'Ruby Debugger (rdbg)',
    transport: 'tcp',
    command: 'rdbg',
    args: [],
    builtIn: true,
    installHint: 'Install Ruby 3.1+ and run: gem install debug',
  },
];

function findExecutableOnPath(cmd: string, extraDirs: string[] = []): string | null {
  if (!cmd) return null;
  if (path.isAbsolute(cmd) || cmd.includes(path.sep) || cmd.includes('/')) {
    return fs.existsSync(cmd) ? cmd : null;
  }

  const isWin = process.platform === 'win32';
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const searchDirs = [...extraDirs, ...pathDirs];

  for (const dir of searchDirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd.endsWith(ext) ? cmd : `${cmd}${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function getNetcoredbgExtraDirs(): string[] {
  const home = os.homedir();
  return [
    path.join(home, '.eddy', 'tools', 'netcoredbg'),
    path.join(home, '.local', 'share', 'netcoredbg'),
    'C:\\Program Files\\netcoredbg',
    'C:\\tools\\netcoredbg',
  ];
}

function getRubyExtraDirs(): string[] {
  const dirs: string[] = [];
  if (process.platform === 'win32') {
    for (const ver of ['40', '35', '34', '33', '32', '31']) {
      dirs.push(`C:\\Ruby${ver}-x64\\bin`, `C:\\Ruby${ver}\\bin`);
    }
    try {
      const rootEntries = fs.readdirSync('C:\\', { withFileTypes: true });
      for (const e of rootEntries) {
        if (e.isDirectory() && /^Ruby\d/i.test(e.name)) {
          const bin = path.join('C:\\', e.name, 'bin');
          if (!dirs.includes(bin)) dirs.push(bin);
        }
      }
    } catch {
      // ignore
    }
  }
  return dirs;
}

export function checkPythonHasDebugpy(pythonExe: string): boolean {
  try {
    execFileSync(pythonExe, ['-c', 'import debugpy'], {
      stdio: 'ignore',
      timeout: 3000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

export function resolvePythonForDebugpy(
  workspaceRoot: string,
  configuredPythonPath = 'auto',
): { adapterPython: string | null; targetPython: string | null } {
  const { environments, active } = discoverPythonEnvironments(workspaceRoot, configuredPythonPath);
  const targetPython = active?.pythonPath || environments[0]?.pythonPath || findExecutableOnPath('python') || null;

  // Prefer running debugpy.adapter from the active venv if it has debugpy; otherwise fall back to any detected python that has debugpy!
  if (targetPython && checkPythonHasDebugpy(targetPython)) {
    return { adapterPython: targetPython, targetPython };
  }
  for (const env of environments) {
    if (env.pythonPath !== targetPython && checkPythonHasDebugpy(env.pythonPath)) {
      return { adapterPython: env.pythonPath, targetPython: targetPython || env.pythonPath };
    }
  }
  const pathPy = findExecutableOnPath('python') || findExecutableOnPath('python3');
  if (pathPy && checkPythonHasDebugpy(pathPy)) {
    return { adapterPython: pathPy, targetPython: targetPython || pathPy };
  }
  return { adapterPython: null, targetPython };
}

export function mergeDebugAdapterDefinitions(userAdapters: DebugAdapterDefinition[] = []): DebugAdapterDefinition[] {
  const byId = new Map<string, DebugAdapterDefinition>();
  for (const def of BUILTIN_DEBUG_ADAPTERS) {
    byId.set(def.id, { ...def, args: [...def.args] });
  }
  for (const u of userAdapters) {
    if (!u || !u.id || !u.languageId) continue;
    const existing = byId.get(u.id);
    byId.set(u.id, {
      ...(existing || {}),
      ...u,
      args: Array.isArray(u.args) ? u.args : existing?.args || [],
    });
  }
  return Array.from(byId.values());
}

export function detectDebugAdapters(
  workspaceRoot: string,
  userAdapters: DebugAdapterDefinition[] = [],
  configuredPythonPath = 'auto',
): DetectedDebugAdapter[] {
  const defs = mergeDebugAdapterDefinitions(userAdapters);
  let cachedPyResult: { adapterPython: string | null; targetPython: string | null } | null = null;

  return defs.map((def) => {
    if (def.transport === 'builtin-node') {
      return {
        ...def,
        detected: true,
        resolvedPath: def.command || process.execPath,
      };
    }

    if (def.id === 'debugpy' && (def.command === 'python' || def.command === 'python3')) {
      if (!cachedPyResult) {
        cachedPyResult = resolvePythonForDebugpy(workspaceRoot, configuredPythonPath);
      }
      return {
        ...def,
        detected: Boolean(cachedPyResult.adapterPython),
        resolvedPath: cachedPyResult.adapterPython || undefined,
      };
    }

    const extraDirs =
      def.languageId === 'csharp'
        ? getNetcoredbgExtraDirs()
        : def.languageId === 'ruby'
          ? getRubyExtraDirs()
          : [];

    const resolved = findExecutableOnPath(def.command, extraDirs);
    return {
      ...def,
      detected: Boolean(resolved),
      resolvedPath: resolved || undefined,
    };
  });
}

export function findRubyExecutable(): string | null {
  return findExecutableOnPath('ruby', getRubyExtraDirs());
}
