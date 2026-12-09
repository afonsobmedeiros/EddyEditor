#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserMode } from '../shared/types.js';
import { createAiPlugin } from './ai/index.js';
import { openInBrowser } from './browser.js';
import { loadConfig } from './config.js';
import { createDebugPlugin } from './debug/index.js';
import { FsService } from './fsService.js';
import { createGitPlugin } from './git/index.js';
import { createJiraPlugin } from './jira/index.js';
import { runJiraCli } from './jira/jiraCli.js';
import { LspManager } from './lspManager.js';
import { startEddyServer } from './server.js';
import { TerminalManager } from './terminalManager.js';
import { startTrayIcon } from './tray.js';

const EDDY_VERSION = '0.3.0-beta.1';

interface ParsedArgs {
  target: string;
  port?: number;
  browserMode?: BrowserMode;
  browserExe?: string;
  appMode?: boolean;
  userDataDir?: string;
  noOpen: boolean;
  noTray: boolean;
  keepAlive: boolean;
  help: boolean;
  version: boolean;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    target: '.',
    noOpen: false,
    noTray: false,
    keepAlive: false,
    help: false,
    version: false,
  };

  let positionalSet = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const modeMatch = arg.match(/^(?:--)?mode=(app|browser)$/i);
    if (modeMatch) {
      result.appMode = modeMatch[1].toLowerCase() === 'app';
    } else if (arg === '--mode' && argv[i + 1]) {
      const val = argv[++i].toLowerCase();
      if (val === 'app') result.appMode = true;
      else if (val === 'browser') result.appMode = false;
    } else if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '-v' || arg === '--version') {
      result.version = true;
    } else if (arg === '--no-open') {
      result.noOpen = true;
    } else if (arg === '--no-tray') {
      result.noTray = true;
    } else if (arg === '--keep-alive') {
      result.keepAlive = true;
    } else if (arg === '--app') {
      result.appMode = true;
    } else if (arg === '--no-app') {
      result.appMode = false;
    } else if (arg === '--port' && argv[i + 1]) {
      result.port = Number(argv[++i]);
    } else if (arg === '--browser' && argv[i + 1]) {
      const val = argv[++i];
      if (val === 'default' || val === 'custom' || val === 'none') {
        result.browserMode = val;
      } else {
        // Convenience: `eddy . --browser chrome` sets custom mode + exe
        result.browserMode = 'custom';
        result.browserExe = val;
      }
    } else if (arg === '--browser-exe' && argv[i + 1]) {
      result.browserMode = 'custom';
      result.browserExe = argv[++i];
    } else if (arg === '--user-data-dir' && argv[i + 1]) {
      result.userDataDir = argv[++i];
    } else if (!arg.startsWith('-') && !positionalSet) {
      result.target = arg;
      positionalSet = true;
    }
  }

  return result;
}

function printHelp() {
  console.log(`
Eddy v${EDDY_VERSION} — Lightweight, reading-focused web code editor

Usage:
  eddy [directory|file] [mode=app|mode=browser] [options]
  eddy jira <action> [args] [options]

Examples:
  eddy .                              Open current directory in dedicated App window (default)
  eddy . mode=app                     Explicitly open in dedicated App window
  eddy . mode=browser                 Open in a regular browser tab
  eddy ./src/index.ts                 Open workspace with file focused
  eddy . --browser chrome             Launch using Chrome in App mode
  eddy . --no-open --port 4170        Start local server without opening a browser
  eddy jira list --mine --open        List your open Jira tasks from the CLI
  eddy jira view PROJ-123             Inspect a Jira issue from the CLI
  eddy jira help                      Show all Jira CLI actions

Options:
  mode=app | mode=browser    Launch mode (default: mode=app)
  --mode <app|browser>       Same as mode=app / mode=browser
  --app / --no-app           Alias for mode=app / mode=browser
  --port <number>            Port to listen on (default: auto)
  --browser <mode|name>      default | custom | none | chrome | edge | brave | firefox
  --browser-exe <path>       Custom browser executable path (implies --browser custom)
  --user-data-dir <path>     Isolated browser profile directory
  --no-open                  Do not launch a browser automatically
  --no-tray                  Disable system tray icon on Windows
  --keep-alive               Keep server running in background after closing the editor window
  -v, --version              Show version
  -h, --help                 Show this help
`.trim());
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] && rawArgs[0].toLowerCase() === 'jira') {
    const exitCode = await runJiraCli(rawArgs.slice(1));
    process.exit(exitCode);
  }

  const args = parseCliArgs(rawArgs);

  if (args.help) {
    printHelp();
    process.exit(0);
  }

  if (args.version) {
    console.log(`eddy ${EDDY_VERSION}`);
    process.exit(0);
  }

  const resolvedTarget = path.resolve(process.cwd(), args.target);
  if (!fs.existsSync(resolvedTarget)) {
    console.error(`[eddy] Path does not exist: ${resolvedTarget}`);
    process.exit(1);
  }

  const stat = fs.statSync(resolvedTarget);
  const workspaceRoot = stat.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);
  const initialFile = stat.isFile() ? path.basename(resolvedTarget) : undefined;

  const config = loadConfig(workspaceRoot);

  // Apply CLI overrides (in-memory only)
  if (args.browserMode) config.browser.mode = args.browserMode;
  if (args.browserExe) config.browser.customExecutable = args.browserExe;
  if (args.appMode !== undefined) config.browser.appMode = args.appMode;
  if (args.userDataDir) config.browser.userDataDir = args.userDataDir;

  const fsService = new FsService(workspaceRoot, config);
  const terminalManager = new TerminalManager(workspaceRoot, config);
  const lspManager = new LspManager(workspaceRoot, config);
  const debugPlugin = createDebugPlugin(workspaceRoot, config);
  const aiPlugin = createAiPlugin(workspaceRoot, config);
  const gitPlugin = createGitPlugin(workspaceRoot);
  const jiraPlugin = createJiraPlugin(workspaceRoot, config);

  const shouldShutdownOnClose =
    !args.noOpen && !args.keepAlive && config.server.shutdownOnClose !== false;

  let shutdownHandler: ((reason?: string) => Promise<void>) | null = null;

  const instance = await startEddyServer({
    workspaceRoot,
    initialFile,
    config,
    port: args.port,
    fsHooks: fsService.toServerHooks(),
    terminalHooks: terminalManager.toServerHooks(),
    lspHooks: lspManager.toServerHooks(),
    debugHooks: debugPlugin,
    aiHooks: aiPlugin,
    gitHooks: gitPlugin,
    jiraHooks: jiraPlugin,
    onAllClientsDisconnected: shouldShutdownOnClose
      ? () => {
          void shutdownHandler?.('Editor window closed');
        }
      : undefined,
  });

  fsService.attachBroadcast(instance.broadcast);
  terminalManager.attachBroadcast(instance.broadcast);
  lspManager.attachBroadcast(instance.broadcast);
  debugPlugin.attachBroadcast(instance.broadcast);
  aiPlugin.attachBroadcast(instance.broadcast);

  let shuttingDown = false;
  let trayHandle: ReturnType<typeof startTrayIcon> | null = null;

  const shutdown = async (reason?: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(reason ? `\n[eddy] ${reason} — shutting down...` : '\n[eddy] Shutting down...');
    if (trayHandle) {
      await trayHandle.dispose();
    }
    await instance.close();
    process.exit(0);
  };
  shutdownHandler = shutdown;

  if (!args.noTray && process.platform === 'win32') {
    trayHandle = startTrayIcon({
      workspaceName: path.basename(workspaceRoot) || workspaceRoot,
      url: instance.url,
      onOpenApp: () => {
        openInBrowser(instance.url, { ...config.browser, appMode: true });
      },
      onOpenBrowser: () => {
        openInBrowser(instance.url, { ...config.browser, appMode: false });
      },
      onQuit: () => {
        void shutdown();
      },
    });
  }

  const launchModeLabel = config.browser.appMode ? 'app' : 'browser';
  console.log(`[eddy] Version   : ${EDDY_VERSION}`);
  console.log(`[eddy] Workspace : ${workspaceRoot}`);
  console.log(`[eddy] Local URL : ${instance.url}`);
  console.log(`[eddy] Mode      : ${launchModeLabel}`);

  if (!args.noOpen && config.server.openOnStart) {
    const launch = openInBrowser(instance.url, config.browser);
    console.log(`[eddy] Browser   : ${launch.detail}`);
  } else {
    console.log('[eddy] Browser   : skipped (--no-open or openOnStart=false)');
  }

  if (trayHandle?.active) {
    console.log('[eddy] Tray      : active in Windows notification area');
  }

  console.log('[eddy] Press Ctrl+C to stop (or right-click tray icon -> Quit Eddy).');

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((err) => {
  console.error('[eddy] Fatal error:', err);
  process.exit(1);
});
