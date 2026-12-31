import type { GitChangedFile, GitOperationKind } from '../../shared/gitTypes.js';
import { api } from '../api.js';
import { detectLanguage } from '../editor/languages.js';
import { fileTypeIcon, iconSvg, type IconName } from '../icons.js';
import { store } from '../state.js';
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
  onOpenDiff: (filePath: string, staged: boolean, workspacePath?: string) => void;
  onOpenMerge?: (filePath: string) => void;
  onOpenRepository?: () => void;
  onQuickAcceptMerge?: (filePath: string, side: 'x' | 'y') => void;
  onNotify: (msg: string) => void;
  onWorkspaceMutated: () => void;
}

export class GitSidebar {
  private root: HTMLElement;
  private modals: GitModals;
  private cb: GitSidebarCallbacks;
  private commitDraft = '';
  private amendChecked = false;
  private recentPushedBranch: string | null = null;
  private collapsedSections: Record<string, boolean> = {
    ops: false,
    staged: false,
    changes: false,
    stashes: true,
    notTracked: true,
    history: true,
  };
  private collapsedDirs = new Set<string>();
  private activeMenu: HTMLElement | null = null;
  private lastSectionFiles: { staged: GitChangedFile[]; changes: GitChangedFile[]; useRepoPath: boolean } = {
    staged: [],
    changes: [],
    useRepoPath: false,
  };

  constructor(container: HTMLElement, modals: GitModals, callbacks: GitSidebarCallbacks) {
    this.root = container;
    this.modals = modals;
    this.cb = callbacks;
    this.root.className = 'git-sidebar hidden';

    document.addEventListener('click', () => this.closeContextMenu());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeContextMenu();
    });

    gitClient.subscribe((st) => this.render(st));
    this.render(gitClient.get());
  }

  private closeContextMenu() {
    if (this.activeMenu) {
      this.activeMenu.remove();
      this.activeMenu = null;
    }
  }

  private openContextMenu(
    x: number,
    y: number,
    populate: (
      addItem: (icon: IconName, label: string, onClick: () => void, danger?: boolean) => void,
      addSep: () => void,
    ) => void,
  ) {
    // Remove any other open context menu (e.g. Explorer) so menus never stack
    document.querySelectorAll('.context-menu').forEach((el) => el.remove());
    this.closeContextMenu();

    const menu = document.createElement('div');
    menu.className = 'context-menu git-context-menu';
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;

    const addItem = (icon: IconName, label: string, onClick: () => void, danger = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.innerHTML = `${iconSvg(icon, 14)}<span>${esc(label)}</span>`;
      if (danger) btn.className = 'danger';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    const addSep = () => {
      const sep = document.createElement('div');
      sep.className = 'context-menu-sep';
      menu.appendChild(sep);
    };

    populate(addItem, addSep);
    if (menu.children.length === 0) return;

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const clampedX = Math.max(6, Math.min(x, window.innerWidth - rect.width - 8));
    const clampedY = Math.max(6, Math.min(y, window.innerHeight - rect.height - 8));
    menu.style.left = `${clampedX}px`;
    menu.style.top = `${clampedY}px`;
    this.activeMenu = menu;
  }

  public setVisible(visible: boolean) {
    this.root.classList.toggle('hidden', !visible);
    if (!visible) this.closeContextMenu();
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

    const isDeleted = (stagedView ? f.indexStatus : f.worktreeStatus) === 'D';
    return `
      <div class="git-file-row git-st-${sm.cls}${outsideClass}" data-git-repo-path="${esc(f.repoPath)}" data-git-ws-path="${esc(f.workspacePath || '')}" data-git-staged="${stagedView ? '1' : '0'}" data-git-untracked="${f.untracked ? '1' : '0'}" data-git-deleted="${isDeleted ? '1' : '0'}" data-git-conflicted="${f.conflicted ? '1' : '0'}" style="padding-left:${indent}px" title="${esc(tooltip)}">
        <span class="tree-badge" style="color:${fi.color}">${fi.html}</span>
        <span class="git-file-name">${esc(fileName)}</span>
        ${showDirHint && dirPart ? `<span class="git-file-dir">${esc(dirPart)}</span>` : ''}
        <span class="git-file-actions">
          ${f.conflicted ? `<button type="button" class="git-mini-icon-btn" data-act="merge" title="Resolver Merge (Lado a Lado)" style="color:#fbbf24">⚡</button>` : ''}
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
        <div class="git-folder-row" data-git-dir="${esc(dirKey)}" data-git-folder-path="${esc(folder.path)}" data-git-folder-staged="${stagedView ? '1' : '0'}" style="padding-left:${indent}px" title="${esc(folder.path)}">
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
          <button type="button" class="btn-secondary" id="git-btn-clone-empty" style="margin-top:6px">Clone Repository...</button>
        </div>
      `;
      this.root.querySelector('#git-btn-refresh')?.addEventListener('click', () => void gitClient.refreshAll());
      this.root.querySelector('#git-btn-clone-empty')?.addEventListener('click', async () => {
        const url = window.prompt('Repository URL (HTTPS or SSH):');
        if (!url) return;
        const dir = window.prompt('Target folder name:', url.split('/').pop()?.replace(/\.git$/, '') || 'repo');
        if (!dir) return;
        try {
          const res = await gitClient.cloneRepo(url, dir);
          this.cb.onNotify(`Git: ${res.summary}`);
          this.cb.onWorkspaceMutated();
        } catch (err) {
          this.cb.onNotify(`Clone failed: ${(err as Error).message}`);
        }
      });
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
    const conflictedFiles = scopedFiles.filter((f) => f.conflicted);
    const stagedFiles = scopedFiles.filter((f) => f.staged);
    const workingFilesAll = scopedFiles.filter((f) => (f.unstaged || f.untracked) && !f.conflicted);
    const workingTrackedCount = workingFilesAll.filter((f) => f.tracked).length;
    const workingUntrackedCount = workingFilesAll.filter((f) => f.untracked).length;
    const workingFiles = workingFilesAll.filter((f) => {
      if (st.filterMode === 'tracked') return f.tracked;
      if (st.filterMode === 'untracked') return f.untracked;
      return true;
    });
    this.lastSectionFiles = { staged: stagedFiles, changes: workingFiles, useRepoPath };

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

    const activeFlowOp = s.inRebase
      ? 'rebase'
      : s.inMerge
        ? 'merge'
        : s.inCherryPick
          ? 'cherry-pick'
          : s.inRevert
            ? 'revert'
            : null;
    const activeFlowLabel = s.inRebase
      ? 'Rebase in progress'
      : s.inMerge
        ? 'Merge in progress'
        : s.inCherryPick
          ? 'Cherry-pick in progress'
          : s.inRevert
            ? 'Revert in progress'
            : '';

    const inProgressBanner =
      activeFlowOp || conflictedFiles.length > 0
        ? `
      <div class="git-conflict-banner">
        <div class="git-conflict-title">
          ${iconSvg('alertTriangle', 13)}
          <span>${activeFlowLabel || 'Merge Conflicts Detected'}${conflictedFiles.length > 0 ? ` · ${conflictedFiles.length} unmerged` : ' · Ready to continue'}</span>
        </div>
        ${
          activeFlowOp
            ? `<div class="git-conflict-actions">
                <button type="button" class="git-tiny-btn" data-flow-op="${activeFlowOp}" data-flow-act="continue" ${conflictedFiles.length > 0 ? 'title="Resolve all conflicts before continuing"' : ''}>Continue</button>
                ${s.inRebase || s.inCherryPick ? `<button type="button" class="git-tiny-btn" data-flow-op="${activeFlowOp}" data-flow-act="skip">Skip</button>` : ''}
                <button type="button" class="git-tiny-btn danger" data-flow-op="${activeFlowOp}" data-flow-act="abort">Abort</button>
              </div>`
            : ''
        }
      </div>`
        : '';

    const unmergedSectionHtml =
      conflictedFiles.length > 0
        ? `
        <div class="git-section git-section-unmerged">
          <div class="git-section-hdr" data-git-sec="unmerged">
            <span style="color:#fbbf24">${this.collapsedSections.unmerged ? '▸' : '▾'} Unmerged Changes</span>
            <span class="git-section-right">
              <span class="git-count-pill conflict">${conflictedFiles.length}</span>
            </span>
          </div>
          <div class="git-section-body ${this.collapsedSections.unmerged ? 'hidden' : ''}">
            ${this.renderFilesCollection(conflictedFiles, false, st.viewMode, 'unmerged', useRepoPath)}
          </div>
        </div>`
        : '';

    const sidebarGroups = GIT_OPERATION_GROUPS.filter((grp) => grp.id !== 'stage-commit');
    const sidebarOpCount = sidebarGroups.reduce((acc, g) => acc + g.operations.length, 0);

    const opsHtml = sidebarGroups
      .map(
        (grp) => `
      <div class="git-op-group">
        <div class="git-op-group-title" title="${esc(grp.subtitle)}">${esc(grp.title)}</div>
        <div class="git-op-grid">
          ${grp.operations
            .map((op) => {
              let countBadge = '';
              let extraTitle = '';
              if (op.id === 'pull') {
                const n = Math.max(0, s.behind || 0);
                countBadge = `<span class="git-op-count down${n > 0 ? ' has-count' : ''}" data-git-pull-count>${n}</span>`;
                extraTitle = n > 0 ? ` (${n} commit(s) incoming)` : ' (0 incoming)';
              } else if (op.id === 'push') {
                const n = Math.max(0, s.ahead || 0);
                countBadge = `<span class="git-op-count up${n > 0 ? ' has-count' : ''}" data-git-push-count>${n}</span>`;
                extraTitle = n > 0 ? ` (${n} commit(s) outgoing)` : ' (0 outgoing)';
              }
              return `
            <button type="button" class="git-op-btn ${op.danger ? 'danger' : ''}" data-git-op="${op.id}" title="${esc(`${op.label}${extraTitle}: ${op.tooltip}`)}">
              ${iconSvg(op.icon, 13)}
              <span>${esc(op.label)}</span>
              ${countBadge}
            </button>`;
            })
            .join('')}
        </div>
      </div>`,
      )
      .join('');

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
          <button type="button" class="git-mini-icon-btn" id="git-btn-quick-fetch" title="Fetch (--all --prune)">${iconSvg('download', 13)}</button>
          <button type="button" class="git-mini-icon-btn" id="git-btn-quick-pull" title="Pull (${s.behind} incoming)">↓</button>
          <button type="button" class="git-mini-icon-btn" id="git-btn-quick-push" title="Push (${s.ahead} outgoing)">↑</button>
          <button type="button" class="git-mini-icon-btn" id="git-btn-quick-sync" title="Sync (Pull then Push)">⇅</button>
          <button type="button" class="git-mini-icon-btn" id="git-btn-open-repo" title="Open Git Repository Window (Graph, Branches, PRs/MRs, Settings)">${iconSvg('gitBranch', 13)}</button>
          <button type="button" class="git-mini-icon-btn ${st.viewMode === 'tree' ? 'active' : ''}" id="git-btn-viewmode" title="Toggle Tree / Flat List view">${iconSvg('listTree', 13)}</button>
          <button type="button" class="git-mini-icon-btn ${st.loading ? 'spinning' : ''}" id="git-btn-refresh" title="Refresh Git status">${iconSvg('refresh', 13)}</button>
        </div>
      </div>

      ${monorepoBar}
      ${inProgressBanner}
      ${
        this.recentPushedBranch && this.recentPushedBranch !== 'main' && this.recentPushedBranch !== 'master'
          ? `<div class="git-conflict-banner" style="border-color:rgba(96,165,250,0.45);background:rgba(59,130,246,0.1)">
              <div class="git-conflict-title"><span>Pushed <strong>${esc(this.recentPushedBranch)}</strong></span></div>
              <div class="git-conflict-actions">
                <button type="button" class="git-tiny-btn" id="git-btn-banner-pr">Create PR / MR</button>
                <button type="button" class="git-tiny-btn" id="git-btn-banner-dismiss">×</button>
              </div>
            </div>`
          : ''
      }

      <div class="git-quick-commit">
        <textarea id="git-quick-commit-msg" class="git-commit-input" rows="2" placeholder="Commit message (Ctrl+Enter to commit)...">${esc(this.commitDraft)}</textarea>
        <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--fg-muted);margin:4px 0">
          <input type="checkbox" id="git-chk-amend" ${this.amendChecked ? 'checked' : ''} />
          <span>Amend previous commit</span>
        </label>
        <div class="git-quick-commit-bar">
          <button type="button" class="btn-primary git-commit-main-btn" id="git-btn-quick-commit" title="Commit staged changes (stages all if index is empty when confirmed)">
            ${iconSvg('check', 13)}<span>Commit</span>
          </button>
          <button type="button" class="btn-secondary git-commit-sec-btn" id="git-btn-commit-push" title="Commit and Push to remote">
            Commit &amp; Push
          </button>
          <button type="button" class="btn-secondary git-commit-sec-btn" data-git-op="amend" title="Amend the most recent commit with new changes or message">
            Amend
          </button>
          <button type="button" class="git-mini-icon-btn" id="git-btn-quick-stash" title="Stash All (including untracked)">${iconSvg('layers', 13)}</button>
          <button type="button" class="git-mini-icon-btn" data-git-op="commit" title="Commit with full options (-a, --signoff, --no-verify, body...)">
            ${iconSvg('settings', 13)}
          </button>
        </div>
      </div>

      <div class="git-scroll-body">
        ${unmergedSectionHtml}
        <div class="git-section">
          <div class="git-section-hdr" data-git-sec="ops">
            <span>${this.collapsedSections.ops ? '▸' : '▾'} Operations</span>
            <span class="git-section-sub">${sidebarOpCount} commands</span>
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

        ${this.renderGhostSection(st)}

        <div class="git-section">
          <div class="git-section-hdr" data-git-sec="stashes">
            <span>${this.collapsedSections.stashes ? '▸' : '▾'} Stashes</span>
            <span class="git-section-right">
              <span class="git-count-pill">${st.stashes.length}</span>
              <button type="button" class="git-mini-icon-btn" id="git-btn-stash-push" title="Stash current changes (git stash push -u)">${iconSvg('plus', 12)}</button>
            </span>
          </div>
          <div class="git-section-body ${this.collapsedSections.stashes ? 'hidden' : ''}">
            ${
              st.stashes.length === 0
                ? '<div class="git-empty-inline">No stashes saved.</div>'
                : st.stashes
                    .map(
                      (sh) => `
                        <div class="git-commit-row git-stash-row" data-stash-ref="${esc(sh.ref)}" data-stash-msg="${esc(sh.message)}" data-stash-date="${esc(sh.date)}" style="cursor:pointer" title="${esc(`${sh.ref}\n${sh.message}\n${sh.date}\nClick to inspect • Right-click for actions`)}">
                          <div class="git-commit-top">
                            <code class="git-commit-hash">${esc(sh.ref)}</code>
                            <span class="git-commit-subj">${esc(sh.message)}</span>
                          </div>
                          <div class="git-commit-meta">
                            <span>${esc(sh.date)}</span>
                            <span style="font-size:10.5px;color:var(--fg-dim)">Click / Right-click</span>
                          </div>
                        </div>
                      `,
                    )
                    .join('')
            }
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
    this.root.querySelector('#git-btn-quick-fetch')?.addEventListener('click', async () => {
      try {
        const res = await gitClient.runOperation('fetch', { all: true, prune: true });
        this.cb.onNotify(`Git: ${res.summary}`);
      } catch (err) {
        this.cb.onNotify(`Fetch failed: ${(err as Error).message}`);
      }
    });
    this.root.querySelector('#git-btn-quick-pull')?.addEventListener('click', async () => {
      try {
        const res = await gitClient.runOperation('pull', {});
        this.cb.onNotify(`Git: ${res.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify(`Pull failed: ${(err as Error).message}`);
      }
    });
    this.root.querySelector('#git-btn-quick-push')?.addEventListener('click', async () => {
      try {
        const res = await gitClient.runOperation('push', {});
        this.recentPushedBranch = st.status.branch || null;
        this.cb.onNotify(`Git: ${res.summary}`);
        this.render(gitClient.get());
      } catch (err) {
        this.cb.onNotify(`Push failed: ${(err as Error).message}`);
      }
    });
    this.root.querySelector('#git-btn-quick-sync')?.addEventListener('click', async () => {
      try {
        const pullRes = await gitClient.runOperation('pull', {});
        this.cb.onNotify(`Git: ${pullRes.summary}`);
        const pushRes = await gitClient.runOperation('push', {});
        this.recentPushedBranch = st.status.branch || null;
        this.cb.onNotify(`Git: ${pushRes.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify(`Sync failed: ${(err as Error).message}`);
      }
    });
    this.root.querySelector('#git-btn-banner-pr')?.addEventListener('click', () => {
      this.recentPushedBranch = null;
      this.cb.onOpenRepository?.();
    });
    this.root.querySelector('#git-btn-banner-dismiss')?.addEventListener('click', () => {
      this.recentPushedBranch = null;
      this.render(gitClient.get());
    });
    this.root.querySelector<HTMLInputElement>('#git-chk-amend')?.addEventListener('change', (e) => {
      this.amendChecked = (e.target as HTMLInputElement).checked;
      if (this.amendChecked && !this.commitDraft.trim() && st.status.lastCommit?.subject) {
        this.commitDraft = st.status.lastCommit.subject;
        const ta = this.root.querySelector<HTMLTextAreaElement>('#git-quick-commit-msg');
        if (ta) ta.value = this.commitDraft;
      }
    });
    this.root.querySelector('#git-btn-open-repo')?.addEventListener('click', () => {
      this.cb.onOpenRepository?.();
    });
    this.root.querySelector('#git-btn-quick-stash')?.addEventListener('click', async () => {
      try {
        const msg = (this.root.querySelector<HTMLTextAreaElement>('#git-quick-commit-msg')?.value || '').trim();
        const res = await gitClient.pushStash(msg, true);
        this.cb.onNotify(`Git: ${res.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify(`Stash failed: ${(err as Error).message}`);
      }
    });
    this.root.querySelector('#git-btn-commit-push')?.addEventListener('click', async () => {
      const msg = (this.root.querySelector<HTMLTextAreaElement>('#git-quick-commit-msg')?.value || '').trim();
      if (!msg) {
        this.cb.onNotify('Enter a commit message first.');
        return;
      }
      try {
        const hasStaged = st.status.stagedCount > 0;
        const cRes = await gitClient.runOperation('commit', { message: msg, all: !hasStaged });
        this.commitDraft = '';
        this.cb.onNotify(`Git: ${cRes.summary}`);
        const pRes = await gitClient.runOperation('push', {});
        this.cb.onNotify(`Git: ${pRes.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify(`Commit & Push failed: ${(err as Error).message}`);
      }
    });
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
        // Clear draft & input BEFORE runOperation triggers render(), restoring on failure
        this.commitDraft = '';
        if (msgInput) msgInput.value = '';
        const res = await gitClient.runOperation('commit', { message: msg });
        this.cb.onNotify(`Commit realizado: "${msg}" — ${res.summary}`);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.commitDraft = msg;
        if (msgInput) msgInput.value = msg;
        this.render(gitClient.get());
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

    // Close any open context menu when scrolling the sidebar
    this.root.querySelector('.git-scroll-body')?.addEventListener('scroll', () => this.closeContextMenu());

    // Folder collapse & context menu
    this.root.querySelectorAll<HTMLElement>('[data-git-dir]').forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.dataset.gitDir;
        if (!key) return;
        if (this.collapsedDirs.has(key)) this.collapsedDirs.delete(key);
        else this.collapsedDirs.add(key);
        this.render(gitClient.get());
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dirKey = row.dataset.gitDir || '';
        const folderPath = row.dataset.gitFolderPath || '';
        const staged = row.dataset.gitFolderStaged === '1';
        if (folderPath) {
          this.showFolderContextMenu(e.clientX, e.clientY, dirKey, folderPath, staged);
        }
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
      const deleted = row.dataset.gitDeleted === '1';
      const conflicted = row.dataset.gitConflicted === '1';

      row.addEventListener('click', (e) => {
        const actBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
        if (actBtn) {
          e.stopPropagation();
          const act = actBtn.dataset.act;
          if (act === 'merge' && wsPath && this.cb.onOpenMerge) {
            this.cb.onOpenMerge(wsPath);
          } else if (act === 'diff') {
            this.cb.onOpenDiff(repoPath, staged, wsPath || undefined);
          } else if (act === 'stage') {
            this.stageFiles([repoPath]);
          } else if (act === 'unstage') {
            this.unstageFiles([repoPath]);
          } else if (act === 'discard') {
            this.confirmDiscardFile(repoPath, untracked);
          }
          return;
        }
        if (conflicted && wsPath && this.cb.onOpenMerge) {
          this.cb.onOpenMerge(wsPath);
        } else if (wsPath) {
          this.cb.onOpenFile(wsPath);
        } else {
          this.cb.onOpenDiff(repoPath, staged, undefined);
        }
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.showFileContextMenu(e.clientX, e.clientY, { repoPath, wsPath, staged, untracked, deleted, conflicted });
      });
    });

    // Ghost Repo (Not Tracked Files) actions
    this.root.querySelector('#git-btn-ghost-snap-all')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const files = st.ghost?.files || [];
      const targets = files.filter((f) => f.status === 'new' || f.status === 'modified').map((f) => f.repoPath);
      if (targets.length === 0) return;
      try {
        const res = await gitClient.snapshotGhost(targets);
        this.cb.onNotify(`Ghost Repo: ${res.summary}`);
      } catch (err) {
        this.cb.onNotify(`Ghost snapshot failed: ${(err as Error).message}`);
      }
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-ghost-snap]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const repoPath = btn.dataset.ghostSnap;
        if (!repoPath) return;
        try {
          const res = await gitClient.snapshotGhost([repoPath], `Ghost snapshot: ${repoPath}`);
          this.cb.onNotify(`Ghost Repo: ${res.summary}`);
        } catch (err) {
          this.cb.onNotify(`Ghost snapshot failed: ${(err as Error).message}`);
        }
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-ghost-file]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const wsPath = row.dataset.ghostWs;
        if (wsPath) this.cb.onOpenFile(wsPath);
        else this.cb.onNotify('File is outside the opened subfolder.');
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
    this.root.querySelector('#git-btn-stash-push')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const msg = window.prompt('Stash message (optional):', '');
      if (msg === null) return;
      try {
        const res = await gitClient.pushStash(msg, true);
        this.cb.onNotify(res.summary);
        this.cb.onWorkspaceMutated();
      } catch (err) {
        this.cb.onNotify((err as Error).message);
      }
    });

    const openStashInspector = async (ref: string, message: string, date: string) => {
      const backdrop = document.getElementById('modal-backdrop');
      if (!backdrop) return;

      const close = () => {
        backdrop.classList.add('hidden');
        backdrop.innerHTML = '';
      };

      const renderDiffHtml = (diffText: string) => {
        if (!diffText.trim()) {
          return '<span style="color:var(--fg-dim)">No diff preview available for this file.</span>';
        }
        return diffText
          .split(/\r?\n/)
          .map((line) => {
            const safe = esc(line);
            if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
              return `<span style="color:var(--fg-muted);font-weight:600;display:block">${safe}</span>`;
            }
            if (line.startsWith('@@')) return `<span style="color:var(--accent);display:block">${safe}</span>`;
            if (line.startsWith('+')) return `<span style="color:#4ade80;background:rgba(74,222,128,0.08);display:block">${safe}</span>`;
            if (line.startsWith('-')) return `<span style="color:#f87171;background:rgba(248,113,113,0.08);display:block">${safe}</span>`;
            return `<span style="display:block">${safe}</span>`;
          })
          .join('');
      };

      backdrop.innerHTML = `
        <div class="modal-card" style="width:min(860px, 95vw)">
          <div class="modal-header">
            <span>Stash Details — <code>${esc(ref)}</code></span>
            <button type="button" class="icon-btn" id="stash-m-close">✕</button>
          </div>
          <div class="modal-body" style="color:var(--fg-muted);font-size:12px">Loading stash files and diff...</div>
        </div>
      `;
      backdrop.classList.remove('hidden');
      backdrop.querySelector('#stash-m-close')?.addEventListener('click', close);

      try {
        const detail = await gitClient.getStashDetail(ref);
        let selectedPath = detail.files[0]?.path || '';

        const renderInspector = () => {
          const activeFile = detail.files.find((f) => f.path === selectedPath) || detail.files[0];
          const filesHtml = detail.files.length
            ? detail.files
                .map(
                  (f) => `
                    <div class="git-commit-row" data-stash-file-select="${esc(f.path)}" style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;${f.path === selectedPath ? 'border-color:var(--accent);background:rgba(97,175,239,0.09)' : ''}">
                      <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1">
                        <code style="font-size:10.5px;color:var(--accent)">${esc(f.status)}</code>
                        <span style="font-family:var(--font-mono);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(f.path)}">${esc(f.path)}</span>
                      </div>
                      <button type="button" class="btn" data-stash-apply-file="${esc(f.path)}" style="height:22px;padding:0 8px;font-size:11px" title="Apply only this file from ${esc(ref)} (git checkout ${esc(ref)} -- file)">Apply File</button>
                    </div>
                  `,
                )
                .join('')
            : '<div style="font-size:12px;color:var(--fg-dim);padding:8px">No files found in this stash.</div>';

          backdrop.innerHTML = `
            <div class="modal-card" style="width:min(920px, 95vw);max-height:88vh;display:flex;flex-direction:column">
              <div class="modal-header">
                <div style="display:flex;align-items:center;gap:8px;min-width:0">
                  <code class="git-commit-hash">${esc(ref)}</code>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(message)}</span>
                  <span style="font-size:11px;color:var(--fg-dim)">${esc(date)}</span>
                </div>
                <button type="button" class="icon-btn" id="stash-m-close">✕</button>
              </div>
              <div class="modal-body" style="display:flex;flex-direction:column;gap:10px;overflow:hidden">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                  <span style="font-size:11.5px;color:var(--fg-muted)">${detail.files.length} file(s) &bull; Click a file to preview diff or use <strong>Apply File</strong> to restore a single file.</span>
                  <div style="display:flex;gap:6px">
                    <button type="button" class="btn" id="stash-m-apply-all">Apply All</button>
                    <button type="button" class="btn btn-primary" id="stash-m-pop-all">Pop All</button>
                    <button type="button" class="btn" id="stash-m-drop" style="color:#f87171">Drop</button>
                  </div>
                </div>
                <div style="display:grid;grid-template-columns:minmax(220px, 310px) 1fr;gap:10px;min-height:320px;max-height:58vh;overflow:hidden">
                  <div style="overflow:auto;border:1px solid var(--border);border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:4px">
                    ${filesHtml}
                  </div>
                  <pre style="margin:0;overflow:auto;border:1px solid var(--border);border-radius:6px;padding:10px;background:var(--bg-app);font-family:var(--font-mono);font-size:11.5px;line-height:1.45;white-space:pre">${renderDiffHtml(activeFile?.diff || detail.fullDiff)}</pre>
                </div>
              </div>
              <div class="modal-footer">
                <span style="font-size:11px;color:var(--fg-dim)">Note: Git supports single-file Apply; Pop always applies &amp; removes the entire stash.</span>
                <button type="button" class="btn" id="stash-m-done">Close</button>
              </div>
            </div>
          `;

          backdrop.querySelector('#stash-m-close')?.addEventListener('click', close);
          backdrop.querySelector('#stash-m-done')?.addEventListener('click', close);
          backdrop.querySelector('#stash-m-apply-all')?.addEventListener('click', async () => {
            try {
              const res = await gitClient.applyStash(ref);
              this.cb.onNotify(res.summary);
              this.cb.onWorkspaceMutated();
              close();
            } catch (err) {
              this.cb.onNotify((err as Error).message);
            }
          });
          backdrop.querySelector('#stash-m-pop-all')?.addEventListener('click', async () => {
            try {
              const res = await gitClient.popStash(ref);
              this.cb.onNotify(res.summary);
              this.cb.onWorkspaceMutated();
              close();
            } catch (err) {
              this.cb.onNotify((err as Error).message);
            }
          });
          backdrop.querySelector('#stash-m-drop')?.addEventListener('click', async () => {
            if (!window.confirm(`Drop ${ref}?`)) return;
            try {
              const res = await gitClient.dropStash(ref);
              this.cb.onNotify(res.summary);
              close();
            } catch (err) {
              this.cb.onNotify((err as Error).message);
            }
          });
          backdrop.querySelectorAll<HTMLElement>('[data-stash-file-select]').forEach((row) => {
            row.addEventListener('click', () => {
              selectedPath = row.dataset.stashFileSelect || '';
              renderInspector();
            });
          });
          backdrop.querySelectorAll<HTMLButtonElement>('[data-stash-apply-file]').forEach((btn) => {
            btn.addEventListener('click', async (ev) => {
              ev.stopPropagation();
              const fp = btn.dataset.stashApplyFile || '';
              try {
                const res = await gitClient.applyStashFile(ref, fp);
                this.cb.onNotify(res.summary);
                this.cb.onWorkspaceMutated();
              } catch (err) {
                this.cb.onNotify((err as Error).message);
              }
            });
          });
        };

        renderInspector();
      } catch (err) {
        this.cb.onNotify((err as Error).message);
        close();
      }
    };

    this.root.querySelectorAll<HTMLElement>('.git-stash-row').forEach((row) => {
      const ref = row.dataset.stashRef || 'stash@{0}';
      const msg = row.dataset.stashMsg || ref;
      const dt = row.dataset.stashDate || '';

      row.addEventListener('click', () => {
        void openStashInspector(ref, msg, dt);
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        document.querySelectorAll('.eddy-stash-ctx-menu').forEach((el) => el.remove());

        const menu = document.createElement('div');
        menu.className = 'context-menu eddy-stash-ctx-menu';
        menu.style.left = `${Math.min(e.clientX, window.innerWidth - 220)}px`;
        menu.style.top = `${Math.min(e.clientY, window.innerHeight - 170)}px`;

        const addItem = (label: string, onClick: () => void, danger = false) => {
          const btn = document.createElement('button');
          btn.textContent = label;
          if (danger) btn.className = 'danger';
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            menu.remove();
            onClick();
          });
          menu.appendChild(btn);
        };

        addItem('View Details (Files & Diff)', () => void openStashInspector(ref, msg, dt));
        addItem('Apply Stash', async () => {
          try {
            const res = await gitClient.applyStash(ref);
            this.cb.onNotify(res.summary);
            this.cb.onWorkspaceMutated();
          } catch (err) {
            this.cb.onNotify((err as Error).message);
          }
        });
        addItem('Pop Stash', async () => {
          try {
            const res = await gitClient.popStash(ref);
            this.cb.onNotify(res.summary);
            this.cb.onWorkspaceMutated();
          } catch (err) {
            this.cb.onNotify((err as Error).message);
          }
        });
        const sep = document.createElement('div');
        sep.className = 'context-menu-sep';
        menu.appendChild(sep);
        addItem(
          'Drop Stash',
          async () => {
            if (!window.confirm(`Drop ${ref}?`)) return;
            try {
              const res = await gitClient.dropStash(ref);
              this.cb.onNotify(res.summary);
            } catch (err) {
              this.cb.onNotify((err as Error).message);
            }
          },
          true,
        );

        document.body.appendChild(menu);
        const dismiss = () => {
          menu.remove();
          document.removeEventListener('click', dismiss);
        };
        window.setTimeout(() => document.addEventListener('click', dismiss), 0);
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

  private stageFiles(repoPaths: string[]) {
    if (repoPaths.length === 0) return;
    void gitClient
      .runOperation('add', { mode: 'files', paths: repoPaths })
      .then((r) => this.cb.onNotify(`Git: ${r.summary}`))
      .catch((err) => this.cb.onNotify((err as Error).message));
  }

  private unstageFiles(repoPaths: string[]) {
    if (repoPaths.length === 0) return;
    void gitClient
      .runOperation('add', { mode: 'unstage', paths: repoPaths })
      .then((r) => this.cb.onNotify(`Git: ${r.summary}`))
      .catch((err) => this.cb.onNotify((err as Error).message));
  }

  private confirmDiscardFile(repoPath: string, untracked: boolean) {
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

  private showFileContextMenu(
    x: number,
    y: number,
    info: { repoPath: string; wsPath: string; staged: boolean; untracked: boolean; deleted: boolean; conflicted?: boolean },
  ) {
    const { repoPath, wsPath, staged, untracked, deleted, conflicted } = info;
    const displayPath = wsPath || repoPath;

    this.openContextMenu(x, y, (addItem, addSep) => {
      if (conflicted && wsPath) {
        const localBranch = gitClient.get().status?.branch || 'HEAD';
        if (this.cb.onOpenMerge) {
          addItem('gitMerge', 'Resolver Merge (Lado a Lado)', () => this.cb.onOpenMerge!(wsPath));
        }
        if (this.cb.onQuickAcceptMerge) {
          addItem('check', `Aceitar alteração da branch ${localBranch} (local)`, () =>
            this.cb.onQuickAcceptMerge!(wsPath, 'x'),
          );
          addItem('check', 'Aceitar alteração da branch incoming (remota)', () =>
            this.cb.onQuickAcceptMerge!(wsPath, 'y'),
          );
        }
        addSep();
      }
      addItem('fileDiff', 'Open Diff', () => {
        this.cb.onOpenDiff(repoPath, staged, wsPath || undefined);
      });
      if (wsPath && !deleted) {
        addItem('fileCode', 'Open File', () => {
          this.cb.onOpenFile(wsPath);
        });
      }

      addSep();

      if (staged) {
        addItem('minus', 'Unstage Changes', () => this.unstageFiles([repoPath]));
      } else {
        addItem('plus', 'Stage Changes', () => this.stageFiles([repoPath]));
        addItem(
          untracked ? 'trash' : 'rotateCcw',
          untracked ? 'Delete Untracked File' : 'Discard Changes',
          () => this.confirmDiscardFile(repoPath, untracked),
          true,
        );
      }

      addSep();

      addItem('copy', 'Copy Relative Path', () => {
        void navigator.clipboard.writeText(displayPath);
        this.cb.onNotify(`Copied: ${displayPath}`);
      });
      if (wsPath && wsPath !== repoPath) {
        addItem('copy', 'Copy Repo Path', () => {
          void navigator.clipboard.writeText(repoPath);
          this.cb.onNotify(`Copied: ${repoPath}`);
        });
      }
      if (wsPath) {
        addItem('folderExternal', 'Open Containing Folder', async () => {
          try {
            await api.revealInFolder(wsPath);
          } catch (err) {
            this.cb.onNotify((err as Error).message);
          }
        });
      }
    });
  }

  private showFolderContextMenu(
    x: number,
    y: number,
    dirKey: string,
    folderPath: string,
    staged: boolean,
  ) {
    const { staged: stagedList, changes: changesList, useRepoPath } = this.lastSectionFiles;
    const pool = staged ? stagedList : changesList;
    const prefix = `${folderPath}/`;
    const folderFiles = pool.filter((f) => {
      const p = useRepoPath ? f.repoPath : f.workspacePath || f.path;
      return p.startsWith(prefix);
    });
    const repoPaths = folderFiles.map((f) => f.repoPath);
    const collapsed = this.collapsedDirs.has(dirKey);

    // Derive workspace-relative folder path if any file inside is in workspace
    let wsFolderPath: string | null = null;
    if (!useRepoPath) {
      wsFolderPath = folderPath;
    } else {
      const inWsFile = folderFiles.find((f) => f.inWorkspace && f.workspacePath);
      if (inWsFile && inWsFile.workspacePath) {
        const subPrefix = gitClient.get().status.workspaceSubpath;
        if (subPrefix && folderPath.startsWith(`${subPrefix}/`)) {
          wsFolderPath = folderPath.slice(subPrefix.length + 1);
        } else if (subPrefix && folderPath === subPrefix) {
          wsFolderPath = '';
        }
      }
    }

    this.openContextMenu(x, y, (addItem, addSep) => {
      if (repoPaths.length > 0) {
        if (staged) {
          addItem('minus', `Unstage All in Folder (${repoPaths.length})`, () => this.unstageFiles(repoPaths));
        } else {
          addItem('plus', `Stage All in Folder (${repoPaths.length})`, () => this.stageFiles(repoPaths));
          addItem(
            'rotateCcw',
            `Discard All in Folder (${repoPaths.length})`,
            async () => {
              const ok = window.confirm(
                `Discard all uncommitted changes (and delete untracked files) for ${folderFiles.length} file(s) inside "${folderPath}"?`,
              );
              if (!ok) return;
              let failed = 0;
              for (const f of folderFiles) {
                try {
                  await gitClient.discardFile(f.repoPath, f.untracked);
                } catch {
                  failed++;
                }
              }
              this.cb.onWorkspaceMutated();
              this.cb.onNotify(
                failed > 0
                  ? `Git: Discarded ${folderFiles.length - failed}/${folderFiles.length} file(s) in ${folderPath}`
                  : `Git: Discarded ${folderFiles.length} file(s) in ${folderPath}`,
              );
            },
            true,
          );
        }
        addSep();
      }

      addItem(collapsed ? 'chevronDown' : 'chevronRight', collapsed ? 'Expand Folder' : 'Collapse Folder', () => {
        if (this.collapsedDirs.has(dirKey)) this.collapsedDirs.delete(dirKey);
        else this.collapsedDirs.add(dirKey);
        this.render(gitClient.get());
      });

      addItem('copy', 'Copy Folder Path', () => {
        void navigator.clipboard.writeText(folderPath);
        this.cb.onNotify(`Copied: ${folderPath}`);
      });

      if (wsFolderPath !== null) {
        addItem('folderExternal', 'Open Containing Folder', async () => {
          try {
            await api.revealInFolder(wsFolderPath!);
          } catch (err) {
            this.cb.onNotify((err as Error).message);
          }
        });
      }
    });
  }

  private renderGhostSection(st: GitStoreState): string {
    if (store.get().config?.git?.ghostRepoEnabled === false) return '';
    const ghost = st.ghost;
    const files = ghost?.files || [];
    const commits = ghost?.commits || [];
    const pendingCount = files.filter((f) => f.status === 'new' || f.status === 'modified').length;

    const filesHtml =
      files.length === 0
        ? '<div class="git-empty-inline">Nenhum arquivo não rastreado encontrado.</div>'
        : files
            .map((f) => {
              const badgeCls =
                f.status === 'new'
                  ? 'ghost-new'
                  : f.status === 'modified'
                    ? 'ghost-mod'
                    : f.status === 'deleted'
                      ? 'ghost-del'
                      : 'ghost-sync';
              const badgeLabel =
                f.status === 'new' ? 'NEW' : f.status === 'modified' ? 'MOD' : f.status === 'deleted' ? 'DEL' : 'SYNC';
              return `
                <div class="git-file-row" data-ghost-file="${esc(f.repoPath)}" data-ghost-ws="${esc(f.workspacePath || '')}" title="${esc(f.path)}">
                  <span class="git-file-name">${esc(f.path)}</span>
                  <span class="ghost-badge ${badgeCls}">${badgeLabel}</span>
                  ${
                    f.existsOnDisk && (f.status === 'new' || f.status === 'modified')
                      ? `<button type="button" class="git-mini-icon-btn" data-ghost-snap="${esc(f.repoPath)}" title="Versionar no Ghost Repo">${iconSvg('gitCommit', 11)}</button>`
                      : ''
                  }
                </div>
              `;
            })
            .join('');

    const historyHtml =
      commits.length === 0
        ? ''
        : `
          <div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--border)">
            <div style="font-size:10.5px;font-weight:700;color:var(--fg-muted);padding:0 6px 4px;text-transform:uppercase">
              Ghost Snapshots (${commits.length})
            </div>
            ${commits
              .slice(0, 8)
              .map(
                (c) => `
              <div class="git-commit-row" title="${esc(`${c.hash}\n${c.subject} (${c.relativeDate})`)}">
                <div class="git-commit-top">
                  <code class="git-commit-hash">${esc(c.shortHash)}</code>
                  <span class="git-commit-subj">${esc(c.subject)}</span>
                </div>
                <div class="git-commit-meta"><span>${esc(c.relativeDate)}</span></div>
              </div>`,
              )
              .join('')}
          </div>
        `;

    return `
      <div class="git-section">
        <div class="git-section-hdr" data-git-sec="notTracked">
          <span>${this.collapsedSections.notTracked ? '▸' : '▾'} Not Tracked Files (Ghost Repo)</span>
          <span class="git-sec-actions">
            <span class="git-count-pill">${files.length}</span>
            ${
              pendingCount > 0
                ? `<button type="button" class="git-mini-icon-btn" id="git-btn-ghost-snap-all" title="Snapshot all untracked files into Ghost Repo">${iconSvg('gitCommit', 12)}</button>`
                : ''
            }
          </span>
        </div>
        <div class="git-section-body ${this.collapsedSections.notTracked ? 'hidden' : ''}">
          ${filesHtml}
          ${historyHtml}
        </div>
      </div>
    `;
  }
}
