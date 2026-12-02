import type {
  EddyConfig,
  ShellProfile,
  TerminalSessionInfo,
  WorkspaceBootstrap,
} from '../shared/types.js';

export interface OpenTab {
  path: string;
  name: string;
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

export interface AppState {
  bootstrap: WorkspaceBootstrap | null;
  config: EddyConfig | null;
  shells: ShellProfile[];
  terminals: TerminalSessionInfo[];
  tabs: OpenTab[];
  activeTabPath: string | null;
  sidebarVisible: boolean;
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
    tabs: [],
    activeTabPath: null,
    sidebarVisible: true,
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
    if (!this.state.activeTabPath) return null;
    return this.state.tabs.find((t) => t.path === this.state.activeTabPath) || null;
  }
}

export const store = new Store();
