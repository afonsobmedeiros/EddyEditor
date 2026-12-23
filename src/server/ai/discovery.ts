import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AiAutoDiscoveryResult,
  AiCliPreset,
  AiDiscoveredSource,
  AiModelProfile,
  AiProviderKind,
} from '../../shared/types.js';
import { resolveExecutableOnPath } from './providers/cliAgent.js';
import { setProfileApiKey } from './secrets.js';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function runCliCapture(
  exe: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe);
    const child = spawn(exe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: isBatch,
      windowsHide: true,
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';
    let done = false;

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try {
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // ignore
      }
      resolve({ code: -1, stdout, stderr: stderr || 'Timed out' });
    }, timeoutMs);

    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function parseAgyModelsOutput(stdout: string, exePath: string): AiModelProfile[] {
  const profiles: AiModelProfile[] = [];
  const lines = stdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Fetching ') || line.startsWith('Available ')) continue;
    const parts = line.split('\t').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const [modelId, displayName] = parts;
      if (!/^[a-z0-9][a-z0-9._:-]+$/i.test(modelId)) continue;
      profiles.push({
        id: `agy-${slugify(modelId)}`,
        name: `Antigravity · ${displayName}`,
        provider: 'cli-agent',
        cliPreset: 'antigravity',
        cliCommand: exePath,
        model: modelId,
        builtIn: false,
      });
    }
  }
  return profiles;
}

function findAntigravityExecutable(): string | null {
  const onPath = resolveExecutableOnPath('agy');
  if (onPath) return onPath;

  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(home, '.gemini', 'antigravity-cli', 'bin', 'agy.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Antigravity', 'bin', 'agy.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'agy.exe'),
        ]
      : [
          path.join(home, '.gemini', 'antigravity-cli', 'bin', 'agy'),
          path.join(home, '.local', 'bin', 'agy'),
          '/usr/local/bin/agy',
        ];

  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) return cand;
  }
  return null;
}

export async function probeCliExecutable(
  rawExePath: string,
  presetOverride?: AiCliPreset,
): Promise<AiDiscoveredSource> {
  const resolved = resolveExecutableOnPath(rawExePath) || rawExePath.trim();
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error(`Executable not found: ${rawExePath}`);
  }

  const base = path.basename(resolved).toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');
  const preset: AiCliPreset =
    presetOverride ||
    (base === 'agy' || base === 'antigravity'
      ? 'antigravity'
      : base === 'claude'
        ? 'claude'
        : base === 'gemini'
          ? 'gemini-cli'
          : base === 'codex'
            ? 'codex'
            : 'custom');

  if (preset === 'antigravity') {
    const res = await runCliCapture(resolved, ['models'], 20_000);
    const profiles = parseAgyModelsOutput(res.stdout, resolved);
    const combinedErr = `${res.stdout}\n${res.stderr}`.toLowerCase();
    const needsLogin =
      profiles.length === 0 &&
      (combinedErr.includes('login') ||
        combinedErr.includes('auth') ||
        combinedErr.includes('sign in') ||
        combinedErr.includes('unauthenticated'));

    return {
      id: 'cli-antigravity',
      name: 'Antigravity CLI (agy)',
      kind: 'cli',
      detected: true,
      executablePath: resolved,
      authenticated: profiles.length > 0,
      loginCommand: `"${resolved}" login`,
      detail:
        profiles.length > 0
          ? `Authenticated · ${profiles.length} models discovered from your Antigravity account`
          : needsLogin
            ? 'Installed, not signed in yet — click Login to authenticate with Google'
            : res.stderr.trim().slice(0, 180) || 'Installed (no models returned)',
      profiles,
    };
  }

  if (preset === 'claude') {
    return {
      id: 'cli-claude',
      name: 'Claude Code CLI',
      kind: 'cli',
      detected: true,
      executablePath: resolved,
      authenticated: true,
      detail: 'Uses your local Claude Code authentication',
      profiles: [
        {
          id: 'cli-claude-default',
          name: 'Claude Code (Default)',
          provider: 'cli-agent',
          cliPreset: 'claude',
          cliCommand: resolved,
          model: 'sonnet',
        },
        {
          id: 'cli-claude-opus',
          name: 'Claude Code (Opus)',
          provider: 'cli-agent',
          cliPreset: 'claude',
          cliCommand: resolved,
          model: 'opus',
        },
      ],
    };
  }

  if (preset === 'gemini-cli') {
    return {
      id: 'cli-gemini',
      name: 'Gemini CLI',
      kind: 'cli',
      detected: true,
      executablePath: resolved,
      authenticated: true,
      detail: 'Uses your local Gemini CLI authentication',
      profiles: [
        {
          id: 'cli-gemini-default',
          name: 'Gemini CLI (Default)',
          provider: 'cli-agent',
          cliPreset: 'gemini-cli',
          cliCommand: resolved,
          model: '',
        },
      ],
    };
  }

  if (preset === 'codex') {
    return {
      id: 'cli-codex',
      name: 'OpenAI Codex CLI',
      kind: 'cli',
      detected: true,
      executablePath: resolved,
      authenticated: true,
      detail: 'Uses your local Codex CLI authentication',
      profiles: [
        {
          id: 'cli-codex-default',
          name: 'Codex CLI (Default)',
          provider: 'cli-agent',
          cliPreset: 'codex',
          cliCommand: resolved,
          model: '',
        },
      ],
    };
  }

  return {
    id: `cli-custom-${slugify(base || 'agent')}`,
    name: `Custom CLI (${path.basename(resolved)})`,
    kind: 'cli',
    detected: true,
    executablePath: resolved,
    authenticated: true,
    detail: 'Custom CLI agent executable',
    profiles: [
      {
        id: `cli-${slugify(base || 'custom')}-${Date.now().toString(36)}`,
        name: `CLI · ${path.basename(resolved)}`,
        provider: 'cli-agent',
        cliPreset: 'custom',
        cliCommand: resolved,
        model: 'default',
      },
    ],
  };
}

async function discoverOllama(): Promise<AiDiscoveredSource | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch('http://localhost:11434/api/tags', { signal: controller.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models || []).map((m) => m.name).filter((n): n is string => Boolean(n));
    if (models.length === 0) return null;

    return {
      id: 'local-ollama',
      name: 'Ollama (Local)',
      kind: 'local-server',
      detected: true,
      authenticated: true,
      detail: `${models.length} local model(s) running at http://localhost:11434`,
      profiles: models.map((model) => ({
        id: `ollama-${slugify(model)}`,
        name: `Ollama · ${model}`,
        provider: 'openai-compatible',
        model,
        baseUrl: 'http://localhost:11434/v1',
        temperature: 0.2,
      })),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function discoverLmStudio(): Promise<AiDiscoveredSource | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch('http://localhost:1234/v1/models', { signal: controller.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as { data?: Array<{ id?: string }> };
    const models = (data.data || []).map((m) => m.id).filter((n): n is string => Boolean(n));
    if (models.length === 0) return null;

    return {
      id: 'local-lmstudio',
      name: 'LM Studio (Local)',
      kind: 'local-server',
      detected: true,
      authenticated: true,
      detail: `${models.length} local model(s) at http://localhost:1234/v1`,
      profiles: models.map((model) => ({
        id: `lmstudio-${slugify(model)}`,
        name: `LM Studio · ${model}`,
        provider: 'openai-compatible',
        model,
        baseUrl: 'http://localhost:1234/v1',
        temperature: 0.2,
      })),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function discoverEnvApis(): AiDiscoveredSource[] {
  const sources: AiDiscoveredSource[] = [];
  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
    sources.push({
      id: 'env-gemini',
      name: 'Environment: GEMINI_API_KEY',
      kind: 'env',
      detected: true,
      authenticated: true,
      detail: 'API key detected in process environment',
      profiles: [
        {
          id: 'env-gemini-35-flash-lite',
          name: 'Gemini 3.5 Flash Lite (Env)',
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://generativelanguage.googleapis.com',
          apiKeyEnv: process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY' : 'GOOGLE_API_KEY',
        },
        {
          id: 'env-gemini-35-flash',
          name: 'Gemini 3.5 Flash (Env)',
          provider: 'gemini',
          model: 'gemini-3.5-flash',
          baseUrl: 'https://generativelanguage.googleapis.com',
          apiKeyEnv: process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY' : 'GOOGLE_API_KEY',
        },
      ],
    });
  }
  if (process.env.ANTHROPIC_API_KEY) {
    sources.push({
      id: 'env-anthropic',
      name: 'Environment: ANTHROPIC_API_KEY',
      kind: 'env',
      detected: true,
      authenticated: true,
      detail: 'API key detected in process environment',
      profiles: [
        {
          id: 'env-claude-sonnet',
          name: 'Anthropic Claude Sonnet (Env)',
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
          baseUrl: 'https://api.anthropic.com',
          apiKeyEnv: 'ANTHROPIC_API_KEY',
        },
      ],
    });
  }
  if (process.env.OPENAI_API_KEY) {
    sources.push({
      id: 'env-openai',
      name: 'Environment: OPENAI_API_KEY',
      kind: 'env',
      detected: true,
      authenticated: true,
      detail: 'API key detected in process environment',
      profiles: [
        {
          id: 'env-openai-gpt4o',
          name: 'OpenAI GPT-4o (Env)',
          provider: 'openai-compatible',
          model: 'gpt-4o',
          baseUrl: 'https://api.openai.com/v1',
          apiKeyEnv: 'OPENAI_API_KEY',
        },
      ],
    });
  }
  return sources;
}

/**
 * Explicit on-demand auto-discovery (only triggered when the user clicks "Auto-Import").
 * Respects privacy by never scanning in the background and never extracting private OAuth tokens.
 */
export async function discoverAiSources(): Promise<AiAutoDiscoveryResult> {
  const sources: AiDiscoveredSource[] = [];

  // 1. Check installed AI CLIs in parallel
  const agyExe = findAntigravityExecutable();
  const claudeExe = resolveExecutableOnPath('claude');
  const geminiCliExe = resolveExecutableOnPath('gemini');
  const codexExe = resolveExecutableOnPath('codex');

  const tasks: Array<Promise<AiDiscoveredSource | null>> = [];
  if (agyExe) tasks.push(probeCliExecutable(agyExe, 'antigravity').catch(() => null));
  if (claudeExe) tasks.push(probeCliExecutable(claudeExe, 'claude').catch(() => null));
  if (geminiCliExe) tasks.push(probeCliExecutable(geminiCliExe, 'gemini-cli').catch(() => null));
  if (codexExe) tasks.push(probeCliExecutable(codexExe, 'codex').catch(() => null));
  tasks.push(discoverOllama());
  tasks.push(discoverLmStudio());

  const results = await Promise.all(tasks);
  for (const r of results) {
    if (r) sources.push(r);
  }

  for (const envSource of discoverEnvApis()) {
    sources.push(envSource);
  }

  return { sources };
}

function normalizeProvider(raw: unknown): AiProviderKind {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'cli-agent' || s === 'cli' || s === 'antigravity') return 'cli-agent';
  if (s === 'anthropic' || s === 'claude') return 'anthropic';
  if (s === 'gemini' || s === 'google' || s === 'google-gemini') return 'gemini';
  return 'openai-compatible';
}

/**
 * Parses model definitions from a user-selected JSON file or pasted JSON text.
 * Supports:
 * - Eddy config.json ({ ai: { profiles: [...] } })
 * - Exported Eddy profile array ([{ id, name, provider, model, ... }])
 * - Generic { profiles: [...] } or { models: [...] } (Continue / LiteLLM / custom configs)
 * - Claude Code settings.json ({ env: { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ... }, models: { "<id>": { name } } })
 * If an imported entry includes a plaintext apiKey (or non-empty ANTHROPIC_AUTH_TOKEN), it is migrated
 * securely into ~/.eddy/secrets.json and stripped from the returned profile object so it is never saved into .eddy/config.json.
 */
export function importProfilesFromJson(opts: {
  filePath?: string;
  jsonText?: string;
}): { profiles: AiModelProfile[]; importedSecrets: number; sourceLabel: string } {
  let rawText = opts.jsonText || '';
  let sourceLabel = 'Pasted JSON';

  if (opts.filePath && opts.filePath.trim()) {
    const resolved = path.resolve(opts.filePath.trim());
    if (!fs.existsSync(resolved)) {
      throw new Error(`File not found: ${resolved}`);
    }
    rawText = fs.readFileSync(resolved, 'utf8');
    sourceLabel = resolved;
  }

  if (!rawText.trim()) {
    throw new Error('Provide a JSON file path or paste JSON content to import.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON: ${(err as Error).message}`);
  }

  let rawEntries: unknown[] = [];
  let defaultProvider: AiProviderKind | undefined;
  let defaultBaseUrl: string | undefined;
  let defaultApiKeyEnv: string | undefined;
  let sharedPlaintextToken: string | undefined;

  if (Array.isArray(parsed)) {
    rawEntries = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const envObj =
      obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env)
        ? (obj.env as Record<string, unknown>)
        : undefined;

    const hasAnthropicEnv = Boolean(
      envObj &&
        ('ANTHROPIC_BASE_URL' in envObj ||
          'ANTHROPIC_AUTH_TOKEN' in envObj ||
          'ANTHROPIC_API_KEY' in envObj ||
          'ANTHROPIC_MODEL' in envObj ||
          'ANTHROPIC_DEFAULT_SONNET_MODEL' in envObj ||
          'ANTHROPIC_DEFAULT_HAIKU_MODEL' in envObj ||
          'ANTHROPIC_DEFAULT_OPUS_MODEL' in envObj),
    );

    if (hasAnthropicEnv && envObj) {
      defaultProvider = 'anthropic';
      if (typeof envObj.ANTHROPIC_BASE_URL === 'string' && envObj.ANTHROPIC_BASE_URL.trim()) {
        defaultBaseUrl = envObj.ANTHROPIC_BASE_URL.trim();
      }
      if ('ANTHROPIC_AUTH_TOKEN' in envObj) {
        defaultApiKeyEnv = 'ANTHROPIC_AUTH_TOKEN';
        if (typeof envObj.ANTHROPIC_AUTH_TOKEN === 'string' && envObj.ANTHROPIC_AUTH_TOKEN.trim()) {
          sharedPlaintextToken = envObj.ANTHROPIC_AUTH_TOKEN.trim();
        }
      } else if ('ANTHROPIC_API_KEY' in envObj) {
        defaultApiKeyEnv = 'ANTHROPIC_API_KEY';
        if (typeof envObj.ANTHROPIC_API_KEY === 'string' && envObj.ANTHROPIC_API_KEY.trim()) {
          sharedPlaintextToken = envObj.ANTHROPIC_API_KEY.trim();
        }
      }
    }

    if (obj.ai && typeof obj.ai === 'object' && Array.isArray((obj.ai as Record<string, unknown>).profiles)) {
      rawEntries = (obj.ai as Record<string, unknown>).profiles as unknown[];
    } else if (Array.isArray(obj.profiles)) {
      rawEntries = obj.profiles;
    } else if (Array.isArray(obj.models)) {
      rawEntries = obj.models;
    } else if (obj.models && typeof obj.models === 'object' && !Array.isArray(obj.models)) {
      // Claude Code settings.json format: "models": { "provider/model-id": { "name": "Display Name" } }
      const modelsMap = obj.models as Record<string, unknown>;
      rawEntries = Object.entries(modelsMap).map(([modelKey, meta]) => {
        const key = modelKey.trim();
        if (typeof meta === 'string') {
          return { model: key, name: meta.trim() || key };
        }
        if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
          const m = meta as Record<string, unknown>;
          return {
            ...m,
            model: String(m.model || m.modelId || key).trim(),
            name: String(m.name || m.title || key).trim(),
          };
        }
        return { model: key, name: key };
      });
    } else if (hasAnthropicEnv && envObj) {
      // Fall back to ANTHROPIC_*_MODEL env entries when no explicit models map/array is present
      const envModelKeys = [
        ['ANTHROPIC_MODEL', 'Claude Model'],
        ['ANTHROPIC_DEFAULT_SONNET_MODEL', 'Claude Sonnet'],
        ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'Claude Opus'],
        ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'Claude Haiku'],
      ] as const;
      const seen = new Set<string>();
      for (const [k, label] of envModelKeys) {
        const val = typeof envObj[k] === 'string' ? envObj[k].trim() : '';
        if (val && !seen.has(val)) {
          seen.add(val);
          rawEntries.push({ model: val, name: label });
        }
      }
    } else if (typeof obj.model === 'string') {
      rawEntries = [obj];
    }
  }

  if (rawEntries.length === 0) {
    throw new Error(
      'No AI model profiles found in JSON. Expected an array, { ai: { profiles } }, { profiles }, { models } (array or object map), or Claude settings.json with env.ANTHROPIC_* keys.',
    );
  }

  const profiles: AiModelProfile[] = [];
  let importedSecrets = 0;

  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const model = String(rec.model || rec.modelId || '').trim();
    const cliCommand = typeof rec.cliCommand === 'string' ? rec.cliCommand.trim() : undefined;
    if (!model && !cliCommand) continue;

    const provider = rec.provider ? normalizeProvider(rec.provider) : defaultProvider || 'openai-compatible';
    const name = String(rec.name || rec.title || model || cliCommand || `Imported ${i + 1}`).trim();
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : `imported-${slugify(name || model)}-${i + 1}`;

    const baseUrl =
      typeof rec.baseUrl === 'string' && rec.baseUrl.trim()
        ? rec.baseUrl.trim()
        : typeof rec.apiBase === 'string' && rec.apiBase.trim()
          ? rec.apiBase.trim()
          : defaultBaseUrl;

    const apiKeyEnv =
      typeof rec.apiKeyEnv === 'string' && rec.apiKeyEnv.trim()
        ? rec.apiKeyEnv.trim()
        : defaultApiKeyEnv;

    // Migrate any embedded plaintext apiKey / shared ANTHROPIC_AUTH_TOKEN safely to ~/.eddy/secrets.json
    const secretToStore =
      typeof rec.apiKey === 'string' && rec.apiKey.trim()
        ? rec.apiKey.trim()
        : sharedPlaintextToken;
    if (secretToStore) {
      setProfileApiKey(id, secretToStore);
      importedSecrets++;
    }

    profiles.push({
      id,
      name,
      provider,
      model: model || 'default',
      baseUrl: baseUrl || undefined,
      apiKeyEnv: apiKeyEnv || undefined,
      cliPreset: typeof rec.cliPreset === 'string' ? (rec.cliPreset as AiCliPreset) : undefined,
      cliCommand: cliCommand || undefined,
      cliArgs: Array.isArray(rec.cliArgs) ? rec.cliArgs.map(String) : undefined,
      temperature: typeof rec.temperature === 'number' ? rec.temperature : undefined,
      maxTokens: typeof rec.maxTokens === 'number' ? rec.maxTokens : undefined,
      builtIn: false,
    });
  }

  if (profiles.length === 0) {
    throw new Error('Could not parse any valid model entries from JSON.');
  }

  return { profiles, importedSecrets, sourceLabel };
}

/**
 * Opens a native OS file picker dialog on the host so the user can pick a CLI executable
 * or JSON config file from any non-conventional directory.
 */
export function browseAiFileOnHost(
  kind: 'cli' | 'json',
  workspaceRoot: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const startDir = fs.existsSync(workspaceRoot) ? workspaceRoot : os.homedir();

    if (process.platform === 'win32') {
      const escapedStart = startDir.replace(/'/g, "''");
      const filter =
        kind === 'json'
          ? 'JSON Config (*.json)|*.json|All files (*.*)|*.*'
          : 'CLI Executable (*.exe;*.cmd;*.bat)|*.exe;*.cmd;*.bat|All files (*.*)|*.*';
      const title =
        kind === 'json'
          ? 'Select AI Configuration JSON File'
          : 'Select AI CLI Executable (e.g. agy.exe, claude.exe)';
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
        `$dlg.Title = '${title}'`,
        `$dlg.InitialDirectory = '${escapedStart}'`,
        `$dlg.Filter = '${filter}'`,
        'if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }',
      ].join('; ');

      const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      let out = '';
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.on('error', () => resolve(null));
      child.on('close', () => resolve(out.trim() || null));
      return;
    }

    if (process.platform === 'darwin') {
      const script =
        kind === 'json'
          ? 'POSIX path of (choose file of type {"public.json"} with prompt "Select AI Config JSON")'
          : 'POSIX path of (choose file with prompt "Select AI CLI Executable")';
      const child = spawn('osascript', ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.on('error', () => resolve(null));
      child.on('close', () => resolve(out.trim() || null));
      return;
    }

    if (process.platform === 'linux') {
      const title = kind === 'json' ? 'Select AI Config JSON' : 'Select AI CLI Executable';
      const zArgs = ['--file-selection', `--title=${title}`];
      if (kind === 'json') {
        zArgs.push('--file-filter=JSON files (*.json) | *.json');
      }
      const child = spawn('zenity', zArgs, { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.on('close', (code) => {
        if (code === 0 && out.trim()) {
          resolve(out.trim());
          return;
        }
        resolve(null);
      });
      child.on('error', () => {
        const kArgs = ['--getopenfilename', os.homedir(), ...(kind === 'json' ? ['*.json|JSON files'] : [])];
        const kChild = spawn('kdialog', kArgs, { stdio: ['ignore', 'pipe', 'ignore'] });
        let kOut = '';
        kChild.stdout.on('data', (d: Buffer) => {
          kOut += d.toString('utf8');
        });
        kChild.on('close', () => resolve(kOut.trim() || null));
        kChild.on('error', () => resolve(null));
      });
      return;
    }

    resolve(null);
  });
}
