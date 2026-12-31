import type { JiraConfig } from './jiraTypes.js';
import { jiraClient } from './client/jiraClient.js';
import { JiraModals } from './client/JiraCreateModal.js';
import { JiraIssueView } from './client/JiraIssueView.js';
import { JiraKanbanView } from './client/JiraKanbanView.js';
import { renderJiraSettingsTab } from './client/JiraSettingsTab.js';
import { JiraSidebar } from './client/JiraSidebar.js';
import { setClientBridgeContext, type ClientPluginContext } from './client/runtimeBridge.js';

export function activate(ctx: ClientPluginContext) {
  setClientBridgeContext(ctx);

  const JIRA_PROMPT_TAGS = [
    { token: '{{KEY}}', description: 'Chave da task no Jira (ex: PROJ-123)' },
    { token: '{{SUMMARY}}', description: 'Título/resumo da task no Jira' },
    { token: '{{INSIGHTS_DIR}}', description: 'Pasta não trackeada .insights/<KEY>' },
    { token: '{{SNAPSHOT_FILE}}', description: 'Caminho do snapshot .insights/<KEY>/00-jira-task.md' },
    { token: '{{PROJECT_MD_FILES}}', description: 'Lista dos arquivos .md de contexto do projeto' },
    { token: '{{EXISTING_INSIGHTS}}', description: 'Lista dos arquivos .md já gerados em .insights/<KEY>' },
    { token: '{{TEAM_STANDARDS}}', description: 'Bloco completo de Configurações e Padrões da Equipe' },
    { token: '{{CONTEXT_SECTION}}', description: 'Bloco completo de Arquivos de Contexto Disponíveis' },
    { token: '{{BASE_BRANCH}}', description: 'Branch base configurada (ex: develop)' },
    { token: '{{BRANCH_PATTERN}}', description: 'Padrão de nome de branch configurado' },
    { token: '{{SUGGESTED_BRANCH}}', description: 'Nome de branch sugerido para esta task' },
    { token: '{{COMMIT_PATTERN}}', description: 'Padrão de commit configurado' },
    { token: '{{TEST_COMMAND}}', description: 'Comando de testes configurado' },
    { token: '{{PR_TEMPLATE}}', description: 'Template/padrão de PR configurado' },
    { token: '{{REVIEWERS}}', description: 'Revisores padrão configurados' },
  ];

  const normPath = (p?: string) => (p || '').replace(/^ext:/i, '').replace(/\\/g, '/').toLowerCase().trim();

  ctx.editor.registerCompletionProvider(['markdown'], (c) => {
    const fileNorm = normPath(c.filePath);
    if (!fileNorm) return [];
    const base = fileNorm.split('/').pop() || '';
    const wf = getJiraConfig()?.workflow;
    const configuredPaths = [
      normPath(wf?.customInsightsPromptFile),
      normPath(wf?.customDevelopPromptFile),
    ].filter(Boolean);

    const isJiraPrompt =
      base === 'jira-insights-prompt.md' ||
      base === 'jira-develop-prompt.md' ||
      configuredPaths.includes(fileNorm);
    if (!isJiraPrompt) return [];
    if (!c.explicit && !c.prefix.startsWith('{{')) return [];

    return JIRA_PROMPT_TAGS.map((t) => ({
      label: t.token,
      detail: 'Jira prompt tag',
      info: t.description,
      apply: t.token,
      type: 'variable',
      boost: 20,
    }));
  });

  const openIssueViews = new Map<string, { view: JiraIssueView; handle: { setTitle: (t: string) => void; close: () => void } }>();

  const getJiraConfig = (): JiraConfig | undefined => {
    const cfg = ctx.host.getEddyConfig() as { jira?: JiraConfig } | null;
    return cfg?.jira;
  };

  let openIssueTab: (issueKey: string, summary?: string) => void;

  const modals = new JiraModals(ctx.ui.getModalBackdrop(), {
    onNotify: (msg) => ctx.ui.notify(msg),
    onIssueCreated: (key, summary) => openIssueTab(key, summary),
    onBranchChanged: () => {
      ctx.host.git.refresh();
      ctx.host.git.onWorkspaceMutated();
      const activeKey = jiraClient.getState().activeIssueKey;
      if (activeKey) void jiraClient.fetchIssue(activeKey, true);
    },
  });

  openIssueTab = (issueKey: string, summary?: string) => {
    const key = issueKey.trim().toUpperCase();
    if (!key) return;
    jiraClient.setActiveIssueKey(key);

    const viewTitle = summary ? `${key}: ${summary}` : key;
    let viewRef: JiraIssueView | null = null;
    let handleRef: { setTitle: (t: string) => void; close: () => void } | null = null;
    const handle = ctx.ui.openViewTab({
      id: `issue:${key}`,
      title: viewTitle,
      icon: 'jira',
      render: (container) => {
        container.classList.add('jira-issue-view-host');
        const view = new JiraIssueView(container, {
          onCreateTask: (projectKey) => {
            void modals.openCreateTaskModal(projectKey);
          },
          onLinkBranch: (issue) => {
            modals.openLinkBranchModal(issue);
          },
          onLogWork: (issue) => {
            modals.openLogWorkModal(issue);
          },
          onOpenIssueKey: (relKey, relSummary) => openIssueTab(relKey, relSummary),
          onOpenSettings: () => ctx.ui.openSettings('settings'),
          onOpenFile: (relPath) => void ctx.editor.openFile(relPath),
          getWorkflowConfig: () => getJiraConfig()?.workflow,
          onRunWorkflow: async (targetKey, mode) => {
            try {
              const prepared = await jiraClient.prepareWorkflow(targetKey, mode);
              const label = mode === 'insights' ? 'Insights' : 'Desenvolvimento';
              if (prepared.runnerMode === 'terminal') {
                ctx.terminal.runCommand(prepared.terminalCommand, `Jira ${label}: ${targetKey}`, prepared.terminalCwd);
                ctx.ui.notify(`Workflow ${label} iniciado no terminal para ${targetKey}.`);
              } else {
                const ok = await ctx.host.ai.runWorkflowPrompt({
                  title: `Jira ${label}: ${targetKey}`,
                  prompt: prepared.prompt,
                  profileId: prepared.aiProfileId || undefined,
                  mode: 'agent',
                });
                if (ok) {
                  ctx.ui.notify(
                    mode === 'insights'
                      ? `Gerando insights em ${prepared.insightsDir}/ com a IA...`
                      : `Fluxo de desenvolvimento iniciado para ${targetKey} no AI Chat!`,
                  );
                } else {
                  ctx.ui.notify('AI Chat indisponível — configure uma CLI de IA em Settings → Jira.');
                }
              }
            } catch (err) {
              ctx.ui.notify(`Falha ao preparar workflow: ${(err as Error).message}`);
            }
          },
          onSyncAll: () => {
            void jiraClient.refreshAll();
          },
          onTitleUpdated: (k, sum) => {
            handleRef?.setTitle(`${k}: ${sum}`);
          },
          onNotify: (msg) => ctx.ui.notify(msg),
        });
        viewRef = view;
        view.show(key);
      },
    });
    handleRef = handle;
    if (viewRef) openIssueViews.set(key, { view: viewRef, handle });
  };

  const openKanbanTab = () => {
    ctx.ui.openViewTab({
      id: 'kanban',
      title: 'Jira Kanban',
      icon: 'jira',
      render: (container) => {
        container.classList.add('jira-kanban-view-host');
        new JiraKanbanView(container, {
          onOpenIssue: (key, summary) => openIssueTab(key, summary),
          onCreateTask: (projectKey) => {
            void modals.openCreateTaskModal(projectKey);
          },
          onNotify: (msg) => ctx.ui.notify(msg),
        });
      },
    });
  };

  // Register Sidebar Tab with Ctrl+Shift+J shortcut & live badge
  const sidebarTab = ctx.ui.registerSidebarTab({
    id: 'tasks',
    title: 'Jira',
    icon: 'jira',
    shortcut: 'Ctrl+Shift+J',
    render: (mount) => {
      const inner = document.createElement('div');
      inner.style.cssText = 'display:flex;flex-direction:column;height:100%;min-height:0;flex:1;';
      mount.appendChild(inner);
      const sidebar = new JiraSidebar(inner, {
        onOpenIssue: (issue) => openIssueTab(issue.key, issue.summary),
        onOpenKanban: () => openKanbanTab(),
        onCreateTask: () => {
          void modals.openCreateTaskModal();
        },
        onOpenSettings: () => ctx.ui.openSettings('settings'),
        onNotify: (msg) => ctx.ui.notify(msg),
        getInProgressStatuses: () => getJiraConfig()?.inProgressStatuses,
      });
      sidebar.setVisible(true);
    },
  });

  // Smart Activity Bar badge (counts ONLY tasks assigned to current user in configured Backlog/To-Do statuses)
  // + periodic background polling with toast notifications for newly arrived tasks!
  const knownInboxKeys = new Set<string>();
  let inboxSeeded = false;
  let pollTimer: number | null = null;
  let inboxDebounceTimer: number | null = null;
  let disposed = false;

  const scheduleNextPoll = () => {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (disposed) return;
    const cfg = getJiraConfig();
    if (cfg?.enabled === false || cfg?.pollEnabled === false) return;
    const mins = Math.max(1, Math.min(60, Number(cfg?.pollIntervalMinutes) || 5));
    pollTimer = window.setTimeout(() => {
      void pollInbox(true);
    }, mins * 60_000);
  };

  const pollInbox = async (allowNotify: boolean) => {
    if (disposed) return;
    const cfg = getJiraConfig();
    if (cfg?.enabled === false) {
      sidebarTab.setBadge(null);
      return;
    }
    try {
      const snap = await jiraClient.fetchMyInbox();
      if (disposed) return;
      if (!snap.configured) {
        sidebarTab.setBadge(null);
        return;
      }
      sidebarTab.setBadge(snap.count > 0 ? snap.count : null);

      const newTasks = snap.issues.filter((it) => !knownInboxKeys.has(it.key));
      for (const it of snap.issues) {
        knownInboxKeys.add(it.key);
      }

      if (!inboxSeeded) {
        inboxSeeded = true;
      } else if (allowNotify && newTasks.length > 0 && cfg?.notifyNewTasks !== false) {
        if (newTasks.length === 1) {
          const t = newTasks[0];
          const shortSum = t.summary.length > 72 ? `${t.summary.slice(0, 72)}...` : t.summary;
          ctx.ui.notify(`Nova task Jira [${t.status}]: ${t.key} — ${shortSum}`);
        } else {
          const keysPreview = newTasks.slice(0, 4).map((t) => t.key).join(', ');
          const extra = newTasks.length > 4 ? ` +${newTasks.length - 4}` : '';
          ctx.ui.notify(`${newTasks.length} novas tasks Jira (${keysPreview}${extra})`);
        }
        // Refresh sidebar list so newly arrived task appears immediately
        if (jiraClient.getState().issues.length > 0) {
          void jiraClient.refreshIssues();
        }
      }
    } catch {
      // silent during transient network/VPN hiccups
    } finally {
      scheduleNextPoll();
    }
  };

  // Re-check badge count (without duplicate toast spam) after issue transitions/updates
  const unsubIssueUpd = jiraClient.onIssueUpdated(() => {
    if (inboxDebounceTimer !== null) window.clearTimeout(inboxDebounceTimer);
    inboxDebounceTimer = window.setTimeout(() => {
      void pollInbox(false);
    }, 350);
  });

  ctx.onDispose(() => {
    disposed = true;
    unsubIssueUpd();
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    if (inboxDebounceTimer !== null) window.clearTimeout(inboxDebounceTimer);
  });

  // Register dedicated Settings section in Eddy's Settings tab!
  ctx.ui.registerSettingsSection({
    id: 'settings',
    title: 'Jira & Workflow',
    description: 'Configure Jira Server/Cloud connection, encrypted PAT, Backlog/To-Do badge & notifications, In Progress expanded statuses, Insights/Develop visibility, and custom AI prompts.',
    icon: 'jira',
    keywords: 'jira pat token badge backlog todo in progress collapse expand polling notification toast insights develop prompt custom worklog log work estimate branch',
    render: (container, draft, onMutate) => {
      renderJiraSettingsTab(container, draft as Record<string, unknown>, {
        onMutate,
        onNotify: (msg) => ctx.ui.notify(msg),
        getAiProfiles: () => ctx.host.ai.getProfiles(),
        onOpenAiSettings: () => ctx.ui.openSettings('ai'),
        onOpenFile: (relPath) => void ctx.editor.openFile(relPath),
      });
    },
  });

  // Register Command Palette commands
  ctx.ui.registerCommand({
    id: 'toggle',
    title: 'Jira: Toggle Jira Tasks Sidebar',
    shortcut: 'Ctrl+Shift+J',
    run: () => sidebarTab.activate(),
  });
  ctx.ui.registerCommand({
    id: 'kanban',
    title: 'Jira: Open Kanban Board',
    run: () => openKanbanTab(),
  });
  ctx.ui.registerCommand({
    id: 'create',
    title: 'Jira: Create New Task...',
    run: () => {
      void modals.openCreateTaskModal();
    },
  });
  ctx.ui.registerCommand({
    id: 'sync',
    title: 'Jira: Sync / Refresh Tasks',
    run: () => {
      void jiraClient.refreshIssues();
      void pollInbox(true);
      ctx.ui.notify('Syncing Jira tasks...');
    },
  });

  // Watch .insights/ FS changes to refresh Insights card live
  ctx.fs.onChange((_ev, relPath) => {
    if (/(^|\/)\.insights(\/|$)/.test(relPath)) {
      for (const entry of openIssueViews.values()) {
        entry.view.refreshInsights();
      }
    }
  });

  // Provide clean frontend service for dependent plugins (like jira-github-bridge!)
  ctx.provideService({
    openIssue: (key: string, summary?: string) => openIssueTab(key, summary),
    getIssues: () => jiraClient.getState().issues,
    getActiveIssueKey: () => jiraClient.getState().activeIssueKey,
    refresh: () => jiraClient.refreshIssues(),
    checkInbox: (allowNotify = true) => pollInbox(allowNotify),
  });

  // Initial status, issue load & inbox badge seed
  void jiraClient.fetchStatus(false).then((st) => {
    if (st?.configured) {
      void jiraClient.refreshIssues();
      void pollInbox(false);
    }
  });
}

export function deactivate() {
  // Eddy disposes sidebar tab, view tabs, settings section, commands, and stylesheets automatically
}
