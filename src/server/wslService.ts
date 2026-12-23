import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface WslDistroInfo {
  name: string;
  state: string;
  version: number;
  isDefault: boolean;
}

export interface WslDiscoveryResult {
  available: boolean;
  distros: WslDistroInfo[];
  error?: string;
}

export function isRunningInsideWsl(): boolean {
  if (process.platform !== 'linux') return false;
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
  try {
    const procVer = fs.readFileSync('/proc/version', 'utf8').toLowerCase();
    return procVer.includes('microsoft') || procVer.includes('wsl');
  } catch {
    return false;
  }
}

export function getCurrentWslDistro(): string | undefined {
  if (!isRunningInsideWsl()) return undefined;
  return process.env.WSL_DISTRO_NAME || 'WSL';
}

/**
 * Parses Windows UNC paths pointing into WSL:
 *   \\wsl$\Ubuntu\home\user\project  -> { distro: 'Ubuntu', linuxPath: '/home/user/project' }
 *   \\wsl.localhost\Ubuntu-22.04\... -> { distro: 'Ubuntu-22.04', linuxPath: '/...' }
 */
export function parseWslUncPath(winPath: string): { distro: string; linuxPath: string } | null {
  const m = winPath.match(/^\\\\(?:wsl\$|wsl\.localhost)\\([^\\]+)(?:\\(.*))?$/i);
  if (!m) return null;
  const distro = m[1];
  const rest = (m[2] || '').replace(/\\/g, '/');
  return {
    distro,
    linuxPath: `/${rest}`,
  };
}

/** Converts a Windows drive path like C:\ToyProjects\EddyEditor to /mnt/c/ToyProjects/EddyEditor */
export function toWslMountPath(winPath: string): string {
  const resolved = path.resolve(winPath);
  const m = resolved.match(/^([A-Za-z]):\\(.*)$/);
  if (!m) return resolved.replace(/\\/g, '/');
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
}

/** Lists installed WSL distributions on Windows via `wsl.exe --list --verbose` */
export function listWslDistros(): Promise<WslDiscoveryResult> {
  if (process.platform !== 'win32') {
    return Promise.resolve({ available: false, distros: [] });
  }
  return new Promise((resolve) => {
    execFile(
      'wsl.exe',
      ['--list', '--verbose'],
      { windowsHide: true, encoding: 'buffer', timeout: 5000 },
      (err, stdoutBuf) => {
        if (err || !stdoutBuf) {
          resolve({
            available: false,
            distros: [],
            error: err ? err.message : 'WSL not available',
          });
          return;
        }
        // wsl.exe outputs UTF-16LE on Windows
        const hasNulls = stdoutBuf.includes(0);
        const text = (hasNulls ? stdoutBuf.toString('utf16le') : stdoutBuf.toString('utf8')).replace(/^\uFEFF/, '');
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trimEnd())
          .filter((l) => l.trim().length > 0);

        const distros: WslDistroInfo[] = [];
        for (let i = 1; i < lines.length; i++) {
          const line = lines[i];
          const isDefault = line.trimStart().startsWith('*');
          const cleaned = line.replace(/^\s*\*\s*/, '').trim();
          const parts = cleaned.split(/\s{2,}/);
          if (parts.length >= 3) {
            distros.push({
              name: parts[0].trim(),
              state: parts[1].trim(),
              version: Number(parts[2].trim()) || 2,
              isDefault,
            });
          }
        }
        resolve({ available: distros.length > 0, distros });
      },
    );
  });
}

/**
 * Launches Eddy's server natively inside a WSL distribution, using the Eddy installation
 * mounted at /mnt/<drive>/... so FS, Git, LSP, Debug, and Terminal run 100% natively on Linux.
 */
export function launchEddyInWsl(opts: {
  distro?: string;
  linuxPath: string;
  extraArgs?: string[];
}): Promise<number> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const eddyCliWin = path.resolve(here, 'cli.js');
  const eddyCliWsl = toWslMountPath(eddyCliWin);

  const wslArgs: string[] = [];
  if (opts.distro) {
    wslArgs.push('-d', opts.distro);
  }
  wslArgs.push('--', 'node', eddyCliWsl, opts.linuxPath, ...(opts.extraArgs || []));

  return new Promise((resolve) => {
    const child = spawn('wsl.exe', wslArgs, {
      stdio: 'inherit',
      windowsHide: false,
    });
    child.on('error', (err) => {
      console.error(`[eddy:wsl] Failed to launch inside WSL: ${err.message}`);
      resolve(1);
    });
    child.on('exit', (code) => {
      resolve(code ?? 0);
    });
  });
}
