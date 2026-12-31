/**
 * Visual Studio 2026-style 3-Way Merge Conflict Resolver Tab (`kind: 'merge'`, `merge://<filePath>`).
 * Supports:
 * - Standard diff2 and diff3/zdiff3 conflict markers (`<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`)
 * - Real Git index stages (:1: Base, :2: Current/Ours, :3: Incoming/Theirs)
 * - Structural & binary conflicts (delete/modify UD/DU, both-added AA, both-deleted DD, binary files)
 * - Prev/Next conflict navigation, remaining counter, Base toggle, Take Current / Keep Incoming / Both
 * - Live editable Result pane with residual marker validation before Accept Merge & Stage
 */

import type { GitConflictStagesResponse } from '../../shared/gitTypes.js';
import { iconSvg } from '../icons.js';

export interface ConflictHunk {
  id: number;
  startLine: number;
  endLine: number;
  branchXLabel: string;
  branchYLabel: string;
  baseLabel?: string;
  branchXLines: string[];
  baseLines?: string[];
  branchYLines: string[];
  /** Order in which checkboxes were selected: e.g. ['x'], ['y'], ['x', 'y'], ['y', 'x'], or [] */
  selectionOrder: Array<'x' | 'y'>;
}

export interface ParsedConflictFile {
  segments: Array<{ type: 'text'; lines: string[] } | { type: 'conflict'; hunk: ConflictHunk }>;
  hunks: ConflictHunk[];
}

export function hasMergeConflicts(content: string): boolean {
  return /^<{7}(?:\s|$)/m.test(content) && /^={7}\s*$/m.test(content) && /^>{7}(?:\s|$)/m.test(content);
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
      const branchXLabel = line.slice(7).trim() || 'HEAD (Current)';
      const branchXLines: string[] = [];
      let baseLines: string[] | undefined;
      let baseLabel: string | undefined;
      const branchYLines: string[] = [];
      let section: 'ours' | 'base' | 'theirs' = 'ours';
      let branchYLabel = 'Incoming';
      let closed = false;
      i++;
      while (i < lines.length) {
        if (section === 'ours' && lines[i].startsWith('|||||||')) {
          section = 'base';
          baseLabel = lines[i].slice(7).trim() || 'Base';
          baseLines = [];
          i++;
          continue;
        }
        if ((section === 'ours' || section === 'base') && /^={7}\s*$/.test(lines[i])) {
          section = 'theirs';
          i++;
          continue;
        }
        if (section === 'theirs' && lines[i].startsWith('>>>>>>>')) {
          branchYLabel = lines[i].slice(7).trim() || 'Incoming';
          closed = true;
          break;
        }
        if (section === 'ours') branchXLines.push(lines[i]);
        else if (section === 'base' && baseLines) baseLines.push(lines[i]);
        else branchYLines.push(lines[i]);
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
          ...(baseLabel ? { baseLabel } : {}),
          branchXLines,
          ...(baseLines ? { baseLines } : {}),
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

function describeConflictKind(kind?: string): string {
  switch (kind) {
    case 'deleted-by-us': return 'Deleted by Current (Ours), Modified by Incoming (Theirs)';
    case 'deleted-by-them': return 'Modified by Current (Ours), Deleted by Incoming (Theirs)';
    case 'both-deleted': return 'Deleted by Both Branches';
    case 'both-added': return 'Added by Both Branches';
    case 'added-by-us': return 'Added by Current (Ours)';
    case 'added-by-them': return 'Added by Incoming (Theirs)';
    default: return 'Both Modified';
  }
}

export interface GitMergeViewCallbacks {
  onAcceptMerge: (mergedContent: string) => Promise<void> | void;
  onResolveStrategy?: (strategy: 'ours' | 'theirs' | 'delete' | 'mark-resolved') => Promise<void> | void;
  onOpenFile: (filePath: string) => void;
  onReloadFromDisk: () => Promise<{ content: string; stages?: GitConflictStagesResponse } | null>;
}

export class GitMergeView {
  private container: HTMLElement;
  private filePath: string;
  private parsed: ParsedConflictFile;
  private currentMergedText: string;
  private stages?: GitConflictStagesResponse;
  private activeHunkIndex = 0;
  private showBase = false;
  private callbacks: GitMergeViewCallbacks;

  constructor(
    container: HTMLElement,
    opts: { filePath: string; content: string; stages?: GitConflictStagesResponse },
    callbacks: GitMergeViewCallbacks,
  ) {
    this.container = container;
    this.filePath = opts.filePath;
    this.stages = opts.stages;
    this.callbacks = callbacks;
    this.parsed = parseMergeConflicts(opts.content);
    this.currentMergedText = buildMergedContent(this.parsed);
    this.render(true);
  }

  public updateContent(content: string, stages?: GitConflictStagesResponse) {
    if (stages) this.stages = stages;
    this.parsed = parseMergeConflicts(content);
    this.currentMergedText = buildMergedContent(this.parsed);
    this.activeHunkIndex = 0;
    this.render(true);
  }

  private scrollToHunk(idx: number) {
    const hunks = this.parsed.hunks;
    if (hunks.length === 0) return;
    this.activeHunkIndex = (idx + hunks.length) % hunks.length;
    const hunkId = hunks[this.activeHunkIndex].id;
    const card = this.container.querySelector<HTMLElement>(`.merge-hunk-card[data-hunk-id="${hunkId}"]`);
    this.container.querySelectorAll('.merge-hunk-card.active-hunk').forEach((el) => el.classList.remove('active-hunk'));
    if (card) {
      card.classList.add('active-hunk');
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    const counterEl = this.container.querySelector('#git-merge-nav-counter');
    if (counterEl) {
      counterEl.textContent = `${this.activeHunkIndex + 1} / ${hunks.length}`;
    }
  }

  private render(resetManual = true) {
    if (resetManual) {
      this.currentMergedText = buildMergedContent(this.parsed);
    }
    const hunks = this.parsed.hunks;
    const isBinary = Boolean(this.stages?.isBinary);
    const conflictKind = this.stages?.conflictKind;
    const isStructural =
      isBinary ||
      (hunks.length === 0 &&
        Boolean(conflictKind && ['deleted-by-us', 'deleted-by-them', 'both-deleted', 'added-by-us', 'added-by-them'].includes(conflictKind)));

    const firstX = hunks[0]?.branchXLabel || 'Current (Ours)';
    const firstY = hunks[0]?.branchYLabel || 'Incoming (Theirs)';
    const hasBaseStage = Boolean(this.stages?.base !== null && this.stages?.base !== undefined) || hunks.some((h) => Boolean(h.baseLines));
    const unresolvedCount = hunks.filter((h) => h.selectionOrder.length === 0).length;

    const structuralPanel = isStructural
      ? `
        <div class="merge-structural-panel">
          <div class="merge-structural-icon">${iconSvg('alertTriangle', 26)}</div>
          <h3>${isBinary ? 'Binary File Conflict' : esc(describeConflictKind(conflictKind))}</h3>
          <p>${
            isBinary
              ? 'This binary file was modified in both branches and cannot be merged as text. Choose which version to keep.'
              : 'This conflict involves file creation or deletion rather than inline text markers. Choose how to resolve it:'
          }</p>
          <div class="merge-structural-actions">
            ${
              conflictKind !== 'deleted-by-us' && conflictKind !== 'both-deleted'
                ? `<button type="button" class="btn-primary" data-resolve-strategy="ours">Take Current (Ours)</button>`
                : ''
            }
            ${
              conflictKind !== 'deleted-by-them' && conflictKind !== 'both-deleted'
                ? `<button type="button" class="btn-primary" data-resolve-strategy="theirs">Keep Incoming (Theirs)</button>`
                : ''
            }
            ${
              conflictKind === 'deleted-by-us' || conflictKind === 'deleted-by-them' || conflictKind === 'both-deleted'
                ? `<button type="button" class="btn-secondary danger" data-resolve-strategy="delete">Delete File</button>`
                : ''
            }
            <button type="button" class="btn-secondary" data-resolve-strategy="mark-resolved">Mark as Resolved (git add)</button>
          </div>
        </div>
      `
      : '';

    const baseCompareHtml =
      this.showBase && this.stages?.base !== null && this.stages?.base !== undefined
        ? `
          <div class="merge-base-banner">
            <div class="merge-base-header"><span>Base (:1: Common Ancestor)</span></div>
            <pre class="merge-code">${esc(this.stages.base || '(empty)')}</pre>
          </div>
        `
        : '';

    this.container.innerHTML = `
      <div class="git-merge-view">
        <div class="git-merge-view-header">
          <div class="git-merge-title-group">
            <span class="git-merge-badge">${iconSvg('gitMerge', 14)} Merge Editor</span>
            <strong class="git-merge-filepath" title="${esc(this.filePath)}">${esc(this.filePath)}</strong>
            <span class="git-merge-count">${
              isStructural
                ? esc(isBinary ? 'Binary Conflict' : describeConflictKind(conflictKind))
                : `${hunks.length} conflict${hunks.length === 1 ? '' : 's'}${unresolvedCount > 0 ? ` (${unresolvedCount} unselected)` : ''}`
            }</span>
          </div>
          <div class="git-merge-actions">
            ${
              !isStructural && hunks.length > 0
                ? `
                  <div class="git-merge-nav">
                    <button type="button" class="btn-secondary" id="git-merge-prev" title="Previous Conflict">◀</button>
                    <span id="git-merge-nav-counter" class="git-merge-nav-counter">${Math.min(this.activeHunkIndex + 1, hunks.length)} / ${hunks.length}</span>
                    <button type="button" class="btn-secondary" id="git-merge-next" title="Next Conflict">▶</button>
                  </div>
                  <button type="button" class="btn-secondary" id="git-merge-all-y" title="Keep Incoming for all conflicts">Take Incoming (${esc(firstY)})</button>
                  <button type="button" class="btn-secondary" id="git-merge-all-x" title="Take Current for all conflicts">Take Current (${esc(firstX)})</button>
                  <button type="button" class="btn-secondary" id="git-merge-all-both" title="Accept Both for all conflicts">Take Both</button>
                `
                : ''
            }
            ${
              hasBaseStage && !isBinary
                ? `<button type="button" class="btn-secondary ${this.showBase ? 'active' : ''}" id="git-merge-toggle-base" title="Show/Hide Common Ancestor (Base)">Base</button>`
                : ''
            }
            <button type="button" class="btn-secondary" id="git-merge-reload" title="Reload from disk">${iconSvg('refresh', 12)}</button>
            <button type="button" class="btn-secondary" id="git-merge-open-file">Open File</button>
            ${
              !isStructural
                ? `<button type="button" class="btn-primary" id="git-merge-accept">Accept Merge &amp; Stage</button>`
                : ''
            }
          </div>
        </div>
        ${
          isStructural
            ? structuralPanel
            : `
              <div class="git-merge-hunks">
                ${baseCompareHtml}
                ${
                  hunks.length === 0
                    ? `<div class="git-empty-inline" style="padding:20px">
                        No inline conflict markers found in this file. You can edit the result below and click <strong>Accept Merge &amp; Stage</strong> to mark it as resolved.
                      </div>`
                    : hunks
                        .map((h, idx) => {
                          const xChecked = h.selectionOrder.includes('x');
                          const yChecked = h.selectionOrder.includes('y');
                          const xOrder = h.selectionOrder.indexOf('x') + 1;
                          const yOrder = h.selectionOrder.indexOf('y') + 1;
                          return `
                            <div class="merge-hunk-card ${idx === this.activeHunkIndex ? 'active-hunk' : ''}" data-hunk-id="${h.id}">
                              <div class="merge-hunk-title">
                                <span>Conflict #${h.id} (lines ${h.startLine + 1}–${h.endLine + 1})</span>
                                <div class="merge-hunk-quick">
                                  <button type="button" class="btn-secondary merge-quick-y" data-hunk="${h.id}">Keep Incoming</button>
                                  <button type="button" class="btn-secondary merge-quick-x" data-hunk="${h.id}">Take Current</button>
                                  <button type="button" class="btn-secondary merge-quick-both" data-hunk="${h.id}">Take Both</button>
                                </div>
                              </div>
                              <div class="merge-hunk-columns">
                                <div class="merge-col merge-col-y ${yChecked ? 'selected' : ''}">
                                  <label class="merge-col-header">
                                    <input type="checkbox" class="merge-chk" data-hunk="${h.id}" data-side="y" ${yChecked ? 'checked' : ''} />
                                    <span>Incoming: ${esc(h.branchYLabel)}${yOrder > 0 && h.selectionOrder.length === 2 ? ` [#${yOrder}]` : ''}</span>
                                  </label>
                                  <pre class="merge-code">${esc(h.branchYLines.join('\n') || '(empty)')}</pre>
                                </div>
                                <div class="merge-col merge-col-x ${xChecked ? 'selected' : ''}">
                                  <label class="merge-col-header">
                                    <input type="checkbox" class="merge-chk" data-hunk="${h.id}" data-side="x" ${xChecked ? 'checked' : ''} />
                                    <span>Current: ${esc(h.branchXLabel)}${xOrder > 0 && h.selectionOrder.length === 2 ? ` [#${xOrder}]` : ''}</span>
                                  </label>
                                  <pre class="merge-code">${esc(h.branchXLines.join('\n') || '(empty)')}</pre>
                                </div>
                              </div>
                              ${
                                this.showBase && h.baseLines
                                  ? `<div class="merge-hunk-base">
                                      <div class="merge-col-header"><span>Base: ${esc(h.baseLabel || 'Common Ancestor')}</span></div>
                                      <pre class="merge-code">${esc(h.baseLines.join('\n') || '(empty)')}</pre>
                                    </div>`
                                  : ''
                              }
                            </div>
                          `;
                        })
                        .join('')
                }
              </div>
              <div class="git-merge-result">
                <div class="merge-preview-header">
                  <span>Result (Editable)</span>
                  <span class="git-merge-hint">Checkboxes above update this result live; you can also edit directly before clicking Accept Merge &amp; Stage.</span>
                </div>
                <textarea class="merge-preview-code merge-preview-editable" id="git-merge-preview-editor" spellcheck="false">${esc(this.currentMergedText)}</textarea>
              </div>
            `
        }
      </div>
    `;

    const previewEditor = this.container.querySelector<HTMLTextAreaElement>('#git-merge-preview-editor');
    previewEditor?.addEventListener('input', () => {
      this.currentMergedText = previewEditor.value;
    });

    this.container.querySelector('#git-merge-prev')?.addEventListener('click', () => {
      this.scrollToHunk(this.activeHunkIndex - 1);
    });
    this.container.querySelector('#git-merge-next')?.addEventListener('click', () => {
      this.scrollToHunk(this.activeHunkIndex + 1);
    });
    this.container.querySelector('#git-merge-toggle-base')?.addEventListener('click', () => {
      this.showBase = !this.showBase;
      this.render(false);
    });
    this.container.querySelector('#git-merge-all-x')?.addEventListener('click', () => {
      for (const h of this.parsed.hunks) h.selectionOrder = ['x'];
      this.render(true);
    });
    this.container.querySelector('#git-merge-all-y')?.addEventListener('click', () => {
      for (const h of this.parsed.hunks) h.selectionOrder = ['y'];
      this.render(true);
    });
    this.container.querySelector('#git-merge-all-both')?.addEventListener('click', () => {
      for (const h of this.parsed.hunks) h.selectionOrder = ['x', 'y'];
      this.render(true);
    });
    this.container.querySelector('#git-merge-open-file')?.addEventListener('click', () => {
      this.callbacks.onOpenFile(this.filePath);
    });
    this.container.querySelector('#git-merge-reload')?.addEventListener('click', async () => {
      const fresh = await this.callbacks.onReloadFromDisk();
      if (fresh !== null) this.updateContent(fresh.content, fresh.stages);
    });
    this.container.querySelector('#git-merge-accept')?.addEventListener('click', () => {
      if (hasMergeConflicts(this.currentMergedText)) {
        const ok = window.confirm(
          'The Result pane still contains conflict markers (<<<<<<< / ======= / >>>>>>>). Accept and stage anyway?',
        );
        if (!ok) return;
      }
      void this.callbacks.onAcceptMerge(this.currentMergedText);
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-resolve-strategy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const strat = btn.dataset.resolveStrategy as 'ours' | 'theirs' | 'delete' | 'mark-resolved';
        if (this.callbacks.onResolveStrategy) {
          void this.callbacks.onResolveStrategy(strat);
        }
      });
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

    this.container.querySelectorAll<HTMLButtonElement>('.merge-quick-both').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hunk = this.parsed.hunks.find((h) => h.id === Number(btn.dataset.hunk));
        if (hunk) {
          hunk.selectionOrder = ['x', 'y'];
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
