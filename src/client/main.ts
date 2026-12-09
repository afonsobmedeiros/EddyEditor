import './styles.css';
import type { EddyConfig } from '../shared/types.js';
import { mountAiFeature, type AiFeatureHandle } from './ai/index.js';
import { api } from './api.js';
import { EditorPane } from './components/EditorPane.js';
import { FileTree } from './components/FileTree.js';
import { MarkdownPreview } from './components/MarkdownPreview.js';
import { PythonEnvModal } from './components/PythonEnvModal.js';
import { QuickOpenModal, type PaletteCommand } from './components/QuickOpenModal.js';
import { SettingsModal, type SettingsTab } from './components/SettingsModal.js';
import { TabBar } from './components/TabBar.js';
import { TerminalPanel } from './components/TerminalPanel.js';
import { mountDebugFeature, type DebugFeatureHandle } from './debug/index.js';
import { createAutocompleteExtension } from './editor/autocomplete.js';
import { detectLanguage } from './editor/languages.js';
import { lspClient } from './editor/lspClient.js';
import { mountGitFeature, type GitFeatureHandle } from './git/index.js';
import { mountJiraFeature, type JiraFeatureHandle } from './jira/index.js';
import { iconSvg } from './icons.js';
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
          <button type="button" class="workspace-pill" id="workspace-pill" title="Open workspace folder in file manager">
            ${iconSvg('folder', 13)}
            <span class="workspace-pill-name" id="workspace-pill-name">...</span>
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
        <aside class="sidebar" id="sidebar">
          <div class="sidebar-tabs" id="sidebar-tabs" role="tablist">
            <button type="button" role="tab" class="sidebar-tab-btn active" id="btn-tab-explorer" data-sidebar-tab="explorer" aria-selected="true" title="Explorer (Ctrl+Shift+E)">
              ${iconSvg('folder', 13)}<span>Explorer</span>
            </button>
            <button type="button" role="tab" class="sidebar-tab-btn" id="btn-tab-debug" data-sidebar-tab="debug" aria-selected="false" title="Debug (Ctrl+Shift+D)">
              ${iconSvg('bug', 13)}<span>Debug</span>
              <span class="dbg-switch-dot hidden" id="dbg-switch-dot"></span>
            </button>
            <button type="button" role="tab" class="sidebar-tab-btn" id="btn-tab-git" data-sidebar-tab="git" aria-selected="false" title="Git Source Control (Ctrl+Shift+G)">
              ${iconSvg('gitBranch', 13)}<span>Git</span>
              <span class="git-tab-badge hidden" id="git-tab-badge"></span>
            </button>
            <button type="button" role="tab" class="sidebar-tab-btn" id="btn-tab-jira" data-sidebar-tab="jira" aria-selected="false" title="Jira Tasks (Ctrl+Shift+J)">
              ${iconSvg('jira', 13)}<span>Jira</span>
              <span class="jira-tab-badge hidden" id="jira-tab-badge"></span>
            </button>
          </div>
          <div class="sidebar-header">
            <span>Explorer</span>
            <div class="sidebar-actions">
              <button id="btn-new-file" title="New File">${iconSvg('plus', 14)}</button>
              <button id="btn-new-dir" title="New Folder">${iconSvg('folderPlus', 14)}</button>
              <button id="btn-refresh-tree" title="Refresh Explorer">${iconSvg('refresh', 13)}</button>
              <button id="btn-collapse-tree" title="Collapse All">${iconSvg('collapseAll', 14)}</button>
            </div>
          </div>
          <div class="sidebar-filter">
            <input type="text" id="tree-filter" placeholder="Filter open folders..." />
            <span class="sidebar-filter-icon">${iconSvg('search', 13)}</span>
          </div>
          <div class="tree-container" id="tree-container"></div>
          <div id="dbg-sidebar-mount"></div>
          <div id="git-sidebar-mount"></div>
          <div id="jira-sidebar-mount"></div>
        </aside>

        <div class="sidebar-resizer" id="sidebar-resizer"></div>

        <main class="main-column">
          <div class="tabbar" id="tabbar"></div>

          <div class="breadcrumbs hidden" id="breadcrumbs">
            <div class="breadcrumb-path" id="breadcrumb-path"></div>
            <div class="breadcrumb-actions">
              <div class="md-mode-group hidden" id="md-mode-group" role="group" aria-label="Markdown view mode">
                <button type="button" class="md-mode-btn" data-md-mode="code" title="Edit Markdown source">Code</button>
                <button type="button" class="md-mode-btn" data-md-mode="split" title="Side-by-Side GitHub Preview (Ctrl+Shift+M)">Split</button>
                <button type="button" class="md-mode-btn" data-md-mode="preview" title="Full GitHub Preview (Ctrl+Shift+V)">Preview</button>
              </div>
              <span class="pill-tag readonly hidden" id="badge-readonly">READ ONLY</span>
              <span class="pill-tag" id="badge-lang">Plain Text</span>
            </div>
          </div>

          <div class="editor-host" id="editor-host">
            <div class="editor-pane-slot focused" id="pane-primary">
              <div class="editor-pane-body">
                <div class="editor-mount" id="editor-mount"></div>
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
                    <span class="kbd">Ctrl+Shift+J</span><span>Toggle Jira tasks</span>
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
    const maxW = Math.max(170, Math.min(520, Math.floor(window.innerWidth * 0.45)));
    const width = Math.max(170, Math.min(maxW, e.clientX));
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

  const markdownPreview = new MarkdownPreview(document.getElementById('md-preview-mount')!, {
    onOpenFile: (relPath) => void openFile(relPath, true),
    onNotify: notify,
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
    if (!tab || tab.isBinary || tab.kind === 'jira') return;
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
  let jiraFeature: JiraFeatureHandle | null = null;

  const getAuxEditorExtensions = (filePath: string, cfg: EddyConfig) => [
    ...(debugFeature ? [debugFeature.getEditorExtension(filePath, cfg)] : []),
    ...(gitFeature ? [gitFeature.getEditorExtension(filePath)] : []),
  ];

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

  const openJiraTab = (issueKey: string, summary?: string) => {
    const key = issueKey.trim().toUpperCase();
    if (!key) return;
    const virtualPath = `jira:${key}`;
    const label = summary ? `${key}: ${summary}` : key;
    const existing = store.get().tabs.find((t) => t.path === virtualPath);
    if (existing) {
      store.update((prev) => ({
        ...prev,
        activeTabPath: virtualPath,
        focusedPane: 'primary',
        tabs: summary && existing.name !== label
          ? prev.tabs.map((t) => (t.path === virtualPath ? { ...t, name: label } : t))
          : prev.tabs,
      }));
      return;
    }

    const jiraTab: OpenTab = {
      path: virtualPath,
      name: label,
      kind: 'jira',
      jiraKey: key,
      languageId: 'jira',
      languageLabel: 'Jira Issue',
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
      tabs: [...prev.tabs, jiraTab],
      activeTabPath: virtualPath,
      focusedPane: 'primary',
    }));
  };

  const updateJiraTabTitle = (issueKey: string, summary: string) => {
    const key = issueKey.trim().toUpperCase();
    const virtualPath = `jira:${key}`;
    const label = `${key}: ${summary}`;
    const existing = store.get().tabs.find((t) => t.path === virtualPath);
    if (!existing || existing.name === label) return;
    store.update((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => (t.path === virtualPath ? { ...t, name: label } : t)),
    }));
  };

  const closeTab = (relPath: string) => {
    const tab = store.get().tabs.find((t) => t.path === relPath);
    if (tab?.dirty && !window.confirm(`Discard unsaved changes in "${tab.name}"?`)) {
      return;
    }
    editorPane.dropCachedTab(relPath);
    secondaryPane.dropCachedTab(relPath);
    if (tab && !tab.isBinary && tab.kind !== 'jira') {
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
    onOpenJiraInBrowser: (key) => jiraFeature?.openInBrowser(key),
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
      document.documentElement.setAttribute('data-theme', config.editor.theme);
      statusIndentEl.textContent = config.editor.insertSpaces
        ? `Spaces: ${config.editor.tabSize}`
        : `Tab: ${config.editor.tabSize}`;
    }

    sidebarEl.classList.toggle('hidden', !state.sidebarVisible);
    sidebarResizerEl.classList.toggle('hidden', !state.sidebarVisible);

    // Sync unified Explorer | Debug | Git sidebar tabs
    const showingExplorer = state.sidebarTab === 'explorer';
    sidebarEl.querySelector<HTMLElement>('.sidebar-header')?.classList.toggle('hidden', !showingExplorer);
    sidebarEl.querySelector<HTMLElement>('.sidebar-filter')?.classList.toggle('hidden', !showingExplorer);
    document.getElementById('tree-container')?.classList.toggle('hidden', !showingExplorer);
    sidebarEl.querySelectorAll<HTMLButtonElement>('.sidebar-tab-btn').forEach((btn) => {
      const isAct = btn.dataset.sidebarTab === state.sidebarTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
    debugFeature?.onSidebarTabChanged(state.sidebarTab);
    gitFeature?.onSidebarTabChanged(state.sidebarTab);
    jiraFeature?.onSidebarTabChanged(state.sidebarTab);
    shellEl.classList.toggle('zen', state.zenMode);
    btnReadOnly.classList.toggle('active', state.readOnly);
    btnZen.classList.toggle('active', state.zenMode);
    btnTerminal.classList.toggle('active', state.terminalVisible);
    btnSplit.classList.toggle('active', state.splitOpen);

    const active = store.getActiveTab();
    const isJiraActive = Boolean(active && active.kind === 'jira');
    const isMdActive = Boolean(active && !isJiraActive && active.languageId === 'markdown' && !active.isBinary);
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
    } else {
      breadcrumbsEl.classList.add('hidden');
      statusFileEl.textContent = state.bootstrap?.rootPath || 'No file open';
      statusLangEl.textContent = 'Plain Text';
      statusCursorEl.textContent = 'Ln 1, Col 1';
      document.title = `${state.bootstrap?.workspaceName || 'Eddy'} — eddy`;
    }

    if (config) {
      const primaryTab = store.getTabByPath(state.activeTabPath);
      const isPrimaryJira = Boolean(primaryTab && primaryTab.kind === 'jira');
      const secondaryTab = state.splitOpen ? store.getTabByPath(state.secondaryTabPath) : null;
      const configOrRoChanged = config !== lastConfig || state.readOnly !== lastReadOnly;

      if (isPrimaryJira && primaryTab?.jiraKey) {
        jiraFeature?.showIssueTab(primaryTab.jiraKey);
        lastPrimaryPath = state.activeTabPath;
      } else {
        jiraFeature?.showIssueTab(null);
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
    openSettingsTab: (tab) => void settingsModal.open(tab as SettingsTab),
    notify,
    modalBackdrop,
  });

  const reloadCleanOpenTabs = async () => {
    for (const openTab of store.get().tabs) {
      if (openTab.dirty || openTab.isBinary || openTab.kind === 'jira') continue;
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
    onStatusChanged: (_status, statusByPath, dirtyDirs) => {
      fileTree.setGitStatus(statusByPath, dirtyDirs);
      tabBar.setGitStatus(statusByPath);
    },
    notify,
    modalBackdrop,
  });

  jiraFeature = mountJiraFeature({
    isSidebarVisible: () => store.get().sidebarVisible,
    setSidebarVisible: (visible) => store.set({ sidebarVisible: visible }),
    getSidebarTab: () => store.get().sidebarTab,
    setSidebarTab: (tab) => store.set({ sidebarTab: tab }),
    openJiraTab: (issueKey, summary) => openJiraTab(issueKey, summary),
    updateJiraTabTitle: (issueKey, summary) => updateJiraTabTitle(issueKey, summary),
    openFile: (relPath) => void openFile(relPath, true),
    openSettingsTab: (tab) => void settingsModal.open(tab as SettingsTab),
    getConfig: () => store.get().config,
    getAiProfiles: () => aiFeature?.getProfiles() || [],
    runAiWorkflow: async (opts) => (aiFeature ? aiFeature.runWorkflowPrompt(opts) : false),
    runInTerminal: (command, title) => {
      store.set({ terminalVisible: true });
      terminalPanel.runCommandInNewTerminal(command, title);
    },
    onGitBranchChanged: () => {
      gitFeature?.refreshNow();
      void fileTree.refresh('');
      void reloadCleanOpenTabs();
    },
    notify,
    modalBackdrop,
  });

  sidebarEl.querySelectorAll<HTMLButtonElement>('.sidebar-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.sidebarTab as SidebarTab | undefined;
      if (!tab) return;
      store.set({ sidebarVisible: true, sidebarTab: tab });
    });
  });

  aiFeature = mountAiFeature({
    getActiveFileInfo: () => {
      const tab = store.getActiveTab();
      if (!tab || tab.kind === 'jira') return null;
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
    openSettingsTab: (tab) => void settingsModal.open(tab as SettingsTab),
    runInTerminal: (command, title) => {
      settingsModal.close();
      store.set({ terminalVisible: true });
      terminalPanel.runCommandInNewTerminal(command, title);
    },
    notify,
  });

  const settingsModal = new SettingsModal(
    modalBackdrop,
    (msg) => {
      notify(msg);
      void fileTree.refresh('');
      // Notify newly enabled LSP servers about already open tabs
      const cfg = store.get().config;
      for (const tab of store.get().tabs) {
        if (!tab.isBinary) {
          lspClient.notifyOpen(tab.path, tab.languageId, tab.content, cfg);
        }
      }
    },
    {
      renderDebugTab: debugFeature.renderSettingsTab,
      renderAiTab: aiFeature.renderSettingsTab,
      renderJiraTab: jiraFeature.renderSettingsTab,
      onConfigSaved: (cfg, adapters, aiProfiles) => {
        debugFeature?.onConfigChanged(cfg, adapters);
        aiFeature?.onConfigChanged(cfg, aiProfiles);
        jiraFeature?.onConfigChanged(cfg);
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
  const getCommands = (): PaletteCommand[] => [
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
    { id: 'readonly', label: 'Editor: Toggle Read-Only Mode', run: () => store.set({ readOnly: !store.get().readOnly }) },
    { id: 'settings', label: 'Preferences: Open Eddy Settings', shortcut: 'Ctrl+,', run: () => void settingsModal.open() },
    { id: 'lsp-servers', label: 'LSP: Configure Language Servers', run: () => void settingsModal.open('lsp') },
    { id: 'python-env', label: 'Python: Select Interpreter / Virtual Environment', run: () => void pythonEnvModal.open() },
    { id: 'lsp-restart', label: 'LSP: Restart Active Language Server', run: () => { const a = store.getActiveTab(); if (a) { lspClient.restartServer(a.languageId); notify(`Restarting LSP for ${a.languageLabel}...`); } } },
    ...(debugFeature ? debugFeature.getPaletteCommands() : []),
    ...(gitFeature ? gitFeature.getPaletteCommands() : []),
    ...(jiraFeature ? jiraFeature.getPaletteCommands() : []),
    ...(aiFeature ? aiFeature.getPaletteCommands() : []),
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
  workspacePill.addEventListener('click', () => {
    void revealInFolder('');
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
  document.getElementById('btn-refresh-tree')!.addEventListener('click', () => void fileTree.refresh(''));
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
    } else if (mod && e.key === ',') {
      e.preventDefault();
      void settingsModal.open();
    } else if (mod && (e.key === "'" || e.code === 'Backquote')) {
      e.preventDefault();
      store.set({ terminalVisible: !store.get().terminalVisible });
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      store.set({ sidebarVisible: !store.get().sidebarVisible });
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

    if (msg.type.startsWith('terminal:')) {
      terminalPanel.handleWsMessage(msg);
      if (msg.type === 'terminal:list') {
        store.set({ terminals: msg.sessions });
      }
      return;
    }

    if (msg.type === 'fs:change') {
      gitFeature?.scheduleRefresh(300);
      if (msg.path.startsWith('.insights/') || msg.path === '.insights') {
        jiraFeature?.onInsightsFsChanged();
      }
      if (msg.event === 'add' || msg.event === 'addDir' || msg.event === 'unlink' || msg.event === 'unlinkDir') {
        void fileTree.refresh('');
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

  // Persist workspace session automatically
  let sessionReady = false;
  store.subscribe((s) => {
    if (!sessionReady || !s.bootstrap) return;
    const fileTabs = s.tabs.filter((t) => t.kind !== 'jira');
    const activeIsFile = fileTabs.some((t) => t.path === s.activeTabPath);
    saveWorkspaceSession(s.bootstrap.rootPath, {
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
    const workspacePillName = document.getElementById('workspace-pill-name');
    if (workspacePillName) workspacePillName.textContent = boot.workspaceName;
    else workspacePill.textContent = boot.workspaceName;
    workspacePill.title = `${boot.rootPath} (Click to open in file manager)`;

    const savedSession = loadWorkspaceSession(boot.rootPath);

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
    jiraFeature?.onBootstrap(boot.config);
    aiFeature?.onBootstrap(boot.rootPath, boot.config, boot.aiProfiles || [], boot.aiStoragePaths);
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
