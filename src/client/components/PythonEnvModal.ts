import type { PythonEnvironment } from '../../shared/types.js';
import { api } from '../api.js';
import { store } from '../state.js';

const SOURCE_LABELS: Record<PythonEnvironment['source'], { label: string; color: string }> = {
  workspace: { label: 'Workspace', color: '#98c379' },
  poetry: { label: 'Poetry', color: '#61afef' },
  conda: { label: 'Conda', color: '#56b6c2' },
  pipenv: { label: 'Pipenv', color: '#c678dd' },
  pyenv: { label: 'Pyenv', color: '#e5c07b' },
  custom: { label: 'Custom', color: '#d19a66' },
  system: { label: 'System', color: '#7f8a9c' },
};

export class PythonEnvModal {
  private backdrop: HTMLElement;
  private onSelected: (msg: string) => void;
  private environments: PythonEnvironment[] = [];
  private active: PythonEnvironment | null = null;
  private configuredPath = 'auto';
  private scope: 'workspace' | 'global' = 'workspace';
  private filterQuery = '';
  private manualPath = '';
  private activateInTerminal = true;
  private busy = false;

  constructor(backdrop: HTMLElement, onSelected: (msg: string) => void) {
    this.backdrop = backdrop;
    this.onSelected = onSelected;
  }

  public async open() {
    this.filterQuery = '';
    this.activateInTerminal = store.get().config?.python?.activateInTerminal ?? true;
    this.backdrop.classList.remove('hidden');
    await this.scan(false);
  }

  public close() {
    this.backdrop.classList.add('hidden');
    this.backdrop.innerHTML = '';
  }

  private async scan(showToast: boolean) {
    this.busy = true;
    this.render();
    try {
      const res = await api.getPythonEnvs();
      this.environments = res.environments;
      this.active = res.active;
      this.configuredPath = res.configuredPath;
      if (!this.manualPath && res.configuredPath !== 'auto') {
        this.manualPath = res.configuredPath;
      }
      store.set({ pythonEnvs: res.environments, activePythonEnv: res.active });
      if (showToast) {
        this.onSelected(`Found ${res.environments.length} Python environment(s)`);
      }
    } catch (err) {
      this.onSelected(`Scan failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async applySelection(targetPath: string) {
    try {
      const res = await api.selectPythonEnv({
        path: targetPath,
        scope: this.scope,
        activateInTerminal: this.activateInTerminal,
      });
      this.environments = res.environments;
      this.active = res.active;
      store.set({
        config: res.config,
        pythonEnvs: res.environments,
        activePythonEnv: res.active,
      });
      const label = res.active
        ? `${res.active.name}${res.active.version ? ` (${res.active.version})` : ''}`
        : 'Auto';
      this.onSelected(`Python environment set to ${label} (${this.scope})`);
      this.close();
    } catch (err) {
      this.onSelected(`Invalid Python environment: ${(err as Error).message}`);
    }
  }

  private async browse(kind: 'file' | 'folder') {
    try {
      const res = await api.browsePythonEnv(kind);
      if (res.path) {
        this.manualPath = res.path;
        const input = this.backdrop.querySelector('#py-manual-path') as HTMLInputElement | null;
        if (input) input.value = res.path;
      }
    } catch (err) {
      this.onSelected(`Browse error: ${(err as Error).message}`);
    }
  }

  private render() {
    const q = this.filterQuery.trim().toLowerCase();
    const filtered = q
      ? this.environments.filter(
          (e) =>
            e.name.toLowerCase().includes(q) ||
            e.pythonPath.toLowerCase().includes(q) ||
            e.source.toLowerCase().includes(q) ||
            (e.version || '').toLowerCase().includes(q),
        )
      : this.environments;

    const rowsHtml = filtered
      .map((env) => {
        const isActive =
          this.active &&
          env.pythonPath.toLowerCase() === this.active.pythonPath.toLowerCase();
        const meta = SOURCE_LABELS[env.source] || SOURCE_LABELS.system;
        return `
          <div class="pyenv-row ${isActive ? 'active' : ''}" data-pypath="${escapeAttr(env.pythonPath)}">
            <div class="pyenv-row-main">
              <div class="pyenv-row-top">
                <span class="pyenv-name">${escapeHtml(env.name)}</span>
                ${env.version ? `<span class="pill-tag">Python ${escapeHtml(env.version)}</span>` : ''}
                <span class="pill-tag" style="color:${meta.color};border-color:${meta.color}55">${meta.label}</span>
                ${isActive ? `<span class="pyenv-active-tag">✓ Active</span>` : ''}
              </div>
              <div class="pyenv-path">${escapeHtml(env.pythonPath)}</div>
            </div>
          </div>
        `;
      })
      .join('');

    this.backdrop.innerHTML = `
      <div class="modal-card" style="width:min(740px, 94vw)">
        <div class="modal-header">
          <span>Python Environment / Virtual Environment</span>
          <div style="display:flex;align-items:center;gap:8px">
            <select id="pyenv-scope" style="height:26px;font-size:12px;padding:0 6px" title="Where to save selection">
              <option value="workspace" ${this.scope === 'workspace' ? 'selected' : ''}>Workspace (.eddy/config.json)</option>
              <option value="global" ${this.scope === 'global' ? 'selected' : ''}>Global (~/.eddy/config.json)</option>
            </select>
            <button class="btn" id="btn-pyenv-rescan" style="height:26px;padding:0 10px" ${this.busy ? 'disabled' : ''}>
              ${this.busy ? 'Scanning...' : '↻ Rescan'}
            </button>
            <button class="icon-btn" id="btn-pyenv-close">✕</button>
          </div>
        </div>

        <div class="modal-body" style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;gap:8px;align-items:center">
            <input
              type="text"
              id="pyenv-filter"
              value="${escapeAttr(this.filterQuery)}"
              placeholder="Filter detected environments (workspace .venv, Poetry, Conda, Pipenv, Pyenv, System)..."
              style="flex:1;height:30px;padding:0 10px"
            />
            <button class="btn" id="btn-pyenv-auto" title="Auto-detect workspace or Poetry environment">Auto</button>
          </div>

          <div class="pyenv-list" id="pyenv-list">
            ${
              this.busy && filtered.length === 0
                ? `<div style="padding:18px;text-align:center;color:var(--fg-muted)">Scanning project and standard Poetry / Conda / Pipenv / System folders...</div>`
                : filtered.length === 0
                  ? `<div style="padding:18px;text-align:center;color:var(--fg-muted)">No matching Python environments found. Enter a path or browse below.</div>`
                  : rowsHtml
            }
          </div>

          <div class="pyenv-manual-box">
            <div style="font-size:12px;font-weight:600;color:var(--fg);margin-bottom:6px">
              Custom Environment Path (venv folder or python executable)
            </div>
            <div style="display:flex;gap:6px;align-items:center">
              <input
                type="text"
                id="py-manual-path"
                value="${escapeAttr(this.manualPath)}"
                placeholder="e.g. C:\\Projects\\my-app\\.venv or C:\\...\\Scripts\\python.exe"
                style="flex:1;height:30px;padding:0 8px;font-family:var(--font-mono);font-size:12px"
              />
              <button class="btn" id="btn-py-browse-folder" title="Browse for virtual environment folder">Folder...</button>
              <button class="btn" id="btn-py-browse-file" title="Browse for python.exe executable">File...</button>
              <button class="btn btn-primary" id="btn-py-apply-manual">Use Path</button>
            </div>
            <label class="checkbox-row" style="margin-top:9px;font-size:12px;color:var(--fg-muted)">
              <input type="checkbox" id="py-activate-term" ${this.activateInTerminal ? 'checked' : ''} />
              Activate selected virtual environment automatically in new integrated terminals
            </label>
          </div>
        </div>

        <div class="modal-footer">
          <span style="font-size:11.5px;color:var(--fg-muted)">
            Switching environments automatically updates Pyright / pylsp and new terminals.
          </span>
          <button class="btn" id="btn-pyenv-cancel">Close</button>
        </div>
      </div>
    `;

    this.backdrop.querySelector('#btn-pyenv-close')!.addEventListener('click', () => this.close());
    this.backdrop.querySelector('#btn-pyenv-cancel')!.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    (this.backdrop.querySelector('#pyenv-scope') as HTMLSelectElement).addEventListener('change', (e) => {
      this.scope = (e.target as HTMLSelectElement).value as 'workspace' | 'global';
    });

    this.backdrop.querySelector('#btn-pyenv-rescan')!.addEventListener('click', () => void this.scan(true));
    this.backdrop.querySelector('#btn-pyenv-auto')!.addEventListener('click', () => void this.applySelection('auto'));

    const filterEl = this.backdrop.querySelector('#pyenv-filter') as HTMLInputElement;
    filterEl.addEventListener('input', () => {
      this.filterQuery = filterEl.value;
      this.render();
      const refreshed = this.backdrop.querySelector('#pyenv-filter') as HTMLInputElement | null;
      if (refreshed) {
        refreshed.focus();
        refreshed.setSelectionRange(refreshed.value.length, refreshed.value.length);
      }
    });

    this.backdrop.querySelectorAll<HTMLElement>('.pyenv-row').forEach((row) => {
      row.addEventListener('click', () => {
        const p = row.dataset.pypath;
        if (p) void this.applySelection(p);
      });
    });

    const manualInput = this.backdrop.querySelector('#py-manual-path') as HTMLInputElement;
    manualInput.addEventListener('input', () => {
      this.manualPath = manualInput.value;
    });
    manualInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.manualPath.trim()) {
        void this.applySelection(this.manualPath.trim());
      }
    });

    (this.backdrop.querySelector('#py-activate-term') as HTMLInputElement).addEventListener('change', (e) => {
      this.activateInTerminal = (e.target as HTMLInputElement).checked;
    });

    this.backdrop.querySelector('#btn-py-browse-folder')!.addEventListener('click', () => void this.browse('folder'));
    this.backdrop.querySelector('#btn-py-browse-file')!.addEventListener('click', () => void this.browse('file'));
    this.backdrop.querySelector('#btn-py-apply-manual')!.addEventListener('click', () => {
      if (this.manualPath.trim()) void this.applySelection(this.manualPath.trim());
    });
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
