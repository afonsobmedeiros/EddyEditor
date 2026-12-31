/**
 * Isolated Git Repository Management Shared Types.
 * Covers repository status, changed file tree, branches, history, diffs,
 * gutter hunks, and all 10 standard Git operations with full options.
 */

export type GitFileStatusCode = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?';

export type GitConflictKind =
  | 'both-modified'
  | 'both-added'
  | 'both-deleted'
  | 'deleted-by-us'
  | 'deleted-by-them'
  | 'added-by-us'
  | 'added-by-them';

export interface GitChangedFile {
  /** Workspace-relative POSIX path when inside workspace, otherwise repo-relative POSIX path */
  path: string;
  /** Always relative to Git repository root (POSIX) — used for all git commands */
  repoPath: string;
  /** Workspace-relative POSIX path when file belongs to the currently opened folder */
  workspacePath?: string;
  /** True when the file is inside the currently opened workspace folder */
  inWorkspace: boolean;
  /** Original path when renamed/copied */
  origPath?: string;
  /** Raw X code from `git status --porcelain=v1` */
  indexStatus: string;
  /** Raw Y code from `git status --porcelain=v1` */
  worktreeStatus: string;
  /** True if file has staged changes in index */
  staged: boolean;
  /** True if file has unstaged working-tree changes */
  unstaged: boolean;
  /** True if newly created and not yet tracked by Git */
  untracked: boolean;
  /** True if file has merge/rebase/revert conflict */
  conflicted: boolean;
  /** Specific conflict type from porcelain XY pair */
  conflictKind?: GitConflictKind;
  /** True if tracked by Git (not untracked) */
  tracked: boolean;
  /** Primary display code for badges & visual context */
  displayCode: GitFileStatusCode;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  isRemote: boolean;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  body?: string;
  author: string;
  relativeDate: string;
  refs?: string[];
}

export interface GitStatusSnapshot {
  isRepo: boolean;
  repoRoot?: string;
  repoName?: string;
  /** True when the opened workspace is a subfolder inside a larger Git monorepo */
  isSubdirectory: boolean;
  /** Relative POSIX path from repoRoot to workspaceRoot when isSubdirectory is true */
  workspaceSubpath?: string;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  inMerge: boolean;
  inRebase: boolean;
  inRevert: boolean;
  inCherryPick: boolean;
  files: GitChangedFile[];
  workspaceFilesCount: number;
  repoFilesCount: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  lastCommit?: GitCommitInfo;
}

export type GitOperationKind =
  | 'add'
  | 'commit'
  | 'amend'
  | 'fetch'
  | 'pull'
  | 'push'
  | 'merge'
  | 'rebase'
  | 'cherry-pick'
  | 'squash'
  | 'reset'
  | 'revert';

export interface GitOperationResult {
  ok: boolean;
  operation: GitOperationKind | 'init' | 'checkout' | 'discard' | 'resolve';
  command: string;
  stdout: string;
  stderr: string;
  summary: string;
  status: GitStatusSnapshot;
}

export interface GitConflictStagesResponse {
  path: string;
  repoPath: string;
  conflictKind?: GitConflictKind;
  base: string | null;
  ours: string | null;
  theirs: string | null;
  working: string | null;
  isBinary: boolean;
}

export interface GitDiffHunkLine {
  line: number;
  kind: 'added' | 'modified' | 'deleted';
}

export interface GitBlameLine {
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  summary: string;
  uncommitted?: boolean;
}

export interface GitStashEntry {
  ref: string;
  index: number;
  message: string;
  date: string;
}

export interface GitStashFileDiff {
  path: string;
  status: string;
  diff: string;
}

export interface GitStashDetail {
  ref: string;
  files: GitStashFileDiff[];
  fullDiff: string;
}

export interface GitCommitDetail {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  date: string;
  subject: string;
  body: string;
  files: GitStashFileDiff[];
  fullDiff: string;
}

export interface GitFileDiffResponse {
  path: string;
  staged: boolean;
  untracked: boolean;
  diff: string;
}

export type GhostTrackedFileStatus = 'new' | 'modified' | 'synced' | 'deleted';

export interface GhostFileInfo {
  /** Workspace-relative POSIX path when inside workspace, otherwise repo-relative POSIX path */
  path: string;
  /** Relative to workTree root (POSIX) */
  repoPath: string;
  /** Workspace-relative POSIX path when inside currently opened folder */
  workspacePath?: string;
  inWorkspace: boolean;
  status: GhostTrackedFileStatus;
  trackedInGhost: boolean;
  existsOnDisk: boolean;
}

export interface GhostSnapshotCommit {
  hash: string;
  shortHash: string;
  subject: string;
  relativeDate: string;
}

export interface GhostStatusResponse {
  ghostDir: string;
  workTree: string;
  files: GhostFileInfo[];
  commits: GhostSnapshotCommit[];
}

export interface GitRemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string;
  providerKind: GitHostingProviderKind;
  webUrl?: string;
}

export interface GitTagInfo {
  name: string;
  hash: string;
  date?: string;
  message?: string;
}

export interface GitGraphCommit extends GitCommitInfo {
  parents: string[];
  email?: string;
  isoDate?: string;
  isOutgoing?: boolean;
  isIncoming?: boolean;
}

export interface GitRepositoryOverview {
  remotes: GitRemoteInfo[];
  tags: GitTagInfo[];
  submodules: Array<{ path: string; hash: string; status: string }>;
  worktrees: Array<{ path: string; head: string; branch?: string }>;
  commits: GitGraphCommit[];
}

export type GitHostingProviderKind = 'github' | 'gitlab' | 'custom';

export interface GitProviderProfile {
  id: string;
  name: string;
  kind: GitHostingProviderKind;
  /** Base web URL, e.g. https://github.com, https://gitlab.com, https://git.company.com */
  baseUrl: string;
  /** Optional API base URL (defaults to https://api.github.com or <baseUrl>/api/v4) */
  apiUrl?: string;
  /** Secret key name in ~/.eddy/secrets.json (never stores raw token in config) */
  secretKey?: string;
  /** Optional URL templates for custom providers */
  commitUrlTemplate?: string;
  prCreateUrlTemplate?: string;
  isDefault?: boolean;
}

export interface GitPullRequestInfo {
  id: number | string;
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft?: boolean;
  author: string;
  sourceBranch: string;
  targetBranch: string;
  webUrl: string;
  createdAt: string;
  updatedAt: string;
  commentsCount?: number;
  providerKind: GitHostingProviderKind;
}

export interface GitPullRequestComment {
  id: string | number;
  author: string;
  body: string;
  path?: string;
  line?: number;
  createdAt: string;
}

export interface GitPullRequestDetail extends GitPullRequestInfo {
  body: string;
  files: GitStashFileDiff[];
  comments: GitPullRequestComment[];
  mergeable?: boolean;
}
