import type { ActiveSolutionView, DotnetProjectKind, FileEntry, GitChangedFile } from '../../shared/types.js';
import { api } from '../api.js';
import { detectLanguage } from '../editor/languages.js';
import { fileTypeIcon, iconSvg, type IconName } from '../icons.js';

const SVG_SOLUTION_13 = iconSvg('solution', 13);

const PROJECT_KIND_VISUAL: Record<DotnetProjectKind, { icon: string; color: string; label: string }> = {
  webapi: { icon: iconSvg('projWebApi', 13), color: '#38bdf8', label: 'Web API' },
  web: { icon: iconSvg('projWeb', 13), color: '#60a5fa', label: 'Web App' },
  winforms: { icon: iconSvg('projWinForms', 13), color: '#a78bfa', label: 'Windows Forms' },
  wpf: { icon: iconSvg('projWpf', 13), color: '#e879f9', label: 'WPF' },
  worker: { icon: iconSvg('projWorker', 13), color: '#fb923c', label: 'Worker Service' },
  console: { icon: iconSvg('projConsole', 13), color: '#4ade80', label: 'Console App' },
  test: { icon: iconSvg('projTest', 13), color: '#facc15', label: 'Test Project' },
  maui: { icon: iconSvg('projMaui', 13), color: '#f472b6', label: 'MAUI / Mobile' },
  classlib: { icon: iconSvg('projClassLib', 13), color: '#818cf8', label: 'Class Library' },
  unknown: { icon: iconSvg('layers', 13), color: 'var(--accent)', label: '.NET Project' },
};

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function gitStatusPresentation(f: GitChangedFile): { cls: string; code: string; label: string } {
  if (f.conflicted) return { cls: 'conflict', code: '!', label: 'Git: Merge Conflict' };
  if (f.untracked) return { cls: 'untracked', code: 'U', label: 'Git: Untracked (Created)' };
  if (f.displayCode === 'D') return { cls: 'deleted', code: 'D', label: 'Git: Deleted' };
  if (f.displayCode === 'R' || f.displayCode === 'C') return { cls: 'renamed', code: f.displayCode, label: 'Git: Renamed' };
  if (f.displayCode === 'A') return { cls: 'added', code: 'A', label: 'Git: Added (Staged)' };
  return {
    cls: 'modified',
    code: 'M',
    label: f.staged && f.unstaged ? 'Git: Staged & Modified' : f.staged ? 'Git: Staged' : 'Git: Modified',
  };
}

// Pre-cached SVG snippets so rendering 2,000+ rows does zero repeated SVG template work
const SVG_CHEVRON_DOWN = iconSvg('chevronDown', 12);
const SVG_CHEVRON_RIGHT = iconSvg('chevronRight', 12);
const SVG_FOLDER_OPEN = iconSvg('folderOpen', 14);
const SVG_FOLDER_CLOSED = iconSvg('folder', 14);
const SVG_LAYERS_13 = iconSvg('layers', 13);

const fileIconCache = new Map<string, { html: string; color: string }>();
function getCachedFileIcon(fileName: string): { html: string; color: string } {
  const dotIdx = fileName.lastIndexOf('.');
  const key = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : fileName.toLowerCase();
  const hit = fileIconCache.get(key);
  if (hit) return hit;
  const lang = detectLanguage(fileName);
  const fi = fileTypeIcon(fileName, lang.id, lang.color, 14);
  const val = { html: fi.html, color: fi.color };
  if (fileIconCache.size < 400) fileIconCache.set(key, val);
  return val;
}

export interface FileTreeCallbacks {
  onOpenFile: (path: string, pin: boolean) => void;
  onFileDeleted: (path: string) => void;
  onFileRenamed: (oldPath: string, newPath: string) => void;
  onNotify: (msg: string) => void;
  getShowHidden?: () => boolean;
  onToggleShowHidden?: () => void;
}

export class FileTree {
  private container: HTMLElement;
  private filterInput: HTMLInputElement;
  private callbacks: FileTreeCallbacks;
  private expandedDirs = new Set<string>(['']);
  private dirCache = new Map<string, FileEntry[]>();
  private loadingDirs = new Set<string>();
  private selectedPath: string | null = null;
  private filterQuery = '';
  private filterDebounceTimer: number | null = null;
  private allWorkspaceFilesCache: string[] | null = null;
  private allWorkspaceFilesFetchedAt = 0;
  private activeMenu: HTMLElement | null = null;
  private gitStatusByPath = new Map<string, GitChangedFile>();
  private gitDirtyDirs = new Set<string>();
  private lastGitSig = '0:0:';
  private solutionView: ActiveSolutionView | null = null;
  private renderRafId: number | null = null;
  private pendingRefreshDirs = new Set<string>();
  private refreshDebounceTimer: number | null = null;

  constructor(
    container: HTMLElement,
    filterInput: HTMLInputElement,
    callbacks: FileTreeCallbacks,
  ) {
    this.container = container;
    this.filterInput = filterInput;
    this.callbacks = callbacks;

    this.filterInput.addEventListener('input', () => {
      if (this.filterDebounceTimer !== null) window.clearTimeout(this.filterDebounceTimer);
      this.filterDebounceTimer = window.setTimeout(() => {
        this.filterDebounceTimer = null;
        this.filterQuery = this.filterInput.value.trim().toLowerCase();
        if (this.filterQuery) {
          void this.ensureAllWorkspaceFiles().then(() => this.scheduleRender());
        }
        this.scheduleRender();
      }, 80);
    });

    document.addEventListener('click', () => this.closeContextMenu());

    // Delegated click / dblclick / contextmenu (3 listeners total regardless of tree size!)
    this.container.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-row');
      if (!row || row.classList.contains('missing')) return;
      e.stopPropagation();
      const relPath = row.dataset.path ?? '';
      const isDir = row.dataset.isDir === '1';
      if (isDir) {
        void this.toggleDir(relPath);
      } else {
        this.setSelected(relPath);
        this.callbacks.onOpenFile(relPath, false);
      }
    });

    this.container.addEventListener('dblclick', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-row');
      if (!row || row.dataset.isDir === '1' || row.classList.contains('missing')) return;
      e.stopPropagation();
      const relPath = row.dataset.path;
      if (relPath) this.callbacks.onOpenFile(relPath, true);
    });

    this.container.addEventListener('contextmenu', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-row');
      if (!row) {
        if (e.target !== this.container) return;
        e.preventDefault();
        this.showRootContextMenu(e.clientX, e.clientY);
        return;
      }
      if (row.classList.contains('missing')) return;
      e.preventDefault();
      e.stopPropagation();
      const relPath = row.dataset.path ?? '';
      const name = row.dataset.name || relPath.split('/').pop() || relPath;
      const isDirectory = row.dataset.isDir === '1';
      this.showContextMenu(e.clientX, e.clientY, { name, path: relPath, isDirectory });
    });
  }

  public setSolutionView(solution: ActiveSolutionView | null) {
    this.solutionView = solution;
    this.scheduleRender();
  }

  /** O(1) DOM selection update — never rebuilds the tree! */
  public setSelected(relPath: string | null) {
    if (this.selectedPath === relPath) return;
    this.selectedPath = relPath;
    const prev = this.container.querySelector<HTMLElement>('.tree-row.selected');
    if (prev) prev.classList.remove('selected');
    if (relPath) {
      const rows = this.container.querySelectorAll<HTMLElement>('.tree-row[data-is-dir="0"]');
      for (const r of rows) {
        if (r.dataset.path === relPath) {
          r.classList.add('selected');
          break;
        }
      }
    }
  }

  public setGitStatus(statusByPath: Map<string, GitChangedFile>, dirtyDirs: Set<string>) {
    // Skip re-rendering if Git decorations didn't actually change
    let sig = `${statusByPath.size}:${dirtyDirs.size}:`;
    let count = 0;
    for (const [k, v] of statusByPath) {
      sig += `${k}=${v.displayCode}${v.staged ? 1 : 0}${v.unstaged ? 1 : 0};`;
      if (++count > 200) break;
    }
    if (sig === this.lastGitSig) return;
    this.lastGitSig = sig;

    this.gitStatusByPath = statusByPath;
    this.gitDirtyDirs = dirtyDirs;
    this.scheduleRender();
  }

  /** Debounced surgical refresh for file-watcher bursts (only refreshes affected expanded folders!) */
  public scheduleRefreshForPath(changedRelPath: string) {
    const clean = changedRelPath.replace(/^[/\\]+/, '').replace(/\\/g, '/');
    const parent = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : '';

    // Only queue refresh if the affected parent directory is currently cached/expanded
    if (this.expandedDirs.has(parent) || this.dirCache.has(parent)) {
      this.pendingRefreshDirs.add(parent);
    } else if (!parent && (!this.solutionView || this.solutionView.projects.some((p) => p.dirRelPath === ''))) {
      this.pendingRefreshDirs.add('');
    } else {
      return;
    }

    if (this.refreshDebounceTimer !== null) window.clearTimeout(this.refreshDebounceTimer);
    this.refreshDebounceTimer = window.setTimeout(() => {
      this.refreshDebounceTimer = null;
      const dirs = Array.from(this.pendingRefreshDirs);
      this.pendingRefreshDirs.clear();
      if (dirs.length === 0) return;
      void this.refreshDirsParallel(dirs);
    }, 240);
  }

  private async refreshDirsParallel(dirs: string[]) {
    const unique = Array.from(new Set(dirs));
    await Promise.all(
      unique.map(async (dir) => {
        try {
          const { entries } = await api.listTree(dir);
          this.dirCache.set(dir, entries);
        } catch {
          this.expandedDirs.delete(dir);
          this.dirCache.delete(dir);
        }
      }),
    );
    this.scheduleRender();
  }

  public async refresh(dirPath = '') {
    try {
      if (this.solutionView && this.solutionView.projects.length > 0 && dirPath === '') {
        const hasExpandedProj = this.solutionView.projects.some(
          (p) => p.exists && this.expandedDirs.has(p.dirRelPath),
        );
        if (!hasExpandedProj) {
          const first = this.solutionView.projects.find((p) => p.exists);
          if (first) this.expandedDirs.add(first.dirRelPath);
        }
        const toLoad = Array.from(this.expandedDirs).filter(
          (expanded) => expanded !== '' || this.solutionView!.projects.some((p) => p.dirRelPath === ''),
        );
        await this.refreshDirsParallel(toLoad);
        return;
      }

      const toLoad = new Set<string>([dirPath]);
      for (const expanded of this.expandedDirs) {
        if (expanded && (dirPath === '' || expanded.startsWith(dirPath + '/'))) {
          toLoad.add(expanded);
        }
      }
      await this.refreshDirsParallel(Array.from(toLoad));
    } catch (err) {
      this.callbacks.onNotify(`Explorer error: ${(err as Error).message}`);
    }
  }

  public collapseAll() {
    this.expandedDirs.clear();
    if (!this.solutionView) {
      this.expandedDirs.add('');
    }
    this.scheduleRender();
  }

  public async expandAll(maxDirs = 120, maxDepth = 5) {
    const queue: Array<{ dir: string; depth: number }> = [];
    if (this.solutionView) {
      for (const proj of this.solutionView.projects) {
        if (proj.exists) {
          this.expandedDirs.add(proj.dirRelPath);
          queue.push({ dir: proj.dirRelPath, depth: 0 });
        }
      }
    } else {
      this.expandedDirs.add('');
      queue.push({ dir: '', depth: 0 });
    }

    let expandedCount = 0;
    while (queue.length > 0 && expandedCount < maxDirs) {
      const batch = queue.splice(0, 8);
      await Promise.all(
        batch.map(async ({ dir, depth }) => {
          let entries = this.dirCache.get(dir);
          if (!entries) {
            try {
              const res = await api.listTree(dir);
              entries = res.entries;
              this.dirCache.set(dir, entries);
            } catch {
              return;
            }
          }
          for (const entry of entries) {
            if (entry.isDirectory && expandedCount < maxDirs) {
              this.expandedDirs.add(entry.path);
              expandedCount++;
              if (depth + 1 < maxDepth) {
                queue.push({ dir: entry.path, depth: depth + 1 });
              }
            }
          }
        }),
      );
    }

    this.scheduleRender();
    if (expandedCount >= maxDirs) {
      this.callbacks.onNotify(`Expanded ${expandedCount} folders (limit reached for large workspace).`);
    }
  }

  public async promptCreate(type: 'file' | 'dir', baseDir = '') {
    const label = type === 'dir' ? 'New folder path' : 'New file path';
    const defaultVal = baseDir ? `${baseDir}/` : '';
    const input = window.prompt(`${label} (relative to workspace):`, defaultVal);
    if (!input || !input.trim()) return;
    const clean = input.trim().replace(/^[/\\]+/, '').replace(/\\/g, '/');
    try {
      await api.createEntry(clean, type);
      const parent = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : '';
      if (parent) this.expandedDirs.add(parent);
      await this.refresh(parent);
      if (type === 'file') {
        this.callbacks.onOpenFile(clean, true);
      }
    } catch (err) {
      this.callbacks.onNotify((err as Error).message);
    }
  }

  private async toggleDir(dirPath: string) {
    if (this.expandedDirs.has(dirPath)) {
      this.expandedDirs.delete(dirPath);
      this.scheduleRender();
      return;
    }
    this.expandedDirs.add(dirPath);
    if (!this.dirCache.has(dirPath)) {
      if (this.loadingDirs.has(dirPath)) return;
      this.loadingDirs.add(dirPath);
      this.scheduleRender();
      try {
        const { entries } = await api.listTree(dirPath);
        this.dirCache.set(dirPath, entries);
      } catch (err) {
        this.expandedDirs.delete(dirPath);
        this.callbacks.onNotify((err as Error).message);
      } finally {
        this.loadingDirs.delete(dirPath);
      }
    }
    this.scheduleRender();
  }

  private scheduleRender() {
    if (this.renderRafId !== null) return;
    this.renderRafId = window.requestAnimationFrame(() => {
      this.renderRafId = null;
      this.renderNow();
    });
  }

  private renderNow() {
    const scrollTop = this.container.scrollTop;
    const parts: string[] = [];
    if (this.solutionView && this.solutionView.projects.length > 0) {
      this.renderSolutionRootHtml(this.solutionView, parts);
    } else {
      this.renderLevelHtml('', 0, parts);
    }
    this.container.innerHTML = parts.join('');
    this.container.scrollTop = scrollTop;
  }

  private renderSolutionRootHtml(sol: ActiveSolutionView, out: string[]) {
    out.push(
      `<div class="sln-tree-banner" title="${esc(`${sol.slnPath} (${sol.projects.length} project(s) referenced in solution)`)}"` +
        `><span class="sln-tree-banner-icon" style="color:#c084fc">${SVG_SOLUTION_13}</span>` +
        `<span class="sln-tree-banner-name">${esc(sol.name)}</span>` +
        `<span class="sln-tree-banner-count">${sol.projects.length}</span></div>`,
    );

    const q = this.filterQuery;
    for (const proj of sol.projects) {
      if (
        q &&
        !proj.name.toLowerCase().includes(q) &&
        !proj.dirRelPath.toLowerCase().includes(q) &&
        !this.expandedDirs.has(proj.dirRelPath)
      ) {
        continue;
      }

      const isExpanded = proj.exists && this.expandedDirs.has(proj.dirRelPath);
      const kindMeta = PROJECT_KIND_VISUAL[proj.projectKind || 'unknown'] || PROJECT_KIND_VISUAL.unknown;
      const kindLabel = proj.projectKindLabel || kindMeta.label;
      const title = proj.exists
        ? `${proj.name} — ${kindLabel} (${proj.relPath})`
        : `${proj.name} — project folder not found (${proj.relPath})`;
      const dirtyHtml =
        proj.exists && this.gitDirtyDirs.has(proj.dirRelPath)
          ? '<span class="tree-git-dot" title="Contains modified or new Git files"></span>'
          : '';

      out.push(
        `<div class="tree-row sln-project-row${!proj.exists ? ' missing' : ''}" data-sln-project="${esc(proj.name)}" data-project-kind="${esc(proj.projectKind || 'unknown')}" data-path="${esc(proj.dirRelPath)}" data-name="${esc(proj.name)}" data-is-dir="1" style="padding-left:8px" title="${esc(title)}">` +
          `<span class="tree-chevron">${proj.exists ? (isExpanded ? SVG_CHEVRON_DOWN : SVG_CHEVRON_RIGHT) : ''}</span>` +
          `<span class="tree-badge" style="color:${proj.exists ? kindMeta.color : 'var(--fg-dim)'}" title="${esc(kindLabel)}">${kindMeta.icon}</span>` +
          `<span class="tree-label">${esc(proj.name)}</span>` +
          dirtyHtml +
          `</div>`,
      );

      if (isExpanded) {
        this.renderLevelHtml(proj.dirRelPath, 1, out);
      }
    }
  }

  private async ensureAllWorkspaceFiles(): Promise<string[]> {
    const now = Date.now();
    if (this.allWorkspaceFilesCache && now - this.allWorkspaceFilesFetchedAt < 8000) {
      return this.allWorkspaceFilesCache;
    }
    try {
      const res = await api.listAllFiles();
      this.allWorkspaceFilesCache = Array.isArray(res.files) ? res.files : [];
      this.allWorkspaceFilesFetchedAt = Date.now();
      return this.allWorkspaceFilesCache;
    } catch {
      return this.allWorkspaceFilesCache || [];
    }
  }

  private renderLevelHtml(dirPath: string, depth: number, out: string[]) {
    const q = this.filterQuery;
    if (q && depth === 0 && this.allWorkspaceFilesCache) {
      const matches = this.allWorkspaceFilesCache
        .filter((p) => p.toLowerCase().includes(q))
        .slice(0, 200);
      if (matches.length === 0) {
        out.push('<div class="tree-empty" style="padding:12px;font-size:12px;color:var(--fg-muted)">No matching files found.</div>');
        return;
      }
      for (const filePath of matches) {
        const name = filePath.split('/').pop() || filePath;
        const dirHint = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
        const lang = detectLanguage(filePath);
        const fi = fileTypeIcon(filePath, lang.id, lang.color, 13);
        const gitFile = this.gitStatusByPath.get(filePath);
        const gitPres = gitFile ? gitStatusPresentation(gitFile) : null;
        const selectedCls = this.selectedPath === filePath ? ' selected' : '';
        const gitCls = gitPres ? ` git-st-${gitPres.cls}` : '';
        out.push(
          `<div class="tree-row${selectedCls}${gitCls}" data-path="${esc(filePath)}" data-name="${esc(name)}" data-is-dir="0" style="padding-left:10px" title="${esc(filePath)}">` +
            `<span class="tree-chevron"></span>` +
            `<span class="tree-badge" style="color:${fi.color}">${fi.html}</span>` +
            `<span class="tree-label">${esc(name)}${dirHint ? ` <span style="opacity:.55;font-size:11px">${esc(dirHint)}</span>` : ''}</span>` +
            (gitPres ? `<span class="tree-git-badge git-st-${gitPres.cls}">${gitPres.code}</span>` : '') +
            `</div>`,
        );
      }
      return;
    }

    const entries = this.dirCache.get(dirPath);
    if (!entries) return;

    const padLeft = 8 + depth * 14;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (q && !entry.isDirectory && !entry.path.toLowerCase().includes(q)) {
        continue;
      }

      const isDir = entry.isDirectory;
      const isOpen = isDir && this.expandedDirs.has(entry.path);
      const gitFile = !isDir ? this.gitStatusByPath.get(entry.path) : undefined;
      const gitPres = gitFile ? gitStatusPresentation(gitFile) : null;
      const selectedCls = !isDir && this.selectedPath === entry.path ? ' selected' : '';
      const gitCls = gitPres ? ` git-st-${gitPres.cls}` : '';
      const hiddenCls = entry.isHidden ? ' is-hidden' : '';
      const hiddenSuffix = entry.isHidden ? ' (Hidden)' : '';
      const title = gitPres ? `${entry.path}${hiddenSuffix} — ${gitPres.label}` : `${entry.path}${hiddenSuffix}`;

      let badgeHtml: string;
      let chevronHtml = '';
      if (isDir) {
        chevronHtml = isOpen ? SVG_CHEVRON_DOWN : SVG_CHEVRON_RIGHT;
        badgeHtml = `<span class="tree-badge" style="color:${isOpen ? 'var(--accent)' : 'var(--fg-muted)'}">${isOpen ? SVG_FOLDER_OPEN : SVG_FOLDER_CLOSED}</span>`;
      } else {
        const fi = getCachedFileIcon(entry.name);
        badgeHtml = `<span class="tree-badge" style="color:${fi.color}">${fi.html}</span>`;
      }

      let rightBadgeHtml = '';
      if (gitPres) {
        rightBadgeHtml = `<span class="tree-git-badge git-st-${gitPres.cls}" title="${esc(gitPres.label)}">${gitPres.code}</span>`;
      } else if (isDir && this.gitDirtyDirs.has(entry.path)) {
        rightBadgeHtml = `<span class="tree-git-dot" title="Contains modified or new Git files"></span>`;
      }

      out.push(
        `<div class="tree-row${selectedCls}${gitCls}${hiddenCls}" data-path="${esc(entry.path)}" data-name="${esc(entry.name)}" data-is-dir="${isDir ? '1' : '0'}" style="padding-left:${padLeft}px" title="${esc(title)}">` +
          `<span class="tree-chevron">${chevronHtml}</span>` +
          badgeHtml +
          `<span class="tree-label">${esc(entry.name)}</span>` +
          rightBadgeHtml +
          `</div>`,
      );

      if (isOpen) {
        this.renderLevelHtml(entry.path, depth + 1, out);
      }
    }
  }

  private closeContextMenu() {
    if (this.activeMenu) {
      this.activeMenu.remove();
      this.activeMenu = null;
    }
  }

  private showRootContextMenu(x: number, y: number) {
    this.closeContextMenu();
    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 150)}px`;

    const addItem = (icon: IconName, label: string, onClick: () => void) => {
      const btn = document.createElement('button');
      btn.innerHTML = `${iconSvg(icon, 14)}<span>${label}</span>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    addItem('filePlus', 'New File...', () => void this.promptCreate('file', ''));
    addItem('folderPlus', 'New Folder...', () => void this.promptCreate('dir', ''));
    if (this.callbacks.onToggleShowHidden) {
      const showing = Boolean(this.callbacks.getShowHidden?.());
      addItem(
        showing ? 'eyeOff' : 'eye',
        showing ? 'Hide Hidden Files' : 'Show Hidden Files',
        () => this.callbacks.onToggleShowHidden?.(),
      );
    }
    const sep = document.createElement('div');
    sep.className = 'context-menu-sep';
    menu.appendChild(sep);
    addItem('folderExternal', 'Open Containing Folder', async () => {
      try {
        await api.revealInFolder('');
      } catch (err) {
        this.callbacks.onNotify((err as Error).message);
      }
    });

    document.body.appendChild(menu);
    this.activeMenu = menu;
  }

  private showContextMenu(x: number, y: number, entry: FileEntry) {
    this.closeContextMenu();
    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 240)}px`;

    const addItem = (icon: IconName, label: string, onClick: () => void, danger = false) => {
      const btn = document.createElement('button');
      btn.innerHTML = `${iconSvg(icon, 14)}<span>${label}</span>`;
      if (danger) btn.className = 'danger';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    const addSep = () => {
      const sep = document.createElement('div');
      sep.className = 'context-menu-sep';
      menu.appendChild(sep);
    };

    const baseDir = entry.isDirectory
      ? entry.path
      : entry.path.includes('/')
        ? entry.path.slice(0, entry.path.lastIndexOf('/'))
        : '';

    addItem('filePlus', 'New File here...', () => void this.promptCreate('file', baseDir));
    addItem('folderPlus', 'New Folder here...', () => void this.promptCreate('dir', baseDir));
    addSep();
    addItem('folderExternal', 'Open Containing Folder', async () => {
      try {
        await api.revealInFolder(entry.path);
      } catch (err) {
        this.callbacks.onNotify((err as Error).message);
      }
    });
    addItem('copy', 'Copy Relative Path', () => {
      void navigator.clipboard.writeText(entry.path);
      this.callbacks.onNotify(`Copied: ${entry.path}`);
    });
    if (this.callbacks.onToggleShowHidden) {
      const showing = Boolean(this.callbacks.getShowHidden?.());
      addItem(
        showing ? 'eyeOff' : 'eye',
        showing ? 'Hide Hidden Files' : 'Show Hidden Files',
        () => this.callbacks.onToggleShowHidden?.(),
      );
    }
    addSep();
    addItem('pencil', 'Rename...', async () => {
      const next = window.prompt('Rename to:', entry.path);
      if (!next || next.trim() === entry.path) return;
      try {
        const clean = next.trim().replace(/^[/\\]+/, '').replace(/\\/g, '/');
        await api.renameEntry(entry.path, clean);
        this.callbacks.onFileRenamed(entry.path, clean);
        await this.refresh('');
      } catch (err) {
        this.callbacks.onNotify((err as Error).message);
      }
    });
    addItem(
      'trash',
      'Delete',
      async () => {
        if (!window.confirm(`Delete "${entry.path}"?`)) return;
        try {
          await api.deleteEntry(entry.path);
          this.callbacks.onFileDeleted(entry.path);
          await this.refresh('');
        } catch (err) {
          this.callbacks.onNotify((err as Error).message);
        }
      },
      true,
    );

    document.body.appendChild(menu);
    this.activeMenu = menu;
  }
}
