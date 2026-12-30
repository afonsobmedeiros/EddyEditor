import http from 'node:http';
import type { GitOperationKind } from '../../shared/gitTypes.js';
import { GhostRepoService } from './ghostRepoService.js';
import { GitService } from './gitService.js';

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
  'pull',
  'push',
  'merge',
  'rebase',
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
