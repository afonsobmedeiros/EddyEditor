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

export interface DetectedLspServer {
  languageId: string;
  name: string;
  command: string;
  args: string[];
  detected: boolean;
  resolvedPath?: string;
}

export interface LspCompletionItem {
  label: string;
  detail?: string;
  documentation?: string;
  insertText?: string;
  kind?: number;
}

export interface LspLocation {
  path: string;
  line: number; // 1-based
  column: number; // 1-based
}

export interface LspDiagnostic {
  line: number; // 1-based
  col: number; // 1-based
  endLine: number; // 1-based
  endCol: number; // 1-based
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
}

export interface WorkspaceBootstrap {
  rootPath: string;
  workspaceName: string;
  initialFile?: string;
  platform: string;
  shells: ShellProfile[];
  terminals: TerminalSessionInfo[];
  lspServers: DetectedLspServer[];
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
  | { type: 'terminal:attach'; id: string }
  | { type: 'lsp:open'; languageId: string; path: string; text: string; version: number }
  | { type: 'lsp:change'; languageId: string; path: string; text: string; version: number }
  | { type: 'lsp:save'; languageId: string; path: string; text?: string }
  | { type: 'lsp:close'; languageId: string; path: string }
  | { type: 'lsp:completion'; requestId: string; languageId: string; path: string; line: number; character: number }
  | { type: 'lsp:hover'; requestId: string; languageId: string; path: string; line: number; character: number }
  | { type: 'lsp:definition'; requestId: string; languageId: string; path: string; line: number; character: number };

export type WsServerMessage =
  | { type: 'terminal:created'; requestId?: string; session: TerminalSessionInfo }
  | { type: 'terminal:output'; id: string; data: string }
  | { type: 'terminal:buffer'; id: string; data: string }
  | { type: 'terminal:exit'; id: string; exitCode: number }
  | { type: 'terminal:list'; sessions: TerminalSessionInfo[] }
  | { type: 'terminal:error'; requestId?: string; id?: string; message: string }
  | { type: 'fs:change'; event: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'; path: string }
  | { type: 'lsp:completionResult'; requestId: string; items: LspCompletionItem[] }
  | { type: 'lsp:hoverResult'; requestId: string; contents: string | null }
  | { type: 'lsp:definitionResult'; requestId: string; locations: LspLocation[] }
  | { type: 'lsp:diagnostics'; path: string; diagnostics: LspDiagnostic[] }
  | { type: 'lsp:status'; languageId: string; status: 'starting' | 'ready' | 'stopped' | 'error'; message?: string };
