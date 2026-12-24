#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserMode, WsServerMessage } from '../shared/types.js';
import { createAiPlugin } from './ai/index.js';
import { openInBrowser } from './browser.js';
import { runDoctorCli, runFsCli, runGitCli, runHttpCli } from './cliTools.js';
import { loadConfig } from './config.js';
import { createDebugPlugin } from './debug/index.js';
import {
  getDocumentationContent,
  listDocumentationSections,
  searchDocumentations,
} from './docsService.js';
import { FsService } from './fsService.js';
import { createGitPlugin } from './git/index.js';
import { LspManager } from './lspManager.js';
import { createPluginsPlugin } from './plugins/index.js';
import { runPluginCli, tryDispatchPluginCliCommand } from './plugins/pluginCli.js';
import { startEddyServer, type WorkspaceRuntime, type WorkspaceSwitchOptions } from './server.js';
import { TerminalManager } from './terminalManager.js';
import { startTrayIcon } from './tray.js';
import { resolveDotnetSolutionWorkspace } from './projectDiscovery.js';
import { launchEddyInWsl, parseWslUncPath } from './wslService.js';
import { createDesktopShortcut, recordRecentWorkspace } from './workspaceRegistry.js';
import { tryOpenFileInRunningInstance } from './instanceRegistry.js';
import { runStartupAutoUpdate } from './updates/updateWorker.js';

const EDDY_VERSION = '0.7.0-beta.1';

interface ParsedArgs {
  target: string | null;
  welcome: boolean;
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
    target: null,
    welcome: false,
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
    } else if (arg === '--welcome' || arg === '--home') {
      result.welcome = true;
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

  if (!result.target) {
    result.welcome = true;
  }

  return result;
}

function printHelp() {
  console.log(`
Eddy v${EDDY_VERSION} — Lightweight, reading-focused web code editor

Usage:
  eddy                                Open Welcome Screen (recent folders, open folder, clone repo)
  eddy [directory|file] [mode=app|mode=browser] [options]
  eddy shortcut                       Create a Desktop shortcut opening the Welcome Screen
  eddy doc [list|show|search] [args]  Browse & search Editor + Plugin docs (--json)
  eddy doctor [--json]                Diagnose environment (Node, Git, LSPs, shells, capabilities)
  eddy fs <tree|read|search> [args]   Token-efficient workspace inspection (--lines, --json)
  eddy git <status|diff|branches|ghost> [args] Structured Git & Ghost Repo CLI (--json)
  eddy http <file.http> [--block N]   Execute .http/.rest request blocks from CLI (--json)
  eddy --wsl [distro] <linux-path>    Launch Eddy natively inside WSL (Windows -> WSL bridge)
  eddy plugin <list|create|install|remove|enable|disable|info> [args]
  eddy jira <action> [args] [options]
  eddy <plugin-command> [args]

Examples:
  eddy                                Open Welcome Screen (no default folder required)
  eddy .                              Open current directory in dedicated App window (default)
  eddy . mode=app                     Explicitly open in dedicated App window
  eddy . mode=browser                 Open in a regular browser tab
  eddy ./src/index.ts                 Open workspace with file focused
  eddy . --browser chrome             Launch using Chrome in App mode
  eddy . --no-open --port 4170        Start local server without opening a browser
  eddy shortcut                       Create Eddy Desktop shortcut (Welcome Screen)
  eddy plugin list                    List installed & built-in plugins
  eddy plugin create my-plugin        Scaffold a new full-stack Eddy plugin
  eddy plugin install <path|zip|git>  Install a plugin from folder, .zip, or Git URL
  eddy plugin remove my-plugin        Uninstall a plugin
  eddy jira list --mine --open        List your open Jira tasks from the CLI
  eddy jira view PROJ-123             Inspect a Jira issue from the CLI
  eddy jira help                      Show all Jira CLI actions

Options:
  --welcome / --home         Force Welcome Screen on startup (default when no path is passed)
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
  // Pre-launch auto-update check (only runs when autoUpdate is enabled, never while editor is open)
  if (!rawArgs.includes('--no-update-check')) {
    const bootCfg = loadConfig('');
    if (bootCfg.updates?.autoUpdate || rawArgs.includes('--apply-update')) {
      const installDir = path.resolve(path.dirname(process.argv[1] || ''), '../..');
      let currentVersion = '0.7.0';
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')) as { version?: string };
        if (pkg.version) currentVersion = pkg.version;
      } catch {
        // fallback
      }
      const updRes = await runStartupAutoUpdate({
        currentVersion,
        config: bootCfg,
        installDir,
        cliEntryPath: process.argv[1] || '',
      });
      if (updRes.relaunchRequired) {
        process.exit(0);
      }
    }
  }
  if (rawArgs[0] && (rawArgs[0].toLowerCase() === 'plugin' || rawArgs[0].toLowerCase() === 'plugins')) {
    const exitCode = await runPluginCli(rawArgs.slice(1), process.cwd());
    process.exit(exitCode);
  }
  if (rawArgs[0] && rawArgs[0].toLowerCase() === 'shortcut') {
    const created = await createDesktopShortcut();
    console.log(`[eddy] Desktop shortcut created: ${created.shortcutPath}`);
    process.exit(0);
  }
  if (rawArgs[0] && rawArgs[0].toLowerCase() === 'doctor') {
    const code = await runDoctorCli(rawArgs.slice(1), process.cwd());
    process.exit(code);
  }
  if (rawArgs[0] && rawArgs[0].toLowerCase() === 'fs') {
    const code = await runFsCli(rawArgs.slice(1), process.cwd());
    process.exit(code);
  }
  if (rawArgs[0] && rawArgs[0].toLowerCase() === 'git') {
    const code = await runGitCli(rawArgs.slice(1), process.cwd());
    process.exit(code);
  }
  if (rawArgs[0] && rawArgs[0].toLowerCase() === 'http') {
    const code = await runHttpCli(rawArgs.slice(1), process.cwd());
    process.exit(code);
  }
  if (rawArgs[0] === '--wsl' || rawArgs[0] === 'wsl') {
    const rest = rawArgs.slice(1);
    let distro: string | undefined;
    let linuxPath = '~';
    let extraArgs: string[] = [];
    if (rest.length >= 2 && !rest[0].startsWith('-') && !rest[0].startsWith('/')) {
      distro = rest[0];
      linuxPath = rest[1];
      extraArgs = rest.slice(2);
    } else if (rest.length >= 1 && !rest[0].startsWith('-')) {
      linuxPath = rest[0];
      extraArgs = rest.slice(1);
    }
    const code = await launchEddyInWsl({ distro, linuxPath, extraArgs });
    process.exit(code);
  }
  if (process.platform === 'win32' && rawArgs[0]) {
    const wslUnc = parseWslUncPath(rawArgs[0]);
    if (wslUnc) {
      const code = await launchEddyInWsl({
        distro: wslUnc.distro,
        linuxPath: wslUnc.linuxPath,
        extraArgs: rawArgs.slice(1),
      });
      process.exit(code);
    }
  }
  if (rawArgs[0] && (rawArgs[0].toLowerCase() === 'doc' || rawArgs[0].toLowerCase() === 'docs' || rawArgs[0].toLowerCase() === 'eddydoc')) {
    const subArgs = rawArgs.slice(1);
    const asJson = subArgs.includes('--json');
    const cleanArgs = subArgs.filter((a) => a !== '--json');
    const subCmd = (cleanArgs[0] || 'list').toLowerCase();
    const rest = cleanArgs.slice(1).join(' ').trim();

    if (subCmd === 'show' || subCmd === 'get') {
      const targetId = rest || cleanArgs[1] || '';
      const found = getDocumentationContent(targetId, process.cwd());
      if (!found) {
        console.error(`[eddy doc] Documentation not found: ${targetId}`);
        process.exit(1);
      }
      if (asJson) {
        console.log(JSON.stringify(found, null, 2));
      } else {
        console.log(`# ${found.doc.title} (${found.doc.id})\n`);
        console.log(found.content);
      }
      process.exit(0);
    }

    if (subCmd === 'search' || subCmd === 'find') {
      const results = searchDocumentations(rest, process.cwd());
      if (asJson) {
        console.log(JSON.stringify({ results }, null, 2));
      } else if (results.length === 0) {
        console.log(`No documentation matched "${rest}".`);
      } else {
        for (const r of results) {
          console.log(`[${r.doc.sectionTitle}] ${r.doc.title} (${r.doc.id})`);
          for (const m of r.matches) console.log(`  ${m}`);
        }
      }
      process.exit(0);
    }

    const sections = listDocumentationSections(process.cwd());
    if (asJson) {
      console.log(JSON.stringify({ sections }, null, 2));
    } else {
      for (const sec of sections) {
        console.log(`\n== ${sec.title} (${sec.kind}${sec.pluginVersion ? ` v${sec.pluginVersion}` : ''}) ==`);
        for (const d of sec.docs) {
          console.log(`  - ${d.id}  |  ${d.title} (${d.relPath})`);
        }
      }
    }
    process.exit(0);
  }
  if (
    rawArgs[0] &&
    !rawArgs[0].startsWith('-') &&
    !/^mode=/i.test(rawArgs[0]) &&
    !fs.existsSync(path.resolve(process.cwd(), rawArgs[0]))
  ) {
    const pluginExit = await tryDispatchPluginCliCommand(rawArgs[0], rawArgs.slice(1), process.cwd());
    if (pluginExit !== null) {
      process.exit(pluginExit);
    }
    if (rawArgs[0].toLowerCase() === 'jira') {
      console.error('[eddy] Jira is now an installable plugin. Install it with: eddy plugin install <path-to-eddy-plugin-jira>');
      process.exit(1);
    }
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

  const applyCliOverrides = (cfg: ReturnType<typeof loadConfig>) => {
    if (args.browserMode) cfg.browser.mode = args.browserMode;
    if (args.browserExe) cfg.browser.customExecutable = args.browserExe;
    if (args.appMode !== undefined) cfg.browser.appMode = args.appMode;
    if (args.userDataDir) cfg.browser.userDataDir = args.userDataDir;
    return cfg;
  };

  let broadcastFn: ((msg: WsServerMessage) => void) | null = null;

  const buildRuntime = async (
    rawTarget: string | null,
    switchOpts?: WorkspaceSwitchOptions,
  ): Promise<WorkspaceRuntime> => {
    if (!rawTarget) {
      const cfg = applyCliOverrides(loadConfig(''));
      const deferredBroadcast = (msg: WsServerMessage) => {
        broadcastFn?.(msg);
      };
      // Initialize workspace-independent managers so Settings (Plugins, LSPs, Debug, AI) work seamlessly on the Welcome Screen
      const lspManager = new LspManager('', cfg);
      const debugPlugin = createDebugPlugin('', cfg);
      const aiPlugin = createAiPlugin('', cfg);
      const pluginsPlugin = await createPluginsPlugin('', cfg);
      lspManager.attachBroadcast(deferredBroadcast);
      debugPlugin.attachBroadcast(deferredBroadcast);
      aiPlugin.attachBroadcast(deferredBroadcast);
      pluginsPlugin.setBroadcast(deferredBroadcast);
      return {
        workspaceRoot: '',
        activeSolution: null,
        config: cfg,
        lspHooks: lspManager.toServerHooks(),
        debugHooks: debugPlugin,
        aiHooks: aiPlugin,
        pluginsHooks: pluginsPlugin,
      };
    }

    const resolvedTarget = path.resolve(process.cwd(), rawTarget);
    if (!fs.existsSync(resolvedTarget)) {
      throw new Error(`Path does not exist: ${resolvedTarget}`);
    }
    const stat = fs.statSync(resolvedTarget);
    let workspaceRoot = stat.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);
    let initialFile = stat.isFile() ? path.basename(resolvedTarget) : undefined;
    if (stat.isFile() && !args.noOpen) {
      const delegated = await tryOpenFileInRunningInstance(resolvedTarget);
      if (delegated) {
        process.exit(0);
      }
    }
    let activeSolution: WorkspaceRuntime['activeSolution'] = null;

    // Option A: If opening a .NET Solution (.sln / .slnx), parse its referenced projects and
    // scope the Explorer to those projects while setting workspaceRoot to their common ancestor.
    const explicitProjFile = switchOpts?.projectFile ? path.resolve(switchOpts.projectFile) : null;
    const slnCandidate =
      explicitProjFile && /\.(sln|slnx)$/i.test(explicitProjFile) && fs.existsSync(explicitProjFile)
        ? explicitProjFile
        : stat.isFile() && /\.(sln|slnx)$/i.test(resolvedTarget)
          ? resolvedTarget
          : null;

    if (slnCandidate) {
      const resolvedSln = resolveDotnetSolutionWorkspace(slnCandidate);
      workspaceRoot = resolvedSln.workspaceRoot;
      activeSolution = resolvedSln.solution;
      initialFile = undefined;
    }

    const cfg = applyCliOverrides(loadConfig(workspaceRoot));

    const watchRoots = activeSolution
      ? activeSolution.projects
          .filter((p) => p.exists)
          .map((p) => path.resolve(workspaceRoot, p.dirRelPath))
      : undefined;
    const fsService = new FsService(workspaceRoot, cfg, watchRoots);
    const terminalManager = new TerminalManager(workspaceRoot, cfg);
    const lspManager = new LspManager(workspaceRoot, cfg);
    const debugPlugin = createDebugPlugin(workspaceRoot, cfg);
    const aiPlugin = createAiPlugin(workspaceRoot, cfg);
    const gitPlugin = createGitPlugin(workspaceRoot);
    const pluginsPlugin = await createPluginsPlugin(workspaceRoot, cfg);

    const deferredBroadcast = (msg: WsServerMessage) => {
      broadcastFn?.(msg);
    };
    fsService.attachBroadcast(deferredBroadcast);
    terminalManager.attachBroadcast(deferredBroadcast);
    lspManager.attachBroadcast(deferredBroadcast);
    debugPlugin.attachBroadcast(deferredBroadcast);
    aiPlugin.attachBroadcast(deferredBroadcast);
    pluginsPlugin.setBroadcast(deferredBroadcast);

    try {
      if (activeSolution) {
        recordRecentWorkspace(activeSolution.slnPath, {
          kind: 'solution',
          solutionPath: activeSolution.slnPath,
        });
      } else {
        recordRecentWorkspace(workspaceRoot, { kind: 'folder' });
      }
    } catch {
      // non-fatal if recent registry cannot be written
    }

    return {
      workspaceRoot,
      initialFile,
      activeSolution,
      config: cfg,
      fsHooks: fsService.toServerHooks(),
      terminalHooks: terminalManager.toServerHooks(),
      lspHooks: lspManager.toServerHooks(),
      debugHooks: debugPlugin,
      aiHooks: aiPlugin,
      gitHooks: gitPlugin,
      pluginsHooks: pluginsPlugin,
    };
  };

  let initialRuntime: WorkspaceRuntime;
  if (args.welcome || !args.target) {
    initialRuntime = await buildRuntime(null);
  } else {
    const resolvedTarget = path.resolve(process.cwd(), args.target);
    if (!fs.existsSync(resolvedTarget)) {
      console.error(`[eddy] Path does not exist: ${resolvedTarget}`);
      process.exit(1);
    }
    initialRuntime = await buildRuntime(resolvedTarget);
  }

  const config = initialRuntime.config;
  const shouldShutdownOnClose =
    !args.noOpen && !args.keepAlive && config.server.shutdownOnClose !== false;

  let shutdownHandler: ((reason?: string) => Promise<void>) | null = null;

  let shuttingDown = false;
  let trayHandle: ReturnType<typeof startTrayIcon> | null = null;

  const instance = await startEddyServer({
    ...initialRuntime,
    version: EDDY_VERSION,
    port: args.port,
    onSwitchWorkspace: (targetPath, switchOpts) => buildRuntime(targetPath, switchOpts),
    onSystemNotify: (payload) => trayHandle?.showNotification(payload) ?? false,
    onAllClientsDisconnected: shouldShutdownOnClose
      ? () => {
          void shutdownHandler?.('Editor window closed');
        }
      : undefined,
  });

  broadcastFn = instance.broadcast;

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
      workspaceName: initialRuntime.workspaceRoot
        ? path.basename(initialRuntime.workspaceRoot) || initialRuntime.workspaceRoot
        : 'Welcome Screen',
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
  console.log(`[eddy] Workspace : ${initialRuntime.workspaceRoot || '(Welcome Screen)'}`);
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

  process.on('uncaughtException', (err) => {
    console.error('[eddy] Uncaught exception (server kept alive):', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[eddy] Unhandled promise rejection (server kept alive):', reason);
  });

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
