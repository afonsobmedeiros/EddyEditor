import type { AiModelProfile } from '../../shared/types.js';
import {
  deleteSecret,
  getSecret,
  getSecretsPath,
  listSecretKeys,
  setSecret,
} from '../secretsVault.js';

export { getSecretsPath };

const AI_NAMESPACE = 'ai';
const CHAT_SECRET_NAMESPACE = 'ai-env';
const CHAT_SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function normalizeChatSecretName(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^\$/, '')
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

export function isValidChatSecretName(name: string): boolean {
  return CHAT_SECRET_NAME_RE.test(name);
}

/** Returns ONLY secret variable names (never values). */
export function listChatSecretNames(): string[] {
  return listSecretKeys(CHAT_SECRET_NAMESPACE)
    .filter((k) => CHAT_SECRET_NAME_RE.test(k))
    .sort((a, b) => a.localeCompare(b));
}

export function setChatSecret(rawName: string, plaintext: string): string {
  const name = normalizeChatSecretName(rawName);
  if (!isValidChatSecretName(name)) {
    throw new Error('Invalid secret name. Use UPPER_SNAKE_CASE (e.g. API_TOKEN, DB_PASSWORD).');
  }
  setSecret(CHAT_SECRET_NAMESPACE, name, plaintext);
  return name;
}

export function deleteChatSecret(rawName: string): string {
  const name = normalizeChatSecretName(rawName);
  if (!isValidChatSecretName(name)) {
    throw new Error('Invalid secret name.');
  }
  deleteSecret(CHAT_SECRET_NAMESPACE, name);
  return name;
}

/** Decrypts chat secrets solely for injecting into local subprocess environment variables. */
export function getChatSecretEnvMap(): Record<string, string> {
  const envMap: Record<string, string> = {};
  for (const name of listChatSecretNames()) {
    const val = getSecret(CHAT_SECRET_NAMESPACE, name);
    if (val && val.length > 0) {
      envMap[name] = val;
    }
  }
  return envMap;
}

/** Safe metadata-only prompt hint containing secret variable NAMES (never plaintext values). */
export function buildChatSecretsPromptHint(): string {
  const names = listChatSecretNames();
  if (names.length === 0) return '';
  return (
    `\nUser-provided secure secrets (injected as environment variables when running commands — ` +
    `reference them as $NAME on POSIX/PowerShell or $env:NAME on PowerShell; ` +
    `NEVER print, echo, log, or write their raw values into files, commits, or responses): ` +
    names.join(', ') +
    '.'
  );
}

/** Masks any stored chat secret value (length >= 6) from text before showing to AI or saving to disk. */
export function redactChatSecrets(text: string): string {
  if (!text) return text;
  const envMap = getChatSecretEnvMap();
  const entries = Object.entries(envMap)
    .filter(([, val]) => val.length >= 6)
    .sort((a, b) => b[1].length - a[1].length);
  if (entries.length === 0) return text;

  let out = text;
  for (const [name, val] of entries) {
    if (out.includes(val)) {
      out = out.split(val).join(`[REDACTED:${name}]`);
    }
  }
  return out;
}

export function setProfileApiKey(profileId: string, apiKey: string): void {
  setSecret(AI_NAMESPACE, profileId, apiKey);
}

export function deleteProfileApiKey(profileId: string): void {
  deleteSecret(AI_NAMESPACE, profileId);
}

export function isLocalBaseUrl(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0';
  } catch {
    return false;
  }
}

export interface ResolvedApiKey {
  key: string;
  source: 'secret' | 'env' | 'none';
}

export function resolveProfileApiKey(profile: AiModelProfile): ResolvedApiKey {
  const stored = getSecret(AI_NAMESPACE, profile.id);
  if (stored && stored.trim()) {
    return { key: stored.trim(), source: 'secret' };
  }

  if (profile.apiKeyEnv && profile.apiKeyEnv.trim()) {
    const envName = profile.apiKeyEnv.trim().replace(/^\$/, '');
    const envVal = process.env[envName];
    if (envVal && envVal.trim()) {
      return { key: envVal.trim(), source: 'env' };
    }
  }

  if (profile.provider === 'gemini') {
    const val = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (val && val.trim()) return { key: val.trim(), source: 'env' };
  } else if (profile.provider === 'anthropic') {
    const val = process.env.ANTHROPIC_API_KEY;
    if (val && val.trim()) return { key: val.trim(), source: 'env' };
  } else if (profile.provider === 'openai-compatible') {
    if (!profile.baseUrl || profile.baseUrl.includes('api.openai.com')) {
      const val = process.env.OPENAI_API_KEY;
      if (val && val.trim()) return { key: val.trim(), source: 'env' };
    }
  }

  return { key: '', source: 'none' };
}
