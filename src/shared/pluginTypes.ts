/**
 * Isolated shared contracts for Eddy's Full-Stack Plugin System.
 * Plugins live in Global (`~/.eddy/plugins/<id>`) or Workspace (`<project>/.eddy/plugins/<id>`)
 * and can contribute Frontend UI, Backend REST routes, CLI subcommands, Settings & Encrypted Secrets.
 */

export type PluginScope = 'global' | 'workspace';

export type PluginScaffoldTemplate = 'full' | 'ui' | 'cli';

export type PluginSettingFieldType = 'string' | 'number' | 'boolean' | 'select' | 'secret' | 'textarea';

export interface PluginSettingField {
  key: string;
  label: string;
  type: PluginSettingFieldType;
  description?: string;
  default?: string | number | boolean;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
}

export interface PluginSidebarTabContribution {
  id: string;
  title: string;
  icon?: string;
  shortcut?: string;
}

export interface PluginCommandContribution {
  id: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
}

export interface PluginTopbarButtonContribution {
  id: string;
  label: string;
  title?: string;
  icon?: string;
  command?: string;
}

export interface PluginStatusBarContribution {
  id: string;
  text: string;
  title?: string;
  align?: 'left' | 'right';
  command?: string;
}

export interface PluginCliCommandContribution {
  name: string;
  description?: string;
}

export interface PluginManifest {
  /** Unique lowercase slug matching /^[a-z0-9][a-z0-9-_]{1,63}$/ */
  id: string;
  /** Human-readable display name */
  name: string;
  /** Semantic version (e.g. 0.1.0) */
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  /** Built-in icon name (from icons.ts) or short emoji/glyph */
  icon?: string;
  /** Optional entrypoints relative to the plugin directory */
  main?: {
    /** Node.js ESM module exporting activate(ctx) / deactivate() */
    server?: string;
    /** Browser ESM module exporting activate(ctx) / deactivate() */
    client?: string;
    /** Stylesheet loaded into the browser document */
    styles?: string;
    /** Node.js ESM module exporting run(ctx) for `eddy <cliCommand>` */
    cli?: string;
  };
  contributes?: {
    sidebarTabs?: PluginSidebarTabContribution[];
    commands?: PluginCommandContribution[];
    topbarButtons?: PluginTopbarButtonContribution[];
    statusBarItems?: PluginStatusBarContribution[];
    cliCommands?: PluginCliCommandContribution[];
    settings?: PluginSettingField[];
  };
  /** Informational capability tags shown to the user before/after install */
  permissions?: string[];
  /** Optional IDs of other Eddy plugins required before this plugin can activate */
  dependencies?: string[];
  /** Optional config keys and secret namespaces owned by this plugin to purge on uninstall */
  cleanup?: {
    configKeys?: string[];
    secretNamespaces?: string[];
  };
}

export interface PluginInstallMeta {
  kind: 'local' | 'zip' | 'git' | 'scaffold';
  origin?: string;
  installedAt: string;
}

export interface InstalledPluginInfo {
  id: string;
  manifest: PluginManifest;
  scope: PluginScope;
  installDir: string;
  enabled: boolean;
  serverLoaded: boolean;
  error?: string;
  source?: PluginInstallMeta;
  hasServer: boolean;
  hasClient: boolean;
  hasStyles: boolean;
  hasCli: boolean;
  /** Merged non-secret settings (manifest defaults + user config) */
  settings: Record<string, unknown>;
  /** Keys of encrypted secrets currently saved in ~/.eddy/secrets.json (never plaintext values) */
  secretKeys: string[];
  /** Missing or disabled dependency plugin IDs blocking activation */
  missingDependencies?: string[];
  /** Installed plugins that declare a dependency on this plugin */
  dependentPlugins?: string[];
  /** Cache-busting revision stamp for browser module/CSS reload */
  revision: number;
}

export interface BuiltinPluginInfo {
  id: 'debug' | 'git' | 'ai';
  name: string;
  description: string;
  enabled: boolean;
  settingsTab?: 'debug' | 'ai';
}

export interface PluginsConfig {
  /** Master kill-switch for external user plugins (default: true) */
  enabled: boolean;
  /** IDs of installed external plugins explicitly disabled by the user */
  disabledIds: string[];
  /** Non-secret settings per plugin ID; secret fields always go to ~/.eddy/secrets.json */
  settings: Record<string, Record<string, unknown>>;
}

export interface PluginsOverviewResponse {
  enabled: boolean;
  directories: {
    global: string;
    workspace: string;
  };
  plugins: InstalledPluginInfo[];
  builtins: BuiltinPluginInfo[];
}

export interface PluginInstallRequest {
  /** Local folder path, .zip / .eddy-plugin archive path, or Git repository URL */
  source: string;
  scope?: PluginScope;
  force?: boolean;
}

export interface PluginCreateRequest {
  id: string;
  name: string;
  description?: string;
  author?: string;
  template?: PluginScaffoldTemplate;
  scope?: PluginScope;
  /** Optional custom directory instead of Eddy's plugins folder (CLI `--dir`) */
  targetDir?: string;
  /** Optional CLI subcommand name (defaults to plugin id) */
  cliCommand?: string;
}

export type PluginWsServerMessage =
  | { type: 'plugin:event'; pluginId: string; event: string; data?: unknown }
  | { type: 'plugin:changed'; reason: 'install' | 'remove' | 'toggle' | 'reload' | 'create' | 'settings'; pluginId?: string };
