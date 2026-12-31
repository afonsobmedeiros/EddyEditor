import type { JiraIssueSummary } from '../jiraTypes.js';
import { iconSvg } from './runtimeBridge.js';
import { jiraClient, type JiraStoreState } from './jiraClient.js';

export interface JiraSidebarCallbacks {
  onOpenIssue: (issue: JiraIssueSummary) => void;
  onOpenKanban?: () => void;
  onCreateTask: () => void;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
  getInProgressStatuses?: () => string[] | undefined;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function priorityTier(name?: string): { cls: 'high' | 'medium' | 'low'; symbol: string; label: string } {
  const n = (name || '').toLowerCase();
  if (n.includes('highest') || n.includes('blocker') || n.includes('critical') || n.includes('high') || n.includes('major')) {
    return { cls: 'high', symbol: '▲', label: name || 'High' };
  }
  if (n.includes('low') || n.includes('minor') || n.includes('trivial')) {
    return { cls: 'low', symbol: '▼', label: name || 'Low' };
  }
  return { cls: 'medium', symbol: '=', label: name || 'Medium' };
}

const DEFAULT_STATUS_ORDER = ['BACKLOG', 'TO DO', 'IN PROGRESS', 'WAITING', 'DONE'];
const DEFAULT_IN_PROGRESS_STATUSES = ['In Progress'];

function normalizeStatusToken(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s\-_]+/g, '');
}

function getConfiguredStatusOrder(): string[] {
  try {
    const raw = localStorage.getItem('eddy.jira.statusOrder');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
      }
    }
  } catch {
    // ignore
  }
  return DEFAULT_STATUS_ORDER;
}

function statusCategoryOrder(catKey: string, statusName: string): number {
  const upper = statusName.trim().toUpperCase();
  const order = getConfiguredStatusOrder();
  const exactIdx = order.indexOf(upper);
  if (exactIdx >= 0) return exactIdx;

  const fuzzyIdx = order.findIndex((item) => upper.includes(item) || item.includes(upper));
  if (fuzzyIdx >= 0) return fuzzyIdx;

  const lower = upper.toLowerCase();
  if (lower.includes('backlog')) return 0;
  if (lower.includes('to do') || lower.includes('todo') || lower.includes('open') || catKey === 'new') return 1;
  if (lower.includes('progress') || lower.includes('dev') || lower.includes('doing')) return 2;
  if (
    lower.includes('wait') ||
    lower.includes('review') ||
    lower.includes('qa') ||
    lower.includes('uat') ||
    lower.includes('block') ||
    lower.includes('hold') ||
    catKey === 'indeterminate'
  ) {
    return 3;
  }
  if (catKey === 'done' || lower.includes('done') || lower.includes('closed') || lower.includes('resolved')) return 4;
  return order.length + 1;
}

export class JiraSidebar {
  private container: HTMLElement;
  private callbacks: JiraSidebarCallbacks;
  private visible = false;
  private filterDrawerOpen = false;
  /** Manual user expand/collapse overrides keyed by uppercase status group name (true = collapsed, false = expanded) */
  private groupToggleOverrides = new Map<string, boolean>();
  private searchTimer: number | null = null;
  private searchInputEl: HTMLInputElement | null = null;

  constructor(container: HTMLElement, callbacks: JiraSidebarCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.container.classList.add('hidden');
    jiraClient.subscribe((state) => {
      if (this.visible) this.render(state);
    });
  }

  public setVisible(visible: boolean) {
    this.visible = visible;
    this.container.classList.toggle('hidden', !visible);
    if (visible) {
      this.render(jiraClient.getState());
      const st = jiraClient.getState();
      if (!st.status || (st.status.configured && st.issues.length === 0 && !st.loading && !st.error)) {
        void jiraClient.refreshAll();
      }
    }
  }

  private isGroupCollapsed(groupName: string): boolean {
    const manual = this.groupToggleOverrides.get(groupName);
    if (manual !== undefined) return manual;

    const configured = this.callbacks.getInProgressStatuses?.();
    const expandedList =
      configured && configured.length > 0 ? configured : DEFAULT_IN_PROGRESS_STATUSES;
    const expandedTokens = new Set(expandedList.map(normalizeStatusToken).filter(Boolean));
    return !expandedTokens.has(normalizeStatusToken(groupName));
  }

  private render(state: JiraStoreState) {
    const activeEl = document.activeElement;
    const preserveSearchFocus = Boolean(this.searchInputEl && activeEl === this.searchInputEl);
    const selectionStart = preserveSearchFocus ? this.searchInputEl!.selectionStart : null;

    const status = state.status;
    const canCreate = Boolean(
      status?.connected &&
      status.allowWriteActions &&
      (status.permissions?.CREATE_ISSUES ?? true),
    );
    const activeSprint = state.activeSprints.find((s) => s.state === 'active') || state.activeSprints[0];
    const sprintLabel = activeSprint ? activeSprint.name : 'Active Sprint';

    let bodyHtml = '';

    if (status && !status.configured) {
      bodyHtml = `
        <div class="jira-sb-empty">
          <div class="jira-sb-empty-icon">${iconSvg('jira', 20)}</div>
          <div style="font-weight:600;color:var(--fg)">Connect to Jira</div>
          <div style="font-size:11.5px;line-height:1.5">
            Configure your Jira Server/Data Center or Jira Cloud URL and encrypted PAT / API token to view and manage tasks directly inside Eddy.
          </div>
          <button class="jira-btn jira-btn-primary" id="jira-sb-open-settings" style="margin-top:4px">
            ${iconSvg('settings', 13)} Configure Jira
          </button>
        </div>
      `;
    } else if (state.error) {
      bodyHtml = `
        <div class="jira-sb-empty">
          <div class="jira-sb-empty-icon" style="background:rgba(239,68,68,0.14);color:#f87171">${iconSvg('alertTriangle', 18)}</div>
          <div style="font-weight:600;color:var(--fg)">Jira Connection Error</div>
          <div style="font-size:11.5px;line-height:1.45;color:#f87171">${escapeHtml(state.error)}</div>
          <div style="display:flex;gap:6px;margin-top:4px">
            <button class="jira-btn" id="jira-sb-retry">${iconSvg('refresh', 12)} Retry</button>
            <button class="jira-btn" id="jira-sb-open-settings">${iconSvg('settings', 12)} Settings</button>
          </div>
        </div>
      `;
    } else if (state.loading && state.issues.length === 0) {
      bodyHtml = `
        <div class="jira-sb-empty">
          <div style="font-size:12px;color:var(--fg-muted)">Loading Jira issues...</div>
        </div>
      `;
    } else if (state.issues.length === 0) {
      bodyHtml = `
        <div class="jira-sb-empty">
          <div style="font-size:12px;color:var(--fg-muted)">No issues match your current filters.</div>
          <button class="jira-btn" id="jira-sb-reset-filters">Reset Filters</button>
        </div>
      `;
    } else {
      // Group issues by status name, sorted by logical workflow category
      const groups = new Map<string, { name: string; catKey: string; items: JiraIssueSummary[] }>();
      for (const issue of state.issues) {
        const gKey = issue.status.name.toUpperCase();
        const existing = groups.get(gKey);
        if (existing) {
          existing.items.push(issue);
        } else {
          groups.set(gKey, {
            name: issue.status.name.toUpperCase(),
            catKey: issue.status.categoryKey,
            items: [issue],
          });
        }
      }

      const sortedGroups = Array.from(groups.values()).sort((a, b) => {
        const ordA = statusCategoryOrder(a.catKey, a.name);
        const ordB = statusCategoryOrder(b.catKey, b.name);
        if (ordA !== ordB) return ordA - ordB;
        return a.name.localeCompare(b.name);
      });

      bodyHtml = sortedGroups
        .map((grp) => {
          const isCollapsed = this.isGroupCollapsed(grp.name);
          const cardsHtml = grp.items
            .map((iss) => {
              const prio = priorityTier(iss.priority?.name);
              const isAct = state.activeIssueKey === iss.key;
              const pillCls =
                iss.status.categoryKey === 'done'
                  ? 'done'
                  : iss.status.categoryKey === 'indeterminate'
                    ? 'indeterminate'
                    : 'new';
              const showStatusPill = iss.status.categoryKey === 'indeterminate';

              return `
                <button type="button" class="jira-issue-card ${isAct ? 'active' : ''}" data-issue-key="${escapeHtml(iss.key)}" title="${escapeHtml(`${iss.key}: ${iss.summary}`)}">
                  <div class="jira-card-top">
                    <span class="jira-card-icon">${iconSvg('jira', 13)}</span>
                    <span class="jira-card-title"><span class="jira-card-key">${escapeHtml(iss.key)}:</span> ${escapeHtml(iss.summary)}</span>
                  </div>
                  <div class="jira-card-meta">
                    <span class="jira-prio ${prio.cls}">
                      <span class="jira-prio-dot"></span>
                      <span>${escapeHtml(prio.label)}</span>
                    </span>
                    ${showStatusPill ? `<span class="jira-status-pill ${pillCls}">${escapeHtml(iss.status.name)}</span>` : ''}
                    ${iss.timeTracking?.originalEstimate ? `<span class="jira-status-pill new" title="Original Estimate" style="margin-left:auto">${escapeHtml(iss.timeTracking.originalEstimate)}</span>` : ''}
                  </div>
                </button>
              `;
            })
            .join('');

          return `
            <div class="jira-group ${isCollapsed ? 'collapsed' : ''}" data-group="${escapeHtml(grp.name)}">
              <button type="button" class="jira-group-header" data-toggle-group="${escapeHtml(grp.name)}">
                ${iconSvg(isCollapsed ? 'chevronRight' : 'chevronDown', 12)}
                <span>${escapeHtml(grp.name)} (${grp.items.length})</span>
              </button>
              <div class="jira-group-items">${cardsHtml}</div>
            </div>
          `;
        })
        .join('');
    }

    const projectOpts = [
      `<option value="">All Projects</option>`,
      ...state.projects.map(
        (p) =>
          `<option value="${escapeHtml(p.key)}" ${state.filters.projectKey === p.key ? 'selected' : ''}>${escapeHtml(p.key)} — ${escapeHtml(p.name)}</option>`,
      ),
    ].join('');

    this.container.innerHTML = `
      <div class="jira-sidebar">
        <div class="jira-sb-header">
          <span class="jira-sb-title">MY TASKS</span>
          <div class="jira-sb-actions">
            <button type="button" class="jira-sb-icon-btn" id="jira-sb-kanban" title="Open Jira Kanban Board">
              ${iconSvg('layers', 13)}
            </button>
            <button type="button" class="jira-sb-create-btn" id="jira-sb-create" ${canCreate ? '' : 'disabled'} title="${canCreate ? 'Create a new Jira task' : 'Create Task (requires CREATE_ISSUES permission & write actions enabled)'}">
              ${iconSvg('plus', 11)}<span>Create Task</span>
            </button>
            <button type="button" class="jira-sb-icon-btn ${this.filterDrawerOpen ? 'active' : ''}" id="jira-sb-filter-toggle" title="Advanced Filter & Custom JQL">
              ${iconSvg('filter', 13)}
            </button>
            <button type="button" class="jira-sb-icon-btn" id="jira-sb-refresh" title="Refresh Jira Issues">
              ${iconSvg('refresh', 13)}
            </button>
            <button type="button" class="jira-sb-icon-btn" id="jira-sb-settings" title="Jira Settings">
              ${iconSvg('settings', 13)}
            </button>
          </div>
        </div>

        <div class="jira-sb-search-wrap">
          <span class="jira-sb-search-icon">${iconSvg('search', 13)}</span>
          <input type="text" id="jira-sb-search" placeholder="Search issues or key (e.g. PROJ-123)..." value="${escapeHtml(state.filters.query)}" />
        </div>

        <div class="jira-sb-chips">
          <button type="button" class="jira-chip ${state.filters.assignedToMe ? 'active' : ''}" data-chip="mine">Assigned to Me</button>
          <button type="button" class="jira-chip ${state.filters.activeSprint ? 'active' : ''}" data-chip="sprint">${escapeHtml(sprintLabel)}</button>
          <button type="button" class="jira-chip ${state.filters.openOnly ? 'active' : ''}" data-chip="open">Open Tasks</button>
        </div>

        <div class="jira-sb-filter-drawer ${this.filterDrawerOpen ? '' : 'hidden'}" id="jira-sb-filter-drawer">
          <label>
            Project
            <select id="jira-sb-project-select">${projectOpts}</select>
          </label>
          <label>
            Custom JQL (overrides quick filters when set)
            <input type="text" id="jira-sb-jql-input" value="${escapeHtml(state.filters.customJql)}" placeholder="e.g. project = PROJ AND status != Done" />
          </label>
          <div style="display:flex;gap:6px;justify-content:flex-end">
            <button type="button" class="jira-btn" id="jira-sb-jql-clear" style="height:24px;font-size:11px">Clear</button>
            <button type="button" class="jira-btn jira-btn-primary" id="jira-sb-jql-apply" style="height:24px;font-size:11px">Apply</button>
          </div>
        </div>

        <div class="jira-sb-list">${bodyHtml}</div>
      </div>
    `;

    this.searchInputEl = this.container.querySelector('#jira-sb-search') as HTMLInputElement | null;
    if (preserveSearchFocus && this.searchInputEl) {
      this.searchInputEl.focus();
      if (selectionStart !== null) {
        this.searchInputEl.setSelectionRange(selectionStart, selectionStart);
      }
    }

    // Bind events
    this.container.querySelector('#jira-sb-kanban')?.addEventListener('click', () => this.callbacks.onOpenKanban?.());
    this.container.querySelector('#jira-sb-create')?.addEventListener('click', () => this.callbacks.onCreateTask());
    this.container.querySelector('#jira-sb-settings')?.addEventListener('click', () => this.callbacks.onOpenSettings());
    this.container.querySelector('#jira-sb-open-settings')?.addEventListener('click', () => this.callbacks.onOpenSettings());
    this.container.querySelector('#jira-sb-retry')?.addEventListener('click', () => void jiraClient.refreshAll());
    this.container.querySelector('#jira-sb-refresh')?.addEventListener('click', () => void jiraClient.refreshAll());
    this.container.querySelector('#jira-sb-filter-toggle')?.addEventListener('click', () => {
      this.filterDrawerOpen = !this.filterDrawerOpen;
      this.render(jiraClient.getState());
    });
    this.container.querySelector('#jira-sb-reset-filters')?.addEventListener('click', () => {
      jiraClient.setFilters({
        query: '',
        assignedToMe: true,
        activeSprint: false,
        openOnly: false,
        projectKey: '',
        customJql: '',
      });
    });

    this.searchInputEl?.addEventListener('input', () => {
      const val = this.searchInputEl!.value;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        jiraClient.setFilters({ query: val, customJql: '' });
      }, 360);
    });

    this.searchInputEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
        jiraClient.setFilters({ query: this.searchInputEl!.value, customJql: '' });
      }
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chip = btn.dataset.chip;
        const cur = jiraClient.getState().filters;
        if (chip === 'mine') jiraClient.setFilters({ assignedToMe: !cur.assignedToMe, customJql: '' });
        else if (chip === 'sprint') jiraClient.setFilters({ activeSprint: !cur.activeSprint, customJql: '' });
        else if (chip === 'open') jiraClient.setFilters({ openOnly: !cur.openOnly, customJql: '' });
      });
    });

    const projSelect = this.container.querySelector('#jira-sb-project-select') as HTMLSelectElement | null;
    projSelect?.addEventListener('change', () => {
      jiraClient.setFilters({ projectKey: projSelect.value, customJql: '' });
    });

    const jqlInput = this.container.querySelector('#jira-sb-jql-input') as HTMLInputElement | null;
    this.container.querySelector('#jira-sb-jql-apply')?.addEventListener('click', () => {
      jiraClient.setFilters({ customJql: jqlInput?.value.trim() || '' });
    });
    this.container.querySelector('#jira-sb-jql-clear')?.addEventListener('click', () => {
      jiraClient.setFilters({ customJql: '', projectKey: '', query: '' });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-toggle-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const g = btn.dataset.toggleGroup!;
        this.groupToggleOverrides.set(g, !this.isGroupCollapsed(g));
        this.render(jiraClient.getState());
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-issue-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.issueKey!;
        const issue = state.issues.find((i) => i.key === key);
        if (issue) this.callbacks.onOpenIssue(issue);
      });
    });
  }
}
