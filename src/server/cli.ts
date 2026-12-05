#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserMode } from '../shared/types.js';
import { openInBrowser } from './browser.js';
import { loadConfig } from './config.js';
import { createDebugPlugin } from './debug/index.js';
import { FsService } from './fsService.js';
import { LspManager } from './lspManager.js';
import { startEddyServer } from './server.js';
import { TerminalManager } from './terminalManager.js';

interface ParsedArgs {
  target: string;
  port?: number;
  browserMode?: BrowserMode;
  browserExe?: string;
  appMode?: boolean;
  userDataDir?: string;
  noOpen: boolean;
  help: boolean;
  version: boolean;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    target: '.',
    noOpen: false,
    help: false,
    version: false,
  };

  let positionalSet = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '-v' || arg === '--version') {
      result.version = true;
    } else if (arg === '--no-open') {
      result.noOpen = true;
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
Eddy — Lightweight, reading-focused web code editor

Usage:
  eddy [directory|file] [options]

Examples:
  eddy .                              Open current directory in configured browser
  eddy ./src/index.ts                 Open workspace with file focused
  eddy . --browser chrome --app       Ignore default browser, open Chrome in app window
  eddy . --no-open --port 4170        Start local server without opening a browser

Options:
  --port <number>            Port to listen on (default: auto)
  --browser <mode|name>      default | custom | none | chrome | edge | brave | firefox
  --browser-exe <path>       Custom browser executable path (implies --browser custom)
  --app / --no-app           Open Chromium browser in dedicated --app window
  --user-data-dir <path>     Isolated browser profile directory
  --no-open                  Do not launch a browser automatically
  -v, --version              Show version
  -h, --help                 Show this help
`.trim());
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    process.exit(0);
  }

  if (args.version) {
    console.log('eddy 0.1.0');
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

  const instance = await startEddyServer({
    workspaceRoot,
    initialFile,
    config,
    port: args.port,
    fsHooks: fsService.toServerHooks(),
    terminalHooks: terminalManager.toServerHooks(),
    lspHooks: lspManager.toServerHooks(),
    debugHooks: debugPlugin,
  });

  fsService.attachBroadcast(instance.broadcast);
  terminalManager.attachBroadcast(instance.broadcast);
  lspManager.attachBroadcast(instance.broadcast);
  debugPlugin.attachBroadcast(instance.broadcast);

  console.log(`[eddy] Workspace : ${workspaceRoot}`);
  console.log(`[eddy] Local URL : ${instance.url}`);

  if (!args.noOpen && config.server.openOnStart) {
    const launch = openInBrowser(instance.url, config.browser);
    console.log(`[eddy] Browser   : ${launch.detail}`);
  } else {
    console.log('[eddy] Browser   : skipped (--no-open or openOnStart=false)');
  }

  console.log('[eddy] Press Ctrl+C to stop.');

  const shutdown = async () => {
    console.log('\n[eddy] Shutting down...');
    await instance.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[eddy] Fatal error:', err);
  process.exit(1);
});
