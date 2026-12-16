import type {
  MonorepoProjectEcosystem,
  MonorepoProjectItem,
  MonorepoProjectsResponse,
} from '../../shared/types.js';
import { api } from '../api.js';
import { iconSvg, type IconName } from '../icons.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normPath(p: string): string {
  return p.replace(/[\\/]+$/, '').toLowerCase();
}

function ecosystemIcon(eco: MonorepoProjectEcosystem): IconName {
  if (eco === 'folder') return 'folderOpen';
  if (eco === 'dotnet-sln') return 'layers';
  if (eco === 'dotnet-proj') return 'fileCode';
  if (eco === 'node') return 'fileJson';
  if (eco === 'python') return 'fileTerminal';
  return 'code';
}

function ecosystemFilterLabel(eco: MonorepoProjectEcosystem): string {
  switch (eco) {
    case 'dotnet-sln':
      return '.sln';
    case 'dotnet-proj':
      return '.csproj';
    case 'node':
      return 'Node';
    case 'python':
      return 'Python';
    case 'go':
      return 'Go';
    case 'rust':
      return 'Rust';
    case 'java':
      return 'Java';
    case 'php':
      return 'PHP';
    case 'ruby':
      return 'Ruby';
    case 'cpp':
      return 'C/C++';
    default:
      return 'Folder';
  }
}

export interface ProjectSwitcherCallbacks {
  onSelectProject: (item: MonorepoProjectItem) => Promise<void>;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export class ProjectSwitcherPanel {
  private container: HTMLElement;
  private cb: ProjectSwitcherCallbacks;
  private visible = false;
  private loading = false;
  private data: MonorepoProjectsResponse | null = null;
  private searchQuery = '';
  private ecosystemFilter: 'all' | MonorepoProjectEcosystem = 'all';
  private switchingId: string | null = null;

  constructor(container: HTMLElement, callbacks: ProjectSwitcherCallbacks) {
    this.container = container;
    this.cb = callbacks;
    this.container.className = 'proj-switcher-panel hidden';
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public async setVisible(visible: boolean) {
    this.visible = visible;
    this.container.classList.toggle('hidden', !visible);
    if (visible) {
      if (!this.data) {
        await this.load(false);
      } else {
        this.render();
      }
      window.setTimeout(() => {
        this.container.querySelector<HTMLInputElement>('#proj-switcher-search')?.focus();
      }, 20);
    }
  }

  public async load(forceRefresh = false) {
    this.loading = true;
    this.render();
    try {
      this.data = await api.getMonorepoProjects(forceRefresh);
    } catch (err) {
      this.cb.onNotify(`Project discovery failed: ${(err as Error).message}`);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private isItemActive(item: MonorepoProjectItem): boolean {
    if (!this.data) return false;
    const activeSln = this.data.activeSolutionPath ? normPath(this.data.activeSolutionPath) : null;
    if (item.ecosystem === 'dotnet-sln' && item.projectFile) {
      return activeSln !== null && normPath(item.projectFile) === activeSln;
    }
    if (activeSln !== null) return false;
    return normPath(item.dirPath) === normPath(this.data.currentRoot);
  }

  private getAvailableEcosystems(): MonorepoProjectEcosystem[] {
    if (!this.data) return [];
    const order: MonorepoProjectEcosystem[] = [
      'dotnet-sln',
      'dotnet-proj',
      'node',
      'python',
      'go',
      'rust',
      'java',
      'php',
      'ruby',
      'cpp',
    ];
    const present = new Set(this.data.projects.map((p) => p.ecosystem));
    return order.filter((e) => present.has(e));
  }

  private getFilteredItems(): MonorepoProjectItem[] {
    if (!this.data) return [];
    const q = this.searchQuery.trim().toLowerCase();
    return this.data.projects.filter((item) => {
      if (item.ecosystem !== 'folder' && this.ecosystemFilter !== 'all' && item.ecosystem !== this.ecosystemFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.relPath.toLowerCase().includes(q) ||
        (item.detail || '').toLowerCase().includes(q) ||
        item.badge.toLowerCase().includes(q)
      );
    });
  }

  private renderListHtml(): string {
    if (this.loading && !this.data) {
      return `<div class="proj-switcher-empty">Scanning repository for solutions &amp; projects...</div>`;
    }
    if (!this.data || this.data.projects.length === 0) {
      return `<div class="proj-switcher-empty">No projects detected in this repository.</div>`;
    }
    const items = this.getFilteredItems();
    if (items.length === 0) {
      return `<div class="proj-switcher-empty">No projects match "${esc(this.searchQuery)}".</div>`;
    }

    return items
      .map((item) => {
        const active = this.isItemActive(item);
        const switching = this.switchingId === item.id;
        const subtitle =
          item.ecosystem === 'folder'
            ? item.dirPath
            : [item.relPath || '(repo root)', item.detail].filter(Boolean).join(' · ');
        return `
          <div class="proj-switcher-row${active ? ' active' : ''}${switching ? ' switching' : ''}${item.ecosystem === 'folder' ? ' is-folder' : ''}" data-proj-id="${esc(item.id)}" title="${esc(item.projectFile || item.dirPath)}">
            <span class="proj-row-icon eco-${item.ecosystem}">${iconSvg(ecosystemIcon(item.ecosystem), 14)}</span>
            <div class="proj-row-meta">
              <div class="proj-row-top">
                <span class="proj-row-name">${esc(item.name)}</span>
                ${active ? '<span class="proj-pill active">Active</span>' : ''}
                ${switching ? '<span class="proj-pill active">Opening...</span>' : ''}
                ${item.ecosystem !== 'folder' ? `<span class="proj-pill eco-${item.ecosystem}">${esc(item.badge)}</span>` : ''}
              </div>
              <div class="proj-row-sub">${esc(subtitle)}</div>
            </div>
            ${
              item.ecosystem !== 'folder'
                ? `<button type="button" class="proj-pin-btn${item.pinned ? ' pinned' : ''}" data-proj-pin="${esc(item.id)}" title="${item.pinned ? 'Unpin project' : 'Pin project to top'}">${iconSvg('pin', 11)}</button>`
                : ''
            }
          </div>
        `;
      })
      .join('');
  }

  private render() {
    if (!this.visible) return;
    const ecos = this.getAvailableEcosystems();
    const projectCount = this.data ? Math.max(0, this.data.projects.length - 1) : 0;

    this.container.innerHTML = `
      <div class="proj-switcher-top">
        <div class="proj-switcher-title-row">
          <span class="proj-switcher-heading">
            ${iconSvg('layers', 13)}
            <span>Solutions &amp; Projects</span>
            ${this.data ? `<span class="proj-count-pill">${projectCount}</span>` : ''}
          </span>
          <div class="proj-switcher-top-actions">
            <button type="button" class="proj-icon-btn${this.loading ? ' spinning' : ''}" id="proj-switcher-refresh" title="Rescan repository for projects">${iconSvg('refresh', 12)}</button>
            <button type="button" class="proj-icon-btn" id="proj-switcher-close" title="Back to File Explorer">${iconSvg('close', 12)}</button>
          </div>
        </div>
        <div class="proj-switcher-search-wrap">
          ${iconSvg('search', 12)}
          <input type="text" id="proj-switcher-search" value="${esc(this.searchQuery)}" placeholder="Search solutions &amp; projects..." autocomplete="off" spellcheck="false" />
        </div>
        ${
          ecos.length > 1
            ? `<div class="proj-eco-chips">
                <button type="button" class="proj-eco-chip${this.ecosystemFilter === 'all' ? ' active' : ''}" data-proj-eco="all">All</button>
                ${ecos
                  .map(
                    (e) =>
                      `<button type="button" class="proj-eco-chip${this.ecosystemFilter === e ? ' active' : ''}" data-proj-eco="${e}">${esc(ecosystemFilterLabel(e))}</button>`,
                  )
                  .join('')}
              </div>`
            : ''
        }
      </div>
      <div class="proj-switcher-list" id="proj-switcher-list">
        ${this.renderListHtml()}
      </div>
    `;

    this.bindEvents();
  }

  private updateListOnly() {
    const listEl = this.container.querySelector('#proj-switcher-list');
    if (listEl) {
      listEl.innerHTML = this.renderListHtml();
      this.bindRowEvents();
    }
  }

  private bindEvents() {
    this.container.querySelector('#proj-switcher-close')?.addEventListener('click', () => {
      this.cb.onClose();
    });
    this.container.querySelector('#proj-switcher-refresh')?.addEventListener('click', () => {
      void this.load(true);
    });

    const searchInput = this.container.querySelector<HTMLInputElement>('#proj-switcher-search');
    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.updateListOnly();
    });
    searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.cb.onClose();
      } else if (e.key === 'Enter') {
        const first = this.getFilteredItems()[0];
        if (first) void this.selectItem(first);
      }
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-proj-eco]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const eco = btn.dataset.projEco as 'all' | MonorepoProjectEcosystem | undefined;
        if (!eco) return;
        this.ecosystemFilter = eco;
        this.render();
      });
    });

    this.bindRowEvents();
  }

  private bindRowEvents() {
    this.container.querySelectorAll<HTMLElement>('[data-proj-id]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const id = row.dataset.projId;
        const item = this.data?.projects.find((p) => p.id === id);
        if (!item) return;
        if (this.isItemActive(item)) {
          this.cb.onClose();
          return;
        }
        void this.selectItem(item);
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-proj-pin]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.projPin;
        if (!id || !this.data) return;
        try {
          this.data = await api.togglePinMonorepoProject(this.data.repoRoot, id);
          this.render();
        } catch (err) {
          this.cb.onNotify((err as Error).message);
        }
      });
    });
  }

  private async selectItem(item: MonorepoProjectItem) {
    if (this.switchingId) return;
    this.switchingId = item.id;
    this.updateListOnly();
    try {
      await this.cb.onSelectProject(item);
    } catch (err) {
      this.switchingId = null;
      this.updateListOnly();
      this.cb.onNotify(`Failed to switch project: ${(err as Error).message}`);
    }
  }
}
