import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AiChatMessage,
  AiChatMode,
  AiChatSession,
  AiChatStorageScope,
  AiChatSummary,
  AiContextAttachment,
  AiInlineEditRequest,
  AiInlineEditResponse,
  AiMcpServerConfig,
  AiMcpServerStatus,
  AiModelProfile,
  AiProfileStatus,
  AiRuleFileInfo,
  AiStoragePaths,
  AiToolCallRecord,
  AiUsageInfo,
  AiWsClientMessage,
  AiWsServerMessage,
  EddyConfig,
} from '../../shared/types.js';
import { AntigravityAcpClient } from './acpClient.js';
import { runHttpAgentLoop, type ApprovalDecision } from './agentRunner.js';
import { AiChatStore } from './chatStore.js';
import { AiMcpManager } from './mcpClient.js';
import { streamAnthropic } from './providers/anthropic.js';
import { inferCliPreset, resolveExecutableOnPath, streamCliAgent } from './providers/cliAgent.js';
import { streamGemini } from './providers/gemini.js';
import { streamOpenAiCompatible } from './providers/openaiCompat.js';
import type { ProviderConversationMessage, ProviderStreamRequest } from './providers/types.js';
import { createStarterRulesFile, loadAiRules } from './rulesLoader.js';
import {
  buildChatSecretsPromptHint,
  deleteChatSecret,
  isLocalBaseUrl,
  listChatSecretNames,
  redactChatSecrets,
  resolveProfileApiKey,
  setChatSecret,
  setProfileApiKey,
} from './secrets.js';
import { buildUnifiedDiff, WorkspaceToolRegistry } from './toolRegistry.js';

export const BUILTIN_AI_PROFILES: AiModelProfile[] = [
  {
    id: 'gemini-default',
    name: 'Google Gemini',
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKeyEnv: 'GEMINI_API_KEY',
    temperature: 0.3,
    builtIn: true,
  },
  {
    id: 'anthropic-default',
    name: 'Anthropic Claude',
    provider: 'anthropic',
    model: 'claude-sonnet-4-20250514',
    baseUrl: 'https://api.anthropic.com',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    temperature: 0.3,
    builtIn: true,
  },
  {
    id: 'openai-default',
    name: 'OpenAI GPT',
    provider: 'openai-compatible',
    model: 'gpt-4o',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    temperature: 0.3,
    builtIn: true,
  },
  {
    id: 'ollama-local',
    name: 'Ollama (Local)',
    provider: 'openai-compatible',
    model: 'qwen2.5-coder:7b',
    baseUrl: 'http://localhost:11434/v1',
    temperature: 0.2,
    builtIn: true,
  },
];

const DEFAULT_SYSTEM_PROMPT =
  'You are an expert software engineering assistant integrated into Eddy, a lightweight code editor. Be thorough, accurate, and format code snippets with proper Markdown fenced code blocks including the language tag.';

export function getDefaultSystemPromptPath(): string {
  return path.join(os.homedir(), '.eddy', 'ai-system-prompt.md');
}

function resolveSystemPromptText(config: EddyConfig, workspaceRoot: string): string {
  const filePath = config.ai?.systemPromptFile?.trim();
  let raw = '';
  if (filePath) {
    try {
      if (fs.existsSync(filePath)) {
        raw = fs.readFileSync(filePath, 'utf8').trim();
      }
    } catch {
      // fall back to inline/default
    }
  }
  if (!raw) {
    raw = (config.ai?.systemPrompt || '').trim() || DEFAULT_SYSTEM_PROMPT;
  }
  return raw
    .replaceAll('{{WORKSPACE_ROOT}}', workspaceRoot)
    .replaceAll('{{DATE}}', new Date().toISOString().slice(0, 10))
    .replaceAll('{{OS}}', process.platform);
}

function formatPromptWithAttachments(
  prompt: string,
  attachments?: AiContextAttachment[],
  maxAttachmentChars = 0,
): string {
  if (!attachments || attachments.length === 0) return prompt;
  const blocks: string[] = [];
  for (const att of attachments) {
    const truncated =
      maxAttachmentChars > 0 && att.content.length > maxAttachmentChars
        ? `${att.content.slice(0, maxAttachmentChars)}\n... [truncated]`
        : att.content;
    const lang = att.languageId || '';
    const header =
      att.kind === 'selection' && att.startLine && att.endLine
        ? `Selected code from \`${att.path}\` (lines ${att.startLine}-${att.endLine}):`
        : `File \`${att.path}\`:`;
    blocks.push(`${header}\n\`\`\`${lang}\n${truncated}\n\`\`\``);
  }
  return `${blocks.join('\n\n')}\n\n${prompt}`;
}

function deriveChatTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim();
  if (!singleLine) return 'New Chat';
  return singleLine.length > 56 ? `${singleLine.slice(0, 55)}…` : singleLine;
}

function stripOuterCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
  if (fenced) return fenced[1];
  const fencedNoTrailingNl = trimmed.match(/^```[^\n]*\n([\s\S]*?)```$/);
  if (fencedNoTrailingNl) return fencedNoTrailingNl[1];
  return raw.replace(/^\n+/, '').replace(/\n+$/, '');
}

export class AiManager {
  private readonly workspaceRoot: string;
  private config: EddyConfig;
  private readonly chatStore: AiChatStore;
  private readonly toolRegistry: WorkspaceToolRegistry;
  private readonly mcpManager: AiMcpManager;
  private readonly acpClient = new AntigravityAcpClient();
  private broadcast: ((msg: AiWsServerMessage) => void) | null = null;
  private activeControllers = new Map<string, { controller: AbortController; chatId: string }>();
  private pendingApprovals = new Map<string, (decision: ApprovalDecision) => void>();

  constructor(workspaceRoot: string, config: EddyConfig) {
    this.workspaceRoot = workspaceRoot;
    this.config = config;
    this.chatStore = new AiChatStore(workspaceRoot);
    this.toolRegistry = new WorkspaceToolRegistry(workspaceRoot, config);
    this.mcpManager = new AiMcpManager(workspaceRoot, config.ai?.mcpServers || []);
  }

  public attachBroadcast(broadcast: (msg: AiWsServerMessage) => void) {
    this.broadcast = broadcast;
  }

  public updateConfig(config: EddyConfig) {
    this.config = config;
    this.toolRegistry.updateConfig(config);
    this.mcpManager.updateConfigs(config.ai?.mcpServers || []);
  }

  public undoEdit(undoId: string) {
    return this.toolRegistry.undoEdit(undoId);
  }

  public getRulesInfo(): { enabled: boolean; files: AiRuleFileInfo[] } {
    const enabled = this.config.ai?.loadRulesFiles !== false;
    const loaded = loadAiRules(this.workspaceRoot, enabled);
    return { enabled, files: loaded.files };
  }

  public createRulesFile(scope: 'workspace' | 'global') {
    return createStarterRulesFile(scope, this.workspaceRoot);
  }

  public ensureSystemPromptFile(
    customPath?: string,
    inlineFallback?: string,
  ): { filePath: string; openPath: string; created: boolean } {
    const filePath = path.resolve(
      customPath || this.config.ai?.systemPromptFile?.trim() || getDefaultSystemPromptPath(),
    );
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    let created = false;
    if (!fs.existsSync(filePath)) {
      const initial =
        (inlineFallback ?? this.config.ai?.systemPrompt ?? '').trim() || DEFAULT_SYSTEM_PROMPT;
      fs.writeFileSync(filePath, `${initial}\n`, 'utf8');
      created = true;
    }
    return {
      filePath,
      openPath: `ext:${filePath}`,
      created,
    };
  }

  public getMcpStatuses(): AiMcpServerStatus[] {
    return this.mcpManager.getStatuses();
  }

  public testMcpServer(server: AiMcpServerConfig) {
    return this.mcpManager.testServer(server);
  }

  public async inlineEdit(req: AiInlineEditRequest): Promise<AiInlineEditResponse> {
    if (!this.isEnabled()) {
      throw new Error('AI module is disabled in Settings.');
    }

    const start = Date.now();
    const profiles = this.getEffectiveProfiles();
    const profile =
      profiles.find((p) => p.id === req.profileId) ||
      profiles.find((p) => p.id === this.config.ai?.activeProfileId) ||
      profiles[0];

    if (!profile) {
      throw new Error('No AI model profile configured. Open Settings -> AI Chat to configure one.');
    }

    const isCli = profile.provider === 'cli-agent';
    const resolvedKey = isCli ? { key: '', source: 'none' as const } : resolveProfileApiKey(profile);
    const isLocal = profile.provider === 'openai-compatible' && isLocalBaseUrl(profile.baseUrl);
    if (!isCli && !resolvedKey.key && !isLocal) {
      throw new Error(`Missing API key for "${profile.name}". Configure it in Settings -> AI Chat.`);
    }

    const rules = loadAiRules(this.workspaceRoot, this.config.ai?.loadRulesFiles !== false);
    const systemPrompt =
      'You are an expert inline code editor inside Eddy. ' +
      'Respond ONLY with the exact replacement code for the target selection (or code to insert at the cursor). ' +
      'Do NOT include markdown code fences, explanations, prose, or extra surrounding lines that are already in the prefix/suffix. ' +
      'Preserve the existing indentation and coding style.' +
      rules.combinedPrompt;

    const prefix = (req.prefixContext || '').slice(-3500);
    const suffix = (req.suffixContext || '').slice(0, 3500);
    const hasSelection = Boolean(req.selectedText);

    const userPrompt = [
      `File: ${req.filePath} (${req.languageId}, lines ${req.startLine}-${req.endLine})`,
      `Instruction: ${req.instruction}`,
      '',
      '--- CODE BEFORE CURSOR/SELECTION ---',
      prefix,
      hasSelection ? '--- SELECTED CODE TO REPLACE ---' : '--- INSERT NEW CODE AT CURSOR ---',
      hasSelection ? req.selectedText : '(empty cursor position)',
      '--- CODE AFTER CURSOR/SELECTION ---',
      suffix,
      '',
      'Output ONLY the exact replacement code with no markdown fences and no explanation:',
    ].join('\n');

    const controller = new AbortController();
    const reqTimeoutSec = this.config.ai?.requestTimeoutSeconds ?? 0;
    const timer = reqTimeoutSec > 0 ? setTimeout(() => controller.abort(), reqTimeoutSec * 1000) : null;
    let rawOutput = '';

    try {
      const isAntigravityCli = isCli && inferCliPreset(profile) === 'antigravity';
      if (isAntigravityCli) {
        const acpRes = await this.acpClient.runPrompt({
          executable: profile.cliCommand || 'agy',
          workspaceRoot: this.workspaceRoot,
          model: profile.model,
          prompt: `${systemPrompt}\n\n${userPrompt}`,
          mode: 'ask',
          autoApproveEdits: false,
          autoApproveCommands: false,
          signal: controller.signal,
          onDelta: () => {},
          onToolUpdate: () => {},
          requestApproval: async () => ({ decision: 'reject' }),
        });
        rawOutput = acpRes.content;
      } else {
        const res = await this.runProviderStream({
          profile,
          apiKey: resolvedKey.key,
          systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
          workspaceRoot: this.workspaceRoot,
          signal: controller.signal,
          onDelta: () => {},
        });
        rawOutput = res.content;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }

    const replacement = stripOuterCodeFences(rawOutput);
    const diff = buildUnifiedDiff(req.selectedText || '', replacement, req.filePath);

    return {
      replacement,
      diff,
      modelName: `${profile.name} (${profile.model})`,
      latencyMs: Date.now() - start,
    };
  }

  public estimateChatUsage(session: AiChatSession): AiUsageInfo {
    const chars = session.messages.reduce(
      (sum, m) =>
        sum +
        (m.content?.length || 0) +
        (m.toolCalls || []).reduce((tSum, t) => tSum + (t.output?.length || 0) + (t.diff?.length || 0), 0),
      0,
    );
    return {
      usedTokens: Math.ceil(chars / 4),
      estimated: true,
    };
  }

  public async compactChat(
    scope: AiChatStorageScope | undefined,
    chatId: string,
    profileId?: string,
  ): Promise<{ chat: AiChatSession; beforeCount: number; afterCount: number; usedModel: boolean }> {
    const resolvedScope = scope || this.getDefaultScope();
    const session = this.chatStore.get(resolvedScope, chatId);
    if (!session) {
      throw new Error('Chat not found');
    }
    const beforeCount = session.messages.length;
    if (beforeCount <= 2) {
      return { chat: session, beforeCount, afterCount: beforeCount, usedModel: false };
    }

    const keepTail = 2;
    const toSummarize = session.messages.slice(0, -keepTail);
    const tail = session.messages.slice(-keepTail);

    const transcript = toSummarize
      .map((m) => {
        const toolSummary =
          m.toolCalls && m.toolCalls.length > 0
            ? `\n[Tools: ${m.toolCalls.map((t) => `${t.name}(${t.filePath || t.status})`).join(', ')}]`
            : '';
        return `${m.role.toUpperCase()}: ${m.content.slice(0, 2000)}${toolSummary}`;
      })
      .join('\n\n')
      .slice(0, 24_000);

    let summaryText = '';
    let usedModel = false;

    // Try summarizing with an HTTP model if configured & ready, else deterministic compact summary
    const profiles = this.getEffectiveProfiles();
    const chosen =
      profiles.find((p) => p.id === (profileId || session.profileId || this.config.ai?.activeProfileId)) ||
      profiles[0];

    if (chosen && chosen.provider !== 'cli-agent') {
      const resolvedKey = resolveProfileApiKey(chosen);
      const isLocal = chosen.provider === 'openai-compatible' && isLocalBaseUrl(chosen.baseUrl);
      if (resolvedKey.key || isLocal) {
        const controller = new AbortController();
        const reqTimeoutSec = this.config.ai?.requestTimeoutSeconds ?? 0;
        const timer = reqTimeoutSec > 0 ? setTimeout(() => controller.abort(), reqTimeoutSec * 1000) : null;
        try {
          const res = await this.runProviderStream({
            profile: chosen,
            apiKey: resolvedKey.key,
            systemPrompt:
              'Summarize the following developer chat conversation into concise bullet points preserving key decisions, edited files, constraints, and open tasks. Output plain Markdown only.',
            messages: [{ role: 'user', content: transcript }],
            workspaceRoot: this.workspaceRoot,
            signal: controller.signal,
            onDelta: () => {},
          });
          if (res.content.trim()) {
            summaryText = res.content.trim();
            usedModel = true;
          }
        } catch {
          // fall back to deterministic compaction
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    }

    if (!summaryText) {
      const bullets = toSummarize
        .slice(-10)
        .map((m) => `- **${m.role === 'user' ? 'User' : 'Assistant'}:** ${m.content.replace(/\s+/g, ' ').trim().slice(0, 220)}`)
        .join('\n');
      summaryText = `Compacted ${toSummarize.length} earlier messages:\n\n${bullets}`;
    }

    const summaryMsg: AiChatMessage = {
      id: `compact-${Date.now().toString(36)}`,
      role: 'assistant',
      content: `> [!NOTE]\n> **Compacted Conversation Summary** (${toSummarize.length} messages condensed)\n\n${summaryText}`,
      createdAt: Date.now(),
      modelName: usedModel && chosen ? `Compacted via ${chosen.name}` : 'Compacted Summary',
    };

    session.messages = [summaryMsg, ...tail];
    // Reset CLI/ACP session so the next turn starts cleanly with the compacted context
    session.cliSessionId = undefined;
    const saved = this.chatStore.save(session);
    this.broadcast?.({ type: 'ai:chatUpdated', chat: this.chatStore.toSummary(saved) });
    return {
      chat: saved,
      beforeCount,
      afterCount: saved.messages.length,
      usedModel,
    };
  }

  public isEnabled(): boolean {
    return this.config.ai?.enabled !== false;
  }

  public getDefaultScope(): AiChatStorageScope {
    return this.config.ai?.chatStorageScope === 'global' ? 'global' : 'workspace';
  }

  public getStoragePaths(): AiStoragePaths {
    return this.chatStore.getStoragePaths();
  }

  public getEffectiveProfiles(): AiProfileStatus[] {
    const userProfiles = this.config.ai?.profiles || [];
    const merged: AiModelProfile[] =
      userProfiles.length > 0 ? userProfiles : BUILTIN_AI_PROFILES;

    return merged.map((p) => {
      if (p.provider === 'cli-agent') {
        const found = Boolean(p.cliCommand && resolveExecutableOnPath(p.cliCommand));
        return {
          ...p,
          hasApiKey: found,
          apiKeySource: found ? 'cli' : 'none',
        };
      }
      const resolved = resolveProfileApiKey(p);
      const localNoKeyNeeded =
        p.provider === 'openai-compatible' && isLocalBaseUrl(p.baseUrl);
      return {
        ...p,
        hasApiKey: Boolean(resolved.key) || localNoKeyNeeded,
        apiKeySource: resolved.source,
      };
    });
  }

  public saveSecret(profileId: string, apiKey: string): AiProfileStatus[] {
    setProfileApiKey(profileId, apiKey);
    return this.getEffectiveProfiles();
  }

  public listChatSecrets(): string[] {
    return listChatSecretNames();
  }

  public saveChatSecret(name: string, value: string): { name: string; secrets: string[] } {
    const savedName = setChatSecret(name, value);
    // Restart ACP server on next turn so updated env vars are picked up cleanly
    this.acpClient.dispose();
    return { name: savedName, secrets: listChatSecretNames() };
  }

  public removeChatSecret(name: string): string[] {
    deleteChatSecret(name);
    this.acpClient.dispose();
    return listChatSecretNames();
  }

  public listChats(scope?: AiChatStorageScope): AiChatSummary[] {
    return this.chatStore.list(scope || this.getDefaultScope());
  }

  public getChat(scope: AiChatStorageScope | undefined, chatId: string): AiChatSession | null {
    return this.chatStore.get(scope || this.getDefaultScope(), chatId);
  }

  public createChat(
    scope?: AiChatStorageScope,
    title?: string,
    profileId?: string,
  ): AiChatSession {
    const resolvedScope = scope || this.getDefaultScope();
    const chosenProfile = profileId || this.config.ai?.activeProfileId || this.getEffectiveProfiles()[0]?.id;
    return this.chatStore.create(resolvedScope, title || 'New Chat', chosenProfile);
  }

  public renameChat(
    scope: AiChatStorageScope | undefined,
    chatId: string,
    title: string,
  ): AiChatSession | null {
    return this.chatStore.rename(scope || this.getDefaultScope(), chatId, title);
  }

  public deleteChat(scope: AiChatStorageScope | undefined, chatId: string): boolean {
    this.abortByChatId(chatId);
    return this.chatStore.delete(scope || this.getDefaultScope(), chatId);
  }

  private async runProviderStream(req: ProviderStreamRequest) {
    if (req.profile.provider === 'cli-agent') {
      return streamCliAgent(req);
    }
    if (req.profile.provider === 'anthropic') {
      return streamAnthropic(req);
    }
    if (req.profile.provider === 'gemini') {
      return streamGemini(req);
    }
    return streamOpenAiCompatible(req);
  }

  public async testProfile(
    profile: AiModelProfile,
    apiKeyOverride?: string,
  ): Promise<{ ok: boolean; reply?: string; error?: string; latencyMs: number }> {
    const start = Date.now();
    const isCli = profile.provider === 'cli-agent';
    const resolved = isCli ? { key: '', source: 'none' as const } : resolveProfileApiKey(profile);
    const apiKey = (apiKeyOverride !== undefined ? apiKeyOverride : resolved.key).trim();
    const isLocal = profile.provider === 'openai-compatible' && isLocalBaseUrl(profile.baseUrl);

    if (!isCli && !apiKey && !isLocal) {
      return {
        ok: false,
        error: `No API key configured for "${profile.name}". Enter an API key or set env var ${profile.apiKeyEnv || '(none)'}.`,
        latencyMs: Date.now() - start,
      };
    }

    const controller = new AbortController();
    const reqTimeoutSec = this.config.ai?.requestTimeoutSeconds ?? 0;
    const timeout = reqTimeoutSec > 0 ? setTimeout(() => controller.abort(), reqTimeoutSec * 1000) : null;
    try {
      const testProfile: AiModelProfile = {
        ...profile,
        maxTokens: Math.min(profile.maxTokens || 128, 128),
      };
      const result = await this.runProviderStream({
        profile: testProfile,
        apiKey,
        systemPrompt: 'Reply with only the word OK.',
        messages: [{ role: 'user', content: 'Reply with only the word OK.' }],
        workspaceRoot: this.workspaceRoot,
        signal: controller.signal,
        onDelta: () => {},
      });
      return {
        ok: true,
        reply: (result.content || 'OK').trim().slice(0, 120),
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        latencyMs: Date.now() - start,
      };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  public abortRequest(requestId?: string, chatId?: string) {
    if (requestId && this.activeControllers.has(requestId)) {
      const entry = this.activeControllers.get(requestId)!;
      entry.controller.abort();
      this.activeControllers.delete(requestId);
      return;
    }
    if (chatId) {
      this.abortByChatId(chatId);
    }
  }

  private abortByChatId(chatId: string) {
    for (const [reqId, entry] of this.activeControllers.entries()) {
      if (entry.chatId === chatId) {
        entry.controller.abort();
        this.activeControllers.delete(reqId);
      }
    }
  }

  public closeAll() {
    for (const entry of this.activeControllers.values()) {
      entry.controller.abort();
    }
    this.activeControllers.clear();
    for (const resolve of this.pendingApprovals.values()) {
      resolve({ decision: 'reject' });
    }
    this.pendingApprovals.clear();
    this.mcpManager.closeAll();
    this.acpClient.dispose();
  }

  private waitForApproval(
    approvalId: string,
    signal: AbortSignal,
  ): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve({ decision: 'reject' });
        return;
      }
      const onAbort = () => {
        if (this.pendingApprovals.delete(approvalId)) {
          resolve({ decision: 'reject' });
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pendingApprovals.set(approvalId, (decision) => {
        signal.removeEventListener('abort', onAbort);
        resolve(decision);
      });
    });
  }

  public async handleWsMessage(
    msg: AiWsClientMessage,
    send: (payload: AiWsServerMessage) => void,
  ): Promise<void> {
    if (!this.isEnabled()) {
      send({ type: 'ai:error', message: 'AI Chat module is disabled in Settings.' });
      return;
    }

    if (msg.type === 'ai:abort') {
      this.abortRequest(msg.requestId, msg.chatId);
      return;
    }

    if (msg.type === 'ai:approveTool') {
      const resolver = this.pendingApprovals.get(msg.approvalId);
      if (resolver) {
        this.pendingApprovals.delete(msg.approvalId);
        resolver({ decision: msg.decision, optionId: msg.optionId });
      }
      return;
    }

    if (msg.type === 'ai:send') {
      await this.handleSend(msg, send);
    }
  }

  private async handleSend(
    msg: Extract<AiWsClientMessage, { type: 'ai:send' }>,
    send: (payload: AiWsServerMessage) => void,
  ): Promise<void> {
    const scope = msg.scope || this.getDefaultScope();
    const profiles = this.getEffectiveProfiles();
    const profile =
      profiles.find((p) => p.id === msg.profileId) ||
      profiles.find((p) => p.id === this.config.ai?.activeProfileId) ||
      profiles[0];

    if (!profile) {
      send({
        type: 'ai:error',
        requestId: msg.requestId,
        chatId: msg.chatId,
        message: 'No AI model profile configured. Open Settings -> AI to add one.',
      });
      return;
    }

    const isCli = profile.provider === 'cli-agent';
    const resolvedKey = isCli ? { key: '', source: 'none' as const } : resolveProfileApiKey(profile);
    const isLocal = profile.provider === 'openai-compatible' && isLocalBaseUrl(profile.baseUrl);
    if (!isCli && !resolvedKey.key && !isLocal) {
      send({
        type: 'ai:error',
        requestId: msg.requestId,
        chatId: msg.chatId,
        message: `Missing API key for "${profile.name}". Configure it in Settings -> AI (stored safely in ~/.eddy/secrets.json) or set ${profile.apiKeyEnv || 'the provider env variable'}.`,
      });
      return;
    }

    // Load or initialize chat session
    let session = this.chatStore.get(scope, msg.chatId);
    if (!session) {
      session = this.chatStore.create(scope, deriveChatTitle(msg.prompt), profile.id);
    }

    const userMsg: AiChatMessage = {
      id: `msg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      role: 'user',
      content: msg.prompt,
      createdAt: Date.now(),
      attachments: (msg.attachments || []).map((a) => ({
        kind: a.kind,
        path: a.path,
        languageId: a.languageId,
        startLine: a.startLine,
        endLine: a.endLine,
      })),
      images:
        msg.images && msg.images.length > 0
          ? msg.images.map((img) => ({ name: img.name, mimeType: img.mimeType }))
          : undefined,
    };

    if (session.messages.length === 0 && (!session.title || session.title === 'New Chat')) {
      session.title = deriveChatTitle(msg.prompt);
    }
    session.profileId = profile.id;
    session.messages.push(userMsg);
    session = this.chatStore.save(session);

    const summaryAfterUser = this.chatStore.toSummary(session);
    send({ type: 'ai:chatUpdated', chat: summaryAfterUser });
    this.broadcast?.({ type: 'ai:chatUpdated', chat: summaryAfterUser });

    // Build provider conversation history (injecting attachment contents & images on the current turn)
    const maxHistory = this.config.ai?.maxHistoryMessages ?? 0;
    const maxAttachmentChars = this.config.ai?.maxAttachmentChars ?? 0;
    const recentHistory = maxHistory > 0 ? session.messages.slice(-maxHistory) : session.messages;
    const providerMessages: ProviderConversationMessage[] = recentHistory.map((m, idx) => {
      const isLast = idx === recentHistory.length - 1;
      return {
        role: m.role,
        content: isLast ? formatPromptWithAttachments(m.content, msg.attachments, maxAttachmentChars) : m.content,
        images: isLast && msg.images && msg.images.length > 0 ? msg.images : undefined,
      };
    });

    const mode: AiChatMode =
      msg.mode === 'ask' || msg.mode === 'agent'
        ? msg.mode
        : this.config.ai?.defaultMode === 'ask'
          ? 'ask'
          : 'agent';

    const assistantMsgId = `msg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const controller = new AbortController();
    this.activeControllers.set(msg.requestId, { controller, chatId: session.id });

    send({
      type: 'ai:streamStart',
      requestId: msg.requestId,
      chatId: session.id,
      messageId: assistantMsgId,
      profileId: profile.id,
      modelName: `${profile.name} (${profile.model})`,
      mode,
    });

    let accumulated = '';
    let accumulatedThoughts = '';
    let recordedToolCalls: AiToolCallRecord[] = [];
    let reportedRealUsage = false;
    const rules = loadAiRules(
      this.workspaceRoot,
      this.config.ai?.loadRulesFiles !== false,
      this.config.ai?.maxRuleFileChars ?? 0,
    );
    const secretsHint = buildChatSecretsPromptHint();
    const eddyFirstHint =
      Boolean(this.config.ai?.preferEddyToolsOverMcp)
        ? '\nToken-efficiency directive: Prefer Eddy native tools (read_file with startLine/endLine, search_workspace, eddy_docs) and local Eddy CLI commands (eddy fs, eddy git, eddy doc, eddy doctor, eddy http --json) over external MCP tools whenever equivalent functionality exists.'
        : '';
    const baseSystemPrompt =
      resolveSystemPromptText(this.config, this.workspaceRoot) +
      eddyFirstHint +
      rules.combinedPrompt +
      secretsHint;
    const workspaceHint = `\nWorkspace root: ${this.workspaceRoot}`;

    const emitThoughtDelta = (delta: string) => {
      if (!delta) return;
      accumulatedThoughts += delta;
      send({
        type: 'ai:thoughtDelta',
        requestId: msg.requestId,
        chatId: session!.id,
        messageId: assistantMsgId,
        delta,
      });
    };

    const emitToolUpdate = (tool: AiToolCallRecord) => {
      const safeTool: AiToolCallRecord = {
        ...tool,
        output: tool.output ? redactChatSecrets(tool.output) : tool.output,
        error: tool.error ? redactChatSecrets(tool.error) : tool.error,
        diff: tool.diff ? redactChatSecrets(tool.diff) : tool.diff,
      };
      const idx = recordedToolCalls.findIndex((t) => t.id === safeTool.id);
      if (idx >= 0) recordedToolCalls[idx] = { ...safeTool };
      else recordedToolCalls.push({ ...safeTool });

      send({
        type: 'ai:toolUpdate',
        requestId: msg.requestId,
        chatId: session!.id,
        messageId: assistantMsgId,
        tool: safeTool,
      });
    };

    try {
      const reusableCliSessionId =
        isCli && session.cliSessionId && session.cliSessionProfileId === profile.id
          ? session.cliSessionId
          : undefined;

      const isAntigravityCli = isCli && inferCliPreset(profile) === 'antigravity';
      let finalText = '';

      if (isAntigravityCli) {
        const isSlashCmd = msg.prompt.trimStart().startsWith('/');
        let latestPromptWithAttachments = isSlashCmd
          ? msg.prompt.trim()
          : formatPromptWithAttachments(msg.prompt, msg.attachments, maxAttachmentChars);
        // On a fresh ACP session, prepend active rules & any compacted summary context cleanly (except on slash commands which must start with '/')
        if (!reusableCliSessionId && !isSlashCmd) {
          const prefixParts: string[] = [];
          if (rules.combinedPrompt) prefixParts.push(rules.combinedPrompt.trim());
          if (secretsHint) prefixParts.push(secretsHint.trim());
          if (session.messages.length > 1) {
            const maxPriorChars = this.config.ai?.maxPriorContextChars ?? 0;
            const priorSummary = session.messages
              .slice(0, -1)
              .map((m) => {
                const body = maxPriorChars > 0 ? m.content.slice(0, maxPriorChars) : m.content;
                return `${m.role === 'user' ? 'User' : 'Assistant'}: ${body}`;
              })
              .join('\n\n');
            prefixParts.push(`Prior conversation context:\n${priorSummary}`);
          }
          if (prefixParts.length > 0) {
            latestPromptWithAttachments = `${prefixParts.join('\n\n')}\n\n${latestPromptWithAttachments}`;
          }
        }

        const acpRes = await this.acpClient.runPrompt({
          executable: profile.cliCommand || 'agy',
          workspaceRoot: this.workspaceRoot,
          model: profile.model,
          prompt: latestPromptWithAttachments,
          images: msg.images,
          mode,
          existingSessionId: reusableCliSessionId,
          autoApproveEdits: Boolean(this.config.ai?.autoApproveEdits),
          autoApproveCommands: Boolean(this.config.ai?.autoApproveCommands),
          mcpServers: this.mcpManager.getAcpMcpSpecs(),
          signal: controller.signal,
          onDelta: (delta) => {
            accumulated += delta;
            send({
              type: 'ai:streamDelta',
              requestId: msg.requestId,
              chatId: session!.id,
              messageId: assistantMsgId,
              delta,
            });
          },
          onThoughtDelta: emitThoughtDelta,
          onToolUpdate: emitToolUpdate,
          onUsage: (usage) => {
            reportedRealUsage = true;
            send({ type: 'ai:usage', chatId: session!.id, usage });
          },
          onCommands: (commands) => {
            send({ type: 'ai:commands', commands });
          },
          requestApproval: (approvalId, _tool, sig) => this.waitForApproval(approvalId, sig),
        });
        session.cliSessionId = acpRes.sessionId;
        session.cliSessionProfileId = profile.id;
        finalText = acpRes.content || accumulated;
        if (acpRes.toolCalls.length > 0) recordedToolCalls = acpRes.toolCalls;
      } else if (!isCli && mode === 'agent') {
        const autoApproveMcp = Boolean(this.config.ai?.autoApproveMcpTools);
        const mcpTools = await this.mcpManager.collectActiveTools(autoApproveMcp);
        const agentRes = await runHttpAgentLoop({
          profile,
          apiKey: resolvedKey.key,
          systemPrompt: `${baseSystemPrompt}${workspaceHint}`,
          initialMessages: providerMessages,
          workspaceRoot: this.workspaceRoot,
          maxIterations: this.config.ai?.maxAgentIterations ?? 0,
          maxToolOutputChars: this.config.ai?.maxToolOutputChars ?? 0,
          toolRegistry: this.toolRegistry,
          mcpManager: this.mcpManager,
          mcpTools,
          autoApproveMcpTools: autoApproveMcp,
          signal: controller.signal,
          onDelta: (delta) => {
            accumulated += delta;
            send({
              type: 'ai:streamDelta',
              requestId: msg.requestId,
              chatId: session!.id,
              messageId: assistantMsgId,
              delta,
            });
          },
          onThoughtDelta: emitThoughtDelta,
          onToolUpdate: emitToolUpdate,
          requestApproval: (approvalId, _tool, sig) => this.waitForApproval(approvalId, sig),
        });
        finalText = agentRes.content || accumulated;
        if (agentRes.toolCalls.length > 0) recordedToolCalls = agentRes.toolCalls;
      } else {
        const result = await this.runProviderStream({
          profile,
          apiKey: resolvedKey.key,
          systemPrompt: `${baseSystemPrompt}${workspaceHint}`,
          messages: providerMessages,
          workspaceRoot: this.workspaceRoot,
          cliSessionId: reusableCliSessionId,
          mode,
          autoApproveEdits: Boolean(this.config.ai?.autoApproveEdits),
          autoApproveCommands: Boolean(this.config.ai?.autoApproveCommands),
          privacy: this.config.privacy,
          signal: controller.signal,
          onDelta: (delta) => {
            accumulated += delta;
            send({
              type: 'ai:streamDelta',
              requestId: msg.requestId,
              chatId: session!.id,
              messageId: assistantMsgId,
              delta,
            });
          },
          onThoughtDelta: emitThoughtDelta,
          onToolUpdate: emitToolUpdate,
          requestApproval: (approvalId, _tool, sig) => this.waitForApproval(approvalId, sig),
        });
        if (result.cliSessionId) {
          session.cliSessionId = result.cliSessionId;
          session.cliSessionProfileId = profile.id;
        }
        if (result.recordedToolCalls && result.recordedToolCalls.length > 0 && recordedToolCalls.length === 0) {
          recordedToolCalls = result.recordedToolCalls;
        }
        finalText = result.content || accumulated;
      }

      finalText = redactChatSecrets(finalText);
      const safeThoughts = accumulatedThoughts.trim()
        ? redactChatSecrets(accumulatedThoughts.trim())
        : undefined;
      const persistedTools = recordedToolCalls.map(({ approvalId: _a, approvalOptions: _o, ...rest }) => ({
        ...rest,
        output: rest.output ? redactChatSecrets(rest.output) : rest.output,
        error: rest.error ? redactChatSecrets(rest.error) : rest.error,
        diff: rest.diff ? redactChatSecrets(rest.diff) : rest.diff,
      }));
      const assistantMsg: AiChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: finalText,
        thoughts: safeThoughts,
        createdAt: Date.now(),
        profileId: profile.id,
        modelName: `${profile.name} (${profile.model})`,
        mode,
        toolCalls: persistedTools.length > 0 ? persistedTools : undefined,
      };
      session.messages.push(assistantMsg);
      session = this.chatStore.save(session);

      if (!reportedRealUsage) {
        send({
          type: 'ai:usage',
          chatId: session.id,
          usage: this.estimateChatUsage(session),
        });
      }

      send({
        type: 'ai:streamEnd',
        requestId: msg.requestId,
        chatId: session.id,
        messageId: assistantMsgId,
        content: finalText,
        aborted: controller.signal.aborted,
      });

      const summaryAfterAssistant = this.chatStore.toSummary(session);
      send({ type: 'ai:chatUpdated', chat: summaryAfterAssistant });
      this.broadcast?.({ type: 'ai:chatUpdated', chat: summaryAfterAssistant });
    } catch (err) {
      const isAborted =
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError');

      if (isAborted) {
        const safeAccumulated = redactChatSecrets(accumulated);
        if (safeAccumulated.trim() || recordedToolCalls.length > 0) {
          const persistedTools = recordedToolCalls.map(({ approvalId: _a, approvalOptions: _o, ...rest }) => ({
            ...rest,
            output: rest.output ? redactChatSecrets(rest.output) : rest.output,
            error: rest.error ? redactChatSecrets(rest.error) : rest.error,
            diff: rest.diff ? redactChatSecrets(rest.diff) : rest.diff,
          }));
          session.messages.push({
            id: assistantMsgId,
            role: 'assistant',
            content: safeAccumulated,
            createdAt: Date.now(),
            profileId: profile.id,
            modelName: `${profile.name} (${profile.model})`,
            mode,
            toolCalls: persistedTools.length > 0 ? persistedTools : undefined,
          });
          session = this.chatStore.save(session);
        }
        send({
          type: 'ai:streamEnd',
          requestId: msg.requestId,
          chatId: session.id,
          messageId: assistantMsgId,
          content: safeAccumulated,
          aborted: true,
        });
      } else {
        const message = redactChatSecrets(err instanceof Error ? err.message : String(err));
        send({
          type: 'ai:error',
          requestId: msg.requestId,
          chatId: session.id,
          messageId: assistantMsgId,
          message,
        });
      }
    } finally {
      this.activeControllers.delete(msg.requestId);
    }
  }
}
