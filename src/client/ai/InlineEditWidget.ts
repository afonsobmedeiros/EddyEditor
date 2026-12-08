import type { AiInlineEditResponse } from '../../shared/types.js';
import { aiClient } from './aiClient.js';
import { aiStore } from './aiStore.js';

export interface InlineEditTarget {
  path: string;
  languageId: string;
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  selectedText: string;
  prefixContext: string;
  suffixContext: string;
  readOnly: boolean;
}

export interface InlineEditHost {
  getInlineEditTarget: () => InlineEditTarget | null;
  applyRangeEdit: (path: string, from: number, to: number, replacement: string) => boolean;
  notify: (msg: string) => void;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderDiffLines(diff: string): string {
  return diff
    .split('\n')
    .map((line) => {
      let cls = 'ai-diff-line';
      if (line.startsWith('+') && !line.startsWith('+++')) cls += ' add';
      else if (line.startsWith('-') && !line.startsWith('---')) cls += ' del';
      else if (line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++')) cls += ' hunk';
      return `<div class="${cls}">${escapeHtml(line)}</div>`;
    })
    .join('');
}

/**
 * Floating Ctrl+K Inline Edit overlay mounted inside #editor-host.
 * Lets users describe an edit in natural language, preview a colored unified diff,
 * and Accept (Ctrl+Enter) directly into CodeMirror (preserving native Ctrl+Z undo) or Reject (Esc).
 */
export class InlineEditWidget {
  private readonly hostEl: HTMLElement;
  private readonly host: InlineEditHost;
  private readonly cardEl: HTMLElement;

  private target: InlineEditTarget | null = null;
  private pendingResult: AiInlineEditResponse | null = null;
  private loading = false;
  private errorMsg: string | null = null;
  private lastInstruction = '';

  constructor(editorHostEl: HTMLElement, host: InlineEditHost) {
    this.hostEl = editorHostEl;
    this.host = host;

    this.cardEl = document.createElement('div');
    this.cardEl.className = 'ai-inline-widget hidden';
    this.cardEl.id = 'ai-inline-widget';
    this.hostEl.appendChild(this.cardEl);
  }

  public isOpen(): boolean {
    return !this.cardEl.classList.contains('hidden');
  }

  public open() {
    if (!aiStore.get().enabled) return;
    const target = this.host.getInlineEditTarget();
    if (!target) {
      this.host.notify('Open a file in the editor before using Ctrl+K Inline Edit.');
      return;
    }
    if (target.readOnly) {
      this.host.notify('Editor is in Read-Only mode. Disable Read-Only to use Inline Edit.');
      return;
    }

    this.target = target;
    this.pendingResult = null;
    this.loading = false;
    this.errorMsg = null;
    this.cardEl.classList.remove('hidden');
    this.render();
    window.requestAnimationFrame(() => {
      const input = this.cardEl.querySelector<HTMLInputElement>('#ai-inline-input');
      input?.focus();
      input?.select();
    });
  }

  public close() {
    this.target = null;
    this.pendingResult = null;
    this.loading = false;
    this.errorMsg = null;
    this.cardEl.classList.add('hidden');
    this.cardEl.innerHTML = '';
  }

  private async runGenerate(instruction: string) {
    if (!this.target || this.loading) return;
    const trimmed = instruction.trim();
    if (!trimmed) return;

    this.lastInstruction = trimmed;
    this.loading = true;
    this.errorMsg = null;
    this.pendingResult = null;
    this.render();

    try {
      const st = aiStore.get();
      const res = await aiClient.inlineEdit({
        filePath: this.target.path,
        languageId: this.target.languageId,
        instruction: trimmed,
        selectedText: this.target.selectedText,
        prefixContext: this.target.prefixContext,
        suffixContext: this.target.suffixContext,
        startLine: this.target.startLine,
        endLine: this.target.endLine,
        profileId: st.activeProfileId || undefined,
      });
      if (!this.target) return; // closed while waiting
      this.pendingResult = res;
      this.loading = false;
      this.render();
    } catch (err) {
      if (!this.target) return;
      this.loading = false;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.render();
    }
  }

  private acceptEdit() {
    if (!this.target || !this.pendingResult) return;
    const ok = this.host.applyRangeEdit(
      this.target.path,
      this.target.from,
      this.target.to,
      this.pendingResult.replacement,
    );
    if (ok) {
      this.host.notify(`Applied inline edit to ${this.target.path.split('/').pop()} (Ctrl+Z to undo)`);
    } else {
      this.host.notify('Could not apply edit — active editor file changed.');
    }
    this.close();
  }

  private render() {
    if (!this.target) return;
    const st = aiStore.get();
    const activeProfile =
      st.profiles.find((p) => p.id === st.activeProfileId) || st.profiles[0] || null;
    const modelLabel = activeProfile ? activeProfile.name : 'No model';
    const fileName = this.target.path.split('/').pop() || this.target.path;
    const rangeLabel = this.target.selectedText
      ? `${fileName} · L${this.target.startLine}${this.target.endLine > this.target.startLine ? `–${this.target.endLine}` : ''}`
      : `${fileName} · Ln ${this.target.startLine} (insert)`;

    const resultSection = this.loading
      ? `<div class="ai-inline-status">Generating edit with <strong>${escapeHtml(modelLabel)}</strong>…</div>`
      : this.errorMsg
        ? `<div class="ai-inline-error">${escapeHtml(this.errorMsg)}</div>`
        : this.pendingResult
          ? `
            <div class="ai-inline-preview">
              <div class="ai-diff-block">${renderDiffLines(this.pendingResult.diff)}</div>
              <div class="ai-inline-actions">
                <span class="ai-inline-meta">${escapeHtml(this.pendingResult.modelName)} · ${this.pendingResult.latencyMs}ms</span>
                <div style="display:flex;gap:6px">
                  <button type="button" class="ai-approve-btn reject" id="ai-inline-reject">Reject (Esc)</button>
                  <button type="button" class="ai-approve-btn allow_always" id="ai-inline-retry">Retry</button>
                  <button type="button" class="ai-approve-btn allow" id="ai-inline-accept">✓ Accept (Ctrl+Enter)</button>
                </div>
              </div>
            </div>
          `
          : '';

    this.cardEl.innerHTML = `
      <div class="ai-inline-header">
        <div class="ai-inline-title">
          <span class="ai-inline-badge">Ctrl+K</span>
          <span>Inline Edit</span>
          <span class="ai-inline-range">${escapeHtml(rangeLabel)}</span>
        </div>
        <div class="ai-inline-header-right">
          <span class="ai-inline-model" title="${escapeHtml(modelLabel)}">${escapeHtml(modelLabel)}</span>
          <button type="button" class="ai-icon-btn" id="ai-inline-close" title="Close (Esc)">✕</button>
        </div>
      </div>

      <div class="ai-inline-row">
        <input
          type="text"
          class="ai-inline-input"
          id="ai-inline-input"
          value="${escapeHtml(this.lastInstruction)}"
          placeholder="${this.target.selectedText ? 'Describe how to edit the selected code...' : 'Describe code to generate at cursor...'}"
          ${this.loading ? 'disabled' : ''}
        />
        <button type="button" class="ai-send-btn" id="ai-inline-go" ${this.loading ? 'disabled' : ''}>
          ${this.loading ? '…' : 'Generate'}
        </button>
      </div>
      ${resultSection}
    `;

    const input = this.cardEl.querySelector<HTMLInputElement>('#ai-inline-input')!;
    const goBtn = this.cardEl.querySelector<HTMLButtonElement>('#ai-inline-go')!;

    this.cardEl.querySelector('#ai-inline-close')?.addEventListener('click', () => this.close());
    goBtn.addEventListener('click', () => void this.runGenerate(input.value));

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && this.pendingResult) {
        e.preventDefault();
        this.acceptEdit();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.runGenerate(input.value);
      }
    });

    this.cardEl.querySelector('#ai-inline-accept')?.addEventListener('click', () => this.acceptEdit());
    this.cardEl.querySelector('#ai-inline-reject')?.addEventListener('click', () => this.close());
    this.cardEl.querySelector('#ai-inline-retry')?.addEventListener('click', () => {
      void this.runGenerate(input.value || this.lastInstruction);
    });

    if (this.pendingResult) {
      window.requestAnimationFrame(() => {
        input.focus();
      });
    }
  }
}
