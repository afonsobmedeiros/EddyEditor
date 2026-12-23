import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import type {
  AiChatMode,
  AiImageAttachment,
  AiSlashCommand,
  AiToolApprovalOption,
  AiToolCallRecord,
  AiToolKind,
  AiToolStatus,
  AiUsageInfo,
} from '../../shared/types.js';
import type { ApprovalDecision } from './agentRunner.js';
import { resolveExecutableOnPath } from './providers/cliAgent.js';
import { getChatSecretEnvMap } from './secrets.js';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export interface AcpPromptOptions {
  executable: string;
  workspaceRoot: string;
  model: string;
  prompt: string;
  images?: AiImageAttachment[];
  mode: AiChatMode;
  existingSessionId?: string;
  autoApproveEdits: boolean;
  autoApproveCommands: boolean;
  mcpServers?: Array<{ name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }>;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onThoughtDelta?: (chunk: string) => void;
  onToolUpdate: (tool: AiToolCallRecord) => void;
  onUsage?: (usage: AiUsageInfo) => void;
  onCommands?: (commands: AiSlashCommand[]) => void;
  requestApproval: (
    approvalId: string,
    tool: AiToolCallRecord,
    signal: AbortSignal,
  ) => Promise<ApprovalDecision>;
}

export interface AcpPromptResult {
  content: string;
  sessionId: string;
  toolCalls: AiToolCallRecord[];
}

function toRelativePosix(workspaceRoot: string, rawPath?: string): string | undefined {
  if (!rawPath) return undefined;
  let cleaned = rawPath.trim();
  // Antigravity ACP sometimes prefixes Windows paths with a leading slash: /C:/...
  if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(cleaned)) {
    cleaned = cleaned.slice(1);
  }
  const abs = path.resolve(cleaned);
  const root = path.resolve(workspaceRoot);
  const absLow = process.platform === 'win32' ? abs.toLowerCase() : abs;
  const rootLow = process.platform === 'win32' ? root.toLowerCase() : root;
  if (absLow.startsWith(rootLow + path.sep)) {
    return path.relative(root, abs).split(path.sep).join('/');
  }
  return cleaned;
}

function mapAcpKind(rawKind?: string, name?: string): AiToolKind {
  const k = (rawKind || '').toLowerCase();
  const n = (name || '').toLowerCase();
  if (k === 'read' || k === 'search' || n.includes('read') || n.includes('list') || n.includes('grep') || n.includes('view')) {
    return 'read';
  }
  if (k === 'edit' || k === 'write' || k === 'delete' || n.includes('edit') || n.includes('write') || n.includes('replace')) {
    return 'edit';
  }
  if (k === 'execute' || k === 'command' || n.includes('command') || n.includes('bash') || n.includes('shell')) {
    return 'execute';
  }
  return 'other';
}

function mapAcpStatus(rawStatus?: string): AiToolStatus {
  const s = (rawStatus || '').toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded') return 'completed';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'rejected' || s === 'cancelled' || s === 'denied') return 'rejected';
  return 'running';
}

function extractAcpText(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(extractAcpText).filter(Boolean).join('\n');
  }
  if (typeof content === 'object') {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (obj.content) return extractAcpText(obj.content);
  }
  return '';
}

function extractAcpDiff(content: unknown): string | undefined {
  if (!content || !Array.isArray(content)) return undefined;
  for (const item of content) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (rec.type === 'diff' && typeof rec.oldText === 'string' && typeof rec.newText === 'string') {
        const p = typeof rec.path === 'string' ? rec.path : 'file';
        return `--- a/${p}\n+++ b/${p}\n-${rec.oldText.slice(0, 600)}\n+${rec.newText.slice(0, 600)}`;
      }
    }
  }
  return undefined;
}

/**
 * Persistent bidirectional Agent Client Protocol (ACP) client over stdio (`agy acp --stdio`).
 * Keeps the Antigravity ACP server warm across turns, supports live tool cards,
 * model switching (`session/set_model`), session resume, cancellation (`session/cancel`),
 * and interactive `session/request_permission` approvals in Eddy's UI.
 */
export class AntigravityAcpClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private executablePath = '';
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private stdoutBuf = '';
  private rpcSeq = 1;
  private pendingRpcs = new Map<number, PendingRpc>();
  private knownSessions = new Set<string>();

  // Active turn hooks (ACP runs 1 prompt turn at a time per session)
  private activeTurn: {
    sessionId: string;
    workspaceRoot: string;
    mode: AiChatMode;
    autoApproveEdits: boolean;
    autoApproveCommands: boolean;
    signal: AbortSignal;
    text: string;
    thoughts: string;
    tools: Map<string, AiToolCallRecord>;
    onDelta: (chunk: string) => void;
    onThoughtDelta?: (chunk: string) => void;
    onToolUpdate: (tool: AiToolCallRecord) => void;
    onUsage?: (usage: AiUsageInfo) => void;
    onCommands?: (commands: AiSlashCommand[]) => void;
    requestApproval: AcpPromptOptions['requestApproval'];
  } | null = null;

  private async ensureStarted(rawExecutable: string, workspaceRoot: string): Promise<void> {
    const resolved = resolveExecutableOnPath(rawExecutable);
    if (!resolved) {
      throw new Error(`Antigravity CLI executable not found: "${rawExecutable}"`);
    }

    if (this.child && !this.child.killed && this.initialized && this.executablePath === resolved) {
      return;
    }

    if (this.initPromise && this.executablePath === resolved) {
      return this.initPromise;
    }

    this.dispose();
    this.executablePath = resolved;

    this.initPromise = (async () => {
      const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
      const child = spawn(resolved, ['acp', '--stdio'], {
        cwd: workspaceRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: isBatch,
        windowsHide: true,
        env: { ...process.env, ...getChatSecretEnvMap() },
      });
      this.child = child;
      this.stdoutBuf = '';
      child.stdin.on('error', () => {
        // ignore EPIPE on closed ACP stdin
      });

      child.stdout.on('data', (chunk: Buffer) => {
        this.handleStdout(chunk.toString('utf8'));
      });

      child.stderr.on('data', () => {
        // ACP server logs diagnostics on stderr; ignore noise
      });

      child.on('exit', () => {
        this.initialized = false;
        this.initPromise = null;
        this.knownSessions.clear();
        for (const [, p] of this.pendingRpcs) {
          p.reject(new Error('Antigravity ACP server exited unexpectedly.'));
        }
        this.pendingRpcs.clear();
      });

      await this.sendRequest('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
      });
      this.initialized = true;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  private sendRaw(payload: Record<string, unknown>) {
    if (!this.child || this.child.killed || this.child.exitCode !== null || this.child.stdin.destroyed || !this.child.stdin.writable) {
      throw new Error('Antigravity ACP server is not running.');
    }
    this.child.stdin.write(JSON.stringify(payload) + '\n', () => {
      // ignore async EPIPE
    });
  }

  private sendRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.rpcSeq++;
    return new Promise((resolve, reject) => {
      this.pendingRpcs.set(id, { resolve, reject });
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private sendNotification(method: string, params: Record<string, unknown>) {
    try {
      this.sendRaw({ jsonrpc: '2.0', method, params });
    } catch {
      // ignore notification send failures during shutdown
    }
  }

  private handleStdout(text: string) {
    this.stdoutBuf += text;
    let nl = this.stdoutBuf.indexOf('\n');
    while (nl !== -1) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line.startsWith('{')) {
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          this.dispatchRpcMessage(msg);
        } catch {
          // ignore malformed line
        }
      }
      nl = this.stdoutBuf.indexOf('\n');
    }
  }

  private dispatchRpcMessage(msg: Record<string, unknown>) {
    const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : undefined;
    const method = typeof msg.method === 'string' ? msg.method : undefined;

    // Response to one of our outgoing requests
    if (id !== undefined && !method && typeof id === 'number' && this.pendingRpcs.has(id)) {
      const pending = this.pendingRpcs.get(id)!;
      this.pendingRpcs.delete(id);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string; code?: number };
        pending.reject(new Error(errObj.message || `ACP error (${errObj.code ?? 'unknown'})`));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Incoming notification: session/update
    if (method === 'session/update' && msg.params && typeof msg.params === 'object') {
      this.handleSessionUpdate(msg.params as Record<string, unknown>);
      return;
    }

    // Incoming server->client request: session/request_permission
    if (method === 'session/request_permission' && id !== undefined && msg.params && typeof msg.params === 'object') {
      void this.handlePermissionRequest(id, msg.params as Record<string, unknown>);
    }
  }

  private handleSessionUpdate(params: Record<string, unknown>) {
    const turn = this.activeTurn;
    if (!turn) return;
    if (typeof params.sessionId === 'string' && params.sessionId !== turn.sessionId) return;

    const update = params.update as Record<string, unknown> | undefined;
    if (!update) return;
    const kind = String(update.sessionUpdate || '');

    if (kind === 'available_commands_update') {
      const raw = Array.isArray(update.availableCommands)
        ? (update.availableCommands as Array<{ name?: string; description?: string }>)
        : [];
      const cmds: AiSlashCommand[] = raw
        .filter((c) => typeof c.name === 'string' && c.name.trim())
        .map((c) => ({
          name: c.name!.trim().replace(/^\/+/, ''),
          description: (c.description || '').trim(),
          source: 'agent',
        }));
      if (cmds.length > 0) {
        turn.onCommands?.(cmds);
      }
      return;
    }

    if (kind === 'usage_update') {
      const used = typeof update.used === 'number' ? update.used : 0;
      const size = typeof update.size === 'number' ? update.size : undefined;
      if (used > 0 || size) {
        turn.onUsage?.({ usedTokens: used, contextLimit: size, estimated: false });
      }
      return;
    }

    if (kind === 'agent_thought_chunk') {
      const thought = extractAcpText(update.content);
      if (thought) {
        turn.thoughts += thought;
        turn.onThoughtDelta?.(thought);
      }
      return;
    }

    if (kind === 'agent_message_chunk') {
      const text = extractAcpText(update.content);
      if (text) {
        turn.text += text;
        turn.onDelta(text);
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolId = String(update.toolCallId || `acp-tool-${turn.tools.size + 1}`);
      const existing = turn.tools.get(toolId);
      const rawName = typeof update.name === 'string' ? update.name : existing?.name || 'tool';
      const rawTitle = typeof update.title === 'string' ? update.title : existing?.title || rawName;
      const locations = Array.isArray(update.locations)
        ? (update.locations as Array<{ path?: string }>)
        : [];
      const firstLoc = locations[0]?.path;
      const args =
        update.args && typeof update.args === 'object'
          ? (update.args as Record<string, unknown>)
          : update.rawInput && typeof update.rawInput === 'object'
            ? (update.rawInput as Record<string, unknown>)
            : existing?.args;

      const relPath =
        toRelativePosix(turn.workspaceRoot, firstLoc) ||
        (args && typeof args.Path === 'string' ? toRelativePosix(turn.workspaceRoot, args.Path) : undefined) ||
        (args && typeof args.path === 'string' ? toRelativePosix(turn.workspaceRoot, args.path) : undefined) ||
        existing?.filePath;

      const outputText =
        extractAcpText(update.content) ||
        (typeof update.rawOutput === 'string'
          ? update.rawOutput
          : update.rawOutput
            ? JSON.stringify(update.rawOutput).slice(0, 4000)
            : '') ||
        existing?.output;

      const diff = extractAcpDiff(update.content) || existing?.diff;

      const record: AiToolCallRecord = {
        id: toolId,
        name: rawName,
        title: rawTitle,
        kind: mapAcpKind(typeof update.kind === 'string' ? update.kind : undefined, rawName),
        status: mapAcpStatus(typeof update.status === 'string' ? update.status : existing?.status),
        args,
        filePath: relPath,
        diff,
        output: outputText ? outputText.slice(0, 12_000) : undefined,
      };
      turn.tools.set(toolId, record);
      turn.onToolUpdate({ ...record });
    }
  }

  private async handlePermissionRequest(rpcId: number | string, params: Record<string, unknown>) {
    const turn = this.activeTurn;
    const rawOptions = Array.isArray(params.options)
      ? (params.options as Array<{ optionId?: string; name?: string; kind?: string }>)
      : [];

    const mappedOptions: AiToolApprovalOption[] = rawOptions
      .filter((o) => o.optionId)
      .map((o) => {
        const k = (o.kind || '').toLowerCase();
        const optKind: AiToolApprovalOption['kind'] = k.includes('reject')
          ? 'reject'
          : k.includes('always')
            ? 'allow_always'
            : 'allow';
        return {
          id: o.optionId!,
          label: o.name || o.optionId!,
          kind: optKind,
        };
      });

    const allowOnceOpt = mappedOptions.find((o) => o.kind === 'allow') || mappedOptions[0];
    const allowAlwaysOpt = mappedOptions.find((o) => o.kind === 'allow_always') || allowOnceOpt;
    const rejectOpt = mappedOptions.find((o) => o.kind === 'reject') || mappedOptions[mappedOptions.length - 1];

    const respondWithOption = (optionId?: string) => {
      if (optionId) {
        this.sendRaw({
          jsonrpc: '2.0',
          id: rpcId,
          result: { outcome: { outcome: 'selected', optionId } },
        });
      } else {
        this.sendRaw({
          jsonrpc: '2.0',
          id: rpcId,
          result: { outcome: { outcome: 'cancelled' } },
        });
      }
    };

    if (!turn) {
      respondWithOption(rejectOpt?.id);
      return;
    }

    const tc = (params.toolCall && typeof params.toolCall === 'object'
      ? (params.toolCall as Record<string, unknown>)
      : {}) as Record<string, unknown>;

    const toolId = String(tc.toolCallId || `acp-perm-${Date.now().toString(36)}`);
    const rawName = typeof tc.name === 'string' ? tc.name : 'tool';
    const rawTitle = typeof tc.title === 'string' ? tc.title : `Permission requested: ${rawName}`;
    const toolKind = mapAcpKind(typeof tc.kind === 'string' ? tc.kind : undefined, rawName);

    // Ask mode: allow read-only tools automatically, reject edits/commands
    if (turn.mode === 'ask') {
      if (toolKind === 'read') {
        respondWithOption(allowOnceOpt?.id);
      } else {
        respondWithOption(rejectOpt?.id);
      }
      return;
    }

    // Agent mode: respect user's auto-approve settings
    if (toolKind === 'read') {
      respondWithOption(allowOnceOpt?.id);
      return;
    }
    if (toolKind === 'edit' && turn.autoApproveEdits) {
      respondWithOption(allowOnceOpt?.id);
      return;
    }
    if (toolKind === 'execute' && turn.autoApproveCommands) {
      respondWithOption(allowOnceOpt?.id);
      return;
    }

    // Otherwise prompt user interactively in Eddy's chat panel!
    const approvalId = `acp-appr-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const existing = turn.tools.get(toolId);
    const args =
      tc.rawInput && typeof tc.rawInput === 'object'
        ? (tc.rawInput as Record<string, unknown>)
        : existing?.args;

    const record: AiToolCallRecord = {
      ...(existing || {
        id: toolId,
        name: rawName,
        title: rawTitle,
        kind: toolKind,
        status: 'pending_approval',
      }),
      title: rawTitle,
      args,
      status: 'pending_approval',
      approvalId,
      approvalOptions:
        mappedOptions.length > 0
          ? mappedOptions
          : [
              { id: 'allow', label: 'Approve', kind: 'allow' },
              { id: 'reject', label: 'Reject', kind: 'reject' },
            ],
    };

    turn.tools.set(toolId, record);
    turn.onToolUpdate({ ...record });

    try {
      const decision = await turn.requestApproval(approvalId, { ...record }, turn.signal);
      record.approvalId = undefined;
      record.approvalOptions = undefined;

      if (decision.decision === 'reject') {
        record.status = 'rejected';
        record.error = 'Rejected by user';
        turn.onToolUpdate({ ...record });
        respondWithOption(decision.optionId || rejectOpt?.id);
      } else {
        record.status = 'running';
        turn.onToolUpdate({ ...record });
        const chosenId =
          decision.optionId ||
          (decision.decision === 'allow_always' ? allowAlwaysOpt?.id : allowOnceOpt?.id);
        respondWithOption(chosenId);
      }
    } catch {
      record.approvalId = undefined;
      record.approvalOptions = undefined;
      record.status = 'rejected';
      turn.onToolUpdate({ ...record });
      respondWithOption(undefined);
    }
  }

  public async runPrompt(opts: AcpPromptOptions): Promise<AcpPromptResult> {
    await this.ensureStarted(opts.executable, opts.workspaceRoot);

    let sessionId = opts.existingSessionId;
    const acpMcpServers = opts.mcpServers || [];
    if (sessionId && !this.knownSessions.has(sessionId)) {
      try {
        await this.sendRequest('session/load', {
          sessionId,
          cwd: opts.workspaceRoot,
          mcpServers: acpMcpServers,
        });
        this.knownSessions.add(sessionId);
      } catch {
        sessionId = undefined;
      }
    }

    if (!sessionId) {
      const sess = (await this.sendRequest('session/new', {
        cwd: opts.workspaceRoot,
        mcpServers: acpMcpServers,
      })) as { sessionId?: string };
      if (!sess?.sessionId) {
        throw new Error('Antigravity ACP server did not return a sessionId.');
      }
      sessionId = sess.sessionId;
      this.knownSessions.add(sessionId);
    }

    if (opts.model) {
      try {
        await this.sendRequest('session/set_model', {
          sessionId,
          modelId: opts.model,
        });
      } catch {
        // fallback to server default if model ID isn't selectable via set_model
      }
    }

    const tools = new Map<string, AiToolCallRecord>();
    this.activeTurn = {
      sessionId,
      workspaceRoot: opts.workspaceRoot,
      mode: opts.mode,
      autoApproveEdits: opts.autoApproveEdits,
      autoApproveCommands: opts.autoApproveCommands,
      signal: opts.signal,
      text: '',
      thoughts: '',
      tools,
      onDelta: opts.onDelta,
      onThoughtDelta: opts.onThoughtDelta,
      onToolUpdate: opts.onToolUpdate,
      onUsage: opts.onUsage,
      onCommands: opts.onCommands,
      requestApproval: opts.requestApproval,
    };

    const onAbort = () => {
      if (sessionId) {
        this.sendNotification('session/cancel', { sessionId });
      }
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const isSlashCmd = opts.prompt.trimStart().startsWith('/');
      const promptText =
        opts.mode === 'ask' && !isSlashCmd
          ? `[Ask Mode: Answer concisely without modifying files or running destructive commands.]\n\n${opts.prompt}`
          : opts.prompt;

      const promptBlocks: Array<Record<string, unknown>> = [];
      for (const img of opts.images || []) {
        promptBlocks.push({
          type: 'image',
          data: img.data,
          mimeType: img.mimeType || 'image/png',
        });
      }
      promptBlocks.push({ type: 'text', text: promptText });

      await this.sendRequest('session/prompt', {
        sessionId,
        prompt: promptBlocks,
      });

      return {
        content: (this.activeTurn?.text || '').trimEnd(),
        sessionId,
        toolCalls: Array.from(tools.values()),
      };
    } finally {
      opts.signal.removeEventListener('abort', onAbort);
      this.activeTurn = null;
    }
  }

  public dispose() {
    this.initialized = false;
    this.initPromise = null;
    this.knownSessions.clear();
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      if (process.platform === 'win32' && child.pid) {
        try {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } catch {
          try {
            child.kill();
          } catch {
            // ignore
          }
        }
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
  }
}
