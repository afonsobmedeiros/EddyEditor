import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface TrayOptions {
  workspaceName: string;
  url: string;
  onOpenApp: () => void;
  onOpenBrowser: () => void;
  onQuit: () => void;
}

export interface TrayHandle {
  active: boolean;
  iconPath: string | null;
  dispose: () => Promise<void>;
}

function resolveIconPath(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../assets/eddy.ico'),
    path.resolve(__dirname, '../public/favicon.ico'),
    path.resolve(__dirname, '../../public/favicon.ico'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function escapePsSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

function truncateTooltip(value: string, maxLen = 62): string {
  if (value.length <= maxLen) return value;
  return value.slice(0, maxLen - 1) + '…';
}

/**
 * Starts a lightweight Windows System Tray (NotifyIcon) icon while Eddy is running.
 * Uses built-in PowerShell WinForms with zero native npm dependencies.
 * Automatically removes the tray icon cleanly on dispose or if the parent Node process exits.
 */
export function startTrayIcon(options: TrayOptions): TrayHandle {
  if (process.platform !== 'win32') {
    return {
      active: false,
      iconPath: null,
      dispose: async () => {},
    };
  }

  const iconPath = resolveIconPath();
  const stopFile = path.join(
    os.tmpdir(),
    `eddy-tray-${process.pid}-${crypto.randomBytes(4).toString('hex')}.stop`,
  );

  const tooltip = truncateTooltip(`Eddy — ${options.workspaceName}`);
  const headerLabel = truncateTooltip(`Eddy — ${options.workspaceName}`, 48);

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$parentPid = ${process.pid}
$iconPath = '${escapePsSingleQuoted(iconPath || '')}'
$stopFile = '${escapePsSingleQuoted(stopFile)}'
$appUrl = '${escapePsSingleQuoted(options.url)}'

$notify = New-Object System.Windows.Forms.NotifyIcon
if ($iconPath -and (Test-Path -LiteralPath $iconPath)) {
  try {
    $notify.Icon = New-Object System.Drawing.Icon($iconPath)
  } catch {
    $notify.Icon = [System.Drawing.SystemIcons]::Application
  }
} else {
  $notify.Icon = [System.Drawing.SystemIcons]::Application
}
$notify.Text = '${escapePsSingleQuoted(tooltip)}'

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$headerItem = New-Object System.Windows.Forms.ToolStripMenuItem('${escapePsSingleQuoted(headerLabel)}')
$headerItem.Enabled = $false
[void]$menu.Items.Add($headerItem)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$openAppItem = New-Object System.Windows.Forms.ToolStripMenuItem('Open Eddy (App)')
$openAppItem.Add_Click({
  [Console]::Out.WriteLine('EDDY_TRAY:OPEN_APP')
  [Console]::Out.Flush()
})
[void]$menu.Items.Add($openAppItem)

$openBrowserItem = New-Object System.Windows.Forms.ToolStripMenuItem('Open in Browser')
$openBrowserItem.Add_Click({
  [Console]::Out.WriteLine('EDDY_TRAY:OPEN_BROWSER')
  [Console]::Out.Flush()
})
[void]$menu.Items.Add($openBrowserItem)

$copyUrlItem = New-Object System.Windows.Forms.ToolStripMenuItem('Copy Local URL')
$copyUrlItem.Add_Click({
  try {
    [System.Windows.Forms.Clipboard]::SetText($appUrl)
  } catch {}
})
[void]$menu.Items.Add($copyUrlItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$cleanupAndExit = {
  try { $timer.Stop(); $timer.Dispose() } catch {}
  try { $notify.Visible = $false; $notify.Dispose() } catch {}
  try { $menu.Dispose() } catch {}
  [System.Windows.Forms.Application]::ExitThread()
}

$quitItem = New-Object System.Windows.Forms.ToolStripMenuItem('Quit Eddy')
$quitItem.Add_Click({
  [Console]::Out.WriteLine('EDDY_TRAY:QUIT')
  [Console]::Out.Flush()
  & $cleanupAndExit
})
[void]$menu.Items.Add($quitItem)

$notify.ContextMenuStrip = $menu
$notify.Add_DoubleClick({
  [Console]::Out.WriteLine('EDDY_TRAY:OPEN_APP')
  [Console]::Out.Flush()
})

$script:tickCount = 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 250
$timer.Add_Tick({
  $script:tickCount++
  if ([System.IO.File]::Exists($stopFile)) {
    & $cleanupAndExit
    return
  }
  if (($script:tickCount % 4) -eq 0) {
    $parentAlive = Get-Process -Id $parentPid -ErrorAction SilentlyContinue
    if (-not $parentAlive) {
      & $cleanupAndExit
    }
  }
})
$timer.Start()

$notify.Visible = $true
[Console]::Out.WriteLine('EDDY_TRAY:READY')
[Console]::Out.Flush()

[System.Windows.Forms.Application]::Run()
`.trim();

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

  let child: ChildProcess | null = null;
  let exited = false;
  let disposed = false;

  try {
    child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-STA',
        '-EncodedCommand',
        encoded,
      ],
      {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      },
    );
  } catch {
    return {
      active: false,
      iconPath,
      dispose: async () => {},
    };
  }

  let stdoutBuf = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    let idx: number;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line === 'EDDY_TRAY:OPEN_APP') {
        options.onOpenApp();
      } else if (line === 'EDDY_TRAY:OPEN_BROWSER') {
        options.onOpenBrowser();
      } else if (line === 'EDDY_TRAY:QUIT') {
        options.onQuit();
      }
    }
  });

  child.on('exit', () => {
    exited = true;
    try {
      if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
    } catch {
      // ignore
    }
  });

  child.on('error', () => {
    exited = true;
  });

  const dispose = async () => {
    if (disposed) return;
    disposed = true;

    if (!child || exited) {
      try {
        if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
      } catch {
        // ignore
      }
      return;
    }

    // Signal graceful WinForms cleanup so the tray icon vanishes immediately
    try {
      fs.writeFileSync(stopFile, 'stop', 'utf8');
    } catch {
      // ignore
    }

    await new Promise<void>((resolve) => {
      if (!child || exited) {
        resolve();
        return;
      }
      const timeout = setTimeout(() => {
        try {
          child?.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 1000);

      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
    });

    try {
      if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
    } catch {
      // ignore
    }
  };

  return {
    active: true,
    iconPath,
    dispose,
  };
}
