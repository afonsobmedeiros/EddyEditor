import './styles.css';
import './welcome.css';
import type { EddyConfig } from '../shared/types.js';
import { mountAiFeature, type AiFeatureHandle } from './ai/index.js';
import { api } from './api.js';
import { EditorPane } from './components/EditorPane.js';
import { FileTree } from './components/FileTree.js';
import { HttpRunnerBar, isHttpFile } from './components/HttpRunnerBar.js';
import { MarkdownPreview } from './components/MarkdownPreview.js';
import { detectMediaKind, MediaViewer } from './components/MediaViewer.js';
import { hasMergeConflicts } from './git/GitMergeView.js';
import { ProjectSwitcherPanel } from './components/ProjectSwitcherPanel.js';
import { PythonEnvModal } from './components/PythonEnvModal.js';
import { QuickOpenModal, type PaletteCommand } from './components/QuickOpenModal.js';
import { SettingsModal, type SettingsTab } from './components/SettingsModal.js';
import { UpdateUiController } from './components/UpdateBanner.js';
import { TabBar } from './components/TabBar.js';
import { TerminalPanel } from './components/TerminalPanel.js';
import { openCloneRepoModal, WelcomeView } from './components/WelcomeView.js';
import { openEnvViewerModal } from './components/EnvViewerModal.js';
import { openMoveToSecretModal } from './components/MoveToSecretModal.js';
import { mountDebugFeature, type DebugFeatureHandle } from './debug/index.js';
import { createAutocompleteExtension } from './editor/autocomplete.js';
import { detectLanguage } from './editor/languages.js';
import { lspClient } from './editor/lspClient.js';
import { mountGitFeature, type GitFeatureHandle } from './git/index.js';
import { mountPluginsFeature, type PluginsFeatureHandle } from './plugins/index.js';
import { iconSvg } from './icons.js';
import { setUiLanguage } from './i18n.js';
import { loadWorkspaceSession, saveWorkspaceSession } from './session.js';
import { store, type MarkdownViewMode, type OpenTab, type SidebarTab } from './state.js';

function createLayout(): HTMLElement {
  const root = document.getElementById('app')!;
  root.innerHTML = `
    <div class="eddy-shell" id="eddy-shell">
      <header class="topbar">
        <div class="topbar-left">
          <button class="icon-btn icon-only" id="btn-toggle-sidebar" title="Toggle Explorer (Ctrl+B)">${iconSvg('menu', 15)}</button>
          <div class="brand">
            <span class="brand-mark">e.</span>
            <span>eddy</span>
          </div>
          <span class="admin-badge hidden" id="admin-badge" title="Running with elevated privileges">Admin</span>
          <button type="button" class="workspace-pill" id="workspace-pill" title="Switch workspace, open folder, or clone repository">
            ${iconSvg('folder', 13)}
            <span class="workspace-pill-name" id="workspace-pill-name">...</span>
            ${iconSvg('chevronDown', 11)}
          </button>
        </div>

        <div class="topbar-center">
          <button class="quick-open-trigger" id="btn-quick-open" title="Quick Open File (Ctrl+P)">
            ${iconSvg('search', 13, 'eddy-icon quick-open-icon')}
            <span>Quick Open files...</span>
            <span class="kbd">Ctrl+P</span>
          </button>
        </div>

        <div class="topbar-right">
          <button class="icon-btn" id="btn-outline" title="Go to Symbol / Outline (Ctrl+Shift+O)">${iconSvg('outline', 14)}<span>Outline</span></button>
          <button class="icon-btn" id="btn-search" title="Search in Workspace (Ctrl+Shift+F)">${iconSvg('search', 14)}<span>Search</span></button>
          <button class="icon-btn" id="btn-split" title="Toggle Split View (Ctrl+\\)">${iconSvg('split', 14)}<span>Split</span></button>
          <button class="icon-btn" id="btn-readonly" title="Toggle Read-Only Mode">${iconSvg('code', 14)}<span>Read-Only</span></button>
          <button class="icon-btn" id="btn-zen" title="Toggle Zen Reading Mode (Alt+Z)">${iconSvg('zen', 14)}<span>Zen</span></button>
          <button class="icon-btn" id="btn-terminal" title="Toggle Terminal Panel (Ctrl+')">${iconSvg('terminal', 14)}<span>Terminal</span></button>
          <button class="icon-btn" id="btn-settings" title="Settings (Ctrl+,)">${iconSvg('settings', 14)}<span>Settings</span></button>
        </div>
      </header>

      <div class="workspace-body">
        <div class="drawer-scrim hidden" id="drawer-scrim"></div>
        <nav class="activity-bar" id="activity-bar" aria-label="Activity Bar">
          <div class="sidebar-tabs activity-bar-top" id="sidebar-tabs" role="tablist" aria-orientation="vertical">
            <button type="button" role="tab" class="sidebar-tab-btn activity-bar-btn active" id="btn-tab-explorer" data-sidebar-tab="explorer" aria-selected="true" aria-label="Explorer" title="Explorer (Ctrl+Shift+E)">
              ${iconSvg('folder', 16)}<span class="activity-label">Explorer</span>
            </button>
            <button type="button" role="tab" class="sidebar-tab-btn activity-bar-btn" id="btn-tab-debug" data-sidebar-tab="debug" aria-selected="false" aria-label="Run &amp; Debug" title="Run &amp; Debug (Ctrl+Shift+D)">
              ${iconSvg('bug', 16)}<span class="activity-label">Debug</span>
              <span class="dbg-switch-dot hidden" id="dbg-switch-dot"></span>
            </button>
            <button type="button" role="tab" class="sidebar-tab-btn activity-bar-btn" id="btn-tab-git" data-sidebar-tab="git" aria-selected="false" aria-label="Git Source Control" title="Git Source Control (Ctrl+Shift+G)">
              ${iconSvg('gitBranch', 16)}<span class="activity-label">Git</span>
            </button>
          </div>
          <div class="activity-bar-bottom">
            <button type="button" class="activity-bar-btn" id="btn-activity-plugins" aria-label="Plugins" title="Manage Plugins">
              ${iconSvg('puzzle', 16)}
            </button>
            <button type="button" class="activity-bar-btn" id="btn-activity-settings" aria-label="Settings" title="Settings (Ctrl+,)">
              ${iconSvg('settings', 16)}
            </button>
          </div>
        </nav>

        <aside class="sidebar" id="sidebar">
          <div class="sidebar-header">
            <span id="explorer-header-title">Explorer</span>
            <div class="sidebar-actions">
              <button id="btn-switch-project" title="Switch Solutions &amp; Projects in Repository">${iconSvg('layers', 14)}</button>
              <button id="btn-new-file" title="New File">${iconSvg('plus', 14)}</button>
              <button id="btn-new-dir" title="New Folder">${iconSvg('folderPlus', 14)}</button>
              <button id="btn-open-external" title="Open External File (Ctrl+O)">${iconSvg('folderOpen', 14)}</button>
              <button id="btn-toggle-hidden" title="Show Hidden Files">${iconSvg('eyeOff', 13)}</button>
              <button id="btn-refresh-tree" title="Refresh Explorer">${iconSvg('refresh', 13)}</button>
              <button id="btn-expand-tree" title="Expand All Folders">${iconSvg('chevronDown', 14)}</button>
              <button id="btn-collapse-tree" title="Collapse All Folders">${iconSvg('collapseAll', 14)}</button>
            </div>
          </div>
          <div id="project-switcher-mount"></div>
          <div class="sidebar-filter">
            <input type="text" id="tree-filter" placeholder="Filter open folders..." />
            <span class="sidebar-filter-icon">${iconSvg('search', 13)}</span>
          </div>
          <div class="tree-container" id="tree-container"></div>
          <div class="untracked-worktree-mount hidden" id="untracked-worktree-mount"></div>
          <div id="dbg-sidebar-mount"></div>
          <div id="git-sidebar-mount"></div>
        </aside>

        <div class="sidebar-resizer" id="sidebar-resizer"></div>

        <main class="main-column">
          <div class="tabbar" id="tabbar"></div>

          <div class="breadcrumbs hidden" id="breadcrumbs">
            <div class="breadcrumb-path" id="breadcrumb-path"></div>
            <div class="breadcrumb-actions">
              <button type="button" class="icon-btn merge-resolve-btn hidden" id="btn-resolve-merge" title="Open Merge Conflict Resolver">⚡ Resolve Merge</button>
              <div class="md-mode-group hidden" id="md-mode-group" role="group" aria-label="Markdown view mode">
                <button type="button" class="md-mode-btn" data-md-mode="code" title="Edit Markdown source">Code</button>
                <button type="button" class="md-mode-btn" data-md-mode="split" title="Side-by-Side GitHub Preview (Ctrl+Shift+M)">Split</button>
                <button type="button" class="md-mode-btn" data-md-mode="preview" title="Full GitHub Preview (Ctrl+Shift+V)">Preview</button>
              </div>
              <span class="pill-tag readonly hidden" id="badge-readonly">READ ONLY</span>
              <span class="pill-tag" id="badge-lang">Plain Text</span>
            </div>
          </div>

          <div class="http-runner-bar hidden" id="http-runner-bar"></div>
          <div class="editor-host" id="editor-host">
            <div class="editor-pane-slot focused" id="pane-primary">
              <div class="editor-pane-body">
                <div class="editor-mount" id="editor-mount"></div>
                <div class="settings-view-host hidden" id="settings-view-host"></div>
                <div class="media-view-host hidden" id="media-view-host"></div>
                <div class="empty-state" id="empty-state">
                  <div class="empty-logo">eddy.</div>
                  <div>Select a file from the explorer to start reading code.</div>
                  <div class="empty-shortcuts">
                    <span class="kbd">Ctrl+P</span><span>Quick Open file</span>
                    <span class="kbd">Ctrl+Shift+P</span><span>Command Palette</span>
                    <span class="kbd">Ctrl+Shift+O</span><span>Go to Symbol (Outline)</span>
                    <span class="kbd">Ctrl+Shift+F</span><span>Search in workspace</span>
                    <span class="kbd">Ctrl+\\</span><span>Split view side-by-side</span>
                    <span class="kbd">Ctrl+G</span><span>Go to line</span>
                    <span class="kbd">Ctrl+S</span><span>Save current file</span>
                    <span class="kbd">Ctrl+B</span><span>Toggle explorer</span>
                    <span class="kbd">Ctrl+Shift+G</span><span>Toggle Git source control</span>
                    <span class="kbd">Ctrl+'</span><span>Toggle terminal panel</span>
                    <span class="kbd">Ctrl+L</span><span>Toggle AI chat panel</span>
                    <span class="kbd">Ctrl+K</span><span>AI inline code edit</span>
                    <span class="kbd">Alt+Z</span><span>Zen reading mode</span>
                    <span class="kbd">Ctrl+,</span><span>Open settings</span>
                  </div>
                </div>
              </div>
            </div>

            <div class="split-resizer hidden" id="split-resizer"></div>

            <div class="editor-pane-slot hidden" id="pane-secondary">
              <div class="secondary-header">
                <div style="display:flex;align-items:center;gap:6px;min-width:0">
                  <span style="font-size:11px;color:var(--fg-muted);text-transform:uppercase;letter-spacing:0.04em">Side</span>
                  <select class="secondary-select" id="secondary-file-select" title="Select open tab to view on the right"></select>
                </div>
                <button class="icon-btn" id="btn-close-split" title="Close Split View (Ctrl+\\)" style="height:22px;padding:0 6px">✕</button>
              </div>
              <div class="editor-pane-body">
                <div class="editor-mount" id="editor-mount-secondary"></div>
                <div class="empty-state" id="empty-state-secondary">
                  <div style="font-size:14px;font-weight:600">Split Reading Pane</div>
                  <div>Pick an open tab above or click a file while this pane is focused.</div>
                </div>
              </div>
            </div>

            <div class="split-resizer hidden" id="md-split-resizer"></div>

            <div class="editor-pane-slot md-preview-pane hidden" id="pane-md-preview">
              <div class="secondary-header md-preview-header" id="md-preview-header">
                <span style="font-size:11px;color:var(--fg-muted);text-transform:uppercase;letter-spacing:0.04em">GitHub Markdown Preview</span>
                <button class="icon-btn" id="btn-close-md-preview" title="Return to Code (Ctrl+Shift+V)" style="height:22px;padding:0 6px">✕</button>
              </div>
              <div class="md-preview-mount" id="md-preview-mount"></div>
            </div>
          </div>

          <div class="terminal-resizer hidden" id="terminal-resizer"></div>
          <section class="terminal-panel hidden" id="terminal-panel"></section>
        </main>
      </div>

      <footer class="statusbar">
        <div class="status-left">
          <span class="status-remote-pill hidden" id="status-remote" title="Remote Environment"></span>
          <span><span class="status-dot" id="ws-dot"></span><span id="ws-label">Connecting...</span></span>
          <button class="status-git-btn hidden" id="status-git" title="Git Source Control (Ctrl+Shift+G)"></button>
          <span id="status-file">No file open</span>
        </div>
        <div class="status-right">
          <button class="status-pyenv-btn hidden" id="status-python" title="Select Python Virtual Environment / Interpreter">Py: —</button>
          <button class="status-lsp-btn" id="status-lsp" title="Click to configure LSP Servers">LSP: Idle</button>
          <span id="status-cursor">Ln 1, Col 1</span>
          <span id="status-indent">Spaces: 4</span>
          <span id="status-lang">Plain Text</span>
        </div>
      </footer>
    </div>

    <div class="welcome-root hidden" id="welcome-root"></div>
    <div class="modal-backdrop hidden" id="modal-backdrop"></div>
    <div class="toast" id="toast"></div>
  `;
  return root;
}

let toastTimer: number | null = null;
export function notify(message: string) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('visible');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('visible'), 2600);
}

function setupSidebarResizer() {
  const sidebar = document.getElementById('sidebar')!;
  const resizer = document.getElementById('sidebar-resizer')!;
  let dragging = false;

  const clampSidebarWidth = () => {
    if (!sidebar.style.width || window.innerWidth <= 860) return;
    const maxW = Math.max(170, Math.min(520, Math.floor(window.innerWidth * 0.45)));
    const cur = parseFloat(sidebar.style.width);
    if (Number.isFinite(cur) && cur > maxW) {
      sidebar.style.width = `${maxW}px`;
    }
  };

  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    resizer.classList.add('dragging');
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const activityBar = document.getElementById('activity-bar');
    const railOffset = activityBar ? activityBar.getBoundingClientRect().right : 0;
    const maxW = Math.max(170, Math.min(520, Math.floor((window.innerWidth - railOffset) * 0.45)));
    const width = Math.max(170, Math.min(maxW, e.clientX - railOffset));
    sidebar.style.width = `${width}px`;
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
  });

  window.addEventListener('resize', clampSidebarWidth);
}

function setupSplitResizer(rightPaneId = 'pane-secondary', resizerId = 'split-resizer') {
  const host = document.getElementById('editor-host')!;
  const leftPane = document.getElementById('pane-primary')!;
  const rightPane = document.getElementById(rightPaneId)!;
  const resizer = document.getElementById(resizerId)!;
  let dragging = false;

  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    resizer.classList.add('dragging');
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const rect = host.getBoundingClientRect();
    const isStacked = window.innerWidth <= 760;
    const rawRatio = isStacked
      ? (e.clientY - rect.top) / Math.max(1, rect.height)
      : (e.clientX - rect.left) / Math.max(1, rect.width);
    const ratio = Math.max(0.2, Math.min(0.8, rawRatio));
    leftPane.style.flex = `${ratio}`;
    rightPane.style.flex = `${1 - ratio}`;
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
  });
}

async function bootstrapApp() {
  createLayout();
  setupSidebarResizer();
  setupSplitResizer('pane-secondary', 'split-resizer');
  setupSplitResizer('pane-md-preview', 'md-split-resizer');

  api.initAuthToken();
  if (!api.getToken()) {
    notify('Missing Eddy session token. Launch Eddy via "eddy ." CLI.');
  }

  const shellEl = document.getElementById('eddy-shell')!;
  const sidebarEl = document.getElementById('sidebar')!;
  const sidebarResizerEl = document.getElementById('sidebar-resizer')!;
  const workspacePill = document.getElementById('workspace-pill')!;
  const breadcrumbsEl = document.getElementById('breadcrumbs')!;
  const breadcrumbPathEl = document.getElementById('breadcrumb-path')!;
  const badgeLangEl = document.getElementById('badge-lang')!;
  const badgeReadOnlyEl = document.getElementById('badge-readonly')!;
  const wsDotEl = document.getElementById('ws-dot')!;
  const wsLabelEl = document.getElementById('ws-label')!;
  const statusFileEl = document.getElementById('status-file')!;
  const statusCursorEl = document.getElementById('status-cursor')!;
  const statusIndentEl = document.getElementById('status-indent')!;
  const statusLangEl = document.getElementById('status-lang')!;
  const statusLspEl = document.getElementById('status-lsp')!;
  const statusPythonEl = document.getElementById('status-python')!;
  const btnReadOnly = document.getElementById('btn-readonly')!;
  const btnZen = document.getElementById('btn-zen')!;
  const btnTerminal = document.getElementById('btn-terminal')!;
  const btnSplit = document.getElementById('btn-split')!;
  const editorHostEl = document.getElementById('editor-host')!;
  const panePrimaryEl = document.getElementById('pane-primary')!;
  const paneSecondaryEl = document.getElementById('pane-secondary')!;
  const splitResizerEl = document.getElementById('split-resizer')!;
  const secondarySelectEl = document.getElementById('secondary-file-select') as HTMLSelectElement;
  const mdModeGroupEl = document.getElementById('md-mode-group')!;
  const mdSplitResizerEl = document.getElementById('md-split-resizer')!;
  const paneMdPreviewEl = document.getElementById('pane-md-preview')!;
  const mdPreviewHeaderEl = document.getElementById('md-preview-header')!;
  let projectSwitcherOpen = false;
  let projectSwitcher: ProjectSwitcherPanel | null = null;

  const markdownPreview = new MarkdownPreview(document.getElementById('md-preview-mount')!, {
    onOpenFile: (relPath) => void openFile(relPath, true),
    onNotify: notify,
  });
  const mediaViewHostEl = document.getElementById('media-view-host')!;
  const mediaViewer = new MediaViewer(mediaViewHostEl);
  const resolveMergeBtnEl = document.getElementById('btn-resolve-merge') as HTMLButtonElement;
  const httpRunnerBar = new HttpRunnerBar(document.getElementById('http-runner-bar')!, {
    onAppendSnippet: (snippet) => {
      const active = store.getActiveTab();
      if (!active || active.isBinary) return;
      const next = active.content + snippet;
      store.update((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) => (t.path === active.path ? { ...t, content: next, dirty: next !== t.savedContent } : t)),
      }));
      const cfg = store.get().config;
      if (cfg) editorPane.showTab(store.getActiveTab(), cfg, store.get().readOnly);
    },
    onNotify: notify,
  });

  resolveMergeBtnEl.addEventListener('click', () => {
    const active = store.getActiveTab();
    if (!active || active.isBinary || !hasMergeConflicts(active.content)) return;
    if (gitFeature) {
      void gitFeature.openMergeTab(active.path, active.content);
    }
  });

  const setMarkdownMode = (mode: MarkdownViewMode) => {
    const active = store.getActiveTab();
    if (!active || active.languageId !== 'markdown' || active.isBinary) {
      if (mode !== 'code') notify('Open a Markdown (.md) file to use GitHub Preview');
      store.set({ markdownMode: 'code' });
      return;
    }
    store.set({ markdownMode: mode });
  };

  const toggleMarkdownPreview = (target: 'preview' | 'split') => {
    const active = store.getActiveTab();
    if (!active || active.languageId !== 'markdown' || active.isBinary) {
      notify('Open a Markdown (.md) file to use GitHub Preview');
      return;
    }
    const next: MarkdownViewMode = store.get().markdownMode === target ? 'code' : target;
    store.set({ markdownMode: next });
  };

  const terminalPanel = new TerminalPanel(
    document.getElementById('terminal-panel')!,
    document.getElementById('terminal-resizer')!,
    {
      onToggleVisibility: (visible) => store.set({ terminalVisible: visible }),
      onNotify: notify,
    },
  );

  const saveFile = async (relPath: string) => {
    const tab = store.get().tabs.find((t) => t.path === relPath);
    if (tab?.kind === 'settings') {
      await settingsModal?.save();
      return;
    }
    if (!tab || tab.isBinary || tab.kind === 'jira' || tab.kind === 'plugin') return;
    if (store.get().readOnly) {
      notify('Editor is in Read-Only mode');
      return;
    }
    try {
      const saved = await api.writeFile(tab.path, tab.content);
      store.update((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) =>
          t.path === relPath
            ? { ...t, savedContent: t.content, dirty: false, isPreview: false, mtimeMs: saved.mtimeMs, size: saved.size }
            : t,
        ),
      }));
      notify(`Saved ${tab.name}`);
      lspClient.notifySave(tab.path, tab.languageId, tab.content, store.get().config);
      gitFeature?.scheduleRefresh(200);
    } catch (err) {
      notify(`Save failed: ${(err as Error).message}`);
    }
  };

  const handlePaneContentChange = (source: 'primary' | 'secondary', path: string, content: string) => {
    store.update((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) =>
        t.path === path
          ? { ...t, content, dirty: content !== t.savedContent, isPreview: false }
          : t,
      ),
    }));
    const changedTab = store.get().tabs.find((t) => t.path === path);
    if (changedTab) {
      lspClient.notifyChange(path, changedTab.languageId, content, store.get().config);
    }
    // Keep mirrored file synced if open in both split panes
    if (source === 'primary' && secondaryPane.getActivePath() === path) {
      secondaryPane.updateExternalContent(path, content);
    } else if (source === 'secondary' && editorPane.getActivePath() === path) {
      editorPane.updateExternalContent(path, content);
    }
  };

  let debugFeature: DebugFeatureHandle | null = null;
  let aiFeature: AiFeatureHandle | null = null;
  let gitFeature: GitFeatureHandle | null = null;
  let pluginsFeature: PluginsFeatureHandle | null = null;
  let settingsModal: SettingsModal | null = null;

  const getAuxEditorExtensions = (filePath: string, cfg: EddyConfig) => [
    ...(debugFeature ? [debugFeature.getEditorExtension(filePath, cfg)] : []),
    ...(gitFeature ? [gitFeature.getEditorExtension(filePath)] : []),
  ];

  const formatCodeText = (text: string, languageId: string): string => {
    const tabSize = store.get().config?.editor.tabSize || 2;
    if (languageId === 'json') {
      try {
        return JSON.stringify(JSON.parse(text), null, tabSize) + (text.endsWith('\n') ? '\n' : '');
      } catch {
        // fall through to whitespace cleanup
      }
    }
    return text
      .split(/\r?\n/)
      .map((l) => l.replace(/[ \t]+$/g, ''))
      .join('\n');
  };

  const handleGoToDefinition = async (filePath: string, line: number, col: number) => {
    try {
      const tab = store.get().tabs.find((t) => t.path === filePath);
      const langId = tab?.languageId || detectLanguage(filePath).id;
      const loc = await lspClient.requestDefinition(filePath, langId, line - 1, col - 1);
      if (!loc) {
        notify(
          store.get().config?.editor.language === 'pt-BR'
            ? 'Nenhuma definição encontrada pelo LSP para este símbolo.'
            : 'No definition found by LSP for this symbol.',
        );
        return;
      }
      await openFile(loc.path, true, loc.line + 1, loc.character + 1);
    } catch (err) {
      notify(`Go to Definition: ${(err as Error).message}`);
    }
  };

  const handleToggleGitBlame = async (pane: EditorPane, filePath: string, currentlyActive: boolean) => {
    if (currentlyActive) {
      pane.setGitBlame(null);
      return;
    }
    try {
      const res = await api.getGitBlame(filePath);
      if (!res.lines.length) {
        notify(
          store.get().config?.editor.language === 'pt-BR'
            ? 'Sem informações de Git Blame para este arquivo.'
            : 'No Git Blame information available for this file.',
        );
        return;
      }
      pane.setGitBlame(res.lines);
    } catch (err) {
      notify(`Git Blame: ${(err as Error).message}`);
    }
  };

  const handleOpenGitCommit = (hash: string) => {
    const shortHash = hash.slice(0, 7);
    store.set({ sidebarVisible: true, sidebarTab: 'git' });
    gitFeature?.refresh();
    window.setTimeout(() => {
      const rows = document.querySelectorAll<HTMLElement>('.git-commit-row');
      for (const row of rows) {
        if (row.textContent?.includes(shortHash)) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          row.style.outline = '1px solid var(--accent)';
          window.setTimeout(() => {
            row.style.outline = '';
          }, 2500);
          break;
        }
      }
    }, 350);
    notify(`Commit ${shortHash}`);
  };

  const handleMoveSelectionToSecret = (
    selectedText: string,
    languageId: string,
    replaceFn: (replacement: string) => void,
  ) => {
    const cfg = store.get().config;
    openMoveToSecretModal({
      selectedText,
      languageId,
      config: cfg,
      isPt: cfg?.editor.language === 'pt-BR',
      onApplyReplacement: replaceFn,
      onNotify: notify,
    });
  };

  const editorPane = new EditorPane(
    document.getElementById('editor-mount')!,
    document.getElementById('empty-state')!,
    {
      onContentChange: (path, content) => handlePaneContentChange('primary', path, content),
      onCursorChange: (path, line, col) => {
        if (store.get().focusedPane === 'primary' && store.get().activeTabPath === path) {
          statusCursorEl.textContent = `Ln ${line}, Col ${col}`;
        }
      },
      onSaveRequest: (path) => void saveFile(path),
      onMoveSelectionToSecret: handleMoveSelectionToSecret,
      onFormatDocument: (_path, content, langId, applyFn) => {
        applyFn(formatCodeText(content, langId));
      },
      onFormatSelection: (_path, selected, langId, replaceFn) => {
        replaceFn(formatCodeText(selected, langId));
      },
      onGoToDefinition: (path, line, col) => void handleGoToDefinition(path, line, col),
      onToggleGitBlame: (path, active) => void handleToggleGitBlame(getFocusedEditorPane(), path, active),
      onOpenGitCommit: handleOpenGitCommit,
      isPtBr: () => store.get().config?.editor.language === 'pt-BR',
      onFocus: () => {
        if (store.get().focusedPane !== 'primary') store.set({ focusedPane: 'primary' });
      },
      onScrollRatio: (path, ratio) => {
        const s = store.get();
        if (s.markdownMode === 'split' && s.activeTabPath === path) {
          markdownPreview.syncScrollRatio(ratio);
        }
      },
      getAutocompleteExtension: (filePath, langId, cfg) => createAutocompleteExtension(filePath, langId, cfg),
      getLspExtension: (filePath, langId, cfg) =>
        lspClient.createEditorExtension(
          filePath,
          langId,
          cfg,
          (loc) => void openFile(loc.path, true, loc.line, loc.column),
          notify,
        ),
      getDebugExtension: (filePath, cfg) => getAuxEditorExtensions(filePath, cfg),
    },
  );

  const secondaryPane = new EditorPane(
    document.getElementById('editor-mount-secondary')!,
    document.getElementById('empty-state-secondary')!,
    {
      onContentChange: (path, content) => handlePaneContentChange('secondary', path, content),
      onCursorChange: (path, line, col) => {
        if (store.get().focusedPane === 'secondary' && store.get().secondaryTabPath === path) {
          statusCursorEl.textContent = `Ln ${line}, Col ${col}`;
        }
      },
      onSaveRequest: (path) => void saveFile(path),
      onMoveSelectionToSecret: handleMoveSelectionToSecret,
      onFormatDocument: (_path, content, langId, applyFn) => {
        applyFn(formatCodeText(content, langId));
      },
      onFormatSelection: (_path, selected, langId, replaceFn) => {
        replaceFn(formatCodeText(selected, langId));
      },
      onGoToDefinition: (path, line, col) => void handleGoToDefinition(path, line, col),
      onToggleGitBlame: (path, active) => void handleToggleGitBlame(getFocusedEditorPane(), path, active),
      onOpenGitCommit: handleOpenGitCommit,
      isPtBr: () => store.get().config?.editor.language === 'pt-BR',
      onFocus: () => {
        if (store.get().focusedPane !== 'secondary') store.set({ focusedPane: 'secondary' });
      },
      getAutocompleteExtension: (filePath, langId, cfg) => createAutocompleteExtension(filePath, langId, cfg),
      getLspExtension: (filePath, langId, cfg) =>
        lspClient.createEditorExtension(
          filePath,
          langId,
          cfg,
          (loc) => void openFile(loc.path, true, loc.line, loc.column),
          notify,
        ),
      getDebugExtension: (filePath, cfg) => getAuxEditorExtensions(filePath, cfg),
    },
  );

  const getFocusedEditorPane = () =>
    store.get().splitOpen && store.get().focusedPane === 'secondary' ? secondaryPane : editorPane;

  const toggleSplit = (forceSidePath?: string) => {
    const state = store.get();
    if (forceSidePath) {
      store.set({ splitOpen: true, secondaryTabPath: forceSidePath, focusedPane: 'secondary' });
      return;
    }
    if (state.splitOpen) {
      store.set({ splitOpen: false, focusedPane: 'primary' });
      return;
    }
    const fallbackSide =
      state.secondaryTabPath && state.tabs.some((t) => t.path === state.secondaryTabPath)
        ? state.secondaryTabPath
        : state.tabs.find((t) => t.path !== state.activeTabPath)?.path || state.activeTabPath;
    store.set({ splitOpen: true, secondaryTabPath: fallbackSide });
  };

  const openFile = async (
    relPath: string,
    pin = false,
    line?: number,
    col?: number,
    targetPane?: 'primary' | 'secondary',
  ) => {
    const state = store.get();
    const pane = targetPane ?? (state.splitOpen ? state.focusedPane : 'primary');
    const existing = state.tabs.find((t) => t.path === relPath);
    if (existing) {
      store.update((prev) => ({
        ...prev,
        activeTabPath: pane === 'primary' ? relPath : prev.activeTabPath,
        secondaryTabPath: pane === 'secondary' ? relPath : prev.secondaryTabPath,
        splitOpen: pane === 'secondary' ? true : prev.splitOpen,
        focusedPane: pane,
        tabs: prev.tabs.map((t) => (t.path === relPath && pin ? { ...t, isPreview: false } : t)),
      }));
      if (!existing.isBinary) {
        lspClient.notifyOpen(existing.path, existing.languageId, existing.content, state.config);
      }
      debugFeature?.onFileOpened(existing.path);

      if (line) {
        requestAnimationFrame(() => (pane === 'secondary' ? secondaryPane : editorPane).goToLine(line, col || 1));
      }
      return;
    }

    const mediaKind = detectMediaKind(relPath);
    if (mediaKind) {
      const displayName = relPath.startsWith('ext:')
        ? relPath.slice(4).split(/[/\\]/).pop() || relPath
        : relPath.split('/').pop() || relPath;
      const newTab: OpenTab = {
        path: relPath,
        name: displayName,
        kind: 'media',
        mediaKind,
        mediaUrl: api.getRawFileUrl(relPath),
        externalPath: relPath.startsWith('ext:') ? relPath.slice(4) : undefined,
        languageId: mediaKind,
        languageLabel: mediaKind === 'image' ? 'Image' : 'Video',
        content: '',
        savedContent: '',
        dirty: false,
        isPreview: false,
        isBinary: true,
        size: 0,
        mtimeMs: Date.now(),
        cursorLine: 1,
        cursorCol: 1,
      };
      store.update((prev) => ({
        ...prev,
        tabs: [...prev.tabs, newTab],
        activeTabPath: relPath,
        focusedPane: 'primary',
      }));
      return;
    }

    try {
      const file = await api.readFile(relPath);
      const lang = detectLanguage(file.path);
      const usePreview = !pin && Boolean(state.config?.editor.previewTabs);
      const newTab: OpenTab = {
        path: file.path,
        name: file.path.split('/').pop() || file.path,
        languageId: lang.id,
        languageLabel: lang.label,
        content: file.content,
        savedContent: file.content,
        dirty: false,
        isPreview: usePreview,
        isBinary: file.isBinary,
        size: file.size,
        mtimeMs: file.mtimeMs,
        cursorLine: 1,
        cursorCol: 1,
      };

      store.update((prev) => {
        let nextTabs = [...prev.tabs];
        if (usePreview) {
          const previewIdx = nextTabs.findIndex(
            (t) => t.isPreview && !t.dirty && t.path !== (pane === 'primary' ? prev.secondaryTabPath : prev.activeTabPath),
          );
          if (previewIdx >= 0) {
            editorPane.dropCachedTab(nextTabs[previewIdx].path);
            secondaryPane.dropCachedTab(nextTabs[previewIdx].path);
            nextTabs[previewIdx] = newTab;
          } else {
            nextTabs.push(newTab);
          }
        } else {
          nextTabs.push(newTab);
        }
        return {
          ...prev,
          tabs: nextTabs,
          activeTabPath: pane === 'primary' ? newTab.path : prev.activeTabPath,
          secondaryTabPath: pane === 'secondary' ? newTab.path : prev.secondaryTabPath,
          splitOpen: pane === 'secondary' ? true : prev.splitOpen,
          focusedPane: pane,
        };
      });

      if (!newTab.isBinary) {
        lspClient.notifyOpen(newTab.path, newTab.languageId, newTab.content, state.config);
      }
      debugFeature?.onFileOpened(newTab.path);

      if (line) {
        requestAnimationFrame(() => (pane === 'secondary' ? secondaryPane : editorPane).goToLine(line, col || 1));
      }
    } catch (err) {
      notify(`Could not open ${relPath}: ${(err as Error).message}`);
    }
  };

  const SETTINGS_TAB_PATH = 'settings:eddy';

  const ensureSettingsEditorTab = () => {
    const existing = store.get().tabs.find((t) => t.path === SETTINGS_TAB_PATH);
    if (existing) {
      store.set({ activeTabPath: SETTINGS_TAB_PATH, focusedPane: 'primary' });
      return;
    }
    store.update((prev) => ({
      ...prev,
      tabs: [
        ...prev.tabs,
        {
          path: SETTINGS_TAB_PATH,
          name: 'Settings',
          kind: 'settings',
          languageId: 'settings',
          languageLabel: 'Settings',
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
      activeTabPath: SETTINGS_TAB_PATH,
      focusedPane: 'primary',
    }));
  };

  const closeTab = (relPath: string) => {
    const tab = store.get().tabs.find((t) => t.path === relPath);
    if (tab?.dirty && !window.confirm(`Discard unsaved changes in "${tab.name}"?`)) {
      return;
    }
    editorPane.dropCachedTab(relPath);
    secondaryPane.dropCachedTab(relPath);
    if (tab?.kind === 'plugin') {
      pluginsFeature?.onTabClosed(relPath);
    }
    if (tab?.kind === 'git-diff' || tab?.kind === 'merge') {
      gitFeature?.onTabClosed(relPath);
    }
    if (tab?.kind === 'settings') {
      settingsModal?.close();
    }
    if (tab && !tab.isBinary && tab.kind !== 'jira' && tab.kind !== 'plugin' && tab.kind !== 'settings' && tab.kind !== 'git-diff' && tab.kind !== 'merge') {
      lspClient.notifyClose(tab.path, tab.languageId);
    }
    store.update((prev) => {
      const idx = prev.tabs.findIndex((t) => t.path === relPath);
      const nextTabs = prev.tabs.filter((t) => t.path !== relPath);
      let nextActive = prev.activeTabPath;
      if (prev.activeTabPath === relPath) {
        nextActive = nextTabs[Math.min(idx, nextTabs.length - 1)]?.path ?? null;
      }
      let nextSecondary = prev.secondaryTabPath;
      if (prev.secondaryTabPath === relPath) {
        nextSecondary = nextTabs.find((t) => t.path !== nextActive)?.path ?? nextActive;
      }
      return {
        ...prev,
        tabs: nextTabs,
        activeTabPath: nextActive,
        secondaryTabPath: nextSecondary,
      };
    });
  };

  const fileTree = new FileTree(
    document.getElementById('tree-container')!,
    document.getElementById('tree-filter') as HTMLInputElement,
    {
      onOpenFile: (p, pin) => {
        void openFile(p, pin);
        if (window.innerWidth <= 860 && store.get().sidebarVisible) {
          store.set({ sidebarVisible: false });
        }
      },
      onFileDeleted: (p) => closeTab(p),
      onFileRenamed: (oldP, newP) => {
        editorPane.dropCachedTab(oldP);
        secondaryPane.dropCachedTab(oldP);
        store.update((prev) => ({
          ...prev,
          activeTabPath: prev.activeTabPath === oldP ? newP : prev.activeTabPath,
          secondaryTabPath: prev.secondaryTabPath === oldP ? newP : prev.secondaryTabPath,
          tabs: prev.tabs.map((t) =>
            t.path === oldP
              ? {
                  ...t,
                  path: newP,
                  name: newP.split('/').pop() || newP,
                  languageId: detectLanguage(newP).id,
                  languageLabel: detectLanguage(newP).label,
                }
              : t,
          ),
        }));
      },
      onNotify: notify,
      getShowHidden: () => Boolean(store.get().config?.explorer.showHidden),
      onToggleShowHidden: () => void toggleShowHidden(),
    },
  );

  const revealInFolder = async (relPath = '') => {
    try {
      await api.revealInFolder(relPath);
    } catch (err) {
      notify(`Could not open folder: ${(err as Error).message}`);
    }
  };

  const tabBar = new TabBar(document.getElementById('tabbar')!, {
    onSelect: (p) => store.set({ activeTabPath: p, focusedPane: 'primary' }),
    onPin: (p) => {
      store.update((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) => (t.path === p ? { ...t, isPreview: false } : t)),
      }));
    },
    onOpenToSide: (p) => toggleSplit(p),
    onRevealInFolder: (p) => void revealInFolder(p),
    onClose: closeTab,
    onCloseOthers: (keepPath) => {
      for (const t of store.get().tabs) {
        if (t.path !== keepPath) {
          editorPane.dropCachedTab(t.path);
          secondaryPane.dropCachedTab(t.path);
        }
      }
      store.update((prev) => ({
        ...prev,
        tabs: prev.tabs.filter((t) => t.path === keepPath),
        activeTabPath: keepPath,
        secondaryTabPath: prev.splitOpen ? keepPath : prev.secondaryTabPath,
      }));
    },
    onCloseAll: () => {
      for (const t of store.get().tabs) {
        editorPane.dropCachedTab(t.path);
        secondaryPane.dropCachedTab(t.path);
      }
      store.set({ tabs: [], activeTabPath: null, secondaryTabPath: null });
    },
    onReorder: (fromPath, toPath) => {
      store.update((prev) => {
        const list = [...prev.tabs];
        const fromIdx = list.findIndex((t) => t.path === fromPath);
        const toIdx = list.findIndex((t) => t.path === toPath);
        if (fromIdx < 0 || toIdx < 0) return prev;
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        return { ...prev, tabs: list };
      });
    },
  });

  // Reactive UI rendering
  let lastPrimaryPath: string | null = null;
  let lastSecondaryPath: string | null = null;
  let lastSplitOpen = false;
  let lastConfig: EddyConfig | null = null;
  let lastReadOnly = false;
  let lastTerminalVisible = false;
  let lastShellsRef = store.get().shells;

  const updateLspStatusBar = () => {
    const state = store.get();
    const active = store.getActiveTab();
    statusLspEl.className = 'status-lsp-btn';
    if (!active || active.isBinary) {
      statusLspEl.textContent = 'LSP: —';
      statusLspEl.title = 'Click to configure LSP Servers';
      return;
    }

    const langId = active.languageId;
    const enabled = lspClient.isLspEnabled(langId, state.config, state.lspServers);
    const live = lspClient.getStatus(langId);

    if (!enabled) {
      statusLspEl.textContent = 'LSP: Off';
      statusLspEl.title = `LSP disabled or not installed for ${active.languageLabel}. Click to configure.`;
      return;
    }

    if (live?.status === 'starting' || live?.status === 'indexing') {
      statusLspEl.classList.add('indexing');
      statusLspEl.textContent = `LSP: ${live.serverName || langId} (${live.message || 'Indexing...'})`;
      statusLspEl.title = live.message || 'Language server indexing workspace...';
    } else if (live?.status === 'ready') {
      statusLspEl.classList.add('ready');
      statusLspEl.textContent = `LSP: ${live.serverName || langId} ✓`;
      statusLspEl.title = `${live.serverName || langId} ready. Press Ctrl+. for Quick Import, F12 for Go to Definition.`;
    } else if (live?.status === 'error') {
      statusLspEl.classList.add('error');
      statusLspEl.textContent = `LSP: ${live.serverName || langId} (Error)`;
      statusLspEl.title = live.message || 'Language server error';
    } else {
      const detected = state.lspServers.find((s) => s.languageId === langId && s.detected);
      statusLspEl.textContent = detected ? `LSP: ${detected.name} (Ctrl+Space)` : 'LSP: Standby';
      statusLspEl.title = 'On-demand LSP (zero CPU until Ctrl+Space / Ctrl+. / F12). Click to configure.';
    }
  };

  const PYTHON_ENV_LANGUAGES = new Set(['python', 'kivy']);

  const updatePythonStatusBar = () => {
    const state = store.get();
    const active = store.getActiveTab();
    const usesPythonEnv = Boolean(active && !active.isBinary && PYTHON_ENV_LANGUAGES.has(active.languageId));
    if (!usesPythonEnv) {
      statusPythonEl.className = 'status-pyenv-btn hidden';
      return;
    }

    const env = state.activePythonEnv;
    statusPythonEl.className = 'status-pyenv-btn';
    if (!env) {
      statusPythonEl.textContent = 'Py: Select Env';
      statusPythonEl.title = 'No Python environment detected. Click to locate or browse.';
      return;
    }
    const ver = env.version ? env.version.split('.').slice(0, 2).join('.') : '';
    if (env.venvDir) {
      statusPythonEl.classList.add('venv');
      statusPythonEl.textContent = ver ? `Py ${ver} (${env.name})` : `Py (${env.name})`;
    } else {
      statusPythonEl.textContent = ver ? `Py ${ver} (System)` : `Py (${env.name})`;
    }
    statusPythonEl.title = `Python Environment: ${env.pythonPath} (${env.source})\nClick to switch or locate virtual environment`;
  };

  lspClient.onStatusChange(() => updateLspStatusBar());

  const renderState = () => {
    const state = store.get();
    const config = state.config;

    if (config) {
      setUiLanguage(config.editor.language || 'en');
      document.documentElement.setAttribute('data-theme', config.editor.theme);
      statusIndentEl.textContent = config.editor.insertSpaces
        ? `Spaces: ${config.editor.tabSize}`
        : `Tab: ${config.editor.tabSize}`;
    }

    sidebarEl.classList.toggle('hidden', !state.sidebarVisible);
    sidebarResizerEl.classList.toggle('hidden', !state.sidebarVisible);

    // Sync Activity Bar (Explorer | Debug | Git | Plugins)
    const showingExplorer = state.sidebarTab === 'explorer';
    const showingProjSwitcher = showingExplorer && projectSwitcherOpen;
    sidebarEl.querySelector<HTMLElement>('.sidebar-header')?.classList.toggle('hidden', !showingExplorer);
    sidebarEl.querySelector<HTMLElement>('.sidebar-filter')?.classList.toggle('hidden', !showingExplorer || showingProjSwitcher);
    document.getElementById('tree-container')?.classList.toggle('hidden', !showingExplorer || showingProjSwitcher);
    document.getElementById('untracked-worktree-mount')?.classList.toggle('hidden', !showingExplorer || showingProjSwitcher);
    document.getElementById('project-switcher-mount')?.classList.toggle('hidden', !showingProjSwitcher);
    document.getElementById('btn-switch-project')?.classList.toggle('active', showingProjSwitcher);
    document.querySelectorAll<HTMLButtonElement>('#sidebar-tabs .sidebar-tab-btn').forEach((btn) => {
      const isAct = state.sidebarVisible && btn.dataset.sidebarTab === state.sidebarTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
    debugFeature?.onSidebarTabChanged(state.sidebarTab);
    gitFeature?.onSidebarTabChanged(state.sidebarTab);
    pluginsFeature?.onSidebarTabChanged(state.sidebarTab);
    shellEl.classList.toggle('zen', state.zenMode);
    btnReadOnly.classList.toggle('active', state.readOnly);
    btnZen.classList.toggle('active', state.zenMode);
    btnTerminal.classList.toggle('active', state.terminalVisible);
    btnSplit.classList.toggle('active', state.splitOpen);

    const active = store.getActiveTab();
    const isJiraActive = Boolean(active && active.kind === 'jira');
    const isPluginActive = Boolean(active && active.kind === 'plugin');
    const isSettingsActive = Boolean(active && active.kind === 'settings');
    const isGitDiffActive = Boolean(active && active.kind === 'git-diff');
    const isMergeActive = Boolean(active && active.kind === 'merge');
    const isMdActive = Boolean(active && !isJiraActive && !isPluginActive && !isSettingsActive && !isGitDiffActive && !isMergeActive && active.languageId === 'markdown' && !active.isBinary);
    const activeMdMode: MarkdownViewMode = isMdActive ? state.markdownMode : 'code';
    const showMdPreview = activeMdMode === 'preview' || activeMdMode === 'split';
    const showCodeSplit = state.splitOpen && !showMdPreview;

    editorHostEl.classList.toggle('split-active', showCodeSplit || activeMdMode === 'split');
    panePrimaryEl.classList.toggle('hidden', activeMdMode === 'preview');
    paneSecondaryEl.classList.toggle('hidden', !showCodeSplit);
    splitResizerEl.classList.toggle('hidden', !showCodeSplit);
    mdSplitResizerEl.classList.toggle('hidden', activeMdMode !== 'split');
    paneMdPreviewEl.classList.toggle('hidden', !showMdPreview);
    mdPreviewHeaderEl.classList.toggle('hidden', activeMdMode !== 'split');

    if (activeMdMode !== 'split' && !showCodeSplit) {
      panePrimaryEl.style.flex = '';
      paneSecondaryEl.style.flex = '';
      paneMdPreviewEl.style.flex = '';
    }

    panePrimaryEl.classList.toggle('focused', !showCodeSplit || state.focusedPane === 'primary');
    paneSecondaryEl.classList.toggle('focused', showCodeSplit && state.focusedPane === 'secondary');

    mdModeGroupEl.classList.toggle('hidden', !isMdActive);
    if (isMdActive) {
      mdModeGroupEl.querySelectorAll<HTMLButtonElement>('.md-mode-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mdMode === activeMdMode);
      });
    }

    if (showMdPreview && active) {
      const isDark = (config?.editor.theme || 'eddy-dark') !== 'eddy-light';
      markdownPreview.render(active.path, active.content, isDark);
    }

    // Sync secondary pane file selector dropdown
    secondarySelectEl.innerHTML = '';
    if (state.tabs.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(no open tabs)';
      secondarySelectEl.appendChild(opt);
    } else {
      for (const t of state.tabs) {
        const opt = document.createElement('option');
        opt.value = t.path;
        opt.textContent = t.dirty ? `● ${t.name} — ${t.path}` : `${t.name} — ${t.path}`;
        if (t.path === state.secondaryTabPath) opt.selected = true;
        secondarySelectEl.appendChild(opt);
      }
    }

    if (state.shells !== lastShellsRef) {
      lastShellsRef = state.shells;
      terminalPanel.setShells(state.shells, config?.terminal.defaultShell);
    }

    if (state.terminalVisible !== lastTerminalVisible) {
      lastTerminalVisible = state.terminalVisible;
      terminalPanel.setVisible(state.terminalVisible);
    }

    tabBar.render(state.tabs, state.activeTabPath);
    fileTree.setSelected(active?.path ?? state.activeTabPath);

    if (active && active.kind === 'jira') {
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = active.jiraKey || active.name;
      statusLangEl.textContent = 'Jira';
      statusCursorEl.textContent = '';
      document.title = `${active.name} — eddy`;
    } else if (active && active.kind === 'plugin') {
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = active.name;
      statusLangEl.textContent = 'Plugin';
      statusCursorEl.textContent = '';
      document.title = `${active.name} — eddy`;
    } else if (active && active.kind === 'settings') {
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = 'Eddy Settings';
      statusLangEl.textContent = 'Settings';
      statusCursorEl.textContent = '';
      document.title = `${active.dirty ? '● ' : ''}Settings — eddy`;
    } else if (active && active.kind === 'git-diff') {
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = active.gitDiffPath || active.name;
      statusLangEl.textContent = 'Git Diff';
      statusCursorEl.textContent = '';
      document.title = `${active.name} — eddy`;
    } else if (active && active.kind === 'merge') {
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = active.gitDiffPath || active.name;
      statusLangEl.textContent = 'Merge Conflict';
      statusCursorEl.textContent = '';
      document.title = `${active.name} — eddy`;
    } else if (active && active.kind === 'media') {
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = active.externalPath || active.path;
      statusLangEl.textContent = active.mediaKind === 'video' ? 'Video' : 'Image';
      statusCursorEl.textContent = '';
      document.title = `${active.name} — eddy`;
    } else if (active) {
      breadcrumbsEl.classList.remove('hidden');
      const parts = active.path.split('/');
      breadcrumbPathEl.innerHTML = parts
        .map((part, i) =>
          i < parts.length - 1
            ? `<span>${part}</span><span class="breadcrumb-sep">${iconSvg('chevronRight', 12)}</span>`
            : `<strong style="color:var(--fg)">${part}</strong>`,
        )
        .join('');
      badgeLangEl.textContent = active.languageLabel;
      badgeReadOnlyEl.classList.toggle('hidden', !state.readOnly);
      statusFileEl.textContent = active.path;
      statusLangEl.textContent = active.languageLabel;
      document.title = `${active.dirty ? '● ' : ''}${active.name} — eddy`;
      resolveMergeBtnEl.classList.toggle('hidden', active.isBinary || !hasMergeConflicts(active.content));
      httpRunnerBar.update(!active.isBinary && isHttpFile(active.path), active.content);
    } else {
      resolveMergeBtnEl.classList.add('hidden');
      httpRunnerBar.update(false, '');
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = state.bootstrap?.rootPath || 'No file open';
      statusLangEl.textContent = 'Plain Text';
      statusCursorEl.textContent = 'Ln 1, Col 1';
      document.title = `${state.bootstrap?.workspaceName || 'Eddy'} — eddy`;
    }

    if (config) {
      const primaryTab = store.getTabByPath(state.activeTabPath);
      const isPrimaryPlugin = Boolean(primaryTab && primaryTab.kind === 'plugin');
      const isPrimarySettings = Boolean(primaryTab && primaryTab.kind === 'settings');
      const isPrimaryGitDiff = Boolean(primaryTab && primaryTab.kind === 'git-diff');
      const isPrimaryMerge = Boolean(primaryTab && primaryTab.kind === 'merge');
      const isPrimaryMedia = Boolean(primaryTab && primaryTab.kind === 'media');
      const secondaryTab = state.splitOpen ? store.getTabByPath(state.secondaryTabPath) : null;
      const configOrRoChanged = config !== lastConfig || state.readOnly !== lastReadOnly;

      if (isPrimaryPlugin && primaryTab) {
        mediaViewHostEl.classList.add('hidden');
        settingsModal?.setVisible(false);
        gitFeature?.renderActiveDiffTab(null);
        gitFeature?.renderActiveMergeTab(null);
        pluginsFeature?.renderActiveViewTab(primaryTab.path);
        lastPrimaryPath = state.activeTabPath;
      } else if (isPrimarySettings) {
        mediaViewHostEl.classList.add('hidden');
        pluginsFeature?.renderActiveViewTab(null);
        gitFeature?.renderActiveDiffTab(null);
        gitFeature?.renderActiveMergeTab(null);
        settingsModal?.setVisible(true);
        lastPrimaryPath = state.activeTabPath;
      } else if (isPrimaryGitDiff && primaryTab) {
        mediaViewHostEl.classList.add('hidden');
        pluginsFeature?.renderActiveViewTab(null);
        settingsModal?.setVisible(false);
        gitFeature?.renderActiveMergeTab(null);
        gitFeature?.renderActiveDiffTab(primaryTab.path);
        lastPrimaryPath = state.activeTabPath;
      } else if (isPrimaryMerge && primaryTab) {
        mediaViewHostEl.classList.add('hidden');
        pluginsFeature?.renderActiveViewTab(null);
        settingsModal?.setVisible(false);
        gitFeature?.renderActiveDiffTab(null);
        gitFeature?.renderActiveMergeTab(primaryTab.path);
        lastPrimaryPath = state.activeTabPath;
      } else if (isPrimaryMedia && primaryTab && primaryTab.mediaUrl && primaryTab.mediaKind) {
        pluginsFeature?.renderActiveViewTab(null);
        gitFeature?.renderActiveDiffTab(null);
        gitFeature?.renderActiveMergeTab(null);
        settingsModal?.setVisible(false);
        mediaViewHostEl.classList.remove('hidden');
        if (state.activeTabPath !== lastPrimaryPath) {
          lastPrimaryPath = state.activeTabPath;
          mediaViewer.show({
            name: primaryTab.name,
            url: primaryTab.mediaUrl,
            kind: primaryTab.mediaKind,
            size: primaryTab.size,
          });
        }
      } else {
        mediaViewHostEl.classList.add('hidden');
        pluginsFeature?.renderActiveViewTab(null);
        gitFeature?.renderActiveDiffTab(null);
        gitFeature?.renderActiveMergeTab(null);
        settingsModal?.setVisible(false);
        if (state.activeTabPath !== lastPrimaryPath) {
          lastPrimaryPath = state.activeTabPath;
          editorPane.showTab(primaryTab, config, state.readOnly);
        } else if (configOrRoChanged) {
          editorPane.applyConfig(config, state.readOnly);
        }
      }

      if (state.splitOpen !== lastSplitOpen || state.secondaryTabPath !== lastSecondaryPath) {
        lastSplitOpen = state.splitOpen;
        lastSecondaryPath = state.secondaryTabPath;
        if (state.splitOpen) {
          secondaryPane.showTab(secondaryTab, config, state.readOnly);
        }
      } else if (configOrRoChanged && state.splitOpen) {
        secondaryPane.applyConfig(config, state.readOnly);
      }

      if (configOrRoChanged) {
        lastConfig = config;
        lastReadOnly = state.readOnly;
        terminalPanel.applyConfig(config);
      }
    }

    updateLspStatusBar();
    updatePythonStatusBar();
    aiFeature?.onActiveFileChanged();
  };

  store.subscribe(renderState);

  const modalBackdrop = document.getElementById('modal-backdrop')!;

  debugFeature = mountDebugFeature({
    getActiveFile: () => store.getActiveTab()?.path,
    getActiveCursorLine: () => getFocusedEditorPane().getCurrentLine(),
    getConfig: () => store.get().config,
    isSidebarVisible: () => store.get().sidebarVisible,
    setSidebarVisible: (visible) => store.set({ sidebarVisible: visible }),
    getSidebarTab: () => store.get().sidebarTab,
    setSidebarTab: (tab) => store.set({ sidebarTab: tab }),
    openFileAtLine: (filePath, line, col) => void openFile(filePath, true, line, col || 1),
    openSettingsTab: (tab) => void settingsModal?.open(tab as SettingsTab),
    notify,
    modalBackdrop,
  });

  const reloadCleanOpenTabs = async () => {
    for (const openTab of store.get().tabs) {
      if (openTab.dirty || openTab.isBinary || openTab.kind === 'jira' || openTab.kind === 'plugin' || openTab.kind === 'settings' || openTab.kind === 'git-diff') continue;
      try {
        const fresh = await api.readFile(openTab.path);
        if (fresh.content !== openTab.content) {
          store.update((prev) => ({
            ...prev,
            tabs: prev.tabs.map((t) =>
              t.path === openTab.path
                ? { ...t, content: fresh.content, savedContent: fresh.content, mtimeMs: fresh.mtimeMs }
                : t,
            ),
          }));
          editorPane.updateExternalContent(openTab.path, fresh.content);
          secondaryPane.updateExternalContent(openTab.path, fresh.content);
        }
      } catch {
        // file may have been removed on branch switch/reset
      }
    }
  };

  gitFeature = mountGitFeature({
    isSidebarVisible: () => store.get().sidebarVisible,
    setSidebarVisible: (visible) => store.set({ sidebarVisible: visible }),
    getSidebarTab: () => store.get().sidebarTab,
    setSidebarTab: (tab) => store.set({ sidebarTab: tab }),
    openFile: (filePath) => {
      void openFile(filePath, true);
      if (window.innerWidth <= 860 && store.get().sidebarVisible) {
        store.set({ sidebarVisible: false });
      }
    },
    onWorkspaceMutated: () => {
      void fileTree.refresh('');
      void reloadCleanOpenTabs();
    },
    onDiffTabOpened: () => renderState(),
    onStatusChanged: (_status, statusByPath, dirtyDirs) => {
      fileTree.setGitStatus(statusByPath, dirtyDirs);
      tabBar.setGitStatus(statusByPath);
    },
    notify,
    modalBackdrop,
  });

  document.querySelectorAll<HTMLButtonElement>('#sidebar-tabs .sidebar-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.sidebarTab as SidebarTab | undefined;
      if (!tab) return;
      const cur = store.get();
      if (cur.sidebarVisible && cur.sidebarTab === tab) {
        store.set({ sidebarVisible: false });
      } else {
        store.set({ sidebarVisible: true, sidebarTab: tab });
      }
    });
  });
  document.getElementById('btn-activity-plugins')?.addEventListener('click', () => {
    void settingsModal?.open('plugins');
  });
  document.getElementById('btn-activity-settings')?.addEventListener('click', () => {
    void settingsModal?.open();
  });

  aiFeature = mountAiFeature({
    getActiveFileInfo: () => {
      const tab = store.getActiveTab();
      if (!tab || tab.kind === 'jira' || tab.kind === 'plugin' || tab.kind === 'settings' || tab.kind === 'git-diff') return null;
      return {
        path: tab.path,
        languageId: tab.languageId,
        content: tab.content,
        isBinary: tab.isBinary,
      };
    },
    getSelectionContext: () => getFocusedEditorPane().getSelectionContext(),
    getInlineEditTarget: () => getFocusedEditorPane().getInlineEditTarget(),
    applyRangeEdit: (path, from, to, replacement) =>
      getFocusedEditorPane().replaceRange(path, from, to, replacement),
    getConfig: () => store.get().config,
    insertTextAtCursor: (text) => getFocusedEditorPane().insertTextAtCursor(text),
    openFile: (filePath, line) => void openFile(filePath, true, line),
    openSettingsTab: (tab) => void settingsModal?.open(tab as SettingsTab),
    runInTerminal: (command, title) => {
      store.set({ terminalVisible: true });
      terminalPanel.runCommandInNewTerminal(command, title);
    },
    notify,
  });

  pluginsFeature = mountPluginsFeature({
    notify,
    openFile: (relPath) => openFile(relPath, true),
    getSelection: () => getFocusedEditorPane().getSelectionContext()?.text || '',
    insertText: (text) => getFocusedEditorPane().insertTextAtCursor(text),
    runTerminalCommand: (command, title, cwd) => {
      store.set({ terminalVisible: true });
      terminalPanel.runCommandInNewTerminal(command, title, cwd);
    },
    openSettingsTab: (tab) => void settingsModal?.open(tab),
    modalBackdrop,
    getAiProfiles: () => aiFeature?.getProfiles() || [],
    runAiWorkflow: async (opts) => (aiFeature ? aiFeature.runWorkflowPrompt(opts) : false),
    onGitRefresh: () => gitFeature?.refreshNow(),
    onWorkspaceMutated: () => {
      void fileTree.refresh('');
      void reloadCleanOpenTabs();
    },
    onPluginTabOpened: () => renderState(),
    onPluginsChanged: () => {
      if (!settingsModal?.isDirty()) {
        void api.getConfig().then((cfg) => store.set({ config: cfg.merged })).catch(() => undefined);
      }
      settingsModal?.refreshIfLoaded();
    },
  });

  const settingsViewHost = document.getElementById('settings-view-host')!;
  settingsModal = new SettingsModal(
    settingsViewHost,
    (msg) => {
      notify(msg);
      void fileTree.refresh('');
      // Notify newly enabled LSP servers about already open tabs
      const cfg = store.get().config;
      for (const tab of store.get().tabs) {
        if (!tab.isBinary && tab.kind !== 'jira' && tab.kind !== 'plugin' && tab.kind !== 'settings' && tab.kind !== 'git-diff') {
          lspClient.notifyOpen(tab.path, tab.languageId, tab.content, cfg);
        }
      }
    },
    {
      renderDebugTab: debugFeature.renderSettingsTab,
      renderAiTab: aiFeature.renderSettingsTab,
      renderPluginsTab: pluginsFeature.renderSettingsTab,
      getPluginSettingsSections: () => pluginsFeature?.getSettingsSections() || [],
      onOpenSettingsTab: () => ensureSettingsEditorTab(),
      onDirtyChanged: (dirty) => {
        store.update((prev) => ({
          ...prev,
          tabs: prev.tabs.map((t) => (t.path === SETTINGS_TAB_PATH ? { ...t, dirty } : t)),
        }));
      },
      onConfigSaved: (cfg, adapters, aiProfiles) => {
        debugFeature?.onConfigChanged(cfg, adapters);
        aiFeature?.onConfigChanged(cfg, aiProfiles);
        pluginsFeature?.onConfigChanged();
      },
    },
  );
  const pythonEnvModal = new PythonEnvModal(modalBackdrop, (msg) => {
    notify(msg);
    // Re-sync open Python tabs with the newly selected environment
    const cfg = store.get().config;
    for (const tab of store.get().tabs) {
      if (!tab.isBinary && tab.languageId === 'python') {
        lspClient.notifyOpen(tab.path, tab.languageId, tab.content, cfg);
      }
    }
  });
  const switchToWorkspace = async (folderPath: string, projectFile?: string | null) => {
    const dirtyTabs = store.get().tabs.filter((t) => t.dirty);
    if (dirtyTabs.length > 0) {
      if (!window.confirm(`You have ${dirtyTabs.length} unsaved tab(s). Switch workspace anyway?`)) {
        return;
      }
    }
    await api.openWorkspace(folderPath, projectFile);
    api.prepareForReload();
    window.location.reload();
  };

  const setProjectSwitcherOpen = (open: boolean) => {
    projectSwitcherOpen = open;
    if (open) {
      store.set({ sidebarVisible: true, sidebarTab: 'explorer' });
    }
    void projectSwitcher?.setVisible(open);
    renderState();
  };

  projectSwitcher = new ProjectSwitcherPanel(document.getElementById('project-switcher-mount')!, {
    onSelectProject: async (item) => {
      const projectFile = item.ecosystem === 'dotnet-sln' ? item.projectFile || null : null;
      await switchToWorkspace(item.dirPath, projectFile);
    },
    onClose: () => setProjectSwitcherOpen(false),
    onNotify: notify,
  });

  document.getElementById('btn-switch-project')?.addEventListener('click', () => {
    setProjectSwitcherOpen(!projectSwitcherOpen);
  });

  const returnToWelcomeScreen = async () => {
    const dirtyTabs = store.get().tabs.filter((t) => t.dirty);
    if (dirtyTabs.length > 0) {
      if (!window.confirm(`You have ${dirtyTabs.length} unsaved tab(s). Return to Welcome Screen anyway?`)) {
        return;
      }
    }
    await api.closeWorkspace();
    api.prepareForReload();
    window.location.reload();
  };

  const promptOpenLocalFolder = async () => {
    try {
      const res = await api.browseFolder('Open Project Folder', store.get().bootstrap?.rootPath || undefined);
      if (res.path) {
        await switchToWorkspace(res.path);
      }
    } catch (err) {
      notify((err as Error).message);
    }
  };

  const triggerCloneModal = async () => {
    let defaultDir = store.get().bootstrap?.defaultCloneDir || '';
    if (!defaultDir) {
      try {
        const res = await api.getRecentWorkspaces();
        defaultDir = res.defaultCloneDir || '';
      } catch {
        // ignore
      }
    }
    openCloneRepoModal({
      defaultParentDir: defaultDir,
      onClonedAndOpened: () => {
        api.prepareForReload();
        window.location.reload();
      },
      onNotify: notify,
    });
  };

  const triggerCreateDesktopShortcut = async () => {
    try {
      const res = await api.createDesktopShortcut();
      notify(`Desktop shortcut created: ${res.shortcutPath}`);
    } catch (err) {
      notify(`Failed to create shortcut: ${(err as Error).message}`);
    }
  };

  const getCommands = (): PaletteCommand[] => [
    { id: 'ws-switch-project', label: 'Workspace: Switch Project / Solution in Repository...', run: () => setProjectSwitcherOpen(true) },
    { id: 'ws-open-folder', label: 'Workspace: Open Local Folder...', run: () => void promptOpenLocalFolder() },
    { id: 'ws-clone-repo', label: 'Workspace: Clone Git Repository...', run: () => void triggerCloneModal() },
    { id: 'ws-welcome', label: 'Workspace: Close Folder (Welcome Screen)', run: () => void returnToWelcomeScreen() },
    { id: 'ws-shortcut', label: 'Workspace: Create Desktop Shortcut', run: () => void triggerCreateDesktopShortcut() },
    { id: 'quick-open', label: 'File: Quick Open', shortcut: 'Ctrl+P', run: () => void quickOpenModal.open('files') },
    { id: 'outline', label: 'Code: Go to Symbol (Outline)', shortcut: 'Ctrl+Shift+O', run: () => void quickOpenModal.open('outline') },
    { id: 'autocomplete', label: 'Code: Trigger Autocomplete (IntelliSense)', shortcut: 'Ctrl+Space', run: () => getFocusedEditorPane().triggerAutocomplete() },
    { id: 'goto-line', label: 'Code: Go to Line...', shortcut: 'Ctrl+G', run: () => void quickOpenModal.open('gotoLine') },
    { id: 'search', label: 'Search: Find in Workspace', shortcut: 'Ctrl+Shift+F', run: () => void quickOpenModal.open('search') },
    { id: 'save', label: 'File: Save Current File', shortcut: 'Ctrl+S', run: () => { const a = store.getActiveTab()?.path; if (a) void saveFile(a); } },
    { id: 'reveal-folder', label: 'File: Open Containing Folder', run: () => void revealInFolder(store.getActiveTab()?.path || '') },
    { id: 'split', label: 'View: Toggle Split Editor Side-by-Side', shortcut: 'Ctrl+\\', run: () => toggleSplit() },
    { id: 'md-preview', label: 'Markdown: Toggle GitHub Preview', shortcut: 'Ctrl+Shift+V', run: () => toggleMarkdownPreview('preview') },
    { id: 'md-split-preview', label: 'Markdown: Toggle Side-by-Side Preview', shortcut: 'Ctrl+Shift+M', run: () => toggleMarkdownPreview('split') },
    { id: 'new-file', label: 'File: New File...', run: () => void fileTree.promptCreate('file') },
    { id: 'new-dir', label: 'File: New Folder...', run: () => void fileTree.promptCreate('dir') },
    { id: 'sidebar', label: 'View: Toggle Explorer Sidebar', shortcut: 'Ctrl+B', run: () => store.set({ sidebarVisible: !store.get().sidebarVisible }) },
    { id: 'terminal', label: 'View: Toggle Terminal Panel', shortcut: "Ctrl+'", run: () => store.set({ terminalVisible: !store.get().terminalVisible }) },
    { id: 'zen', label: 'View: Toggle Zen Reading Mode', shortcut: 'Alt+Z', run: () => store.set({ zenMode: !store.get().zenMode }) },
    { id: 'env-viewer', label: 'Secrets: View Environment Variables & Secrets', run: () => void openEnvViewerModal({ isPt: store.get().config?.editor.language === 'pt-BR', onNotify: notify }) },
    { id: 'readonly', label: 'Editor: Toggle Read-Only Mode', run: () => store.set({ readOnly: !store.get().readOnly }) },
    { id: 'settings', label: 'Preferences: Open Eddy Settings', shortcut: 'Ctrl+,', run: () => void settingsModal?.open() },
    { id: 'lsp-servers', label: 'LSP: Configure Language Servers', run: () => void settingsModal?.open('lsp') },
    { id: 'python-env', label: 'Python: Select Interpreter / Virtual Environment', run: () => void pythonEnvModal.open() },
    { id: 'lsp-restart', label: 'LSP: Restart Active Language Server', run: () => { const a = store.getActiveTab(); if (a) { lspClient.restartServer(a.languageId); notify(`Restarting LSP for ${a.languageLabel}...`); } } },
    ...(debugFeature ? debugFeature.getPaletteCommands() : []),
    ...(gitFeature ? gitFeature.getPaletteCommands() : []),
    ...(aiFeature ? aiFeature.getPaletteCommands() : []),
    ...(pluginsFeature ? pluginsFeature.getPaletteCommands() : []),
  ];

  const quickOpenModal = new QuickOpenModal(modalBackdrop, {
    onSelectFile: (filePath, line, col) => void openFile(filePath, true, line, col),
    onGoToLine: (line) => getFocusedEditorPane().goToLine(line, 1),
    getCommands,
  });

  // Toolbar bindings
  document.getElementById('btn-toggle-sidebar')!.addEventListener('click', () => {
    store.set({ sidebarVisible: !store.get().sidebarVisible });
  });
  const drawerScrim = document.getElementById('drawer-scrim')!;
  const syncDrawerScrim = () => {
    const showScrim = window.innerWidth <= 860 && store.get().sidebarVisible && !store.get().zenMode;
    drawerScrim.classList.toggle('hidden', !showScrim);
  };
  drawerScrim.addEventListener('click', () => {
    store.set({ sidebarVisible: false });
  });
  store.subscribe(syncDrawerScrim);
  window.addEventListener('resize', syncDrawerScrim);
  let activeWorkspaceMenu: HTMLElement | null = null;
  const closeWorkspaceMenu = () => {
    if (activeWorkspaceMenu) {
      activeWorkspaceMenu.remove();
      activeWorkspaceMenu = null;
    }
  };
  document.addEventListener('click', () => closeWorkspaceMenu());

  workspacePill.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (activeWorkspaceMenu) {
      closeWorkspaceMenu();
      return;
    }
    document.querySelectorAll('.context-menu').forEach((el) => el.remove());

    const rect = workspacePill.getBoundingClientRect();
    const menu = document.createElement('div');
    menu.className = 'context-menu workspace-switcher-menu';
    menu.style.left = `${Math.max(8, rect.left)}px`;
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.minWidth = '240px';

    const addBtn = (icon: Parameters<typeof iconSvg>[0], label: string, onClick: () => void) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.innerHTML = `${iconSvg(icon, 14)}<span>${label}</span>`;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeWorkspaceMenu();
        onClick();
      });
      menu.appendChild(btn);
    };
    const addSep = () => {
      const sep = document.createElement('div');
      sep.className = 'context-menu-sep';
      menu.appendChild(sep);
    };

    addBtn('layers', 'Switch Project / Solution in Repo...', () => setProjectSwitcherOpen(true));
    addBtn('folderOpen', 'Open Local Folder...', () => void promptOpenLocalFolder());
    addBtn('gitBranch', 'Clone Git Repository...', () => void triggerCloneModal());
    addBtn('folderExternal', 'Open in File Manager', () => void revealInFolder(''));
    addSep();
    addBtn('close', 'Close Folder (Welcome Screen)', () => void returnToWelcomeScreen());

    let recentList = store.get().bootstrap?.recentWorkspaces || [];
    try {
      const fresh = await api.getRecentWorkspaces();
      recentList = fresh.recent;
    } catch {
      // fallback to bootstrap list
    }
    const curRoot = (store.get().bootstrap?.rootPath || '').toLowerCase();
    const others = recentList.filter((r) => r.exists !== false && r.path.toLowerCase() !== curRoot).slice(0, 6);
    if (others.length > 0) {
      addSep();
      const hdr = document.createElement('div');
      hdr.className = 'workspace-menu-header';
      hdr.textContent = 'Recent Folders';
      menu.appendChild(hdr);
      for (const item of others) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.title = item.path;
        btn.innerHTML = `${iconSvg(item.isGitRepo ? 'gitBranch' : 'folder', 13)}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${item.name.replace(/</g, '&lt;')}</span>`;
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeWorkspaceMenu();
          const slnFile =
            item.kind === 'solution' || /\.(sln|slnx)$/i.test(item.path)
              ? item.solutionPath || item.path
              : undefined;
          void switchToWorkspace(item.path, slnFile).catch((err) => notify((err as Error).message));
        });
        menu.appendChild(btn);
      }
    }

    document.body.appendChild(menu);
    const mRect = menu.getBoundingClientRect();
    if (mRect.right > window.innerWidth - 8) {
      menu.style.left = `${Math.max(8, window.innerWidth - mRect.width - 8)}px`;
    }
    activeWorkspaceMenu = menu;
  });
  document.getElementById('btn-quick-open')!.addEventListener('click', () => {
    void quickOpenModal.open('files');
  });
  document.getElementById('btn-outline')!.addEventListener('click', () => {
    void quickOpenModal.open('outline');
  });
  document.getElementById('btn-search')!.addEventListener('click', () => {
    void quickOpenModal.open('search');
  });
  btnSplit.addEventListener('click', () => toggleSplit());
  mdModeGroupEl.querySelectorAll<HTMLButtonElement>('.md-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mdMode as MarkdownViewMode | undefined;
      if (mode) setMarkdownMode(mode);
    });
  });
  document.getElementById('btn-close-md-preview')!.addEventListener('click', () => {
    setMarkdownMode('code');
  });
  document.getElementById('btn-close-split')!.addEventListener('click', () => {
    store.set({ splitOpen: false, focusedPane: 'primary' });
  });
  secondarySelectEl.addEventListener('change', () => {
    if (secondarySelectEl.value) {
      store.set({ secondaryTabPath: secondarySelectEl.value, focusedPane: 'secondary' });
    }
  });
  panePrimaryEl.addEventListener('mousedown', () => {
    if (store.get().focusedPane !== 'primary') store.set({ focusedPane: 'primary' });
  });
  paneSecondaryEl.addEventListener('mousedown', () => {
    if (store.get().focusedPane !== 'secondary') store.set({ focusedPane: 'secondary' });
  });
  document.getElementById('btn-settings')!.addEventListener('click', () => {
    void settingsModal.open();
  });
  statusLspEl.addEventListener('click', () => {
    void settingsModal.open('lsp');
  });
  statusPythonEl.addEventListener('click', () => {
    void pythonEnvModal.open();
  });
  btnReadOnly.addEventListener('click', () => {
    store.set({ readOnly: !store.get().readOnly });
  });
  btnZen.addEventListener('click', () => {
    store.set({ zenMode: !store.get().zenMode });
  });
  btnTerminal.addEventListener('click', () => {
    store.set({ terminalVisible: !store.get().terminalVisible });
  });
  document.getElementById('btn-new-file')!.addEventListener('click', () => void fileTree.promptCreate('file'));
  document.getElementById('btn-new-dir')!.addEventListener('click', () => void fileTree.promptCreate('dir'));
  const openExternalFilePicker = async () => {
    try {
      const picked = await api.browseExternalFile();
      if (picked.path) {
        await openFile(picked.path, true);
      }
    } catch (err) {
      notify(`Failed to open file: ${(err as Error).message}`);
    }
  };
  document.getElementById('btn-open-external')?.addEventListener('click', () => void openExternalFilePicker());

  // Drag & Drop external files onto the editor
  let dropCounter = 0;
  const dropOverlay = document.createElement('div');
  dropOverlay.className = 'file-drop-overlay hidden';
  dropOverlay.innerHTML = '<div class="file-drop-card">Drop files to open in Eddy</div>';
  shellEl.appendChild(dropOverlay);

  shellEl.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      dropCounter++;
      dropOverlay.classList.remove('hidden');
    }
  });
  shellEl.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    }
  });
  shellEl.addEventListener('dragleave', () => {
    if (dropCounter > 0) dropCounter--;
    if (dropCounter === 0) dropOverlay.classList.add('hidden');
  });
  shellEl.addEventListener('drop', async (e) => {
    dropCounter = 0;
    dropOverlay.classList.add('hidden');
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    for (const file of Array.from(files)) {
      const mk = detectMediaKind(file.name);
      if (mk) {
        const blobUrl = URL.createObjectURL(file);
        const tabPath = `dropped:${file.name}:${file.lastModified}`;
        const newTab: OpenTab = {
          path: tabPath,
          name: file.name,
          kind: 'media',
          mediaKind: mk,
          mediaUrl: blobUrl,
          languageId: mk,
          languageLabel: mk === 'image' ? 'Image' : 'Video',
          content: '',
          savedContent: '',
          dirty: false,
          isPreview: false,
          isBinary: true,
          size: file.size,
          mtimeMs: file.lastModified,
          cursorLine: 1,
          cursorCol: 1,
        };
        store.update((prev) => ({
          ...prev,
          tabs: [...prev.tabs.filter((t) => t.path !== tabPath), newTab],
          activeTabPath: tabPath,
          focusedPane: 'primary',
        }));
      } else {
        try {
          const text = await file.text();
          const lang = detectLanguage(file.name);
          const tabPath = `dropped:${file.name}:${file.lastModified}`;
          const newTab: OpenTab = {
            path: tabPath,
            name: file.name,
            kind: 'file',
            languageId: lang.id,
            languageLabel: lang.label,
            content: text,
            savedContent: text,
            dirty: false,
            isPreview: false,
            isBinary: false,
            size: file.size,
            mtimeMs: file.lastModified,
            cursorLine: 1,
            cursorCol: 1,
          };
          store.update((prev) => ({
            ...prev,
            tabs: [...prev.tabs.filter((t) => t.path !== tabPath), newTab],
            activeTabPath: tabPath,
            focusedPane: 'primary',
          }));
        } catch (err) {
          notify(`Could not read dropped file "${file.name}": ${(err as Error).message}`);
        }
      }
    }
  });

  const toggleHiddenBtn = document.getElementById('btn-toggle-hidden') as HTMLButtonElement | null;
  const syncToggleHiddenButton = (showHidden: boolean) => {
    if (!toggleHiddenBtn) return;
    toggleHiddenBtn.innerHTML = iconSvg(showHidden ? 'eye' : 'eyeOff', 13);
    toggleHiddenBtn.title = showHidden ? 'Hide Hidden Files' : 'Show Hidden Files';
    toggleHiddenBtn.classList.toggle('active', showHidden);
    toggleHiddenBtn.setAttribute('aria-pressed', showHidden ? 'true' : 'false');
  };
  const toggleShowHidden = async () => {
    const cfg = store.get().config;
    if (!cfg) return;
    const next = !cfg.explorer.showHidden;
    const updated: EddyConfig = {
      ...cfg,
      explorer: {
        ...cfg.explorer,
        showHidden: next,
      },
    };
    try {
      const saved = await api.saveConfig('global', updated as unknown as Record<string, unknown>);
      store.set({ config: saved.config });
      syncToggleHiddenButton(Boolean(saved.config.explorer.showHidden));
      void fileTree.refresh('');
      notify(next ? 'Showing hidden files' : 'Hiding hidden files');
    } catch (err) {
      notify(`Could not update Show Hidden Files: ${(err as Error).message}`);
    }
  };
  toggleHiddenBtn?.addEventListener('click', () => void toggleShowHidden());
  store.subscribe((s) => {
    syncToggleHiddenButton(Boolean(s.config?.explorer.showHidden));
  });

  document.getElementById('btn-refresh-tree')!.addEventListener('click', () => void fileTree.refresh(''));
  document.getElementById('btn-expand-tree')!.addEventListener('click', () => void fileTree.expandAll());
  document.getElementById('btn-collapse-tree')!.addEventListener('click', () => fileTree.collapseAll());

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      void quickOpenModal.open('files');
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      void quickOpenModal.open('commands');
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      void quickOpenModal.open('outline');
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      void quickOpenModal.open('gotoLine');
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      void quickOpenModal.open('search');
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'v') {
      const active = store.getActiveTab();
      if (active && active.languageId === 'markdown' && !active.isBinary) {
        e.preventDefault();
        toggleMarkdownPreview('preview');
      }
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'm') {
      const active = store.getActiveTab();
      if (active && active.languageId === 'markdown' && !active.isBinary) {
        e.preventDefault();
        toggleMarkdownPreview('split');
      }
    } else if (mod && e.key === '\\') {
      e.preventDefault();
      toggleSplit();
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 's') {
      if (store.getActiveTab()?.kind === 'settings') {
        e.preventDefault();
        void settingsModal?.save();
      }
    } else if (mod && e.key === ',') {
      e.preventDefault();
      void settingsModal?.open();
    } else if (mod && (e.key === "'" || e.code === 'Backquote')) {
      e.preventDefault();
      store.set({ terminalVisible: !store.get().terminalVisible });
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      store.set({ sidebarVisible: !store.get().sidebarVisible });
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      store.set({ sidebarVisible: true, sidebarTab: 'explorer' });
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      const cfg = store.get().config;
      if (cfg) {
        const next = !cfg.editor.wordWrap;
        const updated: EddyConfig = {
          ...cfg,
          editor: {
            ...cfg.editor,
            wordWrap: next,
          },
        };
        store.set({ config: updated });
        notify(next ? 'Word Wrap: ON (Alt+E)' : 'Word Wrap: OFF (Alt+E)');
        void api.saveConfig('global', updated as unknown as Record<string, unknown>).catch(() => {
          // keep local visual toggle even if config save fails
        });
      }
    } else if (e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      store.set({ zenMode: !store.get().zenMode });
    } else if (e.altKey && e.key.toLowerCase() === 'w') {
      const active = store.get().activeTabPath;
      if (active) {
        e.preventDefault();
        closeTab(active);
      }
    }
  });

  // WebSocket live connection + FS change updates
  api.onWsStatus((connected) => {
    wsDotEl.classList.toggle('connected', connected);
    wsLabelEl.textContent = connected ? 'Connected' : 'Reconnecting...';
    store.set({ wsConnected: connected });
  });

  api.onWsMessage((msg) => {
    if (msg.type.startsWith('lsp:')) {
      lspClient.handleWsMessage(msg);
      if (msg.type === 'lsp:status') {
        if (msg.status === 'ready') notify(`LSP ready: ${msg.languageId}`);
        else if (msg.status === 'error') notify(`LSP error (${msg.languageId}): ${msg.message || 'failed'}`);
      }
      return;
    }

    if (msg.type.startsWith('debug:')) {
      debugFeature?.handleWsMessage(msg as import('../shared/types.js').DebugWsServerMessage);
      return;
    }

    if (msg.type.startsWith('ai:')) {
      aiFeature?.handleWsMessage(msg as import('../shared/types.js').AiWsServerMessage);
      return;
    }

    if (msg.type.startsWith('plugin:')) {
      pluginsFeature?.handleWsMessage(msg as import('../shared/types.js').PluginWsServerMessage);
      return;
    }

    if (msg.type.startsWith('terminal:')) {
      terminalPanel.handleWsMessage(msg);
      if (msg.type === 'terminal:list') {
        store.set({ terminals: msg.sessions });
      }
      return;
    }

    if (msg.type === 'instance:openFile') {
      void openFile(msg.path, false);
      try {
        window.focus();
      } catch {
        // ignore
      }
      return;
    }

    if (msg.type === 'fs:change') {
      gitFeature?.scheduleRefresh(450);
      pluginsFeature?.onFsChange(msg.event, msg.path);
      if (msg.event === 'add' || msg.event === 'addDir' || msg.event === 'unlink' || msg.event === 'unlinkDir') {
        fileTree.scheduleRefreshForPath(msg.path);
      } else if (msg.event === 'change') {
        const openTab = store.get().tabs.find((t) => t.path === msg.path);
        if (openTab && !openTab.dirty) {
          void api.readFile(msg.path).then((fresh) => {
            if (fresh.content !== openTab.content) {
              store.update((prev) => ({
                ...prev,
                tabs: prev.tabs.map((t) =>
                  t.path === msg.path
                    ? { ...t, content: fresh.content, savedContent: fresh.content, mtimeMs: fresh.mtimeMs }
                    : t,
                ),
              }));
              editorPane.updateExternalContent(msg.path, fresh.content);
              secondaryPane.updateExternalContent(msg.path, fresh.content);
            }
          });
        }
      }
    }
  });

  const getSessionStorageKey = (b: { rootPath: string; activeSolution?: { slnPath: string } | null }) =>
    b.activeSolution?.slnPath ? `${b.rootPath}::${b.activeSolution.slnPath}` : b.rootPath;

  // Persist workspace session automatically
  let sessionReady = false;
  store.subscribe((s) => {
    if (!sessionReady || !s.bootstrap || !s.bootstrap.hasWorkspace) return;
    const fileTabs = s.tabs.filter((t) => t.kind !== 'jira' && t.kind !== 'plugin' && t.kind !== 'settings' && t.kind !== 'git-diff');
    const activeIsFile = fileTabs.some((t) => t.path === s.activeTabPath);
    saveWorkspaceSession(getSessionStorageKey(s.bootstrap), {
      openTabs: fileTabs.map((t) => ({ path: t.path, isPreview: t.isPreview })),
      activeTabPath: activeIsFile ? s.activeTabPath : fileTabs[0]?.path ?? null,
      secondaryTabPath: s.secondaryTabPath,
      splitOpen: s.splitOpen,
      sidebarVisible: s.sidebarVisible,
      terminalVisible: s.terminalVisible,
    });
  });

  // Load workspace bootstrap
  try {
    const boot = await api.bootstrap();
    const adminBadgeEl = document.getElementById('admin-badge');
    if (adminBadgeEl && boot.isElevated) {
      const isWin = boot.platform === 'win32';
      adminBadgeEl.textContent = isWin ? 'Admin' : 'Root';
      adminBadgeEl.title = isWin
        ? 'Eddy is running with Administrator privileges'
        : 'Eddy is running with root (elevated) privileges';
      adminBadgeEl.classList.remove('hidden');
    }
    if (boot.wslDistro && adminBadgeEl?.parentElement) {
      let wslBadge = document.getElementById('wsl-badge');
      if (!wslBadge) {
        wslBadge = document.createElement('span');
        wslBadge.id = 'wsl-badge';
        wslBadge.style.cssText =
          'font-size:11px;font-weight:700;padding:2px 8px;border-radius:4px;background:rgba(56,189,248,0.16);color:#38bdf8;border:1px solid rgba(56,189,248,0.35);margin-left:4px';
        adminBadgeEl.insertAdjacentElement('afterend', wslBadge);
      }
      wslBadge.textContent = `WSL: ${boot.wslDistro}`;
      wslBadge.title = `Eddy server running natively inside WSL (${boot.wslDistro})`;
    }
    const statusRemoteEl = document.getElementById('status-remote');
    if (statusRemoteEl) {
      const remoteText = boot.wslDistro
        ? `WSL: ${boot.wslDistro}`
        : boot.remoteLabel || '';
      if (remoteText) {
        statusRemoteEl.textContent = `>< ${remoteText}`;
        statusRemoteEl.title = `Connected to ${remoteText}`;
        statusRemoteEl.classList.remove('hidden');
      } else {
        statusRemoteEl.classList.add('hidden');
      }
    }
    const welcomeRootEl = document.getElementById('welcome-root')!;
    const updateUi = new UpdateUiController({
      getToken: () => new URLSearchParams(window.location.search).get('token') || '',
      getLanguage: () => (store.get().config?.editor?.language === 'pt-BR' ? 'pt-BR' : 'en'),
      onNotify: (msg) => notify(msg),
    });
    updateUi.start();

    if (!boot.hasWorkspace) {
      store.set({
        bootstrap: boot,
        config: boot.config,
        shells: [],
        terminals: [],
        lspServers: [],
        pythonEnvs: [],
        activePythonEnv: null,
        readOnly: boot.config.editor.readOnlyByDefault,
        sidebarVisible: false,
        terminalVisible: false,
      });

      const syncWelcomeVisibility = () => {
        const s = store.get();
        if (s.bootstrap && !s.bootstrap.hasWorkspace) {
          const showWelcome = s.tabs.length === 0;
          shellEl.classList.toggle('welcome-mode', showWelcome);
          welcomeRootEl.classList.toggle('hidden', !showWelcome);
          if (showWelcome) document.title = 'Welcome — Eddy';
        }
      };
      store.subscribe(syncWelcomeVisibility);
      syncWelcomeVisibility();

      new WelcomeView(welcomeRootEl, boot, {
        onOpenWorkspace: switchToWorkspace,
        onOpenSettings: () => {
          void settingsModal?.open('editor');
        },
        onNotify: notify,
      });

      api.connectWs();
      window.addEventListener('pagehide', () => api.disconnectCleanly());
      return;
    }

    const workspacePillName = document.getElementById('workspace-pill-name');
    if (workspacePillName) workspacePillName.textContent = boot.workspaceName;
    else workspacePill.textContent = boot.workspaceName;
    workspacePill.title = boot.activeSolution
      ? `Solution: ${boot.activeSolution.slnPath} (${boot.activeSolution.projects.length} project(s))\nClick to switch project or folder`
      : `${boot.rootPath} (Click to switch workspace, open folder, or clone repo)`;

    const explorerHdrTitle = document.getElementById('explorer-header-title');
    if (explorerHdrTitle) {
      explorerHdrTitle.textContent = boot.activeSolution ? 'Solution' : 'Explorer';
    }
    fileTree.setSolutionView(boot.activeSolution || null);

    const savedSession = loadWorkspaceSession(getSessionStorageKey(boot));

    store.set({
      bootstrap: boot,
      config: boot.config,
      shells: boot.shells,
      terminals: boot.terminals,
      lspServers: boot.lspServers || [],
      pythonEnvs: boot.pythonEnvs || [],
      activePythonEnv: boot.activePythonEnv || null,
      readOnly: boot.config.editor.readOnlyByDefault,
      sidebarVisible: savedSession?.sidebarVisible ?? (window.innerWidth > 860),
      terminalVisible: savedSession?.terminalVisible ?? false,
    });

    debugFeature?.onBootstrap(boot.rootPath, boot.config, boot.debugAdapters || []);
    gitFeature?.onBootstrap();
    aiFeature?.onBootstrap(boot.rootPath, boot.config, boot.aiProfiles || [], boot.aiStoragePaths);
    void pluginsFeature?.onBootstrap(boot.rootPath);
    api.connectWs();
    window.addEventListener('pagehide', () => api.disconnectCleanly());
    await fileTree.refresh('');

    if (savedSession && savedSession.openTabs.length > 0) {
      for (const item of savedSession.openTabs) {
        await openFile(item.path, !item.isPreview);
      }
      if (savedSession.activeTabPath && store.get().tabs.some((t) => t.path === savedSession.activeTabPath)) {
        store.set({ activeTabPath: savedSession.activeTabPath });
      }
      if (savedSession.splitOpen && savedSession.secondaryTabPath && store.get().tabs.some((t) => t.path === savedSession.secondaryTabPath)) {
        store.set({ splitOpen: true, secondaryTabPath: savedSession.secondaryTabPath });
      }
    }

    if (boot.initialFile) {
      await openFile(boot.initialFile, true);
    }

    sessionReady = true;
  } catch (err) {
    notify(`Failed to initialize Eddy: ${(err as Error).message}`);
  }
}

void bootstrapApp();
