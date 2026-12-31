// plugins/eddy-plugin-jira/src/server/jiraCli.ts
import path3 from "node:path";

// plugins/eddy-plugin-jira/src/server/runtimeBridge.ts
var activeCtx = null;
function setServerBridgeContext(ctx) {
  activeCtx = ctx;
}
function getServerBridgeContext() {
  if (!activeCtx) throw new Error("Jira plugin server context is not initialized.");
  return activeCtx;
}
function getSecret(ns, key) {
  const ctx = getServerBridgeContext();
  return ctx.secrets.getScoped(ns, key) ?? ctx.secrets.get(key);
}
function setSecret(ns, key, value) {
  const ctx = getServerBridgeContext();
  ctx.secrets.setScoped(ns, key, value);
}
function deleteSecret(ns, key) {
  const ctx = getServerBridgeContext();
  ctx.secrets.clearScoped(ns, key);
  ctx.secrets.clear(key);
}
function getVaultInfo() {
  return getServerBridgeContext().secrets.getVaultInfo();
}
function openInBrowser(url) {
  getServerBridgeContext().host.openInBrowser(url);
}
function loadEddyConfig() {
  return getServerBridgeContext().host.getEddyConfig();
}
function saveEddyConfig(scope, patch) {
  return getServerBridgeContext().host.saveEddyConfig(scope, patch);
}
function getHostGit() {
  return getServerBridgeContext().host.git;
}

// plugins/eddy-plugin-jira/src/server/jiraService.ts
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
var DEFAULT_JIRA_CONFIG = {
  enabled: true,
  baseUrl: "",
  instanceType: "auto",
  authType: "pat",
  email: "",
  tokenEnv: "JIRA_TOKEN",
  defaultProject: "",
  defaultJql: "assignee = currentUser() ORDER BY updated DESC",
  maxResults: 50,
  branchPrefix: "feature/",
  allowWriteActions: true,
  badgeStatuses: ["Backlog", "To Do"],
  inProgressStatuses: ["In Progress"],
  pollEnabled: true,
  pollIntervalMinutes: 5,
  notifyNewTasks: true,
  workflow: {
    runnerMode: "ai-chat",
    aiProfileId: "",
    cliCommand: "",
    showInsightsButton: true,
    showDevelopButton: true,
    autoDiscoverMdFiles: true,
    projectMdFiles: [],
    baseBranch: "develop",
    branchPattern: "feature/{ID-TASK}-{slug-curto}",
    commitPattern: "Conventional Commits -> feat({ID-TASK}): descri\xE7\xE3o imperativa em min\xFAsculo",
    testCommand: "",
    prTemplate: "Resumo t\xE9cnico, motiva\xE7\xE3o, como testar e checklist de impacto",
    defaultReviewers: "",
    customInsightsPrompt: "",
    customDevelopPrompt: ""
  }
};
function normalizeJiraConfig(partial) {
  const rawStatuses = Array.isArray(partial?.badgeStatuses) ? partial.badgeStatuses.map((s) => String(s).trim()).filter(Boolean) : void 0;
  const rawInProgressStatuses = Array.isArray(partial?.inProgressStatuses) ? partial.inProgressStatuses.map((s) => String(s).trim()).filter(Boolean) : void 0;
  return {
    ...DEFAULT_JIRA_CONFIG,
    ...partial || {},
    badgeStatuses: rawStatuses && rawStatuses.length > 0 ? rawStatuses : [...DEFAULT_JIRA_CONFIG.badgeStatuses || ["Backlog", "To Do"]],
    inProgressStatuses: rawInProgressStatuses && rawInProgressStatuses.length > 0 ? rawInProgressStatuses : [...DEFAULT_JIRA_CONFIG.inProgressStatuses || ["In Progress"]],
    pollEnabled: partial?.pollEnabled !== false,
    pollIntervalMinutes: Math.max(1, Math.min(60, Number(partial?.pollIntervalMinutes) || DEFAULT_JIRA_CONFIG.pollIntervalMinutes || 5)),
    notifyNewTasks: partial?.notifyNewTasks !== false,
    workflow: {
      ...DEFAULT_JIRA_CONFIG.workflow,
      ...partial?.workflow || {}
    }
  };
}
function normalizeStatusToken(raw) {
  return String(raw || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s\-_]+/g, "");
}
var JIRA_SECRET_NS = "jira";
var JIRA_SECRET_KEY = "token";
var JiraApiError = class extends Error {
  statusCode;
  code;
  constructor(message, statusCode = 400, code = "JIRA_ERROR") {
    super(message);
    this.name = "JiraApiError";
    this.statusCode = statusCode;
    this.code = code;
  }
};
var JiraPermissionError = class extends JiraApiError {
  permission;
  constructor(permission, message) {
    super(
      message || `Permission denied: your Jira account does not have "${permission}" permission for this action.`,
      403,
      "JIRA_PERMISSION_DENIED"
    );
    this.name = "JiraPermissionError";
    this.permission = permission;
  }
};
function normalizeBaseUrl(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProto.replace(/\/+$/, "");
}
function setJiraTokenSecret(token) {
  setSecret(JIRA_SECRET_NS, JIRA_SECRET_KEY, token);
}
function clearJiraTokenSecret() {
  deleteSecret(JIRA_SECRET_NS, JIRA_SECRET_KEY);
}
function resolveJiraToken(config, overrideToken) {
  if (overrideToken && overrideToken.trim()) {
    return { token: overrideToken.trim(), source: "vault" };
  }
  const stored = getSecret(JIRA_SECRET_NS, JIRA_SECRET_KEY);
  if (stored && stored.trim()) {
    return { token: stored.trim(), source: "vault" };
  }
  const envName = (config.tokenEnv || "JIRA_TOKEN").trim().replace(/^\$/, "");
  const envVal = (envName ? process.env[envName] : void 0) || process.env.EDDY_JIRA_TOKEN || process.env.JIRA_PAT;
  if (envVal && envVal.trim()) {
    return { token: envVal.trim(), source: "env" };
  }
  return { token: "", source: "none" };
}
function isCloudInstance(baseUrl, instanceType) {
  if (instanceType === "cloud") return true;
  if (instanceType === "server") return false;
  try {
    const u = new URL(baseUrl);
    return u.hostname.toLowerCase().endsWith(".atlassian.net");
  } catch {
    return false;
  }
}
function adfOrStringToText(value) {
  if (value === null || value === void 0) return "";
  if (typeof value === "string") return value;
  if (typeof value !== "object") return String(value);
  const node = value;
  if (typeof node.text === "string") return node.text;
  if (Array.isArray(node.content)) {
    const parts = node.content.map((child) => adfOrStringToText(child));
    if (node.type === "paragraph" || node.type === "heading" || node.type === "listItem") {
      return parts.join("") + "\n";
    }
    if (node.type === "bulletList" || node.type === "orderedList") {
      return parts.join("");
    }
    if (node.type === "codeBlock") {
      const lang = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      return `\`\`\`${lang}
${parts.join("")}
\`\`\`
`;
    }
    return parts.join("\n");
  }
  return "";
}
function parseGreenHopperSprintString(raw) {
  const bracketStart = raw.indexOf("[");
  const bracketEnd = raw.lastIndexOf("]");
  if (bracketStart < 0 || bracketEnd <= bracketStart) return null;
  const inner = raw.slice(bracketStart + 1, bracketEnd);
  const map = {};
  const regex = /(?:^|,)([a-zA-Z0-9_]+)=([^,]*(?:,(?![a-zA-Z0-9_]+=)[^,]*)*)/g;
  let m;
  while ((m = regex.exec(inner)) !== null) {
    map[m[1]] = m[2];
  }
  const id = Number(map.id);
  const name = map.name;
  if (!name || Number.isNaN(id)) return null;
  return {
    id,
    name,
    state: (map.state || "unknown").toLowerCase(),
    boardId: map.rapidViewId ? Number(map.rapidViewId) : void 0,
    startDate: map.startDate && map.startDate !== "<null>" ? map.startDate : void 0,
    endDate: map.endDate && map.endDate !== "<null>" ? map.endDate : void 0,
    goal: map.goal && map.goal !== "<null>" ? map.goal : void 0
  };
}
function parseSprintField(raw) {
  if (!raw) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  const parsed = [];
  for (const item of list) {
    if (typeof item === "string") {
      const sp = parseGreenHopperSprintString(item);
      if (sp) parsed.push(sp);
    } else if (item && typeof item === "object") {
      const o = item;
      const id = Number(o.id);
      const name = typeof o.name === "string" ? o.name : "";
      if (name && !Number.isNaN(id)) {
        parsed.push({
          id,
          name,
          state: typeof o.state === "string" ? o.state.toLowerCase() : "unknown",
          boardId: typeof o.originBoardId === "number" ? o.originBoardId : void 0,
          startDate: typeof o.startDate === "string" ? o.startDate : void 0,
          endDate: typeof o.endDate === "string" ? o.endDate : void 0,
          goal: typeof o.goal === "string" ? o.goal : void 0
        });
      }
    }
  }
  if (parsed.length === 0) return null;
  return parsed.find((s) => s.state === "active") || parsed.find((s) => s.state === "future") || parsed[parsed.length - 1];
}
function normalizeUser(raw) {
  if (!raw || typeof raw !== "object") return null;
  const u = raw;
  const avatars = u.avatarUrls && typeof u.avatarUrls === "object" ? u.avatarUrls : {};
  const name = String(u.name || u.accountId || u.key || u.emailAddress || "");
  const displayName = String(u.displayName || name || "Unknown");
  return {
    id: String(u.accountId || u.key || u.name || ""),
    name,
    displayName,
    emailAddress: typeof u.emailAddress === "string" ? u.emailAddress : void 0,
    avatarUrl: avatars["48x48"] || avatars["32x32"] || avatars["24x24"],
    active: typeof u.active === "boolean" ? u.active : true
  };
}
function normalizeStatus(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const cat = s.statusCategory && typeof s.statusCategory === "object" ? s.statusCategory : {};
  const catKey = String(cat.key || "undefined");
  const normalizedCatKey = catKey === "new" || catKey === "indeterminate" || catKey === "done" ? catKey : "undefined";
  return {
    id: String(s.id || ""),
    name: String(s.name || "Unknown"),
    categoryKey: normalizedCatKey,
    categoryName: String(cat.name || ""),
    colorName: typeof cat.colorName === "string" ? cat.colorName : void 0
  };
}
function slugifyBranchSuffix(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 42);
}
function escapeJqlString(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
var DEFAULT_PERMISSION_KEYS = [
  "BROWSE_PROJECTS",
  "CREATE_ISSUES",
  "EDIT_ISSUES",
  "TRANSITION_ISSUES",
  "ADD_COMMENTS",
  "ASSIGN_ISSUES",
  "DELETE_ISSUES",
  "WORK_ON_ISSUES"
];
var JiraService = class {
  workspaceRoot;
  config;
  gitService;
  customFieldCache = null;
  prioritiesCache = null;
  constructor(workspaceRoot, config, gitService) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.config = normalizeJiraConfig(config?.jira);
    this.gitService = gitService || getHostGit();
  }
  updateConfig(config) {
    const prevUrl = this.config?.baseUrl;
    this.config = normalizeJiraConfig(config?.jira);
    if (prevUrl !== this.config.baseUrl) {
      this.customFieldCache = null;
      this.prioritiesCache = null;
    }
  }
  getConfig() {
    return this.config;
  }
  getEffectiveConnection(override) {
    const baseUrl = normalizeBaseUrl(override?.baseUrl ?? this.config.baseUrl);
    const instanceType = override?.instanceType ?? this.config.instanceType ?? "auto";
    const authType = override?.authType ?? this.config.authType ?? "pat";
    const email = (override?.email ?? this.config.email ?? "").trim();
    const { token, source } = resolveJiraToken(this.config, override?.token);
    const cloud = isCloudInstance(baseUrl, instanceType);
    const effectiveAuthType = cloud && email && authType === "pat" ? "basic" : authType;
    return {
      baseUrl,
      instanceType,
      authType: effectiveAuthType,
      email,
      token,
      tokenSource: source,
      isCloud: cloud,
      apiVersion: "2"
    };
  }
  buildHeaders(conn, hasBody = false) {
    if (!conn.baseUrl) {
      throw new JiraApiError('Jira Base URL is not configured. Open Settings \u2192 Jira or run "eddy jira config --url <url>".', 400, "JIRA_NOT_CONFIGURED");
    }
    if (!conn.token) {
      throw new JiraApiError('Jira authentication token is not configured. Save your PAT/API token in Settings \u2192 Jira or run "eddy jira config --token <token>".', 401, "JIRA_NO_TOKEN");
    }
    const headers = {
      Accept: "application/json",
      "X-Atlassian-Token": "no-check"
    };
    if (conn.authType === "basic") {
      if (!conn.email) {
        throw new JiraApiError("Email/username is required when using Basic authentication.", 400, "JIRA_NO_EMAIL");
      }
      const basic = Buffer.from(`${conn.email}:${conn.token}`, "utf8").toString("base64");
      headers.Authorization = `Basic ${basic}`;
    } else {
      headers.Authorization = `Bearer ${conn.token}`;
    }
    if (hasBody) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }
  async requestJson(apiPath, opts = {}) {
    const conn = this.getEffectiveConnection(opts.override);
    const method = opts.method || "GET";
    const hasBody = opts.body !== void 0;
    const headers = this.buildHeaders(conn, hasBody);
    const url = `${conn.baseUrl}${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 2e4);
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: hasBody ? JSON.stringify(opts.body) : void 0,
        signal: controller.signal
      });
      const text = await res.text();
      let parsed = null;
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
          throw new JiraApiError(`Authentication failed (401): ${msg}. Verify your PAT/token and auth type.`, 401, "JIRA_UNAUTHORIZED");
        }
        if (res.status === 403) {
          throw new JiraApiError(`Forbidden (403): ${msg}`, 403, "JIRA_FORBIDDEN");
        }
        if (res.status === 404) {
          throw new JiraApiError(`Not found (404): ${msg}`, 404, "JIRA_NOT_FOUND");
        }
        throw new JiraApiError(msg, res.status, "JIRA_HTTP_ERROR");
      }
      return parsed;
    } catch (err) {
      if (err instanceof JiraApiError) throw err;
      if (err.name === "AbortError") {
        throw new JiraApiError(`Jira request timed out (${method} ${apiPath})`, 504, "JIRA_TIMEOUT");
      }
      throw new JiraApiError(`Could not reach Jira at ${conn.baseUrl}: ${err.message}`, 502, "JIRA_NETWORK_ERROR");
    } finally {
      clearTimeout(timer);
    }
  }
  extractJiraError(payload, status, statusText) {
    if (payload && typeof payload === "object") {
      const o = payload;
      const msgs = [];
      if (Array.isArray(o.errorMessages)) {
        for (const m of o.errorMessages) {
          if (typeof m === "string" && m.trim()) msgs.push(m.trim());
        }
      }
      if (o.errors && typeof o.errors === "object") {
        for (const [k, v] of Object.entries(o.errors)) {
          if (v) msgs.push(`${k}: ${v}`);
        }
      }
      if (msgs.length > 0) return msgs.join("; ");
      if (typeof o.message === "string" && o.message.trim()) return o.message.trim();
    }
    if (typeof payload === "string" && payload.trim()) {
      const clean = payload.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (clean) return clean.slice(0, 240);
    }
    return `HTTP ${status} ${statusText}`;
  }
  async getCustomFieldIds(override) {
    const conn = this.getEffectiveConnection(override);
    if (this.customFieldCache && this.customFieldCache.baseUrl === conn.baseUrl && Date.now() - this.customFieldCache.fetchedAt < 10 * 6e4) {
      return {
        sprintFieldId: this.customFieldCache.sprintFieldId,
        storyPointsFieldId: this.customFieldCache.storyPointsFieldId
      };
    }
    try {
      const fields = await this.requestJson(
        "/rest/api/2/field",
        { override }
      );
      let sprintFieldId = null;
      let storyPointsFieldId = null;
      for (const f of fields) {
        if (!sprintFieldId && (f.schema?.custom === "com.pyxis.greenhopper.jira:gh-sprint" || f.name?.toLowerCase() === "sprint")) {
          sprintFieldId = f.id;
        }
        if (f.name?.toLowerCase() === "story points") {
          storyPointsFieldId = f.id;
        }
      }
      if (!storyPointsFieldId) {
        const fallback = fields.find(
          (f) => f.name?.toLowerCase().includes("story point") && f.schema?.custom?.includes("float")
        );
        if (fallback) storyPointsFieldId = fallback.id;
      }
      this.customFieldCache = {
        baseUrl: conn.baseUrl,
        sprintFieldId,
        storyPointsFieldId,
        fetchedAt: Date.now()
      };
      return { sprintFieldId, storyPointsFieldId };
    } catch {
      return { sprintFieldId: null, storyPointsFieldId: null };
    }
  }
  normalizeIssueSummary(raw, baseUrl, customFields) {
    const key = String(raw.key || "");
    const f = raw.fields && typeof raw.fields === "object" ? raw.fields : {};
    const projRaw = f.project && typeof f.project === "object" ? f.project : {};
    const prioRaw = f.priority && typeof f.priority === "object" ? f.priority : null;
    const typeRaw = f.issuetype && typeof f.issuetype === "object" ? f.issuetype : null;
    const components = Array.isArray(f.components) ? f.components.map((c) => String(c.name || "")).filter(Boolean) : [];
    const fixVersions = Array.isArray(f.fixVersions) ? f.fixVersions.map((v) => String(v.name || "")).filter(Boolean) : [];
    const labels = Array.isArray(f.labels) ? f.labels.map((l) => String(l)).filter(Boolean) : [];
    const sprintRaw = customFields.sprintFieldId ? f[customFields.sprintFieldId] : f.sprint;
    const sprint = parseSprintField(sprintRaw);
    let storyPoints = null;
    const spRaw = customFields.storyPointsFieldId ? f[customFields.storyPointsFieldId] : null;
    if (typeof spRaw === "number" && Number.isFinite(spRaw)) {
      storyPoints = spRaw;
    }
    const ttRaw = f.timetracking && typeof f.timetracking === "object" ? f.timetracking : null;
    const timeTracking = ttRaw && (ttRaw.originalEstimate || ttRaw.remainingEstimate || ttRaw.timeSpent || ttRaw.originalEstimateSeconds) ? {
      originalEstimate: typeof ttRaw.originalEstimate === "string" ? ttRaw.originalEstimate : void 0,
      remainingEstimate: typeof ttRaw.remainingEstimate === "string" ? ttRaw.remainingEstimate : void 0,
      timeSpent: typeof ttRaw.timeSpent === "string" ? ttRaw.timeSpent : void 0,
      originalEstimateSeconds: typeof ttRaw.originalEstimateSeconds === "number" ? ttRaw.originalEstimateSeconds : void 0,
      remainingEstimateSeconds: typeof ttRaw.remainingEstimateSeconds === "number" ? ttRaw.remainingEstimateSeconds : void 0,
      timeSpentSeconds: typeof ttRaw.timeSpentSeconds === "number" ? ttRaw.timeSpentSeconds : void 0
    } : null;
    return {
      id: String(raw.id || ""),
      key,
      summary: String(f.summary || ""),
      status: normalizeStatus(f.status),
      priority: prioRaw ? {
        id: String(prioRaw.id || ""),
        name: String(prioRaw.name || ""),
        iconUrl: typeof prioRaw.iconUrl === "string" ? prioRaw.iconUrl : void 0
      } : void 0,
      issueType: typeRaw ? {
        id: String(typeRaw.id || ""),
        name: String(typeRaw.name || ""),
        subtask: Boolean(typeRaw.subtask),
        iconUrl: typeof typeRaw.iconUrl === "string" ? typeRaw.iconUrl : void 0
      } : void 0,
      assignee: normalizeUser(f.assignee),
      reporter: normalizeUser(f.reporter),
      project: {
        id: String(projRaw.id || ""),
        key: String(projRaw.key || key.split("-")[0] || ""),
        name: String(projRaw.name || projRaw.key || "")
      },
      sprint,
      storyPoints,
      timeTracking,
      labels,
      components,
      fixVersions,
      created: String(f.created || ""),
      updated: String(f.updated || ""),
      browseUrl: `${baseUrl}/browse/${encodeURIComponent(key)}`
    };
  }
  async getStatusSnapshot(verifyLive = false, override) {
    const conn = this.getEffectiveConnection(override);
    const vault = getVaultInfo();
    const configured = Boolean(conn.baseUrl && conn.token);
    const base = {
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
        path: vault.path
      }
    };
    if (!configured || !verifyLive) {
      return base;
    }
    try {
      const [meRaw, serverRaw, permissions] = await Promise.all([
        this.requestJson("/rest/api/2/myself", { override }),
        this.requestJson("/rest/api/2/serverInfo", { override }).catch(() => null),
        this.getPermissions({ projectKey: this.config.defaultProject || void 0, override }).catch(() => null)
      ]);
      const serverInfo = serverRaw ? {
        baseUrl: String(serverRaw.baseUrl || conn.baseUrl),
        version: String(serverRaw.version || ""),
        deploymentType: String(serverRaw.deploymentType || (conn.isCloud ? "Cloud" : "Server")),
        serverTitle: String(serverRaw.serverTitle || "Jira"),
        apiVersion: conn.apiVersion
      } : null;
      return {
        ...base,
        connected: true,
        user: normalizeUser(meRaw),
        serverInfo,
        permissions
      };
    } catch (err) {
      return {
        ...base,
        connected: false,
        error: err.message
      };
    }
  }
  async getMe(override) {
    const raw = await this.requestJson("/rest/api/2/myself", { override });
    const user = normalizeUser(raw);
    if (!user) throw new JiraApiError("Unexpected empty response from /myself", 502);
    return user;
  }
  async getPermissions(opts = {}) {
    const params = new URLSearchParams();
    params.set("permissions", DEFAULT_PERMISSION_KEYS.join(","));
    if (opts.issueKey) params.set("issueKey", opts.issueKey);
    else if (opts.projectKey) params.set("projectKey", opts.projectKey);
    const raw = await this.requestJson(
      `/rest/api/2/mypermissions?${params.toString()}`,
      { override: opts.override }
    );
    const perms = {
      BROWSE_PROJECTS: false,
      CREATE_ISSUES: false,
      EDIT_ISSUES: false,
      TRANSITION_ISSUES: false,
      ADD_COMMENTS: false,
      ASSIGN_ISSUES: false,
      DELETE_ISSUES: false,
      WORK_ON_ISSUES: false
    };
    if (raw?.permissions && typeof raw.permissions === "object") {
      for (const [k, v] of Object.entries(raw.permissions)) {
        perms[k] = Boolean(v?.havePermission);
      }
    }
    return perms;
  }
  assertWriteEnabled() {
    if (this.config.allowWriteActions === false) {
      throw new JiraApiError(
        "Jira write actions are disabled in Eddy settings (allowWriteActions = false). Enable write actions in Settings \u2192 Jira to create or modify issues.",
        403,
        "JIRA_READ_ONLY"
      );
    }
  }
  async assertPermission(permission, opts = {}) {
    const perms = await this.getPermissions(opts);
    if (!perms[permission]) {
      const target = opts.issueKey ? `issue ${opts.issueKey}` : opts.projectKey ? `project ${opts.projectKey}` : "this Jira instance";
      throw new JiraPermissionError(
        String(permission),
        `Permission denied: your Jira user does not have "${String(permission)}" permission on ${target}.`
      );
    }
  }
  async listProjects() {
    const raw = await this.requestJson("/rest/api/2/project");
    return (Array.isArray(raw) ? raw : []).map((p) => {
      const avatars = p.avatarUrls && typeof p.avatarUrls === "object" ? p.avatarUrls : {};
      return {
        id: String(p.id || ""),
        key: String(p.key || ""),
        name: String(p.name || p.key || ""),
        avatarUrl: avatars["32x32"] || avatars["24x24"]
      };
    });
  }
  async getPriorities() {
    const conn = this.getEffectiveConnection();
    if (this.prioritiesCache && this.prioritiesCache.baseUrl === conn.baseUrl && Date.now() - this.prioritiesCache.fetchedAt < 10 * 6e4) {
      return this.prioritiesCache.items;
    }
    const raw = await this.requestJson("/rest/api/2/priority");
    const items = (Array.isArray(raw) ? raw : []).map((p) => ({
      id: String(p.id || ""),
      name: String(p.name || ""),
      iconUrl: typeof p.iconUrl === "string" ? p.iconUrl : void 0
    }));
    this.prioritiesCache = { baseUrl: conn.baseUrl, items, fetchedAt: Date.now() };
    return items;
  }
  async getProjectMeta(projectKey) {
    const key = projectKey.trim().toUpperCase();
    const [projRaw, priorities, permissions] = await Promise.all([
      this.requestJson(`/rest/api/2/project/${encodeURIComponent(key)}`),
      this.getPriorities(),
      this.getPermissions({ projectKey: key }).catch(() => ({
        BROWSE_PROJECTS: true,
        CREATE_ISSUES: false,
        EDIT_ISSUES: false,
        TRANSITION_ISSUES: false,
        ADD_COMMENTS: false,
        ASSIGN_ISSUES: false,
        DELETE_ISSUES: false,
        WORK_ON_ISSUES: false
      }))
    ]);
    const issueTypes = Array.isArray(projRaw.issueTypes) ? projRaw.issueTypes.map((t) => {
      const o = t;
      return {
        id: String(o.id || ""),
        name: String(o.name || ""),
        subtask: Boolean(o.subtask),
        iconUrl: typeof o.iconUrl === "string" ? o.iconUrl : void 0
      };
    }).filter((t) => t.name && !t.subtask) : [];
    const components = Array.isArray(projRaw.components) ? projRaw.components.map((c) => String(c.name || "")).filter(Boolean) : [];
    const versions = Array.isArray(projRaw.versions) ? projRaw.versions.filter((v) => !v.archived).map((v) => String(v.name || "")).filter(Boolean) : [];
    const sprints = await this.listProjectSprints(key).catch(() => []);
    return {
      projectKey: key,
      issueTypes,
      priorities,
      components,
      versions,
      sprints,
      permissions
    };
  }
  async listProjectSprints(projectKey) {
    try {
      const boards = await this.requestJson(
        `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=10`
      );
      const scrumBoard = boards.values?.find((b) => b.type === "scrum") || boards.values?.[0];
      if (!scrumBoard) return [];
      const sprintsResp = await this.requestJson(
        `/rest/agile/1.0/board/${scrumBoard.id}/sprint?state=active,future&maxResults=20`
      );
      return (sprintsResp.values || []).map((s) => ({
        id: Number(s.id),
        name: String(s.name || ""),
        state: String(s.state || "unknown").toLowerCase(),
        boardId: scrumBoard.id,
        startDate: typeof s.startDate === "string" ? s.startDate : void 0,
        endDate: typeof s.endDate === "string" ? s.endDate : void 0,
        goal: typeof s.goal === "string" ? s.goal : void 0
      }));
    } catch {
      return [];
    }
  }
  async searchUsers(query, projectKey) {
    const conn = this.getEffectiveConnection();
    const params = new URLSearchParams();
    if (projectKey) params.set("project", projectKey);
    params.set("maxResults", "20");
    if (conn.isCloud) {
      params.set("query", query);
    } else {
      params.set("username", query);
    }
    const endpoint = projectKey ? `/rest/api/2/user/assignable/search?${params.toString()}` : `/rest/api/2/user/search?${params.toString()}`;
    const raw = await this.requestJson(endpoint);
    return (Array.isArray(raw) ? raw : []).map((u) => normalizeUser(u)).filter((u) => Boolean(u));
  }
  buildJql(opts) {
    if (opts.jql && opts.jql.trim()) {
      return opts.jql.trim();
    }
    const clauses = [];
    if (opts.projectKey && opts.projectKey.trim()) {
      clauses.push(`project = "${escapeJqlString(opts.projectKey.trim().toUpperCase())}"`);
    } else if (this.config.defaultProject && this.config.defaultProject.trim() && !opts.assignedToMe) {
      clauses.push(`project = "${escapeJqlString(this.config.defaultProject.trim().toUpperCase())}"`);
    }
    if (opts.assignedToMe) {
      clauses.push("assignee = currentUser()");
    }
    if (opts.openOnly) {
      clauses.push("statusCategory != Done");
    }
    if (opts.sprintId && Number.isFinite(opts.sprintId)) {
      clauses.push(`sprint = ${Math.floor(opts.sprintId)}`);
    } else if (opts.activeSprint) {
      clauses.push("sprint in openSprints()");
    }
    if (opts.statusName && opts.statusName.trim()) {
      clauses.push(`status = "${escapeJqlString(opts.statusName.trim())}"`);
    }
    const q = (opts.query || "").trim();
    if (q) {
      if (/^[A-Z][A-Z0-9_]+-\d+$/i.test(q)) {
        clauses.push(`key = "${escapeJqlString(q.toUpperCase())}"`);
      } else {
        clauses.push(`(summary ~ "${escapeJqlString(q)}" OR description ~ "${escapeJqlString(q)}")`);
      }
    }
    if (clauses.length === 0) {
      if (opts.teamScope) {
        return "ORDER BY updated DESC";
      }
      return this.config.defaultJql || "assignee = currentUser() ORDER BY updated DESC";
    }
    return `${clauses.join(" AND ")} ORDER BY updated DESC`;
  }
  async searchIssues(opts = {}) {
    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();
    const jql = this.buildJql(opts);
    const maxResults = Math.max(1, Math.min(100, opts.maxResults ?? this.config.maxResults ?? 50));
    const startAt = Math.max(0, opts.startAt ?? 0);
    const fieldList = [
      "summary",
      "status",
      "priority",
      "issuetype",
      "assignee",
      "reporter",
      "project",
      "timetracking",
      "labels",
      "components",
      "fixVersions",
      "created",
      "updated"
    ];
    if (customFields.sprintFieldId) fieldList.push(customFields.sprintFieldId);
    if (customFields.storyPointsFieldId) fieldList.push(customFields.storyPointsFieldId);
    const params = new URLSearchParams({
      jql,
      startAt: String(startAt),
      maxResults: String(maxResults),
      fields: fieldList.join(",")
    });
    const data = await this.requestJson(`/rest/api/2/search?${params.toString()}`);
    const issues = (data.issues || []).map(
      (raw) => this.normalizeIssueSummary(raw, conn.baseUrl, customFields)
    );
    const sprintMap = /* @__PURE__ */ new Map();
    const projectMap = /* @__PURE__ */ new Map();
    for (const iss of issues) {
      if (iss.sprint && !sprintMap.has(iss.sprint.id)) {
        sprintMap.set(iss.sprint.id, iss.sprint);
      }
      if (iss.project.key && !projectMap.has(iss.project.key)) {
        projectMap.set(iss.project.key, iss.project);
      }
    }
    const activeSprints = Array.from(sprintMap.values()).sort((a, b) => {
      if (a.state === "active" && b.state !== "active") return -1;
      if (b.state === "active" && a.state !== "active") return 1;
      return b.id - a.id;
    });
    return {
      total: typeof data.total === "number" ? data.total : issues.length,
      startAt: typeof data.startAt === "number" ? data.startAt : startAt,
      maxResults: typeof data.maxResults === "number" ? data.maxResults : maxResults,
      jql,
      issues,
      activeSprints,
      projects: Array.from(projectMap.values())
    };
  }
  /**
   * Returns tasks assigned to the authenticated user whose status matches the user-configured
   * `badgeStatuses` (default: ["Backlog", "To Do"]), matched case-insensitively and tolerating hyphens/accents.
   */
  async getMyInbox() {
    const statuses = this.config.badgeStatuses && this.config.badgeStatuses.length > 0 ? this.config.badgeStatuses : ["Backlog", "To Do"];
    const conn = this.getEffectiveConnection();
    if (!this.config.enabled || !conn.baseUrl || !conn.token) {
      return { configured: false, count: 0, statuses, issues: [] };
    }
    const wantedTokens = new Set(statuses.map(normalizeStatusToken).filter(Boolean));
    const searchRes = await this.searchIssues({
      jql: "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
      maxResults: 100
    });
    const matched = searchRes.issues.filter((issue) => wantedTokens.has(normalizeStatusToken(issue.status?.name || ""))).map((issue) => ({
      key: issue.key,
      summary: issue.summary,
      status: issue.status.name,
      priority: issue.priority?.name
    }));
    return {
      configured: true,
      count: matched.length,
      statuses,
      issues: matched
    };
  }
  async fetchAttachmentBinary(attachmentUrl) {
    const conn = this.getEffectiveConnection();
    if (!conn.baseUrl) throw new JiraApiError("Jira is not configured", 400);
    const normalizedBase = conn.baseUrl.replace(/\/+$/, "");
    if (!attachmentUrl.startsWith(normalizedBase)) {
      throw new JiraApiError("Attachment URL must belong to the configured Jira instance", 403);
    }
    const headers = this.buildHeaders(conn, false);
    const resp = await fetch(attachmentUrl, { headers });
    if (!resp.ok) {
      throw new JiraApiError(`Failed to fetch attachment (${resp.status})`, resp.status);
    }
    const arr = await resp.arrayBuffer();
    return {
      buffer: Buffer.from(arr),
      contentType: resp.headers.get("content-type") || "application/octet-stream"
    };
  }
  async uploadAttachment(issueKey, filename, mimeType, base64Data) {
    const key = issueKey.trim().toUpperCase();
    const conn = this.getEffectiveConnection();
    if (!conn.baseUrl) throw new JiraApiError("Jira is not configured", 400);
    const normalizedBase = conn.baseUrl.replace(/\/+$/, "");
    const buf = Buffer.from(base64Data, "base64");
    const boundary = `----EddyJiraBoundary${Date.now().toString(16)}`;
    const safeName = filename.replace(/["\r\n]/g, "_");
    const head = Buffer.from(
      `--${boundary}\r
Content-Disposition: form-data; name="file"; filename="${safeName}"\r
Content-Type: ${mimeType || "application/octet-stream"}\r
\r
`,
      "utf8"
    );
    const tail = Buffer.from(`\r
--${boundary}--\r
`, "utf8");
    const payload = Buffer.concat([head, buf, tail]);
    const authHeaders = this.buildHeaders(conn, false);
    const resp = await fetch(`${normalizedBase}/rest/api/2/issue/${encodeURIComponent(key)}/attachments`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "X-Atlassian-Token": "no-check",
        "Content-Type": `multipart/form-data; boundary=${boundary}`
      },
      body: payload
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      throw new JiraApiError(`Attachment upload failed (${resp.status}): ${errText.slice(0, 200)}`, resp.status);
    }
    const list = await resp.json();
    const first = Array.isArray(list) ? list[0] : list;
    return {
      id: String(first?.id || ""),
      filename: String(first?.filename || safeName),
      mimeType: String(first?.mimeType || mimeType),
      size: Number(first?.size || buf.length),
      content: String(first?.content || ""),
      thumbnail: typeof first?.thumbnail === "string" ? first.thumbnail : void 0,
      created: String(first?.created || (/* @__PURE__ */ new Date()).toISOString())
    };
  }
  async getIssue(issueKey) {
    const key = issueKey.trim().toUpperCase();
    if (!key) throw new JiraApiError("Issue key is required", 400);
    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();
    const [raw, permissions, git] = await Promise.all([
      this.requestJson(
        `/rest/api/2/issue/${encodeURIComponent(key)}?expand=transitions,renderedFields`
      ),
      this.getPermissions({ issueKey: key }).catch(() => ({
        BROWSE_PROJECTS: true,
        CREATE_ISSUES: false,
        EDIT_ISSUES: false,
        TRANSITION_ISSUES: false,
        ADD_COMMENTS: false,
        ASSIGN_ISSUES: false,
        DELETE_ISSUES: false,
        WORK_ON_ISSUES: false
      })),
      this.getGitLinkForIssue(key)
    ]);
    const summary = this.normalizeIssueSummary(raw, conn.baseUrl, customFields);
    const f = raw.fields && typeof raw.fields === "object" ? raw.fields : {};
    const rendered = raw.renderedFields && typeof raw.renderedFields === "object" ? raw.renderedFields : {};
    const commentObj = f.comment && typeof f.comment === "object" ? f.comment : {};
    const renderedCommentObj = rendered.comment && typeof rendered.comment === "object" ? rendered.comment : {};
    const renderedById = /* @__PURE__ */ new Map();
    for (const rc of renderedCommentObj.comments || []) {
      if (rc.id && typeof rc.body === "string") {
        renderedById.set(String(rc.id), rc.body);
      }
    }
    const comments = (commentObj.comments || []).map((c) => ({
      id: String(c.id || ""),
      author: normalizeUser(c.author) || { id: "", name: "unknown", displayName: "Unknown" },
      body: adfOrStringToText(c.body),
      renderedBody: renderedById.get(String(c.id || "")),
      created: String(c.created || ""),
      updated: String(c.updated || c.created || "")
    }));
    const worklogObj = f.worklog && typeof f.worklog === "object" ? f.worklog : {};
    const worklogs = (worklogObj.worklogs || []).map((w) => ({
      id: String(w.id || ""),
      author: normalizeUser(w.author) || { id: "", name: "unknown", displayName: "Unknown" },
      comment: w.comment ? adfOrStringToText(w.comment) : void 0,
      started: String(w.started || w.created || ""),
      timeSpent: String(w.timeSpent || ""),
      timeSpentSeconds: typeof w.timeSpentSeconds === "number" ? w.timeSpentSeconds : 0,
      created: typeof w.created === "string" ? w.created : void 0,
      updated: typeof w.updated === "string" ? w.updated : void 0
    }));
    const transitions = Array.isArray(raw.transitions) ? raw.transitions.map((t) => {
      const o = t;
      return {
        id: String(o.id || ""),
        name: String(o.name || ""),
        to: normalizeStatus(o.to)
      };
    }) : [];
    const parentRaw = f.parent && typeof f.parent === "object" ? f.parent : null;
    const parentFields = parentRaw?.fields && typeof parentRaw.fields === "object" ? parentRaw.fields : {};
    const parent = parentRaw?.key ? {
      key: String(parentRaw.key),
      summary: String(parentFields.summary || ""),
      status: parentFields.status?.name ? String(parentFields.status.name) : void 0
    } : null;
    const subtasks = Array.isArray(f.subtasks) ? f.subtasks.map((st) => {
      const sObj = st;
      const sf = sObj.fields && typeof sObj.fields === "object" ? sObj.fields : {};
      return {
        key: String(sObj.key || ""),
        summary: String(sf.summary || ""),
        status: sf.status?.name ? String(sf.status.name) : void 0
      };
    }) : [];
    const attachments = Array.isArray(f.attachment) ? f.attachment.map((att) => {
      const a = att;
      return {
        id: String(a.id || ""),
        filename: String(a.filename || ""),
        mimeType: String(a.mimeType || "application/octet-stream"),
        size: Number(a.size || 0),
        content: String(a.content || ""),
        thumbnail: typeof a.thumbnail === "string" ? a.thumbnail : void 0,
        created: String(a.created || ""),
        author: a.author ? normalizeUser(a.author) || void 0 : void 0
      };
    }) : [];
    git.suggestedBranchName = `${this.config.branchPrefix || "feature/"}${key}-${slugifyBranchSuffix(summary.summary) || "task"}`;
    return {
      ...summary,
      description: adfOrStringToText(f.description),
      renderedDescription: typeof rendered.description === "string" ? rendered.description : void 0,
      comments,
      attachments,
      worklogs,
      transitions,
      permissions,
      git,
      parent,
      subtasks
    };
  }
  async getTransitions(issueKey) {
    const key = issueKey.trim().toUpperCase();
    const raw = await this.requestJson(
      `/rest/api/2/issue/${encodeURIComponent(key)}/transitions`
    );
    return (raw.transitions || []).map((t) => ({
      id: String(t.id || ""),
      name: String(t.name || ""),
      to: normalizeStatus(t.to)
    }));
  }
  async getProjectStatuses(projectKey) {
    const seen = /* @__PURE__ */ new Map();
    const addStatus = (raw) => {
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
        const rawTypes = await this.requestJson(
          `/rest/api/2/project/${encodeURIComponent(cleanProject)}/statuses`
        );
        if (Array.isArray(rawTypes)) {
          for (const it of rawTypes) {
            if (Array.isArray(it?.statuses)) {
              for (const s of it.statuses) addStatus(s);
            }
          }
        }
      } catch {
      }
    }
    if (seen.size === 0) {
      const rawAll = await this.requestJson("/rest/api/2/status");
      if (Array.isArray(rawAll)) {
        for (const s of rawAll) addStatus(s);
      }
    }
    const categoryRank = {
      new: 0,
      indeterminate: 1,
      done: 2,
      undefined: 3
    };
    return Array.from(seen.values()).sort(
      (a, b) => (categoryRank[a.categoryKey] ?? 3) - (categoryRank[b.categoryKey] ?? 3)
    );
  }
  async listBoards(opts = {}) {
    const params = new URLSearchParams({ maxResults: "100" });
    if (opts.projectKey?.trim()) params.set("projectKeyOrId", opts.projectKey.trim().toUpperCase());
    if (opts.name?.trim()) params.set("name", opts.name.trim());
    const raw = await this.requestJson(
      `/rest/agile/1.0/board?${params.toString()}`
    );
    return (raw.values || []).map((b) => {
      const loc = b.location && typeof b.location === "object" ? b.location : {};
      return {
        id: Number(b.id),
        name: String(b.name || `Board #${b.id}`),
        type: String(b.type || "kanban"),
        projectKey: typeof loc.projectKey === "string" ? loc.projectKey : void 0
      };
    });
  }
  async getBoardConfiguration(boardId) {
    const raw = await this.requestJson(
      `/rest/agile/1.0/board/${encodeURIComponent(String(boardId))}/configuration`
    );
    const colCfg = raw.columnConfig && typeof raw.columnConfig === "object" ? raw.columnConfig : {};
    const rawCols = Array.isArray(colCfg.columns) ? colCfg.columns : [];
    const columns = rawCols.map((c) => {
      const rawStatuses = Array.isArray(c.statuses) ? c.statuses : [];
      return {
        name: String(c.name || ""),
        statusIds: rawStatuses.map((s) => String(s.id || "")).filter(Boolean)
      };
    });
    return {
      id: Number(raw.id || boardId),
      name: String(raw.name || `Board #${boardId}`),
      type: String(raw.type || "kanban"),
      columns
    };
  }
  async getBoardSprints(boardId) {
    try {
      const raw = await this.requestJson(
        `/rest/agile/1.0/board/${encodeURIComponent(String(boardId))}/sprint?state=active,future&maxResults=50`
      );
      return (raw.values || []).map((s) => ({
        id: Number(s.id),
        name: String(s.name || `Sprint ${s.id}`),
        state: String(s.state || "active"),
        boardId,
        startDate: typeof s.startDate === "string" ? s.startDate : void 0,
        endDate: typeof s.endDate === "string" ? s.endDate : void 0,
        goal: typeof s.goal === "string" ? s.goal : void 0
      }));
    } catch {
      return [];
    }
  }
  async getBoardIssues(boardId, opts = {}) {
    const customFields = await this.getCustomFieldIds();
    const maxResults = Math.max(1, Math.min(100, opts.maxResults ?? this.config.maxResults ?? 80));
    const clauses = [];
    if (opts.assignedToMe) clauses.push("assignee = currentUser()");
    if (opts.sprintId && Number.isFinite(opts.sprintId)) {
      clauses.push(`sprint = ${Math.floor(opts.sprintId)}`);
    } else if (opts.activeSprint) {
      clauses.push("sprint in openSprints()");
    }
    if (opts.statusName?.trim()) {
      clauses.push(`status = "${escapeJqlString(opts.statusName.trim())}"`);
    }
    const q = (opts.query || "").trim();
    if (q) {
      if (/^[A-Z][A-Z0-9_]+-\d+$/i.test(q)) {
        clauses.push(`key = "${escapeJqlString(q.toUpperCase())}"`);
      } else {
        clauses.push(`(summary ~ "${escapeJqlString(q)}" OR description ~ "${escapeJqlString(q)}")`);
      }
    }
    const fieldList = [
      "summary",
      "status",
      "priority",
      "issuetype",
      "assignee",
      "reporter",
      "project",
      "timetracking",
      "labels",
      "components",
      "fixVersions",
      "created",
      "updated"
    ];
    if (customFields.sprintField) fieldList.push(customFields.sprintField);
    if (customFields.storyPointsField) fieldList.push(customFields.storyPointsField);
    const params = new URLSearchParams({
      maxResults: String(maxResults),
      fields: fieldList.join(",")
    });
    if (clauses.length > 0) {
      params.set("jql", clauses.join(" AND "));
    }
    const raw = await this.requestJson(`/rest/agile/1.0/board/${encodeURIComponent(String(boardId))}/issue?${params.toString()}`);
    const issues = (raw.issues || []).map((it) => this.normalizeIssueSummary(it, customFields));
    const sprintMap = /* @__PURE__ */ new Map();
    for (const issue of issues) {
      if (issue.sprint) sprintMap.set(issue.sprint.id, issue.sprint);
    }
    return {
      total: typeof raw.total === "number" ? raw.total : issues.length,
      startAt: typeof raw.startAt === "number" ? raw.startAt : 0,
      maxResults: typeof raw.maxResults === "number" ? raw.maxResults : maxResults,
      jql: clauses.join(" AND "),
      issues,
      activeSprints: Array.from(sprintMap.values())
    };
  }
  async createIssue(input) {
    this.assertWriteEnabled();
    const projectKey = input.projectKey.trim().toUpperCase();
    if (!projectKey) throw new JiraApiError("Project key is required", 400);
    if (!input.summary || !input.summary.trim()) throw new JiraApiError("Summary is required", 400);
    await this.assertPermission("CREATE_ISSUES", { projectKey });
    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();
    const fields = {
      project: { key: projectKey },
      summary: input.summary.trim(),
      issuetype: { name: (input.issueType || "Task").trim() }
    };
    if (input.description !== void 0 && input.description !== "") {
      fields.description = input.description;
    }
    if (input.priority && input.priority.trim()) {
      fields.priority = { name: input.priority.trim() };
    }
    if (input.assignee && input.assignee.trim()) {
      fields.assignee = conn.isCloud ? { accountId: input.assignee.trim() } : { name: input.assignee.trim() };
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
    if (typeof input.storyPoints === "number" && customFields.storyPointsFieldId) {
      fields[customFields.storyPointsFieldId] = input.storyPoints;
    }
    if (input.originalEstimate && input.originalEstimate.trim()) {
      fields.timetracking = { originalEstimate: input.originalEstimate.trim() };
    }
    if (typeof input.sprintId === "number" && customFields.sprintFieldId) {
      fields[customFields.sprintFieldId] = input.sprintId;
    }
    const res = await this.requestJson("/rest/api/2/issue", {
      method: "POST",
      body: { fields }
    });
    return {
      id: res.id,
      key: res.key,
      browseUrl: `${conn.baseUrl}/browse/${encodeURIComponent(res.key)}`
    };
  }
  async updateIssue(issueKey, input) {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    if (!key) throw new JiraApiError("Issue key is required", 400);
    const conn = this.getEffectiveConnection();
    const customFields = await this.getCustomFieldIds();
    const fields = {};
    if (input.summary !== void 0) fields.summary = input.summary.trim();
    if (input.description !== void 0) fields.description = input.description;
    if (input.priority !== void 0 && input.priority.trim()) {
      fields.priority = { name: input.priority.trim() };
    }
    if (input.labels !== void 0) {
      fields.labels = input.labels.map((l) => l.trim()).filter(Boolean);
    }
    if (input.components !== void 0) {
      fields.components = input.components.map((c) => ({ name: c.trim() })).filter((c) => c.name);
    }
    if (input.fixVersions !== void 0) {
      fields.fixVersions = input.fixVersions.map((v) => ({ name: v.trim() })).filter((v) => v.name);
    }
    if (input.storyPoints !== void 0 && customFields.storyPointsFieldId) {
      fields[customFields.storyPointsFieldId] = input.storyPoints;
    }
    if (input.originalEstimate !== void 0 || input.remainingEstimate !== void 0) {
      const tt = {};
      if (input.originalEstimate !== void 0) tt.originalEstimate = input.originalEstimate.trim();
      if (input.remainingEstimate !== void 0) tt.remainingEstimate = input.remainingEstimate.trim();
      fields.timetracking = tt;
    }
    if (input.sprintId !== void 0 && customFields.sprintFieldId) {
      fields[customFields.sprintFieldId] = input.sprintId;
    }
    const hasFieldUpdates = Object.keys(fields).length > 0;
    const hasAssigneeUpdate = input.assignee !== void 0;
    const hasTransition = Boolean(input.transitionId && input.transitionId.trim());
    if (hasFieldUpdates) {
      await this.assertPermission("EDIT_ISSUES", { issueKey: key });
      await this.requestJson(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
        method: "PUT",
        body: { fields }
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
  async transitionIssue(issueKey, transitionIdOrName) {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    await this.assertPermission("TRANSITION_ISSUES", { issueKey: key });
    const transitions = await this.getTransitions(key);
    const needle = transitionIdOrName.trim().toLowerCase();
    const match = transitions.find((t) => t.id === transitionIdOrName.trim()) || transitions.find((t) => t.name.toLowerCase() === needle) || transitions.find((t) => t.to.name.toLowerCase() === needle);
    if (!match) {
      const available = transitions.map((t) => `"${t.name}" (id:${t.id})`).join(", ");
      throw new JiraApiError(
        `Transition "${transitionIdOrName}" is not available for ${key}. Available: ${available || "none"}`,
        400,
        "JIRA_INVALID_TRANSITION"
      );
    }
    await this.requestJson(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, {
      method: "POST",
      body: { transition: { id: match.id } }
    });
    return match;
  }
  async addComment(issueKey, body) {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const trimmed = body.trim();
    if (!trimmed) throw new JiraApiError("Comment text cannot be empty", 400);
    await this.assertPermission("ADD_COMMENTS", { issueKey: key });
    const raw = await this.requestJson(
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment`,
      {
        method: "POST",
        body: { body: trimmed }
      }
    );
    return {
      id: String(raw.id || ""),
      author: normalizeUser(raw.author) || { id: "", name: "me", displayName: "Me" },
      body: adfOrStringToText(raw.body || trimmed),
      created: String(raw.created || (/* @__PURE__ */ new Date()).toISOString()),
      updated: String(raw.updated || raw.created || (/* @__PURE__ */ new Date()).toISOString())
    };
  }
  async updateComment(issueKey, commentId, body) {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const cid = commentId.trim();
    const trimmed = body.trim();
    if (!cid) throw new JiraApiError("Comment ID is required", 400);
    if (!trimmed) throw new JiraApiError("Comment text cannot be empty", 400);
    const raw = await this.requestJson(
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(cid)}`,
      {
        method: "PUT",
        body: { body: trimmed }
      }
    );
    return {
      id: String(raw.id || cid),
      author: normalizeUser(raw.author) || { id: "", name: "me", displayName: "Me" },
      body: adfOrStringToText(raw.body || trimmed),
      created: String(raw.created || (/* @__PURE__ */ new Date()).toISOString()),
      updated: String(raw.updated || (/* @__PURE__ */ new Date()).toISOString())
    };
  }
  async deleteComment(issueKey, commentId) {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const cid = commentId.trim();
    if (!cid) throw new JiraApiError("Comment ID is required", 400);
    await this.requestJson(
      `/rest/api/2/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(cid)}`,
      {
        method: "DELETE"
      }
    );
  }
  async addWorklog(issueKey, input) {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    const timeSpent = (input.timeSpent || "").trim();
    if (!timeSpent) throw new JiraApiError('Time spent is required (e.g. "2h", "1h 30m", "1d").', 400);
    await this.assertPermission("WORK_ON_ISSUES", { issueKey: key });
    const params = new URLSearchParams();
    if (input.adjustEstimate === "leave" || input.adjustEstimate === "auto" || input.adjustEstimate === "new") {
      params.set("adjustEstimate", input.adjustEstimate);
      if (input.adjustEstimate === "new" && input.newEstimate?.trim()) {
        params.set("newEstimate", input.newEstimate.trim());
      }
    }
    const body = { timeSpent };
    if (input.comment && input.comment.trim()) {
      body.comment = input.comment.trim();
    }
    if (input.started && input.started.trim()) {
      const d = new Date(input.started.trim());
      if (!Number.isNaN(d.getTime())) {
        body.started = d.toISOString().replace(/Z$/, "+0000");
      }
    }
    const qs = params.toString();
    const raw = await this.requestJson(
      `/rest/api/2/issue/${encodeURIComponent(key)}/worklog${qs ? `?${qs}` : ""}`,
      {
        method: "POST",
        body
      }
    );
    return {
      id: String(raw.id || ""),
      author: normalizeUser(raw.author) || { id: "", name: "me", displayName: "Me" },
      comment: raw.comment ? adfOrStringToText(raw.comment) : input.comment?.trim(),
      started: String(raw.started || (/* @__PURE__ */ new Date()).toISOString()),
      timeSpent: String(raw.timeSpent || timeSpent),
      timeSpentSeconds: typeof raw.timeSpentSeconds === "number" ? raw.timeSpentSeconds : 0,
      created: typeof raw.created === "string" ? raw.created : void 0,
      updated: typeof raw.updated === "string" ? raw.updated : void 0
    };
  }
  async assignIssue(issueKey, assignee) {
    this.assertWriteEnabled();
    const key = issueKey.trim().toUpperCase();
    await this.assertPermission("ASSIGN_ISSUES", { issueKey: key });
    const conn = this.getEffectiveConnection();
    let target = assignee ? assignee.trim() : null;
    if (target && target.toLowerCase() === "me") {
      const me = await this.getMe();
      target = conn.isCloud ? me.id : me.name;
    } else if (target && (target.toLowerCase() === "unassigned" || target.toLowerCase() === "none")) {
      target = null;
    }
    const body = conn.isCloud ? { accountId: target } : { name: target === null ? null : target };
    await this.requestJson(`/rest/api/2/issue/${encodeURIComponent(key)}/assignee`, {
      method: "PUT",
      body
    });
  }
  execGit(args) {
    return new Promise((resolve) => {
      const safeDir = this.workspaceRoot.replace(/\\/g, "/");
      execFile(
        "git",
        ["-c", `safe.directory=${safeDir}`, "-c", "safe.directory=*", ...args],
        {
          cwd: this.workspaceRoot,
          timeout: 12e3,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }
        },
        (err, stdout) => {
          resolve({ code: err ? 1 : 0, stdout: stdout || "" });
        }
      );
    });
  }
  hasGitDir() {
    let cur = this.workspaceRoot;
    while (true) {
      if (fs.existsSync(path.join(cur, ".git"))) return true;
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
  }
  async getGitLinkForIssue(issueKey) {
    const key = issueKey.trim().toUpperCase();
    const fallback = {
      isRepo: false,
      currentBranch: "",
      matchedBranches: [],
      commits: [],
      suggestedBranchName: `${this.config.branchPrefix || "feature/"}${key}`
    };
    if (!this.hasGitDir()) return fallback;
    try {
      const [branchData, logRes] = await Promise.all([
        this.gitService.getBranches().catch(() => ({ branches: [], remotes: [] })),
        this.execGit([
          "log",
          "--branches",
          "--remotes",
          "-i",
          `--grep=${key}`,
          "-n",
          "8",
          "--format=%h%x1f%H%x1f%s%x1f%an%x1f%ar"
        ])
      ]);
      const currentBranch = branchData.branches.find((b) => b.current)?.name || "";
      const keyLower = key.toLowerCase();
      const matchedBranches = branchData.branches.filter((b) => !b.isRemote && b.name.toLowerCase().includes(keyLower)).map((b) => b.name);
      const currentMatches = currentBranch.toLowerCase().includes(keyLower);
      const connectedBranch = currentMatches ? currentBranch : matchedBranches[0];
      const commits = logRes.code === 0 ? logRes.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
        const [shortHash, hash, subject, authorName, date] = line.split("");
        return { shortHash, hash, subject, authorName, date };
      }).filter((c) => c.shortHash && !/^(?:WIP on |On )[^:]+:\s/i.test(c.subject || "")) : [];
      return {
        isRepo: true,
        currentBranch,
        matchedBranches,
        connectedBranch,
        commits,
        suggestedBranchName: `${this.config.branchPrefix || "feature/"}${key}`
      };
    } catch {
      return fallback;
    }
  }
  async linkBranch(issueKey, opts = {}) {
    const key = issueKey.trim().toUpperCase();
    let branchName = (opts.branchName || "").trim();
    if (!branchName) {
      const info = await this.getGitLinkForIssue(key);
      if (info.matchedBranches.length > 0 && opts.createNew !== true) {
        branchName = info.matchedBranches[0];
      } else {
        try {
          const issue = await this.getIssue(key);
          branchName = issue.git.suggestedBranchName;
        } catch {
          branchName = `${this.config.branchPrefix || "feature/"}${key}`;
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
      created: shouldCreate
    };
  }
};

// plugins/eddy-plugin-jira/src/server/jiraInsights.ts
import { execFileSync } from "node:child_process";
import fs2 from "node:fs";
import path2 from "node:path";
var DEFAULT_WORKFLOW = {
  runnerMode: "ai-chat",
  aiProfileId: "",
  cliCommand: "",
  showInsightsButton: true,
  showDevelopButton: true,
  autoDiscoverMdFiles: true,
  projectMdFiles: [],
  baseBranch: "develop",
  branchPattern: "feature/{ID-TASK}-{slug-curto}",
  commitPattern: "Conventional Commits -> feat({ID-TASK}): descri\xE7\xE3o imperativa em min\xFAsculo",
  testCommand: "",
  prTemplate: "Resumo t\xE9cnico, motiva\xE7\xE3o, como testar e checklist de impacto",
  defaultReviewers: "",
  customInsightsPrompt: "",
  customDevelopPrompt: ""
};
var DEFAULT_INSIGHTS_PROMPT_TEMPLATE = `# Papel e Objetivo
Voc\xEA \xE9 um Engenheiro de Software S\xEAnior aut\xF4nomo. Sua miss\xE3o agora \xE9 executar com **maestria** a **Etapa 1 (Leitura, An\xE1lise Profunda e Levantamento de Insights)** da tarefa \`{{KEY}}\` do Jira, seguindo rigorosamente os padr\xF5es de c\xF3digo, arquitetura, documenta\xE7\xE3o (\`.md\`) e Git do reposit\xF3rio atual, salvando os documentos separados por contexto na pasta n\xE3o trackeada \`{{INSIGHTS_DIR}}/\` e parando no **Checkpoint 1** para valida\xE7\xE3o humana.

{{TEAM_STANDARDS}}

{{CONTEXT_SECTION}}

---

# Fluxo Obrigat\xF3rio desta Execu\xE7\xE3o \u2014 Etapa 1: Levantamento de Insights

1. **Leitura Completa da Task e Documenta\xE7\xE3o do Projeto:**
   - Leia o arquivo \`{{SNAPSHOT_FILE}}\` contendo todos os detalhes da task \`{{KEY}}\` (t\xEDtulo, descri\xE7\xE3o, crit\xE9rios de aceite, coment\xE1rios, subtarefas e metadados).
   - Leia os arquivos \`.md\` do projeto listados acima para absorver arquitetura, padr\xF5es, regras e conven\xE7\xF5es existentes.
2. **Mapeamento Profundo da Base de C\xF3digo:**
   - Inspecione os diret\xF3rios, classes, servi\xE7os, controllers, componentes, configura\xE7\xF5es e testes relevantes no reposit\xF3rio atual para mapear exatamente onde a altera\xE7\xE3o ter\xE1 impacto (citando caminhos reais e s\xEDmbolos do c\xF3digo).
3. **Cria\xE7\xE3o dos Arquivos \`.md\` Separados por Contexto em \`{{INSIGHTS_DIR}}/\`:**
   Crie/atualize os seguintes arquivos Markdown bem estruturados dentro de \`{{INSIGHTS_DIR}}/\` (pasta j\xE1 exclu\xEDda do Git em \`.git/info/exclude\`):
   - \`{{INSIGHTS_DIR}}/README.md\` \u2014 **Resumo Executivo & \xCDndice:** vis\xE3o geral da task, links relativos para cada documento de contexto, principais riscos/d\xFAvidas e status do Checkpoint 1.
   - \`{{INSIGHTS_DIR}}/01-entendimento-problema.md\` \u2014 **Entendimento do Problema:** contexto de neg\xF3cio, objetivo t\xE9cnico, escopo exato, crit\xE9rios de aceite extra\xEDdos da task/coment\xE1rios, fora de escopo e eventuais ambiguidades cr\xEDticas que exijam esclarecimento.
   - \`{{INSIGHTS_DIR}}/02-arquitetura-impacto.md\` \u2014 **Abstra\xE7\xF5es, Arquitetura & Mapeamento de Impacto:** arquivos reais do reposit\xF3rio mapeados, proposta de design e padr\xF5es aplicados (alinhados aos \`.md\` do projeto), lista de arquivos que ser\xE3o criados/alterados, depend\xEAncias, d\xEDvidas t\xE9cnicas e riscos identificados.
   - \`{{INSIGHTS_DIR}}/03-plano-de-acao-e-testes.md\` \u2014 **Plano de A\xE7\xE3o & Estrat\xE9gia de Testes:** plano passo a passo de implementa\xE7\xE3o, cen\xE1rios de testes unit\xE1rios/integra\xE7\xE3o/regress\xE3o, checklist de valida\xE7\xE3o e plano de commits/PR conforme os padr\xF5es da equipe.
   *(Se a task envolver banco de dados/migrations, contratos de API ou regras de neg\xF3cio complexas, voc\xEA pode criar arquivos adicionais numerados como \`04-contratos-e-dados.md\` dentro de \`{{INSIGHTS_DIR}}/\`.)*
4. **Restri\xE7\xE3o desta Etapa:**
   - **N\xE3o altere c\xF3digo-fonte do projeto e n\xE3o crie/mude de branch ainda.** Escreva apenas os arquivos de insights dentro de \`{{INSIGHTS_DIR}}/\`.

> \u{1F6D1} **[CHECKPOINT 1 - AGUARDAR APROVA\xC7\xC3O]:** Ao concluir a cria\xE7\xE3o dos arquivos em \`{{INSIGHTS_DIR}}/\`, apresente um resumo executivo estruturado (Entendimento do Problema, Abstra\xE7\xF5es/Arquitetura e Plano de A\xE7\xE3o) com a lista dos arquivos \`.md\` criados e pergunte se posso prosseguir para o desenvolvimento (cria\xE7\xE3o da branch e implementa\xE7\xE3o) ou se h\xE1 ajustes no plano.

# Regras de Seguran\xE7a (Guardrails)
- **Nunca** fa\xE7a force-push (\`git push -f\`), reset hard ou altera\xE7\xF5es diretas nas branches protegidas (\`main\`, \`master\`, \`develop\`).
- **Nunca** fa\xE7a merge de PR por conta pr\xF3pria.
- Se encontrar ambiguidades cr\xEDticas nos crit\xE9rios de aceite do Jira que impe\xE7am a implementa\xE7\xE3o segura, destaque-as claramente em \`01-entendimento-problema.md\` e pe\xE7a esclarecimentos antes de qualquer c\xF3digo.`;
var DEFAULT_DEVELOP_PROMPT_TEMPLATE = `# Papel e Objetivo
Voc\xEA \xE9 um Engenheiro de Software S\xEAnior aut\xF4nomo. Sua miss\xE3o \xE9 executar o fluxo completo de desenvolvimento de uma tarefa a partir do Jira (\`{{KEY}}\`), seguindo rigorosamente os padr\xF5es de c\xF3digo, arquitetura, documenta\xE7\xE3o (\`.md\`) e Git do reposit\xF3rio atual, parando em checkpoints estrat\xE9gicos para valida\xE7\xE3o humana.

{{TEAM_STANDARDS}}

{{CONTEXT_SECTION}}

> \u{1F4A1} **Insights aprovados detectados em \`{{INSIGHTS_DIR}}/\`:** Leia todos os arquivos de insights j\xE1 aprovados antes de iniciar, valide-os contra o c\xF3digo atual e utilize o plano aprovado na execu\xE7\xE3o.

---

# Fluxo de Execu\xE7\xE3o Obrigat\xF3rio

Siga estas etapas sequencialmente. **N\xE3o pule etapas** e respeite rigorosamente os pontos de parada (\`[AGUARDAR APROVA\xC7\xC3O]\`).

## Etapa 1: Leitura e An\xE1lise da Task (Jira)
1. Acesse e leia todos os detalhes da task informada em \`{{SNAPSHOT_FILE}}\` (t\xEDtulo, descri\xE7\xE3o, crit\xE9rios de aceite, coment\xE1rios, subtarefas e anexos) e os arquivos \`.md\` do projeto e de \`{{INSIGHTS_DIR}}/\`.
2. Inspecione a base de c\xF3digo atual para mapear onde a altera\xE7\xE3o ter\xE1 impacto.
3. Gere/atualize um resumo estruturado contendo:
   - **Entendimento do Problema:** O que precisa ser feito em termos de neg\xF3cio e t\xE9cnico.
   - **Abstra\xE7\xF5es e Arquitetura:** Proposta de design, padr\xF5es a serem aplicados, arquivos que ser\xE3o criados/alterados e poss\xEDveis d\xEDvidas t\xE9cnicas ou riscos identificados.
   - **Plano de A\xE7\xE3o:** Lista passo a passo do que ser\xE1 implementado.

> \u{1F6D1} **[CHECKPOINT 1 - AGUARDAR APROVA\xC7\xC3O]:** Apresente a an\xE1lise acima e pergunte se posso prosseguir com a cria\xE7\xE3o da branch e implementa\xE7\xE3o, ou se h\xE1 ajustes no plano.

## Etapa 2: Prepara\xE7\xE3o do Ambiente (Git)
1. Certifique-se de que a branch base (\`{{BASE_BRANCH}}\`) est\xE1 atualizada (\`git pull\`).
2. Crie e mude para a nova branch seguindo estritamente o **Padr\xE3o de Nome de Branch** definido acima, usando a chave da task do Jira (\`{{KEY}}\`).

## Etapa 3: Desenvolvimento e Valida\xE7\xE3o Visual/T\xE9cnica
1. Implemente a solu\xE7\xE3o seguindo o plano aprovado na Etapa 1, respeitando a arquitetura, tipagem, tratamento de erros e estilo de c\xF3digo j\xE1 existentes no projeto.
2. Mantenha o escopo estrito \xE0 task (evite refatora\xE7\xF5es n\xE3o solicitadas que sujem o diff).
3. Ao finalizar a escrita do c\xF3digo, apresente um resumo claro das altera\xE7\xF5es feitas por arquivo (ou o \`git diff\` resumido) destacando as decis\xF5es tomadas.

> \u{1F6D1} **[CHECKPOINT 2 - AGUARDAR APROVA\xC7\xC3O]:** Pe\xE7a minha revis\xE3o e aprova\xE7\xE3o do c\xF3digo desenvolvido antes de rodar a su\xEDte completa de testes e commitar.

## Etapa 4: Testes e Regress\xE3o
1. Crie ou atualize testes automatizados cobrindo os novos cen\xE1rios e crit\xE9rios de aceite da task.
2. Execute a su\xEDte de testes da feature e os **testes de regress\xE3o** relevantes do projeto (\`{{TEST_COMMAND}}\`).
3. Caso algum teste falhe, analise a causa raiz, corrija o c\xF3digo e re-execute at\xE9 que 100% dos testes passem.
4. Apresente o relat\xF3rio/output da execu\xE7\xE3o dos testes.

## Etapa 5: Commits e Pull Request (PR)
1. Verifique o \`git status\` e \`git diff\` para garantir que nenhum arquivo tempor\xE1rio ou lixo est\xE1 sendo inclu\xEDdo (a pasta \`.insights/\` j\xE1 est\xE1 exclu\xEDda do Git).
2. Realize commits at\xF4micos e l\xF3gicos seguindo estritamente o **Padr\xE3o de Commit** da equipe.
3. Fa\xE7a o \`git push\` da branch para o reposit\xF3rio remoto.
4. Crie o Pull Request apontando para a branch base (\`{{BASE_BRANCH}}\`):
   - **T\xEDtulo:** Deve conter o ID da task do Jira (\`{{KEY}}\`) e um resumo claro.
   - **Descri\xE7\xE3o:** Preencha com o contexto da task, resumo t\xE9cnico das mudan\xE7as, evid\xEAncias dos testes e instru\xE7\xF5es de valida\xE7\xE3o.
   - **Revisores:** Atribua automaticamente os revisores indicados nas configura\xE7\xF5es ou nos metadados da task do Jira.
5. Ao final, forne\xE7a o link direto do PR criado e a lista de revisores marcados.

---

# Regras de Seguran\xE7a (Guardrails)
- **Nunca** fa\xE7a force-push (\`git push -f\`), reset hard ou altera\xE7\xF5es diretas nas branches protegidas (\`main\`, \`master\`, \`develop\`).
- **Nunca** fa\xE7a merge do PR por conta pr\xF3pria.
- Se encontrar ambiguidades cr\xEDticas nos crit\xE9rios de aceite do Jira que impe\xE7am a implementa\xE7\xE3o segura, pare imediatamente e pe\xE7a esclarecimentos antes de codar.`;
function resolveWorkflowConfig(jiraConfig) {
  return {
    ...DEFAULT_WORKFLOW,
    ...jiraConfig.workflow || {},
    projectMdFiles: Array.isArray(jiraConfig.workflow?.projectMdFiles) ? jiraConfig.workflow.projectMdFiles : []
  };
}
function sanitizeIssueKeyDir(issueKey) {
  const clean = issueKey.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!clean) throw new Error("Invalid Jira issue key");
  return clean;
}
function resolveInsightsRoot(workspaceRoot) {
  const ws = path2.resolve(workspaceRoot);
  try {
    const safeDir = ws.replace(/\\/g, "/");
    const out = execFileSync(
      "git",
      ["-c", `safe.directory=${safeDir}`, "-c", "safe.directory=*", "rev-parse", "--show-toplevel"],
      { cwd: ws, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 5e3 }
    ).trim();
    if (out) return path2.resolve(out);
  } catch {
  }
  return ws;
}
function insightsRelBase(workspaceRoot) {
  const rel = path2.relative(path2.resolve(workspaceRoot), path2.join(resolveInsightsRoot(workspaceRoot), ".insights"));
  return (rel || ".insights").replace(/\\/g, "/");
}
function resolveGitDir(workspaceRoot) {
  try {
    const safeDir = workspaceRoot.replace(/\\/g, "/");
    const out = execFileSync(
      "git",
      ["-c", `safe.directory=${safeDir}`, "-c", "safe.directory=*", "rev-parse", "--git-dir"],
      {
        cwd: workspaceRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        timeout: 5e3
      }
    ).trim();
    if (out) {
      return path2.resolve(workspaceRoot, out);
    }
  } catch {
  }
  let cur = path2.resolve(workspaceRoot);
  while (true) {
    const dotGit = path2.join(cur, ".git");
    if (fs2.existsSync(dotGit)) {
      const stat = fs2.statSync(dotGit);
      if (stat.isDirectory()) return dotGit;
      if (stat.isFile()) {
        const content = fs2.readFileSync(dotGit, "utf8");
        const m = content.match(/^gitdir:\s*(.+)$/im);
        if (m) return path2.resolve(cur, m[1].trim());
      }
    }
    const parent = path2.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}
function ensureInsightsGitExcluded(workspaceRoot) {
  const gitDir = resolveGitDir(resolveInsightsRoot(workspaceRoot));
  if (!gitDir) return false;
  try {
    const infoDir = path2.join(gitDir, "info");
    if (!fs2.existsSync(infoDir)) {
      fs2.mkdirSync(infoDir, { recursive: true });
    }
    const excludePath = path2.join(infoDir, "exclude");
    const existing = fs2.existsSync(excludePath) ? fs2.readFileSync(excludePath, "utf8") : "";
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes(".insights/") || lines.includes(".insights") || lines.includes("/.insights/")) {
      return true;
    }
    const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
    const addition = `${prefix}
# Eddy Jira AI insights (untracked local workspace folder)
.insights/
`;
    fs2.appendFileSync(excludePath, addition, "utf8");
    return true;
  } catch {
    return false;
  }
}
function discoverProjectMdFiles(workspaceRoot, cfg) {
  const root = path2.resolve(workspaceRoot);
  const found = /* @__PURE__ */ new Set();
  const addIfExists = (relPath) => {
    const normalized = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalized) return;
    const abs = path2.resolve(root, normalized);
    const rootCmp = process.platform === "win32" ? root.toLowerCase() : root;
    const absCmp = process.platform === "win32" ? abs.toLowerCase() : abs;
    if (absCmp !== rootCmp && !absCmp.startsWith(rootCmp + path2.sep)) return;
    try {
      if (fs2.existsSync(abs) && fs2.statSync(abs).isFile()) {
        found.add(normalized);
      }
    } catch {
    }
  };
  if (cfg.autoDiscoverMdFiles !== false) {
    const priorityCandidates = [
      ".eddy/rules.md",
      "CLAUDE.md",
      "AGENTS.md",
      "ARCHITECTURE.md",
      "CONTRIBUTING.md",
      "context.md",
      "README.md"
    ];
    for (const c of priorityCandidates) addIfExists(c);
    try {
      for (const entry of fs2.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!/\.md$/i.test(entry.name)) continue;
        if (/^(changelog|license|code_of_conduct)\.md$/i.test(entry.name)) continue;
        addIfExists(entry.name);
      }
    } catch {
    }
    const docsDir = path2.join(root, "docs");
    try {
      if (fs2.existsSync(docsDir) && fs2.statSync(docsDir).isDirectory()) {
        for (const entry of fs2.readdirSync(docsDir, { withFileTypes: true })) {
          if (entry.isFile() && /\.md$/i.test(entry.name)) {
            addIfExists(`docs/${entry.name}`);
          }
        }
      }
    } catch {
    }
  }
  for (const extra of cfg.projectMdFiles || []) {
    addIfExists(extra);
  }
  return Array.from(found).slice(0, 16);
}
function listInsightFiles(workspaceRoot, issueKey) {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  const dirAbs = path2.join(resolveInsightsRoot(workspaceRoot), ".insights", safeKey);
  if (!fs2.existsSync(dirAbs)) return [];
  try {
    const entries = fs2.readdirSync(dirAbs, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith(".")) continue;
      if (!/\.md$/i.test(entry.name)) continue;
      const abs = path2.join(dirAbs, entry.name);
      const st = fs2.statSync(abs);
      files.push({
        name: entry.name,
        relativePath: `${insightsRelBase(workspaceRoot)}/${safeKey}/${entry.name}`,
        size: st.size,
        mtimeMs: st.mtimeMs
      });
    }
    return files.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}
function getInsightsMetaPath(workspaceRoot, issueKey) {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  return path2.join(resolveInsightsRoot(workspaceRoot), ".insights", safeKey, ".meta.json");
}
function readInsightsMeta(workspaceRoot, issueKey) {
  const p = getInsightsMetaPath(workspaceRoot, issueKey);
  try {
    if (!fs2.existsSync(p)) return {};
    const parsed = JSON.parse(fs2.readFileSync(p, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function getInsightsState(workspaceRoot, issueKey) {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  const files = listInsightFiles(workspaceRoot, safeKey);
  const hasInsights = files.some((f) => f.name.toLowerCase() !== "00-jira-task.md");
  const meta = readInsightsMeta(workspaceRoot, safeKey);
  const approved = Boolean(hasInsights && meta.approved);
  return {
    issueKey: safeKey,
    insightsDir: `${insightsRelBase(workspaceRoot)}/${safeKey}`,
    files,
    hasInsights,
    approved,
    approvedAt: approved ? meta.approvedAt : void 0
  };
}
function setInsightsApproval(workspaceRoot, issueKey, approved) {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  const current = getInsightsState(workspaceRoot, safeKey);
  if (approved && !current.hasInsights) {
    throw new Error(
      `Nenhum arquivo de insight encontrado em .insights/${safeKey}/. Gere os insights antes de aprovar.`
    );
  }
  const metaPath = getInsightsMetaPath(workspaceRoot, safeKey);
  fs2.mkdirSync(path2.dirname(metaPath), { recursive: true });
  const nextMeta = {
    approved,
    approvedAt: approved ? (/* @__PURE__ */ new Date()).toISOString() : void 0
  };
  fs2.writeFileSync(metaPath, JSON.stringify(nextMeta, null, 2) + "\n", "utf8");
  const updated = getInsightsState(workspaceRoot, safeKey);
  const statusFilePath = path2.join(path2.dirname(metaPath), "status.json");
  const sharedStatus = {
    issueKey: safeKey,
    status: updated.approved ? "approved_for_dev" : "pending_review",
    canStartDevelopment: updated.approved,
    approved: updated.approved,
    approvedAt: updated.approvedAt || null,
    files: updated.files.map((f) => f.relPath),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  fs2.writeFileSync(statusFilePath, JSON.stringify(sharedStatus, null, 2) + "\n", "utf8");
  return updated;
}
function writeTaskSnapshot(workspaceRoot, issue) {
  const safeKey = sanitizeIssueKeyDir(issue.key);
  const dirAbs = path2.join(resolveInsightsRoot(workspaceRoot), ".insights", safeKey);
  fs2.mkdirSync(dirAbs, { recursive: true });
  const relPath = `${insightsRelBase(workspaceRoot)}/${safeKey}/00-jira-task.md`;
  const lines = [
    `# ${issue.key}: ${issue.summary}`,
    "",
    `> Snapshot gerado automaticamente pelo **EddyEditor** em ${(/* @__PURE__ */ new Date()).toISOString()}`,
    "",
    "## Metadados da Task",
    `- **Projeto:** ${issue.project.name} (${issue.project.key})`,
    `- **Chave:** ${issue.key}`,
    `- **Tipo:** ${issue.issueType?.name || "\u2014"}`,
    `- **Status:** ${issue.status.name}`,
    `- **Prioridade:** ${issue.priority?.name || "\u2014"}`,
    `- **Respons\xE1vel (Assignee):** ${issue.assignee?.displayName || "Unassigned"}`,
    `- **Relator (Reporter):** ${issue.reporter?.displayName || "\u2014"}`,
    `- **Sprint:** ${issue.sprint ? `${issue.sprint.name} (${issue.sprint.state})` : "\u2014"}`,
    `- **Story Points:** ${issue.storyPoints !== null && issue.storyPoints !== void 0 ? issue.storyPoints : "\u2014"}`,
    `- **Original Estimate:** ${issue.timeTracking?.originalEstimate || "\u2014"}`,
    ...issue.timeTracking?.remainingEstimate ? [`- **Remaining Estimate:** ${issue.timeTracking.remainingEstimate}`] : [],
    ...issue.timeTracking?.timeSpent ? [`- **Time Spent:** ${issue.timeTracking.timeSpent}`] : [],
    `- **Componentes:** ${issue.components.length > 0 ? issue.components.join(", ") : "\u2014"}`,
    `- **Labels:** ${issue.labels.length > 0 ? issue.labels.join(", ") : "\u2014"}`,
    `- **Fix Versions:** ${issue.fixVersions.length > 0 ? issue.fixVersions.join(", ") : "\u2014"}`,
    `- **URL Jira:** ${issue.browseUrl}`
  ];
  if (issue.parent) {
    lines.push(`- **Task Pai (Parent):** ${issue.parent.key} \u2014 ${issue.parent.summary} (${issue.parent.status || "\u2014"})`);
  }
  if (issue.git.isRepo) {
    lines.push(`- **Branch Git Atual:** \`${issue.git.currentBranch || "HEAD"}\``);
    lines.push(`- **Branch Vinculada:** ${issue.git.connectedBranch ? `\`${issue.git.connectedBranch}\`` : "Nenhuma"}`);
    lines.push(`- **Branch Sugerida:** \`${issue.git.suggestedBranchName}\``);
  }
  lines.push("", "## Descri\xE7\xE3o", "", issue.description?.trim() || "_Sem descri\xE7\xE3o informada no Jira._");
  if (issue.subtasks && issue.subtasks.length > 0) {
    lines.push("", "## Subtarefas");
    for (const st of issue.subtasks) {
      lines.push(`- **${st.key}** [${st.status || "\u2014"}]: ${st.summary}`);
    }
  }
  if (issue.comments.length > 0) {
    lines.push("", `## Coment\xE1rios (${issue.comments.length})`);
    for (const cm of issue.comments) {
      lines.push("", `### ${cm.author.displayName} \u2014 ${cm.created}`);
      lines.push(cm.body.trim() || "_Coment\xE1rio vazio._");
    }
  }
  if (issue.git.commits.length > 0) {
    lines.push("", "## Commits Locais Relacionados");
    for (const c of issue.git.commits) {
      lines.push(`- \`${c.shortHash}\` ${c.subject} (${c.authorName}, ${c.date})`);
    }
  }
  fs2.writeFileSync(path2.join(dirAbs, "00-jira-task.md"), lines.join("\n") + "\n", "utf8");
  return relPath;
}
function buildTeamStandardsSection(cfg, issue) {
  const baseBranch = cfg.baseBranch?.trim() || "develop";
  const branchPattern = cfg.branchPattern?.trim() || "feature/{ID-TASK}-{slug-curto}";
  const commitPattern = cfg.commitPattern?.trim() || "Conventional Commits -> feat({ID-TASK}): descri\xE7\xE3o imperativa em min\xFAsculo";
  const testCommand = cfg.testCommand?.trim() || "Detectar e executar a su\xEDte do projeto (ex: dotnet test / npm test / pytest)";
  const prTemplate = cfg.prTemplate?.trim() || "Resumo t\xE9cnico, motiva\xE7\xE3o, como testar e checklist de impacto";
  const reviewers = cfg.defaultReviewers?.trim();
  const lines = [
    "# Configura\xE7\xF5es e Padr\xF5es da Equipe",
    `- **Task Jira Alvo:** \`${issue.key}\` \u2014 ${issue.summary}`,
    `- **Branch Base:** \`${baseBranch}\``,
    `- **Padr\xE3o de Nome de Branch:** \`${branchPattern}\` (sugest\xE3o: \`${issue.git.suggestedBranchName}\`)`,
    `- **Padr\xE3o de Commit:** \`${commitPattern}\``,
    `- **Comando de Testes Unit\xE1rios/Integra\xE7\xE3o:** \`${testCommand}\``,
    `- **Template/Padr\xE3o de PR:** ${prTemplate}`
  ];
  if (reviewers) {
    lines.push(`- **Revisores Padr\xE3o de PR:** ${reviewers}`);
  }
  return lines.join("\n");
}
function buildContextFilesSection(insightsDir, snapshotFile, projectMdFiles, existingInsights) {
  const lines = [
    "# Arquivos de Contexto do Projeto & Task",
    `- **Snapshot Completo da Task Jira:** \`${snapshotFile}\``,
    `- **Pasta de Insights (n\xE3o trackeada no Git):** \`${insightsDir}/\``
  ];
  if (projectMdFiles.length > 0) {
    lines.push("- **Arquivos `.md` do Projeto (leia obrigatoriamente para seguir arquitetura, conven\xE7\xF5es e regras):**");
    for (const f of projectMdFiles) {
      lines.push(`  - \`${f}\``);
    }
  } else {
    lines.push("- **Arquivos `.md` do Projeto:** Inspecione quaisquer arquivos `.md` de documenta\xE7\xE3o/regras presentes no reposit\xF3rio.");
  }
  const extraInsights = existingInsights.filter((f) => f.name !== "00-jira-task.md");
  if (extraInsights.length > 0) {
    lines.push("- **Insights j\xE1 gerados para esta task:**");
    for (const f of extraInsights) {
      lines.push(`  - \`${f.relativePath}\``);
    }
  }
  return lines.join("\n");
}
function renderPromptTemplate(template, vars) {
  let out = template;
  for (const [token, value] of Object.entries(vars)) {
    out = out.split(token).join(value);
  }
  return out;
}
function buildWorkflowPrompt(mode, issue, cfg, insightsDir, snapshotFile, projectMdFiles, existingInsights) {
  const teamSection = buildTeamStandardsSection(cfg, issue);
  const ctxSection = buildContextFilesSection(insightsDir, snapshotFile, projectMdFiles, existingInsights);
  const extraInsights = existingInsights.filter((f) => f.name.toLowerCase() !== "00-jira-task.md");
  const vars = {
    "{{KEY}}": issue.key,
    "{{SUMMARY}}": issue.summary,
    "{{INSIGHTS_DIR}}": insightsDir,
    "{{SNAPSHOT_FILE}}": snapshotFile,
    "{{PROJECT_MD_FILES}}": projectMdFiles.map((f) => `- \`${f}\``).join("\n") || "(nenhum arquivo .md encontrado)",
    "{{EXISTING_INSIGHTS}}": extraInsights.map((f) => `- \`${f.relativePath}\``).join("\n") || "(nenhum ainda)",
    "{{TEAM_STANDARDS}}": teamSection,
    "{{CONTEXT_SECTION}}": ctxSection,
    "{{BASE_BRANCH}}": cfg.baseBranch?.trim() || "develop",
    "{{BRANCH_PATTERN}}": cfg.branchPattern?.trim() || "feature/{ID-TASK}-{slug-curto}",
    "{{SUGGESTED_BRANCH}}": issue.git.suggestedBranchName,
    "{{COMMIT_PATTERN}}": cfg.commitPattern?.trim() || "Conventional Commits -> feat({ID-TASK}): descri\xE7\xE3o imperativa em min\xFAsculo",
    "{{TEST_COMMAND}}": cfg.testCommand?.trim() || "dotnet test / npm test / pytest",
    "{{PR_TEMPLATE}}": cfg.prTemplate?.trim() || "Resumo t\xE9cnico, motiva\xE7\xE3o, como testar e checklist de impacto",
    "{{REVIEWERS}}": cfg.defaultReviewers?.trim() || "(conforme metadados do Jira)"
  };
  const promptFilePath = mode === "insights" ? (cfg.customInsightsPromptFile || "").trim() : (cfg.customDevelopPromptFile || "").trim();
  let fileTemplate = "";
  if (promptFilePath) {
    try {
      if (fs2.existsSync(promptFilePath)) {
        fileTemplate = fs2.readFileSync(promptFilePath, "utf8").trim();
      }
    } catch {
    }
  }
  const customTemplate = fileTemplate || (mode === "insights" ? (cfg.customInsightsPrompt || "").trim() : (cfg.customDevelopPrompt || "").trim());
  const template = customTemplate || (mode === "insights" ? DEFAULT_INSIGHTS_PROMPT_TEMPLATE : DEFAULT_DEVELOP_PROMPT_TEMPLATE);
  return renderPromptTemplate(template, vars);
}
function buildTerminalCliCommand(cliCommand, promptFileRel) {
  const cmd = (cliCommand || "").trim() || "claude";
  const base = path2.basename(cmd).toLowerCase().replace(/\.(exe|cmd|bat)$/i, "");
  const instruction = `Leia e execute rigorosamente o fluxo e as instru\xE7\xF5es descritas no arquivo ${promptFileRel}`;
  if (base === "agy" || base === "antigravity") {
    return `${cmd} "${instruction}"`;
  }
  if (base === "claude") {
    return `${cmd} "${instruction}"`;
  }
  if (base === "gemini") {
    return `${cmd} -i "${instruction}"`;
  }
  if (base === "codex") {
    return `${cmd} "${instruction}"`;
  }
  return `${cmd} "${instruction}"`;
}
function prepareJiraWorkflow(workspaceRoot, jiraConfig, issue, mode, opts = {}) {
  const safeKey = sanitizeIssueKeyDir(issue.key);
  const cfg = resolveWorkflowConfig(jiraConfig);
  const insightsDir = `${insightsRelBase(workspaceRoot)}/${safeKey}`;
  if (mode === "develop" && !opts.allowUnapprovedDevelop) {
    const state = getInsightsState(workspaceRoot, safeKey);
    if (!state.hasInsights) {
      throw new Error(
        `Gere os insights de ${safeKey} antes de executar "Desenvolver Task" (nenhum insight encontrado em ${insightsDir}/).`
      );
    }
    if (!state.approved) {
      throw new Error(
        `Os insights de ${safeKey} ainda n\xE3o foram aprovados. Marque "Insights aprovados" na se\xE7\xE3o Insights & Contexto antes de executar "Desenvolver Task".`
      );
    }
  }
  const gitExcluded = ensureInsightsGitExcluded(workspaceRoot);
  const snapshotFile = writeTaskSnapshot(workspaceRoot, issue);
  const projectMdFiles = discoverProjectMdFiles(workspaceRoot, cfg);
  const existingInsightFiles = listInsightFiles(workspaceRoot, safeKey);
  const prompt = buildWorkflowPrompt(
    mode,
    issue,
    cfg,
    insightsDir,
    snapshotFile,
    projectMdFiles,
    existingInsightFiles
  );
  const promptFileName = mode === "insights" ? ".prompt-insights.md" : ".prompt-develop.md";
  const terminalCwd = resolveInsightsRoot(workspaceRoot);
  const dirAbs = path2.join(terminalCwd, ".insights", safeKey);
  fs2.writeFileSync(path2.join(dirAbs, promptFileName), prompt + "\n", "utf8");
  const promptFileFromCwd = `.insights/${safeKey}/${promptFileName}`;
  const baseCommand = buildTerminalCliCommand(cfg.cliCommand, promptFileFromCwd);
  const needsCd = path2.resolve(terminalCwd).toLowerCase() !== path2.resolve(workspaceRoot).toLowerCase();
  const terminalCommand = needsCd ? `cd "${terminalCwd}"; ${baseCommand}` : baseCommand;
  return {
    ok: true,
    mode,
    issueKey: safeKey,
    insightsDir,
    snapshotFile,
    gitExcluded,
    projectMdFiles,
    existingInsightFiles,
    prompt,
    chatTitle: mode === "insights" ? `Insights: ${safeKey}` : `Dev: ${safeKey}`,
    runnerMode: cfg.runnerMode || "ai-chat",
    aiProfileId: cfg.aiProfileId || "",
    cliCommand: cfg.cliCommand || "",
    terminalCommand,
    terminalCwd
  };
}

// plugins/eddy-plugin-jira/src/server/jiraCli.ts
function parseSubArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== void 0 && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg.startsWith("-") && arg.length === 2) {
      const key = arg.slice(1);
      const next = argv[i + 1];
      if (next !== void 0 && !next.startsWith("-")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}
function flagStr(flags, ...names) {
  for (const n of names) {
    const v = flags[n];
    if (typeof v === "string") return v;
  }
  return void 0;
}
function flagBool(flags, ...names) {
  for (const n of names) {
    const v = flags[n];
    if (v === true || v === "true" || v === "1") return true;
  }
  return false;
}
function splitCsv(raw) {
  if (raw === void 0) return void 0;
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}
function padRight(text, width) {
  if (text.length >= width) return text.slice(0, Math.max(1, width - 1)) + "\u2026";
  return text + " ".repeat(width - text.length);
}
function printJiraHelp() {
  console.log(`
Eddy Jira CLI \u2014 Interact with Jira directly from the terminal (with encrypted token storage & permission checks)

Usage:
  eddy jira <action> [arguments] [options]

Configuration & Diagnostics:
  eddy jira config [--url <url>] [--type auto|server|cloud] [--auth pat|basic]
                   [--email <email>] [--project <KEY>] [--jql <jql>] [--branch-prefix <prefix>]
                   [--token <token>] [--clear-token] [--read-only | --allow-writes]
                   [--scope global|workspace]
  eddy jira test                      Test Jira connection, encrypted vault status & permissions (alias: status)
  eddy jira me                        Show authenticated Jira user profile
  eddy jira permissions [KEY] [--project|-p <KEY>] [--issue|-i <KEY>] (alias: perms)
                                      Check granted Jira permissions for your account
  eddy jira projects                  List accessible Jira projects

Reading Issues:
  eddy jira list [--mine|-m] [--open|-o] [--sprint|-s] [--project|-p <KEY>]
                 [--search|-q <text>] [--jql <jql>] [--limit|-n <n>] (alias: ls)
  eddy jira search <jql> [--limit|-n <n>]
  eddy jira view <KEY>                Show issue details, description, metadata, transitions, Git link & comments (aliases: get, show)
  eddy jira transitions <KEY>         List available workflow transitions for an issue

Actions (verified against Jira user permissions before executing):
  eddy jira create [--project|-p <KEY>] [--summary|-s <text>] [--type|-t Task] [--description|-d <text>]
                   [--priority <name>] [--assignee|-a <user>] [--points <n>]
                   [--estimate <val>] [--labels|-l a,b] [--components|-c a,b] [--fix-versions a,b]
  eddy jira update <KEY> [--summary|-s <text>] [--description|-d <text>] [--priority <name>]
                   [--assignee|-a <user|me|unassigned>] [--points <n>]
                   [--estimate <val>] [--remaining <val>] [--labels|-l a,b]
                   [--components|-c a,b] [--fix-versions a,b] [--transition <status|id>] (alias: edit)
  eddy jira transition <KEY> <status-or-id> [--to <status>]  (alias: move)
  eddy jira comment <KEY> <text> [--body|-m <text>]          Add a comment to an issue
  eddy jira worklog <KEY> [timeSpent] [--time|-t <val>] [--comment|-m "<text>"]
                    [--started <iso>] [--adjust auto|leave|new] [--new-estimate <val>] (alias: log-work)
  eddy jira assign <KEY> <user|me|unassigned> [--to <user>]  Assign an issue

Git, AI Insights & Browser:
  eddy jira insights <KEY> [--develop]        Prepare untracked .insights/<KEY>/ snapshot & AI prompt
  eddy jira approve-insights <KEY> [--revoke] Approve (or revoke) insights for "Desenvolver Task"
  eddy jira develop <KEY> [--force]           Prepare full Dev workflow (requires approved insights)
  eddy jira link-branch <KEY> [--name|-b <branch>] [--new|-c] [--from <base>] (alias: branch)
  eddy jira open <KEY>                        Open issue in your browser

Global Options:
  --json                              Output structured JSON for scripts / AI agents
  -h, --help                          Show this help
`.trim());
}
async function runJiraCli(argv) {
  const action = (argv[0] || "help").toLowerCase();
  const rest = argv.slice(1);
  const { positional, flags } = parseSubArgs(rest);
  const asJson = flagBool(flags, "json");
  if (action === "help" || action === "-h" || action === "--help" || flagBool(flags, "help", "h")) {
    printJiraHelp();
    return 0;
  }
  const workspaceRoot = path3.resolve(getServerBridgeContext().workspaceRoot || process.cwd());
  try {
    if (action === "config") {
      const scope = flagStr(flags, "scope") === "workspace" ? "workspace" : "global";
      const paths = getServerBridgeContext().host.getConfigPaths?.() || { global: "~/.eddy/config.json", workspace: ".eddy/config.json" };
      const jiraPatch = {};
      const url = flagStr(flags, "url", "base-url");
      if (url !== void 0) jiraPatch.baseUrl = normalizeBaseUrl(url);
      const instType = flagStr(flags, "type", "instance-type");
      if (instType === "auto" || instType === "server" || instType === "cloud") {
        jiraPatch.instanceType = instType;
      }
      const authType = flagStr(flags, "auth", "auth-type");
      if (authType === "pat" || authType === "basic") {
        jiraPatch.authType = authType;
      }
      const email = flagStr(flags, "email");
      if (email !== void 0) jiraPatch.email = email.trim();
      const project = flagStr(flags, "project", "default-project");
      if (project !== void 0) jiraPatch.defaultProject = project.trim().toUpperCase();
      const jql = flagStr(flags, "jql", "default-jql");
      if (jql !== void 0) jiraPatch.defaultJql = jql.trim();
      const branchPrefix = flagStr(flags, "branch-prefix");
      if (branchPrefix !== void 0) jiraPatch.branchPrefix = branchPrefix;
      if (flagBool(flags, "read-only")) jiraPatch.allowWriteActions = false;
      if (flagBool(flags, "allow-writes")) jiraPatch.allowWriteActions = true;
      const token = flagStr(flags, "token");
      const clearToken = flagBool(flags, "clear-token");
      if (clearToken) {
        clearJiraTokenSecret();
      } else if (token !== void 0) {
        setJiraTokenSecret(token);
      }
      if (Object.keys(jiraPatch).length > 0) {
        saveEddyConfig(scope, { jira: jiraPatch });
      }
      const finalCfg = loadEddyConfig();
      const finalJira = normalizeJiraConfig(finalCfg.jira);
      const vault = getVaultInfo();
      const summary = {
        ok: true,
        scope,
        configFile: scope === "global" ? paths.global : paths.workspace,
        jira: finalJira,
        tokenStoredEncrypted: Boolean(token && !clearToken) || vault.entryCount > 0,
        vault: {
          encrypted: vault.encrypted,
          algorithm: vault.algorithm,
          keyProtection: vault.keyProtection,
          path: vault.path
        }
      };
      if (asJson) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(`[eddy jira] Configuration updated (${scope}: ${summary.configFile})`);
        console.log(`  Base URL     : ${finalJira.baseUrl || "(not set)"}`);
        console.log(`  Instance     : ${finalJira.instanceType} \xB7 Auth: ${finalJira.authType}`);
        console.log(`  Project      : ${finalJira.defaultProject || "(all)"}`);
        console.log(`  Write Actions: ${finalJira.allowWriteActions ? "enabled" : "read-only"}`);
        console.log(`  Secrets Vault: ${vault.path} (encrypted: ${vault.algorithm} + ${vault.keyProtection})`);
      }
      return 0;
    }
    const config = loadEddyConfig();
    const jira = new JiraService(workspaceRoot, config);
    if (action === "test" || action === "status") {
      const status = await jira.getStatusSnapshot(true);
      if (asJson) {
        console.log(JSON.stringify(status, null, 2));
        return status.connected ? 0 : 1;
      }
      console.log(`[eddy jira] Connection Status`);
      console.log(`  URL          : ${status.baseUrl || "(not configured)"}`);
      console.log(`  Connected    : ${status.connected ? "YES \u2713" : "NO \u2717"}`);
      console.log(`  Vault        : encrypted (${status.vault.algorithm} / ${status.vault.keyProtection})`);
      console.log(`  Token Source : ${status.tokenSource}`);
      if (status.serverInfo) {
        console.log(`  Server       : ${status.serverInfo.serverTitle} ${status.serverInfo.version} (${status.serverInfo.deploymentType})`);
      }
      if (status.user) {
        console.log(`  User         : ${status.user.displayName} (${status.user.name})`);
      }
      if (status.permissions) {
        const granted = Object.entries(status.permissions).filter(([, v]) => v).map(([k]) => k);
        console.log(`  Permissions  : ${granted.join(", ") || "(none)"}`);
      }
      if (status.error) {
        console.error(`  Error        : ${status.error}`);
      }
      return status.connected ? 0 : 1;
    }
    if (action === "me") {
      const me = await jira.getMe();
      if (asJson) {
        console.log(JSON.stringify(me, null, 2));
      } else {
        console.log(`${me.displayName} (@${me.name})${me.emailAddress ? ` <${me.emailAddress}>` : ""}`);
      }
      return 0;
    }
    if (action === "permissions" || action === "perms") {
      const projectKey = flagStr(flags, "project", "p");
      const issueKey = flagStr(flags, "issue", "i") || positional[0];
      const perms = await jira.getPermissions({ projectKey, issueKey });
      if (asJson) {
        console.log(JSON.stringify({ projectKey, issueKey, permissions: perms }, null, 2));
      } else {
        const scopeLabel = issueKey ? `issue ${issueKey}` : projectKey ? `project ${projectKey}` : "global/default";
        console.log(`Jira Permissions (${scopeLabel}):`);
        for (const [k, v] of Object.entries(perms)) {
          console.log(`  ${v ? "\u2713" : "\u2717"} ${k}`);
        }
      }
      return 0;
    }
    if (action === "projects") {
      const projects = await jira.listProjects();
      if (asJson) {
        console.log(JSON.stringify(projects, null, 2));
      } else if (projects.length === 0) {
        console.log("No accessible projects found.");
      } else {
        console.log(`Projects (${projects.length}):`);
        for (const p of projects) {
          console.log(`  ${padRight(p.key, 12)} ${p.name}`);
        }
      }
      return 0;
    }
    if (action === "list" || action === "ls" || action === "search") {
      const jql = action === "search" ? positional.join(" ") || flagStr(flags, "jql") : flagStr(flags, "jql");
      const limitStr = flagStr(flags, "limit", "max", "n");
      const result = await jira.searchIssues({
        jql,
        query: flagStr(flags, "search", "q"),
        assignedToMe: flagBool(flags, "mine", "m") || !jql && !flagStr(flags, "project", "p") && !flagStr(flags, "search", "q"),
        openOnly: flagBool(flags, "open", "o"),
        activeSprint: flagBool(flags, "sprint", "s"),
        projectKey: flagStr(flags, "project", "p"),
        maxResults: limitStr ? Number(limitStr) : void 0
      });
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`JQL: ${result.jql}`);
        console.log(`Showing ${result.issues.length} of ${result.total} issue(s):
`);
        if (result.issues.length === 0) {
          console.log("  (no matching issues)");
        } else {
          for (const iss of result.issues) {
            const prio = iss.priority?.name || "-";
            const assignee = iss.assignee?.displayName || "Unassigned";
            console.log(
              `  ${padRight(iss.key, 13)} ${padRight(`[${iss.status.name}]`, 18)} ${padRight(prio, 10)} ${padRight(iss.summary, 58)} (${assignee})`
            );
          }
        }
      }
      return 0;
    }
    if (action === "view" || action === "get" || action === "show") {
      const key = positional[0];
      if (!key) {
        console.error("Usage: eddy jira view <ISSUE-KEY>");
        return 1;
      }
      const detail = await jira.getIssue(key);
      if (asJson) {
        console.log(JSON.stringify(detail, null, 2));
      } else {
        console.log(`${detail.project.name} (${detail.project.key}) / ${detail.key}`);
        console.log(`${detail.summary}`);
        console.log("\u2500".repeat(72));
        console.log(`  Status       : ${detail.status.name}`);
        console.log(`  Priority     : ${detail.priority?.name || "-"}`);
        console.log(`  Type         : ${detail.issueType?.name || "-"}`);
        console.log(`  Assignee     : ${detail.assignee?.displayName || "Unassigned"}`);
        console.log(`  Reporter     : ${detail.reporter?.displayName || "-"}`);
        if (detail.sprint) console.log(`  Sprint       : ${detail.sprint.name} (${detail.sprint.state})`);
        if (detail.storyPoints !== null && detail.storyPoints !== void 0) {
          console.log(`  Story Points : ${detail.storyPoints}`);
        }
        if (detail.timeTracking?.originalEstimate) {
          const extras = [];
          if (detail.timeTracking.remainingEstimate) extras.push(`Remaining: ${detail.timeTracking.remainingEstimate}`);
          if (detail.timeTracking.timeSpent) extras.push(`Spent: ${detail.timeTracking.timeSpent}`);
          console.log(`  Orig Estimate: ${detail.timeTracking.originalEstimate}${extras.length ? ` (${extras.join(" \xB7 ")})` : ""}`);
        }
        if (detail.labels.length > 0) console.log(`  Labels       : ${detail.labels.join(", ")}`);
        if (detail.components.length > 0) console.log(`  Components   : ${detail.components.join(", ")}`);
        if (detail.fixVersions.length > 0) console.log(`  Fix Versions : ${detail.fixVersions.join(", ")}`);
        console.log(`  URL          : ${detail.browseUrl}`);
        if (detail.git.isRepo) {
          console.log(`  Git Branch   : ${detail.git.connectedBranch || "(not linked)"}  (suggested: ${detail.git.suggestedBranchName})`);
          for (const c of detail.git.commits.slice(0, 3)) {
            console.log(`    Commit     : [${c.shortHash}] ${c.subject} (${c.date})`);
          }
        }
        console.log("\nDescription:");
        console.log(detail.description.trim() || "(no description)");
        if (detail.transitions.length > 0) {
          console.log(`
Available Transitions: ${detail.transitions.map((t) => `${t.name} (${t.id})`).join(" | ")}`);
        }
        if (detail.comments.length > 0) {
          console.log(`
Comments (${detail.comments.length}):`);
          for (const cm of detail.comments.slice(-5)) {
            console.log(`  \u2022 ${cm.author.displayName} (${cm.created.slice(0, 16).replace("T", " ")}):`);
            console.log(`    ${cm.body.trim().replace(/\r?\n/g, "\n    ")}`);
          }
        }
      }
      return 0;
    }
    if (action === "transitions") {
      const key = positional[0];
      if (!key) {
        console.error("Usage: eddy jira transitions <ISSUE-KEY>");
        return 1;
      }
      const transitions = await jira.getTransitions(key);
      if (asJson) {
        console.log(JSON.stringify(transitions, null, 2));
      } else {
        console.log(`Available transitions for ${key.toUpperCase()}:`);
        for (const t of transitions) {
          console.log(`  ${padRight(t.id, 8)} ${padRight(t.name, 26)} \u2192 ${t.to.name}`);
        }
      }
      return 0;
    }
    if (action === "create") {
      const projectKey = flagStr(flags, "project", "p") || config.jira.defaultProject;
      const summary = flagStr(flags, "summary", "s") || positional.join(" ");
      if (!projectKey || !summary) {
        console.error('Usage: eddy jira create --project <KEY> --summary "<text>" [--type Task] [--description "..."] [--priority High]');
        return 1;
      }
      const pointsStr = flagStr(flags, "points", "story-points");
      const created = await jira.createIssue({
        projectKey,
        summary,
        issueType: flagStr(flags, "type", "t") || "Task",
        description: flagStr(flags, "description", "d"),
        priority: flagStr(flags, "priority"),
        assignee: flagStr(flags, "assignee", "a"),
        storyPoints: pointsStr !== void 0 ? Number(pointsStr) : null,
        originalEstimate: flagStr(flags, "estimate", "original-estimate"),
        labels: splitCsv(flagStr(flags, "labels", "l")),
        components: splitCsv(flagStr(flags, "components", "c")),
        fixVersions: splitCsv(flagStr(flags, "fix-versions", "versions"))
      });
      if (asJson) {
        console.log(JSON.stringify({ ok: true, ...created }, null, 2));
      } else {
        console.log(`[eddy jira] Created ${created.key}: ${created.browseUrl}`);
      }
      return 0;
    }
    if (action === "update" || action === "edit") {
      const key = positional[0];
      if (!key) {
        console.error('Usage: eddy jira update <ISSUE-KEY> [--summary "..."] [--description "..."] [--priority High] [--assignee me] [--points 3] [--transition "In Progress"]');
        return 1;
      }
      const pointsStr = flagStr(flags, "points", "story-points");
      const updated = await jira.updateIssue(key, {
        summary: flagStr(flags, "summary", "s"),
        description: flagStr(flags, "description", "d"),
        priority: flagStr(flags, "priority"),
        assignee: flagStr(flags, "assignee", "a"),
        storyPoints: pointsStr !== void 0 ? pointsStr === "" ? null : Number(pointsStr) : void 0,
        originalEstimate: flagStr(flags, "estimate", "original-estimate"),
        remainingEstimate: flagStr(flags, "remaining", "remaining-estimate"),
        labels: splitCsv(flagStr(flags, "labels", "l")),
        components: splitCsv(flagStr(flags, "components", "c")),
        fixVersions: splitCsv(flagStr(flags, "fix-versions", "versions")),
        transitionId: flagStr(flags, "transition", "status")
      });
      if (asJson) {
        console.log(JSON.stringify({ ok: true, issue: updated }, null, 2));
      } else {
        console.log(`[eddy jira] Updated ${updated.key} [${updated.status.name}]: ${updated.summary}`);
      }
      return 0;
    }
    if (action === "transition" || action === "move") {
      const key = positional[0];
      const target = positional.slice(1).join(" ") || flagStr(flags, "to", "status");
      if (!key || !target) {
        console.error('Usage: eddy jira transition <ISSUE-KEY> "<Status Name or ID>"');
        return 1;
      }
      const matched = await jira.transitionIssue(key, target);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, key: key.toUpperCase(), transition: matched }, null, 2));
      } else {
        console.log(`[eddy jira] Transitioned ${key.toUpperCase()} \u2192 ${matched.to.name} (${matched.name})`);
      }
      return 0;
    }
    if (action === "comment") {
      const key = positional[0];
      const body = flagStr(flags, "body", "message", "m") || positional.slice(1).join(" ");
      if (!key || !body) {
        console.error('Usage: eddy jira comment <ISSUE-KEY> "<comment text>"');
        return 1;
      }
      const cm = await jira.addComment(key, body);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, comment: cm }, null, 2));
      } else {
        console.log(`[eddy jira] Comment posted on ${key.toUpperCase()} (id: ${cm.id})`);
      }
      return 0;
    }
    if (action === "assign") {
      const key = positional[0];
      const assignee = positional[1] || flagStr(flags, "to", "user");
      if (!key || !assignee) {
        console.error("Usage: eddy jira assign <ISSUE-KEY> <username|me|unassigned>");
        return 1;
      }
      await jira.assignIssue(key, assignee);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, key: key.toUpperCase(), assignee }, null, 2));
      } else {
        console.log(`[eddy jira] Assigned ${key.toUpperCase()} \u2192 ${assignee}`);
      }
      return 0;
    }
    if (action === "worklog" || action === "log-work") {
      const key = positional[0];
      const timeSpent = flagStr(flags, "time", "spent", "t") || positional[1];
      if (!key || !timeSpent) {
        console.error('Usage: eddy jira worklog <ISSUE-KEY> <timeSpent> [--comment "..."] [--adjust auto|leave|new] [--new-estimate <val>]');
        return 1;
      }
      const adjustRaw = flagStr(flags, "adjust", "adjust-estimate");
      const adjustEstimate = adjustRaw === "auto" || adjustRaw === "leave" || adjustRaw === "new" ? adjustRaw : void 0;
      const wl = await jira.addWorklog(key, {
        timeSpent,
        comment: flagStr(flags, "comment", "m", "message"),
        started: flagStr(flags, "started"),
        adjustEstimate,
        newEstimate: flagStr(flags, "new-estimate")
      });
      if (asJson) {
        console.log(JSON.stringify({ ok: true, worklog: wl }, null, 2));
      } else {
        console.log(`[eddy jira] Logged ${wl.timeSpent} on ${key.toUpperCase()} (id: ${wl.id})`);
      }
      return 0;
    }
    if (action === "approve-insights") {
      const key = positional[0];
      if (!key) {
        console.error("Usage: eddy jira approve-insights <ISSUE-KEY> [--revoke]");
        return 1;
      }
      const approved = !flagBool(flags, "revoke");
      const st = setInsightsApproval(workspaceRoot, key, approved);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, ...st }, null, 2));
      } else {
        console.log(
          `[eddy jira] Insights for ${st.issueKey}: ${st.approved ? "APPROVED \u2713" : "NOT APPROVED"}`
        );
      }
      return 0;
    }
    if (action === "insights" || action === "develop") {
      const key = positional[0];
      if (!key) {
        console.error(`Usage: eddy jira ${action} <ISSUE-KEY>`);
        return 1;
      }
      const mode = action === "develop" || flagBool(flags, "develop") ? "develop" : "insights";
      const detail = await jira.getIssue(key);
      const prepared = prepareJiraWorkflow(workspaceRoot, jira.getConfig(), detail, mode, {
        allowUnapprovedDevelop: flagBool(flags, "force")
      });
      if (asJson) {
        console.log(JSON.stringify(prepared, null, 2));
      } else {
        console.log(`[eddy jira] Prepared ${mode} workspace for ${prepared.issueKey}`);
        console.log(`  Insights Dir   : ${prepared.insightsDir} (git excluded: ${prepared.gitExcluded ? "yes" : "no"})`);
        console.log(`  Task Snapshot  : ${prepared.snapshotFile}`);
        console.log(`  Project .md    : ${prepared.projectMdFiles.join(", ") || "(none found)"}`);
        console.log(`  Terminal Cmd   : ${prepared.terminalCommand}`);
      }
      return 0;
    }
    if (action === "link-branch" || action === "branch") {
      const key = positional[0];
      if (!key) {
        console.error("Usage: eddy jira link-branch <ISSUE-KEY> [--name <branch>] [--new]");
        return 1;
      }
      const res = await jira.linkBranch(key, {
        branchName: flagStr(flags, "name", "b"),
        createNew: flagBool(flags, "new", "c") ? true : void 0,
        startPoint: flagStr(flags, "from", "start")
      });
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.ok) {
        console.log(`[eddy jira] ${res.created ? "Created & switched to" : "Switched to"} branch: ${res.branchName}`);
      } else {
        console.error(`[eddy jira] Branch operation failed: ${res.summary || res.stderr}`);
      }
      return res.ok ? 0 : 1;
    }
    if (action === "open") {
      const key = positional[0];
      if (!key) {
        console.error("Usage: eddy jira open <ISSUE-KEY>");
        return 1;
      }
      const base = normalizeBaseUrl(jira.getConfig().baseUrl);
      if (!base) {
        console.error("[eddy jira] Jira Base URL is not configured.");
        return 1;
      }
      const url = `${base}/browse/${encodeURIComponent(key.trim().toUpperCase())}`;
      openInBrowser(url);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, url }, null, 2));
      } else {
        console.log(`[eddy jira] Opening ${url}`);
      }
      return 0;
    }
    console.error(`[eddy jira] Unknown action: "${action}". Run "eddy jira help" to see available actions.`);
    return 1;
  } catch (err) {
    if (asJson) {
      console.error(
        JSON.stringify(
          {
            ok: false,
            code: err instanceof JiraApiError ? err.code : "JIRA_ERROR",
            permission: err instanceof JiraPermissionError ? err.permission : void 0,
            error: err.message
          },
          null,
          2
        )
      );
    } else {
      console.error(`[eddy jira] Error: ${err.message}`);
    }
    return 1;
  }
}

// plugins/eddy-plugin-jira/src/cliEntry.ts
async function run(ctx) {
  setServerBridgeContext(ctx);
  return runJiraCli(ctx.args || []);
}
export {
  run
};
