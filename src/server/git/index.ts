import http from 'node:http';
import type { GitOperationKind, GitProviderProfile } from '../../shared/gitTypes.js';
import { GhostRepoService } from './ghostRepoService.js';
import { GitService } from './gitService.js';
import { DEFAULT_GIT_PROVIDERS, GitHostingService, parseRemoteUrl } from './hostingProvider.js';

export interface GitHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
}

const ALLOWED_OPS = new Set<GitOperationKind>([
  'add',
  'commit',
  'amend',
  'fetch',
  'pull',
  'push',
  'merge',
  'rebase',
  'cherry-pick',
  'squash',
  'reset',
  'revert',
]);

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

/**
 * Single isolated entry point for Eddy's backend Git Repository Management plugin.
 */
export function createGitPlugin(workspaceRoot: string): GitHandlerHooks {
  const git = new GitService(workspaceRoot);
  const ghost = new GhostRepoService(workspaceRoot);
  const hosting = new GitHostingService();
  let customProviders: GitProviderProfile[] = [];

  const resolveActiveRemote = async (remoteName = 'origin') => {
    const overview = await git.getRepositoryOverview(1, customProviders);
    const target = overview.remotes.find((r) => r.name === remoteName) ?? overview.remotes[0];
    if (!target) throw new Error('No Git remote configured for this repository.');
    const parsed = parseRemoteUrl(target.fetchUrl || target.pushUrl, customProviders);
    if (!parsed) throw new Error(`Could not parse remote URL: ${target.fetchUrl}`);
    return parsed;
  };

  return {
    handleRequest: async (req, res, url, readBody) => {
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/git/')) return false;

      try {
        if (pathname === '/api/git/status' && req.method === 'GET') {
          const status = await git.getStatus();
          sendJson(res, 200, status);
          return true;
        }

        if (pathname === '/api/git/branches' && req.method === 'GET') {
          const data = await git.getBranches();
          sendJson(res, 200, data);
          return true;
        }

        if (pathname === '/api/git/log' && req.method === 'GET') {
          const limit = Number(url.searchParams.get('limit') || '30');
          const commits = await git.getLog(limit);
          sendJson(res, 200, { commits });
          return true;
        }

        if (pathname === '/api/git/conflict-stages' && req.method === 'GET') {
          const filePath = url.searchParams.get('path') || '';
          if (!filePath) {
            sendJson(res, 400, { error: 'Missing path parameter' });
            return true;
          }
          const stages = await git.getConflictStages(filePath);
          sendJson(res, 200, stages);
          return true;
        }

        if (pathname === '/api/git/conflict/resolve' && req.method === 'POST') {
          const body = await readBody();
          const filePath = typeof body.path === 'string' ? body.path : '';
          const strategy = body.strategy as 'ours' | 'theirs' | 'delete' | 'mark-resolved';
          if (!filePath || !['ours', 'theirs', 'delete', 'mark-resolved'].includes(strategy)) {
            sendJson(res, 400, { error: 'Missing path or invalid strategy' });
            return true;
          }
          const result = await git.resolveConflict(filePath, strategy);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/repository/overview' && req.method === 'GET') {
          const limit = Number(url.searchParams.get('limit') || '80');
          const overview = await git.getRepositoryOverview(limit, customProviders);
          sendJson(res, 200, overview);
          return true;
        }

        if (pathname === '/api/git/remote' && req.method === 'POST') {
          const body = await readBody();
          const action = body.action as 'add' | 'set-url' | 'remove';
          const name = typeof body.name === 'string' ? body.name : '';
          const remoteUrl = typeof body.url === 'string' ? body.url : undefined;
          const result = await git.manageRemote(action, name, remoteUrl);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/tag' && req.method === 'POST') {
          const body = await readBody();
          const action = body.action as 'create' | 'delete';
          const name = typeof body.name === 'string' ? body.name : '';
          const target = typeof body.target === 'string' ? body.target : undefined;
          const message = typeof body.message === 'string' ? body.message : undefined;
          const result = await git.manageTag(action, name, target, message);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/clone' && req.method === 'POST') {
          const body = await readBody();
          const repoUrl = typeof body.url === 'string' ? body.url : '';
          const targetDir = typeof body.targetDir === 'string' ? body.targetDir : '';
          const result = await git.cloneRepo(repoUrl, targetDir);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/ignore' && req.method === 'POST') {
          const body = await readBody();
          const filePath = typeof body.path === 'string' ? body.path : '';
          const result = await git.ignorePath(filePath);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/hunk/apply' && req.method === 'POST') {
          const body = await readBody();
          const patch = typeof body.patch === 'string' ? body.patch : '';
          if (!patch) {
            sendJson(res, 400, { error: 'Missing patch content' });
            return true;
          }
          const result = await git.applyHunkPatch(patch, {
            cached: body.cached === true,
            reverse: body.reverse === true,
          });
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/branch/manage' && req.method === 'POST') {
          const body = await readBody();
          const action = body.action as 'rename' | 'delete' | 'set-upstream';
          const name = typeof body.name === 'string' ? body.name : '';
          const arg2 = typeof body.arg2 === 'string' ? body.arg2 : undefined;
          const force = body.force === true;
          const result = await git.manageBranch(action, name, arg2, force);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/config' && req.method === 'GET') {
          const config = await git.getGitConfig();
          sendJson(res, 200, config);
          return true;
        }

        if (pathname === '/api/git/config' && req.method === 'POST') {
          const body = await readBody();
          const scope = body.scope === 'global' ? 'global' : 'local';
          const entries = (body.entries && typeof body.entries === 'object' ? body.entries : {}) as Record<string, string>;
          const result = await git.setGitConfig(scope, entries);
          sendJson(res, 200, result);
          return true;
        }

        if (pathname === '/api/git/providers' && req.method === 'GET') {
          sendJson(res, 200, { providers: [...DEFAULT_GIT_PROVIDERS, ...customProviders] });
          return true;
        }

        if (pathname === '/api/git/providers' && req.method === 'POST') {
          const body = await readBody();
          const list = Array.isArray(body.providers) ? (body.providers as GitProviderProfile[]) : [];
          customProviders = list.filter((p) => p && p.id && !DEFAULT_GIT_PROVIDERS.some((d) => d.id === p.id));
          sendJson(res, 200, { ok: true, providers: [...DEFAULT_GIT_PROVIDERS, ...customProviders] });
          return true;
        }

        if (pathname === '/api/git/prs' && req.method === 'GET') {
          const state = (url.searchParams.get('state') as 'open' | 'closed' | 'all') || 'open';
          const remoteName = url.searchParams.get('remote') || 'origin';
          const remote = await resolveActiveRemote(remoteName);
          const prs = await hosting.listPullRequests(remote, state);
          sendJson(res, 200, { provider: remote.profile, webUrl: remote.webUrl, prs });
          return true;
        }

        if (pathname === '/api/git/pr/detail' && req.method === 'GET') {
          const num = Number(url.searchParams.get('number') || '0');
          const remoteName = url.searchParams.get('remote') || 'origin';
          if (!num) {
            sendJson(res, 400, { error: 'Missing PR/MR number' });
            return true;
          }
          const remote = await resolveActiveRemote(remoteName);
          const detail = await hosting.getPullRequestDetail(remote, num);
          sendJson(res, 200, detail);
          return true;
        }

        if (pathname === '/api/git/pr/create' && req.method === 'POST') {
          const body = await readBody();
          const remoteName = typeof body.remote === 'string' ? body.remote : 'origin';
          const remote = await resolveActiveRemote(remoteName);
          const pr = await hosting.createPullRequest(remote, {
            title: String(body.title || ''),
            body: typeof body.body === 'string' ? body.body : '',
            sourceBranch: String(body.sourceBranch || ''),
            targetBranch: String(body.targetBranch || 'main'),
            draft: body.draft === true,
          });
          sendJson(res, 200, { ok: true, pr });
          return true;
        }

        if (pathname === '/api/git/pr/comment' && req.method === 'POST') {
          const body = await readBody();
          const remoteName = typeof body.remote === 'string' ? body.remote : 'origin';
          const num = Number(body.number || 0);
          const commentBody = typeof body.body === 'string' ? body.body : '';
          if (!num || !commentBody.trim()) {
            sendJson(res, 400, { error: 'Missing PR/MR number or comment body' });
            return true;
          }
          const remote = await resolveActiveRemote(remoteName);
          const comment = await hosting.addPullRequestComment(remote, num, commentBody);
          sendJson(res, 200, { ok: true, comment });
          return true;
        }

        if (pathname === '/api/git/pr/merge' && req.method === 'POST') {
          const body = await readBody();
          const remoteName = typeof body.remote === 'string' ? body.remote : 'origin';
          const num = Number(body.number || 0);
          const method = (body.method as 'merge' | 'squash' | 'rebase') || 'merge';
          if (!num) {
            sendJson(res, 400, { error: 'Missing PR/MR number' });
            return true;
          }
          const remote = await resolveActiveRemote(remoteName);
          const result = await hosting.mergePullRequest(remote, num, method);
          sendJson(res, 200, result);
          return true;
        }

        if (pathname === '/api/git/diff' && req.method === 'GET') {
          const filePath = url.searchParams.get('path') || '';
          const staged = url.searchParams.get('staged') === '1' || url.searchParams.get('staged') === 'true';
          if (!filePath) {
            sendJson(res, 400, { error: 'Missing path parameter' });
            return true;
          }
          const diff = await git.getDiff(filePath, staged);
          sendJson(res, 200, diff);
          return true;
        }

        if (pathname === '/api/git/hunks' && req.method === 'GET') {
          const filePath = url.searchParams.get('path') || '';
          if (!filePath) {
            sendJson(res, 400, { error: 'Missing path parameter' });
            return true;
          }
          const hunks = await git.getFileHunks(filePath);
          sendJson(res, 200, { path: filePath, hunks });
          return true;
        }

        if (pathname === '/api/git/blame' && req.method === 'GET') {
          const filePath = url.searchParams.get('path') || '';
          if (!filePath) {
            sendJson(res, 400, { error: 'Missing path parameter' });
            return true;
          }
          const lines = await git.getBlame(filePath);
          sendJson(res, 200, { path: filePath, lines });
          return true;
        }

        if (pathname === '/api/git/commit' && req.method === 'GET') {
          const hash = url.searchParams.get('hash') || '';
          if (!hash) {
            sendJson(res, 400, { error: 'Missing hash parameter' });
            return true;
          }
          const detail = await git.getCommitDetail(hash);
          sendJson(res, 200, detail);
          return true;
        }

        if (pathname === '/api/git/stashes' && req.method === 'GET') {
          const stashes = await git.listStashes();
          sendJson(res, 200, { stashes });
          return true;
        }

        if (pathname === '/api/git/stash/push' && req.method === 'POST') {
          const body = await readBody();
          const message = typeof body.message === 'string' ? body.message : '';
          const includeUntracked = body.includeUntracked !== false;
          const result = await git.pushStash(message, includeUntracked);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/stash/apply' && req.method === 'POST') {
          const body = await readBody();
          const ref = typeof body.ref === 'string' ? body.ref : 'stash@{0}';
          const result = await git.applyStash(ref);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/stash/pop' && req.method === 'POST') {
          const body = await readBody();
          const ref = typeof body.ref === 'string' ? body.ref : 'stash@{0}';
          const result = await git.popStash(ref);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/stash/drop' && req.method === 'POST') {
          const body = await readBody();
          const ref = typeof body.ref === 'string' ? body.ref : 'stash@{0}';
          const result = await git.dropStash(ref);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/stash/detail' && req.method === 'GET') {
          const ref = url.searchParams.get('ref') || 'stash@{0}';
          const detail = await git.getStashDetail(ref);
          sendJson(res, 200, detail);
          return true;
        }

        if (pathname === '/api/git/stash/apply-file' && req.method === 'POST') {
          const body = await readBody();
          const ref = typeof body.ref === 'string' ? body.ref : 'stash@{0}';
          const filePath = typeof body.path === 'string' ? body.path : '';
          const result = await git.applyStashFile(ref, filePath);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/init' && req.method === 'POST') {
          const body = await readBody();
          const defaultBranch = typeof body.branch === 'string' ? body.branch : 'main';
          const result = await git.initRepo(defaultBranch);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/checkout' && req.method === 'POST') {
          const body = await readBody();
          const branch = typeof body.branch === 'string' ? body.branch : '';
          const createNew = body.createNew === true;
          const startPoint = typeof body.startPoint === 'string' ? body.startPoint : undefined;
          const result = await git.checkoutBranch(branch, createNew, startPoint);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/discard' && req.method === 'POST') {
          const body = await readBody();
          const filePath = typeof body.path === 'string' ? body.path : '';
          const untracked = body.untracked === true;
          if (!filePath) {
            sendJson(res, 400, { error: 'Missing file path' });
            return true;
          }
          const result = await git.discardFile(filePath, untracked);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        if (pathname === '/api/git/ghost/status' && req.method === 'GET') {
          const status = await git.getStatus();
          const workTree = status.repoRoot || workspaceRoot;
          const mainUntracked = status.files.filter((f) => f.untracked);
          const ghostStatus = await ghost.getStatus(workTree, mainUntracked);
          sendJson(res, 200, ghostStatus);
          return true;
        }

        if (pathname === '/api/git/ghost/snapshot' && req.method === 'POST') {
          const body = await readBody();
          const status = await git.getStatus();
          const workTree = status.repoRoot || workspaceRoot;
          const mainUntracked = status.files.filter((f) => f.untracked);
          const paths = Array.isArray(body.paths)
            ? body.paths.map((p) => String(p))
            : mainUntracked.map((f) => f.repoPath);
          const message = typeof body.message === 'string' ? body.message : undefined;
          const snapRes = await ghost.snapshotFiles(workTree, paths, message);
          const ghostStatus = await ghost.getStatus(workTree, mainUntracked);
          sendJson(res, snapRes.ok ? 200 : 400, { ...snapRes, ghost: ghostStatus });
          return true;
        }

        if (pathname === '/api/git/ghost/diff' && req.method === 'GET') {
          const filePath = url.searchParams.get('path') || '';
          if (!filePath) {
            sendJson(res, 400, { error: 'Missing path parameter' });
            return true;
          }
          const status = await git.getStatus();
          const workTree = status.repoRoot || workspaceRoot;
          const diff = await ghost.getDiff(workTree, filePath);
          sendJson(res, 200, { path: filePath, diff });
          return true;
        }

        if (pathname.startsWith('/api/git/op/') && req.method === 'POST') {
          const opName = pathname.slice('/api/git/op/'.length) as GitOperationKind;
          if (!ALLOWED_OPS.has(opName)) {
            sendJson(res, 400, { error: `Unknown Git operation: ${opName}` });
            return true;
          }
          const body = await readBody();
          const result = await git.runOperation(opName, body);
          sendJson(res, result.ok ? 200 : 400, result);
          return true;
        }

        return false;
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: (err as Error).message || 'Git request failed',
          summary: (err as Error).message || 'Git request failed',
        });
        return true;
      }
    },
  };
}
