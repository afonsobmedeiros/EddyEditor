import type http from 'node:http';
import type { EddyConfig } from '../../shared/types.js';
import { inspectConfigWarnings, resolveConfigWarning } from './configWarnings.js';
import { checkUpdatePrivileges } from './privilegeCheck.js';
import { UpdateService } from './updateService.js';

export interface UpdateRouteHandler {
  service: UpdateService;
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    readJsonBody: (r: http.IncomingMessage) => Promise<Record<string, unknown>>,
    sendJson: (r: http.ServerResponse, status: number, data: unknown) => void,
  ) => Promise<boolean>;
  onConfigChanged: (config: EddyConfig) => void;
  dispose: () => void;
}

export function createUpdateHandler(
  currentVersion: string,
  config: EddyConfig,
  installDir: string,
): UpdateRouteHandler {
  const service = new UpdateService(currentVersion, config);
  service.startPeriodicChecks();

  return {
    service,
    async handleRequest(req, res, pathname, readJsonBody, sendJson) {
      if (!pathname.startsWith('/api/updates')) return false;

      if (pathname === '/api/updates/status' && req.method === 'GET') {
        const last = service.getLastCheckResult() || (await service.checkNow(false));
        const privileges = checkUpdatePrivileges([installDir]);
        sendJson(res, 200, { ...last, privileges });
        return true;
      }

      if (pathname === '/api/updates/check' && req.method === 'POST') {
        const result = await service.checkNow(true);
        const privileges = checkUpdatePrivileges([installDir]);
        sendJson(res, 200, { ...result, privileges });
        return true;
      }

      if (pathname === '/api/updates/snooze' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const version = typeof body.version === 'string' ? body.version : undefined;
        const state = service.snooze(version);
        sendJson(res, 200, { ok: true, state });
        return true;
      }

      if (pathname === '/api/updates/release-notes' && req.method === 'GET') {
        const notes = await service.getPendingReleaseNotes();
        sendJson(res, 200, notes);
        return true;
      }

      if (pathname === '/api/updates/release-notes/ack' && req.method === 'POST') {
        service.acknowledgeReleaseNotes();
        sendJson(res, 200, { ok: true });
        return true;
      }

      if (pathname === '/api/updates/warnings' && req.method === 'GET') {
        const warnings = inspectConfigWarnings();
        sendJson(res, 200, { warnings });
        return true;
      }

      if (pathname === '/api/updates/warnings/resolve' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const warningId = typeof body.id === 'string' ? body.id : '';
        const action =
          body.action === 'migrate' || body.action === 'remove' ? body.action : 'acknowledge';
        const result = resolveConfigWarning(warningId, action);
        sendJson(res, result.ok ? 200 : 400, result);
        return true;
      }

      return false;
    },
    onConfigChanged(newConfig) {
      service.updateConfig(newConfig);
    },
    dispose() {
      service.stopPeriodicChecks();
    },
  };
}
