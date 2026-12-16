import { iconSvg } from '../icons.js';
import { gitClient } from './gitClient.js';
import {
  parseUnifiedDiff,
  renderGitHubDiffHtml,
  renderGitHubDiffStats,
  type GitDiffViewMode,
  type ParsedUnifiedDiff,
} from './gitDiffRenderer.js';

const DIFF_VIEW_MODE_STORAGE_KEY = 'eddy.git.diffViewMode';

function loadSavedDiffMode(): GitDiffViewMode {
  try {
    const raw = window.localStorage.getItem(DIFF_VIEW_MODE_STORAGE_KEY);
    return raw === 'unified' ? 'unified' : 'split';
  } catch {
    return 'split';
  }
}

function saveDiffMode(mode: GitDiffViewMode) {
  try {
    window.localStorage.setItem(DIFF_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage quota errors
  }
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface GitDiffViewCallbacks {
  onOpenFile: (workspacePath: string) => void;
  onNotify: (msg: string) => void;
  onWorkspaceMutated: () => void;
}

export class GitDiffView {
  private container: HTMLElement;
  private filePath: string;
  private workspacePath?: string;
  private staged: boolean;
  private viewMode: GitDiffViewMode = loadSavedDiffMode();
  private wrapLines = false;
  private lastParsed: ParsedUnifiedDiff | null = null;
  private lastRawEmpty = false;
  private isNewFile = false;
  private currentHunkIdx = -1;
  private callbacks: GitDiffViewCallbacks;

  private contentEl!: HTMLElement;
  private subtitleEl!: HTMLElement;
  private statsSlot!: HTMLElement;
  private stageBtn!: HTMLButtonElement;
  private wrapBtn!: HTMLButtonElement;
  private hunkNavSlot!: HTMLElement;
  private hunkCountEl!: HTMLElement;

  constructor(
    container: HTMLElement,
    opts: { filePath: string; staged?: boolean; workspacePath?: string },
    callbacks: GitDiffViewCallbacks,
  ) {
    this.container = container;
    this.filePath = opts.filePath;
    this.staged = Boolean(opts.staged);
    this.workspacePath = opts.workspacePath;
    this.callbacks = callbacks;

    this.mountShell();
    void this.reload(true);
  }

  public setTarget(opts: { staged?: boolean; workspacePath?: string }) {
    if (typeof opts.staged === 'boolean') this.staged = opts.staged;
    if (opts.workspacePath !== undefined) this.workspacePath = opts.workspacePath;
    this.syncScopeButtons();
    void this.reload(true);
  }

  public async reload(allowAutoScopeFallback = false) {
    try {
      let res = await gitClient.getDiff(this.filePath, this.staged);
      if (!res.diff.trim() && allowAutoScopeFallback) {
        const otherRes = await gitClient.getDiff(this.filePath, !this.staged);
        if (otherRes.diff.trim()) {
          this.staged = !this.staged;
          this.syncScopeButtons();
          res = otherRes;
        }
      }
      this.isNewFile = Boolean(res.untracked);
      this.subtitleEl.textContent = res.untracked
        ? 'New File (Untracked)'
        : this.staged
          ? 'Staged Changes (Index vs HEAD)'
          : 'Working Tree Changes (Disk vs Index)';
      this.stageBtn.textContent = this.staged ? 'Unstage' : 'Stage';

      if (!res.diff.trim()) {
        this.lastRawEmpty = true;
        this.lastParsed = null;
        this.renderCurrentDiff();
        return;
      }

      this.lastRawEmpty = false;
      this.lastParsed = parseUnifiedDiff(res.diff);
      this.currentHunkIdx = -1;
      this.renderCurrentDiff();
    } catch (err) {
      this.statsSlot.innerHTML = '';
      this.hunkNavSlot.classList.add('hidden');
      this.contentEl.innerHTML = `<div class="gh-diff-empty">Failed to load diff: ${esc((err as Error).message)}</div>`;
    }
  }

  private mountShell() {
    const baseName = this.filePath.split('/').pop() || this.filePath;
    const dirName = this.filePath.includes('/') ? this.filePath.slice(0, this.filePath.lastIndexOf('/')) : '';

    this.container.innerHTML = `
      <div class="git-diff-view">
        <div class="gh-diff-view-header">
          <div class="git-modal-title-wrap">
            <span class="git-modal-icon">${iconSvg('fileDiff', 16)}</span>
            <div style="min-width:0">
              <div class="gh-diff-title-row">
                <h2 class="gh-diff-filename" title="${esc(this.filePath)}">${esc(baseName)}</h2>
                ${dirName ? `<span class="gh-diff-dirname" title="${esc(dirName)}">${esc(dirName)}</span>` : ''}
                <span id="git-diff-stats-slot"></span>
              </div>
              <div class="git-modal-subtitle" id="git-diff-subtitle">Loading diff...</div>
            </div>
          </div>

          <div class="gh-diff-controls">
            <div class="gh-hunk-nav hidden" id="git-diff-hunk-nav">
              <button type="button" class="btn-secondary gh-hunk-btn" id="git-diff-prev-hunk" title="Previous Change Hunk">↑</button>
              <span class="gh-hunk-counter" id="git-diff-hunk-count">0/0</span>
              <button type="button" class="btn-secondary gh-hunk-btn" id="git-diff-next-hunk" title="Next Change Hunk">↓</button>
            </div>
            <div class="git-seg-toggle" id="git-diff-view-mode" title="Switch between Side-by-Side (Split) and Unified diff layout">
              <button type="button" data-diff-mode="split" class="${this.viewMode === 'split' ? 'active' : ''}">Split</button>
              <button type="button" data-diff-mode="unified" class="${this.viewMode === 'unified' ? 'active' : ''}">Unified</button>
            </div>
            <div class="git-seg-toggle" id="git-diff-scope">
              <button type="button" data-diff-staged="0" class="${!this.staged ? 'active' : ''}">Working Tree</button>
              <button type="button" data-diff-staged="1" class="${this.staged ? 'active' : ''}">Staged</button>
            </div>
            <button type="button" class="btn-secondary gh-wrap-btn" id="git-diff-wrap-btn" title="Toggle soft line wrapping">Wrap</button>
            <button type="button" class="btn-secondary" id="git-diff-stage-btn">${this.staged ? 'Unstage' : 'Stage'}</button>
            <button type="button" class="btn-secondary" id="git-diff-refresh-btn" title="Refresh diff">${iconSvg('refresh', 12)}</button>
            ${this.workspacePath ? '<button type="button" class="btn-secondary" id="git-diff-open-btn">Open File</button>' : ''}
          </div>
        </div>
        <div class="git-diff-view-body" id="git-diff-content">
          <div class="gh-diff-empty">Loading diff...</div>
        </div>
      </div>
    `;

    this.contentEl = this.container.querySelector<HTMLElement>('#git-diff-content')!;
    this.subtitleEl = this.container.querySelector<HTMLElement>('#git-diff-subtitle')!;
    this.statsSlot = this.container.querySelector<HTMLElement>('#git-diff-stats-slot')!;
    this.stageBtn = this.container.querySelector<HTMLButtonElement>('#git-diff-stage-btn')!;
    this.wrapBtn = this.container.querySelector<HTMLButtonElement>('#git-diff-wrap-btn')!;
    this.hunkNavSlot = this.container.querySelector<HTMLElement>('#git-diff-hunk-nav')!;
    this.hunkCountEl = this.container.querySelector<HTMLElement>('#git-diff-hunk-count')!;

    this.container.querySelectorAll<HTMLButtonElement>('[data-diff-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.viewMode = btn.dataset.diffMode === 'unified' ? 'unified' : 'split';
        saveDiffMode(this.viewMode);
        this.container.querySelectorAll<HTMLButtonElement>('[data-diff-mode]').forEach((b) =>
          b.classList.toggle('active', b.dataset.diffMode === this.viewMode),
        );
        this.renderCurrentDiff();
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-diff-staged]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.staged = btn.dataset.diffStaged === '1';
        this.syncScopeButtons();
        void this.reload();
      });
    });

    this.wrapBtn.addEventListener('click', () => {
      this.wrapLines = !this.wrapLines;
      this.wrapBtn.classList.toggle('active', this.wrapLines);
      this.renderCurrentDiff();
    });

    this.container.querySelector('#git-diff-prev-hunk')?.addEventListener('click', () => this.jumpHunk(-1));
    this.container.querySelector('#git-diff-next-hunk')?.addEventListener('click', () => this.jumpHunk(1));
    this.container.querySelector('#git-diff-refresh-btn')?.addEventListener('click', () => void this.reload());

    this.stageBtn.addEventListener('click', async () => {
      try {
        const res = await gitClient.runOperation('add', {
          mode: this.staged ? 'unstage' : 'files',
          paths: [this.filePath],
        });
        this.callbacks.onNotify(res.summary);
        this.staged = !this.staged;
        this.syncScopeButtons();
        this.callbacks.onWorkspaceMutated();
        await this.reload();
      } catch (err) {
        this.callbacks.onNotify(`Git error: ${(err as Error).message}`);
      }
    });

    this.container.querySelector('#git-diff-open-btn')?.addEventListener('click', () => {
      if (this.workspacePath) this.callbacks.onOpenFile(this.workspacePath);
    });
  }

  private syncScopeButtons() {
    this.container.querySelectorAll<HTMLButtonElement>('[data-diff-staged]').forEach((b) =>
      b.classList.toggle('active', b.dataset.diffStaged === (this.staged ? '1' : '0')),
    );
  }

  private jumpHunk(delta: number) {
    const hunks = this.contentEl.querySelectorAll<HTMLElement>('[data-gh-hunk-idx]');
    if (hunks.length === 0) return;
    if (this.currentHunkIdx < 0) {
      this.currentHunkIdx = delta > 0 ? 0 : hunks.length - 1;
    } else {
      this.currentHunkIdx = (this.currentHunkIdx + delta + hunks.length) % hunks.length;
    }
    const target = hunks[this.currentHunkIdx];
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    hunks.forEach((h, i) => h.classList.toggle('active-hunk', i === this.currentHunkIdx));
    this.hunkCountEl.textContent = `${this.currentHunkIdx + 1}/${hunks.length}`;
  }

  private renderCurrentDiff() {
    if (this.lastRawEmpty || !this.lastParsed) {
      this.statsSlot.innerHTML = '';
      this.hunkNavSlot.classList.add('hidden');
      this.contentEl.innerHTML = `<div class="gh-diff-empty">No ${this.staged ? 'staged' : 'unstaged'} differences for this file.</div>`;
      return;
    }
    this.statsSlot.innerHTML = renderGitHubDiffStats(this.lastParsed.additions, this.lastParsed.deletions);
    this.contentEl.innerHTML = renderGitHubDiffHtml(this.lastParsed, this.viewMode, this.wrapLines, {
      isNewFile: this.isNewFile,
    });
    const hunkCount = this.lastParsed.hunks.length;
    if (hunkCount > 0) {
      this.hunkNavSlot.classList.remove('hidden');
      this.hunkCountEl.textContent = `${this.currentHunkIdx >= 0 ? this.currentHunkIdx + 1 : 0}/${hunkCount}`;
    } else {
      this.hunkNavSlot.classList.add('hidden');
    }
  }
}
