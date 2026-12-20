import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { WebSocket } from 'ws';
import type {
  DetectedLspServer,
  EddyConfig,
  LspActivationMode,
  LspCodeAction,
  LspCompletionItem,
  LspDiagnostic,
  LspLocation,
  LspServerDefinition,
  LspSignatureHelp,
  LspTextEdit,
  PrivacyConfig,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types.js';
import { getManagedLspToolDirs } from './lspInstaller.js';
import { getPrivacyTelemetryEnv } from './privacyEnv.js';
import { discoverPythonEnvironments } from './pythonEnv.js';
import type { LspHandlerHooks } from './server.js';

export const BUILTIN_LSP_SERVERS: LspServerDefinition[] = [
  // C# (.NET) — Microsoft Roslyn LSP (default, Visual Studio 2026 engine: .sln/.slnx/.NET 5-11 + .NET Framework 4.x) + csharp-ls
  {
    id: 'roslyn',
    languageId: 'csharp',
    name: 'Microsoft Roslyn LSP',
    command: 'Microsoft.CodeAnalysis.LanguageServer',
    args: ['--stdio', '--logLevel=Warning', '--telemetryLevel=off', '--sourceGeneratorExecutionPreference=Automatic'],
    builtIn: true,
    installHint: 'Auto-detected from VS Code C# extension or: dotnet tool install -g roslyn-language-server',
  },
  {
    id: 'csharp-ls',
    languageId: 'csharp',
    name: 'csharp-ls',
    command: 'csharp-ls',
    args: [],
    builtIn: true,
    installHint: 'dotnet tool install -g csharp-ls',
  },
  // Python — 2 servers: Microsoft Pyright + Python LSP (pylsp)
  {
    id: 'pyright',
    languageId: 'python',
    name: 'Microsoft Pyright',
    command: 'pyright-langserver',
    args: ['--stdio'],
    builtIn: true,
    installHint: 'pip install pyright (or npm i -g pyright)',
  },
  {
    id: 'pylsp',
    languageId: 'python',
    name: 'Python LSP (pylsp)',
    command: 'pylsp',
    args: [],
    builtIn: true,
    installHint: 'pip install python-lsp-server',
  },
  // TypeScript & JavaScript
  {
    id: 'ts-ls',
    languageId: 'typescript',
    name: 'TypeScript Language Server',
    command: 'typescript-language-server',
    args: ['--stdio'],
    builtIn: true,
    installHint: 'npm i -g typescript typescript-language-server',
  },
  {
    id: 'js-ls',
    languageId: 'javascript',
    name: 'TypeScript Language Server (JS)',
    command: 'typescript-language-server',
    args: ['--stdio'],
    builtIn: true,
    installHint: 'npm i -g typescript typescript-language-server',
  },
  // HTML / CSS / JSON (Microsoft VS Code extracted servers)
  {
    id: 'vscode-html',
    languageId: 'html',
    name: 'Microsoft HTML LS',
    command: 'vscode-html-language-server',
    args: ['--stdio'],
    builtIn: true,
    installHint: 'npm i -g vscode-langservers-extracted',
  },
  {
    id: 'vscode-css',
    languageId: 'css',
    name: 'Microsoft CSS LS',
    command: 'vscode-css-language-server',
    args: ['--stdio'],
    builtIn: true,
    installHint: 'npm i -g vscode-langservers-extracted',
  },
  {
    id: 'vscode-json',
    languageId: 'json',
    name: 'Microsoft JSON LS',
    command: 'vscode-json-language-server',
    args: ['--stdio'],
    builtIn: true,
    installHint: 'npm i -g vscode-langservers-extracted',
  },
  // SQL
  {
    id: 'sql-ls',
    languageId: 'sql',
    name: 'SQL Language Server',
    command: 'sql-language-server',
    args: ['up', '--method', 'stdio'],
    builtIn: true,
    installHint: 'npm i -g sql-language-server',
  },
  // Java
  {
    id: 'jdtls',
    languageId: 'java',
    name: 'Eclipse JDT.LS',
    command: 'jdtls',
    args: [],
    builtIn: true,
    installHint: 'Install Eclipse JDT.LS + JDK 17+ and add jdtls to PATH',
  },
  // XML
  {
    id: 'lemminx',
    languageId: 'xml',
    name: 'Eclipse LemMinX XML',
    command: 'lemminx',
    args: [],
    builtIn: true,
    installHint: 'Install lemminx binary and add to PATH',
  },
  // PowerShell
  {
    id: 'pses',
    languageId: 'powershell',
    name: 'PowerShell Editor Services',
    command: 'PowerShellEditorServices',
    args: [],
    builtIn: true,
    installHint: 'Install PowerShellEditorServices and configure path in LSP Servers tab',
  },
];

function unwrapWindowsCmdShim(resolvedPath: string): string {
  if (process.platform !== 'win32' || !/\.cmd$/i.test(resolvedPath)) return resolvedPath;
  try {
    const content = fs.readFileSync(resolvedPath, 'utf8');
    // Unwrap .NET tool shims like: "%~dp0.store\...\roslyn-language-server.exe" %*
    const m = content.match(/"%~dp0([^"]+\.exe)"\s+%\*/i);
    if (m) {
      const targetExe = path.resolve(path.dirname(resolvedPath), m[1]);
      if (fs.existsSync(targetExe)) return targetExe;
    }
  } catch {
    // fallback to original .cmd
  }
  return resolvedPath;
}

/**
 * Discovers Microsoft's official Roslyn Language Server (the same compiler engine as Visual Studio 2026)
 * from installed VS Code / Cursor / Antigravity C# extensions or dotnet global tools.
 */
function findMicrosoftRoslynServer(): string | null {
  const home = os.homedir();
  const exeName = process.platform === 'win32'
    ? 'Microsoft.CodeAnalysis.LanguageServer.exe'
    : 'Microsoft.CodeAnalysis.LanguageServer';

  const extRoots = [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.vscode-insiders', 'extensions'),
    path.join(home, '.cursor', 'extensions'),
    path.join(home, '.antigravity', 'extensions'),
    ...(process.platform !== 'win32'
      ? [
          path.join(home, '.vscode-oss', 'extensions'),
          path.join(home, '.vscode-server', 'extensions'),
        ]
      : []),
  ];

  const candidates: string[] = [];
  for (const extRoot of extRoots) {
    try {
      if (!fs.existsSync(extRoot)) continue;
      const dirs = fs.readdirSync(extRoot, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory() || !/^ms-dotnettools\.csharp-/i.test(d.name)) continue;
        const binPaths =
          process.platform === 'win32'
            ? [
                path.join(extRoot, d.name, '.roslyn', exeName),
                path.join(extRoot, d.name, '.roslyn', 'roslyn-language-server.exe'),
                path.join(extRoot, d.name, '.roslyn', 'roslyn-language-server'),
              ]
            : [
                path.join(extRoot, d.name, '.roslyn', exeName),
                path.join(extRoot, d.name, '.roslyn', 'roslyn-language-server'),
              ];
        for (const p of binPaths) {
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            candidates.push(p);
            break;
          }
        }
      }
    } catch {
      // ignore unreadable extension directories
    }
  }

  if (candidates.length > 0) {
    // Prefer newest extension version (descending natural sort)
    candidates.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return candidates[0];
  }

  return null;
}

function resolveCommandInPath(cmd: string): string | null {
  if (!cmd) return null;
  const trimmed = cmd.trim();
  if (!trimmed) return null;

  if (path.isAbsolute(trimmed)) {
    try {
      return fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()
        ? unwrapWindowsCmdShim(trimmed)
        : null;
    } catch {
      return null;
    }
  }

  // Special auto-discovery for Microsoft Roslyn Language Server (extension bundle or global tool)
  if (trimmed === 'Microsoft.CodeAnalysis.LanguageServer' || trimmed === 'roslyn-language-server') {
    const extRoslyn = findMicrosoftRoslynServer();
    if (extRoslyn) return extRoslyn;
  }

  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const hasDir = (target: string) =>
    process.platform === 'win32'
      ? dirs.some((d) => d.toLowerCase() === target.toLowerCase())
      : dirs.includes(target);

  // Probe Eddy-managed isolated LSP installations (~/.eddy/tools/lsp/*) first so guided installs activate automatically
  for (const managedDir of getManagedLspToolDirs()) {
    if (!hasDir(managedDir)) {
      dirs.unshift(managedDir);
    }
  }

  // Also probe standard .NET global tools folder on Windows/Unix
  const dotnetTools = path.join(os.homedir(), '.dotnet', 'tools');
  if (!hasDir(dotnetTools)) {
    dirs.push(dotnetTools);
  }

  // On Linux/macOS, also probe ~/.local/bin (standard pip --user / pipx location)
  if (process.platform !== 'win32') {
    const localBin = path.join(os.homedir(), '.local', 'bin');
    if (!hasDir(localBin)) {
      dirs.push(localBin);
    }
  }

  const probeNames =
    trimmed === 'Microsoft.CodeAnalysis.LanguageServer'
      ? ['Microsoft.CodeAnalysis.LanguageServer', 'roslyn-language-server']
      : [trimmed];

  for (const name of probeNames) {
    const hasExt = /\.[a-z0-9]+$/i.test(name);
    const exts =
      process.platform === 'win32'
        ? hasExt
          ? ['']
          : ['.exe', '.cmd', '.bat', '']
        : [''];

    for (const dir of dirs) {
      for (const ext of exts) {
        const full = path.join(dir, name + ext);
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return unwrapWindowsCmdShim(full);
          }
        } catch {
          // skip
        }
      }
    }
  }
  return null;
}

export function detectInstalledLanguageServers(userServers: LspServerDefinition[] = []): DetectedLspServer[] {
  // Merge built-ins with user overrides/additions by id
  const mergedMap = new Map<string, LspServerDefinition>();
  for (const def of BUILTIN_LSP_SERVERS) {
    mergedMap.set(def.id, { ...def });
  }
  for (const custom of userServers) {
    if (!custom?.id || !custom?.languageId || !custom?.command) continue;
    const prev = mergedMap.get(custom.id);
    mergedMap.set(custom.id, {
      ...prev,
      ...custom,
      args: Array.isArray(custom.args) ? custom.args : [],
      builtIn: prev?.builtIn ?? false,
    });
  }

  const results: DetectedLspServer[] = [];
  for (const def of mergedMap.values()) {
    const resolved = resolveCommandInPath(def.command);
    results.push({
      ...def,
      detected: Boolean(resolved),
      resolvedPath: resolved || undefined,
    });
  }

  return results;
}

interface WorkspaceProjectContext {
  rootPath: string;
  dotnetSolutions: string[];
  dotnetProjects: string[];
  pythonExecutable: string | null;
  pythonVenvDir: string | null;
}

interface DotnetTarget {
  kind: 'solution' | 'project';
  key: string;
  solutionPath?: string;
  projectPaths?: string[];
}

function collectTransitiveProjectRefs(entryCsproj: string, maxDepth = 4): string[] {
  const visited = new Set<string>();
  const ordered: string[] = [];
  const visit = (projPath: string, depth: number) => {
    const resolved = path.resolve(projPath);
    const norm = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (visited.has(norm) || !fs.existsSync(resolved)) return;
    visited.add(norm);
    ordered.push(resolved);
    if (depth >= maxDepth) return;
    try {
      const xml = fs.readFileSync(resolved, 'utf8');
      const re = /<ProjectReference\s+[^>]*Include\s*=\s*["']([^"']+)["']/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(xml)) !== null) {
        const refRel = m[1].replace(/\\/g, path.sep);
        const refAbs = path.resolve(path.dirname(resolved), refRel);
        visit(refAbs, depth + 1);
      }
    } catch {
      // ignore unreadable csproj
    }
  };
  visit(entryCsproj, 0);
  return ordered;
}

function solutionReferencesCsproj(slnPath: string, csprojPath: string): boolean {
  try {
    const content = fs.readFileSync(slnPath, 'utf8').toLowerCase();
    const csprojName = path.basename(csprojPath).toLowerCase();
    return content.includes(csprojName);
  } catch {
    return false;
  }
}

/**
 * Resolves the exact .sln/.slnx (or .csproj + transitive ProjectReferences) owning a given .cs file.
 * Critical for Visual Studio-style monorepos containing dozens of solutions.
 */
function resolveDotnetTargetForFile(absFilePath: string, workspaceRoot: string): DotnetTarget | null {
  const rootNorm = process.platform === 'win32' ? path.resolve(workspaceRoot).toLowerCase() : path.resolve(workspaceRoot);
  let cur = path.dirname(path.resolve(absFilePath));
  let owningCsproj: string | null = null;

  // 1. Walk upward from the .cs file to find its enclosing .csproj
  while (true) {
    try {
      const entries = fs.readdirSync(cur, { withFileTypes: true });
      const csproj = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith('.csproj'));
      if (csproj) {
        owningCsproj = path.join(cur, csproj.name);
        break;
      }
    } catch {
      break;
    }
    const curNorm = process.platform === 'win32' ? cur.toLowerCase() : cur;
    if (curNorm === rootNorm) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  // 2. Walk upward from the owning .csproj (or file dir) to find the nearest .sln/.slnx referencing it
  let slnCur = owningCsproj ? path.dirname(owningCsproj) : path.dirname(path.resolve(absFilePath));
  let fallbackSln: string | null = null;
  while (true) {
    try {
      const entries = fs.readdirSync(slnCur, { withFileTypes: true });
      const slns = entries
        .filter((e) => e.isFile() && (e.name.toLowerCase().endsWith('.sln') || e.name.toLowerCase().endsWith('.slnx')))
        .map((e) => path.join(slnCur, e.name))
        .sort((a, b) => a.localeCompare(b));

      if (slns.length > 0) {
        if (owningCsproj) {
          const matching = slns.find((s) => solutionReferencesCsproj(s, owningCsproj!));
          if (matching) {
            return { kind: 'solution', key: `sln:${matching.toLowerCase()}`, solutionPath: matching };
          }
        }
        if (!fallbackSln) fallbackSln = slns[0];
      }
    } catch {
      break;
    }
    const curNorm = process.platform === 'win32' ? slnCur.toLowerCase() : slnCur;
    if (curNorm === rootNorm) break;
    const parent = path.dirname(slnCur);
    if (parent === slnCur) break;
    slnCur = parent;
  }

  if (owningCsproj) {
    const projects = collectTransitiveProjectRefs(owningCsproj);
    return { kind: 'project', key: `proj:${owningCsproj.toLowerCase()}`, projectPaths: projects };
  }
  if (fallbackSln) {
    return { kind: 'solution', key: `sln:${fallbackSln.toLowerCase()}`, solutionPath: fallbackSln };
  }
  return null;
}

function discoverProjectContext(workspaceRoot: string, configuredPythonPath = 'auto'): WorkspaceProjectContext {
  const dotnetSolutions: string[] = [];
  const dotnetProjects: string[] = [];
  const skipDirs = new Set(['node_modules', '.git', 'bin', 'obj', '.vs', '__pycache__', '.venv', 'venv', 'dist']);

  const scan = (dir: string, depth: number) => {
    if (depth > 4) return;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!skipDirs.has(d.name)) scan(full, depth + 1);
      } else if (d.isFile()) {
        const lower = d.name.toLowerCase();
        if (lower.endsWith('.sln') || lower.endsWith('.slnx')) {
          dotnetSolutions.push(full);
        } else if (lower.endsWith('.csproj')) {
          dotnetProjects.push(full);
        }
      }
    }
  };

  scan(workspaceRoot, 0);

  const { active } = discoverPythonEnvironments(workspaceRoot, configuredPythonPath);

  return {
    rootPath: workspaceRoot,
    dotnetSolutions,
    dotnetProjects,
    pythonExecutable: active?.pythonPath || null,
    pythonVenvDir: active?.venvDir || null,
  };
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class LspProcess {
  public readonly languageId: string;
  public readonly server: DetectedLspServer;
  public readonly isRoslyn: boolean;
  public triggerCharacters: string[] = ['.'];
  public signatureTriggerCharacters: string[] = ['(', ','];
  public supportsCompletionResolve = false;
  public supportsCodeActionResolve = false;
  public supportsPullDiagnostics = false;

  private proc: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private inflightByMethod = new Map<string, number>();
  private activeProgressTokens = new Set<string>();
  private projectInitPending = false;
  private loadedDotnetTargetKey: string | null = null;
  private indexingResolvers: Array<() => void> = [];
  private initializedPromise: Promise<void>;
  private projectCtx: WorkspaceProjectContext;
  private onNotification: (method: string, params: unknown) => void;
  private onExitCb: () => void;

  constructor(
    languageId: string,
    server: DetectedLspServer,
    command: string,
    args: string[],
    projectCtx: WorkspaceProjectContext,
    onNotification: (method: string, params: unknown) => void,
    onExitCb: () => void,
    initialDotnetTarget?: DotnetTarget | null,
    privacy?: PrivacyConfig,
  ) {
    this.languageId = languageId;
    this.server = server;
    this.projectCtx = projectCtx;
    this.onNotification = onNotification;
    this.onExitCb = onExitCb;
    this.isRoslyn =
      languageId === 'csharp' &&
      (server.id === 'roslyn' ||
        command.toLowerCase().includes('roslyn-language-server') ||
        command.toLowerCase().includes('microsoft.codeanalysis.languageserver'));

    const finalArgs = [...args];
    // Roslyn LSP requires --extensionLogDirectory and benefits from --clientProcessId & --telemetryLevel=off
    if (this.isRoslyn) {
      if (!finalArgs.some((a) => a === '--stdio')) finalArgs.push('--stdio');
      if (!finalArgs.some((a) => a.startsWith('--logLevel'))) finalArgs.push('--logLevel=Warning');
      if (!finalArgs.some((a) => a.startsWith('--telemetryLevel'))) finalArgs.push('--telemetryLevel=off');
      if (!finalArgs.some((a) => a.startsWith('--clientProcessId'))) finalArgs.push(`--clientProcessId=${process.pid}`);
      if (!finalArgs.some((a) => a.startsWith('--extensionLogDirectory'))) {
        const logDir = path.join(os.tmpdir(), 'eddy-roslyn-logs');
        try {
          fs.mkdirSync(logDir, { recursive: true });
        } catch {
          // ignore
        }
        finalArgs.push(`--extensionLogDirectory=${logDir}`);
      }
    }

    // Fast-path: unwrap pip's pyright-langserver.exe wrapper directly to Node.js + langserver.index.js (~10x faster boot!)
    let spawnBin = command;
    let spawnArgs = finalArgs;
    if (process.platform === 'win32' && /pyright-langserver\.exe$/i.test(command)) {
      const pyrightJs = path.resolve(
        path.dirname(command),
        '..',
        'Lib',
        'site-packages',
        'pyright',
        'dist',
        'langserver.index.js',
      );
      if (fs.existsSync(pyrightJs)) {
        spawnBin = process.execPath;
        spawnArgs = [pyrightJs, ...finalArgs];
      }
    }

    const privacyScope =
      languageId === 'csharp' ? 'dotnet' : languageId === 'powershell' ? 'powershell' : null;
    const lspEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(privacyScope ? getPrivacyTelemetryEnv(privacy, { scope: privacyScope }) : {}),
    };
    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(spawnBin);
    if (isWinBatch) {
      this.proc = spawn(process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', `"${spawnBin}" ${spawnArgs.join(' ')}`], {
        cwd: projectCtx.rootPath,
        env: lspEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
    } else {
      this.proc = spawn(spawnBin, spawnArgs, {
        cwd: projectCtx.rootPath,
        env: lspEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }

    this.proc.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk));
    this.proc.stderr.on('data', () => {
      // Keep stderr silent in normal mode
    });

    this.proc.on('exit', () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`LSP server "${server.name}" exited`));
      }
      this.pending.clear();
      this.onExitCb();
    });

    this.proc.stdin.on('error', () => {
      // ignore EPIPE on closed LSP stdin
    });

    this.proc.on('error', (err) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.onExitCb();
    });

    // Pick best root directory (prefer the exact solution directory for the initial C# file when known)
    let effectiveRoot = projectCtx.rootPath;
    if (languageId === 'csharp') {
      if (initialDotnetTarget?.solutionPath) {
        effectiveRoot = path.dirname(initialDotnetTarget.solutionPath);
      } else if (projectCtx.dotnetSolutions.length === 1) {
        effectiveRoot = path.dirname(projectCtx.dotnetSolutions[0]);
      }
    }
    const rootUri = pathToFileURL(effectiveRoot).href;

    this.initializedPromise = this.request(
      'initialize',
      {
        processId: process.pid,
        clientInfo: { name: 'eddy', version: '0.2.0' },
        rootPath: effectiveRoot,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: path.basename(effectiveRoot) }],
        capabilities: {
          workspace: {
            configuration: true,
            workspaceFolders: true,
            applyEdit: false,
            didChangeWatchedFiles: { dynamicRegistration: true },
          },
          window: {
            workDoneProgress: true,
          },
          textDocument: {
            synchronization: {
              dynamicRegistration: false,
              willSave: false,
              willSaveWaitUntil: false,
              didSave: true,
            },
            completion: {
              dynamicRegistration: false,
              contextSupport: true,
              completionItemKind: {
                valueSet: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25],
              },
              completionItem: {
                snippetSupport: true,
                commitCharactersSupport: true,
                documentationFormat: ['markdown', 'plaintext'],
                deprecatedSupport: true,
                preselectSupport: true,
                insertReplaceSupport: true,
                labelDetailsSupport: true,
                resolveSupport: {
                  properties: ['documentation', 'detail', 'additionalTextEdits'],
                },
              },
            },
            hover: {
              dynamicRegistration: false,
              contentFormat: ['markdown', 'plaintext'],
            },
            signatureHelp: {
              dynamicRegistration: false,
              contextSupport: true,
              signatureInformation: {
                documentationFormat: ['markdown', 'plaintext'],
                parameterInformation: { labelOffsetSupport: true },
                activeParameterSupport: true,
              },
            },
            definition: {
              dynamicRegistration: false,
              linkSupport: true,
            },
            codeAction: {
              dynamicRegistration: false,
              isPreferredSupport: true,
              resolveSupport: { properties: ['edit'] },
              codeActionLiteralSupport: {
                codeActionKind: {
                  valueSet: [
                    '',
                    'quickfix',
                    'refactor',
                    'refactor.extract',
                    'refactor.inline',
                    'refactor.rewrite',
                    'source',
                    'source.organizeImports',
                    'source.fixAll',
                  ],
                },
              },
            },
            diagnostic: {
              dynamicRegistration: false,
              relatedDocumentSupport: false,
            },
            publishDiagnostics: {
              relatedInformation: true,
              tagSupport: { valueSet: [1, 2] },
            },
          },
        },
      },
      30000,
    ).then((initRes) => {
      const caps = (initRes as { capabilities?: Record<string, unknown> } | null)?.capabilities;
      if (caps) {
        const compProvider = caps.completionProvider as
          | { triggerCharacters?: string[]; resolveProvider?: boolean }
          | undefined;
        if (Array.isArray(compProvider?.triggerCharacters) && compProvider.triggerCharacters.length > 0) {
          this.triggerCharacters = compProvider.triggerCharacters;
        }
        this.supportsCompletionResolve = Boolean(compProvider?.resolveProvider);

        const sigProvider = caps.signatureHelpProvider as { triggerCharacters?: string[] } | undefined;
        if (Array.isArray(sigProvider?.triggerCharacters) && sigProvider.triggerCharacters.length > 0) {
          this.signatureTriggerCharacters = sigProvider.triggerCharacters;
        }

        const caProvider = caps.codeActionProvider as { resolveProvider?: boolean } | boolean | undefined;
        this.supportsCodeActionResolve = typeof caProvider === 'object' && Boolean(caProvider?.resolveProvider);
        this.supportsPullDiagnostics = Boolean(caps.diagnosticProvider);
      }

      this.notify('initialized', {});

      // Push initial workspace settings (especially helpful for Pyright & Roslyn)
      if (languageId === 'python') {
        this.notify('workspace/didChangeConfiguration', {
          settings: this.buildPythonSettings(),
        });
      }

      // Microsoft Roslyn LSP expects explicit solution/open or project/open notification to load .NET references!
      if (this.isRoslyn) {
        const target =
          initialDotnetTarget ||
          (projectCtx.dotnetSolutions.length === 1
            ? {
                kind: 'solution' as const,
                key: `sln:${projectCtx.dotnetSolutions[0].toLowerCase()}`,
                solutionPath: projectCtx.dotnetSolutions[0],
              }
            : projectCtx.dotnetProjects.length > 0 && projectCtx.dotnetSolutions.length === 0
              ? {
                  kind: 'project' as const,
                  key: `proj:${projectCtx.dotnetProjects[0].toLowerCase()}`,
                  projectPaths: projectCtx.dotnetProjects,
                }
              : null);
        if (target) {
          this.openDotnetTarget(target);
        }
      }
    });
  }

  public openDotnetTarget(target: DotnetTarget): boolean {
    if (!this.isRoslyn) return false;
    if (this.loadedDotnetTargetKey === target.key) return false;
    this.loadedDotnetTargetKey = target.key;
    this.projectInitPending = true;
    if (target.kind === 'solution' && target.solutionPath) {
      this.notify('solution/open', {
        solution: pathToFileURL(target.solutionPath).href,
      });
      return true;
    }
    if (target.kind === 'project' && target.projectPaths?.length) {
      this.notify('project/open', {
        projects: target.projectPaths.map((p) => pathToFileURL(p).href),
      });
      return true;
    }
    this.projectInitPending = false;
    return false;
  }

  public markProjectInitComplete() {
    this.projectInitPending = false;
    if (this.activeProgressTokens.size === 0) {
      const list = this.indexingResolvers.splice(0);
      for (const r of list) r();
    }
  }

  private buildPythonSettings() {
    const pySettings: Record<string, unknown> = {
      analysis: {
        autoSearchPaths: true,
        useLibraryCodeForTypes: true,
        autoImportCompletions: true,
        diagnosticMode: 'openFilesOnly',
      },
    };
    if (this.projectCtx.pythonExecutable) {
      pySettings.pythonPath = this.projectCtx.pythonExecutable;
    }
    if (this.projectCtx.pythonVenvDir) {
      pySettings.venvPath = path.dirname(this.projectCtx.pythonVenvDir);
      pySettings.venv = path.basename(this.projectCtx.pythonVenvDir);
    }
    return { python: pySettings };
  }

  public async waitReady(): Promise<void> {
    await this.initializedPromise;
  }

  public hasActiveIndexing(): boolean {
    return this.activeProgressTokens.size > 0 || this.projectInitPending;
  }

  public trackProgress(token: string, kind: string, label = '') {
    if (kind === 'begin' || kind === 'report') {
      // Only gate completion on actual solution/project loading progress (ignore background lint/analyzer tokens)
      if (/load|carreg|project|projeto|solution|solu|restor|restaur/i.test(label)) {
        this.activeProgressTokens.add(token);
      }
    } else if (kind === 'end') {
      this.activeProgressTokens.delete(token);
      if (this.activeProgressTokens.size === 0 && !this.projectInitPending) {
        const list = this.indexingResolvers.splice(0);
        for (const r of list) r();
      }
    }
  }

  /** If the server is actively loading a project (.sln/.csproj), wait briefly so completion doesn't return empty */
  public waitIfIndexing(maxWaitMs = 8000): Promise<void> {
    if (!this.hasActiveIndexing()) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.indexingResolvers.indexOf(done);
        if (idx >= 0) this.indexingResolvers.splice(idx, 1);
        resolve();
      }, maxWaitMs);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.indexingResolvers.push(done);
    });
  }

  private writeFrame(payload: Record<string, unknown>) {
    if (this.proc.killed || this.proc.exitCode !== null || this.proc.stdin.destroyed || !this.proc.stdin.writable) return;
    const json = JSON.stringify({ jsonrpc: '2.0', ...payload });
    const body = Buffer.from(json, 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    this.proc.stdin.write(Buffer.concat([header, body]), () => {
      // ignore async EPIPE
    });
  }

  public notify(method: string, params: unknown) {
    this.writeFrame({ method, params });
  }

  public respond(id: number | string, result: unknown) {
    this.writeFrame({ id, result });
  }

  public cancelInflight(method: string) {
    const prevId = this.inflightByMethod.get(method);
    if (prevId !== undefined && this.pending.has(prevId)) {
      this.notify('$/cancelRequest', { id: prevId });
      const p = this.pending.get(prevId)!;
      this.pending.delete(prevId);
      clearTimeout(p.timer);
      p.resolve(null);
    }
    this.inflightByMethod.delete(method);
  }

  public request(
    method: string,
    params: unknown,
    timeoutMs = 12000,
    cancelPreviousSameMethod = false,
  ): Promise<unknown> {
    if (cancelPreviousSameMethod) {
      this.cancelInflight(method);
    }
    const id = this.nextId++;
    if (cancelPreviousSameMethod) {
      this.inflightByMethod.set(method, id);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.inflightByMethod.get(method) === id) this.inflightByMethod.delete(method);
        reject(new Error(`LSP request "${method}" timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (res) => {
          if (this.inflightByMethod.get(method) === id) this.inflightByMethod.delete(method);
          resolve(res);
        },
        reject: (err) => {
          if (this.inflightByMethod.get(method) === id) this.inflightByMethod.delete(method);
          reject(err);
        },
        timer,
      });
      this.writeFrame({ id, method, params });
    });
  }

  private handleServerRequest(id: number | string, method: string, params: unknown) {
    if (method === 'workspace/configuration') {
      const items = (params as { items?: Array<{ section?: string }> } | null)?.items || [];
      const pyCfg = this.buildPythonSettings();
      const result = items.map((item) => {
        const sec = item?.section || '';
        if (this.languageId === 'python') {
          if (sec === 'python') return pyCfg.python;
          if (sec === 'python.analysis') return (pyCfg.python as Record<string, unknown>).analysis;
          if (sec === '' || sec === 'pyright') return pyCfg;
        }
        // Visual Studio 2026-aligned Roslyn settings: unimported namespaces, reference assembly search, open-file analyzers
        if (this.isRoslyn) {
          if (sec.includes('dotnet_show_completion_items_from_unimported_namespaces')) return true;
          if (sec.includes('dotnet_show_name_completion_suggestions')) return true;
          if (sec.includes('dotnet_search_reference_assemblies')) return true;
          if (sec.includes('dotnet_provide_regex_completions')) return true;
          if (sec.includes('dotnet_analyzer_diagnostics_scope')) return 'openFiles';
          if (sec.includes('dotnet_compiler_diagnostics_scope')) return 'openFiles';
          if (sec.includes('dotnet_enable_references_code_lens')) return false;
        }
        return null;
      });
      this.respond(id, result);
      return;
    }

    if (
      method === 'client/registerCapability' ||
      method === 'client/unregisterCapability' ||
      method === 'window/workDoneProgress/create'
    ) {
      this.respond(id, null);
      return;
    }

    if (method === 'workspace/applyEdit') {
      this.respond(id, { applied: false });
      return;
    }

    this.respond(id, null);
  }

  private handleStdout(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;

      const headerStr = this.buffer.subarray(0, headerEnd).toString('ascii');
      const lenMatch = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!lenMatch) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = Number(lenMatch[1]);
      const messageStart = headerEnd + 4;
      const messageEnd = messageStart + contentLength;
      if (this.buffer.length < messageEnd) break;

      const jsonBuf = this.buffer.subarray(messageStart, messageEnd);
      this.buffer = this.buffer.subarray(messageEnd);

      try {
        const msg = JSON.parse(jsonBuf.toString('utf8')) as {
          id?: number | string;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };

        // Server-to-client request (has both id and method)
        if (msg.id !== undefined && msg.method) {
          this.handleServerRequest(msg.id, msg.method, msg.params);
        } else if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const pending = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(pending.timer);
          if (msg.error) {
            pending.reject(new Error(msg.error.message || 'LSP error'));
          } else {
            pending.resolve(msg.result);
          }
        } else if (msg.method) {
          this.onNotification(msg.method, msg.params);
        }
      } catch {
        // Ignore malformed frame
      }
    }
  }

  public dispose() {
    try {
      this.notify('exit', {});
      this.proc.kill();
    } catch {
      // ignore
    }
  }
}

export class LspManager {
  private readonly workspaceRoot: string;
  private readonly projectCtx: WorkspaceProjectContext;
  private config: EddyConfig;
  private detectedServers: DetectedLspServer[];
  private processes = new Map<string, LspProcess>();
  private openedDocs = new Map<string, { languageId: string; path: string; text: string; version: number }>();
  private rawDiagnosticsByPath = new Map<string, Array<Record<string, unknown>>>();
  private pullDiagTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private completionCache = new Map<string, Record<string, unknown>>();
  private codeActionCache = new Map<string, Record<string, unknown>>();
  private cacheSeq = 0;
  private broadcast: ((msg: WsServerMessage) => void) | null = null;

  constructor(workspaceRoot: string, config: EddyConfig) {
    this.workspaceRoot = workspaceRoot ? path.resolve(workspaceRoot) : '';
    this.projectCtx = this.workspaceRoot
      ? discoverProjectContext(this.workspaceRoot, config.python?.interpreterPath || 'auto')
      : {
          rootPath: '',
          dotnetSolutions: [],
          dotnetProjects: [],
          pythonExecutable: null,
          pythonVenvDir: null,
        };
    this.config = config;
    this.detectedServers = detectInstalledLanguageServers(config.lsp?.servers || []);
  }

  public refreshDetectedServers(): DetectedLspServer[] {
    this.detectedServers = detectInstalledLanguageServers(this.config.lsp?.servers || []);
    return this.detectedServers;
  }

  public attachBroadcast(broadcast: (msg: WsServerMessage) => void) {
    this.broadcast = broadcast;
  }

  public updateConfig(config: EddyConfig) {
    const prevConfig = this.config;
    this.config = config;
    this.detectedServers = detectInstalledLanguageServers(config.lsp?.servers || []);

    const prevPy = prevConfig.python?.interpreterPath || 'auto';
    const nextPy = config.python?.interpreterPath || 'auto';
    if (prevPy !== nextPy) {
      const { active } = discoverPythonEnvironments(this.workspaceRoot, nextPy);
      this.projectCtx.pythonExecutable = active?.pythonPath || null;
      this.projectCtx.pythonVenvDir = active?.venvDir || null;
      if (this.processes.has('python')) {
        this.stopLanguageServer('python');
      }
    }

    // Stop/restart any running server whose mode became 'off' or whose selected serverId changed
    for (const [langId, proc] of Array.from(this.processes.entries())) {
      const nextSpec = this.resolveActiveServer(langId);
      const prevLsp = prevConfig.autocomplete.languages?.[langId]?.lsp;
      const nextLsp = config.autocomplete.languages?.[langId]?.lsp;
      const serverChanged =
        !nextSpec ||
        nextSpec.server.id !== proc.server.id ||
        nextSpec.command !== proc.server.resolvedPath ||
        prevLsp?.serverId !== nextLsp?.serverId;

      if (serverChanged) {
        this.stopLanguageServer(langId);
      }
    }
  }

  public stopLanguageServer(languageId: string) {
    const proc = this.processes.get(languageId);
    if (proc) {
      proc.dispose();
      this.processes.delete(languageId);
    }
    for (const [key, doc] of Array.from(this.openedDocs.entries())) {
      if (doc.languageId === languageId) this.openedDocs.delete(key);
    }
    for (const [key, timer] of Array.from(this.pullDiagTimers.entries())) {
      if (key.startsWith(`${languageId}:`)) {
        clearTimeout(timer);
        this.pullDiagTimers.delete(key);
      }
    }
    this.broadcast?.({ type: 'lsp:status', languageId, status: 'stopped' });
  }

  public getDetectedServers(): DetectedLspServer[] {
    // Re-probe so newly added/installed paths reflect immediately
    this.detectedServers = detectInstalledLanguageServers(this.config.lsp?.servers || []);
    return this.detectedServers;
  }

  private toFileUri(relPath: string): string {
    const abs = path.resolve(this.workspaceRoot, relPath);
    return pathToFileURL(abs).href;
  }

  private fromFileUri(uri: string): string | null {
    try {
      const abs = fileURLToPath(uri);
      const rel = path.relative(this.workspaceRoot, abs);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      return rel.split(path.sep).join('/');
    } catch {
      return null;
    }
  }

  private getEffectiveMode(languageId: string): LspActivationMode {
    const userLsp = this.config.autocomplete.languages?.[languageId]?.lsp;
    if (userLsp?.mode) return userLsp.mode;
    if (typeof userLsp?.enabled === 'boolean') return userLsp.enabled ? 'on' : 'off';
    return this.config.autocomplete.defaultLspMode || 'auto';
  }

  private resolveActiveServer(languageId: string): { server: DetectedLspServer; command: string; args: string[] } | null {
    const mode = this.getEffectiveMode(languageId);
    if (mode === 'off') return null;

    const userLsp = this.config.autocomplete.languages?.[languageId]?.lsp;
    const serversForLang = this.detectedServers.filter((s) => s.languageId === languageId);

    // 1. Explicit serverId selected in the Autocomplete combobox
    if (userLsp?.serverId) {
      const chosen = serversForLang.find((s) => s.id === userLsp.serverId);
      if (chosen && chosen.detected && chosen.resolvedPath) {
        return { server: chosen, command: chosen.resolvedPath, args: chosen.args };
      }
    }

    // 2. Legacy explicit command override
    if (userLsp?.command?.trim()) {
      const resolved = resolveCommandInPath(userLsp.command.trim());
      if (resolved) {
        const knownMatch = serversForLang.find(
          (s) => s.command === userLsp.command?.trim() || s.resolvedPath === resolved,
        );
        return {
          server: knownMatch || {
            id: `custom-${languageId}`,
            languageId,
            name: path.basename(resolved),
            command: userLsp.command.trim(),
            args: userLsp.args || [],
            detected: true,
            resolvedPath: resolved,
          },
          command: resolved,
          args: knownMatch ? knownMatch.args : userLsp.args || [],
        };
      }
    }

    // 3. Auto-pick first installed server for this language (zero-config!)
    const firstDetected = serversForLang.find((s) => s.detected && s.resolvedPath);
    if (firstDetected && firstDetected.resolvedPath) {
      return { server: firstDetected, command: firstDetected.resolvedPath, args: firstDetected.args };
    }

    return null;
  }

  private async ensureProcess(languageId: string, contextFileRelPath?: string): Promise<LspProcess | null> {
    const targetForFile =
      languageId === 'csharp' && contextFileRelPath
        ? resolveDotnetTargetForFile(path.resolve(this.workspaceRoot, contextFileRelPath), this.workspaceRoot)
        : null;

    const existing = this.processes.get(languageId);
    if (existing) {
      await existing.waitReady();
      if (targetForFile && existing.isRoslyn && existing.openDotnetTarget(targetForFile)) {
        const label = targetForFile.solutionPath
          ? path.basename(targetForFile.solutionPath)
          : targetForFile.projectPaths?.[0]
            ? path.basename(targetForFile.projectPaths[0])
            : 'project';
        this.broadcast?.({
          type: 'lsp:status',
          languageId,
          serverId: existing.server.id,
          serverName: existing.server.name,
          status: 'indexing',
          message: `Loading ${label}...`,
        });
      }
      return existing;
    }

    const spec = this.resolveActiveServer(languageId);
    if (!spec) return null;

    this.broadcast?.({
      type: 'lsp:status',
      languageId,
      serverId: spec.server.id,
      serverName: spec.server.name,
      status: 'starting',
      message: `Starting ${spec.server.name}...`,
    });

    const proc = new LspProcess(
      languageId,
      spec.server,
      spec.command,
      spec.args,
      this.projectCtx,
      (method, params) => this.handleNotification(languageId, spec.server, method, params),
      () => {
        this.processes.delete(languageId);
        this.broadcast?.({
          type: 'lsp:status',
          languageId,
          serverId: spec.server.id,
          serverName: spec.server.name,
          status: 'stopped',
        });
      },
      targetForFile,
      this.config.privacy,
    );

    this.processes.set(languageId, proc);
    try {
      await proc.waitReady();
      this.broadcast?.({
        type: 'lsp:status',
        languageId,
        serverId: spec.server.id,
        serverName: spec.server.name,
        status: proc.hasActiveIndexing() ? 'indexing' : 'ready',
        message: proc.hasActiveIndexing() ? 'Loading .NET solution...' : undefined,
        triggerCharacters: proc.triggerCharacters,
        signatureTriggerCharacters: proc.signatureTriggerCharacters,
      });
      return proc;
    } catch (err) {
      this.processes.delete(languageId);
      proc.dispose();
      this.broadcast?.({
        type: 'lsp:status',
        languageId,
        serverId: spec.server.id,
        serverName: spec.server.name,
        status: 'error',
        message: (err as Error).message,
      });
      return null;
    }
  }

  private publishRawDiagnostics(relPath: string, rawList: Array<Record<string, unknown>>) {
    const rawDiags = rawList.slice(0, 120);
    this.rawDiagnosticsByPath.set(relPath, rawDiags);

    const sevMap: Record<number, LspDiagnostic['severity']> = {
      1: 'error',
      2: 'warning',
      3: 'info',
      4: 'hint',
    };

    const diagnostics: LspDiagnostic[] = rawDiags.map((raw) => {
      const d = raw as {
        range?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
        severity?: number;
        message?: string;
        source?: string;
        code?: string | number;
      };
      return {
        line: (d.range?.start?.line ?? 0) + 1,
        col: (d.range?.start?.character ?? 0) + 1,
        endLine: (d.range?.end?.line ?? d.range?.start?.line ?? 0) + 1,
        endCol: (d.range?.end?.character ?? (d.range?.start?.character ?? 0) + 1) + 1,
        severity: sevMap[d.severity ?? 2] || 'warning',
        message: d.message || '',
        source: d.source,
        code: d.code,
      };
    });

    this.broadcast?.({ type: 'lsp:diagnostics', path: relPath, diagnostics });
  }

  /**
   * LSP 3.17 Pull Diagnostics (`textDocument/diagnostic`) — required by Microsoft Roslyn LSP
   * so compiler errors, warnings, and Ctrl+. Quick Fix diagnostics match Visual Studio 2026!
   */
  private schedulePullDiagnostics(languageId: string, relPath: string, delayMs = 350) {
    const proc = this.processes.get(languageId);
    if (!proc || !proc.supportsPullDiagnostics) return;

    const timerKey = `${languageId}:${relPath}`;
    const prev = this.pullDiagTimers.get(timerKey);
    if (prev) clearTimeout(prev);

    const timer = setTimeout(() => {
      this.pullDiagTimers.delete(timerKey);
      const currentProc = this.processes.get(languageId);
      if (!currentProc || !currentProc.supportsPullDiagnostics) return;
      const uri = this.toFileUri(relPath);
      if (!this.openedDocs.has(`${languageId}:${uri}`)) return;
      void currentProc
        .request('textDocument/diagnostic', { textDocument: { uri } }, 15000, false)
        .then((res) => {
          const r = res as { items?: Array<Record<string, unknown>> } | null;
          if (r && Array.isArray(r.items)) {
            this.publishRawDiagnostics(relPath, r.items);
          }
        })
        .catch(() => {
          // ignore transient pull diagnostic cancellations while typing
        });
    }, delayMs);

    this.pullDiagTimers.set(timerKey, timer);
  }

  private handleNotification(
    languageId: string,
    server: DetectedLspServer,
    method: string,
    params: unknown,
  ) {
    // Microsoft Roslyn LSP signals full solution/project load via workspace/projectInitializationComplete
    if (method === 'workspace/projectInitializationComplete') {
      const proc = this.processes.get(languageId);
      if (proc) {
        proc.markProjectInitComplete();
        this.broadcast?.({
          type: 'lsp:status',
          languageId,
          serverId: server.id,
          serverName: server.name,
          status: 'ready',
          triggerCharacters: proc.triggerCharacters,
          signatureTriggerCharacters: proc.signatureTriggerCharacters,
        });
        // Pull fresh diagnostics for every open document of this language now that compilation is ready!
        for (const doc of this.openedDocs.values()) {
          if (doc.languageId === languageId) {
            this.schedulePullDiagnostics(languageId, doc.path, 80);
          }
        }
      }
      return;
    }

    if (method === '$/progress' && params && typeof params === 'object') {
      const p = params as { token?: string | number; value?: { kind?: string; title?: string; message?: string } };
      const val = p.value;
      if (!val) return;
      const proc = this.processes.get(languageId);
      const label = [val.title, val.message].filter(Boolean).join(': ');
      if (proc && p.token !== undefined && val.kind) {
        proc.trackProgress(String(p.token), val.kind, label);
      }
      if (val.kind === 'begin' || val.kind === 'report') {
        const msg = [val.title, val.message].filter(Boolean).join(': ');
        this.broadcast?.({
          type: 'lsp:status',
          languageId,
          serverId: server.id,
          serverName: server.name,
          status: 'indexing',
          message: msg || 'Indexing...',
        });
      } else if (val.kind === 'end') {
        if (proc?.hasActiveIndexing()) {
          return;
        }
        // After csharp-ls finishes loading .sln/.slnx, warm up Roslyn's semantic model & CompletionService once in the background
        // so the user's first `obj.` popup responds in milliseconds instead of waiting for cold Roslyn JIT/MEF compilation!
        if (languageId === 'csharp' && proc && /load|carreg|project|solution|workspace/i.test(label)) {
          const firstCsDoc = Array.from(this.openedDocs.values()).find((d) => d.languageId === 'csharp');
          if (firstCsDoc) {
            this.broadcast?.({
              type: 'lsp:status',
              languageId,
              serverId: server.id,
              serverName: server.name,
              status: 'indexing',
              message: 'Warming up C# IntelliSense...',
            });
            const uri = this.toFileUri(firstCsDoc.path);
            void proc
              .request(
                'textDocument/completion',
                { textDocument: { uri }, position: { line: 0, character: 0 }, context: { triggerKind: 1 } },
                20000,
                false,
              )
              .catch(() => null)
              .finally(() => {
                if (this.processes.get(languageId) === proc) {
                  this.broadcast?.({
                    type: 'lsp:status',
                    languageId,
                    serverId: server.id,
                    serverName: server.name,
                    status: 'ready',
                    triggerCharacters: proc.triggerCharacters,
                    signatureTriggerCharacters: proc.signatureTriggerCharacters,
                  });
                }
              });
            return;
          }
        }
        // After Roslyn finishes loading or restoring a solution, refresh pull diagnostics for all open docs!
        if (proc?.supportsPullDiagnostics) {
          for (const doc of this.openedDocs.values()) {
            if (doc.languageId === languageId) {
              this.schedulePullDiagnostics(languageId, doc.path, 150);
            }
          }
        }
        this.broadcast?.({
          type: 'lsp:status',
          languageId,
          serverId: server.id,
          serverName: server.name,
          status: 'ready',
          triggerCharacters: proc?.triggerCharacters,
          signatureTriggerCharacters: proc?.signatureTriggerCharacters,
        });
      }
      return;
    }

    if (method !== 'textDocument/publishDiagnostics' || !params || typeof params !== 'object') return;
    const p = params as {
      uri?: string;
      diagnostics?: Array<Record<string, unknown>>;
    };
    if (!p.uri) return;
    const relPath = this.fromFileUri(p.uri);
    if (!relPath) return;

    this.publishRawDiagnostics(relPath, p.diagnostics || []);
  }

  private normalizeCompletionItem(raw: Record<string, unknown>, canResolve: boolean): LspCompletionItem {
    const id = `ci-${++this.cacheSeq}`;
    if (this.completionCache.size > 400) {
      const firstKey = this.completionCache.keys().next().value;
      if (firstKey) this.completionCache.delete(firstKey);
    }
    this.completionCache.set(id, raw);

    const labelDetails = raw.labelDetails as { detail?: string; description?: string } | undefined;
    const doc = extractDocString(raw.documentation);
    const textEdit = parseTextEdit(raw.textEdit);
    const additionalTextEdits = Array.isArray(raw.additionalTextEdits)
      ? raw.additionalTextEdits.map(parseTextEdit).filter((e): e is LspTextEdit => Boolean(e))
      : undefined;

    return {
      id,
      label: String(raw.label || ''),
      labelDetail: typeof labelDetails?.detail === 'string' ? labelDetails.detail : undefined,
      labelDescription: typeof labelDetails?.description === 'string' ? labelDetails.description : undefined,
      detail: typeof raw.detail === 'string' ? raw.detail : undefined,
      documentation: doc,
      insertText: typeof raw.insertText === 'string' ? raw.insertText : undefined,
      insertTextFormat: typeof raw.insertTextFormat === 'number' ? raw.insertTextFormat : undefined,
      filterText: typeof raw.filterText === 'string' ? raw.filterText : undefined,
      sortText: typeof raw.sortText === 'string' ? raw.sortText : undefined,
      preselect: Boolean(raw.preselect),
      kind: typeof raw.kind === 'number' ? raw.kind : undefined,
      textEdit: textEdit || undefined,
      additionalTextEdits: additionalTextEdits?.length ? additionalTextEdits : undefined,
      canResolve,
    };
  }

  private normalizeCodeAction(raw: Record<string, unknown>, canResolve: boolean): LspCodeAction | null {
    const title = typeof raw.title === 'string' ? raw.title : '';
    if (!title) return null;

    const id = `ca-${++this.cacheSeq}`;
    if (this.codeActionCache.size > 200) {
      const firstKey = this.codeActionCache.keys().next().value;
      if (firstKey) this.codeActionCache.delete(firstKey);
    }
    this.codeActionCache.set(id, raw);

    const edits = this.parseWorkspaceEdit(raw.edit);
    const hasEdits = edits && Object.keys(edits).length > 0;
    const needsResolve = !hasEdits && canResolve;

    return {
      id,
      title,
      kind: typeof raw.kind === 'string' ? raw.kind : undefined,
      isPreferred: Boolean(raw.isPreferred),
      edits: hasEdits ? edits : undefined,
      needsResolve,
    };
  }

  private parseWorkspaceEdit(edit: unknown): Record<string, LspTextEdit[]> | undefined {
    if (!edit || typeof edit !== 'object') return undefined;
    const e = edit as {
      changes?: Record<string, Array<Record<string, unknown>>>;
      documentChanges?: Array<{ textDocument?: { uri?: string }; edits?: Array<Record<string, unknown>> }>;
    };

    const result: Record<string, LspTextEdit[]> = {};
    const addUriEdits = (uri: string, rawEdits: Array<Record<string, unknown>>) => {
      const rel = this.fromFileUri(uri);
      if (!rel) return;
      const parsed = rawEdits.map(parseTextEdit).filter((te): te is LspTextEdit => Boolean(te));
      if (parsed.length === 0) return;
      result[rel] = [...(result[rel] || []), ...parsed];
    };

    if (e.changes && typeof e.changes === 'object') {
      for (const [uri, list] of Object.entries(e.changes)) {
        if (Array.isArray(list)) addUriEdits(uri, list);
      }
    }
    if (Array.isArray(e.documentChanges)) {
      for (const dc of e.documentChanges) {
        if (dc?.textDocument?.uri && Array.isArray(dc.edits)) {
          addUriEdits(dc.textDocument.uri, dc.edits);
        }
      }
    }

    return Object.keys(result).length > 0 ? result : undefined;
  }

  public closeAll() {
    for (const proc of this.processes.values()) {
      proc.dispose();
    }
    this.processes.clear();
    this.openedDocs.clear();
  }

  public toServerHooks(): LspHandlerHooks {
    return {
      getDetectedServers: () => this.getDetectedServers(),
      onConfigChanged: (config) => this.updateConfig(config),
      closeAll: () => this.closeAll(),
      handleMessage: (_ws: WebSocket, msg: WsClientMessage, send: (payload: WsServerMessage) => void) => {
        void this.dispatchMessage(msg, send);
      },
    };
  }

  private async dispatchMessage(msg: WsClientMessage, send: (payload: WsServerMessage) => void) {
    try {
      if (msg.type === 'lsp:restart') {
        this.stopLanguageServer(msg.languageId);
        await this.ensureProcess(msg.languageId);
        return;
      }

      if (msg.type === 'lsp:open') {
        const proc = await this.ensureProcess(msg.languageId, msg.path);
        if (!proc) return;
        const uri = this.toFileUri(msg.path);
        const key = `${msg.languageId}:${uri}`;
        if (!this.openedDocs.has(key)) {
          this.openedDocs.set(key, {
            languageId: msg.languageId,
            path: msg.path,
            text: msg.text,
            version: msg.version,
          });
          proc.notify('textDocument/didOpen', {
            textDocument: {
              uri,
              languageId: msg.languageId,
              version: msg.version,
              text: msg.text,
            },
          });
          // Pull diagnostics for LSP 3.17 servers (Roslyn) once ready
          if (proc.supportsPullDiagnostics && !proc.hasActiveIndexing()) {
            this.schedulePullDiagnostics(msg.languageId, msg.path, 200);
          }
          // Silent background warm-up so Pyright parses typeshed before the user's first Ctrl+Space!
          if (msg.languageId === 'python') {
            proc
              .request('textDocument/hover', { textDocument: { uri }, position: { line: 0, character: 0 } }, 8000)
              .catch(() => {});
          }
        }
      } else if (msg.type === 'lsp:change') {
        const proc = await this.ensureProcess(msg.languageId, msg.path);
        if (!proc) return;
        const uri = this.toFileUri(msg.path);
        const key = `${msg.languageId}:${uri}`;
        if (!this.openedDocs.has(key)) {
          this.openedDocs.set(key, {
            languageId: msg.languageId,
            path: msg.path,
            text: msg.text,
            version: msg.version,
          });
          proc.notify('textDocument/didOpen', {
            textDocument: { uri, languageId: msg.languageId, version: msg.version, text: msg.text },
          });
        } else {
          this.openedDocs.set(key, {
            languageId: msg.languageId,
            path: msg.path,
            text: msg.text,
            version: msg.version,
          });
          proc.notify('textDocument/didChange', {
            textDocument: { uri, version: msg.version },
            contentChanges: [{ text: msg.text }],
          });
        }
        if (proc.supportsPullDiagnostics) {
          this.schedulePullDiagnostics(msg.languageId, msg.path, 450);
        }
      } else if (msg.type === 'lsp:save') {
        const proc = this.processes.get(msg.languageId);
        if (!proc) return;
        proc.notify('textDocument/didSave', {
          textDocument: { uri: this.toFileUri(msg.path) },
          text: msg.text,
        });
        if (proc.supportsPullDiagnostics) {
          this.schedulePullDiagnostics(msg.languageId, msg.path, 150);
        }
      } else if (msg.type === 'lsp:close') {
        const proc = this.processes.get(msg.languageId);
        const uri = this.toFileUri(msg.path);
        this.openedDocs.delete(`${msg.languageId}:${uri}`);
        this.rawDiagnosticsByPath.delete(msg.path);
        const timerKey = `${msg.languageId}:${msg.path}`;
        const t = this.pullDiagTimers.get(timerKey);
        if (t) {
          clearTimeout(t);
          this.pullDiagTimers.delete(timerKey);
        }
        proc?.notify('textDocument/didClose', { textDocument: { uri } });
      } else if (msg.type === 'lsp:completion') {
        const proc = await this.ensureProcess(msg.languageId, msg.path);
        if (!proc) {
          send({ type: 'lsp:completionResult', requestId: msg.requestId, items: [] });
          return;
        }
        // Wait briefly if project (.sln/.slnx/.csproj) is currently loading so we don't return empty prematurely
        await proc.waitIfIndexing(8000);
        const context: Record<string, unknown> = {
          triggerKind: msg.triggerKind ?? (msg.triggerCharacter ? 2 : 1),
        };
        if (msg.triggerCharacter) context.triggerCharacter = msg.triggerCharacter;

        const raw = (await proc.request(
          'textDocument/completion',
          {
            textDocument: { uri: this.toFileUri(msg.path) },
            position: { line: msg.line, character: msg.character },
            context,
          },
          15000,
          true, // Cancel stale in-flight completion request on the LSP server!
        )) as
          | { items?: Array<Record<string, unknown>>; isIncomplete?: boolean }
          | Array<Record<string, unknown>>
          | null;

        let rawItems = Array.isArray(raw) ? raw : raw?.items || [];
        const serverIncomplete = !Array.isArray(raw) ? Boolean(raw?.isIncomplete) : false;

        // Backend-side prefix filtering & VS Code ranking so huge Roslyn/Pyright lists don't flood WebSocket/DOM
        const prefixLower = (msg.prefix || '').trim().toLowerCase();
        const maxItems = Math.max(10, Math.min(150, msg.maxResults || 60));
        let truncated = false;

        if (prefixLower) {
          const scored: Array<{ raw: Record<string, unknown>; score: number; sortKey: string }> = [];
          for (const it of rawItems) {
            const label = String(it.filterText || it.label || '');
            const lower = label.toLowerCase();
            let score = -1;
            if (lower === prefixLower) {
              score = 300;
            } else if (lower.startsWith(prefixLower)) {
              score = 220;
            } else if (matchesCamelCase(label, prefixLower)) {
              score = 170;
            } else if (prefixLower.length >= 2 && lower.includes(prefixLower)) {
              score = 100;
            } else if (prefixLower.length >= 3) {
              // Fuzzy subsequence only for 3+ chars to avoid noisy false matches on short prefixes
              let qi = 0;
              for (let i = 0; i < lower.length && qi < prefixLower.length; i++) {
                if (lower[i] === prefixLower[qi]) qi++;
              }
              if (qi === prefixLower.length) score = 50;
            }
            if (score >= 0) {
              if (it.preselect) score += 500;
              scored.push({ raw: it, score, sortKey: String(it.sortText || label) });
            }
          }
          scored.sort((a, b) => b.score - a.score || a.sortKey.localeCompare(b.sortKey));
          truncated = scored.length > maxItems;
          rawItems = scored.slice(0, maxItems).map((s) => s.raw);
        } else {
          const sorted = [...rawItems].sort((a, b) => {
            if (Boolean(a.preselect) !== Boolean(b.preselect)) return a.preselect ? -1 : 1;
            return String(a.sortText || a.label || '').localeCompare(String(b.sortText || b.label || ''));
          });
          truncated = sorted.length > maxItems;
          rawItems = sorted.slice(0, maxItems);
        }

        const items = rawItems.map((it) =>
          this.normalizeCompletionItem(it, proc.supportsCompletionResolve),
        );
        send({
          type: 'lsp:completionResult',
          requestId: msg.requestId,
          items,
          isIncomplete: serverIncomplete || truncated,
        });
      } else if (msg.type === 'lsp:completionResolve') {
        const proc = this.processes.get(msg.languageId);
        const cachedRaw = this.completionCache.get(msg.itemId);
        if (!proc || !cachedRaw || !proc.supportsCompletionResolve) {
          send({ type: 'lsp:completionResolveResult', requestId: msg.requestId, item: null });
          return;
        }
        const resolved = (await proc.request('completionItem/resolve', cachedRaw, 4000)) as Record<
          string,
          unknown
        > | null;
        send({
          type: 'lsp:completionResolveResult',
          requestId: msg.requestId,
          item: resolved ? this.normalizeCompletionItem(resolved, false) : null,
        });
      } else if (msg.type === 'lsp:hover') {
        const proc = await this.ensureProcess(msg.languageId, msg.path);
        if (!proc) {
          send({ type: 'lsp:hoverResult', requestId: msg.requestId, contents: null });
          return;
        }
        const raw = (await proc.request(
          'textDocument/hover',
          {
            textDocument: { uri: this.toFileUri(msg.path) },
            position: { line: msg.line, character: msg.character },
          },
          6000,
          true,
        )) as { contents?: unknown } | null;

        send({
          type: 'lsp:hoverResult',
          requestId: msg.requestId,
          contents: formatHoverContents(raw?.contents),
        });
      } else if (msg.type === 'lsp:signatureHelp') {
        const proc = await this.ensureProcess(msg.languageId, msg.path);
        if (!proc) {
          send({ type: 'lsp:signatureHelpResult', requestId: msg.requestId, help: null });
          return;
        }
        const raw = (await proc.request('textDocument/signatureHelp', {
          textDocument: { uri: this.toFileUri(msg.path) },
          position: { line: msg.line, character: msg.character },
          context: msg.triggerCharacter
            ? { triggerKind: 2, triggerCharacter: msg.triggerCharacter, isRetrigger: false }
            : { triggerKind: 1, isRetrigger: false },
        })) as {
          signatures?: Array<{
            label?: string;
            documentation?: unknown;
            parameters?: Array<{ label?: string | [number, number]; documentation?: unknown }>;
          }>;
          activeSignature?: number;
          activeParameter?: number;
        } | null;

        if (!raw?.signatures?.length) {
          send({ type: 'lsp:signatureHelpResult', requestId: msg.requestId, help: null });
          return;
        }

        const help: LspSignatureHelp = {
          signatures: raw.signatures.map((s) => ({
            label: s.label || '',
            documentation: extractDocString(s.documentation),
            parameters: s.parameters?.map((p) => ({
              label: p.label ?? '',
              documentation: extractDocString(p.documentation),
            })),
          })),
          activeSignature: raw.activeSignature ?? 0,
          activeParameter: raw.activeParameter ?? 0,
        };
        send({ type: 'lsp:signatureHelpResult', requestId: msg.requestId, help });
      } else if (msg.type === 'lsp:definition') {
        const proc = await this.ensureProcess(msg.languageId, msg.path);
        if (!proc) {
          send({ type: 'lsp:definitionResult', requestId: msg.requestId, locations: [] });
          return;
        }
        const raw = await proc.request('textDocument/definition', {
          textDocument: { uri: this.toFileUri(msg.path) },
          position: { line: msg.line, character: msg.character },
        });
        const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
        const locations: LspLocation[] = [];
        for (const loc of list) {
          const item = loc as {
            uri?: string;
            targetUri?: string;
            range?: { start?: { line?: number; character?: number } };
            targetSelectionRange?: { start?: { line?: number; character?: number } };
          };
          const uri = item.uri || item.targetUri;
          const start = item.range?.start || item.targetSelectionRange?.start;
          if (!uri || !start) continue;
          const relPath = this.fromFileUri(uri);
          if (!relPath) continue;
          locations.push({
            path: relPath,
            line: (start.line ?? 0) + 1,
            column: (start.character ?? 0) + 1,
          });
        }
        send({ type: 'lsp:definitionResult', requestId: msg.requestId, locations });
      } else if (msg.type === 'lsp:codeAction') {
        const proc = await this.ensureProcess(msg.languageId, msg.path);
        if (!proc) {
          send({ type: 'lsp:codeActionResult', requestId: msg.requestId, actions: [] });
          return;
        }

        // Include overlapping diagnostics at cursor line/range so servers return exact Import/Using fixes!
        const allDiags = this.rawDiagnosticsByPath.get(msg.path) || [];
        const relevantDiags = allDiags.filter((d) => {
          const r = d.range as { start?: { line?: number }; end?: { line?: number } } | undefined;
          const sLine = r?.start?.line ?? -1;
          const eLine = r?.end?.line ?? sLine;
          return sLine <= msg.endLine && eLine >= msg.startLine;
        });

        const raw = (await proc.request('textDocument/codeAction', {
          textDocument: { uri: this.toFileUri(msg.path) },
          range: {
            start: { line: msg.startLine, character: msg.startChar },
            end: { line: msg.endLine, character: msg.endChar },
          },
          context: {
            diagnostics: relevantDiags,
            only: ['quickfix', 'source.organizeImports'],
          },
        })) as Array<Record<string, unknown>> | null;

        const actions = (Array.isArray(raw) ? raw : [])
          .map((a) => this.normalizeCodeAction(a, proc.supportsCodeActionResolve))
          .filter((a): a is LspCodeAction => Boolean(a));

        send({ type: 'lsp:codeActionResult', requestId: msg.requestId, actions });
      } else if (msg.type === 'lsp:codeActionResolve') {
        const proc = this.processes.get(msg.languageId);
        const cachedRaw = this.codeActionCache.get(msg.actionId);
        if (!proc || !cachedRaw || !proc.supportsCodeActionResolve) {
          send({ type: 'lsp:codeActionResolveResult', requestId: msg.requestId, action: null });
          return;
        }
        const resolved = (await proc.request('codeAction/resolve', cachedRaw, 5000)) as Record<
          string,
          unknown
        > | null;
        send({
          type: 'lsp:codeActionResolveResult',
          requestId: msg.requestId,
          action: resolved ? this.normalizeCodeAction(resolved, false) : null,
        });
      }
    } catch {
      if ('requestId' in msg && msg.requestId) {
        if (msg.type === 'lsp:completion') {
          send({ type: 'lsp:completionResult', requestId: msg.requestId, items: [] });
        } else if (msg.type === 'lsp:completionResolve') {
          send({ type: 'lsp:completionResolveResult', requestId: msg.requestId, item: null });
        } else if (msg.type === 'lsp:hover') {
          send({ type: 'lsp:hoverResult', requestId: msg.requestId, contents: null });
        } else if (msg.type === 'lsp:signatureHelp') {
          send({ type: 'lsp:signatureHelpResult', requestId: msg.requestId, help: null });
        } else if (msg.type === 'lsp:definition') {
          send({ type: 'lsp:definitionResult', requestId: msg.requestId, locations: [] });
        } else if (msg.type === 'lsp:codeAction') {
          send({ type: 'lsp:codeActionResult', requestId: msg.requestId, actions: [] });
        } else if (msg.type === 'lsp:codeActionResolve') {
          send({ type: 'lsp:codeActionResolveResult', requestId: msg.requestId, action: null });
        }
      }
    }
  }
}

function matchesCamelCase(label: string, prefixLower: string): boolean {
  if (prefixLower.length < 2) return false;
  let initials = '';
  for (let i = 0; i < label.length; i++) {
    const ch = label[i];
    if (i === 0 || (ch >= 'A' && ch <= 'Z') || (i > 0 && label[i - 1] === '_')) {
      initials += ch.toLowerCase();
    }
  }
  return initials.startsWith(prefixLower);
}

function parseTextEdit(raw: unknown): LspTextEdit | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as {
    newText?: unknown;
    range?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
    replace?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
  };
  const range = r.range || r.replace;
  if (typeof r.newText !== 'string' || !range?.start || !range?.end) return null;
  return {
    startLine: range.start.line ?? 0,
    startChar: range.start.character ?? 0,
    endLine: range.end.line ?? 0,
    endChar: range.end.character ?? 0,
    newText: r.newText,
  };
}

function extractDocString(doc: unknown): string | undefined {
  if (!doc) return undefined;
  if (typeof doc === 'string') return doc.trim() || undefined;
  if (typeof doc === 'object' && 'value' in doc) {
    const v = (doc as { value?: unknown }).value;
    return typeof v === 'string' ? v.trim() || undefined : undefined;
  }
  return undefined;
}

function formatHoverContents(contents: unknown): string | null {
  if (!contents) return null;
  if (typeof contents === 'string') return contents.trim() || null;
  if (Array.isArray(contents)) {
    const joined = contents
      .map((item) => formatHoverContents(item))
      .filter(Boolean)
      .join('\n\n');
    return joined || null;
  }
  if (typeof contents === 'object' && 'value' in contents) {
    const val = (contents as { value?: unknown }).value;
    return typeof val === 'string' ? val.trim() || null : null;
  }
  return null;
}
