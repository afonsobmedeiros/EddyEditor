import { StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  hoverTooltip,
  keymap,
  ViewPlugin,
  type DecorationSet,
} from '@codemirror/view';
import type {
  EddyConfig,
  LspCompletionItem,
  LspDiagnostic,
  LspLocation,
  WsServerMessage,
} from '../../shared/types.js';
import { api } from '../api.js';

interface PendingReq<T> {
  resolve: (value: T) => void;
  timer: number;
}

const setDiagnosticsEffect = StateEffect.define<LspDiagnostic[]>();

class LspClientService {
  private reqCounter = 0;
  private pendingCompletions = new Map<string, PendingReq<LspCompletionItem[]>>();
  private pendingHovers = new Map<string, PendingReq<string | null>>();
  private pendingDefinitions = new Map<string, PendingReq<LspLocation[]>>();
  private docVersions = new Map<string, number>();
  private diagnosticsByPath = new Map<string, LspDiagnostic[]>();
  private diagnosticListeners = new Map<string, Set<(diags: LspDiagnostic[]) => void>>();
  private changeTimers = new Map<string, number>();

  private nextId(prefix: string): string {
    return `${prefix}-${++this.reqCounter}-${Date.now()}`;
  }

  public isLspEnabled(languageId: string, config: EddyConfig | null): boolean {
    return Boolean(config?.autocomplete.languages?.[languageId]?.lsp?.enabled);
  }

  public notifyOpen(path: string, languageId: string, text: string, config: EddyConfig | null) {
    if (!this.isLspEnabled(languageId, config)) return;
    const version = (this.docVersions.get(path) || 0) + 1;
    this.docVersions.set(path, version);
    api.sendWs({ type: 'lsp:open', languageId, path, text, version });
  }

  public notifyChange(path: string, languageId: string, text: string, config: EddyConfig | null) {
    if (!this.isLspEnabled(languageId, config)) return;
    const existing = this.changeTimers.get(path);
    if (existing !== undefined) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      this.changeTimers.delete(path);
      const version = (this.docVersions.get(path) || 0) + 1;
      this.docVersions.set(path, version);
      api.sendWs({ type: 'lsp:change', languageId, path, text, version });
    }, 150);
    this.changeTimers.set(path, timer);
  }

  public notifySave(path: string, languageId: string, text: string, config: EddyConfig | null) {
    if (!this.isLspEnabled(languageId, config)) return;
    api.sendWs({ type: 'lsp:save', languageId, path, text });
  }

  public notifyClose(path: string, languageId: string) {
    const existing = this.changeTimers.get(path);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      this.changeTimers.delete(path);
    }
    this.docVersions.delete(path);
    this.diagnosticsByPath.delete(path);
    api.sendWs({ type: 'lsp:close', languageId, path });
  }

  public requestCompletion(
    path: string,
    languageId: string,
    line0: number,
    char0: number,
  ): Promise<LspCompletionItem[]> {
    const requestId = this.nextId('cmp');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingCompletions.delete(requestId);
        resolve([]);
      }, 2500);
      this.pendingCompletions.set(requestId, { resolve, timer });
      api.sendWs({
        type: 'lsp:completion',
        requestId,
        languageId,
        path,
        line: line0,
        character: char0,
      });
    });
  }

  public requestHover(
    path: string,
    languageId: string,
    line0: number,
    char0: number,
  ): Promise<string | null> {
    const requestId = this.nextId('hov');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingHovers.delete(requestId);
        resolve(null);
      }, 2500);
      this.pendingHovers.set(requestId, { resolve, timer });
      api.sendWs({
        type: 'lsp:hover',
        requestId,
        languageId,
        path,
        line: line0,
        character: char0,
      });
    });
  }

  public requestDefinition(
    path: string,
    languageId: string,
    line0: number,
    char0: number,
  ): Promise<LspLocation[]> {
    const requestId = this.nextId('def');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingDefinitions.delete(requestId);
        resolve([]);
      }, 3000);
      this.pendingDefinitions.set(requestId, { resolve, timer });
      api.sendWs({
        type: 'lsp:definition',
        requestId,
        languageId,
        path,
        line: line0,
        character: char0,
      });
    });
  }

  public handleWsMessage(msg: WsServerMessage) {
    if (msg.type === 'lsp:completionResult') {
      const p = this.pendingCompletions.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingCompletions.delete(msg.requestId);
        p.resolve(msg.items);
      }
    } else if (msg.type === 'lsp:hoverResult') {
      const p = this.pendingHovers.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingHovers.delete(msg.requestId);
        p.resolve(msg.contents);
      }
    } else if (msg.type === 'lsp:definitionResult') {
      const p = this.pendingDefinitions.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingDefinitions.delete(msg.requestId);
        p.resolve(msg.locations);
      }
    } else if (msg.type === 'lsp:diagnostics') {
      this.diagnosticsByPath.set(msg.path, msg.diagnostics);
      const listeners = this.diagnosticListeners.get(msg.path);
      if (listeners) {
        for (const fn of listeners) fn(msg.diagnostics);
      }
    }
  }

  public getDiagnostics(path: string): LspDiagnostic[] {
    return this.diagnosticsByPath.get(path) || [];
  }

  public subscribeDiagnostics(path: string, listener: (diags: LspDiagnostic[]) => void): () => void {
    let set = this.diagnosticListeners.get(path);
    if (!set) {
      set = new Set();
      this.diagnosticListeners.set(path, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.diagnosticListeners.delete(path);
    };
  }

  public createEditorExtension(
    filePath: string,
    languageId: string,
    config: EddyConfig,
    onJump: (loc: LspLocation) => void,
    onNotify: (msg: string) => void,
  ): Extension {
    if (!this.isLspEnabled(languageId, config)) {
      return [];
    }

    const diagnosticsField = StateField.define<DecorationSet>({
      create() {
        return Decoration.none;
      },
      update(deco, tr) {
        let next = deco.map(tr.changes);
        for (const effect of tr.effects) {
          if (effect.is(setDiagnosticsEffect)) {
            const marks: Array<ReturnType<ReturnType<typeof Decoration.mark>['range']>> = [];
            for (const d of effect.value) {
              if (d.line < 1 || d.line > tr.state.doc.lines) continue;
              const startLine = tr.state.doc.line(d.line);
              const from = Math.min(startLine.to, startLine.from + Math.max(0, d.col - 1));
              const endLineObj =
                d.endLine >= 1 && d.endLine <= tr.state.doc.lines
                  ? tr.state.doc.line(d.endLine)
                  : startLine;
              const to = Math.max(
                from + 1,
                Math.min(endLineObj.to, endLineObj.from + Math.max(0, d.endCol - 1)),
              );
              if (from < tr.state.doc.length && from < to) {
                const cls = d.severity === 'error' ? 'cm-lsp-error' : 'cm-lsp-warning';
                marks.push(
                  Decoration.mark({
                    class: cls,
                    attributes: { title: `${d.source ? `[${d.source}] ` : ''}${d.message}` },
                  }).range(from, Math.min(to, tr.state.doc.length)),
                );
              }
            }
            marks.sort((a, b) => a.from - b.from || a.to - b.to);
            next = Decoration.set(marks, true);
          }
        }
        return next;
      },
      provide: (f) => EditorView.decorations.from(f),
    });

    const triggerDefinitionAt = async (view: EditorView, pos: number) => {
      const lineObj = view.state.doc.lineAt(pos);
      const line0 = lineObj.number - 1;
      const char0 = pos - lineObj.from;
      const locs = await this.requestDefinition(filePath, languageId, line0, char0);
      if (locs.length > 0) {
        onJump(locs[0]);
      } else {
        onNotify('No definition found');
      }
    };

    const hoverExt = hoverTooltip(async (view, pos) => {
      const lineObj = view.state.doc.lineAt(pos);
      const line0 = lineObj.number - 1;
      const char0 = pos - lineObj.from;

      // Also check local diagnostics at this line
      const diags = this.getDiagnostics(filePath).filter((d) => d.line === lineObj.number);
      const hoverText = await this.requestHover(filePath, languageId, line0, char0);

      if (!hoverText && diags.length === 0) return null;

      return {
        pos,
        above: true,
        create() {
          const dom = document.createElement('div');
          dom.className = 'lsp-hover-card';
          if (diags.length > 0) {
            const diagBox = document.createElement('div');
            diagBox.className = 'lsp-hover-diags';
            for (const d of diags) {
              const row = document.createElement('div');
              row.className = `lsp-diag-item ${d.severity}`;
              row.textContent = `${d.severity.toUpperCase()}: ${d.message}`;
              diagBox.appendChild(row);
            }
            dom.appendChild(diagBox);
          }
          if (hoverText) {
            const pre = document.createElement('pre');
            pre.className = 'lsp-hover-text';
            pre.textContent = hoverText;
            dom.appendChild(pre);
          }
          return { dom };
        },
      };
    }, { hoverTime: 350 });

    const defKeymap = keymap.of([
      {
        key: 'F12',
        run: (view) => {
          void triggerDefinitionAt(view, view.state.selection.main.head);
          return true;
        },
      },
    ]);

    const ctrlClickHandler = EditorView.domEventHandlers({
      mousedown: (ev, view) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.button === 0) {
          const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
          if (pos !== null) {
            ev.preventDefault();
            void triggerDefinitionAt(view, pos);
            return true;
          }
        }
        return false;
      },
    });

    const diagSyncPlugin = EditorView.updateListener.of((update) => {
      // One-time initial diagnostics push if already cached
      if (update.startState.doc.length === 0 && update.state.doc.length > 0) {
        const cached = this.getDiagnostics(filePath);
        if (cached.length > 0) {
          update.view.dispatch({ effects: setDiagnosticsEffect.of(cached) });
        }
      }
    });

    const diagSubscriber = ViewPlugin.fromClass(
      class {
        private unsub: () => void;
        constructor(view: EditorView) {
          const cached = lspClient.getDiagnostics(filePath);
          if (cached.length > 0) {
            queueMicrotask(() => {
              view.dispatch({ effects: setDiagnosticsEffect.of(cached) });
            });
          }
          this.unsub = lspClient.subscribeDiagnostics(filePath, (diags) => {
            view.dispatch({ effects: setDiagnosticsEffect.of(diags) });
          });
        }
        destroy() {
          this.unsub();
        }
      },
    );

    return [diagnosticsField, hoverExt, defKeymap, ctrlClickHandler, diagSyncPlugin, diagSubscriber];
  }
}

export const lspClient = new LspClientService();
