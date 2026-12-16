import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn as spawnPty, type IPty } from '@lydell/node-pty';
import type { WebSocket } from 'ws';
import type {
  EddyConfig,
  ShellProfile,
  TerminalSessionInfo,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types.js';
import { discoverPythonEnvironments } from './pythonEnv.js';
import { getPrivacyTelemetryEnv } from './privacyEnv.js';
import type { TerminalHandlerHooks } from './server.js';
import { detectInstalledShells } from './shells.js';

const MAX_BUFFER_CHARS = 150_000;

interface InternalSession {
  info: TerminalSessionInfo;
  pty: IPty;
  buffer: string;
}

export class TerminalManager {
  private readonly workspaceRoot: string;
  private config: EddyConfig;
  private shells: ShellProfile[];
  private sessions = new Map<string, InternalSession>();
  private broadcast: ((msg: WsServerMessage) => void) | null = null;
  private instanceCounter = 0;

  constructor(workspaceRoot: string, config: EddyConfig) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.config = config;
    this.shells = detectInstalledShells(config.terminal.customProfiles);
  }

  public attachBroadcast(broadcast: (msg: WsServerMessage) => void) {
    this.broadcast = broadcast;
  }

  public updateConfig(config: EddyConfig) {
    this.config = config;
    this.shells = detectInstalledShells(config.terminal.customProfiles);
  }

  public getShells(): ShellProfile[] {
    return this.shells;
  }

  public listSessions(): TerminalSessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.info }));
  }

  private resolveShell(shellId?: string): ShellProfile {
    if (shellId) {
      const exact = this.shells.find((s) => s.id === shellId);
      if (exact) return exact;
    }

    const defaultId = this.config.terminal.defaultShell;
    if (defaultId && defaultId !== 'auto') {
      const preferred = this.shells.find((s) => s.id === defaultId);
      if (preferred) return preferred;
    }

    if (this.shells.length > 0) {
      return this.shells[0];
    }

    return {
      id: 'fallback',
      name: process.platform === 'win32' ? 'CMD' : 'sh',
      path: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh',
      args: [],
      detected: true,
    };
  }

  public createSession(opts: {
    shellId?: string;
    title?: string;
    cols?: number;
    rows?: number;
    cwd?: string;
  }): TerminalSessionInfo {
    const shell = this.resolveShell(opts.shellId);
    const cols = Math.max(10, Math.min(400, opts.cols || 100));
    const rows = Math.max(4, Math.min(200, opts.rows || 24));

    let cwd = this.workspaceRoot;
    if (opts.cwd) {
      const resolved = path.resolve(this.workspaceRoot, opts.cwd);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        cwd = resolved;
      }
    }

    const customProfile = this.config.terminal.customProfiles.find((c) => c.id === shell.id);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) env[k] = v;
    }
    env['TERM'] = 'xterm-256color';
    env['COLORTERM'] = 'truecolor';
    env['EDDY_WORKSPACE'] = this.workspaceRoot;
    Object.assign(env, getPrivacyTelemetryEnv(this.config.privacy, { scope: 'terminal', shellId: shell.id }));

    // Auto-activate selected Python virtual environment in new terminals when enabled
    if (this.config.python?.activateInTerminal !== false) {
      const { active } = discoverPythonEnvironments(
        this.workspaceRoot,
        this.config.python?.interpreterPath || 'auto',
      );
      if (active?.venvDir) {
        env['VIRTUAL_ENV'] = active.venvDir;
        const binDir = path.dirname(active.pythonPath);
        const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
        env[pathKey] = `${binDir}${path.delimiter}${env[pathKey] || ''}`;
      }
    }

    if (customProfile?.env) {
      Object.assign(env, customProfile.env);
    }

    const id = `term-${++this.instanceCounter}-${crypto.randomBytes(3).toString('hex')}`;
    const title = opts.title?.trim() || `${shell.name} #${this.instanceCounter}`;

    const ptyProc = spawnPty(shell.path, shell.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env,
      useConpty: process.platform === 'win32',
    });

    const info: TerminalSessionInfo = {
      id,
      title,
      shellId: shell.id,
      shellName: shell.name,
      cwd,
      createdAt: Date.now(),
      exited: false,
    };

    const session: InternalSession = {
      info,
      pty: ptyProc,
      buffer: '',
    };

    this.sessions.set(id, session);

    ptyProc.onData((data) => {
      session.buffer += data;
      if (session.buffer.length > MAX_BUFFER_CHARS) {
        session.buffer = session.buffer.slice(session.buffer.length - MAX_BUFFER_CHARS);
      }
      this.broadcast?.({ type: 'terminal:output', id, data });
    });

    ptyProc.onExit(({ exitCode }) => {
      session.info.exited = true;
      session.info.exitCode = exitCode;
      this.broadcast?.({ type: 'terminal:exit', id, exitCode });
      this.broadcast?.({ type: 'terminal:list', sessions: this.listSessions() });
    });

    this.broadcast?.({ type: 'terminal:list', sessions: this.listSessions() });
    return { ...info };
  }

  public writeInput(id: string, data: string) {
    const session = this.sessions.get(id);
    if (!session || session.info.exited) return;
    session.pty.write(data);
  }

  public resizeSession(id: string, cols: number, rows: number) {
    const session = this.sessions.get(id);
    if (!session || session.info.exited) return;
    const safeCols = Math.max(2, Math.min(500, Math.floor(cols)));
    const safeRows = Math.max(2, Math.min(250, Math.floor(rows)));
    try {
      session.pty.resize(safeCols, safeRows);
    } catch {
      // Ignore resize race conditions on exiting PTY
    }
  }

  public renameSession(id: string, title: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    session.info.title = title.trim() || session.info.title;
    this.broadcast?.({ type: 'terminal:list', sessions: this.listSessions() });
  }

  public killSession(id: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    try {
      if (!session.info.exited) {
        session.pty.kill();
      }
    } catch {
      // Already dead
    }
    this.broadcast?.({ type: 'terminal:list', sessions: this.listSessions() });
  }

  public getBuffer(id: string): string {
    return this.sessions.get(id)?.buffer || '';
  }

  public closeAll() {
    for (const session of this.sessions.values()) {
      try {
        if (!session.info.exited) session.pty.kill();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
  }

  public toServerHooks(): TerminalHandlerHooks {
    return {
      getShells: () => this.getShells(),
      listSessions: () => this.listSessions(),
      onConfigChanged: (config) => this.updateConfig(config),
      detachClient: (_ws: WebSocket) => {
        // Sessions stay alive across browser refreshes until explicitly killed or server stops
      },
      closeAll: () => this.closeAll(),
      handleMessage: (_ws, msg: WsClientMessage, send) => {
        try {
          switch (msg.type) {
            case 'terminal:create': {
              const session = this.createSession({
                shellId: msg.shellId,
                title: msg.title,
                cols: msg.cols,
                rows: msg.rows,
                cwd: msg.cwd,
              });
              send({ type: 'terminal:created', requestId: msg.requestId, session });
              break;
            }
            case 'terminal:attach': {
              const data = this.getBuffer(msg.id);
              if (data) {
                send({ type: 'terminal:buffer', id: msg.id, data });
              }
              break;
            }
            case 'terminal:input': {
              this.writeInput(msg.id, msg.data);
              break;
            }
            case 'terminal:resize': {
              this.resizeSession(msg.id, msg.cols, msg.rows);
              break;
            }
            case 'terminal:rename': {
              this.renameSession(msg.id, msg.title);
              break;
            }
            case 'terminal:kill': {
              this.killSession(msg.id);
              break;
            }
          }
        } catch (err) {
          send({
            type: 'terminal:error',
            requestId: 'requestId' in msg ? msg.requestId : undefined,
            id: 'id' in msg ? msg.id : undefined,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      },
    };
  }
}
