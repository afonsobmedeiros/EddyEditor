import http from 'node:http';
import type { WebSocket } from 'ws';
import type {
  DebugLaunchProfile,
  DebugWsClientMessage,
  DebugWsServerMessage,
  DetectedDebugAdapter,
  EddyConfig,
} from '../../shared/types.js';
import { buildToolInstallFailure } from '../toolInstallFailure.js';
import { DebugManager } from './debugManager.js';
import { getIisEnvironmentWithProcesses } from './iisSupport.js';
import { getLaunchJsonPath } from './launchProfiles.js';
import { detectWorkspaceDotnetStatus, installNetcoredbg } from './netcoredbgInstaller.js';

export interface DebugHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  handleMessage: (
    ws: WebSocket,
    msg: DebugWsClientMessage,
    send: (payload: DebugWsServerMessage) => void,
  ) => void;
  getDetectedAdapters: () => DetectedDebugAdapter[];
  onConfigChanged: (config: EddyConfig) => void;
  attachBroadcast: (broadcast: (msg: DebugWsServerMessage) => void) => void;
  closeAll: () => void;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

/**
 * Single isolated entry point for the backend Debug plugin.
 * To remove Debug from the server, delete src/server/debug/ and the 1 hook in cli.ts.
 */
export function createDebugPlugin(workspaceRoot: string, config: EddyConfig): DebugHandlerHooks {
  const manager = new DebugManager(workspaceRoot, config);

  return {
    attachBroadcast: (broadcast) => manager.attachBroadcast(broadcast),
    onConfigChanged: (nextConfig) => manager.updateConfig(nextConfig),
    getDetectedAdapters: () => manager.getDetectedAdapters(),
    closeAll: () => {
      void manager.stopSession();
    },

    handleMessage: (_ws, msg, send) => {
      void manager.handleWsMessage(msg, send);
    },

    handleRequest: async (req, res, url, readBody) => {
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/debug/')) return false;

      if (pathname === '/api/debug/adapters' && req.method === 'GET') {
        sendJson(res, 200, {
          enabled: manager.isEnabled(),
          adapters: manager.getDetectedAdapters(),
          dotnetProject: detectWorkspaceDotnetStatus(workspaceRoot),
        });
        return true;
      }

      if (pathname === '/api/debug/install-netcoredbg' && req.method === 'POST') {
        try {
          const result = await installNetcoredbg();
          const adapters = manager.getDetectedAdapters();
          sendJson(res, 200, {
            ok: true,
            ...result,
            adapters,
          });
        } catch (err) {
          const msg = (err as Error).message || 'Failed to install netcoredbg';
          const failure = buildToolInstallFailure({
            toolId: 'netcoredbg',
            toolName: 'Samsung netcoredbg (.NET Debugger)',
            attemptedTarget: 'https://api.github.com/repos/Samsung/netcoredbg/releases/latest',
            errorCode: 'NETCOREDBG_INSTALL_FAILED',
            errorMessage: msg,
            officialUrl: 'https://github.com/Samsung/netcoredbg/releases',
            manualSteps: [
              'Open https://github.com/Samsung/netcoredbg/releases in your browser.',
              'Download the latest archive for your OS/architecture (e.g. netcoredbg-win64.zip).',
              'Extract into ~/.eddy/tools/netcoredbg/ or point to netcoredbg.exe in Settings → Run & Debug.',
            ],
          });
          sendJson(res, 500, {
            ok: false,
            error: msg,
            failure,
          });
        }
        return true;
      }

      if (pathname === '/api/debug/profiles' && req.method === 'GET') {
        sendJson(res, 200, {
          profiles: manager.getProfiles(),
          launchJsonPath: getLaunchJsonPath(workspaceRoot),
        });
        return true;
      }

      if (pathname === '/api/debug/profiles' && req.method === 'PUT') {
        const body = await readBody();
        const profiles = Array.isArray(body.profiles) ? (body.profiles as DebugLaunchProfile[]) : [];
        const saved = manager.saveProfiles(profiles);
        sendJson(res, 200, {
          profiles: saved,
          launchJsonPath: getLaunchJsonPath(workspaceRoot),
        });
        return true;
      }

      if (pathname === '/api/debug/state' && req.method === 'GET') {
        sendJson(res, 200, { snapshot: manager.getSnapshot() });
        return true;
      }

      if (pathname === '/api/debug/iis/info' && req.method === 'GET') {
        sendJson(res, 200, getIisEnvironmentWithProcesses());
        return true;
      }

      return false;
    },
  };
}
