import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  JiraAddWorklogInput,
  JiraBoard,
  JiraBoardColumn,
  JiraBoardConfiguration,
  JiraComment,
  JiraConfig,
  JiraCreateIssueInput,
  JiraGitCommitRef,
  JiraGitLinkInfo,
  JiraInboxSnapshot,
  JiraIssueDetail,
  JiraIssueSummary,
  JiraIssueType,
  JiraPermissionsMap,
  JiraPriority,
  JiraProject,
  JiraProjectMeta,
  JiraSearchResult,
  JiraServerInfo,
  JiraSprint,
  JiraStatus,
  JiraStatusSnapshot,
  JiraTransition,
  JiraUpdateIssueInput,
  JiraUser,
  JiraWorklog,
} from '../jiraTypes.js';
import { deleteSecret, getHostGit, getSecret, getVaultInfo, setSecret } from './runtimeBridge.js';

export const DEFAULT_JIRA_CONFIG: JiraConfig = {
  enabled: true,
  baseUrl: '',
  instanceType: 'auto',
  authType: 'pat',
  email: '',
  tokenEnv: 'JIRA_TOKEN',
  defaultProject: '',
  defaultJql: 'assignee = currentUser() ORDER BY updated DESC',
  maxResults: 50,
  branchPrefix: 'feature/',
  allowWriteActions: true,
  badgeStatuses: ['Backlog', 'To Do'],
  inProgressStatuses: ['In Progress'],
  pollEnabled: true,
  pollIntervalMinutes: 5,
  notifyNewTasks: true,
  workflow: {
    runnerMode: 'ai-chat',
    aiProfileId: '',
    cliCommand: '',
    showInsightsButton: true,
    showDevelopButton: true,
    autoDiscoverMdFiles: true,
    projectMdFiles: [],
    baseBranch: 'develop',
    branchPattern: 'feature/{ID-TASK}-{slug-curto}',
    commitPattern: 'Conventional Commits -> feat({ID-TASK}): descrição imperativa em minúsculo',
    testCommand: '',
    prTemplate: 'Resumo técnico, motivação, como testar e checklist de impacto',
    defaultReviewers: '',
    customInsightsPrompt: '',
    customDevelopPrompt: '',
  },
};

export function normalizeJiraConfig(partial?: Partial<JiraConfig>): JiraConfig {
  const rawStatuses = Array.isArray(partial?.badgeStatuses)
    ? partial!.badgeStatuses.map((s) => String(s).trim()).filter(Boolean)
    : undefined;
  const rawInProgressStatuses = Array.isArray(partial?.inProgressStatuses)
    ? partial!.inProgressStatuses.map((s) => String(s).trim()).filter(Boolean)
    : undefined;
  return {
    ...DEFAULT_JIRA_CONFIG,
    ...(partial || {}),
    badgeStatuses: rawStatuses && rawStatuses.length > 0 ? rawStatuses : [...(DEFAULT_JIRA_CONFIG.badgeStatuses || ['Backlog', 'To Do'])],
    inProgressStatuses:
      rawInProgressStatuses && rawInProgressStatuses.length > 0
        ? rawInProgressStatuses
        : [...(DEFAULT_JIRA_CONFIG.inProgressStatuses || ['In Progress'])],
    pollEnabled: partial?.pollEnabled !== false,
    pollIntervalMinutes: Math.max(1, Math.min(60, Number(partial?.pollIntervalMinutes) || DEFAULT_JIRA_CONFIG.pollIntervalMinutes || 5)),
    notifyNewTasks: partial?.notifyNewTasks !== false,
    workflow: {
      ...DEFAULT_JIRA_CONFIG.workflow!,
      ...(partial?.workflow || {}),
    },
  };
}

function normalizeStatusToken(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s\-_]+/g, '');
}

const JIRA_SECRET_NS = 'jira';
const JIRA_SECRET_KEY = 'token';

export class JiraApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 400, code = 'JIRA_ERROR') {
    super(message);
    this.name = 'JiraApiError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class JiraPermissionError extends JiraApiError {
  public readonly permission: string;

  constructor(permission: string, message?: string) {
    super(
      message || `Permission denied: your Jira account does not have "${permission}" permission for this action.`,
      403,
      'JIRA_PERMISSION_DENIED',
    );
    this.name = 'JiraPermissionError';
    this.permission = permission;
  }
}

export interface JiraConnectionOverride {
  baseUrl?: string;
  instanceType?: JiraConfig['instanceType'];
  authType?: JiraConfig['authType'];
  email?: string;
  token?: string;
}

interface DiscoveredCustomFields {
  baseUrl: string;
  sprintFieldId: string | null;
  storyPointsFieldId: string | null;
  fetchedAt: number;
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProto.replace(/\/+$/, '');
}

export function setJiraTokenSecret(token: string): void {
  setSecret(JIRA_SECRET_NS, JIRA_SECRET_KEY, token);
}

export function clearJiraTokenSecret(): void {
  deleteSecret(JIRA_SECRET_NS, JIRA_SECRET_KEY);
}

export function resolveJiraToken(config: JiraConfig, overrideToken?: string): { token: string; source: 'vault' | 'env' | 'none' } {
  if (overrideToken && overrideToken.trim()) {
    return { token: overrideToken.trim(), source: 'vault' };
  }
  const stored = getSecret(JIRA_SECRET_NS, JIRA_SECRET_KEY);
  if (stored && stored.trim()) {
    return { token: stored.trim(), source: 'vault' };
  }
  const envName = (config.tokenEnv || 'JIRA_TOKEN').trim().replace(/^\$/, '');
  const envVal = (envName ? process.env[envName] : undefined) || process.env.EDDY_JIRA_TOKEN || process.env.JIRA_PAT;
  if (envVal && envVal.trim()) {
    return { token: envVal.trim(), source: 'env' };
  }
  return { token: '', source: 'none' };
}

function isCloudInstance(baseUrl: string, instanceType: JiraConfig['instanceType']): boolean {
  if (instanceType === 'cloud') return true;
  if (instanceType === 'server') return false;
  try {
    const u = new URL(baseUrl);
    return u.hostname.toLowerCase().endsWith('.atlassian.net');
  } catch {
    return false;
  }
}

/** Extract plain text if Jira Cloud returns an Atlassian Document Format (ADF) node */
function adfOrStringToText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value !== 'object') return String(value);

  const node = value as { type?: string; text?: string; content?: unknown[]; attrs?: Record<string, unknown> };
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.content)) {
    const parts = node.content.map((child) => adfOrStringToText(child));
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem') {
      return parts.join('') + '\n';
    }
    if (node.type === 'bulletList' || node.type === 'orderedList') {
      return parts.join('');
    }
    if (node.type === 'codeBlock') {
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
      return `\`\`\`${lang}\n${parts.join('')}\n\`\`\`\n`;
    }
    return parts.join('\n');
  }
  return '';
}

function parseGreenHopperSprintString(raw: string): JiraSprint | null {
  const bracketStart = raw.indexOf('[');
  const bracketEnd = raw.lastIndexOf(']');
  if (bracketStart < 0 || bracketEnd <= bracketStart) return null;
  const inner = raw.slice(bracketStart + 1, bracketEnd);
  const map: Record<string, string> = {};
  // Split on commas that precede key=
  const regex = /(?:^|,)([a-zA-Z0-9_]+)=([^,]*(?:,(?![a-zA-Z0-9_]+=)[^,]*)*)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(inner)) !== null) {
    map[m[1]] = m[2];
  }
  const id = Number(map.id);
  const name = map.name;
  if (!name || Number.isNaN(id)) return null;
  return {
    id,
    name,
    state: (map.state || 'unknown').toLowerCase(),
    boardId: map.rapidViewId ? Number(map.rapidViewId) : undefined,
    startDate: map.startDate && map.startDate !== '<null>' ? map.startDate : undefined,
    endDate: map.endDate && map.endDate !== '<null>' ? map.endDate : undefined,
    goal: map.goal && map.goal !== '<null>' ? map.goal : undefined,
  };
}

function parseSprintField(raw: unknown): JiraSprint | null {
  if (!raw) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  const parsed: JiraSprint[] = [];

  for (const item of list) {
    if (typeof item === 'string') {
      const sp = parseGreenHopperSprintString(item);
      if (sp) parsed.push(sp);
    } else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      const id = Number(o.id);
      const name = typeof o.name === 'string' ? o.name : '';
      if (name && !Number.isNaN(id)) {
        parsed.push({
          id,
          name,
          state: typeof o.state === 'string' ? o.state.toLowerCase() : 'unknown',
          boardId: typeof o.originBoardId === 'number' ? o.originBoardId : undefined,
          startDate: typeof o.startDate === 'string' ? o.startDate : undefined,
          endDate: typeof o.endDate === 'string' ? o.endDate : undefined,
          goal: typeof o.goal === 'string' ? o.goal : undefined,
        });
      }
    }
  }

  if (parsed.length === 0) return null;
  // Prefer active sprint, then future, then most recent
  return (
    parsed.find((s) => s.state === 'active') ||
    parsed.find((s) => s.state === 'future') ||
    parsed[parsed.length - 1]
  );
}

function normalizeUser(raw: unknown): JiraUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const u = raw as Record<string, unknown>;
  const avatars = (u.avatarUrls && typeof u.avatarUrls === 'object' ? u.avatarUrls : {}) as Record<string, string>;
  const name = String(u.name || u.accountId || u.key || u.emailAddress || '');
  const displayName = String(u.displayName || name || 'Unknown');
  return {
    id: String(u.accountId || u.key || u.name || ''),
    name,
    displayName,
    emailAddress: typeof u.emailAddress === 'string' ? u.emailAddress : undefined,
    avatarUrl: avatars['48x48'] || avatars['32x32'] || avatars['24x24'],
    active: typeof u.active === 'boolean' ? u.active : true,
  };
}

function normalizeStatus(raw: unknown): JiraStatus {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const cat = (s.statusCategory && typeof s.statusCategory === 'object' ? s.statusCategory : {}) as Record<string, unknown>;
  const catKey = String(cat.key || 'undefined');
  const normalizedCatKey: JiraStatus['categoryKey'] =
    catKey === 'new' || catKey === 'indeterminate' || catKey === 'done' ? catKey : 'undefined';
  return {
    id: String(s.id || ''),
    name: String(s.name || 'Unknown'),
    categoryKey: normalizedCatKey,
    categoryName: String(cat.name || ''),
    colorName: typeof cat.colorName === 'string' ? cat.colorName : undefined,
  };
}

function slugifyBranchSuffix(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
}

function escapeJqlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const DEFAULT_PERMISSION_KEYS = [
  'BROWSE_PROJECTS',
  'CREATE_ISSUES',
  'EDIT_ISSUES',
  'TRANSITION_ISSUES',
  'ADD_COMMENTS',
  'ASSIGN_ISSUES',
  'DELETE_ISSUES',
  'WORK_ON_ISSUES',
] as const;

export class JiraService {
  private workspaceRoot: string;
  private config: JiraConfig;
  private gitService: ReturnType<typeof getHostGit>;
  private customFieldCache: DiscoveredCustomFields | null = null;
  private prioritiesCache: { baseUrl: string; items: JiraPriority[]; fetchedAt: number } | null = null;

  constructor(workspaceRoot: string, config: { jira?: Partial<JiraConfig> }, gitService?: ReturnType<typeof getHostGit>) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.config = normalizeJiraConfig(config?.jira);
    this.gitService = gitService || getHostGit();
  }

  public updateConfig(config: { jira?: Partial<JiraConfig> }): void {
    const prevUrl = this.config?.baseUrl;
    this.config = normalizeJiraConfig(config?.jira);
    if (prevUrl !== this.config.baseUrl) {
      this.customFieldCache = null;
      this.prioritiesCache = null;
    }
  }

  public getConfig(): JiraConfig {
    return this.config;
  }

  private getEffectiveConnection(override?: JiraConnectionOverride) {
    const baseUrl = normalizeBaseUrl(override?.baseUrl ?? this.config.baseUrl);
    const instanceType = override?.instanceType ?? this.config.instanceType ?? 'auto';
    const authType = override?.authType ?? this.config.authType ?? 'pat';
    const email = (override?.email ?? this.config.email ?? '').trim();
    const { token, source } = resolveJiraToken(this.config, override?.token);
    const cloud = isCloudInstance(baseUrl, instanceType);
    const effectiveAuthType: JiraConfig['authType'] =
      cloud && email && authType === 'pat' ? 'basic' : authType;

    return {
      baseUrl,
      instanceType,
      authType: effectiveAuthType,
      email,
      token,
      tokenSource: source,
      isCloud: cloud,
      apiVersion: '2' as const,
    };
  }

  private buildHeaders(conn: ReturnType<JiraService['getEffectiveConnection']>, hasBody = false): Record<string, string> {
    if (!conn.baseUrl) {
      throw new JiraApiError('Jira Base URL is not configured. Open Settings → Jira or run "eddy jira config --url <url>".', 400, 'JIRA_NOT_CONFIGURED');
    }
    if (!conn.token) {
      throw new JiraApiError('Jira authentication token is not configured. Save your PAT/API token in Settings → Jira or run "eddy jira config --token <token>".', 401, 'JIRA_NO_TOKEN');
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Atlassian-Token': 'no-check',
    };

    if (conn.authType === 'basic') {
      if (!conn.email) {
        throw new JiraApiError('Email/username is required when using Basic authentication.', 400, 'JIRA_NO_EMAIL');
      }
      const basic = Buffer.from(`${conn.email}:${conn.token}`, 'utf8').toString('base64');
      headers.Authorization = `Basic ${basic}`;
    } else {
      headers.Authorization = `Bearer ${conn.token}`;
    }

    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  private async requestJson<T>(
    apiPath: string,
    opts: {
      method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
      body?: unknown;
      override?: JiraConnectionOverride;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const conn = this.getEffectiveConnection(opts.override);
    const method = opts.method || 'GET';
    const hasBody = opts.body !== undefined;
    const headers = this.buildHeaders(conn, hasBody);
    const url = `${conn.baseUrl}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);

    try {
      const res = await fetch(url, {
        method,
        headers,
        body: hasBody ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });

      const text = await res.text();
      let parsed: unknown = null;
      if (text.trim()) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }

      if (!res.ok) {
        const msg = this.extractJiraError(parsed, res.status, res.statusText);
        if (res.status === 401) {
          throw new JiraApiError(`Authentication failed (401): ${msg}. Verify your PAT/token and auth type.`, 401, 'JIRA_UNAUTHORIZED');
        }
        if (res.status === 403) {
          throw new JiraApiError(`Forbidden (403): ${msg}`, 403, 'JIRA_FORBIDDEN');
        }
        if (res.status === 404) {
          throw new JiraApiError(`Not found (404): ${msg}`, 404, 'JIRA_NOT_FOUND');
        }
        throw new JiraApiError(msg, res.status, 'JIRA_HTTP_ERROR');
      }

      return parsed as T;
    } catch (err) {
      if (err instanceof JiraApiError) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new JiraApiError(`Jira request timed out (${method} ${apiPath})`, 504, 'JIRA_TIMEOUT');
      }
      throw new JiraApiError(`Could not reach Jira at ${conn.baseUrl}: ${(err as Error).message}`, 502, 'JIRA_NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }

  private extractJiraError(payload: unknown, status: number, statusText: string): string {
    if (payload && typeof payload === 'object') {
      const o = payload as { errorMessages?: unknown[]; errors?: Record<string, string>; message?: string };
      const msgs: string[] = [];
      if (Array.isArray(o.errorMessages)) {
        for (const m of o.errorMessages) {
          if (typeof m === 'string' && m.trim()) msgs.push(m.trim());
        }
      }
      if (o.errors && typeof o.errors === 'object') {
        for (const [k, v] of Object.entries(o.errors)) {
          if (v) msgs.push(`${k}: ${v}`);
        }
      }
      if (msgs.length > 0) return msgs.join('; ');
      if (typeof o.message === 'string' && o.message.trim()) return o.message.trim();
    }
    if (typeof payload === 'string' && payload.trim()) {
      const clean = payload.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (clean) return clean.slice(0, 240);
    }
    return `HTTP ${status} ${statusText}`;
  }

  private async getCustomFieldIds(override?: JiraConnectionOverride): Promise<{ sprintFieldId: string | null; storyPointsFieldId: string | null }> {
    const conn = this.getEffectiveConnection(override);
    if (
      this.customFieldCache &&
      this.customFieldCache.baseUrl === conn.baseUrl &&
      Date.now() - this.customFieldCache.fetchedAt < 10 * 60_000
    ) {
      return {
        sprintFieldId: this.customFieldCache.sprintFieldId,
        storyPointsFieldId: this.customFieldCache.storyPointsFieldId,
      };
    }

    try {
      const fields = await this.requestJson<Array<{ id: string; name?: string; schema?: { custom?: string } }>>(
        '/rest/api/2/field',
        { override },
      );
      let sprintFieldId: string | null = null;
      let storyPointsFieldId: string | null = null;

      for (const f of fields) {
        if (!sprintFieldId && (f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint' || f.name?.toLowerCase() === 'sprint')) {
          sprintFieldId = f.id;
        }
        if (f.name?.toLowerCase() === 'story points') {
          storyPointsFieldId = f.id;
        }
      }
      if (!storyPointsFieldId) {
        const fallback = fields.find(
          (f) => f.name?.toLowerCase().includes('story point') && f.schema?.custom?.includes('float'),
        );
        if (fallback) storyPointsFieldId = fallback.id;
      }

      this.customFieldCache = {
        baseUrl: conn.baseUrl,
        sprintFieldId,
        storyPointsFieldId,
        fetchedAt: Date.now(),
      };
      return { sprintFieldId, storyPointsFieldId };
    } catch {
      return { sprintFieldId: null, storyPointsFieldId: null };
    }
  }

  private normalizeIssueSummary(
    raw: Record<string, unknown>,
    baseUrl: string,
    customFields: { sprintFieldId: string | null; storyPointsFieldId: string | null },
  ): JiraIssueSummary {
    const key = String(raw.key || '');
    const f = (raw.fields && typeof raw.fields === 'object' ? raw.fields : {}) as Record<string, unknown>;
    const projRaw = (f.project && typeof f.project === 'object' ? f.project : {}) as Record<string, unknown>;
    const prioRaw = (f.priority && typeof f.priority === 'object' ? f.priority : null) as Record<string, unknown> | null;
    const typeRaw = (f.issuetype && typeof f.issuetype === 'object' ? f.issuetype : null) as Record<string, unknown> | null;

    const components = Array.isArray(f.components)
      ? f.components.map((c) => String((c as Record<string, unknown>).name || '')).filter(Boolean)
      : [];
    const fixVersions = Array.isArray(f.fixVersions)
      ? f.fixVersions.map((v) => String((v as Record<string, unknown>).name || '')).filter(Boolean)
      : [];
    const labels = Array.isArray(f.labels) ? f.labels.map((l) => String(l)).filter(Boolean) : [];

    const sprintRaw = customFields.sprintFieldId ? f[customFields.sprintFieldId] : f.sprint;
    const sprint = parseSprintField(sprintRaw);

    let storyPoints: number | null = null;
    const spRaw = customFields.storyPointsFieldId ? f[customFields.storyPointsFieldId] : null;
    if (typeof spRaw === 'number' && Number.isFinite(spRaw)) {
      storyPoints = spRaw;
    }

    const ttRaw = (f.timetracking && typeof f.timetracking === 'object' ? f.timetracking : null) as Record<string, unknown> | null;
    const timeTracking =
      ttRaw && (ttRaw.originalEstimate || ttRaw.remainingEstimate || ttRaw.timeSpent || ttRaw.originalEstimateSeconds)
        ? {
            originalEstimate: typeof ttRaw.originalEstimate === 'string' ? ttRaw.originalEstimate : undefined,
            remainingEstimate: typeof ttRaw.remainingEstimate === 'string' ? ttRaw.remainingEstimate : undefined,
            timeSpent: typeof ttRaw.timeSpent === 'string' ? ttRaw.timeSpent : undefined,
            originalEstimateSeconds:
              typeof ttRaw.originalEstimateSeconds === 'number' ? ttRaw.originalEstimateSeconds : undefined,
            remainingEstimateSeconds:
              typeof ttRaw.remainingEstimateSeconds === 'number' ? ttRaw.remainingEstimateSeconds : undefined,
            timeSpentSeconds:
              typeof ttRaw.timeSpentSeconds === 'number' ? ttRaw.timeSpentSeconds : undefined,
          }
        : null;

    return {
      id: String(raw.id || ''),
      key,
      summary: String(f.summary || ''),
      status: normalizeStatus(f.status),
      priority: prioRaw
        ? {
            id: String(prioRaw.id || ''),
            name: String(prioRaw.name || ''),
            iconUrl: typeof prioRaw.iconUrl === 'string' ? prioRaw.iconUrl : undefined,
          }
        : undefined,
      issueType: typeRaw
        ? {
            id: String(typeRaw.id || ''),
            name: String(typeRaw.name || ''),
            subtask: Boolean(typeRaw.subtask),
            iconUrl: typeof typeRaw.iconUrl === 'string' ? typeRaw.iconUrl : undefined,
          }
        : undefined,
      assignee: normalizeUser(f.assignee),
      reporter: normalizeUser(f.reporter),
      project: {
        id: String(projRaw.id || ''),
        key: String(projRaw.key || key.split('-')[0] || ''),
        name: String(projRaw.name || projRaw.key || ''),
      },
      sprint,
      storyPoints,
      timeTracking,
      labels,
      components,
      fixVersions,
      created: String(f.created || ''),
      updated: String(f.updated || ''),
      browseUrl: `${baseUrl}/browse/${encodeURIComponent(key)}`,
    };
  }

  public async getStatusSnapshot(verifyLive = false, override?: JiraConnectionOverride): Promise<JiraStatusSnapshot> {
    const conn = this.getEffectiveConnection(override);
    const vault = getVaultInfo();
    const configured = Boolean(conn.baseUrl && conn.token);

    const base: JiraStatusSnapshot = {
      enabled: this.config.enabled !== false,
      configured,
      connected: false,
      baseUrl: conn.baseUrl,
      instanceType: conn.instanceType,
      authType: conn.authType,
      hasToken: Boolean(conn.token),
      tokenSource: conn.tokenSource,
      allowWriteActions: this.config.allowWriteActions !== false,
      vault: {
        encrypted: vault.encrypted,
        algorithm: vault.algorithm,
        keyProtection: vault.keyProtection,
        path: vault.path,
      },
    };

    if (!configured || !verifyLive) {
      return base;
    }

    try {
      const [meRaw, serverRaw, permissions] = await Promise.all([
        this.requestJson<Record<string, unknown>>('/rest/api/2/myself', { override }),
        this.requestJson<Record<string, unknown>>('/rest/api/2/serverInfo', { override }).catch(() => null),
        this.getPermissions({ projectKey: this.config.defaultProject || undefined, override }).catch(() => null),
      ]);

      const serverInfo: JiraServerInfo | null = serverRaw
        ? {
            baseUrl: String(serverRaw.baseUrl || conn.baseUrl),
            version: String(serverRaw.version || ''),
            deploymentType: String(serverRaw.deploymentType || (conn.isCloud ? 'Cloud' : 'Server')),
            serverTitle: String(serverRaw.serverTitle || 'Jira'),
            apiVersion: conn.apiVersion,
          }
        : null;

      return {
        ...base,
        connected: true,
        user: normalizeUser(meRaw),
        serverInfo,
        permissions,
      };
    } catch (err) {
      return {
        ...base,
        connected: false,
        error: (err as Error).message,
      };
    }
  }

  public async getMe(override?: JiraConnectionOverride): Promise<JiraUser> {
    const raw = await this.requestJson<Record<string, unknown>>('/rest/api/2/myself', { override });
    const user = normalizeUser(raw);
    if (!user) throw new JiraApiError('Unexpected empty response from /myself', 502);
    return user;
  }

  public async getPermissions(
    opts: { projectKey?: string; issueKey?: string; override?: JiraConnectionOverride } = {},
  ): Promise<JiraPermissionsMap> {
    const params = new URLSearchParams();
    params.set('permissions', DEFAULT_PERMISSION_KEYS.join(','));
    if (opts.issueKey) params.set('issueKey', opts.issueKey);
    else if (opts.projectKey) params.set('projectKey', opts.projectKey);

    const raw = await this.requestJson<{ permissions?: Record<string, { havePermission?: boolean }> }>(
      `/rest/api/2/mypermissions?${params.toString()}`,
      { override: opts.override },
    );

    const perms: JiraPermissionsMap = {
      BROWSE_PROJECTS: false,
      CREATE_ISSUES: false,
      EDIT_ISSUES: false,
      TRANSITION_ISSUES: false,
      ADD_COMMENTS: false,
      ASSIGN_ISSUES: false,
      DELETE_ISSUES: false,
      WORK_ON_ISSUES: false,
    };

    if (raw?.permissions && typeof raw.permissions === 'object') {
      for (const [k, v] of Object.entries(raw.permissions)) {
        perms[k] = Boolean(v?.havePermission);
      }
    }

    return perms;
  }

  private assertWriteEnabled(): void {
    if (this.config.allowWriteActions === false) {
      throw new JiraApiError(
        'Jira write actions are disabled in Eddy settings (allowWriteActions = false). Enable write actions in Settings → Jira to create or modify issues.',
        403,
        'JIRA_READ_ONLY',
      );
    }
  }

  public async assertPermission(
    permission: keyof JiraPermissionsMap,
    opts: { projectKey?: string; issueKey?: string } = {},
  ): Promise<void> {
    const perms = await this.getPermissions(opts);
    if (!perms[permission]) {
      const target = opts.issueKey ? `issue ${opts.issueKey}` : opts.projectKey ? `project ${opts.projectKey}` : 'this Jira instance';
      throw new JiraPermissionError(
        String(permission),
        `Permission denied: your Jira user does not have "${String(permission)}" permission on ${target}.`,
      );
    }
  }

  public async listProjects(): Promise<JiraProject[]> {
    const raw = await this.requestJson<Array<Record<string, unknown>>>('/rest/api/2/project');
    return (Array.isArray(raw) ? raw : []).map((p) => {
      const avatars = (p.avatarUrls && typeof p.avatarUrls === 'object' ? p.avatarUrls : {}) as Record<string, string>;
      return {
        id: String(p.id || ''),
        key: String(p.key || ''),
        name: String(p.name || p.key || ''),
        avatarUrl: avatars['32x32'] || avatars['24x24'],
      };
    });
  }

  public async getPriorities(): Promise<JiraPriority[]> {
    const conn = this.getEffectiveConnection();
    if (
      this.prioritiesCache &&
      this.prioritiesCache.baseUrl === conn.baseUrl &&
      Date.now() - this.prioritiesCache.fetchedAt < 10 * 60_000
    ) {
      return this.prioritiesCache.items;
    }

    const raw = await this.requestJson<Array<Record<string, unknown>>>('/rest/api/2/priority');
    const items: JiraPriority[] = (Array.isArray(raw) ? raw : []).map((p) => ({
      id: String(p.id || ''),
      name: String(p.name || ''),
      iconUrl: typeof p.iconUrl === 'string' ? p.iconUrl : undefined,
    }));
    this.prioritiesCache = { baseUrl: conn.baseUrl, items, fetchedAt: Date.now() };
    return items;
  }

  public async getProjectMeta(projectKey: string): Promise<JiraProjectMeta> {
    const key = projectKey.trim().toUpperCase();
    const [projRaw, priorities, permissions] = await Promise.all([
      this.requestJson<Record<string, unknown>>(`/rest/api/2/project/${encodeURIComponent(key)}`),
      this.getPriorities(),
      this.getPermissions({ projectKey: key }).catch(() => ({
        BROWSE_PROJECTS: true,
        CREATE_ISSUES: false,
        EDIT_ISSUES: false,
        TRANSITION_ISSUES: false,
        ADD_COMMENTS: false,
        ASSIGN_ISSUES: false,
        DELETE_ISSUES: false,
        WORK_ON_ISSUES: false,
      })),
    ]);

    const issueTypes: JiraIssueType[] = Array.isArray(projRaw.issueTypes)
      ? projRaw.issueTypes
          .map((t) => {
            const o = t as Record<string, unknown>;
            return {
              id: String(o.id || ''),
              name: String(o.name || ''),
              subtask: Boolean(o.subtask),
              iconUrl: typeof o.iconUrl === 'string' ? o.iconUrl : undefined,
            };
          })
          .filter((t) => t.name && !t.subtask)
      : [];

    const components = Array.isArray(projRaw.components)
      ? projRaw.components.map((c) => String((c as Record<string, unknown>).name || '')).filter(Boolean)
      : [];

    const versions = Array.isArray(projRaw.versions)
      ? projRaw.versions
          .filter((v) => !(v as Record<string, unknown>).archived)
          .map((v) => String((v as Record<string, unknown>).name || ''))
          .filter(Boolean)
      : [];

    const sprints = await this.listProjectSprints(key).catch(() => []);

    return {
      projectKey: key,
      issueTypes,
      priorities,
      components,
      versions,
      sprints,
      permissions,
    };
  }

  public async listProjectSprints(projectKey: string): Promise<JiraSprint[]> {
    try {
      const boards = await this.requestJson<{ values?: Array<{ id: number; name: string; type?: string }> }>(
        `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=10`,
      );
      const scrumBoard =
        boards.values?.find((b) => b.type === 'scrum') || boards.values?.[0];
      if (!scrumBoard) return [];

      const sprintsResp = await this.requestJson<{ values?: Array<Record<string, unknown>> }>(
        `/rest/agile/1.0/board/${scrumBoard.id}/sprint?state=active,future&maxResults=20`,
      );
      return (sprintsResp.values || []).map((s) => ({
        id: Number(s.id),
        name: String(s.name || ''),
        state: String(s.state || 'unknown').toLowerCase(),
        boardId: scrumBoard.id,
        startDate: typeof s.startDate === 'string' ? s.startDate : undefined,
        endDate: typeof s.endDate === 'string' ? s.endDate : undefined,
        goal: typeof s.goal === 'string' ? s.goal : undefined,
      }));
    } catch {
      return [];
    }
  }

  public async searchUsers(query: string, projectKey?: string): Promise<JiraUser[]> {
    const conn = this.getEffectiveConnection();
    const params = new URLSearchParams();
    if (projectKey) params.set('project', projectKey);
    params.set('maxResults', '20');
    if (conn.isCloud) {
      params.set('query', query);
    } else {
      params.set('username', query);
    }

    const endpoint = projectKey
      ? `/rest/api/2/user/assignable/search?${params.toString()}`
      : `/rest/api/2/user/search?${params.toString()}`;

    const raw = await this.requestJson<Array<Record<string, unknown>>>(endpoint);
    return (Array.isArray(raw) ? raw : [])
      .map((u) => normalizeUser(u))
      .filter((u): u is JiraUser => Boolean(u));
  }

  public buildJql(opts: {
    jql?: string;
    query?: string;
    assignedToMe?: boolean;
    teamScope?: boolean;
    openOnly?: boolean;
    activeSprint?: boolean;
    sprintId?: number;
    statusName?: string;
    projectKey?: string;
  }): string {
    if (opts.jql && opts.jql.trim()) {
      return opts.jql.trim();
    }

    const clauses: string[] = [];
    if (opts.projectKey && opts.projectKey.trim()) {
      clauses.push(`project = "${escapeJqlString(opts.projectKey.trim().toUpperCase())}"`);
    } else if (this.config.defaultProject && this.config.defaultProject.trim() && !opts.assignedToMe) {
      clauses.push(`project = "${escapeJqlString(this.config.defaultProject.trim().toUpperCase())}"`);
    }

    if (opts.assignedToMe) {
      clauses.push('assignee = currentUser()');
    }

    if (opts.openOnly) {
      clauses.push('statusCategory != Done');
    }

    if (opts.sprintId && Number.isFinite(opts.sprintId)) {
      clauses.push(`sprint = ${Math.floor(opts.sprintId)}`);
    } else if (opts.activeSprint) {
      clauses.push('sprint in openSprints()');
    }

    if (opts.statusName && opts.statusName.trim()) {
      clauses.push(`status = "${escapeJqlString(opts.statusName.trim())}"`);
    }

    const q = (opts.query || '').trim();
    if (q) {
      // Exact issue key match (e.g. PROJ-123 or APP-42)
      if (/^[A-Z][A-Z0-9_]+-\d+$/i.test(q)) {
        clauses.push(`key = "${escapeJqlString(q.toUpperCase())}"`);
      } else {
        clauses.push(`(summary ~ "${escapeJqlString(q)}" OR description ~ "${escapeJqlString(q)}")`);
      }
    }

    if (clauses.length === 0) {
      if (opts.teamScope) {
        return 'ORDER BY updated DESC';
      }
      return this.config.defaultJql || 'assignee = currentUser() ORDER BY updated DESC';
    }
    return `${clauses.join(' AND ')} ORDER BY updated DESC`;
  }

  public async searchIssues(opts: {
    jql?: string;
    query?: string;
    assignedToMe?: boolean;
    teamScope?: boolean;
    openOnly?: boolean;
    activeSprint?: boolean;
    sprintId?: number;
    statusName?: string;
    projectKey?: string;
    maxResults?: number;
    startAt?: number;
  } = {}): Promise<JiraSearchResult> {
    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();
    const jql = this.buildJql(opts);
    const maxResults = Math.max(1, Math.min(100, opts.maxResults ?? this.config.maxResults ?? 50));
    const startAt = Math.max(0, opts.startAt ?? 0);

    const fieldList = [
      'summary',
      'status',
      'priority',
      'issuetype',
      'assignee',
      'reporter',
      'project',
      'timetracking',
      'labels',
      'components',
      'fixVersions',
      'created',
      'updated',
    ];
    if (customFields.sprintFieldId) fieldList.push(customFields.sprintFieldId);
    if (customFields.storyPointsFieldId) fieldList.push(customFields.storyPointsFieldId);

    const params = new URLSearchParams({
      jql,
      startAt: String(startAt),
      maxResults: String(maxResults),
      fields: fieldList.join(','),
    });

    const data = await this.requestJson<{
      total?: number;
      startAt?: number;
      maxResults?: number;
      issues?: Array<Record<string, unknown>>;
    }>(`/rest/api/2/search?${params.toString()}`);

    const issues = (data.issues || []).map((raw) =>
      this.normalizeIssueSummary(raw, conn.baseUrl, customFields),
    );

    const sprintMap = new Map<number, JiraSprint>();
    const projectMap = new Map<string, JiraProject>();
    for (const iss of issues) {
      if (iss.sprint && !sprintMap.has(iss.sprint.id)) {
        sprintMap.set(iss.sprint.id, iss.sprint);
      }
      if (iss.project.key && !projectMap.has(iss.project.key)) {
        projectMap.set(iss.project.key, iss.project);
      }
    }

    const activeSprints = Array.from(sprintMap.values()).sort((a, b) => {
      if (a.state === 'active' && b.state !== 'active') return -1;
      if (b.state === 'active' && a.state !== 'active') return 1;
      return b.id - a.id;
    });

    return {
      total: typeof data.total === 'number' ? data.total : issues.length,
      startAt: typeof data.startAt === 'number' ? data.startAt : startAt,
      maxResults: typeof data.maxResults === 'number' ? data.maxResults : maxResults,
      jql,
      issues,
      activeSprints,
      projects: Array.from(projectMap.values()),
    };
  }

  /**
   * Returns tasks assigned to the authenticated user whose status matches the user-configured
   * `badgeStatuses` (default: ["Backlog", "To Do"]), matched case-insensitively and tolerating hyphens/accents.
   */
  public async getMyInbox(): Promise<JiraInboxSnapshot> {
    const statuses =
      this.config.badgeStatuses && this.config.badgeStatuses.length > 0
        ? this.config.badgeStatuses
        : ['Backlog', 'To Do'];
    const conn = this.getEffectiveConnection();
    if (!this.config.enabled || !conn.baseUrl || !conn.token) {
      return { configured: false, count: 0, statuses, issues: [] };
    }

    const wantedTokens = new Set(statuses.map(normalizeStatusToken).filter(Boolean));
    const searchRes = await this.searchIssues({
      jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
      maxResults: 100,
    });

    const matched = searchRes.issues
      .filter((issue) => wantedTokens.has(normalizeStatusToken(issue.status?.name || '')))
      .map((issue) => ({
        key: issue.key,
        summary: issue.summary,
        status: issue.status.name,
        priority: issue.priority?.name,
      }));

    return {
      configured: true,
      count: matched.length,
      statuses,
      issues: matched,
    };
  }

  public async fetchAttachmentBinary(attachmentUrl: string): Promise<{ buffer: Buffer; contentType: string }> {
    const conn = this.getEffectiveConnection();
    if (!conn.baseUrl) throw new JiraApiError('Jira is not configured', 400);
    const normalizedBase = conn.baseUrl.replace(/\/+$/, '');
    if (!attachmentUrl.startsWith(normalizedBase)) {
      throw new JiraApiError('Attachment URL must belong to the configured Jira instance', 403);
    }
    const headers = this.buildHeaders(conn, false);
    const resp = await fetch(attachmentUrl, { headers });
    if (!resp.ok) {
      throw new JiraApiError(`Failed to fetch attachment (${resp.status})`, resp.status);
    }
    const arr = await resp.arrayBuffer();
    return {
      buffer: Buffer.from(arr),
      contentType: resp.headers.get('content-type') || 'application/octet-stream',
    };
  }

  public async uploadAttachment(
    issueKey: string,
    filename: string,
    mimeType: string,
    base64Data: string,
  ): Promise<{ id: string; filename: string; mimeType: string; size: number; content: string; thumbnail?: string; created: string }> {
    const key = issueKey.trim().toUpperCase();
    const conn = this.getEffectiveConnection();
    if (!conn.baseUrl) throw new JiraApiError('Jira is not configured', 400);
    const normalizedBase = conn.baseUrl.replace(/\/+$/, '');
    const buf = Buffer.from(base64Data, 'base64');
    const boundary = `----EddyJiraBoundary${Date.now().toString(16)}`;
    const safeName = filename.replace(/["\r\n]/g, '_');
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${mimeType || 'application/octet-stream'}\r\n\r\n`,
      'utf8',
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const payload = Buffer.concat([head, buf, tail]);
    const authHeaders = this.buildHeaders(conn, false);
    const resp = await fetch(`${normalizedBase}/rest/api/2/issue/${encodeURIComponent(key)}/attachments`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'X-Atlassian-Token': 'no-check',
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: payload,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new JiraApiError(`Attachment upload failed (${resp.status}): ${errText.slice(0, 200)}`, resp.status);
    }
    const list = (await resp.json()) as Array<Record<string, unknown>>;
    const first = Array.isArray(list) ? list[0] : (list as unknown as Record<string, unknown>);
    return {
      id: String(first?.id || ''),
      filename: String(first?.filename || safeName),
      mimeType: String(first?.mimeType || mimeType),
      size: Number(first?.size || buf.length),
      content: String(first?.content || ''),
      thumbnail: typeof first?.thumbnail === 'string' ? first.thumbnail : undefined,
      created: String(first?.created || new Date().toISOString()),
    };
  }

  public async getIssue(issueKey: string): Promise<JiraIssueDetail> {
    const key = issueKey.trim().toUpperCase();
    if (!key) throw new JiraApiError('Issue key is required', 400);

    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();

    const [raw, permissions, git] = await Promise.all([
      this.requestJson<Record<string, unknown>>(
        `/rest/api/2/issue/${encodeURIComponent(key)}?expand=transitions,renderedFields`,
      ),
      this.getPermissions({ issueKey: key }).catch(() => ({
        BROWSE_PROJECTS: true,
        CREATE_ISSUES: false,
        EDIT_ISSUES: false,
        TRANSITION_ISSUES: false,
        ADD_COMMENTS: false,
        ASSIGN_ISSUES: false,
        DELETE_ISSUES: false,
        WORK_ON_ISSUES: false,
      })),
      this.getGitLinkForIssue(key),
    ]);

    const summary = this.normalizeIssueSummary(raw, conn.baseUrl, customFields);
    const f = (raw.fields && typeof raw.fields === 'object' ? raw.fields : {}) as Record<string, unknown>;
    const rendered = (raw.renderedFields && typeof raw.renderedFields === 'object' ? raw.renderedFields : {}) as Record<string, unknown>;

    const commentObj = (f.comment && typeof f.comment === 'object' ? f.comment : {}) as { comments?: Array<Record<string, unknown>> };
    const renderedCommentObj = (rendered.comment && typeof rendered.comment === 'object' ? rendered.comment : {}) as { comments?: Array<Record<string, unknown>> };
    const renderedById = new Map<string, string>();
    for (const rc of renderedCommentObj.comments || []) {
      if (rc.id && typeof rc.body === 'string') {
        renderedById.set(String(rc.id), rc.body);
      }
    }

    const comments: JiraComment[] = (commentObj.comments || []).map((c) => ({
      id: String(c.id || ''),
      author: normalizeUser(c.author) || { id: '', name: 'unknown', displayName: 'Unknown' },
      body: adfOrStringToText(c.body),
      renderedBody: renderedById.get(String(c.id || '')),
      created: String(c.created || ''),
      updated: String(c.updated || c.created || ''),
    }));

    const worklogObj = (f.worklog && typeof f.worklog === 'object' ? f.worklog : {}) as {
      worklogs?: Array<Record<string, unknown>>;
    };
    const worklogs: JiraWorklog[] = (worklogObj.worklogs || []).map((w) => ({
      id: String(w.id || ''),
      author: normalizeUser(w.author) || { id: '', name: 'unknown', displayName: 'Unknown' },
      comment: w.comment ? adfOrStringToText(w.comment) : undefined,
      started: String(w.started || w.created || ''),
      timeSpent: String(w.timeSpent || ''),
      timeSpentSeconds: typeof w.timeSpentSeconds === 'number' ? w.timeSpentSeconds : 0,
      created: typeof w.created === 'string' ? w.created : undefined,
      updated: typeof w.updated === 'string' ? w.updated : undefined,
    }));

    const transitions: JiraTransition[] = Array.isArray(raw.transitions)
      ? raw.transitions.map((t) => {
          const o = t as Record<string, unknown>;
          return {
            id: String(o.id || ''),
            name: String(o.name || ''),
            to: normalizeStatus(o.to),
          };
        })
      : [];

    const parentRaw = (f.parent && typeof f.parent === 'object' ? f.parent : null) as Record<string, unknown> | null;
    const parentFields = (parentRaw?.fields && typeof parentRaw.fields === 'object' ? parentRaw.fields : {}) as Record<string, unknown>;
    const parent = parentRaw?.key
      ? {
          key: String(parentRaw.key),
          summary: String(parentFields.summary || ''),
          status: (parentFields.status as Record<string, unknown> | undefined)?.name
            ? String((parentFields.status as Record<string, unknown>).name)
            : undefined,
        }
      : null;

    const subtasks = Array.isArray(f.subtasks)
      ? f.subtasks.map((st) => {
          const sObj = st as Record<string, unknown>;
          const sf = (sObj.fields && typeof sObj.fields === 'object' ? sObj.fields : {}) as Record<string, unknown>;
          return {
            key: String(sObj.key || ''),
            summary: String(sf.summary || ''),
            status: (sf.status as Record<string, unknown> | undefined)?.name
              ? String((sf.status as Record<string, unknown>).name)
              : undefined,
          };
        })
      : [];

    const attachments = Array.isArray(f.attachment)
      ? f.attachment.map((att) => {
          const a = att as Record<string, unknown>;
          return {
            id: String(a.id || ''),
            filename: String(a.filename || ''),
            mimeType: String(a.mimeType || 'application/octet-stream'),
            size: Number(a.size || 0),
            content: String(a.content || ''),
            thumbnail: typeof a.thumbnail === 'string' ? a.thumbnail : undefined,
            created: String(a.created || ''),
            author: a.author ? normalizeUser(a.author) || undefined : undefined,
          };
        })
      : [];

    git.suggestedBranchName = `${this.config.branchPrefix || 'feature/'}${key}-${slugifyBranchSuffix(summary.summary) || 'task'}`;

    return {
      ...summary,
      description: adfOrStringToText(f.description),
      renderedDescription: typeof rendered.description === 'string' ? rendered.description : undefined,
      comments,
      attachments,
      worklogs,
      transitions,
      permissions,
      git,
      parent,
      subtasks,
    };
  }

  public async getTransitions(issueKey: string): Promise<JiraTransition[]> {
    const key = issueKey.trim().toUpperCase();
    const raw = await this.requestJson<{ transitions?: Array<Record<string, unknown>> }>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/transitions`,
    );
    return (raw.transitions || []).map((t) => ({
      id: String(t.id || ''),
      name: String(t.name || ''),
      to: normalizeStatus(t.to),
    }));
  }

  public async getProjectStatuses(projectKey?: string): Promise<JiraStatus[]> {
    const seen = new Map<string, JiraStatus>();
    const addStatus = (raw: unknown) => {
      const st = normalizeStatus(raw);
      if (!st.name) return;
      const key = st.name.toLowerCase();
      if (!seen.has(key)) {
        seen.set(key, st);
      }
    };

    const cleanProject = projectKey?.trim().toUpperCase();
    if (cleanProject) {
      try {
        const rawTypes = await this.requestJson<Array<{ statuses?: unknown[] }>>(
          `/rest/api/2/project/${encodeURIComponent(cleanProject)}/statuses`,
        );
        if (Array.isArray(rawTypes)) {
          for (const it of rawTypes) {
            if (Array.isArray(it?.statuses)) {
              for (const s of it.statuses) addStatus(s);
            }
          }
        }
      } catch {
        // Fallback to instance-wide statuses if project endpoint is restricted
      }
    }

    if (seen.size === 0) {
      const rawAll = await this.requestJson<unknown[]>('/rest/api/2/status');
      if (Array.isArray(rawAll)) {
        for (const s of rawAll) addStatus(s);
      }
    }

    const categoryRank: Record<JiraStatus['categoryKey'], number> = {
      new: 0,
      indeterminate: 1,
      done: 2,
      undefined: 3,
    };
    return Array.from(seen.values()).sort(
      (a, b) => (categoryRank[a.categoryKey] ?? 3) - (categoryRank[b.categoryKey] ?? 3),
    );
  }

  public async listBoards(opts: { projectKey?: string; name?: string } = {}): Promise<JiraBoard[]> {
    const params = new URLSearchParams({ maxResults: '100' });
    if (opts.projectKey?.trim()) params.set('projectKeyOrId', opts.projectKey.trim().toUpperCase());
    if (opts.name?.trim()) params.set('name', opts.name.trim());
    const raw = await this.requestJson<{ values?: Array<Record<string, unknown>> }>(
      `/rest/agile/1.0/board?${params.toString()}`,
    );
    return (raw.values || []).map((b) => {
      const loc = (b.location && typeof b.location === 'object' ? b.location : {}) as Record<string, unknown>;
      return {
        id: Number(b.id),
        name: String(b.name || `Board #${b.id}`),
        type: String(b.type || 'kanban'),
        projectKey: typeof loc.projectKey === 'string' ? loc.projectKey : undefined,
      };
    });
  }

  public async getBoardConfiguration(boardId: number): Promise<JiraBoardConfiguration> {
    const raw = await this.requestJson<Record<string, unknown>>(
      `/rest/agile/1.0/board/${encodeURIComponent(String(boardId))}/configuration`,
    );
    const colCfg = (raw.columnConfig && typeof raw.columnConfig === 'object'
      ? raw.columnConfig
      : {}) as Record<string, unknown>;
    const rawCols = Array.isArray(colCfg.columns) ? (colCfg.columns as Array<Record<string, unknown>>) : [];
    const columns: JiraBoardColumn[] = rawCols.map((c) => {
      const rawStatuses = Array.isArray(c.statuses) ? (c.statuses as Array<Record<string, unknown>>) : [];
      return {
        name: String(c.name || ''),
        statusIds: rawStatuses.map((s) => String(s.id || '')).filter(Boolean),
      };
    });
    return {
      id: Number(raw.id || boardId),
      name: String(raw.name || `Board #${boardId}`),
      type: String(raw.type || 'kanban'),
      columns,
    };
  }

  public async getBoardSprints(boardId: number): Promise<JiraSprint[]> {
    try {
      const raw = await this.requestJson<{ values?: Array<Record<string, unknown>> }>(
        `/rest/agile/1.0/board/${encodeURIComponent(String(boardId))}/sprint?state=active,future&maxResults=50`,
      );
      return (raw.values || []).map((s) => ({
        id: Number(s.id),
        name: String(s.name || `Sprint ${s.id}`),
        state: String(s.state || 'active'),
        boardId,
        startDate: typeof s.startDate === 'string' ? s.startDate : undefined,
        endDate: typeof s.endDate === 'string' ? s.endDate : undefined,
        goal: typeof s.goal === 'string' ? s.goal : undefined,
      }));
    } catch {
      return [];
    }
  }

  public async getBoardIssues(
    boardId: number,
    opts: {
      assignedToMe?: boolean;
      activeSprint?: boolean;
      sprintId?: number;
      statusName?: string;
      query?: string;
      maxResults?: number;
    } = {},
  ): Promise<JiraSearchResult> {
    const customFields = await this.getCustomFieldIds();
    const maxResults = Math.max(1, Math.min(100, opts.maxResults ?? this.config.maxResults ?? 80));
    const clauses: string[] = [];
    if (opts.assignedToMe) clauses.push('assignee = currentUser()');
    if (opts.sprintId && Number.isFinite(opts.sprintId)) {
      clauses.push(`sprint = ${Math.floor(opts.sprintId)}`);
    } else if (opts.activeSprint) {
      clauses.push('sprint in openSprints()');
    }
    if (opts.statusName?.trim()) {
      clauses.push(`status = "${escapeJqlString(opts.statusName.trim())}"`);
    }
    const q = (opts.query || '').trim();
    if (q) {
      if (/^[A-Z][A-Z0-9_]+-\d+$/i.test(q)) {
        clauses.push(`key = "${escapeJqlString(q.toUpperCase())}"`);
      } else {
        clauses.push(`(summary ~ "${escapeJqlString(q)}" OR description ~ "${escapeJqlString(q)}")`);
      }
    }

    const fieldList = [
      'summary',
      'status',
      'priority',
      'issuetype',
      'assignee',
      'reporter',
      'project',
      'timetracking',
      'labels',
      'components',
      'fixVersions',
      'created',
      'updated',
    ];
    if (customFields.sprintField) fieldList.push(customFields.sprintField);
    if (customFields.storyPointsField) fieldList.push(customFields.storyPointsField);

    const params = new URLSearchParams({
      maxResults: String(maxResults),
      fields: fieldList.join(','),
    });
    if (clauses.length > 0) {
      params.set('jql', clauses.join(' AND '));
    }

    const raw = await this.requestJson<{
      total?: number;
      startAt?: number;
      maxResults?: number;
      issues?: Array<Record<string, unknown>>;
    }>(`/rest/agile/1.0/board/${encodeURIComponent(String(boardId))}/issue?${params.toString()}`);

    const issues = (raw.issues || []).map((it) => this.normalizeIssueSummary(it, customFields));
    const sprintMap = new Map<number, JiraSprint>();
    for (const issue of issues) {
      if (issue.sprint) sprintMap.set(issue.sprint.id, issue.sprint);
    }

    return {
      total: typeof raw.total === 'number' ? raw.total : issues.length,
      startAt: typeof raw.startAt === 'number' ? raw.startAt : 0,
      maxResults: typeof raw.maxResults === 'number' ? raw.maxResults : maxResults,
      jql: clauses.join(' AND '),
      issues,
      activeSprints: Array.from(sprintMap.values()),
    };
  }

  public async createIssue(input: JiraCreateIssueInput): Promise<{ id: string; key: string; browseUrl: string }> {
    this.assertWriteEnabled();
    const projectKey = input.projectKey.trim().toUpperCase();
    if (!projectKey) throw new JiraApiError('Project key is required', 400);
    if (!input.summary || !input.summary.trim()) throw new JiraApiError('Summary is required', 400);

    await this.assertPermission('CREATE_ISSUES', { projectKey });

    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();
    const fields: Record<string, unknown> = {
      project: { key: projectKey },
      summary: input.summary.trim(),
      issuetype: { name: (input.issueType || 'Task').trim() },
    };

    if (input.description !== undefined && input.description !== '') {
      fields.description = input.description;
    }
    if (input.priority && input.priority.trim()) {
      fields.priority = { name: input.priority.trim() };
    }
    if (input.assignee && input.assignee.trim()) {
      fields.assignee = conn.isCloud
        ? { accountId: input.assignee.trim() }
        : { name: input.assignee.trim() };
    }
    if (Array.isArray(input.labels) && input.labels.length > 0) {
      fields.labels = input.labels.map((l) => l.trim()).filter(Boolean);
    }
    if (Array.isArray(input.components) && input.components.length > 0) {
      fields.components = input.components.map((c) => ({ name: c.trim() })).filter((c) => c.name);
    }
    if (Array.isArray(input.fixVersions) && input.fixVersions.length > 0) {
      fields.fixVersions = input.fixVersions.map((v) => ({ name: v.trim() })).filter((v) => v.name);
    }
    if (typeof input.storyPoints === 'number' && customFields.storyPointsFieldId) {
      fields[customFields.storyPointsFieldId] = input.storyPoints;
    }
    if (input.originalEstimate && input.originalEstimate.trim()) {
      fields.timetracking = { originalEstimate: input.originalEstimate.trim() };
    }
    if (typeof input.sprintId === 'number' && customFields.sprintFieldId) {
      fields[customFields.sprintFieldId] = input.sprintId;
    }

    const res = await this.requestJson<{ id: string; key: string }>('/rest/api/2/issue', {
      method: 'POST',
      body: { fields },
    });

    return {
      id: res.id,
      key: res.key,
      browseUrl: `${conn.baseUrl}/browse/${encodeURIComponent(res.key)}`,
    };
  }

  public async updateIssue(issueKey: string, input: JiraUpdateIssueInput): Promise<JiraIssueDetail> {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    if (!key) throw new JiraApiError('Issue key is required', 400);

    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();
    const fields: Record<string, unknown> = {};

    if (input.summary !== undefined) fields.summary = input.summary.trim();
    if (input.description !== undefined) fields.description = input.description;
    if (input.priority !== undefined && input.priority.trim()) {
      fields.priority = { name: input.priority.trim() };
    }
    if (input.labels !== undefined) {
      fields.labels = input.labels.map((l) => l.trim()).filter(Boolean);
    }
    if (input.components !== undefined) {
      fields.components = input.components.map((c) => ({ name: c.trim() })).filter((c) => c.name);
    }
    if (input.fixVersions !== undefined) {
      fields.fixVersions = input.fixVersions.map((v) => ({ name: v.trim() })).filter((v) => v.name);
    }
    if (input.storyPoints !== undefined && customFields.storyPointsFieldId) {
      fields[customFields.storyPointsFieldId] = input.storyPoints;
    }
    if (input.originalEstimate !== undefined || input.remainingEstimate !== undefined) {
      const tt: Record<string, string> = {};
      if (input.originalEstimate !== undefined) tt.originalEstimate = input.originalEstimate.trim();
      if (input.remainingEstimate !== undefined) tt.remainingEstimate = input.remainingEstimate.trim();
      fields.timetracking = tt;
    }
    if (input.sprintId !== undefined && customFields.sprintFieldId) {
      fields[customFields.sprintFieldId] = input.sprintId;
    }

    const hasFieldUpdates = Object.keys(fields).length > 0;
    const hasAssigneeUpdate = input.assignee !== undefined;
    const hasTransition = Boolean(input.transitionId && input.transitionId.trim());

    if (hasFieldUpdates) {
      await this.assertPermission('EDIT_ISSUES', { issueKey: key });
      await this.requestJson(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: { fields },
      });
    }

    if (hasAssigneeUpdate) {
      await this.assignIssue(key, input.assignee ?? null);
    }

    if (hasTransition && input.transitionId) {
      await this.transitionIssue(key, input.transitionId);
    }

    return this.getIssue(key);
  }

  public async transitionIssue(issueKey: string, transitionIdOrName: string): Promise<JiraTransition> {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    await this.assertPermission('TRANSITION_ISSUES', { issueKey: key });

    const transitions = await this.getTransitions(key);
    const needle = transitionIdOrName.trim().toLowerCase();
    const match =
      transitions.find((t) => t.id === transitionIdOrName.trim()) ||
      transitions.find((t) => t.name.toLowerCase() === needle) ||
      transitions.find((t) => t.to.name.toLowerCase() === needle);

    if (!match) {
      const available = transitions.map((t) => `"${t.name}" (id:${t.id})`).join(', ');
      throw new JiraApiError(
        `Transition "${transitionIdOrName}" is not available for ${key}. Available: ${available || 'none'}`,
        400,
        'JIRA_INVALID_TRANSITION',
      );
    }

    await this.requestJson(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, {
      method: 'POST',
      body: { transition: { id: match.id } },
    });

    return match;
  }

  public async addComment(issueKey: string, body: string): Promise<JiraComment> {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const trimmed = body.trim();
    if (!trimmed) throw new JiraApiError('Comment text cannot be empty', 400);

    await this.assertPermission('ADD_COMMENTS', { issueKey: key });

    const raw = await this.requestJson<Record<string, unknown>>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment`,
      {
        method: 'POST',
        body: { body: trimmed },
      },
    );

    return {
      id: String(raw.id || ''),
      author: normalizeUser(raw.author) || { id: '', name: 'me', displayName: 'Me' },
      body: adfOrStringToText(raw.body || trimmed),
      created: String(raw.created || new Date().toISOString()),
      updated: String(raw.updated || raw.created || new Date().toISOString()),
    };
  }

  public async updateComment(issueKey: string, commentId: string, body: string): Promise<JiraComment> {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const cid = commentId.trim();
    const trimmed = body.trim();
    if (!cid) throw new JiraApiError('Comment ID is required', 400);
    if (!trimmed) throw new JiraApiError('Comment text cannot be empty', 400);

    const raw = await this.requestJson<Record<string, unknown>>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(cid)}`,
      {
        method: 'PUT',
        body: { body: trimmed },
      },
    );

    return {
      id: String(raw.id || cid),
      author: normalizeUser(raw.author) || { id: '', name: 'me', displayName: 'Me' },
      body: adfOrStringToText(raw.body || trimmed),
      created: String(raw.created || new Date().toISOString()),
      updated: String(raw.updated || new Date().toISOString()),
    };
  }

  public async deleteComment(issueKey: string, commentId: string): Promise<void> {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const cid = commentId.trim();
    if (!cid) throw new JiraApiError('Comment ID is required', 400);

    await this.requestJson<unknown>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(cid)}`,
      {
        method: 'DELETE',
      },
    );
  }

  public async addWorklog(issueKey: string, input: JiraAddWorklogInput): Promise<JiraWorklog> {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const timeSpent = (input.timeSpent || '').trim();
    if (!timeSpent) throw new JiraApiError('Time spent is required (e.g. "2h", "1h 30m", "1d").', 400);

    await this.assertPermission('WORK_ON_ISSUES', { issueKey: key });

    const params = new URLSearchParams();
    if (input.adjustEstimate === 'leave' || input.adjustEstimate === 'auto' || input.adjustEstimate === 'new') {
      params.set('adjustEstimate', input.adjustEstimate);
      if (input.adjustEstimate === 'new' && input.newEstimate?.trim()) {
        params.set('newEstimate', input.newEstimate.trim());
      }
    }

    const body: Record<string, unknown> = { timeSpent };
    if (input.comment && input.comment.trim()) {
      body.comment = input.comment.trim();
    }
    if (input.started && input.started.trim()) {
      const d = new Date(input.started.trim());
      if (!Number.isNaN(d.getTime())) {
        // Jira Server requires +0000 offset format rather than trailing Z
        body.started = d.toISOString().replace(/Z$/, '+0000');
      }
    }

    const qs = params.toString();
    const raw = await this.requestJson<Record<string, unknown>>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/worklog${qs ? `?${qs}` : ''}`,
      {
        method: 'POST',
        body,
      },
    );

    return {
      id: String(raw.id || ''),
      author: normalizeUser(raw.author) || { id: '', name: 'me', displayName: 'Me' },
      comment: raw.comment ? adfOrStringToText(raw.comment) : input.comment?.trim(),
      started: String(raw.started || new Date().toISOString()),
      timeSpent: String(raw.timeSpent || timeSpent),
      timeSpentSeconds: typeof raw.timeSpentSeconds === 'number' ? raw.timeSpentSeconds : 0,
      created: typeof raw.created === 'string' ? raw.created : undefined,
      updated: typeof raw.updated === 'string' ? raw.updated : undefined,
    };
  }

  public async assignIssue(issueKey: string, assignee: string | null): Promise<void> {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    await this.assertPermission('ASSIGN_ISSUES', { issueKey: key });

    const conn = this.getEffectiveConnection();
    let target = assignee ? assignee.trim() : null;
    if (target && target.toLowerCase() === 'me') {
      const me = await this.getMe();
      target = conn.isCloud ? me.id : me.name;
    } else if (target && (target.toLowerCase() === 'unassigned' || target.toLowerCase() === 'none')) {
      target = null;
    }

    const body = conn.isCloud
      ? { accountId: target }
      : { name: target === null ? null : target };

    await this.requestJson(`/rest/api/2/issue/${encodeURIComponent(key)}/assignee`, {
      method: 'PUT',
      body,
    });
  }

  private execGit(args: string[]): Promise<{ code: number; stdout: string }> {
    return new Promise((resolve) => {
      const safeDir = this.workspaceRoot.replace(/\\/g, '/');
      execFile(
        'git',
        ['-c', `safe.directory=${safeDir}`, '-c', 'safe.directory=*', ...args],
        {
          cwd: this.workspaceRoot,
          timeout: 12_000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        },
        (err, stdout) => {
          resolve({ code: err ? 1 : 0, stdout: stdout || '' });
        },
      );
    });
  }

  private hasGitDir(): boolean {
    let cur = this.workspaceRoot;
    while (true) {
      if (fs.existsSync(path.join(cur, '.git'))) return true;
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
  }

  public async getGitLinkForIssue(issueKey: string): Promise<JiraGitLinkInfo> {
    const key = issueKey.trim().toUpperCase();
    const fallback: JiraGitLinkInfo = {
      isRepo: false,
      currentBranch: '',
      matchedBranches: [],
      commits: [],
      suggestedBranchName: `${this.config.branchPrefix || 'feature/'}${key}`,
    };

    if (!this.hasGitDir()) return fallback;

    try {
      const [branchData, logRes] = await Promise.all([
        this.gitService.getBranches().catch(() => ({ branches: [], remotes: [] })),
        this.execGit([
          'log',
          '--branches',
          '--remotes',
          '-i',
          `--grep=${key}`,
          '-n',
          '8',
          '--format=%h%x1f%H%x1f%s%x1f%an%x1f%ar',
        ]),
      ]);

      const currentBranch = branchData.branches.find((b) => b.current)?.name || '';
      const keyLower = key.toLowerCase();
      const matchedBranches = branchData.branches
        .filter((b) => !b.isRemote && b.name.toLowerCase().includes(keyLower))
        .map((b) => b.name);

      const currentMatches = currentBranch.toLowerCase().includes(keyLower);
      const connectedBranch = currentMatches
        ? currentBranch
        : matchedBranches[0];

      const commits: JiraGitCommitRef[] = logRes.code === 0
        ? logRes.stdout
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => {
              const [shortHash, hash, subject, authorName, date] = line.split('\x1f');
              return { shortHash, hash, subject, authorName, date };
            })
            .filter((c) => c.shortHash && !/^(?:WIP on |On )[^:]+:\s/i.test(c.subject || ''))
        : [];

      return {
        isRepo: true,
        currentBranch,
        matchedBranches,
        connectedBranch,
        commits,
        suggestedBranchName: `${this.config.branchPrefix || 'feature/'}${key}`,
      };
    } catch {
      return fallback;
    }
  }

  public async linkBranch(
    issueKey: string,
    opts: { branchName?: string; createNew?: boolean; startPoint?: string } = {},
  ) {
    const key = issueKey.trim().toUpperCase();
    let branchName = (opts.branchName || '').trim();
    if (!branchName) {
      const info = await this.getGitLinkForIssue(key);
      if (info.matchedBranches.length > 0 && opts.createNew !== true) {
        branchName = info.matchedBranches[0];
      } else {
        try {
          const issue = await this.getIssue(key);
          branchName = issue.git.suggestedBranchName;
        } catch {
          branchName = `${this.config.branchPrefix || 'feature/'}${key}`;
        }
      }
    }

    const branches = await this.gitService.getBranches();
    const existsLocally = branches.branches.some((b) => !b.isRemote && b.name === branchName);
    const shouldCreate = opts.createNew ?? !existsLocally;
    const result = await this.gitService.checkoutBranch(branchName, shouldCreate, opts.startPoint);
    return {
      ...result,
      branchName,
      created: shouldCreate,
    };
  }
}
