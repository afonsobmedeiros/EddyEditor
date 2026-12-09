import type { DebugVariable } from '../../shared/debugTypes.js';
import { debugClient } from './debugClient.js';
import { debugStore, type DebugState } from './debugStore.js';

export interface DebugSidebarCallbacks {
  getActiveFile: () => string | undefined;
  onOpenFile: (path: string, line: number, col?: number) => void;
  onOpenProfilesModal: () => void;
  onOpenDebugSettings: () => void;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class DebugSidebar {
  private root: HTMLElement;
  private cb: DebugSidebarCallbacks;
  private collapsed: Record<string, boolean> = {
    variables: false,
    watch: false,
    stack: false,
    breakpoints: false,
  };

  constructor(container: HTMLElement, callbacks: DebugSidebarCallbacks) {
    this.root = container;
    this.cb = callbacks;
    this.root.className = 'dbg-sidebar hidden';

    debugStore.subscribe((st) => this.render(st));
    this.render(debugStore.get());
  }

  private renderVarTree(vars: DebugVariable[], state: DebugState, depth = 0): string {
    if (vars.length === 0) {
      return `<div class="dbg-empty" style="padding-left:${12 + depth * 12}px">No variables</div>`;
    }
    return vars
      .map((v) => {
        const expandable = v.variablesReference > 0;
        const expanded = expandable && Boolean(state.expandedRefs[v.variablesReference]);
        const chevron = expandable ? (expanded ? '▾' : '▸') : '·';
        const childrenHtml =
          expanded && state.variablesByRef[v.variablesReference]
            ? this.renderVarTree(state.variablesByRef[v.variablesReference], state, depth + 1)
            : '';
        return (
          `<div class="dbg-var-row ${expandable ? 'expandable' : ''}" data-var-ref="${v.variablesReference}" style="padding-left:${8 + depth * 14}px" title="${escapeHtml(`${v.name}${v.type ? ` (${v.type})` : ''} = ${v.value}`)}">` +
          `<span class="dbg-chevron">${chevron}</span>` +
          `<span class="dbg-var-name">${escapeHtml(v.name)}</span>` +
          `<span class="dbg-var-eq">=</span>` +
          `<span class="dbg-var-val">${escapeHtml(v.value)}</span>` +
          (v.type ? `<span class="dbg-var-type">${escapeHtml(v.type)}</span>` : '') +
          `</div>${childrenHtml}`
        );
      })
      .join('');
  }

  public render(state: DebugState) {
    const show = state.enabled && state.sidebarActive;
    this.root.classList.toggle('hidden', !show);
    if (!show) return;

    const activeSession = state.snapshot.state === 'starting' || state.snapshot.state === 'running' || state.snapshot.state === 'paused';
    const profileOptions = [
      `<option value="__auto__" ${state.selectedProfileId === '__auto__' ? 'selected' : ''}>⚡ Plug & Play (Current File / Project)</option>`,
      `<option value="__auto_iis_express__" ${state.selectedProfileId === '__auto_iis_express__' ? 'selected' : ''}>🌐 .NET Web: IIS Express (Auto)</option>`,
      ...state.profiles.map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${state.selectedProfileId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.iis ? `IIS:${p.iis.mode}` : p.type)})</option>`,
      ),
    ].join('');

    // Variables section
    let varsBody = '<div class="dbg-empty">Pause execution to inspect variables</div>';
    if (state.snapshot.state === 'paused') {
      if (state.scopes.length === 0) {
        varsBody = '<div class="dbg-empty">Loading scopes...</div>';
      } else {
        varsBody = state.scopes
          .map((sc) => {
            const expanded = Boolean(state.expandedRefs[sc.variablesReference]);
            const childVars = state.variablesByRef[sc.variablesReference] || [];
            return (
              `<div class="dbg-scope-header" data-var-ref="${sc.variablesReference}">` +
              `<span class="dbg-chevron">${expanded ? '▾' : '▸'}</span>` +
              `<span>${escapeHtml(sc.name)}</span>` +
              `</div>` +
              (expanded ? this.renderVarTree(childVars, state, 1) : '')
            );
          })
          .join('');
      }
    }

    // Watch section
    const watchRows =
      state.watchItems.length === 0
        ? '<div class="dbg-empty">Add an expression to watch</div>'
        : state.watchItems
            .map((w) => {
              const display =
                state.snapshot.state !== 'paused'
                  ? '<span class="dbg-var-type">(not paused)</span>'
                  : w.error
                    ? `<span class="dbg-watch-err">${escapeHtml(w.error)}</span>`
                    : `<span class="dbg-var-val">${escapeHtml(w.value ?? '')}</span>`;
              return (
                `<div class="dbg-watch-row">` +
                `<span class="dbg-var-name">${escapeHtml(w.expression)}</span>` +
                `<span class="dbg-var-eq">=</span>` +
                `${display}` +
                `<button type="button" class="dbg-mini-btn" data-remove-watch="${escapeHtml(w.id)}" title="Remove watch">✕</button>` +
                `</div>`
              );
            })
            .join('');

    // Call Stack section
    const stackRows =
      state.snapshot.stackFrames.length === 0
        ? `<div class="dbg-empty">${activeSession ? 'Running...' : 'No active debug session'}</div>`
        : state.snapshot.stackFrames
            .map((f) => {
              const active = f.id === state.snapshot.activeFrameId;
              const loc = f.sourceName ? `${f.sourceName}:${f.line}` : `:${f.line}`;
              return (
                `<div class="dbg-stack-row ${active ? 'active' : ''}" data-frame-id="${f.id}">` +
                `<span class="dbg-stack-name">${escapeHtml(f.name)}</span>` +
                `<span class="dbg-stack-loc">${escapeHtml(loc)}</span>` +
                `</div>`
              );
            })
            .join('');

    // Breakpoints section
    const bpRows =
      state.breakpoints.length === 0
        ? '<div class="dbg-empty">Click the editor gutter (or F9) to add breakpoints</div>'
        : state.breakpoints
            .map((bp) => {
              const fileBase = bp.path.split('/').pop() || bp.path;
              return (
                `<div class="dbg-bp-row" data-bp-jump="${escapeHtml(bp.path)}" data-bp-line="${bp.line}">` +
                `<input type="checkbox" data-bp-toggle="${escapeHtml(bp.id)}" ${bp.enabled ? 'checked' : ''} />` +
                `<span class="dbg-bp-file" title="${escapeHtml(bp.path)}">${escapeHtml(fileBase)}</span>` +
                `<span class="dbg-bp-line">:${bp.line}</span>` +
                (bp.condition ? `<span class="dbg-bp-cond" title="Condition">${escapeHtml(bp.condition)}</span>` : '') +
                `<button type="button" class="dbg-mini-btn" data-bp-del="${escapeHtml(bp.id)}" title="Remove breakpoint">✕</button>` +
                `</div>`
              );
            })
            .join('');

    const detectedCount = state.adapters.filter((a) => a.detected).length;

    this.root.innerHTML = `
      <div class="dbg-launch-bar">
        <select class="dbg-profile-select" id="dbg-profile-select" title="Select Launch Profile">${profileOptions}</select>
        <div class="dbg-launch-actions">
          <button type="button" class="dbg-play-btn ${activeSession ? 'running' : ''}" id="dbg-btn-play" title="${activeSession ? 'Restart Debug (Ctrl+Shift+F5)' : 'Start Debugging (F5)'}">
            ${activeSession ? '↻ Restart' : '▶ Debug'}
          </button>
          ${activeSession ? '<button type="button" class="dbg-stop-btn" id="dbg-btn-stop" title="Stop Debugging (Shift+F5)">■</button>' : ''}
          <button type="button" class="dbg-icon-btn" id="dbg-btn-profiles" title="Configure Launch Profiles (.eddy/launch.json)">⚙</button>
          <button type="button" class="dbg-icon-btn" id="dbg-btn-console" title="Toggle Debug Console">⌘</button>
        </div>
        <div class="dbg-adapter-summary">
          <span>Adapters: ${detectedCount}/${state.adapters.length} ready</span>
          <button type="button" class="dbg-link-btn" id="dbg-btn-settings">Settings</button>
        </div>
      </div>

      <div class="dbg-sections">
        <section class="dbg-section ${this.collapsed.variables ? 'collapsed' : ''}">
          <div class="dbg-section-title" data-toggle-sec="variables">
            <span><span class="dbg-sec-caret">${this.collapsed.variables ? '▸' : '▾'}</span> Variables</span>
          </div>
          ${this.collapsed.variables ? '' : `<div class="dbg-section-body">${varsBody}</div>`}
        </section>

        <section class="dbg-section ${this.collapsed.watch ? 'collapsed' : ''}">
          <div class="dbg-section-title" data-toggle-sec="watch">
            <span><span class="dbg-sec-caret">${this.collapsed.watch ? '▸' : '▾'}</span> Watch (${state.watchItems.length})</span>
          </div>
          ${
            this.collapsed.watch
              ? ''
              : `<div class="dbg-watch-add"><input type="text" id="dbg-watch-input" placeholder="Add watch expression + Enter..." /></div><div class="dbg-section-body">${watchRows}</div>`
          }
        </section>

        <section class="dbg-section ${this.collapsed.stack ? 'collapsed' : ''}">
          <div class="dbg-section-title" data-toggle-sec="stack">
            <span><span class="dbg-sec-caret">${this.collapsed.stack ? '▸' : '▾'}</span> Call Stack (${state.snapshot.stackFrames.length})</span>
          </div>
          ${this.collapsed.stack ? '' : `<div class="dbg-section-body">${stackRows}</div>`}
        </section>

        <section class="dbg-section ${this.collapsed.breakpoints ? 'collapsed' : ''}">
          <div class="dbg-section-title" data-toggle-sec="breakpoints">
            <span><span class="dbg-sec-caret">${this.collapsed.breakpoints ? '▸' : '▾'}</span> Breakpoints (${state.breakpoints.length})</span>
            ${state.breakpoints.length > 0 ? '<button type="button" class="dbg-link-btn" id="dbg-clear-bps">Clear All</button>' : ''}
          </div>
          ${
            this.collapsed.breakpoints
              ? ''
              : `<div class="dbg-exc-row"><label><input type="checkbox" id="dbg-exc-uncaught" ${state.breakOnUncaught ? 'checked' : ''} /> Uncaught Exceptions</label><label><input type="checkbox" id="dbg-exc-all" ${state.breakOnAll ? 'checked' : ''} /> All Exceptions</label></div><div class="dbg-section-body">${bpRows}</div>`
          }
        </section>
      </div>
    `;

    this.bindEvents(activeSession);
  }

  private bindEvents(activeSession: boolean) {
    this.root.querySelector<HTMLSelectElement>('#dbg-profile-select')?.addEventListener('change', (e) => {
      debugStore.set({ selectedProfileId: (e.target as HTMLSelectElement).value }, true);
    });

    this.root.querySelector('#dbg-btn-play')?.addEventListener('click', () => {
      if (activeSession) {
        debugClient.restart(this.cb.getActiveFile());
      } else {
        debugClient.start(this.cb.getActiveFile());
      }
    });

    this.root.querySelector('#dbg-btn-stop')?.addEventListener('click', () => debugClient.stop());
    this.root.querySelector('#dbg-btn-profiles')?.addEventListener('click', () => this.cb.onOpenProfilesModal());
    this.root.querySelector('#dbg-btn-settings')?.addEventListener('click', () => this.cb.onOpenDebugSettings());
    this.root.querySelector('#dbg-btn-console')?.addEventListener('click', () => {
      debugStore.set({ consoleOpen: !debugStore.get().consoleOpen });
    });

    // Collapsible sections so user can dedicate full sidebar height to Variables / Call Stack / etc.
    this.root.querySelectorAll<HTMLElement>('[data-toggle-sec]').forEach((hdr) => {
      hdr.addEventListener('click', (e) => {
        if ((e.target as HTMLElement)?.closest('button')) return;
        const key = hdr.dataset.toggleSec!;
        this.collapsed[key] = !this.collapsed[key];
        this.render(debugStore.get());
      });
    });

    // Expand/collapse scopes & variables
    this.root.querySelectorAll<HTMLElement>('[data-var-ref]').forEach((el) => {
      const ref = Number(el.dataset.varRef || 0);
      if (ref > 0) {
        el.addEventListener('click', () => void debugClient.toggleVariableExpand(ref));
      }
    });

    // Watch input
    const watchInput = this.root.querySelector<HTMLInputElement>('#dbg-watch-input');
    watchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && watchInput.value.trim()) {
        debugStore.addWatch(watchInput.value.trim());
        watchInput.value = '';
        if (debugStore.get().snapshot.state === 'paused') {
          void debugClient.refreshWatches();
        }
      }
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-remove-watch]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        debugStore.removeWatch(btn.dataset.removeWatch!);
      });
    });

    // Call stack frame selection
    this.root.querySelectorAll<HTMLElement>('[data-frame-id]').forEach((el) => {
      el.addEventListener('click', () => {
        const frameId = Number(el.dataset.frameId);
        debugClient.selectFrame(frameId);
        void debugClient.refreshFrameData(frameId);
        const frame = debugStore.get().snapshot.stackFrames.find((f) => f.id === frameId);
        if (frame?.path) {
          this.cb.onOpenFile(frame.path, frame.line, frame.column);
        }
      });
    });

    // Breakpoint toggles & jump
    this.root.querySelectorAll<HTMLInputElement>('[data-bp-toggle]').forEach((chk) => {
      chk.addEventListener('click', (e) => e.stopPropagation());
      chk.addEventListener('change', () => {
        const changed = debugStore.toggleBreakpointEnabled(chk.dataset.bpToggle!);
        if (changed) {
          debugClient.syncBreakpointsForFile(changed.path, debugStore.getBreakpointsForFile(changed.path));
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-bp-del]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const path = debugStore.removeBreakpoint(btn.dataset.bpDel!);
        if (path) {
          debugClient.syncBreakpointsForFile(path, debugStore.getBreakpointsForFile(path));
        }
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-bp-jump]').forEach((row) => {
      row.addEventListener('click', () => {
        const p = row.dataset.bpJump;
        const line = Number(row.dataset.bpLine || 1);
        if (p) this.cb.onOpenFile(p, line, 1);
      });
    });

    this.root.querySelector('#dbg-clear-bps')?.addEventListener('click', () => {
      const paths = debugStore.clearAllBreakpoints();
      for (const p of paths) debugClient.syncBreakpointsForFile(p, []);
    });

    const uncaughtChk = this.root.querySelector<HTMLInputElement>('#dbg-exc-uncaught');
    const allChk = this.root.querySelector<HTMLInputElement>('#dbg-exc-all');
    const syncExc = () => debugClient.setExceptionBreakpoints(Boolean(uncaughtChk?.checked), Boolean(allChk?.checked));
    uncaughtChk?.addEventListener('change', syncExc);
    allChk?.addEventListener('change', syncExc);
  }
}
