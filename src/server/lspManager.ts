import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { WebSocket } from 'ws';
import type {
  DetectedLspServer,
  EddyConfig,
  LspCompletionItem,
  LspDiagnostic,
  LspLocation,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types.js';
import type { LspHandlerHooks } from './server.js';

interface LspCandidate {
  languageId: string;
  name: string;
  command: string;
  args: string[];
}

const KNOWN_LSP_CANDIDATES: LspCandidate[] = [
  { languageId: 'python', name: 'Pyright', command: 'pyright-langserver', args: ['--stdio'] },
  { languageId: 'python', name: 'BasedPyright', command: 'basedpyright-langserver', args: ['--stdio'] },
  { languageId: 'python', name: 'Python LSP (pylsp)', command: 'pylsp', args: [] },
  { languageId: 'typescript', name: 'TypeScript Language Server', command: 'typescript-language-server', args: ['--stdio'] },
  { languageId: 'javascript', name: 'TypeScript Language Server (JS)', command: 'typescript-language-server', args: ['--stdio'] },
  { languageId: 'csharp', name: 'csharp-ls', command: 'csharp-ls', args: [] },
  { languageId: 'csharp', name: 'OmniSharp', command: 'omnisharp', args: ['-lsp'] },
  { languageId: 'java', name: 'Eclipse JDT.LS', command: 'jdtls', args: [] },
  { languageId: 'html', name: 'VSCode HTML LS', command: 'vscode-html-language-server', args: ['--stdio'] },
  { languageId: 'css', name: 'VSCode CSS LS', command: 'vscode-css-language-server', args: ['--stdio'] },
  { languageId: 'json', name: 'VSCode JSON LS', command: 'vscode-json-language-server', args: ['--stdio'] },
  { languageId: 'xml', name: 'LemMinX XML LS', command: 'lemminx', args: [] },
  { languageId: 'sql', name: 'SQL Language Server', command: 'sql-language-server', args: ['up', '--method', 'stdio'] },
];

function resolveCommandInPath(cmd: string): string | null {
  if (!cmd) return null;
  if (path.isAbsolute(cmd)) {
    return fs.existsSync(cmd) ? cmd : null;
  }

  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const hasExt = /\.[a-z0-9]+$/i.test(cmd);
  const exts =
    process.platform === 'win32'
      ? hasExt
        ? ['']
        : ['.exe', '.cmd', '.bat', '']
      : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, cmd + ext);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return full;
        }
      } catch {
        // skip
      }
    }
  }
  return null;
}

export function detectInstalledLanguageServers(): DetectedLspServer[] {
  const seenLangs = new Set<string>();
  const results: DetectedLspServer[] = [];

  for (const cand of KNOWN_LSP_CANDIDATES) {
    const resolved = resolveCommandInPath(cand.command);
    if (resolved) {
      results.push({
        languageId: cand.languageId,
        name: cand.name,
        command: cand.command,
        args: cand.args,
        detected: true,
        resolvedPath: resolved,
      });
      seenLangs.add(cand.languageId);
    }
  }

  // Also list one default recommendation per major language even if not yet installed
  for (const cand of KNOWN_LSP_CANDIDATES) {
    if (!seenLangs.has(cand.languageId)) {
      seenLangs.add(cand.languageId);
      results.push({
        languageId: cand.languageId,
        name: cand.name,
        command: cand.command,
        args: cand.args,
        detected: false,
      });
    }
  }

  return results;
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class LspProcess {
  public readonly languageId: string;
  private proc: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private initializedPromise: Promise<void>;
  private onNotification: (method: string, params: unknown) => void;
  private onExitCb: () => void;

  constructor(
    languageId: string,
    command: string,
    args: string[],
    workspaceRoot: string,
    onNotification: (method: string, params: unknown) => void,
    onExitCb: () => void,
  ) {
    this.languageId = languageId;
    this.onNotification = onNotification;
    this.onExitCb = onExitCb;

    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    if (isWinBatch) {
      this.proc = spawn(process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', `"${command}" ${args.join(' ')}`], {
        cwd: workspaceRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
    } else {
      this.proc = spawn(command, args, {
        cwd: workspaceRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }

    this.proc.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk));
    this.proc.stderr.on('data', () => {
      // Keep stderr quiet unless debugging
    });

    this.proc.on('exit', () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`LSP server "${languageId}" exited`));
      }
      this.pending.clear();
      this.onExitCb();
    });

    this.proc.on('error', (err) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.onExitCb();
    });

    const rootUri = pathToFileURL(workspaceRoot).href;
    this.initializedPromise = this.request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'eddy', version: '0.1.0' },
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: path.basename(workspaceRoot) }],
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          completion: { completionItem: { snippetSupport: false } },
          hover: { contentFormat: ['plaintext', 'markdown'] },
          definition: { linkSupport: false },
          publishDiagnostics: {},
        },
      },
    }).then(() => {
      this.notify('initialized', {});
    });
  }

  public async waitReady(): Promise<void> {
    await this.initializedPromise;
  }

  private writeFrame(payload: Record<string, unknown>) {
    if (this.proc.killed || !this.proc.stdin.writable) return;
    const json = JSON.stringify({ jsonrpc: '2.0', ...payload });
    const body = Buffer.from(json, 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    this.proc.stdin.write(Buffer.concat([header, body]));
  }

  public notify(method: string, params: unknown) {
    this.writeFrame({ method, params });
  }

  public request(method: string, params: unknown, timeoutMs = 6000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request "${method}" timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.writeFrame({ id, method, params });
    });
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
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };

        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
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
        // Ignore malformed JSON frame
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
  private config: EddyConfig;
  private detectedServers: DetectedLspServer[];
  private processes = new Map<string, LspProcess>();
  private openedDocs = new Set<string>();
  private broadcast: ((msg: WsServerMessage) => void) | null = null;

  constructor(workspaceRoot: string, config: EddyConfig) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.config = config;
    this.detectedServers = detectInstalledLanguageServers();
  }

  public attachBroadcast(broadcast: (msg: WsServerMessage) => void) {
    this.broadcast = broadcast;
  }

  public updateConfig(config: EddyConfig) {
    this.config = config;
    // Stop any running LSP whose config was disabled
    for (const [langId, proc] of Array.from(this.processes.entries())) {
      const cfg = this.config.autocomplete.languages?.[langId]?.lsp;
      if (!cfg?.enabled) {
        proc.dispose();
        this.processes.delete(langId);
      }
    }
  }

  public getDetectedServers(): DetectedLspServer[] {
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

  private getLspConfig(languageId: string): { command: string; args: string[] } | null {
    const userLsp = this.config.autocomplete.languages?.[languageId]?.lsp;
    if (!userLsp?.enabled) return null;

    if (userLsp.command?.trim()) {
      const resolved = resolveCommandInPath(userLsp.command.trim());
      if (!resolved) return null;
      return { command: resolved, args: userLsp.args || [] };
    }

    const detected = this.detectedServers.find((s) => s.languageId === languageId && s.detected && s.resolvedPath);
    if (!detected?.resolvedPath) return null;
    return { command: detected.resolvedPath, args: detected.args };
  }

  private async ensureProcess(languageId: string): Promise<LspProcess | null> {
    const existing = this.processes.get(languageId);
    if (existing) {
      await existing.waitReady();
      return existing;
    }

    const spec = this.getLspConfig(languageId);
    if (!spec) return null;

    this.broadcast?.({ type: 'lsp:status', languageId, status: 'starting' });

    const proc = new LspProcess(
      languageId,
      spec.command,
      spec.args,
      this.workspaceRoot,
      (method, params) => this.handleNotification(method, params),
      () => {
        this.processes.delete(languageId);
        this.broadcast?.({ type: 'lsp:status', languageId, status: 'stopped' });
      },
    );

    this.processes.set(languageId, proc);
    try {
      await proc.waitReady();
      this.broadcast?.({ type: 'lsp:status', languageId, status: 'ready' });
      return proc;
    } catch (err) {
      this.processes.delete(languageId);
      proc.dispose();
      this.broadcast?.({
        type: 'lsp:status',
        languageId,
        status: 'error',
        message: (err as Error).message,
      });
      return null;
    }
  }

  private handleNotification(method: string, params: unknown) {
    if (method !== 'textDocument/publishDiagnostics' || !params || typeof params !== 'object') return;
    const p = params as {
      uri?: string;
      diagnostics?: Array<{
        range?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } };
        severity?: number;
        message?: string;
        source?: string;
      }>;
    };
    if (!p.uri) return;
    const relPath = this.fromFileUri(p.uri);
    if (!relPath) return;

    const sevMap: Record<number, LspDiagnostic['severity']> = {
      1: 'error',
      2: 'warning',
      3: 'info',
      4: 'hint',
    };

    const diagnostics: LspDiagnostic[] = (p.diagnostics || []).slice(0, 80).map((d) => ({
      line: (d.range?.start?.line ?? 0) + 1,
      col: (d.range?.start?.character ?? 0) + 1,
      endLine: (d.range?.end?.line ?? d.range?.start?.line ?? 0) + 1,
      endCol: (d.range?.end?.character ?? (d.range?.start?.character ?? 0) + 1) + 1,
      severity: sevMap[d.severity ?? 2] || 'warning',
      message: d.message || '',
      source: d.source,
    }));

    this.broadcast?.({ type: 'lsp:diagnostics', path: relPath, diagnostics });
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
      if (msg.type === 'lsp:open') {
        const proc = await this.ensureProcess(msg.languageId);
        if (!proc) return;
        const uri = this.toFileUri(msg.path);
        const key = `${msg.languageId}:${uri}`;
        if (!this.openedDocs.has(key)) {
          this.openedDocs.add(key);
          proc.notify('textDocument/didOpen', {
            textDocument: {
              uri,
              languageId: msg.languageId,
              version: msg.version,
              text: msg.text,
            },
          });
        }
      } else if (msg.type === 'lsp:change') {
        const proc = await this.ensureProcess(msg.languageId);
        if (!proc) return;
        const uri = this.toFileUri(msg.path);
        proc.notify('textDocument/didChange', {
          textDocument: { uri, version: msg.version },
          contentChanges: [{ text: msg.text }],
        });
      } else if (msg.type === 'lsp:save') {
        const proc = this.processes.get(msg.languageId);
        if (!proc) return;
        proc.notify('textDocument/didSave', {
          textDocument: { uri: this.toFileUri(msg.path) },
          text: msg.text,
        });
      } else if (msg.type === 'lsp:close') {
        const proc = this.processes.get(msg.languageId);
        const uri = this.toFileUri(msg.path);
        this.openedDocs.delete(`${msg.languageId}:${uri}`);
        proc?.notify('textDocument/didClose', { textDocument: { uri } });
      } else if (msg.type === 'lsp:completion') {
        const proc = await this.ensureProcess(msg.languageId);
        if (!proc) {
          send({ type: 'lsp:completionResult', requestId: msg.requestId, items: [] });
          return;
        }
        const raw = (await proc.request('textDocument/completion', {
          textDocument: { uri: this.toFileUri(msg.path) },
          position: { line: msg.line, character: msg.character },
        })) as
          | { items?: Array<Record<string, unknown>> }
          | Array<Record<string, unknown>>
          | null;

        const rawItems = Array.isArray(raw) ? raw : raw?.items || [];
        const items: LspCompletionItem[] = rawItems.slice(0, 60).map((it) => ({
          label: String(it.label || ''),
          detail: typeof it.detail === 'string' ? it.detail : undefined,
          documentation:
            typeof it.documentation === 'string'
              ? it.documentation
              : typeof (it.documentation as { value?: string } | undefined)?.value === 'string'
                ? (it.documentation as { value: string }).value
                : undefined,
          insertText: typeof it.insertText === 'string' ? it.insertText : undefined,
          kind: typeof it.kind === 'number' ? it.kind : undefined,
        }));
        send({ type: 'lsp:completionResult', requestId: msg.requestId, items });
      } else if (msg.type === 'lsp:hover') {
        const proc = await this.ensureProcess(msg.languageId);
        if (!proc) {
          send({ type: 'lsp:hoverResult', requestId: msg.requestId, contents: null });
          return;
        }
        const raw = (await proc.request('textDocument/hover', {
          textDocument: { uri: this.toFileUri(msg.path) },
          position: { line: msg.line, character: msg.character },
        })) as { contents?: unknown } | null;

        const text = formatHoverContents(raw?.contents);
        send({ type: 'lsp:hoverResult', requestId: msg.requestId, contents: text });
      } else if (msg.type === 'lsp:definition') {
        const proc = await this.ensureProcess(msg.languageId);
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
      }
    } catch {
      if ('requestId' in msg && msg.requestId) {
        if (msg.type === 'lsp:completion') {
          send({ type: 'lsp:completionResult', requestId: msg.requestId, items: [] });
        } else if (msg.type === 'lsp:hover') {
          send({ type: 'lsp:hoverResult', requestId: msg.requestId, contents: null });
        } else if (msg.type === 'lsp:definition') {
          send({ type: 'lsp:definitionResult', requestId: msg.requestId, locations: [] });
        }
      }
    }
  }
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
