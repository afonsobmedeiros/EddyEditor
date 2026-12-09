import type { Extension } from '@codemirror/state';
import type { GitChangedFile, GitOperationKind, GitStatusSnapshot } from '../../shared/gitTypes.js';
import type { PaletteCommand } from '../components/QuickOpenModal.js';
import { iconSvg } from '../icons.js';
import './git.css';
import { gitClient } from './gitClient.js';
import { createGitGutterExtension } from './gitGutterExtension.js';
import { GitModals } from './GitOperationModal.js';
import { GIT_OPERATION_GROUPS } from './gitOperationsMeta.js';
import { GitSidebar } from './GitSidebar.js';

export interface GitHostBridge {
  isSidebarVisible: () => boolean;
  setSidebarVisible: (visible: boolean) => void;
  getSidebarTab: () => 'explorer' | 'debug' | 'git' | 'jira';
  setSidebarTab: (tab: 'explorer' | 'debug' | 'git' | 'jira') => void;
  openFile: (path: string) => void;
  onWorkspaceMutated: () => void;
  onStatusChanged: (
    status: GitStatusSnapshot,
    statusByPath: Map<string, GitChangedFile>,
    dirtyDirs: Set<string>,
  ) => void;
  notify: (msg: string) => void;
  modalBackdrop: HTMLElement;
}

export interface GitFeatureHandle {
  onBootstrap: () => void;
  onSidebarTabChanged: (tab: 'explorer' | 'debug' | 'git' | 'jira') => void;
  scheduleRefresh: (delayMs?: number) => void;
  refreshNow: () => void;
  openOperation: (op: GitOperationKind) => void;
  getEditorExtension: (filePath: string) => Extension;
  getPaletteCommands: () => PaletteCommand[];
}

/**
 * Single isolated frontend entry point for Eddy's Git Repository Management plugin.
 */
export function mountGitFeature(host: GitHostBridge): GitFeatureHandle {
  const sidebarEl = document.getElementById('sidebar')!;
  let gitMount = document.getElementById('git-sidebar-mount');
  if (!gitMount) {
    gitMount = document.createElement('div');
    gitMount.id = 'git-sidebar-mount';
    sidebarEl.appendChild(gitMount);
  }

  const gitTabBadge = document.getElementById('git-tab-badge');
  const statusGitBtn = document.getElementById('status-git');

  const modals = new GitModals(host.modalBackdrop, {
    onOpenFile: host.openFile,
    onNotify: host.notify,
    onWorkspaceMutated: host.onWorkspaceMutated,
  });

  const sidebar = new GitSidebar(gitMount, modals, {
    onOpenFile: host.openFile,
    onNotify: host.notify,
    onWorkspaceMutated: host.onWorkspaceMutated,
  });

  const syncBadgesAndStatusBar = (
    status: GitStatusSnapshot,
    statusByPath: Map<string, GitChangedFile>,
    dirtyDirs: Set<string>,
  ) => {
    const totalChanged = status.files.length;
    if (gitTabBadge) {
      gitTabBadge.textContent = String(totalChanged);
      gitTabBadge.classList.toggle('hidden', !status.isRepo || totalChanged === 0);
    }

    if (statusGitBtn) {
      if (!status.isRepo) {
        statusGitBtn.classList.add('hidden');
      } else {
        statusGitBtn.classList.remove('hidden');
        statusGitBtn.classList.toggle('dirty', totalChanged > 0);
        const parts = [status.branch || 'HEAD'];
        if (status.ahead > 0) parts.push(`↑${status.ahead}`);
        if (status.behind > 0) parts.push(`↓${status.behind}`);
        if (totalChanged > 0) parts.push(`• ${totalChanged}`);
        statusGitBtn.innerHTML = `${iconSvg('gitBranch', 12)}<span>${parts.join(' ')}</span>`;
        const repoContext = status.isSubdirectory
          ? `\nMonorepo: ${status.repoName || status.repoRoot} (${status.workspaceFilesCount} in folder · ${status.repoFilesCount} in repo)`
          : '';
        statusGitBtn.title = `Git Branch: ${status.branch}${status.upstream ? ` → ${status.upstream}` : ''}${repoContext}\n${totalChanged} changed file(s) — Click to open Git tab (Ctrl+Shift+G)`;
      }
    }

    host.onStatusChanged(status, statusByPath, dirtyDirs);
  };

  gitClient.onStatusChanged(syncBadgesAndStatusBar);

  statusGitBtn?.addEventListener('click', () => {
    host.setSidebarVisible(true);
    host.setSidebarTab('git');
  });

  // Keyboard shortcut: Ctrl+Shift+G opens/toggles Git tab
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      if (!host.isSidebarVisible() || host.getSidebarTab() !== 'git') {
        host.setSidebarVisible(true);
        host.setSidebarTab('git');
      } else {
        host.setSidebarTab('explorer');
      }
    }
  });

  // Refresh Git status when window regains focus (catches external CLI git operations!)
  window.addEventListener('focus', () => {
    gitClient.scheduleRefresh(200);
  });

  return {
    onBootstrap: () => {
      void gitClient.refreshAll();
    },

    onSidebarTabChanged: (tab) => {
      sidebar.setVisible(tab === 'git');
    },

    scheduleRefresh: (delayMs = 350) => {
      gitClient.scheduleRefresh(delayMs);
    },

    refreshNow: () => {
      void gitClient.refreshAll();
    },

    openOperation: (op) => {
      void modals.openOperation(op);
    },

    getEditorExtension: (filePath) => createGitGutterExtension(filePath),

    getPaletteCommands: (): PaletteCommand[] => {
      const opCmds: PaletteCommand[] = GIT_OPERATION_GROUPS.flatMap((grp) =>
        grp.operations.map((op) => ({
          id: `git-op-${op.id}`,
          label: `Git (${grp.title}): ${op.label} — ${op.tooltip}`,
          run: () => void modals.openOperation(op.id),
        })),
      );
      return [
        {
          id: 'git-sidebar',
          label: 'Git: Toggle Source Control Tab',
          shortcut: 'Ctrl+Shift+G',
          run: () => {
            host.setSidebarVisible(true);
            host.setSidebarTab(host.getSidebarTab() === 'git' ? 'explorer' : 'git');
          },
        },
        {
          id: 'git-branch',
          label: 'Git: Switch or Create Branch...',
          run: () => void modals.openBranchModal(),
        },
        {
          id: 'git-refresh',
          label: 'Git: Refresh Repository Status',
          run: () => void gitClient.refreshAll(),
        },
        ...opCmds,
      ];
    },
  };
}
