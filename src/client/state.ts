import type {
  DetectedLspServer,
  EddyConfig,
  PythonEnvironment,
  ShellProfile,
  TerminalSessionInfo,
  WorkspaceBootstrap,
} from '../shared/types.js';

export interface OpenTab {
  path: string;
  name: string;
  kind?: 'file' | 'jira' | 'plugin' | 'settings' | 'git-diff' | 'media' | 'merge';
  jiraKey?: string;
  gitDiffPath?: string;
  mediaKind?: 'image' | 'video';
  mediaUrl?: string;
  externalPath?: string;
  pluginId?: string;
  pluginViewId?: string;
  pluginIcon?: string;
  languageId: string;
  languageLabel: string;
  content: string;
  savedContent: string;
  dirty: boolean;
  isPreview: boolean;
  isBinary: boolean;
  size: number;
  mtimeMs: number;
  cursorLine: number;
  cursorCol: number;
}

export type MarkdownViewMode = 'code' | 'split' | 'preview';
export type SidebarTab = 'explorer' | 'debug' | 'git' | 'jira' | (string & {});

export interface AppState {
  bootstrap: WorkspaceBootstrap | null;
  config: EddyConfig | null;
  shells: ShellProfile[];
  terminals: TerminalSessionInfo[];
  lspServers: DetectedLspServer[];
  pythonEnvs: PythonEnvironment[];
  activePythonEnv: PythonEnvironment | null;
  tabs: OpenTab[];
  activeTabPath: string | null;
  splitOpen: boolean;
  secondaryTabPath: string | null;
  focusedPane: 'primary' | 'secondary';
  markdownMode: MarkdownViewMode;
  sidebarVisible: boolean;
  sidebarTab: SidebarTab;
  terminalVisible: boolean;
  zenMode: boolean;
  readOnly: boolean;
  wsConnected: boolean;
}

type StateListener = (state: AppState) => void;

class Store {
  private state: AppState = {
    bootstrap: null,
    config: null,
    shells: [],
    terminals: [],
    lspServers: [],
    pythonEnvs: [],
    activePythonEnv: null,
    tabs: [],
    activeTabPath: null,
    splitOpen: false,
    secondaryTabPath: null,
    focusedPane: 'primary',
    markdownMode: 'code',
    sidebarVisible: true,
    sidebarTab: 'explorer',
    terminalVisible: false,
    zenMode: false,
    readOnly: false,
    wsConnected: false,
  };

  private listeners = new Set<StateListener>();

  public get(): AppState {
    return this.state;
  }

  public set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  public update(updater: (prev: AppState) => AppState) {
    this.state = updater(this.state);
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getActiveTab(): OpenTab | null {
    const targetPath =
      this.state.splitOpen && this.state.focusedPane === 'secondary'
        ? this.state.secondaryTabPath
        : this.state.activeTabPath;
    if (!targetPath) return null;
    return this.state.tabs.find((t) => t.path === targetPath) || null;
  }

  public getTabByPath(path: string | null): OpenTab | null {
    if (!path) return null;
    return this.state.tabs.find((t) => t.path === path) || null;
  }
}

export const store = new Store();
