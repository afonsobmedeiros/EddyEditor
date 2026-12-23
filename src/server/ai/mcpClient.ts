import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AiMcpServerConfig, AiMcpServerStatus } from '../../shared/types.js';
import { resolveExecutableOnPath } from './providers/cliAgent.js';
import type { AgentToolSchema, ToolExecutionResult } from './toolRegistry.js';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface RawMcpTool {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, { type?: string; description?: string }>;
    required?: string[];
  };
}

export interface ExposedMcpTool {
  namespacedName: string;
  serverId: string;
  serverName: string;
  originalName: string;
  schema: AgentToolSchema;
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'mcp'
  );
}

function killTree(child: ChildProcessWithoutNullStreams) {
  if (process.platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      return;
    } catch {
      // fall through
    }
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
}

class McpStdioConnection {
  public readonly config: AiMcpServerConfig;
  private readonly workspaceRoot: string;
  private child: ChildProcessWithoutNullStreams | null = null;
  private rpcSeq = 1;
  private pending = new Map<number, PendingRpc>();
  private stdoutBuf = '';
  private tools: RawMcpTool[] = [];
  public status: 'idle' | 'connected' | 'error' = 'idle';
  public lastError?: string;

  constructor(config: AiMcpServerConfig, workspaceRoot: string) {
    this.config = config;
    this.workspaceRoot = workspaceRoot;
  }

  public getTools(): RawMcpTool[] {
    return this.tools;
  }

  public async connect(): Promise<void> {
    if (this.status === 'connected' && this.child && !this.child.killed) {
      return;
    }
    this.dispose();

    const resolved = resolveExecutableOnPath(this.config.command) || this.config.command.trim();
    if (!resolved) {
      this.status = 'error';
      this.lastError = 'MCP server command is empty';
      throw new Error(this.lastError);
    }

    const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
    const child = spawn(resolved, this.config.args || [], {
      cwd: this.workspaceRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: isBatch,
      windowsHide: true,
      env: { ...process.env, ...(this.config.env || {}) },
    });
    this.child = child;
    this.stdoutBuf = '';
    child.stdin.on('error', () => {
      // ignore EPIPE on closed MCP stdin
    });

    child.stdout.on('data', (chunk: Buffer) => {
      this.handleStdout(chunk.toString('utf8'));
    });
    child.stderr.on('data', () => {
      // ignore MCP stderr diagnostics
    });
    child.on('error', (err) => {
      this.status = 'error';
      this.lastError = err.message;
      this.rejectAll(err);
    });
    child.on('exit', (code) => {
      if (this.status === 'connected') {
        this.status = 'idle';
      }
      this.rejectAll(new Error(`MCP server "${this.config.name}" exited (code ${code ?? -1})`));
    });

    try {
      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'eddy-editor', version: '0.1.0-beta.1' },
      });
      this.notify('notifications/initialized', {});

      const listRes = (await this.request('tools/list', {})) as { tools?: RawMcpTool[] };
      this.tools = Array.isArray(listRes?.tools) ? listRes.tools.filter((t) => Boolean(t?.name)) : [];
      this.status = 'connected';
      this.lastError = undefined;
    } catch (err) {
      this.status = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      this.dispose();
      throw err;
    }
  }

  public async callTool(
    toolName: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    if (signal.aborted) {
      return { ok: false, output: '', error: 'Aborted' };
    }
    await this.connect();

    const res = (await this.request(
      'tools/call',
      { name: toolName, arguments: args || {} },
      30_000,
    )) as {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string }>;
    };

    const text = (res?.content || [])
      .map((item) => (typeof item?.text === 'string' ? item.text : JSON.stringify(item)))
      .filter(Boolean)
      .join('\n');

    return {
      ok: !res?.isError,
      output: text || '(no output)',
      error: res?.isError ? text || 'MCP tool returned an error' : undefined,
    };
  }

  private sendRaw(obj: Record<string, unknown>) {
    if (!this.child || this.child.killed || this.child.exitCode !== null || this.child.stdin.destroyed || !this.child.stdin.writable) {
      throw new Error(`MCP server "${this.config.name}" is not running`);
    }
    this.child.stdin.write(JSON.stringify(obj) + '\n', () => {
      // ignore async EPIPE
    });
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 0,
  ): Promise<unknown> {
    const id = this.rpcSeq++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              if (this.pending.delete(id)) {
                reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`));
              }
            }, timeoutMs)
          : (null as unknown as ReturnType<typeof setTimeout>);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private notify(method: string, params: Record<string, unknown>) {
    try {
      this.sendRaw({ jsonrpc: '2.0', method, params });
    } catch {
      // ignore
    }
  }

  private handleStdout(chunk: string) {
    this.stdoutBuf += chunk;

    // Parse NDJSON lines (and gracefully skip Content-Length headers if a server uses LSP framing)
    while (true) {
      const trimmedStart = this.stdoutBuf.trimStart();
      if (trimmedStart.startsWith('Content-Length:')) {
        const headerEnd = this.stdoutBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        const header = this.stdoutBuf.slice(0, headerEnd);
        const m = header.match(/Content-Length:\s*(\d+)/i);
        const len = m ? Number(m[1]) : 0;
        const bodyStart = headerEnd + 4;
        if (Buffer.byteLength(this.stdoutBuf.slice(bodyStart), 'utf8') < len) return;
        const bodyBuf = Buffer.from(this.stdoutBuf.slice(bodyStart), 'utf8');
        const jsonText = bodyBuf.subarray(0, len).toString('utf8');
        this.stdoutBuf = bodyBuf.subarray(len).toString('utf8');
        this.dispatchMessage(jsonText);
        continue;
      }

      const nl = this.stdoutBuf.indexOf('\n');
      if (nl === -1) return;
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line.startsWith('{')) {
        this.dispatchMessage(line);
      }
    }
  }

  private dispatchMessage(rawJson: string) {
    try {
      const msg = JSON.parse(rawJson) as {
        id?: number;
        result?: unknown;
        error?: { message?: string; code?: number };
      };
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) {
          p.reject(new Error(msg.error.message || `MCP error (${msg.error.code ?? 'unknown'})`));
        } else {
          p.resolve(msg.result);
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  private rejectAll(err: Error) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  public dispose() {
    this.rejectAll(new Error('MCP connection closed'));
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      killTree(child);
    }
  }
}

/**
 * Manages configured stdio MCP servers for Eddy's AI Agent mode.
 * Lazily connects enabled servers on demand, exposes their tools to HTTP agents,
 * and formats server specs for Antigravity ACP sessions.
 */
export class AiMcpManager {
  private readonly workspaceRoot: string;
  private configs: AiMcpServerConfig[] = [];
  private connections = new Map<string, McpStdioConnection>();

  constructor(workspaceRoot: string, configs: AiMcpServerConfig[] = []) {
    this.workspaceRoot = workspaceRoot;
    this.updateConfigs(configs);
  }

  public updateConfigs(nextConfigs: AiMcpServerConfig[]) {
    const nextMap = new Map(nextConfigs.map((c) => [c.id, c]));
    for (const [id, conn] of Array.from(this.connections.entries())) {
      const next = nextMap.get(id);
      if (
        !next ||
        !next.enabled ||
        next.command !== conn.config.command ||
        JSON.stringify(next.args) !== JSON.stringify(conn.config.args)
      ) {
        conn.dispose();
        this.connections.delete(id);
      }
    }
    this.configs = nextConfigs.map((c) => ({ ...c, args: [...(c.args || [])] }));
  }

  public getStatuses(): AiMcpServerStatus[] {
    return this.configs.map((cfg) => {
      const conn = this.connections.get(cfg.id);
      return {
        ...cfg,
        status: conn ? conn.status : 'idle',
        toolCount: conn ? conn.getTools().length : 0,
        error: conn?.lastError,
      };
    });
  }

  public getAcpMcpSpecs(): Array<{
    name: string;
    command: string;
    args: string[];
    env: Array<{ name: string; value: string }>;
  }> {
    return this.configs
      .filter((c) => c.enabled && !c.onDemand && c.command.trim())
      .map((c) => ({
        name: c.name || c.id,
        command: resolveExecutableOnPath(c.command) || c.command.trim(),
        args: c.args || [],
        env: Object.entries(c.env || {}).map(([name, value]) => ({ name, value })),
      }));
  }

  public async testServer(cfg: AiMcpServerConfig): Promise<{ ok: boolean; toolCount: number; tools: string[]; error?: string }> {
    const temp = new McpStdioConnection(cfg, this.workspaceRoot);
    try {
      await temp.connect();
      const tools = temp.getTools().map((t) => t.name);
      return { ok: true, toolCount: tools.length, tools };
    } catch (err) {
      return {
        ok: false,
        toolCount: 0,
        tools: [],
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      temp.dispose();
    }
  }

  public async collectActiveTools(autoApproveMcp: boolean): Promise<ExposedMcpTool[]> {
    const enabled = this.configs.filter((c) => c.enabled && !c.onDemand && c.command.trim());
    const exposed: ExposedMcpTool[] = [];

    for (const cfg of enabled) {
      let conn = this.connections.get(cfg.id);
      if (!conn) {
        conn = new McpStdioConnection(cfg, this.workspaceRoot);
        this.connections.set(cfg.id, conn);
      }
      try {
        await conn.connect();
        const prefix = `mcp__${slug(cfg.name || cfg.id)}__`;
        for (const raw of conn.getTools()) {
          const namespacedName = `${prefix}${slug(raw.name)}`;
          const props: Record<string, { type: string; description: string }> = {};
          const rawProps = raw.inputSchema?.properties || {};
          for (const [k, v] of Object.entries(rawProps)) {
            props[k] = {
              type: typeof v?.type === 'string' ? v.type : 'string',
              description: typeof v?.description === 'string' ? v.description : k,
            };
          }
          exposed.push({
            namespacedName,
            serverId: cfg.id,
            serverName: cfg.name || cfg.id,
            originalName: raw.name,
            schema: {
              name: namespacedName,
              description: `[MCP: ${cfg.name || cfg.id}] ${raw.description || raw.name}`,
              kind: 'other',
              requiresApprovalByDefault: !autoApproveMcp,
              parameters: {
                type: 'object',
                properties: props,
                required: Array.isArray(raw.inputSchema?.required)
                  ? raw.inputSchema!.required
                  : undefined,
              },
            },
          });
        }
      } catch {
        // Keep other MCP servers and built-in tools working if one MCP fails
      }
    }

    return exposed;
  }

  public async executeExposedTool(
    tool: ExposedMcpTool,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const conn = this.connections.get(tool.serverId);
    if (!conn) {
      return { ok: false, output: '', error: `MCP server "${tool.serverName}" is not connected.` };
    }
    return conn.callTool(tool.originalName, args, signal);
  }

  public closeAll() {
    for (const conn of this.connections.values()) {
      conn.dispose();
    }
    this.connections.clear();
  }
}
