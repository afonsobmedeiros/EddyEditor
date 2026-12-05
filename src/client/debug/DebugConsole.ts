import { debugClient } from './debugClient.js';
import { debugStore, type DebugState } from './debugStore.js';

export class DebugConsole {
  private panelEl: HTMLElement;
  private resizerEl: HTMLElement;
  private logEl: HTMLElement;
  private inputEl: HTMLInputElement;
  private history: string[] = [];
  private historyIdx = -1;
  private lastLogCount = -1;

  constructor(hostColumn: HTMLElement) {
    this.resizerEl = document.createElement('div');
    this.resizerEl.className = 'dbg-console-resizer hidden';

    this.panelEl = document.createElement('section');
    this.panelEl.className = 'dbg-console-panel hidden';
    this.panelEl.id = 'dbg-console-panel';
    this.panelEl.innerHTML = `
      <div class="dbg-console-header">
        <span class="dbg-console-title">Debug Console & REPL</span>
        <div class="dbg-console-actions">
          <button type="button" class="dbg-link-btn" id="dbg-console-clear">Clear</button>
          <button type="button" class="dbg-mini-btn" id="dbg-console-close" title="Close Debug Console">✕</button>
        </div>
      </div>
      <div class="dbg-console-logs" id="dbg-console-logs"></div>
      <div class="dbg-console-repl">
        <span class="dbg-repl-prompt">&gt;</span>
        <input type="text" id="dbg-repl-input" placeholder="Evaluate expression in active stack frame (REPL)..." autocomplete="off" />
      </div>
    `;

    hostColumn.append(this.resizerEl, this.panelEl);
    this.logEl = this.panelEl.querySelector('#dbg-console-logs')!;
    this.inputEl = this.panelEl.querySelector<HTMLInputElement>('#dbg-repl-input')!;

    this.panelEl.querySelector('#dbg-console-clear')!.addEventListener('click', () => {
      debugStore.set({ consoleLogs: [] });
    });
    this.panelEl.querySelector('#dbg-console-close')!.addEventListener('click', () => {
      debugStore.set({ consoleOpen: false });
    });

    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const expr = this.inputEl.value.trim();
        if (!expr) return;
        this.history.unshift(expr);
        if (this.history.length > 50) this.history.pop();
        this.historyIdx = -1;
        this.inputEl.value = '';
        void this.evalRepl(expr);
      } else if (e.key === 'ArrowUp') {
        if (this.history.length > 0) {
          e.preventDefault();
          this.historyIdx = Math.min(this.history.length - 1, this.historyIdx + 1);
          this.inputEl.value = this.history[this.historyIdx];
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.historyIdx <= 0) {
          this.historyIdx = -1;
          this.inputEl.value = '';
        } else {
          this.historyIdx--;
          this.inputEl.value = this.history[this.historyIdx];
        }
      }
    });

    // Vertical drag resize
    let dragging = false;
    this.resizerEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      this.resizerEl.classList.add('dragging');
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const height = Math.max(120, Math.min(window.innerHeight * 0.65, window.innerHeight - e.clientY - 24));
      this.panelEl.style.height = `${Math.round(height)}px`;
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      this.resizerEl.classList.remove('dragging');
    });

    debugStore.subscribe((st) => this.render(st));
    this.render(debugStore.get());
  }

  private async evalRepl(expr: string) {
    debugStore.appendConsole('input', `> ${expr}\n`);
    const res = await debugClient.evaluate(expr, 'repl');
    if (res.error) {
      debugStore.appendConsole('stderr', `${res.error}\n`);
    } else {
      const suffix = res.typeName ? ` (${res.typeName})` : '';
      debugStore.appendConsole('result', `${res.result ?? ''}${suffix}\n`);
    }
  }

  public render(state: DebugState) {
    const visible = state.enabled && state.consoleOpen;
    this.panelEl.classList.toggle('hidden', !visible);
    this.resizerEl.classList.toggle('hidden', !visible);
    if (!visible) return;

    if (state.consoleLogs.length === this.lastLogCount) return;
    this.lastLogCount = state.consoleLogs.length;

    this.logEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const entry of state.consoleLogs) {
      const span = document.createElement('span');
      span.className = `dbg-log-line ${entry.category}`;
      span.textContent = entry.text;
      frag.appendChild(span);
    }
    this.logEl.appendChild(frag);
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }
}
