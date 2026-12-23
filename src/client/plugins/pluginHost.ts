import DOMPurify from 'dompurify';
import { marked } from 'marked';
import type {
  AiProfileStatus,
  EddyConfig,
  InstalledPluginInfo,
  PluginManifest,
  PluginsOverviewResponse,
} from '../../shared/types.js';
import type { AiWorkflowLaunchOptions } from '../ai/index.js';
import type { PaletteCommand } from '../components/QuickOpenModal.js';
import {
  registerPluginCompletionProvider,
  type PluginCompletionProvider,
} from '../editor/autocomplete.js';
import { iconSvg, renderIconOrGlyph, type IconName } from '../icons.js';
import { store } from '../state.js';
import { pluginClient } from './pluginClient.js';

export interface PluginSidebarTabRegistration {
  id: string;
  title: string;
  icon?: string;
  /** Optional global keyboard shortcut, e.g. 'Ctrl+Shift+J' */
  shortcut?: string;
  render: (container: HTMLElement) => void;
}

export interface PluginSidebarTabHandle {
  tabKey: string;
  setBadge: (text: string | number | null) => void;
  activate: () => void;
  dispose: () => void;
}

export interface PluginViewTabRegistration {
  id: string;
  title: string;
  icon?: string;
  render: (container: HTMLElement) => void;
}

export interface PluginViewTabHandle {
  tabPath: string;
  setTitle: (title: string) => void;
  close: () => void;
}

export interface PluginTopbarButtonRegistration {
  id: string;
  label: string;
  title?: string;
  icon?: string;
  onClick: () => void;
}

export interface PluginStatusBarRegistration {
  id: string;
  text: string;
  title?: string;
  align?: 'left' | 'right';
  onClick?: () => void;
}

export interface PluginCommandRegistration {
  id: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}

export interface PluginSettingsSectionRegistration {
  id: string;
  title: string;
  description?: string;
  icon?: string;
  keywords?: string;
  render: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
}

export type PluginSlotContributor = (
  container: HTMLElement,
  payload: unknown,
) => (() => void) | void;

export interface EddyClientPluginContext {
  pluginId: string;
  manifest: PluginManifest;
  workspaceRoot: string;
  config: Record<string, unknown>;
  api: {
    fetch: <T = unknown>(subPath: string, init?: RequestInit) => Promise<T>;
  };
  /** Register an API service object that dependent plugins can consume */
  provideService: (serviceApi: unknown) => void;
  /** Retrieve a service exported by another active plugin */
  getPluginService: <T = unknown>(pluginId: string) => T | null;
  /** Cross-plugin UI extension slots (e.g. Jira issue detail panel extended by jira-github-bridge) */
  extensions: {
    renderSlot: (slotId: string, container: HTMLElement, payload?: unknown) => void;
    contributeToSlot: (slotId: string, contributor: PluginSlotContributor) => () => void;
  };
  ui: {
    notify: (msg: string) => void;
    iconSvg: (name: string, size?: number) => string;
    renderMarkdown: (md: string) => string;
    getModalBackdrop: () => HTMLElement;
    openSettings: (sectionId?: string) => void;
    registerSettingsSection: (section: PluginSettingsSectionRegistration) => () => void;
    registerSidebarTab: (tab: PluginSidebarTabRegistration) => PluginSidebarTabHandle;
    openViewTab: (view: PluginViewTabRegistration) => PluginViewTabHandle;
    registerTopbarButton: (btn: PluginTopbarButtonRegistration) => () => void;
    registerStatusBarItem: (item: PluginStatusBarRegistration) => () => void;
    registerCommand: (cmd: PluginCommandRegistration) => () => void;
  };
  editor: {
    getActiveFile: () => { path: string; name: string; content: string; languageId: string } | null;
    getSelection: () => string;
    openFile: (relPath: string) => Promise<void>;
    insertText: (text: string) => void;
    registerCompletionProvider: (languageIds: string[], provider: PluginCompletionProvider) => () => void;
  };
  terminal: {
    runCommand: (command: string, title?: string, cwd?: string) => void;
  };
  host: {
    getEddyConfig: () => EddyConfig | null;
    ai: {
      getProfiles: () => AiProfileStatus[];
      runWorkflowPrompt: (opts: AiWorkflowLaunchOptions) => Promise<boolean>;
    };
    git: {
      refresh: () => void;
      onWorkspaceMutated: () => void;
    };
  };
  fs: {
    onChange: (listener: (event: string, relPath: string) => void) => () => void;
  };
  events: {
    on: (event: string, listener: (data: unknown) => void) => () => void;
  };
  onDispose: (fn: () => void) => void;
}

export interface PluginHostBridge {
  notify: (msg: string) => void;
  openFile: (relPath: string) => Promise<void>;
  getSelection: () => string;
  insertText: (text: string) => void;
  runTerminalCommand: (command: string, title?: string, cwd?: string) => void;
  openSettingsSection: (sectionId?: string) => void;
  modalBackdrop: HTMLElement;
  getAiProfiles: () => AiProfileStatus[];
  runAiWorkflow: (opts: AiWorkflowLaunchOptions) => Promise<boolean>;
  onGitRefresh: () => void;
  onWorkspaceMutated: () => void;
  openPluginViewTab: (
    pluginId: string,
    viewId: string,
    title: string,
    icon: string | undefined,
    render: (container: HTMLElement) => void,
  ) => PluginViewTabHandle;
  closePluginViewTabs: (pluginId: string) => void;
}

interface ActiveClientPlugin {
  id: string;
  revision: number;
  deactivate?: () => Promise<void> | void;
  disposables: Array<() => void>;
}

interface RegisteredSettingsSection extends PluginSettingsSectionRegistration {
  pluginId: string;
  fullTabId: string;
}

function renderSafeMarkdown(md: string): string {
  if (!md || !md.trim()) return '<p style="color:var(--fg-dim);font-style:italic">No description.</p>';
  try {
    const html = marked.parse(md, { async: false, gfm: true, breaks: true }) as string;
    return DOMPurify.sanitize(html);
  } catch {
    return `<pre>${md.replace(/</g, '&lt;')}</pre>`;
  }
}

function parseShortcut(shortcut: string): { ctrl: boolean; shift: boolean; alt: boolean; key: string } | null {
  const parts = shortcut.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return null;
  const key = parts[parts.length - 1];
  return {
    ctrl: parts.includes('ctrl') || parts.includes('cmd') || parts.includes('meta'),
    shift: parts.includes('shift'),
    alt: parts.includes('alt'),
    key,
  };
}

export class PluginHost {
  private bridge: PluginHostBridge;
  private overview: PluginsOverviewResponse | null = null;
  private activePlugins = new Map<string, ActiveClientPlugin>();
  private clientServices = new Map<string, unknown>();
  private commands = new Map<string, PaletteCommand & { pluginId: string }>();
  private settingsSections = new Map<string, RegisteredSettingsSection>();
  private slotContributors = new Map<string, Array<{ pluginId: string; fn: PluginSlotContributor }>>();
  private activeSlots = new Map<string, { container: HTMLElement; payload: unknown }>();
  private sidebarMounts = new Map<string, { pluginId: string; tabKey: string; btn: HTMLElement; mount: HTMLElement }>();
  private eventListeners = new Map<string, Set<(data: unknown) => void>>();
  private fsListeners = new Set<(event: string, relPath: string) => void>();
  private overviewListeners = new Set<(ov: PluginsOverviewResponse) => void>();
  private workspaceRoot = '';
  private clientErrors = new Map<string, string>();
  private syncChain: Promise<void> = Promise.resolve();

  constructor(bridge: PluginHostBridge) {
    this.bridge = bridge;
  }

  public getOverview(): PluginsOverviewResponse | null {
    return this.overview;
  }

  public getClientError(pluginId: string): string | undefined {
    return this.clientErrors.get(pluginId);
  }

  public onOverviewChange(fn: (ov: PluginsOverviewResponse) => void): () => void {
    this.overviewListeners.add(fn);
    return () => this.overviewListeners.delete(fn);
  }

  public getPaletteCommands(): PaletteCommand[] {
    return Array.from(this.commands.values()).map(({ id, label, shortcut, run }) => ({
      id,
      label,
      shortcut,
      run,
    }));
  }

  public getSettingsSections(): RegisteredSettingsSection[] {
    return Array.from(this.settingsSections.values());
  }

  public onSidebarTabChanged(activeTab: string) {
    const sidebarVisible = store.get().sidebarVisible;
    for (const entry of this.sidebarMounts.values()) {
      const isSelected = activeTab === entry.tabKey;
      const isHighlighted = sidebarVisible && isSelected;
      entry.mount.classList.toggle('hidden', !isSelected);
      entry.btn.classList.toggle('active', isHighlighted);
      entry.btn.setAttribute('aria-selected', String(isHighlighted));
    }
  }

  public notifyFsChange(event: string, relPath: string) {
    for (const fn of this.fsListeners) {
      try {
        fn(event, relPath);
      } catch (err) {
        console.error('[pluginHost] fs listener error:', err);
      }
    }
  }

  public handleWsEvent(pluginId: string, event: string, data: unknown) {
    const key = `${pluginId}:${event}`;
    const set = this.eventListeners.get(key);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(data);
      } catch (err) {
        console.error(`[plugin:${pluginId}] event handler error:`, err);
      }
    }
  }

  private renderSlotInternal(slotId: string, container: HTMLElement, payload: unknown) {
    this.activeSlots.set(slotId, { container, payload });
    container.innerHTML = '';
    const contributors = this.slotContributors.get(slotId) || [];
    for (const contrib of contributors) {
      const wrapper = document.createElement('div');
      wrapper.dataset.slotContributor = contrib.pluginId;
      container.appendChild(wrapper);
      try {
        contrib.fn(wrapper, payload);
      } catch (err) {
        wrapper.innerHTML = `<div style="font-size:11.5px;color:#f87171;padding:6px">Slot error (${contrib.pluginId}): ${(err as Error).message}</div>`;
      }
    }
  }

  private rerenderActiveSlotsFor(slotId: string) {
    const active = this.activeSlots.get(slotId);
    if (!active || !active.container.isConnected) {
      this.activeSlots.delete(slotId);
      return;
    }
    this.renderSlotInternal(slotId, active.container, active.payload);
  }

  public async bootstrap(workspaceRoot: string): Promise<void> {
    this.workspaceRoot = workspaceRoot;
    await this.syncFromServer();
  }

  public syncFromServer(preloaded?: PluginsOverviewResponse): Promise<PluginsOverviewResponse> {
    let result!: PluginsOverviewResponse;
    const run = async () => {
      result = await this.syncFromServerImpl(preloaded);
    };
    const next = this.syncChain.then(run, run);
    this.syncChain = next.catch(() => undefined);
    return next.then(() => result);
  }

  private async syncFromServerImpl(preloaded?: PluginsOverviewResponse): Promise<PluginsOverviewResponse> {
    const overview = preloaded || (await pluginClient.fetchOverview());
    this.overview = overview;

    const desiredIds = new Set<string>();
    for (const p of overview.plugins) {
      if (overview.enabled && p.enabled && !p.error && !(p.missingDependencies?.length)) {
        desiredIds.add(p.id);
      }
    }

    // Unload removed/disabled/outdated plugins in reverse order (dependents first)
    for (const [id, active] of Array.from(this.activePlugins.entries()).reverse()) {
      const next = overview.plugins.find((p) => p.id === id);
      if (!desiredIds.has(id) || !next || next.revision !== active.revision) {
        await this.unloadPlugin(id);
      }
    }

    // overview.plugins is already topologically sorted (dependencies before dependents)
    for (const p of overview.plugins) {
      if (!desiredIds.has(p.id)) continue;
      if (this.activePlugins.has(p.id)) continue;
      await this.loadPlugin(p);
    }

    this.onSidebarTabChanged(store.get().sidebarTab);

    for (const fn of this.overviewListeners) fn(overview);
    return overview;
  }

  private async unloadPlugin(id: string): Promise<void> {
    const active = this.activePlugins.get(id);
    if (!active) return;
    this.activePlugins.delete(id);
    this.clientServices.delete(id);
    this.clientErrors.delete(id);

    if (active.deactivate) {
      try {
        await active.deactivate();
      } catch (err) {
        console.error(`[plugin:${id}] deactivate error:`, err);
      }
    }

    for (const dispose of active.disposables.reverse()) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }

    this.bridge.closePluginViewTabs(id);

    if (store.get().sidebarTab.startsWith(`plugin:${id}:`)) {
      store.set({ sidebarTab: 'explorer' });
    }
  }

  private async loadPlugin(info: InstalledPluginInfo): Promise<void> {
    const disposables: Array<() => void> = [];
    const active: ActiveClientPlugin = {
      id: info.id,
      revision: info.revision,
      disposables,
    };

    try {
      if (info.hasStyles && info.manifest.main?.styles) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.dataset.eddyPluginStyle = info.id;
        link.href = pluginClient.getAssetUrl(info.id, info.manifest.main.styles, info.revision);
        document.head.appendChild(link);
        disposables.push(() => link.remove());
      }

      if (info.hasClient && info.manifest.main?.client) {
        const ctx = this.createContext(info, disposables);
        const modUrl = pluginClient.getAssetUrl(info.id, info.manifest.main.client, info.revision);
        const mod = (await import(/* @vite-ignore */ modUrl)) as {
          activate?: (c: EddyClientPluginContext) => Promise<void> | void;
          deactivate?: () => Promise<void> | void;
        };
        if (typeof mod.activate === 'function') {
          await mod.activate(ctx);
        }
        if (typeof mod.deactivate === 'function') {
          active.deactivate = mod.deactivate;
        }
      }

      this.activePlugins.set(info.id, active);
      this.clientErrors.delete(info.id);
    } catch (err) {
      this.clientServices.delete(info.id);
      for (const d of disposables.reverse()) {
        try { d(); } catch { /* ignore */ }
      }
      const msg = (err as Error).message || String(err);
      this.clientErrors.set(info.id, msg);
      console.error(`[plugin:${info.id}] frontend load error:`, err);
      this.bridge.notify(`Plugin "${info.manifest.name}" failed to load: ${msg}`);
    }
  }

  private createContext(
    info: InstalledPluginInfo,
    disposables: Array<() => void>,
  ): EddyClientPluginContext {
    const pluginId = info.id;

    return {
      pluginId,
      manifest: info.manifest,
      workspaceRoot: this.workspaceRoot,
      config: { ...info.settings },
      api: {
        fetch: <T = unknown>(subPath: string, init?: RequestInit) =>
          pluginClient.runBackendRoute<T>(pluginId, subPath, init),
      },
      provideService: (serviceApi: unknown) => {
        this.clientServices.set(pluginId, serviceApi);
        disposables.push(() => {
          if (this.clientServices.get(pluginId) === serviceApi) {
            this.clientServices.delete(pluginId);
          }
        });
      },
      getPluginService: <T = unknown>(depPluginId: string): T | null => {
        return (this.clientServices.get(depPluginId) as T) ?? null;
      },
      extensions: {
        renderSlot: (slotId: string, container: HTMLElement, payload?: unknown) => {
          this.renderSlotInternal(slotId, container, payload);
        },
        contributeToSlot: (slotId: string, fn: PluginSlotContributor) => {
          const list = this.slotContributors.get(slotId) || [];
          const entry = { pluginId, fn };
          list.push(entry);
          this.slotContributors.set(slotId, list);
          this.rerenderActiveSlotsFor(slotId);
          const dispose = () => {
            const cur = this.slotContributors.get(slotId);
            if (cur) {
              const next = cur.filter((x) => x !== entry);
              if (next.length > 0) this.slotContributors.set(slotId, next);
              else this.slotContributors.delete(slotId);
            }
            this.rerenderActiveSlotsFor(slotId);
          };
          disposables.push(dispose);
          return dispose;
        },
      },
      ui: {
        notify: (msg: string) => this.bridge.notify(msg),
        iconSvg: (name: string, size = 14) => renderIconOrGlyph(name, size),
        renderMarkdown: (md: string) => renderSafeMarkdown(md),
        getModalBackdrop: () => this.bridge.modalBackdrop,
        openSettings: (sectionId?: string) => {
          const target = sectionId
            ? sectionId.startsWith('plugin:')
              ? sectionId
              : `plugin:${pluginId}:${sectionId}`
            : 'plugins';
          this.bridge.openSettingsSection(target);
        },
        registerSettingsSection: (section: PluginSettingsSectionRegistration) => {
          const fullTabId = `plugin:${pluginId}:${section.id}`;
          this.settingsSections.set(fullTabId, { ...section, pluginId, fullTabId });
          const dispose = () => {
            this.settingsSections.delete(fullTabId);
          };
          disposables.push(dispose);
          return dispose;
        },

        registerSidebarTab: (tab: PluginSidebarTabRegistration): PluginSidebarTabHandle => {
          const tabsBar = document.getElementById('sidebar-tabs');
          const sidebar = document.getElementById('sidebar');
          const tabKey = `plugin:${pluginId}:${tab.id}`;
          if (!tabsBar || !sidebar) {
            return { tabKey, setBadge: () => {}, activate: () => {}, dispose: () => {} };
          }

          // Deduplicate any stale button/mount with the same tabKey
          tabsBar.querySelectorAll(`[data-sidebar-tab="${CSS.escape(tabKey)}"]`).forEach((el) => el.remove());
          sidebar.querySelectorAll(`[data-plugin-sidebar-tab="${CSS.escape(tabKey)}"]`).forEach((el) => el.remove());
          this.sidebarMounts.delete(tabKey);

          const btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('role', 'tab');
          btn.className = 'sidebar-tab-btn activity-bar-btn plugin-sidebar-tab-btn';
          btn.dataset.sidebarTab = tabKey;
          btn.dataset.pluginId = pluginId;
          btn.setAttribute('aria-selected', 'false');
          btn.setAttribute('aria-label', tab.title);
          btn.title = tab.shortcut ? `${tab.title} (${tab.shortcut})` : `${tab.title} — ${info.manifest.name}`;
          btn.innerHTML = `${renderIconOrGlyph(tab.icon || info.manifest.icon, 16)}<span class="activity-label">${tab.title}</span><span class="activity-badge hidden" data-plugin-badge></span>`;
          btn.addEventListener('click', () => {
            const cur = store.get();
            if (cur.sidebarVisible && cur.sidebarTab === tabKey) {
              store.set({ sidebarVisible: false });
            } else {
              store.set({ sidebarVisible: true, sidebarTab: tabKey });
            }
          });

          const badgeEl = btn.querySelector('[data-plugin-badge]') as HTMLElement;

          const mount = document.createElement('div');
          mount.className = 'plugin-sidebar-mount hidden';
          mount.dataset.pluginId = pluginId;
          mount.dataset.pluginSidebarTab = tabKey;

          tabsBar.appendChild(btn);
          sidebar.appendChild(mount);

          this.sidebarMounts.set(tabKey, { pluginId, tabKey, btn, mount });
          try {
            tab.render(mount);
          } catch (err) {
            mount.textContent = `Plugin sidebar render error: ${(err as Error).message}`;
          }

          let keyHandler: ((e: KeyboardEvent) => void) | null = null;
          if (tab.shortcut) {
            const parsed = parseShortcut(tab.shortcut);
            if (parsed) {
              keyHandler = (e: KeyboardEvent) => {
                const mod = e.ctrlKey || e.metaKey;
                if (
                  mod === parsed.ctrl &&
                  e.shiftKey === parsed.shift &&
                  e.altKey === parsed.alt &&
                  e.key.toLowerCase() === parsed.key
                ) {
                  e.preventDefault();
                  const cur = store.get();
                  if (cur.sidebarVisible && cur.sidebarTab === tabKey) {
                    store.set({ sidebarTab: 'explorer' });
                  } else {
                    store.set({ sidebarVisible: true, sidebarTab: tabKey });
                  }
                }
              };
              window.addEventListener('keydown', keyHandler);
            }
          }

          const dispose = () => {
            if (keyHandler) window.removeEventListener('keydown', keyHandler);
            this.sidebarMounts.delete(tabKey);
            btn.remove();
            mount.remove();
          };
          disposables.push(dispose);

          return {
            tabKey,
            setBadge: (val) => {
              if (val === null || val === undefined || val === '' || val === 0 || val === '0') {
                badgeEl.textContent = '';
                badgeEl.classList.add('hidden');
              } else {
                badgeEl.textContent = String(val);
                badgeEl.classList.remove('hidden');
              }
            },
            activate: () => store.set({ sidebarVisible: true, sidebarTab: tabKey }),
            dispose,
          };
        },

        openViewTab: (view: PluginViewTabRegistration): PluginViewTabHandle => {
          return this.bridge.openPluginViewTab(
            pluginId,
            view.id,
            view.title,
            view.icon || info.manifest.icon,
            view.render,
          );
        },

        registerTopbarButton: (item: PluginTopbarButtonRegistration) => {
          const topbarRight = document.querySelector('.topbar-right');
          if (!topbarRight) return () => {};
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'icon-btn plugin-topbar-btn';
          btn.dataset.pluginId = pluginId;
          btn.title = item.title || item.label;
          btn.innerHTML = `${renderIconOrGlyph(item.icon || info.manifest.icon, 14)}<span>${item.label}</span>`;
          btn.addEventListener('click', () => item.onClick());
          const settingsBtn = document.getElementById('btn-settings');
          if (settingsBtn && settingsBtn.parentElement === topbarRight) {
            topbarRight.insertBefore(btn, settingsBtn);
          } else {
            topbarRight.appendChild(btn);
          }
          const dispose = () => btn.remove();
          disposables.push(dispose);
          return dispose;
        },

        registerStatusBarItem: (item: PluginStatusBarRegistration) => {
          const host = document.querySelector(item.align === 'left' ? '.status-left' : '.status-right');
          if (!host) return () => {};
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'status-plugin-btn';
          btn.dataset.pluginId = pluginId;
          btn.textContent = item.text;
          btn.title = item.title || `${info.manifest.name}`;
          if (item.onClick) {
            btn.addEventListener('click', () => item.onClick!());
          }
          if (item.align === 'left') {
            host.appendChild(btn);
          } else {
            host.insertBefore(btn, host.firstChild);
          }
          const dispose = () => btn.remove();
          disposables.push(dispose);
          return dispose;
        },

        registerCommand: (cmd: PluginCommandRegistration) => {
          const fullId = `plugin:${pluginId}:${cmd.id}`;
          this.commands.set(fullId, {
            id: fullId,
            pluginId,
            label: cmd.subtitle ? `${cmd.title} — ${cmd.subtitle}` : cmd.title,
            shortcut: cmd.shortcut,
            run: cmd.run,
          });
          const dispose = () => {
            this.commands.delete(fullId);
          };
          disposables.push(dispose);
          return dispose;
        },
      },
      editor: {
        getActiveFile: () => {
          const tab = store.getActiveTab();
          if (!tab || tab.kind === 'jira' || tab.kind === 'plugin' || tab.kind === 'settings' || tab.kind === 'git-diff' || tab.kind === 'merge') return null;
          return {
            path: tab.path,
            name: tab.name,
            content: tab.content,
            languageId: tab.languageId,
          };
        },
        getSelection: () => this.bridge.getSelection(),
        openFile: (relPath: string) => this.bridge.openFile(relPath),
        insertText: (text: string) => this.bridge.insertText(text),
        registerCompletionProvider: (languageIds: string[], provider: PluginCompletionProvider) => {
          const regId = `${pluginId}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
          const dispose = registerPluginCompletionProvider(regId, languageIds, provider);
          disposables.push(dispose);
          return dispose;
        },
      },
      terminal: {
        runCommand: (command: string, title?: string, cwd?: string) => this.bridge.runTerminalCommand(command, title, cwd),
      },
      host: {
        getEddyConfig: () => store.get().config,
        ai: {
          getProfiles: () => this.bridge.getAiProfiles(),
          runWorkflowPrompt: (opts) => this.bridge.runAiWorkflow(opts),
        },
        git: {
          refresh: () => this.bridge.onGitRefresh(),
          onWorkspaceMutated: () => this.bridge.onWorkspaceMutated(),
        },
      },
      fs: {
        onChange: (listener: (event: string, relPath: string) => void) => {
          this.fsListeners.add(listener);
          const dispose = () => this.fsListeners.delete(listener);
          disposables.push(dispose);
          return dispose;
        },
      },
      events: {
        on: (event: string, listener: (data: unknown) => void) => {
          const key = `${pluginId}:${event}`;
          let set = this.eventListeners.get(key);
          if (!set) {
            set = new Set();
            this.eventListeners.set(key, set);
          }
          set.add(listener);
          const dispose = () => {
            set?.delete(listener);
          };
          disposables.push(dispose);
          return dispose;
        },
      },
      onDispose: (fn: () => void) => {
        disposables.push(fn);
      },
    };
  }
}

export { iconSvg, type IconName };
