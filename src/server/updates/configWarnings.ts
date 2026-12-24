import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ConfigWarningItem {
  id: string;
  keyPath: string;
  kind: 'legacy-plugin-root' | 'renamed' | 'removed' | 'unknown';
  pluginId?: string;
  recommendedPath?: string;
  acknowledged: boolean;
  messageEn: string;
  messagePt: string;
}

const KNOWN_ROOT_KEYS = new Set([
  'server',
  'privacy',
  'updates',
  'browser',
  'editor',
  'autocomplete',
  'lsp',
  'python',
  'debug',
  'ai',
  'git',
  'plugins',
  'terminal',
  'explorer',
  'acknowledgedConfigWarnings',
]);

const LEGACY_PLUGIN_ROOT_MAP: Record<string, string> = {
  jira: 'eddy-plugin-jira',
};

export function getConfigFilePath(): string {
  return path.join(os.homedir(), '.eddy', 'config.json');
}

export function inspectConfigWarnings(configPath = getConfigFilePath()): ConfigWarningItem[] {
  if (!fs.existsSync(configPath)) return [];
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!raw || typeof raw !== 'object') return [];

  const ackList = Array.isArray(raw.acknowledgedConfigWarnings)
    ? new Set(raw.acknowledgedConfigWarnings.filter((x): x is string => typeof x === 'string'))
    : new Set<string>();

  const warnings: ConfigWarningItem[] = [];

  for (const key of Object.keys(raw)) {
    if (key in LEGACY_PLUGIN_ROOT_MAP) {
      const pluginId = LEGACY_PLUGIN_ROOT_MAP[key];
      const recommendedPath = `plugins.settings.${pluginId}`;
      const id = `legacy:${key}`;
      warnings.push({
        id,
        keyPath: key,
        kind: 'legacy-plugin-root',
        pluginId,
        recommendedPath,
        acknowledged: ackList.has(id),
        messageEn: `Plugin configuration "${key}" is at the root of config.json. Move it to "${recommendedPath}".`,
        messagePt: `A configuração do plugin "${key}" está na raiz do config.json. Mova-a para "${recommendedPath}".`,
      });
      continue;
    }

    if (!KNOWN_ROOT_KEYS.has(key)) {
      const id = `unknown:${key}`;
      warnings.push({
        id,
        keyPath: key,
        kind: 'unknown',
        acknowledged: ackList.has(id),
        messageEn: `Configuration key "${key}" is not recognized by this version of Eddy. You may keep using it, but Eddy cannot guarantee or control its behavior.`,
        messagePt: `A chave de configuração "${key}" não é reconhecida por esta versão do Eddy. Você pode continuar usando como preferir, mas o Eddy não tem como controlar ou garantir seu uso.`,
      });
    }
  }

  return warnings;
}

export function resolveConfigWarning(
  warningId: string,
  action: 'migrate' | 'acknowledge' | 'remove',
  configPath = getConfigFilePath(),
): { ok: boolean; warnings: ConfigWarningItem[] } {
  if (!fs.existsSync(configPath)) {
    return { ok: false, warnings: [] };
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
  const warnings = inspectConfigWarnings(configPath);
  const target = warnings.find((w) => w.id === warningId);
  if (!target) {
    return { ok: false, warnings };
  }

  if (action === 'acknowledge') {
    const existing = Array.isArray(raw.acknowledgedConfigWarnings)
      ? raw.acknowledgedConfigWarnings.filter((x): x is string => typeof x === 'string')
      : [];
    if (!existing.includes(warningId)) existing.push(warningId);
    raw.acknowledgedConfigWarnings = existing;
  } else if (action === 'remove') {
    delete raw[target.keyPath];
  } else if (action === 'migrate' && target.kind === 'legacy-plugin-root' && target.pluginId) {
    const pluginsNode = (raw.plugins && typeof raw.plugins === 'object' ? raw.plugins : {}) as Record<string, unknown>;
    const settingsNode = (
      pluginsNode.settings && typeof pluginsNode.settings === 'object' ? pluginsNode.settings : {}
    ) as Record<string, unknown>;
    if (!(target.pluginId in settingsNode)) {
      settingsNode[target.pluginId] = raw[target.keyPath];
    }
    pluginsNode.settings = settingsNode;
    raw.plugins = pluginsNode;
    delete raw[target.keyPath];
  }

  fs.writeFileSync(configPath, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return { ok: true, warnings: inspectConfigWarnings(configPath) };
}
