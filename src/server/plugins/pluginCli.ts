import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PluginScaffoldTemplate, PluginScope } from '../../shared/pluginTypes.js';
import { openInBrowser } from '../browser.js';
import { deepMerge, getConfigPaths, loadConfig, readJsonFileSafe, saveConfig } from '../config.js';
import { GitService } from '../git/gitService.js';
import { deleteSecret, getSecret, getVaultInfo, listSecretKeys, setSecret } from '../secretsVault.js';
import {
  discoverPluginsOnDisk,
  PluginManager,
  pluginSecretNamespace,
} from './pluginManager.js';

function stripQuotes(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function getFlag(args: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    for (const name of names) {
      if (a === name && args[i + 1] && !args[i + 1].startsWith('-')) {
        return stripQuotes(args[i + 1]);
      }
      if (a.startsWith(`${name}=`)) {
        return stripQuotes(a.slice(name.length + 1));
      }
    }
  }
  return undefined;
}

function hasFlag(args: string[], ...names: string[]): boolean {
  return args.some((a) => names.includes(a));
}

function getPositionals(args: string[]): string[] {
  const out: string[] = [];
  const valueFlags = new Set([
    '--name',
    '--description',
    '--desc',
    '--author',
    '--template',
    '--scope',
    '--dir',
    '--cli',
    '--key',
    '--value',
  ]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valueFlags.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    out.push(stripQuotes(a));
  }
  return out;
}

function printPluginHelp() {
  console.log(`
Eddy Plugin Manager CLI

Usage:
  eddy plugin <command> [args] [options]

Commands:
  list                                    List installed external & built-in plugins
  info <id>                               Inspect manifest, capabilities & paths of a plugin
  create <id> [options]                   Scaffold a new plugin from a ready-to-run template
    --name "<Display Name>"                 Plugin display name
    --desc "<Description>"                  Short description
    --author "<Author>"                     Author name
    --template full|ui|cli                  Template type (default: full)
    --scope global|workspace                Install into ~/.eddy/plugins or .eddy/plugins (default: global)
    --cli <command-name>                    CLI subcommand name (default: <id>)
    --dir <path>                            Create in a custom folder instead of Eddy's plugins folder
  install <path|zip|git-url> [options]    Install a plugin from folder, .zip/.eddy-plugin, or Git URL
    --scope global|workspace                Destination scope (default: global)
    --force                                 Overwrite if already installed
  remove <id> [options]                   Uninstall/remove a plugin (alias: uninstall)
    --scope global|workspace                Restrict removal to a specific scope
    --keep-secrets                          Keep encrypted plugin secrets in ~/.eddy/secrets.json
  enable <id>                             Enable a disabled plugin
  disable <id>                            Disable a plugin without deleting its files
  secret <id> --key <k> --value <v>       Save an encrypted secret for a plugin (AES-256-GCM + DPAPI)

Global Options:
  --json                                  Output structured JSON
  -h, --help                              Show this help
`);
}

export async function runPluginCli(argv: string[], workspaceRoot: string): Promise<number> {
  const action = (argv[0] || 'help').toLowerCase();
  const rest = argv.slice(1);
  const asJson = hasFlag(rest, '--json');

  if (action === 'help' || action === '-h' || action === '--help') {
    printPluginHelp();
    return 0;
  }

  const config = loadConfig(workspaceRoot);
  const manager = new PluginManager(workspaceRoot, config, { logToStderr: true });
  await manager.loadAll();

  try {
    if (action === 'list' || action === 'ls') {
      const overview = manager.getOverview();
      if (asJson) {
        console.log(JSON.stringify(overview, null, 2));
      } else {
        console.log(`\nEddy Plugins (${overview.enabled ? 'Enabled' : 'Master Switch OFF'})`);
        console.log(`  Global Dir    : ${overview.directories.global}`);
        console.log(`  Workspace Dir : ${overview.directories.workspace}\n`);
        if (overview.plugins.length === 0) {
          console.log('  No external plugins installed.');
          console.log('  Tip: run `eddy plugin create my-plugin` or `eddy plugin install <path|zip|git-url>`.\n');
        } else {
          console.log('External Plugins:');
          for (const p of overview.plugins) {
            const caps = [
              p.hasClient ? 'UI' : '',
              p.hasServer ? 'Backend' : '',
              p.hasCli ? 'CLI' : '',
            ]
              .filter(Boolean)
              .join('+');
            const st = p.error
              ? `ERROR (${p.error})`
              : p.missingDependencies?.length
                ? `MISSING DEPS: ${p.missingDependencies.join(', ')}`
                : p.enabled
                  ? 'enabled'
                  : 'disabled';
            const depStr = p.manifest.dependencies?.length ? ` (requires: ${p.manifest.dependencies.join(', ')})` : '';
            console.log(
              `  - ${p.id} v${p.manifest.version} [${p.scope}] (${st})${caps ? ` [${caps}]` : ''}${depStr} — ${p.manifest.name}`,
            );
          }
          console.log('');
        }
        console.log('Built-in Plugins:');
        for (const b of overview.builtins) {
          console.log(`  - ${b.id} (${b.enabled ? 'enabled' : 'disabled'}) — ${b.name}`);
        }
        console.log('');
      }
      await manager.closeAll();
      return 0;
    }

    if (action === 'info') {
      const [id] = getPositionals(rest);
      if (!id) throw new Error('Usage: eddy plugin info <id>');
      const info = manager.getPluginInfo(id);
      if (!info) throw new Error(`Plugin "${id}" is not installed.`);
      if (asJson) {
        console.log(JSON.stringify(info, null, 2));
      } else {
        console.log(`\n${info.manifest.name} (${info.id}) v${info.manifest.version}`);
        if (info.manifest.description) console.log(`  Description : ${info.manifest.description}`);
        console.log(`  Scope       : ${info.scope}`);
        console.log(`  Status      : ${info.error ? `ERROR: ${info.error}` : info.enabled ? 'enabled' : 'disabled'}`);
        console.log(`  Directory   : ${info.installDir}`);
        if (info.source) console.log(`  Source      : ${info.source.kind}${info.source.origin ? ` (${info.source.origin})` : ''}`);
        console.log(`  Entrypoints : server=${info.manifest.main?.server || '-'} client=${info.manifest.main?.client || '-'} cli=${info.manifest.main?.cli || '-'}`);
        if (info.secretKeys.length > 0) console.log(`  Secrets     : ${info.secretKeys.join(', ')} (encrypted)`);
        console.log('');
      }
      await manager.closeAll();
      return 0;
    }

    if (action === 'create' || action === 'init' || action === 'new') {
      const [id] = getPositionals(rest);
      if (!id) throw new Error('Usage: eddy plugin create <id> [--name "..."] [--template full|ui|cli] [--scope global|workspace]');
      const templateRaw = (getFlag(rest, '--template') || 'full').toLowerCase();
      const template: PluginScaffoldTemplate =
        templateRaw === 'ui' || templateRaw === 'cli' ? templateRaw : 'full';
      const scopeRaw = (getFlag(rest, '--scope') || 'global').toLowerCase();
      const scope: PluginScope = scopeRaw === 'workspace' ? 'workspace' : 'global';

      const created = await manager.createPlugin({
        id,
        name: getFlag(rest, '--name') || '',
        description: getFlag(rest, '--description', '--desc'),
        author: getFlag(rest, '--author'),
        template,
        scope,
        targetDir: getFlag(rest, '--dir'),
        cliCommand: getFlag(rest, '--cli'),
      });
      if (asJson) {
        console.log(JSON.stringify(created, null, 2));
      } else {
        console.log(`\n✓ Created plugin "${created.manifest.name}" (${created.manifest.id}) [${template}]`);
        console.log(`  Location : ${created.dir}`);
        console.log(`  Files    : ${created.files.join(', ')}`);
        if (created.manifest.contributes?.cliCommands?.[0]) {
          console.log(`  Try CLI  : eddy ${created.manifest.contributes.cliCommands[0].name}`);
        }
        console.log('');
      }
      await manager.closeAll();
      return 0;
    }

    if (action === 'install' || action === 'add') {
      const [source] = getPositionals(rest);
      if (!source) throw new Error('Usage: eddy plugin install <path|zip|git-url> [--scope global|workspace] [--force]');
      const scopeRaw = (getFlag(rest, '--scope') || 'global').toLowerCase();
      const scope: PluginScope = scopeRaw === 'workspace' ? 'workspace' : 'global';
      const force = hasFlag(rest, '--force', '-f');

      const installed = await manager.installPlugin({ source, scope, force });
      if (asJson) {
        console.log(JSON.stringify(installed, null, 2));
      } else {
        console.log(`\n✓ Installed plugin "${installed.manifest.name}" (${installed.id}) v${installed.manifest.version} [${installed.scope}]`);
        console.log(`  Location : ${installed.installDir}`);
        if (installed.missingDependencies?.length) {
          console.log(`  ⚠ Missing required plugin(s): ${installed.missingDependencies.join(', ')} (install & enable them to activate this plugin)`);
        }
        console.log('');
      }
      await manager.closeAll();
      return 0;
    }

    if (action === 'update' || action === 'upgrade') {
      const [id] = getPositionals(rest);
      const updateAll = hasFlag(rest, '--all', '-a') || !id;
      const targets = updateAll
        ? manager.getOverview().plugins.map((p) => p.id)
        : [id];
      const results: Array<{ id: string; ok: boolean; from?: string; to?: string; error?: string }> = [];
      for (const tid of targets) {
        try {
          const r = await manager.updatePlugin(tid);
          results.push({ id: tid, ok: true, from: r.updatedFrom, to: r.updatedTo });
        } catch (err) {
          results.push({ id: tid, ok: false, error: (err as Error).message });
        }
      }
      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
      } else {
        for (const r of results) {
          if (r.ok) {
            console.log(`✓ Updated plugin "${r.id}" (${r.from} -> ${r.to})`);
          } else {
            console.log(`• Skipped "${r.id}": ${r.error}`);
          }
        }
      }
      await manager.closeAll();
      return 0;
    }

    if (action === 'remove' || action === 'uninstall' || action === 'rm') {
      const [id] = getPositionals(rest);
      if (!id) throw new Error('Usage: eddy plugin remove <id> [--scope global|workspace] [--keep-secrets]');
      const scopeRaw = getFlag(rest, '--scope')?.toLowerCase();
      const scope: PluginScope | undefined =
        scopeRaw === 'global' || scopeRaw === 'workspace' ? scopeRaw : undefined;
      const keepSecrets = hasFlag(rest, '--keep-secrets');

      const removed = await manager.removePlugin(id, scope, !keepSecrets);
      if (asJson) {
        console.log(JSON.stringify(removed, null, 2));
      } else {
        console.log(`\n✓ Removed plugin "${id}" from ${removed.scope} scope (${removed.removedDir})\n`);
      }
      await manager.closeAll();
      return 0;
    }

    if (action === 'enable' || action === 'disable') {
      const [id] = getPositionals(rest);
      if (!id) throw new Error(`Usage: eddy plugin ${action} <id>`);
      const scopeRaw = (getFlag(rest, '--scope') || 'global').toLowerCase();
      const scope: PluginScope = scopeRaw === 'workspace' ? 'workspace' : 'global';
      const updated = await manager.togglePlugin(id, action === 'enable', scope);
      if (asJson) {
        console.log(JSON.stringify(updated, null, 2));
      } else {
        console.log(`\n✓ Plugin "${updated.id}" is now ${updated.enabled ? 'enabled' : 'disabled'}.\n`);
      }
      await manager.closeAll();
      return 0;
    }

    if (action === 'secret') {
      const [id] = getPositionals(rest);
      const key = getFlag(rest, '--key');
      const value = getFlag(rest, '--value') ?? '';
      if (!id || !key) throw new Error('Usage: eddy plugin secret <id> --key <key> --value <value>');
      const out = manager.setPluginSecret(id, key, value);
      if (asJson) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        console.log(
          value.trim()
            ? `\n✓ Saved encrypted secret "${key}" for plugin "${id}" (~/.eddy/secrets.json).\n`
            : `\n✓ Cleared secret "${key}" for plugin "${id}".\n`,
        );
      }
      await manager.closeAll();
      return 0;
    }

    throw new Error(`Unknown plugin subcommand "${action}". Run "eddy plugin help".`);
  } catch (err) {
    await manager.closeAll().catch(() => {});
    if (asJson) {
      console.error(JSON.stringify({ ok: false, error: (err as Error).message }));
    } else {
      console.error(`[eddy plugin] ${(err as Error).message}`);
    }
    return 1;
  }
}

/**
 * Checks whether any enabled installed plugin contributes the CLI command `commandName`
 * (e.g. `eddy my-plugin ...`). Returns null if no plugin claims the command; otherwise
 * executes the plugin's `cli.mjs` and returns its exit code.
 */
export async function tryDispatchPluginCliCommand(
  commandName: string,
  args: string[],
  workspaceRoot: string,
): Promise<number | null> {
  const config = loadConfig(workspaceRoot);
  if (config.plugins?.enabled === false) return null;
  const disabled = new Set(config.plugins?.disabledIds || []);

  const plugins = discoverPluginsOnDisk(workspaceRoot);
  const cmdLower = commandName.trim().toLowerCase();

  for (const item of plugins) {
    if (item.error || disabled.has(item.id)) continue;
    const cliEntry = item.manifest.main?.cli;
    if (!cliEntry) continue;
    const declared = item.manifest.contributes?.cliCommands || [];
    const matched = declared.some((c) => c.name.trim().toLowerCase() === cmdLower);
    if (!matched) continue;

    const absCli = path.resolve(item.installDir, cliEntry);
    if (!fs.existsSync(absCli)) {
      console.error(`[eddy:${commandName}] Plugin CLI entrypoint not found: ${cliEntry}`);
      return 1;
    }

    // Boot PluginManager in CLI mode so inter-plugin dependencies & services are resolved!
    const mgr = new PluginManager(workspaceRoot, config, { logToStderr: true });
    await mgr.loadAll();
    const info = mgr.getPluginInfo(item.id);
    if (info?.missingDependencies?.length) {
      console.error(
        `[eddy:${commandName}] Plugin "${item.id}" cannot run because required plugin(s) are missing or disabled: ${info.missingDependencies.join(', ')}`,
      );
      await mgr.closeAll();
      return 1;
    }

    const ns = pluginSecretNamespace(item.id);
    const defaults: Record<string, unknown> = {};
    for (const f of item.manifest.contributes?.settings || []) {
      if (f.type !== 'secret' && f.default !== undefined) defaults[f.key] = f.default;
    }
    const mergedCfg = { ...defaults, ...(config.plugins?.settings?.[item.id] || {}) };
    const gitService = new GitService(path.resolve(workspaceRoot));

    try {
      const mod = (await import(pathToFileURL(absCli).href)) as {
        run?: (ctx: Record<string, unknown>) => Promise<number | void> | number | void;
        default?: (ctx: Record<string, unknown>) => Promise<number | void> | number | void;
      };
      const fn = typeof mod.run === 'function' ? mod.run : typeof mod.default === 'function' ? mod.default : null;
      if (!fn) {
        console.error(`[eddy:${commandName}] Plugin "${item.id}" CLI module must export run(ctx).`);
        return 1;
      }
      const res = await fn({
        pluginId: item.id,
        manifest: item.manifest,
        installDir: item.installDir,
        workspaceRoot: path.resolve(workspaceRoot),
        command: commandName,
        args,
        getConfig: () => mergedCfg,
        getPluginService: <T = unknown>(depId: string): T | null => mgr.getService<T>(depId),
        secrets: {
          get: (k: string) => getSecret(ns, k),
          set: (k: string, v: string) => setSecret(ns, k, v),
          clear: (k: string) => deleteSecret(ns, k),
          listKeys: () => listSecretKeys(ns),
          getVaultInfo: () => getVaultInfo(),
          getScoped: (customNs: string, k: string) => getSecret(customNs, k),
          setScoped: (customNs: string, k: string, v: string) => setSecret(customNs, k, v),
          clearScoped: (customNs: string, k: string) => deleteSecret(customNs, k),
        },
        host: {
          openInBrowser: (url: string) => openInBrowser(url, { ...config.browser, appMode: false }),
          getEddyConfig: () => loadConfig(workspaceRoot),
          saveEddyConfig: (scope: PluginScope, patch: Record<string, unknown>) => {
            const paths = getConfigPaths(workspaceRoot);
            const raw = readJsonFileSafe(scope === 'workspace' ? paths.workspace : paths.global);
            return saveConfig(scope, workspaceRoot, deepMerge(raw, patch));
          },
          getConfigPaths: () => getConfigPaths(workspaceRoot),
          git: gitService,
        },
      });
      return typeof res === 'number' ? res : 0;
    } catch (err) {
      console.error(`[eddy:${commandName}] ${(err as Error).message}`);
      return 1;
    } finally {
      await mgr.closeAll().catch(() => {});
    }
  }

  return null;
}
