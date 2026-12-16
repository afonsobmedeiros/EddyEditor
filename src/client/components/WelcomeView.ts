import type { RecentWorkspaceEntry, WorkspaceBootstrap } from '../../shared/types.js';
import { api } from '../api.js';
import { iconSvg } from '../icons.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Yesterday';
  if (diffDay < 30) return `${diffDay}d ago`;
  const d = new Date(ts);
  return d.toLocaleDateString();
}

function deriveRepoFolderFromUrl(url: string): string {
  const cleaned = url.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const last = cleaned.split(/[\\/:]/).pop() || '';
  return last.replace(/\.git$/i, '').replace(/[<>:"|?*]/g, '').trim();
}

export interface CloneModalOptions {
  defaultParentDir: string;
  onClonedAndOpened: (targetPath: string) => void;
  onNotify: (msg: string) => void;
}

/**
 * Reusable modal to clone a Git repository and open it immediately in Eddy.
 * Works both from the Welcome Screen and from inside an open workspace.
 */
export function openCloneRepoModal(opts: CloneModalOptions) {
  const backdrop = document.getElementById('modal-backdrop');
  if (!backdrop) return;

  let manualFolderTouched = false;
  let busy = false;

  const sep = opts.defaultParentDir.includes('\\') ? '\\' : '/';

  backdrop.innerHTML = `
    <div class="modal-card welcome-clone-modal">
      <div class="modal-header">
        <span style="display:inline-flex;align-items:center;gap:8px">
          ${iconSvg('gitBranch', 15)}
          <span>Clone Git Repository</span>
        </span>
        <button type="button" class="icon-btn" id="wc-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <div class="form-grid">
          <div class="form-field full">
            <label for="wc-url">Repository URL (HTTPS or SSH)</label>
            <input type="text" id="wc-url" placeholder="https://github.com/owner/repository.git" autocomplete="off" spellcheck="false" />
          </div>
          <div class="form-field full">
            <label for="wc-parent">Destination Parent Folder</label>
            <div class="wc-input-row">
              <input type="text" id="wc-parent" value="${esc(opts.defaultParentDir)}" spellcheck="false" />
              <button type="button" class="btn" id="wc-browse">Browse...</button>
            </div>
          </div>
          <div class="form-field">
            <label for="wc-folder">Folder Name</label>
            <input type="text" id="wc-folder" placeholder="auto from URL" spellcheck="false" />
          </div>
          <div class="form-field">
            <label for="wc-branch">Branch (optional)</label>
            <input type="text" id="wc-branch" placeholder="default branch" spellcheck="false" />
          </div>
          <label class="checkbox-row full">
            <input type="checkbox" id="wc-shallow" />
            <span>Shallow clone (<code>--depth 1</code>, faster for large repositories)</span>
          </label>
        </div>

        <div class="wc-target-preview" id="wc-preview">
          <span class="wc-preview-label">Target:</span>
          <code id="wc-preview-path">${esc(opts.defaultParentDir)}</code>
        </div>

        <div class="wc-error hidden" id="wc-error"></div>
      </div>
      <div class="modal-footer">
        <span class="wc-status" id="wc-status"></span>
        <div style="display:flex;gap:8px">
          <button type="button" class="btn" id="wc-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" id="wc-submit">
            ${iconSvg('download', 13)}<span>Clone &amp; Open</span>
          </button>
        </div>
      </div>
    </div>
  `;
  backdrop.classList.remove('hidden');

  const urlInput = backdrop.querySelector<HTMLInputElement>('#wc-url')!;
  const parentInput = backdrop.querySelector<HTMLInputElement>('#wc-parent')!;
  const folderInput = backdrop.querySelector<HTMLInputElement>('#wc-folder')!;
  const branchInput = backdrop.querySelector<HTMLInputElement>('#wc-branch')!;
  const shallowInput = backdrop.querySelector<HTMLInputElement>('#wc-shallow')!;
  const previewEl = backdrop.querySelector<HTMLElement>('#wc-preview-path')!;
  const errEl = backdrop.querySelector<HTMLElement>('#wc-error')!;
  const statusEl = backdrop.querySelector<HTMLElement>('#wc-status')!;
  const submitBtn = backdrop.querySelector<HTMLButtonElement>('#wc-submit')!;
  const cancelBtn = backdrop.querySelector<HTMLButtonElement>('#wc-cancel')!;
  const closeBtn = backdrop.querySelector<HTMLButtonElement>('#wc-close')!;
  const browseBtn = backdrop.querySelector<HTMLButtonElement>('#wc-browse')!;

  const updatePreview = () => {
    const parent = parentInput.value.trim().replace(/[\\/]+$/, '');
    const folder = folderInput.value.trim() || deriveRepoFolderFromUrl(urlInput.value);
    previewEl.textContent = folder ? `${parent}${sep}${folder}` : parent || '(select destination)';
  };

  urlInput.addEventListener('input', () => {
    if (!manualFolderTouched) {
      folderInput.value = deriveRepoFolderFromUrl(urlInput.value);
    }
    updatePreview();
  });
  folderInput.addEventListener('input', () => {
    manualFolderTouched = folderInput.value.trim().length > 0;
    updatePreview();
  });
  parentInput.addEventListener('input', updatePreview);

  const close = () => {
    if (busy) return;
    backdrop.classList.add('hidden');
    backdrop.innerHTML = '';
  };

  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);

  browseBtn.addEventListener('click', async () => {
    browseBtn.disabled = true;
    try {
      const res = await api.browseFolder('Select Destination Folder for Clone', parentInput.value.trim() || undefined);
      if (res.path) {
        parentInput.value = res.path;
        updatePreview();
      }
    } catch (err) {
      opts.onNotify((err as Error).message);
    } finally {
      browseBtn.disabled = false;
    }
  });

  const doClone = async () => {
    if (busy) return;
    const url = urlInput.value.trim();
    const parentDir = parentInput.value.trim();
    const folderName = folderInput.value.trim();
    const branch = branchInput.value.trim();

    errEl.classList.add('hidden');
    errEl.textContent = '';

    if (!url) {
      errEl.textContent = 'Please enter a Git repository URL.';
      errEl.classList.remove('hidden');
      urlInput.focus();
      return;
    }
    if (!parentDir) {
      errEl.textContent = 'Please choose a destination folder.';
      errEl.classList.remove('hidden');
      parentInput.focus();
      return;
    }

    busy = true;
    submitBtn.disabled = true;
    cancelBtn.disabled = true;
    browseBtn.disabled = true;
    submitBtn.textContent = 'Cloning...';
    statusEl.textContent = 'Running git clone...';

    try {
      const res = await api.cloneRepository({
        url,
        parentDir,
        folderName: folderName || undefined,
        branch: branch || undefined,
        shallow: shallowInput.checked,
        openAfter: true,
      });
      busy = false;
      close();
      opts.onClonedAndOpened(res.path);
    } catch (err) {
      busy = false;
      submitBtn.disabled = false;
      cancelBtn.disabled = false;
      browseBtn.disabled = false;
      submitBtn.innerHTML = `${iconSvg('download', 13)}<span>Clone &amp; Open</span>`;
      statusEl.textContent = '';
      errEl.textContent = (err as Error).message;
      errEl.classList.remove('hidden');
    }
  };

  submitBtn.addEventListener('click', () => void doClone());
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void doClone();
    }
  });

  updatePreview();
  window.setTimeout(() => urlInput.focus(), 20);
}

export interface WelcomeViewCallbacks {
  onOpenWorkspace: (folderPath: string, projectFile?: string | null) => Promise<void>;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
}

export class WelcomeView {
  private container: HTMLElement;
  private cb: WelcomeViewCallbacks;
  private recent: RecentWorkspaceEntry[] = [];
  private defaultCloneDir = '';
  private version = '';
  private platform = '';
  private searchQuery = '';
  private showPathInput = false;
  private openingPath: string | null = null;

  constructor(container: HTMLElement, boot: WorkspaceBootstrap, callbacks: WelcomeViewCallbacks) {
    this.container = container;
    this.cb = callbacks;
    this.recent = boot.recentWorkspaces || [];
    this.defaultCloneDir = boot.defaultCloneDir || '';
    this.version = boot.version || '';
    this.platform = boot.platform || '';
    this.render();
  }

  private getFilteredRecent(): RecentWorkspaceEntry[] {
    const q = this.searchQuery.trim().toLowerCase();
    if (!q) return this.recent;
    return this.recent.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.path.toLowerCase().includes(q) ||
        (r.gitBranch || '').toLowerCase().includes(q) ||
        (r.language || '').toLowerCase().includes(q) ||
        (r.kind === 'solution' && 'solution'.includes(q)),
    );
  }

  private renderRecentListHtml(): string {
    const items = this.getFilteredRecent();
    if (this.recent.length === 0) {
      return `
        <div class="welcome-empty-recent">
          <div class="welcome-empty-icon">${iconSvg('folderOpen', 26)}</div>
          <div class="welcome-empty-title">No recent folders yet</div>
          <div class="welcome-empty-sub">Open a local project folder or clone a Git repository to get started. Your recent projects will appear here.</div>
        </div>
      `;
    }
    if (items.length === 0) {
      return `<div class="welcome-empty-recent"><div class="welcome-empty-sub">No recent folders match "${esc(this.searchQuery)}".</div></div>`;
    }
    return items
      .map((item) => {
        const isMissing = item.exists === false;
        const isOpening = this.openingPath === item.path;
        const isSolution = item.kind === 'solution' || /\.(sln|slnx)$/i.test(item.path);
        const iconName = isSolution ? 'solution' : 'folder';
        const kindLabel = isSolution ? 'Solution' : 'Folder';
        return `
          <div class="welcome-recent-row${isMissing ? ' missing' : ''}${isOpening ? ' opening' : ''}${isSolution ? ' is-solution' : ''}" data-open-recent="${esc(item.path)}" title="${esc(item.path)}">
            <div class="welcome-recent-icon${item.pinned ? ' pinned' : ''}${isSolution ? ' solution' : ' folder'}" title="${kindLabel}">
              ${iconSvg(iconName, 15)}
            </div>
            <div class="welcome-recent-meta">
              <div class="welcome-recent-top">
                <span class="welcome-recent-name">${esc(item.name)}</span>
                <span class="welcome-pill kind ${isSolution ? 'solution' : 'folder'}">${kindLabel}</span>
                ${item.language ? `<span class="welcome-pill lang lang-${esc(item.languageId || 'generic')}" title="Language / Stack">${esc(item.language)}</span>` : ''}
                ${item.pinned ? `<span class="welcome-pill pin" title="Pinned">${iconSvg('pin', 10)}</span>` : ''}
                ${item.gitBranch ? `<span class="welcome-pill branch">${iconSvg('gitBranch', 10)}<span>${esc(item.gitBranch)}</span></span>` : ''}
                ${isMissing ? `<span class="welcome-pill missing">Not found</span>` : ''}
                ${isOpening ? `<span class="welcome-pill opening">Opening...</span>` : ''}
              </div>
              <div class="welcome-recent-path">${esc(item.path)}</div>
            </div>
            <div class="welcome-recent-right">
              <span class="welcome-recent-time">${esc(formatRelativeTime(item.lastOpenedAt))}</span>
              <div class="welcome-recent-actions">
                <button type="button" class="welcome-mini-btn${item.pinned ? ' active' : ''}" data-recent-pin="${esc(item.path)}" title="${item.pinned ? 'Unpin' : 'Pin to top'}">${iconSvg('pin', 12)}</button>
                ${
                  !isMissing
                    ? `<button type="button" class="welcome-mini-btn" data-recent-reveal="${esc(item.path)}" title="Open in File Manager">${iconSvg('folderExternal', 12)}</button>`
                    : ''
                }
                <button type="button" class="welcome-mini-btn danger" data-recent-remove="${esc(item.path)}" title="Remove from Recent">${iconSvg('close', 12)}</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  private render() {
    const canCreateShortcut = this.platform === 'win32' || this.platform === 'linux';
    this.container.innerHTML = `
      <div class="welcome-screen">
        <header class="welcome-topbar">
          <div class="welcome-brand">
            <span class="brand-logo" aria-hidden="true">
              <svg viewBox="0 0 64 64" width="24" height="24" xmlns="http://www.w3.org/2000/svg">
                <rect width="64" height="64" rx="14" fill="#6cb6ff"/>
                <path fill="#141820" d="M35.5 34.5H18.4c.5 4.4 3.5 7 8 7 3 0 5.3-1.1 7.2-3.2l3.8 3.6C34.6 45 31 46.8 26.2 46.8 17.7 46.8 12 41 12 32.1c0-8.8 5.6-14.9 13.7-14.9 8.2 0 13.4 5.9 13.4 14.3 0 1-.1 2-.6 3Zm-17-4.8h14.4c-.5-4.3-3.1-7.2-7.1-7.2-4 0-6.7 2.8-7.3 7.2Z"/>
                <circle cx="46.5" cy="42.5" r="4.5" fill="#141820"/>
              </svg>
            </span>
            <span class="welcome-brand-text">eddy<span class="welcome-brand-dot">.</span></span>
            ${this.version ? `<span class="welcome-version">v${esc(this.version)}</span>` : ''}
          </div>
          <div class="welcome-topbar-actions">
            ${
              canCreateShortcut
                ? `<button type="button" class="welcome-ghost-btn" id="welcome-btn-shortcut" title="Create a Desktop shortcut that opens Eddy on this Welcome Screen (no default folder)">${iconSvg('externalLink', 13)}<span>Desktop Shortcut</span></button>`
                : ''
            }
            <button type="button" class="welcome-ghost-btn" id="welcome-btn-settings" title="Global Settings (Ctrl+,)">${iconSvg('settings', 13)}<span>Settings</span></button>
          </div>
        </header>

        <main class="welcome-main">
          <div class="welcome-hero">
            <h1>Welcome to Eddy</h1>
            <p>Choose a recent project, open a local folder, or clone a Git repository.</p>
          </div>

          <div class="welcome-grid">
            <section class="welcome-col-actions">
              <div class="welcome-section-label">Start</div>

              <button type="button" class="welcome-action-card primary" id="welcome-btn-open-folder">
                <span class="welcome-action-icon">${iconSvg('folderOpen', 20)}</span>
                <span class="welcome-action-body">
                  <strong>Open Local Folder</strong>
                  <span>Browse and open any project directory on your computer</span>
                </span>
                <span class="welcome-action-arrow">${iconSvg('chevronRight', 16)}</span>
              </button>

              <button type="button" class="welcome-action-card" id="welcome-btn-clone">
                <span class="welcome-action-icon">${iconSvg('gitBranch', 20)}</span>
                <span class="welcome-action-body">
                  <strong>Clone Git Repository</strong>
                  <span>Clone a remote repository via HTTPS or SSH and open it</span>
                </span>
                <span class="welcome-action-arrow">${iconSvg('chevronRight', 16)}</span>
              </button>

              <div class="welcome-path-box">
                <button type="button" class="welcome-path-toggle" id="welcome-btn-toggle-path">
                  ${iconSvg(this.showPathInput ? 'chevronDown' : 'chevronRight', 12)}
                  <span>Open folder by path</span>
                </button>
                <div class="welcome-path-form${this.showPathInput ? '' : ' hidden'}" id="welcome-path-form">
                  <input type="text" id="welcome-manual-path" placeholder="e.g. C:\\Projects\\my-app" spellcheck="false" />
                  <button type="button" class="btn btn-primary" id="welcome-btn-open-manual">Open</button>
                </div>
              </div>

              <div class="welcome-tip-card">
                <div class="welcome-tip-title">${iconSvg('terminal', 13)}<span>CLI Tip</span></div>
                <div class="welcome-tip-body">
                  Run <code>eddy</code> anywhere to open this Welcome Screen, or <code>eddy .</code> to open the current folder directly.
                </div>
              </div>
            </section>

            <section class="welcome-col-recent">
              <div class="welcome-recent-header">
                <div class="welcome-section-label" style="margin:0">
                  Recent Folders
                  <span class="welcome-count-pill">${this.recent.length}</span>
                </div>
                ${
                  this.recent.length > 0
                    ? `<div class="welcome-search-wrap">
                        ${iconSvg('search', 12)}
                        <input type="text" id="welcome-recent-filter" value="${esc(this.searchQuery)}" placeholder="Filter recent..." />
                      </div>`
                    : ''
                }
              </div>

              <div class="welcome-recent-list" id="welcome-recent-list">
                ${this.renderRecentListHtml()}
              </div>
            </section>
          </div>
        </main>
      </div>
    `;

    this.bindEvents();
  }

  private updateRecentDomOnly() {
    const listEl = this.container.querySelector('#welcome-recent-list');
    if (listEl) {
      listEl.innerHTML = this.renderRecentListHtml();
      this.bindRecentRowEvents();
    }
  }

  private bindEvents() {
    this.container.querySelector('#welcome-btn-settings')?.addEventListener('click', () => {
      this.cb.onOpenSettings();
    });

    this.container.querySelector('#welcome-btn-shortcut')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        const res = await api.createDesktopShortcut();
        this.cb.onNotify(`Desktop shortcut created: ${res.shortcutPath}`);
      } catch (err) {
        this.cb.onNotify(`Failed to create shortcut: ${(err as Error).message}`);
      } finally {
        btn.disabled = false;
      }
    });

    this.container.querySelector('#welcome-btn-open-folder')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        const res = await api.browseFolder('Open Project Folder');
        if (res.path) {
          await this.openFolderPath(res.path);
        }
      } catch (err) {
        this.cb.onNotify((err as Error).message);
      } finally {
        btn.disabled = false;
      }
    });

    this.container.querySelector('#welcome-btn-clone')?.addEventListener('click', () => {
      openCloneRepoModal({
        defaultParentDir: this.defaultCloneDir,
        onClonedAndOpened: () => {
          api.prepareForReload();
          window.location.reload();
        },
        onNotify: this.cb.onNotify,
      });
    });

    this.container.querySelector('#welcome-btn-toggle-path')?.addEventListener('click', () => {
      this.showPathInput = !this.showPathInput;
      this.render();
      if (this.showPathInput) {
        this.container.querySelector<HTMLInputElement>('#welcome-manual-path')?.focus();
      }
    });

    const manualInput = this.container.querySelector<HTMLInputElement>('#welcome-manual-path');
    const openManual = async () => {
      const val = (manualInput?.value || '').trim();
      if (!val) {
        manualInput?.focus();
        return;
      }
      await this.openFolderPath(val);
    };
    this.container.querySelector('#welcome-btn-open-manual')?.addEventListener('click', () => void openManual());
    manualInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void openManual();
      }
    });

    const filterInput = this.container.querySelector<HTMLInputElement>('#welcome-recent-filter');
    filterInput?.addEventListener('input', () => {
      this.searchQuery = filterInput.value;
      this.updateRecentDomOnly();
    });

    this.bindRecentRowEvents();
  }

  private bindRecentRowEvents() {
    this.container.querySelectorAll<HTMLElement>('[data-open-recent]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const targetPath = row.dataset.openRecent;
        if (!targetPath) return;
        if (row.classList.contains('missing')) {
          this.cb.onNotify(`Folder no longer exists: ${targetPath}`);
          return;
        }
        void this.openFolderPath(targetPath);
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-recent-pin]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const p = btn.dataset.recentPin;
        if (!p) return;
        try {
          const res = await api.togglePinRecentWorkspace(p);
          this.recent = res.recent;
          this.render();
        } catch (err) {
          this.cb.onNotify((err as Error).message);
        }
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-recent-reveal]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const p = btn.dataset.recentReveal;
        if (!p) return;
        try {
          await api.revealAbsolutePath(p);
        } catch (err) {
          this.cb.onNotify((err as Error).message);
        }
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-recent-remove]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const p = btn.dataset.recentRemove;
        if (!p) return;
        try {
          const res = await api.removeRecentWorkspace(p);
          this.recent = res.recent;
          this.render();
        } catch (err) {
          this.cb.onNotify((err as Error).message);
        }
      });
    });
  }

  private async openFolderPath(targetPath: string) {
    if (this.openingPath) return;
    this.openingPath = targetPath;
    this.updateRecentDomOnly();
    try {
      const entry = this.recent.find((r) => r.path === targetPath);
      const isSolution = entry?.kind === 'solution' || /\.(sln|slnx)$/i.test(targetPath);
      const projectFile = isSolution ? entry?.solutionPath || targetPath : undefined;
      await this.cb.onOpenWorkspace(targetPath, projectFile);
    } catch (err) {
      this.openingPath = null;
      this.updateRecentDomOnly();
      this.cb.onNotify((err as Error).message);
    }
  }
}
