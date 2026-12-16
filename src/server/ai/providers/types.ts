import type {
  AiChatMode,
  AiImageAttachment,
  AiModelProfile,
  AiToolCallRecord,
  PrivacyConfig,
} from '../../../shared/types.js';
import type { AgentToolSchema } from '../toolRegistry.js';

export interface ProviderToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ProviderConversationMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  images?: AiImageAttachment[];
  toolCalls?: ProviderToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ProviderApprovalDecision {
  decision: 'allow' | 'allow_always' | 'reject';
  optionId?: string;
}

export interface ProviderStreamRequest {
  profile: AiModelProfile;
  apiKey: string;
  systemPrompt: string;
  messages: ProviderConversationMessage[];
  tools?: AgentToolSchema[];
  workspaceRoot?: string;
  cliSessionId?: string;
  mode?: AiChatMode;
  autoApproveEdits?: boolean;
  autoApproveCommands?: boolean;
  privacy?: PrivacyConfig;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onThoughtDelta?: (chunk: string) => void;
  onToolUpdate?: (tool: AiToolCallRecord) => void;
  requestApproval?: (
    approvalId: string,
    tool: AiToolCallRecord,
    signal: AbortSignal,
  ) => Promise<ProviderApprovalDecision>;
}

export interface ProviderStreamResult {
  content: string;
  toolCalls?: ProviderToolCall[];
  recordedToolCalls?: AiToolCallRecord[];
  cliSessionId?: string;
}

/**
 * Parses a Server-Sent Events (SSE) byte stream into `data:` payload strings.
 */
export async function iterateSseData(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onData: (data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const flushLine = (line: string) => {
    const cleaned = line.replace(/\r$/, '');
    if (!cleaned.startsWith('data:')) return;
    const payload = cleaned.slice(5).trim();
    if (payload) onData(payload);
  };

  try {
    while (true) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        flushLine(line);
        newlineIdx = buffer.indexOf('\n');
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split('\n')) {
        flushLine(line);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

export async function readHttpErrorBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text.trim()) return `HTTP ${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(text) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string' && parsed.error) return parsed.error;
      if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
        return parsed.error.message;
      }
      if (parsed.message) return parsed.message;
    } catch {
      // raw text fallback
    }
    return text.slice(0, 400);
  } catch {
    return `HTTP ${res.status} ${res.statusText}`;
  }
}
