import fs from 'node:fs';
import path from 'node:path';
import type { CustomShellProfile, ShellProfile } from '../shared/types.js';

function findInPath(binaryName: string): string | null {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, binaryName);
    if (fs.existsSync(candidate)) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // skip
      }
    }
  }
  return null;
}

function firstExisting(candidates: Array<string | null | undefined>): string | null {
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      // skip
    }
  }
  return null;
}

export function detectInstalledShells(customProfiles: CustomShellProfile[] = []): ShellProfile[] {
  const profiles: ShellProfile[] = [];

  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';

    const pwsh = firstExisting([
      findInPath('pwsh.exe'),
      path.join(progFiles, 'PowerShell', '7', 'pwsh.exe'),
      path.join(progFiles, 'PowerShell', '7-preview', 'pwsh.exe'),
    ]);
    if (pwsh) {
      profiles.push({
        id: 'pwsh',
        name: 'PowerShell 7',
        path: pwsh,
        args: ['-NoLogo'],
        detected: true,
      });
    }

    const winPs = firstExisting([
      path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      findInPath('powershell.exe'),
    ]);
    if (winPs) {
      profiles.push({
        id: 'powershell',
        name: 'Windows PowerShell',
        path: winPs,
        args: ['-NoLogo'],
        detected: true,
      });
    }

    const cmd = firstExisting([
      process.env.COMSPEC,
      path.join(sysRoot, 'System32', 'cmd.exe'),
    ]);
    if (cmd) {
      profiles.push({
        id: 'cmd',
        name: 'Command Prompt (CMD)',
        path: cmd,
        args: [],
        detected: true,
      });
    }

    const gitBash = firstExisting([
      path.join(progFiles, 'Git', 'bin', 'bash.exe'),
      path.join(progFiles, 'Git', 'usr', 'bin', 'bash.exe'),
      path.join(progFilesX86, 'Git', 'bin', 'bash.exe'),
      localAppData ? path.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe') : null,
    ]);
    if (gitBash) {
      profiles.push({
        id: 'git-bash',
        name: 'Git Bash',
        path: gitBash,
        args: ['--login', '-i'],
        detected: true,
      });
    }

    const wsl = firstExisting([
      path.join(sysRoot, 'System32', 'wsl.exe'),
      findInPath('wsl.exe'),
    ]);
    if (wsl) {
      profiles.push({
        id: 'wsl',
        name: 'WSL',
        path: wsl,
        args: [],
        detected: true,
      });
    }

    const nu = firstExisting([
      findInPath('nu.exe'),
      localAppData ? path.join(localAppData, 'Programs', 'nu', 'bin', 'nu.exe') : null,
    ]);
    if (nu) {
      profiles.push({
        id: 'nushell',
        name: 'Nushell',
        path: nu,
        args: [],
        detected: true,
      });
    }
  } else {
    const unixCandidates: Array<{ id: string; name: string; bins: string[]; args: string[] }> = [
      { id: 'zsh', name: 'Zsh', bins: ['/bin/zsh', '/usr/bin/zsh', '/opt/homebrew/bin/zsh'], args: ['-l'] },
      { id: 'bash', name: 'Bash', bins: ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash'], args: ['-l'] },
      { id: 'fish', name: 'Fish', bins: ['/usr/bin/fish', '/opt/homebrew/bin/fish', '/usr/local/bin/fish'], args: [] },
      { id: 'pwsh', name: 'PowerShell', bins: ['/usr/bin/pwsh', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh'], args: ['-NoLogo'] },
      { id: 'nu', name: 'Nushell', bins: ['/usr/bin/nu', '/opt/homebrew/bin/nu', '/usr/local/bin/nu'], args: [] },
      { id: 'sh', name: 'POSIX sh', bins: ['/bin/sh'], args: [] },
    ];

    const envShell = process.env.SHELL;
    if (envShell && fs.existsSync(envShell)) {
      const base = path.basename(envShell);
      profiles.push({
        id: `default-${base}`,
        name: `${base} (default)`,
        path: envShell,
        args: base === 'bash' || base === 'zsh' ? ['-l'] : [],
        detected: true,
      });
    }

    for (const c of unixCandidates) {
      const found = firstExisting([...c.bins, findInPath(c.id)]);
      if (found && !profiles.some((p) => p.path === found)) {
        profiles.push({
          id: c.id,
          name: c.name,
          path: found,
          args: c.args,
          detected: true,
        });
      }
    }
  }

  for (const custom of customProfiles) {
    if (!custom?.id || !custom?.path) continue;
    profiles.push({
      id: custom.id,
      name: custom.name || custom.id,
      path: custom.path,
      args: custom.args || [],
      detected: fs.existsSync(custom.path) || Boolean(findInPath(custom.path)),
      isCustom: true,
    });
  }

  return profiles;
}
