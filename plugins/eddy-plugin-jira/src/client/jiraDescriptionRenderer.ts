/**
 * Dedicated Jira Wiki Markup renderer — used EXCLUSIVELY for the Jira Issue Description field.
 * Does NOT affect comments or any standard Markdown rendering elsewhere in Eddy.
 *
 * Supports Jira Server / Data Center Wiki Markup:
 *  - Headings: h1. .. h6.
 *  - Block macros: {code[:lang|title=...]}, {noformat}, {panel[:title=...|borderColor=...|bgColor=...]}, {quote}, bq., {anchor:...}
 *  - Nested & mixed lists: *, **, ***, #, ##, ###, -, --, *#, #*
 *  - Jira tables: ||Header|| and |Cell|
 *  - Horizontal rules: ----
 *  - Inline formatting: *bold*, _italic_, +underline+, -strikethrough-, {{monospace}}, ^sup^, ~sub~, ??cite??, {color:...}...{color}
 *  - Links, mentions & attachments: [Label|url], [url], [~user], [^file], !img|thumbnail!, bare URLs
 *  - Jira emoticons: (/), (x), (!), (i), (?), (+), (-), (on), (off), (*), (flag)
 *  - Forced breaks (\\) & Jira single-newline line breaks
 */

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(raw: string): string {
  return escapeHtml(raw).replace(/'/g, '&#39;');
}

function sanitizeColor(raw: string): string | null {
  const c = raw.trim();
  if (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(c)) return c;
  if (/^[a-zA-Z]{3,24}$/.test(c)) return c.toLowerCase();
  return null;
}

function sanitizeUrl(raw: string): string | null {
  const u = raw.trim();
  if (/^(https?:\/\/|mailto:)/i.test(u)) return u;
  return null;
}

function parseMacroParams(paramStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!paramStr) return out;
  for (const part of paramStr.split('|')) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf('=');
    if (eq === -1) {
      if (!out._default) out._default = p;
    } else {
      const k = p.slice(0, eq).trim().toLowerCase();
      const v = p.slice(eq + 1).trim();
      if (k) out[k] = v;
    }
  }
  return out;
}

let activeAttachmentUrlMap: Map<string, string> | undefined;

/**
 * Render inline Jira Wiki Markup on a single line/segment (raw unescaped text).
 */
function renderInline(raw: string, attachmentUrlMap: Map<string, string> | undefined = activeAttachmentUrlMap): string {
  if (!raw) return '';

  const tokens: string[] = [];
  const hold = (html: string): string => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000JTOK${idx}\u0000`;
  };

  let s = raw;

  // 1. Protect inline monospace {{...}} first (verbatim, no inner formatting)
  s = s.replace(/\{\{([^}\n]+)\}\}/g, (_m, code) => hold(`<code>${escapeHtml(code)}</code>`));

  // 2. Anchor macros {anchor:name}
  s = s.replace(/\{anchor:([a-zA-Z0-9_-]+)\}/g, (_m, name) =>
    hold(`<span class="jira-wiki-anchor" id="jira-anchor-${escapeAttr(name)}"></span>`),
  );

  // 3. Images / embedded attachments: !target! or !target|params!
  s = s.replace(/!([^!\s][^!\n]*?)!/g, (_m, inner: string) => {
    const [targetRaw, ...rest] = inner.split('|');
    const target = targetRaw.trim();
    const params = parseMacroParams(rest.join('|'));
    const label = target.replace(/^\^/, '');
    const mappedUrl = attachmentUrlMap?.get(label.toLowerCase());
    const safeUrl = sanitizeUrl(target) || mappedUrl || null;
    if (safeUrl) {
      const width = params.width && /^\d{2,4}(px|%)?$/.test(params.width)
        ? ` style="max-width:100%;width:${escapeAttr(/^\d+$/.test(params.width) ? `${params.width}px` : params.width)}"`
        : '';
      const alt = escapeAttr(params.alt || label.split('/').pop() || 'image');
      return hold(`<img class="jira-wiki-img" src="${escapeAttr(safeUrl)}" alt="${alt}" loading="lazy"${width} />`);
    }
    const suffix = params._default === 'thumbnail' ? ' (thumbnail)' : '';
    return hold(
      `<span class="jira-wiki-attachment" title="Jira attachment: ${escapeAttr(label)}">&#128444; ${escapeHtml(label)}${escapeHtml(suffix)}</span>`,
    );
  });

  // 4. Wiki links, user mentions, and attachment links: [...]
  s = s.replace(/\[([^\[\]\n]+)\]/g, (full, inner: string) => {
    // Checkbox patterns [ ] / [x] -> leave for list handler or render as checkbox
    if (/^[xX ]$/.test(inner)) return full;

    // User mention: [~username] or [~accountid:...]
    if (inner.startsWith('~')) {
      const rawUser = inner.slice(1).trim();
      const display = rawUser.startsWith('accountid:') ? rawUser.slice('accountid:'.length) : rawUser;
      if (!display) return full;
      return hold(`<span class="jira-wiki-mention">@${escapeHtml(display)}</span>`);
    }

    // Attachment link: [^file.pdf]
    if (inner.startsWith('^')) {
      const fname = inner.slice(1).trim();
      const mappedUrl = attachmentUrlMap?.get(fname.toLowerCase());
      if (mappedUrl) {
        return hold(`<a class="jira-wiki-attachment" href="${escapeAttr(mappedUrl)}" target="_blank" rel="noopener noreferrer">&#128206; ${escapeHtml(fname)}</a>`);
      }
      return hold(`<span class="jira-wiki-attachment">&#128206; ${escapeHtml(fname)}</span>`);
    }

    // [Label|Target]
    const pipeIdx = inner.indexOf('|');
    if (pipeIdx !== -1) {
      const label = inner.slice(0, pipeIdx).trim();
      const target = inner.slice(pipeIdx + 1).trim();
      if (target.startsWith('^')) {
        const fname = target.slice(1).trim();
        return hold(
          `<span class="jira-wiki-attachment">&#128206; ${escapeHtml(label || fname)}</span>`,
        );
      }
      const safeUrl = sanitizeUrl(target);
      if (safeUrl) {
        return hold(
          `<a href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${renderInline(label || safeUrl)}</a>`,
        );
      }
      if (target.startsWith('#')) {
        return hold(`<a href="#jira-anchor-${escapeAttr(target.slice(1))}">${escapeHtml(label || target)}</a>`);
      }
      return full;
    }

    // Bare bracketed URL: [https://...] or [mailto:...]
    const safeBare = sanitizeUrl(inner);
    if (safeBare) {
      const label = safeBare.replace(/^mailto:/i, '');
      return hold(`<a href="${escapeAttr(safeBare)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`);
    }

    return full;
  });

  // 5. Bare URLs outside brackets
  s = s.replace(/(^|[\s(>])(https?:\/\/[^\s<>"')\]]+)/g, (_m, lead: string, url: string) => {
    // Trim trailing punctuation not part of the URL
    const trimmed = url.replace(/[.,;:!?]+$/, '');
    const trail = url.slice(trimmed.length);
    return `${lead}${hold(`<a href="${escapeAttr(trimmed)}" target="_blank" rel="noopener noreferrer">${escapeHtml(trimmed)}</a>`)}${trail}`;
  });

  // 6. Color macro: {color:#hex|name}...{color} (recursively formats inner text!)
  s = s.replace(/\{color:([^}\n]+)\}([\s\S]*?)\{color\}/gi, (_m, colRaw: string, body: string) => {
    const col = sanitizeColor(colRaw);
    const innerHtml = renderInline(body);
    if (!col) return hold(innerHtml);
    return hold(`<span class="jira-wiki-color" style="color:${escapeAttr(col)}">${innerHtml}</span>`);
  });

  // 7. Escape all remaining raw HTML safely
  s = escapeHtml(s);

  // 8. Forced line break: \\
  s = s.replace(/\\\\/g, '<br />');

  // 9. Jira inline emphasis (strict boundary checks to avoid mangling snake_case, kebab-case, math)
  // Citation: ??text??
  s = s.replace(/(^|[\s([{"'.,;:])\?\?([^\s?][^?\n]*?[^\s?]|[^\s?])\?\?(?=$|[\s)\]}"'.,;:!?])/g, '$1<cite>$2</cite>');

  // Bold: *text* (Jira bold is single asterisk; also tolerate **text** if mixed)
  s = s.replace(/(^|[\s([{"'.,;:])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?=$|[\s)\]}"'.,;:!?])/g, '$1<strong>$2</strong>');

  // Italic: _text_ (never triggers inside snake_case_identifiers)
  s = s.replace(/(^|[\s([{"'.,;:])_([^\s_][^_\n]*?[^\s_]|[^\s_])_(?=$|[\s)\]}"'.,;:!?])/g, '$1<em>$2</em>');

  // Underline / Inserted: +text+
  s = s.replace(/(^|[\s([{"'.,;:])\+([^\s+][^+\n]*?[^\s+]|[^\s+])\+(?=$|[\s)\]}"'.,;:!?])/g, '$1<u>$2</u>');

  // Strikethrough / Deleted: -text- (never triggers on PROJ-123 or foo-bar)
  s = s.replace(/(^|[\s([{"'.,;:])-([^\s-][^-\n]*?[^\s-]|[^\s-])-(?=$|[\s)\]}"'.,;:!?])/g, '$1<del>$2</del>');

  // Superscript: ^text^
  s = s.replace(/(^|[\s([{"'.,;:\w])\^([^\s^][^^\n]*?[^\s^]|[^\s^])\^(?=$|[\s)\]}"'.,;:!?])/g, '$1<sup>$2</sup>');

  // Subscript: ~text~
  s = s.replace(/(^|[\s([{"'.,;:\w])~([^\s~][^~\n]*?[^\s~]|[^\s~])~(?=$|[\s)\]}"'.,;:!?])/g, '$1<sub>$2</sub>');

  // 10. Jira emoticons & status symbols
  const EMOTICONS: Array<[RegExp, string]> = [
    [/\(\/\)/g, '<span class="jira-wiki-ico" title="Check">&#9989;</span>'],
    [/\(x\)/gi, '<span class="jira-wiki-ico" title="Cross">&#10060;</span>'],
    [/\(!\)/g, '<span class="jira-wiki-ico" title="Warning">&#9888;&#65039;</span>'],
    [/\(i\)/g, '<span class="jira-wiki-ico" title="Info">&#8505;&#65039;</span>'],
    [/\(\?\)/g, '<span class="jira-wiki-ico" title="Question">&#10067;</span>'],
    [/\(\+\)/g, '<span class="jira-wiki-ico" title="Plus">&#10133;</span>'],
    [/\(-\)/g, '<span class="jira-wiki-ico" title="Minus">&#10134;</span>'],
    [/\(on\)/g, '<span class="jira-wiki-ico" title="Lightbulb On">&#128161;</span>'],
    [/\(off\)/g, '<span class="jira-wiki-ico" title="Lightbulb Off">&#9899;</span>'],
    [/\(\*[yrgb]?\)/g, '<span class="jira-wiki-ico" title="Star">&#11088;</span>'],
    [/\(flag\)/g, '<span class="jira-wiki-ico" title="Flag">&#128681;</span>'],
  ];
  for (const [rx, rep] of EMOTICONS) {
    s = s.replace(rx, rep);
  }

  // 11. Restore protected tokens
  s = s.replace(/\u0000JTOK(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? '');

  return s;
}

/**
 * Parse a Jira table row (||header|| or |cell|), respecting escaped \| and [label|url] / !img|opts! pipes.
 */
function parseJiraTableRow(line: string): Array<{ isHeader: boolean; content: string }> {
  const trimmed = line.trim();
  const cells: Array<{ isHeader: boolean; content: string }> = [];
  let i = 0;

  // Helper to read delimiter at current position: '||' -> header, '|' -> data
  const readDelim = (pos: number): { isHeader: boolean; len: number } | null => {
    if (trimmed[pos] !== '|') return null;
    if (trimmed[pos + 1] === '|') return { isHeader: true, len: 2 };
    return { isHeader: false, len: 1 };
  };

  let openDelim = readDelim(i);
  if (!openDelim) return cells;
  i += openDelim.len;

  while (i < trimmed.length) {
    let buf = '';
    let bracketDepth = 0;
    let inBang = false;
    let inBrace = 0;
    let closedDelim: { isHeader: boolean; len: number } | null = null;

    while (i < trimmed.length) {
      const ch = trimmed[i];
      if (ch === '\\' && trimmed[i + 1] === '|') {
        buf += '|';
        i += 2;
        continue;
      }
      if (ch === '[') bracketDepth++;
      else if (ch === ']' && bracketDepth > 0) bracketDepth--;
      else if (ch === '{') inBrace++;
      else if (ch === '}' && inBrace > 0) inBrace--;
      else if (ch === '!' && bracketDepth === 0 && inBrace === 0) inBang = !inBang;

      if (ch === '|' && bracketDepth === 0 && inBrace === 0 && !inBang) {
        closedDelim = readDelim(i);
        i += closedDelim!.len;
        break;
      }
      buf += ch;
      i++;
    }

    // Trailing empty after closing pipe
    if (closedDelim && buf === '' && i >= trimmed.length) {
      break;
    }

    cells.push({
      isHeader: openDelim.isHeader,
      content: buf.trim(),
    });

    if (!closedDelim || i >= trimmed.length) break;
    openDelim = closedDelim;
  }

  return cells;
}

function renderJiraTable(lines: string[]): string {
  const parsedRows = lines.map(parseJiraTableRow).filter((r) => r.length > 0);
  if (parsedRows.length === 0) return '';

  const firstAllHeader = parsedRows[0].every((c) => c.isHeader);
  const headRows = firstAllHeader ? [parsedRows[0]] : [];
  const bodyRows = firstAllHeader ? parsedRows.slice(1) : parsedRows;

  const renderRow = (row: Array<{ isHeader: boolean; content: string }>) =>
    `<tr>${row
      .map((c) => {
        const tag = c.isHeader ? 'th' : 'td';
        const cellHtml = c.content ? renderInline(c.content) : '&nbsp;';
        return `<${tag}>${cellHtml}</${tag}>`;
      })
      .join('')}</tr>`;

  return `
    <div class="jira-wiki-table-wrap">
      <table class="jira-wiki-table">
        ${headRows.length ? `<thead>${headRows.map(renderRow).join('')}</thead>` : ''}
        ${bodyRows.length ? `<tbody>${bodyRows.map(renderRow).join('')}</tbody>` : ''}
      </table>
    </div>
  `;
}

function isListLine(line: string): { marker: string; content: string } | null {
  const m = line.match(/^\s*([*#-]{1,6})\s+(.*)$/);
  if (!m) return null;
  const marker = m[1];
  // Ignore horizontal rules like "---- "
  if (/^-{3,}$/.test(marker)) return null;
  return { marker, content: m[2] };
}

function listTagForChar(ch: string): 'ol' | 'ul' {
  return ch === '#' ? 'ol' : 'ul';
}

function renderJiraList(lines: string[]): string {
  const stack: Array<{ tag: 'ol' | 'ul'; cls: string }> = [];
  const out: string[] = [];
  let liOpenAtDepth = 0;

  const openList = (ch: string) => {
    const tag = listTagForChar(ch);
    const cls = ch === '-' ? ' class="jira-wiki-list-dash"' : '';
    stack.push({ tag, cls });
    out.push(`<${tag}${cls}>`);
  };

  const closeList = () => {
    if (liOpenAtDepth >= stack.length) {
      out.push('</li>');
      liOpenAtDepth = stack.length - 1;
    }
    const popped = stack.pop();
    if (popped) out.push(`</${popped.tag}>`);
  };

  for (const rawLine of lines) {
    const parsed = isListLine(rawLine);
    if (!parsed) continue;
    const { marker, content } = parsed;
    const depth = marker.length;
    const leafChar = marker[depth - 1];
    const desiredTag = listTagForChar(leafChar);

    // Close deeper levels
    while (stack.length > depth) {
      closeList();
    }

    // If same depth has different list type (e.g. * -> #), close & reopen
    if (stack.length === depth && stack[depth - 1].tag !== desiredTag) {
      closeList();
    }

    // Open missing levels
    while (stack.length < depth) {
      const ch = marker[stack.length] || leafChar;
      openList(ch);
    }

    // Close previous sibling <li> at this depth
    if (liOpenAtDepth === depth) {
      out.push('</li>');
    }

    // Support optional task checkboxes [x] / [ ] at start of list item
    let itemHtml = '';
    const cbMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
    if (cbMatch) {
      const checked = cbMatch[1].toLowerCase() === 'x';
      itemHtml = `<label class="jira-wiki-check"><input type="checkbox" disabled ${checked ? 'checked' : ''} /><span>${renderInline(cbMatch[2])}</span></label>`;
    } else {
      itemHtml = renderInline(content);
    }

    out.push(`<li>${itemHtml}`);
    liOpenAtDepth = depth;
  }

  while (stack.length > 0) {
    closeList();
  }

  return out.join('');
}

function renderBlocks(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');

  // Phase 1: Extract multi-line block macros ({code}, {noformat}, {panel}, {quote}) into placeholders
  const blockTokens: string[] = [];
  const holdBlock = (html: string): string => {
    const idx = blockTokens.length;
    blockTokens.push(html);
    return `\n\u0000JBLK${idx}\u0000\n`;
  };

  let text = normalized;

  // {code[:params]}...{code}
  text = text.replace(/\{code(?::([^}\n]*))?\}([\s\S]*?)\{code\}/gi, (_m, paramStr = '', body = '') => {
    const params = parseMacroParams(paramStr);
    const lang = params.language || params.lang || params._default || '';
    const title = params.title || '';
    const trimmedBody = String(body).replace(/^\n/, '').replace(/\n$/, '');
    const header = title || lang
      ? `<div class="jira-wiki-code-head">${title ? `<span class="jira-wiki-code-title">${escapeHtml(title)}</span>` : ''}${lang ? `<span class="jira-wiki-code-lang">${escapeHtml(lang)}</span>` : ''}</div>`
      : '';
    return holdBlock(
      `<div class="jira-wiki-code-wrap">${header}<pre><code>${escapeHtml(trimmedBody)}</code></pre></div>`,
    );
  });

  // {noformat[:params]}...{noformat}
  text = text.replace(/\{noformat(?::([^}\n]*))?\}([\s\S]*?)\{noformat\}/gi, (_m, paramStr = '', body = '') => {
    const params = parseMacroParams(paramStr);
    const title = params.title || '';
    const trimmedBody = String(body).replace(/^\n/, '').replace(/\n$/, '');
    const header = title ? `<div class="jira-wiki-code-head"><span class="jira-wiki-code-title">${escapeHtml(title)}</span></div>` : '';
    return holdBlock(
      `<div class="jira-wiki-code-wrap jira-wiki-noformat">${header}<pre><code>${escapeHtml(trimmedBody)}</code></pre></div>`,
    );
  });

  // {panel[:params]}...{panel}
  text = text.replace(/\{panel(?::([^}\n]*))?\}([\s\S]*?)\{panel\}/gi, (_m, paramStr = '', body = '') => {
    const params = parseMacroParams(paramStr);
    const title = params.title || '';
    const borderCol = params.bordercolor ? sanitizeColor(params.bordercolor) : null;
    const styleAttr = borderCol ? ` style="border-left-color:${escapeAttr(borderCol)}"` : '';
    const titleHtml = title ? `<div class="jira-wiki-panel-title">${renderInline(title)}</div>` : '';
    const innerHtml = renderBlocks(String(body).trim());
    return holdBlock(`<div class="jira-wiki-panel"${styleAttr}>${titleHtml}<div class="jira-wiki-panel-body">${innerHtml}</div></div>`);
  });

  // {quote}...{quote}
  text = text.replace(/\{quote\}([\s\S]*?)\{quote\}/gi, (_m, body = '') => {
    return holdBlock(`<blockquote class="jira-wiki-quote">${renderBlocks(String(body).trim())}</blockquote>`);
  });

  // Phase 2: Line-by-line block parser
  const lines = text.split('\n');
  const htmlParts: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Block placeholder
    const blkMatch = trimmed.match(/^\u0000JBLK(\d+)\u0000$/);
    if (blkMatch) {
      htmlParts.push(blockTokens[Number(blkMatch[1])] ?? '');
      i++;
      continue;
    }

    // Horizontal rule: ----
    if (/^-{4,}\s*$/.test(trimmed)) {
      htmlParts.push('<hr class="jira-wiki-hr" />');
      i++;
      continue;
    }

    // Jira Heading: h1. .. h6.
    const hMatch = trimmed.match(/^h([1-6])\.\s*(.*)$/i);
    if (hMatch) {
      const lvl = hMatch[1];
      htmlParts.push(`<h${lvl}>${renderInline(hMatch[2])}</h${lvl}>`);
      i++;
      continue;
    }

    // Single-line blockquote: bq. ...
    const bqMatch = trimmed.match(/^bq\.\s+(.*)$/i);
    if (bqMatch) {
      const bqLines: string[] = [bqMatch[1]];
      i++;
      while (i < lines.length) {
        const nextBq = lines[i].trim().match(/^bq\.\s+(.*)$/i);
        if (!nextBq) break;
        bqLines.push(nextBq[1]);
        i++;
      }
      htmlParts.push(`<blockquote class="jira-wiki-quote">${bqLines.map(renderInline).join('<br />')}</blockquote>`);
      continue;
    }

    // Jira Table: consecutive lines starting with | or ||
    if (/^\s*\|/.test(line)) {
      const tblLines: string[] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        tblLines.push(lines[i]);
        i++;
      }
      htmlParts.push(renderJiraTable(tblLines));
      continue;
    }

    // Jira Lists: *, **, #, ##, -, --
    if (isListLine(line)) {
      const listLines: string[] = [];
      while (i < lines.length && isListLine(lines[i])) {
        listLines.push(lines[i]);
        i++;
      }
      htmlParts.push(renderJiraList(listLines));
      continue;
    }

    // Regular paragraph: gather consecutive non-special lines, preserving Jira single-newline breaks
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^\u0000JBLK\d+\u0000$/.test(curTrim) ||
        /^-{4,}\s*$/.test(curTrim) ||
        /^h[1-6]\.\s*/i.test(curTrim) ||
        /^bq\.\s+/i.test(curTrim) ||
        /^\s*\|/.test(cur) ||
        isListLine(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }

    if (paraLines.length > 0) {
      // Handle inline block placeholders that might sit mid-line
      const rendered = paraLines
        .map((pl) => pl.replace(/\u0000JBLK(\d+)\u0000/g, (_m, idx) => blockTokens[Number(idx)] ?? ''))
        .map((pl) => (pl.includes('<div class="jira-wiki-') || pl.includes('<blockquote class="jira-wiki-') ? pl : renderInline(pl)))
        .join('<br />');
      htmlParts.push(`<p>${rendered}</p>`);
    }
  }

  return htmlParts.join('\n');
}

/**
 * Renders a Jira Issue Description or Comment using full Jira Wiki Markup rules.
 */
export function renderJiraDescription(
  raw: string,
  emptyFallback = 'No description provided.',
  attachmentUrlMap?: Map<string, string>,
): string {
  if (!raw || !raw.trim()) {
    return `<p style="color:var(--fg-dim);font-style:italic">${escapeHtml(emptyFallback)}</p>`;
  }
  activeAttachmentUrlMap = attachmentUrlMap;
  try {
    return renderBlocks(raw);
  } finally {
    activeAttachmentUrlMap = undefined;
  }
}
