import {
  iterateSseData,
  readHttpErrorBody,
  type ProviderStreamRequest,
  type ProviderStreamResult,
  type ProviderToolCall,
} from './types.js';

function resolveEndpoint(baseUrl?: string): string {
  const raw = (baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  if (raw.endsWith('/chat/completions')) return raw;
  return `${raw}/chat/completions`;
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

export async function streamOpenAiCompatible(
  req: ProviderStreamRequest,
): Promise<ProviderStreamResult> {
  const endpoint = resolveEndpoint(req.profile.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    ...(req.profile.extraHeaders || {}),
  };
  if (req.apiKey) {
    headers.Authorization = `Bearer ${req.apiKey}`;
  }

  const messages: Array<Record<string, unknown>> = [];
  if (req.systemPrompt.trim()) {
    messages.push({ role: 'system', content: req.systemPrompt.trim() });
  }
  for (const msg of req.messages) {
    if (msg.role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: msg.toolCallId || 'call_0',
        content: msg.content,
      });
    } else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      messages.push({
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args || {}),
          },
        })),
      });
    } else if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      const parts: unknown[] = msg.images.map((img) => ({
        type: 'image_url',
        image_url: { url: `data:${img.mimeType || 'image/png'};base64,${img.data}` },
      }));
      parts.push({ type: 'text', text: msg.content });
      messages.push({ role: 'user', content: parts });
    } else {
      messages.push({ role: msg.role, content: msg.content });
    }
  }

  const payload: Record<string, unknown> = {
    model: req.profile.model,
    messages,
    stream: true,
  };
  if (req.tools && req.tools.length > 0) {
    payload.tools = req.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }
  if (typeof req.profile.temperature === 'number' && !Number.isNaN(req.profile.temperature)) {
    payload.temperature = req.profile.temperature;
  }
  if (typeof req.profile.maxTokens === 'number' && req.profile.maxTokens > 0) {
    payload.max_tokens = req.profile.maxTokens;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: req.signal,
  });

  if (!res.ok) {
    const errDetail = await readHttpErrorBody(res);
    throw new Error(`OpenAI-compatible API error (${res.status}): ${errDetail}`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream') && res.body) {
    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
    };
    const msg = json.choices?.[0]?.message;
    const text = msg?.content || '';
    if (text) req.onDelta(text);
    const toolCalls: ProviderToolCall[] = (msg?.tool_calls || [])
      .filter((tc) => tc.function?.name)
      .map((tc, i) => ({
        id: tc.id || `oai-call-${i}`,
        name: tc.function!.name!,
        args: safeParseArgs(tc.function!.arguments || ''),
      }));
    return { content: text, toolCalls: toolCalls.length > 0 ? toolCalls : undefined };
  }

  if (!res.body) {
    throw new Error('Empty response stream from OpenAI-compatible provider');
  }

  let fullContent = '';
  const partialCalls = new Map<number, { id: string; name: string; argsRaw: string }>();

  await iterateSseData(res.body, req.signal, (data) => {
    if (data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data) as {
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          message?: { content?: string | null };
        }>;
        error?: { message?: string };
      };
      if (parsed.error?.message) {
        throw new Error(parsed.error.message);
      }
      const deltaObj = parsed.choices?.[0]?.delta;
      const thoughtDelta = deltaObj?.reasoning_content ?? deltaObj?.reasoning ?? '';
      if (thoughtDelta) {
        req.onThoughtDelta?.(thoughtDelta);
      }
      const deltaText = deltaObj?.content ?? parsed.choices?.[0]?.message?.content ?? '';
      if (deltaText) {
        fullContent += deltaText;
        req.onDelta(deltaText);
      }
      if (Array.isArray(deltaObj?.tool_calls)) {
        for (const tc of deltaObj.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : 0;
          const existing = partialCalls.get(idx) || {
            id: tc.id || `oai-call-${idx}-${Date.now().toString(36)}`,
            name: '',
            argsRaw: '',
          };
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.name += tc.function.name;
          if (tc.function?.arguments) existing.argsRaw += tc.function.arguments;
          partialCalls.set(idx, existing);
        }
      }
    } catch (err) {
      if (err instanceof SyntaxError) return;
      throw err;
    }
  });

  const toolCalls: ProviderToolCall[] = Array.from(partialCalls.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => ({
      id: v.id,
      name: v.name,
      args: safeParseArgs(v.argsRaw),
    }))
    .filter((tc) => Boolean(tc.name));

  return {
    content: fullContent,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
  };
}
