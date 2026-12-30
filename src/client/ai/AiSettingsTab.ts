import type {
  AiChatMode,
  AiChatStorageScope,
  AiCliPreset,
  AiDiscoveredSource,
  AiMcpServerConfig,
  AiModelProfile,
  AiProfileStatus,
  AiProviderKind,
  EddyConfig,
} from '../../shared/types.js';
import { aiClient } from './aiClient.js';
import { aiNotifier, getBrowserNotificationPermission } from './aiNotifications.js';
import { aiStore } from './aiStore.js';
import { groupProfilesByEffort } from './modelGroups.js';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getDefaultBaseUrl(provider: AiProviderKind): string {
  if (provider === 'gemini') return 'https://generativelanguage.googleapis.com';
  if (provider === 'anthropic') return 'https://api.anthropic.com';
  if (provider === 'cli-agent') return 'agy';
  return 'https://api.openai.com/v1';
}

function getDefaultEnvVar(provider: AiProviderKind): string {
  if (provider === 'gemini') return 'GEMINI_API_KEY';
  if (provider === 'anthropic') return 'ANTHROPIC_API_KEY';
  return 'OPENAI_API_KEY';
}

export interface AiSettingsCallbacks {
  onDraftMutated: () => void;
  onNotify: (msg: string) => void;
  onOpenFile?: (relPath: string) => void;
  onRunInTerminal?: (command: string, title?: string) => void;
}

/**
 * Isolated renderer for the "AI Chat" tab inside Eddy's Settings Modal.
 * Supports multi-provider HTTP APIs (Gemini, Anthropic, OpenAI/Local) and CLI Agents (Antigravity `agy`, Claude Code, Gemini CLI, Codex, Custom),
 * plus privacy-respecting on-demand Auto-Import and Manual Import (non-conventional CLI paths & JSON configs).
 */
export function renderAiSettingsTab(
  container: HTMLElement,
  draft: EddyConfig,
  callbacks: AiSettingsCallbacks,
) {
  const { onDraftMutated, onNotify, onOpenFile, onRunInTerminal } = callbacks;
  const st = aiStore.get();

  if (!draft.ai) {
    draft.ai = {
      enabled: true,
      activeProfileId: st.activeProfileId || 'gemini-default',
      defaultMode: st.mode || 'agent',
      chatStorageScope: st.scope || 'workspace',
      includeActiveFileByDefault: true,
      loadRulesFiles: true,
      maxAgentIterations: 0,
      maxHistoryMessages: 0,
      maxAttachmentChars: 0,
      maxToolOutputChars: 0,
      maxRuleFileChars: 0,
      maxPriorContextChars: 0,
      autoApproveEdits: false,
      autoApproveCommands: false,
      autoApproveMcpTools: false,
      notifyWhenUnfocused: true,
      preferEddyToolsOverMcp: false,
      mcpServers: [],
      systemPrompt: '',
      profiles: [],
    };
  }
  if (!Array.isArray(draft.ai.mcpServers)) {
    draft.ai.mcpServers = [];
  }

  const liveById = new Map<string, AiProfileStatus>(st.profiles.map((p) => [p.id, p]));
  const baseProfiles: AiModelProfile[] =
    draft.ai.profiles && draft.ai.profiles.length > 0
      ? draft.ai.profiles
      : st.profiles.map(({ hasApiKey: _h, apiKeySource: _s, ...rest }) => rest);

  draft.ai.profiles = baseProfiles.map((p) => ({ ...p }));

  const rowsHtml = draft.ai.profiles
    .map((p) => {
      const live = liveById.get(p.id);
      const isCli = p.provider === 'cli-agent';
      const isLocal =
        p.provider === 'openai-compatible' &&
        Boolean(p.baseUrl && /localhost|127\.0\.0\.1|::1/i.test(p.baseUrl));

      const keyBadgeClass = isCli
        ? p.cliCommand
          ? 'ok'
          : 'missing'
        : live?.hasApiKey || isLocal
          ? 'ok'
          : 'missing';

      const keyBadgeLabel = isCli
        ? p.cliCommand
          ? '✓ CLI Auth'
          : 'No CLI'
        : live?.apiKeySource === 'secret'
          ? '✓ Secret'
          : live?.apiKeySource === 'env'
            ? '✓ Env'
            : isLocal
              ? '✓ Local'
              : 'No Key';

      const endpointCell = isCli
        ? `<input type="text" class="ai-tbl-input" data-field="cliCommand" value="${escapeHtml(p.cliCommand || '')}" placeholder="agy or C:\\path\\to\\agy.exe" title="CLI executable name or full path" />`
        : `<input type="text" class="ai-tbl-input" data-field="baseUrl" value="${escapeHtml(p.baseUrl || '')}" placeholder="${escapeHtml(getDefaultBaseUrl(p.provider))}" />`;

      const envOrPresetCell = isCli
        ? `<select class="ai-tbl-input" data-field="cliPreset" style="width:110px" title="CLI protocol preset">
            <option value="antigravity" ${(p.cliPreset || 'antigravity') === 'antigravity' ? 'selected' : ''}>Antigravity</option>
            <option value="claude" ${p.cliPreset === 'claude' ? 'selected' : ''}>Claude CLI</option>
            <option value="gemini-cli" ${p.cliPreset === 'gemini-cli' ? 'selected' : ''}>Gemini CLI</option>
            <option value="codex" ${p.cliPreset === 'codex' ? 'selected' : ''}>Codex CLI</option>
            <option value="custom" ${p.cliPreset === 'custom' ? 'selected' : ''}>Custom CLI</option>
          </select>`
        : `<input type="text" class="ai-tbl-input" data-field="apiKeyEnv" value="${escapeHtml(p.apiKeyEnv || '')}" placeholder="${escapeHtml(getDefaultEnvVar(p.provider))}" style="width:110px" />`;

      const authCell = isCli
        ? `<div class="ai-key-cell">
            <span class="ai-key-pill ${keyBadgeClass}" data-key-pill title="Uses the CLI's own authenticated session (Eddy never touches OAuth tokens)">${keyBadgeLabel}</span>
            ${
              (p.cliPreset || 'antigravity') === 'antigravity'
                ? `<button type="button" class="ai-mini-btn" data-cli-login="${escapeHtml(p.cliCommand || 'agy')}" title="Sign in with Google via agy login">Login</button>`
                : ''
            }
          </div>`
        : `<div class="ai-key-cell">
            <input type="password" class="ai-tbl-input" data-secret-input placeholder="API key..." autocomplete="off" />
            <button type="button" class="ai-mini-btn" data-save-secret title="Encrypt and save key to ~/.eddy/secrets.json (AES-256-GCM, never committed to workspace)">Save</button>
            <span class="ai-key-pill ${keyBadgeClass}" data-key-pill>${keyBadgeLabel}</span>
          </div>`;

      return `
        <tr data-profile-id="${escapeHtml(p.id)}">
          <td>
            <input type="text" class="ai-tbl-input" data-field="name" value="${escapeHtml(p.name)}" placeholder="My Model" />
          </td>
          <td>
            <select class="ai-tbl-input" data-field="provider">
              <option value="cli-agent" ${p.provider === 'cli-agent' ? 'selected' : ''}>CLI Agent (agy / claude)</option>
              <option value="gemini" ${p.provider === 'gemini' ? 'selected' : ''}>Google Gemini API</option>
              <option value="anthropic" ${p.provider === 'anthropic' ? 'selected' : ''}>Anthropic Claude API</option>
              <option value="openai-compatible" ${p.provider === 'openai-compatible' ? 'selected' : ''}>OpenAI / Local API</option>
            </select>
          </td>
          <td>
            <input type="text" class="ai-tbl-input" data-field="model" value="${escapeHtml(p.model)}" placeholder="${isCli ? 'gemini-4-neon-high' : 'gemini-3.5-flash-lite'}" />
          </td>
          <td>${endpointCell}</td>
          <td>${envOrPresetCell}</td>
          <td>${authCell}</td>
          <td>
            <div style="display:flex;gap:4px">
              <button type="button" class="ai-mini-btn" data-test-profile title="Send live test ping">Test</button>
              <button type="button" class="ai-mini-btn danger" data-del-profile title="Remove model">✕</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  const defaultModelOpts = draft.ai.profiles
    .map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" ${draft.ai.activeProfileId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.model)})</option>`,
    )
    .join('');

  const wsPath = st.storagePaths.workspace || '.eddy/chats';
  const globalPath = st.storagePaths.global || '~/.eddy/chats';

  container.innerHTML = `
    <div class="settings-section">
      <h3>AI Chat Module (Isolated Plugin · Shortcut: Ctrl+L)</h3>
      <p class="settings-hint">
        Connect via API keys (encrypted with AES-256-GCM in <code>~/.eddy/secrets.json</code>) or delegate directly to an installed
        <strong>CLI Agent</strong> (such as <strong>Antigravity PRO / <code>agy</code></strong>, Claude Code, Gemini CLI) using its own official authentication.
      </p>

      <div class="form-grid" style="margin-top:10px">
        <label class="checkbox-row full">
          <input type="checkbox" id="cfg-ai-enabled" ${draft.ai.enabled !== false ? 'checked' : ''} />
          <span><strong>Enable AI Chat Module</strong> (master kill-switch)</span>
        </label>

        <div class="form-field">
          <label>Chat History Storage Scope</label>
          <select id="cfg-ai-scope">
            <option value="workspace" ${draft.ai.chatStorageScope !== 'global' ? 'selected' : ''}>Project — save per workspace (.eddy/chats)</option>
            <option value="global" ${draft.ai.chatStorageScope === 'global' ? 'selected' : ''}>Editor — shared across projects (~/.eddy/chats)</option>
          </select>
          <span class="settings-hint" id="cfg-ai-scope-path" style="font-family:var(--font-mono);font-size:11px;margin-top:3px">
            Path: ${escapeHtml(draft.ai.chatStorageScope === 'global' ? globalPath : wsPath)}
          </span>
        </div>

        <div class="form-field">
          <label>Default AI Model</label>
          <select id="cfg-ai-active-profile">${defaultModelOpts}</select>
        </div>

        <div class="form-field">
          <label>Default Chat Mode</label>
          <select id="cfg-ai-default-mode">
            <option value="agent" ${draft.ai.defaultMode !== 'ask' ? 'selected' : ''}>Agent — inspect workspace, edit files & run commands</option>
            <option value="ask" ${draft.ai.defaultMode === 'ask' ? 'selected' : ''}>Ask — chat & read-only answers</option>
          </select>
        </div>

        <div class="form-field">
          <label>Max Agent Iterations (0 = unlimited)</label>
          <input type="number" id="cfg-ai-max-iter" min="0" value="${draft.ai.maxAgentIterations ?? 0}" />
        </div>

        <div class="form-field">
          <label>Max History Messages (0 = unlimited)</label>
          <input type="number" id="cfg-ai-max-history" min="0" value="${draft.ai.maxHistoryMessages ?? 0}" />
        </div>

        <div class="form-field">
          <label>Max Attachment Chars (0 = unlimited)</label>
          <input type="number" id="cfg-ai-max-attachment" min="0" step="1000" value="${draft.ai.maxAttachmentChars ?? 0}" />
        </div>

        <div class="form-field">
          <label>Max Tool Output Chars (0 = unlimited)</label>
          <input type="number" id="cfg-ai-max-tool-output" min="0" step="1000" value="${draft.ai.maxToolOutputChars ?? 0}" />
        </div>

        <div class="form-field">
          <label>Max Rule File Chars (0 = unlimited)</label>
          <input type="number" id="cfg-ai-max-rule-chars" min="0" step="1000" value="${draft.ai.maxRuleFileChars ?? 0}" />
        </div>

        <div class="form-field">
          <label>Max Prior Context Chars (ACP, 0 = unlimited)</label>
          <input type="number" id="cfg-ai-max-prior-chars" min="0" step="500" value="${draft.ai.maxPriorContextChars ?? 0}" />
        </div>

        <label class="checkbox-row full">
          <input type="checkbox" id="cfg-ai-attach-active" ${draft.ai.includeActiveFileByDefault !== false ? 'checked' : ''} />
          <span>Attach active editor file as context by default</span>
        </label>

        <label class="checkbox-row">
          <input type="checkbox" id="cfg-ai-auto-edits" ${Boolean(draft.ai.autoApproveEdits) ? 'checked' : ''} />
          <span>Auto-approve file edits & writes (otherwise prompt before editing)</span>
        </label>

        <label class="checkbox-row">
          <input type="checkbox" id="cfg-ai-auto-cmds" ${Boolean(draft.ai.autoApproveCommands) ? 'checked' : ''} />
          <span>Auto-approve shell commands (otherwise prompt before running)</span>
        </label>

        <label class="checkbox-row">
          <input type="checkbox" id="cfg-ai-load-rules" ${draft.ai.loadRulesFiles !== false ? 'checked' : ''} />
          <span>Load project &amp; global rules (<code>.eddy/rules.md</code>, <code>AGENTS.md</code>, <code>~/.eddy/rules.md</code>)</span>
        </label>

        <label class="checkbox-row">
          <input type="checkbox" id="cfg-ai-auto-mcp" ${Boolean(draft.ai.autoApproveMcpTools) ? 'checked' : ''} />
          <span>Auto-approve MCP server tool calls</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-ai-prefer-eddy" ${Boolean(draft.ai.preferEddyToolsOverMcp) ? 'checked' : ''} />
          <span>Prefer Eddy native tools &amp; CLI over external MCPs (save tokens)</span>
        </label>

        <div class="form-field full" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
          <label class="checkbox-row" style="margin:0">
            <input type="checkbox" id="cfg-ai-notify-unfocused" ${draft.ai.notifyWhenUnfocused !== false ? 'checked' : ''} />
            <span>Notify when Eddy is unfocused (AI approval needed &amp; processing finished)</span>
          </label>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="settings-hint" id="cfg-ai-notif-perm-status"></span>
            <button type="button" class="ai-mini-btn hidden" id="cfg-ai-req-notif-perm">Allow Browser Notifications</button>
          </div>
        </div>

        <div class="form-field full" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px">
          <span class="settings-hint">
            Active rules: ${
              st.rules.length > 0
                ? st.rules.map((r) => `<code>${escapeHtml(r.label)}</code>`).join(', ')
                : '<em>none detected yet</em>'
            }
          </span>
          <div style="display:flex;gap:6px">
            <button type="button" class="ai-mini-btn" id="cfg-ai-open-ws-rules">Open / Create .eddy/rules.md</button>
            <button type="button" class="ai-mini-btn" id="cfg-ai-create-global-rules">Create ~/.eddy/rules.md</button>
          </div>
        </div>

        <div class="form-field full">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            <label style="margin:0">System Prompt (Markdown)</label>
            <button type="button" class="btn" id="cfg-ai-open-system-prompt" style="height:24px;font-size:11.5px;padding:0 10px">${draft.editor?.language === 'pt-BR' ? 'Editar no Editor' : 'Edit in Editor'}</button>
          </div>
          <span class="settings-hint" id="cfg-ai-system-prompt-path" style="font-family:var(--font-mono);font-size:11px;display:block">
            ${escapeHtml(draft.ai.systemPromptFile || '~/.eddy/ai-system-prompt.md')}
          </span>
        </div>
      </div>
    </div>

    <div class="settings-section" style="margin-top:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
        <h3 style="margin:0">Configured AI Models & Providers</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn-secondary" id="cfg-ai-auto-import" title="On-demand scan of standard AI CLIs (Antigravity/agy, Claude, Gemini, Codex), Ollama/LM Studio, and env APIs">⚡ Auto-Import</button>
          <button type="button" class="btn-secondary" id="cfg-ai-manual-import" title="Import from a custom CLI path or JSON config file in any location">Import...</button>
          <button type="button" class="btn-secondary" id="cfg-ai-export-json" title="Export configured models as JSON (without secrets)">Export</button>
          <button type="button" class="btn-secondary" id="cfg-ai-add-profile">+ Add Model</button>
        </div>
      </div>

      <!-- Privacy-respecting On-Demand Auto-Import Panel -->
      <div id="cfg-ai-discovery-box" class="ai-import-box hidden"></div>

      <!-- Manual Import Panel (Custom CLI executable or JSON config) -->
      <div id="cfg-ai-manual-box" class="ai-import-box hidden">
        <div class="ai-import-header">
          <strong>Manual Import (Custom Path or Config File)</strong>
          <button type="button" class="ai-mini-btn" id="cfg-ai-close-manual">✕</button>
        </div>
        <div class="ai-import-subtabs">
          <button type="button" class="ai-mini-btn active" id="cfg-imp-tab-cli">From CLI Executable</button>
          <button type="button" class="ai-mini-btn" id="cfg-imp-tab-json">From Config JSON</button>
        </div>

        <div id="cfg-imp-pane-cli" style="margin-top:8px">
          <p class="settings-hint" style="margin-bottom:6px">
            Select an AI CLI binary located in a non-standard directory (e.g. <code>agy.exe</code>, <code>claude.exe</code>, <code>gemini.cmd</code>). For Antigravity, Eddy automatically queries its available models.
          </p>
          <div style="display:flex;gap:6px;align-items:center">
            <input type="text" class="ai-tbl-input" id="cfg-imp-cli-path" placeholder="C:\\custom\\path\\agy.exe" style="flex:1" />
            <button type="button" class="ai-mini-btn" id="cfg-imp-cli-browse">Browse...</button>
            <button type="button" class="btn-secondary" id="cfg-imp-cli-scan">Scan CLI</button>
          </div>
          <div id="cfg-imp-cli-result" style="margin-top:8px"></div>
        </div>

        <div id="cfg-imp-pane-json" class="hidden" style="margin-top:8px">
          <p class="settings-hint" style="margin-bottom:6px">
            Import models from any Eddy <code>config.json</code>, exported Eddy model list, or compatible JSON (<code>{ profiles: [...] }</code> / <code>{ models: [...] }</code>). Any <code>apiKey</code> field is migrated securely to <code>~/.eddy/secrets.json</code>.
          </p>
          <div style="display:flex;gap:6px;align-items:center;margin-bottom:6px">
            <input type="text" class="ai-tbl-input" id="cfg-imp-json-path" placeholder="C:\\path\\to\\models.json" style="flex:1" />
            <button type="button" class="ai-mini-btn" id="cfg-imp-json-browse">Browse...</button>
          </div>
          <textarea id="cfg-imp-json-text" rows="3" placeholder="Or paste JSON here..." style="width:100%;font-family:var(--font-mono);font-size:11.5px;padding:6px 8px;background:var(--bg-app);color:var(--fg);border:1px solid var(--border);border-radius:4px"></textarea>
          <div style="display:flex;justify-content:flex-end;margin-top:6px">
            <button type="button" class="btn-secondary" id="cfg-imp-json-run">Import JSON</button>
          </div>
        </div>
      </div>

      <div style="overflow-x:auto;margin-top:8px">
        <table class="ai-settings-table" id="cfg-ai-profiles-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Provider</th>
              <th>Model ID</th>
              <th>Base URL / CLI Path</th>
              <th>Env / Preset</th>
              <th>Auth / API Key</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <div id="cfg-ai-test-result" class="settings-hint hidden" style="margin-top:10px;padding:8px 10px;border-radius:6px;border:1px solid var(--border-strong);background:var(--bg-app);font-size:12px;line-height:1.45;word-break:break-word"></div>
    </div>

    <div class="settings-section" style="margin-top:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px">
        <h3 style="margin:0">MCP Servers (Model Context Protocol — stdio)</h3>
        <button type="button" class="btn-secondary" id="cfg-ai-add-mcp">+ Add MCP Server</button>
      </div>
      <p class="settings-hint">
        Plug external stdio MCP servers (e.g. <code>npx -y @modelcontextprotocol/server-filesystem .</code>) into Agent Mode and Antigravity ACP sessions.
      </p>
      <div style="overflow-x:auto;margin-top:8px">
        <table class="ai-settings-table" id="cfg-ai-mcp-table">
          <thead>
            <tr>
              <th style="width:46px">On</th>
              <th style="width:84px" title="When checked, MCP schemas are NOT injected on every turn to save tokens">On-Demand</th>
              <th>Name</th>
              <th>Command</th>
              <th>Args</th>
              <th style="width:100px">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${
              draft.ai.mcpServers.length === 0
                ? '<tr><td colspan="6" class="settings-hint" style="text-align:center;padding:10px">No MCP servers configured. Click "+ Add MCP Server" to add one.</td></tr>'
                : draft.ai.mcpServers
                    .map(
                      (m) => `
                      <tr data-mcp-id="${escapeHtml(m.id)}">
                        <td><input type="checkbox" data-mcp-field="enabled" ${m.enabled !== false ? 'checked' : ''} /></td>
                        <td style="text-align:center"><input type="checkbox" data-mcp-field="onDemand" ${m.onDemand ? 'checked' : ''} title="Skip automatic schema injection to save tokens" /></td>
                        <td><input type="text" class="ai-tbl-input" data-mcp-field="name" value="${escapeHtml(m.name)}" placeholder="my-mcp" /></td>
                        <td><input type="text" class="ai-tbl-input" data-mcp-field="command" value="${escapeHtml(m.command)}" placeholder="npx" /></td>
                        <td><input type="text" class="ai-tbl-input" data-mcp-field="args" value="${escapeHtml((m.args || []).join(' '))}" placeholder="-y @modelcontextprotocol/server-memory" /></td>
                        <td>
                          <div style="display:flex;gap:4px">
                            <button type="button" class="ai-mini-btn" data-test-mcp title="Test MCP handshake & list tools">Test</button>
                            <button type="button" class="ai-mini-btn danger" data-del-mcp title="Remove MCP server">✕</button>
                          </div>
                        </td>
                      </tr>`,
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  const readRowProfile = (tr: HTMLTableRowElement): AiModelProfile => {
    const id = tr.dataset.profileId || `ai-${Date.now()}`;
    const orig = draft.ai.profiles.find((p) => p.id === id);
    const getVal = (field: string) =>
      (tr.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-field="${field}"]`)?.value || '').trim();
    const provider = (getVal('provider') as AiProviderKind) || 'openai-compatible';

    if (provider === 'cli-agent') {
      return {
        ...orig,
        id,
        name: getVal('name') || id,
        provider,
        model: getVal('model'),
        cliCommand: getVal('cliCommand') || orig?.cliCommand || 'agy',
        cliPreset: (getVal('cliPreset') as AiCliPreset) || orig?.cliPreset || 'antigravity',
        baseUrl: undefined,
        apiKeyEnv: undefined,
      };
    }

    return {
      ...orig,
      id,
      name: getVal('name') || id,
      provider,
      model: getVal('model') || 'gemini-3.5-flash-lite',
      baseUrl: getVal('baseUrl') || getDefaultBaseUrl(provider),
      apiKeyEnv: getVal('apiKeyEnv') || undefined,
      cliCommand: undefined,
      cliPreset: undefined,
    };
  };

  const syncTableToDraft = () => {
    const trs = Array.from(container.querySelectorAll<HTMLTableRowElement>('#cfg-ai-profiles-table tbody tr'));
    draft.ai.profiles = trs.map(readRowProfile);

    const activeSel = container.querySelector<HTMLSelectElement>('#cfg-ai-active-profile');
    if (activeSel) {
      const current = draft.ai.activeProfileId;
      activeSel.innerHTML = draft.ai.profiles
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}" ${p.id === current ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.model)})</option>`,
        )
        .join('');
      if (draft.ai.profiles.length > 0 && !draft.ai.profiles.some((p) => p.id === current)) {
        draft.ai.activeProfileId = draft.ai.profiles[0].id;
        activeSel.value = draft.ai.activeProfileId;
      }
    }
    onDraftMutated();
  };

  const mergeImportedProfiles = (incoming: AiModelProfile[], makeFirstActive = false) => {
    syncTableToDraft();
    const existingIds = new Set(draft.ai.profiles.map((p) => p.id));
    let added = 0;
    let updated = 0;
    for (const prof of incoming) {
      if (existingIds.has(prof.id)) {
        draft.ai.profiles = draft.ai.profiles.map((p) => (p.id === prof.id ? { ...p, ...prof } : p));
        updated++;
      } else {
        draft.ai.profiles.push({ ...prof });
        existingIds.add(prof.id);
        added++;
      }
    }
    if (makeFirstActive && incoming.length > 0) {
      draft.ai.activeProfileId = incoming[0].id;
    }
    onDraftMutated();
    onNotify(`Imported ${added} new model(s)${updated ? `, updated ${updated}` : ''}. Click "Save & Apply" to persist.`);
    renderAiSettingsTab(container, draft, callbacks);
  };

  const launchCliLogin = (cmdOrExe: string) => {
    const clean = cmdOrExe.trim() || 'agy';
    const loginCmd = clean.includes(' ') && !clean.startsWith('"') ? `"${clean}" login` : `${clean} login`;
    if (onRunInTerminal) {
      onRunInTerminal(loginCmd, 'Antigravity Login');
      onNotify('Opened integrated terminal to sign in with Antigravity. After login, click Auto-Import again!');
    } else {
      onNotify(`Run in terminal: ${loginCmd}`);
    }
  };

  // Render discovered sources checklist into a target box
  const renderDiscoveredSources = (box: HTMLElement, sources: AiDiscoveredSource[], title: string) => {
    if (sources.length === 0) {
      box.innerHTML = `
        <div class="ai-import-header">
          <strong>${escapeHtml(title)}</strong>
          <button type="button" class="ai-mini-btn" data-close-box>✕</button>
        </div>
        <p class="settings-hint">No installed AI CLIs, local Ollama/LM Studio models, or API env vars were detected in standard locations. Use <strong>Import...</strong> to select a custom path.</p>
      `;
      box.querySelector('[data-close-box]')?.addEventListener('click', () => box.classList.add('hidden'));
      return;
    }

    const allDiscoveredGroups: AiModelProfile[][] = [];
    const existingIds = new Set(draft.ai.profiles.map((p) => p.id));

    const sourcesHtml = sources
      .map((src) => {
        const grouped = groupProfilesByEffort(src.profiles);
        const itemsHtml = grouped
          .map((g) => {
            const groupProfiles =
              g.variants.length > 0 ? g.variants.map((v) => v.profile) : [g.defaultProfile];
            const idx = allDiscoveredGroups.length;
            allDiscoveredGroups.push(groupProfiles);
            const allAlready = groupProfiles.every((p) => existingIds.has(p.id));
            const preCheck =
              !allAlready &&
              (grouped.length <= 6 || /neon|carbon|sonnet|opus/i.test(g.baseModelId));
            const variantMeta =
              g.variants.length > 0
                ? g.variants.map((v) => v.effortLabel).join(' · ')
                : g.baseModelId;
            return `
              <label class="ai-disc-item">
                <input type="checkbox" data-disc-idx="${idx}" ${preCheck ? 'checked' : ''} />
                <span class="ai-disc-name">${escapeHtml(g.displayName)}</span>
                <span class="ai-disc-model">${escapeHtml(variantMeta)}</span>
                ${allAlready ? '<span class="ai-key-pill ok">already added</span>' : ''}
              </label>
            `;
          })
          .join('');

        return `
          <div class="ai-disc-source">
            <div class="ai-disc-source-head">
              <div>
                <strong>${escapeHtml(src.name)}</strong>
                <span class="settings-hint" style="margin-left:6px">${escapeHtml(src.detail || '')}</span>
              </div>
              <div style="display:flex;gap:4px">
                ${
                  src.loginCommand
                    ? `<button type="button" class="ai-mini-btn" data-src-login="${escapeHtml(src.executablePath || 'agy')}">Login</button>`
                    : ''
                }
                ${
                  src.profiles.length > 0
                    ? `<button type="button" class="ai-mini-btn" data-src-select-all="${escapeHtml(src.id)}">All</button>`
                    : ''
                }
              </div>
            </div>
            ${src.profiles.length > 0 ? `<div class="ai-disc-grid" data-src-group="${escapeHtml(src.id)}">${itemsHtml}</div>` : ''}
          </div>
        `;
      })
      .join('');

    box.innerHTML = `
      <div class="ai-import-header">
        <strong>${escapeHtml(title)}</strong>
        <div style="display:flex;gap:6px">
          <button type="button" class="ai-mini-btn" data-disc-all>Select All</button>
          <button type="button" class="ai-mini-btn" data-disc-none>None</button>
          <button type="button" class="btn-secondary" data-disc-import>Import Selected</button>
          <button type="button" class="ai-mini-btn" data-close-box>✕</button>
        </div>
      </div>
      <div class="ai-disc-list">${sourcesHtml}</div>
    `;

    box.querySelector('[data-close-box]')?.addEventListener('click', () => box.classList.add('hidden'));
    box.querySelector('[data-disc-all]')?.addEventListener('click', () => {
      box.querySelectorAll<HTMLInputElement>('[data-disc-idx]').forEach((cb) => (cb.checked = true));
    });
    box.querySelector('[data-disc-none]')?.addEventListener('click', () => {
      box.querySelectorAll<HTMLInputElement>('[data-disc-idx]').forEach((cb) => (cb.checked = false));
    });
    box.querySelectorAll<HTMLButtonElement>('[data-src-select-all]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const grp = box.querySelector(`[data-src-group="${CSS.escape(btn.dataset.srcSelectAll!)}"]`);
        grp?.querySelectorAll<HTMLInputElement>('[data-disc-idx]').forEach((cb) => (cb.checked = true));
      });
    });
    box.querySelectorAll<HTMLButtonElement>('[data-src-login]').forEach((btn) => {
      btn.addEventListener('click', () => launchCliLogin(btn.dataset.srcLogin || 'agy'));
    });
    box.querySelector('[data-disc-import]')?.addEventListener('click', () => {
      const selected: AiModelProfile[] = [];
      box.querySelectorAll<HTMLInputElement>('[data-disc-idx]:checked').forEach((cb) => {
        const idx = Number(cb.dataset.discIdx);
        if (allDiscoveredGroups[idx]) selected.push(...allDiscoveredGroups[idx]);
      });
      if (selected.length === 0) {
        onNotify('Select at least one model to import.');
        return;
      }
      mergeImportedProfiles(selected, true);
    });
  };

  // Auto-Import button
  const discoveryBox = container.querySelector<HTMLElement>('#cfg-ai-discovery-box')!;
  const manualBox = container.querySelector<HTMLElement>('#cfg-ai-manual-box')!;

  container.querySelector('#cfg-ai-auto-import')?.addEventListener('click', async () => {
    manualBox.classList.add('hidden');
    discoveryBox.classList.remove('hidden');
    discoveryBox.innerHTML = `<p class="settings-hint">Scanning standard AI CLIs (Antigravity/agy, Claude, Gemini, Codex), Ollama, LM Studio, and environment variables...</p>`;
    try {
      const resp = await aiClient.discoverSources();
      renderDiscoveredSources(discoveryBox, resp.sources, 'Auto-Import — Discovered AI Sources');
    } catch (err) {
      discoveryBox.innerHTML = `<p class="settings-hint" style="color:var(--danger)">Auto-Import failed: ${escapeHtml((err as Error).message)}</p>`;
    }
  });

  // Manual Import button
  container.querySelector('#cfg-ai-manual-import')?.addEventListener('click', () => {
    discoveryBox.classList.add('hidden');
    manualBox.classList.toggle('hidden');
  });
  container.querySelector('#cfg-ai-close-manual')?.addEventListener('click', () => {
    manualBox.classList.add('hidden');
  });

  const tabCliBtn = container.querySelector<HTMLButtonElement>('#cfg-imp-tab-cli')!;
  const tabJsonBtn = container.querySelector<HTMLButtonElement>('#cfg-imp-tab-json')!;
  const paneCli = container.querySelector<HTMLElement>('#cfg-imp-pane-cli')!;
  const paneJson = container.querySelector<HTMLElement>('#cfg-imp-pane-json')!;

  tabCliBtn.addEventListener('click', () => {
    tabCliBtn.classList.add('active');
    tabJsonBtn.classList.remove('active');
    paneCli.classList.remove('hidden');
    paneJson.classList.add('hidden');
  });
  tabJsonBtn.addEventListener('click', () => {
    tabJsonBtn.classList.add('active');
    tabCliBtn.classList.remove('active');
    paneJson.classList.remove('hidden');
    paneCli.classList.add('hidden');
  });

  container.querySelector('#cfg-imp-cli-browse')?.addEventListener('click', async () => {
    const resp = await aiClient.browseFile('cli').catch(() => ({ path: null }));
    if (resp.path) {
      const input = container.querySelector<HTMLInputElement>('#cfg-imp-cli-path')!;
      input.value = resp.path;
    }
  });

  container.querySelector('#cfg-imp-cli-scan')?.addEventListener('click', async () => {
    const exePath = container.querySelector<HTMLInputElement>('#cfg-imp-cli-path')!.value.trim();
    const resEl = container.querySelector<HTMLElement>('#cfg-imp-cli-result')!;
    if (!exePath) {
      onNotify('Enter or browse for a CLI executable path first.');
      return;
    }
    resEl.innerHTML = `<p class="settings-hint">Probing CLI executable...</p>`;
    try {
      const resp = await aiClient.probeCli(exePath);
      renderDiscoveredSources(resEl, [resp.source], `Detected from ${exePath}`);
    } catch (err) {
      resEl.innerHTML = `<p class="settings-hint" style="color:var(--danger)">${escapeHtml((err as Error).message)}</p>`;
    }
  });

  container.querySelector('#cfg-imp-json-browse')?.addEventListener('click', async () => {
    const resp = await aiClient.browseFile('json').catch(() => ({ path: null }));
    if (resp.path) {
      const input = container.querySelector<HTMLInputElement>('#cfg-imp-json-path')!;
      input.value = resp.path;
    }
  });

  container.querySelector('#cfg-imp-json-run')?.addEventListener('click', async () => {
    const filePath = container.querySelector<HTMLInputElement>('#cfg-imp-json-path')!.value.trim();
    const jsonText = container.querySelector<HTMLTextAreaElement>('#cfg-imp-json-text')!.value.trim();
    try {
      const resp = await aiClient.importJson({
        filePath: filePath || undefined,
        jsonText: jsonText || undefined,
      });
      if (resp.importedSecrets > 0) {
        onNotify(`Migrated ${resp.importedSecrets} API key(s) securely to ~/.eddy/secrets.json`);
      }
      mergeImportedProfiles(resp.profiles, false);
    } catch (err) {
      onNotify(`JSON import failed: ${(err as Error).message}`);
    }
  });

  // Export JSON (without secrets)
  container.querySelector('#cfg-ai-export-json')?.addEventListener('click', () => {
    syncTableToDraft();
    const payload = JSON.stringify({ profiles: draft.ai.profiles }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'eddy-ai-models.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify('Exported AI model profiles (without API secrets).');
  });

  // Basic settings controls
  container.querySelector<HTMLInputElement>('#cfg-ai-enabled')?.addEventListener('change', (e) => {
    draft.ai.enabled = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelector<HTMLSelectElement>('#cfg-ai-scope')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value as AiChatStorageScope;
    draft.ai.chatStorageScope = val;
    const hint = container.querySelector<HTMLElement>('#cfg-ai-scope-path');
    if (hint) {
      hint.textContent = `Path: ${val === 'global' ? globalPath : wsPath}`;
    }
    onDraftMutated();
  });

  container.querySelector<HTMLSelectElement>('#cfg-ai-active-profile')?.addEventListener('change', (e) => {
    draft.ai.activeProfileId = (e.target as HTMLSelectElement).value;
    onDraftMutated();
  });

  container.querySelector<HTMLSelectElement>('#cfg-ai-default-mode')?.addEventListener('change', (e) => {
    draft.ai.defaultMode = (e.target as HTMLSelectElement).value as AiChatMode;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-max-iter')?.addEventListener('change', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    draft.ai.maxAgentIterations = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-max-history')?.addEventListener('change', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    draft.ai.maxHistoryMessages = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-max-attachment')?.addEventListener('change', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    draft.ai.maxAttachmentChars = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-max-tool-output')?.addEventListener('change', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    draft.ai.maxToolOutputChars = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-max-rule-chars')?.addEventListener('change', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    draft.ai.maxRuleFileChars = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-max-prior-chars')?.addEventListener('change', (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    draft.ai.maxPriorContextChars = Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-attach-active')?.addEventListener('change', (e) => {
    draft.ai.includeActiveFileByDefault = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-auto-edits')?.addEventListener('change', (e) => {
    draft.ai.autoApproveEdits = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-auto-cmds')?.addEventListener('change', (e) => {
    draft.ai.autoApproveCommands = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-load-rules')?.addEventListener('change', (e) => {
    draft.ai.loadRulesFiles = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-auto-mcp')?.addEventListener('change', (e) => {
    draft.ai.autoApproveMcpTools = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-notify-unfocused')?.addEventListener('change', (e) => {
    draft.ai.notifyWhenUnfocused = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelector<HTMLInputElement>('#cfg-ai-prefer-eddy')?.addEventListener('change', (e) => {
    draft.ai.preferEddyToolsOverMcp = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  const permStatusEl = container.querySelector<HTMLElement>('#cfg-ai-notif-perm-status');
  const reqPermBtn = container.querySelector<HTMLButtonElement>('#cfg-ai-req-notif-perm');
  const refreshNotifPermUi = () => {
    const perm = getBrowserNotificationPermission();
    if (permStatusEl) {
      permStatusEl.textContent =
        perm === 'granted'
          ? 'Browser notifications: Allowed'
          : perm === 'denied'
            ? 'Browser notifications: Blocked (tray fallback on Windows)'
            : perm === 'default'
              ? 'Browser notifications: Not granted yet'
              : 'Browser notifications: Unavailable (tray fallback on Windows)';
    }
    reqPermBtn?.classList.toggle('hidden', perm !== 'default');
  };
  refreshNotifPermUi();
  reqPermBtn?.addEventListener('click', async () => {
    const perm = await aiNotifier.requestPermissionNow();
    refreshNotifPermUi();
    if (perm === 'granted') {
      onNotify('Browser notifications enabled for unfocused AI alerts.');
    } else if (perm === 'denied') {
      onNotify('Browser notifications blocked. Eddy will still use the title badge and Windows tray fallback.');
    }
  });

  container.querySelector('#cfg-ai-open-ws-rules')?.addEventListener('click', async () => {
    try {
      const res = await aiClient.createRulesFile('workspace');
      if (res.relativePath) onOpenFile?.(res.relativePath);
      onNotify(res.created ? 'Created .eddy/rules.md' : 'Opened .eddy/rules.md');
      renderAiSettingsTab(container, draft, callbacks);
    } catch (err) {
      onNotify(`Failed: ${(err as Error).message}`);
    }
  });

  container.querySelector('#cfg-ai-create-global-rules')?.addEventListener('click', async () => {
    try {
      const res = await aiClient.createRulesFile('global');
      onNotify(res.created ? `Created ${res.path}` : `Rules file already exists at ${res.path}`);
      renderAiSettingsTab(container, draft, callbacks);
    } catch (err) {
      onNotify(`Failed: ${(err as Error).message}`);
    }
  });

  // MCP table helpers
  const readMcpRow = (tr: HTMLTableRowElement): AiMcpServerConfig => {
    const id = tr.dataset.mcpId || `mcp-${Date.now().toString(36)}`;
    const enabled = Boolean(tr.querySelector<HTMLInputElement>('[data-mcp-field="enabled"]')?.checked);
    const onDemand = Boolean(tr.querySelector<HTMLInputElement>('[data-mcp-field="onDemand"]')?.checked);
    const name = (tr.querySelector<HTMLInputElement>('[data-mcp-field="name"]')?.value || '').trim() || id;
    const command = (tr.querySelector<HTMLInputElement>('[data-mcp-field="command"]')?.value || '').trim();
    const argsRaw = (tr.querySelector<HTMLInputElement>('[data-mcp-field="args"]')?.value || '').trim();
    return {
      id,
      name,
      command,
      args: argsRaw ? argsRaw.split(/\s+/).filter(Boolean) : [],
      enabled,
      onDemand,
    };
  };

  const syncMcpToDraft = () => {
    const trs = Array.from(container.querySelectorAll<HTMLTableRowElement>('#cfg-ai-mcp-table tbody tr[data-mcp-id]'));
    draft.ai.mcpServers = trs.map(readMcpRow);
    onDraftMutated();
  };

  container.querySelectorAll('#cfg-ai-mcp-table [data-mcp-field]').forEach((el) => {
    el.addEventListener('change', syncMcpToDraft);
  });

  container.querySelectorAll<HTMLButtonElement>('[data-del-mcp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.closest('tr')?.remove();
      syncMcpToDraft();
      renderAiSettingsTab(container, draft, callbacks);
    });
  });

  container.querySelector('#cfg-ai-add-mcp')?.addEventListener('click', () => {
    syncMcpToDraft();
    draft.ai.mcpServers.push({
      id: `mcp-${Date.now().toString(36)}`,
      name: 'custom-mcp',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-memory'],
      enabled: true,
      onDemand: true,
    });
    onDraftMutated();
    renderAiSettingsTab(container, draft, callbacks);
  });

  container.querySelectorAll<HTMLButtonElement>('[data-test-mcp]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tr = btn.closest('tr')!;
      const server = readMcpRow(tr);
      const prev = btn.textContent;
      btn.disabled = true;
      btn.textContent = '...';
      try {
        const res = await aiClient.testMcpServer(server);
        if (res.ok) {
          const msg = `✓ MCP "${server.name}" connected — ${res.toolCount} tool(s): ${res.tools.slice(0, 8).join(', ')}`;
          showTestResult(true, msg);
          onNotify(`✓ MCP "${server.name}": ${res.toolCount} tool(s)`);
        } else {
          const msg = `✕ MCP "${server.name}" failed: ${res.error}`;
          showTestResult(false, msg);
          onNotify(`✕ MCP "${server.name}" failed`);
        }
      } catch (err) {
        const msg = `✕ MCP test failed: ${(err as Error).message}`;
        showTestResult(false, msg);
        onNotify(msg);
      } finally {
        btn.disabled = false;
        btn.textContent = prev || 'Test';
      }
    });
  });

  container.querySelector<HTMLButtonElement>('#cfg-ai-open-system-prompt')?.addEventListener('click', async () => {
    try {
      const res = await aiClient.ensureSystemPromptFile(draft.ai.systemPromptFile, draft.ai.systemPrompt);
      draft.ai.systemPromptFile = res.filePath;
      draft.ai.systemPrompt = '';
      onDraftMutated();
      const pathEl = container.querySelector<HTMLElement>('#cfg-ai-system-prompt-path');
      if (pathEl) pathEl.textContent = res.filePath;
      onOpenFile?.(res.openPath);
      const isPt = draft.editor?.language === 'pt-BR';
      onNotify(
        res.created
          ? isPt
            ? 'Prompt criado e aberto no editor.'
            : 'Prompt created and opened in editor.'
          : isPt
            ? 'Prompt aberto no editor.'
            : 'Prompt opened in editor.',
      );
    } catch (err) {
      const isPt = draft.editor?.language === 'pt-BR';
      onNotify(`${isPt ? 'Falha ao abrir prompt' : 'Failed to open prompt'}: ${(err as Error).message}`);
    }
  });

  // Table field updates
  container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('#cfg-ai-profiles-table [data-field]').forEach((el) => {
    el.addEventListener('change', () => {
      syncTableToDraft();
      // Re-render when switching provider to/from cli-agent so row controls update cleanly
      if (el.dataset.field === 'provider') {
        renderAiSettingsTab(container, draft, callbacks);
      }
    });
  });

  // CLI Login buttons inside table rows
  container.querySelectorAll<HTMLButtonElement>('[data-cli-login]').forEach((btn) => {
    btn.addEventListener('click', () => launchCliLogin(btn.dataset.cliLogin || 'agy'));
  });

  // Save API Key directly into ~/.eddy/secrets.json
  container.querySelectorAll<HTMLButtonElement>('[data-save-secret]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tr = btn.closest('tr')!;
      const profileId = tr.dataset.profileId!;
      const input = tr.querySelector<HTMLInputElement>('[data-secret-input]')!;
      const pill = tr.querySelector<HTMLElement>('[data-key-pill]')!;
      const keyVal = input.value.trim();

      btn.disabled = true;
      try {
        const profiles = await aiClient.saveSecret(profileId, keyVal);
        input.value = '';
        const updated = profiles.find((p) => p.id === profileId);
        if (keyVal) {
          pill.className = 'ai-key-pill ok';
          pill.textContent = '✓ Secret';
          onNotify(`API key encrypted and saved in ~/.eddy/secrets.json`);
        } else {
          const hasEnv = updated?.apiKeySource === 'env';
          pill.className = `ai-key-pill ${hasEnv ? 'ok' : 'missing'}`;
          pill.textContent = hasEnv ? '✓ Env' : 'No Key';
          onNotify(`Cleared stored API key for ${profileId}`);
        }
      } catch (err) {
        onNotify(`Failed to save API key: ${(err as Error).message}`);
      } finally {
        btn.disabled = false;
      }
    });
  });

  // Test connection button
  const testResultEl = container.querySelector<HTMLElement>('#cfg-ai-test-result');
  const showTestResult = (ok: boolean, text: string) => {
    if (!testResultEl) return;
    testResultEl.classList.remove('hidden');
    testResultEl.style.borderColor = ok ? 'var(--success)' : 'var(--danger)';
    testResultEl.style.color = ok ? 'var(--success)' : 'var(--danger)';
    testResultEl.textContent = text;
  };

  container.querySelectorAll<HTMLButtonElement>('[data-test-profile]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tr = btn.closest('tr')!;
      const profile = readRowProfile(tr);
      const keyInput = tr.querySelector<HTMLInputElement>('[data-secret-input]');
      const override = keyInput?.value.trim() || undefined;

      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '...';
      if (testResultEl) {
        testResultEl.classList.remove('hidden');
        testResultEl.style.borderColor = 'var(--border-strong)';
        testResultEl.style.color = 'var(--fg-muted)';
        testResultEl.textContent = `Testing ${profile.name} (${profile.model || profile.cliCommand})...`;
      }
      try {
        const res = await aiClient.testProfile(profile, override);
        if (res.ok) {
          const msg = `✓ ${profile.name} (${profile.model || profile.cliCommand}) OK in ${res.latencyMs}ms — reply: "${res.reply || 'OK'}"`;
          showTestResult(true, msg);
          onNotify(msg);
        } else {
          const msg = `✕ ${profile.name} (${profile.model || profile.cliCommand}) failed (${res.latencyMs}ms): ${res.error}`;
          showTestResult(false, msg);
          onNotify(`✕ ${profile.name} failed`);
        }
      } catch (err) {
        const msg = `✕ Test failed: ${(err as Error).message}`;
        showTestResult(false, msg);
        onNotify(msg);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText || 'Test';
      }
    });
  });

  // Delete model row
  container.querySelectorAll<HTMLButtonElement>('[data-del-profile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.closest('tr')?.remove();
      syncTableToDraft();
    });
  });

  // Add model row
  container.querySelector('#cfg-ai-add-profile')?.addEventListener('click', () => {
    syncTableToDraft();
    const id = `custom-ai-${Date.now().toString(36)}`;
    draft.ai.profiles.push({
      id,
      name: 'Custom Model',
      provider: 'gemini',
      model: 'gemini-3.5-flash',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKeyEnv: 'GEMINI_API_KEY',
      temperature: 0.3,
      builtIn: false,
    });
    onDraftMutated();
    renderAiSettingsTab(container, draft, callbacks);
  });
}
