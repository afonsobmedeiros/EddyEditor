import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { BrowserConfig } from '../shared/types.js';
import { getCurrentWslDistro, isRunningInsideWsl } from './wslService.js';

export interface DetectedBrowser {
  id: string;
  name: string;
  executable: string;
  supportsAppMode: boolean;
}

const WINDOWS_BROWSER_CANDIDATES: Array<{
  id: string;
  name: string;
  supportsAppMode: boolean;
  paths: string[];
}> = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    supportsAppMode: true,
    paths: [
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['LOCALAPPDATA'] || '', 'Google\\Chrome\\Application\\chrome.exe'),
    ],
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    supportsAppMode: true,
    paths: [
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ],
  },
  {
    id: 'brave',
    name: 'Brave',
    supportsAppMode: true,
    paths: [
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
      path.join(process.env['LOCALAPPDATA'] || '', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
    ],
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    supportsAppMode: true,
    paths: [
      path.join(process.env['LOCALAPPDATA'] || '', 'Vivaldi\\Application\\vivaldi.exe'),
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Vivaldi\\Application\\vivaldi.exe'),
    ],
  },
  {
    id: 'firefox',
    name: 'Mozilla Firefox',
    supportsAppMode: false,
    paths: [
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Mozilla Firefox\\firefox.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Mozilla Firefox\\firefox.exe'),
    ],
  },
];

export function detectInstalledBrowsers(): DetectedBrowser[] {
  const detected: DetectedBrowser[] = [];
  if (process.platform === 'win32') {
    for (const candidate of WINDOWS_BROWSER_CANDIDATES) {
      for (const p of candidate.paths) {
        if (p && fs.existsSync(p)) {
          detected.push({
            id: candidate.id,
            name: candidate.name,
            executable: p,
            supportsAppMode: candidate.supportsAppMode,
          });
          break;
        }
      }
    }
  } else if (process.platform === 'darwin') {
    const macCandidates: Array<{ id: string; name: string; supportsAppMode: boolean; appPath: string }> = [
      { id: 'chrome', name: 'Google Chrome', supportsAppMode: true, appPath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { id: 'edge', name: 'Microsoft Edge', supportsAppMode: true, appPath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { id: 'brave', name: 'Brave', supportsAppMode: true, appPath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
      { id: 'firefox', name: 'Mozilla Firefox', supportsAppMode: false, appPath: '/Applications/Firefox.app/Contents/MacOS/firefox' },
    ];
    for (const c of macCandidates) {
      if (fs.existsSync(c.appPath)) {
        detected.push({ id: c.id, name: c.name, executable: c.appPath, supportsAppMode: c.supportsAppMode });
      }
    }
  } else {
    const linuxCandidates: Array<{ id: string; name: string; supportsAppMode: boolean; bins: string[] }> = [
      {
        id: 'chrome',
        name: 'Google Chrome',
        supportsAppMode: true,
        bins: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'],
      },
      {
        id: 'chromium',
        name: 'Chromium',
        supportsAppMode: true,
        bins: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/var/lib/flatpak/exports/bin/org.chromium.Chromium'],
      },
      {
        id: 'edge',
        name: 'Microsoft Edge',
        supportsAppMode: true,
        bins: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/var/lib/flatpak/exports/bin/com.microsoft.Edge'],
      },
      {
        id: 'brave',
        name: 'Brave',
        supportsAppMode: true,
        bins: ['/usr/bin/brave-browser', '/snap/bin/brave', '/var/lib/flatpak/exports/bin/com.brave.Browser'],
      },
      {
        id: 'firefox',
        name: 'Mozilla Firefox',
        supportsAppMode: false,
        bins: ['/usr/bin/firefox', '/snap/bin/firefox', '/var/lib/flatpak/exports/bin/org.mozilla.firefox'],
      },
    ];
    for (const c of linuxCandidates) {
      for (const b of c.bins) {
        if (fs.existsSync(b)) {
          detected.push({ id: c.id, name: c.name, executable: b, supportsAppMode: c.supportsAppMode });
          break;
        }
      }
    }
  }
  return detected;
}

function resolveBrowserExecutable(input: string): { executable: string; isFirefox: boolean } {
  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();
  const detected = detectInstalledBrowsers();

  const aliasMap: Record<string, string> = {
    msedge: 'edge',
    'microsoft edge': 'edge',
    'google chrome': 'chrome',
  };
  const targetId = aliasMap[lower] || lower;
  const matched = detected.find((b) => b.id === targetId);
  if (matched) {
    return { executable: matched.executable, isFirefox: matched.id === 'firefox' };
  }

  return {
    executable: trimmed,
    isFirefox: lower.includes('firefox'),
  };
}

export function openInBrowser(url: string, config: BrowserConfig): { launched: boolean; detail: string } {
  if (config.mode === 'none') {
    return { launched: false, detail: 'Browser launch disabled (mode=none)' };
  }

  // Inside WSL: open the Windows host browser (WSL2 forwards 127.0.0.1 automatically!)
  if (isRunningInsideWsl()) {
    const distro = getCurrentWslDistro() || 'WSL';
    if (config.appMode !== false) {
      const winAppBrowsers = [
        '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
        '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe',
        '/mnt/c/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
      ];
      const foundExe = winAppBrowsers.find((p) => fs.existsSync(p));
      if (foundExe) {
        const args = [`--app=${url}`, ...(config.extraArgs || [])];
        const child = spawn(foundExe, args, {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
        return {
          launched: true,
          detail: `Launched Windows app window (${path.basename(foundExe)}) from ${distro}`,
        };
      }
    }
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return {
      launched: true,
      detail: `Opened Windows host browser from ${distro} (localhost forwarded)`,
    };
  }

  // Custom browser mode: ignores OS default browser and launches configured executable directly
  if (config.mode === 'custom' && config.customExecutable.trim()) {
    const { executable, isFirefox } = resolveBrowserExecutable(config.customExecutable);
    const args: string[] = [];

    if (config.userDataDir.trim()) {
      if (isFirefox) {
        args.push('-no-remote', '-profile', config.userDataDir.trim());
      } else {
        args.push(`--user-data-dir=${config.userDataDir.trim()}`);
      }
    }

    if (config.extraArgs?.length) {
      args.push(...config.extraArgs);
    }

    if (config.appMode && !isFirefox) {
      args.push(`--app=${url}`);
    } else {
      args.push(url);
    }

    const child = spawn(executable, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.on('error', (err) => {
      console.error(`[eddy] Failed to launch custom browser "${executable}":`, err.message);
    });
    child.unref();

    return {
      launched: true,
      detail: `Launched custom browser: ${executable}${config.appMode && !isFirefox ? ' (--app)' : ''}`,
    };
  }

  // Default mode: uses the current OS default browser (or appMode via detected Chromium if requested)
  if (config.appMode) {
    const chromium = detectInstalledBrowsers().find((b) => b.supportsAppMode);
    if (chromium) {
      const args = [...(config.extraArgs || [])];
      if (config.userDataDir.trim()) {
        args.push(`--user-data-dir=${config.userDataDir.trim()}`);
      }
      args.push(`--app=${url}`);
      const child = spawn(chromium.executable, args, {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return { launched: true, detail: `Launched app window via ${chromium.name}` };
    }
  }

  if (process.platform === 'win32') {
    const child = spawn('cmd', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } else if (process.platform === 'darwin') {
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } else {
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  }

  return { launched: true, detail: 'Launched OS default browser' };
}
