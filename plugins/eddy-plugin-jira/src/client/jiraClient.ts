import type {
  JiraAddWorklogInput,
  JiraBoard,
  JiraBoardConfiguration,
  JiraComment,
  JiraCreateIssueInput,
  JiraInboxSnapshot,
  JiraInsightFileInfo,
  JiraInsightsState,
  JiraIssueDetail,
  JiraIssueSummary,
  JiraPreparedWorkflowResponse,
  JiraPriority,
  JiraProject,
  JiraProjectMeta,
  JiraSearchResult,
  JiraSprint,
  JiraStatus,
  JiraStatusSnapshot,
  JiraTransition,
  JiraUpdateIssueInput,
  JiraUser,
  JiraWorklog,
} from '../jiraTypes.js';
import { pluginFetch } from './runtimeBridge.js';

export interface JiraFilterState {
  query: string;
  assignedToMe: boolean;
  teamScope?: boolean;
  activeSprint: boolean;
  sprintId?: number;
  statusName?: string;
  openOnly: boolean;
  projectKey: string;
  customJql: string;
}

export interface JiraStoreState {
  status: JiraStatusSnapshot | null;
  issues: JiraIssueSummary[];
  total: number;
  activeSprints: JiraSprint[];
  projects: JiraProject[];
  priorities: JiraPriority[];
  jql: string;
  loading: boolean;
  error: string | null;
  filters: JiraFilterState;
  activeIssueKey: string | null;
}

type JiraListener = (state: JiraStoreState) => void;

class JiraApiClient {
  private state: JiraStoreState = {
    status: null,
    issues: [],
    total: 0,
    activeSprints: [],
    projects: [],
    priorities: [],
    jql: '',
    loading: false,
    error: null,
    filters: {
      query: '',
      assignedToMe: true,
      activeSprint: false,
      openOnly: false,
      projectKey: '',
      customJql: '',
    },
    activeIssueKey: null,
  };

  private listeners = new Set<JiraListener>();
  private issueCache = new Map<string, JiraIssueDetail>();
  private projectMetaCache = new Map<string, JiraProjectMeta>();
  private issueListeners = new Set<(key: string, detail: JiraIssueDetail | null) => void>();

  public getState(): JiraStoreState {
    return this.state;
  }

  public subscribe(fn: JiraListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public onIssueUpdated(fn: (key: string, detail: JiraIssueDetail | null) => void): () => void {
    this.issueListeners.add(fn);
    return () => this.issueListeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn(this.state);
  }

  private setState(patch: Partial<JiraStoreState>) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  public setActiveIssueKey(key: string | null) {
    if (this.state.activeIssueKey === key) return;
    this.setState({ activeIssueKey: key });
  }

  public setFilters(patch: Partial<JiraFilterState>, reload = true) {
    this.setState({ filters: { ...this.state.filters, ...patch } });
    if (reload) void this.refreshIssues();
  }

  public getCachedIssue(key: string): JiraIssueDetail | undefined {
    return this.issueCache.get(key.toUpperCase());
  }

  private async request<T>(endpoint: string, init?: RequestInit): Promise<T> {
    const subPath = endpoint.startsWith('/api/jira') ? endpoint.slice('/api/jira'.length) : endpoint;
    return pluginFetch<T>(subPath || '/', init);
  }

  public async fetchStatus(verify = false): Promise<JiraStatusSnapshot> {
    const status = await this.request<JiraStatusSnapshot>(`/api/jira/status?verify=${verify ? '1' : '0'}`);
    this.setState({ status });
    return status;
  }

  public async saveTokenSecret(token: string): Promise<{ ok: boolean; hasToken: boolean; vault: JiraStatusSnapshot['vault'] }> {
    const res = await this.request<{ ok: boolean; hasToken: boolean; vault: JiraStatusSnapshot['vault'] }>(
      '/api/jira/secret',
      {
        method: 'PUT',
        body: JSON.stringify({ token }),
      },
    );
    await this.fetchStatus(false).catch(() => undefined);
    return res;
  }

  public async testConnection(payload: {
    baseUrl?: string;
    instanceType?: string;
    authType?: string;
    email?: string;
    token?: string;
  }): Promise<JiraStatusSnapshot> {
    const data = await this.request<JiraStatusSnapshot>('/api/jira/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (data && typeof data.connected === 'boolean') {
      return data;
    }
    throw new Error((data as unknown as { error?: string }).error || 'Connection test failed');
  }

  public async refreshAll(): Promise<void> {
    const status = await this.fetchStatus(true).catch(() => null);
    if (!status || !status.enabled || !status.configured || !status.connected) {
      this.setState({
        loading: false,
        error: status?.error || null,
        issues: status?.configured ? this.state.issues : [],
      });
      return;
    }

    await Promise.all([
      this.refreshIssues(),
      this.fetchProjects().catch(() => []),
      this.fetchPriorities().catch(() => []),
    ]);
  }

  public async refreshIssues(): Promise<JiraSearchResult | null> {
    if (this.state.status && (!this.state.status.enabled || !this.state.status.configured)) {
      return null;
    }
    this.setState({ loading: true, error: null });
    try {
      const f = this.state.filters;
      const params = new URLSearchParams();
      if (f.customJql.trim()) {
        params.set('jql', f.customJql.trim());
      } else {
        if (f.query.trim()) params.set('q', f.query.trim());
        if (f.assignedToMe) params.set('mine', '1');
        else if (f.teamScope) params.set('team', '1');
        if (f.openOnly) params.set('open', '1');
        if (f.sprintId) params.set('sprintId', String(f.sprintId));
        else if (f.activeSprint) params.set('sprint', '1');
        if (f.statusName && f.statusName.trim()) params.set('status', f.statusName.trim());
        if (f.projectKey) params.set('project', f.projectKey);
      }

      const data = await this.request<JiraSearchResult>(`/api/jira/issues?${params.toString()}`);
      this.setState({
        issues: data.issues,
        total: data.total,
        jql: data.jql,
        activeSprints: data.activeSprints.length > 0 ? data.activeSprints : this.state.activeSprints,
        loading: false,
        error: null,
      });
      return data;
    } catch (err) {
      this.setState({
        loading: false,
        error: (err as Error).message,
      });
      return null;
    }
  }

  public async fetchMyInbox(): Promise<JiraInboxSnapshot> {
    return this.request<JiraInboxSnapshot>('/api/jira/inbox');
  }

  public async fetchProjects(): Promise<JiraProject[]> {
    const res = await this.request<{ projects: JiraProject[] }>('/api/jira/projects');
    this.setState({ projects: res.projects || [] });
    return res.projects || [];
  }

  public async fetchPriorities(): Promise<JiraPriority[]> {
    const res = await this.request<{ priorities: JiraPriority[] }>('/api/jira/priorities');
    this.setState({ priorities: res.priorities || [] });
    return res.priorities || [];
  }

  public async fetchStatuses(projectKey?: string): Promise<JiraStatus[]> {
    const qs = projectKey ? `?projectKey=${encodeURIComponent(projectKey)}` : '';
    const res = await this.request<{ statuses: JiraStatus[] }>(`/api/jira/statuses${qs}`);
    return res.statuses || [];
  }

  public async fetchBoards(projectKey?: string): Promise<JiraBoard[]> {
    const qs = projectKey ? `?projectKey=${encodeURIComponent(projectKey)}` : '';
    const res = await this.request<{ boards: JiraBoard[] }>(`/api/jira/boards${qs}`);
    return res.boards || [];
  }

  public async fetchBoardConfig(boardId: number): Promise<JiraBoardConfiguration> {
    return this.request<JiraBoardConfiguration>(`/api/jira/board/${boardId}/config`);
  }

  public async fetchBoardSprints(boardId: number): Promise<JiraSprint[]> {
    const res = await this.request<{ sprints: JiraSprint[] }>(`/api/jira/board/${boardId}/sprints`);
    return res.sprints || [];
  }

  public async fetchBoardIssues(
    boardId: number,
    opts: { assignedToMe?: boolean; activeSprint?: boolean; sprintId?: number; statusName?: string; query?: string } = {},
  ): Promise<JiraSearchResult> {
    const params = new URLSearchParams();
    if (opts.assignedToMe) params.set('mine', '1');
    if (opts.sprintId) params.set('sprintId', String(opts.sprintId));
    else if (opts.activeSprint) params.set('sprint', '1');
    if (opts.statusName?.trim()) params.set('status', opts.statusName.trim());
    if (opts.query?.trim()) params.set('q', opts.query.trim());
    const qs = params.toString();
    return this.request<JiraSearchResult>(`/api/jira/board/${boardId}/issues${qs ? `?${qs}` : ''}`);
  }

  public async fetchProjectMeta(projectKey: string, force = false): Promise<JiraProjectMeta> {
    const key = projectKey.toUpperCase();
    if (!force && this.projectMetaCache.has(key)) {
      return this.projectMetaCache.get(key)!;
    }
    const meta = await this.request<JiraProjectMeta>(`/api/jira/meta?projectKey=${encodeURIComponent(key)}`);
    this.projectMetaCache.set(key, meta);
    return meta;
  }

  public async searchUsers(q: string, projectKey?: string): Promise<JiraUser[]> {
    const params = new URLSearchParams({ q });
    if (projectKey) params.set('projectKey', projectKey);
    const res = await this.request<{ users: JiraUser[] }>(`/api/jira/users?${params.toString()}`);
    return res.users || [];
  }

  public async fetchIssue(issueKey: string, force = false): Promise<JiraIssueDetail> {
    const key = issueKey.toUpperCase();
    if (!force && this.issueCache.has(key)) {
      return this.issueCache.get(key)!;
    }
    const detail = await this.request<JiraIssueDetail>(`/api/jira/issue/${encodeURIComponent(key)}`);
    this.issueCache.set(key, detail);
    for (const fn of this.issueListeners) fn(key, detail);
    return detail;
  }

  public async createIssue(input: JiraCreateIssueInput): Promise<{ id: string; key: string; browseUrl: string }> {
    const res = await this.request<{ ok: boolean; id: string; key: string; browseUrl: string }>('/api/jira/issue', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    void this.refreshIssues();
    return res;
  }

  public async updateIssue(issueKey: string, patch: JiraUpdateIssueInput): Promise<JiraIssueDetail> {
    const key = issueKey.toUpperCase();
    const res = await this.request<{ ok: boolean; issue: JiraIssueDetail }>(
      `/api/jira/issue/${encodeURIComponent(key)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
    );
    this.issueCache.set(key, res.issue);
    for (const fn of this.issueListeners) fn(key, res.issue);
    void this.refreshIssues();
    return res.issue;
  }

  public async transitionIssue(issueKey: string, transitionId: string): Promise<JiraTransition> {
    const key = issueKey.toUpperCase();
    const res = await this.request<{ ok: boolean; transition: JiraTransition }>(
      `/api/jira/issue/${encodeURIComponent(key)}/transition`,
      {
        method: 'POST',
        body: JSON.stringify({ transitionId }),
      },
    );
    await this.fetchIssue(key, true);
    void this.refreshIssues();
    return res.transition;
  }

  public async addComment(issueKey: string, body: string): Promise<JiraComment> {
    const key = issueKey.toUpperCase();
    const res = await this.request<{ ok: boolean; comment: JiraComment }>(
      `/api/jira/issue/${encodeURIComponent(key)}/comment`,
      {
        method: 'POST',
        body: JSON.stringify({ body }),
      },
    );
    await this.fetchIssue(key, true);
    return res.comment;
  }

  public async updateComment(issueKey: string, commentId: string, body: string): Promise<JiraComment> {
    const key = issueKey.toUpperCase();
    const res = await this.request<{ ok: boolean; comment: JiraComment }>(
      `/api/jira/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(commentId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ body }),
      },
    );
    await this.fetchIssue(key, true);
    return res.comment;
  }

  public async deleteComment(issueKey: string, commentId: string): Promise<void> {
    const key = issueKey.toUpperCase();
    await this.request<{ ok: boolean }>(
      `/api/jira/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(commentId)}`,
      {
        method: 'DELETE',
      },
    );
    await this.fetchIssue(key, true);
  }

  public async linkBranch(
    issueKey: string,
    opts: { branchName?: string; createNew?: boolean; startPoint?: string } = {},
  ): Promise<{ ok: boolean; branchName: string; created: boolean; summary?: string; error?: string }> {
    const key = issueKey.toUpperCase();
    const res = await this.request<{ ok: boolean; branchName: string; created: boolean; summary?: string; error?: string }>(
      `/api/jira/issue/${encodeURIComponent(key)}/link-branch`,
      {
        method: 'POST',
        body: JSON.stringify(opts),
      },
    );
    await this.fetchIssue(key, true);
    return res;
  }

  public async openInBrowser(issueKey: string, url?: string): Promise<void> {
    await this.request('/api/jira/open-browser', {
      method: 'POST',
      body: JSON.stringify({ issueKey, url }),
    });
  }

  public async fetchInsightFiles(issueKey: string): Promise<JiraInsightsState> {
    const key = issueKey.toUpperCase();
    return this.request<JiraInsightsState>(`/api/jira/issue/${encodeURIComponent(key)}/insights`);
  }

  public async setInsightsApproval(issueKey: string, approved: boolean): Promise<JiraInsightsState> {
    const key = issueKey.toUpperCase();
    return this.request<JiraInsightsState>(
      `/api/jira/issue/${encodeURIComponent(key)}/insights/approval`,
      {
        method: 'PUT',
        body: JSON.stringify({ approved }),
      },
    );
  }

  public async fetchWorkflowTemplates(): Promise<{
    insightsTemplate: string;
    developTemplate: string;
    variables: Array<{ token: string; description: string }>;
  }> {
    return this.request('/api/jira/workflow/templates');
  }

  public async ensurePromptFile(params: {
    kind: 'insights' | 'develop';
    action?: 'open' | 'loadDefault' | 'reset';
    filePath?: string;
    inlineFallback?: string;
  }): Promise<{ ok: boolean; filePath: string; openPath: string; created: boolean }> {
    return this.request('/api/jira/prompt-file', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  }

  public async addWorklog(issueKey: string, input: JiraAddWorklogInput): Promise<JiraWorklog> {
    const key = issueKey.toUpperCase();
    const res = await this.request<{ ok: boolean; worklog: JiraWorklog }>(
      `/api/jira/issue/${encodeURIComponent(key)}/worklog`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    await this.fetchIssue(key, true);
    return res.worklog;
  }

  public async prepareWorkflow(
    issueKey: string,
    mode: 'insights' | 'develop',
  ): Promise<JiraPreparedWorkflowResponse> {
    const key = issueKey.toUpperCase();
    const sub = mode === 'insights' ? 'prepare-insights' : 'prepare-develop';
    return this.request<JiraPreparedWorkflowResponse>(
      `/api/jira/issue/${encodeURIComponent(key)}/${sub}`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  }
}

export const jiraClient = new JiraApiClient();
