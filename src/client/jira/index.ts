import type { AiProfileStatus, EddyConfig, JiraIssueSummary } from '../../shared/types.js';
import type { AiWorkflowLaunchOptions } from '../ai/index.js';
import type { PaletteCommand } from '../components/QuickOpenModal.js';
import type { SidebarTab } from '../state.js';
import './jira.css';
import { jiraClient } from './jiraClient.js';
import { JiraModals } from './JiraCreateModal.js';
import { JiraIssueView } from './JiraIssueView.js';
import { renderJiraSettingsTab } from './JiraSettingsTab.js';
import { JiraSidebar } from './JiraSidebar.js';

export interface JiraHostBridge {
  isSidebarVisible: () => boolean;
  setSidebarVisible: (visible: boolean) => void;
  getSidebarTab: () => SidebarTab;
  setSidebarTab: (tab: SidebarTab) => void;
  openJiraTab: (issueKey: string, summary?: string) => void;
  updateJiraTabTitle: (issueKey: string, summary: string) => void;
  openFile: (relPath: string) => void;
  openSettingsTab: (tab: string) => void;
  getConfig: () => EddyConfig | null;
  getAiProfiles: () => AiProfileStatus[];
  runAiWorkflow: (opts: AiWorkflowLaunchOptions) => Promise<boolean>;
  runInTerminal: (command: string, title?: string) => void;
  onGitBranchChanged: () => void;
  notify: (msg: string) => void;
  modalBackdrop: HTMLElement;
}

export interface JiraFeatureHandle {
  onBootstrap: (config: EddyConfig) => void;
  onConfigChanged: (config: EddyConfig) => void;
  onSidebarTabChanged: (tab: SidebarTab) => void;
  onInsightsFsChanged: () => void;
  showIssueTab: (issueKey: string | null) => void;
  openCreateTaskModal: (projectKey?: string) => void;
  openInBrowser: (issueKey: string) => void;
  renderSettingsTab: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  getPaletteCommands: () => PaletteCommand[];
}

/**
 * Single isolated frontend entry point for Eddy's Jira Integration plugin.
 */
export function mountJiraFeature(host: JiraHostBridge): JiraFeatureHandle {
  const sidebarEl = document.getElementById('sidebar')!;
  let jiraSidebarMount = document.getElementById('jira-sidebar-mount');
  if (!jiraSidebarMount) {
    jiraSidebarMount = document.createElement('div');
    jiraSidebarMount.id = 'jira-sidebar-mount';
    sidebarEl.appendChild(jiraSidebarMount);
  }

  const primaryBody = document.querySelector<HTMLElement>('#pane-primary .editor-pane-body')!;
  let jiraIssueMount = document.getElementById('jira-issue-mount');
  if (!jiraIssueMount) {
    jiraIssueMount = document.createElement('div');
    jiraIssueMount.id = 'jira-issue-mount';
    jiraIssueMount.classList.add('hidden');
    primaryBody.appendChild(jiraIssueMount);
  }

  const btnJiraTab = document.getElementById('btn-tab-jira');
  const jiraTabBadge = document.getElementById('jira-tab-badge');

  const modals = new JiraModals(host.modalBackdrop, {
    onNotify: host.notify,
    onIssueCreated: (key, summary) => {
      host.openJiraTab(key, summary);
    },
    onBranchChanged: () => {
      host.onGitBranchChanged();
    },
  });

  const sidebar = new JiraSidebar(jiraSidebarMount, {
    onOpenIssue: (issue: JiraIssueSummary) => {
      host.openJiraTab(issue.key, issue.summary);
      if (window.innerWidth <= 860 && host.isSidebarVisible()) {
        host.setSidebarVisible(false);
      }
    },
    onCreateTask: () => void modals.openCreateTaskModal(),
    onOpenSettings: () => host.openSettingsTab('jira'),
    onNotify: host.notify,
  });

  const runTaskWorkflow = async (issueKey: string, mode: 'insights' | 'develop') => {
    try {
      const prepared = await jiraClient.prepareWorkflow(issueKey, mode);
      const excludeNote = prepared.gitExcluded ? ' (excluída do Git em .git/info/exclude)' : '';

      if (prepared.runnerMode === 'terminal' && prepared.terminalCommand) {
        host.runInTerminal(
          prepared.terminalCommand,
          mode === 'insights' ? `Insights ${prepared.issueKey}` : `Dev ${prepared.issueKey}`,
        );
        host.notify(
          `Pasta ${prepared.insightsDir}/${excludeNote} criada — CLI iniciada no terminal.`,
        );
        return;
      }

      const attachmentPaths = Array.from(
        new Set([
          prepared.snapshotFile,
          ...prepared.projectMdFiles,
          ...(mode === 'develop' ? prepared.existingInsightFiles.map((f) => f.relativePath) : []),
        ]),
      );

      const started = await host.runAiWorkflow({
        title: prepared.chatTitle,
        prompt: prepared.prompt,
        profileId: prepared.aiProfileId || undefined,
        mode: 'agent',
        attachmentPaths,
      });

      if (started) {
        host.notify(
          mode === 'insights'
            ? `Pasta ${prepared.insightsDir}/${excludeNote} preparada — gerando insights no AI Chat!`
            : `Fluxo de desenvolvimento iniciado para ${prepared.issueKey} no AI Chat!`,
        );
      }
    } catch (err) {
      host.notify(`Falha ao iniciar fluxo de IA: ${(err as Error).message}`);
    }
  };

  const issueView = new JiraIssueView(jiraIssueMount, {
    onCreateTask: (projectKey) => void modals.openCreateTaskModal(projectKey),
    onLinkBranch: (issue) => modals.openLinkBranchModal(issue),
    onLogWork: (issue) => modals.openLogWorkModal(issue),
    onOpenIssueKey: (key, summary) => host.openJiraTab(key, summary),
    onOpenFile: (relPath) => host.openFile(relPath),
    onOpenSettings: () => host.openSettingsTab('jira'),
    getWorkflowConfig: () => host.getConfig()?.jira?.workflow,
    onRunWorkflow: (key, mode) => runTaskWorkflow(key, mode),
    onSyncAll: () => {
      void jiraClient.refreshIssues();
      host.onGitBranchChanged();
    },
    onNotify: host.notify,
    onTitleUpdated: (key, summary) => host.updateJiraTabTitle(key, summary),
  });

  const syncChrome = () => {
    const st = jiraClient.getState();
    const enabled = st.status ? st.status.enabled : true;
    btnJiraTab?.classList.toggle('hidden', !enabled);
    if (!enabled && host.getSidebarTab() === 'jira') {
      host.setSidebarTab('explorer');
    }

    if (jiraTabBadge) {
      const count = st.issues.length;
      jiraTabBadge.textContent = String(count);
      jiraTabBadge.classList.toggle('hidden', !enabled || !st.status?.connected || count === 0);
    }
  };

  jiraClient.subscribe(syncChrome);

  // Keyboard shortcut: Ctrl+Shift+J toggles Jira sidebar tab
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === 'j') {
      const st = jiraClient.getState();
      if (st.status && !st.status.enabled) return;
      e.preventDefault();
      if (!host.isSidebarVisible() || host.getSidebarTab() !== 'jira') {
        host.setSidebarVisible(true);
        host.setSidebarTab('jira');
      } else {
        host.setSidebarTab('explorer');
      }
    }
  });

  return {
    onBootstrap: (config: EddyConfig) => {
      const enabled = config.jira?.enabled !== false;
      btnJiraTab?.classList.toggle('hidden', !enabled);
      if (enabled) {
        void jiraClient.refreshAll();
      }
    },

    onConfigChanged: (config: EddyConfig) => {
      const enabled = config.jira?.enabled !== false;
      btnJiraTab?.classList.toggle('hidden', !enabled);
      if (!enabled && host.getSidebarTab() === 'jira') {
        host.setSidebarTab('explorer');
      }
      if (enabled) {
        void jiraClient.refreshAll();
      }
      issueView.rerender();
    },

    onSidebarTabChanged: (tab: SidebarTab) => {
      sidebar.setVisible(tab === 'jira');
    },

    onInsightsFsChanged: () => {
      issueView.refreshInsights();
    },

    showIssueTab: (issueKey: string | null) => {
      jiraClient.setActiveIssueKey(issueKey ? issueKey.toUpperCase() : null);
      if (issueKey) {
        issueView.show(issueKey);
      } else {
        issueView.hide();
      }
    },

    openCreateTaskModal: (projectKey?: string) => {
      void modals.openCreateTaskModal(projectKey);
    },

    openInBrowser: (issueKey: string) => {
      void jiraClient
        .openInBrowser(issueKey)
        .catch((err) => host.notify(`Open browser failed: ${(err as Error).message}`));
    },

    renderSettingsTab: (container, draft, onMutate) => {
      renderJiraSettingsTab(container, draft, {
        onMutate,
        onNotify: host.notify,
        getAiProfiles: host.getAiProfiles,
        onOpenAiSettings: () => host.openSettingsTab('ai'),
      });
    },

    getPaletteCommands: (): PaletteCommand[] => [
      {
        id: 'jira-sidebar',
        label: 'Jira: Toggle Tasks Sidebar',
        shortcut: 'Ctrl+Shift+J',
        run: () => {
          host.setSidebarVisible(true);
          host.setSidebarTab(host.getSidebarTab() === 'jira' ? 'explorer' : 'jira');
        },
      },
      {
        id: 'jira-create',
        label: 'Jira: Create New Task...',
        run: () => void modals.openCreateTaskModal(),
      },
      {
        id: 'jira-open-key',
        label: 'Jira: Open Issue by Key...',
        run: () => {
          const key = window.prompt('Enter Jira Issue Key (e.g. BRAZ-4600):');
          if (key && key.trim()) {
            host.openJiraTab(key.trim().toUpperCase());
          }
        },
      },
      {
        id: 'jira-refresh',
        label: 'Jira: Refresh Issues',
        run: () => {
          void jiraClient.refreshAll();
          host.notify('Refreshing Jira issues...');
        },
      },
      {
        id: 'jira-settings',
        label: 'Jira: Configure Connection & Encrypted Token',
        run: () => host.openSettingsTab('jira'),
      },
    ],
  };
}
