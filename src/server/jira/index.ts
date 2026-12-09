import http from 'node:http';
import type {
  EddyConfig,
  JiraCreateIssueInput,
  JiraUpdateIssueInput,
} from '../../shared/types.js';
import { openInBrowser } from '../browser.js';
import { GitService } from '../git/gitService.js';
import { getVaultInfo } from '../secretsVault.js';
import {
  clearJiraTokenSecret,
  JiraApiError,
  JiraService,
  normalizeBaseUrl,
  setJiraTokenSecret,
  type JiraConnectionOverride,
} from './jiraService.js';
import {
  getDefaultWorkflowTemplates,
  getInsightsState,
  prepareJiraWorkflow,
  setInsightsApproval,
} from './jiraInsights.js';

export interface JiraHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  onConfigChanged?: (config: EddyConfig) => void;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function parseBoolParam(val: string | null): boolean {
  return val === '1' || val === 'true';
}

/**
 * Single isolated entry point for Eddy's backend Jira Integration plugin.
 */
export function createJiraPlugin(
  workspaceRoot: string,
  config: EddyConfig,
  gitService?: GitService,
): JiraHandlerHooks {
  const jira = new JiraService(workspaceRoot, config, gitService);

  return {
    onConfigChanged: (nextConfig: EddyConfig) => {
      jira.updateConfig(nextConfig);
    },

    handleRequest: async (req, res, url, readBody) => {
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/jira/')) return false;

      try {
        if (pathname === '/api/jira/status' && req.method === 'GET') {
          const verify = parseBoolParam(url.searchParams.get('verify'));
          const status = await jira.getStatusSnapshot(verify);
          sendJson(res, 200, status);
          return true;
        }

        if (pathname === '/api/jira/secret' && req.method === 'PUT') {
          const body = await readBody();
          const token = typeof body.token === 'string' ? body.token.trim() : '';
          if (!token) {
            clearJiraTokenSecret();
          } else {
            setJiraTokenSecret(token);
          }
          const vault = getVaultInfo();
          sendJson(res, 200, {
            ok: true,
            hasToken: Boolean(token),
            vault: {
              encrypted: vault.encrypted,
              algorithm: vault.algorithm,
              keyProtection: vault.keyProtection,
              path: vault.path,
            },
          });
          return true;
        }

        if (pathname === '/api/jira/test' && req.method === 'POST') {
          const body = await readBody();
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
          const status = await jira.getStatusSnapshot(true, override);
          sendJson(res, status.connected ? 200 : 400, status);
          return true;
        }

        if (pathname === '/api/jira/projects' && req.method === 'GET') {
          const projects = await jira.listProjects();
          sendJson(res, 200, { projects });
          return true;
        }

        if (pathname === '/api/jira/priorities' && req.method === 'GET') {
          const priorities = await jira.getPriorities();
          sendJson(res, 200, { priorities });
          return true;
        }

        if (pathname === '/api/jira/meta' && req.method === 'GET') {
          const projectKey = url.searchParams.get('projectKey') || jira.getConfig().defaultProject || '';
          if (!projectKey) {
            const priorities = await jira.getPriorities();
            sendJson(res, 200, {
              projectKey: '',
              issueTypes: [],
              priorities,
              components: [],
              versions: [],
              sprints: [],
              permissions: await jira.getPermissions().catch(() => null),
            });
            return true;
          }
          const meta = await jira.getProjectMeta(projectKey);
          sendJson(res, 200, meta);
          return true;
        }

        if (pathname === '/api/jira/users' && req.method === 'GET') {
          const q = url.searchParams.get('q') || '';
          const projectKey = url.searchParams.get('projectKey') || undefined;
          const users = await jira.searchUsers(q, projectKey);
          sendJson(res, 200, { users });
          return true;
        }

        if (pathname === '/api/jira/permissions' && req.method === 'GET') {
          const issueKey = url.searchParams.get('issueKey') || undefined;
          const projectKey = url.searchParams.get('projectKey') || undefined;
          const permissions = await jira.getPermissions({ issueKey, projectKey });
          sendJson(res, 200, { permissions });
          return true;
        }

        if (pathname === '/api/jira/issues' && req.method === 'GET') {
          const result = await jira.searchIssues({
            jql: url.searchParams.get('jql') || undefined,
            query: url.searchParams.get('q') || undefined,
            assignedToMe: parseBoolParam(url.searchParams.get('mine')),
            openOnly: parseBoolParam(url.searchParams.get('open')),
            activeSprint: parseBoolParam(url.searchParams.get('sprint')),
            projectKey: url.searchParams.get('project') || undefined,
            maxResults: url.searchParams.get('maxResults') ? Number(url.searchParams.get('maxResults')) : undefined,
            startAt: url.searchParams.get('startAt') ? Number(url.searchParams.get('startAt')) : undefined,
          });
          sendJson(res, 200, result);
          return true;
        }

        if (pathname === '/api/jira/issue' && req.method === 'POST') {
          const body = await readBody();
          const input: JiraCreateIssueInput = {
            projectKey: String(body.projectKey || ''),
            issueType: typeof body.issueType === 'string' ? body.issueType : 'Task',
            summary: String(body.summary || ''),
            description: typeof body.description === 'string' ? body.description : undefined,
            priority: typeof body.priority === 'string' ? body.priority : undefined,
            assignee: typeof body.assignee === 'string' ? body.assignee : undefined,
            storyPoints: typeof body.storyPoints === 'number' ? body.storyPoints : null,
            originalEstimate: typeof body.originalEstimate === 'string' ? body.originalEstimate : undefined,
            labels: Array.isArray(body.labels) ? body.labels.map(String) : undefined,
            components: Array.isArray(body.components) ? body.components.map(String) : undefined,
            fixVersions: Array.isArray(body.fixVersions) ? body.fixVersions.map(String) : undefined,
            sprintId: typeof body.sprintId === 'number' ? body.sprintId : null,
          };
          const created = await jira.createIssue(input);
          sendJson(res, 201, { ok: true, ...created });
          return true;
        }

        if (pathname === '/api/jira/workflow/templates' && req.method === 'GET') {
          sendJson(res, 200, getDefaultWorkflowTemplates());
          return true;
        }

        if (pathname === '/api/jira/open-browser' && req.method === 'POST') {
          const body = await readBody();
          const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim().toUpperCase() : '';
          const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
          let targetUrl = rawUrl;
          if (!targetUrl && issueKey) {
            const base = normalizeBaseUrl(jira.getConfig().baseUrl);
            if (!base) {
              sendJson(res, 400, { error: 'Jira Base URL is not configured' });
              return true;
            }
            targetUrl = `${base}/browse/${encodeURIComponent(issueKey)}`;
          }
          if (!/^https?:\/\//i.test(targetUrl)) {
            sendJson(res, 400, { error: 'Invalid Jira URL' });
            return true;
          }
          const launch = openInBrowser(targetUrl, {
            mode: 'default',
            customExecutable: '',
            appMode: false,
            userDataDir: '',
            extraArgs: [],
          });
          sendJson(res, 200, { ok: true, url: targetUrl, detail: launch.detail });
          return true;
        }

        // Issue-specific subroutes: /api/jira/issue/:key[/(transition|comment|worklog|assign|link-branch|insights|insights/approval|prepare-insights|prepare-develop)]
        const issueMatch = pathname.match(/^\/api\/jira\/issue\/([^/]+)(?:\/(.+))?$/);
        if (issueMatch) {
          const issueKey = decodeURIComponent(issueMatch[1]);
          const sub = issueMatch[2] || '';

          if (!sub && req.method === 'GET') {
            const detail = await jira.getIssue(issueKey);
            sendJson(res, 200, detail);
            return true;
          }

          if (!sub && req.method === 'PUT') {
            const body = await readBody();
            const patch: JiraUpdateIssueInput = {
              summary: typeof body.summary === 'string' ? body.summary : undefined,
              description: typeof body.description === 'string' ? body.description : undefined,
              priority: typeof body.priority === 'string' ? body.priority : undefined,
              assignee: body.assignee === undefined ? undefined : body.assignee === null ? null : String(body.assignee),
              storyPoints:
                body.storyPoints === undefined
                  ? undefined
                  : body.storyPoints === null
                    ? null
                    : Number(body.storyPoints),
              originalEstimate: typeof body.originalEstimate === 'string' ? body.originalEstimate : undefined,
              remainingEstimate: typeof body.remainingEstimate === 'string' ? body.remainingEstimate : undefined,
              labels: Array.isArray(body.labels) ? body.labels.map(String) : undefined,
              components: Array.isArray(body.components) ? body.components.map(String) : undefined,
              fixVersions: Array.isArray(body.fixVersions) ? body.fixVersions.map(String) : undefined,
              sprintId:
                body.sprintId === undefined
                  ? undefined
                  : body.sprintId === null
                    ? null
                    : Number(body.sprintId),
              transitionId: typeof body.transitionId === 'string' ? body.transitionId : undefined,
            };
            const updated = await jira.updateIssue(issueKey, patch);
            sendJson(res, 200, { ok: true, issue: updated });
            return true;
          }

          if (sub === 'transition' && req.method === 'POST') {
            const body = await readBody();
            const target = String(body.transitionId || body.status || body.transition || '');
            const matched = await jira.transitionIssue(issueKey, target);
            sendJson(res, 200, { ok: true, transition: matched });
            return true;
          }

          if (sub === 'comment' && req.method === 'POST') {
            const body = await readBody();
            const text = String(body.body || body.text || '');
            const comment = await jira.addComment(issueKey, text);
            sendJson(res, 201, { ok: true, comment });
            return true;
          }

          if (sub === 'worklog' && req.method === 'POST') {
            const body = await readBody();
            const worklog = await jira.addWorklog(issueKey, {
              timeSpent: String(body.timeSpent || ''),
              comment: typeof body.comment === 'string' ? body.comment : undefined,
              started: typeof body.started === 'string' ? body.started : undefined,
              adjustEstimate:
                body.adjustEstimate === 'auto' || body.adjustEstimate === 'leave' || body.adjustEstimate === 'new'
                  ? body.adjustEstimate
                  : undefined,
              newEstimate: typeof body.newEstimate === 'string' ? body.newEstimate : undefined,
            });
            sendJson(res, 201, { ok: true, worklog });
            return true;
          }

          if (sub === 'assign' && req.method === 'POST') {
            const body = await readBody();
            const assignee = body.assignee === null ? null : String(body.assignee ?? '');
            await jira.assignIssue(issueKey, assignee);
            sendJson(res, 200, { ok: true });
            return true;
          }

          if (sub === 'link-branch' && req.method === 'POST') {
            const body = await readBody();
            const result = await jira.linkBranch(issueKey, {
              branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
              createNew: typeof body.createNew === 'boolean' ? body.createNew : undefined,
              startPoint: typeof body.startPoint === 'string' ? body.startPoint : undefined,
            });
            sendJson(res, result.ok ? 200 : 400, result);
            return true;
          }

          if (sub === 'insights' && req.method === 'GET') {
            sendJson(res, 200, getInsightsState(workspaceRoot, issueKey));
            return true;
          }

          if (sub === 'insights/approval' && req.method === 'PUT') {
            const body = await readBody();
            try {
              const state = setInsightsApproval(workspaceRoot, issueKey, body.approved === true);
              sendJson(res, 200, { ok: true, ...state });
            } catch (err) {
              sendJson(res, 400, { ok: false, error: (err as Error).message });
            }
            return true;
          }

          if ((sub === 'prepare-insights' || sub === 'prepare-develop') && req.method === 'POST') {
            const detail = await jira.getIssue(issueKey);
            const mode = sub === 'prepare-insights' ? 'insights' : 'develop';
            try {
              const prepared = prepareJiraWorkflow(workspaceRoot, jira.getConfig(), detail, mode);
              sendJson(res, 200, prepared);
            } catch (err) {
              sendJson(res, 400, { ok: false, error: (err as Error).message });
            }
            return true;
          }
        }

        return false;
      } catch (err) {
        const status = err instanceof JiraApiError ? err.statusCode : 500;
        const code = err instanceof JiraApiError ? err.code : 'JIRA_ERROR';
        sendJson(res, status, {
          ok: false,
          code,
          error: (err as Error).message || 'Jira request failed',
        });
        return true;
      }
    },
  };
}
