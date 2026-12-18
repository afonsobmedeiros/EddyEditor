import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import type {
  EddyConfig,
  ShellProfile,
  TerminalSessionInfo,
  WsServerMessage,
} from '../../shared/types.js';
import { api } from '../api.js';
import { getXtermTheme } from '../editor/themes.js';

interface MountedTerminal {
  id: string;
  term: Terminal;
  fitAddon: FitAddon;
  hostEl: HTMLElement;
}

export type TerminalDockPosition = 'bottom' | 'top' | 'left' | 'right';

export class TerminalPanel {
  private panelEl: HTMLElement;
  private resizerEl: HTMLElement;
  private onToggleVisibility: (visible: boolean) => void;
  private onNotify: (msg: string) => void;

  private headerEl!: HTMLElement;
  private tabsEl!: HTMLElement;
  private shellSelectEl!: HTMLSelectElement;
  private bodyEl!: HTMLElement;
  private dockPosition: TerminalDockPosition = 'bottom';

  private mounted = new Map<string, MountedTerminal>();
  private sessions: TerminalSessionInfo[] = [];
  private shells: ShellProfile[] = [];
  private activeId: string | null = null;
  private visible = false;
  private maximized = false;
  private config: EddyConfig | null = null;
  private pendingCreateRequestIds = new Set<string>();
  private pendingCommands = new Map<string, string>();
  private resizeObserver: ResizeObserver;

  constructor(
    panelEl: HTMLElement,
    resizerEl: HTMLElement,
    callbacks: {
      onToggleVisibility: (visible: boolean) => void;
      onNotify: (msg: string) => void;
    },
  ) {
    this.panelEl = panelEl;
    this.resizerEl = resizerEl;
    this.onToggleVisibility = callbacks.onToggleVisibility;
    this.onNotify = callbacks.onNotify;

    this.buildChrome();
    this.setupResizer();
    this.setupDockDrag();
    const savedDock = localStorage.getItem('eddy.terminal.dock') as TerminalDockPosition | null;
    if (savedDock && ['bottom', 'top', 'left', 'right'].includes(savedDock)) {
      this.setDockPosition(savedDock);
    } else {
      this.setDockPosition('bottom');
    }

    this.resizeObserver = new ResizeObserver(() => {
      if (this.visible) {
        this.fitActive();
      }
    });
    this.resizeObserver.observe(this.bodyEl);
  }

  private buildChrome() {
    this.panelEl.innerHTML = `
      <div class="terminal-header" title="Drag header to dock terminal (top, bottom, left, right)">
        <span class="terminal-drag-grip" title="Drag to dock terminal">⠿</span>
        <div class="terminal-tabs" id="terminal-tabs"></div>
        <div class="terminal-controls">
          <select class="shell-select" id="terminal-shell-select" title="Select shell for new terminal"></select>
          <button class="icon-btn" id="btn-term-new" title="New Terminal Instance">+ New</button>
          <button class="icon-btn" id="btn-term-clear" title="Clear Active Terminal">Clear</button>
          <button class="icon-btn" id="btn-term-dock" title="Cycle Dock Position (Bottom / Right / Left / Top)">◫</button>
          <button class="icon-btn" id="btn-term-max" title="Maximize / Restore Terminal">⤢</button>
          <button class="icon-btn" id="btn-term-close" title="Hide Terminal Panel (Ctrl+')">✕</button>
        </div>
      </div>
      <div class="terminal-body" id="terminal-body"></div>
    `;

    this.headerEl = this.panelEl.querySelector('.terminal-header') as HTMLElement;
    this.tabsEl = this.panelEl.querySelector('#terminal-tabs') as HTMLElement;
    this.shellSelectEl = this.panelEl.querySelector('#terminal-shell-select') as HTMLSelectElement;
    this.bodyEl = this.panelEl.querySelector('#terminal-body') as HTMLElement;

    this.panelEl.querySelector('#btn-term-dock')!.addEventListener('click', () => {
      const order: TerminalDockPosition[] = ['bottom', 'right', 'left', 'top'];
      const next = order[(order.indexOf(this.dockPosition) + 1) % order.length];
      this.setDockPosition(next);
    });

    this.panelEl.querySelector('#btn-term-new')!.addEventListener('click', () => {
      this.createTerminal(this.shellSelectEl.value || undefined);
    });

    this.panelEl.querySelector('#btn-term-clear')!.addEventListener('click', () => {
      if (this.activeId) {
        this.mounted.get(this.activeId)?.term.clear();
      }
    });

    this.panelEl.querySelector('#btn-term-max')!.addEventListener('click', () => {
      this.maximized = !this.maximized;
      this.panelEl.classList.toggle('maximized', this.maximized);
      requestAnimationFrame(() => this.fitActive());
    });

    this.panelEl.querySelector('#btn-term-close')!.addEventListener('click', () => {
      this.onToggleVisibility(false);
    });
  }

  public setDockPosition(pos: TerminalDockPosition) {
    this.dockPosition = pos;
    localStorage.setItem('eddy.terminal.dock', pos);
    const parent = this.panelEl.parentElement;
    if (parent) {
      parent.dataset.terminalDock = pos;
    }
    this.panelEl.dataset.dock = pos;
    this.resizerEl.dataset.dock = pos;
    // Reset inline dimension from the opposite axis
    if (pos === 'left' || pos === 'right') {
      this.panelEl.style.height = '';
      if (!this.panelEl.style.width) this.panelEl.style.width = '380px';
    } else {
      this.panelEl.style.width = '';
      if (!this.panelEl.style.height) this.panelEl.style.height = '260px';
    }
    requestAnimationFrame(() => this.fitActive());
  }

  private setupDockDrag() {
    let pointerDown = false;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let overlay: HTMLElement | null = null;
    let hoveredZone: TerminalDockPosition | null = null;

    const cleanup = () => {
      pointerDown = false;
      dragging = false;
      hoveredZone = null;
      if (overlay) {
        overlay.remove();
        overlay = null;
      }
      document.body.classList.remove('terminal-dock-dragging');
    };

    const showOverlay = () => {
      const parent = this.panelEl.parentElement;
      if (!parent || overlay) return;
      overlay = document.createElement('div');
      overlay.className = 'terminal-dock-overlay';
      overlay.innerHTML = `
        <div class="terminal-dock-zone zone-top" data-zone="top">Dock Top</div>
        <div class="terminal-dock-zone zone-bottom" data-zone="bottom">Dock Bottom</div>
        <div class="terminal-dock-zone zone-left" data-zone="left">Dock Left</div>
        <div class="terminal-dock-zone zone-right" data-zone="right">Dock Right</div>
      `;
      parent.appendChild(overlay);
      document.body.classList.add('terminal-dock-dragging');
    };

    this.headerEl.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, select, input, .terminal-tab-close')) return;
      pointerDown = true;
      dragging = false;
      startX = e.clientX;
      startY = e.clientY;
    });

    window.addEventListener('mousemove', (e) => {
      if (!pointerDown) return;
      if (!dragging && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
        dragging = true;
        showOverlay();
      }
      if (!dragging || !overlay) return;
      const rect = overlay.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
      let zone: TerminalDockPosition = 'bottom';
      if (relY < 0.25) zone = 'top';
      else if (relY > 0.75) zone = 'bottom';
      else if (relX < 0.35) zone = 'left';
      else if (relX > 0.65) zone = 'right';
      else zone = this.dockPosition;
      hoveredZone = zone;
      overlay.querySelectorAll<HTMLElement>('.terminal-dock-zone').forEach((el) => {
        el.classList.toggle('active', el.dataset.zone === zone);
      });
    });

    window.addEventListener('mouseup', () => {
      if (!pointerDown) return;
      if (dragging && hoveredZone) {
        this.setDockPosition(hoveredZone);
      }
      cleanup();
    });
  }

  private setupResizer() {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startSize = 260;

    this.resizerEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = this.panelEl.getBoundingClientRect();
      startSize = this.dockPosition === 'left' || this.dockPosition === 'right' ? rect.width : rect.height;
      this.maximized = false;
      this.panelEl.classList.remove('maximized');
      this.resizerEl.classList.add('dragging');
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      if (this.dockPosition === 'bottom') {
        const next = Math.max(120, Math.min(window.innerHeight * 0.75, startSize + (startY - e.clientY)));
        this.panelEl.style.height = `${next}px`;
      } else if (this.dockPosition === 'top') {
        const next = Math.max(120, Math.min(window.innerHeight * 0.75, startSize + (e.clientY - startY)));
        this.panelEl.style.height = `${next}px`;
      } else if (this.dockPosition === 'right') {
        const next = Math.max(220, Math.min(window.innerWidth * 0.7, startSize + (startX - e.clientX)));
        this.panelEl.style.width = `${next}px`;
      } else if (this.dockPosition === 'left') {
        const next = Math.max(220, Math.min(window.innerWidth * 0.7, startSize + (e.clientX - startX)));
        this.panelEl.style.width = `${next}px`;
      }
      this.fitActive();
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      this.resizerEl.classList.remove('dragging');
      this.fitActive();
    });
  }

  public setShells(shells: ShellProfile[], defaultShellId?: string) {
    this.shells = shells;
    const prevVal = this.shellSelectEl.value;
    this.shellSelectEl.innerHTML = '';

    for (const s of shells) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.isCustom ? `${s.name} (custom)` : s.name;
      opt.title = s.path;
      this.shellSelectEl.appendChild(opt);
    }

    if (prevVal && shells.some((s) => s.id === prevVal)) {
      this.shellSelectEl.value = prevVal;
    } else if (defaultShellId && defaultShellId !== 'auto' && shells.some((s) => s.id === defaultShellId)) {
      this.shellSelectEl.value = defaultShellId;
    } else if (shells.length > 0) {
      this.shellSelectEl.value = shells[0].id;
    }
  }

  public applyConfig(config: EddyConfig) {
    this.config = config;
    const xtermTheme = getXtermTheme(config.editor.theme);
    for (const m of this.mounted.values()) {
      m.term.options.theme = xtermTheme;
      m.term.options.fontFamily = config.terminal.fontFamily;
      m.term.options.fontSize = config.terminal.fontSize;
      m.term.options.cursorBlink = config.terminal.cursorBlink;
      m.term.options.scrollback = config.terminal.scrollback;
    }
    if (this.visible) {
      requestAnimationFrame(() => this.fitActive());
    }
  }

  public setVisible(visible: boolean) {
    this.visible = visible;
    this.panelEl.classList.toggle('hidden', !visible);
    this.resizerEl.classList.toggle('hidden', !visible);

    if (visible) {
      if (this.sessions.length === 0 && this.pendingCreateRequestIds.size === 0) {
        this.createTerminal(this.shellSelectEl.value || undefined);
      } else {
        if (!this.activeId && this.sessions.length > 0) {
          this.selectSession(this.sessions[0].id);
        }
        requestAnimationFrame(() => {
          this.fitActive();
          if (this.activeId) this.mounted.get(this.activeId)?.term.focus();
        });
      }
    }
  }

  public createTerminal(shellId?: string, title?: string, cwd?: string): string {
    const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.pendingCreateRequestIds.add(reqId);
    const estCols = Math.max(40, Math.floor((this.bodyEl.clientWidth || 800) / 8.5));
    const estRows = Math.max(8, Math.floor((this.bodyEl.clientHeight || 220) / 18));

    api.sendWs({
      type: 'terminal:create',
      requestId: reqId,
      shellId,
      title,
      cols: estCols,
      rows: estRows,
      cwd,
    });
    return reqId;
  }

  public runCommandInNewTerminal(command: string, title?: string, cwd?: string) {
    this.onToggleVisibility(true);
    const reqId = this.createTerminal(this.shellSelectEl.value || undefined, title, cwd);
    this.pendingCommands.set(reqId, command);
  }

  public handleWsMessage(msg: WsServerMessage) {
    switch (msg.type) {
      case 'terminal:list': {
        this.syncSessions(msg.sessions);
        break;
      }
      case 'terminal:created': {
        if (msg.requestId) this.pendingCreateRequestIds.delete(msg.requestId);
        if (!this.sessions.some((s) => s.id === msg.session.id)) {
          this.sessions.push(msg.session);
        }
        this.ensureMounted(msg.session.id);
        this.selectSession(msg.session.id);
        this.renderTabs();
        if (msg.requestId && this.pendingCommands.has(msg.requestId)) {
          const cmd = this.pendingCommands.get(msg.requestId)!;
          this.pendingCommands.delete(msg.requestId);
          window.setTimeout(() => {
            api.sendWs({ type: 'terminal:input', id: msg.session.id, data: `${cmd}\r` });
          }, 350);
        }
        break;
      }
      case 'terminal:buffer': {
        const m = this.ensureMounted(msg.id);
        m.term.reset();
        m.term.write(msg.data);
        break;
      }
      case 'terminal:output': {
        const m = this.ensureMounted(msg.id);
        m.term.write(msg.data);
        break;
      }
      case 'terminal:exit': {
        const m = this.mounted.get(msg.id);
        if (m) {
          m.term.writeln(`\r\n\x1b[90m[Process exited with code ${msg.exitCode}]\x1b[0m`);
        }
        break;
      }
      case 'terminal:error': {
        if (msg.requestId) this.pendingCreateRequestIds.delete(msg.requestId);
        this.onNotify(`Terminal error: ${msg.message}`);
        break;
      }
    }
  }

  private syncSessions(nextSessions: TerminalSessionInfo[]) {
    const nextIds = new Set(nextSessions.map((s) => s.id));

    // Dispose removed sessions
    for (const [id, m] of Array.from(this.mounted.entries())) {
      if (!nextIds.has(id)) {
        m.term.dispose();
        m.hostEl.remove();
        this.mounted.delete(id);
      }
    }

    // Mount and attach any existing server sessions we don't have locally yet
    for (const s of nextSessions) {
      if (!this.mounted.has(s.id)) {
        this.ensureMounted(s.id);
        api.sendWs({ type: 'terminal:attach', id: s.id });
      }
    }

    this.sessions = nextSessions;

    if (!this.activeId || !nextIds.has(this.activeId)) {
      this.activeId = nextSessions[nextSessions.length - 1]?.id ?? null;
    }

    this.updateActiveHost();
    this.renderTabs();
  }

  private ensureMounted(id: string): MountedTerminal {
    const existing = this.mounted.get(id);
    if (existing) return existing;

    const hostEl = document.createElement('div');
    hostEl.className = 'terminal-instance-host';
    this.bodyEl.appendChild(hostEl);

    const cfg = this.config;
    const term = new Terminal({
      fontFamily: cfg?.terminal.fontFamily || "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
      fontSize: cfg?.terminal.fontSize || 13,
      cursorBlink: cfg?.terminal.cursorBlink ?? true,
      scrollback: cfg?.terminal.scrollback || 5000,
      theme: getXtermTheme(cfg?.editor.theme || 'eddy-dark'),
      allowProposedApi: false,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(hostEl);

    // Native-like copy/paste ergonomics on Windows/Linux + Shift+Enter newline (Claude CLI / TUIs) + allow Ctrl+' toggle shortcut
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.key === 'Enter' && ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        if (ev.type === 'keydown') {
          // Send LF (\n / Ctrl+J), which inserts a newline in Claude Code CLI & TUIs over Windows ConPTY
          api.sendWs({ type: 'terminal:input', id, data: '\n' });
        }
        return false;
      }
      if (ev.type === 'keydown' && (ev.ctrlKey || ev.metaKey)) {
        if (ev.key === "'" || ev.code === 'Backquote') {
          return false;
        }
        if (ev.key.toLowerCase() === 'c' && term.hasSelection()) {
          void navigator.clipboard.writeText(term.getSelection());
          return false;
        }
        if (ev.key.toLowerCase() === 'v') {
          void navigator.clipboard.readText().then((text) => {
            if (text) api.sendWs({ type: 'terminal:input', id, data: text });
          });
          return false;
        }
      }
      return true;
    });

    term.onData((data) => {
      api.sendWs({ type: 'terminal:input', id, data });
    });

    term.onResize(({ cols, rows }) => {
      api.sendWs({ type: 'terminal:resize', id, cols, rows });
    });

    const mounted: MountedTerminal = { id, term, fitAddon, hostEl };
    this.mounted.set(id, mounted);
    return mounted;
  }

  private selectSession(id: string) {
    this.activeId = id;
    this.updateActiveHost();
    this.renderTabs();
    requestAnimationFrame(() => {
      this.fitActive();
      this.mounted.get(id)?.term.focus();
    });
  }

  private updateActiveHost() {
    for (const [id, m] of this.mounted.entries()) {
      m.hostEl.classList.toggle('active', id === this.activeId);
    }
  }

  private fitActive() {
    if (!this.visible || !this.activeId) return;
    const m = this.mounted.get(this.activeId);
    if (!m) return;
    try {
      m.fitAddon.fit();
    } catch {
      // ignore if hidden
    }
  }

  private renderTabs() {
    this.tabsEl.innerHTML = '';

    if (this.sessions.length === 0) {
      const empty = document.createElement('span');
      empty.style.cssText = 'font-size:12px;color:var(--fg-dim);padding:0 6px';
      empty.textContent = 'No active terminals';
      this.tabsEl.appendChild(empty);
      return;
    }

    for (const s of this.sessions) {
      const tab = document.createElement('div');
      tab.className = 'terminal-tab';
      if (s.id === this.activeId) tab.classList.add('active');
      if (s.exited) tab.classList.add('exited');
      tab.title = `${s.shellName} (${s.cwd})`;

      const label = document.createElement('span');
      label.textContent = s.exited ? `${s.title} (exited)` : s.title;

      const close = document.createElement('button');
      close.className = 'terminal-tab-close';
      close.textContent = '×';
      close.title = 'Kill terminal instance';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        api.sendWs({ type: 'terminal:kill', id: s.id });
      });

      tab.append(label, close);

      tab.addEventListener('click', () => this.selectSession(s.id));
      tab.addEventListener('dblclick', () => {
        const nextTitle = window.prompt('Rename terminal:', s.title);
        if (nextTitle && nextTitle.trim()) {
          api.sendWs({ type: 'terminal:rename', id: s.id, title: nextTitle.trim() });
        }
      });

      this.tabsEl.appendChild(tab);
    }
  }
}
