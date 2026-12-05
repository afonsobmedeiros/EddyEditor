import type { DebugLaunchProfile } from '../../shared/debugTypes.js';
import { debugClient } from './debugClient.js';
import { debugStore } from './debugStore.js';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const WILDCARDS: Array<{ token: string; desc: string }> = [
  { token: '${workspaceFolder}', desc: 'Pasta raiz do workspace aberto no Eddy' },
  { token: '${file}', desc: 'Caminho completo do arquivo ativo no editor' },
  { token: '${fileDirname}', desc: 'Pasta onde está o arquivo ativo no editor' },
  { token: '${fileBasename}', desc: 'Nome do arquivo ativo com extensão (ex.: app.py)' },
  { token: '${fileBasenameNoExtension}', desc: 'Nome do arquivo ativo sem extensão (ex.: app)' },
];

const WILDCARD_TOOLTIP =
  'Wildcards válidos:\n' + WILDCARDS.map((w) => `${w.token} — ${w.desc}`).join('\n');

const PROFILE_TEMPLATES: Record<string, () => DebugLaunchProfile> = {
  python: () => ({
    id: `py-${Date.now()}`,
    name: 'Python: Launch Script',
    type: 'python',
    request: 'launch',
    program: '${file}',
    cwd: '${workspaceFolder}',
    args: [],
    env: {},
    justMyCode: true,
    stopOnEntry: false,
  }),
  bottle: () => ({
    id: `bottle-${Date.now()}`,
    name: 'Python Web (Bottle / Flask)',
    type: 'python',
    request: 'launch',
    program: '${workspaceFolder}/app.py',
    cwd: '${workspaceFolder}',
    args: [],
    env: { PYTHONUNBUFFERED: '1' },
    justMyCode: true,
    stopOnEntry: false,
    extraArgs: { subProcess: true },
  }),
  csharp: () => ({
    id: `cs-${Date.now()}`,
    name: '.NET / C#: Build & Launch',
    type: 'csharp',
    request: 'launch',
    module: '',
    program: '',
    cwd: '${workspaceFolder}',
    args: [],
    env: { ASPNETCORE_ENVIRONMENT: 'Development' },
    justMyCode: true,
    stopOnEntry: false,
  }),
  javascript: () => ({
    id: `js-${Date.now()}`,
    name: 'Node.js: Launch JS / TS',
    type: 'javascript',
    request: 'launch',
    program: '${file}',
    cwd: '${workspaceFolder}',
    args: [],
    env: {},
    stopOnEntry: false,
  }),
  ruby: () => ({
    id: `rb-${Date.now()}`,
    name: 'Ruby: Launch Script (rdbg)',
    type: 'ruby',
    request: 'launch',
    program: '${file}',
    cwd: '${workspaceFolder}',
    args: [],
    env: {},
    stopOnEntry: false,
  }),
  attach: () => ({
    id: `att-${Date.now()}`,
    name: 'Attach: Python Remote (5678)',
    type: 'python',
    request: 'attach',
    host: '127.0.0.1',
    port: 5678,
  }),
};

/**
 * Visual Studio-style Launch Profiles configurator (.eddy/launch.json).
 * Supports both visual property forms AND raw JSON editing.
 */
export class LaunchProfileModal {
  private backdrop: HTMLElement;
  private onNotify: (msg: string) => void;
  private draft: DebugLaunchProfile[] = [];
  private selectedId: string | null = null;
  private viewTab: 'form' | 'json' = 'form';
  private rawJsonText = '';
  private launchJsonPath = '';

  constructor(backdrop: HTMLElement, onNotify: (msg: string) => void) {
    this.backdrop = backdrop;
    this.onNotify = onNotify;
  }

  public async open() {
    const res = await debugClient.loadProfiles().catch(() => ({
      profiles: debugStore.get().profiles,
      launchJsonPath: debugStore.get().launchJsonPath,
    }));
    this.draft = JSON.parse(JSON.stringify(res.profiles || [])) as DebugLaunchProfile[];
    this.launchJsonPath = res.launchJsonPath || '.eddy/launch.json';
    this.selectedId = this.draft[0]?.id || null;
    this.viewTab = 'form';
    this.rawJsonText = JSON.stringify({ version: '0.2.0', configurations: this.draft }, null, 2);
    this.render();
    this.backdrop.classList.remove('hidden');
  }

  public close() {
    this.backdrop.classList.add('hidden');
    this.backdrop.innerHTML = '';
  }

  private getSelected(): DebugLaunchProfile | null {
    return this.draft.find((p) => p.id === this.selectedId) || null;
  }

  private captureFormToSelected() {
    const cur = this.getSelected();
    if (!cur || this.viewTab !== 'form') return;
    const modal = this.backdrop.querySelector('.dbg-profiles-modal');
    if (!modal) return;

    const val = (id: string) => (modal.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`)?.value ?? '').trim();
    const chk = (id: string) => Boolean(modal.querySelector<HTMLInputElement>(`#${id}`)?.checked);

    cur.name = val('lp-name') || cur.name;
    cur.type = val('lp-type') || cur.type;
    cur.request = val('lp-request') === 'attach' ? 'attach' : 'launch';
    cur.program = val('lp-program') || undefined;
    cur.module = val('lp-module') || undefined;
    cur.cwd = val('lp-cwd') || undefined;
    cur.envFile = val('lp-envfile') || undefined;
    cur.preLaunchTask = val('lp-prelaunch') || undefined;
    cur.adapterId = val('lp-adapter') || undefined;
    cur.stopOnEntry = chk('lp-stop-entry');
    cur.justMyCode = chk('lp-jmc');

    const argsRaw = val('lp-args');
    cur.args = argsRaw ? argsRaw.split(/\s+/).filter(Boolean) : [];

    const envLines = (modal.querySelector<HTMLTextAreaElement>('#lp-env')?.value || '').split(/\r?\n/);
    const envObj: Record<string, string> = {};
    for (const line of envLines) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k) envObj[k] = v;
      }
    }
    cur.env = Object.keys(envObj).length > 0 ? envObj : undefined;

    cur.host = val('lp-host') || undefined;
    const portNum = Number(val('lp-port'));
    cur.port = Number.isFinite(portNum) && portNum > 0 ? portNum : undefined;
    const pidNum = Number(val('lp-pid'));
    cur.processId = Number.isFinite(pidNum) && pidNum > 0 ? pidNum : undefined;
  }

  private render() {
    const selected = this.getSelected();
    const adapters = debugStore.get().adapters;

    const listHtml =
      this.draft.length === 0
        ? '<div class="dbg-empty" style="padding:12px">No custom profiles yet.<br>Use a template below to create one, or keep using Plug & Play!</div>'
        : this.draft
            .map(
              (p) =>
                `<div class="dbg-lp-item ${p.id === this.selectedId ? 'active' : ''}" data-lp-id="${escapeHtml(p.id)}">` +
                `<div class="dbg-lp-item-name">${escapeHtml(p.name)}</div>` +
                `<div class="dbg-lp-item-meta">${escapeHtml(p.type)} · ${escapeHtml(p.request)}</div>` +
                `</div>`,
            )
            .join('');

    const wildcardChipsHtml = `
      <div class="dbg-wildcard-bar" title="${escapeHtml(WILDCARD_TOOLTIP)}">
        <span class="dbg-wildcard-label" title="${escapeHtml(WILDCARD_TOOLTIP)}">Wildcards (?):</span>
        ${WILDCARDS.map(
          (w) =>
            `<button type="button" class="dbg-wildcard-chip" data-copy-wc="${escapeHtml(w.token)}" title="${escapeHtml(`${w.token} — ${w.desc} (clique para copiar)`)}">${escapeHtml(w.token)}</button>`,
        ).join('')}
      </div>
    `;

    let rightPaneHtml = '';
    if (this.viewTab === 'json') {
      rightPaneHtml = `
        <div class="dbg-lp-json-wrap">
          <p class="settings-hint">Direct Visual Studio / VS Code compatible <code>.eddy/launch.json</code> configuration:</p>
          ${wildcardChipsHtml}
          <textarea id="lp-raw-json" class="raw-json-area" spellcheck="false">${escapeHtml(this.rawJsonText)}</textarea>
        </div>
      `;
    } else if (!selected) {
      rightPaneHtml = `
        <div class="dbg-empty" style="padding:28px">
          Select a profile on the left or click a template button to create a Visual Studio-style launch configuration.
          <div style="margin-top:16px">${wildcardChipsHtml}</div>
        </div>
      `;
    } else {
      const envText = selected.env
        ? Object.entries(selected.env)
            .map(([k, v]) => `${k}=${v}`)
            .join('\n')
        : '';
      const adapterOpts = [
        `<option value="">Auto (Best detected for ${escapeHtml(selected.type)})</option>`,
        ...adapters.map(
          (a) =>
            `<option value="${escapeHtml(a.id)}" ${selected.adapterId === a.id ? 'selected' : ''}>${escapeHtml(a.name)} (${escapeHtml(a.languageId)})${a.detected ? '' : ' [Not installed]'}</option>`,
        ),
      ].join('');

      rightPaneHtml = `
        <div class="dbg-lp-form">
          ${wildcardChipsHtml}
          <div class="dbg-lp-grid">
            <label>Profile Name<input type="text" id="lp-name" value="${escapeHtml(selected.name)}" /></label>
            <label>Language / Type
              <select id="lp-type">
                ${['python', 'csharp', 'javascript', 'typescript', 'ruby'].map((t) => `<option value="${t}" ${selected.type === t ? 'selected' : ''}>${t}</option>`).join('')}
              </select>
            </label>
            <label>Request Mode
              <select id="lp-request">
                <option value="launch" ${selected.request === 'launch' ? 'selected' : ''}>Launch</option>
                <option value="attach" ${selected.request === 'attach' ? 'selected' : ''}>Attach</option>
              </select>
            </label>
            <label>Debug Adapter Override
              <select id="lp-adapter">${adapterOpts}</select>
            </label>
          </div>

          <div class="dbg-lp-grid">
            <label title="${escapeHtml(WILDCARD_TOOLTIP)}">Program / Script / DLL <span class="dbg-field-help">?</span>
              <input type="text" id="lp-program" title="${escapeHtml(WILDCARD_TOOLTIP)}" value="${escapeHtml(selected.program || '')}" placeholder="\${file} or \${workspaceFolder}/app.py" />
            </label>
            <label>Module (Python -m) or .csproj (.NET)
              <input type="text" id="lp-module" value="${escapeHtml(selected.module || '')}" placeholder="e.g. bottle or Api/Api.csproj" />
            </label>
          </div>

          <div class="dbg-lp-grid">
            <label title="${escapeHtml(WILDCARD_TOOLTIP)}">CLI Arguments (space-separated) <span class="dbg-field-help">?</span>
              <input type="text" id="lp-args" title="${escapeHtml(WILDCARD_TOOLTIP)}" value="${escapeHtml((selected.args || []).join(' '))}" placeholder="--port 8080 --verbose" />
            </label>
            <label title="${escapeHtml(WILDCARD_TOOLTIP)}">Working Directory (cwd) <span class="dbg-field-help">?</span>
              <input type="text" id="lp-cwd" title="${escapeHtml(WILDCARD_TOOLTIP)}" value="${escapeHtml(selected.cwd || '')}" placeholder="\${workspaceFolder}" />
            </label>
          </div>

          <div class="dbg-lp-grid">
            <label title="${escapeHtml(WILDCARD_TOOLTIP)}">Pre-Launch Task (Shell command before start) <span class="dbg-field-help">?</span>
              <input type="text" id="lp-prelaunch" title="${escapeHtml(WILDCARD_TOOLTIP)}" value="${escapeHtml(selected.preLaunchTask || '')}" placeholder="e.g. dotnet build or npm run build" />
            </label>
            <label title="${escapeHtml(WILDCARD_TOOLTIP)}">.env File Path <span class="dbg-field-help">?</span>
              <input type="text" id="lp-envfile" title="${escapeHtml(WILDCARD_TOOLTIP)}" value="${escapeHtml(selected.envFile || '')}" placeholder=".env" />
            </label>
          </div>

          <div class="dbg-lp-grid three">
            <label>Attach Host
              <input type="text" id="lp-host" value="${escapeHtml(selected.host || '')}" placeholder="127.0.0.1" />
            </label>
            <label>Attach Port
              <input type="number" id="lp-port" value="${selected.port ?? ''}" placeholder="5678" />
            </label>
            <label>Attach Process ID (PID)
              <input type="number" id="lp-pid" value="${selected.processId ?? ''}" placeholder="12345" />
            </label>
          </div>

          <label class="dbg-lp-full" title="${escapeHtml(WILDCARD_TOOLTIP)}">Environment Variables (one KEY=VALUE per line) <span class="dbg-field-help">?</span>
            <textarea id="lp-env" rows="3" spellcheck="false" title="${escapeHtml(WILDCARD_TOOLTIP)}" placeholder="PYTHONUNBUFFERED=1&#10;ASPNETCORE_ENVIRONMENT=Development">${escapeHtml(envText)}</textarea>
          </label>

          <div class="dbg-lp-checks">
            <label><input type="checkbox" id="lp-stop-entry" ${selected.stopOnEntry ? 'checked' : ''} /> Stop on Entry</label>
            <label><input type="checkbox" id="lp-jmc" ${selected.justMyCode !== false ? 'checked' : ''} /> Just My Code</label>
          </div>

          <div class="dbg-lp-item-actions">
            <button type="button" class="btn" id="lp-dup">Duplicate</button>
            <button type="button" class="btn" id="lp-del" style="color:var(--danger)">Delete Profile</button>
          </div>
        </div>
      `;
    }

    this.backdrop.innerHTML = `
      <div class="modal-card dbg-profiles-modal" style="width:min(940px, 95vw);height:min(700px, 90vh)">
        <div class="modal-header">
          <div>
            <strong>Debug Launch Profiles</strong>
            <span class="settings-hint" style="margin-left:10px">${escapeHtml(this.launchJsonPath)}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            <div class="md-mode-group">
              <button type="button" class="md-mode-btn ${this.viewTab === 'form' ? 'active' : ''}" id="lp-tab-form">Visual Editor</button>
              <button type="button" class="md-mode-btn ${this.viewTab === 'json' ? 'active' : ''}" id="lp-tab-json">launch.json</button>
            </div>
            <button type="button" class="icon-btn" id="lp-close">✕</button>
          </div>
        </div>

        <div class="dbg-lp-body">
          <aside class="dbg-lp-list-col">
            <div class="dbg-lp-list">${listHtml}</div>
            <div class="dbg-lp-templates">
              <div class="dbg-lp-tpl-title">+ Add Profile Template</div>
              <div class="dbg-lp-tpl-btns">
                <button type="button" class="btn" data-tpl="python">+ Python</button>
                <button type="button" class="btn" data-tpl="bottle">+ Bottle / Web</button>
                <button type="button" class="btn" data-tpl="csharp">+ C# / .NET</button>
                <button type="button" class="btn" data-tpl="javascript">+ JS / TS</button>
                <button type="button" class="btn" data-tpl="ruby">+ Ruby</button>
                <button type="button" class="btn" data-tpl="attach">+ Attach</button>
              </div>
            </div>
          </aside>
          <div class="dbg-lp-editor-col">${rightPaneHtml}</div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn" id="lp-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" id="lp-save">Save Profiles</button>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents() {
    this.backdrop.querySelector('#lp-close')?.addEventListener('click', () => this.close());
    this.backdrop.querySelector('#lp-cancel')?.addEventListener('click', () => this.close());

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-copy-wc]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const token = chip.dataset.copyWc || '';
        void navigator.clipboard.writeText(token).then(
          () => this.onNotify(`Copied wildcard ${token}`),
          () => this.onNotify(token),
        );
      });
    });

    this.backdrop.querySelector('#lp-tab-form')?.addEventListener('click', () => {
      if (this.viewTab === 'json') {
        try {
          const parsed = JSON.parse(this.backdrop.querySelector<HTMLTextAreaElement>('#lp-raw-json')?.value || '{}');
          const list = Array.isArray(parsed) ? parsed : parsed.configurations;
          if (!Array.isArray(list)) throw new Error('Expected "configurations" array');
          this.draft = list;
          if (!this.draft.some((p) => p.id === this.selectedId)) {
            this.selectedId = this.draft[0]?.id || null;
          }
        } catch (err) {
          this.onNotify(`Invalid launch.json: ${(err as Error).message}`);
          return;
        }
      }
      this.viewTab = 'form';
      this.render();
    });

    this.backdrop.querySelector('#lp-tab-json')?.addEventListener('click', () => {
      this.captureFormToSelected();
      this.rawJsonText = JSON.stringify({ version: '0.2.0', configurations: this.draft }, null, 2);
      this.viewTab = 'json';
      this.render();
    });

    this.backdrop.querySelectorAll<HTMLElement>('[data-lp-id]').forEach((row) => {
      row.addEventListener('click', () => {
        this.captureFormToSelected();
        this.selectedId = row.dataset.lpId || null;
        this.render();
      });
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.captureFormToSelected();
        const factory = PROFILE_TEMPLATES[btn.dataset.tpl || 'python'];
        if (!factory) return;
        const next = factory();
        this.draft.push(next);
        this.selectedId = next.id;
        this.viewTab = 'form';
        this.render();
      });
    });

    this.backdrop.querySelector('#lp-dup')?.addEventListener('click', () => {
      this.captureFormToSelected();
      const cur = this.getSelected();
      if (!cur) return;
      const copy: DebugLaunchProfile = {
        ...JSON.parse(JSON.stringify(cur)),
        id: `prof-${Date.now()}`,
        name: `${cur.name} (Copy)`,
      };
      this.draft.push(copy);
      this.selectedId = copy.id;
      this.render();
    });

    this.backdrop.querySelector('#lp-del')?.addEventListener('click', () => {
      if (!this.selectedId) return;
      this.draft = this.draft.filter((p) => p.id !== this.selectedId);
      this.selectedId = this.draft[0]?.id || null;
      this.render();
    });

    this.backdrop.querySelector('#lp-save')?.addEventListener('click', async () => {
      if (this.viewTab === 'json') {
        try {
          const parsed = JSON.parse(this.backdrop.querySelector<HTMLTextAreaElement>('#lp-raw-json')?.value || '{}');
          const list = Array.isArray(parsed) ? parsed : parsed.configurations;
          if (!Array.isArray(list)) throw new Error('Expected "configurations" array');
          this.draft = list;
        } catch (err) {
          this.onNotify(`Invalid launch.json: ${(err as Error).message}`);
          return;
        }
      } else {
        this.captureFormToSelected();
      }

      try {
        const res = await debugClient.saveProfiles(this.draft);
        if (this.selectedId && res.profiles.some((p) => p.id === this.selectedId)) {
          debugStore.set({ selectedProfileId: this.selectedId }, true);
        }
        this.onNotify(`Saved ${res.profiles.length} debug profile(s) to .eddy/launch.json`);
        this.close();
      } catch (err) {
        this.onNotify(`Failed to save profiles: ${(err as Error).message}`);
      }
    });
  }
}
