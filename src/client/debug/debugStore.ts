import type {
  DebugBreakpoint,
  DebugLaunchProfile,
  DebugScope,
  DebugSessionSnapshot,
  DebugVariable,
  DetectedDebugAdapter,
} from '../../shared/debugTypes.js';

export interface WatchEntry {
  id: string;
  expression: string;
  value?: string;
  typeName?: string;
  error?: string;
}

export interface DebugConsoleEntry {
  category: 'console' | 'stdout' | 'stderr' | 'important' | 'input' | 'result';
  text: string;
}

export interface DebugState {
  enabled: boolean;
  sidebarActive: boolean;
  consoleOpen: boolean;
  adapters: DetectedDebugAdapter[];
  profiles: DebugLaunchProfile[];
  launchJsonPath: string;
  selectedProfileId: string; // '__auto__' = Plug & Play
  breakpoints: DebugBreakpoint[];
  watchItems: WatchEntry[];
  snapshot: DebugSessionSnapshot;
  scopes: DebugScope[];
  variablesByRef: Record<number, DebugVariable[]>;
  expandedRefs: Record<number, boolean>;
  consoleLogs: DebugConsoleEntry[];
  breakOnUncaught: boolean;
  breakOnAll: boolean;
}

type Listener = (state: DebugState) => void;

class DebugStore {
  private storageKey = 'eddy_debug_v1';
  private state: DebugState = {
    enabled: true,
    sidebarActive: false,
    consoleOpen: false,
    adapters: [],
    profiles: [],
    launchJsonPath: '',
    selectedProfileId: '__auto__',
    breakpoints: [],
    watchItems: [],
    snapshot: { state: 'idle', threads: [], stackFrames: [] },
    scopes: [],
    variablesByRef: {},
    expandedRefs: {},
    consoleLogs: [],
    breakOnUncaught: true,
    breakOnAll: false,
  };

  private listeners = new Set<Listener>();

  public initWorkspace(workspaceRoot: string) {
    this.storageKey = `eddy_debug_v1:${workspaceRoot}`;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        breakpoints?: DebugBreakpoint[];
        watchExpressions?: string[];
        selectedProfileId?: string;
      };
      this.set({
        breakpoints: Array.isArray(saved.breakpoints) ? saved.breakpoints : [],
        watchItems: Array.isArray(saved.watchExpressions)
          ? saved.watchExpressions.map((expr, i) => ({ id: `w-${i + 1}-${Date.now()}`, expression: expr }))
          : [],
        selectedProfileId: saved.selectedProfileId || '__auto__',
      });
    } catch {
      // ignore corrupt storage
    }
  }

  private persist() {
    try {
      localStorage.setItem(
        this.storageKey,
        JSON.stringify({
          breakpoints: this.state.breakpoints.map(({ verified: _v, message: _m, ...rest }) => rest),
          watchExpressions: this.state.watchItems.map((w) => w.expression),
          selectedProfileId: this.state.selectedProfileId,
        }),
      );
    } catch {
      // ignore storage quota
    }
  }

  public get(): DebugState {
    return this.state;
  }

  public set(patch: Partial<DebugState>, shouldPersist = false) {
    this.state = { ...this.state, ...patch };
    if (shouldPersist) this.persist();
    for (const l of this.listeners) l(this.state);
  }

  public update(fn: (prev: DebugState) => DebugState, shouldPersist = false) {
    this.state = fn(this.state);
    if (shouldPersist) this.persist();
    for (const l of this.listeners) l(this.state);
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public appendConsole(category: DebugConsoleEntry['category'], text: string) {
    this.update((prev) => {
      const next = [...prev.consoleLogs, { category, text }];
      return { ...prev, consoleLogs: next.length > 600 ? next.slice(-600) : next };
    });
  }

  public getBreakpointsForFile(filePath: string): DebugBreakpoint[] {
    return this.state.breakpoints
      .filter((b) => b.path === filePath)
      .sort((a, b) => a.line - b.line);
  }

  public toggleBreakpoint(filePath: string, line: number): DebugBreakpoint[] {
    const existing = this.state.breakpoints.find((b) => b.path === filePath && b.line === line);
    const nextAll = existing
      ? this.state.breakpoints.filter((b) => !(b.path === filePath && b.line === line))
      : [
          ...this.state.breakpoints,
          { id: `bp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, path: filePath, line, enabled: true },
        ];
    this.set({ breakpoints: nextAll }, true);
    return nextAll.filter((b) => b.path === filePath);
  }

  public setBreakpointCondition(filePath: string, line: number, condition: string): DebugBreakpoint[] {
    const clean = condition.trim();
    const exists = this.state.breakpoints.some((b) => b.path === filePath && b.line === line);
    const nextAll = exists
      ? this.state.breakpoints.map((b) =>
          b.path === filePath && b.line === line
            ? { ...b, enabled: true, condition: clean || undefined }
            : b,
        )
      : [
          ...this.state.breakpoints,
          {
            id: `bp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            path: filePath,
            line,
            enabled: true,
            condition: clean || undefined,
          },
        ];
    this.set({ breakpoints: nextAll }, true);
    return nextAll.filter((b) => b.path === filePath);
  }

  public toggleBreakpointEnabled(id: string): DebugBreakpoint | null {
    let changed: DebugBreakpoint | null = null;
    const nextAll = this.state.breakpoints.map((b) => {
      if (b.id !== id) return b;
      changed = { ...b, enabled: !b.enabled };
      return changed;
    });
    this.set({ breakpoints: nextAll }, true);
    return changed;
  }

  public removeBreakpoint(id: string): string | null {
    const target = this.state.breakpoints.find((b) => b.id === id);
    if (!target) return null;
    this.set(
      { breakpoints: this.state.breakpoints.filter((b) => b.id !== id) },
      true,
    );
    return target.path;
  }

  public clearAllBreakpoints(): string[] {
    const affectedPaths = Array.from(new Set(this.state.breakpoints.map((b) => b.path)));
    this.set({ breakpoints: [] }, true);
    return affectedPaths;
  }

  public addWatch(expression: string) {
    const expr = expression.trim();
    if (!expr) return;
    if (this.state.watchItems.some((w) => w.expression === expr)) return;
    this.set(
      {
        watchItems: [
          ...this.state.watchItems,
          { id: `w-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, expression: expr },
        ],
      },
      true,
    );
  }

  public removeWatch(id: string) {
    this.set(
      { watchItems: this.state.watchItems.filter((w) => w.id !== id) },
      true,
    );
  }
}

export const debugStore = new DebugStore();
