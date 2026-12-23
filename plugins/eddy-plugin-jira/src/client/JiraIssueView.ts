import type {
  JiraInsightsState,
  JiraIssueDetail,
  JiraProjectMeta,
  JiraWorkflowConfig,
} from '../jiraTypes.js';
import { iconSvg, renderExtensionSlot } from './runtimeBridge.js';
import { jiraClient } from './jiraClient.js';
import { openJiraAttachmentModal } from './JiraAttachmentModal.js';
import { renderJiraDescription } from './jiraDescriptionRenderer.js';

export interface JiraIssueViewCallbacks {
  onCreateTask: (projectKey?: string) => void;
  onLinkBranch: (issue: JiraIssueDetail) => void;
  onLogWork: (issue: JiraIssueDetail) => void;
  onOpenIssueKey: (key: string, summary?: string) => void;
  onOpenFile: (relPath: string) => void;
  onOpenSettings: () => void;
  getWorkflowConfig: () => JiraWorkflowConfig | undefined;
  onRunWorkflow: (issueKey: string, mode: 'insights' | 'develop') => Promise<void>;
  onSyncAll: () => void;
  onNotify: (msg: string) => void;
  onTitleUpdated: (key: string, summary: string) => void;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function initials(name?: string): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days} day${days === 1 ? '' : 's'} ago`;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const timeStr = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `Today, ${timeStr}`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + `, ${timeStr}`;
}

export class JiraIssueView {
  private container: HTMLElement;
  private callbacks: JiraIssueViewCallbacks;
  private currentKey: string | null = null;
  private currentIssue: JiraIssueDetail | null = null;
  private currentMeta: JiraProjectMeta | null = null;
  private insightsState: JiraInsightsState | null = null;
  private runningWorkflow: 'insights' | 'develop' | null = null;
  private loading = false;
  private error: string | null = null;
  private editingTitle = false;
  private editingDescription = false;
  private commentDraft = '';
  private editingCommentId: string | null = null;
  private editingCommentDraft = '';
  private visibleComments = 5;

  constructor(container: HTMLElement, callbacks: JiraIssueViewCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    jiraClient.onIssueUpdated((key, detail) => {
      if (this.currentKey === key && detail) {
        this.currentIssue = detail;
        this.render();
      }
    });
  }

  public show(issueKey: string | null) {
    if (!issueKey) {
      this.currentKey = null;
      this.container.classList.add('hidden');
      return;
    }

    const key = issueKey.toUpperCase();
    this.container.classList.remove('hidden');

    if (this.currentKey === key && this.currentIssue) {
      this.render();
      return;
    }

    this.currentKey = key;
    this.editingTitle = false;
    this.editingDescription = false;
    this.commentDraft = '';
    this.visibleComments = 5;
    this.insightsState = null;
    this.error = null;

    const cached = jiraClient.getCachedIssue(key);
    if (cached) {
      this.currentIssue = cached;
      this.loading = false;
      this.render();
      void this.loadProjectMeta(cached.project.key);
      void this.loadInsightFiles(key);
    } else {
      this.currentIssue = null;
      this.loading = true;
      this.render();
    }

    void this.loadIssue(key, true);
  }

  public hide() {
    this.container.classList.add('hidden');
  }

  public rerender() {
    if (this.currentKey && !this.container.classList.contains('hidden')) {
      this.render();
    }
  }

  public async refreshCurrent() {
    if (!this.currentKey) return;
    await this.loadIssue(this.currentKey, true);
  }

  public refreshInsights() {
    if (!this.currentKey) return;
    void this.loadInsightFiles(this.currentKey);
  }

  private async loadInsightFiles(key: string) {
    try {
      const resp = await jiraClient.fetchInsightFiles(key);
      if (this.currentKey !== key) return;
      this.insightsState = resp;
      this.render();
    } catch {
      // ignore
    }
  }

  private async loadIssue(key: string, force: boolean) {
    try {
      const detail = await jiraClient.fetchIssue(key, force);
      if (this.currentKey !== key) return;
      this.currentIssue = detail;
      this.loading = false;
      this.error = null;
      this.callbacks.onTitleUpdated(detail.key, detail.summary);
      this.render();
      void this.loadProjectMeta(detail.project.key);
      void this.loadInsightFiles(key);
    } catch (err) {
      if (this.currentKey !== key) return;
      this.loading = false;
      this.error = (err as Error).message;
      this.render();
    }
  }

  private async loadProjectMeta(projectKey: string) {
    if (!projectKey) return;
    try {
      const meta = await jiraClient.fetchProjectMeta(projectKey);
      if (this.currentIssue?.project.key === projectKey) {
        this.currentMeta = meta;
        this.render();
      }
    } catch {
      // non-fatal
    }
  }

  private render() {
    if (this.loading && !this.currentIssue) {
      this.container.innerHTML = `
        <div class="jira-view-wrap">
          <div style="padding:36px 0;text-align:center;color:var(--fg-muted)">
            Loading Jira issue <strong>${escapeHtml(this.currentKey || '')}</strong>...
          </div>
        </div>
      `;
      return;
    }

    if (this.error && !this.currentIssue) {
      this.container.innerHTML = `
        <div class="jira-view-wrap">
          <div class="jira-perm-banner" style="background:rgba(239,68,68,0.12);border-color:rgba(239,68,68,0.35);color:#f87171">
            ${iconSvg('alertTriangle', 16)}
            <span>Could not load ${escapeHtml(this.currentKey || '')}: ${escapeHtml(this.error)}</span>
            <button type="button" class="jira-btn" id="jira-v-retry" style="margin-left:auto">Retry</button>
          </div>
        </div>
      `;
      this.container.querySelector('#jira-v-retry')?.addEventListener('click', () => {
        if (this.currentKey) void this.loadIssue(this.currentKey, true);
      });
      return;
    }

    const issue = this.currentIssue;
    if (!issue) return;

    const statusSnap = jiraClient.getState().status;
    const writesAllowed = statusSnap?.allowWriteActions !== false;
    const perms = issue.permissions;
    const canEdit = writesAllowed && perms.EDIT_ISSUES;
    const canTransition = writesAllowed && perms.TRANSITION_ISSUES;
    const canComment = writesAllowed && perms.ADD_COMMENTS;
    const canAssign = writesAllowed && perms.ASSIGN_ISSUES;
    const canCreate = writesAllowed && perms.CREATE_ISSUES;
    const canLogWork = writesAllowed && perms.WORK_ON_ISSUES;
    const me = statusSnap?.user;

    const wfCfg = this.callbacks.getWorkflowConfig();
    const showInsightsBtn = wfCfg?.showInsightsButton !== false;
    const showDevelopBtn = wfCfg?.showDevelopButton !== false;
    const insightFiles = this.insightsState?.files || [];
    const hasInsights = Boolean(this.insightsState?.hasInsights);
    const insightsApproved = Boolean(this.insightsState?.approved && hasInsights);
    const canDevelop = hasInsights && insightsApproved && !this.runningWorkflow;

    const priorities = this.currentMeta?.priorities?.length
      ? this.currentMeta.priorities
      : jiraClient.getState().priorities;

    const sprints = this.currentMeta?.sprints || [];

    // Status dropdown options (current + transitions)
    const statusOptions: string[] = [
      `<option value="" selected>${escapeHtml(issue.status.name.toUpperCase())}</option>`,
      ...issue.transitions
        .filter((t) => t.to.name.toLowerCase() !== issue.status.name.toLowerCase())
        .map(
          (t) =>
            `<option value="${escapeHtml(t.id)}">${escapeHtml(t.to.name.toUpperCase())} (${escapeHtml(t.name)})</option>`,
        ),
    ];

    // Priority options
    const prioNames = new Set(priorities.map((p) => p.name));
    if (issue.priority?.name) prioNames.add(issue.priority.name);
    const prioOptions = Array.from(prioNames).map(
      (name) => `<option value="${escapeHtml(name)}" ${issue.priority?.name === name ? 'selected' : ''}>${escapeHtml(name)}</option>`,
    );

    // Assignee options
    const assigneeOptions: string[] = [];
    const curAssigneeVal = issue.assignee ? issue.assignee.name : '__unassigned__';
    if (issue.assignee) {
      const isMe = me && (me.name === issue.assignee.name || me.id === issue.assignee.id);
      assigneeOptions.push(
        `<option value="${escapeHtml(issue.assignee.name)}" selected>${escapeHtml(issue.assignee.displayName)}${isMe ? ' (Me)' : ''}</option>`,
      );
    }
    if (me && (!issue.assignee || (me.name !== issue.assignee.name && me.id !== issue.assignee.id))) {
      assigneeOptions.push(`<option value="me">${escapeHtml(me.displayName)} (Me)</option>`);
    }
    assigneeOptions.push(
      `<option value="__unassigned__" ${!issue.assignee ? 'selected' : ''}>Unassigned</option>`,
    );

    // Sprint options
    const sprintMap = new Map<number, string>();
    if (issue.sprint) sprintMap.set(issue.sprint.id, issue.sprint.name);
    for (const sp of sprints) {
      if (!sprintMap.has(sp.id)) sprintMap.set(sp.id, `${sp.name}${sp.state === 'active' ? ' (Active)' : ''}`);
    }
    const sprintOptions = [
      `<option value="">—</option>`,
      ...Array.from(sprintMap.entries()).map(
        ([id, name]) => `<option value="${id}" ${issue.sprint?.id === id ? 'selected' : ''}>${escapeHtml(name)}</option>`,
      ),
    ];

    // Git branch section
    const gitHtml = issue.git.isRepo
      ? `
        <div class="jira-card">
          <div class="jira-git-card-body">
            <div class="jira-git-branch-line">
              <span style="color:var(--fg-muted);display:inline-flex;align-items:center;gap:5px">
                ${iconSvg('gitBranch', 14)} Git Branch:
              </span>
              ${
                issue.git.connectedBranch
                  ? `<span class="jira-git-branch-name">${escapeHtml(issue.git.connectedBranch)}</span><span class="jira-git-connected">(connected)</span>`
                  : `<span style="color:var(--fg-dim)">Not linked (current: <code>${escapeHtml(issue.git.currentBranch || 'HEAD')}</code>)</span>`
              }
              <button type="button" class="jira-btn" id="jira-v-git-link-inline" style="margin-left:auto;height:24px;font-size:11px">
                ${iconSvg('gitBranch', 12)} ${issue.git.connectedBranch ? 'Switch / New Branch' : 'Link Branch'}
              </button>
            </div>
            ${
              issue.git.commits.length > 0
                ? `<div style="display:flex;flex-direction:column;gap:4px">
                    ${issue.git.commits
                      .slice(0, 4)
                      .map(
                        (c) => `
                          <div class="jira-git-commit">
                            <span style="color:var(--fg-dim)">Commits:</span>
                            <span class="jira-git-hash">[${escapeHtml(c.shortHash)}]</span>
                            <span style="color:var(--fg)">"${escapeHtml(c.subject)}"</span>
                            <span style="margin-left:auto;font-size:11px;color:var(--fg-dim)">${escapeHtml(c.date)}</span>
                          </div>
                        `,
                      )
                      .join('')}
                  </div>`
                : `<div style="font-size:11.5px;color:var(--fg-dim)">No local commits referencing ${escapeHtml(issue.key)} yet.</div>`
            }
          </div>
        </div>
      `
      : '';

    // Parent / Subtasks section
    const relationsHtml =
      issue.parent || (issue.subtasks && issue.subtasks.length > 0)
        ? `
          <div class="jira-card">
            <div class="jira-card-header">
              <span>Hierarchy & Related Tasks</span>
            </div>
            <div class="jira-card-body" style="display:flex;flex-direction:column;gap:7px">
              ${
                issue.parent
                  ? `<div style="display:flex;align-items:center;gap:8px;font-size:12px">
                      <span style="color:var(--fg-muted)">Parent:</span>
                      <button type="button" class="jira-link-issue-btn" data-open-rel="${escapeHtml(issue.parent.key)}" data-open-summary="${escapeHtml(issue.parent.summary)}">${escapeHtml(issue.parent.key)}</button>
                      <span>${escapeHtml(issue.parent.summary)}</span>
                      ${issue.parent.status ? `<span class="jira-status-pill new" style="margin-left:auto">${escapeHtml(issue.parent.status)}</span>` : ''}
                    </div>`
                  : ''
              }
              ${
                issue.subtasks && issue.subtasks.length > 0
                  ? issue.subtasks
                      .map(
                        (st) => `
                          <div style="display:flex;align-items:center;gap:8px;font-size:12px">
                            <span style="color:var(--fg-muted)">Subtask:</span>
                            <button type="button" class="jira-link-issue-btn" data-open-rel="${escapeHtml(st.key)}" data-open-summary="${escapeHtml(st.summary)}">${escapeHtml(st.key)}</button>
                            <span>${escapeHtml(st.summary)}</span>
                            ${st.status ? `<span class="jira-status-pill new" style="margin-left:auto">${escapeHtml(st.status)}</span>` : ''}
                          </div>
                        `,
                      )
                      .join('')
                  : ''
              }
            </div>
          </div>
        `
        : '';

    // Insights card (.insights/<KEY>/)
    const insightsCardHtml = `
      <div class="jira-card">
        <div class="jira-card-header">
          <span style="display:inline-flex;align-items:center;gap:7px">
            ${iconSvg('sparkles', 14)}
            <span>Insights &amp; Contexto</span>
            <span class="jira-insights-badge">.insights/${escapeHtml(issue.key)}/</span>
            ${insightsApproved ? `<span class="jira-approved-badge">${iconSvg('check', 11)} Aprovado</span>` : ''}
          </span>
          <div style="display:flex;align-items:center;gap:5px">
            <button type="button" class="jira-sb-icon-btn" id="jira-v-insights-refresh" title="Atualizar lista de arquivos .insights/${escapeHtml(issue.key)}/">
              ${iconSvg('refresh', 13)}
            </button>
            <button type="button" class="jira-sb-icon-btn" id="jira-v-insights-config" title="Configurar CLI de IA, prompts, visibilidade dos botões e padrões da equipe">
              ${iconSvg('settings', 13)}
            </button>
          </div>
        </div>
        <div class="jira-card-body" style="padding:11px 14px">
          ${
            insightFiles.length > 0
              ? `<div class="jira-insights-list">
                  ${insightFiles
                    .map(
                      (f) => `
                        <button type="button" class="jira-insight-chip" data-open-insight="${escapeHtml(f.relativePath)}" title="Abrir ${escapeHtml(f.relativePath)} no editor">
                          ${iconSvg('fileMarkdown', 13)}
                          <span>${escapeHtml(f.name)}</span>
                        </button>
                      `,
                    )
                    .join('')}
                </div>
                <div style="font-size:11px;color:var(--fg-dim);margin-top:8px">
                  Pasta não trackeada no Git (<code>.git/info/exclude</code>). Clique em qualquer arquivo <code>.md</code> acima para abrir e revisar.
                </div>`
              : `<div style="font-size:12px;color:var(--fg-muted);line-height:1.45">
                  Nenhum insight gerado ainda para <strong>${escapeHtml(issue.key)}</strong>. Clique em <strong>✨ Gerar Insights</strong> para criar <code>.insights/${escapeHtml(issue.key)}/</code> (não trackeada) e gerar os documentos <code>.md</code> separados por contexto com sua CLI de IA.
                </div>`
          }
          <div class="jira-insight-approval-row ${insightsApproved ? 'approved' : ''}">
            <label class="checkbox-row" style="font-size:12px;cursor:${hasInsights ? 'pointer' : 'not-allowed'};opacity:${hasInsights ? '1' : '0.55'}">
              <input type="checkbox" id="jira-v-insights-approve" ${insightsApproved ? 'checked' : ''} ${hasInsights ? '' : 'disabled'} />
              <span><strong>Insights revisados e aprovados</strong> — habilitar botão <code>Desenvolver Task</code></span>
            </label>
            ${
              !hasInsights
                ? `<span style="font-size:11px;color:var(--fg-dim)">Gere os arquivos de insights primeiro</span>`
                : this.insightsState?.approvedAt
                  ? `<span style="font-size:11px;color:#4ade80">Aprovado ${escapeHtml(formatRelativeTime(this.insightsState.approvedAt))}</span>`
                  : ''
            }
          </div>
        </div>
      </div>
    `;

    // Comments section
    const COMMENT_PAGE = 5;
    const COMMENT_MAX = 20;
    const sortedComments = [...issue.comments].sort(
      (a, b) => new Date(b.created).getTime() - new Date(a.created).getTime(),
    );
    const cappedComments = sortedComments.slice(0, COMMENT_MAX);
    const shownCount = Math.min(this.visibleComments, cappedComments.length);
    const hasMoreToLoad = shownCount < cappedComments.length;
    const exceedsLimit = sortedComments.length > COMMENT_MAX && !hasMoreToLoad;
    const commentsFooterHtml =
      (hasMoreToLoad
        ? `<button type="button" class="jira-btn" id="jira-v-load-more-comments" style="margin-bottom:10px">Load more comments (${Math.min(COMMENT_PAGE, cappedComments.length - shownCount)})</button>`
        : '') +
      (exceedsLimit
        ? `<div style="font-size:12px;color:var(--fg-dim);margin-bottom:10px">O Restante dos comentários deverá ser visualizado no site.</div>`
        : '');
    // Build authenticated proxy URL map for Jira attachments (images in description/comments + attachments card)
    const tokenParam = encodeURIComponent(
      sessionStorage.getItem('eddy_token') ||
        new URLSearchParams(window.location.search).get('token') ||
        '',
    );
    const attachmentUrlMap = new Map<string, string>();
    const attachments = issue.attachments || [];
    for (const att of attachments) {
      if (att.filename && att.content) {
        const proxyUrl = `/api/plugins/run/jira/attachment?url=${encodeURIComponent(att.content)}${tokenParam ? `&token=${tokenParam}` : ''}`;
        attachmentUrlMap.set(att.filename.toLowerCase(), proxyUrl);
      }
    }

    const attachmentsCardHtml =
      attachments.length > 0
        ? `
          <div class="jira-card">
            <div class="jira-card-header">
              <span>Attachments (${attachments.length})</span>
            </div>
            <div class="jira-card-body">
              <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px">
                ${attachments
                  .map((att, idx) => {
                    const proxyUrl = `/api/plugins/run/jira/attachment?url=${encodeURIComponent(att.content)}${tokenParam ? `&token=${tokenParam}` : ''}`;
                    const isImg = att.mimeType.startsWith('image/');
                    const sizeKb = att.size >= 1024 * 1024 ? `${(att.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(att.size / 1024))} KB`;
                    return `
                      <button type="button" class="jira-att-card" data-att-idx="${idx}" style="display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--border);border-radius:6px;text-align:left;cursor:pointer;color:var(--fg);background:var(--bg)">
                        ${isImg ? `<img src="${escapeHtml(proxyUrl)}" alt="${escapeHtml(att.filename)}" loading="lazy" style="width:100%;height:96px;object-fit:cover;border-radius:4px;background:var(--bg-elevated)" />` : `<div style="height:48px;display:flex;align-items:center;justify-content:center;font-size:20px;background:var(--bg-elevated);border-radius:4px">📎</div>`}
                        <span style="font-size:11.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;width:100%" title="${escapeHtml(att.filename)}">${escapeHtml(att.filename)}</span>
                        <span style="font-size:10.5px;color:var(--fg-muted)">${escapeHtml(sizeKb)}</span>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          </div>
        `
        : '';

    const commentsListHtml =
      issue.comments.length > 0
        ? cappedComments
            .slice(0, shownCount)
            .map((cm) => {
              const isEditingThis = this.editingCommentId === cm.id;
              const actionsHtml =
                canComment && !isEditingThis
                  ? `<span style="margin-left:auto;display:inline-flex;gap:4px">
                      <button type="button" class="jira-btn" style="padding:1px 6px;font-size:11px" data-edit-comment="${escapeHtml(cm.id)}" title="Edit comment">✏️</button>
                      <button type="button" class="jira-btn" style="padding:1px 6px;font-size:11px;color:#f87171" data-delete-comment="${escapeHtml(cm.id)}" title="Delete comment">🗑️</button>
                    </span>`
                  : '';
              const bodyHtml = isEditingThis
                ? `<div style="display:flex;flex-direction:column;gap:6px;margin-top:6px">
                    <textarea class="jira-comment-input" id="jira-v-edit-comment-input" rows="3">${escapeHtml(this.editingCommentDraft)}</textarea>
                    <div style="display:flex;gap:6px">
                      <button type="button" class="jira-btn jira-btn-primary" id="jira-v-edit-comment-save" data-comment-id="${escapeHtml(cm.id)}">Save</button>
                      <button type="button" class="jira-btn" id="jira-v-edit-comment-cancel">Cancel</button>
                    </div>
                  </div>`
                : `<div class="jira-markdown-body jira-desc-wiki">${renderJiraDescription(cm.body, 'Empty comment.', attachmentUrlMap)}</div>`;
              return `
                <div class="jira-comment-item" data-comment-item="${escapeHtml(cm.id)}">
                  <div class="jira-avatar">${escapeHtml(initials(cm.author.displayName))}</div>
                  <div class="jira-comment-content">
                    <div class="jira-comment-meta" style="display:flex;align-items:center;gap:6px">
                      <span class="jira-comment-author">${escapeHtml(cm.author.displayName)}</span>
                      <span class="jira-comment-time">• ${escapeHtml(formatRelativeTime(cm.created))}</span>
                      ${actionsHtml}
                    </div>
                    ${bodyHtml}
                  </div>
                </div>
              `;
            })
            .join('') + commentsFooterHtml
        : `<div style="font-size:12px;color:var(--fg-dim);margin-bottom:10px">No comments yet.</div>`;

    const titleSection = this.editingTitle
      ? `
        <div class="jira-view-title-row">
          <input type="text" class="jira-title-edit-input" id="jira-v-title-input" value="${escapeHtml(issue.summary)}" />
          <button type="button" class="jira-btn jira-btn-primary" id="jira-v-title-save">Save</button>
          <button type="button" class="jira-btn" id="jira-v-title-cancel">Cancel</button>
        </div>
      `
      : `
        <div class="jira-view-title-row">
          <h1 class="jira-view-title">${escapeHtml(issue.summary)}</h1>
          ${
            canEdit
              ? `<button type="button" class="jira-sb-icon-btn" id="jira-v-title-edit" title="Edit summary">${iconSvg('pencil', 14)}</button>`
              : ''
          }
        </div>
      `;

    const descriptionBody = this.editingDescription
      ? `
        <textarea class="jira-desc-editor" id="jira-v-desc-textarea">${escapeHtml(issue.description || '')}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px">
          <button type="button" class="jira-btn" id="jira-v-desc-cancel">Cancel</button>
          <button type="button" class="jira-btn jira-btn-primary" id="jira-v-desc-save">Save Description</button>
        </div>
      `
      : `<div class="jira-markdown-body jira-desc-wiki">${renderJiraDescription(issue.description || '', 'No description provided.', attachmentUrlMap)}</div>`;

    this.container.innerHTML = `
      <div class="jira-view-wrap">
        <div class="jira-view-breadcrumb">
          <span>${escapeHtml(issue.project.name)} (${escapeHtml(issue.project.key)})</span>
          <span>/</span>
          <strong style="color:var(--fg)">${escapeHtml(issue.key)}</strong>
          ${issue.issueType ? `<span class="pill-tag" style="margin-left:4px">${escapeHtml(issue.issueType.name)}</span>` : ''}
          ${
            !writesAllowed
              ? `<span class="pill-tag readonly" style="margin-left:auto" title="allowWriteActions is disabled in Settings → Jira">JIRA READ-ONLY MODE</span>`
              : ''
          }
        </div>

        ${titleSection}

        <div class="jira-view-toolbar">
          ${
            showInsightsBtn
              ? `<button type="button" class="jira-btn jira-btn-insights" id="jira-v-gen-insights" ${this.runningWorkflow ? 'disabled' : ''} title="Cria .insights/${escapeHtml(issue.key)}/ (não trackeada) e executa o prompt de Insights com a CLI de IA configurada">
                  ${iconSvg('sparkles', 13)} ${this.runningWorkflow === 'insights' ? 'Gerando Insights...' : 'Gerar Insights'}
                </button>`
              : ''
          }
          ${
            showDevelopBtn
              ? `<button type="button" class="jira-btn jira-btn-develop" id="jira-v-develop-task" ${canDevelop ? '' : 'disabled'} title="${canDevelop ? `Executa o fluxo de desenvolvimento para ${escapeHtml(issue.key)} usando os insights aprovados` : !hasInsights ? 'Bloqueado: gere os insights primeiro na seção Insights & Contexto' : 'Bloqueado: marque a flag "Insights revisados e aprovados" na seção Insights & Contexto'}">
                  ${iconSvg('code', 13)} ${this.runningWorkflow === 'develop' ? 'Iniciando Dev...' : 'Desenvolver Task'}
                </button>`
              : ''
          }
          <button type="button" class="jira-btn jira-btn-primary" id="jira-v-create" ${canCreate ? '' : 'disabled'} title="${canCreate ? 'Create a new Jira task' : 'Requires CREATE_ISSUES permission'}">
            ${iconSvg('plus', 13)} Create Task
          </button>
          <button type="button" class="jira-btn" id="jira-v-log-work" ${canLogWork ? '' : 'disabled'} title="${canLogWork ? 'Log work hours on this issue' : 'Requires WORK_ON_ISSUES permission & write actions enabled'}">
            ${iconSvg('history', 13)} Log Work
          </button>
          <button type="button" class="jira-btn" id="jira-v-link-branch" ${issue.git.isRepo ? '' : 'disabled'}>
            ${iconSvg('gitBranch', 13)} Link Branch
          </button>
          <button type="button" class="jira-btn" id="jira-v-open-browser">
            ${iconSvg('externalLink', 13)} Open in Browser
          </button>
          <button type="button" class="jira-btn" id="jira-v-refresh">
            ${iconSvg('refresh', 13)} Refresh
          </button>
          <button type="button" class="jira-btn" id="jira-v-sync">
            ${iconSvg('rotateCcw', 13)} Sync
          </button>
        </div>

        <div class="jira-issue-grid">
          <div class="jira-issue-main">
            <div class="jira-card">
              <div class="jira-card-header">
                <span>Description</span>
                <button type="button" class="jira-btn" id="jira-v-edit-desc" style="height:24px;font-size:11.5px" ${canEdit ? '' : 'disabled'} title="${canEdit ? 'Edit description' : 'Requires EDIT_ISSUES permission'}">
                  ${iconSvg('pencil', 12)} ${this.editingDescription ? 'Editing...' : 'Edit Description'}
                </button>
              </div>
              <div class="jira-card-body">${descriptionBody}</div>
            </div>

            ${insightsCardHtml}
            ${attachmentsCardHtml}
            ${gitHtml}
            <div id="jira-v-ext-slot"></div>
            ${relationsHtml}

            <div class="jira-card">
              <div class="jira-card-header">
                <span>Comments (${issue.comments.length})</span>
              </div>
              <div class="jira-card-body">
                <div class="jira-comment-list">${commentsListHtml}</div>
                <div class="jira-comment-composer">
                  <textarea id="jira-v-comment-input" placeholder="${canComment ? 'Add a comment... (Markdown supported)' : 'Commenting disabled (no ADD_COMMENTS permission or Read-Only mode)'}" ${canComment ? '' : 'disabled'}>${escapeHtml(this.commentDraft)}</textarea>
                  <div class="jira-comment-toolbar">
                    <div class="jira-fmt-btns">
                      <button type="button" class="jira-fmt-btn" data-fmt="bold" title="Bold" ${canComment ? '' : 'disabled'}><strong>B</strong></button>
                      <button type="button" class="jira-fmt-btn" data-fmt="italic" title="Italic" ${canComment ? '' : 'disabled'}><em>I</em></button>
                      <button type="button" class="jira-fmt-btn" data-fmt="strike" title="Strikethrough" ${canComment ? '' : 'disabled'}><s>S</s></button>
                      <button type="button" class="jira-fmt-btn" data-fmt="code" title="Code" ${canComment ? '' : 'disabled'}>&lt;&gt;</button>
                      <button type="button" class="jira-fmt-btn" data-fmt="ul" title="Bullet list" ${canComment ? '' : 'disabled'}>•</button>
                      <button type="button" class="jira-fmt-btn" data-fmt="ol" title="Numbered list" ${canComment ? '' : 'disabled'}>1.</button>
                      <button type="button" class="jira-fmt-btn" id="jira-v-attach-img" title="Upload and insert image into comment" ${canComment ? '' : 'disabled'}>📷</button>
                      <input type="file" id="jira-v-attach-img-input" accept="image/*" style="display:none" />
                    </div>
                    <button type="button" class="jira-btn jira-btn-primary" id="jira-v-post-comment" style="height:26px" ${canComment ? '' : 'disabled'}>
                      Post Comment
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <aside class="jira-meta-card">
            <div class="jira-meta-row">
              <span class="jira-meta-label">Status</span>
              <div class="jira-meta-control">
                <select id="jira-m-status" ${canTransition ? '' : 'disabled'}>${statusOptions.join('')}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Priority</span>
              <div class="jira-meta-control">
                <select id="jira-m-priority" ${canEdit ? '' : 'disabled'}>${prioOptions.join('')}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Assignee</span>
              <div class="jira-meta-control">
                <select id="jira-m-assignee" ${canAssign ? '' : 'disabled'}>${assigneeOptions.join('')}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Reporter</span>
              <div class="jira-meta-control">
                <div class="jira-meta-readonly">
                  <span class="jira-avatar sm">${escapeHtml(initials(issue.reporter?.displayName))}</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(issue.reporter?.displayName || 'Unknown')}</span>
                </div>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Story Points</span>
              <div class="jira-meta-control">
                <input type="number" id="jira-m-points" min="0" step="0.5" value="${issue.storyPoints !== null && issue.storyPoints !== undefined ? String(issue.storyPoints) : ''}" placeholder="—" ${canEdit ? '' : 'disabled'} />
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Orig. Estimate</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-estimate" value="${escapeHtml(issue.timeTracking?.originalEstimate || '')}" placeholder="ex: 1d 2h, 4h, 30m" ${canEdit ? '' : 'disabled'} />
              </div>
            </div>
            ${
              issue.timeTracking?.remainingEstimate || issue.timeTracking?.timeSpent || canLogWork
                ? `<div class="jira-meta-row">
                    <span class="jira-meta-label">Time Tracking</span>
                    <div class="jira-meta-ts-val" style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;color:var(--fg-muted)">
                      <span>
                        ${issue.timeTracking?.remainingEstimate ? `Rem: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking.remainingEstimate)}</strong>` : ''}
                        ${issue.timeTracking?.remainingEstimate && issue.timeTracking?.timeSpent ? ' · ' : ''}
                        ${issue.timeTracking?.timeSpent ? `Logged: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking.timeSpent)}</strong>` : !issue.timeTracking?.remainingEstimate ? '0m logged' : ''}
                      </span>
                      ${canLogWork ? `<button type="button" class="jira-link-issue-btn" id="jira-m-log-work" style="font-size:11px">+ Log</button>` : ''}
                    </div>
                  </div>`
                : ''
            }

            <div class="jira-meta-row">
              <span class="jira-meta-label">Sprint</span>
              <div class="jira-meta-control">
                <select id="jira-m-sprint" ${canEdit ? '' : 'disabled'}>${sprintOptions.join('')}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Components</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-components" value="${escapeHtml(issue.components.join(', '))}" placeholder="e.g. Backend, API" ${canEdit ? '' : 'disabled'} />
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Labels</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-labels" value="${escapeHtml(issue.labels.join(', '))}" placeholder="e.g. bug, urgent" ${canEdit ? '' : 'disabled'} />
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Fix Version</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-versions" value="${escapeHtml(issue.fixVersions.join(', '))}" placeholder="e.g. v2.4.0" ${canEdit ? '' : 'disabled'} />
              </div>
            </div>

            <div class="jira-meta-timestamps">
              <div class="jira-meta-row">
                <span class="jira-meta-label">Created</span>
                <span class="jira-meta-ts-val">${escapeHtml(formatDateTime(issue.created))}</span>
              </div>
              <div class="jira-meta-row">
                <span class="jira-meta-label">Updated</span>
                <span class="jira-meta-ts-val">${escapeHtml(formatRelativeTime(issue.updated))}</span>
              </div>
            </div>

            <button type="button" class="jira-btn jira-save-btn" id="jira-m-save" disabled>
              Save Changes
            </button>
          </aside>
        </div>
      </div>
    `;

    this.bindEvents(issue, curAssigneeVal);
  }

  private bindEvents(issue: JiraIssueDetail, initialAssignee: string) {
    // AI Workflow buttons (Gerar Insights & Desenvolver Task)
    const runWorkflow = async (mode: 'insights' | 'develop') => {
      if (this.runningWorkflow) return;
      this.runningWorkflow = mode;
      this.render();
      try {
        await this.callbacks.onRunWorkflow(issue.key, mode);
        await this.loadInsightFiles(issue.key);
      } finally {
        this.runningWorkflow = null;
        this.render();
      }
    };

    this.container.querySelector('#jira-v-gen-insights')?.addEventListener('click', () => {
      void runWorkflow('insights');
    });
    this.container.querySelector('#jira-v-develop-task')?.addEventListener('click', () => {
      void runWorkflow('develop');
    });
    this.container.querySelector('#jira-v-insights-refresh')?.addEventListener('click', () => {
      void this.loadInsightFiles(issue.key);
    });
    this.container.querySelector('#jira-v-insights-config')?.addEventListener('click', () => {
      this.callbacks.onOpenSettings();
    });
    this.container.querySelector('#jira-v-insights-approve')?.addEventListener('change', async (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      try {
        this.insightsState = await jiraClient.setInsightsApproval(issue.key, checked);
        this.render();
        this.callbacks.onNotify(
          checked
            ? `Insights de ${issue.key} aprovados — "Desenvolver Task" habilitado!`
            : `Aprovação dos insights de ${issue.key} removida.`,
        );
      } catch (err) {
        this.callbacks.onNotify((err as Error).message);
        this.render();
      }
    });
    this.container.querySelector('#jira-v-log-work')?.addEventListener('click', () => {
      this.callbacks.onLogWork(issue);
    });
    this.container.querySelector('#jira-m-log-work')?.addEventListener('click', () => {
      this.callbacks.onLogWork(issue);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-open-insight]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const relPath = btn.dataset.openInsight!;
        this.callbacks.onOpenFile(relPath);
      });
    });

    // Toolbar
    this.container.querySelector('#jira-v-create')?.addEventListener('click', () => {
      this.callbacks.onCreateTask(issue.project.key);
    });
    this.container.querySelector('#jira-v-link-branch')?.addEventListener('click', () => {
      this.callbacks.onLinkBranch(issue);
    });
    this.container.querySelector('#jira-v-git-link-inline')?.addEventListener('click', () => {
      this.callbacks.onLinkBranch(issue);
    });
    this.container.querySelector('#jira-v-open-browser')?.addEventListener('click', () => {
      void jiraClient
        .openInBrowser(issue.key, issue.browseUrl)
        .catch((err) => this.callbacks.onNotify(`Open browser failed: ${(err as Error).message}`));
    });
    this.container.querySelector('#jira-v-refresh')?.addEventListener('click', () => {
      void this.loadIssue(issue.key, true);
      this.callbacks.onNotify(`Refreshed ${issue.key}`);
    });
    this.container.querySelector('#jira-v-sync')?.addEventListener('click', () => {
      void this.loadIssue(issue.key, true);
      this.callbacks.onSyncAll();
      this.callbacks.onNotify(`Synced Jira & Git for ${issue.key}`);
    });

    // Related issues
    this.container.querySelectorAll<HTMLButtonElement>('[data-open-rel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.callbacks.onOpenIssueKey(btn.dataset.openRel!, btn.dataset.openSummary);
      });
    });

    // Title inline edit
    this.container.querySelector('#jira-v-title-edit')?.addEventListener('click', () => {
      this.editingTitle = true;
      this.render();
      (this.container.querySelector('#jira-v-title-input') as HTMLInputElement | null)?.focus();
    });
    this.container.querySelector('#jira-v-title-cancel')?.addEventListener('click', () => {
      this.editingTitle = false;
      this.render();
    });
    this.container.querySelector('#jira-v-title-save')?.addEventListener('click', async () => {
      const val = (this.container.querySelector('#jira-v-title-input') as HTMLInputElement).value.trim();
      if (!val || val === issue.summary) {
        this.editingTitle = false;
        this.render();
        return;
      }
      try {
        await jiraClient.updateIssue(issue.key, { summary: val });
        this.editingTitle = false;
        this.callbacks.onNotify(`Updated summary for ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Update failed: ${(err as Error).message}`);
      }
    });

    // Description edit
    this.container.querySelector('#jira-v-edit-desc')?.addEventListener('click', () => {
      this.editingDescription = !this.editingDescription;
      this.render();
      (this.container.querySelector('#jira-v-desc-textarea') as HTMLTextAreaElement | null)?.focus();
    });
    this.container.querySelector('#jira-v-desc-cancel')?.addEventListener('click', () => {
      this.editingDescription = false;
      this.render();
    });
    this.container.querySelector('#jira-v-desc-save')?.addEventListener('click', async () => {
      const text = (this.container.querySelector('#jira-v-desc-textarea') as HTMLTextAreaElement).value;
      try {
        await jiraClient.updateIssue(issue.key, { description: text });
        this.editingDescription = false;
        this.callbacks.onNotify(`Updated description for ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Update failed: ${(err as Error).message}`);
      }
    });

    this.container.querySelector('#jira-v-load-more-comments')?.addEventListener('click', () => {
      this.visibleComments = Math.min(this.visibleComments + 5, 20);
      this.render();
    });

    // Comment composer & markdown formatting toolbar
    const commentInput = this.container.querySelector('#jira-v-comment-input') as HTMLTextAreaElement | null;
    commentInput?.addEventListener('input', () => {
      this.commentDraft = commentInput.value;
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!commentInput) return;
        const fmt = btn.dataset.fmt!;
        const start = commentInput.selectionStart;
        const end = commentInput.selectionEnd;
        const sel = commentInput.value.slice(start, end) || 'text';
        let replacement = sel;
        if (fmt === 'bold') replacement = `**${sel}**`;
        else if (fmt === 'italic') replacement = `*${sel}*`;
        else if (fmt === 'strike') replacement = `~~${sel}~~`;
        else if (fmt === 'code') replacement = sel.includes('\n') ? `\`\`\`\n${sel}\n\`\`\`` : `\`${sel}\``;
        else if (fmt === 'ul') replacement = `- ${sel}`;
        else if (fmt === 'ol') replacement = `1. ${sel}`;

        commentInput.value = commentInput.value.slice(0, start) + replacement + commentInput.value.slice(end);
        this.commentDraft = commentInput.value;
        commentInput.focus();
        commentInput.setSelectionRange(start, start + replacement.length);
      });
    });

    // Open attachment preview modal (image zoom / video player / code highlight / download Save-As)
    const attachments = issue.attachments || [];
    const tokenParam = encodeURIComponent(
      sessionStorage.getItem('eddy_token') ||
        new URLSearchParams(window.location.search).get('token') ||
        '',
    );
    this.container.querySelectorAll<HTMLButtonElement>('.jira-att-card').forEach((card) => {
      card.addEventListener('click', () => {
        const idx = Number(card.dataset.attIdx);
        const att = attachments[idx];
        if (!att) return;
        const proxyUrl = `/api/plugins/run/jira/attachment?url=${encodeURIComponent(att.content)}${tokenParam ? `&token=${tokenParam}` : ''}`;
        openJiraAttachmentModal({
          filename: att.filename,
          mimeType: att.mimeType,
          size: att.size,
          rawJiraUrl: att.content,
          proxyUrl,
          onNotify: this.callbacks.onNotify,
        });
      });
    });

    this.container.querySelectorAll<HTMLImageElement>('.jira-wiki-img').forEach((imgEl) => {
      imgEl.style.cursor = 'zoom-in';
      imgEl.addEventListener('click', (e) => {
        e.preventDefault();
        const src = imgEl.getAttribute('src') || '';
        const alt = imgEl.getAttribute('alt') || 'image.png';
        const matched = attachments.find((a) => a.filename.toLowerCase() === alt.toLowerCase());
        openJiraAttachmentModal({
          filename: matched?.filename || alt,
          mimeType: matched?.mimeType || 'image/png',
          size: matched?.size,
          rawJiraUrl: matched?.content || src,
          proxyUrl: src,
          onNotify: this.callbacks.onNotify,
        });
      });
    });

    this.container.querySelectorAll<HTMLAnchorElement>('a.jira-wiki-attachment').forEach((linkEl) => {
      linkEl.addEventListener('click', (e) => {
        e.preventDefault();
        const href = linkEl.getAttribute('href') || '';
        const name = (linkEl.textContent || '').replace(/^📎\s*/, '').trim() || 'attachment';
        const matched = attachments.find((a) => a.filename.toLowerCase() === name.toLowerCase());
        openJiraAttachmentModal({
          filename: matched?.filename || name,
          mimeType: matched?.mimeType,
          size: matched?.size,
          rawJiraUrl: matched?.content || href,
          proxyUrl: href,
          onNotify: this.callbacks.onNotify,
        });
      });
    });

    const attachImgBtn = this.container.querySelector('#jira-v-attach-img') as HTMLButtonElement | null;
    const attachImgInput = this.container.querySelector('#jira-v-attach-img-input') as HTMLInputElement | null;
    attachImgBtn?.addEventListener('click', () => attachImgInput?.click());
    attachImgInput?.addEventListener('change', async () => {
      const file = attachImgInput.files?.[0];
      if (!file) return;
      attachImgBtn && (attachImgBtn.disabled = true);
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const base64 = btoa(bin);
        const token =
          sessionStorage.getItem('eddy_token') ||
          new URLSearchParams(window.location.search).get('token') ||
          '';
        const resp = await fetch(`/api/plugins/run/jira/issue/${encodeURIComponent(issue.key)}/attachments`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'X-Eddy-Token': token } : {}),
          },
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type || 'image/png',
            base64,
          }),
        });
        const data = (await resp.json()) as { ok?: boolean; attachment?: { filename: string }; error?: string };
        if (!resp.ok || !data.attachment) {
          throw new Error(data.error || `Upload failed (${resp.status})`);
        }
        const snippet = `\n!${data.attachment.filename}|thumbnail!\n`;
        if (commentInput) {
          commentInput.value += snippet;
          this.commentDraft = commentInput.value;
        }
        this.callbacks.onNotify(`Uploaded "${data.attachment.filename}" and inserted into comment.`);
      } catch (err) {
        this.callbacks.onNotify(`Image upload failed: ${(err as Error).message}`);
      } finally {
        if (attachImgBtn) attachImgBtn.disabled = false;
        attachImgInput.value = '';
      }
    });

    this.container.querySelector('#jira-v-post-comment')?.addEventListener('click', async () => {
      const btn = this.container.querySelector('#jira-v-post-comment') as HTMLButtonElement;
      const body = commentInput?.value.trim() || '';
      if (!body) {
        this.callbacks.onNotify('Write a comment before posting.');
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Posting...';
      try {
        await jiraClient.addComment(issue.key, body);
        this.commentDraft = '';
        this.callbacks.onNotify(`Posted comment on ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Comment failed: ${(err as Error).message}`);
        btn.disabled = false;
        btn.textContent = 'Post Comment';
      }
    });

    // Edit & Delete existing comments
    this.container.querySelectorAll<HTMLButtonElement>('[data-edit-comment]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = btn.dataset.editComment || '';
        const target = issue.comments.find((c) => c.id === cid);
        if (!target) return;
        this.editingCommentId = cid;
        this.editingCommentDraft = target.body;
        this.render();
      });
    });

    const editCommentInput = this.container.querySelector('#jira-v-edit-comment-input') as HTMLTextAreaElement | null;
    editCommentInput?.addEventListener('input', () => {
      this.editingCommentDraft = editCommentInput.value;
    });

    this.container.querySelector('#jira-v-edit-comment-cancel')?.addEventListener('click', () => {
      this.editingCommentId = null;
      this.editingCommentDraft = '';
      this.render();
    });

    this.container.querySelector('#jira-v-edit-comment-save')?.addEventListener('click', async () => {
      const btn = this.container.querySelector('#jira-v-edit-comment-save') as HTMLButtonElement | null;
      const cid = btn?.dataset.commentId || this.editingCommentId || '';
      const updatedBody = (editCommentInput?.value || this.editingCommentDraft).trim();
      if (!cid || !updatedBody) {
        this.callbacks.onNotify('Comment text cannot be empty.');
        return;
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Saving...';
      }
      try {
        await jiraClient.updateComment(issue.key, cid, updatedBody);
        this.editingCommentId = null;
        this.editingCommentDraft = '';
        this.callbacks.onNotify(`Updated comment on ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Update comment failed: ${(err as Error).message}`);
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Save';
        }
      }
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-delete-comment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = btn.dataset.deleteComment || '';
        if (!cid) return;
        if (!window.confirm('Delete this comment from Jira?')) return;
        btn.disabled = true;
        try {
          await jiraClient.deleteComment(issue.key, cid);
          this.callbacks.onNotify(`Deleted comment on ${issue.key}`);
        } catch (err) {
          this.callbacks.onNotify(`Delete comment failed: ${(err as Error).message}`);
          btn.disabled = false;
        }
      });
    });

    // Metadata sidebar dirty tracking & Save Changes
    const statusSel = this.container.querySelector('#jira-m-status') as HTMLSelectElement;
    const prioSel = this.container.querySelector('#jira-m-priority') as HTMLSelectElement;
    const assigneeSel = this.container.querySelector('#jira-m-assignee') as HTMLSelectElement;
    const pointsIn = this.container.querySelector('#jira-m-points') as HTMLInputElement;
    const estimateIn = this.container.querySelector('#jira-m-estimate') as HTMLInputElement;
    const sprintSel = this.container.querySelector('#jira-m-sprint') as HTMLSelectElement;
    const compsIn = this.container.querySelector('#jira-m-components') as HTMLInputElement;
    const labelsIn = this.container.querySelector('#jira-m-labels') as HTMLInputElement;
    const versionsIn = this.container.querySelector('#jira-m-versions') as HTMLInputElement;
    const saveBtn = this.container.querySelector('#jira-m-save') as HTMLButtonElement;

    const initialPoints = issue.storyPoints !== null && issue.storyPoints !== undefined ? String(issue.storyPoints) : '';
    const initialEstimate = issue.timeTracking?.originalEstimate || '';
    const initialSprint = issue.sprint ? String(issue.sprint.id) : '';
    const initialComps = issue.components.join(', ');
    const initialLabels = issue.labels.join(', ');
    const initialVersions = issue.fixVersions.join(', ');

    const checkDirty = () => {
      const dirty =
        statusSel.value !== '' ||
        prioSel.value !== (issue.priority?.name || '') ||
        assigneeSel.value !== initialAssignee ||
        pointsIn.value.trim() !== initialPoints ||
        estimateIn.value.trim() !== initialEstimate ||
        sprintSel.value !== initialSprint ||
        compsIn.value.trim() !== initialComps ||
        labelsIn.value.trim() !== initialLabels ||
        versionsIn.value.trim() !== initialVersions;

      saveBtn.disabled = !dirty;
      saveBtn.classList.toggle('jira-btn-primary', dirty);
    };

    [statusSel, prioSel, assigneeSel, pointsIn, estimateIn, sprintSel, compsIn, labelsIn, versionsIn].forEach((el) => {
      el?.addEventListener('change', checkDirty);
      el?.addEventListener('input', checkDirty);
    });

    saveBtn?.addEventListener('click', async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        const patch: Record<string, unknown> = {};
        if (statusSel.value) patch.transitionId = statusSel.value;
        if (prioSel.value !== (issue.priority?.name || '')) patch.priority = prioSel.value;
        if (assigneeSel.value !== initialAssignee) {
          patch.assignee = assigneeSel.value === '__unassigned__' ? null : assigneeSel.value;
        }
        if (pointsIn.value.trim() !== initialPoints) {
          patch.storyPoints = pointsIn.value.trim() === '' ? null : Number(pointsIn.value.trim());
        }
        if (estimateIn.value.trim() !== initialEstimate) {
          patch.originalEstimate = estimateIn.value.trim();
        }
        if (sprintSel.value !== initialSprint) {
          patch.sprintId = sprintSel.value === '' ? null : Number(sprintSel.value);
        }
        if (compsIn.value.trim() !== initialComps) {
          patch.components = compsIn.value.split(',').map((s) => s.trim()).filter(Boolean);
        }
        if (labelsIn.value.trim() !== initialLabels) {
          patch.labels = labelsIn.value.split(',').map((s) => s.trim()).filter(Boolean);
        }
        if (versionsIn.value.trim() !== initialVersions) {
          patch.fixVersions = versionsIn.value.split(',').map((s) => s.trim()).filter(Boolean);
        }

        await jiraClient.updateIssue(issue.key, patch);
        this.callbacks.onNotify(`Saved changes to ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Save failed: ${(err as Error).message}`);
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Changes';
      }
    });

    // Render cross-plugin extension slot (e.g. jira-github-bridge injects PRs, Branches & Sub-Jira Branches here!)
    const extSlot = this.container.querySelector('#jira-v-ext-slot') as HTMLElement | null;
    if (extSlot) {
      renderExtensionSlot('jira:issue-detail', extSlot, {
        issue,
        key: issue.key,
        openIssue: (k: string, summary?: string) => this.callbacks.onOpenIssueKey(k, summary),
      });
    }
  }
}
