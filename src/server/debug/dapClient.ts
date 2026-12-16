import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import net from 'node:net';

export function killProcessTree(proc: ChildProcessWithoutNullStreams | null): Promise<void> {
  if (!proc) return Promise.resolve();
  const pid = proc.pid;
  if (proc.exitCode !== null || !pid) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    proc.once('exit', finish);
    try {
      proc.kill();
    } catch {
      // ignore
    }

    const forceTimer = setTimeout(() => {
      if (settled || proc.exitCode !== null) {
        finish();
        return;
      }
      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
          setTimeout(finish, 80);
        });
      } else {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        setTimeout(finish, 80);
      }
    }, 250);

    // Safety cap so stop() never hangs
    setTimeout(() => {
      clearTimeout(forceTimer);
      finish();
    }, 2000);
  });
}

export interface DapMessage {
  seq: number;
  type: 'request' | 'response' | 'event';
}

export interface DapResponse extends DapMessage {
  type: 'response';
  request_seq: number;
  success: boolean;
  command: string;
  message?: string;
  body?: Record<string, unknown>;
}

export interface DapEvent extends DapMessage {
  type: 'event';
  event: string;
  body?: Record<string, unknown>;
}

export interface DapRequest extends DapMessage {
  type: 'request';
  command: string;
  arguments?: Record<string, unknown>;
}

interface PendingDapReq {
  resolve: (body: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  command: string;
}

/**
 * Generic Debug Adapter Protocol (DAP) transport client over stdio or TCP.
 * Uses exact `Content-Length: N\r\n\r\n` UTF-8 binary framing.
 */
export class DapClient extends EventEmitter {
  private seq = 1;
  private buffer = Buffer.alloc(0);
  private pending = new Map<number, PendingDapReq>();
  private proc: ChildProcessWithoutNullStreams | null = null;
  private socket: net.Socket | null = null;
  private closed = false;

  public startStdio(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): void {
    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    if (isWinBatch) {
      this.proc = spawn(
        process.env.COMSPEC || 'cmd.exe',
        ['/d', '/s', '/c', `"${command}" ${args.join(' ')}`],
        {
          cwd,
          env: env || process.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsVerbatimArguments: true,
          windowsHide: true,
        },
      );
    } else {
      this.proc = spawn(command, args, {
        cwd,
        env: env || process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }

    this.proc.stdin.on('error', () => {
      // ignore EPIPE on closed DAP stdin
    });
    this.proc.stdout.on('data', (chunk: Buffer) => this.handleChunk(chunk));
    this.proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (text.trim()) {
        this.emit('stderr', text);
      }
    });
    this.proc.on('error', (err) => {
      this.rejectAll(err);
      this.emit('error', err);
    });
    this.proc.on('exit', (code) => {
      this.rejectAll(new Error(`Debug adapter exited (code ${code ?? 'unknown'})`));
      this.emit('close', code ?? 0);
    });
  }

  public async connectTcp(host: string, port: number, retries = 30, delayMs = 150): Promise<void> {
    let lastErr: Error | null = null;
    for (let i = 0; i < retries; i++) {
      if (this.closed) throw new Error('DAP client closed before connecting');
      try {
        await new Promise<void>((resolve, reject) => {
          const sock = net.createConnection({ host, port });
          const onError = (err: Error) => {
            sock.destroy();
            reject(err);
          };
          sock.once('error', onError);
          sock.once('connect', () => {
            sock.off('error', onError);
            this.socket = sock;
            sock.on('data', (chunk: Buffer) => this.handleChunk(chunk));
            sock.on('error', (err) => {
              this.rejectAll(err);
              this.emit('error', err);
            });
            sock.on('close', () => {
              this.rejectAll(new Error('DAP TCP connection closed'));
              this.emit('close', 0);
            });
            resolve();
          });
        });
        return;
      } catch (err) {
        lastErr = err as Error;
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw lastErr || new Error(`Could not connect to DAP server at ${host}:${port}`);
  }

  private writeRaw(payload: Record<string, unknown>) {
    if (this.closed) return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    const frame = Buffer.concat([header, body]);

    if (this.socket && !this.socket.destroyed) {
      this.socket.write(frame, () => {
        // ignore async write error
      });
    } else if (this.proc && !this.proc.killed && this.proc.exitCode === null && !this.proc.stdin.destroyed && this.proc.stdin.writable) {
      this.proc.stdin.write(frame, () => {
        // ignore async EPIPE
      });
    }
  }

  public sendRequest(
    command: string,
    args?: Record<string, unknown>,
    timeoutMs = 15000,
  ): Promise<Record<string, unknown>> {
    const reqSeq = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqSeq);
        reject(new Error(`DAP request "${command}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(reqSeq, { resolve, reject, timer, command });
      const msg: Record<string, unknown> = {
        seq: reqSeq,
        type: 'request',
        command,
      };
      if (args !== undefined) msg.arguments = args;
      this.writeRaw(msg);
    });
  }

  public sendResponse(request: DapRequest, success: boolean, body?: Record<string, unknown>, message?: string) {
    this.writeRaw({
      seq: this.seq++,
      type: 'response',
      request_seq: request.seq,
      success,
      command: request.command,
      ...(body ? { body } : {}),
      ...(message ? { message } : {}),
    });
  }

  private handleChunk(chunk: Buffer) {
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
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + contentLength;
      if (this.buffer.length < bodyEnd) break;

      const jsonBuf = this.buffer.subarray(bodyStart, bodyEnd);
      this.buffer = this.buffer.subarray(bodyEnd);

      try {
        const msg = JSON.parse(jsonBuf.toString('utf8')) as DapResponse | DapEvent | DapRequest;
        if (msg.type === 'response') {
          const waiter = this.pending.get(msg.request_seq);
          if (waiter) {
            this.pending.delete(msg.request_seq);
            clearTimeout(waiter.timer);
            if (msg.success) {
              waiter.resolve(msg.body || {});
            } else {
              waiter.reject(new Error(msg.message || `DAP "${msg.command}" failed`));
            }
          }
        } else if (msg.type === 'event') {
          this.emit('dapEvent', msg);
          this.emit(`event:${msg.event}`, msg.body || {});
        } else if (msg.type === 'request') {
          this.emit('dapReverseRequest', msg);
        }
      } catch {
        // Ignore malformed frame
      }
    }
  }

  private rejectAll(err: Error) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  public dispose() {
    this.closed = true;
    this.rejectAll(new Error('Debug session disposed'));
    try {
      this.socket?.destroy();
    } catch {
      // ignore
    }
    this.socket = null;
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      void killProcessTree(p);
    }
  }

  public async disposeAsync(): Promise<void> {
    this.closed = true;
    this.rejectAll(new Error('Debug session disposed'));
    try {
      this.socket?.destroy();
    } catch {
      // ignore
    }
    this.socket = null;
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      await killProcessTree(p);
    }
  }
}
