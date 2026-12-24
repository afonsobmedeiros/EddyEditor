import crypto from 'node:crypto';
import type {
  AiModelProfile,
  AiToolApprovalOption,
  AiToolCallRecord,
} from '../../shared/types.js';
import type { AiMcpManager, ExposedMcpTool } from './mcpClient.js';
import { streamAnthropic } from './providers/anthropic.js';
import { streamGemini } from './providers/gemini.js';
import { streamOpenAiCompatible } from './providers/openaiCompat.js';
import type {
  ProviderConversationMessage,
  ProviderStreamRequest,
  ProviderStreamResult,
} from './providers/types.js';
import { AGENT_TOOL_SCHEMAS, type WorkspaceToolRegistry } from './toolRegistry.js';

export interface ApprovalDecision {
  decision: 'allow' | 'allow_always' | 'reject';
  optionId?: string;
}

export interface AgentLoopOptions {
  profile: AiModelProfile;
  apiKey: string;
  systemPrompt: string;
  initialMessages: ProviderConversationMessage[];
  workspaceRoot: string;
  maxIterations: number;
  maxToolOutputChars?: number;
  toolRegistry: WorkspaceToolRegistry;
  mcpManager?: AiMcpManager;
  mcpTools?: ExposedMcpTool[];
  autoApproveMcpTools?: boolean;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onThoughtDelta?: (chunk: string) => void;
  onToolUpdate: (tool: AiToolCallRecord) => void;
  requestApproval: (
    approvalId: string,
    tool: AiToolCallRecord,
    signal: AbortSignal,
  ) => Promise<ApprovalDecision>;
}

export interface AgentLoopResult {
  content: string;
  toolCalls: AiToolCallRecord[];
}

function runHttpProvider(req: ProviderStreamRequest): Promise<ProviderStreamResult> {
  if (req.profile.provider === 'anthropic') return streamAnthropic(req);
  if (req.profile.provider === 'gemini') return streamGemini(req);
  return streamOpenAiCompatible(req);
}

const STANDARD_APPROVAL_OPTIONS: AiToolApprovalOption[] = [
  { id: 'allow', label: 'Approve', kind: 'allow' },
  { id: 'allow_always', label: 'Approve Always (this turn)', kind: 'allow_always' },
  { id: 'reject', label: 'Reject', kind: 'reject' },
];

/**
 * Executes a multi-step agentic tool-calling loop for OpenAI-compatible, Anthropic, and Gemini APIs.
 * Supports read-only workspace inspection, diff-previewed file editing with Undo snapshots,
 * shell command execution, interactive user approvals, and clean cancellation.
 */
export async function runHttpAgentLoop(opts: AgentLoopOptions): Promise<AgentLoopResult> {
  const conversation: ProviderConversationMessage[] = [...opts.initialMessages];
  const recordedTools: AiToolCallRecord[] = [];
  const sessionAlwaysApprovedKinds = new Set<string>();
  const maxIter = opts.maxIterations > 0 ? opts.maxIterations : Number.POSITIVE_INFINITY;
  const mcpToolMap = new Map<string, ExposedMcpTool>((opts.mcpTools || []).map((t) => [t.namespacedName, t]));
  const allToolSchemas = [...AGENT_TOOL_SCHEMAS, ...(opts.mcpTools || []).map((t) => t.schema)];

  const agentSystem =
    `${opts.systemPrompt}\n\n` +
    `You are operating in Agent Mode inside the workspace "${opts.workspaceRoot}". ` +
    `Use the available tools (list_dir, read_file, search_workspace, edit_file, write_file, run_command${
      mcpToolMap.size > 0 ? ', plus connected MCP tools' : ''
    }) ` +
    `to inspect files before editing them, make targeted edits, and verify your changes when appropriate. ` +
    `Reference relative file paths clearly.`;

  let combinedText = '';

  for (let iter = 0; iter < maxIter; iter++) {
    if (opts.signal.aborted) break;

    if (iter > 0 && combinedText && !combinedText.endsWith('\n\n')) {
      const sep = combinedText.endsWith('\n') ? '\n' : '\n\n';
      combinedText += sep;
      opts.onDelta(sep);
    }

    let turnText = '';
    const res = await runHttpProvider({
      profile: opts.profile,
      apiKey: opts.apiKey,
      systemPrompt: agentSystem,
      messages: conversation,
      tools: allToolSchemas,
      workspaceRoot: opts.workspaceRoot,
      signal: opts.signal,
      onDelta: (chunk) => {
        turnText += chunk;
        combinedText += chunk;
        opts.onDelta(chunk);
      },
      onThoughtDelta: opts.onThoughtDelta,
    });

    const effectiveText = res.content || turnText;
    const toolCalls = res.toolCalls || [];

    conversation.push({
      role: 'assistant',
      content: effectiveText,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    });

    if (toolCalls.length === 0) {
      break;
    }

    for (const tc of toolCalls) {
      if (opts.signal.aborted) break;

      const mcpTool = mcpToolMap.get(tc.name);
      const preview = mcpTool
        ? {
            title: `MCP (${mcpTool.serverName}): ${mcpTool.originalName}`,
            kind: 'other' as const,
            filePath: undefined,
            diff: undefined,
            requiresApproval: !opts.autoApproveMcpTools,
          }
        : opts.toolRegistry.previewTool(tc.name, tc.args || {});
      const record: AiToolCallRecord = {
        id: tc.id,
        name: tc.name,
        title: preview.title,
        kind: preview.kind,
        status: 'running',
        args: tc.args,
        filePath: preview.filePath,
        diff: preview.diff,
      };
      recordedTools.push(record);

      const approvalKey = mcpTool ? `mcp:${mcpTool.serverId}` : preview.kind;
      const needsApproval =
        preview.requiresApproval && !sessionAlwaysApprovedKinds.has(approvalKey);

      if (needsApproval) {
        const approvalId = `appr-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
        record.status = 'pending_approval';
        record.approvalId = approvalId;
        record.approvalOptions = STANDARD_APPROVAL_OPTIONS;
        opts.onToolUpdate({ ...record });

        const decision = await opts.requestApproval(approvalId, { ...record }, opts.signal);
        record.approvalId = undefined;
        record.approvalOptions = undefined;

        if (decision.decision === 'reject') {
          record.status = 'rejected';
          record.error = 'Rejected by user';
          opts.onToolUpdate({ ...record });
          conversation.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: 'Tool execution was rejected by the user. Do not retry this exact action unless asked.',
          });
          continue;
        }

        if (decision.decision === 'allow_always') {
          sessionAlwaysApprovedKinds.add(approvalKey);
        }
      }

      record.status = 'running';
      opts.onToolUpdate({ ...record });

      const execRes =
        mcpTool && opts.mcpManager
          ? await opts.mcpManager.executeExposedTool(mcpTool, tc.args || {}, opts.signal)
          : await opts.toolRegistry.executeTool(tc.name, tc.args || {}, opts.signal);
      record.status = execRes.ok ? 'completed' : 'failed';
      const maxOut = opts.maxToolOutputChars ?? 0;
      record.output = execRes.output
        ? maxOut > 0 && execRes.output.length > maxOut
          ? execRes.output.slice(0, maxOut)
          : execRes.output
        : undefined;
      record.error = execRes.error;
      if (execRes.filePath) record.filePath = execRes.filePath;
      if (execRes.diff) record.diff = execRes.diff;
      if (execRes.undoId) record.undoId = execRes.undoId;
      opts.onToolUpdate({ ...record });

      conversation.push({
        role: 'tool',
        toolCallId: tc.id,
        toolName: tc.name,
        content: execRes.ok
          ? execRes.output
          : `ERROR: ${execRes.error || 'Tool failed'}${execRes.output ? `\n${execRes.output}` : ''}`,
      });
    }
  }

  return {
    content: combinedText.trimEnd(),
    toolCalls: recordedTools,
  };
}
