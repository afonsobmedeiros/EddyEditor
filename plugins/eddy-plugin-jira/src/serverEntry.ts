import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JiraCreateIssueInput, JiraUpdateIssueInput } from './jiraTypes.js';
import {
  getDefaultWorkflowTemplates,
  getInsightsState,
  prepareJiraWorkflow,
  setInsightsApproval,
} from './server/jiraInsights.js';
import {
  clearJiraTokenSecret,
  JiraApiError,
  JiraService,
  normalizeBaseUrl,
  setJiraTokenSecret,
  type JiraConnectionOverride,
} from './server/jiraService.js';
import {
  getVaultInfo,
  openInBrowser,
  setServerBridgeContext,
  type ServerBridgeContext,
} from './server/runtimeBridge.js';

interface PluginServerCtx extends ServerBridgeContext {
  pluginId: string;
  provideService: (api: unknown) => void;
  registerRoute: (
    method: string,
    subPath: string,
    handler: (req: {
      method: string;
      path: string;
      params: Record<string, string>;
      query: Record<string, string>;
      body: Record<string, unknown>;
      res: { writeHead: (s: number, h: Record<string, string>) => void; end: (b: string) => void };
    }) => Promise<unknown> | unknown,
  ) => void;
  log: (...args: unknown[]) => void;
}

function sendStatus(res: { writeHead: (s: number, h: Record<string, string>) => void; end: (b: string) => void }, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function wrap(
  fn: (req: {
    params: Record<string, string>;
    query: Record<string, string>;
    body: Record<string, unknown>;
    res: { writeHead: (s: number, h: Record<string, string>) => void; end: (b: string) => void };
  }) => Promise<unknown> | unknown,
) {
  return async (req: {
    params: Record<string, string>;
    query: Record<string, string>;
    body: Record<string, unknown>;
    res: { writeHead: (s: number, h: Record<string, string>) => void; end: (b: string) => void };
  }) => {
    try {
      return await fn(req);
    } catch (err) {
      if (err instanceof JiraApiError) {
        sendStatus(req.res, err.statusCode, { ok: false, code: err.code, error: err.message });
        return;
      }
      sendStatus(req.res, 400, { ok: false, error: (err as Error).message });
    }
  };
}

export async function activate(ctx: PluginServerCtx) {
  setServerBridgeContext(ctx);
  const getJira = () => new JiraService(ctx.workspaceRoot, ctx.host.getEddyConfig(), ctx.host.git);

  // Provide clean inter-plugin service API for dependent plugins (like jira-github-bridge!)
  ctx.provideService({
    getConfig: () => getJira().getConfig(),
    getStatus: (verify = false) => getJira().getStatusSnapshot(verify),
    getIssue: (key: string) => getJira().getIssue(key),
    searchIssues: (jql?: string, maxResults?: number) => getJira().searchIssues({ jql, maxResults }),
    getSubtasks: async (key: string) => {
      const detail = await getJira().getIssue(key);
      return detail.subtasks || [];
    },
    getIssueUrl: (key: string) => {
      const base = normalizeBaseUrl(getJira().getConfig().baseUrl);
      return base ? `${base}/browse/${encodeURIComponent(key)}` : '';
    },
  });

  ctx.registerRoute('GET', '/status', wrap(({ query }) => {
    const verify = query.verify === '1' || query.verify === 'true';
    return getJira().getStatusSnapshot(verify);
  }));

  ctx.registerRoute('POST', '/prompt-file', wrap(({ body }) => {
    const kind = body.kind === 'develop' ? 'develop' : 'insights';
    const action = body.action === 'loadDefault' || body.action === 'reset' ? body.action : 'open';
    const customPath = typeof body.filePath === 'string' ? body.filePath.trim() : '';
    const inlineFallback = typeof body.inlineFallback === 'string' ? body.inlineFallback : '';
    const defaultName = kind === 'insights' ? 'jira-insights-prompt.md' : 'jira-develop-prompt.md';
    const filePath = path.resolve(customPath || path.join(os.homedir(), '.eddy', defaultName));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    const defaults = getDefaultWorkflowTemplates();
    const defaultText = kind === 'insights' ? defaults.insightsTemplate : defaults.developTemplate;

    if (action === 'reset') {
      if (fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, '', 'utf8');
      }
      return { ok: true, filePath, openPath: `ext:${filePath}`, created: false };
    }

    let created = false;
    if (action === 'loadDefault') {
      fs.writeFileSync(filePath, `${defaultText}\n`, 'utf8');
    } else if (!fs.existsSync(filePath) || fs.readFileSync(filePath, 'utf8').trim() === '') {
      const initial = inlineFallback.trim() || defaultText;
      fs.writeFileSync(filePath, `${initial}\n`, 'utf8');
      created = true;
    }

    return { ok: true, filePath, openPath: `ext:${filePath}`, created };
  }));

  ctx.registerRoute('PUT', '/secret', wrap(({ body }) => {
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!token) clearJiraTokenSecret();
    else setJiraTokenSecret(token);
    const vault = getVaultInfo();
    return {
      ok: true,
      hasToken: Boolean(token),
      vault: {
        encrypted: vault.encrypted,
        algorithm: vault.algorithm,
        keyProtection: vault.keyProtection,
        path: vault.path,
      },
    };
  }));

  ctx.registerRoute('POST', '/test', wrap(({ body }) => {
    const override: JiraConnectionOverride = {
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      instanceType:
        body.instanceType === 'server' || body.instanceType === 'cloud' || body.instanceType === 'auto'
          ? body.instanceType
          : undefined,
      authType: body.authType === 'pat' || body.authType === 'basic' ? body.authType : undefined,
      email: typeof body.email === 'string' ? body.email : undefined,
      token: typeof body.token === 'string' && body.token.trim() ? body.token.trim() : undefined,
    };
    return getJira().getStatusSnapshot(true, override);
  }));

  ctx.registerRoute('GET', '/issues', wrap(({ query }) => {
    return getJira().searchIssues({
      jql: query.jql || undefined,
      query: query.q || undefined,
      assignedToMe: query.mine === '1' || query.mine === 'true',
      teamScope: query.team === '1' || query.team === 'true',
      openOnly: query.open === '1' || query.open === 'true',
      activeSprint: query.sprint === '1' || query.sprint === 'true',
      sprintId: query.sprintId ? Number(query.sprintId) : undefined,
      statusName: query.status || undefined,
      projectKey: query.project || undefined,
      maxResults: query.maxResults ? Number(query.maxResults) : undefined,
    });
  }));

  ctx.registerRoute('GET', '/inbox', wrap(() => getJira().getMyInbox()));

  ctx.registerRoute('GET', '/projects', wrap(async () => {
    const projects = await getJira().listProjects();
    return { projects };
  }));

  ctx.registerRoute('GET', '/priorities', wrap(async () => {
    const priorities = await getJira().getPriorities();
    return { priorities };
  }));

  ctx.registerRoute('GET', '/statuses', wrap(async (req) => {
    const projectKey = req.query.get('projectKey') || undefined;
    const statuses = await getJira().getProjectStatuses(projectKey);
    return { statuses };
  }));

  ctx.registerRoute('GET', '/boards', wrap(async (req) => {
    const projectKey = req.query.get('projectKey') || undefined;
    const name = req.query.get('name') || undefined;
    const boards = await getJira().listBoards({ projectKey, name });
    return { boards };
  }));

  ctx.registerRoute('GET', '/board/:id/config', wrap(async ({ params }) => {
    const boardId = Number(params.id);
    if (!Number.isFinite(boardId) || boardId <= 0) throw new Error('Invalid board ID');
    return getJira().getBoardConfiguration(boardId);
  }));

  ctx.registerRoute('GET', '/board/:id/sprints', wrap(async ({ params }) => {
    const boardId = Number(params.id);
    if (!Number.isFinite(boardId) || boardId <= 0) throw new Error('Invalid board ID');
    const sprints = await getJira().getBoardSprints(boardId);
    return { sprints };
  }));

  ctx.registerRoute('GET', '/board/:id/issues', wrap(async ({ params, query }) => {
    const boardId = Number(params.id);
    if (!Number.isFinite(boardId) || boardId <= 0) throw new Error('Invalid board ID');
    return getJira().getBoardIssues(boardId, {
      assignedToMe: query.mine === '1' || query.mine === 'true',
      activeSprint: query.sprint === '1' || query.sprint === 'true',
      sprintId: query.sprintId ? Number(query.sprintId) : undefined,
      statusName: query.status || undefined,
      query: query.q || undefined,
      maxResults: query.maxResults ? Number(query.maxResults) : undefined,
    });
  }));

  ctx.registerRoute('GET', '/users', wrap(async ({ query }) => {
    const users = await getJira().searchUsers(query.q || '', query.projectKey || query.project || undefined);
    return { users };
  }));

  ctx.registerRoute('GET', '/meta', wrap(({ query }) => {
    const projectKey = query.projectKey || query.project || '';
    if (!projectKey) throw new Error('projectKey is required');
    return getJira().getProjectMeta(projectKey);
  }));

  ctx.registerRoute('GET', '/workflow/templates', wrap(() => getDefaultWorkflowTemplates()));

  ctx.registerRoute('POST', '/issue', wrap(async ({ body, res }) => {
    const input: JiraCreateIssueInput = {
      projectKey: String(body.projectKey || ''),
      issueType: String(body.issueType || 'Task'),
      summary: String(body.summary || ''),
      description: typeof body.description === 'string' ? body.description : undefined,
      priority: typeof body.priority === 'string' ? body.priority : undefined,
      assignee: typeof body.assignee === 'string' ? body.assignee : undefined,
      labels: Array.isArray(body.labels) ? body.labels.map(String) : undefined,
      components: Array.isArray(body.components) ? body.components.map(String) : undefined,
      fixVersions: Array.isArray(body.fixVersions) ? body.fixVersions.map(String) : undefined,
      storyPoints: typeof body.storyPoints === 'number' ? body.storyPoints : undefined,
      originalEstimate: typeof body.originalEstimate === 'string' ? body.originalEstimate : undefined,
    };
    const created = await getJira().createIssue(input);
    sendStatus(res, 201, { ok: true, ...created });
  }));

  ctx.registerRoute('GET', '/issue/:key', wrap(({ params }) => {
    return getJira().getIssue(params.key);
  }));

  ctx.registerRoute('PUT', '/issue/:key', wrap(async ({ params, body }) => {
    const patch: JiraUpdateIssueInput = {
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      priority: typeof body.priority === 'string' ? body.priority : undefined,
      assignee: body.assignee === undefined ? undefined : body.assignee === null ? null : String(body.assignee),
      storyPoints: body.storyPoints === undefined ? undefined : body.storyPoints === null ? null : Number(body.storyPoints),
      originalEstimate: typeof body.originalEstimate === 'string' ? body.originalEstimate : undefined,
      remainingEstimate: typeof body.remainingEstimate === 'string' ? body.remainingEstimate : undefined,
      labels: Array.isArray(body.labels) ? body.labels.map(String) : undefined,
      components: Array.isArray(body.components) ? body.components.map(String) : undefined,
      fixVersions: Array.isArray(body.fixVersions) ? body.fixVersions.map(String) : undefined,
      sprintId: body.sprintId === undefined ? undefined : body.sprintId === null ? null : Number(body.sprintId),
      transitionId: typeof body.transitionId === 'string' ? body.transitionId : undefined,
    };
    const updated = await getJira().updateIssue(params.key, patch);
    return { ok: true, issue: updated };
  }));

  ctx.registerRoute('POST', '/issue/:key/transition', wrap(async ({ params, body }) => {
    const target = String(body.transitionId || body.status || body.transition || '');
    const matched = await getJira().transitionIssue(params.key, target);
    return { ok: true, transition: matched };
  }));

  ctx.registerRoute('POST', '/issue/:key/comment', wrap(async ({ params, body, res }) => {
    const text = String(body.body || body.text || '');
    const comment = await getJira().addComment(params.key, text);
    sendStatus(res, 201, { ok: true, comment });
  }));

  ctx.registerRoute('PUT', '/issue/:key/comment/:commentId', wrap(async ({ params, body }) => {
    const text = String(body.body || body.text || '');
    const comment = await getJira().updateComment(params.key, params.commentId, text);
    return { ok: true, comment };
  }));

  ctx.registerRoute('DELETE', '/issue/:key/comment/:commentId', wrap(async ({ params }) => {
    await getJira().deleteComment(params.key, params.commentId);
    return { ok: true };
  }));

  ctx.registerRoute('POST', '/issue/:key/worklog', wrap(async ({ params, body, res }) => {
    const worklog = await getJira().addWorklog(params.key, {
      timeSpent: String(body.timeSpent || ''),
      comment: typeof body.comment === 'string' ? body.comment : undefined,
      started: typeof body.started === 'string' ? body.started : undefined,
      adjustEstimate:
        body.adjustEstimate === 'auto' || body.adjustEstimate === 'leave' || body.adjustEstimate === 'new'
          ? body.adjustEstimate
          : undefined,
      newEstimate: typeof body.newEstimate === 'string' ? body.newEstimate : undefined,
    });
    sendStatus(res, 201, { ok: true, worklog });
  }));

  ctx.registerRoute('POST', '/issue/:key/assign', wrap(async ({ params, body }) => {
    const assignee = body.assignee === null ? null : String(body.assignee ?? '');
    await getJira().assignIssue(params.key, assignee);
    return { ok: true };
  }));

  ctx.registerRoute('POST', '/issue/:key/link-branch', wrap(async ({ params, body, res }) => {
    const result = await getJira().linkBranch(params.key, {
      branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
      createNew: typeof body.createNew === 'boolean' ? body.createNew : undefined,
      startPoint: typeof body.startPoint === 'string' ? body.startPoint : undefined,
    });
    sendStatus(res, result.ok ? 200 : 400, result);
  }));

  ctx.registerRoute('GET', '/issue/:key/insights', wrap(({ params }) => {
    return getInsightsState(ctx.workspaceRoot, params.key);
  }));

  ctx.registerRoute('GET', '/issue/:key/insights/status', wrap(({ params }) => {
    const state = getInsightsState(ctx.workspaceRoot, params.key);
    return {
      issueKey: params.key.toUpperCase(),
      status: state.approved ? 'approved_for_dev' : state.hasInsights ? 'pending_review' : 'not_analyzed',
      canStartDevelopment: state.approved,
      approved: state.approved,
      approvedAt: state.approvedAt || null,
      filesCount: state.files.length,
      statusFile: `.insights/${params.key.toUpperCase()}/status.json`,
    };
  }));

  ctx.registerRoute('GET', '/attachment', async ({ query, res }) => {
    try {
      const targetUrl = query.url || '';
      if (!targetUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing url parameter' }));
        return;
      }
      const { buffer, contentType } = await getJira().fetchAttachmentBinary(targetUrl);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': buffer.length,
        'Cache-Control': 'private, max-age=300',
      });
      res.end(buffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: msg }));
    }
  });

  ctx.registerRoute('POST', '/attachment/save', wrap(async ({ body }) => {
    const targetUrl = typeof body.url === 'string' ? body.url : '';
    const filename = typeof body.filename === 'string' ? body.filename.replace(/[<>:"/\\|?*]/g, '_') : 'attachment';
    if (!targetUrl) throw new JiraApiError('Missing attachment url', 400);

    const chosenPath = await new Promise<string | null>((resolve) => {
      let cmd = '';
      let args: string[] = [];
      if (process.platform === 'win32') {
        cmd = 'powershell.exe';
        args = [
          '-NoProfile',
          '-STA',
          '-Command',
          `Add-Type -AssemblyName System.Windows.Forms; $s = New-Object System.Windows.Forms.SaveFileDialog; $s.Title = 'Salvar anexo do Jira'; $s.FileName = '${filename.replace(/'/g, "''")}'; if ($s.ShowDialog() -eq 'OK') { [Console]::Out.Write($s.FileName) }`,
        ];
      } else if (process.platform === 'darwin') {
        cmd = 'osascript';
        args = ['-e', `POSIX path of (choose file name with prompt "Salvar anexo do Jira" default name "${filename.replace(/"/g, '')}")`];
      } else {
        cmd = 'zenity';
        args = ['--file-selection', '--save', '--confirm-overwrite', `--filename=${filename}`];
      }
      try {
        const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
        child.on('error', () => resolve(null));
        child.on('close', (code) => resolve(code === 0 && out.trim() ? out.trim() : null));
      } catch {
        resolve(null);
      }
    });

    if (!chosenPath) return { ok: true, cancelled: true };
    const { buffer } = await getJira().fetchAttachmentBinary(targetUrl);
    fs.writeFileSync(chosenPath, buffer);
    return { ok: true, savedPath: chosenPath };
  }));

  ctx.registerRoute('POST', '/issue/:key/attachments', wrap(async ({ params, body }) => {
    const filename = typeof body.filename === 'string' ? body.filename : 'image.png';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType : 'image/png';
    const base64 = typeof body.base64 === 'string' ? body.base64 : '';
    if (!base64) throw new JiraApiError('Missing base64 file data', 400);
    const attachment = await getJira().uploadAttachment(params.key, filename, mimeType, base64);
    return { ok: true, attachment };
  }));

  ctx.registerRoute('PUT', '/issue/:key/insights/approval', wrap(({ params, body }) => {
    const state = setInsightsApproval(ctx.workspaceRoot, params.key, body.approved === true);
    return { ok: true, ...state };
  }));

  ctx.registerRoute('POST', '/issue/:key/prepare-insights', wrap(async ({ params }) => {
    const jira = getJira();
    const detail = await jira.getIssue(params.key);
    return prepareJiraWorkflow(ctx.workspaceRoot, jira.getConfig(), detail, 'insights');
  }));

  ctx.registerRoute('POST', '/issue/:key/prepare-develop', wrap(async ({ params }) => {
    const jira = getJira();
    const detail = await jira.getIssue(params.key);
    return prepareJiraWorkflow(ctx.workspaceRoot, jira.getConfig(), detail, 'develop');
  }));

  ctx.registerRoute('POST', '/open-browser', wrap(({ body }) => {
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : '';
    let targetUrl = '';
    if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
      targetUrl = rawUrl;
    } else if (issueKey) {
      const base = normalizeBaseUrl(getJira().getConfig().baseUrl);
      if (!base) throw new Error('Jira Base URL is not configured.');
      targetUrl = `${base}/browse/${encodeURIComponent(issueKey)}`;
    } else {
      throw new Error('Either url or issueKey is required.');
    }
    openInBrowser(targetUrl);
    return { ok: true, url: targetUrl };
  }));

  ctx.registerRoute('POST', '/issue/:key/open-browser', wrap(({ params }) => {
    const base = normalizeBaseUrl(getJira().getConfig().baseUrl);
    if (!base) throw new Error('Jira Base URL is not configured.');
    const targetUrl = `${base}/browse/${encodeURIComponent(params.key)}`;
    openInBrowser(targetUrl);
    return { ok: true, url: targetUrl };
  }));

  ctx.log('Jira Integration backend activated');
}

export function deactivate() {
  // clean teardown
}
