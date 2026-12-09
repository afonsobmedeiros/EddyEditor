import type {
  DebugBreakpoint,
  DebugLaunchProfile,
  DebugScope,
  DebugVariable,
  DebugWsServerMessage,
  DetectedDebugAdapter,
  DotnetWorkspaceInfo,
  IisEnvironmentInfo,
  NetcoredbgInstallResult,
} from '../../shared/debugTypes.js';
import { api } from '../api.js';
import { debugStore } from './debugStore.js';

interface PendingReq<T> {
  resolve: (value: T) => void;
  timer: number;
}

class DebugClientService {
  private seq = 0;
  private pendingScopes = new Map<string, PendingReq<DebugScope[]>>();
  private pendingVars = new Map<string, PendingReq<DebugVariable[]>>();
  private pendingEval = new Map<
    string,
    PendingReq<{ result?: string; typeName?: string; variablesReference?: number; error?: string }>
  >();

  private onPauseOpenFile: ((path: string, line: number, col: number) => void) | null = null;
  private onNotify: ((msg: string) => void) | null = null;

  public bindCallbacks(opts: {
    onPauseOpenFile: (path: string, line: number, col: number) => void;
    onNotify: (msg: string) => void;
  }) {
    this.onPauseOpenFile = opts.onPauseOpenFile;
    this.onNotify = opts.onNotify;
  }

  private nextId(prefix: string): string {
    return `${prefix}-${++this.seq}-${Date.now()}`;
  }

  private async rest<T>(endpoint: string, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      'X-Eddy-Token': api.getToken(),
      ...(init?.headers as Record<string, string> | undefined),
    };
    if (init?.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(endpoint, { ...init, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
    return data as T;
  }

  public async loadProfiles(): Promise<{ profiles: DebugLaunchProfile[]; launchJsonPath: string }> {
    const res = await this.rest<{ profiles: DebugLaunchProfile[]; launchJsonPath: string }>('/api/debug/profiles');
    debugStore.set({ profiles: res.profiles, launchJsonPath: res.launchJsonPath });
    return res;
  }

  public async saveProfiles(profiles: DebugLaunchProfile[]): Promise<{ profiles: DebugLaunchProfile[]; launchJsonPath: string }> {
    const res = await this.rest<{ profiles: DebugLaunchProfile[]; launchJsonPath: string }>('/api/debug/profiles', {
      method: 'PUT',
      body: JSON.stringify({ profiles }),
    });
    debugStore.set({ profiles: res.profiles, launchJsonPath: res.launchJsonPath });
    return res;
  }

  public async fetchAdaptersInfo(): Promise<{
    enabled: boolean;
    adapters: DetectedDebugAdapter[];
    dotnetProject?: DotnetWorkspaceInfo;
  }> {
    const res = await this.rest<{
      enabled: boolean;
      adapters: DetectedDebugAdapter[];
      dotnetProject?: DotnetWorkspaceInfo;
    }>('/api/debug/adapters');
    debugStore.set({ adapters: res.adapters });
    return res;
  }

  public async refreshAdapters(): Promise<DetectedDebugAdapter[]> {
    const res = await this.fetchAdaptersInfo();
    return res.adapters;
  }

  public async installNetcoredbg(): Promise<NetcoredbgInstallResult & { ok: boolean; adapters: DetectedDebugAdapter[] }> {
    const res = await this.rest<NetcoredbgInstallResult & { ok: boolean; adapters: DetectedDebugAdapter[] }>(
      '/api/debug/install-netcoredbg',
      { method: 'POST' },
    );
    if (Array.isArray(res.adapters)) {
      debugStore.set({ adapters: res.adapters });
    }
    return res;
  }

  public async fetchIisInfo(): Promise<IisEnvironmentInfo> {
    return this.rest<IisEnvironmentInfo>('/api/debug/iis/info');
  }

  public start(activeFile?: string, explicitProfile?: DebugLaunchProfile) {
    const st = debugStore.get();
    let profile: DebugLaunchProfile | undefined = explicitProfile;
    if (!profile) {
      if (st.selectedProfileId === '__auto_iis_express__') {
        profile = {
          id: '__auto_iis_express__',
          name: '.NET: IIS Express (Auto)',
          type: 'csharp',
          request: 'launch',
          iis: {
            mode: 'express',
            hostingModel: 'inprocess',
            launchBrowser: true,
          },
        };
      } else if (st.selectedProfileId !== '__auto__') {
        profile = st.profiles.find((p) => p.id === st.selectedProfileId);
      }
    }
    api.sendWs({
      type: 'debug:start',
      profile,
      activeFile,
      breakpoints: st.breakpoints,
    });
  }

  public stop() {
    api.sendWs({ type: 'debug:stop' });
  }

  public restart(activeFile?: string) {
    api.sendWs({
      type: 'debug:restart',
      activeFile,
      breakpoints: debugStore.get().breakpoints,
    });
  }

  public continue() {
    api.sendWs({ type: 'debug:continue', threadId: debugStore.get().snapshot.activeThreadId });
  }

  public pause() {
    api.sendWs({ type: 'debug:pause', threadId: debugStore.get().snapshot.activeThreadId });
  }

  public next() {
    api.sendWs({ type: 'debug:next', threadId: debugStore.get().snapshot.activeThreadId });
  }

  public stepIn() {
    api.sendWs({ type: 'debug:stepIn', threadId: debugStore.get().snapshot.activeThreadId });
  }

  public stepOut() {
    api.sendWs({ type: 'debug:stepOut', threadId: debugStore.get().snapshot.activeThreadId });
  }

  public selectFrame(frameId: number) {
    api.sendWs({ type: 'debug:selectFrame', frameId });
  }

  public syncBreakpointsForFile(filePath: string, bps: DebugBreakpoint[]) {
    api.sendWs({ type: 'debug:setBreakpoints', path: filePath, breakpoints: bps });
  }

  public setExceptionBreakpoints(uncaught: boolean, all: boolean) {
    debugStore.set({ breakOnUncaught: uncaught, breakOnAll: all });
    api.sendWs({ type: 'debug:setExceptionBreakpoints', uncaught, all });
  }

  public requestScopes(frameId: number): Promise<DebugScope[]> {
    const requestId = this.nextId('scp');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingScopes.delete(requestId);
        resolve([]);
      }, 6000);
      this.pendingScopes.set(requestId, { resolve, timer });
      api.sendWs({ type: 'debug:scopes', requestId, frameId });
    });
  }

  public requestVariables(variablesReference: number): Promise<DebugVariable[]> {
    const requestId = this.nextId('var');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingVars.delete(requestId);
        resolve([]);
      }, 6000);
      this.pendingVars.set(requestId, { resolve, timer });
      api.sendWs({ type: 'debug:variables', requestId, variablesReference });
    });
  }

  public evaluate(
    expression: string,
    context: 'watch' | 'repl' | 'hover' = 'repl',
    frameId?: number,
  ): Promise<{ result?: string; typeName?: string; variablesReference?: number; error?: string }> {
    const requestId = this.nextId('evl');
    const activeFrameId = frameId ?? debugStore.get().snapshot.activeFrameId;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingEval.delete(requestId);
        resolve({ error: 'Evaluation timed out' });
      }, 6000);
      this.pendingEval.set(requestId, { resolve, timer });
      api.sendWs({
        type: 'debug:evaluate',
        requestId,
        expression,
        frameId: activeFrameId,
        context,
      });
    });
  }

  public async refreshFrameData(frameId: number) {
    const scopes = await this.requestScopes(frameId);
    const varsByRef: Record<number, DebugVariable[]> = {};
    const expanded: Record<number, boolean> = {};

    // Auto-expand non-expensive scopes (e.g. Locals)
    for (const sc of scopes) {
      if (!sc.expensive && sc.variablesReference > 0) {
        expanded[sc.variablesReference] = true;
        varsByRef[sc.variablesReference] = await this.requestVariables(sc.variablesReference);
      }
    }

    debugStore.set({ scopes, variablesByRef: varsByRef, expandedRefs: expanded });
    await this.refreshWatches(frameId);
  }

  public async refreshWatches(frameId?: number) {
    const watches = debugStore.get().watchItems;
    if (watches.length === 0) return;
    const updated = await Promise.all(
      watches.map(async (w) => {
        const res = await this.evaluate(w.expression, 'watch', frameId);
        return {
          ...w,
          value: res.result,
          typeName: res.typeName,
          error: res.error,
        };
      }),
    );
    debugStore.set({ watchItems: updated });
  }

  public async toggleVariableExpand(variablesReference: number) {
    if (variablesReference <= 0) return;
    const st = debugStore.get();
    const isOpen = Boolean(st.expandedRefs[variablesReference]);
    if (isOpen) {
      const nextExp = { ...st.expandedRefs };
      delete nextExp[variablesReference];
      debugStore.set({ expandedRefs: nextExp });
      return;
    }
    const vars = st.variablesByRef[variablesReference] || (await this.requestVariables(variablesReference));
    debugStore.set({
      expandedRefs: { ...debugStore.get().expandedRefs, [variablesReference]: true },
      variablesByRef: { ...debugStore.get().variablesByRef, [variablesReference]: vars },
    });
  }

  public handleWsMessage(msg: DebugWsServerMessage) {
    if (msg.type === 'debug:state') {
      const prev = debugStore.get().snapshot;
      const next = msg.snapshot;
      debugStore.set({ snapshot: next });

      if (next.state === 'paused') {
        if (next.pausedLocation?.path) {
          this.onPauseOpenFile?.(next.pausedLocation.path, next.pausedLocation.line, next.pausedLocation.column);
        }
        if (next.activeFrameId !== undefined) {
          void this.refreshFrameData(next.activeFrameId);
        }
      } else if (next.state === 'running' || next.state === 'idle') {
        if (prev.state === 'paused') {
          debugStore.set({ scopes: [], variablesByRef: {}, expandedRefs: {} });
        }
      }
      return;
    }

    if (msg.type === 'debug:output') {
      debugStore.appendConsole(msg.category, msg.text);
      return;
    }

    if (msg.type === 'debug:breakpointsUpdated') {
      debugStore.update((prev) => ({
        ...prev,
        breakpoints: [
          ...prev.breakpoints.filter((b) => b.path !== msg.path),
          ...msg.breakpoints,
        ],
      }));
      return;
    }

    if (msg.type === 'debug:scopesResult') {
      const p = this.pendingScopes.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingScopes.delete(msg.requestId);
        p.resolve(msg.scopes);
      }
      return;
    }

    if (msg.type === 'debug:variablesResult') {
      const p = this.pendingVars.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingVars.delete(msg.requestId);
        p.resolve(msg.variables);
      }
      return;
    }

    if (msg.type === 'debug:evaluateResult') {
      const p = this.pendingEval.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingEval.delete(msg.requestId);
        p.resolve({
          result: msg.result,
          typeName: msg.typeName,
          variablesReference: msg.variablesReference,
          error: msg.error,
        });
      }
      return;
    }

    if (msg.type === 'debug:error') {
      debugStore.appendConsole('stderr', `Error: ${msg.message}\n`);
      this.onNotify?.(`Debug: ${msg.message}`);
    }
  }
}

export const debugClient = new DebugClientService();
