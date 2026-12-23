import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiCliPreset,
  AiModelProfile,
  AiToolCallRecord,
  AiToolKind,
} from '../../../shared/types.js';
import type { ProviderStreamRequest, ProviderStreamResult } from './types.js';
import { getPrivacyTelemetryEnv } from '../../privacyEnv.js';
import { getChatSecretEnvMap } from '../secrets.js';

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

  const prior = req.messages
    .slice(0, -1)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content}`)
    .join('\n\n');

  return `Previous conversation context:\n${prior}\n\nCurrent request:\n${latestText}`;
}

function classifyClaudeToolKind(toolName: string): AiToolKind {
  const n = (toolName || '').toLowerCase();
  if (
    n === 'write' ||
    n === 'edit' ||
    n === 'multiedit' ||
    n === 'notebookedit' ||
    n.includes('write') ||
    n.includes('edit') ||
    n.includes('delete')
  ) {
    return 'edit';
  }
  if (n === 'bash' || n === 'powershell' || n.includes('exec') || n.includes('shell') || n.includes('command')) {
    return 'execute';
  }
  if (
    n === 'read' ||
    n === 'glob' ||
    n === 'grep' ||
    n === 'ls' ||
    n === 'list' ||
    n === 'websearch' ||
    n === 'webfetch' ||
    n.includes('read') ||
    n.includes('search')
  ) {
    return 'read';
  }
  return 'other';
}

function extractFilePathFromInput(input: Record<string, unknown> | undefined, workspaceRoot?: string): string | undefined {
  if (!input) return undefined;
  const raw =
    (typeof input.file_path === 'string' && input.file_path) ||
    (typeof input.path === 'string' && input.path) ||
    (typeof input.notebook_path === 'string' && input.notebook_path) ||
    '';
  if (!raw) return undefined;
  if (workspaceRoot && path.isAbsolute(raw)) {
    const rel = path.relative(workspaceRoot, raw);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  return raw;
}

function buildToolTitle(toolName: string, input?: Record<string, unknown>, description?: string, workspaceRoot?: string): string {
  if (description && description.trim()) {
    return `${toolName}: ${description.trim()}`;
  }
  const fp = extractFilePathFromInput(input, workspaceRoot);
  if (fp) return `${toolName} ${fp}`;
  if (input && typeof input.command === 'string' && input.command.trim()) {
    const cmd = input.command.trim();
    return `${toolName}: ${cmd.length > 90 ? cmd.slice(0, 89) + '…' : cmd}`;
  }
  if (input && typeof input.pattern === 'string') {
    return `${toolName}: ${input.pattern}`;
  }
  return toolName;
}

function summarizeToolResultContent(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, 2000);
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
          return (item as { text: string }).text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .slice(0, 2000);
  }
  return '';
}

/**
 * Finds the enclosing Git repository root when Eddy is opened in a monorepo subfolder
 * (e.g. `acme-monorepo/services/OrderService` -> `acme-monorepo`),
 * so Claude Code can be given `--add-dir <repoRoot>` for sibling projects in the same repo.
 */
function findEnclosingGitRoot(workspaceRoot?: string): string | null {
  if (!workspaceRoot) return null;
  try {
    const resolvedWs = path.resolve(workspaceRoot);
    let cur = resolvedWs;
    for (let depth = 0; depth < 16; depth++) {
      if (fs.existsSync(path.join(cur, '.git'))) {
        return cur.toLowerCase() !== resolvedWs.toLowerCase() ? cur : null;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch {
    // ignore fs errors
  }
  return null;
}

function isPathInsideDir(parentDir: string | null | undefined, targetPath: string | undefined): boolean {
  if (!parentDir || !targetPath) return false;
  try {
    const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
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
  const useInteractiveClaudeControl = preset === 'claude' && Boolean(req.requestApproval);
  const enclosingGitRoot = preset === 'claude' ? findEnclosingGitRoot(req.workspaceRoot) : null;
  const monorepoAddDirArgs =
    enclosingGitRoot && !extraArgs.some((a) => a.toLowerCase() === enclosingGitRoot.toLowerCase())
      ? ['--add-dir', enclosingGitRoot]
      : [];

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
    if (useInteractiveClaudeControl) {
      // Bidirectional stream-json control protocol so Eddy prompts the user interactively for permissions!
      args = [
        '-p',
        '--verbose',
        '--output-format',
        'stream-json',
        '--input-format',
        'stream-json',
        '--permission-prompt-tool',
        'stdio',
        '--permission-prompts',
        'host',
        ...monorepoAddDirArgs,
        ...(req.profile.model ? ['--model', req.profile.model] : []),
        ...(canResume && req.cliSessionId ? ['--resume', req.cliSessionId] : []),
        ...extraArgs,
      ];
    } else {
      args = [
        '--output-format',
        'stream-json',
        '--verbose',
        ...monorepoAddDirArgs,
        ...(req.profile.model ? ['--model', req.profile.model] : []),
        ...(canResume && req.cliSessionId ? ['--resume', req.cliSessionId] : []),
        ...extraArgs,
        '-p',
        prompt,
      ];
    }
  } else if (preset === 'gemini-cli') {
    const autoAll = req.mode !== 'ask' && Boolean(req.autoApproveEdits && req.autoApproveCommands);
    const hasApprovalFlag = extraArgs.some((a) => a.includes('approval-mode') || a === '-y' || a === '--yolo');
    args = [
      '--output-format',
      'stream-json',
      ...(req.profile.model ? ['-m', req.profile.model] : []),
      ...(autoAll && !hasApprovalFlag ? ['--approval-mode', 'yolo'] : []),
      ...extraArgs,
      '-p',
      prompt,
    ];
  } else if (preset === 'codex') {
    const autoAll = req.mode !== 'ask' && Boolean(req.autoApproveEdits && req.autoApproveCommands);
    const hasAutoFlag = extraArgs.some((a) => a.includes('full-auto') || a.includes('approval'));
    args = [
      'exec',
      ...(req.profile.model ? ['-m', req.profile.model] : []),
      ...(autoAll && !hasAutoFlag ? ['--full-auto'] : []),
      ...extraArgs,
      prompt,
    ];
  } else {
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
      env: {
        ...process.env,
        ...getChatSecretEnvMap(),
        ...(preset === 'gemini-cli'
          ? getPrivacyTelemetryEnv(req.privacy, { scope: 'gemini-cli' })
          : preset === 'claude'
            ? getPrivacyTelemetryEnv(req.privacy, { scope: 'claude-cli' })
            : {}),
      },
    });

    // Prevent unhandled async EPIPE errors when the CLI closes stdin before a control_response is written
    child.stdin.on('error', () => {
      // ignore EPIPE / closed pipe
    });

    if (useInteractiveClaudeControl) {
      // Send initial user message via stream-json stdin and keep stdin open for control_response replies
      try {
        child.stdin.write(
          JSON.stringify({
            type: 'user',
            message: { role: 'user', content: prompt },
          }) + '\n',
          () => {
            // ignore async EPIPE on write callback
          },
        );
      } catch {
        // ignore write failure; child.on('close') will surface error
      }
    } else {
      // Close stdin immediately so non-interactive CLIs never hang waiting for EOF
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
    }

    let stdoutBuffer = '';
    let stderrText = '';
    let fullContent = '';
    let finalResultText = '';
    let discoveredSessionId: string | undefined = req.cliSessionId;
    let streamError: string | null = null;
    let settled = false;

    const toolRecords = new Map<string, AiToolCallRecord>();
    const sessionAllowedKinds = new Set<AiToolKind>();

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

    const sendClaudeControlResponse = (requestId: string, body: Record<string, unknown>) => {
      if (child.killed || child.exitCode !== null || child.stdin.destroyed || !child.stdin.writable) return;
      try {
        child.stdin.write(
          JSON.stringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: body,
            },
          }) + '\n',
          () => {
            // ignore async EPIPE if Claude Code exited before receiving the response
          },
        );
      } catch {
        // ignore closed stdin
      }
    };

    const handleClaudePermissionRequest = async (obj: Record<string, unknown>) => {
      const requestId = String(obj.request_id || '');
      const cr = (obj.request && typeof obj.request === 'object' ? obj.request : {}) as Record<string, unknown>;
      if (!requestId || cr.subtype !== 'can_use_tool') return;

      const toolName = String(cr.tool_name || cr.display_name || 'Tool');
      const input = (cr.input && typeof cr.input === 'object' ? cr.input : {}) as Record<string, unknown>;
      const description = typeof cr.description === 'string' ? cr.description : undefined;
      const toolId = String(cr.tool_use_id || `claude-perm-${requestId}`);
      const toolKind = classifyClaudeToolKind(toolName);
      const filePath = extractFilePathFromInput(input, req.workspaceRoot);
      const title = buildToolTitle(toolName, input, description, req.workspaceRoot);
      const permissionSuggestions = Array.isArray(cr.permission_suggestions)
        ? (cr.permission_suggestions.filter((s) => s && typeof s === 'object') as Array<Record<string, unknown>>)
        : [];
      const addDirSuggestions = permissionSuggestions.filter((s) => s.type === 'addDirectories');
      const rawInputPath =
        typeof input.file_path === 'string'
          ? input.file_path
          : typeof input.path === 'string'
            ? input.path
            : undefined;
      const isOutsideAllowedRoots = Boolean(
        rawInputPath &&
          path.isAbsolute(rawInputPath) &&
          !isPathInsideDir(req.workspaceRoot, rawInputPath) &&
          !isPathInsideDir(enclosingGitRoot, rawInputPath),
      );

      const allowWithOptionalDirs = (includeAllSuggestions: boolean) => {
        const updatedPermissions = includeAllSuggestions
          ? permissionSuggestions
          : addDirSuggestions;
        sendClaudeControlResponse(requestId, {
          behavior: 'allow',
          updatedInput: input,
          ...(updatedPermissions.length > 0 ? { updatedPermissions } : {}),
        });
      };

      // Ask mode: allow in-repo read-only tools automatically, prompt for external dirs, reject writes/commands
      if (req.mode === 'ask') {
        if (toolKind === 'read' && !isOutsideAllowedRoots && addDirSuggestions.length === 0) {
          allowWithOptionalDirs(false);
          return;
        }
        if (toolKind !== 'read') {
          sendClaudeControlResponse(requestId, {
            behavior: 'deny',
            message: 'Ask mode is read-only. Switch to Agent mode to allow file writes or commands.',
          });
          return;
        }
      }

      // Agent mode: auto-allow in-repo reads and user-configured/session-approved kinds
      if (toolKind === 'read' && !isOutsideAllowedRoots && addDirSuggestions.length === 0) {
        allowWithOptionalDirs(false);
        return;
      }
      if (toolKind === 'edit' && (req.autoApproveEdits || sessionAllowedKinds.has('edit')) && !isOutsideAllowedRoots) {
        allowWithOptionalDirs(false);
        return;
      }
      if (toolKind === 'execute' && (req.autoApproveCommands || sessionAllowedKinds.has('execute'))) {
        allowWithOptionalDirs(false);
        return;
      }
      if (sessionAllowedKinds.has(toolKind) && !isOutsideAllowedRoots && addDirSuggestions.length === 0) {
        allowWithOptionalDirs(false);
        return;
      }

      if (!req.requestApproval) {
        sendClaudeControlResponse(requestId, { behavior: 'deny', message: 'No approval handler configured' });
        return;
      }

      const approvalId = `claude-appr-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      const existing = toolRecords.get(toolId);
      const record: AiToolCallRecord = {
        ...(existing || {
          id: toolId,
          name: toolName,
          title,
          kind: toolKind,
          status: 'pending_approval',
        }),
        title,
        args: input,
        filePath: filePath || existing?.filePath,
        status: 'pending_approval',
        approvalId,
        approvalOptions: [
          { id: 'allow', label: 'Approve', kind: 'allow' },
          { id: 'allow_always', label: 'Approve Always (Session)', kind: 'allow_always' },
          { id: 'reject', label: 'Reject', kind: 'reject' },
        ],
      };

      toolRecords.set(toolId, record);
      req.onToolUpdate?.({ ...record });

      try {
        const decision = await req.requestApproval(approvalId, { ...record }, req.signal);
        record.approvalId = undefined;
        record.approvalOptions = undefined;

        if (decision.decision === 'reject') {
          record.status = 'rejected';
          record.error = 'Rejected by user';
          req.onToolUpdate?.({ ...record });
          sendClaudeControlResponse(requestId, {
            behavior: 'deny',
            message: 'User rejected this action in Eddy.',
          });
        } else {
          if (decision.decision === 'allow_always') {
            sessionAllowedKinds.add(toolKind);
          }
          record.status = 'running';
          req.onToolUpdate?.({ ...record });
          // Forward addDirectories (or all suggestions on Approve Always) so Claude Code actually grants directory access!
          allowWithOptionalDirs(decision.decision === 'allow_always');
        }
      } catch {
        record.approvalId = undefined;
        record.approvalOptions = undefined;
        record.status = 'rejected';
        req.onToolUpdate?.({ ...record });
        sendClaudeControlResponse(requestId, {
          behavior: 'deny',
          message: 'Approval cancelled.',
        });
      }
    };

    const handleNdjsonLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      if (preset === 'codex' || preset === 'custom') {
        emitDelta(line + '\n');
        return;
      }

      if (!trimmed.startsWith('{')) {
        if (preset === 'gemini-cli') {
          emitDelta(line + '\n');
        }
        return;
      }

      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown>;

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

        // Claude Code stream-json + bidirectional control protocol
        if (preset === 'claude') {
          if (obj.type === 'control_request') {
            void handleClaudePermissionRequest(obj);
            return;
          }

          if (obj.type === 'content_block_delta') {
            const delta = obj.delta as { type?: string; text?: string; thinking?: string } | undefined;
            if (delta?.type === 'text_delta' && delta.text) emitDelta(delta.text);
            else if (delta?.type === 'thinking_delta' && delta.thinking) req.onThoughtDelta?.(delta.thinking);
            return;
          }

          if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
            const message = obj.message as {
              content?: Array<{
                type?: string;
                text?: string;
                thinking?: string;
                id?: string;
                name?: string;
                input?: Record<string, unknown>;
              }>;
            };
            for (const block of message.content || []) {
              if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
                req.onThoughtDelta?.(block.thinking);
              } else if (block.type === 'text' && typeof block.text === 'string' && block.text) {
                // Separate multi-step assistant messages cleanly
                emitDelta(fullContent && !fullContent.endsWith('\n') ? `\n\n${block.text}` : block.text);
              } else if (block.type === 'tool_use' && block.id && block.name) {
                const toolKind = classifyClaudeToolKind(block.name);
                const filePath = extractFilePathFromInput(block.input, req.workspaceRoot);
                const record: AiToolCallRecord = {
                  id: block.id,
                  name: block.name,
                  title: buildToolTitle(block.name, block.input, undefined, req.workspaceRoot),
                  kind: toolKind,
                  status: 'running',
                  args: block.input,
                  filePath,
                };
                toolRecords.set(block.id, record);
                req.onToolUpdate?.({ ...record });
              }
            }
            return;
          }

          if (obj.type === 'user' && obj.message && typeof obj.message === 'object') {
            const message = obj.message as {
              content?: Array<{
                type?: string;
                tool_use_id?: string;
                content?: unknown;
                is_error?: boolean;
              }>;
            };
            for (const block of message.content || []) {
              if (block.type === 'tool_result' && block.tool_use_id) {
                const existing = toolRecords.get(block.tool_use_id);
                if (existing) {
                  const summary = summarizeToolResultContent(block.content);
                  existing.approvalId = undefined;
                  existing.approvalOptions = undefined;
                  if (block.is_error) {
                    if (existing.status !== 'rejected') existing.status = 'failed';
                    existing.error = summary || existing.error || 'Tool execution failed';
                  } else {
                    existing.status = 'completed';
                    if (summary) existing.output = summary;
                  }
                  req.onToolUpdate?.({ ...existing });
                }
              }
            }
            return;
          }

          if (obj.type === 'result') {
            if (typeof obj.result === 'string') {
              finalResultText = obj.result;
            }
            if (obj.is_error === true && typeof obj.result === 'string' && obj.result) {
              streamError = obj.result;
            }
            if (useInteractiveClaudeControl) {
              try {
                child.stdin.end();
              } catch {
                // ignore
              }
            }
            return;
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
        recordedToolCalls: toolRecords.size > 0 ? Array.from(toolRecords.values()) : undefined,
      });
    });
  });
}
