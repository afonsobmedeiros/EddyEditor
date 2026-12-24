import {
  iterateSseData,
  readHttpErrorBody,
  type ProviderStreamRequest,
  type ProviderStreamResult,
  type ProviderToolCall,
} from './types.js';

function resolveEndpoint(baseUrl?: string): string {
  const raw = (baseUrl || 'https://api.anthropic.com').trim().replace(/\/+$/, '');
  if (raw.endsWith('/v1/messages')) return raw;
  if (raw.endsWith('/v1')) return `${raw}/messages`;
  return `${raw}/v1/messages`;
}

function safeParseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function streamAnthropic(
  req: ProviderStreamRequest,
): Promise<ProviderStreamResult> {
  const endpoint = resolveEndpoint(req.profile.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    'anthropic-version': '2023-06-01',
    ...(req.profile.extraHeaders || {}),
  };
  if (req.apiKey) {
    if (req.profile.apiKeyEnv?.trim() === 'ANTHROPIC_AUTH_TOKEN') {
      headers.Authorization = `Bearer ${req.apiKey}`;
    } else {
      headers['x-api-key'] = req.apiKey;
    }
  }

  // Convert unified conversation messages into Anthropic content block arrays
  const anthropicMessages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
  for (const msg of req.messages) {
    if (msg.role === 'tool') {
      const toolBlock = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId || 'tool_0',
        content: msg.content,
      };
      const prev = anthropicMessages[anthropicMessages.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        (prev.content as unknown[]).push(toolBlock);
      } else {
        anthropicMessages.push({ role: 'user', content: [toolBlock] });
      }
    } else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const blocks: unknown[] = [];
      if (msg.content) blocks.push({ type: 'text', text: msg.content });
      for (const tc of msg.toolCalls) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: tc.args || {},
        });
      }
      anthropicMessages.push({ role: 'assistant', content: blocks });
    } else if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      const blocks: unknown[] = msg.images.map((img) => ({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType || 'image/png',
          data: img.data,
        },
      }));
      blocks.push({ type: 'text', text: msg.content });
      anthropicMessages.push({ role: 'user', content: blocks });
    } else {
      anthropicMessages.push({ role: msg.role, content: msg.content });
    }
  }

  const payload: Record<string, unknown> = {
    model: req.profile.model,
    max_tokens:
      typeof req.profile.maxTokens === 'number' && req.profile.maxTokens > 0
        ? req.profile.maxTokens
        : 16384,
    messages: anthropicMessages,
    stream: true,
  };
  if (req.tools && req.tools.length > 0) {
    payload.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }
  if (req.systemPrompt.trim()) {
    payload.system = req.systemPrompt.trim();
  }
  if (typeof req.profile.temperature === 'number' && !Number.isNaN(req.profile.temperature)) {
    payload.temperature = req.profile.temperature;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: req.signal,
  });

  if (!res.ok) {
    const errDetail = await readHttpErrorBody(res);
    throw new Error(`Anthropic API error (${res.status}): ${errDetail}`);
  }

  if (!res.body) {
    throw new Error('Empty response stream from Anthropic');
  }

  let fullContent = '';
  const toolBlocks = new Map<number, { id: string; name: string; inputJson: string }>();

  await iterateSseData(res.body, req.signal, (data) => {
    try {
      const parsed = JSON.parse(data) as {
        type?: string;
        index?: number;
        content_block?: { type?: string; id?: string; name?: string; input?: Record<string, unknown> };
        delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
        error?: { message?: string };
      };
      if (parsed.type === 'error' && parsed.error?.message) {
        throw new Error(parsed.error.message);
      }
      if (parsed.type === 'content_block_start' && parsed.content_block?.type === 'tool_use') {
        const idx = typeof parsed.index === 'number' ? parsed.index : toolBlocks.size;
        toolBlocks.set(idx, {
          id: parsed.content_block.id || `ant-call-${idx}`,
          name: parsed.content_block.name || '',
          inputJson: '',
        });
      } else if (parsed.type === 'content_block_delta') {
        if (parsed.delta?.type === 'text_delta' && parsed.delta.text) {
          fullContent += parsed.delta.text;
          req.onDelta(parsed.delta.text);
        } else if (parsed.delta?.type === 'thinking_delta' && parsed.delta.thinking) {
          req.onThoughtDelta?.(parsed.delta.thinking);
        } else if (parsed.delta?.type === 'input_json_delta' && parsed.delta.partial_json) {
          const idx = typeof parsed.index === 'number' ? parsed.index : 0;
          const block = toolBlocks.get(idx);
          if (block) block.inputJson += parsed.delta.partial_json;
        }
      }
    } catch (err) {
      if (err instanceof SyntaxError) return;
      throw err;
    }
  });

  const toolCalls: ProviderToolCall[] = Array.from(toolBlocks.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => ({
      id: b.id,
      name: b.name,
      args: safeParseArgs(b.inputJson),
    }))
    .filter((tc) => Boolean(tc.name));

  return {
    content: fullContent,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
  };
}
