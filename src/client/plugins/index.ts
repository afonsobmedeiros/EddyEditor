import './plugins.css';
import type { AiProfileStatus, EddyConfig, PluginWsServerMessage } from '../../shared/types.js';
import type { AiWorkflowLaunchOptions } from '../ai/index.js';
import type { PaletteCommand } from '../components/QuickOpenModal.js';
import type { SettingsTab } from '../components/SettingsModal.js';
import { store } from '../state.js';
import { pluginClient } from './pluginClient.js';
import {
  PluginHost,
  type PluginHostBridge,
  type PluginSettingsSectionRegistration,
  type PluginViewTabHandle,
} from './pluginHost.js';
import { renderPluginsSettingsTab } from './PluginsSettingsTab.js';

export interface PluginsFeatureOptions {
  notify: (msg: string) => void;
  openFile: (relPath: string) => Promise<void>;
  getSelection: () => string;
  insertText: (text: string) => void;
  runTerminalCommand: (command: string, title?: string, cwd?: string) => void;
  openSettingsTab: (tab: SettingsTab) => void;
  modalBackdrop: HTMLElement;
  getAiProfiles: () => AiProfileStatus[];
  runAiWorkflow: (opts: AiWorkflowLaunchOptions) => Promise<boolean>;
  onGitRefresh: () => void;
  onWorkspaceMutated: () => void;
  onPluginTabOpened: () => void;
  onPluginsChanged?: () => void;
}

export interface PluginsFeatureHandle {
  onBootstrap: (workspaceRoot: string) => Promise<void>;
  onConfigChanged: () => void;
  onSidebarTabChanged: (tab: string) => void;
  onFsChange: (event: string, relPath: string) => void;
  handleWsMessage: (msg: PluginWsServerMessage) => void;
  getPaletteCommands: () => PaletteCommand[];
  getSettingsSections: () => Array<PluginSettingsSectionRegistration & { pluginId: string; fullTabId: string }>;
  renderSettingsTab: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  renderActiveViewTab: (tabPath: string | null) => void;
  onTabClosed: (tabPath: string) => void;
}

/**
 * Single isolated frontend entry point for Eddy's Full-Stack Plugin System.
 */
export function mountPluginsFeature(opts: PluginsFeatureOptions): PluginsFeatureHandle {
  const panePrimaryBody = document.querySelector('#pane-primary .editor-pane-body') as HTMLElement | null;
  const viewHosts = new Map<string, { pluginId: string; el: HTMLElement }>();

  const makeTabPath = (pluginId: string, viewId: string) => `plugin://${pluginId}/${viewId}`;

  const bridge: PluginHostBridge = {
    notify: opts.notify,
    openFile: opts.openFile,
    getSelection: opts.getSelection,
    insertText: opts.insertText,
    runTerminalCommand: opts.runTerminalCommand,
    openSettingsSection: (sectionId) => opts.openSettingsTab((sectionId || 'plugins') as SettingsTab),
    modalBackdrop: opts.modalBackdrop,
    getAiProfiles: opts.getAiProfiles,
    runAiWorkflow: opts.runAiWorkflow,
    onGitRefresh: opts.onGitRefresh,
    onWorkspaceMutated: opts.onWorkspaceMutated,

    openPluginViewTab: (pluginId, viewId, title, icon, render): PluginViewTabHandle => {
      const tabPath = makeTabPath(pluginId, viewId);

      const existing = store.get().tabs.find((t) => t.path === tabPath);
      if (!existing) {
        store.update((prev) => ({
          ...prev,
          tabs: [
            ...prev.tabs,
            {
              path: tabPath,
              name: title,
              kind: 'plugin',
              pluginId,
              pluginViewId: viewId,
              pluginIcon: icon,
              languageId: 'plugin',
              languageLabel: 'Plugin',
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
          tabs: prev.tabs.map((t) => (t.path === tabPath && title ? { ...t, name: title } : t)),
        }));
      }

      if (panePrimaryBody) {
        let entry = viewHosts.get(tabPath);
        if (!entry) {
          const el = document.createElement('div');
          el.className = 'plugin-view-host hidden';
          el.dataset.pluginView = tabPath;
          panePrimaryBody.appendChild(el);
          entry = { pluginId, el };
          viewHosts.set(tabPath, entry);
        }
        entry.el.innerHTML = '';
        try {
          render(entry.el);
        } catch (err) {
          entry.el.textContent = `Plugin view render error: ${(err as Error).message}`;
        }
        renderActiveViewTab(store.get().activeTabPath);
      }

      opts.onPluginTabOpened();

      return {
        tabPath,
        setTitle: (nextTitle: string) => {
          store.update((prev) => ({
            ...prev,
            tabs: prev.tabs.map((t) => (t.path === tabPath ? { ...t, name: nextTitle } : t)),
          }));
        },
        close: () => {
          const entry = viewHosts.get(tabPath);
          if (entry) {
            entry.el.remove();
            viewHosts.delete(tabPath);
          }
          store.update((prev) => {
            const nextTabs = prev.tabs.filter((t) => t.path !== tabPath);
            return {
              ...prev,
              tabs: nextTabs,
              activeTabPath: prev.activeTabPath === tabPath ? nextTabs[nextTabs.length - 1]?.path ?? null : prev.activeTabPath,
            };
          });
        },
      };
    },

    closePluginViewTabs: (pluginId) => {
      const toRemove: string[] = [];
      for (const [tabPath, entry] of viewHosts.entries()) {
        if (entry.pluginId === pluginId) {
          entry.el.remove();
          toRemove.push(tabPath);
        }
      }
      for (const p of toRemove) viewHosts.delete(p);

      const curTabs = store.get().tabs;
      const filtered = curTabs.filter((t) => !(t.kind === 'plugin' && t.pluginId === pluginId));
      if (filtered.length !== curTabs.length) {
        const activeStillExists = filtered.some((t) => t.path === store.get().activeTabPath);
        store.set({
          tabs: filtered,
          activeTabPath: activeStillExists ? store.get().activeTabPath : filtered[filtered.length - 1]?.path ?? null,
        });
      }
    },
  };

  const host = new PluginHost(bridge);
  host.onOverviewChange(() => {
    opts.onPluginsChanged?.();
  });

  const renderActiveViewTab = (activeTabPath: string | null) => {
    for (const [tabPath, entry] of viewHosts.entries()) {
      entry.el.classList.toggle('hidden', tabPath !== activeTabPath);
    }
  };

  return {
    onBootstrap: (workspaceRoot) => host.bootstrap(workspaceRoot),

    onConfigChanged: () => {
      void host.syncFromServer();
    },

    onSidebarTabChanged: (tab) => {
      host.onSidebarTabChanged(tab);
    },

    onFsChange: (event, relPath) => {
      host.notifyFsChange(event, relPath);
    },

    handleWsMessage: (msg) => {
      if (msg.type === 'plugin:event') {
        host.handleWsEvent(msg.pluginId, msg.event, msg.data);
      } else if (msg.type === 'plugin:changed') {
        void host.syncFromServer();
      }
    },

    getPaletteCommands: () => [
      {
        id: 'eddy:plugins.manage',
        label: 'Plugins: Manage / Install / Create Plugins',
        run: () => opts.openSettingsTab('plugins'),
      },
      {
        id: 'eddy:plugins.reload',
        label: 'Plugins: Reload All External Plugins',
        run: async () => {
          const ov = await pluginClient.reloadAll();
          await host.syncFromServer(ov);
          opts.notify(`Reloaded ${ov.plugins.length} plugin(s).`);
        },
      },
      ...host.getPaletteCommands(),
    ],

    getSettingsSections: () => host.getSettingsSections(),

    renderSettingsTab: (container, draft, onMutate) => {
      renderPluginsSettingsTab(container, draft, onMutate, {
        host,
        onNotify: opts.notify,
        onJumpToTab: opts.openSettingsTab,
      });
    },

    renderActiveViewTab,

    onTabClosed: (tabPath) => {
      const entry = viewHosts.get(tabPath);
      if (entry) {
        entry.el.remove();
        viewHosts.delete(tabPath);
      }
    },
  };
}
