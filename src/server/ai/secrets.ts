import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiModelProfile } from '../../shared/types.js';

interface EddySecretsFile {
  aiApiKeys: Record<string, string>;
}

export function getSecretsPath(): string {
  return path.join(os.homedir(), '.eddy', 'secrets.json');
}

function readSecretsFile(): EddySecretsFile {
  const filePath = getSecretsPath();
  try {
    if (!fs.existsSync(filePath)) return { aiApiKeys: {} };
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return { aiApiKeys: {} };
    const parsed = JSON.parse(raw) as Partial<EddySecretsFile>;
    const aiApiKeys =
      parsed.aiApiKeys && typeof parsed.aiApiKeys === 'object' && !Array.isArray(parsed.aiApiKeys)
        ? (parsed.aiApiKeys as Record<string, string>)
        : {};
    return { aiApiKeys };
  } catch {
    return { aiApiKeys: {} };
  }
}

function writeSecretsFile(data: EddySecretsFile): void {
  const filePath = getSecretsPath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore chmod errors on unsupported filesystems
    }
  }
}

export function setProfileApiKey(profileId: string, apiKey: string): void {
  const secrets = readSecretsFile();
  const trimmed = apiKey.trim();
  if (!trimmed) {
    delete secrets.aiApiKeys[profileId];
  } else {
    secrets.aiApiKeys[profileId] = trimmed;
  }
  writeSecretsFile(secrets);
}

export function deleteProfileApiKey(profileId: string): void {
  const secrets = readSecretsFile();
  if (profileId in secrets.aiApiKeys) {
    delete secrets.aiApiKeys[profileId];
    writeSecretsFile(secrets);
  }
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
  const secrets = readSecretsFile();
  const stored = secrets.aiApiKeys[profile.id];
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
