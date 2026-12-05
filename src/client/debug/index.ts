import type { Extension } from '@codemirror/state';
import type {
  DebugWsServerMessage,
  DetectedDebugAdapter,
  EddyConfig,
} from '../../shared/types.js';
import type { PaletteCommand } from '../components/QuickOpenModal.js';
import './debug.css';
import { debugClient } from './debugClient.js';
import { DebugConsole } from './DebugConsole.js';
import { createDebugEditorExtension } from './debugExtension.js';
import { renderDebugSettingsTab } from './DebugSettingsTab.js';
import { DebugSidebar } from './DebugSidebar.js';
import { debugStore } from './debugStore.js';
import { DebugToolbar } from './DebugToolbar.js';
import { LaunchProfileModal } from './LaunchProfileModal.js';

export interface DebugHostBridge {
  getActiveFile: () => string | undefined;
  getActiveCursorLine: () => number;
  getConfig: () => EddyConfig | null;
  isSidebarVisible: () => boolean;
  setSidebarVisible: (visible: boolean) => void;
  openFileAtLine: (path: string, line: number, col?: number) => void;
  openSettingsTab: (tab: string) => void;
  notify: (msg: string) => void;
  modalBackdrop: HTMLElement;
}

export interface DebugFeatureHandle {
  onBootstrap: (workspaceRoot: string, config: EddyConfig, adapters: DetectedDebugAdapter[]) => void;
  onConfigChanged: (config: EddyConfig, adapters?: DetectedDebugAdapter[]) => void;
  handleWsMessage: (msg: DebugWsServerMessage) => void;
  getEditorExtension: (filePath: string, config: EddyConfig) => Extension;
  getPaletteCommands: () => PaletteCommand[];
  renderSettingsTab: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  openProfilesModal: () => void;
}

/**
 * Single isolated frontend entry point for Eddy's Debug Plugin.
 * To remove Debug from the client completely, delete src/client/debug/ and the 1 mount call in main.ts.
 */
export function mountDebugFeature(host: DebugHostBridge): DebugFeatureHandle {
  const sidebarEl = document.getElementById('sidebar')!;
  const sidebarHeaderTitle = sidebarEl.querySelector<HTMLElement>('.sidebar-header > span');
  const sidebarActionsEl = sidebarEl.querySelector<HTMLElement>('.sidebar-actions');
  const sidebarFilterEl = sidebarEl.querySelector<HTMLElement>('.sidebar-filter');
  const treeContainerEl = document.getElementById('tree-container')!;
  const topbarRightEl = document.querySelector<HTMLElement>('.topbar-right')!;
  const editorHostEl = document.getElementById('editor-host')!;
  const mainColEl = document.querySelector<HTMLElement>('.main-column')!;

  // Inject isolated "Debug" toggle button into topbar (hidden cleanly when debug.enabled === false)
  const btnDebug = document.createElement('button');
  btnDebug.className = 'icon-btn';
  btnDebug.id = 'btn-debug';
  btnDebug.title = 'Toggle Run & Debug Panel (Ctrl+Shift+D) · F5 to Start';
  btnDebug.textContent = 'Debug';
  const btnSplit = document.getElementById('btn-split');
  if (btnSplit) {
    topbarRightEl.insertBefore(btnDebug, btnSplit);
  } else {
    topbarRightEl.prepend(btnDebug);
  }

  // Inject isolated sidebar view container alongside Explorer tree
  const dbgSidebarMount = document.createElement('div');
  dbgSidebarMount.id = 'dbg-sidebar-mount';
  sidebarEl.appendChild(dbgSidebarMount);

  const profileModal = new LaunchProfileModal(host.modalBackdrop, host.notify);

  debugClient.bindCallbacks({
    onPauseOpenFile: (filePath, line, col) => host.openFileAtLine(filePath, line, col),
    onNotify: host.notify,
  });

  new DebugSidebar(dbgSidebarMount, {
    getActiveFile: host.getActiveFile,
    onOpenFile: (p, line, col) => host.openFileAtLine(p, line, col),
    onOpenProfilesModal: () => void profileModal.open(),
    onOpenDebugSettings: () => host.openSettingsTab('debug'),
  });

  new DebugToolbar(editorHostEl, host.getActiveFile);
  new DebugConsole(mainColEl);

  const syncSidebarChrome = () => {
    const st = debugStore.get();
    btnDebug.classList.toggle('hidden', !st.enabled);
    btnDebug.classList.toggle('active', st.enabled && st.sidebarActive);

    const showingDebug = st.enabled && st.sidebarActive;
    if (sidebarHeaderTitle) sidebarHeaderTitle.textContent = showingDebug ? 'Run & Debug' : 'Explorer';
    sidebarActionsEl?.classList.toggle('hidden', showingDebug);
    sidebarFilterEl?.classList.toggle('hidden', showingDebug);
    treeContainerEl.classList.toggle('hidden', showingDebug);
  };

  debugStore.subscribe(syncSidebarChrome);

  const toggleDebugSidebar = () => {
    if (!debugStore.get().enabled) return;
    const st = debugStore.get();
    if (!host.isSidebarVisible()) {
      host.setSidebarVisible(true);
      debugStore.set({ sidebarActive: true });
    } else {
      debugStore.set({ sidebarActive: !st.sidebarActive });
    }
  };

  btnDebug.addEventListener('click', toggleDebugSidebar);

  const startOrContinue = () => {
    const st = debugStore.get();
    if (!st.enabled) return;
    if (st.snapshot.state === 'paused') {
      debugClient.continue();
    } else if (st.snapshot.state === 'idle' || st.snapshot.state === 'stopped' || st.snapshot.state === 'error') {
      if (host.getConfig()?.debug?.openConsoleOnStart !== false) {
        debugStore.set({ consoleOpen: true });
      }
      debugStore.set({ sidebarActive: true });
      host.setSidebarVisible(true);
      debugClient.start(host.getActiveFile());
    }
  };

  const toggleBreakpointAtCursor = () => {
    if (!debugStore.get().enabled) return;
    const file = host.getActiveFile();
    if (!file) return;
    const line = host.getActiveCursorLine();
    const updated = debugStore.toggleBreakpoint(file, line);
    debugClient.syncBreakpointsForFile(file, updated);
  };

  // Visual Studio / VS Code standard Debug keyboard shortcuts (completely inert when disabled)
  window.addEventListener('keydown', (e) => {
    const st = debugStore.get();
    if (!st.enabled) return;

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      toggleDebugSidebar();
      return;
    }

    if (e.key === 'F5' && !mod && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      startOrContinue();
    } else if (e.key === 'F5' && e.shiftKey && !mod) {
      if (st.snapshot.state !== 'idle') {
        e.preventDefault();
        debugClient.stop();
      }
    } else if (e.key === 'F5' && mod && e.shiftKey) {
      if (st.snapshot.state !== 'idle') {
        e.preventDefault();
        debugClient.restart(host.getActiveFile());
      }
    } else if (e.key === 'F9' && !mod && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      toggleBreakpointAtCursor();
    } else if (e.key === 'F10' && !mod && !e.shiftKey && !e.altKey) {
      if (st.snapshot.state === 'paused') {
        e.preventDefault();
        debugClient.next();
      }
    } else if (e.key === 'F11' && !mod && !e.shiftKey && !e.altKey) {
      if (st.snapshot.state === 'paused') {
        e.preventDefault();
        debugClient.stepIn();
      }
    } else if (e.key === 'F11' && e.shiftKey && !mod) {
      if (st.snapshot.state === 'paused') {
        e.preventDefault();
        debugClient.stepOut();
      }
    }
  });

  syncSidebarChrome();

  return {
    onBootstrap: (workspaceRoot, config, adapters) => {
      const enabled = config.debug?.enabled !== false;
      debugStore.initWorkspace(workspaceRoot);
      debugStore.set({
        enabled,
        adapters,
        breakOnUncaught: config.debug?.breakOnUncaughtExceptions !== false,
        breakOnAll: Boolean(config.debug?.breakOnAllExceptions),
      });
      if (enabled) {
        void debugClient.loadProfiles().catch(() => {});
      }
    },

    onConfigChanged: (config, adapters) => {
      const enabled = config.debug?.enabled !== false;
      debugStore.set({
        enabled,
        ...(adapters ? { adapters } : {}),
        ...(enabled ? {} : { sidebarActive: false, consoleOpen: false }),
        breakOnUncaught: config.debug?.breakOnUncaughtExceptions !== false,
        breakOnAll: Boolean(config.debug?.breakOnAllExceptions),
      });
      if (enabled && !adapters) {
        void debugClient.refreshAdapters().catch(() => {});
      }
    },

    handleWsMessage: (msg) => {
      if (!debugStore.get().enabled) return;
      if (msg.type === 'debug:state' && msg.snapshot.state === 'starting') {
        if (host.getConfig()?.debug?.openConsoleOnStart !== false) {
          debugStore.set({ consoleOpen: true });
        }
      }
      debugClient.handleWsMessage(msg);
    },

    getEditorExtension: (filePath, config) => createDebugEditorExtension(filePath, config),

    getPaletteCommands: (): PaletteCommand[] => {
      if (!debugStore.get().enabled) return [];
      return [
        { id: 'dbg-start', label: 'Debug: Start / Continue', shortcut: 'F5', run: startOrContinue },
        { id: 'dbg-stop', label: 'Debug: Stop Session', shortcut: 'Shift+F5', run: () => debugClient.stop() },
        { id: 'dbg-restart', label: 'Debug: Restart Session', shortcut: 'Ctrl+Shift+F5', run: () => debugClient.restart(host.getActiveFile()) },
        { id: 'dbg-sidebar', label: 'Debug: Toggle Run & Debug Sidebar', shortcut: 'Ctrl+Shift+D', run: toggleDebugSidebar },
        { id: 'dbg-bp', label: 'Debug: Toggle Breakpoint at Current Line', shortcut: 'F9', run: toggleBreakpointAtCursor },
        { id: 'dbg-console', label: 'Debug: Toggle Debug Console & REPL', run: () => debugStore.set({ consoleOpen: !debugStore.get().consoleOpen }) },
        { id: 'dbg-profiles', label: 'Debug: Configure Launch Profiles (.eddy/launch.json)', run: () => void profileModal.open() },
        { id: 'dbg-settings', label: 'Debug: Open Debug Settings & Adapters', run: () => host.openSettingsTab('debug') },
      ];
    },

    renderSettingsTab: renderDebugSettingsTab,

    openProfilesModal: () => void profileModal.open(),
  };
}
