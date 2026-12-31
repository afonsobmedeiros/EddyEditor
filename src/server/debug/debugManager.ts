import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  DebugBreakpoint,
  DebugLaunchProfile,
  DebugScope,
  DebugSessionSnapshot,
  DebugStackFrame,
  DebugThread,
  DebugVariable,
  DebugWsClientMessage,
  DebugWsServerMessage,
  DetectedDebugAdapter,
} from '../../shared/debugTypes.js';
import type { EddyConfig } from '../../shared/types.js';
import { openInBrowser } from '../browser.js';
import { getPrivacyTelemetryEnv } from '../privacyEnv.js';
import {
  detectDebugAdapters,
  findRubyExecutable,
  resolvePythonForDebugpy,
} from './adapters.js';
import { DapClient, killProcessTree, type DapRequest } from './dapClient.js';
import {
  findChildDotnetPid,
  findIisExpressExecutable,
  listIisWorkerProcesses,
  loadIisExpressLaunchSettings,
  prepareIisExpressSite,
  waitForPortListening,
} from './iisSupport.js';
import {
  buildAutoPlugAndPlayProfile,
  discoverExecutableCsproj,
  expandVariables,
  inspectDotnetProject,
  loadDotnetLaunchSettings,
  loadEnvFile,
  loadLaunchProfiles,
  resolveBuiltDotnetDll,
  saveLaunchProfiles,
} from './launchProfiles.js';
import { NodeInspectorSession, type DebugSessionAdapter } from './nodeDapBridge.js';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function runShellCommand(
  cmd: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  onOutput: (category: 'stdout' | 'stderr', text: string) => void,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const safeCwd = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
    const child = isWin
      ? spawn(process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', cmd], {
          cwd: safeCwd,
          env: { ...process.env, ...env },
          windowsHide: true,
        })
      : spawn('/bin/sh', ['-c', cmd], { cwd: safeCwd, env: { ...process.env, ...env } });

    child.stdout.on('data', (d: Buffer) => onOutput('stdout', d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => onOutput('stderr', d.toString('utf8')));
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

/**
 * Generic DAP-backed session wrapping DapClient (used by debugpy, netcoredbg, rdbg, and custom DAP adapters).
 */
class DapBackedSession extends EventEmitter implements DebugSessionAdapter {
  private readonly workspaceRoot: string;
  private readonly adapter: DetectedDebugAdapter;
  private readonly adapterID: string;
  private readonly launchRequestType: 'launch' | 'attach';
  private readonly launchArgs: Record<string, unknown>;
  private readonly cwd: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly tcpSpawn?: { command: string; args: string[]; port: number };
  private readonly attachTcp?: { host: string; port: number };
  private readonly autoContinueEntry: boolean;

  private dap = new DapClient();
  private activeDap: DapClient = this.dap;
  private childDaps = new Set<DapClient>();
  private latestBreakpoints = new Map<string, DebugBreakpoint[]>();
  private latestExceptions = { uncaught: false, all: false };
  private helperProc: ChildProcessWithoutNullStreams | null = null;
  private activeThreadId = 1;
  private initialEntryHandled = false;
  private terminated = false;

  constructor(opts: {
    workspaceRoot: string;
    adapter: DetectedDebugAdapter;
    adapterID: string;
    launchRequestType: 'launch' | 'attach';
    launchArgs: Record<string, unknown>;
    cwd: string;
    env: NodeJS.ProcessEnv;
    tcpSpawn?: { command: string; args: string[]; port: number };
    attachTcp?: { host: string; port: number };
    helperProc?: ChildProcessWithoutNullStreams;
    autoContinueEntry?: boolean;
  }) {
    super();
    this.workspaceRoot = opts.workspaceRoot;
    this.adapter = opts.adapter;
    this.adapterID = opts.adapterID;
    this.launchRequestType = opts.launchRequestType;
    this.launchArgs = opts.launchArgs;
    this.cwd = opts.cwd;
    this.env = opts.env;
    this.tcpSpawn = opts.tcpSpawn;
    this.attachTcp = opts.attachTcp;
    this.helperProc = opts.helperProc || null;
    this.autoContinueEntry = Boolean(opts.autoContinueEntry);
  }

  private toRelPosix(absPath?: string): string | undefined {
    if (!absPath) return undefined;
    const rel = path.relative(this.workspaceRoot, absPath);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
    return absPath;
  }

  public async start(breakpointsByPath: Map<string, DebugBreakpoint[]>): Promise<void> {
    this.latestBreakpoints = new Map(breakpointsByPath);
    let initializedFired = false;
    let resolveInitialized: (() => void) | null = null;
    const initializedPromise = new Promise<void>((resolve) => {
      resolveInitialized = resolve;
    });

    this.dap.on('event:initialized', () => {
      initializedFired = true;
      resolveInitialized?.();
    });

    this.dap.on('event:output', (body: Record<string, unknown>) => {
      if (this.terminated) return;
      const rawCat = String(body.category || 'console');
      if (rawCat === 'telemetry') return; // Filter debugpy internal telemetry ("ptvsddebugpy")
      const text = String(body.output || '');
      if (!text) return;
      const category =
        rawCat === 'stderr' || rawCat === 'stdout' || rawCat === 'important' ? rawCat : 'console';
      this.emit('output', { category, text });
    });

    this.dap.on('event:stopped', (body: Record<string, unknown>) => {
      this.activeDap = this.dap;
      const threadId = typeof body.threadId === 'number' ? body.threadId : this.activeThreadId;
      this.activeThreadId = threadId;
      const reason = String(body.reason || 'pause');
      if (this.autoContinueEntry && !this.initialEntryHandled) {
        this.initialEntryHandled = true;
        if (reason !== 'breakpoint') {
          void this.dap.sendRequest('continue', { threadId }).catch(() => {});
          return;
        }
      }
      this.emit('stopped', {
        threadId,
        reason,
        description: typeof body.description === 'string' ? body.description : undefined,
      });
    });

    this.dap.on('event:continued', (body: Record<string, unknown>) => {
      const threadId = typeof body.threadId === 'number' ? body.threadId : this.activeThreadId;
      this.emit('continued', { threadId });
    });

    // Support Python subprocess debugging (Bottle reloader=True, Flask debug=True, Django/Uvicorn --reload!)
    this.dap.on('event:debugpyAttach', (body: Record<string, unknown>) => {
      void this.attachSubprocess(body);
    });

    const finishTerminated = (code: number) => {
      if (this.terminated) return;
      this.terminated = true;
      const cleanupAndEmit = (c: number) => {
        // Ensure DAP adapter (especially netcoredbg.exe on Windows!) exits & releases .pdb/.dll locks immediately on program crash/exit!
        for (const child of Array.from(this.childDaps)) {
          child.dispose();
        }
        this.childDaps.clear();
        void this.dap.disposeAsync().finally(() => {
          this.emit('terminated', c);
        });
      };
      // If a helper process (e.g. Ruby rdbg) is piping stdout, allow a brief drain before closing the session
      if (this.helperProc && this.helperProc.exitCode === null) {
        let done = false;
        const emitNow = (c: number) => {
          if (done) return;
          done = true;
          cleanupAndEmit(c);
        };
        const timer = setTimeout(() => emitNow(code), 200);
        this.helperProc.once('close', (c) => {
          clearTimeout(timer);
          emitNow(c ?? code);
        });
      } else {
        setTimeout(() => cleanupAndEmit(code), 40);
      }
    };

    this.dap.on('event:terminated', () => finishTerminated(0));

    this.dap.on('event:exited', (body: Record<string, unknown>) => {
      const code = typeof body.exitCode === 'number' ? body.exitCode : 0;
      finishTerminated(code);
    });

    this.dap.on('stderr', (text: string) => {
      if (this.terminated) return;
      this.emit('output', { category: 'stderr', text });
    });

    this.dap.on('close', (code: number) => finishTerminated(code ?? 0));

    this.dap.on('dapReverseRequest', (req: DapRequest) => {
      // Reply cleanly to optional reverse requests so adapters never stall
      this.dap.sendResponse(req, false, undefined, `Unsupported reverse request: ${req.command}`);
    });

    // Start transport
    if (this.tcpSpawn) {
      const { command, args, port } = this.tcpSpawn;
      const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
      if (isWinBatch) {
        this.helperProc = spawn(
          process.env.COMSPEC || 'cmd.exe',
          ['/d', '/s', '/c', `"${command}" ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`],
          { cwd: this.cwd, env: this.env, stdio: ['pipe', 'pipe', 'pipe'], windowsVerbatimArguments: true, windowsHide: true },
        );
      } else {
        this.helperProc = spawn(command, args, {
          cwd: this.cwd,
          env: this.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      }
      this.helperProc.stdout.on('data', (d: Buffer) => {
        this.emit('output', { category: 'stdout', text: d.toString('utf8') });
      });
      this.helperProc.stderr.on('data', (d: Buffer) => {
        const txt = d.toString('utf8');
        if (!/DEBUGGER: Debugger can attach via/i.test(txt)) {
          this.emit('output', { category: 'stderr', text: txt });
        }
      });
      this.helperProc.on('exit', (code) => {
        if (!this.terminated) {
          this.terminated = true;
          this.emit('terminated', code ?? 0);
        }
      });

      await this.dap.connectTcp('127.0.0.1', port, 40, 150);
    } else if (this.attachTcp) {
      await this.dap.connectTcp(this.attachTcp.host, this.attachTcp.port, 20, 150);
    } else {
      const cmd = this.adapter.resolvedPath || this.adapter.command;
      this.dap.startStdio(cmd, this.adapter.args, this.cwd, this.env);
    }

    // DAP Handshake Step 1: initialize
    await this.dap.sendRequest('initialize', {
      clientID: 'eddy',
      clientName: 'Eddy Editor',
      adapterID: this.adapterID,
      pathFormat: 'path',
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsVariablePaging: false,
      supportsRunInTerminalRequest: false,
      locale: 'en-US',
    });

    // DAP Handshake Step 2: send launch/attach (do NOT await yet — debugpy sends 'initialized' while launch is in-flight!)
    const launchPromise = this.dap.sendRequest(this.launchRequestType, this.launchArgs, 20000);
    // Avoid unhandled rejection if initialized times out first
    launchPromise.catch(() => {});

    // Wait for initialized event (or short timeout if adapter doesn't emit it before launch completes)
    if (!initializedFired) {
      await Promise.race([
        initializedPromise,
        launchPromise.then(() => undefined).catch(() => undefined),
        new Promise<void>((r) => setTimeout(r, 4000)),
      ]);
    }

    // DAP Handshake Step 3: send all breakpoints before configurationDone
    for (const [absPath, bps] of breakpointsByPath.entries()) {
      await this.setBreakpoints(absPath, bps).catch(() => {});
    }

    // DAP Handshake Step 4: configurationDone
    await this.dap.sendRequest('configurationDone', {}).catch(() => {});

    // Wait for launch/attach to finish
    await launchPromise;
  }

  private async attachSubprocess(body: Record<string, unknown>): Promise<void> {
    if (this.terminated) return;
    const connect = body.connect as { host?: string; port?: number } | undefined;
    if (!connect?.port) return;

    const childDap = new DapClient();
    this.childDaps.add(childDap);

    const subPid = body.subProcessId ? ` (PID ${body.subProcessId})` : '';
    this.emit('output', { category: 'console', text: `[debugpy] Attached to subprocess${subPid}\n` });

    let childInitFired = false;
    let resolveChildInit: (() => void) | null = null;
    const childInitP = new Promise<void>((r) => {
      resolveChildInit = r;
    });

    childDap.on('event:initialized', () => {
      childInitFired = true;
      resolveChildInit?.();
    });

    childDap.on('event:output', (ev: Record<string, unknown>) => {
      if (this.terminated) return;
      const rawCat = String(ev.category || 'console');
      // Parent debugpy already pipes child stdout/stderr; only forward important/console diagnostics from child
      if (rawCat === 'telemetry' || rawCat === 'stdout' || rawCat === 'stderr') return;
      const text = String(ev.output || '');
      if (!text) return;
      this.emit('output', { category: rawCat === 'important' ? 'important' : 'console', text });
    });

    childDap.on('event:stopped', (ev: Record<string, unknown>) => {
      this.activeDap = childDap;
      const threadId = typeof ev.threadId === 'number' ? ev.threadId : this.activeThreadId;
      this.activeThreadId = threadId;
      this.emit('stopped', {
        threadId,
        reason: String(ev.reason || 'pause'),
        description: typeof ev.description === 'string' ? ev.description : undefined,
      });
    });

    childDap.on('event:continued', (ev: Record<string, unknown>) => {
      const threadId = typeof ev.threadId === 'number' ? ev.threadId : this.activeThreadId;
      this.emit('continued', { threadId });
    });

    childDap.on('event:debugpyAttach', (nested: Record<string, unknown>) => {
      void this.attachSubprocess(nested);
    });

    const cleanupChild = () => {
      this.childDaps.delete(childDap);
      if (this.activeDap === childDap) this.activeDap = this.dap;
      childDap.dispose();
    };
    childDap.on('event:terminated', cleanupChild);
    childDap.on('close', cleanupChild);

    try {
      await childDap.connectTcp(connect.host || '127.0.0.1', connect.port, 30, 100);
      await childDap.sendRequest('initialize', {
        clientID: 'eddy',
        clientName: 'Eddy Editor',
        adapterID: 'python',
        pathFormat: 'path',
        linesStartAt1: true,
        columnsStartAt1: true,
        supportsVariableType: true,
      });

      const attachP = childDap.sendRequest('attach', body, 15000);
      attachP.catch(() => {});

      if (!childInitFired) {
        await Promise.race([
          childInitP,
          attachP.then(() => undefined).catch(() => undefined),
          new Promise<void>((r) => setTimeout(r, 3000)),
        ]);
      }

      for (const [absPath, bps] of this.latestBreakpoints.entries()) {
        await this.sendBreakpointsToClient(childDap, absPath, bps).catch(() => {});
      }
      if (this.latestExceptions.uncaught || this.latestExceptions.all) {
        const filters = this.latestExceptions.all
          ? ['raised', 'all', 'user-unhandled']
          : ['uncaught', 'user-unhandled'];
        await childDap.sendRequest('setExceptionBreakpoints', { filters }).catch(() => {});
      }

      await childDap.sendRequest('configurationDone', {}).catch(() => {});
      await attachP;
    } catch (err) {
      cleanupChild();
      this.emit('output', {
        category: 'stderr',
        text: `[debugpy] Subprocess attach failed: ${(err as Error).message}\n`,
      });
    }
  }

  private async sendBreakpointsToClient(
    client: DapClient,
    absPath: string,
    bps: DebugBreakpoint[],
  ): Promise<DebugBreakpoint[]> {
    const enabledBps = bps.filter((b) => b.enabled);
    let normalizedPath = absPath;
    if (process.platform === 'win32') {
      try {
        normalizedPath = fs.realpathSync.native(absPath);
      } catch {
        normalizedPath = path.resolve(absPath);
      }
    }
    const body = await client.sendRequest('setBreakpoints', {
      source: { path: normalizedPath, name: path.basename(normalizedPath) },
      breakpoints: enabledBps.map((b) => ({
        line: b.line,
        ...(b.condition ? { condition: b.condition } : {}),
        ...(b.hitCondition ? { hitCondition: b.hitCondition } : {}),
        ...(b.logMessage ? { logMessage: b.logMessage } : {}),
      })),
    });

    const rawRes = (body.breakpoints as Array<{ verified?: boolean; line?: number; message?: string }>) || [];
    let resIdx = 0;
    return bps.map((bp) => {
      if (!bp.enabled) return { ...bp, verified: false };
      const info = rawRes[resIdx++];
      const verified = Boolean(info?.verified ?? true);
      if (!verified) {
        this.emit('output', {
          category: 'console',
          text: `[breakpoint unverified] ${path.basename(normalizedPath)}:${bp.line}${info?.message ? ` — ${info.message}` : ''}\n`,
        });
      }
      return {
        ...bp,
        verified,
        line: typeof info?.line === 'number' && info.line > 0 ? info.line : bp.line,
        message: info?.message,
      };
    });
  }

  public async setBreakpoints(absPath: string, bps: DebugBreakpoint[]): Promise<DebugBreakpoint[]> {
    this.latestBreakpoints.set(absPath, bps);
    const parentRes = await this.sendBreakpointsToClient(this.dap, absPath, bps);
    for (const child of this.childDaps) {
      await this.sendBreakpointsToClient(child, absPath, bps).catch(() => {});
    }
    return parentRes;
  }

  public async setExceptionBreakpoints(uncaught: boolean, all: boolean): Promise<void> {
    this.latestExceptions = { uncaught, all };
    const filters: string[] = [];
    if (all) {
      filters.push('raised', 'all', 'user-unhandled');
    } else if (uncaught) {
      filters.push('uncaught', 'user-unhandled');
    }
    await this.dap.sendRequest('setExceptionBreakpoints', { filters }).catch(() => {});
    for (const child of this.childDaps) {
      await child.sendRequest('setExceptionBreakpoints', { filters }).catch(() => {});
    }
  }

  public async continue(): Promise<void> {
    await this.activeDap.sendRequest('continue', { threadId: this.activeThreadId });
  }

  public async pause(): Promise<void> {
    await this.activeDap.sendRequest('pause', { threadId: this.activeThreadId });
  }

  public async next(): Promise<void> {
    await this.activeDap.sendRequest('next', { threadId: this.activeThreadId });
  }

  public async stepIn(): Promise<void> {
    await this.activeDap.sendRequest('stepIn', { threadId: this.activeThreadId });
  }

  public async stepOut(): Promise<void> {
    await this.activeDap.sendRequest('stepOut', { threadId: this.activeThreadId });
  }

  public async getThreads(): Promise<DebugThread[]> {
    const body = (await this.activeDap.sendRequest('threads', {}).catch(() => ({}))) as Record<string, unknown>;
    const raw = (body.threads as Array<{ id: number; name?: string }>) || [];
    return raw.map((t) => ({ id: t.id, name: t.name || `Thread #${t.id}` }));
  }

  public async getStackFrames(threadId: number): Promise<DebugStackFrame[]> {
    const body = await this.activeDap.sendRequest('stackTrace', {
      threadId,
      startFrame: 0,
      levels: 40,
    });
    const raw = (body.stackFrames as Array<{
      id: number;
      name?: string;
      line?: number;
      column?: number;
      source?: { path?: string; name?: string };
    }>) || [];

    return raw.map((f) => ({
      id: f.id,
      name: f.name || '(frame)',
      path: this.toRelPosix(f.source?.path),
      sourceName: f.source?.name || (f.source?.path ? path.basename(f.source.path) : undefined),
      line: f.line || 1,
      column: f.column || 1,
    }));
  }

  public async getScopes(frameId: number): Promise<DebugScope[]> {
    const body = await this.activeDap.sendRequest('scopes', { frameId });
    const raw = (body.scopes as Array<{ name: string; variablesReference: number; expensive?: boolean }>) || [];
    return raw.map((s) => ({
      name: s.name,
      variablesReference: s.variablesReference || 0,
      expensive: Boolean(s.expensive),
    }));
  }

  public async getVariables(variablesReference: number): Promise<DebugVariable[]> {
    const body = await this.activeDap.sendRequest('variables', { variablesReference });
    const raw = (body.variables as Array<{
      name: string;
      value: string;
      type?: string;
      variablesReference?: number;
      evaluateName?: string;
    }>) || [];
    return raw.slice(0, 150).map((v) => ({
      name: v.name,
      value: String(v.value ?? ''),
      type: v.type,
      variablesReference: v.variablesReference || 0,
      evaluateName: v.evaluateName,
    }));
  }

  public async evaluate(
    expression: string,
    frameId?: number,
    context: 'watch' | 'repl' | 'hover' = 'repl',
  ): Promise<{ result: string; typeName?: string; variablesReference: number }> {
    const body = await this.activeDap.sendRequest('evaluate', {
      expression,
      ...(frameId !== undefined ? { frameId } : {}),
      context,
    });
    return {
      result: String(body.result ?? ''),
      typeName: typeof body.type === 'string' ? body.type : undefined,
      variablesReference: typeof body.variablesReference === 'number' ? body.variablesReference : 0,
    };
  }

  public async stop(): Promise<void> {
    this.terminated = true;
    const terminate = this.launchRequestType === 'launch';
    for (const child of Array.from(this.childDaps)) {
      await child.sendRequest('disconnect', { terminateDebuggee: terminate }, 1000).catch(() => {});
      await child.disposeAsync();
    }
    this.childDaps.clear();
    await this.dap
      .sendRequest('disconnect', { terminateDebuggee: terminate }, 1200)
      .catch(() => {});
    await this.dap.disposeAsync();
    if (this.helperProc) {
      const hp = this.helperProc;
      this.helperProc = null;
      await killProcessTree(hp);
    }
  }
}

export class DebugManager {
  private readonly workspaceRoot: string;
  private config: EddyConfig;
  private broadcast: ((msg: DebugWsServerMessage) => void) | null = null;
  private activeSession: (DebugSessionAdapter & EventEmitter) | null = null;
  private lastLaunchProfile: DebugLaunchProfile | null = null;
  private lastActiveFile: string | undefined;
  private breakpointsByAbsPath = new Map<string, DebugBreakpoint[]>();
  private snapshot: DebugSessionSnapshot = {
    state: 'idle',
    threads: [],
    stackFrames: [],
  };

  constructor(workspaceRoot: string, config: EddyConfig) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.config = config;
  }

  public attachBroadcast(fn: (msg: DebugWsServerMessage) => void) {
    this.broadcast = fn;
  }

  public updateConfig(config: EddyConfig) {
    const wasEnabled = this.config.debug?.enabled !== false;
    this.config = config;
    if (wasEnabled && config.debug?.enabled === false) {
      void this.stopSession();
    }
  }

  public isEnabled(): boolean {
    return this.config.debug?.enabled !== false;
  }

  public getDetectedAdapters(): DetectedDebugAdapter[] {
    return detectDebugAdapters(
      this.workspaceRoot,
      this.config.debug?.adapters || [],
      this.config.python?.interpreterPath || 'auto',
    );
  }

  public getProfiles(): DebugLaunchProfile[] {
    return loadLaunchProfiles(this.workspaceRoot);
  }

  public saveProfiles(profiles: DebugLaunchProfile[]): DebugLaunchProfile[] {
    return saveLaunchProfiles(this.workspaceRoot, profiles);
  }

  public getSnapshot(): DebugSessionSnapshot {
    return this.snapshot;
  }

  private emitState(patch: Partial<DebugSessionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.broadcast?.({ type: 'debug:state', snapshot: this.snapshot });
  }

  private emitOutput(category: 'console' | 'stdout' | 'stderr' | 'important', text: string) {
    this.broadcast?.({ type: 'debug:output', category, text });
  }

  private resolveAbsPath(relOrAbs: string): string {
    const cleaned = relOrAbs.replace(/^ext:/i, '');
    return path.isAbsolute(cleaned) ? path.normalize(cleaned) : path.resolve(this.workspaceRoot, cleaned);
  }

  private toRelPosix(absPath: string): string {
    const rel = path.relative(this.workspaceRoot, absPath);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
    return absPath;
  }

  private resolveAdapterForProfile(profile: DebugLaunchProfile): DetectedDebugAdapter | null {
    const detected = this.getDetectedAdapters();
    if (profile.adapterId) {
      const exact = detected.find((a) => a.id === profile.adapterId);
      if (exact) return exact;
    }
    const lang = profile.type === 'typescript' ? 'typescript' : profile.type;
    return (
      detected.find((a) => a.languageId === lang && a.detected) ||
      detected.find((a) => a.languageId === lang) ||
      null
    );
  }

  public async startSession(
    requestedProfile: DebugLaunchProfile | undefined,
    activeFileRel: string | undefined,
    initialBreakpoints: DebugBreakpoint[] = [],
  ): Promise<void> {
    if (!this.isEnabled()) {
      throw new Error('Debug module is disabled in Settings.');
    }

    await this.stopSession();

    // Update breakpoint store from client
    this.breakpointsByAbsPath.clear();
    for (const bp of initialBreakpoints) {
      const abs = this.resolveAbsPath(bp.path);
      const list = this.breakpointsByAbsPath.get(abs) || [];
      list.push(bp);
      this.breakpointsByAbsPath.set(abs, list);
    }

    // Resolve Plug & Play auto-profile if none selected or type === 'auto'
    let profile = requestedProfile;
    if (!profile || profile.type === 'auto') {
      const auto = buildAutoPlugAndPlayProfile(this.workspaceRoot, activeFileRel);
      if (!auto) {
        throw new Error(
          'Could not auto-detect a debuggable file or project. Open a .py, .js, .ts, .cs, or .rb file, or create a Launch Profile.',
        );
      }
      profile = auto;
    }

    this.lastLaunchProfile = profile;
    this.lastActiveFile = activeFileRel;

    const activeFileAbs = activeFileRel ? this.resolveAbsPath(activeFileRel) : undefined;
    const adapter = this.resolveAdapterForProfile(profile);
    if (!adapter) {
      throw new Error(`No debug adapter registered for "${profile.type}". Configure one in Settings -> Debug.`);
    }
    if (!adapter.detected) {
      throw new Error(
        `Debug adapter "${adapter.name}" is not installed or not found. ${adapter.installHint || ''}`.trim(),
      );
    }

    const sessionId = `dbg-${Date.now()}`;
    this.emitState({
      state: 'starting',
      sessionId,
      profileName: profile.name,
      languageId: profile.type,
      adapterName: adapter.name,
      threads: [],
      stackFrames: [],
      pausedLocation: undefined,
      errorMessage: undefined,
    });
    this.emitOutput('important', `▶ Starting Debug: ${profile.name} (${adapter.name})\n`);

    // Resolve cwd, envFile, env, args, program
    const cwd = profile.cwd
      ? expandVariables(profile.cwd, this.workspaceRoot, activeFileAbs)
      : activeFileAbs
        ? path.dirname(activeFileAbs)
        : this.workspaceRoot;

    // Never pollute the user's debugged application environment with third-party tool flags
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
    const dotnetBuildEnv = () => ({
      ...mergedEnv,
      ...getPrivacyTelemetryEnv(this.config.privacy, { scope: 'dotnet' }),
    });
    if (profile.envFile) {
      const envAbs = this.resolveAbsPath(expandVariables(profile.envFile, this.workspaceRoot, activeFileAbs));
      Object.assign(mergedEnv, loadEnvFile(envAbs));
    }
    if (profile.env) {
      for (const [k, v] of Object.entries(profile.env)) {
        mergedEnv[k] = expandVariables(String(v), this.workspaceRoot, activeFileAbs);
      }
    }

    const expandedArgs = (profile.args || []).map((a) => expandVariables(a, this.workspaceRoot, activeFileAbs));
    let programAbs = profile.program
      ? this.resolveAbsPath(expandVariables(profile.program, this.workspaceRoot, activeFileAbs))
      : activeFileAbs || '';

    // Execute explicit preLaunchTask if configured
    if (profile.preLaunchTask?.trim()) {
      const taskCmd = expandVariables(profile.preLaunchTask, this.workspaceRoot, activeFileAbs);
      let taskCwd = cwd;
      if (!taskCwd || !fs.existsSync(taskCwd)) {
        const expandedMod = profile.module
          ? this.resolveAbsPath(expandVariables(profile.module, this.workspaceRoot, activeFileAbs))
          : '';
        if (expandedMod && fs.existsSync(expandedMod)) {
          taskCwd = fs.statSync(expandedMod).isDirectory() ? expandedMod : path.dirname(expandedMod);
        } else {
          taskCwd = this.workspaceRoot;
        }
      }
      this.emitOutput('console', `[cwd] ${taskCwd}\n$ ${taskCmd}\n`);
      const code = await runShellCommand(taskCmd, taskCwd, mergedEnv, (cat, text) => this.emitOutput(cat, text));
      if (code !== 0) {
        throw new Error(`preLaunchTask failed with exit code ${code}`);
      }
    }

    const justMyCode = profile.justMyCode ?? this.config.debug?.justMyCode ?? true;
    let session: (DebugSessionAdapter & EventEmitter) | null = null;

    // 1. Native Node.js Inspector Bridge (JavaScript / TypeScript)
    if (adapter.transport === 'builtin-node') {
      if (!programAbs || !fs.existsSync(programAbs)) {
        throw new Error(`JavaScript/TypeScript file not found: ${programAbs || '(none)'}`);
      }
      session = new NodeInspectorSession({
        workspaceRoot: this.workspaceRoot,
        programAbs,
        args: expandedArgs,
        cwd,
        env: mergedEnv,
        stopOnEntry: profile.stopOnEntry,
        nodeExecutable: adapter.resolvedPath || process.execPath,
      });
    }
    // 2. Python (debugpy)
    else if (profile.type === 'python') {
      const { targetPython } = resolvePythonForDebugpy(
        this.workspaceRoot,
        this.config.python?.interpreterPath || 'auto',
      );
      const isTcpAttach = profile.request === 'attach' && !profile.processId;
      const launchArgs: Record<string, unknown> = {
        cwd,
        justMyCode,
        ...(profile.extraArgs || {}),
      };
      if (profile.request === 'attach') {
        if (profile.processId) {
          launchArgs.processId = profile.processId;
        } else {
          launchArgs.pathMappings = [{ localRoot: this.workspaceRoot, remoteRoot: this.workspaceRoot }];
        }
      } else {
        launchArgs.args = expandedArgs;
        launchArgs.env = {
          PYDEVD_DISABLE_FILE_VALIDATION: '1',
          ...(profile.env || {}),
        };
        launchArgs.console = 'internalConsole';
        launchArgs.redirectOutput = true;
        launchArgs.stopOnEntry = Boolean(profile.stopOnEntry);
        if (profile.module) {
          launchArgs.module = profile.module;
        } else {
          if (!programAbs || !fs.existsSync(programAbs)) {
            throw new Error(`Python script not found: ${programAbs || '(none)'}`);
          }
          launchArgs.program = programAbs;
        }
        if (targetPython) {
          launchArgs.python = [targetPython, '-Xfrozen_modules=off'];
        }
        if (launchArgs.subProcess === undefined) {
          launchArgs.subProcess = true;
        }
      }
      session = new DapBackedSession({
        workspaceRoot: this.workspaceRoot,
        adapter,
        adapterID: 'python',
        launchRequestType: profile.request,
        launchArgs,
        cwd,
        env: mergedEnv,
        ...(isTcpAttach
          ? { attachTcp: { host: profile.host || '127.0.0.1', port: profile.port || 5678 } }
          : {}),
      });
    }
    // 3. C# (.NET via netcoredbg — Kestrel, IIS Express, or Local IIS w3wp.exe Attach)
    else if (profile.type === 'csharp') {
      const iisCfg = profile.iis;

      // 3a. Local IIS / IIS Express Attach (w3wp.exe or running iisexpress.exe)
      if (iisCfg?.mode === 'attach-w3wp') {
        if (process.platform !== 'win32') {
          throw new Error('Local IIS (w3wp.exe) attach debugging is only supported on Windows.');
        }
        let targetPid = profile.processId;
        if (!targetPid) {
          const workers = listIisWorkerProcesses();
          const poolNeedle = (iisCfg.appPool || '').trim().toLowerCase();
          const siteNeedle = (iisCfg.siteName || '').trim().toLowerCase();
          const matched = poolNeedle
            ? workers.find((w) => (w.appPool || '').toLowerCase() === poolNeedle)
            : siteNeedle
              ? workers.find((w) => (w.site || '').toLowerCase() === siteNeedle)
              : workers.find((w) => w.name.toLowerCase() === 'w3wp.exe') || workers[0];

          if (!matched) {
            const detail = poolNeedle
              ? `No running IIS worker process found for Application Pool "${iisCfg.appPool}".`
              : 'No running IIS worker processes (w3wp.exe / iisexpress.exe) found.';
            throw new Error(
              `${detail} Make sure the site is started (hit it once in a browser to wake w3wp.exe) or pick a PID in Launch Profiles.`,
            );
          }
          targetPid = matched.pid;
          this.emitOutput(
            'console',
            `[IIS] Resolved ${matched.name} PID ${matched.pid}${matched.appPool ? ` (AppPool: ${matched.appPool})` : ''}${matched.site ? ` (Site: ${matched.site})` : ''}\n`,
          );
        }

        const attachArgs: Record<string, unknown> = {
          processId: targetPid,
          justMyCode,
          ...(profile.extraArgs || {}),
        };
        session = new DapBackedSession({
          workspaceRoot: this.workspaceRoot,
          adapter,
          adapterID: 'coreclr',
          launchRequestType: 'attach',
          launchArgs: attachArgs,
          cwd,
          env: mergedEnv,
        });
      }
      // 3b. IIS Express Build & Launch (Visual Studio-style ASP.NET Core hosting on IIS Express)
      else if (iisCfg?.mode === 'express') {
        if (process.platform !== 'win32') {
          throw new Error('IIS Express debugging is only supported on Windows.');
        }
        const iisExe = findIisExpressExecutable(iisCfg.iisExpressPath);
        if (!iisExe) {
          throw new Error(
            'IIS Express (iisexpress.exe) was not found in "C:\\Program Files\\IIS Express". Install IIS Express or specify iis.iisExpressPath in launch.json.',
          );
        }

        let dllPath = programAbs;
        let csprojAbs: string | null = null;
        if (!dllPath || !dllPath.toLowerCase().endsWith('.dll')) {
          csprojAbs = profile.module
            ? this.resolveAbsPath(expandVariables(profile.module, this.workspaceRoot, activeFileAbs))
            : discoverExecutableCsproj(this.workspaceRoot, activeFileAbs);
          if (!csprojAbs || !fs.existsSync(csprojAbs)) {
            throw new Error(
              'Could not locate a .NET Web .csproj to run with IIS Express. Specify "module" (.csproj) in your Launch Profile.',
            );
          }
          const projInfo = inspectDotnetProject(csprojAbs);
          if (projInfo.isNetFramework) {
            throw new Error(
              `Project "${path.basename(csprojAbs)}" targets .NET Framework (${projInfo.targetFrameworks.join(', ') || 'Legacy MSBuild'}). ` +
                'Open-source netcoredbg supports .NET Core / .NET 5–11 only; debug legacy .NET Framework 4.x projects in Visual Studio.',
            );
          }

          this.emitOutput('console', `[IIS Express] Building ${path.basename(csprojAbs)} (Debug)...\n`);
          const buildCode = await runShellCommand(
            `dotnet build "${csprojAbs}" -c Debug --nologo --tl:off -v:q -clp:ErrorsOnly`,
            path.dirname(csprojAbs),
            dotnetBuildEnv(),
            (cat, text) => this.emitOutput(cat, text),
          );
          if (buildCode !== 0) {
            throw new Error(`dotnet build failed with exit code ${buildCode}`);
          }
          const builtDll = resolveBuiltDotnetDll(csprojAbs);
          if (!builtDll) {
            throw new Error(
              `Build succeeded but output .dll was not found under ${path.join(path.dirname(csprojAbs), 'bin', 'Debug')}`,
            );
          }
          dllPath = builtDll;
          this.emitOutput('console', `[IIS Express] Resolved .NET binary: ${dllPath}\n`);
        }

        const projectDir = csprojAbs ? path.dirname(csprojAbs) : profile.cwd ? cwd : path.dirname(dllPath);
        const lsIis = csprojAbs ? loadIisExpressLaunchSettings(csprojAbs) : null;
        if (lsIis) {
          this.emitOutput('console', `[IIS Express] Loaded launchSettings.json (${lsIis.profileName || 'IIS Express'})\n`);
        }

        const hostingModel = iisCfg.hostingModel === 'outofprocess' ? 'outofprocess' : 'inprocess';
        const site = await prepareIisExpressSite({
          iisExpressExe: iisExe,
          projectDir,
          dllPath,
          siteName: iisCfg.siteName || path.basename(projectDir),
          applicationUrl: iisCfg.applicationUrl || lsIis?.applicationUrl,
          sslPort: iisCfg.sslPort ?? lsIis?.sslPort,
          hostingModel,
          customConfigPath: iisCfg.configPath
            ? this.resolveAbsPath(expandVariables(iisCfg.configPath, this.workspaceRoot, activeFileAbs))
            : undefined,
          launchUrl: iisCfg.launchUrl ?? lsIis?.launchUrl,
        });

        const iisEnv: NodeJS.ProcessEnv = {
          ...mergedEnv,
          ASPNETCORE_ENVIRONMENT: 'Development',
          ...(lsIis?.env || {}),
          ...(profile.env || {}),
          LAUNCHER_PATH: 'dotnet',
          LAUNCHER_ARGS: `"${dllPath}"`,
        };

        const iisArgs = [
          `/config:${site.configPath}`,
          `/site:${site.siteName}`,
          '/apppool:Clr4IntegratedAppPool',
        ];
        this.emitOutput(
          'console',
          `[IIS Express] Starting site "${site.siteName}" (${hostingModel}) at ${site.applicationUrl}${site.sslPort ? ` (HTTPS :${site.sslPort})` : ''}\n`,
        );

        const iisProc = spawn(iisExe, iisArgs, {
          cwd: projectDir,
          env: iisEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });

        let iisEarlyExit: { code: number | null; stderr: string } | null = null;
        let iisStderrBuf = '';
        iisProc.stdout.on('data', (d: Buffer) => {
          this.emitOutput('stdout', d.toString('utf8'));
        });
        iisProc.stderr.on('data', (d: Buffer) => {
          const txt = d.toString('utf8');
          iisStderrBuf += txt;
          this.emitOutput('stderr', txt);
        });
        iisProc.on('exit', (code) => {
          iisEarlyExit = { code, stderr: iisStderrBuf };
        });

        const ready = await waitForPortListening('127.0.0.1', site.httpPort, 15_000);
        if (!ready || iisEarlyExit) {
          await killProcessTree(iisProc);
          const extra = iisStderrBuf.trim() ? `\n${iisStderrBuf.trim().slice(0, 400)}` : '';
          throw new Error(
            `IIS Express failed to start listening on port ${site.httpPort}.${extra}`,
          );
        }

        // Warm up IIS Express so AspNetCoreModuleV2 initializes CLR / spawns child dotnet.exe
        this.emitOutput('console', `[IIS Express] Listening on ${site.applicationUrl} — initializing ASP.NET Core runtime...\n`);
        try {
          const ac = new AbortController();
          const t = setTimeout(() => ac.abort(), 3000);
          await fetch(site.applicationUrl, { method: 'HEAD', signal: ac.signal }).catch(() => {});
          clearTimeout(t);
        } catch {
          // ignore warmup error
        }

        let attachPid = iisProc.pid!;
        if (hostingModel === 'outofprocess' && iisProc.pid) {
          for (let attempt = 0; attempt < 20; attempt++) {
            const childPid = findChildDotnetPid(iisProc.pid);
            if (childPid) {
              attachPid = childPid;
              break;
            }
            await new Promise((r) => setTimeout(r, 250));
          }
        }

        this.emitOutput(
          'console',
          `[IIS Express] Attaching netcoredbg to PID ${attachPid} (${hostingModel === 'outofprocess' && attachPid !== iisProc.pid ? 'dotnet.exe' : 'iisexpress.exe'})...\n`,
        );

        const attachArgs: Record<string, unknown> = {
          processId: attachPid,
          justMyCode: profile.justMyCode ?? false,
          ...(profile.extraArgs || {}),
        };

        session = new DapBackedSession({
          workspaceRoot: this.workspaceRoot,
          adapter,
          adapterID: 'coreclr',
          launchRequestType: 'attach',
          launchArgs: attachArgs,
          cwd: projectDir,
          env: iisEnv,
          helperProc: iisProc,
        });

        const shouldOpenBrowser = iisCfg.launchBrowser ?? lsIis?.launchBrowser ?? false;
        if (shouldOpenBrowser) {
          setTimeout(() => {
            if (this.activeSession === session) {
              openInBrowser(site.browseUrl, {
                mode: 'default',
                customExecutable: '',
                appMode: false,
                userDataDir: '',
                extraArgs: [],
              });
            }
          }, 800);
        }
      }
      // 3c. Direct Kestrel / .NET Executable launch or PID attach
      else {
      let dllPath = programAbs;
      let launchSettingsEnv: Record<string, string> = {};
      let launchSettingsArgs: string[] = [];

      if (profile.request === 'launch') {
        if (!dllPath || !dllPath.toLowerCase().endsWith('.dll')) {
          const csprojAbs = profile.module
            ? this.resolveAbsPath(expandVariables(profile.module, this.workspaceRoot, activeFileAbs))
            : discoverExecutableCsproj(this.workspaceRoot, activeFileAbs);
          if (!csprojAbs || !fs.existsSync(csprojAbs)) {
            throw new Error(
              'Could not locate an executable .csproj to build/debug. Specify "program" (.dll) or "module" (.csproj) in a Launch Profile.',
            );
          }
          const projInfo = inspectDotnetProject(csprojAbs);
          if (projInfo.isNetFramework) {
            throw new Error(
              `Project "${path.basename(csprojAbs)}" targets .NET Framework (${projInfo.targetFrameworks.join(', ') || 'Legacy MSBuild'}). ` +
                'Open-source netcoredbg supports .NET Core / .NET 5–11 only; debug legacy .NET Framework 4.x projects in Visual Studio.',
            );
          }

          // Load Visual Studio Properties/launchSettings.json defaults (ASPNETCORE_ENVIRONMENT, ASPNETCORE_URLS, args)
          const ls = loadDotnetLaunchSettings(csprojAbs);
          if (ls) {
            launchSettingsEnv = ls.env;
            launchSettingsArgs = ls.args;
            this.emitOutput('console', `Loaded launchSettings.json profile: ${ls.profileName}\n`);
          }

          this.emitOutput('console', `Building ${path.basename(csprojAbs)} (Debug)...\n`);
          const buildCode = await runShellCommand(
            `dotnet build "${csprojAbs}" -c Debug --nologo --tl:off -v:q -clp:ErrorsOnly`,
            path.dirname(csprojAbs),
            dotnetBuildEnv(),
            (cat, text) => this.emitOutput(cat, text),
          );
          if (buildCode !== 0) {
            throw new Error(`dotnet build failed with exit code ${buildCode}`);
          }
          const builtDll = resolveBuiltDotnetDll(csprojAbs);
          if (!builtDll) {
            throw new Error(
              `Build succeeded but output .dll was not found under ${path.join(path.dirname(csprojAbs), 'bin', 'Debug')}`,
            );
          }
          dllPath = builtDll;
          this.emitOutput('console', `Resolved .NET binary: ${dllPath}\n`);
        }
      }

      const finalDotnetEnv: Record<string, string> = {
        ...launchSettingsEnv,
        ...(profile.env || {}),
      };
      const finalDotnetArgs = expandedArgs.length > 0 ? expandedArgs : launchSettingsArgs;

      const launchArgs: Record<string, unknown> =
        profile.request === 'attach'
          ? { processId: profile.processId, ...(profile.extraArgs || {}) }
          : {
              program: dllPath,
              args: finalDotnetArgs,
              cwd: profile.cwd ? cwd : path.dirname(dllPath),
              env: finalDotnetEnv,
              console: 'internalConsole',
              stopAtEntry: Boolean(profile.stopOnEntry),
              justMyCode,
              ...(profile.extraArgs || {}),
            };

      session = new DapBackedSession({
        workspaceRoot: this.workspaceRoot,
        adapter,
        adapterID: 'coreclr',
        launchRequestType: profile.request,
        launchArgs,
        cwd: profile.cwd ? cwd : path.dirname(dllPath || this.workspaceRoot),
        env: { ...mergedEnv, ...finalDotnetEnv },
      });
      }
    }
    // 4. Ruby (rdbg DAP over TCP)
    else if (profile.type === 'ruby') {
      if (profile.request === 'attach') {
        session = new DapBackedSession({
          workspaceRoot: this.workspaceRoot,
          adapter,
          adapterID: 'rdbg',
          launchRequestType: 'attach',
          launchArgs: { ...(profile.extraArgs || {}) },
          cwd,
          env: mergedEnv,
          attachTcp: { host: profile.host || '127.0.0.1', port: profile.port || 12345 },
        });
      } else {
        if (!programAbs || !fs.existsSync(programAbs)) {
          throw new Error(`Ruby script not found: ${programAbs || '(none)'}`);
        }
        const port = await getFreePort();
        const rdbgBin = adapter.resolvedPath || adapter.command;
        const rubyExe = findRubyExecutable();
        // Ensure Ruby's bin directory is on PATH so rdbg.bat resolves ruby.exe cleanly
        if (rubyExe) {
          const rubyDir = path.dirname(rubyExe);
          mergedEnv.PATH = `${rubyDir}${path.delimiter}${mergedEnv.PATH || ''}`;
        }
        // Use --open (NOT --open=vscode) so rdbg auto-detects DAP via Content-Length without trying to spawn VS Code!
        const rdbgArgs = [
          '--open',
          '--host=127.0.0.1',
          `--port=${port}`,
          '--',
          programAbs,
          ...expandedArgs,
        ];

        session = new DapBackedSession({
          workspaceRoot: this.workspaceRoot,
          adapter,
          adapterID: 'rdbg',
          launchRequestType: 'attach',
          launchArgs: {
            localfs: true,
            ...(profile.stopOnEntry ? {} : { stopOnEntry: false }),
            ...(profile.extraArgs || {}),
          },
          cwd,
          env: mergedEnv,
          tcpSpawn: { command: rdbgBin, args: rdbgArgs, port },
          autoContinueEntry: !profile.stopOnEntry,
        });
      }
    }
    // 5. Generic custom DAP adapter (any language user adds in Debug Adapters table!)
    else {
      const launchArgs: Record<string, unknown> = {
        program: programAbs,
        args: expandedArgs,
        cwd,
        env: profile.env || {},
        stopOnEntry: Boolean(profile.stopOnEntry),
        ...(profile.extraArgs || {}),
      };
      session = new DapBackedSession({
        workspaceRoot: this.workspaceRoot,
        adapter,
        adapterID: profile.type,
        launchRequestType: profile.request,
        launchArgs,
        cwd,
        env: mergedEnv,
        ...(adapter.transport === 'tcp' && profile.port
          ? { attachTcp: { host: profile.host || '127.0.0.1', port: profile.port } }
          : {}),
      });
    }

    this.activeSession = session;

    session.on('output', ({ category, text }: { category: 'console' | 'stdout' | 'stderr' | 'important'; text: string }) => {
      this.emitOutput(category, text);
    });

    session.on('stopped', async (ev: { threadId: number; reason?: string; description?: string; frames?: DebugStackFrame[] }) => {
      if (this.activeSession !== session) return;
      try {
        const threads = await session!.getThreads().catch(() => [{ id: ev.threadId, name: `Thread #${ev.threadId}` }]);
        const frames = ev.frames && ev.frames.length > 0
          ? ev.frames
          : await session!.getStackFrames(ev.threadId).catch(() => []);
        const top = frames[0];
        this.emitState({
          state: 'paused',
          activeThreadId: ev.threadId,
          activeFrameId: top?.id,
          threads,
          stackFrames: frames,
          pausedLocation: top?.path
            ? {
                path: top.path,
                line: top.line,
                column: top.column,
                reason: ev.reason,
                description: ev.description,
              }
            : undefined,
        });
      } catch (err) {
        this.emitOutput('stderr', `Failed to read stack trace: ${(err as Error).message}\n`);
      }
    });

    session.on('continued', () => {
      if (this.activeSession !== session) return;
      this.emitState({
        state: 'running',
        pausedLocation: undefined,
        stackFrames: [],
        activeFrameId: undefined,
      });
    });

    session.on('terminated', (code: number) => {
      if (this.activeSession !== session) return;
      this.activeSession = null;
      this.emitOutput('important', `■ Debug session ended (exit code ${code ?? 0})\n`);
      this.emitState({
        state: 'idle',
        pausedLocation: undefined,
        threads: [],
        stackFrames: [],
        activeFrameId: undefined,
      });
    });

    try {
      await session.start(this.breakpointsByAbsPath);
      if (this.config.debug?.breakOnUncaughtExceptions || this.config.debug?.breakOnAllExceptions) {
        await session
          .setExceptionBreakpoints(
            Boolean(this.config.debug?.breakOnUncaughtExceptions),
            Boolean(this.config.debug?.breakOnAllExceptions),
          )
          .catch(() => {});
      }
      if (this.activeSession === session && this.snapshot.state === 'starting') {
        this.emitState({ state: 'running' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emitOutput('stderr', `Debug launch failed: ${msg}\n`);
      await session.stop().catch(() => {});
      if (this.activeSession === session) this.activeSession = null;
      this.emitState({
        state: 'error',
        errorMessage: msg,
        pausedLocation: undefined,
        threads: [],
        stackFrames: [],
      });
      throw err;
    }
  }

  public async stopSession(): Promise<void> {
    const sess = this.activeSession;
    this.activeSession = null;
    if (sess) {
      await sess.stop().catch(() => {});
      this.emitOutput('important', '■ Debug session stopped\n');
    }
    if (this.snapshot.state !== 'idle') {
      this.emitState({
        state: 'idle',
        pausedLocation: undefined,
        threads: [],
        stackFrames: [],
        activeFrameId: undefined,
        errorMessage: undefined,
      });
    }
  }

  public async handleWsMessage(
    msg: DebugWsClientMessage,
    send: (payload: DebugWsServerMessage) => void,
  ): Promise<void> {
    try {
      if (msg.type === 'debug:start') {
        await this.startSession(msg.profile, msg.activeFile, msg.breakpoints || []);
      } else if (msg.type === 'debug:stop') {
        await this.stopSession();
      } else if (msg.type === 'debug:restart') {
        await this.startSession(
          this.lastLaunchProfile || undefined,
          msg.activeFile || this.lastActiveFile,
          msg.breakpoints || Array.from(this.breakpointsByAbsPath.values()).flat(),
        );
      } else if (msg.type === 'debug:continue') {
        await this.activeSession?.continue();
      } else if (msg.type === 'debug:pause') {
        await this.activeSession?.pause();
      } else if (msg.type === 'debug:next') {
        await this.activeSession?.next();
      } else if (msg.type === 'debug:stepIn') {
        await this.activeSession?.stepIn();
      } else if (msg.type === 'debug:stepOut') {
        await this.activeSession?.stepOut();
      } else if (msg.type === 'debug:setBreakpoints') {
        const abs = this.resolveAbsPath(msg.path);
        this.breakpointsByAbsPath.set(abs, msg.breakpoints);
        if (this.activeSession) {
          const verified = await this.activeSession.setBreakpoints(abs, msg.breakpoints);
          send({ type: 'debug:breakpointsUpdated', path: this.toRelPosix(abs), breakpoints: verified });
        }
      } else if (msg.type === 'debug:setExceptionBreakpoints') {
        await this.activeSession?.setExceptionBreakpoints(msg.uncaught, msg.all);
      } else if (msg.type === 'debug:selectFrame') {
        const frame = this.snapshot.stackFrames.find((f) => f.id === msg.frameId);
        if (frame) {
          this.emitState({
            activeFrameId: frame.id,
            pausedLocation: frame.path
              ? { path: frame.path, line: frame.line, column: frame.column, reason: this.snapshot.pausedLocation?.reason }
              : this.snapshot.pausedLocation,
          });
        }
      } else if (msg.type === 'debug:scopes') {
        const scopes = this.activeSession ? await this.activeSession.getScopes(msg.frameId) : [];
        send({ type: 'debug:scopesResult', requestId: msg.requestId, scopes });
      } else if (msg.type === 'debug:variables') {
        const variables = this.activeSession ? await this.activeSession.getVariables(msg.variablesReference) : [];
        send({
          type: 'debug:variablesResult',
          requestId: msg.requestId,
          variablesReference: msg.variablesReference,
          variables,
        });
      } else if (msg.type === 'debug:evaluate') {
        if (!this.activeSession) {
          send({ type: 'debug:evaluateResult', requestId: msg.requestId, error: 'No active debug session' });
          return;
        }
        try {
          const res = await this.activeSession.evaluate(msg.expression, msg.frameId, msg.context || 'repl');
          send({
            type: 'debug:evaluateResult',
            requestId: msg.requestId,
            result: res.result,
            typeName: res.typeName,
            variablesReference: res.variablesReference,
          });
        } catch (err) {
          send({
            type: 'debug:evaluateResult',
            requestId: msg.requestId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } catch (err) {
      send({
        type: 'debug:error',
        requestId: 'requestId' in msg ? msg.requestId : undefined,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
