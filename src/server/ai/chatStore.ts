import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AiChatSession,
  AiChatStorageScope,
  AiChatSummary,
  AiStoragePaths,
} from '../../shared/types.js';

const SAFE_CHAT_ID = /^[a-zA-Z0-9_-]{1,80}$/;

export function getAiChatStoragePaths(workspaceRoot: string): AiStoragePaths {
  return {
    global: path.join(os.homedir(), '.eddy', 'chats'),
    workspace: path.join(workspaceRoot, '.eddy', 'chats'),
  };
}

export class AiChatStore {
  private readonly workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  public getStoragePaths(): AiStoragePaths {
    return getAiChatStoragePaths(this.workspaceRoot);
  }

  private getScopeDir(scope: AiChatStorageScope): string {
    const paths = this.getStoragePaths();
    return scope === 'global' ? paths.global : paths.workspace;
  }

  private resolveChatFile(scope: AiChatStorageScope, chatId: string): string {
    if (!SAFE_CHAT_ID.test(chatId)) {
      throw new Error(`Invalid chat ID: ${chatId}`);
    }
    const dir = this.getScopeDir(scope);
    const full = path.resolve(dir, `${chatId}.json`);
    if (!full.startsWith(path.resolve(dir))) {
      throw new Error('Forbidden chat path');
    }
    return full;
  }

  public toSummary(session: AiChatSession): AiChatSummary {
    return {
      id: session.id,
      title: session.title,
      scope: session.scope,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      messageCount: session.messages.length,
      profileId: session.profileId,
    };
  }

  public list(scope: AiChatStorageScope): AiChatSummary[] {
    const dir = this.getScopeDir(scope);
    if (!fs.existsSync(dir)) return [];

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const summaries: AiChatSummary[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const full = path.join(dir, entry.name);
      try {
        const raw = fs.readFileSync(full, 'utf8');
        const parsed = JSON.parse(raw) as Partial<AiChatSession>;
        if (!parsed.id || !SAFE_CHAT_ID.test(parsed.id)) continue;
        summaries.push({
          id: parsed.id,
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : 'New Chat',
          scope,
          createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
          messageCount: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
          profileId: parsed.profileId,
        });
      } catch {
        // skip corrupted chat file
      }
    }

    summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    return summaries;
  }

  public get(scope: AiChatStorageScope, chatId: string): AiChatSession | null {
    const filePath = this.resolveChatFile(scope, chatId);
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as AiChatSession;
      return {
        ...parsed,
        scope,
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      };
    } catch {
      return null;
    }
  }

  public create(scope: AiChatStorageScope, title = 'New Chat', profileId?: string): AiChatSession {
    const now = Date.now();
    const id = `chat-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    const session: AiChatSession = {
      id,
      title: title.trim() || 'New Chat',
      scope,
      workspaceRoot: scope === 'workspace' ? this.workspaceRoot : undefined,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      profileId,
      messages: [],
    };
    this.save(session);
    return session;
  }

  public save(session: AiChatSession): AiChatSession {
    const dir = this.getScopeDir(session.scope);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const filePath = this.resolveChatFile(session.scope, session.id);
    const updated: AiChatSession = {
      ...session,
      updatedAt: Date.now(),
      messageCount: session.messages.length,
    };
    fs.writeFileSync(filePath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
    return updated;
  }

  public rename(scope: AiChatStorageScope, chatId: string, title: string): AiChatSession | null {
    const existing = this.get(scope, chatId);
    if (!existing) return null;
    existing.title = title.trim() || existing.title;
    return this.save(existing);
  }

  public delete(scope: AiChatStorageScope, chatId: string): boolean {
    const filePath = this.resolveChatFile(scope, chatId);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    return true;
  }
}
