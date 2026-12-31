import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { updatePluginWithRollback } from '../updates/pluginUpdater.js';
import type {
  BuiltinPluginInfo,
  EddyConfig,
  InstalledPluginInfo,
  PluginCreateRequest,
  PluginInstallMeta,
  PluginInstallRequest,
  PluginManifest,
  PluginScope,
  PluginsOverviewResponse,
  WsServerMessage,
} from '../../shared/types.js';
import { openInBrowser } from '../browser.js';
import { deepMerge, getConfigPaths, loadConfig, readJsonFileSafe, saveConfig } from '../config.js';
import { GitService } from '../git/gitService.js';
import { deleteSecret, getSecret, getVaultInfo, listSecretKeys, setSecret, type VaultInfo } from '../secretsVault.js';
import { createPluginScaffold, validatePluginId } from './pluginScaffold.js';

const execFileAsync = promisify(execFile);

const MANIFEST_FILE = 'eddy-plugin.json';
const INSTALL_META_FILE = '.eddy-install.json';

export interface PluginRouteRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
  req: http.IncomingMessage;
  res: http.ServerResponse;
}

export type PluginRouteHandler = (
  ctx: PluginRouteRequest,
) => Promise<unknown> | unknown;

interface RegisteredRoute {
  method: string;
  pattern: string;
  segments: string[];
  handler: PluginRouteHandler;
}

export interface EddyServerPluginContext {
  pluginId: string;
  manifest: PluginManifest;
  installDir: string;
  workspaceRoot: string;
  getConfig: () => Record<string, unknown>;
  secrets: {
    get: (key: string) => string | null;
    set: (key: string, value: string) => void;
    clear: (key: string) => void;
    listKeys: () => string[];
    getVaultInfo: () => VaultInfo;
    /** Access a specific vault namespace (e.g. for seamless migration of legacy namespaces) */
    getScoped: (namespace: string, key: string) => string | null;
    setScoped: (namespace: string, key: string, value: string) => void;
    clearScoped: (namespace: string, key: string) => void;
  };
  /** Register an API service object that dependent plugins can consume via getPluginService(pluginId) */
  provideService: (serviceApi: unknown) => void;
  /** Retrieve the service exported by another active plugin (typically declared in manifest.dependencies) */
  getPluginService: <T = unknown>(pluginId: string) => T | null;
  /** Safe access to Eddy host capabilities */
  host: {
    openInBrowser: (url: string) => void;
    getEddyConfig: () => EddyConfig;
    saveEddyConfig: (scope: PluginScope, patch: Record<string, unknown>) => EddyConfig;
    git: GitService;
  };
  registerRoute: (method: string, subPath: string, handler: PluginRouteHandler) => void;
  broadcast: (event: string, data?: unknown) => void;
  log: (...args: unknown[]) => void;
}

interface LoadedBackendPlugin {
  id: string;
  deactivate?: () => Promise<void> | void;
  onUninstall?: () => Promise<void> | void;
  routes: RegisteredRoute[];
}

interface DiscoveredPlugin {
  id: string;
  manifest: PluginManifest;
  scope: PluginScope;
  installDir: string;
  source?: PluginInstallMeta;
  error?: string;
}

export function getEddyHomeDir(): string {
  return process.env.EDDY_HOME_DIR || path.join(os.homedir(), '.eddy');
}

export function getPluginDirs(workspaceRoot: string): { global: string; workspace: string } {
  return {
    global: path.join(getEddyHomeDir(), 'plugins'),
    workspace: workspaceRoot ? path.join(path.resolve(workspaceRoot), '.eddy', 'plugins') : '',
  };
}

function stripSurroundingQuotes(raw: string): string {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export function pluginSecretNamespace(pluginId: string): string {
  return `plugin:${pluginId}`;
}

function isInsideDir(baseDir: string, targetPath: string): boolean {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(targetPath);
  const rel = path.relative(base, resolved);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveInsidePluginDir(pluginDir: string, relPath: string): string {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || path.isAbsolute(cleaned)) {
    throw new Error(`Unsafe plugin relative path: "${relPath}"`);
  }
  const resolved = path.resolve(pluginDir, cleaned);
  if (!isInsideDir(pluginDir, resolved)) {
    throw new Error(`Plugin path escapes plugin directory: "${relPath}"`);
  }
  return resolved;
}

export function validateManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('eddy-plugin.json must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  validatePluginId(id);
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) throw new Error('eddy-plugin.json is missing required string field "name"');
  const version = typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : '0.1.0';

  const dependencies = Array.isArray(obj.dependencies)
    ? obj.dependencies
        .map((d) => String(d).trim())
        .filter((d) => {
          if (!d) return false;
          validatePluginId(d);
          if (d === id) throw new Error(`Plugin "${id}" cannot depend on itself`);
          return true;
        })
    : undefined;

  const manifest: PluginManifest = {
    id,
    name,
    version,
    description: typeof obj.description === 'string' ? obj.description : undefined,
    author: typeof obj.author === 'string' ? obj.author : undefined,
    homepage: typeof obj.homepage === 'string' ? obj.homepage : undefined,
    icon: typeof obj.icon === 'string' ? obj.icon : undefined,
    permissions: Array.isArray(obj.permissions) ? obj.permissions.map(String) : undefined,
    dependencies: dependencies && dependencies.length > 0 ? Array.from(new Set(dependencies)) : undefined,
  };

  if (obj.main && typeof obj.main === 'object' && !Array.isArray(obj.main)) {
    const m = obj.main as Record<string, unknown>;
    const main: NonNullable<PluginManifest['main']> = {};
    for (const key of ['server', 'client', 'styles', 'cli'] as const) {
      if (typeof m[key] === 'string' && m[key].trim()) {
        const val = (m[key] as string).trim();
        if (val.includes('..') || path.isAbsolute(val)) {
          throw new Error(`Invalid manifest main.${key}: "${val}" must be a relative path inside the plugin folder`);
        }
        main[key] = val;
      }
    }
    manifest.main = main;
  }

  if (obj.contributes && typeof obj.contributes === 'object' && !Array.isArray(obj.contributes)) {
    manifest.contributes = obj.contributes as PluginManifest['contributes'];
  }

  if (obj.cleanup && typeof obj.cleanup === 'object' && !Array.isArray(obj.cleanup)) {
    const c = obj.cleanup as Record<string, unknown>;
    const PROTECTED_CORE_KEYS = new Set([
      'editor',
      'files',
      'browser',
      'terminal',
      'lsp',
      'debug',
      'ai',
      'plugins',
      'python',
    ]);
    const PROTECTED_SECRET_NS = new Set(['ai']);
    const configKeys = Array.isArray(c.configKeys)
      ? Array.from(
          new Set(
            c.configKeys
              .map((k) => String(k).trim())
              .filter((k) => k && /^[a-zA-Z0-9_-]+$/.test(k) && !PROTECTED_CORE_KEYS.has(k)),
          ),
        )
      : undefined;
    const secretNamespaces = Array.isArray(c.secretNamespaces)
      ? Array.from(
          new Set(
            c.secretNamespaces
              .map((ns) => String(ns).trim())
              .filter((ns) => ns && /^[a-zA-Z0-9:_-]+$/.test(ns) && !PROTECTED_SECRET_NS.has(ns)),
          ),
        )
      : undefined;
    if ((configKeys && configKeys.length > 0) || (secretNamespaces && secretNamespaces.length > 0)) {
      manifest.cleanup = { configKeys, secretNamespaces };
    }
  }

  return manifest;
}

function readInstallMeta(dir: string): PluginInstallMeta | undefined {
  try {
    const metaPath = path.join(dir, INSTALL_META_FILE);
    if (!fs.existsSync(metaPath)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (parsed && typeof parsed === 'object') return parsed as PluginInstallMeta;
  } catch {
    // ignore
  }
  return undefined;
}

function writeInstallMeta(dir: string, meta: PluginInstallMeta): void {
  try {
    fs.writeFileSync(path.join(dir, INSTALL_META_FILE), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  } catch {
    // non-fatal
  }
}

function findPluginRootInDir(dir: string): string {
  if (fs.existsSync(path.join(dir, MANIFEST_FILE))) {
    return dir;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
  if (entries.length === 1 && entries[0].isDirectory()) {
    const nested = path.join(dir, entries[0].name);
    if (fs.existsSync(path.join(nested, MANIFEST_FILE))) {
      return nested;
    }
  }
  throw new Error(`Could not find "${MANIFEST_FILE}" in plugin source.`);
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function isGitSource(source: string): boolean {
  const s = source.trim();
  if (!s || s.startsWith('-')) return false;
  if (fs.existsSync(s)) return false;
  return /^(https?:\/\/|ssh:\/\/|git@|git:\/\/)/i.test(s) || /\.git$/i.test(s);
}

async function extractZipSafely(zipPath: string, destDir: string): Promise<void> {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    const script = `$ProgressPreference='SilentlyContinue'; Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 60_000 },
    );
  } else {
    await execFileAsync('unzip', ['-q', '-o', zipPath, '-d', destDir], { timeout: 60_000 });
  }
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.html':
      return 'text/html; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function normalizeRouteSubPath(p: string): string {
  const cleaned = '/' + p.replace(/^\/+|\/+$/g, '');
  return cleaned === '/' ? '/' : cleaned;
}

function matchRoute(
  registered: RegisteredRoute,
  method: string,
  reqSegments: string[],
): Record<string, string> | null {
  if (registered.method !== '*' && registered.method !== method.toUpperCase()) return null;
  if (registered.segments.length !== reqSegments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < registered.segments.length; i++) {
    const pat = registered.segments[i];
    const actual = reqSegments[i];
    if (pat.startsWith(':')) {
      params[pat.slice(1)] = decodeURIComponent(actual);
    } else if (pat !== actual) {
      return null;
    }
  }
  return params;
}

/**
 * Topologically sorts plugins so every dependency is activated before its dependents.
 */
export function sortPluginsByDependencies<T extends { id: string; manifest: PluginManifest }>(
  items: T[],
): { ordered: T[]; cyclicIds: Set<string> } {
  const byId = new Map(items.map((p) => [p.id, p]));
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const ordered: T[] = [];
  const cyclicIds = new Set<string>();

  const visit = (item: T) => {
    const st = state.get(item.id) || 0;
    if (st === 2) return;
    if (st === 1) {
      cyclicIds.add(item.id);
      return;
    }
    state.set(item.id, 1);
    for (const depId of item.manifest.dependencies || []) {
      const dep = byId.get(depId);
      if (dep) {
        visit(dep);
        if (cyclicIds.has(depId)) cyclicIds.add(item.id);
      }
    }
    state.set(item.id, 2);
    ordered.push(item);
  };

  for (const item of items) visit(item);
  return { ordered, cyclicIds };
}

export function discoverPluginsOnDisk(workspaceRoot: string): DiscoveredPlugin[] {
  const dirs = getPluginDirs(workspaceRoot);
  const byId = new Map<string, DiscoveredPlugin>();

  const scanScope = (dir: string, scope: PluginScope) => {
    if (!fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const installDir = path.join(dir, entry.name);
      const manifestPath = path.join(installDir, MANIFEST_FILE);
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const manifest = validateManifest(raw);
        byId.set(manifest.id, {
          id: manifest.id,
          manifest,
          scope,
          installDir,
          source: readInstallMeta(installDir),
        });
      } catch (err) {
        const fallbackId = entry.name;
        byId.set(fallbackId, {
          id: fallbackId,
          manifest: {
            id: fallbackId,
            name: entry.name,
            version: '0.0.0',
            description: 'Invalid eddy-plugin.json manifest',
          },
          scope,
          installDir,
          source: readInstallMeta(installDir),
          error: (err as Error).message,
        });
      }
    }
  };

  // Global first, Workspace overrides Global if same ID
  scanScope(dirs.global, 'global');
  if (dirs.workspace) {
    scanScope(dirs.workspace, 'workspace');
  }

  return Array.from(byId.values()).sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
}

export class PluginManager {
  private workspaceRoot: string;
  private config: EddyConfig;
  private gitService: GitService;
  private broadcastFn?: (msg: WsServerMessage) => void;
  private onConfigChanged?: (next: EddyConfig) => void;
  private logToStderr: boolean;
  private discovered = new Map<string, DiscoveredPlugin>();
  private loadedBackend = new Map<string, LoadedBackendPlugin>();
  private services = new Map<string, unknown>();
  private errors = new Map<string, string>();
  private missingDepsMap = new Map<string, string[]>();
  private revisionCounter = Date.now();

  constructor(
    workspaceRoot: string,
    config: EddyConfig,
    opts?: {
      broadcast?: (msg: WsServerMessage) => void;
      onConfigChanged?: (next: EddyConfig) => void;
      logToStderr?: boolean;
      gitService?: GitService;
    },
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.config = config;
    this.gitService = opts?.gitService || new GitService(this.workspaceRoot);
    this.broadcastFn = opts?.broadcast;
    this.onConfigChanged = opts?.onConfigChanged;
    this.logToStderr = Boolean(opts?.logToStderr);
  }

  public setBroadcast(fn: (msg: WsServerMessage) => void) {
    this.broadcastFn = fn;
  }

  public getService<T = unknown>(pluginId: string): T | null {
    return (this.services.get(pluginId) as T) ?? null;
  }

  public updateConfig(nextConfig: EddyConfig) {
    const prevEnabled = this.config.plugins?.enabled !== false;
    const prevDisabled = new Set(this.config.plugins?.disabledIds || []);
    this.config = nextConfig;
    const nextEnabled = nextConfig.plugins?.enabled !== false;
    const nextDisabled = new Set(nextConfig.plugins?.disabledIds || []);

    const changed =
      prevEnabled !== nextEnabled ||
      prevDisabled.size !== nextDisabled.size ||
      Array.from(prevDisabled).some((id) => !nextDisabled.has(id));

    if (changed) {
      void this.reloadAll();
    }
  }

  public isPluginEnabledInConfig(id: string): boolean {
    if (this.config.plugins?.enabled === false) return false;
    const disabled = this.config.plugins?.disabledIds || [];
    return !disabled.includes(id);
  }

  public isPluginEnabled(id: string): boolean {
    if (!this.isPluginEnabledInConfig(id)) return false;
    const missing = this.missingDepsMap.get(id);
    return !missing || missing.length === 0;
  }

  public getMergedPluginSettings(manifest: PluginManifest): Record<string, unknown> {
    const defaults: Record<string, unknown> = {};
    for (const field of manifest.contributes?.settings || []) {
      if (field.type !== 'secret' && field.default !== undefined) {
        defaults[field.key] = field.default;
      }
    }
    const saved = this.config.plugins?.settings?.[manifest.id] || {};
    return { ...defaults, ...saved };
  }

  public async loadAll(): Promise<void> {
    this.discovered.clear();
    this.errors.clear();
    this.missingDepsMap.clear();
    this.services.clear();
    this.revisionCounter++;

    const list = discoverPluginsOnDisk(this.workspaceRoot);
    for (const item of list) {
      this.discovered.set(item.id, item);
      if (item.error) {
        this.errors.set(item.id, item.error);
      }
    }

    const { ordered, cyclicIds } = sortPluginsByDependencies(list);

    for (const item of ordered) {
      if (item.error) continue;
      if (cyclicIds.has(item.id)) {
        this.errors.set(item.id, `Circular plugin dependency detected involving "${item.id}"`);
        continue;
      }

      // Check dependencies
      const deps = item.manifest.dependencies || [];
      if (deps.length > 0) {
        const missing: string[] = [];
        for (const depId of deps) {
          const depItem = this.discovered.get(depId);
          if (!depItem || depItem.error || !this.isPluginEnabled(depId) || this.errors.has(depId)) {
            missing.push(depId);
          }
        }
        if (missing.length > 0) {
          this.missingDepsMap.set(item.id, missing);
          continue;
        }
      }

      if (this.isPluginEnabledInConfig(item.id)) {
        await this.activateBackend(item);
      }
    }
  }

  public async reloadAll(): Promise<PluginsOverviewResponse> {
    await this.closeAll();
    await this.loadAll();
    this.broadcastFn?.({ type: 'plugin:changed', reason: 'reload' });
    return this.getOverview();
  }

  private async activateBackend(item: DiscoveredPlugin): Promise<void> {
    const serverEntry = item.manifest.main?.server;
    if (!serverEntry) return;

    try {
      const absEntry = resolveInsidePluginDir(item.installDir, serverEntry);
      if (!fs.existsSync(absEntry)) {
        throw new Error(`Backend entry not found: ${serverEntry}`);
      }

      const routes: RegisteredRoute[] = [];
      const ns = pluginSecretNamespace(item.id);
      const allowedScopedNamespaces = new Set<string>([
        ns,
        ...(item.manifest.cleanup?.secretNamespaces || []).filter(
          (n) => typeof n === 'string' && n.trim() && n !== 'ai' && !n.startsWith('plugin:'),
        ),
      ]);
      const assertAllowedNamespace = (customNs: string): string => {
        const clean = String(customNs || '').trim();
        if (!clean || clean === 'ai' || !allowedScopedNamespaces.has(clean)) {
          throw new Error(
            `Plugin "${item.id}" is not authorized to access secret namespace "${clean}". Declare it in manifest.cleanup.secretNamespaces or use plugin-scoped secrets.`,
          );
        }
        return clean;
      };
      const ctx: EddyServerPluginContext = {
        pluginId: item.id,
        manifest: item.manifest,
        installDir: item.installDir,
        workspaceRoot: this.workspaceRoot,
        getConfig: () => this.getMergedPluginSettings(item.manifest),
        secrets: {
          get: (key: string) => getSecret(ns, key),
          set: (key: string, value: string) => setSecret(ns, key, value),
          clear: (key: string) => deleteSecret(ns, key),
          listKeys: () => listSecretKeys(ns),
          getVaultInfo: () => getVaultInfo(),
          getScoped: (customNs: string, key: string) => getSecret(assertAllowedNamespace(customNs), key),
          setScoped: (customNs: string, key: string, value: string) =>
            setSecret(assertAllowedNamespace(customNs), key, value),
          clearScoped: (customNs: string, key: string) => deleteSecret(assertAllowedNamespace(customNs), key),
        },
        provideService: (serviceApi: unknown) => {
          this.services.set(item.id, serviceApi);
        },
        getPluginService: <T = unknown>(depPluginId: string): T | null => {
          return (this.services.get(depPluginId) as T) ?? null;
        },
        host: {
          openInBrowser: (targetUrl: string) => {
            openInBrowser(targetUrl, { ...this.config.browser, appMode: false });
          },
          getEddyConfig: () => loadConfig(this.workspaceRoot),
          saveEddyConfig: (scope: PluginScope, patch: Record<string, unknown>) => {
            const paths = getConfigPaths(this.workspaceRoot);
            const raw = readJsonFileSafe(scope === 'workspace' ? paths.workspace : paths.global);
            const merged = deepMerge(raw, patch);
            const nextCfg = saveConfig(scope, this.workspaceRoot, merged);
            this.config = nextCfg;
            this.onConfigChanged?.(nextCfg);
            return nextCfg;
          },
          git: this.gitService,
        },
        registerRoute: (method: string, subPath: string, handler: PluginRouteHandler) => {
          const norm = normalizeRouteSubPath(subPath);
          const segments = norm === '/' ? [] : norm.slice(1).split('/');
          routes.push({
            method: (method || 'GET').toUpperCase(),
            pattern: norm,
            segments,
            handler,
          });
        },
        broadcast: (event: string, data?: unknown) => {
          this.broadcastFn?.({ type: 'plugin:event', pluginId: item.id, event, data });
        },
        log: (...args: unknown[]) => {
          if (this.logToStderr) {
            console.error(`[plugin:${item.id}]`, ...args);
          } else {
            console.log(`[plugin:${item.id}]`, ...args);
          }
        },
      };

      const modUrl = `${pathToFileURL(absEntry).href}?rev=${this.revisionCounter}`;
      const mod = (await import(modUrl)) as {
        activate?: (c: EddyServerPluginContext) => Promise<void> | void;
        deactivate?: () => Promise<void> | void;
        onUninstall?: (c: EddyServerPluginContext) => Promise<void> | void;
      };
      if (typeof mod.activate === 'function') {
        await mod.activate(ctx);
      }
      this.loadedBackend.set(item.id, {
        id: item.id,
        deactivate: typeof mod.deactivate === 'function' ? mod.deactivate : undefined,
        onUninstall: typeof mod.onUninstall === 'function' ? () => mod.onUninstall!(ctx) : undefined,
        routes,
      });
      this.errors.delete(item.id);
    } catch (err) {
      this.services.delete(item.id);
      this.errors.set(item.id, `Backend activation failed: ${(err as Error).message}`);
    }
  }

  private async deactivateBackend(id: string): Promise<void> {
    this.services.delete(id);
    const loaded = this.loadedBackend.get(id);
    if (!loaded) return;
    this.loadedBackend.delete(id);
    if (loaded.deactivate) {
      try {
        await loaded.deactivate();
      } catch {
        // ignore plugin cleanup error
      }
    }
  }

  public async closeAll(): Promise<void> {
    // Deactivate in reverse load order (dependents first)
    const ids = Array.from(this.loadedBackend.keys()).reverse();
    for (const id of ids) {
      await this.deactivateBackend(id);
    }
    this.services.clear();
  }

  public getBuiltins(): BuiltinPluginInfo[] {
    return [
      {
        id: 'debug',
        name: 'Run & Debug (DAP & IIS)',
        description: 'Plug & Play debugging for Python, JS/TS, Ruby, and C#/.NET (including IIS Express & Local IIS w3wp.exe).',
        enabled: this.config.debug?.enabled !== false,
        settingsTab: 'debug',
      },
      {
        id: 'git',
        name: 'Git Source Control',
        description: 'Monorepo-aware Git tab with changed file tree, diff viewer, gutter markers, and 10 grouped operations.',
        enabled: true,
      },
      {
        id: 'ai',
        name: 'AI Chat, Agent & Ctrl+K Inline Edit',
        description: 'Multi-provider AI Chat & Agent (Antigravity ACP, Claude Code interactive permissions, Gemini, Anthropic, OpenAI/Ollama, MCP).',
        enabled: this.config.ai?.enabled !== false,
        settingsTab: 'ai',
      },
    ];
  }

  private getDependentPluginIds(targetId: string): string[] {
    const out: string[] = [];
    for (const item of this.discovered.values()) {
      if (item.manifest.dependencies?.includes(targetId)) {
        out.push(item.id);
      }
    }
    return out;
  }

  public getPluginInfo(id: string): InstalledPluginInfo | null {
    const item = this.discovered.get(id);
    if (!item) return null;
    const missingDeps = this.missingDepsMap.get(id);
    const enabled = this.isPluginEnabled(item.id) && !item.error && !this.errors.has(item.id);
    const ns = pluginSecretNamespace(item.id);
    const dependents = this.getDependentPluginIds(id);
    return {
      id: item.id,
      manifest: item.manifest,
      scope: item.scope,
      installDir: item.installDir,
      enabled,
      serverLoaded: this.loadedBackend.has(item.id),
      error: this.errors.get(item.id) || item.error,
      source: item.source,
      hasServer: Boolean(item.manifest.main?.server),
      hasClient: Boolean(item.manifest.main?.client),
      hasStyles: Boolean(item.manifest.main?.styles),
      hasCli: Boolean(item.manifest.main?.cli),
      settings: this.getMergedPluginSettings(item.manifest),
      secretKeys: listSecretKeys(ns),
      missingDependencies: missingDeps && missingDeps.length > 0 ? missingDeps : undefined,
      dependentPlugins: dependents.length > 0 ? dependents : undefined,
      revision: this.revisionCounter,
    };
  }

  public getOverview(): PluginsOverviewResponse {
    const { ordered } = sortPluginsByDependencies(Array.from(this.discovered.values()));
    const plugins: InstalledPluginInfo[] = [];
    for (const item of ordered) {
      const info = this.getPluginInfo(item.id);
      if (info) plugins.push(info);
    }
    return {
      enabled: this.config.plugins?.enabled !== false,
      directories: getPluginDirs(this.workspaceRoot),
      plugins,
      builtins: this.getBuiltins(),
    };
  }

  public async installPlugin(req: PluginInstallRequest): Promise<InstalledPluginInfo> {
    const source = stripSurroundingQuotes(req.source || '');
    if (!source) throw new Error('Plugin source (folder path, .zip file, or Git URL) is required.');
    const scope: PluginScope = req.scope === 'workspace' ? 'workspace' : 'global';
    const dirs = getPluginDirs(this.workspaceRoot);
    if (scope === 'workspace' && !dirs.workspace) {
      throw new Error('Cannot install a workspace-scoped plugin while no workspace is open. Use global scope.');
    }
    const scopeRoot = scope === 'workspace' ? dirs.workspace : dirs.global;

    const stagingParent = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-plugin-install-'));
    try {
      let sourceDir: string;
      let kind: PluginInstallMeta['kind'];

      if (isGitSource(source)) {
        kind = 'git';
        const cloneDir = path.join(stagingParent, 'repo');
        await execFileAsync('git', ['clone', '--depth', '1', '--', source, cloneDir], {
          windowsHide: true,
          timeout: 120_000,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        sourceDir = findPluginRootInDir(cloneDir);
      } else {
        const resolvedSource = path.resolve(this.workspaceRoot, source);
        if (!fs.existsSync(resolvedSource)) {
          throw new Error(`Plugin source not found: ${resolvedSource}`);
        }
        const stat = fs.statSync(resolvedSource);
        if (stat.isDirectory()) {
          kind = 'local';
          sourceDir = findPluginRootInDir(resolvedSource);
        } else if (/\.(zip|eddy-plugin)$/i.test(resolvedSource)) {
          kind = 'zip';
          const extractDir = path.join(stagingParent, 'unzipped');
          await extractZipSafely(resolvedSource, extractDir);
          sourceDir = findPluginRootInDir(extractDir);
        } else {
          throw new Error('Unsupported plugin source. Provide a folder path, .zip/.eddy-plugin archive, or Git URL.');
        }
      }

      const rawManifest = JSON.parse(fs.readFileSync(path.join(sourceDir, MANIFEST_FILE), 'utf8'));
      const manifest = validateManifest(rawManifest);

      fs.mkdirSync(scopeRoot, { recursive: true });
      const destDir = path.join(scopeRoot, manifest.id);
      if (!isInsideDir(scopeRoot, destDir)) {
        throw new Error('Invalid plugin install destination.');
      }

      if (fs.existsSync(destDir)) {
        if (!req.force) {
          throw new Error(
            `Plugin "${manifest.id}" is already installed in ${scope} scope. Pass force=true (or check Overwrite) to replace it.`,
          );
        }
        await this.deactivateBackend(manifest.id);
        fs.rmSync(destDir, { recursive: true, force: true });
      }

      copyDirRecursive(sourceDir, destDir);
      writeInstallMeta(destDir, {
        kind,
        origin: source,
        installedAt: new Date().toISOString(),
      });

      await this.reloadAll();
      const installed = this.getPluginInfo(manifest.id);
      if (!installed) throw new Error(`Plugin "${manifest.id}" was copied but could not be loaded.`);
      this.broadcastFn?.({ type: 'plugin:changed', reason: 'install', pluginId: manifest.id });
      return installed;
    } finally {
      try {
        fs.rmSync(stagingParent, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  public async updatePlugin(pluginId: string): Promise<{ plugin: InstalledPluginInfo; updatedFrom: string; updatedTo: string }> {
    const info = this.getPluginInfo(pluginId);
    if (!info) {
      throw new Error(`Plugin "${pluginId}" is not installed.`);
    }
    const eddyRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    const bundledPluginsRoot = path.join(eddyRoot, 'plugins');
    let sourceDir: string | null = null;
    if (fs.existsSync(bundledPluginsRoot)) {
      for (const ent of fs.readdirSync(bundledPluginsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const cand = path.join(bundledPluginsRoot, ent.name);
        const mfPath = path.join(cand, MANIFEST_FILE);
        if (!fs.existsSync(mfPath)) continue;
        try {
          const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8')) as { id?: string };
          if (mf.id === pluginId) {
            sourceDir = cand;
            break;
          }
        } catch {
          // ignore
        }
      }
    }
    if (!sourceDir) {
      throw new Error(`No bundled update source found for plugin "${pluginId}".`);
    }

    const oldVersion = info.manifest.version;
    const newManifest = validateManifest(
      JSON.parse(fs.readFileSync(path.join(sourceDir, MANIFEST_FILE), 'utf8')),
    );

    await this.deactivateBackend(pluginId);
    const res = await updatePluginWithRollback({
      pluginId,
      currentVersion: oldVersion,
      pluginDir: info.installDir,
      applyFn: async (targetDir) => {
        copyDirRecursive(sourceDir!, targetDir);
        writeInstallMeta(targetDir, {
          kind: 'local',
          origin: sourceDir!,
          installedAt: new Date().toISOString(),
        });
      },
    });
    if (!res.ok) {
      throw new Error(res.error || `Failed to update plugin "${pluginId}"`);
    }

    await this.reloadAll();
    const updated = this.getPluginInfo(pluginId);
    if (!updated) {
      throw new Error(`Plugin "${pluginId}" failed to reload after update.`);
    }
    this.broadcastFn?.({ type: 'plugin:changed', reason: 'install', pluginId });
    return { plugin: updated, updatedFrom: oldVersion, updatedTo: newManifest.version };
  }

  public async createPlugin(req: PluginCreateRequest): Promise<{
    plugin?: InstalledPluginInfo;
    manifest: PluginManifest;
    dir: string;
    files: string[];
  }> {
    const scope: PluginScope = req.scope === 'workspace' ? 'workspace' : 'global';
    const dirs = getPluginDirs(this.workspaceRoot);
    const scopeRoot = scope === 'workspace' ? dirs.workspace : dirs.global;
    const targetDir = req.targetDir
      ? path.resolve(this.workspaceRoot, req.targetDir)
      : path.join(scopeRoot, req.id.trim().toLowerCase());

    const scaffold = createPluginScaffold(req, targetDir);
    writeInstallMeta(scaffold.dir, {
      kind: 'scaffold',
      origin: req.template || 'full',
      installedAt: new Date().toISOString(),
    });

    const isInsideInstalled = isInsideDir(dirs.global, scaffold.dir) || isInsideDir(dirs.workspace, scaffold.dir);
    if (isInsideInstalled) {
      await this.reloadAll();
      const info = this.getPluginInfo(scaffold.manifest.id) || undefined;
      this.broadcastFn?.({ type: 'plugin:changed', reason: 'create', pluginId: scaffold.manifest.id });
      return { ...scaffold, plugin: info };
    }
    return scaffold;
  }

  public async removePlugin(
    id: string,
    scope?: PluginScope,
    purgeSecrets = true,
  ): Promise<{ ok: boolean; removedDir: string; scope: PluginScope }> {
    validatePluginId(id);
    const dirs = getPluginDirs(this.workspaceRoot);
    const candidates: Array<{ scope: PluginScope; dir: string }> = scope
      ? [{ scope, dir: path.join(scope === 'workspace' ? dirs.workspace : dirs.global, id) }]
      : [
          { scope: 'workspace', dir: path.join(dirs.workspace, id) },
          { scope: 'global', dir: path.join(dirs.global, id) },
        ];

    const match = candidates.find((c) => fs.existsSync(c.dir));
    if (!match) {
      throw new Error(`Plugin "${id}" is not installed${scope ? ` in ${scope} scope` : ''}.`);
    }

    const scopeRoot = match.scope === 'workspace' ? dirs.workspace : dirs.global;
    if (!isInsideDir(scopeRoot, match.dir)) {
      throw new Error('Refusing to delete path outside plugins directory.');
    }

    // Read manifest before deletion so we know any owned config keys & secret namespaces to purge
    let manifestCleanup: PluginManifest['cleanup'] | undefined;
    try {
      const mPath = path.join(match.dir, MANIFEST_FILE);
      if (fs.existsSync(mPath)) {
        const parsed = validateManifest(JSON.parse(fs.readFileSync(mPath, 'utf8')));
        manifestCleanup = parsed.cleanup;
      }
    } catch {
      // ignore malformed manifest during uninstall
    }

    const loadedBeforeRemove = this.loadedBackend.get(id);
    if (loadedBeforeRemove?.onUninstall) {
      try {
        await loadedBeforeRemove.onUninstall();
      } catch {
        // non-fatal plugin uninstall hook error
      }
    }

    await this.deactivateBackend(id);
    fs.rmSync(match.dir, { recursive: true, force: true });

    // Only purge shared config & secrets if no other copy of this plugin remains in the other scope
    const remainingOtherScope = candidates.some((c) => c.dir !== match.dir && fs.existsSync(c.dir));

    if (!remainingOtherScope) {
      if (purgeSecrets) {
        const namespacesToPurge = new Set<string>([pluginSecretNamespace(id)]);
        for (const extraNs of manifestCleanup?.secretNamespaces || []) {
          namespacesToPurge.add(extraNs);
        }
        for (const ns of namespacesToPurge) {
          for (const k of listSecretKeys(ns)) {
            deleteSecret(ns, k);
          }
        }
      }

      // Purge plugin settings, disabledIds entry, and any manifest-declared configKeys in global & workspace configs
      const configKeysToPurge = manifestCleanup?.configKeys || [];
      this.purgePluginConfigOnDisk(id, configKeysToPurge);
    }

    await this.reloadAll();
    this.broadcastFn?.({ type: 'plugin:changed', reason: 'remove', pluginId: id });
    return { ok: true, removedDir: match.dir, scope: match.scope };
  }

  private purgePluginConfigOnDisk(id: string, extraTopLevelKeys: string[]): void {
    const paths = getConfigPaths(this.workspaceRoot);
    let anyChanged = false;
    const targets: Array<{ scope: PluginScope; filePath: string }> = [
      { scope: 'global', filePath: paths.global },
      { scope: 'workspace', filePath: paths.workspace },
    ];

    for (const target of targets) {
      if (!fs.existsSync(target.filePath)) continue;
      const raw = readJsonFileSafe(target.filePath);
      let mutated = false;

      if (raw.plugins && typeof raw.plugins === 'object' && !Array.isArray(raw.plugins)) {
        const pObj = { ...(raw.plugins as Record<string, unknown>) };
        if (Array.isArray(pObj.disabledIds) && pObj.disabledIds.includes(id)) {
          pObj.disabledIds = pObj.disabledIds.filter((d) => d !== id);
          mutated = true;
        }
        if (pObj.settings && typeof pObj.settings === 'object' && !Array.isArray(pObj.settings)) {
          const sObj = { ...(pObj.settings as Record<string, unknown>) };
          if (id in sObj) {
            delete sObj[id];
            pObj.settings = sObj;
            mutated = true;
          }
        }
        if (mutated) raw.plugins = pObj;
      }

      for (const topKey of extraTopLevelKeys) {
        if (topKey in raw) {
          delete raw[topKey];
          mutated = true;
        }
      }

      if (mutated) {
        this.config = saveConfig(target.scope, this.workspaceRoot, raw);
        anyChanged = true;
      }
    }

    if (anyChanged) {
      this.config = loadConfig(this.workspaceRoot);
      this.onConfigChanged?.(this.config);
    }
  }

  private persistDisabledIds(nextDisabled: string[], configScope: PluginScope): EddyConfig {
    const paths = getConfigPaths(this.workspaceRoot);
    const raw = readJsonFileSafe(configScope === 'workspace' ? paths.workspace : paths.global);
    const prevPlugins = (raw.plugins && typeof raw.plugins === 'object' ? raw.plugins : {}) as Record<string, unknown>;
    const nextCfg = saveConfig(configScope, this.workspaceRoot, {
      ...raw,
      plugins: {
        ...prevPlugins,
        disabledIds: Array.from(new Set(nextDisabled)),
      },
    });
    this.config = nextCfg;
    this.onConfigChanged?.(nextCfg);
    return nextCfg;
  }

  public async togglePlugin(
    id: string,
    enabled: boolean,
    configScope: PluginScope = 'global',
  ): Promise<InstalledPluginInfo> {
    validatePluginId(id);
    const item = this.discovered.get(id);
    if (!item) throw new Error(`Plugin "${id}" not found.`);

    const disabled = new Set(this.config.plugins?.disabledIds || []);
    if (enabled) disabled.delete(id);
    else disabled.add(id);

    this.persistDisabledIds(Array.from(disabled), configScope);
    // Full reload ensures dependents activate/deactivate cleanly in topological order!
    await this.reloadAll();

    this.broadcastFn?.({ type: 'plugin:changed', reason: 'toggle', pluginId: id });
    const info = this.getPluginInfo(id);
    if (!info) throw new Error(`Plugin "${id}" not found.`);
    return info;
  }

  public async updatePluginSettings(
    id: string,
    settingsPatch: Record<string, unknown>,
    configScope: PluginScope = 'global',
  ): Promise<InstalledPluginInfo> {
    validatePluginId(id);
    const item = this.discovered.get(id);
    if (!item) throw new Error(`Plugin "${id}" not found.`);

    const secretFieldKeys = new Set(
      (item.manifest.contributes?.settings || [])
        .filter((f) => f.type === 'secret')
        .map((f) => f.key),
    );
    const ns = pluginSecretNamespace(id);
    const cleanSettings: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(settingsPatch)) {
      if (secretFieldKeys.has(k)) {
        if (typeof v === 'string') {
          if (v.trim()) setSecret(ns, k, v.trim());
          else deleteSecret(ns, k);
        }
      } else {
        cleanSettings[k] = v;
      }
    }

    const paths = getConfigPaths(this.workspaceRoot);
    const raw = readJsonFileSafe(configScope === 'workspace' ? paths.workspace : paths.global);
    const prevPlugins = (raw.plugins && typeof raw.plugins === 'object' ? raw.plugins : {}) as Record<string, unknown>;
    const prevAllSettings = (
      prevPlugins.settings && typeof prevPlugins.settings === 'object' ? prevPlugins.settings : {}
    ) as Record<string, Record<string, unknown>>;

    const nextCfg = saveConfig(configScope, this.workspaceRoot, {
      ...raw,
      plugins: {
        ...prevPlugins,
        settings: {
          ...prevAllSettings,
          [id]: { ...(prevAllSettings[id] || {}), ...cleanSettings },
        },
      },
    });
    this.config = nextCfg;
    this.onConfigChanged?.(nextCfg);
    this.broadcastFn?.({ type: 'plugin:changed', reason: 'settings', pluginId: id });

    const info = this.getPluginInfo(id);
    if (!info) throw new Error(`Plugin "${id}" not found.`);
    return info;
  }

  public setPluginSecret(id: string, key: string, value: string): { ok: boolean; secretKeys: string[] } {
    validatePluginId(id);
    const cleanKey = key.trim();
    if (!cleanKey) throw new Error('Secret key name is required.');
    const ns = pluginSecretNamespace(id);
    if (value.trim()) setSecret(ns, cleanKey, value.trim());
    else deleteSecret(ns, cleanKey);
    return { ok: true, secretKeys: listSecretKeys(ns) };
  }

  public serveAsset(pluginId: string, relAssetPath: string, res: http.ServerResponse): boolean {
    const item = this.discovered.get(pluginId);
    if (!item || !this.isPluginEnabled(pluginId)) return false;
    try {
      const abs = resolveInsidePluginDir(item.installDir, relAssetPath);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return false;
      const data = fs.readFileSync(abs);
      res.writeHead(200, {
        'Content-Type': getMimeType(abs),
        'Cache-Control': 'no-store',
      });
      res.end(data);
      return true;
    } catch {
      return false;
    }
  }

  public async handlePluginRoute(
    pluginId: string,
    subPath: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ): Promise<boolean> {
    const loaded = this.loadedBackend.get(pluginId);
    if (!loaded) return false;
    const method = (req.method || 'GET').toUpperCase();
    const norm = normalizeRouteSubPath(subPath);
    const reqSegments = norm === '/' ? [] : norm.slice(1).split('/');

    for (const r of loaded.routes) {
      const params = matchRoute(r, method, reqSegments);
      if (!params) continue;
      const query: Record<string, string> = {};
      url.searchParams.forEach((v, k) => {
        query[k] = v;
      });
      const body = method === 'GET' || method === 'HEAD' ? {} : await readBody();
      const out = await r.handler({ method, path: norm, params, query, body, req, res });
      if (!res.writableEnded) {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(out === undefined ? { ok: true } : out));
      }
      return true;
    }
    return false;
  }
}
