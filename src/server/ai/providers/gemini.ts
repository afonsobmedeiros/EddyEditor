import {
  iterateSseData,
  readHttpErrorBody,
  type ProviderStreamRequest,
  type ProviderStreamResult,
  type ProviderToolCall,
} from './types.js';

function resolveEndpoint(model: string, baseUrl?: string): string {
  const cleanModel = model.trim().replace(/^models\//, '');
  const raw = (baseUrl || 'https://generativelanguage.googleapis.com').trim().replace(/\/+$/, '');
  const hasVersion = /\/v1(?:beta|alpha)?$/i.test(raw);
  const root = hasVersion ? raw : `${raw}/v1beta`;
  return `${root}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;
}

export async function streamGemini(
  req: ProviderStreamRequest,
): Promise<ProviderStreamResult> {
  const endpoint = resolveEndpoint(req.profile.model, req.profile.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    ...(req.profile.extraHeaders || {}),
  };
  if (req.apiKey) {
    headers['x-goog-api-key'] = req.apiKey;
  }

  const generationConfig: Record<string, unknown> = {};
  if (typeof req.profile.temperature === 'number' && !Number.isNaN(req.profile.temperature)) {
    generationConfig.temperature = req.profile.temperature;
  }
  if (typeof req.profile.maxTokens === 'number' && req.profile.maxTokens > 0) {
    generationConfig.maxOutputTokens = req.profile.maxTokens;
  }

  // Convert unified messages to Gemini `contents` (grouping consecutive tool responses into one user turn)
  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [];
  for (const m of req.messages) {
    if (m.role === 'tool') {
      const respPart = {
        functionResponse: {
          name: m.toolName || 'tool',
          response: { result: m.content },
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && prev.parts.some((p) => 'functionResponse' in (p as object))) {
        prev.parts.push(respPart);
      } else {
        contents.push({ role: 'user', parts: [respPart] });
      }
    } else if (m.role === 'assistant') {
      const parts: unknown[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls || []) {
        parts.push({
          functionCall: {
            name: tc.name,
            args: tc.args || {},
          },
        });
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
    } else {
      const parts: unknown[] = [];
      for (const img of m.images || []) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType || 'image/png',
            data: img.data,
          },
        });
      }
      parts.push({ text: m.content });
      contents.push({ role: 'user', parts });
    }
  }

  const payload: Record<string, unknown> = { contents };
  if (req.tools && req.tools.length > 0) {
    payload.tools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      },
    ];
  }
  if (req.systemPrompt.trim()) {
    payload.systemInstruction = {
      parts: [{ text: req.systemPrompt.trim() }],
    };
  }
  if (Object.keys(generationConfig).length > 0) {
    payload.generationConfig = generationConfig;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: req.signal,
  });

  if (!res.ok) {
    const errDetail = await readHttpErrorBody(res);
    throw new Error(`Gemini API error (${res.status}): ${errDetail}`);
  }

  if (!res.body) {
    throw new Error('Empty response stream from Gemini');
  }

  let fullContent = '';
  const toolCalls: ProviderToolCall[] = [];
  let callSeq = 0;

  await iterateSseData(res.body, req.signal, (data) => {
    try {
      const parsed = JSON.parse(data) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              text?: string;
              thought?: boolean;
              functionCall?: { name?: string; args?: Record<string, unknown> };
            }>;
          };
        }>;
        error?: { message?: string };
      };
      if (parsed.error?.message) {
        throw new Error(parsed.error.message);
      }
      const parts = parsed.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.thought) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            req.onThoughtDelta?.(part.text);
          }
          continue;
        }
        if (typeof part.text === 'string' && part.text.length > 0) {
          fullContent += part.text;
          req.onDelta(part.text);
        }
        if (part.functionCall?.name) {
          toolCalls.push({
            id: `gem-call-${++callSeq}-${Date.now().toString(36)}`,
            name: part.functionCall.name,
            args:
              part.functionCall.args && typeof part.functionCall.args === 'object'
                ? part.functionCall.args
                : {},
          });
        }
      }
    } catch (err) {
      if (err instanceof SyntaxError) return;
      throw err;
    }
  });

  return {
    content: fullContent,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
  };
}
