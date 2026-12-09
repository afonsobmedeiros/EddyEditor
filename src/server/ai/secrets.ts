import type { AiModelProfile } from '../../shared/types.js';
import {
  deleteSecret,
  getSecret,
  getSecretsPath,
  setSecret,
} from '../secretsVault.js';

export { getSecretsPath };

const AI_NAMESPACE = 'ai';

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
