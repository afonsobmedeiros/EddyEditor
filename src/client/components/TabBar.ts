import type { GitChangedFile } from '../../shared/types.js';
import { detectLanguage } from '../editor/languages.js';
import { fileTypeIcon, iconSvg, renderIconOrGlyph, type IconName } from '../icons.js';
import type { OpenTab } from '../state.js';

function tabGitClass(f: GitChangedFile): { cls: string; code: string; label: string } {
  if (f.conflicted) return { cls: 'conflict', code: '!', label: 'Git: Merge Conflict' };
  if (f.untracked) return { cls: 'untracked', code: 'U', label: 'Git: Untracked' };
  if (f.displayCode === 'D') return { cls: 'deleted', code: 'D', label: 'Git: Deleted' };
  if (f.displayCode === 'R' || f.displayCode === 'C') return { cls: 'renamed', code: f.displayCode, label: 'Git: Renamed' };
  if (f.displayCode === 'A') return { cls: 'added', code: 'A', label: 'Git: Added (Staged)' };
  return { cls: 'modified', code: 'M', label: f.staged ? 'Git: Staged' : 'Git: Modified' };
}

const CLOSE_ICON_HTML = iconSvg('close', 12);

export interface TabBarCallbacks {
  onSelect: (path: string) => void;
  onPin: (path: string) => void;
  onOpenToSide?: (path: string) => void;
  onRevealInFolder?: (path: string) => void;
  onOpenJiraInBrowser?: (jiraKey: string) => void;
  onClose: (path: string) => void;
  onCloseOthers: (path: string) => void;
  onCloseAll: () => void;
  onReorder: (fromPath: string, toPath: string) => void;
}

interface TabNodeEntry {
  el: HTMLElement;
  badgeEl: HTMLElement;
  nameEl: HTMLElement;
  gitBadgeEl: HTMLElement;
  dirtyEl: HTMLElement;
  metaSig: string;
}

export class TabBar {
  private container: HTMLElement;
  private scrollEl: HTMLElement;
  private overflowBtn: HTMLButtonElement;
  private overflowMenu: HTMLElement | null = null;
  private resizeObserver: ResizeObserver;
  private callbacks: TabBarCallbacks;
  private draggedPath: string | null = null;
  private activeMenu: HTMLElement | null = null;
  private gitStatusByPath = new Map<string, GitChangedFile>();
  private lastTabs: OpenTab[] = [];
  private lastActivePath: string | null = null;
  private tabNodes = new Map<string, TabNodeEntry>();
  private tabByPath = new Map<string, OpenTab>();

  constructor(container: HTMLElement, callbacks: TabBarCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scrollEl = document.createElement('div');
    this.scrollEl.className = 'tabbar-scroll';

    this.overflowBtn = document.createElement('button');
    this.overflowBtn.type = 'button';
    this.overflowBtn.className = 'tabbar-overflow-btn hidden';
    this.overflowBtn.title = 'Show all open tabs';
    this.overflowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.overflowMenu) {
        this.closeOverflowMenu();
      } else {
        this.showOverflowMenu();
      }
    });

    this.container.append(this.scrollEl, this.overflowBtn);

    this.scrollEl.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && this.scrollEl.scrollWidth > this.scrollEl.clientWidth) {
          this.scrollEl.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      },
      { passive: false },
    );

    this.resizeObserver = new ResizeObserver(() => this.updateOverflowState());
    this.resizeObserver.observe(this.container);
    this.resizeObserver.observe(this.scrollEl);

    document.addEventListener('click', () => {
      this.closeContextMenu();
      this.closeOverflowMenu();
    });

    // Single delegated listeners on the container instead of 7 listeners per tab
    this.container.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const tabEl = target?.closest<HTMLElement>('.tab-item');
      const tabPath = tabEl?.dataset.tabPath;
      if (!tabPath) return;
      if (target?.closest('.tab-close')) {
        e.stopPropagation();
        this.callbacks.onClose(tabPath);
        return;
      }
      this.callbacks.onSelect(tabPath);
    });

    this.container.addEventListener('dblclick', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.tab-close')) return;
      const tabPath = target?.closest<HTMLElement>('.tab-item')?.dataset.tabPath;
      if (tabPath) this.callbacks.onPin(tabPath);
    });

    this.container.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const tabPath = (e.target as HTMLElement | null)?.closest<HTMLElement>('.tab-item')?.dataset.tabPath;
      if (tabPath) {
        e.preventDefault();
        this.callbacks.onClose(tabPath);
      }
    });

    this.container.addEventListener('dragstart', (e) => {
      const tabPath = (e.target as HTMLElement | null)?.closest<HTMLElement>('.tab-item')?.dataset.tabPath;
      if (tabPath) this.draggedPath = tabPath;
    });

    this.container.addEventListener('dragover', (e) => {
      if ((e.target as HTMLElement | null)?.closest('.tab-item')) {
        e.preventDefault();
      }
    });

    this.container.addEventListener('drop', (e) => {
      const tabPath = (e.target as HTMLElement | null)?.closest<HTMLElement>('.tab-item')?.dataset.tabPath;
      if (!tabPath) return;
      e.preventDefault();
      if (this.draggedPath && this.draggedPath !== tabPath) {
        this.callbacks.onReorder(this.draggedPath, tabPath);
      }
      this.draggedPath = null;
    });

    this.container.addEventListener('contextmenu', (e) => {
      const tabPath = (e.target as HTMLElement | null)?.closest<HTMLElement>('.tab-item')?.dataset.tabPath;
      if (!tabPath) return;
      const tab = this.tabByPath.get(tabPath);
      if (!tab) return;
      e.preventDefault();
      this.showContextMenu(e.clientX, e.clientY, tab);
    });
  }

  public setGitStatus(statusByPath: Map<string, GitChangedFile>) {
    this.gitStatusByPath = statusByPath;
    if (this.lastTabs.length > 0) {
      this.render(this.lastTabs, this.lastActivePath);
    }
  }

  private createTabNode(tab: OpenTab): TabNodeEntry {
    const el = document.createElement('div');
    el.dataset.tabPath = tab.path;
    el.draggable = true;

    const badgeEl = document.createElement('span');
    badgeEl.className = 'tree-badge';

    const nameEl = document.createElement('span');
    nameEl.className = 'tab-name';

    const gitBadgeEl = document.createElement('span');
    gitBadgeEl.className = 'tab-git-badge hidden';

    const dirtyEl = document.createElement('span');
    dirtyEl.className = 'tab-dirty hidden';
    dirtyEl.title = 'Unsaved changes';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.innerHTML = CLOSE_ICON_HTML;
    closeBtn.title = 'Close tab';

    el.append(badgeEl, nameEl, gitBadgeEl, dirtyEl, closeBtn);
    return { el, badgeEl, nameEl, gitBadgeEl, dirtyEl, metaSig: '' };
  }

  private syncTabNode(entry: TabNodeEntry, tab: OpenTab, isActive: boolean) {
    const isJira = tab.kind === 'jira';
    const isPlugin = tab.kind === 'plugin';
    const isSettings = tab.kind === 'settings';
    const isGitDiff = tab.kind === 'git-diff';
    const isMerge = tab.kind === 'merge';
    const gitFile = isJira || isPlugin || isSettings || isGitDiff || isMerge ? undefined : this.gitStatusByPath.get(tab.path);
    const gitPres = gitFile ? tabGitClass(gitFile) : null;

    const metaSig = `${tab.kind || 'file'}|${tab.name}|${tab.pluginIcon || ''}|${tab.gitDiffPath || ''}|${tab.isPreview ? 1 : 0}|${tab.dirty ? 1 : 0}|${gitPres ? `${gitPres.cls}:${gitPres.code}` : ''}`;

    if (entry.metaSig !== metaSig) {
      const prevKindIcon = entry.metaSig.split('|').slice(0, 3).join('|');
      const nextKindIcon = `${tab.kind || 'file'}|${tab.name}|${tab.pluginIcon || ''}`;
      if (prevKindIcon !== nextKindIcon || !entry.metaSig) {
        if (isJira) {
          entry.badgeEl.innerHTML = iconSvg('jira', 13);
          entry.badgeEl.style.color = '#3b82f6';
        } else if (isPlugin) {
          entry.badgeEl.innerHTML = renderIconOrGlyph(tab.pluginIcon || 'puzzle', 13);
          entry.badgeEl.style.color = '#a78bfa';
        } else if (isSettings) {
          entry.badgeEl.innerHTML = iconSvg('settings', 13);
          entry.badgeEl.style.color = 'var(--accent)';
        } else if (isGitDiff) {
          entry.badgeEl.innerHTML = iconSvg('fileDiff', 13);
          entry.badgeEl.style.color = '#38bdf8';
        } else if (isMerge) {
          entry.badgeEl.innerHTML = iconSvg('gitMerge', 13);
          entry.badgeEl.style.color = '#f59e0b';
        } else {
          const lang = detectLanguage(tab.path);
          const fi = fileTypeIcon(tab.path, lang.id, lang.color, 13);
          entry.badgeEl.innerHTML = fi.html;
          entry.badgeEl.style.color = fi.color;
        }
        entry.nameEl.textContent = tab.name;
      }

      entry.el.className =
        'tab-item' +
        (isJira ? ' jira-tab' : '') +
        (isPlugin ? ' plugin-tab' : '') +
        (isSettings ? ' settings-tab' : '') +
        (isGitDiff ? ' git-diff-tab' : '') +
        (isMerge ? ' git-diff-tab' : '') +
        (gitPres ? ` git-st-${gitPres.cls}` : '') +
        (tab.isPreview ? ' preview' : '') +
        (isActive ? ' active' : '');

      entry.el.title = isGitDiff
        ? `Git Diff: ${tab.gitDiffPath || tab.name}`
        : isMerge
          ? `Merge Conflict Resolver: ${tab.gitDiffPath || tab.name}`
          : isJira || isPlugin || isSettings
          ? tab.name
          : gitPres
            ? `${tab.path} — ${gitPres.label}`
            : tab.path;

      if (gitPres) {
        entry.gitBadgeEl.className = `tab-git-badge git-st-${gitPres.cls}`;
        entry.gitBadgeEl.textContent = gitPres.code;
        entry.gitBadgeEl.title = gitPres.label;
      } else {
        entry.gitBadgeEl.className = 'tab-git-badge hidden';
      }

      entry.dirtyEl.classList.toggle('hidden', !tab.dirty);
      entry.metaSig = metaSig;
    } else {
      // Fast path on tab switch: only toggle the `active` class
      entry.el.classList.toggle('active', isActive);
    }
  }

  public render(tabs: OpenTab[], activePath: string | null) {
    this.lastTabs = tabs;
    this.lastActivePath = activePath;

    const nextPaths = new Set<string>();
    this.tabByPath.clear();
    for (const tab of tabs) {
      nextPaths.add(tab.path);
      this.tabByPath.set(tab.path, tab);
    }

    // Remove DOM nodes for closed tabs only
    for (const [p, entry] of this.tabNodes) {
      if (!nextPaths.has(p)) {
        entry.el.remove();
        this.tabNodes.delete(p);
      }
    }

    // Incremental reconcile in-place (0 DOM moves on normal tab switching)
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      let entry = this.tabNodes.get(tab.path);
      if (!entry) {
        entry = this.createTabNode(tab);
        this.tabNodes.set(tab.path, entry);
      }
      this.syncTabNode(entry, tab, tab.path === activePath);

      const currentChild = this.scrollEl.children[i];
      if (currentChild !== entry.el) {
        this.scrollEl.insertBefore(entry.el, currentChild || null);
      }
    }

    if (activePath) {
      const activeEntry = this.tabNodes.get(activePath);
      activeEntry?.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    this.updateOverflowState();
  }

  private updateOverflowState() {
    const isOverflowing = this.scrollEl.scrollWidth > this.scrollEl.clientWidth + 2;
    this.overflowBtn.classList.toggle('hidden', !isOverflowing);
    if (isOverflowing) {
      this.overflowBtn.innerHTML = `${iconSvg('chevronDown', 12)}<span>${this.lastTabs.length}</span>`;
    } else {
      this.closeOverflowMenu();
    }
  }

  private closeOverflowMenu() {
    if (this.overflowMenu) {
      this.overflowMenu.remove();
      this.overflowMenu = null;
    }
  }

  private showOverflowMenu() {
    this.closeContextMenu();
    this.closeOverflowMenu();
    const rect = this.overflowBtn.getBoundingClientRect();
    const menu = document.createElement('div');
    menu.className = 'context-menu tabbar-overflow-menu';
    menu.style.right = `${Math.max(6, window.innerWidth - rect.right)}px`;
    menu.style.top = `${rect.bottom + 2}px`;

    const header = document.createElement('div');
    header.className = 'tabbar-overflow-header';
    header.innerHTML = `<span>Open Tabs (${this.lastTabs.length})</span>`;
    const closeAllBtn = document.createElement('button');
    closeAllBtn.type = 'button';
    closeAllBtn.className = 'tabbar-overflow-close-all';
    closeAllBtn.textContent = 'Close All';
    closeAllBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeOverflowMenu();
      this.callbacks.onCloseAll();
    });
    header.appendChild(closeAllBtn);
    menu.appendChild(header);

    const list = document.createElement('div');
    list.className = 'tabbar-overflow-list';
    for (const tab of this.lastTabs) {
      const row = document.createElement('div');
      row.className = 'tabbar-overflow-row' + (tab.path === this.lastActivePath ? ' active' : '');
      row.title = tab.path;

      const label = document.createElement('span');
      label.className = 'tabbar-overflow-name';
      label.textContent = (tab.dirty ? '● ' : '') + tab.name;

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'tabbar-overflow-close';
      close.title = 'Close tab';
      close.innerHTML = CLOSE_ICON_HTML;
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onClose(tab.path);
        this.closeOverflowMenu();
      });

      row.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onSelect(tab.path);
        this.closeOverflowMenu();
      });

      row.append(label, close);
      list.appendChild(row);
    }
    menu.appendChild(list);
    document.body.appendChild(menu);
    this.overflowMenu = menu;
  }

  private closeContextMenu() {
    if (this.activeMenu) {
      this.activeMenu.remove();
      this.activeMenu = null;
    }
  }

  private showContextMenu(x: number, y: number, tab: OpenTab) {
    this.closeContextMenu();
    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 210)}px`;

    const add = (icon: IconName, label: string, fn: () => void) => {
      const btn = document.createElement('button');
      btn.innerHTML = `${iconSvg(icon, 14)}<span>${label}</span>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        fn();
      });
      menu.appendChild(btn);
    };

    const addSep = () => {
      const sep = document.createElement('div');
      sep.className = 'context-menu-sep';
      menu.appendChild(sep);
    };

    if (tab.kind === 'jira' && tab.jiraKey) {
      if (this.callbacks.onOpenJiraInBrowser) {
        add('externalLink', 'Open in Browser', () => this.callbacks.onOpenJiraInBrowser!(tab.jiraKey!));
      }
      add('copy', 'Copy Issue Key', () => {
        void navigator.clipboard.writeText(tab.jiraKey!);
      });
    } else if (tab.kind === 'plugin' || tab.kind === 'settings' || tab.kind === 'git-diff' || tab.kind === 'merge') {
      // Plugin / Settings / Git Diff / Merge custom view tab — Close actions added below
    } else {
      if (tab.isPreview) add('pin', 'Pin Tab', () => this.callbacks.onPin(tab.path));
      if (this.callbacks.onOpenToSide) add('split', 'Open to the Side', () => this.callbacks.onOpenToSide!(tab.path));
      if (this.callbacks.onRevealInFolder) add('folderExternal', 'Open Containing Folder', () => this.callbacks.onRevealInFolder!(tab.path));
      add('copy', 'Copy Relative Path', () => {
        void navigator.clipboard.writeText(tab.path);
      });
    }
    addSep();
    add('close', 'Close', () => this.callbacks.onClose(tab.path));
    add('close', 'Close Others', () => this.callbacks.onCloseOthers(tab.path));
    add('close', 'Close All', () => this.callbacks.onCloseAll());

    document.body.appendChild(menu);
    this.activeMenu = menu;
  }
}
