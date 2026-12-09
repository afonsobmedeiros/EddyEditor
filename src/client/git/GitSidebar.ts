import type { GitChangedFile, GitOperationKind } from '../../shared/gitTypes.js';
import { detectLanguage } from '../editor/languages.js';
import { fileTypeIcon, iconSvg } from '../icons.js';
import { gitClient, type GitStoreState } from './gitClient.js';
import type { GitModals } from './GitOperationModal.js';
import { GIT_OPERATION_GROUPS } from './gitOperationsMeta.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface TreeFolderNode {
  name: string;
  path: string;
  folders: Map<string, TreeFolderNode>;
  files: GitChangedFile[];
}

function buildFileTree(files: GitChangedFile[], useRepoPath: boolean): TreeFolderNode {
  const root: TreeFolderNode = { name: '', path: '', folders: new Map(), files: [] };
  for (const f of files) {
    const displayPath = useRepoPath ? f.repoPath : f.workspacePath || f.path;
    const parts = displayPath.split('/');
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      const nextPath = cur.path ? `${cur.path}/${seg}` : seg;
      let child = cur.folders.get(seg);
      if (!child) {
        child = { name: seg, path: nextPath, folders: new Map(), files: [] };
        cur.folders.set(seg, child);
      }
      cur = child;
    }
    cur.files.push(f);
  }
  return root;
}

function statusMeta(f: GitChangedFile, stagedView: boolean): { code: string; label: string; cls: string } {
  if (f.conflicted) return { code: '!', label: 'Merge Conflict', cls: 'conflict' };
  if (f.untracked) return { code: 'U', label: 'Untracked (New File)', cls: 'untracked' };
  const raw = stagedView ? f.indexStatus : f.worktreeStatus;
  if (raw === 'A') return { code: 'A', label: 'Added (Staged)', cls: 'added' };
  if (raw === 'D') return { code: 'D', label: 'Deleted', cls: 'deleted' };
  if (raw === 'R') return { code: 'R', label: 'Renamed', cls: 'renamed' };
  if (raw === 'C') return { code: 'C', label: 'Copied', cls: 'renamed' };
  return { code: 'M', label: stagedView ? 'Modified (Staged)' : 'Modified', cls: 'modified' };
}

export interface GitSidebarCallbacks {
  onOpenFile: (path: string) => void;
  onNotify: (msg: string) => void;
  onWorkspaceMutated: () => void;
}

export class GitSidebar {
  private root: HTMLElement;
  private modals: GitModals;
  private cb: GitSidebarCallbacks;
  private commitDraft = '';
  private collapsedSections: Record<string, boolean> = {
    ops: false,
    staged: false,
    changes: false,
    history: true,
  };
  private collapsedDirs = new Set<string>();

  constructor(container: HTMLElement, modals: GitModals, callbacks: GitSidebarCallbacks) {
    this.root = container;
    this.modals = modals;
    this.cb = callbacks;
    this.root.className = 'git-sidebar hidden';

    gitClient.subscribe((st) => this.render(st));
    this.render(gitClient.get());
  }

  public setVisible(visible: boolean) {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      void gitClient.refreshAll();
    }
  }

  private renderFileRow(
    f: GitChangedFile,
    stagedView: boolean,
    depth: number,
    showDirHint: boolean,
    useRepoPath: boolean,
  ): string {
    const displayPath = useRepoPath ? f.repoPath : f.workspacePath || f.path;
    const fileName = displayPath.split('/').pop() || displayPath;
    const dirPart = displayPath.includes('/') ? displayPath.slice(0, displayPath.lastIndexOf('/')) : '';
    const lang = detectLanguage(displayPath);
    const fi = fileTypeIcon(displayPath, lang.id, lang.color, 13);
    const sm = statusMeta(f, stagedView);
    const indent = 8 + depth * 12;
    const outsideClass = !f.inWorkspace ? ' git-outside-ws' : '';
    const tooltip = `${f.repoPath} — ${sm.label}${!f.inWorkspace ? ' (outside opened subfolder — click to view diff)' : ''}`;

    return `
      <div class="git-file-row git-st-${sm.cls}${outsideClass}" data-git-repo-path="${esc(f.repoPath)}" data-git-ws-path="${esc(f.workspacePath || '')}" data-git-staged="${stagedView ? '1' : '0'}" data-git-untracked="${f.untracked ? '1' : '0'}" style="padding-left:${indent}px" title="${esc(tooltip)}">
        <span class="tree-badge" style="color:${fi.color}">${fi.html}</span>
        <span class="git-file-name">${esc(fileName)}</span>
        ${showDirHint && dirPart ? `<span class="git-file-dir">${esc(dirPart)}</span>` : ''}
        <span class="git-file-actions">
          <button type="button" class="git-mini-icon-btn" data-act="diff" title="View Diff">${iconSvg('fileDiff', 12)}</button>
          ${
            stagedView
              ? `<button type="button" class="git-mini-icon-btn" data-act="unstage" title="Unstage file (git reset HEAD)">${iconSvg('minus', 12)}</button>`
              : `<button type="button" class="git-mini-icon-btn" data-act="stage" title="Stage file (git add)">${iconSvg('plus', 12)}</button>
                 <button type="button" class="git-mini-icon-btn danger" data-act="discard" title="${f.untracked ? 'Delete untracked file' : 'Discard changes (git checkout --)'}">${iconSvg('rotateCcw', 12)}</button>`
          }
        </span>
        <span class="git-status-pill git-st-${sm.cls}" title="${esc(sm.label)}">${sm.code}</span>
      </div>`;
  }

  private renderTreeNode(
    node: TreeFolderNode,
    stagedView: boolean,
    depth: number,
    sectionPrefix: string,
    useRepoPath: boolean,
  ): string {
    let html = '';
    const sortedFolders = Array.from(node.folders.values()).sort((a, b) => a.name.localeCompare(b.name));
    for (const folder of sortedFolders) {
      const dirKey = `${sectionPrefix}:${folder.path}`;
      const collapsed = this.collapsedDirs.has(dirKey);
      const indent = 8 + depth * 12;
      html += `
        <div class="git-folder-row" data-git-dir="${esc(dirKey)}" style="padding-left:${indent}px" title="${esc(folder.path)}">
          <span class="tree-chevron">${iconSvg(collapsed ? 'chevronRight' : 'chevronDown', 11)}</span>
          <span class="tree-badge" style="color:${collapsed ? 'var(--fg-muted)' : 'var(--accent)'}">${iconSvg(collapsed ? 'folder' : 'folderOpen', 13)}</span>
          <span class="git-folder-name">${esc(folder.name)}</span>
        </div>`;
      if (!collapsed) {
        html += this.renderTreeNode(folder, stagedView, depth + 1, sectionPrefix, useRepoPath);
      }
    }
    const sortedFiles = [...node.files].sort((a, b) => a.repoPath.localeCompare(b.repoPath));
    for (const f of sortedFiles) {
      html += this.renderFileRow(f, stagedView, depth, false, useRepoPath);
    }
    return html;
  }

  private renderFilesCollection(
    files: GitChangedFile[],
    stagedView: boolean,
    viewMode: 'tree' | 'list',
    prefix: string,
    useRepoPath: boolean,
  ): string {
    if (files.length === 0) {
      return `<div class="git-empty-inline">${stagedView ? 'No staged changes.' : 'Working tree clean.'}</div>`;
    }
    if (viewMode === 'list') {
      return files.map((f) => this.renderFileRow(f, stagedView, 0, true, useRepoPath)).join('');
    }
    const tree = buildFileTree(files, useRepoPath);
    return this.renderTreeNode(tree, stagedView, 0, prefix, useRepoPath);
  }

  public render(st: GitStoreState) {
    const activeTextarea = this.root.querySelector<HTMLTextAreaElement>('#git-quick-commit-msg');
    if (activeTextarea) {
      this.commitDraft = activeTextarea.value;
    }

    const s = st.status;
    if (!s.isRepo) {
      this.root.innerHTML = `
        <div class="git-header">
          <span class="git-header-title">${iconSvg('gitBranch', 13)}<span>Git Source Control</span></span>
          <button type="button" class="git-mini-icon-btn" id="git-btn-refresh" title="Refresh Git Status">${iconSvg('refresh', 13)}</button>
        </div>
        <div class="git-not-repo">
          <div class="git-not-repo-icon">${iconSvg('gitBranch', 28)}</div>
          <strong>Not a Git repository</strong>
          <p>This folder is not currently tracked by Git. Initialize a repository to track changes, stage, commit, and sync.</p>
          <button type="button" class="btn-primary" id="git-btn-init">Initialize Git Repository</button>
        </div>
      `;
      this.root.querySelector('#git-btn-refresh')?.addEventListener('click', () => void gitClient.refreshAll());
      this.root.querySelector('#git-btn-init')?.addEventListener('click', async () => {
        try {
          const res = await gitClient.initRepo('main');
          this.cb.onNotify(`Git: ${res.summary}`);
          this.cb.onWorkspaceMutated();
        } catch (err) {
          this.cb.onNotify(`Git init failed: ${(err as Error).message}`);
        }
      });
      return;
    }

    const useRepoPath = s.isSubdirectory && st.repoScope === 'repo';
    const scopedFiles = s.isSubdirectory && st.repoScope === 'workspace' ? s.files.filter((f) => f.inWorkspace) : s.files;
    const stagedFiles = scopedFiles.filter((f) => f.staged);
    const workingFilesAll = scopedFiles.filter((f) => f.unstaged || f.untracked || f.conflicted);
    const workingTrackedCount = workingFilesAll.filter((f) => f.tracked).length;
    const workingUntrackedCount = workingFilesAll.filter((f) => f.untracked).length;
    const workingFiles = workingFilesAll.filter((f) => {
      if (st.filterMode === 'tracked') return f.tracked;
      if (st.filterMode === 'untracked') return f.untracked;
      return true;
    });

    const monorepoBar = s.isSubdirectory
      ? `
      <div class="git-monorepo-bar" title="Parent Git repository: ${esc(s.repoRoot || '')}\nOpened subfolder: ${esc(s.workspaceSubpath || '')}">
        <span class="git-monorepo-label">${iconSvg('folder', 11)}<span>${esc(s.repoName || 'Repo')}</span></span>
        <div class="git-scope-toggle">
          <button type="button" class="${st.repoScope === 'repo' ? 'active' : ''}" data-git-scope="repo" title="Show all changes across the entire Git repository">Repo (${s.repoFilesCount})</button>
          <button type="button" class="${st.repoScope === 'workspace' ? 'active' : ''}" data-git-scope="workspace" title="Show only changes inside ${esc(s.workspaceSubpath || 'this folder')}">Folder (${s.workspaceFilesCount})</button>
        </div>
      </div>`
      : '';

    const inProgressBanner =
      s.inMerge || s.inRebase || s.inRevert
        ? `
      <div class="git-conflict-banner">
        <div class="git-conflict-title">
          ${iconSvg('alertTriangle', 13)}
          <span>${s.inRebase ? 'Rebase in progress' : s.inMerge ? 'Merge in progress' : 'Revert in progress'}</span>
        </div>
        <div class="git-conflict-actions">
          <button type="button" class="git-tiny-btn" data-flow-op="${s.inRebase ? 'rebase' : s.inMerge ? 'merge' : 'revert'}" data-flow-act="continue">Continue</button>
          ${s.inRebase ? '<button type="button" class="git-tiny-btn" data-flow-op="rebase" data-flow-act="skip">Skip</button>' : ''}
          <button type="button" class="git-tiny-btn danger" data-flow-op="${s.inRebase ? 'rebase' : s.inMerge ? 'merge' : 'revert'}" data-flow-act="abort">Abort</button>
        </div>
      </div>`
        : '';

    const opsHtml = GIT_OPERATION_GROUPS.map(
      (grp) => `
      <div class="git-op-group">
        <div class="git-op-group-title" title="${esc(grp.subtitle)}">${esc(grp.title)}</div>
        <div class="git-op-grid">
          ${grp.operations
            .map(
              (op) => `
            <button type="button" class="git-op-btn ${op.danger ? 'danger' : ''}" data-git-op="${op.id}" title="${esc(`${op.label}: ${op.tooltip}`)}">
              ${iconSvg(op.icon, 13)}
              <span>${esc(op.label)}</span>
            </button>`,
            )
            .join('')}
        </div>
      </div>`,
    ).join('');

    const commitsHtml =
      st.commits.length === 0
        ? '<div class="git-empty-inline">No commits yet.</div>'
        : st.commits
            .slice(0, 15)
            .map(
              (c) => `
          <div class="git-commit-row" title="${esc(`${c.hash}\n${c.subject}\nby ${c.author} (${c.relativeDate})`)}">
            <div class="git-commit-top">
              <code class="git-commit-hash">${esc(c.shortHash)}</code>
              <span class="git-commit-subj">${esc(c.subject)}</span>
            </div>
            <div class="git-commit-meta">
              <span>${esc(c.author)} · ${esc(c.relativeDate)}</span>
              <span class="git-commit-actions">
                <button type="button" class="git-mini-icon-btn" data-commit-revert="${esc(c.hash)}" title="Revert this commit">${iconSvg('undo', 11)}</button>
                <button type="button" class="git-mini-icon-btn" data-commit-reset="${esc(c.hash)}" title="Reset branch to this commit">${iconSvg('rotateCcw', 11)}</button>
                <button type="button" class="git-mini-icon-btn" data-commit-copy="${esc(c.hash)}" title="Copy commit hash">${iconSvg('copy', 11)}</button>
              </span>
            </div>
          </div>`,
            )
            .join('');

    this.root.innerHTML = `
      <div class="git-header">
        <button type="button" class="git-branch-pill" id="git-btn-branch" title="Switch or create branch (Current: ${esc(s.branch)}${s.upstream ? ` → ${esc(s.upstream)}` : ''})">
          ${iconSvg('gitBranch', 13)}
          <span class="git-branch-name">${esc(s.branch || 'HEAD')}</span>
          ${s.ahead > 0 ? `<span class="git-sync-chip up" title="${s.ahead} commit(s) ahead">↑${s.ahead}</span>` : ''}
          ${s.behind > 0 ? `<span class="git-sync-chip down" title="${s.behind} commit(s) behind">↓${s.behind}</span>` : ''}
        </button>
        <div class="git-header-actions">
          <button type="button" class="git-mini-icon-btn ${st.viewMode === 'tree' ? 'active' : ''}" id="git-btn-viewmode" title="Toggle Tree / Flat List view">${iconSvg('listTree', 13)}</button>
          <button type="button" class="git-mini-icon-btn ${st.loading ? 'spinning' : ''}" id="git-btn-refresh" title="Refresh Git status">${iconSvg('refresh', 13)}</button>
        </div>
      </div>

      ${monorepoBar}
      ${inProgressBanner}

      <div class="git-quick-commit">
        <textarea id="git-quick-commit-msg" class="git-commit-input" rows="2" placeholder="Commit message (Ctrl+Enter to commit)...">${esc(this.commitDraft)}</textarea>
        <div class="git-quick-commit-bar">
          <button type="button" class="btn-primary git-commit-main-btn" id="git-btn-quick-commit" title="Commit staged changes (stages all if index is empty when confirmed)">
            ${iconSvg('check', 13)}<span>Commit</span>
          </button>
          <button type="button" class="btn-secondary git-commit-sec-btn" data-git-op="amend" title="Amend the most recent commit with new changes or message">
            Amend
          </button>
          <button type="button" class="git-mini-icon-btn" data-git-op="commit" title="Commit with full options (-a, --signoff, --no-verify, body...)">
            ${iconSvg('settings', 13)}
          </button>
        </div>
      </div>

      <div class="git-scroll-body">
        <div class="git-section">
          <div class="git-section-hdr" data-git-sec="ops">
            <span>${this.collapsedSections.ops ? '▸' : '▾'} Operations</span>
            <span class="git-section-sub">10 commands</span>
          </div>
          <div class="git-section-body ${this.collapsedSections.ops ? 'hidden' : ''}">
            ${opsHtml}
          </div>
        </div>

        <div class="git-section">
          <div class="git-section-hdr" data-git-sec="staged">
            <span>${this.collapsedSections.staged ? '▸' : '▾'} Staged Changes</span>
            <span class="git-section-right">
              <span class="git-count-pill staged">${stagedFiles.length}</span>
              ${
                stagedFiles.length > 0
                  ? `<button type="button" class="git-mini-icon-btn" id="git-btn-unstage-all" title="Unstage all staged changes">${iconSvg('minus', 12)}</button>`
                  : ''
              }
            </span>
          </div>
          <div class="git-section-body ${this.collapsedSections.staged ? 'hidden' : ''}">
            ${this.renderFilesCollection(stagedFiles, true, st.viewMode, 'staged', useRepoPath)}
          </div>
        </div>

        <div class="git-section">
          <div class="git-section-hdr" data-git-sec="changes">
            <span>${this.collapsedSections.changes ? '▸' : '▾'} Changes</span>
            <span class="git-section-right">
              <span class="git-count-pill">${workingFilesAll.length}</span>
              ${
                workingFilesAll.length > 0
                  ? `<button type="button" class="git-mini-icon-btn" id="git-btn-stage-all" title="Stage all changes (${st.repoScope === 'workspace' && s.isSubdirectory ? 'current folder' : 'entire repo'})">${iconSvg('plus', 12)}</button>`
                  : ''
              }
            </span>
          </div>
          <div class="git-section-body ${this.collapsedSections.changes ? 'hidden' : ''}">
            <div class="git-filter-bar">
              <button type="button" class="git-filter-chip ${st.filterMode === 'all' ? 'active' : ''}" data-git-filter="all" title="Show all modified and newly created files">All (${workingFilesAll.length})</button>
              <button type="button" class="git-filter-chip ${st.filterMode === 'tracked' ? 'active' : ''}" data-git-filter="tracked" title="Show only tracked repository modifications">Tracked (${workingTrackedCount})</button>
              <button type="button" class="git-filter-chip ${st.filterMode === 'untracked' ? 'active' : ''}" data-git-filter="untracked" title="Show only newly created untracked files">Created (${workingUntrackedCount})</button>
            </div>
            ${this.renderFilesCollection(workingFiles, false, st.viewMode, 'changes', useRepoPath)}
          </div>
        </div>

        <div class="git-section">
          <div class="git-section-hdr" data-git-sec="history">
            <span>${this.collapsedSections.history ? '▸' : '▾'} Recent Commits</span>
            <span class="git-count-pill">${st.commits.length}</span>
          </div>
          <div class="git-section-body ${this.collapsedSections.history ? 'hidden' : ''}">
            ${commitsHtml}
          </div>
        </div>
      </div>
    `;

    this.bindEvents(st);
  }

  private bindEvents(st: GitStoreState) {
    this.root.querySelector('#git-btn-refresh')?.addEventListener('click', () => void gitClient.refreshAll());
    this.root.querySelector('#git-btn-branch')?.addEventListener('click', () => void this.modals.openBranchModal());
    this.root.querySelector('#git-btn-viewmode')?.addEventListener('click', () => {
      gitClient.set({ viewMode: st.viewMode === 'tree' ? 'list' : 'tree' });
    });

    // Quick commit
    const msgInput = this.root.querySelector<HTMLTextAreaElement>('#git-quick-commit-msg');
    const doQuickCommit = async () => {
      const msg = (msgInput?.value || '').trim();
      if (!msg) {
        void this.modals.openOperation('commit');
        return;
      }
      const hasStaged = st.status.stagedCount > 0;
      if (!hasStaged && st.status.files.length > 0) {
        if (!window.confirm('No staged changes. Stage all modified/created files and commit?')) {
          return;
        }
        await gitClient.runOperation('add', { mode: 'all' });
      }
      try {
        const res = await gitClient.runOperation('commit', { message: msg });
        this.commitDraft = '';
        this.cb.onNotify(`Git: ${res.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify(`Commit failed: ${(err as Error).message}`);
      }
    };

    this.root.querySelector('#git-btn-quick-commit')?.addEventListener('click', () => void doQuickCommit());
    msgInput?.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void doQuickCommit();
      }
    });

    // Section collapse
    this.root.querySelectorAll<HTMLElement>('[data-git-sec]').forEach((hdr) => {
      hdr.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const sec = hdr.dataset.gitSec;
        if (!sec) return;
        this.collapsedSections[sec] = !this.collapsedSections[sec];
        this.render(gitClient.get());
      });
    });

    // Folder collapse
    this.root.querySelectorAll<HTMLElement>('[data-git-dir]').forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.dataset.gitDir;
        if (!key) return;
        if (this.collapsedDirs.has(key)) this.collapsedDirs.delete(key);
        else this.collapsedDirs.add(key);
        this.render(gitClient.get());
      });
    });

    // Filter mode
    this.root.querySelectorAll<HTMLButtonElement>('[data-git-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.gitFilter as 'all' | 'tracked' | 'untracked' | undefined;
        if (f) gitClient.set({ filterMode: f });
      });
    });

    // Monorepo scope toggle
    this.root.querySelectorAll<HTMLButtonElement>('[data-git-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sc = btn.dataset.gitScope as 'repo' | 'workspace' | undefined;
        if (sc) gitClient.set({ repoScope: sc });
      });
    });

    // Stage all / Unstage all
    this.root.querySelector('#git-btn-stage-all')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const res = await gitClient.runOperation('add', { mode: 'all', scope: st.repoScope });
        this.cb.onNotify(`Git: ${res.summary}`);
      } catch (err) {
        this.cb.onNotify((err as Error).message);
      }
    });

    this.root.querySelector('#git-btn-unstage-all')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const res = await gitClient.runOperation('add', { mode: 'unstage', paths: [], scope: st.repoScope });
        this.cb.onNotify(`Git: ${res.summary}`);
      } catch (err) {
        this.cb.onNotify((err as Error).message);
      }
    });

    // Grouped operation buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-git-op]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const op = btn.dataset.gitOp as GitOperationKind | undefined;
        if (!op) return;
        const preset = op === 'commit' && msgInput?.value.trim() ? { message: msgInput.value.trim() } : undefined;
        void this.modals.openOperation(op, preset);
      });
    });

    // Conflict flow actions
    this.root.querySelectorAll<HTMLButtonElement>('[data-flow-op]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const op = btn.dataset.flowOp as GitOperationKind;
        const action = btn.dataset.flowAct;
        try {
          const res = await gitClient.runOperation(op, { action });
          this.cb.onNotify(`Git: ${res.summary}`);
          this.cb.onWorkspaceMutated();
        } catch (err) {
          this.cb.onNotify((err as Error).message);
        }
      });
    });

    // File rows
    this.root.querySelectorAll<HTMLElement>('.git-file-row').forEach((row) => {
      const repoPath = row.dataset.gitRepoPath!;
      const wsPath = row.dataset.gitWsPath || '';
      const staged = row.dataset.gitStaged === '1';
      const untracked = row.dataset.gitUntracked === '1';

      row.addEventListener('click', (e) => {
        const actBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
        if (actBtn) {
          e.stopPropagation();
          const act = actBtn.dataset.act;
          if (act === 'diff') {
            void this.modals.openDiffModal(repoPath, staged, wsPath || undefined);
          } else if (act === 'stage') {
            void gitClient
              .runOperation('add', { mode: 'files', paths: [repoPath] })
              .then((r) => this.cb.onNotify(`Git: ${r.summary}`))
              .catch((err) => this.cb.onNotify((err as Error).message));
          } else if (act === 'unstage') {
            void gitClient
              .runOperation('add', { mode: 'unstage', paths: [repoPath] })
              .then((r) => this.cb.onNotify(`Git: ${r.summary}`))
              .catch((err) => this.cb.onNotify((err as Error).message));
          } else if (act === 'discard') {
            const promptMsg = untracked
              ? `Permanently delete untracked file "${repoPath}"?`
              : `Discard all uncommitted changes in "${repoPath}"?`;
            if (!window.confirm(promptMsg)) return;
            void gitClient
              .discardFile(repoPath, untracked)
              .then((r) => {
                this.cb.onNotify(`Git: ${r.summary}`);
                this.cb.onWorkspaceMutated();
              })
              .catch((err) => this.cb.onNotify((err as Error).message));
          }
          return;
        }
        if (wsPath) {
          this.cb.onOpenFile(wsPath);
        } else {
          void this.modals.openDiffModal(repoPath, staged, undefined);
        }
      });
    });

    // History actions
    this.root.querySelectorAll<HTMLButtonElement>('[data-commit-revert]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.modals.openOperation('revert', { commit: btn.dataset.commitRevert || '' });
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-commit-reset]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.modals.openOperation('reset', { target: btn.dataset.commitReset || '' });
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-commit-copy]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const hash = btn.dataset.commitCopy || '';
        void navigator.clipboard.writeText(hash);
        this.cb.onNotify(`Copied commit hash ${hash.slice(0, 8)}`);
      });
    });
  }
}
