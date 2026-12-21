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
        // Malformed conflict block: keep as text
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
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function openMergeConflictModal(opts: {
  filePath: string;
  content: string;
  onAcceptMerge: (mergedContent: string) => void;
}) {
  const parsed = parseMergeConflicts(opts.content);
  if (parsed.hunks.length === 0) return;

  const firstX = parsed.hunks[0].branchXLabel;
  const firstY = parsed.hunks[0].branchYLabel;

  const backdrop = document.createElement('div');
  backdrop.className = 'merge-modal-backdrop';

  const modal = document.createElement('div');
  modal.className = 'merge-modal';
  let currentMergedText = buildMergedContent(parsed);

  const render = (resetManual = true) => {
    if (resetManual) {
      currentMergedText = buildMergedContent(parsed);
    }
    const mergedText = currentMergedText;
    modal.innerHTML = `
      <div class="merge-modal-header">
        <div>
          <strong>Merge Conflict Resolver</strong>
          <span class="merge-modal-file">${esc(opts.filePath)} (${parsed.hunks.length} conflict${parsed.hunks.length > 1 ? 's' : ''})</span>
        </div>
        <div class="merge-modal-actions">
          <button type="button" class="icon-btn" id="merge-all-x">Aceitar alteração da branch ${esc(firstX)} (local)</button>
          <button type="button" class="icon-btn" id="merge-all-y">Aceitar alteração da branch ${esc(firstY)}</button>
          <button type="button" class="icon-btn merge-accept-btn" id="merge-accept">Aceitar Merge</button>
          <button type="button" class="icon-btn" id="merge-close">✕</button>
        </div>
      </div>
      <div class="merge-hunks-list">
        ${parsed.hunks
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
                    <button type="button" class="icon-btn merge-quick-x" data-hunk="${h.id}">Aceitar ${esc(h.branchXLabel)} (local)</button>
                    <button type="button" class="icon-btn merge-quick-y" data-hunk="${h.id}">Aceitar ${esc(h.branchYLabel)}</button>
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
          .join('')}
      </div>
      <div class="merge-preview-section">
        <div class="merge-preview-header">Resultado do Merge (editável)</div>
        <textarea class="merge-preview-code merge-preview-editable" id="merge-preview-editor" spellcheck="false">${esc(mergedText)}</textarea>
      </div>
    `;

    const previewEditor = modal.querySelector('#merge-preview-editor') as HTMLTextAreaElement | null;
    previewEditor?.addEventListener('input', () => {
      currentMergedText = previewEditor.value;
    });

    modal.querySelector('#merge-close')?.addEventListener('click', () => backdrop.remove());
    modal.querySelector('#merge-all-x')?.addEventListener('click', () => {
      for (const h of parsed.hunks) h.selectionOrder = ['x'];
      render();
    });
    modal.querySelector('#merge-all-y')?.addEventListener('click', () => {
      for (const h of parsed.hunks) h.selectionOrder = ['y'];
      render();
    });
    modal.querySelector('#merge-accept')?.addEventListener('click', () => {
      opts.onAcceptMerge(currentMergedText);
      backdrop.remove();
    });

    modal.querySelectorAll<HTMLButtonElement>('.merge-quick-x').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hunk = parsed.hunks.find((h) => h.id === Number(btn.dataset.hunk));
        if (hunk) {
          hunk.selectionOrder = ['x'];
          render();
        }
      });
    });

    modal.querySelectorAll<HTMLButtonElement>('.merge-quick-y').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hunk = parsed.hunks.find((h) => h.id === Number(btn.dataset.hunk));
        if (hunk) {
          hunk.selectionOrder = ['y'];
          render();
        }
      });
    });

    modal.querySelectorAll<HTMLInputElement>('.merge-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const hunk = parsed.hunks.find((h) => h.id === Number(chk.dataset.hunk));
        const side = chk.dataset.side as 'x' | 'y';
        if (!hunk) return;
        if (chk.checked) {
          if (!hunk.selectionOrder.includes(side)) {
            hunk.selectionOrder.push(side);
          }
        } else {
          hunk.selectionOrder = hunk.selectionOrder.filter((s) => s !== side);
        }
        render();
      });
    });
  };

  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  render();
}
