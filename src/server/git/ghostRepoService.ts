import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  GhostFileInfo,
  GhostSnapshotCommit,
  GhostStatusResponse,
  GhostTrackedFileStatus,
  GitChangedFile,
} from '../../shared/gitTypes.js';

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export class GhostRepoService {
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot);
  }

  private getGhostDir(workTree: string): string {
    const hash = crypto.createHash('sha256').update(path.resolve(workTree)).digest('hex').slice(0, 16);
    return path.join(os.homedir(), '.eddy', 'ghost-repos', hash);
  }

  private execRawGit(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      execFile(
        'git',
        args,
        {
          cwd,
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
          },
        },
        (err, stdout, stderr) => {
          const code =
            err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
              ? ((err as NodeJS.ErrnoException & { code: number }).code)
              : err
                ? 1
                : 0;
          resolve({
            code,
            stdout: stdout || '',
            stderr: stderr || (err ? err.message : ''),
          });
        },
      );
    });
  }

  private resolveSafePath(workTree: string, relPath: string): string {
    const clean = toPosix(relPath).replace(/^\/+/, '');
    const abs = path.resolve(workTree, clean);
    const rootWithSep = workTree.endsWith(path.sep) ? workTree : workTree + path.sep;
    if (abs !== workTree && !abs.startsWith(rootWithSep)) {
      throw new Error(`Unsafe path outside workTree: ${relPath}`);
    }
    return toPosix(path.relative(workTree, abs));
  }

  private async ensureInitialized(workTree: string): Promise<string> {
    const ghostDir = this.getGhostDir(workTree);
    const headPath = path.join(ghostDir, 'HEAD');
    if (!fs.existsSync(headPath)) {
      fs.mkdirSync(ghostDir, { recursive: true });
      await this.execRawGit(['--git-dir', ghostDir, 'init', '--quiet'], workTree);
      await this.execRawGit(['--git-dir', ghostDir, 'config', 'user.name', 'Eddy Ghost'], workTree);
      await this.execRawGit(['--git-dir', ghostDir, 'config', 'user.email', 'ghost@eddy.local'], workTree);
      const infoDir = path.join(ghostDir, 'info');
      fs.mkdirSync(infoDir, { recursive: true });
      // Ignore all files by default so Ghost Repo NEVER scans or interferes with tracked project files
      fs.writeFileSync(path.join(infoDir, 'exclude'), '*\n', 'utf8');
    }
    return ghostDir;
  }

  public async getStatus(workTree: string, mainUntracked: GitChangedFile[]): Promise<GhostStatusResponse> {
    const resolvedTree = path.resolve(workTree || this.workspaceRoot);
    const ghostDir = this.getGhostDir(resolvedTree);
    const initialized = fs.existsSync(path.join(ghostDir, 'HEAD'));

    const trackedSet = new Set<string>();
    const dirtyMap = new Map<string, GhostTrackedFileStatus>();
    const commits: GhostSnapshotCommit[] = [];

    if (initialized) {
      const [lsRes, statusRes, logRes] = await Promise.all([
        this.execRawGit(['--git-dir', ghostDir, '--work-tree', resolvedTree, 'ls-files'], resolvedTree),
        this.execRawGit(
          ['--git-dir', ghostDir, '--work-tree', resolvedTree, 'status', '--porcelain=v1', '--untracked-files=no'],
          resolvedTree,
        ),
        this.execRawGit(
          ['--git-dir', ghostDir, 'log', '-n', '20', '--format=%H\x1f%h\x1f%s\x1f%ar\x1e'],
          resolvedTree,
        ),
      ]);

      if (lsRes.code === 0) {
        for (const line of lsRes.stdout.split(/\r?\n/)) {
          const p = toPosix(line.trim());
          if (p) trackedSet.add(p);
        }
      }

      if (statusRes.code === 0) {
        for (const line of statusRes.stdout.split(/\r?\n/)) {
          if (!line || line.length < 4) continue;
          const xy = line.slice(0, 2);
          const file = toPosix(line.slice(3).trim().replace(/^"|"$/g, ''));
          if (!file) continue;
          if (xy.includes('D')) dirtyMap.set(file, 'deleted');
          else dirtyMap.set(file, 'modified');
        }
      }

      if (logRes.code === 0 && logRes.stdout.trim()) {
        for (const rec of logRes.stdout.split('\x1e')) {
          const trimmed = rec.trim();
          if (!trimmed) continue;
          const [hash, shortHash, subject, relativeDate] = trimmed.split('\x1f');
          if (hash) {
            commits.push({
              hash: hash.trim(),
              shortHash: (shortHash || hash.slice(0, 7)).trim(),
              subject: (subject || '').trim(),
              relativeDate: (relativeDate || '').trim(),
            });
          }
        }
      }
    }

    const byRepoPath = new Map<string, GhostFileInfo>();

    const toWorkspacePath = (repoPath: string): { workspacePath?: string; inWorkspace: boolean; displayPath: string } => {
      const abs = path.resolve(resolvedTree, repoPath);
      const wsWithSep = this.workspaceRoot.endsWith(path.sep) ? this.workspaceRoot : this.workspaceRoot + path.sep;
      const inWs = abs === this.workspaceRoot || abs.startsWith(wsWithSep);
      const wsRel = inWs ? toPosix(path.relative(this.workspaceRoot, abs)) : undefined;
      return {
        workspacePath: wsRel,
        inWorkspace: inWs,
        displayPath: wsRel || repoPath,
      };
    };

    for (const f of mainUntracked) {
      const trackedInGhost = trackedSet.has(f.repoPath);
      const existsOnDisk = fs.existsSync(path.resolve(resolvedTree, f.repoPath));
      const status: GhostTrackedFileStatus = !trackedInGhost
        ? 'new'
        : dirtyMap.get(f.repoPath) || (existsOnDisk ? 'synced' : 'deleted');
      byRepoPath.set(f.repoPath, {
        path: f.path,
        repoPath: f.repoPath,
        workspacePath: f.workspacePath,
        inWorkspace: f.inWorkspace,
        status,
        trackedInGhost,
        existsOnDisk,
      });
    }

    for (const repoPath of trackedSet) {
      if (byRepoPath.has(repoPath)) continue;
      const existsOnDisk = fs.existsSync(path.resolve(resolvedTree, repoPath));
      const wsInfo = toWorkspacePath(repoPath);
      const status: GhostTrackedFileStatus = dirtyMap.get(repoPath) || (existsOnDisk ? 'synced' : 'deleted');
      byRepoPath.set(repoPath, {
        path: wsInfo.displayPath,
        repoPath,
        workspacePath: wsInfo.workspacePath,
        inWorkspace: wsInfo.inWorkspace,
        status,
        trackedInGhost: true,
        existsOnDisk,
      });
    }

    const files = Array.from(byRepoPath.values()).sort((a, b) => a.path.localeCompare(b.path));
    return {
      ghostDir,
      workTree: resolvedTree,
      files,
      commits,
    };
  }

  public async snapshotFiles(
    workTree: string,
    paths: string[],
    message?: string,
  ): Promise<{ ok: boolean; committed: boolean; summary: string }> {
    const resolvedTree = path.resolve(workTree || this.workspaceRoot);
    const ghostDir = await this.ensureInitialized(resolvedTree);
    const safePaths = paths.map((p) => this.resolveSafePath(resolvedTree, p)).filter(Boolean);
    if (safePaths.length === 0) {
      return { ok: false, committed: false, summary: 'No files selected for Ghost snapshot.' };
    }

    const addRes = await this.execRawGit(
      ['--git-dir', ghostDir, '--work-tree', resolvedTree, 'add', '-f', '--', ...safePaths],
      resolvedTree,
    );
    if (addRes.code !== 0) {
      return { ok: false, committed: false, summary: addRes.stderr || 'Ghost add failed' };
    }

    const diffCheck = await this.execRawGit(
      ['--git-dir', ghostDir, '--work-tree', resolvedTree, 'diff', '--cached', '--quiet'],
      resolvedTree,
    );
    if (diffCheck.code === 0) {
      return { ok: true, committed: false, summary: 'Ghost Repo already up to date (no changes).' };
    }

    const commitMsg =
      (message && message.trim()) ||
      `Ghost snapshot (${safePaths.length} file${safePaths.length === 1 ? '' : 's'})`;
    const commitRes = await this.execRawGit(
      ['--git-dir', ghostDir, '--work-tree', resolvedTree, 'commit', '-m', commitMsg],
      resolvedTree,
    );
    if (commitRes.code !== 0) {
      return { ok: false, committed: false, summary: commitRes.stderr || 'Ghost commit failed' };
    }

    return { ok: true, committed: true, summary: commitMsg };
  }

  public async getDiff(workTree: string, relPath: string): Promise<string> {
    const resolvedTree = path.resolve(workTree || this.workspaceRoot);
    const ghostDir = this.getGhostDir(resolvedTree);
    const safePath = this.resolveSafePath(resolvedTree, relPath);
    if (!fs.existsSync(path.join(ghostDir, 'HEAD'))) {
      return '';
    }
    const res = await this.execRawGit(
      ['--git-dir', ghostDir, '--work-tree', resolvedTree, 'diff', 'HEAD', '--', safePath],
      resolvedTree,
    );
    return res.stdout || '';
  }
}
