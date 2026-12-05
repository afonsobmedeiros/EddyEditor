import { RangeSet, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  hoverTooltip,
  ViewPlugin,
  type DecorationSet,
} from '@codemirror/view';
import type { DebugBreakpoint } from '../../shared/debugTypes.js';
import type { EddyConfig } from '../../shared/types.js';
import { debugClient } from './debugClient.js';
import { debugStore } from './debugStore.js';

const syncDebugDecorationsEffect = StateEffect.define<{
  breakpoints: DebugBreakpoint[];
  pausedLine: number | null;
}>();

class BreakpointMarker extends GutterMarker {
  constructor(
    private readonly enabled: boolean,
    private readonly verified: boolean,
    private readonly conditional: boolean,
    private readonly isPausedHere: boolean,
  ) {
    super();
  }

  public toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-dbg-marker';
    if (this.isPausedHere) el.classList.add('paused');
    if (this.enabled) {
      el.classList.add('bp');
      if (!this.verified) el.classList.add('unverified');
      if (this.conditional) el.classList.add('conditional');
    } else if (!this.isPausedHere) {
      el.classList.add('bp-disabled');
    }
    el.title = this.isPausedHere
      ? 'Paused here (right-click gutter for conditional breakpoint)'
      : this.conditional
        ? 'Conditional breakpoint (click to remove, right-click to edit condition)'
        : this.enabled
          ? 'Breakpoint (click to remove, right-click for condition)'
          : 'Disabled breakpoint';
    return el;
  }

  public eq(other: GutterMarker): boolean {
    return (
      other instanceof BreakpointMarker &&
      other.enabled === this.enabled &&
      other.verified === this.verified &&
      other.conditional === this.conditional &&
      other.isPausedHere === this.isPausedHere
    );
  }
}

const pausedLineDeco = Decoration.line({ class: 'cm-dbg-paused-line' });

/**
 * Self-contained CodeMirror 6 Debug Extension:
 * - Clickable breakpoint gutter (left-click toggle, right-click conditional breakpoint)
 * - Highlighted yellow paused line + gutter arrow
 * - Hover variable inspection while paused
 * Returns [] when debug.enabled === false (zero runtime cost).
 */
export function createDebugEditorExtension(filePath: string, config: EddyConfig): Extension {
  if (config.debug?.enabled === false) {
    return [];
  }

  const computeMarkers = (doc: EditorView['state']['doc'], bps: DebugBreakpoint[], pausedLine: number | null) => {
    const byLine = new Map<number, DebugBreakpoint>();
    for (const bp of bps) {
      if (bp.line >= 1 && bp.line <= doc.lines) {
        byLine.set(bp.line, bp);
      }
    }
    const lines = new Set<number>(byLine.keys());
    if (pausedLine && pausedLine >= 1 && pausedLine <= doc.lines) {
      lines.add(pausedLine);
    }
    const sorted = Array.from(lines).sort((a, b) => a - b);
    const items = sorted.map((lineNum) => {
      const line = doc.line(lineNum);
      const bp = byLine.get(lineNum);
      const isPaused = pausedLine === lineNum;
      const marker = new BreakpointMarker(
        Boolean(bp?.enabled),
        bp ? bp.verified !== false : true,
        Boolean(bp?.condition),
        isPaused,
      );
      return marker.range(line.from);
    });
    return RangeSet.of(items, true);
  };

  const markerField = StateField.define<RangeSet<GutterMarker>>({
    create(state) {
      const snap = debugStore.get().snapshot;
      const pausedLine = snap.state === 'paused' && snap.pausedLocation?.path === filePath ? snap.pausedLocation.line : null;
      return computeMarkers(state.doc, debugStore.getBreakpointsForFile(filePath), pausedLine);
    },
    update(set, tr) {
      let next = set.map(tr.changes);
      for (const e of tr.effects) {
        if (e.is(syncDebugDecorationsEffect)) {
          next = computeMarkers(tr.state.doc, e.value.breakpoints, e.value.pausedLine);
        }
      }
      return next;
    },
  });

  const pausedLineField = StateField.define<DecorationSet>({
    create(state) {
      const snap = debugStore.get().snapshot;
      const pausedLine = snap.state === 'paused' && snap.pausedLocation?.path === filePath ? snap.pausedLocation.line : null;
      if (pausedLine && pausedLine >= 1 && pausedLine <= state.doc.lines) {
        return Decoration.set([pausedLineDeco.range(state.doc.line(pausedLine).from)]);
      }
      return Decoration.none;
    },
    update(deco, tr) {
      let next = deco.map(tr.changes);
      for (const e of tr.effects) {
        if (e.is(syncDebugDecorationsEffect)) {
          const pl = e.value.pausedLine;
          if (pl && pl >= 1 && pl <= tr.state.doc.lines) {
            next = Decoration.set([pausedLineDeco.range(tr.state.doc.line(pl).from)]);
          } else {
            next = Decoration.none;
          }
        }
      }
      return next;
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  const bpGutter = gutter({
    class: 'cm-dbg-gutter',
    markers: (v) => v.state.field(markerField),
    initialSpacer: () => new BreakpointMarker(false, true, false, false),
    domEventHandlers: {
      mousedown(view, line, event) {
        const me = event as MouseEvent;
        if (me.button !== 0) return false;
        const lineNum = view.state.doc.lineAt(line.from).number;
        const updated = debugStore.toggleBreakpoint(filePath, lineNum);
        debugClient.syncBreakpointsForFile(filePath, updated);
        return true;
      },
      contextmenu(view, line, event) {
        event.preventDefault();
        const lineNum = view.state.doc.lineAt(line.from).number;
        const existing = debugStore.getBreakpointsForFile(filePath).find((b) => b.line === lineNum);
        const cond = window.prompt(
          `Breakpoint condition for ${filePath}:${lineNum} (leave empty to remove condition):`,
          existing?.condition || '',
        );
        if (cond === null) return true;
        const updated = debugStore.setBreakpointCondition(filePath, lineNum, cond);
        debugClient.syncBreakpointsForFile(filePath, updated);
        return true;
      },
    },
  });

  const storeSyncPlugin = ViewPlugin.fromClass(
    class {
      private unsub: () => void;
      constructor(view: EditorView) {
        const pushSync = () => {
          const snap = debugStore.get().snapshot;
          const pausedLine =
            snap.state === 'paused' && snap.pausedLocation?.path === filePath
              ? snap.pausedLocation.line
              : null;
          view.dispatch({
            effects: syncDebugDecorationsEffect.of({
              breakpoints: debugStore.getBreakpointsForFile(filePath),
              pausedLine,
            }),
          });
        };
        this.unsub = debugStore.subscribe(pushSync);
      }
      destroy() {
        this.unsub();
      }
    },
  );

  // Hover variable evaluation while paused (Visual Studio / VS Code style!)
  const hoverEvalExt =
    config.debug?.hoverEvaluation !== false
      ? hoverTooltip(
          async (view, pos) => {
            const st = debugStore.get();
            if (!st.enabled || st.snapshot.state !== 'paused') return null;

            const line = view.state.doc.lineAt(pos);
            const rel = pos - line.from;
            const text = line.text;
            let start = rel;
            let end = rel;
            while (start > 0 && /[\w.$@]/.test(text[start - 1])) start--;
            while (end < text.length && /[\w$]/.test(text[end])) end++;
            const expr = text.slice(start, end).replace(/^\.+|\.+$/g, '');
            if (!expr || /^\d+$/.test(expr)) return null;

            const res = await debugClient.evaluate(expr, 'hover');
            if (res.error || res.result === undefined) return null;

            return {
              pos: line.from + start,
              end: line.from + end,
              above: true,
              create() {
                const dom = document.createElement('div');
                dom.className = 'dbg-hover-card';
                const nameEl = document.createElement('span');
                nameEl.className = 'dbg-hover-name';
                nameEl.textContent = expr;
                const valEl = document.createElement('span');
                valEl.className = 'dbg-hover-val';
                valEl.textContent = res.result || '';
                dom.append(nameEl, document.createTextNode(' = '), valEl);
                if (res.typeName) {
                  const typeEl = document.createElement('span');
                  typeEl.className = 'dbg-hover-type';
                  typeEl.textContent = ` (${res.typeName})`;
                  dom.appendChild(typeEl);
                }
                return { dom };
              },
            };
          },
          { hoverTime: 250 },
        )
      : [];

  return [markerField, pausedLineField, bpGutter, storeSyncPlugin, hoverEvalExt];
}
