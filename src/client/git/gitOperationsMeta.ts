import type { GitOperationKind } from '../../shared/gitTypes.js';
import type { IconName } from '../icons.js';

export interface GitOperationMeta {
  id: GitOperationKind;
  label: string;
  icon: IconName;
  tooltip: string;
  description: string;
  danger?: boolean;
}

export interface GitOperationGroup {
  id: 'stage-commit' | 'remote-sync' | 'branch-history' | 'undo-recovery';
  title: string;
  subtitle: string;
  operations: GitOperationMeta[];
}

export const GIT_OPERATION_GROUPS: GitOperationGroup[] = [
  {
    id: 'stage-commit',
    title: 'Stage & Commit',
    subtitle: 'Prepare snapshot and record local history',
    operations: [
      {
        id: 'add',
        label: 'Add',
        icon: 'plus',
        tooltip: 'Stage files into the index (All, Tracked only, Specific files, or Unstage).',
        description:
          'Select which working-tree modifications or newly created files to add to the staging area (index), or unstage changes back to the working tree.',
      },
      {
        id: 'commit',
        label: 'Commit',
        icon: 'gitCommit',
        tooltip: 'Save staged changes as a new commit in the current branch history.',
        description:
          'Create a permanent snapshot of staged changes with a summary message and optional body, sign-off, stage-all (-a), or hook bypass (--no-verify).',
      },
      {
        id: 'amend',
        label: 'Amend',
        icon: 'pencil',
        tooltip: 'Update the latest commit with newly staged changes and/or a revised commit message.',
        description:
          'Rewrites the most recent commit (HEAD) to include newly staged edits or fix its message. Avoid amending commits already pushed to shared branches.',
      },
    ],
  },
  {
    id: 'remote-sync',
    title: 'Remote Sync',
    subtitle: 'Exchange commits with remote repositories',
    operations: [
      {
        id: 'pull',
        label: 'Pull',
        icon: 'gitPull',
        tooltip: 'Fetch commits from the remote repository and integrate them into the current branch.',
        description:
          'Download remote changes and integrate them using Merge (default), Rebase (--rebase), Fast-Forward Only (--ff-only), or Autostash.',
      },
      {
        id: 'push',
        label: 'Push',
        icon: 'gitPush',
        tooltip: 'Upload local commits and tags to the remote repository.',
        description:
          'Publish local branch commits to a remote (e.g. origin), optionally setting upstream tracking (-u), pushing tags (--follow-tags), or safe force (--force-with-lease).',
      },
    ],
  },
  {
    id: 'branch-history',
    title: 'Branch & History',
    subtitle: 'Integrate branches and clean up commit history',
    operations: [
      {
        id: 'merge',
        label: 'Merge',
        icon: 'gitMerge',
        tooltip: 'Combine another branch’s history into the currently checked-out branch.',
        description:
          'Integrate changes from a target branch using Fast-Forward, explicit Merge Commit (--no-ff), Squash (--squash), or No-Commit (--no-commit).',
      },
      {
        id: 'rebase',
        label: 'Rebase',
        icon: 'gitRebase',
        tooltip: 'Replay commits from the current branch cleanly on top of another branch or ref.',
        description:
          'Re-applies your local commits onto a new base branch for linear history. Supports --autostash, --rebase-merges, and conflict Continue / Skip / Abort.',
      },
      {
        id: 'squash',
        label: 'Squash',
        icon: 'layers',
        tooltip: 'Combine multiple recent commits (or a branch) into a single clean commit.',
        description:
          'Collapse the last N local commits (soft reset + recommit) or squash-merge an entire feature branch into one clean commit with a unified message.',
      },
    ],
  },
  {
    id: 'undo-recovery',
    title: 'Undo & Recovery',
    subtitle: 'Move HEAD or safely invert previous commits',
    operations: [
      {
        id: 'reset',
        label: 'Reset',
        icon: 'rotateCcw',
        tooltip: 'Move HEAD to a target commit (--soft keeps staged, --mixed unstages, --hard discards).',
        description:
          'Moves the current branch pointer to a selected commit. Choose --soft (keep staged), --mixed (keep in working tree), or --hard (permanently discard changes).',
        danger: true,
      },
      {
        id: 'revert',
        label: 'Revert',
        icon: 'undo',
        tooltip: 'Safely undo an earlier commit by creating a new inverse commit (safe for shared branches).',
        description:
          'Creates a new commit that reverses the changes introduced by an older commit without rewriting public history. Supports --no-commit and merge mainline (-m).',
      },
    ],
  },
];

export function getGitOperationMeta(op: GitOperationKind): GitOperationMeta {
  for (const g of GIT_OPERATION_GROUPS) {
    const found = g.operations.find((o) => o.id === op);
    if (found) return found;
  }
  return GIT_OPERATION_GROUPS[0].operations[0];
}
