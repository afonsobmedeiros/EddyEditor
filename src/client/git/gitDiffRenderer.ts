/**
 * Zero-dependency GitHub-style Diff Parser & Renderer supporting:
 *  - Side-by-side (Split) view: Original (Left) vs Modified (Right)
 *  - Unified view: Old/New line numbers with removals right above additions
 *  - Intra-line (character/word) diff highlighting for paired modified lines
 *  - Accurate addition/deletion stats (+N -M)
 */

export type GitDiffViewMode = 'split' | 'unified';

export interface ParsedDiffLine {
  kind: 'ctx' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface ParsedDiffHunk {
  header: string;
  context: string;
  lines: ParsedDiffLine[];
}

export interface ParsedUnifiedDiff {
  hunks: ParsedDiffHunk[];
  additions: number;
  deletions: number;
  isBinary: boolean;
  metaLines: string[];
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function parseUnifiedDiff(raw: string): ParsedUnifiedDiff {
  const hunks: ParsedDiffHunk[] = [];
  const metaLines: string[] = [];
  let additions = 0;
  let deletions = 0;
  let isBinary = false;

  let currentHunk: ParsedDiffHunk | null = null;
  let oldLn = 0;
  let newLn = 0;

  const hunkRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('Binary files ') || line === '(Binary or unreadable file)') {
      isBinary = true;
      metaLines.push(line);
      continue;
    }

    const hm = line.match(hunkRe);
    if (hm) {
      oldLn = Number(hm[1]);
      newLn = Number(hm[3]);
      currentHunk = {
        header: line.slice(0, line.indexOf('@@', 2) + 2),
        context: (hm[5] || '').trim(),
        lines: [],
      };
      hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) {
      if (line.trim()) metaLines.push(line);
      continue;
    }

    if (line.startsWith('\\ No newline at end of file')) {
      continue;
    }

    if (line.startsWith('+')) {
      additions++;
      currentHunk.lines.push({
        kind: 'add',
        oldLine: null,
        newLine: newLn++,
        text: line.slice(1),
      });
    } else if (line.startsWith('-')) {
      deletions++;
      currentHunk.lines.push({
        kind: 'del',
        oldLine: oldLn++,
        newLine: null,
        text: line.slice(1),
      });
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        kind: 'ctx',
        oldLine: oldLn++,
        newLine: newLn++,
        text: line.slice(1),
      });
    }
  }

  return { hunks, additions, deletions, isBinary, metaLines };
}

/**
 * Computes GitHub-style intra-line emphasis between a removed line and its paired added line
 * by finding the shared prefix and shared suffix (with smart word-boundary alignment).
 */
function highlightInlinePair(oldText: string, newText: string): { oldHtml: string; newHtml: string } {
  if (!oldText || !newText || oldText === newText) {
    return { oldHtml: esc(oldText), newHtml: esc(newText) };
  }

  const maxPrefix = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < maxPrefix && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix++;
  }

  let suffix = 0;
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix);
  while (
    suffix < maxSuffix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++;
  }

  // If virtually the whole line changed (< 15% shared), skip noisy inline marks
  const shared = prefix + suffix;
  if (shared < Math.min(oldText.length, newText.length) * 0.15) {
    return { oldHtml: esc(oldText), newHtml: esc(newText) };
  }

  const oldMid = oldText.slice(prefix, oldText.length - suffix);
  const newMid = newText.slice(prefix, newText.length - suffix);

  const oldHtml =
    esc(oldText.slice(0, prefix)) +
    (oldMid ? `<mark class="gh-inline-del">${esc(oldMid)}</mark>` : '') +
    esc(oldText.slice(oldText.length - suffix));

  const newHtml =
    esc(newText.slice(0, prefix)) +
    (newMid ? `<mark class="gh-inline-add">${esc(newMid)}</mark>` : '') +
    esc(newText.slice(newText.length - suffix));

  return { oldHtml, newHtml };
}

interface PairedBlock {
  kind: 'ctx' | 'change';
  ctxLine?: ParsedDiffLine;
  dels: ParsedDiffLine[];
  adds: ParsedDiffLine[];
}

function groupHunkBlocks(lines: ParsedDiffLine[]): PairedBlock[] {
  const blocks: PairedBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    if (ln.kind === 'ctx') {
      blocks.push({ kind: 'ctx', ctxLine: ln, dels: [], adds: [] });
      i++;
      continue;
    }
    const dels: ParsedDiffLine[] = [];
    const adds: ParsedDiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'del') {
      dels.push(lines[i++]);
    }
    while (i < lines.length && lines[i].kind === 'add') {
      adds.push(lines[i++]);
    }
    blocks.push({ kind: 'change', dels, adds });
  }
  return blocks;
}

export function renderGitHubDiffStats(additions: number, deletions: number): string {
  const total = additions + deletions;
  const maxBlocks = 5;
  const greenCount = total === 0 ? 0 : Math.round((additions / total) * maxBlocks);
  const redCount = total === 0 ? 0 : Math.min(maxBlocks - greenCount, deletions > 0 ? Math.max(1, maxBlocks - greenCount) : 0);
  const neutralCount = Math.max(0, maxBlocks - greenCount - redCount);

  const squares =
    '<span class="gh-stat-sq add"></span>'.repeat(greenCount) +
    '<span class="gh-stat-sq del"></span>'.repeat(redCount) +
    '<span class="gh-stat-sq neu"></span>'.repeat(neutralCount);

  return `
    <span class="gh-diff-stats" title="${additions} addition(s), ${deletions} deletion(s)">
      <span class="gh-stat-add">+${additions}</span>
      <span class="gh-stat-del">-${deletions}</span>
      <span class="gh-stat-blocks">${squares}</span>
    </span>
  `;
}

export function renderGitHubDiffHtml(parsed: ParsedUnifiedDiff, mode: GitDiffViewMode, wrapLines: boolean): string {
  if (parsed.isBinary) {
    return `<div class="gh-diff-empty">Binary file changed — visual text diff unavailable.</div>`;
  }
  if (parsed.hunks.length === 0) {
    return `<div class="gh-diff-empty">No differences to display.</div>`;
  }

  const wrapCls = wrapLines ? ' wrap' : '';

  if (mode === 'unified') {
    const rows: string[] = [];
    for (const hunk of parsed.hunks) {
      rows.push(`
        <tr class="gh-hunk-row">
          <td class="gh-ln gh-hunk-ln" colspan="2">···</td>
          <td class="gh-hunk-code" colspan="2">
            <span class="gh-hunk-range">${esc(hunk.header)}</span>
            ${hunk.context ? `<span class="gh-hunk-ctx">${esc(hunk.context)}</span>` : ''}
          </td>
        </tr>
      `);

      const blocks = groupHunkBlocks(hunk.lines);
      for (const blk of blocks) {
        if (blk.kind === 'ctx' && blk.ctxLine) {
          const l = blk.ctxLine;
          rows.push(`
            <tr class="gh-row ctx">
              <td class="gh-ln">${l.oldLine ?? ''}</td>
              <td class="gh-ln">${l.newLine ?? ''}</td>
              <td class="gh-sign"> </td>
              <td class="gh-code">${esc(l.text) || ' '}</td>
            </tr>
          `);
          continue;
        }

        const pairCount = Math.min(blk.dels.length, blk.adds.length);
        const inlineMapDel = new Map<number, string>();
        const inlineMapAdd = new Map<number, string>();
        if (blk.dels.length === blk.adds.length) {
          for (let k = 0; k < pairCount; k++) {
            const hi = highlightInlinePair(blk.dels[k].text, blk.adds[k].text);
            inlineMapDel.set(k, hi.oldHtml);
            inlineMapAdd.set(k, hi.newHtml);
          }
        }

        blk.dels.forEach((l, idx) => {
          const html = inlineMapDel.get(idx) ?? esc(l.text);
          rows.push(`
            <tr class="gh-row del">
              <td class="gh-ln">${l.oldLine ?? ''}</td>
              <td class="gh-ln"></td>
              <td class="gh-sign">-</td>
              <td class="gh-code">${html || ' '}</td>
            </tr>
          `);
        });

        blk.adds.forEach((l, idx) => {
          const html = inlineMapAdd.get(idx) ?? esc(l.text);
          rows.push(`
            <tr class="gh-row add">
              <td class="gh-ln"></td>
              <td class="gh-ln">${l.newLine ?? ''}</td>
              <td class="gh-sign">+</td>
              <td class="gh-code">${html || ' '}</td>
            </tr>
          `);
        });
      }
    }

    return `
      <table class="gh-diff-table gh-diff-unified${wrapCls}">
        <colgroup>
          <col class="gh-col-ln" />
          <col class="gh-col-ln" />
          <col class="gh-col-sign" />
          <col class="gh-col-code" />
        </colgroup>
        <tbody>${rows.join('')}</tbody>
      </table>
    `;
  }

  // Side-by-side (Split) mode: Left = Original (Before), Right = Modified (After)
  const rows: string[] = [];
  for (const hunk of parsed.hunks) {
    rows.push(`
      <tr class="gh-hunk-row">
        <td class="gh-ln gh-hunk-ln">···</td>
        <td class="gh-hunk-code" colspan="5">
          <span class="gh-hunk-range">${esc(hunk.header)}</span>
          ${hunk.context ? `<span class="gh-hunk-ctx">${esc(hunk.context)}</span>` : ''}
        </td>
      </tr>
    `);

    const blocks = groupHunkBlocks(hunk.lines);
    for (const blk of blocks) {
      if (blk.kind === 'ctx' && blk.ctxLine) {
        const l = blk.ctxLine;
        const codeHtml = esc(l.text) || ' ';
        rows.push(`
          <tr class="gh-split-row">
            <td class="gh-ln ctx">${l.oldLine ?? ''}</td>
            <td class="gh-sign ctx"> </td>
            <td class="gh-code ctx gh-split-left">${codeHtml}</td>
            <td class="gh-ln ctx">${l.newLine ?? ''}</td>
            <td class="gh-sign ctx"> </td>
            <td class="gh-code ctx">${codeHtml}</td>
          </tr>
        `);
        continue;
      }

      const maxLen = Math.max(blk.dels.length, blk.adds.length);
      for (let k = 0; k < maxLen; k++) {
        const left = blk.dels[k] ?? null;
        const right = blk.adds[k] ?? null;

        let leftHtml = '';
        let rightHtml = '';
        if (left && right) {
          const hi = highlightInlinePair(left.text, right.text);
          leftHtml = hi.oldHtml || ' ';
          rightHtml = hi.newHtml || ' ';
        } else {
          if (left) leftHtml = esc(left.text) || ' ';
          if (right) rightHtml = esc(right.text) || ' ';
        }

        const leftCells = left
          ? `<td class="gh-ln del">${left.oldLine ?? ''}</td>
             <td class="gh-sign del">-</td>
             <td class="gh-code del gh-split-left">${leftHtml}</td>`
          : `<td class="gh-ln empty"></td>
             <td class="gh-sign empty"></td>
             <td class="gh-code empty gh-split-left"></td>`;

        const rightCells = right
          ? `<td class="gh-ln add">${right.newLine ?? ''}</td>
             <td class="gh-sign add">+</td>
             <td class="gh-code add">${rightHtml}</td>`
          : `<td class="gh-ln empty"></td>
             <td class="gh-sign empty"></td>
             <td class="gh-code empty"></td>`;

        rows.push(`<tr class="gh-split-row">${leftCells}${rightCells}</tr>`);
      }
    }
  }

  return `
    <div class="gh-split-column-labels">
      <div class="gh-split-col-hdr left">Original (Before)</div>
      <div class="gh-split-col-hdr right">Modified (After)</div>
    </div>
    <table class="gh-diff-table gh-diff-split${wrapCls}">
      <colgroup>
        <col class="gh-col-ln" />
        <col class="gh-col-sign" />
        <col class="gh-col-split-code" />
        <col class="gh-col-ln" />
        <col class="gh-col-sign" />
        <col class="gh-col-split-code" />
      </colgroup>
      <tbody>${rows.join('')}</tbody>
    </table>
  `;
}
