import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type {
  ActiveSolutionView,
  AiProfileStatus,
  AiStoragePaths,
  AiWsClientMessage,
  AiWsServerMessage,
  DebugWsClientMessage,
  DebugWsServerMessage,
  DetectedDebugAdapter,
  DetectedLspServer,
  EddyConfig,
  ShellProfile,
  TerminalSessionInfo,
  WorkspaceBootstrap,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types.js';
import { detectInstalledBrowsers } from './browser.js';
import { deepMerge, getConfigPaths, loadConfig, readJsonFileSafe, saveConfig } from './config.js';
import { clearActiveInstance, writeActiveInstance } from './instanceRegistry.js';
import { createUpdateHandler } from './updates/index.js';
import {
  getDocumentationContent,
  listDocumentationSections,
  searchDocumentations,
} from './docsService.js';
import {
  deleteUserSecret,
  listEnvAndSecrets,
  revealEnvOrSecret,
  setUserSecret,
} from './userSecretsService.js';
import { detectEnvironmentCapabilities, isProcessElevated } from './environmentCapabilities.js';
import { getLspInstallPlans, installManagedLsp } from './lspInstaller.js';
import { detectInstalledShells } from './shells.js';
import { getCurrentWslDistro, listWslDistros } from './wslService.js';
import {
  discoverMonorepoProjects,
  findEnclosingGitRoot,
  togglePinnedMonorepoProject,
} from './projectDiscovery.js';
import { browseForPythonOnHost, discoverPythonEnvironments, resolvePythonInput } from './pythonEnv.js';
import {
  browseForFolderOnHost,
  cloneGitRepository,
  createDesktopShortcut,
  getDefaultCloneDir,
  listRecentWorkspaces,
  removeRecentWorkspace,
  revealAbsolutePathOnHost,
  togglePinRecentWorkspace,
} from './workspaceRegistry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

export interface FsHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  onConfigChanged?: (config: EddyConfig) => void;
  close?: () => Promise<void> | void;
}

export interface TerminalHandlerHooks {
  getShells: () => ShellProfile[];
  listSessions: () => TerminalSessionInfo[];
  handleMessage: (ws: WebSocket, msg: WsClientMessage, send: (payload: WsServerMessage) => void) => void;
  detachClient: (ws: WebSocket) => void;
  onConfigChanged?: (config: EddyConfig) => void;
  closeAll: () => void;
}

export interface LspHandlerHooks {
  getDetectedServers: () => DetectedLspServer[];
  handleMessage: (ws: WebSocket, msg: WsClientMessage, send: (payload: WsServerMessage) => void) => void;
  onConfigChanged?: (config: EddyConfig) => void;
  closeAll: () => void;
}

export interface DebugHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  handleMessage: (
    ws: WebSocket,
    msg: DebugWsClientMessage,
    send: (payload: DebugWsServerMessage) => void,
  ) => void;
  getDetectedAdapters: () => DetectedDebugAdapter[];
  onConfigChanged?: (config: EddyConfig) => void;
  closeAll: () => void;
}

export interface AiHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  handleMessage: (
    ws: WebSocket,
    msg: AiWsClientMessage,
    send: (payload: AiWsServerMessage) => void,
  ) => void;
  getProfiles: () => AiProfileStatus[];
  getStoragePaths: () => AiStoragePaths;
  onConfigChanged?: (config: EddyConfig) => void;
  closeAll: () => void;
}

export interface GitHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
}

export interface PluginsHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  setBroadcast?: (fn: (msg: WsServerMessage) => void) => void;
  onConfigChanged?: (config: EddyConfig) => void;
  closeAll: () => Promise<void>;
}

export interface WorkspaceRuntime {
  workspaceRoot: string;
  initialFile?: string;
  activeSolution?: ActiveSolutionView | null;
  config: EddyConfig;
  fsHooks?: FsHandlerHooks;
  terminalHooks?: TerminalHandlerHooks;
  lspHooks?: LspHandlerHooks;
  debugHooks?: DebugHandlerHooks;
  aiHooks?: AiHandlerHooks;
  gitHooks?: GitHandlerHooks;
  pluginsHooks?: PluginsHandlerHooks;
}

export interface WorkspaceSwitchOptions {
  projectFile?: string | null;
}

export interface EddyServerOptions extends WorkspaceRuntime {
  version?: string;
  port?: number;
  /** Switch active workspace dynamically (null = close workspace and return to Welcome Screen) */
  onSwitchWorkspace?: (targetPath: string | null, opts?: WorkspaceSwitchOptions) => Promise<WorkspaceRuntime>;
  /** Called after all connected editor windows have closed and the grace period expires */
  onAllClientsDisconnected?: () => void;
  /** Optional OS-level notification handler (e.g. Windows system tray balloon fallback) */
  onSystemNotify?: (payload: {
    title: string;
    body: string;
    kind?: 'info' | 'warning' | 'error';
    timeoutMs?: number;
  }) => boolean;
  /** Grace period (ms) before triggering onAllClientsDisconnected to allow F5 page reloads (default: 2500) */
  disconnectGraceMs?: number;
}

export interface EddyServerInstance {
  port: number;
  url: string;
  authToken: string;
  broadcast: (msg: WsServerMessage) => void;
  close: () => Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  const MAX_BODY = 16 * 1024 * 1024; // 16MB max for large files

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

export async function startEddyServer(options: EddyServerOptions): Promise<EddyServerInstance> {
  const authToken = crypto.randomBytes(24).toString('hex');
  let runtime: WorkspaceRuntime = {
    workspaceRoot: options.workspaceRoot,
    initialFile: options.initialFile,
    activeSolution: options.activeSolution || null,
    config: options.config,
    fsHooks: options.fsHooks,
    terminalHooks: options.terminalHooks,
    lspHooks: options.lspHooks,
    debugHooks: options.debugHooks,
    aiHooks: options.aiHooks,
    gitHooks: options.gitHooks,
    pluginsHooks: options.pluginsHooks,
  };
  let switchingWorkspace = false;
  const publicDir = path.resolve(__dirname, '../public');
  const installDir = path.resolve(__dirname, '../..');
  let appVersion = '0.7.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')) as { version?: string };
    if (pkg.version) appVersion = pkg.version;
  } catch {
    // fallback version
  }
  const updateHandler = createUpdateHandler(appVersion, runtime.config, installDir);
  const clients = new Set<WebSocket>();
  const disconnectGraceMs = options.disconnectGraceMs ?? 2500;
  let hasHadClient = false;
  let idleShutdownTimer: NodeJS.Timeout | null = null;

  const cancelIdleShutdown = () => {
    if (idleShutdownTimer) {
      clearTimeout(idleShutdownTimer);
      idleShutdownTimer = null;
    }
  };

  const scheduleIdleShutdown = (delayMs = disconnectGraceMs) => {
    if (!options.onAllClientsDisconnected || !hasHadClient || switchingWorkspace) return;
    if (clients.size > 0) return;
    cancelIdleShutdown();
    idleShutdownTimer = setTimeout(() => {
      idleShutdownTimer = null;
      if (clients.size === 0 && !switchingWorkspace) {
        options.onAllClientsDisconnected?.();
      }
    }, delayMs);
    idleShutdownTimer.unref?.();
  };

  const broadcast = (msg: WsServerMessage) => {
    const serialized = JSON.stringify(msg);
    for (const client of clients) {
      if (client.readyState === client.OPEN) {
        client.send(serialized);
      }
    }
  };

  const isLocalHostname = (host: string): boolean => {
    const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  };

  const isValidLocalHostAndOrigin = (req: http.IncomingMessage): boolean => {
    const hostHeader = String(req.headers.host || '').trim();
    if (hostHeader) {
      try {
        const parsedHost = new URL(`http://${hostHeader}`).hostname;
        if (!isLocalHostname(parsedHost)) return false;
      } catch {
        return false;
      }
    }
    const originHeader = String(req.headers.origin || '').trim();
    if (originHeader && originHeader !== 'null') {
      try {
        const parsedOrigin = new URL(originHeader).hostname;
        if (!isLocalHostname(parsedOrigin)) return false;
      } catch {
        return false;
      }
    }
    return true;
  };

  const isHeaderOnlyRoute = (pathname: string): boolean =>
    pathname.startsWith('/api/secrets/') ||
    pathname === '/api/config' ||
    pathname === '/api/http/execute';

  const isAuthorizedHttp = (req: http.IncomingMessage, url: URL): boolean => {
    const headerToken = req.headers['x-eddy-token'];
    if (headerToken === authToken) return true;
    if (isHeaderOnlyRoute(url.pathname)) return false;
    const queryToken = url.searchParams.get('token');
    return queryToken === authToken;
  };

  const performWorkspaceSwitch = async (
    targetPath: string | null,
    switchOpts?: WorkspaceSwitchOptions,
  ): Promise<WorkspaceRuntime> => {
    if (!options.onSwitchWorkspace) {
      throw new Error('Workspace switching is not enabled in this server instance.');
    }
    switchingWorkspace = true;
    cancelIdleShutdown();
    try {
      // Tear down previous workspace services cleanly
      runtime.terminalHooks?.closeAll();
      runtime.lspHooks?.closeAll();
      runtime.debugHooks?.closeAll();
      runtime.aiHooks?.closeAll();
      await runtime.pluginsHooks?.closeAll();
      await runtime.fsHooks?.close?.();

      runtime = await options.onSwitchWorkspace(targetPath, switchOpts);
      return runtime;
    } finally {
      // Keep grace window open briefly while client reloads the page
      setTimeout(() => {
        switchingWorkspace = false;
      }, 4000).unref?.();
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1`);
      const pathname = url.pathname;

      if (pathname === '/api/health') {
        sendJson(res, 200, { ok: true, name: 'eddy' });
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (!isValidLocalHostAndOrigin(req)) {
          sendJson(res, 403, { error: 'Forbidden: non-local Host or Origin' });
          return;
        }
        if (!isAuthorizedHttp(req, url)) {
          sendJson(res, 401, { error: 'Unauthorized: missing or invalid Eddy session token' });
          return;
        }

        if (pathname === '/api/http/execute' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const method = typeof body.method === 'string' ? body.method.toUpperCase() : 'GET';
          const targetUrl = typeof body.url === 'string' ? body.url.trim() : '';
          if (!/^https?:\/\//i.test(targetUrl)) {
            sendJson(res, 400, { error: 'URL must start with http:// or https://' });
            return;
          }
          try {
            const parsedTarget = new URL(targetUrl);
            const h = parsedTarget.hostname.toLowerCase().replace(/^\[|\]$/g, '');
            if (
              h === '169.254.169.254' ||
              h === '169.254.170.2' ||
              h === 'metadata.google.internal' ||
              h === 'fd00:ec2::254'
            ) {
              sendJson(res, 403, { error: 'Forbidden: cloud metadata endpoints are blocked' });
              return;
            }
          } catch {
            sendJson(res, 400, { error: 'Invalid target URL' });
            return;
          }
          const reqHeaders: Record<string, string> = {};
          if (body.headers && typeof body.headers === 'object') {
            for (const [k, v] of Object.entries(body.headers as Record<string, unknown>)) {
              if (typeof v === 'string') reqHeaders[k] = v;
            }
          }
          const reqBody = typeof body.body === 'string' && !['GET', 'HEAD'].includes(method) ? body.body : undefined;
          const started = Date.now();
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), Math.min(60_000, Number(body.timeoutMs) || 30_000));
          try {
            const resp = await fetch(targetUrl, {
              method,
              headers: reqHeaders,
              body: reqBody,
              signal: controller.signal,
            });
            const text = await resp.text();
            const respHeaders: Record<string, string> = {};
            resp.headers.forEach((v, k) => {
              respHeaders[k] = v;
            });
            sendJson(res, 200, {
              status: resp.status,
              statusText: resp.statusText,
              elapsedMs: Date.now() - started,
              sizeBytes: Buffer.byteLength(text, 'utf8'),
              headers: respHeaders,
              body: text.slice(0, 500_000),
            });
          } finally {
            clearTimeout(timeout);
          }
          return;
        }

        if (pathname === '/api/bootstrap' && req.method === 'GET') {
          cancelIdleShutdown();
          const hasWorkspace = Boolean(runtime.workspaceRoot);
          const enclosingRepo = hasWorkspace ? findEnclosingGitRoot(runtime.workspaceRoot) : null;
          const pyDiscovery = hasWorkspace
            ? discoverPythonEnvironments(
                runtime.workspaceRoot,
                runtime.config.python?.interpreterPath || 'auto',
              )
            : { environments: [], active: null };
          const bootstrap: WorkspaceBootstrap = {
            hasWorkspace,
            version: options.version,
            rootPath: runtime.workspaceRoot,
            workspaceName: hasWorkspace
              ? runtime.activeSolution?.name || path.basename(runtime.workspaceRoot) || runtime.workspaceRoot
              : 'Welcome',
            repoRoot: enclosingRepo || undefined,
            repoName: enclosingRepo ? path.basename(enclosingRepo) || enclosingRepo : undefined,
            activeSolution: runtime.activeSolution || null,
            initialFile: runtime.initialFile,
            platform: process.platform,
            isElevated: isProcessElevated(),
            wslDistro: getCurrentWslDistro(),
            capabilities: detectEnvironmentCapabilities(),
            recentWorkspaces: listRecentWorkspaces(),
            defaultCloneDir: getDefaultCloneDir(),
            shells: runtime.terminalHooks
              ? runtime.terminalHooks.getShells()
              : detectInstalledShells(runtime.config.terminal.customProfiles),
            terminals: runtime.terminalHooks ? runtime.terminalHooks.listSessions() : [],
            lspServers: runtime.lspHooks ? runtime.lspHooks.getDetectedServers() : [],
            debugAdapters: runtime.debugHooks ? runtime.debugHooks.getDetectedAdapters() : [],
            aiProfiles: runtime.aiHooks ? runtime.aiHooks.getProfiles() : [],
            aiStoragePaths: runtime.aiHooks ? runtime.aiHooks.getStoragePaths() : undefined,
            pythonEnvs: pyDiscovery.environments,
            activePythonEnv: pyDiscovery.active,
            config: runtime.config,
            configPaths: getConfigPaths(runtime.workspaceRoot),
          };
          sendJson(res, 200, bootstrap);
          return;
        }

        if (pathname === '/api/capabilities' && req.method === 'GET') {
          const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
          sendJson(res, 200, { capabilities: detectEnvironmentCapabilities(refresh) });
          return;
        }

        if (pathname === '/api/wsl/distros' && req.method === 'GET') {
          const wsl = await listWslDistros();
          sendJson(res, 200, wsl);
          return;
        }

        // Workspace Launcher / Monorepo Project Switcher endpoints
        if (pathname === '/api/workspaces/projects' && req.method === 'GET') {
          if (!runtime.workspaceRoot) {
            sendJson(res, 200, {
              isGitRepo: false,
              repoRoot: '',
              repoName: '',
              currentRoot: '',
              activeSolutionPath: null,
              projects: [],
            });
            return;
          }
          const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
          const data = await discoverMonorepoProjects(
            runtime.workspaceRoot,
            runtime.activeSolution?.slnPath || null,
            refresh,
          );
          sendJson(res, 200, data);
          return;
        }

        if (pathname === '/api/workspaces/projects/pin' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const repoRoot = typeof body.repoRoot === 'string' ? body.repoRoot.trim() : '';
          const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
          if (!repoRoot || !projectId) {
            sendJson(res, 400, { error: 'repoRoot and projectId are required.' });
            return;
          }
          togglePinnedMonorepoProject(repoRoot, projectId);
          const data = await discoverMonorepoProjects(
            runtime.workspaceRoot || repoRoot,
            runtime.activeSolution?.slnPath || null,
            false,
          );
          sendJson(res, 200, data);
          return;
        }

        if (pathname === '/api/workspaces/recent' && req.method === 'GET') {
          sendJson(res, 200, {
            recent: listRecentWorkspaces(),
            defaultCloneDir: getDefaultCloneDir(),
          });
          return;
        }

        if (pathname === '/api/workspaces/browse' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'Select Project Folder';
          const initialDir = typeof body.initialDir === 'string' ? body.initialDir.trim() : undefined;
          const selected = await browseForFolderOnHost(title, initialDir);
          sendJson(res, 200, { path: selected });
          return;
        }

        if (pathname === '/api/workspaces/open' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
          const projectFile = typeof body.projectFile === 'string' && body.projectFile.trim() ? body.projectFile.trim() : null;
          if (!rawPath && !projectFile) {
            sendJson(res, 400, { error: 'Folder path is required.' });
            return;
          }
          const resolved = path.resolve(rawPath || path.dirname(projectFile!));
          if (!fs.existsSync(resolved)) {
            sendJson(res, 404, { error: `Path does not exist: ${resolved}` });
            return;
          }
          if (projectFile && !fs.existsSync(path.resolve(projectFile))) {
            sendJson(res, 404, { error: `Project file does not exist: ${projectFile}` });
            return;
          }
          const next = await performWorkspaceSwitch(resolved, { projectFile });
          sendJson(res, 200, {
            ok: true,
            workspaceRoot: next.workspaceRoot,
            workspaceName: next.activeSolution?.name || path.basename(next.workspaceRoot) || next.workspaceRoot,
            activeSolution: next.activeSolution || null,
          });
          return;
        }

        if (pathname === '/api/workspaces/close' && req.method === 'POST') {
          await performWorkspaceSwitch(null);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/api/workspaces/clone' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const cloned = await cloneGitRepository({
            url: typeof body.url === 'string' ? body.url : '',
            parentDir: typeof body.parentDir === 'string' ? body.parentDir : getDefaultCloneDir(),
            folderName: typeof body.folderName === 'string' ? body.folderName : undefined,
            branch: typeof body.branch === 'string' ? body.branch : undefined,
            shallow: body.shallow === true,
          });
          if (body.openAfter !== false && options.onSwitchWorkspace) {
            await performWorkspaceSwitch(cloned.path);
          }
          sendJson(res, 200, {
            ok: true,
            path: cloned.path,
            folderName: cloned.folderName,
            output: cloned.output,
          });
          return;
        }

        if (pathname === '/api/workspaces/recent/remove' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
          if (!rawPath) {
            sendJson(res, 400, { error: 'Path is required.' });
            return;
          }
          sendJson(res, 200, { recent: removeRecentWorkspace(rawPath) });
          return;
        }

        if (pathname === '/api/workspaces/recent/pin' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
          if (!rawPath) {
            sendJson(res, 400, { error: 'Path is required.' });
            return;
          }
          sendJson(res, 200, { recent: togglePinRecentWorkspace(rawPath) });
          return;
        }

        if (pathname === '/api/workspaces/reveal' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
          if (!rawPath) {
            sendJson(res, 400, { error: 'Path is required.' });
            return;
          }
          revealAbsolutePathOnHost(rawPath);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/api/system/desktop-shortcut' && req.method === 'POST') {
          const created = await createDesktopShortcut();
          sendJson(res, 200, { ok: true, ...created });
          return;
        }

        if (pathname === '/api/client/closing' && req.method === 'POST') {
          // Beacon fired on window/tab close; schedule grace shutdown once sockets drain
          if (hasHadClient && clients.size <= 1 && !switchingWorkspace) {
            setTimeout(() => {
              if (clients.size === 0 && !switchingWorkspace) {
                scheduleIdleShutdown(Math.min(1800, disconnectGraceMs));
              }
            }, 150).unref?.();
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/api/python/envs' && req.method === 'GET') {
          const pyDiscovery = runtime.workspaceRoot
            ? discoverPythonEnvironments(
                runtime.workspaceRoot,
                runtime.config.python?.interpreterPath || 'auto',
              )
            : { environments: [], active: null };
          sendJson(res, 200, {
            ...pyDiscovery,
            configuredPath: runtime.config.python?.interpreterPath || 'auto',
          });
          return;
        }

        if (pathname === '/api/python/browse' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const kind = body.kind === 'folder' ? 'folder' : 'file';
          const selected = await browseForPythonOnHost(kind, runtime.workspaceRoot || getDefaultCloneDir());
          sendJson(res, 200, { path: selected });
          return;
        }

        if (pathname === '/api/python/select' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const scope = body.scope === 'global' || !runtime.workspaceRoot ? 'global' : 'workspace';
          const rawPath = typeof body.path === 'string' ? body.path.trim() : 'auto';

          let finalPath = 'auto';
          if (rawPath && rawPath !== 'auto') {
            const validated = resolvePythonInput(rawPath);
            if (!validated.valid || !validated.pythonPath) {
              sendJson(res, 400, { error: validated.error || 'Invalid Python path' });
              return;
            }
            finalPath = validated.pythonPath;
          }

          const paths = getConfigPaths(runtime.workspaceRoot);
          const existingScopeCfg = readJsonFileSafe(scope === 'global' ? paths.global : paths.workspace);
          const nextPythonPatch: Record<string, unknown> = { interpreterPath: finalPath };
          if (typeof body.activateInTerminal === 'boolean') {
            nextPythonPatch.activateInTerminal = body.activateInTerminal;
          }

          const updatedScopeCfg = deepMerge(existingScopeCfg, { python: nextPythonPatch });
          runtime.config = saveConfig(scope, runtime.workspaceRoot, updatedScopeCfg);
          runtime.fsHooks?.onConfigChanged?.(runtime.config);
          runtime.terminalHooks?.onConfigChanged?.(runtime.config);
          runtime.lspHooks?.onConfigChanged?.(runtime.config);

          const pyDiscovery = runtime.workspaceRoot
            ? discoverPythonEnvironments(
                runtime.workspaceRoot,
                runtime.config.python?.interpreterPath || 'auto',
              )
            : { environments: [], active: null };
          sendJson(res, 200, {
            config: runtime.config,
            ...pyDiscovery,
          });
          return;
        }

        if (pathname === '/api/browsers' && req.method === 'GET') {
          sendJson(res, 200, { browsers: detectInstalledBrowsers() });
          return;
        }

        if (pathname === '/api/lsp/servers' && req.method === 'GET') {
          sendJson(res, 200, {
            servers: runtime.lspHooks ? runtime.lspHooks.getDetectedServers() : [],
          });
          return;
        }

        if (pathname === '/api/lsp/install-plans' && req.method === 'GET') {
          sendJson(res, 200, {
            plans: getLspInstallPlans(),
            capabilities: detectEnvironmentCapabilities(),
          });
          return;
        }

        if (pathname === '/api/lsp/install' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const serverId = typeof body.serverId === 'string' ? body.serverId.trim() : '';
          const simulateDownloadError = body.simulateFailure === true;
          const result = await installManagedLsp(
            serverId as 'pyright' | 'pylsp' | 'roslyn' | 'csharp-ls' | 'ts-ls',
            runtime.config,
            { simulateDownloadError },
          );
          if (result.ok) {
            runtime.lspHooks?.onConfigChanged?.(runtime.config);
          }
          sendJson(res, result.ok ? 200 : 422, {
            ...result,
            servers: runtime.lspHooks ? runtime.lspHooks.getDetectedServers() : [],
            plans: getLspInstallPlans(),
          });
          return;
        }

        if (pathname === '/api/instance/open-file' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const rawPath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
          if (!rawPath) {
            sendJson(res, 400, { ok: false, error: 'Missing filePath' });
            return;
          }
          const abs = path.resolve(rawPath);
          const fsAny = runtime.fsHooks as unknown as { allowExternalFile?: (p: string) => string } | undefined;
          const openPath = fsAny?.allowExternalFile ? fsAny.allowExternalFile(abs) : `ext:${abs}`;
          broadcast({ type: 'instance:openFile', path: openPath });
          sendJson(res, 200, { ok: true, path: openPath });
          return;
        }

        if (pathname === '/api/system/open-default-apps' && req.method === 'POST') {
          if (process.platform === 'win32') {
            const child = spawn('cmd.exe', ['/c', 'start', '', 'ms-settings:defaultapps'], {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
            });
            child.unref();
            sendJson(res, 200, { ok: true });
          } else {
            sendJson(res, 400, { ok: false, error: 'Only supported on Windows' });
          }
          return;
        }

        if (await updateHandler.handleRequest(req, res, pathname, readJsonBody, sendJson)) {
          return;
        }

        if (pathname === '/api/config' && req.method === 'GET') {
          const paths = getConfigPaths(runtime.workspaceRoot);
          sendJson(res, 200, {
            merged: runtime.config,
            global: readJsonFileSafe(paths.global),
            workspace: paths.workspace ? readJsonFileSafe(paths.workspace) : {},
            paths,
          });
          return;
        }

        if (pathname === '/api/config' && req.method === 'PUT') {
          const body = await readJsonBody(req);
          const scope = body.scope === 'workspace' && runtime.workspaceRoot ? 'workspace' : 'global';
          const data = (body.config && typeof body.config === 'object' ? body.config : {}) as Record<string, unknown>;
          runtime.config = saveConfig(scope, runtime.workspaceRoot, data);
          runtime.fsHooks?.onConfigChanged?.(runtime.config);
          runtime.terminalHooks?.onConfigChanged?.(runtime.config);
          runtime.lspHooks?.onConfigChanged?.(runtime.config);
          runtime.debugHooks?.onConfigChanged?.(runtime.config);
          updateHandler.onConfigChanged(runtime.config);
          runtime.aiHooks?.onConfigChanged?.(runtime.config);
          runtime.pluginsHooks?.onConfigChanged?.(runtime.config);
          sendJson(res, 200, {
            config: runtime.config,
            shells: runtime.terminalHooks ? runtime.terminalHooks.getShells() : [],
            lspServers: runtime.lspHooks ? runtime.lspHooks.getDetectedServers() : [],
            debugAdapters: runtime.debugHooks ? runtime.debugHooks.getDetectedAdapters() : [],
            aiProfiles: runtime.aiHooks ? runtime.aiHooks.getProfiles() : [],
          });
          return;
        }

        if (pathname === '/api/config/reload' && req.method === 'POST') {
          runtime.config = loadConfig(runtime.workspaceRoot);
          runtime.fsHooks?.onConfigChanged?.(runtime.config);
          runtime.terminalHooks?.onConfigChanged?.(runtime.config);
          runtime.lspHooks?.onConfigChanged?.(runtime.config);
          runtime.debugHooks?.onConfigChanged?.(runtime.config);
          updateHandler.onConfigChanged(runtime.config);
          runtime.aiHooks?.onConfigChanged?.(runtime.config);
          runtime.pluginsHooks?.onConfigChanged?.(runtime.config);
          sendJson(res, 200, { config: runtime.config });
          return;
        }

        if (pathname === '/api/secrets/overview' && req.method === 'GET') {
          res.setHeader('Cache-Control', 'no-store');
          sendJson(res, 200, listEnvAndSecrets(runtime.workspaceRoot));
          return;
        }

        if (pathname === '/api/secrets/reveal' && req.method === 'POST') {
          res.setHeader('Cache-Control', 'no-store');
          const body = (await readJsonBody(req)) as { source?: string; key?: string };
          const source = body.source as 'vault:project' | 'vault:global' | '.env' | 'process.env' | undefined;
          const key = String(body.key || '');
          if (!source || !key) {
            sendJson(res, 400, { error: 'Missing source or key' });
            return;
          }
          const value = revealEnvOrSecret(runtime.workspaceRoot, source, key);
          sendJson(res, 200, { key, value: value ?? '' });
          return;
        }

        if (pathname === '/api/secrets/set' && req.method === 'POST') {
          res.setHeader('Cache-Control', 'no-store');
          const body = (await readJsonBody(req)) as { scope?: 'project' | 'global'; key?: string; value?: string };
          const scope = body.scope === 'global' ? 'global' : 'project';
          const key = String(body.key || '').trim();
          const value = typeof body.value === 'string' ? body.value : '';
          if (!key) {
            sendJson(res, 400, { error: 'Secret key is required' });
            return;
          }
          setUserSecret(runtime.workspaceRoot, scope, key, value);
          sendJson(res, 200, { ok: true, key, scope });
          return;
        }

        if (pathname === '/api/secrets/delete' && req.method === 'POST') {
          res.setHeader('Cache-Control', 'no-store');
          const body = (await readJsonBody(req)) as { scope?: 'project' | 'global'; key?: string };
          const scope = body.scope === 'global' ? 'global' : 'project';
          const key = String(body.key || '').trim();
          if (!key) {
            sendJson(res, 400, { error: 'Secret key is required' });
            return;
          }
          deleteUserSecret(runtime.workspaceRoot, scope, key);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/api/docs' && req.method === 'GET') {
          const sections = listDocumentationSections(runtime.workspaceRoot);
          sendJson(res, 200, { sections });
          return;
        }

        if (pathname === '/api/docs/content' && req.method === 'GET') {
          const docId = url.searchParams.get('id') || '';
          if (!docId) {
            sendJson(res, 400, { error: 'Missing id parameter' });
            return;
          }
          const result = getDocumentationContent(docId, runtime.workspaceRoot);
          if (!result) {
            sendJson(res, 404, { error: `Documentation not found: ${docId}` });
            return;
          }
          sendJson(res, 200, result);
          return;
        }

        if (pathname === '/api/docs/search' && req.method === 'GET') {
          const q = url.searchParams.get('q') || '';
          const results = searchDocumentations(q, runtime.workspaceRoot);
          sendJson(res, 200, { results });
          return;
        }

        if (pathname === '/api/system/notify' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : 'Eddy';
          const text = typeof body.body === 'string' ? body.body.trim().slice(0, 300) : '';
          const kind =
            body.kind === 'warning' || body.kind === 'error' ? body.kind : 'info';
          const timeoutMs =
            typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
              ? body.timeoutMs
              : undefined;
          const delivered = Boolean(
            options.onSystemNotify?.({ title, body: text, kind, timeoutMs }),
          );
          sendJson(res, 200, { ok: true, delivered });
          return;
        }

        if (runtime.debugHooks) {
          const handled = await runtime.debugHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (runtime.aiHooks) {
          const handled = await runtime.aiHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (runtime.gitHooks) {
          const handled = await runtime.gitHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (runtime.pluginsHooks) {
          const handled = await runtime.pluginsHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (runtime.fsHooks) {
          const handled = await runtime.fsHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        sendJson(res, 404, { error: `Unknown API route: ${req.method} ${pathname}` });
        return;
      }

      // Static SPA serving from dist/public
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolvedPublicDir = path.resolve(publicDir);
      const resolvedFile = path.resolve(resolvedPublicDir, safeRel);
      const pubCmp = process.platform === 'win32' ? resolvedPublicDir.toLowerCase() : resolvedPublicDir;
      const fileCmp = process.platform === 'win32' ? resolvedFile.toLowerCase() : resolvedFile;
      if (fileCmp !== pubCmp && !fileCmp.startsWith(pubCmp + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let fileToServe = resolvedFile;
      if (!fs.existsSync(fileToServe) || fs.statSync(fileToServe).isDirectory()) {
        fileToServe = path.join(publicDir, 'index.html');
      }

      if (!fs.existsSync(fileToServe)) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Eddy frontend bundle not built yet. Run "npm run build:client" first.');
        return;
      }

      const ext = path.extname(fileToServe).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
      });
      fs.createReadStream(fileToServe).pipe(res);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  // Keep long-running AI/ACP/Debug WebSocket streams alive with a lightweight 25s ping
  const wsHeartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState === client.OPEN) {
        try {
          client.ping();
        } catch {
          // ignore
        }
      }
    }
  }, 25_000);
  wsHeartbeat.unref();

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    const token = url.searchParams.get('token');
    const origin = req.headers.origin;
    const validOrigin =
      !origin ||
      origin.startsWith('http://127.0.0.1:') ||
      origin.startsWith('http://localhost:');

    if (token !== authToken || !validOrigin) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    hasHadClient = true;
    cancelIdleShutdown();
    clients.add(ws);
    const send = (payload: WsServerMessage) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    if (runtime.terminalHooks) {
      send({ type: 'terminal:list', sessions: runtime.terminalHooks.listSessions() });
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
        if (msg.type.startsWith('lsp:')) {
          runtime.lspHooks?.handleMessage(ws, msg, send);
        } else if (msg.type.startsWith('debug:')) {
          runtime.debugHooks?.handleMessage(ws, msg as DebugWsClientMessage, send as (p: DebugWsServerMessage) => void);
        } else if (msg.type.startsWith('ai:')) {
          runtime.aiHooks?.handleMessage(ws, msg as AiWsClientMessage, send as (p: AiWsServerMessage) => void);
        } else {
          runtime.terminalHooks?.handleMessage(ws, msg, send);
        }
      } catch (err) {
        send({ type: 'terminal:error', message: (err as Error).message });
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      runtime.terminalHooks?.detachClient(ws);
      if (clients.size === 0) {
        scheduleIdleShutdown();
      }
    });
  });

  const requestedPort = options.port ?? runtime.config.server.port ?? 0;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const activePort = typeof address === 'object' && address ? address.port : requestedPort;
  writeActiveInstance({
    pid: process.pid,
    port: activePort,
    token: authToken,
    startedAt: new Date().toISOString(),
  });
  const actualPort = typeof address === 'object' && address ? address.port : requestedPort;
  const launchUrl = `http://127.0.0.1:${actualPort}/?token=${authToken}`;

  return {
    port: actualPort,
    url: launchUrl,
    authToken,
    broadcast,
    close: async () => {
      cancelIdleShutdown();
      clearActiveInstance();
      updateHandler.dispose();
      runtime.terminalHooks?.closeAll();
      runtime.lspHooks?.closeAll();
      runtime.debugHooks?.closeAll();
      runtime.aiHooks?.closeAll();
      await runtime.pluginsHooks?.closeAll();
      await runtime.fsHooks?.close?.();
      for (const client of clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      clients.clear();
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await Promise.race([
        Promise.all([
          new Promise<void>((resolve) => wss.close(() => resolve())),
          new Promise<void>((resolve) => server.close(() => resolve())),
        ]),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    },
  };
}
