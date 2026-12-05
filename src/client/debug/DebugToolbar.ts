import { debugClient } from './debugClient.js';
import { debugStore, type DebugState } from './debugStore.js';

export class DebugToolbar {
  private el: HTMLElement;
  private getActiveFile: () => string | undefined;

  constructor(parent: HTMLElement, getActiveFile: () => string | undefined) {
    this.getActiveFile = getActiveFile;
    this.el = document.createElement('div');
    this.el.className = 'dbg-toolbar hidden';
    this.el.id = 'dbg-floating-toolbar';
    parent.appendChild(this.el);

    debugStore.subscribe((st) => this.render(st));
    this.render(debugStore.get());
  }

  public render(state: DebugState) {
    const snap = state.snapshot;
    const active = state.enabled && (snap.state === 'starting' || snap.state === 'running' || snap.state === 'paused');
    this.el.classList.toggle('hidden', !active);
    if (!active) return;

    const isPaused = snap.state === 'paused';
    const statusLabel = snap.state === 'paused' ? 'Paused' : snap.state === 'starting' ? 'Starting' : 'Running';

    this.el.innerHTML = `
      <span class="dbg-tb-dot ${snap.state}"></span>
      <span class="dbg-tb-title" title="${snap.adapterName || ''}">${snap.profileName || 'Debug'} · ${statusLabel}</span>
      <span class="dbg-tb-sep"></span>
      ${
        isPaused
          ? '<button type="button" class="dbg-tb-btn primary" data-act="continue" title="Continue (F5)">▶</button>'
          : '<button type="button" class="dbg-tb-btn" data-act="pause" title="Pause (F6)">❚❚</button>'
      }
      <button type="button" class="dbg-tb-btn" data-act="next" title="Step Over (F10)" ${isPaused ? '' : 'disabled'}>↷</button>
      <button type="button" class="dbg-tb-btn" data-act="stepIn" title="Step Into (F11)" ${isPaused ? '' : 'disabled'}>↓</button>
      <button type="button" class="dbg-tb-btn" data-act="stepOut" title="Step Out (Shift+F11)" ${isPaused ? '' : 'disabled'}>↑</button>
      <button type="button" class="dbg-tb-btn" data-act="restart" title="Restart (Ctrl+Shift+F5)">↻</button>
      <button type="button" class="dbg-tb-btn danger" data-act="stop" title="Stop (Shift+F5)">■</button>
      <span class="dbg-tb-sep"></span>
      <button type="button" class="dbg-tb-btn ${state.consoleOpen ? 'active' : ''}" data-act="console" title="Toggle Debug Console">Console</button>
    `;

    this.el.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'continue') debugClient.continue();
        else if (act === 'pause') debugClient.pause();
        else if (act === 'next') debugClient.next();
        else if (act === 'stepIn') debugClient.stepIn();
        else if (act === 'stepOut') debugClient.stepOut();
        else if (act === 'restart') debugClient.restart(this.getActiveFile());
        else if (act === 'stop') debugClient.stop();
        else if (act === 'console') debugStore.set({ consoleOpen: !debugStore.get().consoleOpen });
      });
    });
  }
}
