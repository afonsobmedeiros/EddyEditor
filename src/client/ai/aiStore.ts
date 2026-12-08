import type {
  AiChatMessage,
  AiChatMode,
  AiChatSession,
  AiChatStorageScope,
  AiChatSummary,
  AiContextAttachment,
  AiImageAttachment,
  AiProfileStatus,
  AiRuleFileInfo,
  AiSlashCommand,
  AiStoragePaths,
  AiToolCallRecord,
  AiUsageInfo,
} from '../../shared/types.js';

export interface AiState {
  enabled: boolean;
  panelOpen: boolean;
  historyOpen: boolean;
  mode: AiChatMode;
  scope: AiChatStorageScope;
  workspaceRoot: string;
  storagePaths: AiStoragePaths;
  profiles: AiProfileStatus[];
  activeProfileId: string;
  chats: AiChatSummary[];
  activeChat: AiChatSession | null;
  includeActiveFile: boolean;
  attachments: AiContextAttachment[];
  images: AiImageAttachment[];
  streaming: boolean;
  activeRequestId: string | null;
  streamingMessageId: string | null;
  toolRevision: number;
  thoughtRevision: number;
  usage: AiUsageInfo | null;
  rules: AiRuleFileInfo[];
  rulesEnabled: boolean;
  agentCommands: AiSlashCommand[];
  compacting: boolean;
  error: string | null;
}

type Listener = (state: AiState) => void;

class AiStore {
  private state: AiState = {
    enabled: true,
    panelOpen: false,
    historyOpen: false,
    mode: 'agent',
    scope: 'workspace',
    workspaceRoot: '',
    storagePaths: { global: '', workspace: '' },
    profiles: [],
    activeProfileId: '',
    chats: [],
    activeChat: null,
    includeActiveFile: true,
    attachments: [],
    images: [],
    streaming: false,
    activeRequestId: null,
    streamingMessageId: null,
    toolRevision: 0,
    thoughtRevision: 0,
    usage: null,
    rules: [],
    rulesEnabled: true,
    agentCommands: [],
    compacting: false,
    error: null,
  };

  private listeners = new Set<Listener>();

  public get(): AiState {
    return this.state;
  }

  public set(patch: Partial<AiState>) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  public update(updater: (prev: AiState) => AiState) {
    this.state = updater(this.state);
    this.emit();
  }

  public appendMessage(msg: AiChatMessage) {
    this.update((prev) => {
      if (!prev.activeChat) return prev;
      return {
        ...prev,
        activeChat: {
          ...prev.activeChat,
          messages: [...prev.activeChat.messages, msg],
          messageCount: prev.activeChat.messages.length + 1,
          updatedAt: Date.now(),
        },
      };
    });
  }

  public appendDelta(messageId: string, delta: string) {
    this.update((prev) => {
      if (!prev.activeChat) return prev;
      const messages = prev.activeChat.messages.map((m) =>
        m.id === messageId ? { ...m, content: m.content + delta } : m,
      );
      return {
        ...prev,
        activeChat: {
          ...prev.activeChat,
          messages,
        },
      };
    });
  }

  public appendThoughtDelta(messageId: string, delta: string) {
    this.update((prev) => {
      if (!prev.activeChat) return prev;
      const messages = prev.activeChat.messages.map((m) =>
        m.id === messageId ? { ...m, thoughts: (m.thoughts || '') + delta } : m,
      );
      return {
        ...prev,
        thoughtRevision: prev.thoughtRevision + 1,
        activeChat: {
          ...prev.activeChat,
          messages,
        },
      };
    });
  }

  public upsertToolCall(messageId: string, tool: AiToolCallRecord) {
    this.update((prev) => {
      if (!prev.activeChat) return prev;
      const messages = prev.activeChat.messages.map((m) => {
        if (m.id !== messageId) return m;
        const current = m.toolCalls ? [...m.toolCalls] : [];
        const idx = current.findIndex((t) => t.id === tool.id);
        if (idx >= 0) current[idx] = { ...tool };
        else current.push({ ...tool });
        return { ...m, toolCalls: current };
      });
      return {
        ...prev,
        toolRevision: prev.toolRevision + 1,
        activeChat: {
          ...prev.activeChat,
          messages,
        },
      };
    });
  }

  public markToolUndone(undoId: string) {
    this.update((prev) => {
      if (!prev.activeChat) return prev;
      const messages = prev.activeChat.messages.map((m) => {
        if (!m.toolCalls || m.toolCalls.length === 0) return m;
        const updated = m.toolCalls.map((t) =>
          t.undoId === undoId ? { ...t, undone: true } : t,
        );
        return { ...m, toolCalls: updated };
      });
      return {
        ...prev,
        toolRevision: prev.toolRevision + 1,
        activeChat: {
          ...prev.activeChat,
          messages,
        },
      };
    });
  }

  public finalizeMessage(messageId: string, content: string) {
    this.update((prev) => {
      if (!prev.activeChat) return prev;
      const exists = prev.activeChat.messages.some((m) => m.id === messageId);
      const messages = exists
        ? prev.activeChat.messages.map((m) => (m.id === messageId ? { ...m, content } : m))
        : prev.activeChat.messages;
      return {
        ...prev,
        streaming: false,
        activeRequestId: null,
        streamingMessageId: null,
        activeChat: {
          ...prev.activeChat,
          messages,
          updatedAt: Date.now(),
        },
      };
    });
  }

  public upsertChatSummary(summary: AiChatSummary) {
    this.update((prev) => {
      if (summary.scope !== prev.scope) return prev;
      const filtered = prev.chats.filter((c) => c.id !== summary.id);
      const chats = [summary, ...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
      const activeChat =
        prev.activeChat && prev.activeChat.id === summary.id
          ? { ...prev.activeChat, title: summary.title, updatedAt: summary.updatedAt }
          : prev.activeChat;
      return { ...prev, chats, activeChat };
    });
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

export const aiStore = new AiStore();
