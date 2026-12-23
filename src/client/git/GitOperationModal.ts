import type { GitOperationKind, GitOperationResult } from '../../shared/gitTypes.js';
import { iconSvg } from '../icons.js';
import { gitClient } from './gitClient.js';
import {
  parseUnifiedDiff,
  renderGitHubDiffHtml,
  renderGitHubDiffStats,
  type GitDiffViewMode,
  type ParsedUnifiedDiff,
} from './gitDiffRenderer.js';
import { getGitOperationMeta } from './gitOperationsMeta.js';

const DIFF_VIEW_MODE_KEY = 'eddy_git_diff_view_mode';

function loadSavedDiffMode(): GitDiffViewMode {
  try {
    return window.localStorage.getItem(DIFF_VIEW_MODE_KEY) === 'unified' ? 'unified' : 'split';
  } catch {
    return 'split';
  }
}

function saveDiffMode(mode: GitDiffViewMode) {
  try {
    window.localStorage.setItem(DIFF_VIEW_MODE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface GitModalCallbacks {
  onOpenFile: (path: string) => void;
  onNotify: (msg: string) => void;
  onWorkspaceMutated: () => void;
}

export class GitModals {
  private backdrop: HTMLElement;
  private cb: GitModalCallbacks;
  private isOpen = false;

  constructor(backdrop: HTMLElement, callbacks: GitModalCallbacks) {
    this.backdrop = backdrop;
    this.cb = callbacks;
  }

  public close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdrop.classList.add('hidden');
    this.backdrop.innerHTML = '';
  }

  private mountModal(cardHtml: string, widthClass = 'git-modal-card'): HTMLElement {
    this.isOpen = true;
    this.backdrop.innerHTML = `<div class="modal-card ${widthClass}" role="dialog">${cardHtml}</div>`;
    this.backdrop.classList.remove('hidden');

    const onBackdropClick = (e: MouseEvent) => {
      if (e.target === this.backdrop) {
        this.backdrop.removeEventListener('click', onBackdropClick);
        this.close();
      }
    };
    this.backdrop.addEventListener('click', onBackdropClick);

    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isOpen) {
        window.removeEventListener('keydown', onEsc);
        this.close();
      }
    };
    window.addEventListener('keydown', onEsc);

    const card = this.backdrop.querySelector<HTMLElement>('.modal-card')!;
    card.querySelectorAll('[data-git-close]').forEach((el) => el.addEventListener('click', () => this.close()));
    return card;
  }

  public async openOperation(op: GitOperationKind, preset?: Record<string, string | number | boolean>) {
    // Only block on refresh if branches/commits haven't been loaded yet — otherwise open instantly!
    const existing = gitClient.get();
    if (!existing.status.isRepo || (existing.branches.length === 0 && existing.commits.length === 0)) {
      await gitClient.refreshAll().catch(() => {});
    }
    const st = gitClient.get();
    const meta = getGitOperationMeta(op);
    const localBranches = st.branches.filter((b) => !b.isRemote);
    const allBranches = st.branches;
    const otherBranches = allBranches.filter((b) => !b.current);
    const remotes = st.remotes.length > 0 ? st.remotes : ['origin'];
    const commits = st.commits;
    const status = st.status;

    const branchOptions = (list: typeof allBranches, selected?: string) => {
      const localList = list.filter((b) => !b.isRemote);
      const remoteList = list.filter((b) => b.isRemote);
      const localOpts = localList
        .map(
          (b) =>
            `<option value="${esc(b.name)}" ${b.name === selected ? 'selected' : ''}>${esc(b.name)}${b.current ? ' (current)' : ''}</option>`,
        )
        .join('');
      const remoteOpts = remoteList
        .map(
          (b) =>
            `<option value="${esc(b.name)}" ${b.name === selected ? 'selected' : ''}>${esc(b.name)}</option>`,
        )
        .join('');
      if (!remoteOpts) return localOpts;
      if (!localOpts) return remoteOpts;
      return `<optgroup label="Local Branches">${localOpts}</optgroup><optgroup label="Remote Branches">${remoteOpts}</optgroup>`;
    };

    const commitOptions = (selected?: string) =>
      commits
        .map(
          (c) =>
            `<option value="${esc(c.hash)}" ${c.hash === selected || c.shortHash === selected ? 'selected' : ''}>${esc(c.shortHash)} — ${esc(c.subject.slice(0, 72))} (${esc(c.relativeDate)})</option>`,
        )
        .join('');

    const remoteOptions = remotes.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('');

    let formHtml = '';
    if (op === 'add') {
      const filesList = status.files
        .map(
          (f) => `
          <label class="git-file-check">
            <input type="checkbox" name="add-file" value="${esc(f.repoPath)}" ${!f.staged ? 'checked' : ''} />
            <span class="git-code-badge code-${f.displayCode === '?' ? 'U' : f.displayCode}">${esc(f.displayCode)}</span>
            <span class="git-file-check-path">${esc(f.repoPath)}</span>
          </label>`,
        )
        .join('');

      formHtml = `
        <div class="git-form-group">
          <label>Stage Scope</label>
          <select id="git-op-add-mode" class="git-input">
            <option value="all" selected>All changes — tracked & untracked (git add -A)</option>
            <option value="tracked">Tracked files only — modified & deleted (git add -u)</option>
            <option value="files">Selected files only</option>
            <option value="unstage">Unstage files from index (git reset HEAD)</option>
          </select>
        </div>
        ${
          status.isSubdirectory
            ? `<div class="git-form-group">
                <label>Monorepo Target Scope</label>
                <select id="git-op-add-scope" class="git-input">
                  <option value="workspace" ${st.repoScope === 'workspace' ? 'selected' : ''}>Current folder only (${esc(status.workspaceSubpath || '.')})</option>
                  <option value="repo" ${st.repoScope === 'repo' ? 'selected' : ''}>Entire repository (${esc(status.repoName || 'repo')})</option>
                </select>
              </div>`
            : ''
        }
        <div class="git-form-group hidden" id="git-op-add-files-wrap">
          <label>Files (${status.files.length})</label>
          <div class="git-files-checklist">${filesList || '<div class="git-empty-inline">Working tree is clean.</div>'}</div>
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Allow adding otherwise ignored files (-f)">
            <input type="checkbox" id="git-op-add-force" />
            <span>Force add ignored files (<code>-f</code>)</span>
          </label>
          <label class="git-check-row" title="Record path only without content (-N)">
            <input type="checkbox" id="git-op-add-intent" />
            <span>Intent to add only (<code>-N</code>)</span>
          </label>
        </div>
      `;
    } else if (op === 'commit') {
      const presetMsg = typeof preset?.message === 'string' ? preset.message : '';
      formHtml = `
        <div class="git-form-group">
          <label>Commit Summary (required)</label>
          <input type="text" id="git-op-commit-msg" class="git-input" value="${esc(presetMsg)}" placeholder="feat(scope): short summary of changes" />
        </div>
        <div class="git-form-group">
          <label>Extended Description (optional)</label>
          <textarea id="git-op-commit-body" class="git-input git-textarea" rows="3" placeholder="Explain why this change is needed..."></textarea>
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Automatically stage all modified and deleted tracked files before committing (-a)">
            <input type="checkbox" id="git-op-commit-all" ${status.stagedCount === 0 && status.unstagedCount > 0 ? 'checked' : ''} />
            <span>Stage all tracked changes (<code>-a</code>)</span>
          </label>
          <label class="git-check-row" title="Add Signed-off-by trailer (-s)">
            <input type="checkbox" id="git-op-commit-signoff" />
            <span>Add Signed-off-by trailer (<code>-s</code>)</span>
          </label>
          <label class="git-check-row" title="Allow creating a commit with no file changes (--allow-empty)">
            <input type="checkbox" id="git-op-commit-empty" />
            <span>Allow empty commit (<code>--allow-empty</code>)</span>
          </label>
          <label class="git-check-row" title="Bypass pre-commit and commit-msg Git hooks (--no-verify)">
            <input type="checkbox" id="git-op-commit-noverify" />
            <span>Skip Git hooks (<code>--no-verify</code>)</span>
          </label>
        </div>
      `;
    } else if (op === 'amend') {
      const lastSubject = status.lastCommit?.subject || '';
      const lastBody = status.lastCommit?.body || '';
      formHtml = `
        <div class="git-info-banner">
          Latest commit: <code>${esc(status.lastCommit?.shortHash || 'HEAD')}</code> — ${esc(lastSubject || '(none)')}
        </div>
        <div class="git-check-grid" style="margin-bottom:8px">
          <label class="git-check-row" title="Keep the existing commit message unchanged (--no-edit)">
            <input type="checkbox" id="git-op-amend-noedit" />
            <span>Keep existing commit message (<code>--no-edit</code>)</span>
          </label>
        </div>
        <div class="git-form-group" id="git-op-amend-msg-wrap">
          <label>Revised Commit Summary</label>
          <input type="text" id="git-op-amend-msg" class="git-input" value="${esc(lastSubject)}" />
          <label style="margin-top:8px">Revised Body (optional)</label>
          <textarea id="git-op-amend-body" class="git-input git-textarea" rows="3">${esc(lastBody)}</textarea>
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Include all modified/deleted tracked files (-a)">
            <input type="checkbox" id="git-op-amend-all" ${status.stagedCount === 0 && status.unstagedCount > 0 ? 'checked' : ''} />
            <span>Stage all tracked changes (<code>-a</code>)</span>
          </label>
          <label class="git-check-row" title="Update author timestamp/identity to current user (--reset-author)">
            <input type="checkbox" id="git-op-amend-author" />
            <span>Reset author & timestamp (<code>--reset-author</code>)</span>
          </label>
          <label class="git-check-row" title="Skip pre-commit hooks (--no-verify)">
            <input type="checkbox" id="git-op-amend-noverify" />
            <span>Skip Git hooks (<code>--no-verify</code>)</span>
          </label>
        </div>
      `;
    } else if (op === 'pull') {
      formHtml = `
        <div class="git-form-row-2">
          <div class="git-form-group">
            <label>Remote</label>
            <select id="git-op-pull-remote" class="git-input">${remoteOptions}</select>
          </div>
          <div class="git-form-group">
            <label>Branch (blank = tracked upstream)</label>
            <input type="text" id="git-op-pull-branch" class="git-input" value="${esc(status.branch)}" placeholder="${esc(status.branch || 'main')}" />
          </div>
        </div>
        <div class="git-form-group">
          <label>Integration Strategy</label>
          <select id="git-op-pull-strategy" class="git-input">
            <option value="default" selected>Default (repository pull.rebase setting)</option>
            <option value="rebase">Rebase local commits on top (--rebase)</option>
            <option value="ff-only">Fast-forward only — fail if diverged (--ff-only)</option>
            <option value="no-ff">Always create merge commit (--no-ff)</option>
          </select>
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Automatically stash uncommitted changes before pull and pop after (--autostash)">
            <input type="checkbox" id="git-op-pull-autostash" />
            <span>Auto-stash local changes (<code>--autostash</code>)</span>
          </label>
          <label class="git-check-row" title="Remove obsolete remote-tracking branches (--prune)">
            <input type="checkbox" id="git-op-pull-prune" checked />
            <span>Prune deleted remote branches (<code>--prune</code>)</span>
          </label>
          <label class="git-check-row" title="Fetch all tags from remote (--tags)">
            <input type="checkbox" id="git-op-pull-tags" />
            <span>Fetch tags (<code>--tags</code>)</span>
          </label>
        </div>
      `;
    } else if (op === 'push') {
      formHtml = `
        <div class="git-form-row-2">
          <div class="git-form-group">
            <label>Remote</label>
            <select id="git-op-push-remote" class="git-input">${remoteOptions}</select>
          </div>
          <div class="git-form-group">
            <label>Branch</label>
            <input type="text" id="git-op-push-branch" class="git-input" value="${esc(status.branch)}" />
          </div>
        </div>
        <div class="git-form-group">
          <label>Force Push Mode</label>
          <select id="git-op-push-force" class="git-input">
            <option value="none" selected>Normal push (safe — rejects non-fast-forward)</option>
            <option value="force-with-lease">Safe force push (--force-with-lease — recommended after rebase/amend)</option>
            <option value="force">Force push (--force — overwrites remote history!)</option>
          </select>
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Set upstream tracking reference for this branch (-u)">
            <input type="checkbox" id="git-op-push-upstream" ${!status.upstream ? 'checked' : ''} />
            <span>Set upstream tracking (<code>-u</code>)</span>
          </label>
          <label class="git-check-row" title="Push annotated tags reachable from pushed commits (--follow-tags)">
            <input type="checkbox" id="git-op-push-followtags" checked />
            <span>Push annotated tags (<code>--follow-tags</code>)</span>
          </label>
          <label class="git-check-row" title="Push all local tags (--tags)">
            <input type="checkbox" id="git-op-push-alltags" />
            <span>Push all tags (<code>--tags</code>)</span>
          </label>
        </div>
      `;
    } else if (op === 'merge') {
      formHtml = `
        ${
          status.inMerge
            ? `<div class="git-warn-banner">A merge is currently in progress. Resolve conflicts and click Continue, or Abort below.</div>`
            : ''
        }
        <div class="git-form-group">
          <label>Source Branch to Merge into <code>${esc(status.branch)}</code></label>
          <select id="git-op-merge-branch" class="git-input">
            ${branchOptions(otherBranches.length > 0 ? otherBranches : allBranches)}
          </select>
        </div>
        <div class="git-form-group">
          <label>Merge Strategy</label>
          <select id="git-op-merge-mode" class="git-input">
            <option value="default" selected>Default (fast-forward if possible)</option>
            <option value="no-ff">Always create merge commit (--no-ff)</option>
            <option value="ff-only">Fast-forward only (--ff-only)</option>
          </select>
        </div>
        <div class="git-form-group">
          <label>Custom Merge Commit Message (optional)</label>
          <input type="text" id="git-op-merge-msg" class="git-input" placeholder="Leave blank for default Git merge message" />
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Stage merged changes without creating a merge commit (--squash)">
            <input type="checkbox" id="git-op-merge-squash" />
            <span>Squash commits into staging (<code>--squash</code>)</span>
          </label>
          <label class="git-check-row" title="Perform merge but pause before committing (--no-commit)">
            <input type="checkbox" id="git-op-merge-nocommit" />
            <span>Do not auto-commit (<code>--no-commit</code>)</span>
          </label>
        </div>
      `;
    } else if (op === 'rebase') {
      formHtml = `
        ${
          status.inRebase
            ? `<div class="git-warn-banner">A rebase is currently paused in this repository. Use Continue, Skip, or Abort below.</div>`
            : ''
        }
        <div class="git-form-group">
          <label>Replay <code>${esc(status.branch)}</code> Onto Branch / Ref</label>
          <select id="git-op-rebase-onto" class="git-input">
            ${branchOptions(otherBranches.length > 0 ? otherBranches : allBranches)}
          </select>
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Stash uncommitted local changes before rebasing and restore them afterward (--autostash)">
            <input type="checkbox" id="git-op-rebase-autostash" checked />
            <span>Auto-stash uncommitted changes (<code>--autostash</code>)</span>
          </label>
          <label class="git-check-row" title="Recreate merge commits instead of flattening them (--rebase-merges)">
            <input type="checkbox" id="git-op-rebase-merges" />
            <span>Preserve merge commits (<code>--rebase-merges</code>)</span>
          </label>
        </div>
      `;
    } else if (op === 'squash') {
      const defaultCount = Math.min(Math.max(2, Number(preset?.count) || 2), Math.max(2, commits.length - 1));
      const combinedDefault = commits
        .slice(0, defaultCount)
        .map((c) => `- ${c.subject}`)
        .join('\n');
      formHtml = `
        <div class="git-form-group">
          <label>Squash Mode</label>
          <select id="git-op-squash-mode" class="git-input">
            <option value="last-n" selected>Combine last N commits on current branch (soft reset + recommit)</option>
            <option value="branch">Squash-merge another branch into ${esc(status.branch)} (git merge --squash)</option>
          </select>
        </div>
        <div id="git-op-squash-n-wrap" class="git-form-group">
          <label>Number of Recent Commits to Squash (2 to ${Math.max(2, commits.length - 1)})</label>
          <input type="number" id="git-op-squash-count" class="git-input" min="2" max="${Math.max(2, commits.length - 1)}" value="${defaultCount}" />
          <div class="git-squash-preview" id="git-op-squash-preview"></div>
        </div>
        <div id="git-op-squash-branch-wrap" class="git-form-group hidden">
          <label>Source Branch to Squash-Merge</label>
          <select id="git-op-squash-branch" class="git-input">
            ${branchOptions(otherBranches.length > 0 ? otherBranches : allBranches)}
          </select>
          <label class="git-check-row" style="margin-top:8px">
            <input type="checkbox" id="git-op-squash-autocommit" checked />
            <span>Commit squashed changes immediately</span>
          </label>
        </div>
        <div class="git-form-group">
          <label>Combined Commit Summary (required)</label>
          <input type="text" id="git-op-squash-msg" class="git-input" value="${esc(commits[0]?.subject || '')}" placeholder="feat: unified commit message" />
        </div>
        <div class="git-form-group">
          <label>Combined Commit Body (optional)</label>
          <textarea id="git-op-squash-body" class="git-input git-textarea" rows="3">${esc(combinedDefault)}</textarea>
        </div>
      `;
    } else if (op === 'reset') {
      const presetTarget = typeof preset?.target === 'string' ? preset.target : commits[0]?.hash || 'HEAD';
      formHtml = `
        <div class="git-form-group">
          <label>Target Commit / Ref</label>
          <select id="git-op-reset-target-select" class="git-input">
            <option value="HEAD">HEAD (current commit)</option>
            <option value="HEAD~1">HEAD~1 (undo last commit)</option>
            ${commitOptions(presetTarget)}
          </select>
          <input type="text" id="git-op-reset-target" class="git-input" style="margin-top:6px" value="${esc(presetTarget)}" placeholder="HEAD~1, commit hash, branch, or tag" />
        </div>
        <div class="git-form-group">
          <label>Reset Mode</label>
          <div class="git-radio-cards">
            <label class="git-radio-card">
              <input type="radio" name="git-reset-mode" value="soft" />
              <div>
                <strong>Soft (<code>--soft</code>)</strong>
                <span>Moves HEAD only. Keeps all file changes staged in index.</span>
              </div>
            </label>
            <label class="git-radio-card">
              <input type="radio" name="git-reset-mode" value="mixed" checked />
              <div>
                <strong>Mixed (<code>--mixed</code>, default)</strong>
                <span>Moves HEAD and unstages index. Keeps edits safely in working tree.</span>
              </div>
            </label>
            <label class="git-radio-card danger">
              <input type="radio" name="git-reset-mode" value="hard" />
              <div>
                <strong>Hard (<code>--hard</code>) ⚠ Destructive</strong>
                <span>Moves HEAD and permanently discards staged & unstaged changes!</span>
              </div>
            </label>
          </div>
        </div>
      `;
    } else if (op === 'revert') {
      const presetCommit = typeof preset?.commit === 'string' ? preset.commit : commits[0]?.hash || '';
      formHtml = `
        ${
          status.inRevert
            ? `<div class="git-warn-banner">A revert is currently paused on a conflict. Use Continue or Abort below.</div>`
            : ''
        }
        <div class="git-form-group">
          <label>Commit to Revert</label>
          <select id="git-op-revert-commit" class="git-input">
            ${commitOptions(presetCommit)}
          </select>
        </div>
        <div class="git-form-group">
          <label>Merge Mainline Parent (only for reverting merge commits, optional)</label>
          <input type="number" id="git-op-revert-mainline" class="git-input" min="1" max="4" placeholder="Leave blank for normal commits (e.g. 1 for merge commits)" />
        </div>
        <div class="git-check-grid">
          <label class="git-check-row" title="Apply inverse changes to working tree & index without auto-committing (--no-commit)">
            <input type="checkbox" id="git-op-revert-nocommit" />
            <span>Stage inverse changes without committing (<code>--no-commit</code>)</span>
          </label>
        </div>
      `;
    }

    const extraActionBtns =
      op === 'merge' && status.inMerge
        ? `<button type="button" class="btn-secondary" data-git-extra="continue">Continue Merge</button>
           <button type="button" class="btn-danger" data-git-extra="abort">Abort Merge</button>`
        : op === 'rebase' && status.inRebase
          ? `<button type="button" class="btn-secondary" data-git-extra="continue">Continue</button>
             <button type="button" class="btn-secondary" data-git-extra="skip">Skip</button>
             <button type="button" class="btn-danger" data-git-extra="abort">Abort Rebase</button>`
          : op === 'revert' && status.inRevert
            ? `<button type="button" class="btn-secondary" data-git-extra="continue">Continue Revert</button>
               <button type="button" class="btn-danger" data-git-extra="abort">Abort Revert</button>`
            : '';

    const card = this.mountModal(`
      <div class="modal-header">
        <div class="git-modal-title-wrap">
          <span class="git-modal-icon">${iconSvg(meta.icon, 16)}</span>
          <div>
            <h2 style="margin:0;font-size:15px">Git ${esc(meta.label)}</h2>
            <div class="git-modal-subtitle">${esc(meta.description)}</div>
          </div>
        </div>
        <button type="button" class="icon-btn icon-only" data-git-close title="Close">${iconSvg('close', 15)}</button>
      </div>
      <div class="modal-body git-modal-body">
        ${formHtml}
        <div class="git-cmd-preview-wrap">
          <span class="git-cmd-preview-label">Command Preview</span>
          <code class="git-cmd-preview" id="git-op-cmd-preview">git ${esc(op)}</code>
        </div>
        <pre class="git-cmd-output hidden" id="git-op-output"></pre>
      </div>
      <div class="modal-footer git-modal-footer">
        <div class="git-modal-extra-actions">${extraActionBtns}</div>
        <div style="display:flex;gap:8px;margin-left:auto">
          <button type="button" class="btn-secondary" data-git-close>Cancel</button>
          <button type="button" class="${meta.danger ? 'btn-danger' : 'btn-primary'}" id="git-op-run-btn">
            Run ${esc(meta.label)}
          </button>
        </div>
      </div>
    `);

    // Helper to collect payload + live command preview
    const collectPayloadAndPreview = (): { payload: Record<string, unknown>; preview: string } => {
      if (op === 'add') {
        const mode = card.querySelector<HTMLSelectElement>('#git-op-add-mode')?.value || 'all';
        const scope = (card.querySelector<HTMLSelectElement>('#git-op-add-scope')?.value as 'repo' | 'workspace') || st.repoScope;
        const filesWrap = card.querySelector<HTMLElement>('#git-op-add-files-wrap');
        filesWrap?.classList.toggle('hidden', mode !== 'files' && mode !== 'unstage');
        const paths = Array.from(card.querySelectorAll<HTMLInputElement>('input[name="add-file"]:checked')).map((i) => i.value);
        const force = Boolean(card.querySelector<HTMLInputElement>('#git-op-add-force')?.checked);
        const intentToAdd = Boolean(card.querySelector<HTMLInputElement>('#git-op-add-intent')?.checked);
        const scopeSuffix =
          status.isSubdirectory && scope === 'workspace' && status.workspaceSubpath ? ` -- ${status.workspaceSubpath}` : '';
        const preview =
          mode === 'unstage'
            ? `git reset HEAD${paths.length ? ` -- ${paths.slice(0, 3).join(' ')}${paths.length > 3 ? ' ...' : ''}` : scopeSuffix}`
            : `git add${force ? ' -f' : ''}${intentToAdd ? ' -N' : ''} ${mode === 'tracked' ? `-u${scopeSuffix}` : mode === 'files' ? `-- ${paths.length} file(s)` : `-A${scopeSuffix}`}`;
        return { payload: { mode, scope, paths, force, intentToAdd }, preview };
      }

      if (op === 'commit') {
        const message = card.querySelector<HTMLInputElement>('#git-op-commit-msg')?.value.trim() || '';
        const body = card.querySelector<HTMLTextAreaElement>('#git-op-commit-body')?.value.trim() || '';
        const all = Boolean(card.querySelector<HTMLInputElement>('#git-op-commit-all')?.checked);
        const signoff = Boolean(card.querySelector<HTMLInputElement>('#git-op-commit-signoff')?.checked);
        const allowEmpty = Boolean(card.querySelector<HTMLInputElement>('#git-op-commit-empty')?.checked);
        const noVerify = Boolean(card.querySelector<HTMLInputElement>('#git-op-commit-noverify')?.checked);
        const flags = [all && '-a', signoff && '-s', allowEmpty && '--allow-empty', noVerify && '--no-verify']
          .filter(Boolean)
          .join(' ');
        return {
          payload: { message, body, all, signoff, allowEmpty, noVerify },
          preview: `git commit${flags ? ` ${flags}` : ''} -m ${JSON.stringify(message || '<message>')}`,
        };
      }

      if (op === 'amend') {
        const noEdit = Boolean(card.querySelector<HTMLInputElement>('#git-op-amend-noedit')?.checked);
        card.querySelector<HTMLElement>('#git-op-amend-msg-wrap')?.classList.toggle('hidden', noEdit);
        const message = card.querySelector<HTMLInputElement>('#git-op-amend-msg')?.value.trim() || '';
        const body = card.querySelector<HTMLTextAreaElement>('#git-op-amend-body')?.value.trim() || '';
        const all = Boolean(card.querySelector<HTMLInputElement>('#git-op-amend-all')?.checked);
        const resetAuthor = Boolean(card.querySelector<HTMLInputElement>('#git-op-amend-author')?.checked);
        const noVerify = Boolean(card.querySelector<HTMLInputElement>('#git-op-amend-noverify')?.checked);
        const flags = [all && '-a', resetAuthor && '--reset-author', noVerify && '--no-verify', noEdit ? '--no-edit' : `-m ${JSON.stringify(message || '<message>')}`]
          .filter(Boolean)
          .join(' ');
        return {
          payload: { noEdit, message, body, all, resetAuthor, noVerify },
          preview: `git commit --amend ${flags}`,
        };
      }

      if (op === 'pull') {
        const remote = card.querySelector<HTMLSelectElement>('#git-op-pull-remote')?.value || '';
        const branch = card.querySelector<HTMLInputElement>('#git-op-pull-branch')?.value.trim() || '';
        const strategy = card.querySelector<HTMLSelectElement>('#git-op-pull-strategy')?.value || 'default';
        const autostash = Boolean(card.querySelector<HTMLInputElement>('#git-op-pull-autostash')?.checked);
        const prune = Boolean(card.querySelector<HTMLInputElement>('#git-op-pull-prune')?.checked);
        const tags = Boolean(card.querySelector<HTMLInputElement>('#git-op-pull-tags')?.checked);
        const flags = [
          strategy !== 'default' && `--${strategy}`,
          autostash && '--autostash',
          prune && '--prune',
          tags && '--tags',
          remote,
          branch,
        ]
          .filter(Boolean)
          .join(' ');
        return { payload: { remote, branch, strategy, autostash, prune, tags }, preview: `git pull ${flags}`.trim() };
      }

      if (op === 'push') {
        const remote = card.querySelector<HTMLSelectElement>('#git-op-push-remote')?.value || '';
        const branch = card.querySelector<HTMLInputElement>('#git-op-push-branch')?.value.trim() || '';
        const forceMode = card.querySelector<HTMLSelectElement>('#git-op-push-force')?.value || 'none';
        const setUpstream = Boolean(card.querySelector<HTMLInputElement>('#git-op-push-upstream')?.checked);
        const followTags = Boolean(card.querySelector<HTMLInputElement>('#git-op-push-followtags')?.checked);
        const tags = Boolean(card.querySelector<HTMLInputElement>('#git-op-push-alltags')?.checked);
        const flags = [
          setUpstream && '-u',
          followTags && '--follow-tags',
          tags && '--tags',
          forceMode !== 'none' && `--${forceMode}`,
          remote,
          branch,
        ]
          .filter(Boolean)
          .join(' ');
        return {
          payload: { remote, branch, forceMode, setUpstream, followTags, tags },
          preview: `git push ${flags}`.trim(),
        };
      }

      if (op === 'merge') {
        const branch = card.querySelector<HTMLSelectElement>('#git-op-merge-branch')?.value || '';
        const mode = card.querySelector<HTMLSelectElement>('#git-op-merge-mode')?.value || 'default';
        const message = card.querySelector<HTMLInputElement>('#git-op-merge-msg')?.value.trim() || '';
        const squash = Boolean(card.querySelector<HTMLInputElement>('#git-op-merge-squash')?.checked);
        const noCommit = Boolean(card.querySelector<HTMLInputElement>('#git-op-merge-nocommit')?.checked);
        const flags = [
          mode !== 'default' && `--${mode}`,
          squash && '--squash',
          noCommit && '--no-commit',
          message && `-m ${JSON.stringify(message)}`,
          branch,
        ]
          .filter(Boolean)
          .join(' ');
        return { payload: { branch, mode, message, squash, noCommit }, preview: `git merge ${flags}`.trim() };
      }

      if (op === 'rebase') {
        const onto = card.querySelector<HTMLSelectElement>('#git-op-rebase-onto')?.value || '';
        const autostash = Boolean(card.querySelector<HTMLInputElement>('#git-op-rebase-autostash')?.checked);
        const rebaseMerges = Boolean(card.querySelector<HTMLInputElement>('#git-op-rebase-merges')?.checked);
        const flags = [autostash && '--autostash', rebaseMerges && '--rebase-merges', onto].filter(Boolean).join(' ');
        return { payload: { onto, autostash, rebaseMerges }, preview: `git rebase ${flags}`.trim() };
      }

      if (op === 'squash') {
        const mode = card.querySelector<HTMLSelectElement>('#git-op-squash-mode')?.value || 'last-n';
        card.querySelector<HTMLElement>('#git-op-squash-n-wrap')?.classList.toggle('hidden', mode !== 'last-n');
        card.querySelector<HTMLElement>('#git-op-squash-branch-wrap')?.classList.toggle('hidden', mode !== 'branch');
        const count = Math.max(2, Number(card.querySelector<HTMLInputElement>('#git-op-squash-count')?.value) || 2);
        const branch = card.querySelector<HTMLSelectElement>('#git-op-squash-branch')?.value || '';
        const autoCommit = Boolean(card.querySelector<HTMLInputElement>('#git-op-squash-autocommit')?.checked);
        const message = card.querySelector<HTMLInputElement>('#git-op-squash-msg')?.value.trim() || '';
        const body = card.querySelector<HTMLTextAreaElement>('#git-op-squash-body')?.value.trim() || '';

        const prevEl = card.querySelector<HTMLElement>('#git-op-squash-preview');
        if (prevEl && mode === 'last-n') {
          const slice = commits.slice(0, count);
          prevEl.innerHTML = slice.length
            ? slice.map((c) => `<div><code>${esc(c.shortHash)}</code> ${esc(c.subject)}</div>`).join('')
            : '<div>No commits available.</div>';
        }

        const preview =
          mode === 'branch'
            ? `git merge --squash ${branch}${autoCommit ? ` && git commit -m ${JSON.stringify(message || `Squash merge '${branch}'`)}` : ''}`
            : `git reset --soft HEAD~${count} && git commit -m ${JSON.stringify(message || '<message>')}`;
        return { payload: { mode, count, branch, autoCommit, message, body }, preview };
      }

      if (op === 'reset') {
        const target = card.querySelector<HTMLInputElement>('#git-op-reset-target')?.value.trim() || 'HEAD';
        const mode = card.querySelector<HTMLInputElement>('input[name="git-reset-mode"]:checked')?.value || 'mixed';
        return { payload: { target, mode }, preview: `git reset --${mode} ${target}` };
      }

      // revert
      const commit = card.querySelector<HTMLSelectElement>('#git-op-revert-commit')?.value || '';
      const noCommit = Boolean(card.querySelector<HTMLInputElement>('#git-op-revert-nocommit')?.checked);
      const mainlineRaw = card.querySelector<HTMLInputElement>('#git-op-revert-mainline')?.value.trim() || '';
      const mainline = mainlineRaw ? Number(mainlineRaw) : undefined;
      const flags = ['--no-edit', noCommit && '--no-commit', mainline && `-m ${mainline}`, commit.slice(0, 8)]
        .filter(Boolean)
        .join(' ');
      return { payload: { commit, noCommit, mainline }, preview: `git revert ${flags}`.trim() };
    };

    const previewEl = card.querySelector<HTMLElement>('#git-op-cmd-preview')!;
    const outputEl = card.querySelector<HTMLElement>('#git-op-output')!;
    const runBtn = card.querySelector<HTMLButtonElement>('#git-op-run-btn')!;

    const syncPreview = () => {
      const { preview } = collectPayloadAndPreview();
      previewEl.textContent = preview;
    };

    if (op === 'reset') {
      const sel = card.querySelector<HTMLSelectElement>('#git-op-reset-target-select');
      const inp = card.querySelector<HTMLInputElement>('#git-op-reset-target');
      sel?.addEventListener('change', () => {
        if (inp) inp.value = sel.value;
        syncPreview();
      });
    }

    card.querySelectorAll('input, select, textarea').forEach((el) => {
      el.addEventListener('input', syncPreview);
      el.addEventListener('change', syncPreview);
    });
    syncPreview();

    const execute = async (payload: Record<string, unknown>) => {
      // Explicit safety confirmation for destructive flags
      if (op === 'reset' && payload.mode === 'hard') {
        if (!window.confirm(`Hard reset to "${payload.target}" will PERMANENTLY discard all uncommitted local changes. Continue?`)) {
          return;
        }
      }
      if (op === 'push' && payload.forceMode === 'force') {
        if (!window.confirm(`Force push (--force) will overwrite remote history on "${payload.remote}/${payload.branch}". Continue?`)) {
          return;
        }
      }

      runBtn.disabled = true;
      runBtn.textContent = 'Running...';
      outputEl.classList.remove('hidden', 'error', 'ok');
      outputEl.textContent = 'Executing git command...';

      try {
        const res: GitOperationResult = await gitClient.runOperation(op, payload);
        const text = [res.command, res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n');
        outputEl.textContent = text || res.summary;
        outputEl.classList.add('ok');
        this.cb.onNotify(`Git: ${res.summary}`);
        this.cb.onWorkspaceMutated();
        window.setTimeout(() => this.close(), 450);
      } catch (err) {
        const e = err as Error & { result?: GitOperationResult };
        const detail = [e.result?.command, e.result?.stdout?.trim(), e.result?.stderr?.trim() || e.message]
          .filter(Boolean)
          .join('\n');
        outputEl.textContent = detail;
        outputEl.classList.add('error');
        this.cb.onNotify(`Git ${meta.label} failed: ${e.message}`);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = `Run ${meta.label}`;
      }
    };

    runBtn.addEventListener('click', () => {
      const { payload } = collectPayloadAndPreview();
      void execute(payload);
    });

    card.querySelectorAll<HTMLButtonElement>('[data-git-extra]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.gitExtra;
        if (action) void execute({ action });
      });
    });

    // Focus first text input nicely
    const firstInput = card.querySelector<HTMLElement>('input[type="text"], textarea, select');
    firstInput?.focus();
  }

  public async openBranchModal() {
    if (gitClient.get().branches.length === 0) {
      await gitClient.refreshAll().catch(() => {});
    }
    const st = gitClient.get();
    const local = st.branches.filter((b) => !b.isRemote);
    const remote = st.branches.filter((b) => b.isRemote);

    const card = this.mountModal(`
      <div class="modal-header">
        <div class="git-modal-title-wrap">
          <span class="git-modal-icon">${iconSvg('gitBranch', 16)}</span>
          <div>
            <h2 style="margin:0;font-size:15px">Switch or Create Branch</h2>
            <div class="git-modal-subtitle">Current branch: <code>${esc(st.status.branch || 'HEAD')}</code></div>
          </div>
        </div>
        <button type="button" class="icon-btn icon-only" data-git-close>${iconSvg('close', 15)}</button>
      </div>
      <div class="modal-body git-modal-body">
        <div class="git-form-group">
          <label>Create New Branch</label>
          <div style="display:flex;gap:8px">
            <input type="text" id="git-new-branch-name" class="git-input" placeholder="feature/my-new-branch" />
            <button type="button" class="btn-primary" id="git-create-branch-btn">Create & Switch</button>
          </div>
        </div>
        <div class="git-form-group" style="margin-top:10px">
          <label>Filter Branches (${local.length} local · ${remote.length} remote)</label>
          <input type="text" id="git-branch-filter" class="git-input" placeholder="Search branches (e.g. main, feature/...)..." />
        </div>
        <div class="git-form-group" style="margin-top:6px">
          <div class="git-branch-list" id="git-branch-list-body"></div>
        </div>
      </div>
    `);

    const switchTo = async (branch: string, createNew = false) => {
      try {
        const res = await gitClient.checkoutBranch(branch, createNew);
        this.cb.onNotify(`Git: ${res.summary}`);
        this.cb.onWorkspaceMutated();
        this.close();
      } catch (err) {
        this.cb.onNotify(`Checkout failed: ${(err as Error).message}`);
      }
    };

    const listBody = card.querySelector<HTMLElement>('#git-branch-list-body')!;
    const filterInput = card.querySelector<HTMLInputElement>('#git-branch-filter')!;

    const renderBranches = (query: string) => {
      const q = query.trim().toLowerCase();
      const matchedLocal = local.filter((b) => !q || b.name.toLowerCase().includes(q)).slice(0, 60);
      const matchedRemote = remote.filter((b) => !q || b.name.toLowerCase().includes(q)).slice(0, 60);
      const localHtml = matchedLocal
        .map(
          (b) => `
          <button type="button" class="git-branch-item ${b.current ? 'current' : ''}" data-checkout="${esc(b.name)}">
            ${iconSvg('gitBranch', 13)}
            <span class="git-branch-item-name">${esc(b.name)}</span>
            ${b.upstream ? `<span class="git-branch-item-meta">${esc(b.upstream)}</span>` : ''}
            ${b.current ? '<span class="git-current-pill">Current</span>' : ''}
          </button>`,
        )
        .join('');
      const remoteHtml = matchedRemote
        .map(
          (b) => `
          <button type="button" class="git-branch-item remote" data-checkout="${esc(b.name)}" title="Track locally with the same branch name (Visual Studio style)">
            ${iconSvg('gitBranch', 13)}
            <span class="git-branch-item-name">${esc(b.name)}</span>
            <span class="git-branch-item-meta">remote → local</span>
          </button>`,
        )
        .join('');

      const sections: string[] = [];
      if (localHtml) {
        sections.push(`<div class="git-branch-group-hdr">Local Branches (${matchedLocal.length})</div>${localHtml}`);
      }
      if (remoteHtml) {
        sections.push(
          `<div class="git-branch-group-hdr">Remote Branches (${matchedRemote.length}) — brings to local on click</div>${remoteHtml}`,
        );
      }
      listBody.innerHTML = sections.join('') || '<div class="git-empty-inline">No matching branches.</div>';
      listBody.querySelectorAll<HTMLButtonElement>('[data-checkout]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.checkout;
          if (target && target !== st.status.branch) {
            void switchTo(target, false);
          }
        });
      });
    };

    renderBranches('');
    filterInput.addEventListener('input', () => renderBranches(filterInput.value));

    card.querySelector('#git-create-branch-btn')?.addEventListener('click', () => {
      const name = card.querySelector<HTMLInputElement>('#git-new-branch-name')?.value.trim();
      if (!name) return;
      void switchTo(name, true);
    });
  }

  public async openDiffModal(filePath: string, initialStaged = false, workspacePath?: string) {
    let staged = initialStaged;
    let viewMode: GitDiffViewMode = loadSavedDiffMode();
    let wrapLines = false;
    let lastParsed: ParsedUnifiedDiff | null = null;
    let lastRawEmpty = false;

    const card = this.mountModal(
      `
      <div class="modal-header gh-diff-modal-header">
        <div class="git-modal-title-wrap">
          <span class="git-modal-icon">${iconSvg('fileDiff', 16)}</span>
          <div style="min-width:0">
            <div class="gh-diff-title-row">
              <h2 class="gh-diff-filename" title="${esc(filePath)}">${esc(filePath)}</h2>
              <span id="git-diff-stats-slot"></span>
            </div>
            <div class="git-modal-subtitle" id="git-diff-subtitle">Loading diff...</div>
          </div>
        </div>
        <div class="gh-diff-controls">
          <div class="git-seg-toggle" id="git-diff-view-mode" title="Switch between Side-by-Side (Split) and Unified diff layout">
            <button type="button" data-diff-mode="split" class="${viewMode === 'split' ? 'active' : ''}">Split</button>
            <button type="button" data-diff-mode="unified" class="${viewMode === 'unified' ? 'active' : ''}">Unified</button>
          </div>
          <div class="git-seg-toggle" id="git-diff-scope">
            <button type="button" data-diff-staged="0" class="${!staged ? 'active' : ''}">Working Tree</button>
            <button type="button" data-diff-staged="1" class="${staged ? 'active' : ''}">Staged</button>
          </div>
          <button type="button" class="btn-secondary gh-wrap-btn" id="git-diff-wrap-btn" title="Toggle soft line wrapping">Wrap</button>
          <button type="button" class="btn-secondary" id="git-diff-stage-btn">${staged ? 'Unstage' : 'Stage'}</button>
          ${workspacePath ? '<button type="button" class="btn-secondary" id="git-diff-open-btn">Open File</button>' : ''}
          <button type="button" class="icon-btn icon-only" data-git-close title="Close (Esc)">${iconSvg('close', 15)}</button>
        </div>
      </div>
      <div class="modal-body git-diff-body" id="git-diff-content">
        <div class="gh-diff-empty">Loading diff...</div>
      </div>
    `,
      'git-diff-modal-card',
    );

    const contentEl = card.querySelector<HTMLElement>('#git-diff-content')!;
    const subtitleEl = card.querySelector<HTMLElement>('#git-diff-subtitle')!;
    const statsSlot = card.querySelector<HTMLElement>('#git-diff-stats-slot')!;
    const stageBtn = card.querySelector<HTMLButtonElement>('#git-diff-stage-btn')!;
    const wrapBtn = card.querySelector<HTMLButtonElement>('#git-diff-wrap-btn')!;

    const renderCurrentDiff = () => {
      if (lastRawEmpty || !lastParsed) {
        statsSlot.innerHTML = '';
        contentEl.innerHTML = `<div class="gh-diff-empty">No ${staged ? 'staged' : 'unstaged'} differences for this file.</div>`;
        return;
      }
      statsSlot.innerHTML = renderGitHubDiffStats(lastParsed.additions, lastParsed.deletions);
      contentEl.innerHTML = renderGitHubDiffHtml(lastParsed, viewMode, wrapLines);
    };

    const loadDiff = async () => {
      try {
        const res = await gitClient.getDiff(filePath, staged);
        subtitleEl.textContent = res.untracked
          ? 'New File (Untracked)'
          : staged
            ? 'Staged Changes (Index vs HEAD)'
            : 'Working Tree Changes (Disk vs Index)';
        stageBtn.textContent = staged ? 'Unstage' : 'Stage';

        if (!res.diff.trim()) {
          lastRawEmpty = true;
          lastParsed = null;
          renderCurrentDiff();
          return;
        }

        lastRawEmpty = false;
        lastParsed = parseUnifiedDiff(res.diff);
        renderCurrentDiff();
      } catch (err) {
        statsSlot.innerHTML = '';
        contentEl.innerHTML = `<div class="gh-diff-empty">Failed to load diff: ${esc((err as Error).message)}</div>`;
      }
    };

    card.querySelectorAll<HTMLButtonElement>('[data-diff-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.diffMode === 'unified' ? 'unified' : 'split';
        viewMode = nextMode;
        saveDiffMode(nextMode);
        card.querySelectorAll<HTMLButtonElement>('[data-diff-mode]').forEach((b) =>
          b.classList.toggle('active', b === btn),
        );
        renderCurrentDiff();
      });
    });

    wrapBtn.addEventListener('click', () => {
      wrapLines = !wrapLines;
      wrapBtn.classList.toggle('active', wrapLines);
      renderCurrentDiff();
    });

    card.querySelectorAll<HTMLButtonElement>('[data-diff-staged]').forEach((btn) => {
      btn.addEventListener('click', () => {
        staged = btn.dataset.diffStaged === '1';
        card.querySelectorAll<HTMLButtonElement>('[data-diff-staged]').forEach((b) =>
          b.classList.toggle('active', b === btn),
        );
        void loadDiff();
      });
    });

    stageBtn.addEventListener('click', async () => {
      try {
        const res = await gitClient.runOperation('add', {
          mode: staged ? 'unstage' : 'files',
          paths: [filePath],
        });
        this.cb.onNotify(`Git: ${res.summary}`);
        staged = !staged;
        card.querySelectorAll<HTMLButtonElement>('[data-diff-staged]').forEach((b) =>
          b.classList.toggle('active', b.dataset.diffStaged === (staged ? '1' : '0')),
        );
        await loadDiff();
      } catch (err) {
        this.cb.onNotify((err as Error).message);
      }
    });

    card.querySelector('#git-diff-open-btn')?.addEventListener('click', () => {
      this.close();
      if (workspacePath) this.cb.onOpenFile(workspacePath);
    });

    await loadDiff();
  }
}
