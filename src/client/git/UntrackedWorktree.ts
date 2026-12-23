import type { GhostFileInfo, GhostTrackedFileStatus } from '../../shared/gitTypes.js';
import { detectLanguage } from '../editor/languages.js';
import { fileTypeIcon, iconSvg } from '../icons.js';
import { store } from '../state.js';
import { gitClient, type GitStoreState } from './gitClient.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface WorktreeDirNode {
  name: string;
  relPath: string;
  dirs: Map<string, WorktreeDirNode>;
  files: GhostFileInfo[];
}

function buildWorktree(files: GhostFileInfo[]): WorktreeDirNode {
  const root: WorktreeDirNode = { name: '', relPath: '', dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean);
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      const nextRel = cur.relPath ? `${cur.relPath}/${seg}` : seg;
      let child = cur.dirs.get(seg);
      if (!child) {
        child = { name: seg, relPath: nextRel, dirs: new Map(), files: [] };
        cur.dirs.set(seg, child);
      }
      cur = child;
    }
    cur.files.push(f);
  }
  return root;
}

function ghostStatusMeta(status: GhostTrackedFileStatus): { label: string; cls: string; title: string } {
  switch (status) {
    case 'new':
      return { label: 'NEW', cls: 'ghost-new', title: 'Not yet snapshotted in Ghost Repo' };
    case 'modified':
      return { label: 'MOD', cls: 'ghost-mod', title: 'Modified since last Ghost Repo snapshot' };
    case 'deleted':
      return { label: 'DEL', cls: 'ghost-del', title: 'Deleted from disk (tracked in Ghost Repo)' };
    default:
      return { label: 'SYNC', cls: 'ghost-sync', title: 'Synced with Ghost Repo' };
  }
}

export interface UntrackedWorktreeCallbacks {
  onOpenFile: (workspacePath: string) => void;
  onNotify: (msg: string) => void;
}

/**
 * Untracked Worktree:
 * Displays a dedicated hierarchical worktree of "Not Tracked" files (outside main Git history)
 * backed by Eddy's isolated Ghost Repository (~/.eddy/ghost-repos/<hash>).
 */
export class UntrackedWorktree {
  private root: HTMLElement;
  private cb: UntrackedWorktreeCallbacks;
  private collapsed = false;
  private collapsedDirs = new Set<string>();

  constructor(root: HTMLElement, callbacks: UntrackedWorktreeCallbacks) {
    this.root = root;
    this.cb = callbacks;
    gitClient.subscribe((st) => this.render(st));
    this.render(gitClient.get());
  }

  private render(st: GitStoreState) {
    const cfgGit = store.get().config?.git;
    const enabled = cfgGit?.ghostRepoEnabled !== false && cfgGit?.showUntrackedWorktree !== false;
    const ghost = st.ghost;
    const files = ghost?.files || [];
    if (!enabled || files.length === 0) {
      this.root.style.display = 'none';
      return;
    }
    this.root.style.display = '';
    const pendingCount = files.filter((f) => f.status === 'new' || f.status === 'modified').length;

    const treeHtml =
      files.length === 0
        ? '<div class="untracked-wt-empty">No untracked files.</div>'
        : this.renderDirChildren(buildWorktree(files), 0);

    this.root.innerHTML = `
      <div class="untracked-wt-panel ${this.collapsed ? 'collapsed' : ''}">
        <div class="untracked-wt-header" id="untracked-wt-toggle" title="Untracked Worktree (Ghost Repository — does not interfere with main Git)">
          <span class="untracked-wt-chevron">${this.collapsed ? iconSvg('chevronRight', 12) : iconSvg('chevronDown', 12)}</span>
          <span class="untracked-wt-title">Untracked Worktree</span>
          <span class="git-count-pill">${files.length}</span>
          <span class="untracked-wt-actions">
            <button type="button" class="git-mini-icon-btn" id="untracked-wt-snap-all" title="Snapshot all untracked files into Ghost Repo" ${pendingCount === 0 ? 'disabled' : ''}>${iconSvg('gitCommit', 12)}</button>
            <button type="button" class="git-mini-icon-btn" id="untracked-wt-refresh" title="Refresh Untracked Worktree">${iconSvg('refresh', 12)}</button>
          </span>
        </div>
        <div class="untracked-wt-body ${this.collapsed ? 'hidden' : ''}">
          ${treeHtml}
        </div>
      </div>
    `;

    this.root.querySelector('#untracked-wt-toggle')?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      this.collapsed = !this.collapsed;
      this.render(gitClient.get());
    });

    this.root.querySelector('#untracked-wt-refresh')?.addEventListener('click', () => {
      void gitClient.refreshGhost();
    });

    this.root.querySelector('#untracked-wt-snap-all')?.addEventListener('click', async () => {
      const targets = files
        .filter((f) => f.status === 'new' || f.status === 'modified')
        .map((f) => f.repoPath);
      if (targets.length === 0) return;
      try {
        const res = await gitClient.snapshotGhost(targets);
        this.cb.onNotify(`Ghost Repo: ${res.summary}`);
      } catch (err) {
        this.cb.onNotify(`Ghost snapshot failed: ${(err as Error).message}`);
      }
    });

    this.root.querySelectorAll<HTMLElement>('[data-uwt-dir]').forEach((row) => {
      row.addEventListener('click', () => {
        const dir = row.dataset.uwtDir;
        if (!dir) return;
        if (this.collapsedDirs.has(dir)) this.collapsedDirs.delete(dir);
        else this.collapsedDirs.add(dir);
        this.render(gitClient.get());
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-uwt-file]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const wsPath = row.dataset.uwtWs;
        if (wsPath) {
          this.cb.onOpenFile(wsPath);
        } else {
          this.cb.onNotify('This untracked file is outside the currently opened subfolder.');
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-uwt-snap]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const repoPath = btn.dataset.uwtSnap;
        if (!repoPath) return;
        try {
          const res = await gitClient.snapshotGhost([repoPath], `Ghost snapshot: ${repoPath}`);
          this.cb.onNotify(`Ghost Repo: ${res.summary}`);
        } catch (err) {
          this.cb.onNotify(`Ghost snapshot failed: ${(err as Error).message}`);
        }
      });
    });
  }

  private renderDirChildren(node: WorktreeDirNode, depth: number): string {
    const dirs = Array.from(node.dirs.values()).sort((a, b) => a.name.localeCompare(b.name));
    const files = [...node.files].sort((a, b) => a.path.localeCompare(b.path));
    const pad = 8 + depth * 12;

    const dirsHtml = dirs
      .map((d) => {
        const isCollapsed = this.collapsedDirs.has(d.relPath);
        return `
          <div class="untracked-wt-dir" data-uwt-dir="${esc(d.relPath)}" style="padding-left:${pad}px">
            <span>${isCollapsed ? iconSvg('chevronRight', 11) : iconSvg('chevronDown', 11)}</span>
            <span class="untracked-wt-folder-icon">${iconSvg(isCollapsed ? 'folder' : 'folderOpen', 13)}</span>
            <span class="untracked-wt-name">${esc(d.name)}</span>
          </div>
          ${isCollapsed ? '' : this.renderDirChildren(d, depth + 1)}
        `;
      })
      .join('');

    const filesHtml = files
      .map((f) => {
        const name = f.path.split('/').pop() || f.path;
        const lang = detectLanguage(name);
        const fi = fileTypeIcon(name, lang.id, lang.color, 13);
        const meta = ghostStatusMeta(f.status);
        return `
          <div class="untracked-wt-file" data-uwt-file="${esc(f.repoPath)}" data-uwt-ws="${esc(f.workspacePath || '')}" style="padding-left:${pad + 14}px" title="${esc(f.path)} — ${esc(meta.title)}">
            <span class="untracked-wt-file-icon" style="color:${fi.color}">${fi.html}</span>
            <span class="untracked-wt-name">${esc(name)}</span>
            <span class="ghost-badge ${meta.cls}" title="${esc(meta.title)}">${meta.label}</span>
            ${
              f.existsOnDisk && (f.status === 'new' || f.status === 'modified')
                ? `<button type="button" class="git-mini-icon-btn uwt-snap-btn" data-uwt-snap="${esc(f.repoPath)}" title="Versionar no Ghost Repo">${iconSvg('gitCommit', 11)}</button>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    return dirsHtml + filesHtml;
  }
}
