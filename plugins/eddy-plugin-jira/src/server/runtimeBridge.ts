import type { JiraConfig } from '../jiraTypes.js';

export interface ServerBridgeContext {
  workspaceRoot: string;
  secrets: {
    get: (key: string) => string | null;
    set: (key: string, value: string) => void;
    clear: (key: string) => void;
    listKeys: () => string[];
    getVaultInfo: () => {
      path: string;
      keyPath: string;
      encrypted: boolean;
      algorithm: string;
      keyProtection: string;
      entryCount: number;
    };
    getScoped: (ns: string, key: string) => string | null;
    setScoped: (ns: string, key: string, value: string) => void;
    clearScoped: (ns: string, key: string) => void;
  };
  host: {
    openInBrowser: (url: string) => void;
    getEddyConfig: () => { jira?: Partial<JiraConfig>; [k: string]: unknown };
    saveEddyConfig: (scope: 'global' | 'workspace', patch: Record<string, unknown>) => { jira?: Partial<JiraConfig>; [k: string]: unknown };
    getConfigPaths?: () => { global: string; workspace: string };
    git: {
      getStatus: () => Promise<{ isRepo: boolean; branch?: string }>;
      getBranches: () => Promise<{
        branches: Array<{ name: string; current: boolean; isRemote: boolean }>;
        remotes?: string[];
      }>;
      checkoutBranch: (
        branch: string,
        createNew?: boolean,
        startPoint?: string,
      ) => Promise<{ ok: boolean; summary?: string; stdout?: string; stderr?: string; error?: string }>;
    };
  };
}

let activeCtx: ServerBridgeContext | null = null;

export function setServerBridgeContext(ctx: ServerBridgeContext) {
  activeCtx = ctx;
}

export function getServerBridgeContext(): ServerBridgeContext {
  if (!activeCtx) throw new Error('Jira plugin server context is not initialized.');
  return activeCtx;
}

export function getSecret(ns: string, key: string): string | null {
  const ctx = getServerBridgeContext();
  return ctx.secrets.getScoped(ns, key) ?? ctx.secrets.get(key);
}

export function setSecret(ns: string, key: string, value: string): void {
  const ctx = getServerBridgeContext();
  ctx.secrets.setScoped(ns, key, value);
}

export function deleteSecret(ns: string, key: string): void {
  const ctx = getServerBridgeContext();
  ctx.secrets.clearScoped(ns, key);
  ctx.secrets.clear(key);
}

export function getVaultInfo() {
  return getServerBridgeContext().secrets.getVaultInfo();
}

export function openInBrowser(url: string) {
  getServerBridgeContext().host.openInBrowser(url);
}

export function loadEddyConfig() {
  return getServerBridgeContext().host.getEddyConfig();
}

export function saveEddyConfig(scope: 'global' | 'workspace', patch: Record<string, unknown>) {
  return getServerBridgeContext().host.saveEddyConfig(scope, patch);
}

export function getHostGit() {
  return getServerBridgeContext().host.git;
}
