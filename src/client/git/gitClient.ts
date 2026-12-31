import type {
  GhostStatusResponse,
  GitBranchInfo,
  GitChangedFile,
  GitCommitDetail,
  GitCommitInfo,
  GitConflictStagesResponse,
  GitDiffHunkLine,
  GitFileDiffResponse,
  GitOperationKind,
  GitOperationResult,
  GitProviderProfile,
  GitPullRequestDetail,
  GitPullRequestInfo,
  GitRepositoryOverview,
  GitStashDetail,
  GitStashEntry,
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
  stashes: GitStashEntry[];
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
  inCherryPick: false,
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
    stashes: [],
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
        const [brData, logData, stashData, ghostData] = await Promise.all([
          this.rest<{ branches: GitBranchInfo[]; remotes: string[] }>('/api/git/branches').catch(() => ({
            branches: [],
            remotes: [],
          })),
          this.rest<{ commits: GitCommitInfo[] }>('/api/git/log?limit=25').catch(() => ({ commits: [] })),
          this.rest<{ stashes: GitStashEntry[] }>('/api/git/stashes').catch(() => ({ stashes: [] })),
          this.rest<GhostStatusResponse>('/api/git/ghost/status').catch(() => null),
        ]);
        this.set({
          branches: brData.branches,
          remotes: brData.remotes,
          commits: logData.commits,
          stashes: stashData.stashes,
          ghost: ghostData,
        });
      } else {
        const ghostData = await this.rest<GhostStatusResponse>('/api/git/ghost/status').catch(() => null);
        this.set({ branches: [], remotes: [], commits: [], stashes: [], ghost: ghostData });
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

  public async getConflictStages(path: string): Promise<GitConflictStagesResponse> {
    return this.rest<GitConflictStagesResponse>(
      `/api/git/conflict-stages?path=${encodeURIComponent(path)}`,
    );
  }

  public async getRepositoryOverview(limit = 100): Promise<GitRepositoryOverview> {
    return this.rest<GitRepositoryOverview>(`/api/git/repository/overview?limit=${limit}`);
  }

  public async getCommitDetail(hash: string): Promise<GitCommitDetail> {
    return this.rest<GitCommitDetail>(`/api/git/commit?hash=${encodeURIComponent(hash)}`);
  }

  public async manageRemote(action: 'add' | 'set-url' | 'remove', name: string, url?: string): Promise<GitOperationResult> {
    const res = await this.rest<GitOperationResult>('/api/git/remote', {
      method: 'POST',
      body: JSON.stringify({ action, name, url }),
    });
    this.applyStatus(res.status);
    void this.refreshAll();
    return res;
  }

  public async manageTag(action: 'create' | 'delete', name: string, target?: string, message?: string): Promise<GitOperationResult> {
    const res = await this.rest<GitOperationResult>('/api/git/tag', {
      method: 'POST',
      body: JSON.stringify({ action, name, target, message }),
    });
    this.applyStatus(res.status);
    void this.refreshAll();
    return res;
  }

  public async cloneRepo(url: string, targetDir: string): Promise<GitOperationResult> {
    return this.rest<GitOperationResult>('/api/git/clone', {
      method: 'POST',
      body: JSON.stringify({ url, targetDir }),
    });
  }

  public async ignorePath(path: string): Promise<GitOperationResult> {
    const res = await this.rest<GitOperationResult>('/api/git/ignore', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
    this.applyStatus(res.status);
    void this.refreshAll();
    return res;
  }

  public async applyHunkPatch(
    patch: string,
    opts: { cached?: boolean; reverse?: boolean } = {},
  ): Promise<GitOperationResult> {
    const res = await this.rest<GitOperationResult>('/api/git/hunk/apply', {
      method: 'POST',
      body: JSON.stringify({ patch, cached: opts.cached === true, reverse: opts.reverse === true }),
    });
    this.applyStatus(res.status);
    void this.refreshAll();
    return res;
  }

  public async manageBranch(
    action: 'rename' | 'delete' | 'set-upstream',
    name: string,
    arg2?: string,
    force = false,
  ): Promise<GitOperationResult> {
    const res = await this.rest<GitOperationResult>('/api/git/branch/manage', {
      method: 'POST',
      body: JSON.stringify({ action, name, arg2, force }),
    });
    this.applyStatus(res.status);
    void this.refreshAll();
    return res;
  }

  public async getGitConfig(): Promise<{ local: Record<string, string>; global: Record<string, string> }> {
    return this.rest('/api/git/config');
  }

  public async setGitConfig(
    scope: 'local' | 'global',
    entries: Record<string, string>,
  ): Promise<{ ok: boolean; config: { local: Record<string, string>; global: Record<string, string> } }> {
    return this.rest('/api/git/config', {
      method: 'POST',
      body: JSON.stringify({ scope, entries }),
    });
  }

  public async listProviders(): Promise<GitProviderProfile[]> {
    const res = await this.rest<{ providers: GitProviderProfile[] }>('/api/git/providers');
    return res.providers || [];
  }

  public async saveProviders(providers: GitProviderProfile[]): Promise<GitProviderProfile[]> {
    const res = await this.rest<{ providers: GitProviderProfile[] }>('/api/git/providers', {
      method: 'POST',
      body: JSON.stringify({ providers }),
    });
    return res.providers || [];
  }

  public async listPullRequests(state: 'open' | 'closed' | 'all' = 'open', remote = 'origin'): Promise<{
    provider: GitProviderProfile;
    webUrl: string;
    prs: GitPullRequestInfo[];
  }> {
    return this.rest(`/api/git/prs?state=${state}&remote=${encodeURIComponent(remote)}`);
  }

  public async getPullRequestDetail(number: number, remote = 'origin'): Promise<GitPullRequestDetail> {
    return this.rest(`/api/git/pr/detail?number=${number}&remote=${encodeURIComponent(remote)}`);
  }

  public async createPullRequest(opts: {
    title: string;
    body?: string;
    sourceBranch: string;
    targetBranch: string;
    draft?: boolean;
    remote?: string;
  }): Promise<{ ok: boolean; pr: GitPullRequestInfo }> {
    return this.rest('/api/git/pr/create', {
      method: 'POST',
      body: JSON.stringify(opts),
    });
  }

  public async commentPullRequest(number: number, body: string, remote = 'origin') {
    return this.rest('/api/git/pr/comment', {
      method: 'POST',
      body: JSON.stringify({ number, body, remote }),
    });
  }

  public async mergePullRequest(number: number, method: 'merge' | 'squash' | 'rebase' = 'merge', remote = 'origin') {
    return this.rest<{ ok: boolean; message: string }>('/api/git/pr/merge', {
      method: 'POST',
      body: JSON.stringify({ number, method, remote }),
    });
  }

  public async resolveConflict(
    path: string,
    strategy: 'ours' | 'theirs' | 'delete' | 'mark-resolved',
  ): Promise<GitOperationResult> {
    this.set({ busyOp: 'resolve' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/conflict/resolve', {
        method: 'POST',
        body: JSON.stringify({ path, strategy }),
      });
      this.applyStatus(res.status);
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
    }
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

  public async pushStash(message = '', includeUntracked = true): Promise<GitOperationResult> {
    this.set({ busyOp: 'stash' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/stash/push', {
        method: 'POST',
        body: JSON.stringify({ message, includeUntracked }),
      });
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
    }
  }

  public async applyStash(ref = 'stash@{0}'): Promise<GitOperationResult> {
    this.set({ busyOp: 'stash' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/stash/apply', {
        method: 'POST',
        body: JSON.stringify({ ref }),
      });
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
    }
  }

  public async popStash(ref = 'stash@{0}'): Promise<GitOperationResult> {
    this.set({ busyOp: 'stash' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/stash/pop', {
        method: 'POST',
        body: JSON.stringify({ ref }),
      });
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
    }
  }

  public async dropStash(ref = 'stash@{0}'): Promise<GitOperationResult> {
    this.set({ busyOp: 'stash' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/stash/drop', {
        method: 'POST',
        body: JSON.stringify({ ref }),
      });
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
    }
  }

  public async getStashDetail(ref = 'stash@{0}'): Promise<GitStashDetail> {
    return this.rest<GitStashDetail>(`/api/git/stash/detail?ref=${encodeURIComponent(ref)}`);
  }

  public async applyStashFile(ref = 'stash@{0}', filePath: string): Promise<GitOperationResult> {
    this.set({ busyOp: 'stash' });
    try {
      const res = await this.rest<GitOperationResult>('/api/git/stash/apply-file', {
        method: 'POST',
        body: JSON.stringify({ ref, path: filePath }),
      });
      this.set({ lastCommandResult: res });
      void this.refreshAll();
      return res;
    } finally {
      this.set({ busyOp: null });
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
