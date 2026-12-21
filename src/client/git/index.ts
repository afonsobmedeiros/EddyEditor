import type { Extension } from '@codemirror/state';
import type { GitChangedFile, GitOperationKind, GitStatusSnapshot } from '../../shared/gitTypes.js';
import { api } from '../api.js';
import {
  acceptMergeSide,
  hasMergeConflicts,
  openMergeConflictModal,
} from '../components/MergeConflictModal.js';
import type { PaletteCommand } from '../components/QuickOpenModal.js';
import { iconSvg } from '../icons.js';
import { store } from '../state.js';
import './git.css';
import { gitClient } from './gitClient.js';
import { GitDiffView } from './GitDiffView.js';
import { createGitGutterExtension } from './gitGutterExtension.js';
import { GitModals } from './GitOperationModal.js';
import { GIT_OPERATION_GROUPS } from './gitOperationsMeta.js';
import { GitSidebar } from './GitSidebar.js';

export interface GitHostBridge {
  isSidebarVisible: () => boolean;
  setSidebarVisible: (visible: boolean) => void;
  getSidebarTab: () => string;
  setSidebarTab: (tab: string) => void;
  openFile: (path: string) => void;
  onWorkspaceMutated: () => void;
  onDiffTabOpened?: () => void;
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
  onSidebarTabChanged: (tab: string) => void;
  scheduleRefresh: (delayMs?: number) => void;
  refreshNow: () => void;
  openOperation: (op: GitOperationKind) => void;
  openDiffTab: (filePath: string, staged?: boolean, workspacePath?: string) => void;
  renderActiveDiffTab: (tabPath: string | null) => void;
  onTabClosed: (tabPath: string) => void;
  getEditorExtension: (filePath: string) => Extension;
  getPaletteCommands: () => PaletteCommand[];
}

/**
 * Single isolated frontend entry point for Eddy's Git Repository Management plugin.
 */
export function mountGitFeature(host: GitHostBridge): GitFeatureHandle {
  const sidebarEl = document.getElementById('sidebar')!;
  const panePrimaryBody = document.querySelector('#pane-primary .editor-pane-body') as HTMLElement | null;
  const diffHosts = new Map<string, { el: HTMLElement; view: GitDiffView }>();
  let activeDiffTabPath: string | null = null;

  let gitMount = document.getElementById('git-sidebar-mount');
  if (!gitMount) {
    gitMount = document.createElement('div');
    gitMount.id = 'git-sidebar-mount';
    sidebarEl.appendChild(gitMount);
  }

  const statusGitBtn = document.getElementById('status-git');

  const modals = new GitModals(host.modalBackdrop, {
    onOpenFile: host.openFile,
    onNotify: host.notify,
    onWorkspaceMutated: host.onWorkspaceMutated,
  });

  const renderActiveDiffTab = (tabPath: string | null) => {
    activeDiffTabPath = tabPath;
    for (const [key, entry] of diffHosts.entries()) {
      entry.el.classList.toggle('hidden', key !== tabPath);
    }
  };

  const openDiffTab = (filePath: string, staged = false, workspacePath?: string) => {
    const cleanPath = filePath.trim();
    if (!cleanPath) return;
    const tabPath = `gitdiff://${cleanPath}`;
    const baseName = cleanPath.split('/').pop() || cleanPath;
    const tabTitle = `${baseName} (Diff)`;

    const existingTab = store.get().tabs.find((t) => t.path === tabPath);
    if (!existingTab) {
      store.update((prev) => ({
        ...prev,
        tabs: [
          ...prev.tabs,
          {
            path: tabPath,
            name: tabTitle,
            kind: 'git-diff',
            gitDiffPath: cleanPath,
            languageId: 'git-diff',
            languageLabel: 'Git Diff',
            content: '',
            savedContent: '',
            dirty: false,
            isPreview: false,
            isBinary: true,
            size: 0,
            mtimeMs: Date.now(),
            cursorLine: 1,
            cursorCol: 1,
          },
        ],
        activeTabPath: tabPath,
        focusedPane: 'primary',
      }));
    } else {
      store.update((prev) => ({
        ...prev,
        activeTabPath: tabPath,
        focusedPane: 'primary',
      }));
    }

    if (panePrimaryBody) {
      let entry = diffHosts.get(tabPath);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'git-diff-view-host hidden';
        el.dataset.gitDiffTab = tabPath;
        panePrimaryBody.appendChild(el);
        const view = new GitDiffView(
          el,
          { filePath: cleanPath, staged, workspacePath },
          {
            onOpenFile: host.openFile,
            onNotify: host.notify,
            onWorkspaceMutated: host.onWorkspaceMutated,
          },
        );
        entry = { el, view };
        diffHosts.set(tabPath, entry);
      } else {
        entry.view.setTarget({ staged, workspacePath });
      }
      renderActiveDiffTab(tabPath);
    }

    host.onDiffTabOpened?.();
  };

  const sidebar = new GitSidebar(gitMount, modals, {
    onOpenFile: host.openFile,
    onOpenDiff: (repoPath, staged, wsPath) => openDiffTab(repoPath, staged, wsPath),
    onOpenMerge: async (wsPath) => {
      try {
        const file = await api.readFile(wsPath);
        if (!hasMergeConflicts(file.content)) {
          host.notify(`No conflict markers found in ${wsPath}.`);
          host.openFile(wsPath);
          return;
        }
        openMergeConflictModal({
          filePath: wsPath,
          content: file.content,
          onAcceptMerge: async (merged) => {
            await api.writeFile(wsPath, merged);
            await gitClient.runOperation('add', { mode: 'files', paths: [wsPath] }).catch(() => {});
            host.notify(`Merge aceito, salvo e marcado como resolvido (staged) em ${wsPath}.`);
            host.onWorkspaceMutated();
            void gitClient.refreshAll();
          },
        });
      } catch (err) {
        host.notify(`Failed to open Merge Resolver: ${(err as Error).message}`);
      }
    },
    onQuickAcceptMerge: async (wsPath, side) => {
      try {
        const file = await api.readFile(wsPath);
        if (!hasMergeConflicts(file.content)) {
          host.notify(`No conflict markers found in ${wsPath}.`);
          return;
        }
        const merged = acceptMergeSide(file.content, side);
        await api.writeFile(wsPath, merged);
        await gitClient.runOperation('add', { mode: 'files', paths: [wsPath] }).catch(() => {});
        host.notify(
          side === 'x'
            ? `Alteração da branch local aceita e marcada como resolvida em ${wsPath}.`
            : `Alteração da branch incoming aceita e marcada como resolvida em ${wsPath}.`,
        );
        host.onWorkspaceMutated();
        void gitClient.refreshAll();
      } catch (err) {
        host.notify(`Merge accept failed: ${(err as Error).message}`);
      }
    },
    onNotify: host.notify,
    onWorkspaceMutated: host.onWorkspaceMutated,
  });

  const syncBadgesAndStatusBar = (
    status: GitStatusSnapshot,
    statusByPath: Map<string, GitChangedFile>,
    dirtyDirs: Set<string>,
  ) => {
    const totalChanged = status.files.length;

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

    // Live-refresh the currently visible Git Diff editor tab if open
    if (activeDiffTabPath) {
      const visibleEntry = diffHosts.get(activeDiffTabPath);
      if (visibleEntry) {
        void visibleEntry.view.reload();
      }
    }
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

    openDiffTab,

    renderActiveDiffTab,

    onTabClosed: (tabPath) => {
      const entry = diffHosts.get(tabPath);
      if (entry) {
        entry.el.remove();
        diffHosts.delete(tabPath);
      }
      if (activeDiffTabPath === tabPath) {
        activeDiffTabPath = null;
      }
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
          id: 'git-active-diff',
          label: 'Git: View Diff of Active File',
          run: () => {
            const tab = store.getActiveTab();
            if (!tab || tab.kind === 'jira' || tab.kind === 'plugin' || tab.kind === 'settings' || tab.kind === 'git-diff') {
              host.notify('Open a source file first to view its Git Diff.');
              return;
            }
            const fileInfo = gitClient.get().statusByPath.get(tab.path);
            const repoPath = fileInfo?.repoPath || tab.path;
            openDiffTab(repoPath, Boolean(fileInfo?.staged && !fileInfo?.unstaged), tab.path);
          },
        },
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
