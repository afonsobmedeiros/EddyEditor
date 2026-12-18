import { api } from '../api.js';

export interface ParsedHttpRequest {
  index: number;
  name: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface ParsedHttpFile {
  variables: Record<string, string>;
  requests: ParsedHttpRequest[];
}

export function isHttpFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.http') || lower.endsWith('.rest');
}

export function parseHttpFile(content: string): ParsedHttpFile {
  const variables: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const line of lines) {
    const m = /^@([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line.trim());
    if (m) {
      variables[m[1]] = m[2].trim();
    }
  }

  const interpolate = (text: string): string =>
    text.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_, key: string) =>
      Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : `{{${key}}}`,
    );

  const rawBlocks = content.split(/^###.*$/m);
  const blockTitles: string[] = [''];
  for (const line of lines) {
    if (line.startsWith('###')) {
      blockTitles.push(line.slice(3).trim());
    }
  }

  const requests: ParsedHttpRequest[] = [];
  rawBlocks.forEach((block, idx) => {
    const blockLines = block.split(/\r?\n/);
    let reqLineIdx = -1;
    let method = '';
    let url = '';
    for (let i = 0; i < blockLines.length; i++) {
      const t = blockLines[i].trim();
      if (!t || t.startsWith('#') || t.startsWith('//') || t.startsWith('@')) continue;
      const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/i.exec(t);
      if (m) {
        reqLineIdx = i;
        method = m[1].toUpperCase();
        url = interpolate(m[2]);
        break;
      }
      break;
    }
    if (reqLineIdx < 0) return;

    const headers: Record<string, string> = {};
    let bodyStart = -1;
    for (let i = reqLineIdx + 1; i < blockLines.length; i++) {
      const line = blockLines[i];
      if (line.trim() === '') {
        bodyStart = i + 1;
        break;
      }
      if (line.trim().startsWith('#') || line.trim().startsWith('//')) continue;
      const colon = line.indexOf(':');
      if (colon > 0) {
        const k = line.slice(0, colon).trim();
        const v = interpolate(line.slice(colon + 1).trim());
        headers[k] = v;
      }
    }

    const body =
      bodyStart >= 0
        ? interpolate(blockLines.slice(bodyStart).join('\n').trim()) || undefined
        : undefined;

    requests.push({
      index: requests.length,
      name: blockTitles[idx] || `${method} ${url}`,
      method,
      url,
      headers,
      body,
    });
  });

  return { variables, requests };
}

export class HttpRunnerBar {
  private container: HTMLElement;
  private onAppendSnippet: (snippet: string) => void;
  private onNotify: (msg: string) => void;
  private currentContent = '';
  private parsed: ParsedHttpFile = { variables: {}, requests: [] };
  private lastResponse: {
    status: number;
    statusText: string;
    elapsedMs: number;
    sizeBytes: number;
    headers: Record<string, string>;
    body: string;
  } | null = null;
  private selectedIndex = 0;
  private running = false;

  constructor(
    container: HTMLElement,
    callbacks: { onAppendSnippet: (snippet: string) => void; onNotify: (msg: string) => void },
  ) {
    this.container = container;
    this.onAppendSnippet = callbacks.onAppendSnippet;
    this.onNotify = callbacks.onNotify;
  }

  public update(visible: boolean, content: string) {
    this.container.classList.toggle('hidden', !visible);
    if (!visible) return;
    if (content !== this.currentContent) {
      this.currentContent = content;
      this.parsed = parseHttpFile(content);
      if (this.selectedIndex >= this.parsed.requests.length) {
        this.selectedIndex = 0;
      }
    }
    this.render();
  }

  private async runSelected() {
    const req = this.parsed.requests[this.selectedIndex];
    if (!req) {
      this.onNotify('No valid HTTP request found in this file.');
      return;
    }
    this.running = true;
    this.render();
    try {
      this.lastResponse = await api.executeHttpRequest({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: req.body,
      });
    } catch (err) {
      this.onNotify(`HTTP request failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
      this.render();
    }
  }

  private render() {
    const reqs = this.parsed.requests;
    const varCount = Object.keys(this.parsed.variables).length;
    let formattedBody = this.lastResponse?.body ?? '';
    if (formattedBody) {
      try {
        formattedBody = JSON.stringify(JSON.parse(formattedBody), null, 2);
      } catch {
        // keep plain text
      }
    }

    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    this.container.innerHTML = `
      <div class="http-bar-row">
        <span class="http-bar-badge">HTTP</span>
        <select class="shell-select http-req-select" id="http-req-select">
          ${
            reqs.length === 0
              ? '<option value="">No requests found (use ### + GET https://example.com)</option>'
              : reqs
                  .map(
                    (r, i) =>
                      `<option value="${i}" ${i === this.selectedIndex ? 'selected' : ''}>${esc(r.method)} — ${esc(r.name)}</option>`,
                  )
                  .join('')
          }
        </select>
        <button type="button" class="icon-btn http-send-btn" id="http-send-btn" ${this.running || reqs.length === 0 ? 'disabled' : ''}>
          ${this.running ? 'Sending...' : '▶ Send Request'}
        </button>
        <button type="button" class="icon-btn" id="http-new-btn" title="Insert new HTTP request template">+ Request</button>
        ${varCount > 0 ? `<span class="http-vars-badge" title="Variables defined in file">${varCount} var${varCount > 1 ? 's' : ''}</span>` : ''}
        ${
          this.lastResponse
            ? `<button type="button" class="icon-btn" id="http-clear-resp" title="Clear response">Clear</button>`
            : ''
        }
      </div>
      ${
        this.lastResponse
          ? `
        <div class="http-response-panel">
          <div class="http-response-meta">
            <span class="http-status-pill ${this.lastResponse.status >= 200 && this.lastResponse.status < 300 ? 'ok' : 'err'}">
              ${this.lastResponse.status} ${esc(this.lastResponse.statusText)}
            </span>
            <span>${this.lastResponse.elapsedMs} ms</span>
            <span>${this.lastResponse.sizeBytes} B</span>
          </div>
          <pre class="http-response-body">${esc(formattedBody)}</pre>
        </div>
      `
          : ''
      }
    `;

    const sel = this.container.querySelector('#http-req-select') as HTMLSelectElement | null;
    sel?.addEventListener('change', () => {
      this.selectedIndex = Number(sel.value) || 0;
    });
    this.container.querySelector('#http-send-btn')?.addEventListener('click', () => void this.runSelected());
    this.container.querySelector('#http-new-btn')?.addEventListener('click', () => {
      this.onAppendSnippet(
        `\n### New Request\nGET https://example.com/api/items\nAccept: application/json\n`,
      );
    });
    this.container.querySelector('#http-clear-resp')?.addEventListener('click', () => {
      this.lastResponse = null;
      this.render();
    });
  }
}
