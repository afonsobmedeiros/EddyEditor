import type { GitChangedFile } from '../../shared/types.js';
import { detectLanguage } from '../editor/languages.js';
import { fileTypeIcon, iconSvg, type IconName } from '../icons.js';
import type { OpenTab } from '../state.js';

function tabGitClass(f: GitChangedFile): { cls: string; code: string; label: string } {
  if (f.conflicted) return { cls: 'conflict', code: '!', label: 'Git: Merge Conflict' };
  if (f.untracked) return { cls: 'untracked', code: 'U', label: 'Git: Untracked' };
  if (f.displayCode === 'D') return { cls: 'deleted', code: 'D', label: 'Git: Deleted' };
  if (f.displayCode === 'R' || f.displayCode === 'C') return { cls: 'renamed', code: f.displayCode, label: 'Git: Renamed' };
  if (f.displayCode === 'A') return { cls: 'added', code: 'A', label: 'Git: Added (Staged)' };
  return { cls: 'modified', code: 'M', label: f.staged ? 'Git: Staged' : 'Git: Modified' };
}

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

export class TabBar {
  private container: HTMLElement;
  private callbacks: TabBarCallbacks;
  private draggedPath: string | null = null;
  private activeMenu: HTMLElement | null = null;
  private gitStatusByPath = new Map<string, GitChangedFile>();
  private lastTabs: OpenTab[] = [];
  private lastActivePath: string | null = null;

  constructor(container: HTMLElement, callbacks: TabBarCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    document.addEventListener('click', () => this.closeContextMenu());
  }

  public setGitStatus(statusByPath: Map<string, GitChangedFile>) {
    this.gitStatusByPath = statusByPath;
    if (this.lastTabs.length > 0) {
      this.render(this.lastTabs, this.lastActivePath);
    }
  }

  public render(tabs: OpenTab[], activePath: string | null) {
    this.lastTabs = tabs;
    this.lastActivePath = activePath;
    this.container.innerHTML = '';

    for (const tab of tabs) {
      const isJira = tab.kind === 'jira';
      const el = document.createElement('div');
      const gitFile = isJira ? undefined : this.gitStatusByPath.get(tab.path);
      const gitPres = gitFile ? tabGitClass(gitFile) : null;
      el.className = 'tab-item' + (isJira ? ' jira-tab' : '') + (gitPres ? ` git-st-${gitPres.cls}` : '');
      if (tab.path === activePath) el.classList.add('active');
      if (tab.isPreview) el.classList.add('preview');
      el.title = isJira ? tab.name : gitPres ? `${tab.path} — ${gitPres.label}` : tab.path;
      el.draggable = true;

      const badge = document.createElement('span');
      badge.className = 'tree-badge';
      if (isJira) {
        badge.innerHTML = iconSvg('jira', 13);
        badge.style.color = '#3b82f6';
      } else {
        const lang = detectLanguage(tab.path);
        const fi = fileTypeIcon(tab.path, lang.id, lang.color, 13);
        badge.innerHTML = fi.html;
        badge.style.color = fi.color;
      }

      const name = document.createElement('span');
      name.className = 'tab-name';
      name.textContent = tab.name;

      el.append(badge, name);

      if (gitPres) {
        const gBadge = document.createElement('span');
        gBadge.className = `tab-git-badge git-st-${gitPres.cls}`;
        gBadge.textContent = gitPres.code;
        gBadge.title = gitPres.label;
        el.appendChild(gBadge);
      }

      if (tab.dirty) {
        const dot = document.createElement('span');
        dot.className = 'tab-dirty';
        dot.title = 'Unsaved changes';
        el.appendChild(dot);
      }

      const closeBtn = document.createElement('button');
      closeBtn.className = 'tab-close';
      closeBtn.innerHTML = iconSvg('close', 12);
      closeBtn.title = 'Close tab';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onClose(tab.path);
      });
      el.appendChild(closeBtn);

      el.addEventListener('click', () => this.callbacks.onSelect(tab.path));
      el.addEventListener('dblclick', () => this.callbacks.onPin(tab.path));
      el.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          this.callbacks.onClose(tab.path);
        }
      });

      el.addEventListener('dragstart', () => {
        this.draggedPath = tab.path;
      });
      el.addEventListener('dragover', (e) => {
        e.preventDefault();
      });
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        if (this.draggedPath && this.draggedPath !== tab.path) {
          this.callbacks.onReorder(this.draggedPath, tab.path);
        }
        this.draggedPath = null;
      });

      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.showContextMenu(e.clientX, e.clientY, tab);
      });

      this.container.appendChild(el);
    }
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
