import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  EddyConfig,
  PluginCreateRequest,
  PluginInstallRequest,
  PluginScope,
  WsServerMessage,
} from '../../shared/types.js';
import type { GitService } from '../git/gitService.js';
import { PluginManager } from './pluginManager.js';

const execFileAsync = promisify(execFile);

export interface PluginsHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  setBroadcast: (fn: (msg: WsServerMessage) => void) => void;
  onConfigChanged?: (config: EddyConfig) => void;
  closeAll: () => Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function browsePluginSourceOnHost(kind: 'folder' | 'zip', initialDir: string): Promise<string | null> {
  try {
    if (process.platform === 'win32') {
      const safeDir = initialDir.replace(/'/g, "''");
      const psScript =
        kind === 'folder'
          ? `$ProgressPreference='SilentlyContinue'; Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Select Eddy Plugin Folder'; $d.SelectedPath = '${safeDir}'; if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }`
          : `$ProgressPreference='SilentlyContinue'; Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = 'Select Eddy Plugin Archive (.zip / .eddy-plugin)'; $d.Filter = 'Eddy Plugins (*.zip;*.eddy-plugin)|*.zip;*.eddy-plugin|All Files (*.*)|*.*'; $d.InitialDirectory = '${safeDir}'; if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.FileName) }`;
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-STA', '-EncodedCommand', encoded],
        { windowsHide: true, timeout: 120_000 },
      );
      return stdout.trim() || null;
    }
    if (process.platform === 'darwin') {
      const script =
        kind === 'folder'
          ? 'POSIX path of (choose folder with prompt "Select Eddy Plugin Folder")'
          : 'POSIX path of (choose file with prompt "Select Eddy Plugin Archive")';
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 120_000 });
      return stdout.trim() || null;
    }
    const args =
      kind === 'folder'
        ? ['--file-selection', '--directory', '--title=Select Eddy Plugin Folder']
        : ['--file-selection', '--title=Select Eddy Plugin Archive'];
    const { stdout } = await execFileAsync('zenity', args, { timeout: 120_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function revealPathOnHost(targetPath: string): Promise<void> {
  const abs = path.resolve(targetPath);
  if (process.platform === 'win32') {
    await execFileAsync('explorer.exe', [abs], { windowsHide: true }).catch(() => {});
  } else if (process.platform === 'darwin') {
    await execFileAsync('open', [abs]).catch(() => {});
  } else {
    await execFileAsync('xdg-open', [abs]).catch(() => {});
  }
}

/**
 * Single isolated entry point for Eddy's backend Plugin System.
 */
export async function createPluginsPlugin(
  workspaceRoot: string,
  initialConfig: EddyConfig,
  opts?: { onConfigChanged?: (next: EddyConfig) => void; gitService?: GitService },
): Promise<PluginsHandlerHooks> {
  const manager = new PluginManager(workspaceRoot, initialConfig, {
    onConfigChanged: opts?.onConfigChanged,
    gitService: opts?.gitService,
  });
  await manager.loadAll();

  return {
    setBroadcast: (fn) => manager.setBroadcast(fn),
    onConfigChanged: (nextCfg) => manager.updateConfig(nextCfg),
    closeAll: () => manager.closeAll(),

    handleRequest: async (req, res, url, readBody) => {
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/plugins')) return false;

      try {
        // 1. Static asset serving: GET /api/plugins/assets/:id/*
        const assetMatch = pathname.match(/^\/api\/plugins\/assets\/([^/]+)\/(.+)$/);
        if (assetMatch && req.method === 'GET') {
          const pluginId = decodeURIComponent(assetMatch[1]);
          const relPath = decodeURIComponent(assetMatch[2]);
          const served = manager.serveAsset(pluginId, relPath, res);
          if (!served) {
            sendJson(res, 404, { error: `Plugin asset not found: ${pluginId}/${relPath}` });
          }
          return true;
        }

        // 2. Plugin backend route dispatch: ALL /api/plugins/run/:id/*
        const runMatch = pathname.match(/^\/api\/plugins\/run\/([^/]+)(\/.*)?$/);
        if (runMatch) {
          const pluginId = decodeURIComponent(runMatch[1]);
          const subPath = runMatch[2] || '/';
          const handled = await manager.handlePluginRoute(pluginId, subPath, req, res, url, readBody);
          if (!handled && !res.writableEnded) {
            sendJson(res, 404, { error: `Unknown plugin route: ${req.method} /api/plugins/run/${pluginId}${subPath}` });
          }
          return true;
        }

        // 3. Overview list: GET /api/plugins
        if (pathname === '/api/plugins' && req.method === 'GET') {
          sendJson(res, 200, manager.getOverview());
          return true;
        }

        // 4. Reload all: POST /api/plugins/reload
        if (pathname === '/api/plugins/reload' && req.method === 'POST') {
          const overview = await manager.reloadAll();
          sendJson(res, 200, overview);
          return true;
        }

        // 5. Browse native OS folder / zip picker: POST /api/plugins/browse
        if (pathname === '/api/plugins/browse' && req.method === 'POST') {
          const body = await readBody();
          const kind = body.kind === 'zip' ? 'zip' : 'folder';
          const selected = await browsePluginSourceOnHost(kind, workspaceRoot);
          sendJson(res, 200, { path: selected });
          return true;
        }

        // 6. Install plugin: POST /api/plugins/install
        if (pathname === '/api/plugins/install' && req.method === 'POST') {
          const body = await readBody();
          const installReq: PluginInstallRequest = {
            source: String(body.source || ''),
            scope: body.scope === 'workspace' ? 'workspace' : 'global',
            force: body.force === true,
          };
          const plugin = await manager.installPlugin(installReq);
          sendJson(res, 201, { ok: true, plugin, overview: manager.getOverview() });
          return true;
        }

        // 7. Create scaffold plugin: POST /api/plugins/create
        if (pathname === '/api/plugins/create' && req.method === 'POST') {
          const body = await readBody();
          const createReq: PluginCreateRequest = {
            id: String(body.id || ''),
            name: String(body.name || ''),
            description: typeof body.description === 'string' ? body.description : undefined,
            author: typeof body.author === 'string' ? body.author : undefined,
            template:
              body.template === 'ui' || body.template === 'cli' ? body.template : 'full',
            scope: body.scope === 'workspace' ? 'workspace' : 'global',
            cliCommand: typeof body.cliCommand === 'string' ? body.cliCommand : undefined,
          };
          const result = await manager.createPlugin(createReq);
          sendJson(res, 201, { ok: true, ...result, overview: manager.getOverview() });
          return true;
        }

        // 8. Per-plugin operations: /api/plugins/:id/...
        const itemMatch = pathname.match(/^\/api\/plugins\/([^/]+)(?:\/(.+))?$/);
        if (itemMatch) {
          const pluginId = decodeURIComponent(itemMatch[1]);
          const sub = itemMatch[2] || '';

          if (!sub && req.method === 'DELETE') {
            const scopeParam = url.searchParams.get('scope');
            const scope: PluginScope | undefined =
              scopeParam === 'global' || scopeParam === 'workspace' ? scopeParam : undefined;
            const keepSecrets = url.searchParams.get('keepSecrets') === '1';
            const removed = await manager.removePlugin(pluginId, scope, !keepSecrets);
            sendJson(res, 200, { ...removed, overview: manager.getOverview() });
            return true;
          }

          if (sub === 'toggle' && req.method === 'POST') {
            const body = await readBody();
            const enabled = body.enabled !== false;
            const scope: PluginScope = body.scope === 'workspace' ? 'workspace' : 'global';
            const plugin = await manager.togglePlugin(pluginId, enabled, scope);
            sendJson(res, 200, { ok: true, plugin, overview: manager.getOverview() });
            return true;
          }

          if (sub === 'settings' && req.method === 'PUT') {
            const body = await readBody();
            const settings =
              body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
                ? (body.settings as Record<string, unknown>)
                : {};
            const scope: PluginScope = body.scope === 'workspace' ? 'workspace' : 'global';
            const plugin = await manager.updatePluginSettings(pluginId, settings, scope);
            sendJson(res, 200, { ok: true, plugin, overview: manager.getOverview() });
            return true;
          }

          if (sub === 'secret' && req.method === 'PUT') {
            const body = await readBody();
            const key = String(body.key || '');
            const value = String(body.value || '');
            const out = manager.setPluginSecret(pluginId, key, value);
            sendJson(res, 200, { ...out, overview: manager.getOverview() });
            return true;
          }

          if (sub === 'reveal' && req.method === 'POST') {
            const info = manager.getPluginInfo(pluginId);
            if (!info) {
              sendJson(res, 404, { error: `Plugin "${pluginId}" not found` });
              return true;
            }
            await revealPathOnHost(info.installDir);
            sendJson(res, 200, { ok: true });
            return true;
          }

          if (sub === 'update' && req.method === 'POST') {
            const resUpdate = await manager.updatePlugin(pluginId);
            sendJson(res, 200, { ok: true, ...resUpdate, overview: manager.getOverview() });
            return true;
          }
        }

        return false;
      } catch (err) {
        sendJson(res, 400, { ok: false, error: (err as Error).message });
        return true;
      }
    },
  };
}
