import { api, type SearchMatch } from '../api.js';
import { detectLanguage } from '../editor/languages.js';
import { extractSymbols, getSymbolBadge, type DocumentSymbol } from '../editor/outline.js';
import { store } from '../state.js';

export type PaletteMode = 'files' | 'search' | 'outline' | 'commands' | 'gotoLine';

export interface PaletteCommand {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

export class QuickOpenModal {
  private backdrop: HTMLElement;
  private onSelectFile: (path: string, line?: number, col?: number) => void;
  private onGoToLine: (line: number) => void;
  private getCommands: () => PaletteCommand[];

  private mode: PaletteMode = 'files';
  private allFiles: string[] = [];
  private filteredFiles: string[] = [];
  private filesLoading = false;
  private filesError: string | null = null;
  private searchMatches: SearchMatch[] = [];
  private allSymbols: DocumentSymbol[] = [];
  private filteredSymbols: DocumentSymbol[] = [];
  private filteredCommands: PaletteCommand[] = [];
  private selectedIndex = 0;
  private searchTimer: number | null = null;
  private caseSensitive = false;
  private useRegex = false;
  private currentInput = '';

  constructor(
    backdrop: HTMLElement,
    callbacks: {
      onSelectFile: (path: string, line?: number, col?: number) => void;
      onGoToLine: (line: number) => void;
      getCommands: () => PaletteCommand[];
    },
  ) {
    this.backdrop = backdrop;
    this.onSelectFile = callbacks.onSelectFile;
    this.onGoToLine = callbacks.onGoToLine;
    this.getCommands = callbacks.getCommands;
  }

  public async open(mode: PaletteMode) {
    this.mode = mode;
    this.selectedIndex = 0;
    this.searchMatches = [];
    this.currentInput = '';
    this.filesError = null;
    this.backdrop.classList.remove('hidden');

    if (mode === 'files') {
      this.filesLoading = true;
      this.filteredFiles = this.allFiles.slice(0, 80);
      this.renderShell();
      try {
        const res = await api.listAllFiles();
        this.allFiles = Array.isArray(res.files) ? res.files : [];
        this.filesLoading = false;
        this.filterFiles(this.currentInput);
        if (this.mode === 'files' && !this.backdrop.classList.contains('hidden')) {
          this.renderList();
        }
      } catch (err) {
        this.filesLoading = false;
        this.filesError = (err as Error).message || 'Failed to load workspace files';
        this.allFiles = [];
        this.filteredFiles = [];
        if (this.mode === 'files' && !this.backdrop.classList.contains('hidden')) {
          this.renderList();
        }
      }
      return;
    } else if (mode === 'outline') {
      const active = store.getActiveTab();
      this.allSymbols = active && !active.isBinary ? extractSymbols(active.content, active.languageId) : [];
      this.filteredSymbols = [...this.allSymbols];
    } else if (mode === 'commands') {
      this.filteredCommands = this.getCommands();
    }

    this.renderShell();
  }

  public close() {
    this.backdrop.classList.add('hidden');
    this.backdrop.innerHTML = '';
  }

  private renderShell() {
    const isSearch = this.mode === 'search';
    const placeholderMap: Record<PaletteMode, string> = {
      files: 'Type a file name to open... (or :line to jump)',
      search: 'Search text across workspace...',
      outline: 'Go to symbol in current file (@)...',
      commands: 'Type a command (> )...',
      gotoLine: 'Enter line number to jump to...',
    };

    this.backdrop.innerHTML = `
      <div class="modal-card palette-card">
        <div class="palette-input-wrap">
          <input
            type="text"
            id="palette-input"
            placeholder="${placeholderMap[this.mode]}"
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

    this.backdrop.onclick = (e) => {
      if (e.target === this.backdrop) this.close();
    };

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
      this.currentInput = input.value;

      if (this.mode === 'files') {
        this.filterFiles(input.value);
        this.renderList();
      } else if (this.mode === 'search') {
        this.triggerSearch(input.value);
      } else if (this.mode === 'outline') {
        const q = input.value.trim().toLowerCase();
        this.filteredSymbols = q
          ? this.allSymbols.filter((s) => s.name.toLowerCase().includes(q))
          : [...this.allSymbols];
        this.renderList();
      } else if (this.mode === 'commands') {
        const q = input.value.trim().toLowerCase();
        const all = this.getCommands();
        this.filteredCommands = q
          ? all.filter((c) => c.label.toLowerCase().includes(q))
          : all;
        this.renderList();
      } else if (this.mode === 'gotoLine') {
        this.renderList();
      }
    });

    input.addEventListener('keydown', (e) => {
      const count = this.getItemCount();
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

  private getItemCount(): number {
    switch (this.mode) {
      case 'files':
        return this.filteredFiles.length;
      case 'search':
        return this.searchMatches.length;
      case 'outline':
        return this.filteredSymbols.length;
      case 'commands':
        return this.filteredCommands.length;
      case 'gotoLine':
        return 1;
    }
  }

  private filterFiles(query: string) {
    const q = query.trim().toLowerCase();
    if (!q || q.startsWith(':')) {
      this.filteredFiles = this.allFiles.slice(0, 80);
      return;
    }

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

    if (this.mode === 'gotoLine' || (this.mode === 'files' && this.currentInput.trim().startsWith(':'))) {
      const raw = this.currentInput.trim().replace(/^:/, '');
      const lineNum = Number(raw);
      const active = store.getActiveTab();
      const totalLines = active ? active.content.split(/\r?\n/).length : 0;
      const msg =
        Number.isInteger(lineNum) && lineNum > 0
          ? `Jump to line ${lineNum} (of ${totalLines})`
          : `Type a line number between 1 and ${totalLines || 1}`;
      list.innerHTML = `<div class="palette-item selected"><div class="palette-item-title">${escapeHtml(msg)}</div></div>`;
      return;
    }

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
    } else if (this.mode === 'outline') {
      if (this.filteredSymbols.length === 0) {
        list.innerHTML = `<div style="padding:14px;text-align:center;color:var(--fg-muted)">No symbols found in active file</div>`;
        return;
      }
      this.filteredSymbols.forEach((sym, idx) => {
        const badge = getSymbolBadge(sym.kind);
        const item = document.createElement('div');
        item.className = 'palette-item' + (idx === this.selectedIndex ? ' selected' : '');
        item.innerHTML = `
          <div style="display:flex;align-items:center;gap:8px;min-width:0">
            <span class="tree-badge" style="color:${badge.color}">${badge.label}</span>
            <div class="palette-item-main">
              <div class="palette-item-title" style="font-family:var(--font-mono);font-size:12.5px">${escapeHtml(sym.name)}</div>
              <div class="palette-item-sub">${sym.detail ? escapeHtml(sym.detail) + ' · ' : ''}Line ${sym.line}</div>
            </div>
          </div>
          <span class="kbd">:${sym.line}</span>
        `;
        item.addEventListener('click', () => {
          this.selectedIndex = idx;
          this.confirmSelection();
        });
        list.appendChild(item);
      });
    } else if (this.mode === 'commands') {
      if (this.filteredCommands.length === 0) {
        list.innerHTML = `<div style="padding:14px;text-align:center;color:var(--fg-muted)">No matching commands</div>`;
        return;
      }
      this.filteredCommands.forEach((cmd, idx) => {
        const item = document.createElement('div');
        item.className = 'palette-item' + (idx === this.selectedIndex ? ' selected' : '');
        item.innerHTML = `
          <div class="palette-item-title">${escapeHtml(cmd.label)}</div>
          ${cmd.shortcut ? `<span class="kbd">${escapeHtml(cmd.shortcut)}</span>` : ''}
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
    if (this.mode === 'gotoLine' || (this.mode === 'files' && this.currentInput.trim().startsWith(':'))) {
      const lineNum = Number(this.currentInput.trim().replace(/^:/, ''));
      if (Number.isInteger(lineNum) && lineNum > 0) {
        this.close();
        this.onGoToLine(lineNum);
      }
      return;
    }

    if (this.mode === 'files') {
      const file = this.filteredFiles[this.selectedIndex];
      if (!file) return;
      this.close();
      this.onSelectFile(file);
    } else if (this.mode === 'outline') {
      const sym = this.filteredSymbols[this.selectedIndex];
      if (!sym) return;
      this.close();
      this.onGoToLine(sym.line);
    } else if (this.mode === 'commands') {
      const cmd = this.filteredCommands[this.selectedIndex];
      if (!cmd) return;
      this.close();
      cmd.run();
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
