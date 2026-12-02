export type BrowserMode = 'default' | 'custom' | 'none';

export type ThemeId = 'eddy-dark' | 'monokai' | 'vscode-dark' | 'eddy-light';

export interface BrowserConfig {
  /** 'default' uses OS default browser; 'custom' ignores default and launches customExecutable; 'none' prints URL only */
  mode: BrowserMode;
  /** Path or name of browser executable when mode === 'custom' (e.g. 'chrome', 'msedge', 'C:\\Program Files\\...\\brave.exe') */
  customExecutable: string;
  /** Open in dedicated app window (--app=URL) for Chromium-based browsers so Ctrl+W/Ctrl+P don't clash with browser tabs */
  appMode: boolean;
  /** Optional isolated user data dir so it ignores the current browser session completely */
  userDataDir: string;
  /** Extra CLI flags passed to the browser executable */
  extraArgs: string[];
}

export interface EditorConfig {
  theme: ThemeId;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  tabSize: number;
  insertSpaces: boolean;
  wordWrap: boolean;
  lineNumbers: boolean;
  highlightActiveLine: boolean;
  codeFolding: boolean;
  bracketMatching: boolean;
  indentGuides: boolean;
  readOnlyByDefault: boolean;
  previewTabs: boolean;
  stickyScroll: boolean;
}

export interface SnippetItem {
  label: string;
  detail?: string;
  apply: string;
  type?: 'snippet' | 'keyword' | 'function' | 'class' | 'property';
}

export interface AutocompleteLanguageConfig {
  enabled: boolean;
  keywords: boolean;
  bufferWords: boolean;
  openTabsWords: boolean;
  snippets: SnippetItem[];
  /** Reserved for Phase 2 LSP integration */
  lsp?: {
    enabled: boolean;
    command: string;
    args?: string[];
  };
}

export interface AutocompleteConfig {
  enabled: boolean;
  activateOnTyping: boolean;
  minWordLength: number;
  maxResults: number;
  includeOpenTabs: boolean;
  languages: Record<string, Partial<AutocompleteLanguageConfig>>;
  customSnippets: Record<string, SnippetItem[]>;
}

export interface CustomShellProfile {
  id: string;
  name: string;
  path: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface TerminalConfig {
  /** Shell profile ID to use by default ('auto' picks the best detected shell) */
  defaultShell: string;
  fontFamily: string;
  fontSize: number;
  cursorBlink: boolean;
  scrollback: number;
  customProfiles: CustomShellProfile[];
}

export interface ExplorerConfig {
  showHidden: boolean;
  respectGitignore: boolean;
  excludePatterns: string[];
}

export interface EddyConfig {
  server: {
    port: number;
    openOnStart: boolean;
  };
  browser: BrowserConfig;
  editor: EditorConfig;
  autocomplete: AutocompleteConfig;
  terminal: TerminalConfig;
  explorer: ExplorerConfig;
}

export interface FileEntry {
  name: string;
  /** Relative POSIX-style path from workspace root */
  path: string;
  isDirectory: boolean;
  size?: number;
  mtimeMs?: number;
}

export interface FileReadResult {
  path: string;
  content: string;
  encoding: string;
  size: number;
  mtimeMs: number;
  isBinary: boolean;
}

export interface ShellProfile {
  id: string;
  name: string;
  path: string;
  args: string[];
  detected: boolean;
  isCustom?: boolean;
}

export interface TerminalSessionInfo {
  id: string;
  title: string;
  shellId: string;
  shellName: string;
  cwd: string;
  createdAt: number;
  exited: boolean;
  exitCode?: number;
}

export interface WorkspaceBootstrap {
  rootPath: string;
  workspaceName: string;
  initialFile?: string;
  platform: string;
  shells: ShellProfile[];
  terminals: TerminalSessionInfo[];
  config: EddyConfig;
  configPaths: {
    global: string;
    workspace: string;
  };
}

// WebSocket protocol
export type WsClientMessage =
  | { type: 'terminal:create'; requestId?: string; shellId?: string; title?: string; cols?: number; rows?: number; cwd?: string }
  | { type: 'terminal:input'; id: string; data: string }
  | { type: 'terminal:resize'; id: string; cols: number; rows: number }
  | { type: 'terminal:kill'; id: string }
  | { type: 'terminal:rename'; id: string; title: string }
  | { type: 'terminal:attach'; id: string };

export type WsServerMessage =
  | { type: 'terminal:created'; requestId?: string; session: TerminalSessionInfo }
  | { type: 'terminal:output'; id: string; data: string }
  | { type: 'terminal:buffer'; id: string; data: string }
  | { type: 'terminal:exit'; id: string; exitCode: number }
  | { type: 'terminal:list'; sessions: TerminalSessionInfo[] }
  | { type: 'terminal:error'; requestId?: string; id?: string; message: string }
  | { type: 'fs:change'; event: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'; path: string };
