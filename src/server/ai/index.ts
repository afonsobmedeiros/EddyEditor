import http from 'node:http';
import type { WebSocket } from 'ws';
import type {
  AiChatStorageScope,
  AiCliPreset,
  AiInlineEditRequest,
  AiMcpServerConfig,
  AiModelProfile,
  AiProfileStatus,
  AiStoragePaths,
  AiWsClientMessage,
  AiWsServerMessage,
  EddyConfig,
} from '../../shared/types.js';
import { AiManager } from './aiManager.js';
import {
  browseAiFileOnHost,
  discoverAiSources,
  importProfilesFromJson,
  probeCliExecutable,
} from './discovery.js';
import { getSecretsPath } from './secrets.js';

export interface AiHandlerHooks {
  handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ) => Promise<boolean>;
  handleMessage: (
    ws: WebSocket,
    msg: AiWsClientMessage,
    send: (payload: AiWsServerMessage) => void,
  ) => void;
  getProfiles: () => AiProfileStatus[];
  getStoragePaths: () => AiStoragePaths;
  onConfigChanged: (config: EddyConfig) => void;
  attachBroadcast: (broadcast: (msg: AiWsServerMessage) => void) => void;
  closeAll: () => void;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function parseScope(raw: unknown): AiChatStorageScope | undefined {
  if (raw === 'global' || raw === 'workspace') return raw;
  return undefined;
}

/**
 * Single isolated entry point for the backend AI Chat plugin.
 * To remove AI from the server, delete src/server/ai/ and the 1 hook in cli.ts.
 */
export function createAiPlugin(workspaceRoot: string, config: EddyConfig): AiHandlerHooks {
  const manager = new AiManager(workspaceRoot, config);

  return {
    attachBroadcast: (broadcast) => manager.attachBroadcast(broadcast),
    onConfigChanged: (nextConfig) => manager.updateConfig(nextConfig),
    getProfiles: () => manager.getEffectiveProfiles(),
    getStoragePaths: () => manager.getStoragePaths(),
    closeAll: () => manager.closeAll(),

    handleMessage: (_ws, msg, send) => {
      void manager.handleWsMessage(msg, send);
    },

    handleRequest: async (req, res, url, readBody) => {
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/ai/')) return false;

      if (pathname === '/api/ai/profiles' && req.method === 'GET') {
        sendJson(res, 200, {
          enabled: manager.isEnabled(),
          profiles: manager.getEffectiveProfiles(),
          storagePaths: manager.getStoragePaths(),
          secretsPath: getSecretsPath(),
          defaultScope: manager.getDefaultScope(),
        });
        return true;
      }

      if (pathname === '/api/ai/secret' && req.method === 'PUT') {
        const body = await readBody();
        const profileId = typeof body.profileId === 'string' ? body.profileId.trim() : '';
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey : '';
        if (!profileId) {
          sendJson(res, 400, { error: 'profileId is required' });
          return true;
        }
        const profiles = manager.saveSecret(profileId, apiKey);
        sendJson(res, 200, { ok: true, profiles });
        return true;
      }

      if (pathname === '/api/ai/chat-secrets' && req.method === 'GET') {
        sendJson(res, 200, { secrets: manager.listChatSecrets() });
        return true;
      }

      if (pathname === '/api/ai/chat-secrets' && req.method === 'PUT') {
        const body = await readBody();
        const name = typeof body.name === 'string' ? body.name : '';
        const value = typeof body.value === 'string' ? body.value : '';
        if (!name.trim()) {
          sendJson(res, 400, { error: 'Secret name is required' });
          return true;
        }
        if (!value.trim()) {
          sendJson(res, 400, { error: 'Secret value is required' });
          return true;
        }
        try {
          const result = manager.saveChatSecret(name, value);
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return true;
      }

      if (pathname === '/api/ai/chat-secrets' && req.method === 'DELETE') {
        const body = await readBody().catch(() => ({} as Record<string, unknown>));
        const name =
          url.searchParams.get('name') ||
          (typeof body.name === 'string' ? body.name : '');
        if (!name.trim()) {
          sendJson(res, 400, { error: 'Secret name is required' });
          return true;
        }
        try {
          const secrets = manager.removeChatSecret(name);
          sendJson(res, 200, { ok: true, secrets });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return true;
      }

      if (pathname === '/api/ai/test' && req.method === 'POST') {
        const body = await readBody();
        const profile = body.profile as AiModelProfile | undefined;
        const apiKeyOverride =
          typeof body.apiKeyOverride === 'string' ? body.apiKeyOverride : undefined;
        if (!profile || typeof profile !== 'object' || !profile.provider || (!profile.model && !profile.cliCommand)) {
          sendJson(res, 400, { error: 'Valid profile with provider and model (or cliCommand) is required' });
          return true;
        }
        const result = await manager.testProfile(profile, apiKeyOverride);
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/ai/discover' && req.method === 'POST') {
        const result = await discoverAiSources();
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/ai/probe-cli' && req.method === 'POST') {
        const body = await readBody();
        const exePath = typeof body.path === 'string' ? body.path.trim() : '';
        const preset = typeof body.preset === 'string' ? (body.preset as AiCliPreset) : undefined;
        if (!exePath) {
          sendJson(res, 400, { error: 'CLI executable path is required' });
          return true;
        }
        try {
          const source = await probeCliExecutable(exePath, preset);
          sendJson(res, 200, { source });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return true;
      }

      if (pathname === '/api/ai/import-json' && req.method === 'POST') {
        const body = await readBody();
        const filePath = typeof body.filePath === 'string' ? body.filePath : undefined;
        const jsonText = typeof body.jsonText === 'string' ? body.jsonText : undefined;
        try {
          const result = importProfilesFromJson({ filePath, jsonText });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return true;
      }

      if (pathname === '/api/ai/browse' && req.method === 'POST') {
        const body = await readBody();
        const kind = body.kind === 'json' ? 'json' : 'cli';
        const selected = await browseAiFileOnHost(kind, workspaceRoot);
        sendJson(res, 200, { path: selected });
        return true;
      }

      if (pathname === '/api/ai/undo' && req.method === 'POST') {
        const body = await readBody();
        const undoId = typeof body.undoId === 'string' ? body.undoId.trim() : '';
        if (!undoId) {
          sendJson(res, 400, { error: 'undoId is required' });
          return true;
        }
        const result = manager.undoEdit(undoId);
        sendJson(res, result.ok ? 200 : 400, result);
        return true;
      }

      if (pathname === '/api/ai/rules' && req.method === 'GET') {
        sendJson(res, 200, manager.getRulesInfo());
        return true;
      }

      if (pathname === '/api/ai/rules/create' && req.method === 'POST') {
        const body = await readBody();
        const scope = body.scope === 'global' ? 'global' : 'workspace';
        const created = manager.createRulesFile(scope);
        sendJson(res, 200, { ...created, rules: manager.getRulesInfo() });
        return true;
      }

      if (pathname === '/api/ai/prompt-file' && req.method === 'POST') {
        const body = await readBody();
        const inlineFallback = typeof body.inlineFallback === 'string' ? body.inlineFallback : undefined;
        const customPath = typeof body.filePath === 'string' ? body.filePath.trim() : undefined;
        const result = manager.ensureSystemPromptFile(customPath, inlineFallback);
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === '/api/ai/mcp' && req.method === 'GET') {
        sendJson(res, 200, { servers: manager.getMcpStatuses() });
        return true;
      }

      if (pathname === '/api/ai/mcp/test' && req.method === 'POST') {
        const body = await readBody();
        const server = body.server as AiMcpServerConfig | undefined;
        if (!server || !server.command) {
          sendJson(res, 400, { error: 'MCP server config with command is required' });
          return true;
        }
        const resTest = await manager.testMcpServer(server);
        sendJson(res, 200, resTest);
        return true;
      }

      if (pathname === '/api/ai/inline-edit' && req.method === 'POST') {
        const body = await readBody();
        const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
        const filePath = typeof body.filePath === 'string' ? body.filePath : '';
        if (!instruction || !filePath) {
          sendJson(res, 400, { error: 'instruction and filePath are required' });
          return true;
        }
        try {
          const result = await manager.inlineEdit({
            filePath,
            languageId: typeof body.languageId === 'string' ? body.languageId : 'plaintext',
            instruction,
            selectedText: typeof body.selectedText === 'string' ? body.selectedText : '',
            prefixContext: typeof body.prefixContext === 'string' ? body.prefixContext : '',
            suffixContext: typeof body.suffixContext === 'string' ? body.suffixContext : '',
            startLine: Number(body.startLine) || 1,
            endLine: Number(body.endLine) || 1,
            profileId: typeof body.profileId === 'string' ? body.profileId : undefined,
          });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return true;
      }

      const compactMatch = pathname.match(/^\/api\/ai\/chats\/([^/]+)\/compact$/);
      if (compactMatch && req.method === 'POST') {
        const chatId = decodeURIComponent(compactMatch[1]);
        const body = await readBody();
        const scope = parseScope(body.scope) || parseScope(url.searchParams.get('scope'));
        const profileId = typeof body.profileId === 'string' ? body.profileId : undefined;
        try {
          const result = await manager.compactChat(scope, chatId, profileId);
          sendJson(res, 200, {
            ...result,
            usage: manager.estimateChatUsage(result.chat),
          });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return true;
      }

      if (pathname === '/api/ai/chats' && req.method === 'GET') {
        const scope = parseScope(url.searchParams.get('scope')) || manager.getDefaultScope();
        sendJson(res, 200, {
          scope,
          storagePaths: manager.getStoragePaths(),
          chats: manager.listChats(scope),
        });
        return true;
      }

      if (pathname === '/api/ai/chats' && req.method === 'POST') {
        const body = await readBody();
        const scope = parseScope(body.scope) || manager.getDefaultScope();
        const title = typeof body.title === 'string' ? body.title : undefined;
        const profileId = typeof body.profileId === 'string' ? body.profileId : undefined;
        const chat = manager.createChat(scope, title, profileId);
        sendJson(res, 201, { chat });
        return true;
      }

      const chatIdMatch = pathname.match(/^\/api\/ai\/chats\/([^/]+)$/);
      if (chatIdMatch) {
        const chatId = decodeURIComponent(chatIdMatch[1]);
        const queryScope = parseScope(url.searchParams.get('scope'));

        if (req.method === 'GET') {
          const chat = manager.getChat(queryScope, chatId);
          if (!chat) {
            sendJson(res, 404, { error: 'Chat not found' });
            return true;
          }
          sendJson(res, 200, { chat });
          return true;
        }

        if (req.method === 'PATCH') {
          const body = await readBody();
          const scope = parseScope(body.scope) || queryScope;
          const title = typeof body.title === 'string' ? body.title : '';
          if (!title.trim()) {
            sendJson(res, 400, { error: 'title is required' });
            return true;
          }
          const chat = manager.renameChat(scope, chatId, title);
          if (!chat) {
            sendJson(res, 404, { error: 'Chat not found' });
            return true;
          }
          sendJson(res, 200, { chat });
          return true;
        }

        if (req.method === 'DELETE') {
          const deleted = manager.deleteChat(queryScope, chatId);
          sendJson(res, 200, { deleted });
          return true;
        }
      }

      return false;
    },
  };
}
