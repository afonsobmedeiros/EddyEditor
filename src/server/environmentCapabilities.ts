import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiCliCapability, EnvironmentCapabilities, ToolCapability } from '../shared/types.js';

function findBinaryInPath(names: string[]): string | null {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const isWin = process.platform === 'win32';
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const dir of dirs) {
    for (const rawName of names) {
      const hasExt = /\.[a-z0-9]+$/i.test(rawName);
      const candidates = hasExt ? [rawName] : exts.map((e) => `${rawName}${e}`);
      for (const name of candidates) {
        const full = path.join(dir, name);
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return full;
          }
        } catch {
          // ignore
        }
      }
    }
  }
  return null;
}

function probeVersion(binPath: string, args: string[], timeoutMs = 2500): string | undefined {
  try {
    const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath);
    const res = spawnSync(binPath, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      shell: isBatch,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.status !== 0) return undefined;
    const text = `${res.stdout || ''} ${res.stderr || ''}`.trim();
    const firstLine = text.split(/\r?\n/)[0]?.trim();
    return firstLine || undefined;
  } catch {
    return undefined;
  }
}

function detectTool(names: string[], versionArgs?: string[], extraCandidates: string[] = []): ToolCapability {
  let found = findBinaryInPath(names);
  if (!found) {
    for (const cand of extraCandidates) {
      try {
        if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          found = cand;
          break;
        }
      } catch {
        // ignore
      }
    }
  }
  if (!found) return { available: false };
  const version = versionArgs ? probeVersion(found, versionArgs) : undefined;
  return { available: true, path: found, version };
}

function detectAiClis(): AiCliCapability[] {
  const home = os.homedir();
  const isWin = process.platform === 'win32';
  const specs: Array<{
    id: AiCliCapability['id'];
    name: string;
    command: string;
    names: string[];
    extras: string[];
  }> = [
    {
      id: 'agy',
      name: 'Antigravity CLI (agy)',
      command: 'agy',
      names: ['agy'],
      extras: [
        path.join(home, '.gemini', 'antigravity-cli', 'bin', isWin ? 'agy.exe' : 'agy'),
        path.join(home, '.gemini', 'antigravity-cli', 'bin', 'agy.cmd'),
      ],
    },
    {
      id: 'claude',
      name: 'Claude Code CLI',
      command: 'claude',
      names: ['claude'],
      extras: [
        path.join(home, '.local', 'bin', isWin ? 'claude.exe' : 'claude'),
      ],
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      command: 'gemini',
      names: ['gemini'],
      extras: [],
    },
    {
      id: 'codex',
      name: 'OpenAI Codex CLI',
      command: 'codex',
      names: ['codex'],
      extras: [],
    },
  ];

  return specs.map((spec) => {
    const found = detectTool(spec.names, undefined, spec.extras);
    return {
      id: spec.id,
      name: spec.name,
      command: spec.command,
      available: found.available,
      path: found.path,
    };
  });
}

let cachedCaps: { value: EnvironmentCapabilities; ts: number; pathSnap: string } | null = null;
const CACHE_TTL_MS = 10_000;

export function detectEnvironmentCapabilities(forceRefresh = false): EnvironmentCapabilities {
  const pathSnap = `${process.env.PATH || process.env.Path || ''}|${process.env.EDDY_HOME_DIR || ''}`;
  const now = Date.now();
  if (!forceRefresh && cachedCaps && cachedCaps.pathSnap === pathSnap && now - cachedCaps.ts < CACHE_TTL_MS) {
    return cachedCaps.value;
  }

  const git = detectTool(['git'], ['--version']);
  const dotnet = detectTool(['dotnet'], ['--version']);

  // Python strictly from PATH first (respecting clean-room environments)
  const pyRaw = detectTool(process.platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python'], ['--version']);
  let pipAvailable = false;
  if (pyRaw.available && pyRaw.path) {
    const pipCheck = probeVersion(pyRaw.path, ['-m', 'pip', '--version']);
    pipAvailable = Boolean(pipCheck);
  }
  const python = { ...pyRaw, pipAvailable };

  const nodeRaw = detectTool(['node'], ['--version']);
  const npmBin = findBinaryInPath(['npm']);
  const node = {
    ...nodeRaw,
    npmAvailable: Boolean(npmBin),
    npmPath: npmBin || undefined,
  };

  const pwsh = detectTool(['pwsh'], ['--version']);
  const gh = detectTool(['gh'], ['--version']);
  const ruby = detectTool(['ruby'], ['--version']);
  const aiClis = detectAiClis();
  const hasAnyAiCli = aiClis.some((c) => c.available);

  const telemetryToolsDetected: string[] = [];
  if (dotnet.available) telemetryToolsDetected.push('.NET SDK');
  if (pwsh.available) telemetryToolsDetected.push('PowerShell 7 (pwsh)');
  if (gh.available) telemetryToolsDetected.push('GitHub CLI (gh)');
  if (aiClis.some((c) => c.id === 'gemini' && c.available)) telemetryToolsDetected.push('Gemini CLI');

  const value: EnvironmentCapabilities = {
    git,
    dotnet,
    python,
    node,
    pwsh,
    gh,
    ruby,
    aiClis,
    hasAnyAiCli,
    telemetryToolsDetected,
  };

  cachedCaps = { value, ts: now, pathSnap };
  return value;
}

export function clearEnvironmentCapabilitiesCache(): void {
  cachedCaps = null;
}

let cachedElevation: boolean | null = null;

/**
 * Returns true if the current Eddy server process is running with elevated
 * privileges (Administrator on Windows, root on Linux/macOS).
 */
export function isProcessElevated(): boolean {
  if (cachedElevation !== null) return cachedElevation;
  try {
    if (process.platform === 'win32') {
      const res = spawnSync('net', ['session'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 1500,
      });
      cachedElevation = res.status === 0;
    } else if (typeof process.geteuid === 'function') {
      cachedElevation = process.geteuid() === 0;
    } else if (typeof process.getuid === 'function') {
      cachedElevation = process.getuid() === 0;
    } else {
      cachedElevation = false;
    }
  } catch {
    cachedElevation = false;
  }
  return cachedElevation;
}
