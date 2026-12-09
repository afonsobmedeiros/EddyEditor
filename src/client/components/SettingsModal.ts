import type {
  AiProfileStatus,
  DetectedDebugAdapter,
  DetectedLspServer,
  EddyConfig,
  LspActivationMode,
  LspServerDefinition,
  ThemeId,
} from '../../shared/types.js';
import { api, type DetectedBrowserInfo } from '../api.js';
import { CONFIGURABLE_LANGUAGES } from '../editor/autocomplete.js';
import { store } from '../state.js';

export type SettingsTab = 'editor' | 'autocomplete' | 'lsp' | 'debug' | 'ai' | 'jira' | 'browser' | 'terminal' | 'json';

export interface SettingsModalHooks {
  renderDebugTab?: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  renderAiTab?: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  renderJiraTab?: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  onConfigSaved?: (
    config: EddyConfig,
    debugAdapters?: DetectedDebugAdapter[],
    aiProfiles?: AiProfileStatus[],
  ) => void;
}

export class SettingsModal {
  private backdrop: HTMLElement;
  private onNotify: (msg: string) => void;
  private hooks: SettingsModalHooks;
  private activeTab: SettingsTab = 'editor';
  private scope: 'global' | 'workspace' = 'global';
  private draft: EddyConfig | null = null;
  private browsers: DetectedBrowserInfo[] = [];
  private lspServers: DetectedLspServer[] = [];
  private lspTableRows: LspServerDefinition[] = [];
  private configPaths = { global: '', workspace: '' };
  private rawJsonText = '';

  constructor(backdrop: HTMLElement, onNotify: (msg: string) => void, hooks: SettingsModalHooks = {}) {
    this.backdrop = backdrop;
    this.onNotify = onNotify;
    this.hooks = hooks;
  }

  public async open(initialTab?: SettingsTab) {
    if (initialTab) this.activeTab = initialTab;

    const [cfgResp, browserResp, lspResp] = await Promise.all([
      api.getConfig(),
      api.getBrowsers().catch(() => ({ browsers: [] })),
      api.getLspServers().catch(() => ({ servers: [] })),
    ]);

    this.draft = JSON.parse(JSON.stringify(cfgResp.merged)) as EddyConfig;
    if (!this.draft.lsp) this.draft.lsp = { servers: [] };
    this.configPaths = cfgResp.paths;
    this.browsers = browserResp.browsers;
    this.lspServers = lspResp.servers;

    // Populate editable LSP table from detected catalog (built-ins + user overrides/custom rows)
    this.lspTableRows = this.lspServers.map((s) => ({
      id: s.id,
      languageId: s.languageId,
      name: s.name,
      command: s.command,
      args: [...s.args],
      builtIn: s.builtIn,
      installHint: s.installHint,
    }));

    this.rawJsonText = JSON.stringify(
      this.scope === 'global' ? cfgResp.global : cfgResp.workspace,
      null,
      2,
    );
    if (this.rawJsonText === '{}') {
      this.rawJsonText = JSON.stringify(this.draft, null, 2);
    }

    this.backdrop.classList.remove('hidden');
    this.render();
  }

  public close() {
    this.backdrop.classList.add('hidden');
    this.backdrop.innerHTML = '';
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

  private render() {
    if (!this.draft) return;
    const d = this.draft;
    const shells = store.get().shells;

    this.backdrop.innerHTML = `
      <div class="modal-card" id="settings-card" style="width:min(880px, 94vw)">
        <div class="modal-header">
          <span>Eddy Settings</span>
          <div style="display:flex;align-items:center;gap:8px">
            <select id="settings-scope" style="height:26px;font-size:12px;padding:0 6px">
              <option value="global" ${this.scope === 'global' ? 'selected' : ''}>Global (~/.eddy/config.json)</option>
              <option value="workspace" ${this.scope === 'workspace' ? 'selected' : ''}>Workspace (.eddy/config.json)</option>
            </select>
            <button class="icon-btn" id="btn-close-settings">✕</button>
          </div>
        </div>

        <div class="settings-tabs">
          <button class="settings-tab-btn ${this.activeTab === 'editor' ? 'active' : ''}" data-tab="editor">Editor & Reading</button>
          <button class="settings-tab-btn ${this.activeTab === 'autocomplete' ? 'active' : ''}" data-tab="autocomplete">Autocomplete</button>
          <button class="settings-tab-btn ${this.activeTab === 'lsp' ? 'active' : ''}" data-tab="lsp">LSP Servers</button>
          ${this.hooks.renderDebugTab ? `<button class="settings-tab-btn ${this.activeTab === 'debug' ? 'active' : ''}" data-tab="debug">Debug</button>` : ''}
          ${this.hooks.renderAiTab ? `<button class="settings-tab-btn ${this.activeTab === 'ai' ? 'active' : ''}" data-tab="ai">AI Chat</button>` : ''}
          ${this.hooks.renderJiraTab ? `<button class="settings-tab-btn ${this.activeTab === 'jira' ? 'active' : ''}" data-tab="jira">Jira</button>` : ''}
          <button class="settings-tab-btn ${this.activeTab === 'browser' ? 'active' : ''}" data-tab="browser">Browser (eddy .)</button>
          <button class="settings-tab-btn ${this.activeTab === 'terminal' ? 'active' : ''}" data-tab="terminal">Terminal</button>
          <button class="settings-tab-btn ${this.activeTab === 'json' ? 'active' : ''}" data-tab="json">Raw JSON</button>
        </div>

        <div class="modal-body" id="settings-body"></div>

        <div class="modal-footer">
          <span style="font-size:11px;color:var(--fg-muted);font-family:var(--font-mono)">
            ${this.scope === 'global' ? this.configPaths.global : this.configPaths.workspace}
          </span>
          <div style="display:flex;gap:8px">
            <button class="btn" id="btn-cancel-settings">Cancel</button>
            <button class="btn btn-primary" id="btn-save-settings">Save & Apply</button>
          </div>
        </div>
      </div>
    `;

    const body = this.backdrop.querySelector('#settings-body') as HTMLElement;

    if (this.activeTab === 'editor') {
      body.innerHTML = `
        <div class="form-grid">
          <div class="form-field">
            <label>Theme</label>
            <select id="cfg-theme">
              <option value="eddy-dark" ${d.editor.theme === 'eddy-dark' ? 'selected' : ''}>Eddy Dark (Zed-inspired)</option>
              <option value="monokai" ${d.editor.theme === 'monokai' ? 'selected' : ''}>Monokai (Sublime)</option>
              <option value="vscode-dark" ${d.editor.theme === 'vscode-dark' ? 'selected' : ''}>VS Dark+</option>
              <option value="eddy-light" ${d.editor.theme === 'eddy-light' ? 'selected' : ''}>Eddy Light</option>
            </select>
          </div>
          <div class="form-field">
            <label>Font Size (px)</label>
            <input type="number" id="cfg-fontsize" min="10" max="28" value="${d.editor.fontSize}" />
          </div>
          <div class="form-field full">
            <label>Editor Font Family</label>
            <input type="text" id="cfg-fontfamily" value="${escapeAttr(d.editor.fontFamily)}" />
          </div>
          <div class="form-field">
            <label>Line Height</label>
            <input type="number" id="cfg-lineheight" min="1.1" max="2.4" step="0.05" value="${d.editor.lineHeight}" />
          </div>
          <div class="form-field">
            <label>Tab Size</label>
            <input type="number" id="cfg-tabsize" min="2" max="8" value="${d.editor.tabSize}" />
          </div>
          <label class="checkbox-row"><input type="checkbox" id="cfg-wordwrap" ${d.editor.wordWrap ? 'checked' : ''} /> Word Wrap</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-linenumbers" ${d.editor.lineNumbers ? 'checked' : ''} /> Show Line Numbers</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-folding" ${d.editor.codeFolding ? 'checked' : ''} /> Code Folding</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-activeline" ${d.editor.highlightActiveLine ? 'checked' : ''} /> Highlight Active Line</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-brackets" ${d.editor.bracketMatching ? 'checked' : ''} /> Bracket Matching</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-previewtabs" ${d.editor.previewTabs ? 'checked' : ''} /> Preview Tabs on Single Click</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-stickyscroll" ${d.editor.stickyScroll ? 'checked' : ''} /> Sticky Scroll (Pin Enclosing Class/Function)</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-readonly" ${d.editor.readOnlyByDefault ? 'checked' : ''} /> Open Files Read-Only by Default</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-showhidden" ${d.explorer.showHidden ? 'checked' : ''} /> Explorer: Show Hidden Files</label>
          <label class="checkbox-row"><input type="checkbox" id="cfg-gitignore" ${d.explorer.respectGitignore ? 'checked' : ''} /> Explorer: Respect .gitignore</label>
        </div>
      `;
    } else if (this.activeTab === 'autocomplete') {
      const effectiveServers = this.getEffectiveServersList();

      // Include any custom language IDs added by the user in LSP Servers tab
      const allLangIds = Array.from(
        new Set([...CONFIGURABLE_LANGUAGES, ...effectiveServers.map((s) => s.languageId)]),
      );

      const perLangRows = allLangIds
        .map((lang) => {
          const langCfg = d.autocomplete.languages?.[lang];
          const acEnabled = langCfg?.enabled ?? true;
          const lspMode: LspActivationMode =
            langCfg?.lsp?.mode ??
            (typeof langCfg?.lsp?.enabled === 'boolean'
              ? langCfg.lsp.enabled
                ? 'on'
                : 'off'
              : d.autocomplete.defaultLspMode || 'auto');

          const serversForLang = effectiveServers.filter((s) => s.languageId === lang);
          const installedServers = serversForLang.filter((s) => s.detected);
          const selectedId = langCfg?.lsp?.serverId || '';

          let serverSelectHtml: string;
          if (installedServers.length > 0) {
            const opts = [
              `<option value="" ${!selectedId ? 'selected' : ''}>Auto (${escapeHtml(installedServers[0].name)})</option>`,
              ...installedServers.map(
                (s) =>
                  `<option value="${escapeAttr(s.id)}" ${selectedId === s.id ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.command)})</option>`,
              ),
            ].join('');
            serverSelectHtml = `<select class="ac-lsp-server" data-lang="${escapeAttr(lang)}" style="height:26px;font-size:12px;width:100%">${opts}</select>`;
          } else if (serversForLang.length > 0) {
            serverSelectHtml = `<span style="font-size:11.5px;color:var(--fg-dim)">No installed server found (configure in LSP Servers tab)</span>`;
          } else {
            serverSelectHtml = `<span style="font-size:11.5px;color:var(--fg-dim)">Built-in keywords & snippets</span>`;
          }

          return `
            <div style="display:grid;grid-template-columns:115px 90px 1fr;gap:8px;align-items:center;padding:5px 0;border-bottom:1px solid var(--border)">
              <label class="checkbox-row" style="font-family:var(--font-mono);font-size:12px">
                <input type="checkbox" class="ac-lang-toggle" data-lang="${escapeAttr(lang)}" ${acEnabled ? 'checked' : ''} />
                ${escapeHtml(lang)}
              </label>
              <select class="ac-lsp-mode" data-lang="${escapeAttr(lang)}" style="height:26px;font-size:11.5px">
                <option value="auto" ${lspMode === 'auto' ? 'selected' : ''}>LSP: Auto</option>
                <option value="on" ${lspMode === 'on' ? 'selected' : ''}>LSP: On</option>
                <option value="off" ${lspMode === 'off' ? 'selected' : ''}>LSP: Off</option>
              </select>
              <div>${serverSelectHtml}</div>
            </div>
          `;
        })
        .join('');

      body.innerHTML = `
        <div class="form-grid">
          <label class="checkbox-row"><input type="checkbox" id="ac-enabled" ${d.autocomplete.enabled ? 'checked' : ''} /> Enable Autocomplete (Keywords, Snippets & LSP)</label>
          <label class="checkbox-row"><input type="checkbox" id="ac-typing" ${d.autocomplete.activateOnTyping ? 'checked' : ''} /> Trigger Automatically While Typing (smart anti-noise filter)</label>
          <label class="checkbox-row full">
            <input type="checkbox" id="ac-autoimport" ${d.autocomplete.autoImportOnAccept ? 'checked' : ''} />
            Auto-Import automatically when accepting LSP completion (when unchecked, use <code>Ctrl+.</code> to choose imports interactively)
          </label>
          <div class="form-field">
            <label>Default LSP Activation Mode</label>
            <select id="ac-default-lsp-mode">
              <option value="auto" ${(d.autocomplete.defaultLspMode || 'auto') === 'auto' ? 'selected' : ''}>Auto (activate installed LSPs with zero config)</option>
              <option value="off" ${d.autocomplete.defaultLspMode === 'off' ? 'selected' : ''}>Off (enable manually per language)</option>
            </select>
          </div>
          <div class="form-field">
            <label>Min Word Length / Max Suggestions</label>
            <div style="display:flex;gap:8px">
              <input type="number" id="ac-minlen" min="1" max="6" value="${d.autocomplete.minWordLength}" style="width:90px" title="Min word length" />
              <input type="number" id="ac-maxres" min="5" max="100" value="${d.autocomplete.maxResults}" style="width:110px" title="Max suggestions" />
            </div>
          </div>
          <div class="form-field full">
            <label>Language IntelliSense & Active LSP Server Selector (manage installed paths in the <strong>LSP Servers</strong> tab)</label>
            <div style="padding:8px 10px;background:var(--bg-editor);border:1px solid var(--border);border-radius:6px;max-height:290px;overflow-y:auto">
              ${perLangRows}
            </div>
          </div>
          <div class="form-field full">
            <label>Custom Snippets JSON (by language id, e.g. "kivy", "csharp", "python", "powershell", or "*")</label>
            <textarea id="ac-snippets" style="min-height:110px">${escapeHtml(JSON.stringify(d.autocomplete.customSnippets || {}, null, 2))}</textarea>
          </div>
        </div>
      `;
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
                    : `<button class="icon-btn lsp-row-remove" data-idx="${idx}" title="Remove server" style="color:var(--danger)">✕</button>`
                }
              </td>
            </tr>
          `;
        })
        .join('');

      body.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:10px">
          <div style="font-size:12px;color:var(--fg-muted)">
            Configure installed LSP executables per language. Detected servers automatically appear in the <strong>Autocomplete</strong> combobox.
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button class="btn" id="btn-lsp-add-row">+ Add Row</button>
          </div>
        </div>
        <div style="background:var(--bg-editor);border:1px solid var(--border);border-radius:6px;padding:6px;overflow-x:auto">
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
            <tbody id="lsp-table-body">
              ${rowsHtml}
            </tbody>
          </table>
        </div>
        <div style="margin-top:8px;font-size:11.5px;color:var(--fg-muted)">
          Tip: You can add multiple servers for the same language (e.g. <code>csharp</code> with <code>roslyn-language-server</code> and <code>csharp-ls</code>, or <code>python</code> with <code>pyright-langserver</code> and <code>pylsp</code>) and switch between them in <strong>Autocomplete</strong>.
        </div>
      `;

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
        this.render();
      });

      body.querySelectorAll<HTMLButtonElement>('.lsp-row-remove').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.collectCurrentTabIntoDraft();
          const idx = Number(btn.dataset.idx);
          if (!Number.isNaN(idx)) {
            this.lspTableRows.splice(idx, 1);
            this.render();
          }
        });
      });
    } else if (this.activeTab === 'debug' && this.hooks.renderDebugTab) {
      this.hooks.renderDebugTab(body, d, () => {
        this.rawJsonText = JSON.stringify(d, null, 2);
      });
    } else if (this.activeTab === 'ai' && this.hooks.renderAiTab) {
      this.hooks.renderAiTab(body, d, () => {
        this.rawJsonText = JSON.stringify(d, null, 2);
      });
    } else if (this.activeTab === 'jira' && this.hooks.renderJiraTab) {
      this.hooks.renderJiraTab(body, d, () => {
        this.rawJsonText = JSON.stringify(d, null, 2);
      });
    } else if (this.activeTab === 'browser') {
      const browserOptions = this.browsers
        .map(
          (b) =>
            `<option value="${escapeAttr(b.executable)}" ${d.browser.customExecutable === b.executable ? 'selected' : ''}>${escapeHtml(b.name)} (${escapeHtml(b.id)})</option>`,
        )
        .join('');

      body.innerHTML = `
        <div class="form-grid">
          <div class="form-field full">
            <label>Launch Mode when running <code>eddy .</code></label>
            <select id="br-mode">
              <option value="default" ${d.browser.mode === 'default' ? 'selected' : ''}>Use OS Current / Default Browser</option>
              <option value="custom" ${d.browser.mode === 'custom' ? 'selected' : ''}>Ignore Current Browser — Launch Custom Executable</option>
              <option value="none" ${d.browser.mode === 'none' ? 'selected' : ''}>Do Not Open Browser (Print URL Only)</option>
            </select>
          </div>
          <div class="form-field full">
            <label>Detected Installed Browsers (quick fill)</label>
            <select id="br-detected">
              <option value="">-- Select detected browser to fill path --</option>
              ${browserOptions}
            </select>
          </div>
          <div class="form-field full">
            <label>Custom Browser Executable Path or Alias (chrome, edge, brave, firefox)</label>
            <input type="text" id="br-exe" value="${escapeAttr(d.browser.customExecutable)}" placeholder="e.g. chrome or C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" />
          </div>
          <label class="checkbox-row full">
            <input type="checkbox" id="br-appmode" ${d.browser.appMode ? 'checked' : ''} />
            Open as Dedicated App Window (--app=URL on Chromium browsers — avoids Ctrl+W/Ctrl+P clashes)
          </label>
          <div class="form-field full">
            <label>Isolated User Data Dir (optional — ignores current browser profile/session)</label>
            <input type="text" id="br-datadir" value="${escapeAttr(d.browser.userDataDir)}" placeholder="e.g. C:\\Users\\...\\.eddy\\browser-profile" />
          </div>
          <div class="form-field full">
            <label>Extra Browser CLI Flags (space-separated)</label>
            <input type="text" id="br-args" value="${escapeAttr((d.browser.extraArgs || []).join(' '))}" placeholder="e.g. --new-window" />
          </div>
        </div>
      `;

      const detectedSelect = body.querySelector('#br-detected') as HTMLSelectElement;
      const exeInput = body.querySelector('#br-exe') as HTMLInputElement;
      const modeSelect = body.querySelector('#br-mode') as HTMLSelectElement;
      detectedSelect.addEventListener('change', () => {
        if (detectedSelect.value) {
          exeInput.value = detectedSelect.value;
          modeSelect.value = 'custom';
        }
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
        <div class="form-grid">
          <div class="form-field full">
            <label>Default Terminal Shell</label>
            <select id="term-shell">${shellOptions}</select>
          </div>
          <div class="form-field">
            <label>Terminal Font Size (px)</label>
            <input type="number" id="term-fontsize" min="10" max="24" value="${d.terminal.fontSize}" />
          </div>
          <div class="form-field">
            <label>Scrollback Lines</label>
            <input type="number" id="term-scrollback" min="500" max="50000" value="${d.terminal.scrollback}" />
          </div>
          <div class="form-field full">
            <label>Terminal Font Family</label>
            <input type="text" id="term-fontfamily" value="${escapeAttr(d.terminal.fontFamily)}" />
          </div>
          <label class="checkbox-row full">
            <input type="checkbox" id="term-blink" ${d.terminal.cursorBlink ? 'checked' : ''} />
            Cursor Blink
          </label>
          <div class="form-field full">
            <label>Custom Shell Profiles JSON (array of { id, name, path, args })</label>
            <textarea id="term-custom">${escapeHtml(JSON.stringify(d.terminal.customProfiles || [], null, 2))}</textarea>
          </div>
        </div>
      `;
    } else if (this.activeTab === 'json') {
      body.innerHTML = `
        <div class="form-field full">
          <label>Raw JSON (${this.scope} config)</label>
          <textarea id="cfg-raw-json" style="min-height:340px">${escapeHtml(this.rawJsonText)}</textarea>
        </div>
      `;
    }

    // Bind chrome events
    this.backdrop.querySelector('#btn-close-settings')!.addEventListener('click', () => this.close());
    this.backdrop.querySelector('#btn-cancel-settings')!.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    (this.backdrop.querySelector('#settings-scope') as HTMLSelectElement).addEventListener('change', (e) => {
      this.collectCurrentTabIntoDraft();
      this.scope = (e.target as HTMLSelectElement).value as 'global' | 'workspace';
      this.rawJsonText = JSON.stringify(this.draft, null, 2);
      this.render();
    });

    this.backdrop.querySelectorAll('.settings-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.collectCurrentTabIntoDraft()) return;
        this.activeTab = (btn as HTMLElement).dataset.tab as SettingsTab;
        if (this.activeTab === 'json') {
          this.rawJsonText = JSON.stringify(this.draft, null, 2);
        }
        this.render();
      });
    });

    this.backdrop.querySelector('#btn-save-settings')!.addEventListener('click', () => void this.save());
  }

  private collectCurrentTabIntoDraft(): boolean {
    if (!this.draft) return true;
    const d = this.draft;
    const q = <T extends HTMLElement>(sel: string) => this.backdrop.querySelector(sel) as T | null;

    if (this.activeTab === 'editor') {
      d.editor.theme = (q<HTMLSelectElement>('#cfg-theme')?.value || d.editor.theme) as ThemeId;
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
      d.explorer.respectGitignore = Boolean(q<HTMLInputElement>('#cfg-gitignore')?.checked);
    } else if (this.activeTab === 'autocomplete') {
      d.autocomplete.enabled = Boolean(q<HTMLInputElement>('#ac-enabled')?.checked);
      d.autocomplete.activateOnTyping = Boolean(q<HTMLInputElement>('#ac-typing')?.checked);
      d.autocomplete.autoImportOnAccept = Boolean(q<HTMLInputElement>('#ac-autoimport')?.checked);
      d.autocomplete.defaultLspMode = (q<HTMLSelectElement>('#ac-default-lsp-mode')?.value || 'auto') as LspActivationMode;
      d.autocomplete.minWordLength = Number(q<HTMLInputElement>('#ac-minlen')?.value) || 2;
      d.autocomplete.maxResults = Number(q<HTMLInputElement>('#ac-maxres')?.value) || 40;

      this.backdrop.querySelectorAll<HTMLInputElement>('.ac-lang-toggle').forEach((cb) => {
        const lang = cb.dataset.lang!;
        const modeSel = this.backdrop.querySelector<HTMLSelectElement>(`.ac-lsp-mode[data-lang="${CSS.escape(lang)}"]`);
        const serverSel = this.backdrop.querySelector<HTMLSelectElement>(`.ac-lsp-server[data-lang="${CSS.escape(lang)}"]`);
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

      const rawSnip = q<HTMLTextAreaElement>('#ac-snippets')?.value.trim() || '{}';
      try {
        d.autocomplete.customSnippets = JSON.parse(rawSnip);
      } catch (err) {
        this.onNotify(`Invalid custom snippets JSON: ${(err as Error).message}`);
        return false;
      }
    } else if (this.activeTab === 'lsp') {
      const rows = this.backdrop.querySelectorAll<HTMLTableRowElement>('#lsp-table-body tr');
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
      const rawProfiles = q<HTMLTextAreaElement>('#term-custom')?.value.trim() || '[]';
      try {
        d.terminal.customProfiles = JSON.parse(rawProfiles);
      } catch (err) {
        this.onNotify(`Invalid custom shell profiles JSON: ${(err as Error).message}`);
        return false;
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

  private async save() {
    if (!this.collectCurrentTabIntoDraft() || !this.draft) return;
    try {
      const resp = await api.saveConfig(this.scope, this.draft as unknown as Record<string, unknown>);
      store.set({
        config: resp.config,
        shells: resp.shells,
        lspServers: resp.lspServers,
      });
      this.onNotify(`Saved ${this.scope} settings`);
      this.hooks.onConfigSaved?.(resp.config, resp.debugAdapters, resp.aiProfiles);
      this.close();
    } catch (err) {
      this.onNotify(`Failed to save settings: ${(err as Error).message}`);
    }
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
