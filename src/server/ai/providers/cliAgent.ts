import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AiCliPreset, AiModelProfile } from '../../../shared/types.js';
import type { ProviderStreamRequest, ProviderStreamResult } from './types.js';

function killProcessTree(child: ChildProcessWithoutNullStreams) {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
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

export function resolveExecutableOnPath(cmd: string): string | null {
  const trimmed = cmd.trim();
  if (!trimmed) return null;

  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep) || trimmed.includes('/')) {
    if (fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) {
      return trimmed;
    }
    if (process.platform === 'win32') {
      for (const ext of ['.exe', '.cmd', '.bat']) {
        if (fs.existsSync(trimmed + ext)) return trimmed + ext;
      }
    }
    return null;
  }

  const whichCmd = process.platform === 'win32' ? 'where.exe' : 'which';
  const res = spawnSync(whichCmd, [trimmed], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000,
  });
  if (res.status !== 0 || !res.stdout) return null;
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  if (process.platform === 'win32') {
    const exeMatch = lines.find((l) => l.toLowerCase().endsWith('.exe'));
    if (exeMatch) return exeMatch;
    const cmdMatch = lines.find((l) => l.toLowerCase().endsWith('.cmd') || l.toLowerCase().endsWith('.bat'));
    if (cmdMatch) return cmdMatch;
  }
  return lines[0];
}

export function inferCliPreset(profile: AiModelProfile): AiCliPreset {
  if (profile.cliPreset) return profile.cliPreset;
  const base = path.basename(profile.cliCommand || '').toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');
  if (base === 'agy' || base === 'antigravity') return 'antigravity';
  if (base === 'claude') return 'claude';
  if (base === 'gemini') return 'gemini-cli';
  if (base === 'codex') return 'codex';
  return 'custom';
}

function buildEffectivePrompt(req: ProviderStreamRequest, hasActiveSession: boolean): string {
  const lastMsg = req.messages[req.messages.length - 1];
  const latestText = lastMsg?.content || '';

  // When resuming a native CLI session (e.g. agy --conversation or claude --resume),
  // the CLI already has the prior turns in memory — send only the latest user turn!
  if (hasActiveSession || req.messages.length <= 1) {
    return latestText;
  }

  // Otherwise format recent conversation context concisely so the CLI has full context
  const prior = req.messages
    .slice(0, -1)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content}`)
    .join('\n\n');

  return `Previous conversation context:\n${prior}\n\nCurrent request:\n${latestText}`;
}

export async function streamCliAgent(
  req: ProviderStreamRequest,
): Promise<ProviderStreamResult> {
  const rawCmd = (req.profile.cliCommand || '').trim();
  if (!rawCmd) {
    throw new Error(`CLI command is not configured for "${req.profile.name}".`);
  }

  const resolvedCmd = resolveExecutableOnPath(rawCmd);
  if (!resolvedCmd) {
    throw new Error(`CLI executable not found: "${rawCmd}". Check PATH or configure the full path in Settings -> AI Chat.`);
  }

  const preset = inferCliPreset(req.profile);
  const canResume = Boolean(req.cliSessionId && (preset === 'antigravity' || preset === 'claude'));
  const prompt = buildEffectivePrompt(req, canResume);
  const extraArgs = req.profile.cliArgs || [];

  let args: string[];
  if (preset === 'antigravity') {
    args = [
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      ...(req.profile.model ? ['--model', req.profile.model] : []),
      ...(canResume && req.cliSessionId ? ['--conversation', req.cliSessionId] : []),
      ...extraArgs,
      `--print=${prompt}`,
    ];
  } else if (preset === 'claude') {
    args = [
      '--output-format',
      'stream-json',
      '--verbose',
      ...(req.profile.model ? ['--model', req.profile.model] : []),
      ...(canResume && req.cliSessionId ? ['--resume', req.cliSessionId] : []),
      ...extraArgs,
      '-p',
      prompt,
    ];
  } else if (preset === 'gemini-cli') {
    args = [
      '--output-format',
      'stream-json',
      ...(req.profile.model ? ['-m', req.profile.model] : []),
      ...extraArgs,
      '-p',
      prompt,
    ];
  } else if (preset === 'codex') {
    args = [
      'exec',
      ...(req.profile.model ? ['-m', req.profile.model] : []),
      ...extraArgs,
      prompt,
    ];
  } else {
    // Custom CLI command: substitute {prompt} / {model} placeholders or append prompt
    const hasPlaceholder = extraArgs.some((a) => a.includes('{prompt}'));
    args = extraArgs.map((a) =>
      a.replace(/\{prompt\}/g, prompt).replace(/\{model\}/g, req.profile.model || ''),
    );
    if (!hasPlaceholder) {
      args.push(prompt);
    }
  }

  const isBatchScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedCmd);

  return new Promise<ProviderStreamResult>((resolve, reject) => {
    const child = spawn(resolvedCmd, args, {
      cwd: req.workspaceRoot || process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: isBatchScript,
      windowsHide: true,
      env: { ...process.env },
    });

    // Close stdin immediately so non-interactive CLIs never hang waiting for EOF
    try {
      child.stdin.end();
    } catch {
      // ignore
    }

    let stdoutBuffer = '';
    let stderrText = '';
    let fullContent = '';
    let finalResultText = '';
    let discoveredSessionId: string | undefined = req.cliSessionId;
    let streamError: string | null = null;
    let settled = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      req.signal.removeEventListener('abort', onAbort);
      reject(err);
    };

    const finishOk = (result: ProviderStreamResult) => {
      if (settled) return;
      settled = true;
      req.signal.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => {
      killProcessTree(child);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      finishError(err);
    };

    if (req.signal.aborted) {
      onAbort();
      return;
    }
    req.signal.addEventListener('abort', onAbort, { once: true });

    const emitDelta = (delta: string) => {
      if (!delta) return;
      fullContent += delta;
      req.onDelta(delta);
    };

    const handleNdjsonLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      if (preset === 'codex' || preset === 'custom') {
        emitDelta(line + '\n');
        return;
      }

      if (!trimmed.startsWith('{')) {
        // Non-JSON status lines from some CLIs
        if (preset === 'gemini-cli') {
          emitDelta(line + '\n');
        }
        return;
      }

      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown>;

        // Capture conversation/session ID
        if (typeof obj.conversation_id === 'string' && obj.conversation_id) {
          discoveredSessionId = obj.conversation_id;
        } else if (typeof obj.session_id === 'string' && obj.session_id) {
          discoveredSessionId = obj.session_id;
        }

        // Antigravity (`agy`) stream-json format
        if (preset === 'antigravity') {
          if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
            const su = obj.step_update as Record<string, unknown>;
            if (typeof su.conversation_id === 'string' && su.conversation_id) {
              discoveredSessionId = su.conversation_id;
            }
            if (su.step_type === 'agent_response' && typeof su.text_delta === 'string') {
              emitDelta(su.text_delta);
            }
          } else if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
            const r = obj.result as Record<string, unknown>;
            if (typeof r.conversation_id === 'string' && r.conversation_id) {
              discoveredSessionId = r.conversation_id;
            }
            if (typeof r.response === 'string') {
              finalResultText = r.response;
            }
            if (typeof r.status === 'string' && r.status !== 'SUCCESS') {
              streamError =
                typeof r.error === 'string' && r.error
                  ? r.error
                  : `Antigravity CLI returned status: ${r.status}`;
            }
          } else if (obj.event === 'error' && typeof obj.message === 'string') {
            streamError = obj.message;
          }
          return;
        }

        // Claude Code stream-json format
        if (preset === 'claude') {
          if (obj.type === 'content_block_delta') {
            const delta = obj.delta as { type?: string; text?: string } | undefined;
            if (delta?.type === 'text_delta' && delta.text) emitDelta(delta.text);
          } else if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
            const message = obj.message as { content?: Array<{ type?: string; text?: string }> };
            const text = (message.content || [])
              .filter((c) => c.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text!)
              .join('');
            if (text && !fullContent) emitDelta(text);
          } else if (obj.type === 'result' && typeof obj.result === 'string') {
            finalResultText = obj.result;
          }
          return;
        }

        // Gemini CLI stream-json format
        if (preset === 'gemini-cli') {
          if (obj.type === 'message' && obj.role === 'assistant' && typeof obj.content === 'string') {
            emitDelta(obj.content);
          } else if (typeof obj.delta === 'string') {
            emitDelta(obj.delta);
          } else if (typeof obj.response === 'string') {
            finalResultText = obj.response;
          }
        }
      } catch {
        // ignore unparseable log line
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      let nl = stdoutBuffer.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuffer.slice(0, nl).replace(/\r$/, '');
        stdoutBuffer = stdoutBuffer.slice(nl + 1);
        handleNdjsonLine(line);
        nl = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf8');
      if (stderrText.length > 8000) {
        stderrText = stderrText.slice(-8000);
      }
    });

    child.on('error', (err) => {
      finishError(new Error(`Failed to run CLI "${rawCmd}": ${err.message}`));
    });

    child.on('close', (code) => {
      if (stdoutBuffer.trim()) {
        handleNdjsonLine(stdoutBuffer);
        stdoutBuffer = '';
      }

      if (streamError) {
        finishError(new Error(streamError));
        return;
      }

      if (code !== 0 && !fullContent && !finalResultText) {
        const cleanErr = stderrText.trim() || `CLI "${rawCmd}" exited with code ${code}`;
        finishError(new Error(cleanErr.slice(0, 600)));
        return;
      }

      if (!fullContent && finalResultText) {
        emitDelta(finalResultText);
      }

      finishOk({
        content: (fullContent || finalResultText).trimEnd(),
        cliSessionId: discoveredSessionId,
      });
    });
  });
}
