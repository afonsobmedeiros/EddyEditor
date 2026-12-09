import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type {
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
import { browseForPythonOnHost, discoverPythonEnvironments, resolvePythonInput } from './pythonEnv.js';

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

export interface JiraHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  onConfigChanged?: (config: EddyConfig) => void;
}

export interface EddyServerOptions {
  workspaceRoot: string;
  initialFile?: string;
  config: EddyConfig;
  port?: number;
  fsHooks?: FsHandlerHooks;
  terminalHooks?: TerminalHandlerHooks;
  lspHooks?: LspHandlerHooks;
  debugHooks?: DebugHandlerHooks;
  aiHooks?: AiHandlerHooks;
  gitHooks?: GitHandlerHooks;
  jiraHooks?: JiraHandlerHooks;
  /** Called after all connected editor windows have closed and the grace period expires */
  onAllClientsDisconnected?: () => void;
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
  let currentConfig = options.config;
  const publicDir = path.resolve(__dirname, '../public');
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
    if (!options.onAllClientsDisconnected || !hasHadClient) return;
    if (clients.size > 0) return;
    cancelIdleShutdown();
    idleShutdownTimer = setTimeout(() => {
      idleShutdownTimer = null;
      if (clients.size === 0) {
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

  const isAuthorizedHttp = (req: http.IncomingMessage, url: URL): boolean => {
    const headerToken = req.headers['x-eddy-token'];
    const queryToken = url.searchParams.get('token');
    return headerToken === authToken || queryToken === authToken;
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
        if (!isAuthorizedHttp(req, url)) {
          sendJson(res, 401, { error: 'Unauthorized: missing or invalid Eddy session token' });
          return;
        }

        if (pathname === '/api/bootstrap' && req.method === 'GET') {
          cancelIdleShutdown();
          const pyDiscovery = discoverPythonEnvironments(
            options.workspaceRoot,
            currentConfig.python?.interpreterPath || 'auto',
          );
          const bootstrap: WorkspaceBootstrap = {
            rootPath: options.workspaceRoot,
            workspaceName: path.basename(options.workspaceRoot) || options.workspaceRoot,
            initialFile: options.initialFile,
            platform: process.platform,
            shells: options.terminalHooks ? options.terminalHooks.getShells() : [],
            terminals: options.terminalHooks ? options.terminalHooks.listSessions() : [],
            lspServers: options.lspHooks ? options.lspHooks.getDetectedServers() : [],
            debugAdapters: options.debugHooks ? options.debugHooks.getDetectedAdapters() : [],
            aiProfiles: options.aiHooks ? options.aiHooks.getProfiles() : [],
            aiStoragePaths: options.aiHooks ? options.aiHooks.getStoragePaths() : undefined,
            pythonEnvs: pyDiscovery.environments,
            activePythonEnv: pyDiscovery.active,
            config: currentConfig,
            configPaths: getConfigPaths(options.workspaceRoot),
          };
          sendJson(res, 200, bootstrap);
          return;
        }

        if (pathname === '/api/client/closing' && req.method === 'POST') {
          // Beacon fired on window/tab close; schedule grace shutdown once sockets drain
          if (hasHadClient && clients.size <= 1) {
            setTimeout(() => {
              if (clients.size === 0) {
                scheduleIdleShutdown(Math.min(1800, disconnectGraceMs));
              }
            }, 150).unref?.();
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        if (pathname === '/api/python/envs' && req.method === 'GET') {
          const pyDiscovery = discoverPythonEnvironments(
            options.workspaceRoot,
            currentConfig.python?.interpreterPath || 'auto',
          );
          sendJson(res, 200, {
            ...pyDiscovery,
            configuredPath: currentConfig.python?.interpreterPath || 'auto',
          });
          return;
        }

        if (pathname === '/api/python/browse' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const kind = body.kind === 'folder' ? 'folder' : 'file';
          const selected = await browseForPythonOnHost(kind, options.workspaceRoot);
          sendJson(res, 200, { path: selected });
          return;
        }

        if (pathname === '/api/python/select' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const scope = body.scope === 'global' ? 'global' : 'workspace';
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

          const paths = getConfigPaths(options.workspaceRoot);
          const existingScopeCfg = readJsonFileSafe(scope === 'global' ? paths.global : paths.workspace);
          const nextPythonPatch: Record<string, unknown> = { interpreterPath: finalPath };
          if (typeof body.activateInTerminal === 'boolean') {
            nextPythonPatch.activateInTerminal = body.activateInTerminal;
          }

          const updatedScopeCfg = deepMerge(existingScopeCfg, { python: nextPythonPatch });
          currentConfig = saveConfig(scope, options.workspaceRoot, updatedScopeCfg);
          options.fsHooks?.onConfigChanged?.(currentConfig);
          options.terminalHooks?.onConfigChanged?.(currentConfig);
          options.lspHooks?.onConfigChanged?.(currentConfig);

          const pyDiscovery = discoverPythonEnvironments(
            options.workspaceRoot,
            currentConfig.python?.interpreterPath || 'auto',
          );
          sendJson(res, 200, {
            config: currentConfig,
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
            servers: options.lspHooks ? options.lspHooks.getDetectedServers() : [],
          });
          return;
        }

        if (pathname === '/api/config' && req.method === 'GET') {
          const paths = getConfigPaths(options.workspaceRoot);
          sendJson(res, 200, {
            merged: currentConfig,
            global: readJsonFileSafe(paths.global),
            workspace: readJsonFileSafe(paths.workspace),
            paths,
          });
          return;
        }

        if (pathname === '/api/config' && req.method === 'PUT') {
          const body = await readJsonBody(req);
          const scope = body.scope === 'workspace' ? 'workspace' : 'global';
          const data = (body.config && typeof body.config === 'object' ? body.config : {}) as Record<string, unknown>;
          currentConfig = saveConfig(scope, options.workspaceRoot, data);
          options.fsHooks?.onConfigChanged?.(currentConfig);
          options.terminalHooks?.onConfigChanged?.(currentConfig);
          options.lspHooks?.onConfigChanged?.(currentConfig);
          options.debugHooks?.onConfigChanged?.(currentConfig);
          options.aiHooks?.onConfigChanged?.(currentConfig);
          options.jiraHooks?.onConfigChanged?.(currentConfig);
          sendJson(res, 200, {
            config: currentConfig,
            shells: options.terminalHooks ? options.terminalHooks.getShells() : [],
            lspServers: options.lspHooks ? options.lspHooks.getDetectedServers() : [],
            debugAdapters: options.debugHooks ? options.debugHooks.getDetectedAdapters() : [],
            aiProfiles: options.aiHooks ? options.aiHooks.getProfiles() : [],
          });
          return;
        }

        if (pathname === '/api/config/reload' && req.method === 'POST') {
          currentConfig = loadConfig(options.workspaceRoot);
          options.fsHooks?.onConfigChanged?.(currentConfig);
          options.terminalHooks?.onConfigChanged?.(currentConfig);
          options.lspHooks?.onConfigChanged?.(currentConfig);
          options.debugHooks?.onConfigChanged?.(currentConfig);
          options.aiHooks?.onConfigChanged?.(currentConfig);
          options.jiraHooks?.onConfigChanged?.(currentConfig);
          sendJson(res, 200, { config: currentConfig });
          return;
        }

        if (options.debugHooks) {
          const handled = await options.debugHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (options.aiHooks) {
          const handled = await options.aiHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (options.gitHooks) {
          const handled = await options.gitHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (options.jiraHooks) {
          const handled = await options.jiraHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        if (options.fsHooks) {
          const handled = await options.fsHooks.handleRequest(req, res, url, () => readJsonBody(req));
          if (handled) return;
        }

        sendJson(res, 404, { error: `Unknown API route: ${req.method} ${pathname}` });
        return;
      }

      // Static SPA serving from dist/public
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolvedFile = path.resolve(publicDir, safeRel);
      if (!resolvedFile.startsWith(publicDir)) {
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

    if (options.terminalHooks) {
      send({ type: 'terminal:list', sessions: options.terminalHooks.listSessions() });
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
        if (msg.type.startsWith('lsp:')) {
          options.lspHooks?.handleMessage(ws, msg, send);
        } else if (msg.type.startsWith('debug:')) {
          options.debugHooks?.handleMessage(ws, msg as DebugWsClientMessage, send as (p: DebugWsServerMessage) => void);
        } else if (msg.type.startsWith('ai:')) {
          options.aiHooks?.handleMessage(ws, msg as AiWsClientMessage, send as (p: AiWsServerMessage) => void);
        } else {
          options.terminalHooks?.handleMessage(ws, msg, send);
        }
      } catch (err) {
        send({ type: 'terminal:error', message: (err as Error).message });
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      options.terminalHooks?.detachClient(ws);
      if (clients.size === 0) {
        scheduleIdleShutdown();
      }
    });
  });

  const requestedPort = options.port ?? currentConfig.server.port ?? 0;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : requestedPort;
  const launchUrl = `http://127.0.0.1:${actualPort}/?token=${authToken}`;

  return {
    port: actualPort,
    url: launchUrl,
    authToken,
    broadcast,
    close: async () => {
      cancelIdleShutdown();
      options.terminalHooks?.closeAll();
      options.lspHooks?.closeAll();
      options.debugHooks?.closeAll();
      options.aiHooks?.closeAll();
      await options.fsHooks?.close?.();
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
