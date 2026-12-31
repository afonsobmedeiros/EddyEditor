/**
 * Visual Studio 2026-style Git Repository Window (`kind: 'git-repo'`, `git-repo://overview`).
 * Combines:
 * - Left hierarchy pane: Local Branches, Remotes (Add/Edit/Remove), Tags (Create/Delete), Submodules, Worktrees
 * - Main Commit Graph with search/filter, refs badges, and Commit Details / Diff inspector
 * - Pull Requests / Merge Requests tab (GitHub default, GitLab native, Custom providers) with inline review, comments & merge
 * - Providers configuration panel (GitHub, GitLab, Custom Git Hosting)
 */

import type {
  GitCommitDetail,
  GitProviderProfile,
  GitPullRequestDetail,
  GitPullRequestInfo,
  GitRepositoryOverview,
} from '../../shared/gitTypes.js';
import { iconSvg } from '../icons.js';
import { gitClient } from './gitClient.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface GitRepositoryViewCallbacks {
  onNotify: (msg: string) => void;
  onWorkspaceMutated: () => void;
}

export class GitRepositoryView {
  private container: HTMLElement;
  private cb: GitRepositoryViewCallbacks;
  private activeTab: 'history' | 'prs' | 'providers' | 'settings' = 'history';
  private overview: GitRepositoryOverview | null = null;
  private selectedCommit: GitCommitDetail | null = null;
  private selectedFileDiff: { path: string; diff: string } | null = null;
  private gitConfig: { local: Record<string, string>; global: Record<string, string> } | null = null;
  private configScope: 'local' | 'global' = 'local';
  private filterText = '';
  private prs: GitPullRequestInfo[] = [];
  private prStateFilter: 'open' | 'closed' | 'all' = 'open';
  private prProviderLabel = '';
  private prError = '';
  private selectedPr: GitPullRequestDetail | null = null;
  private providers: GitProviderProfile[] = [];
  private loading = false;

  constructor(container: HTMLElement, cb: GitRepositoryViewCallbacks) {
    this.container = container;
    this.cb = cb;
    void this.refresh();
  }

  public async refresh() {
    this.loading = true;
    this.render();
    try {
      const [overview, providers, gitConfig] = await Promise.all([
        gitClient.getRepositoryOverview(100),
        gitClient.listProviders().catch(() => []),
        gitClient.getGitConfig().catch(() => null),
      ]);
      this.overview = overview;
      this.providers = providers;
      this.gitConfig = gitConfig;
    } catch (err) {
      this.cb.onNotify(`Failed to load repository overview: ${(err as Error).message}`);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private async loadPrs() {
    this.loading = true;
    this.prError = '';
    this.render();
    try {
      const data = await gitClient.listPullRequests(this.prStateFilter);
      this.prs = data.prs;
      this.prProviderLabel = `${data.provider.name} (${data.provider.kind})`;
    } catch (err) {
      this.prs = [];
      this.prError = (err as Error).message;
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private render() {
    const st = gitClient.get();
    const ov = this.overview;
    const localBranches = st.branches.filter((b) => !b.isRemote);
    const filteredCommits = (ov?.commits || []).filter((c) => {
      if (!this.filterText.trim()) return true;
      const q = this.filterText.toLowerCase();
      return (
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.shortHash.toLowerCase().includes(q) ||
        (c.refs || []).some((r) => r.toLowerCase().includes(q))
      );
    });

    const historyContent = `
      <div class="git-repo-split">
        <div class="git-repo-tree">
          <div class="git-repo-tree-sec">
            <div class="git-repo-tree-hdr"><span>Local Branches (${localBranches.length})</span></div>
            ${localBranches
              .map(
                (b) => `
              <div class="git-repo-tree-item ${b.current ? 'current' : ''}" data-checkout-branch="${esc(b.name)}">
                ${iconSvg('gitBranch', 12)}
                <span>${esc(b.name)}</span>
                ${b.ahead ? `<span class="git-sync-chip up">↑${b.ahead}</span>` : ''}
                ${b.behind ? `<span class="git-sync-chip down">↓${b.behind}</span>` : ''}
              </div>`,
              )
              .join('')}
          </div>
          <div class="git-repo-tree-sec">
            <div class="git-repo-tree-hdr">
              <span>Remotes (${ov?.remotes.length || 0})</span>
              <button type="button" class="git-mini-icon-btn" id="git-repo-add-remote" title="Add Remote">+</button>
            </div>
            ${(ov?.remotes || [])
              .map(
                (r) => `
              <div class="git-repo-tree-item" title="${esc(r.fetchUrl)}">
                <span>${esc(r.name)}</span>
                <span class="git-repo-badge">${esc(r.providerKind)}</span>
                <button type="button" class="git-mini-icon-btn danger" data-remove-remote="${esc(r.name)}" title="Remove remote">×</button>
              </div>`,
              )
              .join('')}
          </div>
          <div class="git-repo-tree-sec">
            <div class="git-repo-tree-hdr">
              <span>Tags (${ov?.tags.length || 0})</span>
              <button type="button" class="git-mini-icon-btn" id="git-repo-add-tag" title="Create Tag">+</button>
            </div>
            ${(ov?.tags || [])
              .slice(0, 20)
              .map(
                (t) => `
              <div class="git-repo-tree-item" title="${esc(t.message || t.hash)}">
                <span>${esc(t.name)}</span>
                <code style="opacity:.7">${esc(t.hash)}</code>
                <button type="button" class="git-mini-icon-btn danger" data-delete-tag="${esc(t.name)}" title="Delete tag">×</button>
              </div>`,
              )
              .join('')}
          </div>
          ${
            (ov?.worktrees.length || 0) > 1
              ? `<div class="git-repo-tree-sec">
                  <div class="git-repo-tree-hdr"><span>Worktrees (${ov?.worktrees.length})</span></div>
                  ${ov!.worktrees.map((w) => `<div class="git-repo-tree-item" title="${esc(w.path)}"><span>${esc(w.branch || w.head)}</span></div>`).join('')}
                </div>`
              : ''
          }
          ${
            (ov?.submodules.length || 0) > 0
              ? `<div class="git-repo-tree-sec">
                  <div class="git-repo-tree-hdr"><span>Submodules (${ov?.submodules.length})</span></div>
                  ${ov!.submodules.map((s) => `<div class="git-repo-tree-item"><span>${esc(s.path)}</span><span class="git-repo-badge">${esc(s.status)}</span></div>`).join('')}
                </div>`
              : ''
          }
        </div>

        <div class="git-repo-main">
          <div class="git-repo-filter-bar">
            <input type="text" id="git-repo-search" class="git-commit-input" placeholder="Filter commits by message, author, hash or branch..." value="${esc(this.filterText)}" />
          </div>
          <div class="git-repo-graph-list">
            ${filteredCommits
              .map(
                (c) => `
              <div class="git-repo-commit-row ${this.selectedCommit?.hash === c.hash ? 'selected' : ''}" data-select-commit="${esc(c.hash)}">
                <span class="git-repo-graph-dot ${c.parents.length > 1 ? 'merge' : ''}">●</span>
                <code class="git-commit-hash">${esc(c.shortHash)}</code>
                <span class="git-repo-commit-subj">
                  ${c.isOutgoing ? '<span class="git-repo-ref-pill" style="background:rgba(34,197,94,0.2);color:#4ade80">↑ Outgoing</span>' : ''}
                  ${c.isIncoming ? '<span class="git-repo-ref-pill" style="background:rgba(251,191,36,0.2);color:#fbbf24">↓ Incoming</span>' : ''}
                  ${(c.refs || []).map((r) => `<span class="git-repo-ref-pill">${esc(r)}</span>`).join('')}
                  ${esc(c.subject)}
                </span>
                <span class="git-repo-commit-author">${esc(c.author)}</span>
                <span class="git-repo-commit-date">${esc(c.relativeDate)}</span>
                <span class="git-repo-commit-ops">
                  <button type="button" class="git-mini-icon-btn" data-cp-commit="${esc(c.hash)}" title="Cherry-pick commit">🍒</button>
                  <button type="button" class="git-mini-icon-btn" data-rev-commit="${esc(c.hash)}" title="Revert commit">${iconSvg('undo', 11)}</button>
                </span>
              </div>`,
              )
              .join('')}
          </div>
          ${
            this.selectedCommit
              ? `<div class="git-repo-detail-pane">
                  <div class="git-repo-detail-hdr">
                    <strong>${esc(this.selectedCommit.subject)}</strong>
                    <span>${esc(this.selectedCommit.author)} · ${esc(this.selectedCommit.shortHash)} · ${esc(this.selectedCommit.date)}</span>
                  </div>
                  ${this.selectedCommit.body ? `<pre class="git-repo-detail-body">${esc(this.selectedCommit.body)}</pre>` : ''}
                  <div class="git-repo-detail-files">
                    ${this.selectedCommit.files
                      .map((f, idx) => `<div class="git-repo-detail-file" style="cursor:pointer" data-commit-file-idx="${idx}"><span class="git-repo-badge">${esc(f.status)}</span><span>${esc(f.path)}</span></div>`)
                      .join('')}
                  </div>
                  ${
                    this.selectedFileDiff
                      ? `<pre class="merge-code" style="margin-top:8px;max-height:200px;overflow:auto;border:1px solid var(--border);border-radius:4px;padding:8px">${esc(this.selectedFileDiff.diff || '(no textual diff)')}</pre>`
                      : ''
                  }
                </div>`
              : ''
          }
        </div>
      </div>
    `;

    const prsContent = `
      <div class="git-repo-prs">
        <div class="git-repo-pr-toolbar">
          <span>${this.prProviderLabel ? `Provider: <strong>${esc(this.prProviderLabel)}</strong>` : 'Pull Requests / Merge Requests'}</span>
          <div style="display:flex;gap:6px;align-items:center">
            <select id="git-pr-state-filter" class="git-commit-input" style="width:auto;padding:4px 8px">
              <option value="open" ${this.prStateFilter === 'open' ? 'selected' : ''}>Open</option>
              <option value="closed" ${this.prStateFilter === 'closed' ? 'selected' : ''}>Closed</option>
              <option value="all" ${this.prStateFilter === 'all' ? 'selected' : ''}>All</option>
            </select>
            <button type="button" class="btn-secondary" id="git-pr-refresh">Refresh</button>
            <button type="button" class="btn-primary" id="git-pr-create-btn">+ New PR / MR</button>
          </div>
        </div>
        ${this.prError ? `<div class="git-conflict-banner" style="margin:10px"><span>${esc(this.prError)}</span></div>` : ''}
        <div class="git-repo-pr-split">
          <div class="git-repo-pr-list">
            ${
              this.prs.length === 0
                ? '<div class="git-empty-inline" style="padding:16px">No Pull Requests / Merge Requests found.</div>'
                : this.prs
                    .map(
                      (pr) => `
                  <div class="git-repo-pr-row ${this.selectedPr?.number === pr.number ? 'selected' : ''}" data-open-pr="${pr.number}">
                    <div class="git-repo-pr-title">#${pr.number} ${esc(pr.title)} ${pr.draft ? '<span class="git-repo-badge">Draft</span>' : ''}</div>
                    <div class="git-repo-pr-meta">${esc(pr.author)} · ${esc(pr.sourceBranch)} → ${esc(pr.targetBranch)} · ${esc(pr.state)}</div>
                  </div>`,
                    )
                    .join('')
            }
          </div>
          <div class="git-repo-pr-detail">
            ${
              !this.selectedPr
                ? '<div class="git-empty-inline" style="padding:16px">Select a Pull Request / Merge Request to review files, comments, and merge inline without checking out.</div>'
                : `
                  <div class="git-repo-detail-hdr">
                    <strong>#${this.selectedPr.number} ${esc(this.selectedPr.title)}</strong>
                    <div style="display:flex;gap:6px">
                      <button type="button" class="btn-secondary" id="git-pr-checkout" data-branch="${esc(this.selectedPr.sourceBranch)}">Checkout Branch</button>
                      <button type="button" class="btn-primary" id="git-pr-merge-btn" data-pr="${this.selectedPr.number}">Merge</button>
                    </div>
                  </div>
                  <p style="margin:8px 0;white-space:pre-wrap;opacity:.9">${esc(this.selectedPr.body || '(no description)')}</p>
                  <h4>Changed Files (${this.selectedPr.files.length})</h4>
                  <div class="git-repo-detail-files">
                    ${this.selectedPr.files.map((f) => `<div class="git-repo-detail-file"><span class="git-repo-badge">${esc(f.status)}</span><span>${esc(f.path)}</span></div>`).join('')}
                  </div>
                  <h4>Comments (${this.selectedPr.comments.length})</h4>
                  <div class="git-repo-pr-comments">
                    ${this.selectedPr.comments
                      .map((c) => `<div class="git-repo-pr-comment"><strong>${esc(c.author)}</strong>: ${esc(c.body)}</div>`)
                      .join('')}
                  </div>
                  <div style="display:flex;gap:6px;margin-top:8px">
                    <input type="text" id="git-pr-comment-input" class="git-commit-input" placeholder="Add a review comment..." />
                    <button type="button" class="btn-secondary" id="git-pr-comment-send" data-pr="${this.selectedPr.number}">Comment</button>
                  </div>
                `
            }
          </div>
        </div>
      </div>
    `;

    const providersContent = `
      <div class="git-repo-providers" style="padding:14px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <div>
            <strong>Git Hosting Providers</strong>
            <div style="font-size:12px;opacity:.75">GitHub is configured by default. You can also use GitLab or add any custom Git host (Enterprise, Self-Hosted, Bitbucket, Gitea, etc.). Tokens are stored strictly in Eddy's encrypted vault (~/.eddy/secrets.json).</div>
          </div>
          <button type="button" class="btn-primary" id="git-provider-add">+ Add Custom Provider</button>
        </div>
        <div class="git-repo-provider-list">
          ${this.providers
            .map(
              (p) => `
            <div class="git-repo-provider-card">
              <div>
                <strong>${esc(p.name)}</strong> <span class="git-repo-badge">${esc(p.kind)}</span> ${p.isDefault ? '<span class="git-repo-badge">Default</span>' : ''}
                <div style="font-size:12px;opacity:.75">Web: ${esc(p.baseUrl)} ${p.apiUrl ? `· API: ${esc(p.apiUrl)}` : ''} · Secret key: <code>${esc(p.secretKey || 'none')}</code></div>
              </div>
            </div>`,
            )
            .join('')}
        </div>
      </div>
    `;

    const activeCfg = (this.configScope === 'global' ? this.gitConfig?.global : this.gitConfig?.local) || {};
    const settingsContent = `
      <div style="padding:16px;overflow-y:auto;display:flex;flex-direction:column;gap:16px;max-width:720px">
        <div class="git-repo-provider-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
            <strong>Git Configuration (${this.configScope === 'global' ? 'Global' : 'Local Repository'})</strong>
            <div style="display:flex;gap:6px">
              <button type="button" class="btn-secondary ${this.configScope === 'local' ? 'active' : ''}" data-cfg-scope="local">Local</button>
              <button type="button" class="btn-secondary ${this.configScope === 'global' ? 'active' : ''}" data-cfg-scope="global">Global</button>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:160px 1fr;gap:8px;align-items:center;font-size:12px">
            <label>user.name</label><input id="git-cfg-name" class="git-commit-input" value="${esc(activeCfg['user.name'] || '')}" />
            <label>user.email</label><input id="git-cfg-email" class="git-commit-input" value="${esc(activeCfg['user.email'] || '')}" />
            <label>pull.rebase</label>
            <select id="git-cfg-pull-rebase" class="git-commit-input">
              <option value="" ${!activeCfg['pull.rebase'] ? 'selected' : ''}>Default (merge)</option>
              <option value="false" ${activeCfg['pull.rebase'] === 'false' ? 'selected' : ''}>false (merge)</option>
              <option value="true" ${activeCfg['pull.rebase'] === 'true' ? 'selected' : ''}>true (rebase)</option>
            </select>
            <label>fetch.prune</label>
            <select id="git-cfg-fetch-prune" class="git-commit-input">
              <option value="" ${!activeCfg['fetch.prune'] ? 'selected' : ''}>Default</option>
              <option value="true" ${activeCfg['fetch.prune'] === 'true' ? 'selected' : ''}>true (prune deleted remote branches)</option>
              <option value="false" ${activeCfg['fetch.prune'] === 'false' ? 'selected' : ''}>false</option>
            </select>
            <label>init.defaultBranch</label><input id="git-cfg-default-branch" class="git-commit-input" value="${esc(activeCfg['init.defaultBranch'] || 'main')}" />
          </div>
          <div style="margin-top:10px;display:flex;justify-content:flex-end">
            <button type="button" class="btn-primary" id="git-cfg-save">Save Git Config</button>
          </div>
        </div>

        <div class="git-repo-provider-card">
          <strong>Clone Repository</strong>
          <div style="font-size:12px;opacity:.75;margin:4px 0 8px">Clone any GitHub, GitLab, or custom Git repository (HTTPS or SSH) into a subfolder of the current workspace.</div>
          <div style="display:grid;grid-template-columns:160px 1fr;gap:8px;align-items:center;font-size:12px">
            <label>Repository URL</label><input id="git-clone-url" class="git-commit-input" placeholder="https://github.com/owner/repo.git" />
            <label>Target Folder</label><input id="git-clone-dir" class="git-commit-input" placeholder="my-cloned-repo" />
          </div>
          <div style="margin-top:10px;display:flex;justify-content:flex-end">
            <button type="button" class="btn-primary" id="git-clone-run">Clone Repository</button>
          </div>
        </div>
      </div>
    `;

    this.container.innerHTML = `
      <div class="git-repo-view">
        <div class="git-merge-view-header">
          <div class="git-merge-title-group">
            <span class="git-merge-badge">${iconSvg('gitBranch', 14)} Git Repository</span>
            <strong>${esc(st.status.repoName || 'Repository')}</strong>
            <span class="git-merge-count">${esc(st.status.branch || 'HEAD')}</span>
          </div>
          <div class="git-merge-actions">
            <button type="button" class="btn-secondary ${this.activeTab === 'history' ? 'active' : ''}" data-repo-tab="history">History &amp; Graph</button>
            <button type="button" class="btn-secondary ${this.activeTab === 'prs' ? 'active' : ''}" data-repo-tab="prs">Pull / Merge Requests</button>
            <button type="button" class="btn-secondary ${this.activeTab === 'providers' ? 'active' : ''}" data-repo-tab="providers">Hosting Providers</button>
            <button type="button" class="btn-secondary ${this.activeTab === 'settings' ? 'active' : ''}" data-repo-tab="settings">Settings &amp; Clone</button>
            <button type="button" class="btn-secondary" id="git-repo-refresh" title="Refresh">${iconSvg('refresh', 12)}</button>
          </div>
        </div>
        <div class="git-repo-body">
          ${this.loading ? '<div class="git-empty-inline" style="padding:16px">Loading...</div>' : this.activeTab === 'history' ? historyContent : this.activeTab === 'prs' ? prsContent : this.activeTab === 'providers' ? providersContent : settingsContent}
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents() {
    this.container.querySelectorAll<HTMLButtonElement>('[data-repo-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.repoTab as 'history' | 'prs' | 'providers' | 'settings';
        if (this.activeTab === 'prs') {
          void this.loadPrs();
        } else {
          this.render();
        }
      });
    });

    this.container.querySelectorAll<HTMLElement>('[data-commit-file-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.commitFileIdx);
        const f = this.selectedCommit?.files[idx];
        if (f) {
          this.selectedFileDiff = { path: f.path, diff: f.diff };
          this.render();
        }
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-cfg-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.configScope = btn.dataset.cfgScope as 'local' | 'global';
        this.render();
      });
    });

    this.container.querySelector('#git-cfg-save')?.addEventListener('click', async () => {
      const entries: Record<string, string> = {
        'user.name': this.container.querySelector<HTMLInputElement>('#git-cfg-name')?.value || '',
        'user.email': this.container.querySelector<HTMLInputElement>('#git-cfg-email')?.value || '',
        'pull.rebase': this.container.querySelector<HTMLSelectElement>('#git-cfg-pull-rebase')?.value || '',
        'fetch.prune': this.container.querySelector<HTMLSelectElement>('#git-cfg-fetch-prune')?.value || '',
        'init.defaultBranch': this.container.querySelector<HTMLInputElement>('#git-cfg-default-branch')?.value || '',
      };
      try {
        const res = await gitClient.setGitConfig(this.configScope, entries);
        this.gitConfig = res.config;
        this.cb.onNotify(`Saved ${this.configScope} Git configuration.`);
        this.render();
      } catch (err) {
        this.cb.onNotify(`Save Git config failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelector('#git-clone-run')?.addEventListener('click', async () => {
      const url = (this.container.querySelector<HTMLInputElement>('#git-clone-url')?.value || '').trim();
      const dir = (this.container.querySelector<HTMLInputElement>('#git-clone-dir')?.value || '').trim();
      if (!url || !dir) {
        this.cb.onNotify('Enter both Repository URL and Target Folder.');
        return;
      }
      try {
        const res = await gitClient.cloneRepo(url, dir);
        this.cb.onNotify(`Git: ${res.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify(`Clone failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelector('#git-repo-refresh')?.addEventListener('click', () => {
      if (this.activeTab === 'prs') void this.loadPrs();
      else void this.refresh();
    });

    this.container.querySelector<HTMLInputElement>('#git-repo-search')?.addEventListener('input', (e) => {
      this.filterText = (e.target as HTMLInputElement).value;
      this.render();
    });

    this.container.querySelectorAll<HTMLElement>('[data-checkout-branch]').forEach((el) => {
      el.addEventListener('dblclick', async () => {
        const br = el.dataset.checkoutBranch!;
        try {
          const res = await gitClient.checkoutBranch(br, false);
          this.cb.onNotify(`Git: ${res.summary}`);
          this.cb.onWorkspaceMutated();
          void this.refresh();
        } catch (err) {
          this.cb.onNotify(`Checkout failed: ${(err as Error).message}`);
        }
      });
    });

    this.container.querySelector('#git-repo-add-remote')?.addEventListener('click', async () => {
      const name = window.prompt('Remote name (e.g. upstream):');
      if (!name) return;
      const url = window.prompt('Remote URL (HTTPS or SSH):');
      if (!url) return;
      try {
        const res = await gitClient.manageRemote('add', name, url);
        this.cb.onNotify(`Git: ${res.summary}`);
        void this.refresh();
      } catch (err) {
        this.cb.onNotify(`Add remote failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-remove-remote]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const name = btn.dataset.removeRemote!;
        if (!window.confirm(`Remove remote "${name}"?`)) return;
        try {
          const res = await gitClient.manageRemote('remove', name);
          this.cb.onNotify(`Git: ${res.summary}`);
          void this.refresh();
        } catch (err) {
          this.cb.onNotify(`Remove remote failed: ${(err as Error).message}`);
        }
      });
    });

    this.container.querySelector('#git-repo-add-tag')?.addEventListener('click', async () => {
      const name = window.prompt('Tag name (e.g. v1.0.0):');
      if (!name) return;
      const message = window.prompt('Optional tag message (leave blank for lightweight tag):') || '';
      try {
        const res = await gitClient.manageTag('create', name, undefined, message);
        this.cb.onNotify(`Git: ${res.summary}`);
        void this.refresh();
      } catch (err) {
        this.cb.onNotify(`Create tag failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-delete-tag]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const name = btn.dataset.deleteTag!;
        if (!window.confirm(`Delete tag "${name}"?`)) return;
        try {
          const res = await gitClient.manageTag('delete', name);
          this.cb.onNotify(`Git: ${res.summary}`);
          void this.refresh();
        } catch (err) {
          this.cb.onNotify(`Delete tag failed: ${(err as Error).message}`);
        }
      });
    });

    this.container.querySelectorAll<HTMLElement>('[data-select-commit]').forEach((row) => {
      row.addEventListener('click', async () => {
        const hash = row.dataset.selectCommit!;
        try {
          this.selectedCommit = await gitClient.getCommitDetail(hash);
          this.render();
        } catch (err) {
          this.cb.onNotify(`Failed to load commit: ${(err as Error).message}`);
        }
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-cp-commit]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const res = await gitClient.runOperation('cherry-pick', { commit: btn.dataset.cpCommit });
          this.cb.onNotify(`Git: ${res.summary}`);
          this.cb.onWorkspaceMutated();
          void this.refresh();
        } catch (err) {
          this.cb.onNotify(`Cherry-pick failed: ${(err as Error).message}`);
        }
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-rev-commit]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const res = await gitClient.runOperation('revert', { commit: btn.dataset.revCommit });
          this.cb.onNotify(`Git: ${res.summary}`);
          this.cb.onWorkspaceMutated();
          void this.refresh();
        } catch (err) {
          this.cb.onNotify(`Revert failed: ${(err as Error).message}`);
        }
      });
    });

    this.container.querySelector<HTMLSelectElement>('#git-pr-state-filter')?.addEventListener('change', (e) => {
      this.prStateFilter = (e.target as HTMLSelectElement).value as 'open' | 'closed' | 'all';
      void this.loadPrs();
    });

    this.container.querySelector('#git-pr-refresh')?.addEventListener('click', () => void this.loadPrs());

    this.container.querySelector('#git-pr-create-btn')?.addEventListener('click', async () => {
      const st = gitClient.get();
      const title = window.prompt('PR / MR Title:');
      if (!title) return;
      const targetBranch = window.prompt('Target branch:', 'main') || 'main';
      try {
        const res = await gitClient.createPullRequest({
          title,
          sourceBranch: st.status.branch,
          targetBranch,
        });
        this.cb.onNotify(`Created #${res.pr.number}: ${res.pr.title}`);
        void this.loadPrs();
      } catch (err) {
        this.cb.onNotify(`Create PR/MR failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelectorAll<HTMLElement>('[data-open-pr]').forEach((row) => {
      row.addEventListener('click', async () => {
        const num = Number(row.dataset.openPr);
        try {
          this.selectedPr = await gitClient.getPullRequestDetail(num);
          this.render();
        } catch (err) {
          this.cb.onNotify(`Load PR/MR failed: ${(err as Error).message}`);
        }
      });
    });

    this.container.querySelector<HTMLButtonElement>('#git-pr-checkout')?.addEventListener('click', async (e) => {
      const br = (e.currentTarget as HTMLButtonElement).dataset.branch!;
      try {
        const res = await gitClient.checkoutBranch(br, false);
        this.cb.onNotify(`Checked out ${br}: ${res.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify(`Checkout failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelector<HTMLButtonElement>('#git-pr-merge-btn')?.addEventListener('click', async (e) => {
      const num = Number((e.currentTarget as HTMLButtonElement).dataset.pr);
      if (!window.confirm(`Merge PR/MR #${num}?`)) return;
      try {
        const res = await gitClient.mergePullRequest(num, 'merge');
        this.cb.onNotify(res.message);
        this.selectedPr = null;
        void this.loadPrs();
      } catch (err) {
        this.cb.onNotify(`Merge failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelector<HTMLButtonElement>('#git-pr-comment-send')?.addEventListener('click', async (e) => {
      const num = Number((e.currentTarget as HTMLButtonElement).dataset.pr);
      const input = this.container.querySelector<HTMLInputElement>('#git-pr-comment-input');
      const body = (input?.value || '').trim();
      if (!body) return;
      try {
        await gitClient.commentPullRequest(num, body);
        this.selectedPr = await gitClient.getPullRequestDetail(num);
        this.render();
      } catch (err) {
        this.cb.onNotify(`Comment failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelector('#git-provider-add')?.addEventListener('click', async () => {
      const name = window.prompt('Provider name (e.g. Self-Hosted GitLab, Bitbucket, Gitea):');
      if (!name) return;
      const kindInput = (window.prompt('Provider kind (github, gitlab, or custom):', 'custom') || 'custom').toLowerCase();
      const kind = kindInput === 'github' || kindInput === 'gitlab' ? kindInput : 'custom';
      const baseUrl = window.prompt('Base URL (e.g. https://git.company.com):');
      if (!baseUrl) return;
      const apiUrl = window.prompt('Optional API URL (leave blank for default):') || undefined;
      const next: GitProviderProfile = {
        id: `custom-${Date.now()}`,
        name,
        kind,
        baseUrl,
        ...(apiUrl ? { apiUrl } : {}),
        secretKey: `git.provider.${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.token`,
      };
      try {
        this.providers = await gitClient.saveProviders([...this.providers, next]);
        this.cb.onNotify(`Added Git hosting provider "${name}".`);
        this.render();
      } catch (err) {
        this.cb.onNotify(`Save provider failed: ${(err as Error).message}`);
      }
    });
  }
}
