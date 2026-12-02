import { detectLanguage } from '../editor/languages.js';
import type { OpenTab } from '../state.js';

export interface TabBarCallbacks {
  onSelect: (path: string) => void;
  onPin: (path: string) => void;
  onOpenToSide?: (path: string) => void;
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

  constructor(container: HTMLElement, callbacks: TabBarCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    document.addEventListener('click', () => this.closeContextMenu());
  }

  public render(tabs: OpenTab[], activePath: string | null) {
    this.container.innerHTML = '';

    for (const tab of tabs) {
      const el = document.createElement('div');
      el.className = 'tab-item';
      if (tab.path === activePath) el.classList.add('active');
      if (tab.isPreview) el.classList.add('preview');
      el.title = tab.path;
      el.draggable = true;

      const lang = detectLanguage(tab.path);
      const badge = document.createElement('span');
      badge.className = 'tree-badge';
      badge.textContent = lang.badge;
      badge.style.color = lang.color;

      const name = document.createElement('span');
      name.className = 'tab-name';
      name.textContent = tab.name;

      el.append(badge, name);

      if (tab.dirty) {
        const dot = document.createElement('span');
        dot.className = 'tab-dirty';
        dot.title = 'Unsaved changes';
        el.appendChild(dot);
      }

      const closeBtn = document.createElement('button');
      closeBtn.className = 'tab-close';
      closeBtn.textContent = '×';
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
    menu.style.left = `${Math.min(x, window.innerWidth - 180)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 150)}px`;

    const add = (label: string, fn: () => void) => {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        fn();
      });
      menu.appendChild(btn);
    };

    if (tab.isPreview) add('Pin Tab', () => this.callbacks.onPin(tab.path));
    if (this.callbacks.onOpenToSide) add('Open to the Side', () => this.callbacks.onOpenToSide!(tab.path));
    add('Close', () => this.callbacks.onClose(tab.path));
    add('Close Others', () => this.callbacks.onCloseOthers(tab.path));
    add('Close All', () => this.callbacks.onCloseAll());

    document.body.appendChild(menu);
    this.activeMenu = menu;
  }
}
