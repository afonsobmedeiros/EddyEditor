export interface MarkdownPreviewCallbacks {
  onOpenFile: (relPath: string) => void;
  onNotify: (message: string) => void;
}

type RendererModule = typeof import('../editor/markdownRenderer.js');

export class MarkdownPreview {
  private container: HTMLElement;
  private scroller: HTMLElement;
  private bodyEl: HTMLElement;
  private callbacks: MarkdownPreviewCallbacks;

  private rendererPromise: Promise<RendererModule> | null = null;
  private renderTimer: number | null = null;
  private renderSeq = 0;
  private lastKey = '';
  private currentFilePath = '';
  private currentContent = '';
  private currentIsDark = true;
  private copyPayloads = new Map<string, string>();

  constructor(container: HTMLElement, callbacks: MarkdownPreviewCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.container.innerHTML = '';
    this.scroller = document.createElement('div');
    this.scroller.className = 'md-preview-scroller';

    this.bodyEl = document.createElement('article');
    this.bodyEl.className = 'markdown-body';
    this.scroller.appendChild(this.bodyEl);
    this.container.appendChild(this.scroller);

    // Delegated click handler for Copy Code buttons, #anchors, and relative workspace links
    this.bodyEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const copyBtn = target.closest<HTMLButtonElement>('.md-copy-btn');
      if (copyBtn) {
        const copyId = copyBtn.getAttribute('data-copy-id') || '';
        const text = this.copyPayloads.get(copyId) || '';
        void navigator.clipboard.writeText(text).then(
          () => {
            const orig = copyBtn.textContent;
            copyBtn.textContent = 'Copied!';
            copyBtn.classList.add('copied');
            window.setTimeout(() => {
              copyBtn.textContent = orig || 'Copy';
              copyBtn.classList.remove('copied');
            }, 1400);
          },
          () => this.callbacks.onNotify('Clipboard copy failed'),
        );
        return;
      }

      const link = target.closest<HTMLAnchorElement>('a');
      if (!link) return;

      const eddyLink = link.getAttribute('data-eddy-link');
      if (eddyLink) {
        e.preventDefault();
        this.callbacks.onOpenFile(eddyLink);
        return;
      }

      const href = link.getAttribute('href') || '';
      if (href.startsWith('#')) {
        e.preventDefault();
        const id = decodeURIComponent(href.slice(1));
        const anchorTarget = this.bodyEl.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
        if (anchorTarget) {
          anchorTarget.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  }

  private loadRenderer(): Promise<RendererModule> {
    if (!this.rendererPromise) {
      this.rendererPromise = import('../editor/markdownRenderer.js');
    }
    return this.rendererPromise;
  }

  public render(filePath: string, content: string, isDark: boolean, immediate = false) {
    const key = `${filePath}\0${isDark ? '1' : '0'}\0${content}`;
    if (key === this.lastKey) return;

    const fileChanged = filePath !== this.currentFilePath;
    this.currentFilePath = filePath;
    this.currentContent = content;
    this.currentIsDark = isDark;

    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }

    const execute = async () => {
      const seq = ++this.renderSeq;
      if (!this.rendererPromise) {
        this.bodyEl.innerHTML = '<div class="md-loading">Loading GitHub Markdown renderer...</div>';
      }
      try {
        const mod = await this.loadRenderer();
        if (seq !== this.renderSeq) return;

        const prevScrollTop = fileChanged ? 0 : this.scroller.scrollTop;
        const { html, mermaidSources, copyPayloads } = mod.renderGitHubMarkdown(this.currentContent, {
          filePath: this.currentFilePath,
          isDark: this.currentIsDark,
        });

        this.copyPayloads = copyPayloads;
        this.lastKey = `${this.currentFilePath}\0${this.currentIsDark ? '1' : '0'}\0${this.currentContent}`;
        this.bodyEl.innerHTML = html;
        this.scroller.scrollTop = prevScrollTop;

        // Render Mermaid diagrams asynchronously if present
        await mod.renderMermaidBlocks(this.bodyEl, mermaidSources, this.currentIsDark);
      } catch (err) {
        if (seq !== this.renderSeq) return;
        this.bodyEl.innerHTML = `<div class="md-loading">Preview error: ${(err as Error).message}</div>`;
      }
    };

    if (immediate || fileChanged) {
      void execute();
    } else {
      const debounceMs = this.currentContent.length > 60_000 ? 450 : 120;
      this.renderTimer = window.setTimeout(() => {
        this.renderTimer = null;
        void execute();
      }, debounceMs);
    }
  }

  /** Proportional scroll sync from CodeMirror editor in Split Preview mode */
  public syncScrollRatio(ratio: number) {
    const clamped = Math.max(0, Math.min(1, ratio));
    const maxScroll = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    this.scroller.scrollTop = Math.round(maxScroll * clamped);
  }

  public clear() {
    this.lastKey = '';
    this.currentFilePath = '';
    this.currentContent = '';
    this.bodyEl.innerHTML = '';
  }
}
