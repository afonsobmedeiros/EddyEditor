/**
 * Isolated Git Repository Management Shared Types.
 * Covers repository status, changed file tree, branches, history, diffs,
 * gutter hunks, and all 10 standard Git operations with full options.
 */

export type GitFileStatusCode = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?';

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
  | 'pull'
  | 'push'
  | 'merge'
  | 'rebase'
  | 'squash'
  | 'reset'
  | 'revert';

export interface GitOperationResult {
  ok: boolean;
  operation: GitOperationKind | 'init' | 'checkout' | 'discard';
  command: string;
  stdout: string;
  stderr: string;
  summary: string;
  status: GitStatusSnapshot;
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
