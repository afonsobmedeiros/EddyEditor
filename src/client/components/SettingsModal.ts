import './settings.css';
import type {
  AiProfileStatus,
  DetectedDebugAdapter,
  DetectedLspServer,
  EddyConfig,
  EnvironmentCapabilities,
  InstallableLspId,
  LspActivationMode,
  LspInstallPlan,
  LspServerDefinition,
  ThemeId,
  ToolInstallFailure,
  UiLanguage,
  UpdateChannel,
} from '../../shared/types.js';
import { setUiLanguage, t } from '../i18n.js';
import { api, type DetectedBrowserInfo } from '../api.js';
import { CONFIGURABLE_LANGUAGES } from '../editor/autocomplete.js';
import { iconSvg, renderIconOrGlyph, type IconName } from '../icons.js';
import type { PluginSettingsSectionRegistration } from '../plugins/pluginHost.js';
import { store } from '../state.js';
import { renderWarningsSettingsTab } from './WarningsSettingsTab.js';

export type SettingsTab =
  | 'editor'
  | 'autocomplete'
  | 'lsp'
  | 'debug'
  | 'ai'
  | 'plugins'
  | 'browser'
  | 'terminal'
  | 'docs'
  | 'warnings'
  | 'json'
  | (string & {});

export interface SettingsModalHooks {
  renderDebugTab?: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  renderAiTab?: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  renderPluginsTab?: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  getPluginSettingsSections?: () => Array<PluginSettingsSectionRegistration & { pluginId: string; fullTabId: string }>;
  onOpenSettingsTab?: () => void;
  onDirtyChanged?: (dirty: boolean) => void;
  onConfigSaved?: (
    config: EddyConfig,
    debugAdapters?: DetectedDebugAdapter[],
    aiProfiles?: AiProfileStatus[],
  ) => void;
}

interface SearchIndexEntry {
  tab: SettingsTab;
  category: string;
  title: string;
  description: string;
  keywords: string;
}

const SEARCH_INDEX: SearchIndexEntry[] = [
  { tab: 'editor', category: 'Editor & Reading', title: 'Color Theme (Eddy Dark, Monokai, VS Dark+, Gloom, MagicPython, Eddy Light)', description: 'Switch editor & UI color theme with instant live preview.', keywords: 'theme dark light monokai vscode gloom magicpython chromodynamics color appearance' },
  { tab: 'editor', category: 'Editor & Reading', title: 'Typography — Font Family, Font Size & Line Height', description: 'Customize code font family, size in px, and reading line height.', keywords: 'font size family line height typography mono jetbrains cascadia' },
  { tab: 'editor', category: 'Editor & Reading', title: 'Tab Size & Word Wrap', description: 'Set indentation width and toggle soft line wrapping.', keywords: 'tab size indent spaces wrap wordwrap' },
  { tab: 'editor', category: 'Editor & Reading', title: 'Sticky Scroll, Code Folding & Line Numbers', description: 'Pin enclosing classes/functions while scrolling and configure reading aids.', keywords: 'sticky scroll folding line numbers bracket matching active line preview tabs' },
  { tab: 'editor', category: 'Editor & Reading', title: 'Read-Only Default, Hidden Files & .gitignore', description: 'Control Explorer visibility and default read-only mode.', keywords: 'readonly hidden files gitignore explorer' },
  { tab: 'editor', category: 'Editor & Reading', title: 'Auto-Shutdown on Window Close', description: 'Automatically stop Eddy server & tray icon when closing the last editor window.', keywords: 'shutdown close server tray exit keep-alive' },
  { tab: 'editor', category: 'Editor & Reading', title: 'Privacy & Third-Party Telemetry Opt-Out', description: 'Eddy collects zero data; automatically inject telemetry opt-out flags into spawned third-party tools and AI CLIs.', keywords: 'privacy telemetry opt-out do not track dotnet powershell gh claude gemini' },
  { tab: 'autocomplete', category: 'Autocomplete', title: 'IntelliSense, Activate on Typing & Auto-Import', description: 'Configure completion trigger behavior, Ctrl+. Quick Import, and per-language LSP mode.', keywords: 'autocomplete intellisense typing autoimport ctrl+. completion snippets' },
  { tab: 'lsp', category: 'LSP Servers', title: 'Language Server Registry & Paths', description: 'Manage Roslyn, csharp-ls, Pyright, pylsp, TypeScript, HTML/CSS/JSON and custom LSP binaries.', keywords: 'lsp roslyn csharp pyright pylsp typescript java xml sql powershell server' },
  { tab: 'debug', category: 'Run & Debug', title: 'Debug Plugin, Adapters, netcoredbg & IIS Express', description: 'Toggle DAP debugging, install netcoredbg, configure Just My Code and debug adapters.', keywords: 'debug dap breakpoint netcoredbg iis express w3wp python debugpy ruby' },
  { tab: 'ai', category: 'AI Chat & Agent', title: 'AI Models, Auto-Import, Rules & MCP Servers', description: 'Configure Antigravity ACP, Claude Code, Gemini, OpenAI/Ollama, API keys vault and MCP.', keywords: 'ai chat agent claude gemini openai ollama mcp rules secret api key' },
  { tab: 'plugins', category: 'Plugins', title: 'External Plugins — Create, Install, Configure & Remove', description: 'Create plugins from templates, install from folder/.zip/Git URL, manage encrypted secrets and built-in plugins.', keywords: 'plugin install create remove scaffold zip git extension built-in jira github' },
  { tab: 'browser', category: 'Browser (eddy .)', title: 'App Mode, Browser Executable & Isolated Profile', description: 'Choose how `eddy .` launches: dedicated App window, default browser, custom executable, or no-open.', keywords: 'browser app mode chrome edge brave firefox profile flags launch' },
  { tab: 'terminal', category: 'Terminal', title: 'Default Shell, Font, Scrollback & Custom Profiles', description: 'Configure PowerShell, CMD, Git Bash, WSL, cursor blink and terminal font.', keywords: 'terminal shell powershell bash cmd wsl font scrollback blink' },
  { tab: 'json', category: 'Raw JSON', title: 'Edit Raw config.json', description: 'Inspect and edit the underlying JSON configuration directly for Global or Workspace scope.', keywords: 'json raw config.json settings file' },
];

const THEME_CARDS: Array<{
  id: ThemeId;
  name: string;
  tag: string;
  bg: string;
  l1: string;
  l2: string;
  l3: string;
}> = [
  { id: 'eddy-dark', name: 'Eddy Dark', tag: 'Zed-inspired', bg: '#131720', l1: '#61afef', l2: '#98c379', l3: '#c678dd' },
  { id: 'monokai', name: 'Monokai', tag: 'Sublime', bg: '#272822', l1: '#f92672', l2: '#a6e22e', l3: '#66d9ef' },
  { id: 'vscode-dark', name: 'VS Dark+', tag: 'Classic', bg: '#1e1e1e', l1: '#569cd6', l2: '#ce9178', l3: '#4ec9b0' },
  { id: 'gloom', name: 'Gloom', tag: 'Earthy Dark · MIT', bg: '#232a24', l1: '#ff5d38', l2: '#bcd42a', l3: '#26a6a6' },
  { id: 'magic-python', name: 'MagicPython', tag: 'Chromodynamics · MIT', bg: '#1e1f26', l1: '#c792ea', l2: '#9ece6a', l3: '#7aa2f7' },
  { id: 'eddy-light', name: 'Eddy Light', tag: 'Daylight', bg: '#f8fafc', l1: '#2563eb', l2: '#16a34a', l3: '#9333ea' },
];

/**
 * Full-tab modern Settings view hosted inside `#pane-primary .editor-pane-body`.
 * Replaces the old cramped modal with a VS Code / Zed / Linear-inspired workspace view.
 */
export class SettingsModal {
  private host: HTMLElement;
  private onNotify: (msg: string) => void;
  private hooks: SettingsModalHooks;
  private activeTab: SettingsTab = 'editor';
  private lastNonJsonTab: SettingsTab = 'editor';
  private scope: 'global' | 'workspace' = 'global';
  private draft: EddyConfig | null = null;
  private baselineConfig: EddyConfig | null = null;
  private globalRaw: Record<string, unknown> = {};
  private workspaceRaw: Record<string, unknown> = {};
  private browsers: DetectedBrowserInfo[] = [];
  private lspServers: DetectedLspServer[] = [];
  private lspTableRows: LspServerDefinition[] = [];
  private lspInstallPlans: LspInstallPlan[] = [];
  private capabilities: EnvironmentCapabilities | null = null;
  private installingLspId: InstallableLspId | null = null;
  private lastLspFailure: ToolInstallFailure | null = null;
  private configPaths = { global: '', workspace: '' };
  private rawJsonText = '';
  private searchQuery = '';
  private dirty = false;
  private loaded = false;

  constructor(container: HTMLElement, onNotify: (msg: string) => void, hooks: SettingsModalHooks = {}) {
    this.host = container;
    this.onNotify = onNotify;
    this.hooks = hooks;
  }

  public refreshIfLoaded() {
    if (!this.loaded) return;
    const pluginSectionIds = new Set(this.hooks.getPluginSettingsSections?.().map((s) => s.fullTabId) || []);
    if (String(this.activeTab).startsWith('plugin:') && !pluginSectionIds.has(String(this.activeTab))) {
      this.activeTab = 'plugins';
      this.lastNonJsonTab = 'plugins';
    }
    if (!this.dirty) {
      void api.getConfig().then((cfgResp) => {
        store.set({ config: cfgResp.merged });
        this.baselineConfig = JSON.parse(JSON.stringify(cfgResp.merged)) as EddyConfig;
        this.draft = JSON.parse(JSON.stringify(cfgResp.merged)) as EddyConfig;
        if (!this.draft.lsp) this.draft.lsp = { servers: [] };
        if (!this.draft.plugins) this.draft.plugins = { enabled: true, disabledIds: [], settings: {} };
        this.globalRaw = cfgResp.global || {};
        this.workspaceRaw = cfgResp.workspace || {};
        this.syncRawJsonFromScope();
        if (!this.host.classList.contains('hidden')) {
          this.render();
        }
      }).catch(() => {
        if (!this.host.classList.contains('hidden')) this.render();
      });
      return;
    }
    if (!this.host.classList.contains('hidden')) {
      this.render();
    }
  }

  public isDirty(): boolean {
    return this.dirty;
  }

  public setVisible(visible: boolean) {
    this.host.classList.toggle('hidden', !visible);
  }

  public async open(initialTab?: SettingsTab) {
    if (initialTab) {
      this.activeTab = initialTab;
      if (initialTab !== 'json') this.lastNonJsonTab = initialTab;
      this.searchQuery = '';
    }

    this.hooks.onOpenSettingsTab?.();

    const [cfgResp, browserResp, lspResp, plansResp] = await Promise.all([
      api.getConfig(),
      api.getBrowsers().catch(() => ({ browsers: [] })),
      api.getLspServers().catch(() => ({ servers: [] })),
      api.getLspInstallPlans().catch(() => ({ plans: [], capabilities: null as unknown as EnvironmentCapabilities })),
    ]);

    this.baselineConfig = JSON.parse(JSON.stringify(cfgResp.merged)) as EddyConfig;
    this.draft = JSON.parse(JSON.stringify(cfgResp.merged)) as EddyConfig;
    if (!this.draft.lsp) this.draft.lsp = { servers: [] };
    if (!this.draft.plugins) this.draft.plugins = { enabled: true, disabledIds: [], settings: {} };
    this.globalRaw = cfgResp.global || {};
    this.workspaceRaw = cfgResp.workspace || {};
    this.configPaths = cfgResp.paths;
    this.browsers = browserResp.browsers;
    this.lspServers = lspResp.servers;
    this.lspInstallPlans = plansResp.plans || [];
    this.capabilities = plansResp.capabilities || null;

    this.lspTableRows = this.lspServers.map((s) => ({
      id: s.id,
      languageId: s.languageId,
      name: s.name,
      command: s.command,
      args: [...s.args],
      builtIn: s.builtIn,
      installHint: s.installHint,
    }));

    this.syncRawJsonFromScope();
    this.setDirty(false);
    this.loaded = true;
    this.host.classList.remove('hidden');
    this.render();
  }

  public close() {
    if (this.dirty && this.baselineConfig) {
      // Revert live visual preview if closing unsaved
      store.set({ config: JSON.parse(JSON.stringify(this.baselineConfig)) as EddyConfig });
      this.setDirty(false);
    }
    this.host.classList.add('hidden');
  }

  private setDirty(next: boolean) {
    if (this.dirty === next) return;
    this.dirty = next;
    this.hooks.onDirtyChanged?.(next);
    const bar = this.host.querySelector('#stv-save-bar');
    if (bar) bar.classList.toggle('hidden', !next);
  }

  private markDirty(livePreview = false) {
    if (this.draft) {
      this.rawJsonText = JSON.stringify(this.draft, null, 2);
      if (livePreview) {
        // Apply immediate visual preview (theme, font, layout) without touching disk
        store.set({ config: JSON.parse(JSON.stringify(this.draft)) as EddyConfig });
      }
    }
    this.setDirty(true);
  }

  private syncRawJsonFromScope() {
    const scopeRaw = this.scope === 'global' ? this.globalRaw : this.workspaceRaw;
    const text = JSON.stringify(scopeRaw, null, 2);
    this.rawJsonText = text === '{}' && this.draft ? JSON.stringify(this.draft, null, 2) : text;
  }

  private getEffectiveServersList(): Array<LspServerDefinition & { detected: boolean; resolvedPath?: string }> {
    const detectedById = new Map(this.lspServers.map((s) => [s.id, s]));
    return this.lspTableRows.map((row) => {
      const det = detectedById.get(row.id);
      const sameCmd = det && det.command === row.command;
      return {
        ...row,
        detected: Boolean(sameCmd ? det.detected : false),
        resolvedPath: sameCmd ? det.resolvedPath : undefined,
      };
    });
  }

  private renderSwitchRow(
    id: string,
    label: string,
    desc: string,
    checked: boolean,
    opts?: { disabled?: boolean; badge?: string },
  ): string {
    const isDisabled = Boolean(opts?.disabled);
    const badgeHtml = opts?.badge
      ? ` <span class="pill-tag" style="margin-left:6px;font-size:10.5px;opacity:0.9">${escapeHtml(opts.badge)}</span>`
      : '';
    return `
      <div class="stv-row" style="${isDisabled ? 'opacity:0.62' : ''}">
        <div class="stv-row-info">
          <label class="stv-row-label" for="${id}">${label}${badgeHtml}</label>
          <div class="stv-row-desc">${desc}</div>
        </div>
        <div class="stv-row-control">
          <label class="stv-switch" style="${isDisabled ? 'cursor:not-allowed' : ''}">
            <input type="checkbox" id="${id}" ${checked && !isDisabled ? 'checked' : ''} ${isDisabled ? 'disabled' : ''} />
            <span class="stv-switch-track"></span>
          </label>
        </div>
      </div>
    `;
  }

  private renderNav(): string {
    if (!this.draft) return '';
    const d = this.draft;
    const detectedLsp = this.lspServers.filter((s) => s.detected).length;

    const navItem = (
      tab: SettingsTab,
      icon: IconName,
      label: string,
      extra = '',
    ) => `
      <button type="button" class="stv-nav-item ${!this.searchQuery && this.activeTab === tab ? 'active' : ''}" data-tab="${tab}">
        <span class="stv-nav-icon">${iconSvg(icon, 14)}</span>
        <span>${label}</span>
        ${extra}
      </button>
    `;

    return `
      <div class="stv-nav-group">
        <div class="stv-nav-group-title">Appearance &amp; App</div>
        ${navItem('editor', 'code', 'Editor & Reading')}
        ${navItem('terminal', 'terminal', 'Terminal')}
        ${navItem('browser', 'externalLink', 'Browser (eddy .)')}
      </div>

      <div class="stv-nav-group">
        <div class="stv-nav-group-title">Code &amp; Languages</div>
        ${navItem('autocomplete', 'sparkles', 'Autocomplete')}
        ${navItem('lsp', 'fileCog', 'LSP Servers', `<span class="stv-nav-badge">${detectedLsp}/${this.lspServers.length}</span>`)}
      </div>

      <div class="stv-nav-group">
        <div class="stv-nav-group-title">Tools &amp; Workflows</div>
        ${this.hooks.renderDebugTab ? navItem('debug', 'bug', 'Run & Debug', `<span class="stv-nav-dot ${d.debug.enabled ? '' : 'off'}" title="${d.debug.enabled ? 'Enabled' : 'Disabled'}"></span>`) : ''}
        ${this.hooks.renderAiTab ? navItem('ai', 'sparkles', 'AI Chat & Agent', `<span class="stv-nav-dot ${d.ai.enabled ? '' : 'off'}" title="${d.ai.enabled ? 'Enabled' : 'Disabled'}"></span>`) : ''}
        ${this.hooks.renderPluginsTab ? navItem('plugins', 'puzzle', 'Plugins') : ''}
      </div>

      ${(() => {
        const dynSections = this.hooks.getPluginSettingsSections?.() || [];
        if (dynSections.length === 0) return '';
        return `
          <div class="stv-nav-group">
            <div class="stv-nav-group-title">Installed Plugins</div>
            ${dynSections
              .map(
                (sec) => `
                  <button type="button" class="stv-nav-item ${!this.searchQuery && this.activeTab === sec.fullTabId ? 'active' : ''}" data-tab="${escapeAttr(sec.fullTabId)}">
                    <span class="stv-nav-icon">${renderIconOrGlyph(sec.icon, 14)}</span>
                    <span>${escapeHtml(sec.title)}</span>
                  </button>
                `,
              )
              .join('')}
          </div>
        `;
      })()}

      <div class="stv-nav-group">
        <div class="stv-nav-group-title">Documentation &amp; Advanced</div>
        ${navItem('docs', 'fileText', 'Documentations')}
        ${navItem('warnings', 'alertTriangle', d.editor.language === 'pt-BR' ? 'Avisos' : 'Warnings')}
        ${navItem('json', 'fileJson', 'Raw JSON')}
      </div>
    `;
  }

  private renderSearchResults(query: string): string {
    const q = query.trim().toLowerCase();
    const dynIndex: SearchIndexEntry[] = (this.hooks.getPluginSettingsSections?.() || []).map((sec) => ({
      tab: sec.fullTabId,
      category: `Plugin: ${sec.title}`,
      title: sec.title,
      description: sec.description || `Settings for installed plugin "${sec.pluginId}".`,
      keywords: `${sec.pluginId} ${sec.title} ${sec.keywords || ''}`,
    }));
    const hits = [...SEARCH_INDEX, ...dynIndex].filter((item) => {
      const hay = `${item.title} ${item.description} ${item.category} ${item.keywords}`.toLowerCase();
      return q.split(/\s+/).every((tok) => hay.includes(tok));
    });

    if (hits.length === 0) {
      return `
        <div class="stv-section-head">
          <div>
            <h2>Search Results</h2>
            <p>No settings matched <code>${escapeHtml(query)}</code>. Try searching for <code>theme</code>, <code>font</code>, <code>lsp</code>, <code>jira</code>, <code>plugin</code>, <code>iis</code>, or <code>terminal</code>.</p>
          </div>
        </div>
      `;
    }

    return `
      <div class="stv-section-head">
        <div>
          <h2>Search Results (${hits.length})</h2>
          <p>Click any result to jump directly to that section.</p>
        </div>
      </div>
      <div class="stv-search-results">
        ${hits
          .map(
            (h) => `
              <button type="button" class="stv-search-hit" data-jump-tab="${h.tab}">
                <div class="stv-row-info">
                  <div class="stv-row-label">${escapeHtml(h.title)}</div>
                  <div class="stv-row-desc">${escapeHtml(h.description)}</div>
                </div>
                <span class="stv-hit-cat">${escapeHtml(h.category)} &rarr;</span>
              </button>
            `,
          )
          .join('')}
      </div>
    `;
  }

  private render() {
    if (!this.draft || !this.loaded) return;
    const d = this.draft;
    const shells = store.get().shells;
    const activePathLabel = this.scope === 'global' ? this.configPaths.global : this.configPaths.workspace;

    this.host.innerHTML = `
      <header class="stv-header">
        <div class="stv-header-left">
          <div class="stv-title-icon">${iconSvg('settings', 16)}</div>
          <div class="stv-title-block">
            <span class="stv-title">Eddy Settings</span>
            <span class="stv-path-sub" title="${escapeAttr(activePathLabel)}">${escapeHtml(activePathLabel)}</span>
          </div>
        </div>

        <div class="stv-search-wrap">
          <span class="stv-search-icon">${iconSvg('search', 14)}</span>
          <input
            type="text"
            class="stv-search-input"
            id="stv-search-input"
            value="${escapeAttr(this.searchQuery)}"
            placeholder="Search settings (e.g. theme, font, lsp, iis, jira, plugin)..."
          />
          ${
            this.searchQuery
              ? `<button type="button" class="stv-search-clear" id="stv-search-clear" title="Clear search">${iconSvg('close', 12)}</button>`
              : ''
          }
        </div>

        <div class="stv-header-right">
          <div class="stv-scope-seg" role="group" aria-label="Configuration Scope">
            <button type="button" class="stv-scope-btn ${this.scope === 'global' ? 'active' : ''}" data-scope="global" title="Global (~/.eddy/config.json)">Global</button>
            <button type="button" class="stv-scope-btn ${this.scope === 'workspace' ? 'active' : ''}" data-scope="workspace" title="Workspace (.eddy/config.json)">Workspace</button>
          </div>
          <button type="button" class="stv-json-btn ${this.activeTab === 'json' ? 'active' : ''}" id="stv-btn-toggle-json" title="Toggle Raw config.json Editor">
            ${iconSvg('fileJson', 14)}<span>JSON</span>
          </button>
        </div>
      </header>

      <div class="stv-body">
        <nav class="stv-nav" aria-label="Settings Categories">
          ${this.renderNav()}
        </nav>

        <div class="stv-main">
          <div class="stv-scroll" id="stv-scroll">
            <div class="stv-content" id="settings-body"></div>
          </div>

          <div class="stv-save-bar ${this.dirty ? '' : 'hidden'}" id="stv-save-bar">
            <div class="stv-save-bar-info">
              <span class="stv-dirty-dot"></span>
              <span>Unsaved changes in <strong>${this.scope === 'global' ? 'Global' : 'Workspace'}</strong> settings</span>
            </div>
            <div class="stv-save-bar-actions">
              <button type="button" class="btn" id="btn-discard-settings">Discard</button>
              <button type="button" class="btn btn-primary" id="btn-save-settings">Save &amp; Apply</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const body = this.host.querySelector('#settings-body') as HTMLElement;

    if (this.searchQuery.trim()) {
      body.innerHTML = this.renderSearchResults(this.searchQuery);
      body.querySelectorAll<HTMLButtonElement>('[data-jump-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.activeTab = btn.dataset.jumpTab as SettingsTab;
          if (this.activeTab !== 'json') this.lastNonJsonTab = this.activeTab;
          this.searchQuery = '';
          this.render();
        });
      });
    } else if (this.activeTab === 'editor') {
      const themeCardsHtml = THEME_CARDS.map(
        (t) => `
          <button type="button" class="stv-theme-card ${d.editor.theme === t.id ? 'active' : ''}" data-theme-pick="${t.id}">
            <div class="stv-theme-preview" style="background:${t.bg}">
              <div class="stv-theme-line" style="width:72%;background:${t.l1}"></div>
              <div class="stv-theme-line" style="width:52%;background:${t.l2}"></div>
              <div class="stv-theme-line" style="width:84%;background:${t.l3}"></div>
            </div>
            <div class="stv-theme-meta">
              <span class="stv-theme-name">${t.name}</span>
              <span class="stv-theme-tag">${t.tag}</span>
            </div>
          </button>
        `,
      ).join('');

      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Editor &amp; Reading</h2>
            <p>Visual changes preview live immediately. Save when you are happy with the result.</p>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">${t('settings.language.label')}</div>
          <div class="stv-card-body">
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="cfg-language">${t('settings.language.label')}</label>
                <div class="stv-row-desc">${t('settings.language.desc')}</div>
              </div>
              <div class="stv-row-control">
                <select id="cfg-language">
                  <option value="en" ${(d.editor.language || 'en') === 'en' ? 'selected' : ''}>${t('settings.language.en')}</option>
                  <option value="pt-BR" ${d.editor.language === 'pt-BR' ? 'selected' : ''}>${t('settings.language.ptBR')}</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">Color Theme</div>
          <div class="stv-card-body padded">
            <div class="stv-theme-grid">${themeCardsHtml}</div>
            <input type="hidden" id="cfg-theme" value="${escapeAttr(d.editor.theme)}" />
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">Typography &amp; Indentation</div>
          <div class="stv-card-body">
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="cfg-fontfamily">Editor Font Family</label>
                <div class="stv-row-desc">Monospace font stack used in code panes.</div>
              </div>
              <div class="stv-row-control">
                <input type="text" id="cfg-fontfamily" value="${escapeAttr(d.editor.fontFamily)}" style="min-width:290px" />
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="cfg-fontsize">Font Size (px)</label>
                <div class="stv-row-desc">Editor code font size between 10px and 28px.</div>
              </div>
              <div class="stv-row-control">
                <input type="number" id="cfg-fontsize" min="10" max="28" value="${d.editor.fontSize}" />
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="cfg-lineheight">Line Height</label>
                <div class="stv-row-desc">Vertical breathing room between lines for comfortable reading.</div>
              </div>
              <div class="stv-row-control">
                <input type="number" id="cfg-lineheight" min="1.1" max="2.4" step="0.05" value="${d.editor.lineHeight}" />
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="cfg-tabsize">Tab Size</label>
                <div class="stv-row-desc">Number of spaces rendered per indentation level.</div>
              </div>
              <div class="stv-row-control">
                <input type="number" id="cfg-tabsize" min="2" max="8" value="${d.editor.tabSize}" />
              </div>
            </div>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">Reading &amp; Editor Behavior</div>
          <div class="stv-card-body">
            ${this.renderSwitchRow('cfg-stickyscroll', 'Sticky Scroll', 'Pin the enclosing class, function, or heading at the top while scrolling.', d.editor.stickyScroll)}
            ${this.renderSwitchRow('cfg-wordwrap', 'Word Wrap', 'Wrap long lines to fit inside the viewport without horizontal scrolling.', d.editor.wordWrap)}
            ${this.renderSwitchRow('cfg-linenumbers', 'Show Line Numbers', 'Display line numbers in the left gutter.', d.editor.lineNumbers)}
            ${this.renderSwitchRow('cfg-folding', 'Code Folding', 'Show fold arrows to collapse classes, blocks, and functions.', d.editor.codeFolding)}
            ${this.renderSwitchRow('cfg-activeline', 'Highlight Active Line', 'Subtly highlight the line containing the cursor.', d.editor.highlightActiveLine)}
            ${this.renderSwitchRow('cfg-brackets', 'Bracket Matching', 'Highlight matching parentheses, brackets, and braces.', d.editor.bracketMatching)}
            ${this.renderSwitchRow('cfg-previewtabs', 'Preview Tabs on Single Click', 'Single-clicking in Explorer reuses an italic preview tab; double-click pins it.', d.editor.previewTabs)}
            ${this.renderSwitchRow('cfg-readonly', 'Open Files Read-Only by Default', 'Prevent accidental edits when inspecting codebases.', d.editor.readOnlyByDefault)}
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">Explorer &amp; Window Lifecycle</div>
          <div class="stv-card-body">
            ${this.renderSwitchRow('cfg-showhidden', 'Show Hidden Files', 'Display hidden files and folders in the Explorer tree with reduced opacity.', d.explorer.showHidden)}
            ${this.renderSwitchRow('cfg-hide-common-dotpaths', 'Treat Common Dot-Paths as Hidden (Windows)', 'On Windows, native Hidden attributes are always detected. Enable this to also treat common dot-prefixed paths (.venv, .env, .config, .git, .vscode, .eddy, .insights, etc.) as hidden.', d.explorer.hideCommonDotPaths !== false)}
            <label class="field" style="margin-top:8px">
              <span>Additional Hidden Paths (comma-separated)</span>
              <input type="text" id="cfg-extra-hidden-paths" value="${escapeHtml((d.explorer.extraHiddenPaths || []).join(', '))}" placeholder=".mycache, .local, build/tmp" />
            </label>
            ${this.renderSwitchRow('cfg-gitignore', 'Respect .gitignore', 'Hide files ignored by local and parent .gitignore rules.', d.explorer.respectGitignore)}
            ${this.renderSwitchRow('cfg-shutdown-close', 'Auto-Shutdown Server on Window Close', 'Cleanly stop the local Eddy server, tray icon, LSPs, and terminals when closing the last window.', d.server.shutdownOnClose !== false)}
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">${d.editor.language === 'pt-BR' ? 'Segredos Locais e Injeção no Código' : 'Local Secrets & Code Injection'}</div>
          <div class="stv-card-body padded" style="display:flex;flex-direction:column;gap:10px">
            <div style="font-size:12px;color:var(--fg-muted);line-height:1.5">
              ${
                d.editor.language === 'pt-BR'
                  ? `Para usar segredos do cofre local no código, prepare sua aplicação para ler <strong>variáveis de ambiente</strong> no formato da sua linguagem. A opção de menu de contexto <em>"Incluir string nos segredos..."</em> não cobre todas as linguagens automaticamente — personalize abaixo como cada linguagem deve injetar a referência usando <code>{{KEY}}</code>.<br/>
                  <strong>Exemplos:</strong><br/>
                  &bull; <strong>Python:</strong> <code>os.environ["{{KEY}}"]</code> ou <code>config("{{KEY}}")</code> <em>(pode exigir importar <code>import os</code> ou <code>from decouple import config</code>)</em>.<br/>
                  &bull; <strong>JavaScript / TypeScript:</strong> <code>process.env.{{KEY}}</code> <em>(em front-end/Vite pode exigir <code>import.meta.env.VITE_{{KEY}}</code> ou uma biblioteca como <code>dotenv</code>)</em>.<br/>
                  <strong>Impacto na publicação (Deploy / CI):</strong> o cofre criptografado do Eddy (<code>~/.eddy/secrets.json</code>) existe apenas na sua máquina local e <strong>nunca</strong> é enviado ao Git ou publicado com o projeto. Ao publicar em produção/homologação, configure as mesmas chaves de variáveis de ambiente no provedor de hospedagem ou CI/CD (ex.: Azure Key Vault, AWS Secrets Manager, GitHub Actions Secrets, Docker/Kubernetes).`
                  : `To use local vault secrets in your code, prepare your application to read <strong>environment variables</strong> idiomatically for your language. The context menu action <em>"Move string to Secrets..."</em> does not cover every language out of the box — customize below how each language injects the reference using <code>{{KEY}}</code>.<br/>
                  <strong>Examples:</strong><br/>
                  &bull; <strong>Python:</strong> <code>os.environ["{{KEY}}"]</code> or <code>config("{{KEY}}")</code> <em>(may require importing <code>import os</code> or <code>from decouple import config</code>)</em>.<br/>
                  &bull; <strong>JavaScript / TypeScript:</strong> <code>process.env.{{KEY}}</code> <em>(browser/Vite apps may require <code>import.meta.env.VITE_{{KEY}}</code> or a library like <code>dotenv</code>)</em>.<br/>
                  <strong>Publishing / Deployment impact:</strong> Eddy's encrypted vault (<code>~/.eddy/secrets.json</code>) lives strictly on your local machine and is <strong>never</strong> committed or deployed with your project. When publishing to staging/production, configure the same environment variable keys in your hosting provider or CI/CD secret manager (e.g. Azure Key Vault, AWS Secrets Manager, GitHub Actions Secrets, Docker/Kubernetes).`
              }
            </div>
            <label class="field">
              <span>${d.editor.language === 'pt-BR' ? 'Templates de injeção por linguagem (uma por linha: linguagem = expressão)' : 'Per-language injection templates (one per line: language = expression)'}</span>
              <textarea id="cfg-secrets-templates" rows="7" style="font-family:var(--font-mono);font-size:12px">${escapeHtml(
                Object.entries(
                  d.secrets?.injectionTemplates || {
                    python: 'os.environ["{{KEY}}"]',
                    javascript: 'process.env.{{KEY}}',
                    typescript: 'process.env.{{KEY}}',
                    csharp: 'Environment.GetEnvironmentVariable("{{KEY}}")',
                    json: '"${secret:{{KEY}}}"',
                    powershell: '$env:{{KEY}}',
                    shell: '"${{KEY}}"',
                  },
                )
                  .map(([k, v]) => `${k} = ${v}`)
                  .join('\n'),
              )}</textarea>
            </label>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">Privacy &amp; Third-Party Telemetry Opt-Out</div>
          <div class="stv-card-body">
            ${(() => {
              const detectedTools = this.capabilities?.telemetryToolsDetected || [];
              const hasThirdPartyTools = detectedTools.length > 0;
              const hasClaudeCli = Boolean(this.capabilities?.aiClis?.some((c) => c.id === 'claude' && c.available));
              return `
                ${this.renderSwitchRow(
                  'cfg-privacy-thirdparty',
                  'Disable Third-Party Tool Telemetry (Scoped)',
                  hasThirdPartyTools
                    ? `Eddy itself collects zero data. Active for detected optional tools: ${escapeHtml(detectedTools.join(', '))}.`
                    : 'Eddy itself collects zero data. Inactive because no optional third-party tools with telemetry (.NET SDK, PowerShell 7, gh CLI, Gemini CLI) are installed on this machine.',
                  d.privacy?.disableThirdPartyTelemetry !== false,
                  hasThirdPartyTools
                    ? { badge: `${detectedTools.length} detected` }
                    : { disabled: true, badge: 'Inactive — no optional tools detected' },
                )}
                ${this.renderSwitchRow(
                  'cfg-privacy-aicli',
                  'Disable Telemetry in External AI CLIs (Opt-In)',
                  hasClaudeCli
                    ? 'Sets DISABLE_TELEMETRY=1, DISABLE_ERROR_REPORTING=1, and CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 when spawning Claude Code CLI (may disable remote feature flags).'
                    : 'Inactive — requires Claude Code CLI installed on your computer. Remains disabled until the dependency is present.',
                  d.privacy?.disableAiCliTelemetry === true,
                  hasClaudeCli
                    ? { badge: 'Claude CLI detected' }
                    : { disabled: true, badge: 'Inactive — requires Claude CLI' },
                )}
              `;
            })()}
          </div>
        </div>

        <div class="stv-card" style="margin-top:14px">
          <div class="stv-card-header">${d.editor.language === 'pt-BR' ? 'Atualizações' : 'Updates'}</div>
          <div class="stv-card-body">
            ${this.renderSwitchRow(
              'cfg-updates-auto',
              d.editor.language === 'pt-BR' ? 'Atualizar automaticamente ao abrir' : 'Update automatically on launch',
              d.editor.language === 'pt-BR'
                ? 'Verifica e aplica atualizações apenas ao abrir o Eddy (nunca com o editor aberto). Cria snapshot antes de atualizar.'
                : 'Checks and applies updates only when launching Eddy (never while open). Creates a snapshot before updating.',
              Boolean(d.updates?.autoUpdate),
            )}
            ${this.renderSwitchRow(
              'cfg-updates-check-enabled',
              d.editor.language === 'pt-BR' ? 'Verificar atualizações periodicamente (a cada 2h)' : 'Check for updates periodically (every 2h)',
              d.editor.language === 'pt-BR'
                ? 'Quando a atualização automática estiver desativada, exibe um aviso com opções Atualizar ou Ignorar (24h).'
                : 'When automatic updates are disabled, shows a toast with Update or Ignore (24h) options.',
              d.updates?.checkEnabled !== false,
            )}
            <div class="form-field" style="margin-top:10px">
              <label>${d.editor.language === 'pt-BR' ? 'Canal de Atualização' : 'Update Channel'}</label>
              <select id="cfg-updates-channel">
                <option value="stable" ${(d.updates?.channel || 'stable') === 'stable' ? 'selected' : ''}>${d.editor.language === 'pt-BR' ? 'Estável (Stable — recomendado)' : 'Stable (recommended)'}</option>
                <option value="beta" ${d.updates?.channel === 'beta' ? 'selected' : ''}>${d.editor.language === 'pt-BR' ? 'Avaliativo (Beta / Preview)' : 'Preview / Beta'}</option>
                <option value="dev" ${d.updates?.channel === 'dev' ? 'selected' : ''}>${d.editor.language === 'pt-BR' ? 'Em desenvolvimento (Dev / Canary)' : 'Development (Dev / Canary)'}</option>
              </select>
              ${
                d.updates?.channel === 'beta' || d.updates?.channel === 'dev'
                  ? `<div style="margin-top:6px;padding:7px 9px;border-radius:5px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);color:#fbbf24;font-size:11.5px">
                      ${
                        d.editor.language === 'pt-BR'
                          ? '⚠ Atenção: canais em teste (Beta/Dev) podem conter instabilidades e mudanças de comportamento.'
                          : '⚠ Warning: testing channels (Beta/Dev) may contain instability and breaking changes.'
                      }
                    </div>`
                  : ''
              }
            </div>
            <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
              <div>
                <div style="font-size:12.5px;font-weight:600">${d.editor.language === 'pt-BR' ? 'Editor de Texto Padrão (Windows)' : 'Default Text Editor (Windows)'}</div>
                <div style="font-size:11.5px;color:var(--fg-dim)">${d.editor.language === 'pt-BR' ? 'Abra as configurações do Windows para associar .txt, .md, .json e código ao Eddy.' : 'Open Windows Default Apps settings to associate .txt, .md, .json and code files with Eddy.'}</div>
              </div>
              <button type="button" class="btn" id="cfg-open-default-apps" style="height:26px;font-size:11.5px;padding:0 10px">${d.editor.language === 'pt-BR' ? 'Abrir Aplicativos Padrão' : 'Open Default Apps'}</button>
            </div>
          </div>
        </div>
      `;

      body.querySelector<HTMLButtonElement>('#cfg-open-default-apps')?.addEventListener('click', async () => {
        try {
          const token = new URLSearchParams(window.location.search).get('token') || '';
          const res = await fetch('/api/system/open-default-apps', {
            method: 'POST',
            headers: { 'X-Eddy-Token': token },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          this.onNotify(
            d.editor.language === 'pt-BR'
              ? 'Configurações de Aplicativos Padrão do Windows abertas.'
              : 'Opened Windows Default Apps settings.',
          );
        } catch (err) {
          this.onNotify(`Failed to open Default Apps: ${(err as Error).message}`);
        }
      });

      body.querySelectorAll<HTMLButtonElement>('[data-theme-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const picked = btn.dataset.themePick as ThemeId;
          d.editor.theme = picked;
          const hidden = body.querySelector('#cfg-theme') as HTMLInputElement | null;
          if (hidden) hidden.value = picked;
          body.querySelectorAll('.stv-theme-card').forEach((c) => {
            c.classList.toggle('active', (c as HTMLElement).dataset.themePick === picked);
          });
          this.markDirty(true);
        });
      });

      body.querySelectorAll('input, select').forEach((el) => {
        el.addEventListener('change', () => {
          this.collectCurrentTabIntoDraft();
          this.markDirty(true);
        });
      });
    } else if (this.activeTab === 'autocomplete') {
      const effectiveServers = this.getEffectiveServersList();
      const serversByLang = new Map<string, typeof effectiveServers>();
      for (const s of effectiveServers) {
        const list = serversByLang.get(s.languageId) || [];
        list.push(s);
        serversByLang.set(s.languageId, list);
      }

      const perLangRows = CONFIGURABLE_LANGUAGES.map((lang) => {
        const langCfg = d.autocomplete.languages[lang];
        const enabled = langCfg?.enabled !== false;
        const lspMode: LspActivationMode =
          langCfg?.lsp?.mode ||
          (langCfg?.lsp?.enabled === true
            ? 'on'
            : langCfg?.lsp?.enabled === false
              ? 'off'
              : d.autocomplete.defaultLspMode || 'auto');
        const langServers = serversByLang.get(lang) || [];
        const selectedServerId = langCfg?.lsp?.serverId || langServers[0]?.id || '';
        const detectedCount = langServers.filter((s) => s.detected).length;

        const serverSelectHtml =
          langServers.length > 0
            ? `<select class="ac-lsp-server" data-lang="${lang}" style="height:26px;font-size:11.5px;min-width:190px;max-width:230px">
                ${langServers
                  .map(
                    (s) =>
                      `<option value="${escapeAttr(s.id)}" ${s.id === selectedServerId ? 'selected' : ''}>${escapeHtml(s.name)} ${s.detected ? '(Installed)' : '(Not found)'}</option>`,
                  )
                  .join('')}
              </select>`
            : `<span style="font-size:11px;color:var(--fg-dim)">No LSP configured</span>`;

        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid rgba(255,255,255,0.05);flex-wrap:wrap">
            <label class="checkbox-row" style="min-width:140px;font-weight:500">
              <input type="checkbox" class="ac-lang-toggle" data-lang="${lang}" ${enabled ? 'checked' : ''} />
              <span>${escapeHtml(lang)}</span>
            </label>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <select class="ac-lsp-mode" data-lang="${lang}" style="height:26px;font-size:11.5px;width:96px">
                <option value="auto" ${lspMode === 'auto' ? 'selected' : ''}>LSP: Auto</option>
                <option value="on" ${lspMode === 'on' ? 'selected' : ''}>LSP: On</option>
                <option value="off" ${lspMode === 'off' ? 'selected' : ''}>LSP: Off</option>
              </select>
              ${serverSelectHtml}
              ${
                detectedCount > 0
                  ? `<span class="pill-tag" style="color:var(--success);border-color:rgba(152,195,121,0.35)">${detectedCount} ready</span>`
                  : ''
              }
            </div>
          </div>
        `;
      }).join('');

      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Autocomplete &amp; IntelliSense</h2>
            <p>Configure completion triggers, quick imports, per-language LSP activation, and custom snippets.</p>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">General Completion</div>
          <div class="stv-card-body">
            ${this.renderSwitchRow('ac-enabled', 'Enable Autocomplete', 'Show contextual IntelliSense suggestions from LSP and snippets.', d.autocomplete.enabled)}
            ${this.renderSwitchRow('ac-typing', 'Activate While Typing', 'Automatically open completion popup as you type (or trigger manually with Ctrl+Space).', d.autocomplete.activateOnTyping)}
            ${this.renderSwitchRow('ac-autoimport', 'Auto-Import on Completion Accept', 'Apply additionalTextEdits automatically; when off, press Ctrl+. for interactive Quick Import.', d.autocomplete.autoImportOnAccept)}
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="ac-default-lsp-mode">Default LSP Activation Mode</label>
                <div class="stv-row-desc">Behavior for languages without an explicit per-language override.</div>
              </div>
              <div class="stv-row-control">
                <select id="ac-default-lsp-mode">
                  <option value="auto" ${(d.autocomplete.defaultLspMode || 'auto') === 'auto' ? 'selected' : ''}>Auto (activate detected LSPs)</option>
                  <option value="off" ${d.autocomplete.defaultLspMode === 'off' ? 'selected' : ''}>Off (enable manually)</option>
                </select>
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label">Min Word Length / Max Suggestions</label>
                <div class="stv-row-desc">Minimum characters before matching and maximum popup items.</div>
              </div>
              <div class="stv-row-control">
                <input type="number" id="ac-minlen" min="1" max="6" value="${d.autocomplete.minWordLength}" title="Min word length" />
                <input type="number" id="ac-maxres" min="5" max="100" value="${d.autocomplete.maxResults}" title="Max suggestions" />
              </div>
            </div>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">
            <span>Per-Language IntelliSense &amp; Active LSP</span>
            <button type="button" class="btn" id="stv-go-lsp" style="height:24px;font-size:11px;padding:0 8px">Manage LSP Paths &rarr;</button>
          </div>
          <div class="stv-card-body padded" style="max-height:360px;overflow-y:auto">
            ${perLangRows}
          </div>
        </div>

        <details class="stv-details">
          <summary><span>Custom Snippets JSON (Advanced)</span><span style="font-size:11px;color:var(--fg-dim)">Click to expand</span></summary>
          <div class="stv-details-body">
            <div class="form-field full">
              <label>Snippets by language ID (e.g. "kivy", "csharp", "python", "powershell", or "*")</label>
              <textarea id="ac-snippets" style="min-height:140px;font-family:var(--font-mono)">${escapeHtml(JSON.stringify(d.autocomplete.customSnippets || {}, null, 2))}</textarea>
            </div>
          </div>
        </details>
      `;

      body.querySelector('#stv-go-lsp')?.addEventListener('click', () => {
        this.collectCurrentTabIntoDraft();
        this.activeTab = 'lsp';
        this.render();
      });
      body.querySelectorAll('input, select, textarea').forEach((el) => {
        el.addEventListener('change', () => {
          this.collectCurrentTabIntoDraft();
          this.markDirty();
        });
      });
    } else if (this.activeTab === 'lsp') {
      const detectedById = new Map(this.lspServers.map((s) => [s.id, s]));
      const rowsHtml = this.lspTableRows
        .map((row, idx) => {
          const det = detectedById.get(row.id);
          const isInstalled = Boolean(det && det.command === row.command && det.detected);
          const statusBadge = isInstalled
            ? `<span class="pill-tag" style="color:var(--success);border-color:rgba(152,195,121,0.4)" title="${escapeAttr(det?.resolvedPath || '')}">Installed</span>`
            : `<span class="pill-tag" title="${escapeAttr(row.installHint || 'Save & refresh to check path')}">Not found</span>`;

          return `
            <tr data-row-idx="${idx}">
              <td style="width:105px"><input type="text" class="lsp-row-lang" value="${escapeAttr(row.languageId)}" placeholder="csharp" /></td>
              <td style="width:155px"><input type="text" class="lsp-row-name" value="${escapeAttr(row.name)}" placeholder="Display Name" /></td>
              <td><input type="text" class="lsp-row-cmd" value="${escapeAttr(row.command)}" placeholder="command or C:\\path\\to\\lsp.exe" /></td>
              <td style="width:155px"><input type="text" class="lsp-row-args" value="${escapeAttr((row.args || []).join(' '))}" placeholder="--stdio" /></td>
              <td style="width:82px;text-align:center">${statusBadge}</td>
              <td style="width:34px;text-align:center">
                ${
                  row.builtIn
                    ? ''
                    : `<button type="button" class="icon-btn lsp-row-remove" data-idx="${idx}" title="Remove server" style="color:var(--danger)">✕</button>`
                }
              </td>
            </tr>
          `;
        })
        .join('');

      const guidedPlansHtml = this.lspInstallPlans
        .map((plan) => {
          const det = detectedById.get(plan.serverId);
          const isInstalled = Boolean(det?.detected);
          const isBusy = this.installingLspId === plan.serverId;
          const badge = isInstalled
            ? `<span class="pill-tag" style="color:var(--success);border-color:rgba(152,195,121,0.4)">Installed</span>`
            : plan.prerequisiteMet
              ? `<span class="pill-tag">Ready to Install</span>`
              : `<span class="pill-tag" style="opacity:0.75">Inactive — requires ${escapeHtml(plan.prerequisite)}</span>`;

          const actionBtn = isInstalled
            ? `<button type="button" class="btn" disabled style="height:26px;font-size:11px;opacity:0.7">Installed</button>`
            : !plan.prerequisiteMet
              ? `<button type="button" class="btn" disabled title="${escapeAttr(plan.prerequisiteDetail)}" style="height:26px;font-size:11px;opacity:0.6;cursor:not-allowed">Requires ${escapeHtml(plan.prerequisite)}</button>`
              : `<button type="button" class="btn btn-primary btn-lsp-guided-install" data-server-id="${escapeAttr(plan.serverId)}" ${this.installingLspId ? 'disabled' : ''} style="height:26px;font-size:11px">${isBusy ? 'Installing...' : 'Install'}</button>`;

          return `
            <div class="stv-row" style="${!isInstalled && !plan.prerequisiteMet ? 'opacity:0.68' : ''}">
              <div class="stv-row-info">
                <div class="stv-row-label">
                  ${escapeHtml(plan.name)} ${badge}
                </div>
                <div class="stv-row-desc">
                  ${escapeHtml(plan.description)}<br/>
                  <span style="font-size:11px;color:var(--fg-dim)">
                    <strong>Packages:</strong> <code>${escapeHtml(plan.packages.join(', '))}</code> &bull;
                    <strong>Target:</strong> <code>${escapeHtml(plan.installDir)}</code> &bull;
                    <strong>Prerequisite:</strong> ${escapeHtml(plan.prerequisiteDetail)}
                  </span>
                </div>
              </div>
              <div class="stv-row-control">${actionBtn}</div>
            </div>
          `;
        })
        .join('');

      const failureBannerHtml = this.lastLspFailure
        ? (() => {
            const f = this.lastLspFailure;
            const stepsHtml = f.manualSteps.map((s) => `<li>${escapeHtml(s)}</li>`).join('');
            const aiBtnHtml = f.canUseAiAssistant
              ? `<button type="button" class="btn btn-primary" id="btn-lsp-failure-ai" style="height:26px;font-size:11px">Buscar atualização com Agente de IA (${escapeHtml(f.detectedAiClis.map((c) => c.command).join('/'))})</button>`
              : `<span style="font-size:11px;color:var(--fg-dim)">Busca assistida por IA indisponível (nenhum CLI de agente de IA configurado neste computador).</span>`;
            return `
              <div class="stv-card" style="border-color:rgba(248,113,113,0.45);margin-bottom:16px">
                <div class="stv-card-header" style="color:var(--danger)">
                  <span>Falha ao instalar ${escapeHtml(f.toolName)} (${escapeHtml(f.errorCode || 'ERROR')})</span>
                  <button type="button" class="icon-btn" id="btn-lsp-failure-dismiss" title="Dismiss">✕</button>
                </div>
                <div class="stv-card-body padded" style="font-size:12px">
                  <p style="margin:0 0 8px">O download ou pacote pode estar temporariamente indisponível ou com URL/versão atualizada.</p>
                  <pre style="margin:0 0 10px;padding:8px;border-radius:6px;background:var(--bg-editor);overflow:auto;max-height:110px;font-size:11px">${escapeHtml(f.errorMessage)}</pre>
                  <div style="margin-bottom:8px"><strong>Como instalar manualmente ou buscar atualização:</strong><ul style="margin:4px 0 0;padding-left:18px">${stepsHtml}</ul></div>
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px">
                    <a class="btn" href="${escapeAttr(f.officialUrl)}" target="_blank" rel="noopener noreferrer" style="height:26px;font-size:11px;text-decoration:none">Abrir Página Oficial / Releases ↗</a>
                    ${aiBtnHtml}
                  </div>
                </div>
              </div>
            `;
          })()
        : '';

      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>LSP Servers</h2>
            <p>Install primary Language Servers (Python, C# / .NET, TypeScript / JavaScript) transparently into <code>~/.eddy/tools/lsp/</code> or configure any other LSP manually below.</p>
          </div>
          <button type="button" class="btn btn-primary" id="btn-lsp-add-row">${iconSvg('plus', 13)} Add Server</button>
        </div>

        ${failureBannerHtml}

        ${
          this.lspInstallPlans.length > 0
            ? `
              <div class="stv-card" style="margin-bottom:16px">
                <div class="stv-card-header">Guided Install — Primary Language Servers (Python, C#, TypeScript/JS)</div>
                <div class="stv-card-body">${guidedPlansHtml}</div>
              </div>
            `
            : ''
        }

        <div class="stv-card">
          <div class="stv-card-header">All Language Servers (Other Languages — Manual Configuration)</div>
          <div class="stv-card-body padded" style="overflow-x:auto">
            <table class="lsp-table">
              <thead>
                <tr>
                  <th>Language</th>
                  <th>Server Name</th>
                  <th>Executable / Path</th>
                  <th>Args</th>
                  <th style="text-align:center">Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody id="lsp-table-body">${rowsHtml}</tbody>
            </table>
          </div>
        </div>
      `;

      body.querySelectorAll<HTMLButtonElement>('.btn-lsp-guided-install').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const serverId = btn.dataset.serverId as InstallableLspId | undefined;
          if (!serverId) return;
          const plan = this.lspInstallPlans.find((p) => p.serverId === serverId);
          if (!plan) return;
          const confirmed = window.confirm(
            `Install ${plan.name}?\n\n` +
              `Packages: ${plan.packages.join(', ')}\n` +
              `Destination: ${plan.installDir}\n` +
              `Command: ${plan.commandPreview}\n\n` +
              `No files outside Eddy's tools folder will be modified.`,
          );
          if (!confirmed) return;

          this.installingLspId = serverId;
          this.lastLspFailure = null;
          this.render();
          try {
            const res = await api.installLsp(serverId);
            if (Array.isArray(res.servers)) this.lspServers = res.servers;
            if (Array.isArray(res.plans)) this.lspInstallPlans = res.plans;
            if (res.ok) {
              this.onNotify(`Installed ${plan.name} successfully.`);
            } else {
              this.lastLspFailure = res.failure || null;
              this.onNotify(`Failed to install ${plan.name}. See recovery options in Settings.`);
            }
          } catch (err) {
            this.onNotify(`LSP install error: ${(err as Error).message}`);
          } finally {
            this.installingLspId = null;
            this.render();
          }
        });
      });

      body.querySelector('#btn-lsp-failure-dismiss')?.addEventListener('click', () => {
        this.lastLspFailure = null;
        this.render();
      });

      body.querySelector('#btn-lsp-failure-ai')?.addEventListener('click', async () => {
        if (!this.lastLspFailure) return;
        const prompt = this.lastLspFailure.aiAssistantPrompt;
        try {
          await navigator.clipboard.writeText(prompt);
          this.onNotify('Prompt de busca copiado! Abrindo AI Chat (Ctrl+L) — cole para pesquisar com seu agente.');
        } catch {
          window.prompt('Copy this prompt into your configured AI Agent CLI:', prompt);
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }));
      });

      body.querySelector('#btn-lsp-add-row')!.addEventListener('click', () => {
        this.collectCurrentTabIntoDraft();
        this.lspTableRows.push({
          id: `custom-${Date.now().toString(36)}`,
          languageId: '',
          name: '',
          command: '',
          args: ['--stdio'],
          builtIn: false,
        });
        this.markDirty();
        this.render();
      });

      body.querySelectorAll<HTMLButtonElement>('.lsp-row-remove').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.collectCurrentTabIntoDraft();
          const idx = Number(btn.dataset.idx);
          if (!Number.isNaN(idx)) {
            this.lspTableRows.splice(idx, 1);
            this.markDirty();
            this.render();
          }
        });
      });

      body.querySelectorAll('input').forEach((el) => {
        el.addEventListener('change', () => {
          this.collectCurrentTabIntoDraft();
          this.markDirty();
        });
      });
    } else if (this.activeTab === 'debug' && this.hooks.renderDebugTab) {
      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Run &amp; Debug (DAP &amp; IIS)</h2>
            <p>Configure debug adapters, netcoredbg installation, IIS Express / Local IIS support, and exception handling.</p>
          </div>
        </div>
        <div id="stv-plugin-slot"></div>
      `;
      this.hooks.renderDebugTab(body.querySelector('#stv-plugin-slot') as HTMLElement, d, () => {
        this.markDirty();
      });
    } else if (this.activeTab === 'ai' && this.hooks.renderAiTab) {
      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>AI Chat, Agent &amp; MCP</h2>
            <p>Manage AI providers, CLI agents (Antigravity ACP, Claude Code, Gemini, Codex), encrypted keys, rules, and MCP servers.</p>
          </div>
        </div>
        <div id="stv-plugin-slot"></div>
      `;
      this.hooks.renderAiTab(body.querySelector('#stv-plugin-slot') as HTMLElement, d, () => {
        this.markDirty();
      });
    } else if (this.activeTab === 'plugins' && this.hooks.renderPluginsTab) {
      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Plugins &amp; Extensions</h2>
            <p>Create, install (folder, .zip, Git URL), configure, and remove full-stack plugins across Global and Workspace scopes.</p>
          </div>
        </div>
        <div id="stv-plugin-slot"></div>
      `;
      this.hooks.renderPluginsTab(body.querySelector('#stv-plugin-slot') as HTMLElement, d, () => {
        this.markDirty();
      });
    } else if (this.activeTab.startsWith('plugin:')) {
      const sec = (this.hooks.getPluginSettingsSections?.() || []).find((s) => s.fullTabId === this.activeTab);
      if (sec) {
        body.innerHTML = `
          <div class="stv-section-head">
            <div>
              <h2>${escapeHtml(sec.title)}</h2>
              <p>${escapeHtml(sec.description || `Settings provided by plugin "${sec.pluginId}".`)}</p>
            </div>
          </div>
          <div id="stv-plugin-slot"></div>
        `;
        sec.render(body.querySelector('#stv-plugin-slot') as HTMLElement, d, () => {
          this.markDirty();
        });
      } else {
        this.activeTab = 'plugins';
        this.render();
        return;
      }
    } else if (this.activeTab === 'browser') {
      const browserOptions = this.browsers
        .map(
          (b) =>
            `<option value="${escapeAttr(b.executable)}" ${d.browser.customExecutable === b.executable ? 'selected' : ''}>${escapeHtml(b.name)} (${escapeHtml(b.id)})</option>`,
        )
        .join('');

      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Browser Launch (<code>eddy .</code>)</h2>
            <p>Control how Eddy opens when launched from the command line.</p>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">Launch Behavior</div>
          <div class="stv-card-body">
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="br-mode">Launch Mode</label>
                <div class="stv-row-desc">Use OS default browser, launch a specific executable, or print URL only.</div>
              </div>
              <div class="stv-row-control">
                <select id="br-mode">
                  <option value="default" ${d.browser.mode === 'default' ? 'selected' : ''}>OS Default Browser</option>
                  <option value="custom" ${d.browser.mode === 'custom' ? 'selected' : ''}>Custom Executable</option>
                  <option value="none" ${d.browser.mode === 'none' ? 'selected' : ''}>Do Not Open (URL Only)</option>
                </select>
              </div>
            </div>
            ${this.renderSwitchRow('br-appmode', 'Dedicated App Window (--app)', 'Open Chromium browsers in frameless app mode to avoid browser shortcut clashes.', d.browser.appMode)}
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="br-detected">Detected Installed Browsers</label>
                <div class="stv-row-desc">Quickly fill the custom browser executable path.</div>
              </div>
              <div class="stv-row-control">
                <select id="br-detected">
                  <option value="">-- Pick detected browser --</option>
                  ${browserOptions}
                </select>
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="br-exe">Custom Executable Path / Alias</label>
                <div class="stv-row-desc">Alias (chrome, edge, brave, firefox) or full executable path.</div>
              </div>
              <div class="stv-row-control">
                <input type="text" id="br-exe" value="${escapeAttr(d.browser.customExecutable)}" placeholder="chrome or C:\\...\\chrome.exe" />
              </div>
            </div>
          </div>
        </div>

        <details class="stv-details">
          <summary><span>Profile &amp; Extra CLI Flags (Advanced)</span><span style="font-size:11px;color:var(--fg-dim)">Click to expand</span></summary>
          <div class="stv-details-body">
            <div class="form-grid">
              <div class="form-field full">
                <label>Isolated User Data Dir (optional)</label>
                <input type="text" id="br-datadir" value="${escapeAttr(d.browser.userDataDir)}" placeholder="e.g. C:\\Users\\...\\.eddy\\browser-profile" />
              </div>
              <div class="form-field full">
                <label>Extra Browser CLI Flags (space-separated)</label>
                <input type="text" id="br-args" value="${escapeAttr((d.browser.extraArgs || []).join(' '))}" placeholder="e.g. --new-window" />
              </div>
            </div>
          </div>
        </details>
      `;

      const detectedSelect = body.querySelector('#br-detected') as HTMLSelectElement;
      const exeInput = body.querySelector('#br-exe') as HTMLInputElement;
      const modeSelect = body.querySelector('#br-mode') as HTMLSelectElement;
      detectedSelect.addEventListener('change', () => {
        if (detectedSelect.value) {
          exeInput.value = detectedSelect.value;
          modeSelect.value = 'custom';
          this.collectCurrentTabIntoDraft();
          this.markDirty();
        }
      });
      body.querySelectorAll('input, select').forEach((el) => {
        el.addEventListener('change', () => {
          this.collectCurrentTabIntoDraft();
          this.markDirty();
        });
      });
    } else if (this.activeTab === 'terminal') {
      const shellOptions = [
        `<option value="auto" ${d.terminal.defaultShell === 'auto' ? 'selected' : ''}>Auto (first detected)</option>`,
        ...shells.map(
          (s) =>
            `<option value="${escapeAttr(s.id)}" ${d.terminal.defaultShell === s.id ? 'selected' : ''}>${escapeHtml(s.name)} — ${escapeHtml(s.path)}</option>`,
        ),
      ].join('');

      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Integrated Terminal</h2>
            <p>Configure default shell, PTY typography, scrollback buffer, and custom shell profiles.</p>
          </div>
        </div>

        <div class="stv-card">
          <div class="stv-card-header">Shell &amp; Appearance</div>
          <div class="stv-card-body">
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="term-shell">Default Shell</label>
                <div class="stv-row-desc">Shell launched when opening a new terminal tab (Ctrl+').</div>
              </div>
              <div class="stv-row-control">
                <select id="term-shell">${shellOptions}</select>
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="term-fontfamily">Terminal Font Family</label>
                <div class="stv-row-desc">Monospace font used in xterm.js sessions.</div>
              </div>
              <div class="stv-row-control">
                <input type="text" id="term-fontfamily" value="${escapeAttr(d.terminal.fontFamily)}" style="min-width:280px" />
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="term-fontsize">Font Size (px)</label>
                <div class="stv-row-desc">Terminal character size (10–24px).</div>
              </div>
              <div class="stv-row-control">
                <input type="number" id="term-fontsize" min="10" max="24" value="${d.terminal.fontSize}" />
              </div>
            </div>
            <div class="stv-row">
              <div class="stv-row-info">
                <label class="stv-row-label" for="term-scrollback">Scrollback Lines</label>
                <div class="stv-row-desc">Number of historical output lines retained in buffer.</div>
              </div>
              <div class="stv-row-control">
                <input type="number" id="term-scrollback" min="500" max="50000" value="${d.terminal.scrollback}" />
              </div>
            </div>
            ${this.renderSwitchRow('term-blink', 'Cursor Blink', 'Enable blinking terminal cursor.', d.terminal.cursorBlink)}
          </div>
        </div>

        <details class="stv-details">
          <summary><span>Custom Shell Profiles JSON (Advanced)</span><span style="font-size:11px;color:var(--fg-dim)">Click to expand</span></summary>
          <div class="stv-details-body">
            <div class="form-field full">
              <label>Array of <code>{ id, name, path, args }</code></label>
              <textarea id="term-custom" style="min-height:130px;font-family:var(--font-mono)">${escapeHtml(JSON.stringify(d.terminal.customProfiles || [], null, 2))}</textarea>
            </div>
          </div>
        </details>
      `;

      body.querySelectorAll('input, select, textarea').forEach((el) => {
        el.addEventListener('change', () => {
          this.collectCurrentTabIntoDraft();
          this.markDirty();
        });
      });
    } else if (this.activeTab === 'warnings') {
      const isPt = d.editor.language === 'pt-BR';
      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>${isPt ? 'Avisos' : 'Warnings'}</h2>
            <p>${isPt ? 'Inconsistências detectadas no config.json (chaves legadas de plugins, renomeadas ou não reconhecidas).' : 'Inconsistencies detected in config.json (legacy plugin keys, renamed, or unrecognized keys).'}</p>
          </div>
        </div>
        <div id="stv-warnings-host"></div>
      `;
      const host = body.querySelector<HTMLElement>('#stv-warnings-host');
      if (host) {
        const token = new URLSearchParams(window.location.search).get('token') || '';
        void renderWarningsSettingsTab(host, {
          getToken: () => token,
          language: isPt ? 'pt-BR' : 'en',
          onNotify: (msg) => this.onNotify(msg),
        });
      }
    } else if (this.activeTab === 'docs') {
      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Documentations</h2>
            <p>Todas as documentações do núcleo <strong>Editor</strong> e dos <strong>Plugins</strong> instalados. Também disponível para IAs via <code>/eddydoc</code> e pelo CLI <code>eddy doc</code>.</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <input type="text" id="stv-docs-filter" placeholder="${d.editor.language === 'pt-BR' ? 'Filtrar documentações...' : 'Filter documentation...'}" style="padding:5px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-app);color:var(--fg);font-size:12px;width:220px" />
          </div>
        </div>
        <div id="stv-docs-sections" style="display:flex;flex-direction:column;gap:14px">
          <div class="stv-card"><div class="stv-card-body padded">${d.editor.language === 'pt-BR' ? 'Carregando documentações...' : 'Loading documentation...'}</div></div>
        </div>
        <div id="stv-docs-reader" class="stv-card hidden" style="margin-top:14px">
          <div class="stv-card-body padded">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;gap:8px">
              <strong id="stv-docs-reader-title" style="font-size:13.5px"></strong>
              <div style="display:flex;gap:6px">
                <button type="button" class="btn-secondary" id="stv-docs-copy-cmd" title="${d.editor.language === 'pt-BR' ? 'Copiar comando /eddydoc' : 'Copy /eddydoc command'}">${d.editor.language === 'pt-BR' ? 'Copiar /eddydoc' : 'Copy /eddydoc'}</button>
                <button type="button" class="btn-secondary" id="stv-docs-reader-close">${d.editor.language === 'pt-BR' ? 'Fechar' : 'Close'}</button>
              </div>
            </div>
            <pre id="stv-docs-reader-body" style="max-height:420px;overflow:auto;padding:12px;border-radius:6px;background:var(--bg-app);border:1px solid var(--border);font-family:var(--font-mono);font-size:12px;line-height:1.5;white-space:pre-wrap"></pre>
          </div>
        </div>
      `;

      const sectionsEl = body.querySelector<HTMLElement>('#stv-docs-sections')!;
      const readerEl = body.querySelector<HTMLElement>('#stv-docs-reader')!;
      const readerTitleEl = body.querySelector<HTMLElement>('#stv-docs-reader-title')!;
      const readerBodyEl = body.querySelector<HTMLElement>('#stv-docs-reader-body')!;
      const filterEl = body.querySelector<HTMLInputElement>('#stv-docs-filter')!;
      let currentDocId = '';

      type DocItem = { id: string; title: string; relPath: string; summary: string; sizeBytes: number };
      type DocSec = { id: string; title: string; kind: 'editor' | 'plugin'; pluginId?: string; pluginVersion?: string; description?: string; docs: DocItem[] };
      let loadedSections: DocSec[] = [];

      const renderDocSections = (q = '') => {
        const needle = q.trim().toLowerCase();
        const html = loadedSections
          .map((sec) => {
            const matchedDocs = sec.docs.filter(
              (d) =>
                !needle ||
                d.title.toLowerCase().includes(needle) ||
                d.relPath.toLowerCase().includes(needle) ||
                d.summary.toLowerCase().includes(needle) ||
                sec.title.toLowerCase().includes(needle),
            );
            if (matchedDocs.length === 0) return '';
            const badge =
              sec.kind === 'editor'
                ? '<span class="stv-badge">Core</span>'
                : `<span class="stv-badge">Plugin${sec.pluginVersion ? ` v${escapeHtml(sec.pluginVersion)}` : ''}</span>`;
            return `
              <div class="stv-card">
                <div class="stv-card-head" style="padding:10px 14px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:8px">
                  <div>
                    <strong style="font-size:13.5px">${escapeHtml(sec.title)}</strong> ${badge}
                    ${sec.description ? `<div style="font-size:11.5px;color:var(--fg-muted);margin-top:2px">${escapeHtml(sec.description)}</div>` : ''}
                  </div>
                  <span style="font-size:11px;color:var(--fg-muted)">${matchedDocs.length} doc(s)</span>
                </div>
                <div class="stv-card-body">
                  ${matchedDocs
                    .map(
                      (d) => `
                        <div class="stv-row" style="cursor:pointer" data-doc-id="${escapeAttr(d.id)}">
                          <div class="stv-row-info">
                            <div class="stv-row-label">${escapeHtml(d.title)}</div>
                            <div class="stv-row-desc"><code>${escapeHtml(d.relPath)}</code>${d.summary ? ` — ${escapeHtml(d.summary)}` : ''}</div>
                          </div>
                          <div class="stv-row-control">
                            <button type="button" class="btn-secondary" data-doc-open="${escapeAttr(d.id)}">Visualizar</button>
                          </div>
                        </div>
                      `,
                    )
                    .join('')}
                </div>
              </div>
            `;
          })
          .filter(Boolean)
          .join('');

        sectionsEl.innerHTML =
          html ||
          `<div class="stv-card"><div class="stv-card-body padded">${d.editor.language === 'pt-BR' ? 'Nenhuma documentação encontrada.' : 'No documentation found.'}</div></div>`;

        sectionsEl.querySelectorAll<HTMLElement>('[data-doc-id]').forEach((row) => {
          row.addEventListener('click', async () => {
            const docId = row.dataset.docId;
            if (!docId) return;
            try {
              const token = new URLSearchParams(window.location.search).get('token') || window.sessionStorage.getItem('eddy.sessionToken') || '';
              const res = await fetch(`/api/docs/content?id=${encodeURIComponent(docId)}`, {
                headers: token ? { 'X-Eddy-Token': token } : {},
              });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const data = (await res.json()) as { doc: DocItem; content: string };
              currentDocId = data.doc.id;
              readerTitleEl.textContent = `${data.doc.title} (${data.doc.relPath})`;
              readerBodyEl.textContent = data.content;
              readerEl.classList.remove('hidden');
              readerEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } catch (err) {
              this.onNotify(`Failed to load doc: ${(err as Error).message}`);
            }
          });
        });
      };

      filterEl.addEventListener('input', () => renderDocSections(filterEl.value));
      body.querySelector('#stv-docs-reader-close')?.addEventListener('click', () => {
        readerEl.classList.add('hidden');
      });
      body.querySelector('#stv-docs-copy-cmd')?.addEventListener('click', () => {
        if (!currentDocId) return;
        void navigator.clipboard.writeText(`/eddydoc ${currentDocId}`);
        this.onNotify(`Copiado: /eddydoc ${currentDocId}`);
      });

      void (async () => {
        try {
          const token = new URLSearchParams(window.location.search).get('token') || window.sessionStorage.getItem('eddy.sessionToken') || '';
          const res = await fetch('/api/docs', {
            headers: token ? { 'X-Eddy-Token': token } : {},
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = (await res.json()) as { sections: DocSec[] };
          loadedSections = data.sections || [];
          renderDocSections('');
        } catch (err) {
          sectionsEl.innerHTML = `<div class="stv-card"><div class="stv-card-body padded">Erro ao carregar documentações: ${escapeHtml((err as Error).message)}</div></div>`;
        }
      })();
    } else if (this.activeTab === 'json') {
      body.innerHTML = `
        <div class="stv-section-head">
          <div>
            <h2>Raw JSON (<code>${this.scope}</code>)</h2>
            <p>Direct view of <code>${escapeHtml(activePathLabel)}</code>. Secrets are automatically stripped and stored encrypted in <code>~/.eddy/secrets.json</code>.</p>
          </div>
        </div>
        <div class="stv-card">
          <div class="stv-card-body padded">
            <textarea id="cfg-raw-json" style="min-height:460px;font-family:var(--font-mono);font-size:12.5px;line-height:1.55">${escapeHtml(this.rawJsonText)}</textarea>
          </div>
        </div>
      `;
      body.querySelector('#cfg-raw-json')?.addEventListener('input', () => {
        this.rawJsonText = (body.querySelector('#cfg-raw-json') as HTMLTextAreaElement).value;
        this.setDirty(true);
      });
    }

    // Bind Header & Navigation events
    const searchInput = this.host.querySelector('#stv-search-input') as HTMLInputElement;
    searchInput.addEventListener('input', () => {
      const caret = searchInput.selectionStart ?? searchInput.value.length;
      if (!this.searchQuery) this.collectCurrentTabIntoDraft();
      this.searchQuery = searchInput.value;
      this.render();
      const refreshed = this.host.querySelector('#stv-search-input') as HTMLInputElement | null;
      if (refreshed) {
        refreshed.focus();
        refreshed.setSelectionRange(caret, caret);
      }
    });

    this.host.querySelector('#stv-search-clear')?.addEventListener('click', () => {
      this.searchQuery = '';
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('[data-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextScope = btn.dataset.scope as 'global' | 'workspace';
        if (nextScope === this.scope) return;
        this.collectCurrentTabIntoDraft();
        this.scope = nextScope;
        if (!this.dirty) {
          this.syncRawJsonFromScope();
        }
        this.render();
      });
    });

    this.host.querySelector('#stv-btn-toggle-json')?.addEventListener('click', () => {
      if (!this.collectCurrentTabIntoDraft()) return;
      this.searchQuery = '';
      if (this.activeTab === 'json') {
        this.activeTab = this.lastNonJsonTab;
      } else {
        this.lastNonJsonTab = this.activeTab;
        this.rawJsonText = JSON.stringify(this.draft, null, 2);
        this.activeTab = 'json';
      }
      this.render();
    });

    this.host.querySelectorAll<HTMLButtonElement>('.stv-nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.searchQuery && !this.collectCurrentTabIntoDraft()) return;
        this.searchQuery = '';
        this.activeTab = btn.dataset.tab as SettingsTab;
        if (this.activeTab !== 'json') this.lastNonJsonTab = this.activeTab;
        else this.rawJsonText = JSON.stringify(this.draft, null, 2);
        this.render();
      });
    });

    this.host.querySelector('#btn-save-settings')?.addEventListener('click', () => void this.save());
    this.host.querySelector('#btn-discard-settings')?.addEventListener('click', () => this.discard());
  }

  public discard() {
    if (!this.baselineConfig) return;
    this.draft = JSON.parse(JSON.stringify(this.baselineConfig)) as EddyConfig;
    store.set({ config: JSON.parse(JSON.stringify(this.baselineConfig)) as EddyConfig });
    this.syncRawJsonFromScope();
    this.setDirty(false);
    this.render();
    this.onNotify('Discarded unsaved settings changes.');
  }

  private collectCurrentTabIntoDraft(): boolean {
    if (!this.draft || this.searchQuery.trim()) return true;
    const d = this.draft;
    const q = <T extends HTMLElement>(sel: string) => this.host.querySelector(sel) as T | null;

    if (this.activeTab === 'editor') {
      const langVal = (q<HTMLSelectElement>('#cfg-language')?.value || d.editor.language || 'en') as UiLanguage;
      d.editor.language = langVal;
      setUiLanguage(langVal);
      d.editor.theme = (q<HTMLInputElement>('#cfg-theme')?.value || d.editor.theme) as ThemeId;
      d.editor.fontSize = Number(q<HTMLInputElement>('#cfg-fontsize')?.value) || d.editor.fontSize;
      d.editor.fontFamily = q<HTMLInputElement>('#cfg-fontfamily')?.value || d.editor.fontFamily;
      d.editor.lineHeight = Number(q<HTMLInputElement>('#cfg-lineheight')?.value) || d.editor.lineHeight;
      d.editor.tabSize = Number(q<HTMLInputElement>('#cfg-tabsize')?.value) || d.editor.tabSize;
      d.editor.wordWrap = Boolean(q<HTMLInputElement>('#cfg-wordwrap')?.checked);
      d.editor.lineNumbers = Boolean(q<HTMLInputElement>('#cfg-linenumbers')?.checked);
      d.editor.codeFolding = Boolean(q<HTMLInputElement>('#cfg-folding')?.checked);
      d.editor.highlightActiveLine = Boolean(q<HTMLInputElement>('#cfg-activeline')?.checked);
      d.editor.bracketMatching = Boolean(q<HTMLInputElement>('#cfg-brackets')?.checked);
      d.editor.previewTabs = Boolean(q<HTMLInputElement>('#cfg-previewtabs')?.checked);
      d.editor.stickyScroll = Boolean(q<HTMLInputElement>('#cfg-stickyscroll')?.checked);
      d.editor.readOnlyByDefault = Boolean(q<HTMLInputElement>('#cfg-readonly')?.checked);
      d.explorer.showHidden = Boolean(q<HTMLInputElement>('#cfg-showhidden')?.checked);
      d.explorer.hideCommonDotPaths = Boolean(q<HTMLInputElement>('#cfg-hide-common-dotpaths')?.checked);
      const extraHiddenRaw = q<HTMLInputElement>('#cfg-extra-hidden-paths')?.value ?? '';
      d.explorer.extraHiddenPaths = extraHiddenRaw
        .split(/[,\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      d.explorer.respectGitignore = Boolean(q<HTMLInputElement>('#cfg-gitignore')?.checked);
      d.server.shutdownOnClose = Boolean(q<HTMLInputElement>('#cfg-shutdown-close')?.checked);
      const templatesRaw = q<HTMLTextAreaElement>('#cfg-secrets-templates')?.value;
      if (typeof templatesRaw === 'string') {
        const parsedTemplates: Record<string, string> = {};
        for (const line of templatesRaw.split(/\r?\n/)) {
          const eq = line.indexOf('=');
          if (eq <= 0) continue;
          const lang = line.slice(0, eq).trim().toLowerCase();
          const expr = line.slice(eq + 1).trim();
          if (lang && expr) parsedTemplates[lang] = expr;
        }
        d.secrets = { injectionTemplates: parsedTemplates };
      }
      const thirdPartyEl = q<HTMLInputElement>('#cfg-privacy-thirdparty');
      const aiCliEl = q<HTMLInputElement>('#cfg-privacy-aicli');
      d.privacy = {
        disableThirdPartyTelemetry:
          thirdPartyEl && !thirdPartyEl.disabled
            ? Boolean(thirdPartyEl.checked)
            : d.privacy?.disableThirdPartyTelemetry !== false,
        disableAiCliTelemetry:
          aiCliEl && !aiCliEl.disabled
            ? Boolean(aiCliEl.checked)
            : d.privacy?.disableAiCliTelemetry === true,
      };
      const chVal = (q<HTMLSelectElement>('#cfg-updates-channel')?.value || d.updates?.channel || 'stable') as UpdateChannel;
      d.updates = {
        autoUpdate: Boolean(q<HTMLInputElement>('#cfg-updates-auto')?.checked),
        checkEnabled: q<HTMLInputElement>('#cfg-updates-check-enabled')
          ? Boolean(q<HTMLInputElement>('#cfg-updates-check-enabled')?.checked)
          : d.updates?.checkEnabled !== false,
        channel: chVal === 'beta' || chVal === 'dev' ? chVal : 'stable',
        checkIntervalMinutes: d.updates?.checkIntervalMinutes || 120,
      };
    } else if (this.activeTab === 'autocomplete') {
      d.autocomplete.enabled = Boolean(q<HTMLInputElement>('#ac-enabled')?.checked);
      d.autocomplete.activateOnTyping = Boolean(q<HTMLInputElement>('#ac-typing')?.checked);
      d.autocomplete.autoImportOnAccept = Boolean(q<HTMLInputElement>('#ac-autoimport')?.checked);
      d.autocomplete.defaultLspMode = (q<HTMLSelectElement>('#ac-default-lsp-mode')?.value || 'auto') as LspActivationMode;
      d.autocomplete.minWordLength = Number(q<HTMLInputElement>('#ac-minlen')?.value) || 2;
      d.autocomplete.maxResults = Number(q<HTMLInputElement>('#ac-maxres')?.value) || 40;

      this.host.querySelectorAll<HTMLInputElement>('.ac-lang-toggle').forEach((cb) => {
        const lang = cb.dataset.lang!;
        const modeSel = this.host.querySelector<HTMLSelectElement>(`.ac-lsp-mode[data-lang="${CSS.escape(lang)}"]`);
        const serverSel = this.host.querySelector<HTMLSelectElement>(`.ac-lsp-server[data-lang="${CSS.escape(lang)}"]`);
        const prevLang = d.autocomplete.languages[lang] || {};
        const prevLsp = { ...(prevLang.lsp || {}) };
        delete prevLsp.enabled;
        d.autocomplete.languages[lang] = {
          ...prevLang,
          enabled: cb.checked,
          lsp: {
            ...prevLsp,
            mode: (modeSel?.value || 'auto') as LspActivationMode,
            serverId: serverSel?.value || undefined,
          },
        };
      });

      const rawSnip = q<HTMLTextAreaElement>('#ac-snippets')?.value.trim();
      if (rawSnip !== undefined && rawSnip !== '') {
        try {
          d.autocomplete.customSnippets = JSON.parse(rawSnip);
        } catch (err) {
          this.onNotify(`Invalid custom snippets JSON: ${(err as Error).message}`);
          return false;
        }
      }
    } else if (this.activeTab === 'lsp') {
      const rows = this.host.querySelectorAll<HTMLTableRowElement>('#lsp-table-body tr');
      const nextRows: LspServerDefinition[] = [];
      rows.forEach((tr) => {
        const idx = Number(tr.dataset.rowIdx);
        const orig = this.lspTableRows[idx];
        const languageId = (tr.querySelector<HTMLInputElement>('.lsp-row-lang')?.value || '').trim().toLowerCase();
        const name = (tr.querySelector<HTMLInputElement>('.lsp-row-name')?.value || '').trim();
        const command = (tr.querySelector<HTMLInputElement>('.lsp-row-cmd')?.value || '').trim();
        const argsRaw = (tr.querySelector<HTMLInputElement>('.lsp-row-args')?.value || '').trim();
        const args = argsRaw ? argsRaw.split(/\s+/) : [];

        if (!languageId && !command) return;
        nextRows.push({
          id: orig?.id || `custom-${Date.now().toString(36)}-${idx}`,
          languageId,
          name: name || command || languageId,
          command,
          args,
          builtIn: orig?.builtIn,
          installHint: orig?.installHint,
        });
      });
      this.lspTableRows = nextRows;
      d.lsp = {
        servers: nextRows.filter((r) => r.languageId && r.command),
      };
    } else if (this.activeTab === 'browser') {
      d.browser.mode = (q<HTMLSelectElement>('#br-mode')?.value || 'default') as EddyConfig['browser']['mode'];
      d.browser.customExecutable = q<HTMLInputElement>('#br-exe')?.value.trim() || '';
      d.browser.appMode = Boolean(q<HTMLInputElement>('#br-appmode')?.checked);
      d.browser.userDataDir = q<HTMLInputElement>('#br-datadir')?.value.trim() || '';
      const rawArgs = q<HTMLInputElement>('#br-args')?.value.trim() || '';
      d.browser.extraArgs = rawArgs ? rawArgs.split(/\s+/) : [];
    } else if (this.activeTab === 'terminal') {
      d.terminal.defaultShell = q<HTMLSelectElement>('#term-shell')?.value || 'auto';
      d.terminal.fontSize = Number(q<HTMLInputElement>('#term-fontsize')?.value) || 13;
      d.terminal.scrollback = Number(q<HTMLInputElement>('#term-scrollback')?.value) || 5000;
      d.terminal.fontFamily = q<HTMLInputElement>('#term-fontfamily')?.value || d.terminal.fontFamily;
      d.terminal.cursorBlink = Boolean(q<HTMLInputElement>('#term-blink')?.checked);
      const rawProfiles = q<HTMLTextAreaElement>('#term-custom')?.value.trim();
      if (rawProfiles !== undefined && rawProfiles !== '') {
        try {
          d.terminal.customProfiles = JSON.parse(rawProfiles);
        } catch (err) {
          this.onNotify(`Invalid custom shell profiles JSON: ${(err as Error).message}`);
          return false;
        }
      }
    } else if (this.activeTab === 'json') {
      const raw = q<HTMLTextAreaElement>('#cfg-raw-json')?.value || '{}';
      this.rawJsonText = raw;
      try {
        this.draft = JSON.parse(raw) as EddyConfig;
      } catch (err) {
        this.onNotify(`Invalid JSON: ${(err as Error).message}`);
        return false;
      }
    }

    return true;
  }

  public async save(): Promise<boolean> {
    if (!this.collectCurrentTabIntoDraft() || !this.draft) return false;
    try {
      const resp = await api.saveConfig(this.scope, this.draft as unknown as Record<string, unknown>);
      this.baselineConfig = JSON.parse(JSON.stringify(resp.config)) as EddyConfig;
      this.draft = JSON.parse(JSON.stringify(resp.config)) as EddyConfig;
      this.lspServers = resp.lspServers;
      store.set({
        config: resp.config,
        shells: resp.shells,
        lspServers: resp.lspServers,
      });
      this.setDirty(false);
      this.onNotify(`Saved ${this.scope} settings`);
      this.hooks.onConfigSaved?.(resp.config, resp.debugAdapters, resp.aiProfiles);
      this.render();
      return true;
    } catch (err) {
      this.onNotify(`Failed to save settings: ${(err as Error).message}`);
      return false;
    }
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;');
}
