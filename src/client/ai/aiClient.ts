import type {
  AiAutoDiscoveryResult,
  AiChatSession,
  AiChatStorageScope,
  AiChatSummary,
  AiCliPreset,
  AiContextAttachment,
  AiDiscoveredSource,
  AiImageAttachment,
  AiInlineEditRequest,
  AiInlineEditResponse,
  AiMcpServerConfig,
  AiMcpServerStatus,
  AiModelProfile,
  AiProfileStatus,
  AiRuleFileInfo,
  AiStoragePaths,
  AiUsageInfo,
  AiWsServerMessage,
} from '../../shared/types.js';
import { api } from '../api.js';
import { aiNotifier } from './aiNotifications.js';
import { aiStore } from './aiStore.js';

export interface AiTestResult {
  ok: boolean;
  reply?: string;
  error?: string;
  latencyMs: number;
}

class AiClient {
  private notifyFn: (msg: string) => void = () => {};

  public bindCallbacks(opts: {
    onNotify: (msg: string) => void;
    isUnfocusedNotifyEnabled?: () => boolean;
    onOpenPanel?: () => void;
  }) {
    this.notifyFn = opts.onNotify;
    aiNotifier.bind({
      isEnabled: opts.isUnfocusedNotifyEnabled || (() => true),
      onOpenPanel: opts.onOpenPanel || (() => {}),
    });
  }

  private async request<T>(endpoint: string, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      'X-Eddy-Token': api.getToken(),
      ...(init?.headers as Record<string, string> | undefined),
    };
    if (init?.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(endpoint, { ...init, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
    }
    return data as T;
  }

  public async fetchProfiles(): Promise<{
    enabled: boolean;
    profiles: AiProfileStatus[];
    storagePaths: AiStoragePaths;
    secretsPath: string;
    defaultScope: AiChatStorageScope;
  }> {
    const resp = await this.request<{
      enabled: boolean;
      profiles: AiProfileStatus[];
      storagePaths: AiStoragePaths;
      secretsPath: string;
      defaultScope: AiChatStorageScope;
    }>('/api/ai/profiles');
    aiStore.set({
      profiles: resp.profiles,
      storagePaths: resp.storagePaths,
    });
    return resp;
  }

  public async saveSecret(profileId: string, apiKey: string): Promise<AiProfileStatus[]> {
    const resp = await this.request<{ ok: boolean; profiles: AiProfileStatus[] }>('/api/ai/secret', {
      method: 'PUT',
      body: JSON.stringify({ profileId, apiKey }),
    });
    aiStore.set({ profiles: resp.profiles });
    return resp.profiles;
  }

  public async listChatSecrets(): Promise<string[]> {
    const resp = await this.request<{ secrets: string[] }>('/api/ai/chat-secrets');
    return Array.isArray(resp.secrets) ? resp.secrets : [];
  }

  public async saveChatSecret(
    name: string,
    value: string,
  ): Promise<{ ok: boolean; name: string; secrets: string[] }> {
    return this.request<{ ok: boolean; name: string; secrets: string[] }>('/api/ai/chat-secrets', {
      method: 'PUT',
      body: JSON.stringify({ name, value }),
    });
  }

  public async deleteChatSecret(name: string): Promise<string[]> {
    const resp = await this.request<{ ok: boolean; secrets: string[] }>(
      `/api/ai/chat-secrets?name=${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    );
    return Array.isArray(resp.secrets) ? resp.secrets : [];
  }

  public async testProfile(
    profile: AiModelProfile,
    apiKeyOverride?: string,
  ): Promise<AiTestResult> {
    return this.request<AiTestResult>('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify({ profile, apiKeyOverride }),
    });
  }

  public async discoverSources(): Promise<AiAutoDiscoveryResult> {
    return this.request<AiAutoDiscoveryResult>('/api/ai/discover', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  public async probeCli(path: string, preset?: AiCliPreset): Promise<{ source: AiDiscoveredSource }> {
    return this.request<{ source: AiDiscoveredSource }>('/api/ai/probe-cli', {
      method: 'POST',
      body: JSON.stringify({ path, preset }),
    });
  }

  public async importJson(payload: {
    filePath?: string;
    jsonText?: string;
  }): Promise<{ profiles: AiModelProfile[]; importedSecrets: number; sourceLabel: string }> {
    return this.request<{ profiles: AiModelProfile[]; importedSecrets: number; sourceLabel: string }>(
      '/api/ai/import-json',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  }

  public async browseFile(kind: 'cli' | 'json'): Promise<{ path: string | null }> {
    return this.request<{ path: string | null }>('/api/ai/browse', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    });
  }

  public async undoEdit(undoId: string): Promise<{ ok: boolean; path?: string; action?: string; error?: string }> {
    const res = await this.request<{ ok: boolean; path?: string; action?: string; error?: string }>(
      '/api/ai/undo',
      {
        method: 'POST',
        body: JSON.stringify({ undoId }),
      },
    );
    if (res.ok) {
      aiStore.markToolUndone(undoId);
    }
    return res;
  }

  public approveTool(
    approvalId: string,
    decision: 'allow' | 'allow_always' | 'reject',
    optionId?: string,
  ) {
    api.sendWs({
      type: 'ai:approveTool',
      approvalId,
      decision,
      optionId,
    });
  }

  public async fetchRules(): Promise<{ enabled: boolean; files: AiRuleFileInfo[] }> {
    const resp = await this.request<{ enabled: boolean; files: AiRuleFileInfo[] }>('/api/ai/rules');
    aiStore.set({ rulesEnabled: resp.enabled, rules: resp.files });
    return resp;
  }

  public async createRulesFile(scope: 'workspace' | 'global'): Promise<{
    path: string;
    relativePath?: string;
    created: boolean;
    rules: { enabled: boolean; files: AiRuleFileInfo[] };
  }> {
    const resp = await this.request<{
      path: string;
      relativePath?: string;
      created: boolean;
      rules: { enabled: boolean; files: AiRuleFileInfo[] };
    }>('/api/ai/rules/create', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    });
    aiStore.set({ rulesEnabled: resp.rules.enabled, rules: resp.rules.files });
    return resp;
  }

  public async ensureSystemPromptFile(
    filePath?: string,
    inlineFallback?: string,
  ): Promise<{ filePath: string; openPath: string; created: boolean }> {
    return this.request<{ filePath: string; openPath: string; created: boolean }>('/api/ai/prompt-file', {
      method: 'POST',
      body: JSON.stringify({ filePath, inlineFallback }),
    });
  }

  public async fetchMcpServers(): Promise<{ servers: AiMcpServerStatus[] }> {
    return this.request<{ servers: AiMcpServerStatus[] }>('/api/ai/mcp');
  }

  public async testMcpServer(server: AiMcpServerConfig): Promise<{
    ok: boolean;
    toolCount: number;
    tools: string[];
    error?: string;
  }> {
    return this.request<{ ok: boolean; toolCount: number; tools: string[]; error?: string }>(
      '/api/ai/mcp/test',
      {
        method: 'POST',
        body: JSON.stringify({ server }),
      },
    );
  }

  public async inlineEdit(payload: AiInlineEditRequest): Promise<AiInlineEditResponse> {
    return this.request<AiInlineEditResponse>('/api/ai/inline-edit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public async compactChat(
    scope: AiChatStorageScope,
    chatId: string,
    profileId?: string,
  ): Promise<{ chat: AiChatSession; beforeCount: number; afterCount: number; usedModel: boolean; usage: AiUsageInfo }> {
    aiStore.set({ compacting: true, error: null });
    try {
      const resp = await this.request<{
        chat: AiChatSession;
        beforeCount: number;
        afterCount: number;
        usedModel: boolean;
        usage: AiUsageInfo;
      }>(`/api/ai/chats/${encodeURIComponent(chatId)}/compact`, {
        method: 'POST',
        body: JSON.stringify({ scope, profileId }),
      });
      aiStore.set({
        activeChat: resp.chat,
        usage: resp.usage,
        compacting: false,
      });
      return resp;
    } catch (err) {
      aiStore.set({ compacting: false });
      throw err;
    }
  }

  public async listChats(scope: AiChatStorageScope): Promise<AiChatSummary[]> {
    const resp = await this.request<{
      scope: AiChatStorageScope;
      storagePaths: AiStoragePaths;
      chats: AiChatSummary[];
    }>(`/api/ai/chats?scope=${encodeURIComponent(scope)}`);
    aiStore.set({
      scope: resp.scope,
      storagePaths: resp.storagePaths,
      chats: resp.chats,
    });
    return resp.chats;
  }

  public async loadChat(scope: AiChatStorageScope, chatId: string): Promise<AiChatSession> {
    const resp = await this.request<{ chat: AiChatSession }>(
      `/api/ai/chats/${encodeURIComponent(chatId)}?scope=${encodeURIComponent(scope)}`,
    );
    const estChars = resp.chat.messages.reduce((s, m) => s + (m.content?.length || 0), 0);
    aiStore.set({
      activeChat: resp.chat,
      error: null,
      historyOpen: false,
      usage: estChars > 0 ? { usedTokens: Math.ceil(estChars / 4), estimated: true } : null,
      activeProfileId: resp.chat.profileId || aiStore.get().activeProfileId,
    });
    return resp.chat;
  }

  public async createChat(
    scope: AiChatStorageScope,
    profileId?: string,
  ): Promise<AiChatSession> {
    const resp = await this.request<{ chat: AiChatSession }>('/api/ai/chats', {
      method: 'POST',
      body: JSON.stringify({ scope, profileId: profileId || aiStore.get().activeProfileId }),
    });
    aiStore.set({
      activeChat: resp.chat,
      error: null,
      usage: null,
      historyOpen: false,
    });
    aiStore.upsertChatSummary({
      id: resp.chat.id,
      title: resp.chat.title,
      scope: resp.chat.scope,
      createdAt: resp.chat.createdAt,
      updatedAt: resp.chat.updatedAt,
      messageCount: 0,
      profileId: resp.chat.profileId,
    });
    return resp.chat;
  }

  public async renameChat(
    scope: AiChatStorageScope,
    chatId: string,
    title: string,
  ): Promise<AiChatSession> {
    const resp = await this.request<{ chat: AiChatSession }>(
      `/api/ai/chats/${encodeURIComponent(chatId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ scope, title }),
      },
    );
    aiStore.upsertChatSummary({
      id: resp.chat.id,
      title: resp.chat.title,
      scope: resp.chat.scope,
      createdAt: resp.chat.createdAt,
      updatedAt: resp.chat.updatedAt,
      messageCount: resp.chat.messages.length,
      profileId: resp.chat.profileId,
    });
    return resp.chat;
  }

  public async deleteChat(scope: AiChatStorageScope, chatId: string): Promise<void> {
    await this.request<{ deleted: boolean }>(
      `/api/ai/chats/${encodeURIComponent(chatId)}?scope=${encodeURIComponent(scope)}`,
      { method: 'DELETE' },
    );
    aiStore.update((prev) => {
      const chats = prev.chats.filter((c) => c.id !== chatId);
      const activeChat = prev.activeChat?.id === chatId ? null : prev.activeChat;
      return { ...prev, chats, activeChat };
    });
  }

  public async sendPrompt(
    prompt: string,
    attachments: AiContextAttachment[],
    images: AiImageAttachment[] = [],
  ): Promise<void> {
    const st = aiStore.get();
    if (st.streaming) return;

    aiNotifier.ensurePermissionOnGesture();

    let chat = st.activeChat;
    if (!chat || chat.scope !== st.scope) {
      chat = await this.createChat(st.scope, st.activeProfileId);
    }

    const requestId = `aireq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

    // Optimistically render user message immediately
    aiStore.appendMessage({
      id: `local-${requestId}`,
      role: 'user',
      content: prompt,
      createdAt: Date.now(),
      attachments: attachments.map((a) => ({
        kind: a.kind,
        path: a.path,
        languageId: a.languageId,
        startLine: a.startLine,
        endLine: a.endLine,
      })),
      images:
        images.length > 0
          ? images.map((img) => ({ name: img.name, mimeType: img.mimeType }))
          : undefined,
    });

    aiStore.set({
      streaming: true,
      activeRequestId: requestId,
      streamingMessageId: null,
      error: null,
      attachments: [],
      images: [],
    });

    api.sendWs({
      type: 'ai:send',
      requestId,
      chatId: chat.id,
      scope: st.scope,
      profileId: st.activeProfileId || undefined,
      mode: st.mode,
      prompt,
      attachments,
      images: images.length > 0 ? images : undefined,
    });
  }

  public abort() {
    const st = aiStore.get();
    if (!st.streaming) return;
    api.sendWs({
      type: 'ai:abort',
      requestId: st.activeRequestId || undefined,
      chatId: st.activeChat?.id,
    });
  }

  public handleWsMessage(msg: AiWsServerMessage) {
    if (msg.type === 'ai:chatUpdated') {
      aiStore.upsertChatSummary(msg.chat);
      return;
    }

    if (msg.type === 'ai:streamStart') {
      const st = aiStore.get();
      if (st.activeChat && st.activeChat.id === msg.chatId) {
        aiStore.appendMessage({
          id: msg.messageId,
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          profileId: msg.profileId,
          modelName: msg.modelName,
          mode: msg.mode,
          toolCalls: [],
        });
        aiStore.set({
          streaming: true,
          activeRequestId: msg.requestId,
          streamingMessageId: msg.messageId,
          error: null,
        });
      }
      return;
    }

    if (msg.type === 'ai:toolUpdate') {
      aiStore.upsertToolCall(msg.messageId, msg.tool);
      if (msg.tool.status === 'pending_approval') {
        aiNotifier.notifyApprovalNeeded(msg.tool);
      }
      return;
    }

    if (msg.type === 'ai:usage') {
      const st = aiStore.get();
      if (!st.activeChat || st.activeChat.id === msg.chatId) {
        aiStore.set({ usage: msg.usage });
      }
      return;
    }

    if (msg.type === 'ai:commands') {
      aiStore.set({ agentCommands: msg.commands });
      return;
    }

    if (msg.type === 'ai:streamDelta') {
      aiStore.appendDelta(msg.messageId, msg.delta);
      return;
    }

    if (msg.type === 'ai:thoughtDelta') {
      aiStore.appendThoughtDelta(msg.messageId, msg.delta);
      return;
    }

    if (msg.type === 'ai:streamEnd') {
      aiStore.finalizeMessage(msg.messageId, msg.content);
      if (!msg.aborted) {
        aiNotifier.notifyCompleted({
          requestId: msg.requestId,
          messageId: msg.messageId,
          content: msg.content,
        });
      }
      return;
    }

    if (msg.type === 'ai:error') {
      aiStore.set({
        streaming: false,
        activeRequestId: null,
        streamingMessageId: null,
        error: msg.message,
      });
      this.notifyFn(`AI Error: ${msg.message}`);
      aiNotifier.notifyError({ requestId: msg.requestId, message: msg.message });
    }
  }
}

export const aiClient = new AiClient();
