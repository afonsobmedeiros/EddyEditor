import type { DetectedLspServer, EddyConfig, ThemeId } from '../../shared/types.js';
import { api, type DetectedBrowserInfo } from '../api.js';
import { CONFIGURABLE_LANGUAGES } from '../editor/autocomplete.js';
import { store } from '../state.js';

type SettingsTab = 'editor' | 'autocomplete' | 'browser' | 'terminal' | 'json';

export class SettingsModal {
  private backdrop: HTMLElement;
  private onNotify: (msg: string) => void;
  private activeTab: SettingsTab = 'editor';
  private scope: 'global' | 'workspace' = 'global';
  private draft: EddyConfig | null = null;
  private browsers: DetectedBrowserInfo[] = [];
  private lspServers: DetectedLspServer[] = [];
  private configPaths = { global: '', workspace: '' };
  private rawJsonText = '';

  constructor(backdrop: HTMLElement, onNotify: (msg: string) => void) {
    this.backdrop = backdrop;
    this.onNotify = onNotify;
  }

  public async open() {
    const [cfgResp, browserResp, lspResp] = await Promise.all([
      api.getConfig(),
      api.getBrowsers().catch(() => ({ browsers: [] })),
      api.getLspServers().catch(() => ({ servers: [] })),
    ]);

    this.draft = JSON.parse(JSON.stringify(cfgResp.merged)) as EddyConfig;
    this.configPaths = cfgResp.paths;
    this.browsers = browserResp.browsers;
    this.lspServers = lspResp.servers;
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

  private render() {
    if (!this.draft) return;
    const d = this.draft;
    const shells = store.get().shells;

    this.backdrop.innerHTML = `
      <div class="modal-card" id="settings-card">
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
      const langCheckboxes = CONFIGURABLE_LANGUAGES.map((lang) => {
        const enabled = d.autocomplete.languages?.[lang]?.enabled ?? true;
        return `<label class="checkbox-row"><input type="checkbox" class="ac-lang-toggle" data-lang="${lang}" ${enabled ? 'checked' : ''} /> ${lang}</label>`;
      }).join('');

      // Deduplicate one primary LSP entry per language for clean UI
      const seenLspLang = new Set<string>();
      const lspRows = this.lspServers
        .filter((s) => {
          if (seenLspLang.has(s.languageId)) return false;
          seenLspLang.add(s.languageId);
          return true;
        })
        .map((s) => {
          const userLsp = d.autocomplete.languages?.[s.languageId]?.lsp;
          const lspEnabled = Boolean(userLsp?.enabled);
          const cmd = userLsp?.command || s.command;
          const args = (userLsp?.args ?? s.args).join(' ');
          const badge = s.detected
            ? `<span class="pill-tag" style="color:var(--success);border-color:rgba(152,195,121,0.4)">Installed</span>`
            : `<span class="pill-tag">Not in PATH</span>`;
          return `
            <div style="display:grid;grid-template-columns:120px 92px 1fr 120px;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--border)">
              <label class="checkbox-row" style="font-family:var(--font-mono);font-size:12px">
                <input type="checkbox" class="lsp-lang-toggle" data-lang="${s.languageId}" ${lspEnabled ? 'checked' : ''} />
                ${s.languageId}
              </label>
              <div>${badge}</div>
              <input type="text" class="lsp-cmd" data-lang="${s.languageId}" value="${escapeAttr(cmd)}" style="height:24px;font-size:11.5px;font-family:var(--font-mono)" />
              <input type="text" class="lsp-args" data-lang="${s.languageId}" value="${escapeAttr(args)}" placeholder="args" style="height:24px;font-size:11.5px;font-family:var(--font-mono)" />
            </div>
          `;
        })
        .join('');

      body.innerHTML = `
        <div class="form-grid">
          <label class="checkbox-row"><input type="checkbox" id="ac-enabled" ${d.autocomplete.enabled ? 'checked' : ''} /> Enable Autocomplete</label>
          <label class="checkbox-row"><input type="checkbox" id="ac-typing" ${d.autocomplete.activateOnTyping ? 'checked' : ''} /> Trigger Automatically While Typing</label>
          <label class="checkbox-row"><input type="checkbox" id="ac-opentabs" ${d.autocomplete.includeOpenTabs ? 'checked' : ''} /> Include Words from All Open Tabs</label>
          <div class="form-field">
            <label>Min Word Length</label>
            <input type="number" id="ac-minlen" min="1" max="6" value="${d.autocomplete.minWordLength}" />
          </div>
          <div class="form-field">
            <label>Max Suggestions</label>
            <input type="number" id="ac-maxres" min="5" max="100" value="${d.autocomplete.maxResults}" />
          </div>
          <div class="form-field full">
            <label>Enabled Languages (Layer 1 — Snippets, Keywords & Words)</label>
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:8px;background:var(--bg-editor);border:1px solid var(--border);border-radius:6px">
              ${langCheckboxes}
            </div>
          </div>
          <div class="form-field full">
            <label>Language Servers — LSP (Layer 2 — Hover Docs, F12 / Ctrl+Click Go to Definition, Semantic Completion & Diagnostics)</label>
            <div style="padding:8px;background:var(--bg-editor);border:1px solid var(--border);border-radius:6px">
              ${lspRows}
            </div>
          </div>
          <div class="form-field full">
            <label>Custom Snippets JSON (by language id, e.g. "kivy", "csharp", "python", "powershell", or "*")</label>
            <textarea id="ac-snippets">${escapeHtml(JSON.stringify(d.autocomplete.customSnippets || {}, null, 2))}</textarea>
          </div>
        </div>
      `;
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

    // Bind events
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
      d.autocomplete.includeOpenTabs = Boolean(q<HTMLInputElement>('#ac-opentabs')?.checked);
      d.autocomplete.minWordLength = Number(q<HTMLInputElement>('#ac-minlen')?.value) || 2;
      d.autocomplete.maxResults = Number(q<HTMLInputElement>('#ac-maxres')?.value) || 30;
      this.backdrop.querySelectorAll<HTMLInputElement>('.ac-lang-toggle').forEach((cb) => {
        const lang = cb.dataset.lang!;
        d.autocomplete.languages[lang] = {
          ...(d.autocomplete.languages[lang] || {}),
          enabled: cb.checked,
        };
      });
      this.backdrop.querySelectorAll<HTMLInputElement>('.lsp-lang-toggle').forEach((cb) => {
        const lang = cb.dataset.lang!;
        const cmdInput = this.backdrop.querySelector<HTMLInputElement>(`.lsp-cmd[data-lang="${lang}"]`);
        const argsInput = this.backdrop.querySelector<HTMLInputElement>(`.lsp-args[data-lang="${lang}"]`);
        const argsStr = argsInput?.value.trim() || '';
        d.autocomplete.languages[lang] = {
          ...(d.autocomplete.languages[lang] || {}),
          lsp: {
            enabled: cb.checked,
            command: cmdInput?.value.trim() || '',
            args: argsStr ? argsStr.split(/\s+/) : [],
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
      store.set({ config: resp.config, shells: resp.shells });
      this.onNotify(`Saved ${this.scope} settings`);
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
