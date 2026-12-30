import type {
  AiConfig,
  AiProfileStatus,
  AiStoragePaths,
  AiWsClientMessage,
  AiWsServerMessage,
} from './aiTypes.js';
import type {
  DebugConfig,
  DebugWsClientMessage,
  DebugWsServerMessage,
  DetectedDebugAdapter,
} from './debugTypes.js';
import type { JiraConfig } from './jiraTypes.js';
import type { PluginsConfig, PluginWsServerMessage } from './pluginTypes.js';
import type { UpdatesConfig } from './updateTypes.js';

export type * from './aiTypes.js';
export type * from './debugTypes.js';
export type * from './gitTypes.js';
export type * from './jiraTypes.js';
export type * from './pluginTypes.js';
export type * from './updateTypes.js';

export type BrowserMode = 'default' | 'custom' | 'none';

export type ThemeId = 'eddy-dark' | 'monokai' | 'vscode-dark' | 'gloom' | 'magic-python' | 'eddy-light';

export type UiLanguage = 'en' | 'pt-BR';

export type LspActivationMode = 'auto' | 'on' | 'off';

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
  language?: UiLanguage;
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

export interface LspServerDefinition {
  id: string;
  languageId: string;
  name: string;
  command: string;
  args: string[];
  builtIn?: boolean;
  installHint?: string;
}

export interface AutocompleteLanguageConfig {
  enabled: boolean;
  keywords: boolean;
  snippets: SnippetItem[];
  lsp?: {
    /** 'auto' activates detected LSP with zero config; 'on' forces active; 'off' disables LSP for this language */
    mode?: LspActivationMode;
    /** Legacy boolean flag supported for backward compatibility */
    enabled?: boolean;
    /** Selected server definition ID from the LSP registry */
    serverId?: string;
    /** Optional direct command override */
    command?: string;
    args?: string[];
  };
}

export interface AutocompleteConfig {
  enabled: boolean;
  activateOnTyping: boolean;
  minWordLength: number;
  maxResults: number;
  /** Apply LSP additionalTextEdits (auto-imports) on accepting completion. Default false (use Ctrl+. Quick Fix instead). */
  autoImportOnAccept: boolean;
  /** Default LSP mode for languages without an explicit override */
  defaultLspMode: LspActivationMode;
  languages: Record<string, Partial<AutocompleteLanguageConfig>>;
  customSnippets: Record<string, SnippetItem[]>;
}

export interface LspConfig {
  /** User-configured or overridden LSP server entries (editable in the Settings -> LSP Servers table) */
  servers: LspServerDefinition[];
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

export interface PythonConfig {
  /** 'auto' picks best workspace/poetry/system env; otherwise path to python executable or venv directory */
  interpreterPath: string;
  /** Inject selected virtual environment into newly created integrated terminals */
  activateInTerminal: boolean;
}

export interface PythonEnvironment {
  id: string;
  name: string;
  pythonPath: string;
  venvDir?: string;
  version?: string;
  source: 'workspace' | 'poetry' | 'conda' | 'pipenv' | 'pyenv' | 'system' | 'custom';
}

export interface ExplorerConfig {
  showHidden: boolean;
  /** On Windows, also treat common dot-prefixed paths (.venv, .env, .config, .git, .vscode, etc.) as hidden */
  hideCommonDotPaths?: boolean;
  /** Additional file/folder names or relative paths treated as hidden */
  extraHiddenPaths?: string[];
  respectGitignore: boolean;
  excludePatterns: string[];
}

export interface PrivacyConfig {
  /** Inject standard telemetry opt-out env vars (DO_NOT_TRACK, DOTNET_CLI_TELEMETRY_OPTOUT, POWERSHELL_TELEMETRY_OPTOUT, GH_TELEMETRY, GEMINI_TELEMETRY_ENABLED) into spawned third-party tools (default: true) */
  disableThirdPartyTelemetry: boolean;
  /** Also inject opt-out env vars (DISABLE_TELEMETRY, DISABLE_ERROR_REPORTING, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC) into third-party AI CLIs (default: false; may disable remote feature flags in some CLIs) */
  disableAiCliTelemetry: boolean;
}

export interface SecretsConfig {
  /** Per-language code injection templates for "Move string to Secrets" (uses {{KEY}} placeholder) */
  injectionTemplates: Record<string, string>;
}

export interface EnvVarEntry {
  key: string;
  source: 'vault:project' | 'vault:global' | '.env' | 'process.env';
  isSecret: boolean;
  /** Present only for non-secret entries; secrets are always masked as ***** until explicitly revealed locally */
  value?: string;
}

export interface EddyConfig {
  server: {
    port: number;
    openOnStart: boolean;
    /** Automatically shut down the local Eddy server when the last editor window closes (default: true) */
    shutdownOnClose?: boolean;
  };
  privacy?: PrivacyConfig;
  secrets?: SecretsConfig;
  updates?: UpdatesConfig;
  browser: BrowserConfig;
  editor: EditorConfig;
  autocomplete: AutocompleteConfig;
  lsp: LspConfig;
  python: PythonConfig;
  debug: DebugConfig;
  ai: AiConfig;
  git?: {
    ghostRepoEnabled?: boolean;
    showUntrackedWorktree?: boolean;
  };
  jira?: JiraConfig;
  plugins: PluginsConfig;
  terminal: TerminalConfig;
  explorer: ExplorerConfig;
}

export interface FileEntry {
  name: string;
  /** Relative POSIX-style path from workspace root */
  path: string;
  isDirectory: boolean;
  /** True when the entry is hidden (Windows Hidden attribute, common dot-path, or extraHiddenPaths) */
  isHidden?: boolean;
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

export interface DetectedLspServer extends LspServerDefinition {
  detected: boolean;
  resolvedPath?: string;
}

export interface LspTextEdit {
  startLine: number; // 0-based
  startChar: number; // 0-based
  endLine: number; // 0-based
  endChar: number; // 0-based
  newText: string;
}

export interface LspCompletionItem {
  id?: string;
  label: string;
  labelDetail?: string;
  labelDescription?: string;
  detail?: string;
  documentation?: string;
  insertText?: string;
  insertTextFormat?: number; // 1 = PlainText, 2 = Snippet
  filterText?: string;
  sortText?: string;
  preselect?: boolean;
  kind?: number;
  textEdit?: LspTextEdit;
  additionalTextEdits?: LspTextEdit[];
  canResolve?: boolean;
}

export interface LspCodeAction {
  id: string;
  title: string;
  kind?: string;
  isPreferred?: boolean;
  edits?: Record<string, LspTextEdit[]>;
  needsResolve?: boolean;
}

export interface LspSignatureHelp {
  signatures: Array<{
    label: string;
    documentation?: string;
    parameters?: Array<{
      label: string | [number, number];
      documentation?: string;
    }>;
  }>;
  activeSignature: number;
  activeParameter: number;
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
  code?: string | number;
}

export type MonorepoProjectEcosystem =
  | 'folder'
  | 'dotnet-sln'
  | 'dotnet-proj'
  | 'node'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'php'
  | 'ruby'
  | 'cpp';

export interface MonorepoProjectItem {
  id: string;
  name: string;
  ecosystem: MonorepoProjectEcosystem;
  badge: string;
  dirPath: string;
  relPath: string;
  projectFile?: string;
  projectFileName?: string;
  detail?: string;
  pinned?: boolean;
}

export interface MonorepoProjectsResponse {
  isGitRepo: boolean;
  repoRoot: string;
  repoName: string;
  currentRoot: string;
  activeSolutionPath?: string | null;
  projects: MonorepoProjectItem[];
}

export type DotnetProjectKind =
  | 'webapi'
  | 'web'
  | 'winforms'
  | 'wpf'
  | 'worker'
  | 'console'
  | 'test'
  | 'maui'
  | 'classlib'
  | 'unknown';

export interface ActiveSolutionProject {
  name: string;
  relPath: string;
  dirRelPath: string;
  projectFileName: string;
  exists: boolean;
  projectKind?: DotnetProjectKind;
  projectKindLabel?: string;
}

export interface ActiveSolutionView {
  name: string;
  slnPath: string;
  slnRelPath: string;
  projects: ActiveSolutionProject[];
}

export interface RecentWorkspaceEntry {
  path: string;
  name: string;
  lastOpenedAt: number;
  pinned?: boolean;
  exists?: boolean;
  isGitRepo?: boolean;
  gitBranch?: string;
  /** Distinguishes a .NET Solution (.sln/.slnx) from a regular workspace folder */
  kind?: 'folder' | 'solution';
  /** Full path to the .sln/.slnx file when kind === 'solution' */
  solutionPath?: string;
  /** Primary detected language/stack label (e.g. 'C# / .NET', 'TypeScript', 'Python') */
  language?: string;
  /** Normalized language/stack id for icon & badge styling */
  languageId?: string;
}

export interface ToolCapability {
  available: boolean;
  path?: string;
  version?: string;
}

export interface AiCliCapability {
  id: 'agy' | 'claude' | 'gemini' | 'codex';
  name: string;
  command: string;
  available: boolean;
  path?: string;
}

export interface EnvironmentCapabilities {
  git: ToolCapability;
  dotnet: ToolCapability;
  python: ToolCapability & { pipAvailable?: boolean };
  node: ToolCapability & { npmAvailable?: boolean; npmPath?: string };
  pwsh: ToolCapability;
  gh: ToolCapability;
  ruby: ToolCapability;
  aiClis: AiCliCapability[];
  hasAnyAiCli: boolean;
  telemetryToolsDetected: string[];
}

export type InstallableLspId = 'pyright' | 'pylsp' | 'roslyn' | 'csharp-ls' | 'ts-ls';

export interface LspInstallPlan {
  serverId: InstallableLspId;
  name: string;
  languageId: string;
  description: string;
  ecosystemBadge?: string;
  prerequisite: string;
  prerequisiteMet: boolean;
  prerequisiteDetail: string;
  installDir: string;
  packages: string[];
  commandPreview: string;
  officialUrl: string;
  manualSteps: string[];
}

export interface ToolInstallFailure {
  toolId: string;
  toolName: string;
  attemptedTarget: string;
  errorCode?: string;
  errorMessage: string;
  officialUrl: string;
  manualSteps: string[];
  os: string;
  arch: string;
  aiAssistantPrompt: string;
  canUseAiAssistant: boolean;
  detectedAiClis: AiCliCapability[];
}

export interface WorkspaceBootstrap {
  hasWorkspace: boolean;
  version?: string;
  rootPath: string;
  workspaceName: string;
  repoRoot?: string;
  repoName?: string;
  activeSolution?: ActiveSolutionView | null;
  initialFile?: string;
  platform: string;
  isElevated?: boolean;
  /** Present when Eddy server is running natively inside a WSL Linux distribution (e.g. "Ubuntu") */
  wslDistro?: string;
  /** Optional remote environment label (e.g. SSH host or container) for bottom-left status indicator */
  remoteLabel?: string;
  capabilities?: EnvironmentCapabilities;
  recentWorkspaces?: RecentWorkspaceEntry[];
  defaultCloneDir?: string;
  shells: ShellProfile[];
  terminals: TerminalSessionInfo[];
  lspServers: DetectedLspServer[];
  debugAdapters?: DetectedDebugAdapter[];
  aiProfiles?: AiProfileStatus[];
  aiStoragePaths?: AiStoragePaths;
  pythonEnvs: PythonEnvironment[];
  activePythonEnv: PythonEnvironment | null;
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
  | { type: 'lsp:restart'; languageId: string }
  | { type: 'lsp:completion'; requestId: string; languageId: string; path: string; line: number; character: number; prefix?: string; maxResults?: number; triggerCharacter?: string; triggerKind?: number }
  | { type: 'lsp:completionResolve'; requestId: string; languageId: string; itemId: string }
  | { type: 'lsp:hover'; requestId: string; languageId: string; path: string; line: number; character: number }
  | { type: 'lsp:definition'; requestId: string; languageId: string; path: string; line: number; character: number }
  | { type: 'lsp:signatureHelp'; requestId: string; languageId: string; path: string; line: number; character: number; triggerCharacter?: string }
  | { type: 'lsp:codeAction'; requestId: string; languageId: string; path: string; startLine: number; startChar: number; endLine: number; endChar: number }
  | { type: 'lsp:codeActionResolve'; requestId: string; languageId: string; actionId: string }
  | DebugWsClientMessage
  | AiWsClientMessage;

export type WsServerMessage =
  | { type: 'instance:openFile'; path: string }
  | { type: 'terminal:created'; requestId?: string; session: TerminalSessionInfo }
  | { type: 'terminal:output'; id: string; data: string }
  | { type: 'terminal:buffer'; id: string; data: string }
  | { type: 'terminal:exit'; id: string; exitCode: number }
  | { type: 'terminal:list'; sessions: TerminalSessionInfo[] }
  | { type: 'terminal:error'; requestId?: string; id?: string; message: string }
  | { type: 'fs:change'; event: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'; path: string }
  | { type: 'lsp:completionResult'; requestId: string; items: LspCompletionItem[]; isIncomplete?: boolean }
  | { type: 'lsp:completionResolveResult'; requestId: string; item: LspCompletionItem | null }
  | { type: 'lsp:hoverResult'; requestId: string; contents: string | null }
  | { type: 'lsp:definitionResult'; requestId: string; locations: LspLocation[] }
  | { type: 'lsp:signatureHelpResult'; requestId: string; help: LspSignatureHelp | null }
  | { type: 'lsp:codeActionResult'; requestId: string; actions: LspCodeAction[] }
  | { type: 'lsp:codeActionResolveResult'; requestId: string; action: LspCodeAction | null }
  | { type: 'lsp:diagnostics'; path: string; diagnostics: LspDiagnostic[] }
  | {
      type: 'lsp:status';
      languageId: string;
      serverId?: string;
      serverName?: string;
      status: 'starting' | 'indexing' | 'ready' | 'stopped' | 'error';
      message?: string;
      triggerCharacters?: string[];
      signatureTriggerCharacters?: string[];
    }
  | DebugWsServerMessage
  | AiWsServerMessage
  | PluginWsServerMessage;
