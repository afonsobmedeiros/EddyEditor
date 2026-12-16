import type { JiraIssueDetail, JiraProjectMeta } from '../jiraTypes.js';
import { iconSvg } from './runtimeBridge.js';
import { jiraClient } from './jiraClient.js';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class JiraModals {
  private backdrop: HTMLElement;
  private onNotify: (msg: string) => void;
  private onIssueCreated: (key: string, summary: string) => void;
  private onBranchChanged: () => void;

  constructor(
    backdrop: HTMLElement,
    opts: {
      onNotify: (msg: string) => void;
      onIssueCreated: (key: string, summary: string) => void;
      onBranchChanged: () => void;
    },
  ) {
    this.backdrop = backdrop;
    this.onNotify = opts.onNotify;
    this.onIssueCreated = opts.onIssueCreated;
    this.onBranchChanged = opts.onBranchChanged;
  }

  public close() {
    this.backdrop.classList.add('hidden');
    this.backdrop.innerHTML = '';
  }

  public async openCreateTaskModal(defaultProjectKey?: string) {
    const state = jiraClient.getState();
    let projects = state.projects;
    if (projects.length === 0) {
      projects = await jiraClient.fetchProjects().catch(() => []);
    }
    const priorities = state.priorities.length > 0 ? state.priorities : await jiraClient.fetchPriorities().catch(() => []);
    const selectedProject = defaultProjectKey || state.filters.projectKey || projects[0]?.key || '';
    let meta: JiraProjectMeta | null = null;
    if (selectedProject) {
      meta = await jiraClient.fetchProjectMeta(selectedProject).catch(() => null);
    }

    const renderModal = (projKey: string, projMeta: JiraProjectMeta | null) => {
      const canCreate = projMeta?.permissions ? projMeta.permissions.CREATE_ISSUES : true;
      const projectOptions = projects
        .map(
          (p) =>
            `<option value="${escapeHtml(p.key)}" ${p.key === projKey ? 'selected' : ''}>${escapeHtml(p.key)} — ${escapeHtml(p.name)}</option>`,
        )
        .join('');

      const typeNames = projMeta && projMeta.issueTypes.length > 0
        ? projMeta.issueTypes.map((t) => t.name)
        : ['Task', 'Bug', 'Story'];
      const typeOptions = typeNames
        .map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
        .join('');

      const prioOptions = [
        `<option value="">Default</option>`,
        ...priorities.map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)}</option>`),
      ].join('');

      this.backdrop.classList.remove('hidden');
      this.backdrop.innerHTML = `
        <div class="modal-card" style="width:min(620px, 94vw)">
          <div class="modal-header">
            <span style="display:flex;align-items:center;gap:8px">${iconSvg('jira', 15)} Create Jira Task</span>
            <button class="icon-btn" id="jira-modal-close">✕</button>
          </div>
          <div class="modal-body">
            ${
              !canCreate
                ? `<div class="jira-perm-banner" style="margin-bottom:12px">${iconSvg('shield', 15)} Your Jira account does not have <code>CREATE_ISSUES</code> permission on project <strong>${escapeHtml(projKey)}</strong>.</div>`
                : ''
            }
            <div class="form-grid">
              <div class="form-field">
                <label>Project *</label>
                ${
                  projects.length > 0
                    ? `<select id="jc-project">${projectOptions}</select>`
                    : `<input type="text" id="jc-project" value="${escapeHtml(projKey)}" placeholder="e.g. PROJ, APP" />`
                }
              </div>
              <div class="form-field">
                <label>Issue Type</label>
                <select id="jc-type">${typeOptions}</select>
              </div>
              <div class="form-field full">
                <label>Summary *</label>
                <input type="text" id="jc-summary" placeholder="Brief summary of the task or bug..." />
              </div>
              <div class="form-field full">
                <label>Description (Markdown / Wiki)</label>
                <textarea id="jc-desc" style="min-height:110px" placeholder="Requirements, acceptance criteria, notes..."></textarea>
              </div>
              <div class="form-field">
                <label>Priority</label>
                <select id="jc-priority">${prioOptions}</select>
              </div>
              <div class="form-field">
                <label>Story Points</label>
                <input type="number" id="jc-points" min="0" step="0.5" placeholder="e.g. 3" />
              </div>
              <div class="form-field">
                <label>Original Estimate</label>
                <input type="text" id="jc-estimate" placeholder="e.g. 1d 2h, 4h, 30m" />
              </div>
              <div class="form-field">
                <label>Labels (comma-separated)</label>
                <input type="text" id="jc-labels" placeholder="bug, backend" />
              </div>
              <div class="form-field">
                <label>Components (comma-separated)</label>
                <input type="text" id="jc-components" placeholder="${escapeHtml((projMeta?.components || []).slice(0, 3).join(', ') || 'Backend')}" />
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <span style="font-size:11px;color:var(--fg-muted)">Permissions verified against Jira before creating</span>
            <div style="display:flex;gap:8px">
              <button class="btn" id="jira-modal-cancel">Cancel</button>
              <button class="btn btn-primary" id="jira-modal-submit" ${canCreate ? '' : 'disabled'}>Create Task</button>
            </div>
          </div>
        </div>
      `;

      const close = () => this.close();
      this.backdrop.querySelector('#jira-modal-close')?.addEventListener('click', close);
      this.backdrop.querySelector('#jira-modal-cancel')?.addEventListener('click', close);
      this.backdrop.onclick = (e) => {
        if (e.target === this.backdrop) close();
      };

      const projEl = this.backdrop.querySelector('#jc-project') as HTMLSelectElement | HTMLInputElement | null;
      if (projEl && projEl.tagName === 'SELECT') {
        projEl.addEventListener('change', async () => {
          const nextProj = projEl.value;
          const nextMeta = await jiraClient.fetchProjectMeta(nextProj).catch(() => null);
          renderModal(nextProj, nextMeta);
        });
      }

      this.backdrop.querySelector('#jira-modal-submit')?.addEventListener('click', async () => {
        const submitBtn = this.backdrop.querySelector('#jira-modal-submit') as HTMLButtonElement;
        const pKey = (this.backdrop.querySelector('#jc-project') as HTMLInputElement | HTMLSelectElement).value.trim();
        const summary = (this.backdrop.querySelector('#jc-summary') as HTMLInputElement).value.trim();
        const issueType = (this.backdrop.querySelector('#jc-type') as HTMLSelectElement).value;
        const description = (this.backdrop.querySelector('#jc-desc') as HTMLTextAreaElement).value;
        const priority = (this.backdrop.querySelector('#jc-priority') as HTMLSelectElement).value;
        const pointsRaw = (this.backdrop.querySelector('#jc-points') as HTMLInputElement).value.trim();
        const estimateRaw = (this.backdrop.querySelector('#jc-estimate') as HTMLInputElement).value.trim();
        const labelsRaw = (this.backdrop.querySelector('#jc-labels') as HTMLInputElement).value;
        const compsRaw = (this.backdrop.querySelector('#jc-components') as HTMLInputElement).value;

        if (!pKey || !summary) {
          this.onNotify('Project key and Summary are required.');
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating...';
        try {
          const created = await jiraClient.createIssue({
            projectKey: pKey,
            issueType,
            summary,
            description: description || undefined,
            priority: priority || undefined,
            storyPoints: pointsRaw ? Number(pointsRaw) : null,
            originalEstimate: estimateRaw || undefined,
            labels: labelsRaw ? labelsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
            components: compsRaw ? compsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
          });
          this.close();
          this.onNotify(`Created Jira task ${created.key}`);
          this.onIssueCreated(created.key, summary);
        } catch (err) {
          this.onNotify(`Create failed: ${(err as Error).message}`);
          submitBtn.disabled = false;
          submitBtn.textContent = 'Create Task';
        }
      });

      (this.backdrop.querySelector('#jc-summary') as HTMLInputElement | null)?.focus();
    };

    renderModal(selectedProject, meta);
  }

  public openLinkBranchModal(issue: JiraIssueDetail) {
    const git = issue.git;
    if (!git.isRepo) {
      this.onNotify('Current workspace is not a Git repository.');
      return;
    }

    const existingHtml = git.matchedBranches.length > 0
      ? `
        <div class="form-field full">
          <label>Existing Branches Matching ${escapeHtml(issue.key)}</label>
          <div style="display:flex;flex-direction:column;gap:5px">
            ${git.matchedBranches
              .map(
                (b) => `
                  <button type="button" class="jira-btn" data-checkout-existing="${escapeHtml(b)}" style="justify-content:space-between">
                    <span style="font-family:var(--font-mono)">${iconSvg('gitBranch', 13)} ${escapeHtml(b)}</span>
                    <span style="font-size:11px;color:var(--fg-muted)">${b === git.currentBranch ? 'Current' : 'Switch'}</span>
                  </button>
                `,
              )
              .join('')}
          </div>
        </div>
      `
      : '';

    this.backdrop.classList.remove('hidden');
    this.backdrop.innerHTML = `
      <div class="modal-card" style="width:min(500px, 94vw)">
        <div class="modal-header">
          <span style="display:flex;align-items:center;gap:8px">${iconSvg('gitBranch', 15)} Link Git Branch — ${escapeHtml(issue.key)}</span>
          <button class="icon-btn" id="jira-br-close">✕</button>
        </div>
        <div class="modal-body">
          <div class="form-grid">
            ${existingHtml}
            <div class="form-field full">
              <label>Create & Switch to New Branch (from <code>${escapeHtml(git.currentBranch || 'HEAD')}</code>)</label>
              <input type="text" id="jira-br-name" value="${escapeHtml(git.suggestedBranchName)}" />
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <span style="font-size:11px;color:var(--fg-muted)">Runs local git checkout -b</span>
          <div style="display:flex;gap:8px">
            <button class="btn" id="jira-br-cancel">Cancel</button>
            <button class="btn btn-primary" id="jira-br-create">Create & Switch Branch</button>
          </div>
        </div>
      </div>
    `;

    const close = () => this.close();
    this.backdrop.querySelector('#jira-br-close')?.addEventListener('click', close);
    this.backdrop.querySelector('#jira-br-cancel')?.addEventListener('click', close);
    this.backdrop.onclick = (e) => {
      if (e.target === this.backdrop) close();
    };

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-checkout-existing]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const branch = btn.dataset.checkoutExisting!;
        try {
          const res = await jiraClient.linkBranch(issue.key, { branchName: branch, createNew: false });
          this.close();
          this.onNotify(`Switched to branch ${res.branchName}`);
          this.onBranchChanged();
        } catch (err) {
          this.onNotify(`Branch switch failed: ${(err as Error).message}`);
        }
      });
    });

    this.backdrop.querySelector('#jira-br-create')?.addEventListener('click', async () => {
      const name = (this.backdrop.querySelector('#jira-br-name') as HTMLInputElement).value.trim();
      if (!name) return;
      try {
        const res = await jiraClient.linkBranch(issue.key, { branchName: name, createNew: true });
        this.close();
        this.onNotify(`Created and switched to ${res.branchName}`);
        this.onBranchChanged();
      } catch (err) {
        this.onNotify(`Branch creation failed: ${(err as Error).message}`);
      }
    });
  }

  public openLogWorkModal(issue: JiraIssueDetail) {
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);

    const recentWorklogs = (issue.worklogs || []).slice(-5).reverse();
    const historyHtml =
      recentWorklogs.length > 0
        ? `
          <div class="form-field full" style="border-top:1px solid var(--border);padding-top:10px;margin-top:4px">
            <label>Recent Worklogs (${issue.worklogs?.length || 0})</label>
            <div style="display:flex;flex-direction:column;gap:5px;max-height:110px;overflow-y:auto">
              ${recentWorklogs
                .map(
                  (w) => `
                    <div style="display:flex;align-items:baseline;gap:8px;font-size:11.5px;padding:4px 8px;border-radius:5px;background:var(--bg-editor);border:1px solid var(--border)">
                      <strong style="color:#60a5fa;font-family:var(--font-mono)">${escapeHtml(w.timeSpent)}</strong>
                      <span style="color:var(--fg)">${escapeHtml(w.author.displayName)}</span>
                      <span style="color:var(--fg-muted);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(w.comment || '—')}</span>
                      <span style="color:var(--fg-dim);font-size:10.5px">${escapeHtml((w.started || '').slice(0, 10))}</span>
                    </div>
                  `,
                )
                .join('')}
            </div>
          </div>
        `
        : '';

    this.backdrop.classList.remove('hidden');
    this.backdrop.innerHTML = `
      <div class="modal-card" style="width:min(540px, 94vw)">
        <div class="modal-header">
          <span style="display:flex;align-items:center;gap:8px">${iconSvg('history', 15)} Log Work — ${escapeHtml(issue.key)}</span>
          <button class="icon-btn" id="jira-wl-close">✕</button>
        </div>
        <div class="modal-body">
          <div style="font-size:12px;color:var(--fg-muted);margin-bottom:10px">
            Orig. Estimate: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking?.originalEstimate || '—')}</strong> ·
            Remaining: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking?.remainingEstimate || '—')}</strong> ·
            Logged: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking?.timeSpent || '0m')}</strong>
          </div>
          <div class="form-grid">
            <div class="form-field">
              <label>Time Spent *</label>
              <input type="text" id="jira-wl-time" placeholder="e.g. 2h, 1h 30m, 45m, 1d" />
            </div>
            <div class="form-field">
              <label>Date Started</label>
              <input type="datetime-local" id="jira-wl-started" value="${escapeHtml(nowLocal)}" />
            </div>
            <div class="form-field">
              <label>Remaining Estimate Adjustment</label>
              <select id="jira-wl-adjust">
                <option value="auto" selected>Adjust automatically</option>
                <option value="leave">Leave existing estimate unchanged</option>
                <option value="new">Set to new estimate</option>
              </select>
            </div>
            <div class="form-field">
              <label>New Remaining Estimate (when "Set to new")</label>
              <input type="text" id="jira-wl-new-est" placeholder="e.g. 3h" disabled />
            </div>
            <div class="form-field full">
              <label>Work Description / Comment (optional)</label>
              <textarea id="jira-wl-comment" style="min-height:76px" placeholder="What did you work on?"></textarea>
            </div>
            ${historyHtml}
          </div>
        </div>
        <div class="modal-footer">
          <span style="font-size:11px;color:var(--fg-muted)">Requires <code>WORK_ON_ISSUES</code> permission</span>
          <div style="display:flex;gap:8px">
            <button class="btn" id="jira-wl-cancel">Cancel</button>
            <button class="btn btn-primary" id="jira-wl-submit">Log Work</button>
          </div>
        </div>
      </div>
    `;

    const close = () => this.close();
    this.backdrop.querySelector('#jira-wl-close')?.addEventListener('click', close);
    this.backdrop.querySelector('#jira-wl-cancel')?.addEventListener('click', close);
    this.backdrop.onclick = (e) => {
      if (e.target === this.backdrop) close();
    };

    const adjustSel = this.backdrop.querySelector('#jira-wl-adjust') as HTMLSelectElement;
    const newEstIn = this.backdrop.querySelector('#jira-wl-new-est') as HTMLInputElement;
    adjustSel.addEventListener('change', () => {
      newEstIn.disabled = adjustSel.value !== 'new';
    });

    this.backdrop.querySelector('#jira-wl-submit')?.addEventListener('click', async () => {
      const btn = this.backdrop.querySelector('#jira-wl-submit') as HTMLButtonElement;
      const timeSpent = (this.backdrop.querySelector('#jira-wl-time') as HTMLInputElement).value.trim();
      const startedVal = (this.backdrop.querySelector('#jira-wl-started') as HTMLInputElement).value;
      const comment = (this.backdrop.querySelector('#jira-wl-comment') as HTMLTextAreaElement).value.trim();
      const adjustEstimate = adjustSel.value as 'auto' | 'leave' | 'new';
      const newEstimate = newEstIn.value.trim();

      if (!timeSpent) {
        this.onNotify('Informe o tempo trabalhado (ex: 2h, 1h 30m, 45m).');
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Logging...';
      try {
        await jiraClient.addWorklog(issue.key, {
          timeSpent,
          comment: comment || undefined,
          started: startedVal ? new Date(startedVal).toISOString() : undefined,
          adjustEstimate,
          newEstimate: adjustEstimate === 'new' && newEstimate ? newEstimate : undefined,
        });
        this.close();
        this.onNotify(`Logged ${timeSpent} on ${issue.key}`);
      } catch (err) {
        this.onNotify(`Log Work failed: ${(err as Error).message}`);
        btn.disabled = false;
        btn.textContent = 'Log Work';
      }
    });

    (this.backdrop.querySelector('#jira-wl-time') as HTMLInputElement | null)?.focus();
  }
}
