import { RangeSet, StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, GutterMarker, ViewPlugin, gutter, type ViewUpdate } from '@codemirror/view';
import type { GitDiffHunkLine } from '../../shared/gitTypes.js';
import { gitClient } from './gitClient.js';

const setGitHunksEffect = StateEffect.define<GitDiffHunkLine[]>();

class GitLineMarker extends GutterMarker {
  private kind: 'added' | 'modified' | 'deleted';

  constructor(kind: 'added' | 'modified' | 'deleted') {
    super();
    this.kind = kind;
  }

  override toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = `cm-git-bar cm-git-${this.kind}`;
    el.title =
      this.kind === 'added'
        ? 'Git: Added line'
        : this.kind === 'modified'
          ? 'Git: Modified line'
          : 'Git: Deleted line(s) here';
    return el;
  }
}

const ADDED_MARKER = new GitLineMarker('added');
const MODIFIED_MARKER = new GitLineMarker('modified');
const DELETED_MARKER = new GitLineMarker('deleted');

const gitHunksField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(markers, tr) {
    for (const e of tr.effects) {
      if (e.is(setGitHunksEffect)) {
        const doc = tr.state.doc;
        const seen = new Map<number, 'added' | 'modified' | 'deleted'>();
        for (const h of e.value) {
          if (h.line >= 1 && h.line <= doc.lines) {
            seen.set(h.line, h.kind);
          }
        }
        const sortedLines = Array.from(seen.keys()).sort((a, b) => a - b);
        const ranges = sortedLines.map((ln) => {
          const pos = doc.line(ln).from;
          const kind = seen.get(ln)!;
          const marker = kind === 'added' ? ADDED_MARKER : kind === 'modified' ? MODIFIED_MARKER : DELETED_MARKER;
          return marker.range(pos);
        });
        return RangeSet.of(ranges, true);
      }
    }
    if (tr.docChanged) {
      return markers.map(tr.changes);
    }
    return markers;
  },
});

/**
 * Lightweight CodeMirror 6 Git Gutter showing added/modified/deleted lines against HEAD.
 */
export function createGitGutterExtension(filePath: string): Extension {
  const fetcher = ViewPlugin.fromClass(
    class {
      private destroyed = false;
      private unsub: () => void;
      private view: EditorView;

      constructor(view: EditorView) {
        this.view = view;
        this.unsub = gitClient.onStatusChanged(() => {
          queueMicrotask(() => {
          if (!this.destroyed) void this.refresh();
        });
        });
        queueMicrotask(() => {
          if (!this.destroyed) void this.refresh();
        });
      }

      update(_update: ViewUpdate) {
        // Refreshed via gitClient status events (save/fs/op)
      }

      private async refresh() {
        if (this.destroyed || !gitClient.get().status.isRepo) {
          if (!this.destroyed) {
            this.view.dispatch({ effects: setGitHunksEffect.of([]) });
          }
          return;
        }
        const hunks = await gitClient.getFileHunks(filePath);
        if (this.destroyed) return;
        this.view.dispatch({ effects: setGitHunksEffect.of(hunks) });
      }

      destroy() {
        this.destroyed = true;
        this.unsub();
      }
    },
  );

  return [
    gitHunksField,
    fetcher,
    gutter({
      class: 'cm-git-gutter',
      markers: (view) => view.state.field(gitHunksField),
    }),
  ];
}
