import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import powershell from 'highlight.js/lib/languages/powershell';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { Marked, type Tokens } from 'marked';
import { api } from '../api.js';

hljs.registerLanguage('powershell', powershell);
hljs.registerLanguage('dockerfile', dockerfile);

export interface RenderMarkdownOptions {
  /** Posix relative path of the current .md file inside workspace (e.g. "docs/guide.md") */
  filePath: string;
  /** Whether current Eddy theme is dark */
  isDark: boolean;
}

const ALERT_META: Record<string, { title: string; icon: string }> = {
  note: {
    title: 'Note',
    icon: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
  },
  tip: {
    title: 'Tip',
    icon: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"></path></svg>',
  },
  important: {
    title: 'Important',
    icon: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  },
  warning: {
    title: 'Warning',
    icon: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
  },
  caution: {
    title: 'Caution',
    icon: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
  },
};

const LANG_ALIASES: Record<string, string> = {
  cs: 'csharp',
  'c#': 'csharp',
  py: 'python',
  js: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  pwsh: 'powershell',
  yml: 'yaml',
  md: 'markdown',
  xaml: 'xml',
  csproj: 'xml',
  svg: 'xml',
  kv: 'yaml',
};

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function githubSlug(text: string, seen: Map<string, number>): string {
  const plain = text
    .replace(/<[^>]+>/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
  const base = plain || 'section';
  const count = seen.get(base) || 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

export function resolveWorkspaceRelativePath(baseFilePath: string, href: string): string | null {
  const cleanHref = href.split('#')[0].split('?')[0].trim();
  if (!cleanHref) return null;
  if (cleanHref.startsWith('/api/')) return null;
  if (/^(?:https?:|mailto:|tel:|data:|blob:|javascript:)/i.test(cleanHref)) return null;

  const baseDir = baseFilePath.includes('/')
    ? baseFilePath.slice(0, baseFilePath.lastIndexOf('/'))
    : '';
  const combined = cleanHref.startsWith('/')
    ? cleanHref.slice(1)
    : baseDir
      ? `${baseDir}/${cleanHref}`
      : cleanHref;

  const segments = combined.split('/');
  const out: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null; // Escapes workspace root
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}

/**
 * Extracts GitHub-style footnotes (`[^id]: text` and inline `[^id]`)
 * and `$...$` / `$$...$$` KaTeX math expressions outside of code blocks/inline code.
 */
function preprocessMarkdown(source: string): {
  text: string;
  mathMap: Map<string, { expr: string; display: boolean }>;
  footnotes: Array<{ id: string; num: number; body: string }>;
} {
  const mathMap = new Map<string, { expr: string; display: boolean }>();
  let mathSeq = 0;

  // 1. Protect fenced code blocks and inline code spans so math/footnotes inside code are untouched
  const codePlaceholders = new Map<string, string>();
  let codeSeq = 0;

  let text = source.replace(/(^|\n)(```+|~~~+)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (match) => {
    const token = `@@EDDY_CODE_BLOCK_${++codeSeq}@@`;
    codePlaceholders.set(token, match);
    return token;
  });

  // 2. Parse footnote definitions: [^label]: body (supports indented continuation lines)
  const footnoteDefs = new Map<string, string>();
  const lines = text.split('\n');
  const keptLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const defMatch = lines[i].match(/^\[\^([^\]]+)\]:[ \t]*(.*)$/);
    if (defMatch) {
      const id = defMatch[1].trim();
      const bodyParts = [defMatch[2]];
      while (i + 1 < lines.length && /^(?: {2,4}|\t)/.test(lines[i + 1])) {
        i++;
        bodyParts.push(lines[i].replace(/^(?: {2,4}|\t)/, ''));
      }
      footnoteDefs.set(id, bodyParts.join('\n').trim());
    } else {
      keptLines.push(lines[i]);
    }
  }
  text = keptLines.join('\n');

  // Protect inline code spans before math/footnote substitution
  text = text.replace(/(`+)([^`\n]+?)\1/g, (match) => {
    const token = `@@EDDY_INLINE_CODE_${++codeSeq}@@`;
    codePlaceholders.set(token, match);
    return token;
  });

  // 3. Extract block math $$...$$
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    const key = `@@EDDY_MATH_${++mathSeq}@@`;
    mathMap.set(key, { expr: expr.trim(), display: true });
    return `\n\n${key}\n\n`;
  });

  // 4. Extract inline math $...$ (GitHub rules: no leading/trailing space next to $, not preceded by \)
  text = text.replace(/(?<!\\)\$(?!\s)((?:\\.|[^$\n])+?)(?<!\s)\$/g, (_m, expr: string) => {
    if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return _m; // Don't treat "$5" prices as math
    const key = `@@EDDY_MATH_${++mathSeq}@@`;
    mathMap.set(key, { expr: expr.trim(), display: false });
    return key;
  });

  // 5. Replace inline footnote refs [^label]
  const footnotes: Array<{ id: string; num: number; body: string }> = [];
  const footnoteOrder = new Map<string, number>();
  if (footnoteDefs.size > 0) {
    text = text.replace(/\[\^([^\]]+)\]/g, (full, rawId: string) => {
      const id = rawId.trim();
      const body = footnoteDefs.get(id);
      if (body === undefined) return full;
      let num = footnoteOrder.get(id);
      if (!num) {
        num = footnotes.length + 1;
        footnoteOrder.set(id, num);
        footnotes.push({ id, num, body });
      }
      return `<sup class="md-fn-ref"><a href="#fn-${num}" id="fnref-${num}">[${num}]</a></sup>`;
    });
  }

  // Restore inline code & fenced code blocks
  for (const [token, original] of codePlaceholders.entries()) {
    text = text.split(token).join(original);
  }

  return { text, mathMap, footnotes };
}

export interface RenderMarkdownResult {
  html: string;
  mermaidSources: Map<string, string>;
  copyPayloads: Map<string, string>;
}

export function renderGitHubMarkdown(markdown: string, opts: RenderMarkdownOptions): RenderMarkdownResult {
  const { text, mathMap, footnotes } = preprocessMarkdown(markdown);
  const slugCounts = new Map<string, number>();
  const mermaidSources = new Map<string, string>();
  const copyPayloads = new Map<string, string>();
  let mermaidBlockSeq = 0;
  let copySeq = 0;
  const marked = new Marked({ gfm: true, breaks: false });

  marked.use({
    renderer: {
      heading(token: Tokens.Heading) {
        const inner = this.parser.parseInline(token.tokens);
        const slug = githubSlug(token.text, slugCounts);
        return `<h${token.depth} id="${slug}"><a class="md-heading-anchor" href="#${slug}" aria-hidden="true">#</a>${inner}</h${token.depth}>\n`;
      },

      code(token: Tokens.Code) {
        const rawLang = (token.lang || '').trim().split(/\s+/)[0].toLowerCase();

        // GitHub Mermaid diagram block
        if (rawLang === 'mermaid') {
          const mId = `m-${++mermaidBlockSeq}`;
          mermaidSources.set(mId, token.text);
          return `<div class="md-mermaid-wrap"><div class="md-mermaid" data-mermaid-id="${mId}"><div class="md-mermaid-loading">Rendering diagram...</div></div></div>\n`;
        }

        // GitHub ```math fenced block
        if (rawLang === 'math') {
          const rendered = katex.renderToString(token.text, { displayMode: true, throwOnError: false });
          return `<div class="md-math-block">${rendered}</div>\n`;
        }

        const mappedLang = LANG_ALIASES[rawLang] || rawLang;
        let highlighted: string;
        let displayLang = rawLang || 'text';

        if (mappedLang && hljs.getLanguage(mappedLang)) {
          highlighted = hljs.highlight(token.text, { language: mappedLang, ignoreIllegals: true }).value;
        } else if (rawLang) {
          highlighted = escapeHtml(token.text);
        } else {
          highlighted = escapeHtml(token.text);
        }

        const cId = `c-${++copySeq}`;
        copyPayloads.set(cId, token.text);
        return (
          `<div class="md-code-block">` +
          `<div class="md-code-header">` +
          `<span class="md-code-lang">${escapeHtml(displayLang)}</span>` +
          `<button type="button" class="md-copy-btn" data-copy-id="${cId}" title="Copy code">Copy</button>` +
          `</div>` +
          `<pre><code class="hljs language-${escapeHtml(mappedLang || 'plaintext')}">${highlighted}</code></pre>` +
          `</div>\n`
        );
      },

      blockquote(token: Tokens.Blockquote) {
        const inner = this.parser.parse(token.tokens);
        // Detect GitHub Alerts: > [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION]
        const alertMatch = inner.match(
          /^\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s*<br\s*\/?>|\s*\n|\s+)?([\s\S]*?)<\/p>([\s\S]*)$/i,
        );
        if (alertMatch) {
          const kind = alertMatch[1].toLowerCase();
          const meta = ALERT_META[kind];
          if (meta) {
            const firstBody = alertMatch[2].trim();
            const rest = alertMatch[3] || '';
            const contentHtml = (firstBody ? `<p>${firstBody}</p>` : '') + rest;
            return (
              `<div class="markdown-alert markdown-alert-${kind}">` +
              `<p class="markdown-alert-title">${meta.icon}<span>${meta.title}</span></p>` +
              `${contentHtml}` +
              `</div>\n`
            );
          }
        }
        return `<blockquote>\n${inner}</blockquote>\n`;
      },

      image(token: Tokens.Image) {
        const rawHref = token.href || '';
        const rel = resolveWorkspaceRelativePath(opts.filePath, rawHref);
        const src = rel ? api.getRawFileUrl(rel) : rawHref;
        const alt = escapeHtml(token.text || '');
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<img src="${escapeHtml(src)}" alt="${alt}"${titleAttr} loading="lazy" />`;
      },

      link(token: Tokens.Link) {
        const rawHref = token.href || '';
        const inner = this.parser.parseInline(token.tokens);
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';

        if (rawHref.startsWith('#')) {
          return `<a href="${escapeHtml(rawHref)}"${titleAttr}>${inner}</a>`;
        }
        if (/^(?:https?:|mailto:)/i.test(rawHref)) {
          return `<a href="${escapeHtml(rawHref)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`;
        }
        const rel = resolveWorkspaceRelativePath(opts.filePath, rawHref);
        if (rel) {
          const hashPart = rawHref.includes('#') ? rawHref.slice(rawHref.indexOf('#')) : '';
          return `<a href="${escapeHtml(rawHref)}" data-eddy-link="${escapeHtml(rel)}" data-eddy-hash="${escapeHtml(hashPart)}"${titleAttr}>${inner}</a>`;
        }
        return `<a href="${escapeHtml(rawHref)}"${titleAttr}>${inner}</a>`;
      },

      listitem(token: Tokens.ListItem) {
        const body = this.parser.parse(token.tokens);
        if (token.task) {
          const checked = token.checked ? ' checked' : '';
          // Strip marked's default checkbox if already present so we render a clean consistent GitHub checkbox
          const cleaned = body.replace(/<input[^>]*type=["']checkbox["'][^>]*>\s*/i, '');
          return `<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled${checked} />${cleaned}</li>\n`;
        }
        return `<li>${body}</li>\n`;
      },

      table(token: Tokens.Table) {
        let headerHtml = '';
        for (let i = 0; i < token.header.length; i++) {
          const cell = token.header[i];
          const align = token.align[i];
          const alignAttr = align ? ` style="text-align:${align}"` : '';
          headerHtml += `<th${alignAttr}>${this.parser.parseInline(cell.tokens)}</th>`;
        }
        let bodyHtml = '';
        for (const row of token.rows) {
          let rowHtml = '';
          for (let i = 0; i < row.length; i++) {
            const cell = row[i];
            const align = token.align[i];
            const alignAttr = align ? ` style="text-align:${align}"` : '';
            rowHtml += `<td${alignAttr}>${this.parser.parseInline(cell.tokens)}</td>`;
          }
          bodyHtml += `<tr>${rowHtml}</tr>\n`;
        }
        return `<div class="md-table-wrap"><table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>\n`;
      },
    },
  });

  let html = marked.parse(text) as string;

  // Render footnote section at bottom if present
  if (footnotes.length > 0) {
    const itemsHtml = footnotes
      .map((fn) => {
        const renderedBody = (marked.parseInline(fn.body) as string).trim();
        return `<li id="fn-${fn.num}">${renderedBody} <a href="#fnref-${fn.num}" class="md-fn-backref" title="Jump back">↩</a></li>`;
      })
      .join('\n');
    html += `\n<section class="md-footnotes"><hr /><ol>${itemsHtml}</ol></section>\n`;
  }

  // Restore KaTeX math expressions
  for (const [key, { expr, display }] of mathMap.entries()) {
    const katexHtml = katex.renderToString(expr, { displayMode: display, throwOnError: false });
    const replacement = display ? `<div class="md-math-block">${katexHtml}</div>` : katexHtml;
    html = html.split(`<p>${key}</p>`).join(replacement).split(key).join(replacement);
  }

  // Rewrite relative src on raw HTML <img> tags inside Markdown too (GitHub READMEs often use <img src="./docs/logo.png" width="200">)
  html = html.replace(/<img\b([^>]*?)\bsrc=["']([^"']+)["']([^>]*)>/gi, (full, pre, rawSrc, post) => {
    const rel = resolveWorkspaceRelativePath(opts.filePath, rawSrc);
    if (!rel) return full;
    return `<img${pre}src="${escapeHtml(api.getRawFileUrl(rel))}"${post}>`;
  });

  // Sanitize with DOMPurify (XSS-safe while preserving GitHub HTML, Octicon SVGs, KaTeX, task checkboxes, details/summary)
  const clean = DOMPurify.sanitize(html, {
    ADD_TAGS: [
      'details',
      'summary',
      'kbd',
      'mark',
      'picture',
      'source',
      'figure',
      'figcaption',
      'input',
      'svg',
      'path',
      'math',
      'semantics',
      'mrow',
      'mi',
      'mo',
      'mn',
      'msup',
      'msub',
      'msubsup',
      'mfrac',
      'msqrt',
      'mroot',
      'mtext',
      'mspace',
      'mtable',
      'mtr',
      'mtd',
      'mover',
      'munder',
      'munderover',
      'annotation',
    ],
    ADD_ATTR: [
      'align',
      'width',
      'height',
      'target',
      'rel',
      'open',
      'disabled',
      'checked',
      'type',
      'loading',
      'aria-hidden',
      'viewBox',
      'fill',
      'd',
      'xmlns',
      'encoding',
      'style',
      'data-eddy-link',
      'data-eddy-hash',
      'data-mermaid-id',
      'data-copy-id',
    ],
  });

  return { html: clean, mermaidSources, copyPayloads };
}

let mermaidModulePromise: Promise<typeof import('mermaid')> | null = null;
let mermaidSeq = 0;

export async function renderMermaidBlocks(
  container: HTMLElement,
  mermaidSources: Map<string, string>,
  isDark: boolean,
): Promise<void> {
  if (mermaidSources.size === 0) return;
  const nodes = Array.from(container.querySelectorAll<HTMLElement>('.md-mermaid[data-mermaid-id]'));
  if (nodes.length === 0) return;

  try {
    if (!mermaidModulePromise) {
      mermaidModulePromise = import('mermaid');
    }
    const { default: mermaid } = await mermaidModulePromise;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: isDark ? 'dark' : 'default',
      fontFamily: 'inherit',
    });

    for (const node of nodes) {
      const key = node.getAttribute('data-mermaid-id') || '';
      const src = mermaidSources.get(key) || '';
      if (!src.trim()) continue;
      const id = `eddy-mermaid-${++mermaidSeq}`;
      try {
        const { svg } = await mermaid.render(id, src);
        node.innerHTML = svg;
        node.classList.add('rendered');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        node.innerHTML =
          `<div class="md-mermaid-error">` +
          `<div class="md-mermaid-error-title">Mermaid syntax error</div>` +
          `<pre>${escapeHtml(msg)}</pre>` +
          `</div>`;
      }
    }
  } catch (err) {
    for (const node of nodes) {
      node.textContent = `Failed to load Mermaid: ${(err as Error).message}`;
    }
  }
}
