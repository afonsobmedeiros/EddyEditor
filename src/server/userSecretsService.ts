import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EnvVarEntry } from '../shared/types.js';
import {
  deleteSecret,
  getSecret,
  getVaultInfo,
  listSecretKeys,
  setSecretExact,
} from './secretsVault.js';

const SENSITIVE_KEY_RE =
  /(?:^|_|-)(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTH|PAT|CREDENTIAL|CLIENT_SECRET|CONN(?:ECTION)?_?STR(?:ING)?|JWT|SESSION|COOKIE|SIGNING)(?:$|_|-)/i;

export function isSensitiveEnvKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

export function getProjectSecretsNamespace(workspaceRoot: string): string {
  const norm = path.resolve(workspaceRoot || '.').toLowerCase();
  const hash = crypto.createHash('sha256').update(norm).digest('hex').slice(0, 12);
  return `user-secret:proj:${hash}`;
}

export const GLOBAL_SECRETS_NAMESPACE = 'user-secret:global';

function parseDotEnvFile(filePath: string): Map<string, string> {
  const map = new Map<string, string>();
  try {
    if (!fs.existsSync(filePath)) return map;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim().replace(/^export\s+/, '');
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (k) map.set(k, v);
    }
  } catch {
    // ignore unreadable .env
  }
  return map;
}

/**
 * Returns all mapped environment variables and vault secrets.
 * SECURITY: Secret values are NEVER included in this response — only key names and sources.
 */
export function listEnvAndSecrets(workspaceRoot: string): {
  entries: EnvVarEntry[];
  vault: ReturnType<typeof getVaultInfo>;
} {
  const entries: EnvVarEntry[] = [];
  const projNs = getProjectSecretsNamespace(workspaceRoot);

  // 1. Project vault secrets (never return values)
  for (const key of listSecretKeys(projNs).sort()) {
    entries.push({ key, source: 'vault:project', isSecret: true });
  }

  // 2. Global vault secrets (never return values)
  for (const key of listSecretKeys(GLOBAL_SECRETS_NAMESPACE).sort()) {
    entries.push({ key, source: 'vault:global', isSecret: true });
  }

  // 3. Local .env / .env.local files (treated as secrets by default — never return values)
  const dotEnvKeys = new Set<string>();
  for (const fname of ['.env', '.env.local']) {
    const parsed = parseDotEnvFile(path.join(workspaceRoot, fname));
    for (const k of parsed.keys()) dotEnvKeys.add(k);
  }
  for (const key of Array.from(dotEnvKeys).sort()) {
    entries.push({ key, source: '.env', isSecret: true });
  }

  // 4. Runtime process.env (mask sensitive keys)
  for (const key of Object.keys(process.env).sort()) {
    const isSecret = isSensitiveEnvKey(key);
    entries.push({
      key,
      source: 'process.env',
      isSecret,
      ...(isSecret ? {} : { value: process.env[key] ?? '' }),
    });
  }

  return { entries, vault: getVaultInfo() };
}

/**
 * Local-only single-key reveal for the authenticated Eddy UI eye button.
 */
export function revealEnvOrSecret(
  workspaceRoot: string,
  source: EnvVarEntry['source'],
  key: string,
): string | null {
  const cleanKey = key.trim();
  if (!cleanKey) return null;
  if (source === 'vault:project') {
    return getSecret(getProjectSecretsNamespace(workspaceRoot), cleanKey);
  }
  if (source === 'vault:global') {
    return getSecret(GLOBAL_SECRETS_NAMESPACE, cleanKey);
  }
  if (source === '.env') {
    for (const fname of ['.env.local', '.env']) {
      const parsed = parseDotEnvFile(path.join(workspaceRoot, fname));
      if (parsed.has(cleanKey)) return parsed.get(cleanKey) ?? '';
    }
    return null;
  }
  if (source === 'process.env') {
    return process.env[cleanKey] ?? null;
  }
  return null;
}

export function setUserSecret(
  workspaceRoot: string,
  scope: 'project' | 'global',
  key: string,
  value: string,
): void {
  const cleanKey = key.trim();
  if (!cleanKey) throw new Error('Secret key is required.');
  const ns = scope === 'global' ? GLOBAL_SECRETS_NAMESPACE : getProjectSecretsNamespace(workspaceRoot);
  setSecretExact(ns, cleanKey, value);
}

export function deleteUserSecret(
  workspaceRoot: string,
  scope: 'project' | 'global',
  key: string,
): void {
  const cleanKey = key.trim();
  if (!cleanKey) return;
  const ns = scope === 'global' ? GLOBAL_SECRETS_NAMESPACE : getProjectSecretsNamespace(workspaceRoot);
  deleteSecret(ns, cleanKey);
}
