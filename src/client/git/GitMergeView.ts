/**
 * VALIDATION NOTE (Merge Conflict Resolver Replan):
 * Replaced the old MergeConflictModal popup ("gambiarra" modal) with a first-class
 * dedicated Editor Tab (`kind: 'merge'`, `merge://<filePath>`) hosted inside `#pane-primary`,
 * following the same architecture as `GitDiffView`.
 * Benefits:
 * - Non-blocking: you can switch between code tabs, diffs, terminals, and the merge tab freely.
 * - Full-viewport split layout: side-by-side Local vs Incoming conflict hunks on top + live
 *   editable consolidated result pane at the bottom.
 * - Direct disk save + automatic `git add` staging + open-tab sync on accept.
 */

import { iconSvg } from '../icons.js';

export interface ConflictHunk {
  id: number;
  startLine: number;
  endLine: number;
  branchXLabel: string;
  branchYLabel: string;
  branchXLines: string[];
  branchYLines: string[];
  /** Order in which checkboxes were selected: e.g. ['x'], ['y'], ['x', 'y'], ['y', 'x'], or [] */
  selectionOrder: Array<'x' | 'y'>;
}

export interface ParsedConflictFile {
  segments: Array<{ type: 'text'; lines: string[] } | { type: 'conflict'; hunk: ConflictHunk }>;
  hunks: ConflictHunk[];
}

export function hasMergeConflicts(content: string): boolean {
  return /^<{7}\s/m.test(content) && /^={7}\s*$/m.test(content) && /^>{7}\s/m.test(content);
}

export function parseMergeConflicts(content: string): ParsedConflictFile {
  const lines = content.split(/\r?\n/);
  const segments: ParsedConflictFile['segments'] = [];
  const hunks: ConflictHunk[] = [];
  let textBuf: string[] = [];
  let i = 0;
  let id = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('<<<<<<<')) {
      const startLine = i;
      const branchXLabel = line.slice(7).trim() || 'HEAD (local)';
      const branchXLines: string[] = [];
      const branchYLines: string[] = [];
      let inIncoming = false;
      let branchYLabel = 'incoming';
      let closed = false;
      i++;
      while (i < lines.length) {
        if (!inIncoming && /^={7}\s*$/.test(lines[i])) {
          inIncoming = true;
          i++;
          continue;
        }
        if (inIncoming && lines[i].startsWith('>>>>>>>')) {
          branchYLabel = lines[i].slice(7).trim() || 'incoming';
          closed = true;
          break;
        }
        if (inIncoming) branchYLines.push(lines[i]);
        else branchXLines.push(lines[i]);
        i++;
      }

      if (closed) {
        if (textBuf.length > 0) {
          segments.push({ type: 'text', lines: textBuf });
          textBuf = [];
        }
        const hunk: ConflictHunk = {
          id: ++id,
          startLine,
          endLine: i,
          branchXLabel,
          branchYLabel,
          branchXLines,
          branchYLines,
          selectionOrder: ['x'],
        };
        hunks.push(hunk);
        segments.push({ type: 'conflict', hunk });
        i++;
        continue;
      } else {
        textBuf.push(line);
        i = startLine + 1;
        continue;
      }
    }
    textBuf.push(line);
    i++;
  }

  if (textBuf.length > 0) {
    segments.push({ type: 'text', lines: textBuf });
  }

  return { segments, hunks };
}

export function acceptMergeSide(content: string, side: 'x' | 'y'): string {
  const parsed = parseMergeConflicts(content);
  for (const h of parsed.hunks) {
    h.selectionOrder = [side];
  }
  return buildMergedContent(parsed);
}

export function buildMergedContent(parsed: ParsedConflictFile): string {
  const out: string[] = [];
  for (const seg of parsed.segments) {
    if (seg.type === 'text') {
      out.push(...seg.lines);
    } else {
      const { hunk } = seg;
      for (const side of hunk.selectionOrder) {
        if (side === 'x') out.push(...hunk.branchXLines);
        else out.push(...hunk.branchYLines);
      }
    }
  }
  return out.join('\n');
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface GitMergeViewCallbacks {
  onAcceptMerge: (mergedContent: string) => Promise<void> | void;
  onOpenFile: (filePath: string) => void;
  onReloadFromDisk: () => Promise<string | null>;
}

export class GitMergeView {
  private container: HTMLElement;
  private filePath: string;
  private parsed: ParsedConflictFile;
  private currentMergedText: string;
  private callbacks: GitMergeViewCallbacks;

  constructor(
    container: HTMLElement,
    opts: { filePath: string; content: string },
    callbacks: GitMergeViewCallbacks,
  ) {
    this.container = container;
    this.filePath = opts.filePath;
    this.callbacks = callbacks;
    this.parsed = parseMergeConflicts(opts.content);
    this.currentMergedText = buildMergedContent(this.parsed);
    this.render(true);
  }

  public updateContent(content: string) {
    this.parsed = parseMergeConflicts(content);
    this.currentMergedText = buildMergedContent(this.parsed);
    this.render(true);
  }

  private render(resetManual = true) {
    if (resetManual) {
      this.currentMergedText = buildMergedContent(this.parsed);
    }
    const hunks = this.parsed.hunks;
    const firstX = hunks[0]?.branchXLabel || 'HEAD (local)';
    const firstY = hunks[0]?.branchYLabel || 'incoming';

    this.container.innerHTML = `
      <div class="git-merge-view">
        <div class="git-merge-view-header">
          <div class="git-merge-title-group">
            <span class="git-merge-badge">${iconSvg('gitMerge', 14)} Merge Conflict Resolver</span>
            <strong class="git-merge-filepath" title="${esc(this.filePath)}">${esc(this.filePath)}</strong>
            <span class="git-merge-count">${hunks.length} conflict${hunks.length === 1 ? '' : 's'}</span>
          </div>
          <div class="git-merge-actions">
            <button type="button" class="btn-secondary" id="git-merge-all-x" ${hunks.length === 0 ? 'disabled' : ''}>Aceitar ${esc(firstX)} (local)</button>
            <button type="button" class="btn-secondary" id="git-merge-all-y" ${hunks.length === 0 ? 'disabled' : ''}>Aceitar ${esc(firstY)}</button>
            <button type="button" class="btn-secondary" id="git-merge-reload" title="Recarregar do disco">${iconSvg('refresh', 12)}</button>
            <button type="button" class="btn-secondary" id="git-merge-open-file">Abrir Arquivo</button>
            <button type="button" class="btn-primary" id="git-merge-accept">Aceitar Merge &amp; Stage</button>
          </div>
        </div>
        <div class="git-merge-hunks">
          ${
            hunks.length === 0
              ? '<div class="git-empty-inline" style="padding:20px">Nenhum marcador de conflito encontrado neste arquivo. Você pode editar o resultado abaixo ou abrir o arquivo diretamente.</div>'
              : hunks
                  .map((h) => {
                    const xChecked = h.selectionOrder.includes('x');
                    const yChecked = h.selectionOrder.includes('y');
                    const xOrder = h.selectionOrder.indexOf('x') + 1;
                    const yOrder = h.selectionOrder.indexOf('y') + 1;
                    return `
                      <div class="merge-hunk-card" data-hunk-id="${h.id}">
                        <div class="merge-hunk-title">
                          <span>Conflict #${h.id} (lines ${h.startLine + 1}–${h.endLine + 1})</span>
                          <div class="merge-hunk-quick">
                            <button type="button" class="btn-secondary merge-quick-x" data-hunk="${h.id}">Aceitar ${esc(h.branchXLabel)} (local)</button>
                            <button type="button" class="btn-secondary merge-quick-y" data-hunk="${h.id}">Aceitar ${esc(h.branchYLabel)}</button>
                          </div>
                        </div>
                        <div class="merge-hunk-columns">
                          <div class="merge-col merge-col-x ${xChecked ? 'selected' : ''}">
                            <label class="merge-col-header">
                              <input type="checkbox" class="merge-chk" data-hunk="${h.id}" data-side="x" ${xChecked ? 'checked' : ''} />
                              <span>${esc(h.branchXLabel)} (local)${xOrder > 0 && h.selectionOrder.length === 2 ? ` [#${xOrder}]` : ''}</span>
                            </label>
                            <pre class="merge-code">${esc(h.branchXLines.join('\n') || '(empty)')}</pre>
                          </div>
                          <div class="merge-col merge-col-y ${yChecked ? 'selected' : ''}">
                            <label class="merge-col-header">
                              <input type="checkbox" class="merge-chk" data-hunk="${h.id}" data-side="y" ${yChecked ? 'checked' : ''} />
                              <span>${esc(h.branchYLabel)}${yOrder > 0 && h.selectionOrder.length === 2 ? ` [#${yOrder}]` : ''}</span>
                            </label>
                            <pre class="merge-code">${esc(h.branchYLines.join('\n') || '(empty)')}</pre>
                          </div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
        <div class="git-merge-result">
          <div class="merge-preview-header">
            <span>Resultado Consolidado do Merge (editável)</span>
            <span class="git-merge-hint">As alterações selecionadas acima atualizam este painel em tempo real; você também pode editar manualmente antes de aceitar.</span>
          </div>
          <textarea class="merge-preview-code merge-preview-editable" id="git-merge-preview-editor" spellcheck="false">${esc(this.currentMergedText)}</textarea>
        </div>
      </div>
    `;

    const previewEditor = this.container.querySelector<HTMLTextAreaElement>('#git-merge-preview-editor');
    previewEditor?.addEventListener('input', () => {
      this.currentMergedText = previewEditor.value;
    });

    this.container.querySelector('#git-merge-all-x')?.addEventListener('click', () => {
      for (const h of this.parsed.hunks) h.selectionOrder = ['x'];
      this.render(true);
    });
    this.container.querySelector('#git-merge-all-y')?.addEventListener('click', () => {
      for (const h of this.parsed.hunks) h.selectionOrder = ['y'];
      this.render(true);
    });
    this.container.querySelector('#git-merge-open-file')?.addEventListener('click', () => {
      this.callbacks.onOpenFile(this.filePath);
    });
    this.container.querySelector('#git-merge-reload')?.addEventListener('click', async () => {
      const fresh = await this.callbacks.onReloadFromDisk();
      if (fresh !== null) this.updateContent(fresh);
    });
    this.container.querySelector('#git-merge-accept')?.addEventListener('click', () => {
      void this.callbacks.onAcceptMerge(this.currentMergedText);
    });

    this.container.querySelectorAll<HTMLButtonElement>('.merge-quick-x').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hunk = this.parsed.hunks.find((h) => h.id === Number(btn.dataset.hunk));
        if (hunk) {
          hunk.selectionOrder = ['x'];
          this.render(true);
        }
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('.merge-quick-y').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hunk = this.parsed.hunks.find((h) => h.id === Number(btn.dataset.hunk));
        if (hunk) {
          hunk.selectionOrder = ['y'];
          this.render(true);
        }
      });
    });

    this.container.querySelectorAll<HTMLInputElement>('.merge-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const hunk = this.parsed.hunks.find((h) => h.id === Number(chk.dataset.hunk));
        const side = chk.dataset.side as 'x' | 'y';
        if (!hunk) return;
        if (chk.checked) {
          if (!hunk.selectionOrder.includes(side)) hunk.selectionOrder.push(side);
        } else {
          hunk.selectionOrder = hunk.selectionOrder.filter((s) => s !== side);
        }
        this.render(true);
      });
    });
  }
}
