import type { FileEntry } from '../../shared/types.js';
import { api } from '../api.js';
import { detectLanguage } from '../editor/languages.js';
import { fileTypeIcon, iconSvg, type IconName } from '../icons.js';

export interface FileTreeCallbacks {
  onOpenFile: (path: string, pin: boolean) => void;
  onFileDeleted: (path: string) => void;
  onFileRenamed: (oldPath: string, newPath: string) => void;
  onNotify: (msg: string) => void;
}

export class FileTree {
  private container: HTMLElement;
  private filterInput: HTMLInputElement;
  private callbacks: FileTreeCallbacks;
  private expandedDirs = new Set<string>(['']);
  private dirCache = new Map<string, FileEntry[]>();
  private selectedPath: string | null = null;
  private filterQuery = '';
  private activeMenu: HTMLElement | null = null;

  constructor(
    container: HTMLElement,
    filterInput: HTMLInputElement,
    callbacks: FileTreeCallbacks,
  ) {
    this.container = container;
    this.filterInput = filterInput;
    this.callbacks = callbacks;

    this.filterInput.addEventListener('input', () => {
      this.filterQuery = this.filterInput.value.trim().toLowerCase();
      this.render();
    });

    document.addEventListener('click', () => this.closeContextMenu());

    this.container.addEventListener('contextmenu', (e) => {
      if (e.target !== this.container) return;
      e.preventDefault();
      this.showRootContextMenu(e.clientX, e.clientY);
    });
  }

  public setSelected(relPath: string | null) {
    this.selectedPath = relPath;
    this.render();
  }

  public async refresh(dirPath = '') {
    try {
      const { entries } = await api.listTree(dirPath);
      this.dirCache.set(dirPath, entries);
      // Refresh any currently expanded subdirectories under dirPath
      for (const expanded of Array.from(this.expandedDirs)) {
        if (expanded && (dirPath === '' || expanded.startsWith(dirPath + '/'))) {
          try {
            const sub = await api.listTree(expanded);
            this.dirCache.set(expanded, sub.entries);
          } catch {
            this.expandedDirs.delete(expanded);
            this.dirCache.delete(expanded);
          }
        }
      }
      this.render();
    } catch (err) {
      this.callbacks.onNotify(`Explorer error: ${(err as Error).message}`);
    }
  }

  public collapseAll() {
    this.expandedDirs.clear();
    this.expandedDirs.add('');
    this.render();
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
      this.render();
      return;
    }
    this.expandedDirs.add(dirPath);
    if (!this.dirCache.has(dirPath)) {
      try {
        const { entries } = await api.listTree(dirPath);
        this.dirCache.set(dirPath, entries);
      } catch (err) {
        this.callbacks.onNotify((err as Error).message);
      }
    }
    this.render();
  }

  private render() {
    this.container.innerHTML = '';
    const frag = document.createDocumentFragment();
    this.renderLevel('', 0, frag);
    this.container.appendChild(frag);
  }

  private renderLevel(dirPath: string, depth: number, target: DocumentFragment) {
    const entries = this.dirCache.get(dirPath) || [];
    for (const entry of entries) {
      if (
        this.filterQuery &&
        !entry.isDirectory &&
        !entry.path.toLowerCase().includes(this.filterQuery)
      ) {
        continue;
      }

      const row = document.createElement('div');
      row.className = 'tree-row' + (this.selectedPath === entry.path ? ' selected' : '');
      row.style.paddingLeft = `${8 + depth * 14}px`;
      row.title = entry.path;

      const chevron = document.createElement('span');
      chevron.className = 'tree-chevron';
      if (entry.isDirectory) {
        chevron.innerHTML = iconSvg(this.expandedDirs.has(entry.path) ? 'chevronDown' : 'chevronRight', 12);
      }

      const badge = document.createElement('span');
      badge.className = 'tree-badge';
      if (entry.isDirectory) {
        const isOpen = this.expandedDirs.has(entry.path);
        badge.innerHTML = iconSvg(isOpen ? 'folderOpen' : 'folder', 14);
        badge.style.color = isOpen ? 'var(--accent)' : 'var(--fg-muted)';
      } else {
        const lang = detectLanguage(entry.path);
        const fi = fileTypeIcon(entry.path, lang.id, lang.color, 14);
        badge.innerHTML = fi.html;
        badge.style.color = fi.color;
      }

      const label = document.createElement('span');
      label.className = 'tree-label';
      label.textContent = entry.name;

      row.append(chevron, badge, label);

      row.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectedPath = entry.path;
        if (entry.isDirectory) {
          void this.toggleDir(entry.path);
        } else {
          this.render();
          this.callbacks.onOpenFile(entry.path, false);
        }
      });

      row.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if (!entry.isDirectory) {
          this.callbacks.onOpenFile(entry.path, true);
        }
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.showContextMenu(e.clientX, e.clientY, entry);
      });

      target.appendChild(row);

      if (entry.isDirectory && this.expandedDirs.has(entry.path)) {
        this.renderLevel(entry.path, depth + 1, target);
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
