import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EddyConfig } from '../shared/types.js';

export const DEFAULT_CONFIG: EddyConfig = {
  server: {
    port: 0,
    openOnStart: true,
  },
  browser: {
    mode: 'default',
    customExecutable: '',
    appMode: true,
    userDataDir: '',
    extraArgs: [],
  },
  editor: {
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
    maxAgentIterations: 12,
    autoApproveEdits: false,
    autoApproveCommands: false,
    autoApproveMcpTools: false,
    mcpServers: [],
    systemPrompt:
      'You are an expert software engineering assistant integrated into Eddy, a lightweight code editor. Be concise, accurate, and format code snippets with proper Markdown fenced code blocks including the language tag.',
    profiles: [],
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
    respectGitignore: true,
    excludePatterns: ['.git', 'node_modules', '__pycache__', '.vs', 'dist', 'obj'],
  },
};

export function getConfigPaths(workspaceRoot: string) {
  return {
    global: path.join(os.homedir(), '.eddy', 'config.json'),
    workspace: path.join(workspaceRoot, '.eddy', 'config.json'),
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

export function loadConfig(workspaceRoot: string): EddyConfig {
  const paths = getConfigPaths(workspaceRoot);
  const globalOverride = readJsonFileSafe(paths.global);
  const workspaceOverride = readJsonFileSafe(paths.workspace);

  const withGlobal = deepMerge(DEFAULT_CONFIG, globalOverride);
  return deepMerge(withGlobal, workspaceOverride);
}

export function saveConfig(
  scope: 'global' | 'workspace',
  workspaceRoot: string,
  configData: Record<string, unknown>,
): EddyConfig {
  const paths = getConfigPaths(workspaceRoot);
  const targetPath = scope === 'global' ? paths.global : paths.workspace;
  const dir = path.dirname(targetPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(targetPath, JSON.stringify(configData, null, 2) + '\n', 'utf8');
  return loadConfig(workspaceRoot);
}
