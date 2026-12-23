import type {
  GhostStatusResponse,
  GitBranchInfo,
  GitChangedFile,
  GitCommitInfo,
  GitDiffHunkLine,
  GitFileDiffResponse,
  GitOperationKind,
  GitOperationResult,
  GitStatusSnapshot,
} from '../../shared/gitTypes.js';
import { api } from '../api.js';

export type GitFileViewMode = 'tree' | 'list';
export type GitFileFilterMode = 'all' | 'tracked' | 'untracked';
export type GitMonorepoScope = 'repo' | 'workspace';

export interface GitStoreState {
  status: GitStatusSnapshot;
  branches: GitBranchInfo[];
  remotes: string[];
  commits: GitCommitInfo[];
  loading: boolean;
  busyOp: string | null;
  viewMode: GitFileViewMode;
  filterMode: GitFileFilterMode;
  repoScope: GitMonorepoScope;
  lastCommandResult: GitOperationResult | null;
  statusByPath: Map<string, GitChangedFile>;
  dirtyDirs: Set<string>;
  ghost: GhostStatusResponse | null;
}

const EMPTY_STATUS: GitStatusSnapshot = {
  isRepo: false,
  isSubdirectory: false,
  branch: '',
  ahead: 0,
  behind: 0,
  inMerge: false,
  inRebase: false,
  inRevert: false,
  files: [],
  workspaceFilesCount: 0,
  repoFilesCount: 0,
  stagedCount: 0,
  unstagedCount: 0,
  untrackedCount: 0,
  conflictedCount: 0,
};

function computeLookupMaps(files: GitChangedFile[]): {
  statusByPath: Map<string, GitChangedFile>;
  dirtyDirs: Set<string>;
} {
  const statusByPath = new Map<string, GitChangedFile>();
  const dirtyDirs = new Set<string>();
  for (const f of files) {
    if (!f.inWorkspace || !f.workspacePath) continue;
    statusByPath.set(f.workspacePath, f);
    const parts = f.workspacePath.split('/');
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      dirtyDirs.add(cur);
    }
  }
  return { statusByPath, dirtyDirs };
}

type GitListener = (state: GitStoreState) => void;

class GitClientStore {
  private state: GitStoreState = {
    status: EMPTY_STATUS,
    branches: [],
    remotes: [],
    commits: [],
    loading: false,
    busyOp: null,
    viewMode: 'tree',
    filterMode: 'all',
    repoScope: 'repo',
    lastCommandResult: null,
    statusByPath: new Map(),
    dirtyDirs: new Set(),
    ghost: null,
  };

  private listeners = new Set<GitListener>();
  private refreshTimer: number | null = null;
  private statusListeners = new Set<(st: GitStatusSnapshot, map: Map<string, GitChangedFile>, dirs: Set<string>) => void>();

  public get(): GitStoreState {
    return this.state;
  }

  public set(patch: Partial<GitStoreState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  public subscribe(listener: GitListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public onStatusChanged(
    listener: (st: GitStatusSnapshot, map: Map<string, GitChangedFile>, dirs: Set<string>) => void,
  ): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private applyStatus(status: GitStatusSnapshot) {
    const { statusByPath, dirtyDirs } = computeLookupMaps(status.files);
    this.set({ status, statusByPath, dirtyDirs });
    for (const l of this.statusListeners) l(status, statusByPath, dirtyDirs);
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
    if (!res.ok) {
      const msg = (data as { summary?: string; error?: string; stderr?: string }).summary ||
        (data as { error?: string }).error ||
        (data as { stderr?: string }).stderr ||
        `HTTP ${res.status}`;
      const err = new Error(msg) as Error & { result?: unknown };
      err.result = data;
      throw err;
    }
    return data as T;
  }

  public scheduleRefresh(delayMs = 300) {
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshStatusOnly();
    }, delayMs);
  }

  public async refreshStatusOnly(): Promise<GitStatusSnapshot> {
    try {
      const status = await this.rest<GitStatusSnapshot>('/api/git/status');
      this.applyStatus(status);
      return status;
    } catch {
      return this.state.status;
    }
  }

  public async refreshAll(): Promise<GitStatusSnapshot> {
    this.set({ loading: true });
    try {
      const status = await this.rest<GitStatusSnapshot>('/api/git/status');
      this.applyStatus(status);
      if (status.isRepo) {
        const [brData, logData, ghostData] = await Promise.all([
          this.rest<{ branches: GitBranchInfo[]; remotes: string[] }>('/api/git/branches').catch(() => ({
            branches: [],
            remotes: [],
          })),
          this.rest<{ commits: GitCommitInfo[] }>('/api/git/log?limit=25').catch(() => ({ commits: [] })),
          this.rest<GhostStatusResponse>('/api/git/ghost/status').catch(() => null),
        ]);
        this.set({
          branches: brData.branches,
          remotes: brData.remotes,
          commits: logData.commits,
          ghost: ghostData,
        });
      } else {
        const ghostData = await this.rest<GhostStatusResponse>('/api/git/ghost/status').catch(() => null);
        this.set({ branches: [], remotes: [], commits: [], ghost: ghostData });
      }
      return status;
    } finally {
      this.set({ loading: false });
    }
  }

  public async refreshGhost(): Promise<GhostStatusResponse | null> {
    const ghost = await this.rest<GhostStatusResponse>('/api/git/ghost/status').catch(() => null);
    this.set({ ghost });
    return ghost;
  }

  public async snapshotGhost(
    paths: string[],
    message?: string,
  ): Promise<{ ok: boolean; committed: boolean; summary: string; ghost?: GhostStatusResponse }> {
    const res = await this.rest<{ ok: boolean; committed: boolean; summary: string; ghost?: GhostStatusResponse }>(
      '/api/git/ghost/snapshot',
      {
        method: 'POST',
        body: JSON.stringify({ paths, message }),
      },
    );
    if (res.ghost) {
      this.set({ ghost: res.ghost });
    } else {
      void this.refreshGhost();
    }
    return res;
  }

  public async getGhostDiff(path: string): Promise<string> {
    const res = await this.rest<{ path: string; diff: string }>(
      `/api/git/ghost/diff?path=${encodeURIComponent(path)}`,
    );
    return res.diff || '';
  }

  public async getDiff(path: string, staged = false): Promise<GitFileDiffResponse> {
    return this.rest<GitFileDiffResponse>(
      `/api/git/diff?path=${encodeURIComponent(path)}&staged=${staged ? '1' : '0'}`,
    );
  }

  public async getFileHunks(path: string): Promise<GitDiffHunkLine[]> {
    try {
      const res = await this.rest<{ path: string; hunks: GitDiffHunkLine[] }>(
        `/api/git/hunks?path=${encodeURIComponent(path)}`,
      );
      return Array.isArray(res.hunks) ? res.hunks : [];
    } catch {
      return [];
    }
  }

  public async initRepo(branch = 'main'): Promise<GitOperationResult> {
    this.set({ busyOp: 'init' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/init', {
        method: 'POST',
        body: JSON.stringify({ branch }),
      });
      this.applyStatus(res.status);
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
    }
  }

  public async checkoutBranch(branch: string, createNew = false, startPoint?: string): Promise<GitOperationResult> {
    this.set({ busyOp: 'checkout' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/checkout', {
        method: 'POST',
        body: JSON.stringify({ branch, createNew, startPoint }),
      });
      this.applyStatus(res.status);
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
    }
  }

  public async discardFile(path: string, untracked = false): Promise<GitOperationResult> {
    this.set({ busyOp: 'discard' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/discard', {
        method: 'POST',
        body: JSON.stringify({ path, untracked }),
      });
      this.applyStatus(res.status);
      this.set({ lastCommandResult: res });
      return res;
    } finally {
      this.set({ busyOp: null });
    }
  }

  public async runOperation(op: GitOperationKind, payload: Record<string, unknown>): Promise<GitOperationResult> {
    this.set({ busyOp: op });
    try {
      const res = await this.rest<GitOperationResult>(`/api/git/op/${op}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.status) this.applyStatus(res.status);
      this.set({ lastCommandResult: res });
      if (op !== 'add') {
        void this.refreshAll();
      }
      return res;
    } catch (err) {
      const withRes = err as Error & { result?: GitOperationResult };
      if (withRes.result?.status) {
        this.applyStatus(withRes.result.status);
        this.set({ lastCommandResult: withRes.result });
      }
      throw err;
    } finally {
      this.set({ busyOp: null });
    }
  }
}

export const gitClient = new GitClientStore();
