export interface PersistedSession {
  openTabs: Array<{ path: string; isPreview?: boolean }>;
  activeTabPath: string | null;
  secondaryTabPath: string | null;
  splitOpen: boolean;
  sidebarVisible: boolean;
  terminalVisible: boolean;
}

function sessionKey(workspaceRoot: string): string {
  // Stable key per workspace root
  let hash = 2166136261;
  for (let i = 0; i < workspaceRoot.length; i++) {
    hash ^= workspaceRoot.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `eddy_session_${(hash >>> 0).toString(16)}`;
}

export function loadWorkspaceSession(workspaceRoot: string): PersistedSession | null {
  try {
    const raw = localStorage.getItem(sessionKey(workspaceRoot));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    return {
      openTabs: Array.isArray(parsed.openTabs) ? parsed.openTabs : [],
      activeTabPath: typeof parsed.activeTabPath === 'string' ? parsed.activeTabPath : null,
      secondaryTabPath: typeof parsed.secondaryTabPath === 'string' ? parsed.secondaryTabPath : null,
      splitOpen: Boolean(parsed.splitOpen),
      sidebarVisible: parsed.sidebarVisible ?? true,
      terminalVisible: Boolean(parsed.terminalVisible),
    };
  } catch {
    return null;
  }
}

export function saveWorkspaceSession(workspaceRoot: string, session: PersistedSession) {
  try {
    localStorage.setItem(sessionKey(workspaceRoot), JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}
