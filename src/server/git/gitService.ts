import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  GitBlameLine,
  GitBranchInfo,
  GitCommitDetail,
  GitConflictKind,
  GitConflictStagesResponse,
  GitGraphCommit,
  GitProviderProfile,
  GitRemoteInfo,
  GitRepositoryOverview,
  GitStashDetail,
  GitStashEntry,
  GitStashFileDiff,
  GitChangedFile,
  GitCommitInfo,
  GitDiffHunkLine,
  GitFileDiffResponse,
  GitFileStatusCode,
  GitOperationKind,
  GitOperationResult,
  GitStatusSnapshot,
  GitTagInfo,
} from '../../shared/gitTypes.js';
import { parseRemoteUrl } from './hostingProvider.js';

interface GitExecResult {
  code: number;
  stdout: string;
  stderr: string;
  command: string;
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function normalizeGitDir(p: string): string {
  return path.resolve(p).replace(/\\/g, '/');
}

function formatCmdDisplay(args: string[]): string {
  return (
    'git ' +
    args
      .map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a))
      .join(' ')
  );
}

function resolveConflictKind(pair: string): GitConflictKind | undefined {
  switch (pair) {
    case 'UU': return 'both-modified';
    case 'AA': return 'both-added';
    case 'DD': return 'both-deleted';
    case 'DU': return 'deleted-by-us';
    case 'UD': return 'deleted-by-them';
    case 'AU': return 'added-by-us';
    case 'UA': return 'added-by-them';
    default: return undefined;
  }
}

function resolveDisplayCode(indexStatus: string, worktreeStatus: string): GitFileStatusCode {
  const pair = `${indexStatus}${worktreeStatus}`;
  if (
    pair === 'DD' ||
    pair === 'AU' ||
    pair === 'UD' ||
    pair === 'UA' ||
    pair === 'DU' ||
    pair === 'AA' ||
    pair === 'UU'
  ) {
    return 'U';
  }
  if (indexStatus === '?' && worktreeStatus === '?') return '?';
  if (worktreeStatus === 'D' || indexStatus === 'D') return 'D';
  if (indexStatus === 'R' || worktreeStatus === 'R') return 'R';
  if (indexStatus === 'C' || worktreeStatus === 'C') return 'C';
  if (indexStatus === 'A' && worktreeStatus === ' ') return 'A';
  if (worktreeStatus === 'M' || indexStatus === 'M') return 'M';
  if (indexStatus === 'A') return 'A';
  return 'M';
}

export class GitService {
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot);
  }

  private discoverParentGitRoot(): string | null {
    let cur = this.workspaceRoot;
    while (true) {
      try {
        if (fs.existsSync(path.join(cur, '.git'))) {
          return cur;
        }
      } catch {
        // ignore unreadable ancestor
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return null;
  }

  private execGit(args: string[], cwd = this.workspaceRoot, timeoutMs = 45_000): Promise<GitExecResult> {
    const safeDir = normalizeGitDir(cwd);
    const parentGit = this.discoverParentGitRoot();
    const safeArgs: string[] = ['-c', `safe.directory=${safeDir}`];
    if (parentGit) {
      const parentNorm = normalizeGitDir(parentGit);
      if (parentNorm.toLowerCase() !== safeDir.toLowerCase()) {
        safeArgs.push('-c', `safe.directory=${parentNorm}`);
      }
    }
    safeArgs.push('-c', 'safe.directory=*', '-c', 'core.quotepath=false');
    const fullArgs = [...safeArgs, ...args];
    const displayCmd = formatCmdDisplay(args);

    return new Promise((resolve) => {
      execFile(
        'git',
        fullArgs,
        {
          cwd,
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 12 * 1024 * 1024,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            LC_ALL: 'C',
          },
        },
        (err, stdout, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
          resolve({
            code,
            stdout: stdout || '',
            stderr: stderr || (err && !stderr ? err.message : ''),
            command: displayCmd,
          });
        },
      );
    });
  }

  private async getRepoRoot(): Promise<string | null> {
    const res = await this.execGit(['rev-parse', '--show-toplevel']);
    if (res.code === 0) {
      const root = res.stdout.trim();
      if (root) return path.resolve(root);
    }
    const diskRoot = this.discoverParentGitRoot();
    if (diskRoot) {
      const retry = await this.execGit(['rev-parse', '--show-toplevel'], diskRoot);
      if (retry.code === 0 && retry.stdout.trim()) {
        return path.resolve(retry.stdout.trim());
      }
      return diskRoot;
    }
    return null;
  }

  private async getGitDir(repoRoot: string): Promise<string | null> {
    const res = await this.execGit(['rev-parse', '--git-dir'], repoRoot);
    if (res.code !== 0) return null;
    const raw = res.stdout.trim();
    return raw ? path.resolve(repoRoot, raw) : null;
  }

  private toWorkspaceRelative(repoRoot: string, repoRelPosix: string): string | null {
    const abs = path.resolve(repoRoot, repoRelPosix);
    const wsNorm = process.platform === 'win32' ? this.workspaceRoot.toLowerCase() : this.workspaceRoot;
    const absNorm = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (absNorm !== wsNorm && !absNorm.startsWith(wsNorm + path.sep)) {
      return null;
    }
    const rel = path.relative(this.workspaceRoot, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }
    return toPosix(rel);
  }

  private isSubdirectoryOf(repoRoot: string): { isSubdir: boolean; subpath?: string } {
    const wsNorm = process.platform === 'win32' ? this.workspaceRoot.toLowerCase() : this.workspaceRoot;
    const repoNorm = process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot;
    if (wsNorm === repoNorm) return { isSubdir: false };
    const rel = path.relative(repoRoot, this.workspaceRoot);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return { isSubdir: false };
    }
    return { isSubdir: true, subpath: toPosix(rel) };
  }

  /**
   * Resolves either a repo-relative path or a workspace-relative path safely inside repoRoot.
   */
  private resolveSafeRepoPath(repoRoot: string, inputPath: string, preferRepoRelative = true): string {
    const cleaned = inputPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const repoNorm = process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot;

    const tryResolve = (base: string): string | null => {
      const abs = path.resolve(base, cleaned);
      const absNorm = process.platform === 'win32' ? abs.toLowerCase() : abs;
      if (absNorm !== repoNorm && !absNorm.startsWith(repoNorm + path.sep)) {
        return null;
      }
      return toPosix(path.relative(repoRoot, abs));
    };

    const { isSubdir } = this.isSubdirectoryOf(repoRoot);
    if (!isSubdir) {
      const direct = tryResolve(repoRoot);
      if (direct !== null) return direct;
      throw new Error(`Invalid path outside repository: ${inputPath}`);
    }

    if (preferRepoRelative) {
      const asRepo = tryResolve(repoRoot);
      if (asRepo !== null) {
        const wsCandidate = tryResolve(this.workspaceRoot);
        if (
          wsCandidate !== null &&
          !fs.existsSync(path.resolve(repoRoot, asRepo)) &&
          fs.existsSync(path.resolve(repoRoot, wsCandidate))
        ) {
          return wsCandidate;
        }
        return asRepo;
      }
    } else {
      const asWs = tryResolve(this.workspaceRoot);
      if (asWs !== null) return asWs;
      const asRepo = tryResolve(repoRoot);
      if (asRepo !== null) return asRepo;
    }

    throw new Error(`Invalid path outside repository: ${inputPath}`);
  }

  public async getStatus(): Promise<GitStatusSnapshot> {
    const empty: GitStatusSnapshot = {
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

    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) return empty;

    const { isSubdir, subpath } = this.isSubdirectoryOf(repoRoot);

    const [statusRes, gitDir, lastCommitList] = await Promise.all([
      this.execGit(['status', '--porcelain=v1', '-b', '-uall', '-z'], repoRoot),
      this.getGitDir(repoRoot),
      this.getLog(1),
    ]);

    if (statusRes.code !== 0) return empty;

    let branch = 'HEAD';
    let upstream: string | undefined;
    let ahead = 0;
    let behind = 0;
    const files: GitChangedFile[] = [];

    const tokens = statusRes.stdout.split('\0');
    let idx = 0;
    if (tokens[0]?.startsWith('## ')) {
      const header = tokens[0].slice(3).trim();
      idx = 1;

      if (header.startsWith('No commits yet on ')) {
        branch = header.slice('No commits yet on '.length).trim();
      } else if (header.startsWith('HEAD (no branch)')) {
        branch = 'HEAD (detached)';
      } else {
        const bracketMatch = header.match(/\[(.+)\]$/);
        const branchPart = bracketMatch ? header.slice(0, bracketMatch.index).trim() : header;
        const dotsIdx = branchPart.indexOf('...');
        if (dotsIdx >= 0) {
          branch = branchPart.slice(0, dotsIdx).trim();
          upstream = branchPart.slice(dotsIdx + 3).trim();
        } else {
          branch = branchPart;
        }
        if (bracketMatch) {
          const info = bracketMatch[1];
          const aMatch = info.match(/ahead (\d+)/);
          const bMatch = info.match(/behind (\d+)/);
          if (aMatch) ahead = Number(aMatch[1]);
          if (bMatch) behind = Number(bMatch[1]);
        }
      }
    }

    while (idx < tokens.length) {
      const entry = tokens[idx++];
      if (!entry || entry.length < 4) continue;
      const x = entry[0];
      const y = entry[1];
      const rawRepoPath = entry.slice(3).replace(/\\/g, '/');
      let origPath: string | undefined;

      // With -z, renames/copies put the original path in the next NUL token
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        const nextTok = tokens[idx++];
        if (nextTok) {
          origPath = this.toWorkspaceRelative(repoRoot, nextTok) ?? nextTok;
        }
      }

      const workspacePath = this.toWorkspaceRelative(repoRoot, rawRepoPath) ?? undefined;
      const inWorkspace = Boolean(workspacePath);

      const pair = `${x}${y}`;
      const untracked = x === '?' && y === '?';
      const conflictKind = resolveConflictKind(pair);
      const conflicted = Boolean(conflictKind);
      const staged = !untracked && !conflicted && x !== ' ';
      const unstaged = !untracked && !conflicted && y !== ' ';

      files.push({
        path: workspacePath ?? rawRepoPath,
        repoPath: rawRepoPath,
        ...(workspacePath ? { workspacePath } : {}),
        inWorkspace,
        ...(origPath ? { origPath } : {}),
        indexStatus: x,
        worktreeStatus: y,
        staged,
        unstaged,
        untracked,
        conflicted,
        ...(conflictKind ? { conflictKind } : {}),
        tracked: !untracked,
        displayCode: resolveDisplayCode(x, y),
      });
    }

    files.sort((a, b) => Number(b.inWorkspace) - Number(a.inWorkspace) || a.repoPath.localeCompare(b.repoPath));

    const inMerge = Boolean(gitDir && fs.existsSync(path.join(gitDir, 'MERGE_HEAD')));
    const inRebase = Boolean(
      gitDir &&
        (fs.existsSync(path.join(gitDir, 'rebase-merge')) || fs.existsSync(path.join(gitDir, 'rebase-apply'))),
    );
    const inRevert = Boolean(gitDir && fs.existsSync(path.join(gitDir, 'REVERT_HEAD')));
    const inCherryPick = Boolean(gitDir && fs.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD')));

    return {
      isRepo: true,
      repoRoot,
      repoName: path.basename(repoRoot) || repoRoot,
      isSubdirectory: isSubdir,
      ...(subpath ? { workspaceSubpath: subpath } : {}),
      branch,
      upstream,
      ahead,
      behind,
      inMerge,
      inRebase,
      inRevert,
      inCherryPick,
      files,
      workspaceFilesCount: files.filter((f) => f.inWorkspace).length,
      repoFilesCount: files.length,
      stagedCount: files.filter((f) => f.staged).length,
      unstagedCount: files.filter((f) => f.unstaged || f.conflicted).length,
      untrackedCount: files.filter((f) => f.untracked).length,
      conflictedCount: files.filter((f) => f.conflicted).length,
      lastCommit: lastCommitList[0],
    };
  }

  public async getBranches(): Promise<{ branches: GitBranchInfo[]; remotes: string[] }> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) return { branches: [], remotes: [] };

    const [localRes, remoteBranchRes, remoteRes] = await Promise.all([
      this.execGit(
        ['for-each-ref', '--format=%(HEAD)\t%(refname:short)\t%(upstream:short)\t%(upstream:track)', 'refs/heads'],
        repoRoot,
      ),
      this.execGit(['for-each-ref', '--format=%(refname:short)', 'refs/remotes'], repoRoot),
      this.execGit(['remote'], repoRoot),
    ]);

    const branches: GitBranchInfo[] = [];
    if (localRes.code === 0) {
      for (const line of localRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [head, name, upstream, track] = line.split('\t');
        const aheadM = track?.match(/ahead (\d+)/);
        const behindM = track?.match(/behind (\d+)/);
        branches.push({
          name: name.trim(),
          current: head.trim() === '*',
          upstream: upstream?.trim() || undefined,
          ahead: aheadM ? Number(aheadM[1]) : undefined,
          behind: behindM ? Number(behindM[1]) : undefined,
          isRemote: false,
        });
      }
    }

    if (remoteBranchRes.code === 0) {
      for (const line of remoteBranchRes.stdout.split(/\r?\n/)) {
        const name = line.trim();
        if (!name || name.endsWith('/HEAD')) continue;
        branches.push({ name, current: false, isRemote: true });
      }
    }

    const remotes =
      remoteRes.code === 0
        ? remoteRes.stdout
            .split(/\r?\n/)
            .map((r) => r.trim())
            .filter(Boolean)
        : [];

    return { branches, remotes };
  }

  public async getLog(limit = 30): Promise<GitCommitInfo[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 30));
    const sep = '\x1f';
    const recSep = '\x1e';
    const res = await this.execGit([
      'log',
      `-n`,
      String(safeLimit),
      `--format=%H${sep}%h${sep}%s${sep}%b${sep}%an${sep}%ar${sep}%D${recSep}`,
    ]);
    if (res.code !== 0 || !res.stdout.trim()) return [];

    const commits: GitCommitInfo[] = [];
    for (const rec of res.stdout.split(recSep)) {
      const cleaned = rec.replace(/^\r?\n+/, '');
      if (!cleaned.trim()) continue;
      const [hash, shortHash, subject, body, author, relativeDate, refsRaw] = cleaned.split(sep);
      if (!hash) continue;
      const refs = refsRaw
        ? refsRaw
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean)
        : undefined;
      commits.push({
        hash: hash.trim(),
        shortHash: (shortHash || hash.slice(0, 7)).trim(),
        subject: (subject || '').trim(),
        body: body?.trim() || undefined,
        author: (author || '').trim(),
        relativeDate: (relativeDate || '').trim(),
        refs: refs && refs.length > 0 ? refs : undefined,
      });
    }
    return commits;
  }

  private readTextFileForDiff(absPath: string): { isBinary: boolean; isDir: boolean; text: string } {
    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) {
      return { isBinary: false, isDir: true, text: '' };
    }
    const buf = fs.readFileSync(absPath);
    if (buf.length === 0) {
      return { isBinary: false, isDir: false, text: '' };
    }
    // Support UTF-16LE / UTF-16BE with BOM (common in .NET .csproj/.resx/.sql files on Windows)
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      return { isBinary: false, isDir: false, text: buf.subarray(2).toString('utf16le') };
    }
    if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      const swapped = Buffer.allocUnsafe(buf.length - 2);
      for (let i = 2; i + 1 < buf.length; i += 2) {
        swapped[i - 2] = buf[i + 1];
        swapped[i - 1] = buf[i];
      }
      return { isBinary: false, isDir: false, text: swapped.toString('utf16le') };
    }
    // Check for NUL bytes in first 8KB to detect binary files
    const sampleLen = Math.min(buf.length, 8192);
    for (let i = 0; i < sampleLen; i++) {
      if (buf[i] === 0) {
        return { isBinary: true, isDir: false, text: '' };
      }
    }
    let text = buf.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { isBinary: false, isDir: false, text };
  }

  private buildUntrackedDiff(repoRoot: string, repoPath: string): GitFileDiffResponse {
    const abs = path.resolve(repoRoot, repoPath);
    try {
      const read = this.readTextFileForDiff(abs);
      if (read.isDir) {
        return {
          path: repoPath,
          staged: false,
          untracked: true,
          diff: `diff --git a/${repoPath} b/${repoPath}\nSubproject / untracked directory`,
        };
      }
      if (read.isBinary) {
        return { path: repoPath, staged: false, untracked: true, diff: '(Binary or unreadable file)' };
      }
      if (read.text.length === 0) {
        return {
          path: repoPath,
          staged: false,
          untracked: true,
          diff: `diff --git a/${repoPath} b/${repoPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${repoPath}`,
        };
      }
      const lines = read.text.split(/\r?\n/);
      const previewLines = lines.slice(0, 800).map((l) => `+${l}`);
      if (lines.length > 800) {
        previewLines.push(`+... (${lines.length - 800} more lines truncated)`);
      }
      const diff = [
        `diff --git a/${repoPath} b/${repoPath}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${repoPath}`,
        `@@ -0,0 +1,${Math.min(lines.length, 800)} @@`,
        ...previewLines,
      ].join('\n');
      return { path: repoPath, staged: false, untracked: true, diff };
    } catch {
      return { path: repoPath, staged: false, untracked: true, diff: '(Binary or unreadable file)' };
    }
  }

  public async getDiff(relPath: string, staged = false): Promise<GitFileDiffResponse> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');

    const cleanedInput = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const normCmp = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const status = await this.getStatus();

    // First look up exact Git status entry so files outside workspaceRoot always use Git's exact repoPath
    let fileInfo = status.files.find(
      (f) =>
        normCmp(f.repoPath) === normCmp(cleanedInput) ||
        normCmp(f.path) === normCmp(cleanedInput) ||
        (f.workspacePath ? normCmp(f.workspacePath) === normCmp(cleanedInput) : false),
    );

    const safeRepoPath = fileInfo
      ? fileInfo.repoPath
      : this.resolveSafeRepoPath(repoRoot, cleanedInput, true);

    if (!fileInfo) {
      fileInfo = status.files.find((f) => normCmp(f.repoPath) === normCmp(safeRepoPath));
    }

    if (!staged && fileInfo?.untracked) {
      return this.buildUntrackedDiff(repoRoot, safeRepoPath);
    }

    const args = ['diff', '--no-color', '--no-ext-diff', '--unified=3'];
    if (staged) args.push('--cached');
    args.push('--', `:(literal)${safeRepoPath}`);

    const res = await this.execGit(args, repoRoot);
    if (res.stdout.trim()) {
      return {
        path: safeRepoPath,
        staged,
        untracked: false,
        diff: res.stdout,
      };
    }

    // Fallback: if working-tree diff is empty, check if file is actually untracked on disk
    if (!staged) {
      const abs = path.resolve(repoRoot, safeRepoPath);
      if (fs.existsSync(abs)) {
        const trackedCheck = await this.execGit(
          ['ls-files', '--error-unmatch', '--', `:(literal)${safeRepoPath}`],
          repoRoot,
        );
        if (trackedCheck.code !== 0) {
          return this.buildUntrackedDiff(repoRoot, safeRepoPath);
        }
      }
    }

    return {
      path: safeRepoPath,
      staged,
      untracked: false,
      diff: res.stdout || (res.stderr ? `Error: ${res.stderr}` : ''),
    };
  }

  public async getFileHunks(relPath: string): Promise<GitDiffHunkLine[]> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) return [];
    const safeRepoPath = this.resolveSafeRepoPath(repoRoot, relPath, false);

    // Diff working tree against HEAD so gutter highlights all uncommitted edits (staged + unstaged)
    const res = await this.execGit(['diff', '--no-color', '-U0', 'HEAD', '--', safeRepoPath], repoRoot);
    if (res.code !== 0 || !res.stdout) return [];

    const hunks: GitDiffHunkLine[] = [];
    const hunkRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
    for (const line of res.stdout.split(/\r?\n/)) {
      const m = line.match(hunkRe);
      if (!m) continue;
      const oldCount = m[2] !== undefined ? Number(m[2]) : 1;
      const newStart = Number(m[3]);
      const newCount = m[4] !== undefined ? Number(m[4]) : 1;

      if (oldCount === 0 && newCount > 0) {
        for (let i = 0; i < newCount; i++) {
          hunks.push({ line: newStart + i, kind: 'added' });
        }
      } else if (newCount === 0 && oldCount > 0) {
        hunks.push({ line: Math.max(1, newStart), kind: 'deleted' });
      } else {
        for (let i = 0; i < newCount; i++) {
          hunks.push({ line: newStart + i, kind: 'modified' });
        }
      }
    }
    return hunks;
  }

  public async getBlame(relPath: string): Promise<GitBlameLine[]> {
    const cleanRel = relPath.replace(/^[/\\]+/, '').replace(/\\/g, '/');
    if (!cleanRel) return [];
    const res = await this.execGit(['blame', '--line-porcelain', '--', cleanRel]);
    if (res.code !== 0 || !res.stdout) return [];

    const lines: GitBlameLine[] = [];
    const rawLines = res.stdout.split(/\r?\n/);
    const commitMeta = new Map<string, { author: string; date: string; summary: string }>();

    let curHash = '';
    let curLine = 0;
    let curAuthor = '';
    let curTime = 0;
    let curSummary = '';

    for (const raw of rawLines) {
      if (raw.startsWith('\t')) {
        if (curHash && curLine > 0) {
          const uncommitted = /^0+$/.test(curHash);
          const prev = commitMeta.get(curHash);
          const author = curAuthor || prev?.author || (uncommitted ? 'Not Committed Yet' : 'Unknown');
          const date =
            curTime > 0
              ? new Date(curTime * 1000).toISOString().slice(0, 10)
              : prev?.date || '';
          const summary = curSummary || prev?.summary || '';
          commitMeta.set(curHash, { author, date, summary });
          lines.push({
            line: curLine,
            hash: curHash,
            shortHash: uncommitted ? 'uncommitted' : curHash.slice(0, 7),
            author,
            date,
            summary,
            ...(uncommitted ? { uncommitted: true } : {}),
          });
        }
        curHash = '';
        curLine = 0;
        curAuthor = '';
        curTime = 0;
        curSummary = '';
        continue;
      }

      const headerMatch = raw.match(/^([0-9a-f]{40})\s+\d+\s+(\d+)/);
      if (headerMatch) {
        curHash = headerMatch[1];
        curLine = Number(headerMatch[2]);
        continue;
      }
      if (raw.startsWith('author ')) {
        curAuthor = raw.slice('author '.length).trim();
      } else if (raw.startsWith('author-time ')) {
        curTime = Number(raw.slice('author-time '.length).trim()) || 0;
      } else if (raw.startsWith('summary ')) {
        curSummary = raw.slice('summary '.length).trim();
      }
    }

    return lines;
  }

  public async listStashes(): Promise<GitStashEntry[]> {
    const res = await this.execGit(['stash', 'list', '--format=%gd%x09%gs%x09%ci']);
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const entries: GitStashEntry[] = [];
    for (const raw of res.stdout.split(/\r?\n/)) {
      if (!raw.trim()) continue;
      const [ref = '', message = '', dateRaw = ''] = raw.split('\t');
      const idxMatch = ref.match(/\{(\d+)\}/);
      entries.push({
        ref: ref.trim(),
        index: idxMatch ? Number(idxMatch[1]) : entries.length,
        message: message.trim() || ref.trim(),
        date: dateRaw.trim().slice(0, 16),
      });
    }
    return entries;
  }

  public async pushStash(message = '', includeUntracked = true): Promise<GitOperationResult> {
    const args = ['stash', 'push'];
    if (includeUntracked) args.push('--include-untracked');
    if (message.trim()) args.push('-m', message.trim());
    const res = await this.execGit(args);
    return this.buildResult('commit', res, message.trim() ? `Stashed: ${message.trim()}` : 'Changes stashed');
  }

  public async applyStash(ref = 'stash@{0}'): Promise<GitOperationResult> {
    const res = await this.execGit(['stash', 'apply', ref.trim() || 'stash@{0}']);
    return this.buildResult('commit', res, `Applied ${ref}`);
  }

  public async popStash(ref = 'stash@{0}'): Promise<GitOperationResult> {
    const res = await this.execGit(['stash', 'pop', ref.trim() || 'stash@{0}']);
    return this.buildResult('commit', res, `Popped ${ref}`);
  }

  public async dropStash(ref = 'stash@{0}'): Promise<GitOperationResult> {
    const res = await this.execGit(['stash', 'drop', ref.trim() || 'stash@{0}']);
    return this.buildResult('commit', res, `Dropped ${ref}`);
  }

  public async getStashDetail(ref = 'stash@{0}'): Promise<GitStashDetail> {
    const cleanRef = ref.trim() || 'stash@{0}';
    const [statRes, diffRes] = await Promise.all([
      this.execGit(['stash', 'show', '--name-status', '--include-untracked', cleanRef]),
      this.execGit(['stash', 'show', '-p', '--include-untracked', cleanRef]),
    ]);
    const fullDiff = diffRes.code === 0 ? diffRes.stdout || '' : '';
    const diffByFile = new Map<string, string>();
    if (fullDiff) {
      const chunks = fullDiff.split(/^diff --git /m);
      for (const chunk of chunks) {
        if (!chunk.trim()) continue;
        const firstLine = chunk.split(/\r?\n/, 1)[0] || '';
        const m = firstLine.match(/^a\/(.+?)\s+b\/(.+)$/);
        if (m) {
          diffByFile.set(m[2].trim(), `diff --git ${chunk}`);
        }
      }
    }

    const files: GitStashFileDiff[] = [];
    if (statRes.code === 0 && statRes.stdout) {
      for (const raw of statRes.stdout.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const parts = line.split('\t');
        const status = (parts[0] || 'M').trim();
        const filePath = (parts[parts.length - 1] || '').trim();
        if (!filePath) continue;
        files.push({
          path: filePath,
          status,
          diff: diffByFile.get(filePath) || '',
        });
      }
    }
    return { ref: cleanRef, files, fullDiff: fullDiff.slice(0, 150_000) };
  }

  public async applyStashFile(ref = 'stash@{0}', filePath: string): Promise<GitOperationResult> {
    const cleanRef = ref.trim() || 'stash@{0}';
    const cleanPath = filePath.trim().replace(/^[/\\]+/, '');
    if (!cleanPath) {
      return this.buildResult('commit', { code: 1, stdout: '', stderr: 'File path is required', command: 'git checkout' }, '');
    }
    let res = await this.execGit(['checkout', cleanRef, '--', cleanPath]);
    if (res.code !== 0) {
      res = await this.execGit(['checkout', `${cleanRef}^3`, '--', cleanPath]);
    }
    return this.buildResult('commit', res, `Applied ${cleanPath} from ${cleanRef}`);
  }

  public async getCommitDetail(hash: string): Promise<GitCommitDetail> {
    const cleanHash = hash.trim();
    if (!cleanHash || !/^[0-9a-f]{4,40}$/i.test(cleanHash)) {
      throw new Error('Invalid commit hash');
    }
    const [metaRes, statRes, diffRes] = await Promise.all([
      this.execGit(['show', '-s', '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%ci%x1f%s%x1f%b', cleanHash]),
      this.execGit(['show', '--name-status', '--format=', cleanHash]),
      this.execGit(['show', '-p', '--format=', cleanHash]),
    ]);
    if (metaRes.code !== 0) {
      throw new Error((metaRes.stderr || 'Commit not found').trim());
    }
    const [fullHash = cleanHash, shortHash = cleanHash.slice(0, 7), author = '', email = '', dateRaw = '', subject = '', body = ''] =
      (metaRes.stdout || '').split('\x1f');

    const fullDiff = diffRes.code === 0 ? diffRes.stdout || '' : '';
    const diffByFile = new Map<string, string>();
    if (fullDiff) {
      const chunks = fullDiff.split(/^diff --git /m);
      for (const chunk of chunks) {
        if (!chunk.trim()) continue;
        const firstLine = chunk.split(/\r?\n/, 1)[0] || '';
        const m = firstLine.match(/^a\/(.+?)\s+b\/(.+)$/);
        if (m) diffByFile.set(m[2].trim(), `diff --git ${chunk}`);
      }
    }

    const files: GitStashFileDiff[] = [];
    if (statRes.code === 0 && statRes.stdout) {
      for (const raw of statRes.stdout.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const parts = line.split('\t');
        const status = (parts[0] || 'M').trim();
        const filePath = (parts[parts.length - 1] || '').trim();
        if (!filePath) continue;
        files.push({
          path: filePath,
          status,
          diff: diffByFile.get(filePath) || '',
        });
      }
    }

    return {
      hash: fullHash.trim(),
      shortHash: shortHash.trim(),
      author: author.trim(),
      email: email.trim(),
      date: dateRaw.trim().slice(0, 19),
      subject: subject.trim(),
      body: body.trim(),
      files,
      fullDiff: fullDiff.slice(0, 200_000),
    };
  }

  private async buildResult(
    operation: GitOperationResult['operation'],
    res: GitExecResult,
    successSummary: string,
  ): Promise<GitOperationResult> {
    const status = await this.getStatus();
    const ok = res.code === 0;
    const errMsg = (res.stderr || res.stdout || 'Git command failed').trim();
    return {
      ok,
      operation,
      command: res.command,
      stdout: res.stdout,
      stderr: res.stderr,
      summary: ok ? successSummary : errMsg.split(/\r?\n/)[0] || `git ${operation} failed`,
      status,
    };
  }

  public async initRepo(defaultBranch = 'main'): Promise<GitOperationResult> {
    const branch = defaultBranch.trim() || 'main';
    let res = await this.execGit(['init', '-b', branch]);
    if (res.code !== 0) {
      res = await this.execGit(['init']);
    }
    return this.buildResult('init', res, `Initialized Git repository (${branch})`);
  }

  public async checkoutBranch(branch: string, createNew = false, startPoint?: string): Promise<GitOperationResult> {
    const target = branch.trim();
    if (!target) throw new Error('Branch name is required');
    if (createNew) {
      const args = ['checkout', '-b', target];
      if (startPoint?.trim()) args.push(startPoint.trim());
      const res = await this.execGit(args);
      return this.buildResult('checkout', res, `Created & switched to local branch ${target}`);
    }

    // Visual Studio-style local-first checkout:
    // If the user selects a remote-tracking branch (e.g. "origin/feature/foo"),
    // bring it to a local branch with the exact same name ("feature/foo") and track the remote,
    // or switch to the existing local branch if it already exists.
    const remoteListRes = await this.execGit(['remote']);
    const remotes =
      remoteListRes.code === 0
        ? remoteListRes.stdout
            .split(/\r?\n/)
            .map((r) => r.trim())
            .filter(Boolean)
        : [];
    const normalizedTarget = target.startsWith('remotes/') ? target.slice('remotes/'.length) : target;
    const matchedRemote = remotes.find((r) => normalizedTarget.startsWith(`${r}/`));

    if (matchedRemote) {
      const localName = normalizedTarget.slice(matchedRemote.length + 1);
      const localExists = await this.execGit(['show-ref', '--verify', '--quiet', `refs/heads/${localName}`]);
      if (localExists.code === 0) {
        const res = await this.execGit(['checkout', localName]);
        return this.buildResult('checkout', res, `Switched to local branch ${localName}`);
      }
      const res = await this.execGit(['checkout', '-b', localName, '--track', normalizedTarget]);
      return this.buildResult(
        'checkout',
        res,
        `Created local branch ${localName} tracking ${normalizedTarget}`,
      );
    }

    const res = await this.execGit(['checkout', target]);
    return this.buildResult('checkout', res, `Switched to local branch ${target}`);
  }

  public async discardFile(relPath: string, untracked = false): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const safeRepoPath = this.resolveSafeRepoPath(repoRoot, relPath, true);
    if (untracked) {
      const abs = path.resolve(repoRoot, safeRepoPath);
      if (fs.existsSync(abs)) {
        fs.rmSync(abs, { recursive: true, force: true });
      }
      const status = await this.getStatus();
      return {
        ok: true,
        operation: 'discard',
        command: `rm ${safeRepoPath}`,
        stdout: '',
        stderr: '',
        summary: `Removed untracked file ${safeRepoPath}`,
        status,
      };
    }
    const res = await this.execGit(['checkout', '--', safeRepoPath], repoRoot);
    return this.buildResult('discard', res, `Discarded changes in ${safeRepoPath}`);
  }

  public async runOperation(op: GitOperationKind, body: Record<string, unknown>): Promise<GitOperationResult> {
    switch (op) {
      case 'add':
        return this.opAdd(body);
      case 'commit':
        return this.opCommit(body);
      case 'amend':
        return this.opAmend(body);
      case 'fetch':
        return this.opFetch(body);
      case 'pull':
        return this.opPull(body);
      case 'push':
        return this.opPush(body);
      case 'merge':
        return this.opMerge(body);
      case 'rebase':
        return this.opRebase(body);
      case 'cherry-pick':
        return this.opCherryPick(body);
      case 'squash':
        return this.opSquash(body);
      case 'reset':
        return this.opReset(body);
      case 'revert':
        return this.opRevert(body);
      default:
        throw new Error(`Unsupported Git operation: ${String(op)}`);
    }
  }

  private async opAdd(body: Record<string, unknown>): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const mode = typeof body.mode === 'string' ? body.mode : 'all';
    const scope = body.scope === 'workspace' ? 'workspace' : 'repo';
    const { isSubdir, subpath } = this.isSubdirectoryOf(repoRoot);
    const rawPaths = Array.isArray(body.paths)
      ? body.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    const safePaths = rawPaths.map((p) => this.resolveSafeRepoPath(repoRoot, p, true));

    if (mode === 'unstage') {
      const targetSpecs =
        safePaths.length > 0 ? safePaths : scope === 'workspace' && isSubdir && subpath ? [subpath] : [];
      const args = targetSpecs.length > 0 ? ['reset', 'HEAD', '--', ...targetSpecs] : ['reset', 'HEAD'];
      const res = await this.execGit(args, repoRoot);
      return this.buildResult(
        'add',
        res,
        safePaths.length > 0
          ? `Unstaged ${safePaths.length} file(s)`
          : scope === 'workspace' && isSubdir
            ? `Unstaged files in ${subpath}`
            : 'Unstaged all files',
      );
    }

    const args = ['add'];
    if (body.force === true) args.push('-f');
    if (body.intentToAdd === true) args.push('-N');

    if (mode === 'files' && safePaths.length > 0) {
      args.push('--', ...safePaths);
    } else if (mode === 'tracked') {
      args.push('-u');
      if (scope === 'workspace' && isSubdir && subpath) args.push('--', subpath);
    } else {
      args.push('-A');
      if (scope === 'workspace' && isSubdir && subpath) args.push('--', subpath);
    }

    const res = await this.execGit(args, repoRoot);
    const label =
      mode === 'files' && safePaths.length > 0
        ? `Staged ${safePaths.length} file(s)`
        : mode === 'tracked'
          ? `Staged tracked modifications${scope === 'workspace' && isSubdir ? ` (${subpath})` : ''}`
          : `Staged all changes${scope === 'workspace' && isSubdir ? ` (${subpath})` : ''}`;
    return this.buildResult('add', res, label);
  }

  private async opCommit(body: Record<string, unknown>): Promise<GitOperationResult> {
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const extraBody = typeof body.body === 'string' ? body.body.trim() : '';
    if (!message) throw new Error('Commit message is required');

    const args = ['commit', '-m', message];
    if (extraBody) args.push('-m', extraBody);
    if (body.all === true) args.push('-a');
    if (body.allowEmpty === true) args.push('--allow-empty');
    if (body.noVerify === true) args.push('--no-verify');
    if (body.signoff === true) args.push('-s');

    const res = await this.execGit(args);
    return this.buildResult('commit', res, `Committed: "${message}"`);
  }

  private async opAmend(body: Record<string, unknown>): Promise<GitOperationResult> {
    const noEdit = body.noEdit === true;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const extraBody = typeof body.body === 'string' ? body.body.trim() : '';

    const args = ['commit', '--amend'];
    if (noEdit || !message) {
      args.push('--no-edit');
    } else {
      args.push('-m', message);
      if (extraBody) args.push('-m', extraBody);
    }
    if (body.all === true) args.push('-a');
    if (body.noVerify === true) args.push('--no-verify');
    if (body.resetAuthor === true) args.push('--reset-author');

    const res = await this.execGit(args);
    return this.buildResult('amend', res, noEdit ? 'Amended last commit (kept message)' : `Amended commit: "${message}"`);
  }

  private async opPull(body: Record<string, unknown>): Promise<GitOperationResult> {
    const remote = typeof body.remote === 'string' ? body.remote.trim() : '';
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    const strategy = typeof body.strategy === 'string' ? body.strategy : 'default';

    const args = ['pull'];
    if (strategy === 'rebase') args.push('--rebase');
    else if (strategy === 'ff-only') args.push('--ff-only');
    else if (strategy === 'no-ff') args.push('--no-ff');

    if (body.autostash === true) args.push('--autostash');
    if (body.prune === true) args.push('--prune');
    if (body.tags === true) args.push('--tags');

    if (remote) {
      args.push(remote);
      if (branch) args.push(branch);
    }

    const res = await this.execGit(args, this.workspaceRoot, 90_000);
    return this.buildResult('pull', res, `Pulled latest changes${remote ? ` from ${remote}` : ''}`);
  }

  private async opPush(body: Record<string, unknown>): Promise<GitOperationResult> {
    const remote = typeof body.remote === 'string' ? body.remote.trim() : '';
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    const forceMode = typeof body.forceMode === 'string' ? body.forceMode : 'none';

    const args = ['push'];
    if (body.setUpstream === true) args.push('-u');
    if (body.followTags === true) args.push('--follow-tags');
    if (body.tags === true) args.push('--tags');
    if (forceMode === 'force-with-lease') args.push('--force-with-lease');
    else if (forceMode === 'force') args.push('--force');

    if (remote) {
      args.push(remote);
      if (branch) args.push(branch);
    }

    const res = await this.execGit(args, this.workspaceRoot, 90_000);
    return this.buildResult('push', res, `Pushed commits${remote ? ` to ${remote}` : ''}`);
  }

  private async opMerge(body: Record<string, unknown>): Promise<GitOperationResult> {
    const action = typeof body.action === 'string' ? body.action : 'run';
    if (action === 'abort') {
      const res = await this.execGit(['merge', '--abort']);
      return this.buildResult('merge', res, 'Merge aborted');
    }
    if (action === 'continue') {
      const res = await this.execGit(['merge', '--continue']);
      return this.buildResult('merge', res, 'Merge continued');
    }

    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    if (!branch) throw new Error('Source branch is required for merge');

    const mode = typeof body.mode === 'string' ? body.mode : 'default';
    const args = ['merge'];
    if (mode === 'no-ff') args.push('--no-ff');
    else if (mode === 'ff-only') args.push('--ff-only');
    if (body.squash === true) args.push('--squash');
    if (body.noCommit === true) args.push('--no-commit');
    if (typeof body.message === 'string' && body.message.trim()) {
      args.push('-m', body.message.trim());
    }
    args.push(branch);

    const res = await this.execGit(args);
    return this.buildResult('merge', res, `Merged "${branch}" into current branch`);
  }

  private async opRebase(body: Record<string, unknown>): Promise<GitOperationResult> {
    const action = typeof body.action === 'string' ? body.action : 'run';
    if (action === 'continue') {
      const res = await this.execGit(['-c', 'core.editor=true', 'rebase', '--continue']);
      return this.buildResult('rebase', res, 'Rebase continued');
    }
    if (action === 'skip') {
      const res = await this.execGit(['rebase', '--skip']);
      return this.buildResult('rebase', res, 'Skipped commit during rebase');
    }
    if (action === 'abort') {
      const res = await this.execGit(['rebase', '--abort']);
      return this.buildResult('rebase', res, 'Rebase aborted');
    }

    const onto = typeof body.onto === 'string' ? body.onto.trim() : '';
    if (!onto) throw new Error('Target branch or ref is required for rebase');

    const args = ['rebase'];
    if (body.autostash === true) args.push('--autostash');
    if (body.rebaseMerges === true) args.push('--rebase-merges');
    args.push(onto);

    const res = await this.execGit(args);
    return this.buildResult('rebase', res, `Rebased current branch onto "${onto}"`);
  }

  private async opSquash(body: Record<string, unknown>): Promise<GitOperationResult> {
    const mode = typeof body.mode === 'string' ? body.mode : 'last-n';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const extraBody = typeof body.body === 'string' ? body.body.trim() : '';

    if (mode === 'branch') {
      const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
      if (!branch) throw new Error('Branch is required for squash-merge');
      const mergeRes = await this.execGit(['merge', '--squash', branch]);
      if (mergeRes.code !== 0) {
        return this.buildResult('squash', mergeRes, '');
      }
      if (body.autoCommit !== false) {
        const finalMsg = message || `Squash merge branch '${branch}'`;
        const cArgs = ['commit', '-m', finalMsg];
        if (extraBody) cArgs.push('-m', extraBody);
        const cRes = await this.execGit(cArgs);
        return this.buildResult('squash', cRes, `Squash-merged "${branch}" into 1 commit`);
      }
      return this.buildResult('squash', mergeRes, `Squashed changes from "${branch}" into staging area`);
    }

    // mode === 'last-n': safely squash last N commits using `git reset --soft HEAD~N` + `git commit`
    const count = Math.floor(Number(body.count) || 0);
    if (count < 2) throw new Error('Squash requires at least 2 commits');
    if (!message) throw new Error('Combined commit message is required for squash');

    // Verify HEAD~count exists before resetting
    const verify = await this.execGit(['rev-parse', '--verify', `HEAD~${count}`]);
    if (verify.code !== 0) {
      throw new Error(`Cannot squash ${count} commits: HEAD~${count} does not exist (need at least ${count + 1} commits in branch history).`);
    }

    const resetRes = await this.execGit(['reset', '--soft', `HEAD~${count}`]);
    if (resetRes.code !== 0) {
      return this.buildResult('squash', resetRes, '');
    }

    const commitArgs = ['commit', '-m', message];
    if (extraBody) commitArgs.push('-m', extraBody);
    const commitRes = await this.execGit(commitArgs);
    return this.buildResult(
      'squash',
      {
        ...commitRes,
        command: `${resetRes.command} && ${commitRes.command}`,
      },
      `Squashed last ${count} commits into: "${message}"`,
    );
  }

  private async opReset(body: Record<string, unknown>): Promise<GitOperationResult> {
    const mode = body.mode === 'soft' || body.mode === 'hard' ? body.mode : 'mixed';
    const target = typeof body.target === 'string' && body.target.trim() ? body.target.trim() : 'HEAD';
    const res = await this.execGit(['reset', `--${mode}`, target]);
    return this.buildResult('reset', res, `Reset (--${mode}) to ${target}`);
  }

  private async opRevert(body: Record<string, unknown>): Promise<GitOperationResult> {
    const action = typeof body.action === 'string' ? body.action : 'run';
    if (action === 'abort') {
      const res = await this.execGit(['revert', '--abort']);
      return this.buildResult('revert', res, 'Revert aborted');
    }
    if (action === 'continue') {
      const res = await this.execGit(['-c', 'core.editor=true', 'revert', '--continue']);
      return this.buildResult('revert', res, 'Revert continued');
    }

    const commit = typeof body.commit === 'string' ? body.commit.trim() : '';
    if (!commit) throw new Error('Target commit hash or ref is required for revert');

    const args = ['revert', '--no-edit'];
    if (body.noCommit === true) args.push('--no-commit');
    const mainline = Number(body.mainline);
    if (Number.isInteger(mainline) && mainline >= 1) {
      args.push('-m', String(mainline));
    }
    args.push(commit);

    const res = await this.execGit(args);
    return this.buildResult(
      'revert',
      res,
      body.noCommit === true ? `Reverted ${commit.slice(0, 8)} (staged without committing)` : `Reverted commit ${commit.slice(0, 8)}`,
    );
  }

  private async opFetch(body: Record<string, unknown>): Promise<GitOperationResult> {
    const args = ['fetch'];
    if (body.all !== false) args.push('--all');
    if (body.prune !== false) args.push('--prune');
    if (body.tags === true) args.push('--tags');
    if (typeof body.remote === 'string' && body.remote.trim() && body.all === false) {
      args.push(body.remote.trim());
    }
    const res = await this.execGit(args);
    return this.buildResult('fetch', res, 'Fetched remote updates');
  }

  private async opCherryPick(body: Record<string, unknown>): Promise<GitOperationResult> {
    const action = typeof body.action === 'string' ? body.action : 'run';
    if (action === 'abort') {
      const res = await this.execGit(['cherry-pick', '--abort']);
      return this.buildResult('cherry-pick', res, 'Cherry-pick aborted');
    }
    if (action === 'continue') {
      const res = await this.execGit(['-c', 'core.editor=true', 'cherry-pick', '--continue']);
      return this.buildResult('cherry-pick', res, 'Cherry-pick continued');
    }
    if (action === 'skip') {
      const res = await this.execGit(['cherry-pick', '--skip']);
      return this.buildResult('cherry-pick', res, 'Cherry-pick skipped');
    }
    const commit = typeof body.commit === 'string' ? body.commit.trim() : '';
    if (!commit) throw new Error('Target commit hash is required for cherry-pick');
    const args = ['cherry-pick'];
    if (body.noCommit === true) args.push('--no-commit');
    args.push(commit);
    const res = await this.execGit(args);
    return this.buildResult('cherry-pick', res, `Cherry-picked commit ${commit.slice(0, 8)}`);
  }

  public async getConflictStages(filePath: string): Promise<GitConflictStagesResponse> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const repoPath = this.resolveSafeRepoPath(repoRoot, filePath, true);
    const status = await this.getStatus();
    const fileEntry = status.files.find((f) => f.repoPath === repoPath);

    const readStage = async (stage: 1 | 2 | 3): Promise<string | null> => {
      const res = await this.execGit(['show', `:${stage}:${repoPath}`], repoRoot);
      return res.code === 0 ? res.stdout : null;
    };

    const [base, ours, theirs] = await Promise.all([readStage(1), readStage(2), readStage(3)]);

    let working: string | null = null;
    let isBinary = false;
    const absPath = path.resolve(repoRoot, repoPath);
    if (fs.existsSync(absPath)) {
      const buf = fs.readFileSync(absPath);
      const sampleLen = Math.min(buf.length, 8192);
      for (let i = 0; i < sampleLen; i++) {
        if (buf[i] === 0) {
          isBinary = true;
          break;
        }
      }
      if (!isBinary) {
        working = buf.toString('utf8');
      }
    }

    if (!isBinary) {
      const checkBin = (s: string | null) => Boolean(s && s.includes('\0'));
      if (checkBin(base) || checkBin(ours) || checkBin(theirs)) isBinary = true;
    }

    return {
      path: fileEntry?.workspacePath ?? repoPath,
      repoPath,
      conflictKind: fileEntry?.conflictKind,
      base: isBinary ? null : base,
      ours: isBinary ? null : ours,
      theirs: isBinary ? null : theirs,
      working,
      isBinary,
    };
  }

  public async resolveConflict(
    filePath: string,
    strategy: 'ours' | 'theirs' | 'delete' | 'mark-resolved',
  ): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const repoPath = this.resolveSafeRepoPath(repoRoot, filePath, true);

    if (strategy === 'delete') {
      const rmRes = await this.execGit(['rm', '-f', '--', repoPath], repoRoot);
      return this.buildResult('resolve', rmRes, `Deleted conflicted file ${repoPath}`);
    }

    if (strategy === 'mark-resolved') {
      const addRes = await this.execGit(['add', '--', repoPath], repoRoot);
      return this.buildResult('resolve', addRes, `Marked ${repoPath} as resolved`);
    }

    const flag = strategy === 'ours' ? '--ours' : '--theirs';
    const coRes = await this.execGit(['checkout', flag, '--', repoPath], repoRoot);
    if (coRes.code !== 0) {
      return this.buildResult('resolve', coRes, '');
    }
    const addRes = await this.execGit(['add', '--', repoPath], repoRoot);
    return this.buildResult(
      'resolve',
      {
        ...addRes,
        command: `${coRes.command} && ${addRes.command}`,
      },
      `Resolved ${repoPath} using ${strategy === 'ours' ? 'Current (Ours)' : 'Incoming (Theirs)'}`,
    );
  }

  public async getRepositoryOverview(
    limit = 80,
    customProfiles: GitProviderProfile[] = [],
  ): Promise<GitRepositoryOverview> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) {
      return { remotes: [], tags: [], submodules: [], worktrees: [], commits: [] };
    }

    const [remoteRes, tagRes, subRes, wtRes, logRes, outRes, inRes] = await Promise.all([
      this.execGit(['remote', '-v'], repoRoot),
      this.execGit(
        ['for-each-ref', '--sort=-creatordate', '--format=%(refname:short)\t%(objectname:short)\t%(creatordate:relative)\t%(contents:subject)', 'refs/tags'],
        repoRoot,
      ),
      this.execGit(['submodule', 'status'], repoRoot),
      this.execGit(['worktree', 'list', '--porcelain'], repoRoot),
      this.execGit(
        ['log', '--all', `-n`, String(Math.max(10, Math.min(limit, 300))), '--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ar%x1f%aI%x1f%D%x1f%s'],
        repoRoot,
      ),
      this.execGit(['rev-list', '@{u}..HEAD'], repoRoot),
      this.execGit(['rev-list', 'HEAD..@{u}'], repoRoot),
    ]);

    const outgoingSet = new Set(outRes.code === 0 ? outRes.stdout.split(/\r?\n/).filter(Boolean) : []);
    const incomingSet = new Set(inRes.code === 0 ? inRes.stdout.split(/\r?\n/).filter(Boolean) : []);

    const remoteMap = new Map<string, GitRemoteInfo>();
    if (remoteRes.code === 0) {
      for (const line of remoteRes.stdout.split(/\r?\n/)) {
        const m = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
        if (!m) continue;
        const [, name, url, kind] = m;
        const parsed = parseRemoteUrl(url, customProfiles);
        const existing = remoteMap.get(name) ?? {
          name,
          fetchUrl: url,
          pushUrl: url,
          providerKind: parsed?.providerKind ?? 'custom',
          webUrl: parsed?.webUrl,
        };
        if (kind === 'fetch') existing.fetchUrl = url;
        else existing.pushUrl = url;
        if (!existing.webUrl && parsed?.webUrl) existing.webUrl = parsed.webUrl;
        remoteMap.set(name, existing);
      }
    }

    const tags: GitTagInfo[] = [];
    if (tagRes.code === 0) {
      for (const line of tagRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [name, hash, date, message] = line.split('\t');
        tags.push({ name, hash, date, message });
      }
    }

    const submodules: Array<{ path: string; hash: string; status: string }> = [];
    if (subRes.code === 0) {
      for (const line of subRes.stdout.split(/\r?\n/)) {
        const m = line.match(/^([ +-U])([0-9a-f]+)\s+(\S+)/);
        if (!m) continue;
        submodules.push({
          status: m[1] === '-' ? 'uninitialized' : m[1] === '+' ? 'modified' : m[1] === 'U' ? 'conflict' : 'clean',
          hash: m[2].slice(0, 8),
          path: m[3],
        });
      }
    }

    const worktrees: Array<{ path: string; head: string; branch?: string }> = [];
    if (wtRes.code === 0) {
      let cur: { path: string; head: string; branch?: string } | null = null;
      for (const line of wtRes.stdout.split(/\r?\n/)) {
        if (line.startsWith('worktree ')) {
          if (cur) worktrees.push(cur);
          cur = { path: line.slice(9).trim(), head: '' };
        } else if (cur && line.startsWith('HEAD ')) {
          cur.head = line.slice(5).trim().slice(0, 8);
        } else if (cur && line.startsWith('branch ')) {
          cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
        }
      }
      if (cur) worktrees.push(cur);
    }

    const commits: GitGraphCommit[] = [];
    if (logRes.code === 0) {
      for (const line of logRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [hash, shortHash, parentsRaw, author, email, relativeDate, isoDate, refsRaw, subject] = line.split('\x1f');
        const parents = parentsRaw ? parentsRaw.trim().split(/\s+/).filter(Boolean) : [];
        const refs = refsRaw
          ? refsRaw
              .split(',')
              .map((r) => r.trim())
              .filter(Boolean)
          : undefined;
        commits.push({
          hash,
          shortHash,
          parents,
          author,
          email,
          relativeDate,
          isoDate,
          subject: subject || '',
          ...(outgoingSet.has(hash) ? { isOutgoing: true } : {}),
          ...(incomingSet.has(hash) ? { isIncoming: true } : {}),
          ...(refs && refs.length > 0 ? { refs } : {}),
        });
      }
    }

    return {
      remotes: Array.from(remoteMap.values()),
      tags,
      submodules,
      worktrees,
      commits,
    };
  }

  public async manageRemote(
    action: 'add' | 'set-url' | 'remove',
    name: string,
    url?: string,
  ): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const cleanName = name.trim();
    if (!cleanName) throw new Error('Remote name is required');

    let args: string[];
    if (action === 'remove') {
      args = ['remote', 'remove', cleanName];
    } else if (action === 'set-url') {
      if (!url?.trim()) throw new Error('Remote URL is required');
      args = ['remote', 'set-url', cleanName, url.trim()];
    } else {
      if (!url?.trim()) throw new Error('Remote URL is required');
      args = ['remote', 'add', cleanName, url.trim()];
    }
    const res = await this.execGit(args, repoRoot);
    return this.buildResult('fetch', res, `Remote "${cleanName}" ${action} completed`);
  }

  public async manageTag(
    action: 'create' | 'delete',
    name: string,
    target?: string,
    message?: string,
  ): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const cleanName = name.trim();
    if (!cleanName) throw new Error('Tag name is required');

    let args: string[];
    if (action === 'delete') {
      args = ['tag', '-d', cleanName];
    } else if (message?.trim()) {
      args = ['tag', '-a', cleanName, '-m', message.trim()];
      if (target?.trim()) args.push(target.trim());
    } else {
      args = ['tag', cleanName];
      if (target?.trim()) args.push(target.trim());
    }
    const res = await this.execGit(args, repoRoot);
    return this.buildResult('commit', res, `Tag "${cleanName}" ${action}d`);
  }

  public async cloneRepo(url: string, targetDir: string): Promise<GitOperationResult> {
    const cleanUrl = url.trim();
    const cleanDir = targetDir.trim();
    if (!cleanUrl) throw new Error('Repository URL is required');
    if (!cleanDir) throw new Error('Target directory is required');
    const resolvedTarget = path.resolve(this.workspaceRoot, cleanDir);
    const res = await this.execGit(['clone', cleanUrl, resolvedTarget], this.workspaceRoot, 120_000);
    return this.buildResult('init', res, `Cloned ${cleanUrl} into ${resolvedTarget}`);
  }

  public async ignorePath(filePath: string): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const repoPath = this.resolveSafeRepoPath(repoRoot, filePath, true);
    const gitignorePath = path.join(repoRoot, '.gitignore');
    const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
    const lines = existing.split(/\r?\n/);
    if (!lines.includes(repoPath)) {
      const next = (existing && !existing.endsWith('\n') ? existing + '\n' : existing) + repoPath + '\n';
      fs.writeFileSync(gitignorePath, next, 'utf8');
    }
    const status = await this.getStatus();
    return {
      ok: true,
      operation: 'add',
      command: `echo "${repoPath}" >> .gitignore`,
      stdout: '',
      stderr: '',
      summary: `Added "${repoPath}" to .gitignore`,
      status,
    };
  }

  public async applyHunkPatch(
    patch: string,
    opts: { cached?: boolean; reverse?: boolean } = {},
  ): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const args = ['apply', '--unidiff-zero', '--whitespace=nowarn'];
    if (opts.cached) args.push('--cached');
    if (opts.reverse) args.push('--reverse');

    const safeArgs = ['-c', 'safe.directory=*', ...args];
    const displayCmd = formatCmdDisplay(args);

    const execRes = await new Promise<GitExecResult>((resolve) => {
      const child = execFile(
        'git',
        safeArgs,
        {
          cwd: repoRoot,
          timeout: 30_000,
          windowsHide: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        },
        (err, stdout, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
          resolve({
            code,
            stdout: stdout || '',
            stderr: stderr || (err && !stderr ? err.message : ''),
            command: displayCmd,
          });
        },
      );
      child.stdin?.end(patch, 'utf8');
    });

    const label = opts.cached
      ? opts.reverse
        ? 'Unstaged hunk'
        : 'Staged hunk'
      : 'Reverted hunk';
    return this.buildResult('add', execRes, label);
  }

  public async manageBranch(
    action: 'rename' | 'delete' | 'set-upstream',
    name: string,
    arg2?: string,
    force = false,
  ): Promise<GitOperationResult> {
    const repoRoot = await this.getRepoRoot();
    if (!repoRoot) throw new Error('Not a Git repository');
    const cleanName = name.trim();
    if (!cleanName) throw new Error('Branch name is required');

    let args: string[];
    if (action === 'delete') {
      args = ['branch', force ? '-D' : '-d', cleanName];
    } else if (action === 'rename') {
      if (!arg2?.trim()) throw new Error('New branch name is required');
      args = ['branch', '-m', cleanName, arg2.trim()];
    } else {
      if (!arg2?.trim()) throw new Error('Upstream branch is required');
      args = ['branch', `--set-upstream-to=${arg2.trim()}`, cleanName];
    }
    const res = await this.execGit(args, repoRoot);
    return this.buildResult('checkout', res, `Branch "${cleanName}" ${action} completed`);
  }

  public async getGitConfig(): Promise<{
    local: Record<string, string>;
    global: Record<string, string>;
  }> {
    const repoRoot = await this.getRepoRoot();
    const keys = ['user.name', 'user.email', 'pull.rebase', 'pull.ff', 'fetch.prune', 'init.defaultBranch'];
    const readScope = async (scope: '--local' | '--global') => {
      const out: Record<string, string> = {};
      if (scope === '--local' && !repoRoot) return out;
      const cwd = repoRoot || this.workspaceRoot;
      for (const k of keys) {
        const res = await this.execGit(['config', scope, '--get', k], cwd);
        if (res.code === 0) out[k] = res.stdout.trim();
      }
      return out;
    };
    const [local, global] = await Promise.all([readScope('--local'), readScope('--global')]);
    return { local, global };
  }

  public async setGitConfig(
    scope: 'local' | 'global',
    entries: Record<string, string>,
  ): Promise<{ ok: boolean; config: { local: Record<string, string>; global: Record<string, string> } }> {
    const repoRoot = await this.getRepoRoot();
    const cwd = repoRoot || this.workspaceRoot;
    const flag = scope === 'global' ? '--global' : '--local';
    const allowed = new Set(['user.name', 'user.email', 'pull.rebase', 'pull.ff', 'fetch.prune', 'init.defaultBranch']);
    for (const [k, v] of Object.entries(entries)) {
      if (!allowed.has(k)) continue;
      if (!v.trim()) {
        await this.execGit(['config', flag, '--unset', k], cwd);
      } else {
        await this.execGit(['config', flag, k, v.trim()], cwd);
      }
    }
    return { ok: true, config: await this.getGitConfig() };
  }
}
