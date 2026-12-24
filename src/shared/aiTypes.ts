export type AiProviderKind = 'openai-compatible' | 'anthropic' | 'gemini' | 'cli-agent';

export type AiCliPreset = 'antigravity' | 'claude' | 'gemini-cli' | 'codex' | 'custom';

export type AiChatStorageScope = 'workspace' | 'global';

export type AiChatMode = 'ask' | 'agent';

export type AiToolKind = 'read' | 'edit' | 'execute' | 'other';

export type AiToolStatus =
  | 'pending_approval'
  | 'running'
  | 'completed'
  | 'failed'
  | 'rejected';

export interface AiToolApprovalOption {
  id: string;
  label: string;
  kind: 'allow' | 'allow_always' | 'reject';
}

export interface AiToolCallRecord {
  id: string;
  name: string;
  title: string;
  kind: AiToolKind;
  status: AiToolStatus;
  args?: Record<string, unknown>;
  /** Relative or absolute file path affected by this tool, clickable in Eddy */
  filePath?: string;
  /** Unified diff preview for write_file / edit_file */
  diff?: string;
  /** Output or summary returned by the tool */
  output?: string;
  error?: string;
  /** Non-empty when an edit/write snapshot can be reverted with 1-click Undo */
  undoId?: string;
  undone?: boolean;
  /** Approval prompt metadata when status === 'pending_approval' */
  approvalId?: string;
  approvalOptions?: AiToolApprovalOption[];
}

export interface AiModelProfile {
  id: string;
  name: string;
  provider: AiProviderKind;
  model: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  /** For provider === 'cli-agent': which CLI protocol to speak */
  cliPreset?: AiCliPreset;
  /** For provider === 'cli-agent': executable name or full path (e.g. 'agy', 'claude', 'C:\\...\\agy.exe') */
  cliCommand?: string;
  /** Optional extra CLI arguments */
  cliArgs?: string[];
  temperature?: number;
  maxTokens?: number;
  extraHeaders?: Record<string, string>;
  builtIn?: boolean;
}

export interface AiProfileStatus extends AiModelProfile {
  hasApiKey: boolean;
  apiKeySource: 'secret' | 'env' | 'cli' | 'none';
}

export interface AiDiscoveredSource {
  id: string;
  name: string;
  kind: 'cli' | 'local-server' | 'env';
  detected: boolean;
  executablePath?: string;
  authenticated?: boolean;
  loginCommand?: string;
  detail?: string;
  profiles: AiModelProfile[];
}

export interface AiAutoDiscoveryResult {
  sources: AiDiscoveredSource[];
}

export interface AiMcpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  enabled: boolean;
  /** When true, schemas are NOT injected on every turn to save tokens; only used when explicitly requested */
  onDemand?: boolean;
}

export interface AiMcpServerStatus extends AiMcpServerConfig {
  status: 'idle' | 'connected' | 'error';
  toolCount: number;
  error?: string;
}

export interface AiRuleFileInfo {
  scope: 'workspace' | 'global';
  path: string;
  label: string;
  chars: number;
}

export interface AiUsageInfo {
  usedTokens: number;
  contextLimit?: number;
  estimated?: boolean;
}

export interface AiSlashCommand {
  name: string;
  description: string;
  source: 'eddy' | 'agent';
}

export interface AiInlineEditRequest {
  filePath: string;
  languageId: string;
  instruction: string;
  selectedText: string;
  prefixContext: string;
  suffixContext: string;
  startLine: number;
  endLine: number;
  profileId?: string;
}

export interface AiInlineEditResponse {
  replacement: string;
  diff: string;
  modelName: string;
  latencyMs: number;
}

export interface AiConfig {
  /** Master kill-switch to hide/disable the AI module completely */
  enabled: boolean;
  /** Default profile ID selected in the chat panel */
  activeProfileId: string;
  /** Default interaction mode: 'ask' (chat) or 'agent' (autonomous tool calling) */
  defaultMode: AiChatMode;
  /** Where chat histories are persisted: 'workspace' (.eddy/chats) or 'global' (~/.eddy/chats) */
  chatStorageScope: AiChatStorageScope;
  /** Automatically include active editor file as context when sending messages */
  includeActiveFileByDefault: boolean;
  /** Automatically load workspace/global rules files (AGENTS.md, .eddy/rules.md, ~/.eddy/rules.md) */
  loadRulesFiles: boolean;
  /** Maximum tool-calling iterations per Agent turn (0 = unlimited, default: 0) */
  maxAgentIterations: number;
  /** Maximum conversation messages sent as history (0 = unlimited, default: 0) */
  maxHistoryMessages?: number;
  /** Maximum characters per attached file/selection (0 = unlimited, default: 0) */
  maxAttachmentChars?: number;
  /** Maximum characters kept per tool output record (0 = unlimited, default: 0) */
  maxToolOutputChars?: number;
  /** Maximum characters per loaded rules file (0 = unlimited, default: 0) */
  maxRuleFileChars?: number;
  /** Maximum characters per prior message when bootstrapping a new ACP session (0 = unlimited, default: 0) */
  maxPriorContextChars?: number;
  /** Timeout in seconds for agent run_command tool (0 = unlimited, default: 0) */
  commandTimeoutSeconds?: number;
  /** Timeout in seconds for MCP server requests (0 = unlimited, default: 0) */
  mcpTimeoutSeconds?: number;
  /** Timeout in seconds for auxiliary AI requests like inline edit/compact (0 = unlimited, default: 0) */
  requestTimeoutSeconds?: number;
  /** Automatically approve file write/edit tools without prompting */
  autoApproveEdits: boolean;
  /** Automatically approve shell command execution without prompting */
  autoApproveCommands: boolean;
  /** Automatically approve MCP tool calls without prompting */
  autoApproveMcpTools: boolean;
  /** Show desktop/OS notifications when AI needs approval or finishes processing while Eddy is unfocused (default: true) */
  notifyWhenUnfocused?: boolean;
  /** Prefer Eddy native tools & local CLI over external MCP tools to save tokens (default: false) */
  preferEddyToolsOverMcp?: boolean;
  /** Configured stdio MCP servers exposed to Agent Mode and ACP sessions */
  mcpServers: AiMcpServerConfig[];
  /** Custom system prompt prepended to conversations (legacy inline fallback; prefer systemPromptFile) */
  systemPrompt: string;
  /** Path to the Markdown file storing the AI system prompt (e.g. ~/.eddy/ai-system-prompt.md) */
  systemPromptFile?: string;
  /** Editable model/provider profiles */
  profiles: AiModelProfile[];
}

export interface AiContextAttachment {
  kind: 'file' | 'selection';
  path: string;
  languageId?: string;
  startLine?: number;
  endLine?: number;
  content: string;
}

export interface AiAttachmentMeta {
  kind: 'file' | 'selection';
  path: string;
  languageId?: string;
  startLine?: number;
  endLine?: number;
}

export interface AiImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  /** Raw base64 payload (without data:...;base64, prefix) */
  data: string;
}

export interface AiImageMeta {
  name: string;
  mimeType: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thoughts?: string;
  createdAt: number;
  profileId?: string;
  modelName?: string;
  mode?: AiChatMode;
  attachments?: AiAttachmentMeta[];
  images?: AiImageMeta[];
  toolCalls?: AiToolCallRecord[];
  error?: string;
}

export interface AiChatSummary {
  id: string;
  title: string;
  scope: AiChatStorageScope;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  profileId?: string;
}

export interface AiChatSession extends AiChatSummary {
  workspaceRoot?: string;
  /** Optional CLI conversation/session ID for resuming multi-turn CLI agent chats (e.g. agy --conversation) */
  cliSessionId?: string;
  /** Profile ID associated with cliSessionId */
  cliSessionProfileId?: string;
  messages: AiChatMessage[];
}

export interface AiStoragePaths {
  global: string;
  workspace: string;
}

export type AiWsClientMessage =
  | {
      type: 'ai:send';
      requestId: string;
      chatId: string;
      scope?: AiChatStorageScope;
      profileId?: string;
      mode?: AiChatMode;
      prompt: string;
      attachments?: AiContextAttachment[];
      images?: AiImageAttachment[];
    }
  | {
      type: 'ai:abort';
      requestId?: string;
      chatId?: string;
    }
  | {
      type: 'ai:approveTool';
      approvalId: string;
      decision: 'allow' | 'allow_always' | 'reject';
      optionId?: string;
    };

export type AiWsServerMessage =
  | {
      type: 'ai:streamStart';
      requestId: string;
      chatId: string;
      messageId: string;
      profileId: string;
      modelName: string;
      mode?: AiChatMode;
    }
  | {
      type: 'ai:streamDelta';
      requestId: string;
      chatId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: 'ai:thoughtDelta';
      requestId: string;
      chatId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: 'ai:toolUpdate';
      requestId: string;
      chatId: string;
      messageId: string;
      tool: AiToolCallRecord;
    }
  | {
      type: 'ai:usage';
      chatId: string;
      usage: AiUsageInfo;
    }
  | {
      type: 'ai:commands';
      commands: AiSlashCommand[];
    }
  | {
      type: 'ai:streamEnd';
      requestId: string;
      chatId: string;
      messageId: string;
      content: string;
      aborted?: boolean;
    }
  | {
      type: 'ai:error';
      requestId?: string;
      chatId?: string;
      messageId?: string;
      message: string;
    }
  | {
      type: 'ai:chatUpdated';
      chat: AiChatSummary;
    };
