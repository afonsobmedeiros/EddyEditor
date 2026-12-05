import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  DebugBreakpoint,
  DebugScope,
  DebugStackFrame,
  DebugThread,
  DebugVariable,
} from '../../shared/debugTypes.js';
import { killProcessTree } from './dapClient.js';

interface CdpCallFrame {
  callFrameId: string;
  functionName: string;
  location: { scriptId: string; lineNumber: number; columnNumber?: number };
  url: string;
  scopeChain: Array<{
    type: string;
    name?: string;
    object: { objectId?: string; description?: string };
  }>;
}

interface CdpRemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}

export interface DebugSessionAdapter {
  start(breakpointsByPath: Map<string, DebugBreakpoint[]>): Promise<void>;
  stop(): Promise<void>;
  continue(): Promise<void>;
  pause(): Promise<void>;
  next(): Promise<void>;
  stepIn(): Promise<void>;
  stepOut(): Promise<void>;
  setBreakpoints(absPath: string, bps: DebugBreakpoint[]): Promise<DebugBreakpoint[]>;
  setExceptionBreakpoints(uncaught: boolean, all: boolean): Promise<void>;
  getThreads(): Promise<DebugThread[]>;
  getStackFrames(threadId: number): Promise<DebugStackFrame[]>;
  getScopes(frameId: number): Promise<DebugScope[]>;
  getVariables(variablesReference: number): Promise<DebugVariable[]>;
  evaluate(
    expression: string,
    frameId?: number,
    context?: 'watch' | 'repl' | 'hover',
  ): Promise<{ result: string; typeName?: string; variablesReference: number }>;
}

function formatCdpObject(obj?: CdpRemoteObject): string {
  if (!obj) return 'undefined';
  if (obj.unserializableValue) return obj.unserializableValue;
  if (obj.type === 'string') return JSON.stringify(obj.value ?? '');
  if (obj.type === 'undefined') return 'undefined';
  if (obj.subtype === 'null') return 'null';
  if (obj.value !== undefined) return String(obj.value);
  return obj.description || obj.className || obj.type;
}

/**
 * Lightweight native Node.js Inspector (CDP) -> Eddy DebugSession bridge.
 * Zero external packages! Supports JavaScript (.js/.mjs/.cjs) and TypeScript (.ts on Node 22+).
 */
export class NodeInspectorSession extends EventEmitter implements DebugSessionAdapter {
  private readonly workspaceRoot: string;
  private readonly programAbs: string;
  private readonly args: string[];
  private readonly cwd: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly stopOnEntry: boolean;
  private readonly nodeExecutable: string;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private ws: WebSocket | null = null;
  private cdpId = 1;
  private pending = new Map<number, { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  private scriptIdToPath = new Map<string, string>();
  private breakpointIdsByPath = new Map<string, string[]>();
  private frameIdToCdpId = new Map<number, string>();
  private frameIdToScopes = new Map<number, DebugScope[]>();
  private varRefToObjectId = new Map<number, string>();
  private nextVarRef = 1;
  private isPaused = false;
  private initialEntryResumeDone = false;
  private stopped = false;

  constructor(opts: {
    workspaceRoot: string;
    programAbs: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    stopOnEntry?: boolean;
    nodeExecutable?: string;
  }) {
    super();
    this.workspaceRoot = opts.workspaceRoot;
    this.programAbs = opts.programAbs;
    this.args = opts.args;
    this.cwd = opts.cwd;
    this.env = opts.env;
    this.stopOnEntry = Boolean(opts.stopOnEntry);
    this.nodeExecutable = opts.nodeExecutable || process.execPath;
  }

  private toRelPosix(filePathOrUrl: string): string {
    let abs = filePathOrUrl;
    if (abs.startsWith('file://')) {
      try {
        abs = fileURLToPath(abs);
      } catch {
        // keep as-is
      }
    }
    const rel = path.relative(this.workspaceRoot, abs);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
    return abs;
  }

  private sendCdp(method: string, params: Record<string, unknown> = {}, timeoutMs = 10000): Promise<Record<string, unknown>> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Node Inspector WebSocket is not connected'));
    }
    const id = this.cdpId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP "${method}" timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  public async start(breakpointsByPath: Map<string, DebugBreakpoint[]>): Promise<void> {
    const ext = path.extname(this.programAbs).toLowerCase();
    const nodeArgs = ['--inspect-brk=127.0.0.1:0'];
    if (ext === '.ts' || ext === '.mts' || ext === '.cts') {
      nodeArgs.push('--experimental-strip-types');
    }
    nodeArgs.push(this.programAbs, ...this.args);

    this.proc = spawn(this.nodeExecutable, nodeArgs, {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.proc.stdout.on('data', (chunk: Buffer) => {
      this.emit('output', { category: 'stdout', text: chunk.toString('utf8') });
    });

    const wsUrl = await new Promise<string>((resolve, reject) => {
      let stderrBuf = '';
      let resolved = false;
      const timer = setTimeout(() => {
        if (!resolved) reject(new Error('Timed out waiting for Node.js Inspector URL'));
      }, 12000);

      this.proc!.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrBuf += text;
        const m = stderrBuf.match(/ws:\/\/127\.0\.0\.1:\d+\/[^\s\r\n]+/);
        if (m && !resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve(m[0]);
        } else if (/Waiting for the debugger to disconnect/i.test(text)) {
          // Script finished executing; close inspector socket so Node exits cleanly immediately
          try {
            this.ws?.close();
          } catch {
            // ignore
          }
        } else if (!/Debugger (listening|attached)|For help, see: https:\/\/nodejs\.org\/en\/docs\/inspector/i.test(text)) {
          this.emit('output', { category: 'stderr', text });
        }
      });

      this.proc!.once('error', (err) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      this.proc!.once('exit', (code) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          reject(new Error(`Node process exited early (code ${code ?? 'unknown'}): ${stderrBuf.trim()}`));
        } else if (!this.stopped) {
          this.stopped = true;
          this.emit('terminated', code ?? 0);
        }
      });
    });

    this.ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      this.ws!.addEventListener('open', () => resolve(), { once: true });
      this.ws!.addEventListener('error', () => reject(new Error('Failed to connect to Node Inspector')), { once: true });
    });

    this.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
          else p.resolve(msg.result || {});
        } else if (msg.method) {
          this.handleCdpEvent(msg.method, msg.params || {});
        }
      } catch {
        // ignore
      }
    });

    this.ws.addEventListener('close', () => {
      if (!this.stopped) {
        this.stopped = true;
        this.emit('terminated', 0);
      }
    });

    await this.sendCdp('Debugger.enable');
    await this.sendCdp('Runtime.enable');

    // Register all initial breakpoints before releasing --inspect-brk
    for (const [absPath, bps] of breakpointsByPath.entries()) {
      await this.setBreakpoints(absPath, bps);
    }

    await this.sendCdp('Runtime.runIfWaitingForDebugger');
  }

  private handleCdpEvent(method: string, params: Record<string, unknown>) {
    if (method === 'Debugger.scriptParsed') {
      const scriptId = String(params.scriptId || '');
      const url = String(params.url || '');
      if (scriptId && url) {
        this.scriptIdToPath.set(scriptId, url);
      }
      return;
    }

    if (method === 'Debugger.paused') {
      const reason = String(params.reason || 'pause');
      const callFrames = (params.callFrames as CdpCallFrame[]) || [];

      // Skip initial --inspect-brk pause at line 1 unless user requested stopOnEntry
      if (!this.initialEntryResumeDone) {
        this.initialEntryResumeDone = true;
        const firstFrame = callFrames[0];
        const hitBps = Array.isArray(params.hitBreakpoints) ? params.hitBreakpoints : [];
        if (!this.stopOnEntry && hitBps.length === 0 && (reason === 'Break on start' || reason === 'other' || reason === 'debugCommand')) {
          // Check if user explicitly set a breakpoint on line 1 of the entry script
          const frameLine1 = (firstFrame?.location?.lineNumber ?? 0) + 1;
          const isLine1Bp = Array.from(this.breakpointIdsByPath.keys()).some((p) => {
            const url = this.scriptIdToPath.get(firstFrame?.location?.scriptId || '') || firstFrame?.url || '';
            const normUrl = url.startsWith('file://') ? fileURLToPath(url).toLowerCase() : url.toLowerCase();
            return normUrl === p.toLowerCase() && frameLine1 === 1;
          });
          if (!isLine1Bp) {
            void this.sendCdp('Debugger.resume').catch(() => {});
            return;
          }
        }
      }

      this.isPaused = true;
      this.frameIdToCdpId.clear();
      this.frameIdToScopes.clear();
      this.varRefToObjectId.clear();
      this.nextVarRef = 1;

      const frames: DebugStackFrame[] = callFrames.map((cf, idx) => {
        const frameId = idx + 1;
        this.frameIdToCdpId.set(frameId, cf.callFrameId);

        const scopes: DebugScope[] = [];
        for (const sc of cf.scopeChain || []) {
          if (sc.type === 'global' && !sc.object?.objectId) continue;
          if (!sc.object?.objectId) continue;
          const varRef = this.nextVarRef++;
          this.varRefToObjectId.set(varRef, sc.object.objectId);
          const label = sc.name
            ? `${sc.type[0].toUpperCase() + sc.type.slice(1)} (${sc.name})`
            : sc.type[0].toUpperCase() + sc.type.slice(1);
          scopes.push({
            name: label,
            variablesReference: varRef,
            expensive: sc.type === 'global',
          });
        }
        this.frameIdToScopes.set(frameId, scopes);

        const rawUrl = this.scriptIdToPath.get(cf.location.scriptId) || cf.url || '';
        const mappedPath = rawUrl ? this.toRelPosix(rawUrl) : undefined;
        return {
          id: frameId,
          name: cf.functionName || '(anonymous)',
          path: mappedPath,
          sourceName: mappedPath ? path.basename(mappedPath) : rawUrl || '<vm>',
          line: cf.location.lineNumber + 1,
          column: (cf.location.columnNumber ?? 0) + 1,
        };
      });

      this.emit('stopped', {
        threadId: 1,
        reason,
        frames,
      });
      return;
    }

    if (method === 'Debugger.resumed') {
      this.isPaused = false;
      this.emit('continued', { threadId: 1 });
      return;
    }

    if (method === 'Runtime.consoleAPICalled') {
      // stdout already captures console.log; avoid duplicating
      return;
    }
  }

  public async setBreakpoints(absPath: string, bps: DebugBreakpoint[]): Promise<DebugBreakpoint[]> {
    const prevIds = this.breakpointIdsByPath.get(absPath) || [];
    for (const bpId of prevIds) {
      await this.sendCdp('Debugger.removeBreakpoint', { breakpointId: bpId }).catch(() => {});
    }

    const newIds: string[] = [];
    const verifiedList: DebugBreakpoint[] = [];
    const fileUrl = pathToFileURL(absPath).href;
    // Regex that matches both file:///C:/... and C:\... on Windows (case-insensitive via escaped path)
    const escapedPath = absPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\/g, '[\\\\/]');
    const urlRegex = `(?:file:\\/\\/\\/)?${escapedPath}$`;

    for (const bp of bps) {
      if (!bp.enabled) {
        verifiedList.push({ ...bp, verified: false });
        continue;
      }
      try {
        // Prefer exact fileUrl (works with ESM/TS) and fallback to regex for CJS
        const res = await this.sendCdp('Debugger.setBreakpointByUrl', {
          lineNumber: Math.max(0, bp.line - 1),
          urlRegex,
          condition: bp.condition || undefined,
        });
        const bpId = String(res.breakpointId || '');
        if (bpId) newIds.push(bpId);
        const locs = (res.locations as Array<{ lineNumber?: number }>) || [];
        const actualLine = locs[0]?.lineNumber !== undefined ? locs[0].lineNumber + 1 : bp.line;
        verifiedList.push({ ...bp, line: actualLine, verified: true });
      } catch (err) {
        // Fallback by exact fileUrl
        try {
          const res2 = await this.sendCdp('Debugger.setBreakpointByUrl', {
            lineNumber: Math.max(0, bp.line - 1),
            url: fileUrl,
            condition: bp.condition || undefined,
          });
          if (res2.breakpointId) newIds.push(String(res2.breakpointId));
          verifiedList.push({ ...bp, verified: true });
        } catch {
          verifiedList.push({ ...bp, verified: false, message: (err as Error).message });
        }
      }
    }

    this.breakpointIdsByPath.set(absPath, newIds);
    return verifiedList;
  }

  public async setExceptionBreakpoints(uncaught: boolean, all: boolean): Promise<void> {
    const state = all ? 'all' : uncaught ? 'uncaught' : 'none';
    await this.sendCdp('Debugger.setPauseOnExceptions', { state }).catch(() => {});
  }

  public async continue(): Promise<void> {
    await this.sendCdp('Debugger.resume');
  }

  public async pause(): Promise<void> {
    await this.sendCdp('Debugger.pause');
  }

  public async next(): Promise<void> {
    await this.sendCdp('Debugger.stepOver');
  }

  public async stepIn(): Promise<void> {
    await this.sendCdp('Debugger.stepInto');
  }

  public async stepOut(): Promise<void> {
    await this.sendCdp('Debugger.stepOut');
  }

  public async getThreads(): Promise<DebugThread[]> {
    return [{ id: 1, name: 'Main Thread (Node.js)' }];
  }

  public async getStackFrames(): Promise<DebugStackFrame[]> {
    // Handled via stopped event frames; return empty if called while running
    return [];
  }

  public async getScopes(frameId: number): Promise<DebugScope[]> {
    return this.frameIdToScopes.get(frameId) || [];
  }

  public async getVariables(variablesReference: number): Promise<DebugVariable[]> {
    const objectId = this.varRefToObjectId.get(variablesReference);
    if (!objectId) return [];

    const res = await this.sendCdp('Runtime.getProperties', {
      objectId,
      ownProperties: true,
      accessorPropertiesOnly: false,
      generatePreview: true,
    });
    const rawProps = (res.result as Array<{ name: string; value?: CdpRemoteObject }>) || [];
    const vars: DebugVariable[] = [];

    for (const prop of rawProps) {
      if (prop.name === '__proto__') continue;
      const valObj = prop.value;
      let childRef = 0;
      if (valObj?.objectId && (valObj.type === 'object' || valObj.type === 'function')) {
        childRef = this.nextVarRef++;
        this.varRefToObjectId.set(childRef, valObj.objectId);
      }
      vars.push({
        name: prop.name,
        value: formatCdpObject(valObj),
        type: valObj?.className || valObj?.subtype || valObj?.type,
        variablesReference: childRef,
        evaluateName: prop.name,
      });
    }
    return vars.slice(0, 120);
  }

  public async evaluate(
    expression: string,
    frameId?: number,
  ): Promise<{ result: string; typeName?: string; variablesReference: number }> {
    const callFrameId = frameId ? this.frameIdToCdpId.get(frameId) : this.frameIdToCdpId.get(1);
    const res =
      this.isPaused && callFrameId
        ? await this.sendCdp('Debugger.evaluateOnCallFrame', {
            callFrameId,
            expression,
            includeCommandLineAPI: true,
            silent: false,
            returnByValue: false,
          })
        : await this.sendCdp('Runtime.evaluate', {
            expression,
            includeCommandLineAPI: true,
            silent: false,
            returnByValue: false,
          });

    const ex = res.exceptionDetails as { text?: string; exception?: CdpRemoteObject } | undefined;
    if (ex) {
      throw new Error(ex.exception?.description || ex.text || 'Evaluation failed');
    }
    const obj = res.result as CdpRemoteObject | undefined;
    let varRef = 0;
    if (obj?.objectId && (obj.type === 'object' || obj.type === 'function')) {
      varRef = this.nextVarRef++;
      this.varRefToObjectId.set(varRef, obj.objectId);
    }
    return {
      result: formatCdpObject(obj),
      typeName: obj?.className || obj?.subtype || obj?.type,
      variablesReference: varRef,
    };
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Debug session stopped'));
    }
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      await killProcessTree(p);
    }
  }
}
