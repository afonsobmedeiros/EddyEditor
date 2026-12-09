/**
 * Isolated Debug Module Shared Types (DAP + Launch Profiles + Settings).
 * To remove the Debug feature completely, delete src/shared/debugTypes.ts,
 * src/server/debug/, src/client/debug/, and their single-line hooks in cli.ts/server.ts/main.ts.
 */

export type DebugLanguageId = 'python' | 'csharp' | 'javascript' | 'typescript' | 'ruby' | string;

export interface DebugAdapterDefinition {
  id: string;
  languageId: DebugLanguageId;
  name: string;
  /** Transport used to talk DAP: 'stdio', 'tcp', or 'builtin-node' (native Node Inspector CDP bridge) */
  transport: 'stdio' | 'tcp' | 'builtin-node';
  command: string;
  args: string[];
  builtIn?: boolean;
  installHint?: string;
}

export interface DetectedDebugAdapter extends DebugAdapterDefinition {
  detected: boolean;
  resolvedPath?: string;
}

export interface DotnetWorkspaceInfo {
  hasDotnet: boolean;
  isModernDotnet: boolean;
  sampleProject?: string;
}

export interface NetcoredbgInstallResult {
  installedPath: string;
  installDir: string;
  version: string;
  assetName: string;
}

export type DebugIisMode = 'express' | 'attach-w3wp';
export type DebugIisHostingModel = 'inprocess' | 'outofprocess';

export interface DebugIisConfig {
  /** 'express' builds & launches IIS Express then attaches netcoredbg; 'attach-w3wp' attaches to Local IIS w3wp.exe */
  mode: DebugIisMode;
  /** ASP.NET Core hosting model for IIS Express (default: 'inprocess') */
  hostingModel?: DebugIisHostingModel;
  /** Local HTTP URL (defaults to Properties/launchSettings.json iisSettings.iisExpress.applicationUrl or auto port) */
  applicationUrl?: string;
  /** Optional HTTPS SSL port (from launchSettings.json iisSettings.iisExpress.sslPort) */
  sslPort?: number;
  /** Site name inside applicationhost.config */
  siteName?: string;
  /** Optional custom applicationhost.config path (auto-generated in temp dir when omitted) */
  configPath?: string;
  /** Optional custom iisexpress.exe path */
  iisExpressPath?: string;
  /** Local IIS Application Pool name for w3wp.exe auto-PID resolution when mode === 'attach-w3wp' */
  appPool?: string;
  /** Automatically open browser when IIS Express starts */
  launchBrowser?: boolean;
  /** Optional relative path appended to applicationUrl (e.g. 'swagger') */
  launchUrl?: string;
}

export interface IisWorkerProcessInfo {
  pid: number;
  name: string;
  appPool?: string;
  site?: string;
  commandLine: string;
}

export interface IisEnvironmentInfo {
  supported: boolean;
  iisExpressDetected: boolean;
  iisExpressPath?: string;
  hasAspNetCoreModuleV2: boolean;
  localIisDetected: boolean;
  processes: IisWorkerProcessInfo[];
}

export interface DebugLaunchProfile {
  id: string;
  name: string;
  /** Target language/adapter type: 'python' | 'csharp' | 'javascript' | 'typescript' | 'ruby' | 'auto' */
  type: DebugLanguageId;
  request: 'launch' | 'attach';
  /** Script, DLL, or project file (supports ${file}, ${workspaceFolder}, ${fileDirname}) */
  program?: string;
  /** Optional Python module (-m) or .NET project path (.csproj) */
  module?: string;
  /** CLI arguments passed to the debugged program */
  args?: string[];
  /** Working directory (defaults to ${workspaceFolder} or program directory) */
  cwd?: string;
  /** Environment variables injected into the debuggee */
  env?: Record<string, string>;
  /** Optional .env file path relative to workspace */
  envFile?: string;
  /** Optional shell command executed before launching (e.g. "dotnet build") */
  preLaunchTask?: string;
  /** Attach target host (default 127.0.0.1) */
  host?: string;
  /** Attach target TCP port */
  port?: number;
  /** Attach target process ID */
  processId?: number;
  /** Pause immediately at program entry */
  stopOnEntry?: boolean;
  /** Step only through user code (skip stdlib/framework internals when supported) */
  justMyCode?: boolean;
  /** Explicit adapter ID override from Debug Adapters table */
  adapterId?: string;
  /** Optional IIS Express / Local IIS (w3wp.exe) hosting configuration for .NET Web projects */
  iis?: DebugIisConfig;
  /** Extra adapter-specific raw DAP launch/attach properties */
  extraArgs?: Record<string, unknown>;
}

export interface DebugConfig {
  /** Master kill-switch: false completely disables and hides all Debug UI/hooks */
  enabled: boolean;
  /** Automatically open Debug Console when a debug session starts */
  openConsoleOnStart: boolean;
  /** Evaluate variables on hover while paused */
  hoverEvaluation: boolean;
  /** Default Just My Code behavior */
  justMyCode: boolean;
  /** Break on uncaught exceptions by default */
  breakOnUncaughtExceptions: boolean;
  /** Break on all raised exceptions */
  breakOnAllExceptions: boolean;
  /** Custom or overridden Debug Adapter definitions */
  adapters: DebugAdapterDefinition[];
}

export interface DebugBreakpoint {
  id: string;
  /** Relative POSIX path inside workspace (or absolute path) */
  path: string;
  /** 1-based line number */
  line: number;
  enabled: boolean;
  verified?: boolean;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
  message?: string;
}

export interface DebugStackFrame {
  id: number;
  name: string;
  /** Relative POSIX path if inside workspace, otherwise raw source path */
  path?: string;
  sourceName?: string;
  line: number;
  column: number;
}

export interface DebugThread {
  id: number;
  name: string;
}

export interface DebugScope {
  name: string;
  variablesReference: number;
  expensive?: boolean;
}

export interface DebugVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  evaluateName?: string;
}

export type DebugSessionState = 'idle' | 'starting' | 'running' | 'paused' | 'stopped' | 'error';

export interface DebugSessionSnapshot {
  state: DebugSessionState;
  sessionId?: string;
  profileName?: string;
  languageId?: string;
  adapterName?: string;
  activeThreadId?: number;
  activeFrameId?: number;
  pausedLocation?: {
    path: string;
    line: number;
    column: number;
    reason?: string;
    description?: string;
  };
  threads: DebugThread[];
  stackFrames: DebugStackFrame[];
  errorMessage?: string;
}

export type DebugWsClientMessage =
  | {
      type: 'debug:start';
      requestId?: string;
      profile?: DebugLaunchProfile;
      /** Active file path in editor (used for ${file} and Plug & Play auto-launch) */
      activeFile?: string;
      breakpoints?: DebugBreakpoint[];
    }
  | { type: 'debug:stop' }
  | { type: 'debug:restart'; activeFile?: string; breakpoints?: DebugBreakpoint[] }
  | { type: 'debug:continue'; threadId?: number }
  | { type: 'debug:pause'; threadId?: number }
  | { type: 'debug:next'; threadId?: number }
  | { type: 'debug:stepIn'; threadId?: number }
  | { type: 'debug:stepOut'; threadId?: number }
  | { type: 'debug:setBreakpoints'; path: string; breakpoints: DebugBreakpoint[] }
  | { type: 'debug:setExceptionBreakpoints'; uncaught: boolean; all: boolean }
  | { type: 'debug:selectFrame'; frameId: number }
  | { type: 'debug:scopes'; requestId: string; frameId: number }
  | { type: 'debug:variables'; requestId: string; variablesReference: number }
  | {
      type: 'debug:evaluate';
      requestId: string;
      expression: string;
      frameId?: number;
      context?: 'watch' | 'repl' | 'hover';
    };

export type DebugWsServerMessage =
  | { type: 'debug:state'; snapshot: DebugSessionSnapshot }
  | { type: 'debug:output'; category: 'console' | 'stdout' | 'stderr' | 'important'; text: string }
  | { type: 'debug:breakpointsUpdated'; path: string; breakpoints: DebugBreakpoint[] }
  | { type: 'debug:scopesResult'; requestId: string; scopes: DebugScope[] }
  | { type: 'debug:variablesResult'; requestId: string; variablesReference: number; variables: DebugVariable[] }
  | {
      type: 'debug:evaluateResult';
      requestId: string;
      result?: string;
      typeName?: string;
      variablesReference?: number;
      error?: string;
    }
  | { type: 'debug:error'; requestId?: string; message: string };
