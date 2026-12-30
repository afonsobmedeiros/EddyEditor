import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EddyConfig } from '../shared/types.js';
import { ensureSecretsMigrated, setSecret } from './secretsVault.js';

export const DEFAULT_CONFIG: EddyConfig = {
  server: {
    port: 0,
    openOnStart: true,
    shutdownOnClose: true,
  },
  privacy: {
    disableThirdPartyTelemetry: true,
    disableAiCliTelemetry: false,
  },
  updates: {
    autoUpdate: false,
    channel: 'stable',
    checkIntervalMinutes: 120,
    checkEnabled: true,
  },
  browser: {
    mode: 'default',
    customExecutable: '',
    appMode: true,
    userDataDir: '',
    extraArgs: [],
  },
  editor: {
    language: 'en',
    theme: 'eddy-dark',
    fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace",
    fontSize: 14,
    lineHeight: 1.6,
    tabSize: 4,
    insertSpaces: true,
    wordWrap: false,
    lineNumbers: true,
    highlightActiveLine: true,
    codeFolding: true,
    bracketMatching: true,
    indentGuides: true,
    readOnlyByDefault: false,
    previewTabs: true,
    stickyScroll: true,
  },
  autocomplete: {
    enabled: true,
    activateOnTyping: true,
    minWordLength: 2,
    maxResults: 40,
    autoImportOnAccept: false,
    defaultLspMode: 'auto',
    languages: {},
    customSnippets: {},
  },
  lsp: {
    servers: [],
  },
  python: {
    interpreterPath: 'auto',
    activateInTerminal: true,
  },
  debug: {
    enabled: true,
    openConsoleOnStart: true,
    hoverEvaluation: true,
    justMyCode: true,
    breakOnUncaughtExceptions: true,
    breakOnAllExceptions: false,
    adapters: [],
  },
  ai: {
    enabled: true,
    activeProfileId: 'gemini-default',
    defaultMode: 'agent',
    chatStorageScope: 'workspace',
    includeActiveFileByDefault: true,
    loadRulesFiles: true,
    maxAgentIterations: 0,
    maxHistoryMessages: 0,
    maxAttachmentChars: 0,
    maxToolOutputChars: 0,
    maxRuleFileChars: 0,
    maxPriorContextChars: 0,
    commandTimeoutSeconds: 0,
    mcpTimeoutSeconds: 0,
    requestTimeoutSeconds: 0,
    autoApproveEdits: false,
    autoApproveCommands: false,
    autoApproveMcpTools: false,
    notifyWhenUnfocused: true,
    preferEddyToolsOverMcp: false,
    mcpServers: [],
    systemPrompt:
      'You are an expert software engineering assistant integrated into Eddy, a lightweight code editor. Be thorough, accurate, and format code snippets with proper Markdown fenced code blocks including the language tag.',
    profiles: [],
  },
  git: {
    ghostRepoEnabled: true,
    showUntrackedWorktree: true,
  },
  plugins: {
    enabled: true,
    disabledIds: [],
    settings: {},
  },
  terminal: {
    defaultShell: 'auto',
    fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
    fontSize: 13,
    cursorBlink: true,
    scrollback: 5000,
    customProfiles: [],
  },
  explorer: {
    showHidden: false,
    hideCommonDotPaths: true,
    extraHiddenPaths: [],
    respectGitignore: true,
    excludePatterns: ['.git', 'node_modules', '__pycache__', '.vs', 'dist', 'obj'],
  },
  secrets: {
    injectionTemplates: {
      python: 'os.environ["{{KEY}}"]',
      javascript: 'process.env.{{KEY}}',
      typescript: 'process.env.{{KEY}}',
      csharp: 'Environment.GetEnvironmentVariable("{{KEY}}")',
      json: '"${secret:{{KEY}}}"',
      powershell: '$env:{{KEY}}',
      shell: '"${{KEY}}"',
    },
  },
};

export function getConfigPaths(workspaceRoot: string) {
  const globalDir = process.env.EDDY_HOME_DIR || path.join(os.homedir(), '.eddy');
  return {
    global: path.join(globalDir, 'config.json'),
    workspace: workspaceRoot ? path.join(workspaceRoot, '.eddy', 'config.json') : '',
  };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override !== undefined ? override : base) as T;
  }
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const current = result[key];
    if (isPlainObject(current) && isPlainObject(value)) {
      result[key] = deepMerge(current, value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

export function readJsonFileSafe(filePath: string): Record<string, unknown> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch (err) {
    console.warn(`[eddy] Failed to parse config at ${filePath}:`, (err as Error).message);
    return {};
  }
}

function sanitizeConfigSecrets(configData: Record<string, unknown>): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(configData)) as Record<string, unknown>;
  // Never persist Jira token/password/passkey in config.json — move to encrypted vault
  if (isPlainObject(clone.jira)) {
    const jira = clone.jira as Record<string, unknown>;
    for (const secretField of ['token', 'apiToken', 'pat', 'password', 'secret', 'passkey']) {
      const val = jira[secretField];
      if (typeof val === 'string' && val.trim()) {
        setSecret('jira', 'token', val.trim());
      }
      if (secretField in jira) {
        delete jira[secretField];
      }
    }
  }
  // Never persist AI profile apiKeys in config.json — move to encrypted vault
  if (isPlainObject(clone.ai) && Array.isArray(clone.ai.profiles)) {
    for (const prof of clone.ai.profiles) {
      if (isPlainObject(prof) && typeof prof.id === 'string') {
        for (const secretField of ['apiKey', 'token', 'password', 'secret', 'passkey']) {
          const val = prof[secretField];
          if (typeof val === 'string' && val.trim()) {
            setSecret('ai', prof.id, val.trim());
          }
          if (secretField in prof) {
            delete prof[secretField];
          }
        }
      }
    }
  }
  // Never persist plugin secrets in config.json — move suspicious secret fields to encrypted vault
  if (isPlainObject(clone.plugins) && isPlainObject(clone.plugins.settings)) {
    const pluginSettings = clone.plugins.settings as Record<string, unknown>;
    const secretKeyRegex = /(token|secret|password|apikey|api_key|passkey|pat)$/i;
    for (const [pluginId, settingsObj] of Object.entries(pluginSettings)) {
      if (!isPlainObject(settingsObj)) continue;
      for (const [field, val] of Object.entries(settingsObj)) {
        if (!secretKeyRegex.test(field)) continue;
        if (typeof val === 'string' && val.trim()) {
          setSecret(`plugin:${pluginId}`, field, val.trim());
        }
        delete settingsObj[field];
      }
    }
  }
  return clone;
}

export function loadConfig(workspaceRoot: string): EddyConfig {
  ensureSecretsMigrated();
  const paths = getConfigPaths(workspaceRoot);
  const globalOverride = readJsonFileSafe(paths.global);
  const workspaceOverride = paths.workspace ? readJsonFileSafe(paths.workspace) : {};

  const withGlobal = deepMerge(DEFAULT_CONFIG, globalOverride);
  return deepMerge(withGlobal, workspaceOverride);
}

export function saveConfig(
  scope: 'global' | 'workspace',
  workspaceRoot: string,
  configData: Record<string, unknown>,
): EddyConfig {
  const paths = getConfigPaths(workspaceRoot);
  const effectiveScope = scope === 'workspace' && !paths.workspace ? 'global' : scope;
  const targetPath = effectiveScope === 'global' ? paths.global : paths.workspace;
  const dir = path.dirname(targetPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const sanitized = sanitizeConfigSecrets(configData);
  fs.writeFileSync(targetPath, JSON.stringify(sanitized, null, 2) + '\n', 'utf8');
  return loadConfig(workspaceRoot);
}
