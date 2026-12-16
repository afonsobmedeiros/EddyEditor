/**
 * Zero-dependency GitHub/VS Code-style Diff Parser & Renderer supporting:
 *  - Side-by-side (Split) view: Original (Left) vs Modified (Right)
 *  - Unified view: Old/New line numbers with removals right above additions
 *  - Token/Word-level LCS intra-line diff highlighting (with char-level refinement for identifier edits)
 *  - Smart similarity-based line pairing within hunks (works even when line counts differ!)
 *  - Automatic skip of intra-line diff for brand-new / untracked files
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

export interface RenderDiffOptions {
  /** Skip intra-line diffing when viewing a brand-new / untracked file */
  isNewFile?: boolean;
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

function tokenizeLine(line: string): string[] {
  const matches = line.match(/[A-Za-z0-9_$\u00C0-\u024F]+|\s+|[^\sA-Za-z0-9_$\u00C0-\u024F]/g);
  return matches || [];
}

/**
 * Character-level prefix/suffix refinement when a single token (like `fetchUser` -> `fetchAccount`)
 * is replaced by a similar token.
 */
function refineSingleTokenPair(oldTok: string, newTok: string): { oldHtml: string; newHtml: string } | null {
  if (!oldTok || !newTok || oldTok === newTok) return null;
  if (/^\s+$/.test(oldTok) || /^\s+$/.test(newTok)) return null;

  const maxP = Math.min(oldTok.length, newTok.length);
  let p = 0;
  while (p < maxP && oldTok.charCodeAt(p) === newTok.charCodeAt(p)) p++;

  let s = 0;
  const maxS = Math.min(oldTok.length - p, newTok.length - p);
  while (s < maxS && oldTok.charCodeAt(oldTok.length - 1 - s) === newTok.charCodeAt(newTok.length - 1 - s)) s++;

  const shared = p + s;
  if (shared < 2 || shared < Math.min(oldTok.length, newTok.length) * 0.35) {
    return null;
  }

  const oldMid = oldTok.slice(p, oldTok.length - s);
  const newMid = newTok.slice(p, newTok.length - s);
  return {
    oldHtml:
      esc(oldTok.slice(0, p)) +
      (oldMid ? `<mark class="gh-inline-del">${esc(oldMid)}</mark>` : '') +
      esc(oldTok.slice(oldTok.length - s)),
    newHtml:
      esc(newTok.slice(0, p)) +
      (newMid ? `<mark class="gh-inline-add">${esc(newMid)}</mark>` : '') +
      esc(newTok.slice(newTok.length - s)),
  };
}

/**
 * Computes word/token-level LCS intra-line emphasis between a removed line and its paired added line.
 * Highlights every distinct changed segment independently instead of one giant prefix/suffix blob!
 */
export function highlightInlinePair(oldText: string, newText: string): { oldHtml: string; newHtml: string } {
  if (!oldText || !newText || oldText === newText) {
    return { oldHtml: esc(oldText), newHtml: esc(newText) };
  }

  const a = tokenizeLine(oldText);
  const b = tokenizeLine(newText);

  // Guard against giant minified lines: fall back to fast prefix/suffix
  if (a.length > 350 || b.length > 350 || a.length * b.length > 60_000) {
    return highlightPrefixSuffixFallback(oldText, newText);
  }

  // Trim identical leading/trailing tokens before DP for speed
  let lead = 0;
  const minLen = Math.min(a.length, b.length);
  while (lead < minLen && a[lead] === b[lead]) lead++;

  let trail = 0;
  while (trail < minLen - lead && a[a.length - 1 - trail] === b[b.length - 1 - trail]) trail++;

  const midA = a.slice(lead, a.length - trail);
  const midB = b.slice(lead, b.length - trail);
  const m = midA.length;
  const n = midB.length;

  // LCS DP table
  const dp = new Uint16Array((m + 1) * (n + 1));
  const stride = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    const rowOff = i * stride;
    const nextRowOff = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  // Reconstruct edit ops
  type Op = { kind: 'eq' | 'del' | 'add'; text: string };
  const ops: Op[] = [];
  for (let k = 0; k < lead; k++) ops.push({ kind: 'eq', text: a[k] });

  let i = 0;
  let j = 0;
  let matchedChars = 0;
  for (let k = 0; k < lead; k++) matchedChars += a[k].length;
  for (let k = 0; k < trail; k++) matchedChars += a[a.length - 1 - k].length;

  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      matchedChars += midA[i].length;
      ops.push({ kind: 'eq', text: midA[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      ops.push({ kind: 'del', text: midA[i++] });
    } else {
      ops.push({ kind: 'add', text: midB[j++] });
    }
  }
  while (i < m) ops.push({ kind: 'del', text: midA[i++] });
  while (j < n) ops.push({ kind: 'add', text: midB[j++] });
  for (let k = a.length - trail; k < a.length; k++) ops.push({ kind: 'eq', text: a[k] });

  // Skip noisy inline marks if lines share almost nothing (< 20% non-whitespace similarity)
  const trimmedMin = Math.min(oldText.trim().length, newText.trim().length);
  const nonWsMatched = ops
    .filter((o) => o.kind === 'eq')
    .reduce((acc, o) => acc + o.text.trim().length, 0);
  if (trimmedMin > 0 && nonWsMatched < trimmedMin * 0.18 && matchedChars < Math.min(oldText.length, newText.length) * 0.2) {
    return { oldHtml: esc(oldText), newHtml: esc(newText) };
  }

  // Render grouped ops with smart single-token char-level refinement
  const oldParts: string[] = [];
  const newParts: string[] = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx].kind === 'eq') {
      const escaped = esc(ops[idx].text);
      oldParts.push(escaped);
      newParts.push(escaped);
      idx++;
      continue;
    }

    const delGroup: string[] = [];
    const addGroup: string[] = [];
    while (idx < ops.length && ops[idx].kind !== 'eq') {
      if (ops[idx].kind === 'del') delGroup.push(ops[idx].text);
      else addGroup.push(ops[idx].text);
      idx++;
    }

    if (delGroup.length === 1 && addGroup.length === 1) {
      const refined = refineSingleTokenPair(delGroup[0], addGroup[0]);
      if (refined) {
        oldParts.push(refined.oldHtml);
        newParts.push(refined.newHtml);
        continue;
      }
    }

    const delStr = delGroup.join('');
    const addStr = addGroup.join('');
    if (delStr) oldParts.push(`<mark class="gh-inline-del">${esc(delStr)}</mark>`);
    if (addStr) newParts.push(`<mark class="gh-inline-add">${esc(addStr)}</mark>`);
  }

  return { oldHtml: oldParts.join(''), newHtml: newParts.join('') };
}

function highlightPrefixSuffixFallback(oldText: string, newText: string): { oldHtml: string; newHtml: string } {
  const maxPrefix = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < maxPrefix && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix++;

  let suffix = 0;
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix);
  while (
    suffix < maxSuffix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++;
  }

  if (prefix + suffix < Math.min(oldText.length, newText.length) * 0.2) {
    return { oldHtml: esc(oldText), newHtml: esc(newText) };
  }

  const oldMid = oldText.slice(prefix, oldText.length - suffix);
  const newMid = newText.slice(prefix, newText.length - suffix);
  return {
    oldHtml:
      esc(oldText.slice(0, prefix)) +
      (oldMid ? `<mark class="gh-inline-del">${esc(oldMid)}</mark>` : '') +
      esc(oldText.slice(oldText.length - suffix)),
    newHtml:
      esc(newText.slice(0, prefix)) +
      (newMid ? `<mark class="gh-inline-add">${esc(newMid)}</mark>` : '') +
      esc(newText.slice(newText.length - suffix)),
  };
}

/**
 * Fast token-bag Dice similarity (0..1) used to pair modified lines inside uneven change blocks.
 */
function computeLineSimilarity(a: string, b: string): number {
  const ta = tokenizeLine(a.trim()).filter((t) => !/^\s+$/.test(t));
  const tb = tokenizeLine(b.trim()).filter((t) => !/^\s+$/.test(t));
  if (ta.length === 0 || tb.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const t of ta) counts.set(t, (counts.get(t) || 0) + 1);
  let shared = 0;
  for (const t of tb) {
    const c = counts.get(t) || 0;
    if (c > 0) {
      shared++;
      counts.set(t, c - 1);
    }
  }
  return (2 * shared) / (ta.length + tb.length);
}

interface AlignedPair {
  delIdx: number | null;
  addIdx: number | null;
  paired: boolean;
}

/**
 * Monotonically aligns deleted lines and added lines in a change block so modified lines
 * stay side-by-side and receive crisp intra-line highlights even when lines were inserted/removed nearby.
 */
function alignChangeBlock(dels: ParsedDiffLine[], adds: ParsedDiffLine[]): AlignedPair[] {
  const m = dels.length;
  const n = adds.length;
  if (m === 0) return adds.map((_, j) => ({ delIdx: null, addIdx: j, paired: false }));
  if (n === 0) return dels.map((_, i) => ({ delIdx: i, addIdx: null, paired: false }));

  // Cap DP size for huge refactored blocks
  if (m * n > 2500) {
    const maxLen = Math.max(m, n);
    const out: AlignedPair[] = [];
    for (let k = 0; k < maxLen; k++) {
      const hasDel = k < m;
      const hasAdd = k < n;
      const sim = hasDel && hasAdd ? computeLineSimilarity(dels[k].text, adds[k].text) : 0;
      out.push({ delIdx: hasDel ? k : null, addIdx: hasAdd ? k : null, paired: sim >= 0.3 });
    }
    return out;
  }

  const SIM_THRESHOLD = 0.28;
  const sim = new Float32Array(m * n);
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < n; j++) {
      const s = computeLineSimilarity(dels[i].text, adds[j].text);
      sim[i * n + j] = s >= SIM_THRESHOLD ? s : 0;
    }
  }

  const dp = new Float32Array((m + 1) * (n + 1));
  const choice = new Uint8Array((m + 1) * (n + 1)); // 1 = pair, 2 = skip del, 3 = skip add
  const stride = n + 1;

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const matchScore = sim[i * n + j];
      const pairVal = matchScore > 0 ? matchScore + dp[(i + 1) * stride + (j + 1)] : -1;
      const skipDelVal = dp[(i + 1) * stride + j];
      const skipAddVal = dp[i * stride + (j + 1)];

      if (pairVal >= skipDelVal && pairVal >= skipAddVal && matchScore > 0) {
        dp[i * stride + j] = pairVal;
        choice[i * stride + j] = 1;
      } else if (skipDelVal >= skipAddVal) {
        dp[i * stride + j] = skipDelVal;
        choice[i * stride + j] = 2;
      } else {
        dp[i * stride + j] = skipAddVal;
        choice[i * stride + j] = 3;
      }
    }
  }

  const result: AlignedPair[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const ch = choice[i * stride + j];
    if (ch === 1) {
      result.push({ delIdx: i++, addIdx: j++, paired: true });
    } else if (ch === 2) {
      result.push({ delIdx: i++, addIdx: null, paired: false });
    } else {
      result.push({ delIdx: null, addIdx: j++, paired: false });
    }
  }
  while (i < m) result.push({ delIdx: i++, addIdx: null, paired: false });
  while (j < n) result.push({ delIdx: null, addIdx: j++, paired: false });

  // Compact adjacent unpaired del+add into the same split row (still without noisy inline highlight)
  const compacted: AlignedPair[] = [];
  let k = 0;
  while (k < result.length) {
    if (result[k].paired) {
      compacted.push(result[k++]);
      continue;
    }
    const unpairedDels: number[] = [];
    const unpairedAdds: number[] = [];
    while (k < result.length && !result[k].paired) {
      if (result[k].delIdx !== null) unpairedDels.push(result[k].delIdx!);
      if (result[k].addIdx !== null) unpairedAdds.push(result[k].addIdx!);
      k++;
    }
    const span = Math.max(unpairedDels.length, unpairedAdds.length);
    for (let u = 0; u < span; u++) {
      compacted.push({
        delIdx: u < unpairedDels.length ? unpairedDels[u] : null,
        addIdx: u < unpairedAdds.length ? unpairedAdds[u] : null,
        paired: false,
      });
    }
  }
  return compacted;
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

export function renderGitHubDiffHtml(
  parsed: ParsedUnifiedDiff,
  mode: GitDiffViewMode,
  wrapLines: boolean,
  opts: RenderDiffOptions = {},
): string {
  if (parsed.isBinary) {
    return `<div class="gh-diff-empty">Binary file changed — visual text diff unavailable.</div>`;
  }
  if (parsed.hunks.length === 0) {
    if (parsed.metaLines.length > 0) {
      const interesting = parsed.metaLines.filter(
        (l) =>
          l.startsWith('rename ') ||
          l.startsWith('copy ') ||
          l.startsWith('new file mode') ||
          l.startsWith('deleted file mode') ||
          l.startsWith('old mode') ||
          l.startsWith('new mode') ||
          l.startsWith('Subproject'),
      );
      if (interesting.length > 0) {
        return `<div class="gh-diff-empty" style="flex-direction:column;gap:6px">
          <div>Metadata-only change (no text line hunks):</div>
          <pre style="margin:0;font-family:var(--font-mono);font-size:11.5px;color:var(--fg-muted);text-align:left">${esc(interesting.join('\n'))}</pre>
        </div>`;
      }
    }
    return `<div class="gh-diff-empty">No differences to display.</div>`;
  }

  const wrapCls = wrapLines ? ' wrap' : '';
  const allowInlineDiff = !opts.isNewFile;

  if (mode === 'unified') {
    const rows: string[] = [];
    parsed.hunks.forEach((hunk, hunkIdx) => {
      rows.push(`
        <tr class="gh-hunk-row" data-gh-hunk-idx="${hunkIdx}">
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

        const inlineMapDel = new Map<number, string>();
        const inlineMapAdd = new Map<number, string>();
        if (allowInlineDiff && blk.dels.length > 0 && blk.adds.length > 0) {
          const aligned = alignChangeBlock(blk.dels, blk.adds);
          for (const pair of aligned) {
            if (pair.paired && pair.delIdx !== null && pair.addIdx !== null) {
              const hi = highlightInlinePair(blk.dels[pair.delIdx].text, blk.adds[pair.addIdx].text);
              inlineMapDel.set(pair.delIdx, hi.oldHtml);
              inlineMapAdd.set(pair.addIdx, hi.newHtml);
            }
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
    });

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
  parsed.hunks.forEach((hunk, hunkIdx) => {
    rows.push(`
      <tr class="gh-hunk-row" data-gh-hunk-idx="${hunkIdx}">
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

      const aligned =
        allowInlineDiff && blk.dels.length > 0 && blk.adds.length > 0
          ? alignChangeBlock(blk.dels, blk.adds)
          : Array.from({ length: Math.max(blk.dels.length, blk.adds.length) }, (_, k) => ({
              delIdx: k < blk.dels.length ? k : null,
              addIdx: k < blk.adds.length ? k : null,
              paired: false,
            }));

      for (const pair of aligned) {
        const left = pair.delIdx !== null ? blk.dels[pair.delIdx] : null;
        const right = pair.addIdx !== null ? blk.adds[pair.addIdx] : null;

        let leftHtml = '';
        let rightHtml = '';
        if (pair.paired && left && right) {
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
  });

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
