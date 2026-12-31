import type {
  AiProfileStatus,
  DetectedDebugAdapter,
  DetectedLspServer,
  EddyConfig,
  EnvVarEntry,
  EnvironmentCapabilities,
  FileEntry,
  GitBlameLine,
  GitCommitDetail,
  FileReadResult,
  InstallableLspId,
  LspInstallPlan,
  MonorepoProjectsResponse,
  PythonEnvironment,
  RecentWorkspaceEntry,
  ShellProfile,
  ToolInstallFailure,
  WorkspaceBootstrap,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types.js';

export interface SearchMatch {
  path: string;
  line: number;
  column: number;
  preview: string;
}

export interface DetectedBrowserInfo {
  id: string;
  name: string;
  executable: string;
  supportsAppMode: boolean;
}

type WsListener = (msg: WsServerMessage) => void;
type StatusListener = (connected: boolean) => void;

class EddyApiClient {
  private token = '';
  private ws: WebSocket | null = null;
  private wsListeners = new Set<WsListener>();
  private statusListeners = new Set<StatusListener>();
  private pendingQueue: WsClientMessage[] = [];
  private reconnectTimer: number | null = null;
  private connected = false;
  private unloading = false;

  public initAuthToken(): string {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      this.token = urlToken;
      sessionStorage.setItem('eddy_token', urlToken);
      params.delete('token');
      const cleanSearch = params.toString();
      const newUrl = window.location.pathname + (cleanSearch ? `?${cleanSearch}` : '') + window.location.hash;
      window.history.replaceState({}, '', newUrl);
    } else {
      this.token = sessionStorage.getItem('eddy_token') || '';
    }
    return this.token;
  }

  public getToken(): string {
    return this.token;
  }

  private async request<T>(endpoint: string, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      'X-Eddy-Token': this.token,
      ...(init?.headers as Record<string, string> | undefined),
    };
    if (init?.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(endpoint, { ...init, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
    }
    return data as T;
  }

  public bootstrap(): Promise<WorkspaceBootstrap> {
    return this.request<WorkspaceBootstrap>('/api/bootstrap');
  }

  public listTree(relDir = ''): Promise<{ path: string; entries: FileEntry[] }> {
    const q = encodeURIComponent(relDir);
    return this.request(`/api/fs/tree?path=${q}`);
  }

  public listAllFiles(): Promise<{ files: string[] }> {
    return this.request('/api/fs/files');
  }

  public readFile(relPath: string): Promise<FileReadResult> {
    return this.request(`/api/fs/file?path=${encodeURIComponent(relPath)}`);
  }

  public getRawFileUrl(relPath: string): string {
    return `/api/fs/raw?path=${encodeURIComponent(relPath)}&token=${encodeURIComponent(this.token)}`;
  }

  public browseExternalFile(): Promise<{ path: string | null; name?: string; absPath?: string }> {
    return this.request('/api/fs/browse-file', { method: 'POST', body: '{}' });
  }

  public openExternalFile(absPath: string): Promise<{ path: string; name: string; absPath: string }> {
    return this.request('/api/fs/open-external', {
      method: 'POST',
      body: JSON.stringify({ path: absPath }),
    });
  }

  public executeHttpRequest(payload: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }): Promise<{
    status: number;
    statusText: string;
    elapsedMs: number;
    sizeBytes: number;
    headers: Record<string, string>;
    body: string;
  }> {
    return this.request('/api/http/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public writeFile(relPath: string, content: string): Promise<{ path: string; size: number; mtimeMs: number }> {
    return this.request('/api/fs/file', {
      method: 'PUT',
      body: JSON.stringify({ path: relPath, content }),
    });
  }

  public createEntry(relPath: string, type: 'file' | 'dir', content = ''): Promise<FileEntry> {
    return this.request('/api/fs/create', {
      method: 'POST',
      body: JSON.stringify({ path: relPath, type, content }),
    });
  }

  public renameEntry(oldPath: string, newPath: string): Promise<{ oldPath: string; newPath: string }> {
    return this.request('/api/fs/rename', {
      method: 'POST',
      body: JSON.stringify({ oldPath, newPath }),
    });
  }

  public deleteEntry(relPath: string): Promise<{ path: string }> {
    return this.request(`/api/fs/delete?path=${encodeURIComponent(relPath)}`, {
      method: 'DELETE',
    });
  }

  public revealInFolder(relPath: string): Promise<{ path: string; folder: string }> {
    return this.request('/api/fs/reveal', {
      method: 'POST',
      body: JSON.stringify({ path: relPath }),
    });
  }

  public searchWorkspace(query: string, opts?: { caseSensitive?: boolean; regex?: boolean }): Promise<{ query: string; matches: SearchMatch[] }> {
    const params = new URLSearchParams({
      q: query,
      caseSensitive: String(Boolean(opts?.caseSensitive)),
      regex: String(Boolean(opts?.regex)),
    });
    return this.request(`/api/fs/search?${params.toString()}`);
  }

  public getEnvAndSecrets(): Promise<{
    entries: EnvVarEntry[];
    vault: { path: string; algorithm: string; keyProtection: string; entryCount: number };
  }> {
    return this.request('/api/secrets/overview');
  }

  public revealEnvOrSecret(
    source: EnvVarEntry['source'],
    key: string,
  ): Promise<{ key: string; value: string }> {
    return this.request('/api/secrets/reveal', {
      method: 'POST',
      body: JSON.stringify({ source, key }),
    });
  }

  public setUserSecret(
    scope: 'project' | 'global',
    key: string,
    value: string,
  ): Promise<{ ok: boolean; key: string; scope: string }> {
    return this.request('/api/secrets/set', {
      method: 'POST',
      body: JSON.stringify({ scope, key, value }),
    });
  }

  public deleteUserSecret(scope: 'project' | 'global', key: string): Promise<{ ok: boolean }> {
    return this.request('/api/secrets/delete', {
      method: 'POST',
      body: JSON.stringify({ scope, key }),
    });
  }

  public getGitBlame(relPath: string): Promise<{ path: string; lines: GitBlameLine[] }> {
    return this.request(`/api/git/blame?path=${encodeURIComponent(relPath)}`);
  }

  public getGitCommitDetail(hash: string): Promise<GitCommitDetail> {
    return this.request(`/api/git/commit?hash=${encodeURIComponent(hash)}`);
  }

  public getConfig(): Promise<{
    merged: EddyConfig;
    global: Record<string, unknown>;
    workspace: Record<string, unknown>;
    paths: { global: string; workspace: string };
  }> {
    return this.request('/api/config');
  }

  public saveConfig(
    scope: 'global' | 'workspace',
    config: Record<string, unknown>,
  ): Promise<{
    config: EddyConfig;
    shells: ShellProfile[];
    lspServers: DetectedLspServer[];
    debugAdapters?: DetectedDebugAdapter[];
    aiProfiles?: AiProfileStatus[];
  }> {
    return this.request('/api/config', {
      method: 'PUT',
      body: JSON.stringify({ scope, config }),
    });
  }

  public getBrowsers(): Promise<{ browsers: DetectedBrowserInfo[] }> {
    return this.request('/api/browsers');
  }

  public getLspServers(): Promise<{ servers: DetectedLspServer[] }> {
    return this.request('/api/lsp/servers');
  }

  public getCapabilities(refresh = false): Promise<{ capabilities: EnvironmentCapabilities }> {
    return this.request(`/api/capabilities${refresh ? '?refresh=1' : ''}`);
  }

  public getLspInstallPlans(): Promise<{ plans: LspInstallPlan[]; capabilities: EnvironmentCapabilities }> {
    return this.request('/api/lsp/install-plans');
  }

  public async installLsp(serverId: InstallableLspId): Promise<{
    ok: boolean;
    serverId: InstallableLspId;
    installDir?: string;
    output?: string;
    failure?: ToolInstallFailure;
    servers?: DetectedLspServer[];
    plans?: LspInstallPlan[];
  }> {
    const res = await fetch('/api/lsp/install', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Eddy-Token': this.token,
      },
      body: JSON.stringify({ serverId }),
    });
    return res.json();
  }

  public getPythonEnvs(): Promise<{
    environments: PythonEnvironment[];
    active: PythonEnvironment | null;
    configuredPath: string;
  }> {
    return this.request('/api/python/envs');
  }

  public selectPythonEnv(payload: {
    path: string;
    scope: 'workspace' | 'global';
    activateInTerminal?: boolean;
  }): Promise<{
    config: EddyConfig;
    environments: PythonEnvironment[];
    active: PythonEnvironment | null;
  }> {
    return this.request('/api/python/select', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public browsePythonEnv(kind: 'file' | 'folder'): Promise<{ path: string | null }> {
    return this.request('/api/python/browse', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    });
  }

  public getRecentWorkspaces(): Promise<{ recent: RecentWorkspaceEntry[]; defaultCloneDir: string }> {
    return this.request('/api/workspaces/recent');
  }

  public browseFolder(title?: string, initialDir?: string): Promise<{ path: string | null }> {
    return this.request('/api/workspaces/browse', {
      method: 'POST',
      body: JSON.stringify({ title, initialDir }),
    });
  }

  public getMonorepoProjects(refresh = false): Promise<MonorepoProjectsResponse> {
    return this.request(`/api/workspaces/projects${refresh ? '?refresh=1' : ''}`);
  }

  public togglePinMonorepoProject(repoRoot: string, projectId: string): Promise<MonorepoProjectsResponse> {
    return this.request('/api/workspaces/projects/pin', {
      method: 'POST',
      body: JSON.stringify({ repoRoot, projectId }),
    });
  }

  public openWorkspace(
    folderPath: string,
    projectFile?: string | null,
  ): Promise<{ ok: boolean; workspaceRoot: string; workspaceName: string }> {
    return this.request('/api/workspaces/open', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath, ...(projectFile ? { projectFile } : {}) }),
    });
  }

  public closeWorkspace(): Promise<{ ok: boolean }> {
    return this.request('/api/workspaces/close', { method: 'POST', body: '{}' });
  }

  public cloneRepository(payload: {
    url: string;
    parentDir: string;
    folderName?: string;
    branch?: string;
    shallow?: boolean;
    openAfter?: boolean;
  }): Promise<{ ok: boolean; path: string; folderName: string; output: string }> {
    return this.request('/api/workspaces/clone', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public removeRecentWorkspace(folderPath: string): Promise<{ recent: RecentWorkspaceEntry[] }> {
    return this.request('/api/workspaces/recent/remove', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    });
  }

  public togglePinRecentWorkspace(folderPath: string): Promise<{ recent: RecentWorkspaceEntry[] }> {
    return this.request('/api/workspaces/recent/pin', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    });
  }

  public revealAbsolutePath(targetPath: string): Promise<{ ok: boolean }> {
    return this.request('/api/workspaces/reveal', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath }),
    });
  }

  public createDesktopShortcut(): Promise<{ ok: boolean; shortcutPath: string; launcherPath: string }> {
    return this.request('/api/system/desktop-shortcut', {
      method: 'POST',
      body: '{}',
    });
  }

  public connectWs() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.emitStatus(true);
      while (this.pendingQueue.length > 0) {
        const msg = this.pendingQueue.shift()!;
        ws.send(JSON.stringify(msg));
      }
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        for (const listener of this.wsListeners) {
          listener(msg);
        }
      } catch {
        // ignore malformed frame
      }
    };

    ws.onclose = () => {
      this.connected = false;
      this.emitStatus(false);
      if (this.unloading) return;
      if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = window.setTimeout(() => this.connectWs(), 1500);
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  private suppressCloseBeacon = false;

  public prepareForReload() {
    this.suppressCloseBeacon = true;
    this.unloading = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  public disconnectCleanly() {
    this.unloading = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!this.suppressCloseBeacon && this.token && typeof navigator.sendBeacon === 'function') {
      try {
        navigator.sendBeacon(`/api/client/closing?token=${encodeURIComponent(this.token)}`);
      } catch {
        // ignore beacon failure
      }
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      try {
        this.ws.close(1000, 'Window closing');
      } catch {
        // ignore
      }
    }
  }

  public sendWs(msg: WsClientMessage) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else {
      this.pendingQueue.push(msg);
    }
  }

  public onWsMessage(listener: WsListener): () => void {
    this.wsListeners.add(listener);
    return () => this.wsListeners.delete(listener);
  }

  public onWsStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.connected);
    return () => this.statusListeners.delete(listener);
  }

  private emitStatus(status: boolean) {
    for (const l of this.statusListeners) l(status);
  }
}

export const api = new EddyApiClient();
