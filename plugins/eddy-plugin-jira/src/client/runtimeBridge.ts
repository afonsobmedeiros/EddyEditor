export interface ClientPluginContext {
  pluginId: string;
  manifest: Record<string, unknown>;
  workspaceRoot: string;
  config: Record<string, unknown>;
  api: {
    fetch: <T = unknown>(subPath: string, init?: RequestInit) => Promise<T>;
  };
  provideService: (serviceApi: unknown) => void;
  getPluginService: <T = unknown>(pluginId: string) => T | null;
  extensions: {
    renderSlot: (slotId: string, container: HTMLElement, payload?: unknown) => void;
    contributeToSlot: (slotId: string, fn: (container: HTMLElement, payload: unknown) => void) => () => void;
  };
  ui: {
    notify: (msg: string) => void;
    iconSvg: (name: string, size?: number) => string;
    renderMarkdown: (md: string) => string;
    getModalBackdrop: () => HTMLElement;
    openSettings: (sectionId?: string) => void;
    registerSettingsSection: (section: {
      id: string;
      title: string;
      description?: string;
      icon?: string;
      keywords?: string;
      render: (container: HTMLElement, draft: Record<string, unknown>, onMutate: () => void) => void;
    }) => () => void;
    registerSidebarTab: (tab: {
      id: string;
      title: string;
      icon?: string;
      shortcut?: string;
      render: (container: HTMLElement) => void;
    }) => { tabKey: string; setBadge: (v: string | number | null) => void; activate: () => void; dispose: () => void };
    openViewTab: (view: {
      id: string;
      title: string;
      icon?: string;
      render: (container: HTMLElement) => void;
    }) => { tabPath: string; setTitle: (t: string) => void; close: () => void };
    registerCommand: (cmd: { id: string; title: string; subtitle?: string; shortcut?: string; run: () => void | Promise<void> }) => () => void;
  };
  editor: {
    openFile: (relPath: string) => Promise<void>;
  };
  terminal: {
    runCommand: (command: string, title?: string) => void;
  };
  host: {
    getEddyConfig: () => Record<string, unknown> | null;
    ai: {
      getProfiles: () => Array<{ id: string; name: string; model: string; enabled: boolean; cliPreset?: string }>;
      runWorkflowPrompt: (opts: {
        title: string;
        prompt: string;
        profileId?: string;
        mode?: 'agent' | 'ask';
      }) => Promise<boolean>;
    };
    git: {
      refresh: () => void;
      onWorkspaceMutated: () => void;
    };
  };
  fs: {
    onChange: (listener: (event: string, relPath: string) => void) => () => void;
  };
  onDispose: (fn: () => void) => void;
}

let activeClientCtx: ClientPluginContext | null = null;

export function setClientBridgeContext(ctx: ClientPluginContext) {
  activeClientCtx = ctx;
}

export function getClientBridgeContext(): ClientPluginContext {
  if (!activeClientCtx) throw new Error('Jira plugin client context is not initialized.');
  return activeClientCtx;
}

export function iconSvg(name: string, size = 14): string {
  return getClientBridgeContext().ui.iconSvg(name, size);
}

export function renderMarkdown(md: string): string {
  return getClientBridgeContext().ui.renderMarkdown(md);
}

export function pluginFetch<T = unknown>(subPath: string, init?: RequestInit): Promise<T> {
  return getClientBridgeContext().api.fetch<T>(subPath, init);
}

export function renderExtensionSlot(slotId: string, container: HTMLElement, payload?: unknown) {
  getClientBridgeContext().extensions.renderSlot(slotId, container, payload);
}
