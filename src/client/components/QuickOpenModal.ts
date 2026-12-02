import { api, type SearchMatch } from '../api.js';
import { detectLanguage } from '../editor/languages.js';

export type PaletteMode = 'files' | 'search';

export class QuickOpenModal {
  private backdrop: HTMLElement;
  private onSelectFile: (path: string, line?: number, col?: number) => void;
  private mode: PaletteMode = 'files';
  private allFiles: string[] = [];
  private filteredFiles: string[] = [];
  private searchMatches: SearchMatch[] = [];
  private selectedIndex = 0;
  private searchTimer: number | null = null;
  private caseSensitive = false;
  private useRegex = false;

  constructor(
    backdrop: HTMLElement,
    onSelectFile: (path: string, line?: number, col?: number) => void,
  ) {
    this.backdrop = backdrop;
    this.onSelectFile = onSelectFile;
  }

  public async open(mode: PaletteMode) {
    this.mode = mode;
    this.selectedIndex = 0;
    this.searchMatches = [];
    this.backdrop.classList.remove('hidden');

    if (mode === 'files') {
      try {
        const res = await api.listAllFiles();
        this.allFiles = res.files;
        this.filteredFiles = this.allFiles.slice(0, 80);
      } catch {
        this.allFiles = [];
        this.filteredFiles = [];
      }
    }

    this.renderShell();
  }

  public close() {
    this.backdrop.classList.add('hidden');
    this.backdrop.innerHTML = '';
  }

  private renderShell() {
    const isSearch = this.mode === 'search';
    this.backdrop.innerHTML = `
      <div class="modal-card palette-card">
        <div class="palette-input-wrap">
          <input
            type="text"
            id="palette-input"
            placeholder="${isSearch ? 'Search text across workspace...' : 'Type a file name to open...'}"
            autocomplete="off"
          />
          ${
            isSearch
              ? `
                <button class="icon-btn ${this.caseSensitive ? 'active' : ''}" id="btn-case" title="Case Sensitive">Aa</button>
                <button class="icon-btn ${this.useRegex ? 'active' : ''}" id="btn-regex" title="Regular Expression">.*</button>
              `
              : ''
          }
        </div>
        <div class="palette-list" id="palette-list"></div>
      </div>
    `;

    const input = this.backdrop.querySelector('#palette-input') as HTMLInputElement;
    input.focus();

    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    if (isSearch) {
      const btnCase = this.backdrop.querySelector('#btn-case')!;
      const btnRegex = this.backdrop.querySelector('#btn-regex')!;
      btnCase.addEventListener('click', () => {
        this.caseSensitive = !this.caseSensitive;
        btnCase.classList.toggle('active', this.caseSensitive);
        this.triggerSearch(input.value);
      });
      btnRegex.addEventListener('click', () => {
        this.useRegex = !this.useRegex;
        btnRegex.classList.toggle('active', this.useRegex);
        this.triggerSearch(input.value);
      });
    }

    input.addEventListener('input', () => {
      this.selectedIndex = 0;
      if (this.mode === 'files') {
        this.filterFiles(input.value);
        this.renderList();
      } else {
        this.triggerSearch(input.value);
      }
    });

    input.addEventListener('keydown', (e) => {
      const count = this.mode === 'files' ? this.filteredFiles.length : this.searchMatches.length;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (count > 0) {
          this.selectedIndex = (this.selectedIndex + 1) % count;
          this.renderList();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (count > 0) {
          this.selectedIndex = (this.selectedIndex - 1 + count) % count;
          this.renderList();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.confirmSelection();
      }
    });

    this.renderList();
  }

  private filterFiles(query: string) {
    const q = query.trim().toLowerCase();
    if (!q) {
      this.filteredFiles = this.allFiles.slice(0, 80);
      return;
    }

    // Simple fuzzy subsequence scoring
    const scored: Array<{ file: string; score: number }> = [];
    for (const file of this.allFiles) {
      const lower = file.toLowerCase();
      const base = lower.split('/').pop() || lower;
      if (base.includes(q)) {
        scored.push({ file, score: 100 - base.indexOf(q) - file.length * 0.1 });
        continue;
      }
      if (lower.includes(q)) {
        scored.push({ file, score: 50 - lower.indexOf(q) * 0.2 });
        continue;
      }
      let qi = 0;
      for (let i = 0; i < lower.length && qi < q.length; i++) {
        if (lower[i] === q[qi]) qi++;
      }
      if (qi === q.length) {
        scored.push({ file, score: 10 - file.length * 0.05 });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    this.filteredFiles = scored.slice(0, 80).map((s) => s.file);
  }

  private triggerSearch(query: string) {
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    if (!query.trim()) {
      this.searchMatches = [];
      this.renderList();
      return;
    }
    this.searchTimer = window.setTimeout(async () => {
      try {
        const res = await api.searchWorkspace(query, {
          caseSensitive: this.caseSensitive,
          regex: this.useRegex,
        });
        this.searchMatches = res.matches;
        this.selectedIndex = 0;
        this.renderList();
      } catch {
        this.searchMatches = [];
        this.renderList();
      }
    }, 180);
  }

  private renderList() {
    const list = this.backdrop.querySelector('#palette-list') as HTMLElement | null;
    if (!list) return;
    list.innerHTML = '';

    if (this.mode === 'files') {
      if (this.filteredFiles.length === 0) {
        list.innerHTML = `<div style="padding:14px;text-align:center;color:var(--fg-muted)">No matching files</div>`;
        return;
      }
      this.filteredFiles.forEach((file, idx) => {
        const lang = detectLanguage(file);
        const name = file.split('/').pop() || file;
        const item = document.createElement('div');
        item.className = 'palette-item' + (idx === this.selectedIndex ? ' selected' : '');
        item.innerHTML = `
          <div class="palette-item-main">
            <div class="palette-item-title">${escapeHtml(name)}</div>
            <div class="palette-item-sub">${escapeHtml(file)}</div>
          </div>
          <span class="tree-badge" style="color:${lang.color}">${lang.badge}</span>
        `;
        item.addEventListener('click', () => {
          this.selectedIndex = idx;
          this.confirmSelection();
        });
        list.appendChild(item);
      });
    } else {
      if (this.searchMatches.length === 0) {
        list.innerHTML = `<div style="padding:14px;text-align:center;color:var(--fg-muted)">Type to search across workspace files</div>`;
        return;
      }
      this.searchMatches.forEach((m, idx) => {
        const item = document.createElement('div');
        item.className = 'palette-item' + (idx === this.selectedIndex ? ' selected' : '');
        item.innerHTML = `
          <div class="palette-item-main">
            <div class="palette-item-title" style="font-family:var(--font-mono);font-size:12px">${escapeHtml(m.preview)}</div>
            <div class="palette-item-sub">${escapeHtml(m.path)}:${m.line}:${m.column}</div>
          </div>
        `;
        item.addEventListener('click', () => {
          this.selectedIndex = idx;
          this.confirmSelection();
        });
        list.appendChild(item);
      });
    }

    const activeEl = list.querySelector('.palette-item.selected');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }

  private confirmSelection() {
    if (this.mode === 'files') {
      const file = this.filteredFiles[this.selectedIndex];
      if (!file) return;
      this.close();
      this.onSelectFile(file);
    } else {
      const match = this.searchMatches[this.selectedIndex];
      if (!match) return;
      this.close();
      this.onSelectFile(match.path, match.line, match.column);
    }
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
