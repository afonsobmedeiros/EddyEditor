/**
 * Isolated Git Repository Management Shared Types.
 * Covers repository status, changed file tree, branches, history, diffs,
 * gutter hunks, and all 10 standard Git operations with full options.
 */

export type GitFileStatusCode = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?';

export interface GitChangedFile {
  /** Workspace-relative POSIX path */
  path: string;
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
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  inMerge: boolean;
  inRebase: boolean;
  inRevert: boolean;
  files: GitChangedFile[];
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

export interface GitFileDiffResponse {
  path: string;
  staged: boolean;
  untracked: boolean;
  diff: string;
}
