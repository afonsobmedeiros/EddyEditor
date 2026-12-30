import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type VaultKeyProtection = 'windows-dpapi' | 'linux-secret-service' | 'pbkdf2-aes-256-gcm';

export interface VaultInfo {
  path: string;
  keyPath: string;
  encrypted: boolean;
  algorithm: 'aes-256-gcm';
  keyProtection: VaultKeyProtection;
  entryCount: number;
}

interface EncryptedSecretsFileV2 {
  version: 2;
  encrypted: true;
  algorithm: 'aes-256-gcm';
  keyProtection: VaultKeyProtection;
  entries: Record<string, string>;
}

interface LegacySecretsFileV1 {
  aiApiKeys?: Record<string, string>;
  entries?: Record<string, string>;
  version?: number;
}

const ENC_PREFIX = 'enc:v1:';
const DPAPI_PREFIX = 'dpapi:v1:';
const LINUX_SECRET_PREFIX = 'secret-service:v1:';
const KDF_PREFIX = 'kdf:v1:';
const APP_ENTROPY = 'eddy-editor-secrets-vault-v1';

let cachedMasterKey: Buffer | null = null;
let cachedProtection: VaultKeyProtection | null = null;

function getEddyHomeDir(): string {
  return process.env.EDDY_HOME_DIR || path.join(os.homedir(), '.eddy');
}

export function getSecretsPath(): string {
  return path.join(getEddyHomeDir(), 'secrets.json');
}

export function getVaultKeyPath(): string {
  return path.join(getEddyHomeDir(), '.vault.key');
}

function ensureDir(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeRestrictedFile(filePath: string, content: string): void {
  ensureDir(filePath);
  fs.writeFileSync(filePath, content, {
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

function deriveLocalWrapKey(salt: Buffer): Buffer {
  let username = 'user';
  try {
    username = os.userInfo().username || 'user';
  } catch {
    username = process.env.USERNAME || process.env.USER || 'user';
  }
  const material = `${APP_ENTROPY}|${username}|${os.homedir()}|${os.hostname()}`;
  return crypto.pbkdf2Sync(material, salt, 120_000, 32, 'sha256');
}

function runWindowsDpapi(mode: 'protect' | 'unprotect', payloadBase64: string): string {
  const entropyB64 = Buffer.from(APP_ENTROPY, 'utf8').toString('base64');
  const psScript =
    mode === 'protect'
      ? [
          "$ProgressPreference = 'SilentlyContinue'",
          'Add-Type -AssemblyName System.Security',
          '$raw = [Convert]::FromBase64String($env:EDDY_VAULT_PAYLOAD)',
          `$ent = [Convert]::FromBase64String('${entropyB64}')`,
          '$out = [System.Security.Cryptography.ProtectedData]::Protect($raw, $ent, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
          '[Console]::Out.Write([Convert]::ToBase64String($out))',
        ].join('; ')
      : [
          "$ProgressPreference = 'SilentlyContinue'",
          'Add-Type -AssemblyName System.Security',
          '$raw = [Convert]::FromBase64String($env:EDDY_VAULT_PAYLOAD)',
          `$ent = [Convert]::FromBase64String('${entropyB64}')`,
          '$out = [System.Security.Cryptography.ProtectedData]::Unprotect($raw, $ent, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
          '[Console]::Out.Write([Convert]::ToBase64String($out))',
        ].join('; ');

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const result = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      env: { ...process.env, EDDY_VAULT_PAYLOAD: payloadBase64 },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 15_000,
    },
  );
  const trimmed = result.trim();
  if (!trimmed) {
    throw new Error(`Windows DPAPI ${mode} returned empty output`);
  }
  return trimmed;
}

function runLinuxSecretTool(mode: 'store' | 'lookup', keyId: string, payloadBase64?: string): string {
  if (mode === 'store') {
    execFileSync(
      'secret-tool',
      ['store', '--label=Eddy Editor Vault Master Key', 'application', 'eddy-editor', 'key-id', keyId],
      {
        input: payloadBase64 || '',
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 5_000,
      },
    );
    return keyId;
  }
  const result = execFileSync(
    'secret-tool',
    ['lookup', 'application', 'eddy-editor', 'key-id', keyId],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5_000,
    },
  );
  const trimmed = result.trim();
  if (!trimmed) {
    throw new Error('Linux Secret Service lookup returned empty output');
  }
  return trimmed;
}

function wrapMasterKey(masterKey: Buffer): { serialized: string; protection: VaultKeyProtection } {
  if (process.platform === 'win32' && process.env.EDDY_VAULT_DISABLE_DPAPI !== '1') {
    try {
      const protectedB64 = runWindowsDpapi('protect', masterKey.toString('base64'));
      return { serialized: `${DPAPI_PREFIX}${protectedB64}`, protection: 'windows-dpapi' };
    } catch {
      // Fall back to PBKDF2 + AES-256-GCM if PowerShell/DPAPI is unavailable
    }
  }

  if (process.platform === 'linux' && process.env.EDDY_VAULT_DISABLE_KEYRING !== '1') {
    try {
      const keyId = crypto.createHash('sha256').update(getEddyHomeDir()).digest('hex').slice(0, 16);
      runLinuxSecretTool('store', keyId, masterKey.toString('base64'));
      return { serialized: `${LINUX_SECRET_PREFIX}${keyId}`, protection: 'linux-secret-service' };
    } catch {
      // Fall back gracefully to PBKDF2 + AES-256-GCM when secret-tool / libsecret is not installed or headless
    }
  }

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const wrapKey = deriveLocalWrapKey(salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', wrapKey, iv);
  cipher.setAAD(Buffer.from(APP_ENTROPY, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(masterKey), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    serialized: `${KDF_PREFIX}${salt.toString('hex')}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`,
    protection: 'pbkdf2-aes-256-gcm',
  };
}

function unwrapMasterKey(serialized: string): { masterKey: Buffer; protection: VaultKeyProtection } {
  const trimmed = serialized.trim();
  if (trimmed.startsWith(DPAPI_PREFIX)) {
    const b64 = trimmed.slice(DPAPI_PREFIX.length);
    const plainB64 = runWindowsDpapi('unprotect', b64);
    const key = Buffer.from(plainB64, 'base64');
    if (key.length !== 32) {
      throw new Error('Invalid decrypted vault master key length');
    }
    return { masterKey: key, protection: 'windows-dpapi' };
  }

  if (trimmed.startsWith(LINUX_SECRET_PREFIX)) {
    const keyId = trimmed.slice(LINUX_SECRET_PREFIX.length).trim();
    const plainB64 = runLinuxSecretTool('lookup', keyId);
    const key = Buffer.from(plainB64, 'base64');
    if (key.length !== 32) {
      throw new Error('Invalid decrypted Linux Secret Service vault master key length');
    }
    return { masterKey: key, protection: 'linux-secret-service' };
  }

  if (trimmed.startsWith(KDF_PREFIX)) {
    const parts = trimmed.slice(KDF_PREFIX.length).split(':');
    if (parts.length !== 4) {
      throw new Error('Malformed KDF vault key');
    }
    const [saltHex, ivHex, tagHex, dataHex] = parts;
    const salt = Buffer.from(saltHex, 'hex');
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const data = Buffer.from(dataHex, 'hex');
    const wrapKey = deriveLocalWrapKey(salt);
    const decipher = crypto.createDecipheriv('aes-256-gcm', wrapKey, iv);
    decipher.setAAD(Buffer.from(APP_ENTROPY, 'utf8'));
    decipher.setAuthTag(tag);
    const key = Buffer.concat([decipher.update(data), decipher.final()]);
    if (key.length !== 32) {
      throw new Error('Invalid unwrapped vault master key length');
    }
    return { masterKey: key, protection: 'pbkdf2-aes-256-gcm' };
  }

  throw new Error('Unsupported vault key format');
}

function getOrCreateMasterKey(): { masterKey: Buffer; protection: VaultKeyProtection } {
  if (cachedMasterKey && cachedProtection) {
    return { masterKey: cachedMasterKey, protection: cachedProtection };
  }

  const keyPath = getVaultKeyPath();
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8');
    if (raw.trim()) {
      const unwrapped = unwrapMasterKey(raw);
      cachedMasterKey = unwrapped.masterKey;
      cachedProtection = unwrapped.protection;
      return unwrapped;
    }
  }

  const masterKey = crypto.randomBytes(32);
  const wrapped = wrapMasterKey(masterKey);
  writeRestrictedFile(keyPath, wrapped.serialized + '\n');
  cachedMasterKey = masterKey;
  cachedProtection = wrapped.protection;
  return { masterKey, protection: wrapped.protection };
}

function encryptEntry(fullKey: string, plaintext: string, masterKey: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  cipher.setAAD(Buffer.from(fullKey, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

function decryptEntry(fullKey: string, encoded: string, masterKey: Buffer): string | null {
  if (!encoded.startsWith(ENC_PREFIX)) {
    return encoded;
  }
  const parts = encoded.slice(ENC_PREFIX.length).split(':');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, cipherHex] = parts;
  try {
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const ciphertext = Buffer.from(cipherHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
    decipher.setAAD(Buffer.from(fullKey, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function makeFullKey(namespace: string, key: string): string {
  return `${namespace.trim()}:${key.trim()}`;
}

function readAndMigrateVault(): EncryptedSecretsFileV2 {
  const secretsPath = getSecretsPath();
  const { masterKey, protection } = getOrCreateMasterKey();

  const empty: EncryptedSecretsFileV2 = {
    version: 2,
    encrypted: true,
    algorithm: 'aes-256-gcm',
    keyProtection: protection,
    entries: {},
  };

  if (!fs.existsSync(secretsPath)) {
    return empty;
  }

  let parsed: LegacySecretsFileV1;
  try {
    const raw = fs.readFileSync(secretsPath, 'utf8');
    if (!raw.trim()) return empty;
    parsed = JSON.parse(raw) as LegacySecretsFileV1;
  } catch {
    return empty;
  }

  let needsSave = parsed.version !== 2 || !parsed.entries;
  const entries: Record<string, string> = {};

  // Migrate legacy v1 plaintext aiApiKeys into encrypted entries
  if (parsed.aiApiKeys && typeof parsed.aiApiKeys === 'object' && !Array.isArray(parsed.aiApiKeys)) {
    needsSave = true;
    for (const [id, val] of Object.entries(parsed.aiApiKeys)) {
      if (typeof val === 'string' && val.trim()) {
        const fk = makeFullKey('ai', id);
        entries[fk] = val.startsWith(ENC_PREFIX) ? val : encryptEntry(fk, val.trim(), masterKey);
      }
    }
  }

  if (parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) {
    for (const [fk, val] of Object.entries(parsed.entries)) {
      if (typeof val !== 'string' || !val.trim()) continue;
      if (val.startsWith(ENC_PREFIX)) {
        entries[fk] = val;
      } else {
        needsSave = true;
        entries[fk] = encryptEntry(fk, val.trim(), masterKey);
      }
    }
  }

  const next: EncryptedSecretsFileV2 = {
    version: 2,
    encrypted: true,
    algorithm: 'aes-256-gcm',
    keyProtection: protection,
    entries,
  };

  if (needsSave) {
    writeVaultFile(next);
  }

  return next;
}

function writeVaultFile(vault: EncryptedSecretsFileV2): void {
  writeRestrictedFile(getSecretsPath(), JSON.stringify(vault, null, 2) + '\n');
}

export function ensureSecretsMigrated(): void {
  if (fs.existsSync(getSecretsPath())) {
    readAndMigrateVault();
  }
}

export function setSecret(namespace: string, key: string, plaintext: string): void {
  const { masterKey, protection } = getOrCreateMasterKey();
  const vault = readAndMigrateVault();
  vault.keyProtection = protection;
  const fk = makeFullKey(namespace, key);
  const trimmed = plaintext.trim();
  if (!trimmed) {
    delete vault.entries[fk];
  } else {
    vault.entries[fk] = encryptEntry(fk, trimmed, masterKey);
  }
  writeVaultFile(vault);
}

/**
 * Stores a secret preserving exact UTF-8 bytes/whitespace (no trimming).
 * Deletes the entry only when plaintext is empty string.
 */
export function setSecretExact(namespace: string, key: string, plaintext: string): void {
  const { masterKey, protection } = getOrCreateMasterKey();
  const vault = readAndMigrateVault();
  vault.keyProtection = protection;
  const fk = makeFullKey(namespace, key);
  if (plaintext.length === 0) {
    delete vault.entries[fk];
  } else {
    vault.entries[fk] = encryptEntry(fk, plaintext, masterKey);
  }
  writeVaultFile(vault);
}

export function getSecret(namespace: string, key: string): string | null {
  const vault = readAndMigrateVault();
  const fk = makeFullKey(namespace, key);
  const enc = vault.entries[fk];
  if (!enc) return null;
  const { masterKey } = getOrCreateMasterKey();
  return decryptEntry(fk, enc, masterKey);
}

export function deleteSecret(namespace: string, key: string): void {
  const vault = readAndMigrateVault();
  const fk = makeFullKey(namespace, key);
  if (fk in vault.entries) {
    delete vault.entries[fk];
    writeVaultFile(vault);
  }
}

export function hasSecret(namespace: string, key: string): boolean {
  const vault = readAndMigrateVault();
  const fk = makeFullKey(namespace, key);
  return Boolean(vault.entries[fk]);
}

export function listSecretKeys(namespace: string): string[] {
  const vault = readAndMigrateVault();
  const prefix = `${namespace.trim()}:`;
  return Object.keys(vault.entries)
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length));
}

export function getVaultInfo(): VaultInfo {
  const { protection } = getOrCreateMasterKey();
  const vault = readAndMigrateVault();
  return {
    path: getSecretsPath(),
    keyPath: getVaultKeyPath(),
    encrypted: true,
    algorithm: 'aes-256-gcm',
    keyProtection: vault.keyProtection || protection,
    entryCount: Object.keys(vault.entries).length,
  };
}

/** Internal helper for tests that switch EDDY_HOME_DIR */
export function resetVaultCache(): void {
  cachedMasterKey = null;
  cachedProtection = null;
}
