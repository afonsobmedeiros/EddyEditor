/**
 * Jira Kanban Board View (100% plugin-scoped, rendered inside an Eddy view tab via ctx.ui.openViewTab).
 * - Dynamic columns & colors strictly driven by Jira's configured statuses (`colorName` + `categoryKey`).
 * - Each card displays: Jira ID, Full Title (untruncated), Original Estimate, and Owner (avatar/initials + name).
 * - Smooth HTML5 Drag & Drop with optimistic UI update, real-time Jira status transition, and automatic rollback on workflow error.
 * - Clicking any card opens the Jira issue in a dedicated Eddy tab.
 */

import type {
  JiraBoard,
  JiraBoardConfiguration,
  JiraIssueSummary,
  JiraSprint,
  JiraStatus,
} from '../jiraTypes.js';
import { jiraClient, type JiraStoreState } from './jiraClient.js';
import { iconSvg } from './runtimeBridge.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface StatusPalette {
  accent: string;
  softBg: string;
  border: string;
  badgeText: string;
}

/**
 * Maps Jira's dynamic status `colorName` and `categoryKey` into a refined,
 * accessible palette that adapts cleanly to Eddy's themes.
 */
function resolveJiraStatusPalette(status: JiraStatus): StatusPalette {
  const color = (status.colorName || '').toLowerCase().trim();
  const cat = status.categoryKey;

  if (color === 'green' || color === 'success' || cat === 'done') {
    return {
      accent: '#22c55e',
      softBg: 'rgba(34, 197, 94, 0.10)',
      border: 'rgba(34, 197, 94, 0.35)',
      badgeText: '#4ade80',
    };
  }
  if (color === 'yellow' || color === 'inprogress' || color === 'amber') {
    return {
      accent: '#f59e0b',
      softBg: 'rgba(245, 158, 11, 0.11)',
      border: 'rgba(245, 158, 11, 0.38)',
      badgeText: '#fbbf24',
    };
  }
  if (color === 'blue' || color === 'in-progress' || cat === 'indeterminate') {
    return {
      accent: '#3b82f6',
      softBg: 'rgba(59, 130, 246, 0.11)',
      border: 'rgba(59, 130, 246, 0.38)',
      badgeText: '#60a5fa',
    };
  }
  if (color === 'warm-red' || color === 'red' || color === 'crimson') {
    return {
      accent: '#ef4444',
      softBg: 'rgba(239, 68, 68, 0.11)',
      border: 'rgba(239, 68, 68, 0.38)',
      badgeText: '#f87171',
    };
  }
  if (color === 'purple' || color === 'violet' || color === 'magenta') {
    return {
      accent: '#a855f7',
      softBg: 'rgba(168, 85, 247, 0.11)',
      border: 'rgba(168, 85, 247, 0.38)',
      badgeText: '#c084fc',
    };
  }
  if (color === 'brown' || color === 'orange') {
    return {
      accent: '#f97316',
      softBg: 'rgba(249, 115, 22, 0.11)',
      border: 'rgba(249, 115, 22, 0.38)',
      badgeText: '#fb923c',
    };
  }
  // Default / blue-gray / medium-gray / 'new'
  return {
    accent: '#64748b',
    softBg: 'rgba(100, 116, 139, 0.12)',
    border: 'rgba(100, 116, 139, 0.35)',
    badgeText: '#94a3b8',
  };
}

function getInitials(name?: string): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatSecondsCompact(sec: number): string {
  if (!sec || sec <= 0) return '';
  const hours = Math.floor(sec / 3600);
  const mins = Math.round((sec % 3600) / 60);
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
}

export interface JiraKanbanViewCallbacks {
  onOpenIssue: (issueKey: string, summary?: string) => void;
  onCreateTask: (projectKey?: string) => void;
  onNotify: (msg: string) => void;
}

export class JiraKanbanView {
  private container: HTMLElement;
  private cb: JiraKanbanViewCallbacks;
  private statuses: JiraStatus[] = [];
  private boards: JiraBoard[] = [];
  private selectedBoardId: number | null = null;
  private boardConfig: JiraBoardConfiguration | null = null;
  private boardSprints: JiraSprint[] = [];
  private boardIssues: JiraIssueSummary[] | null = null;
  private boardLoading = false;
  private showEmptyColumns = false;
  private searchFilter = '';
  private draggingKey: string | null = null;
  private movingKeys = new Set<string>();
  private optimisticStatusByKey = new Map<string, JiraStatus>();
  private unsub: (() => void) | null = null;

  constructor(container: HTMLElement, cb: JiraKanbanViewCallbacks) {
    this.container = container;
    this.cb = cb;
    try {
      const saved = localStorage.getItem('eddy_jira_kanban_board_id');
      if (saved && Number.isFinite(Number(saved)) && Number(saved) > 0) {
        this.selectedBoardId = Number(saved);
      }
    } catch {
      // ignore storage errors
    }
    this.unsub = jiraClient.subscribe(() => {
      if (this.selectedBoardId) {
        void this.loadBoardData();
      } else {
        this.render();
      }
    });
    void this.loadStatusesAndRender();
  }

  public dispose() {
    this.unsub?.();
    this.unsub = null;
  }

  public async loadStatusesAndRender() {
    const st = jiraClient.getState();
    const projectKey = st.filters.projectKey || st.status?.defaultProject || undefined;
    const [statuses, boards] = await Promise.all([
      jiraClient.fetchStatuses(projectKey).catch(() => []),
      jiraClient.fetchBoards(projectKey).catch(() => []),
    ]);
    this.statuses = statuses;
    this.boards = boards;
    if (this.selectedBoardId) {
      await this.loadBoardData();
    } else {
      this.render();
    }
  }

  private async loadBoardData() {
    if (!this.selectedBoardId) {
      this.boardConfig = null;
      this.boardSprints = [];
      this.boardIssues = null;
      this.render();
      return;
    }
    this.boardLoading = true;
    this.render();
    const st = jiraClient.getState();
    try {
      const [cfg, sprints, searchRes] = await Promise.all([
        jiraClient.fetchBoardConfig(this.selectedBoardId).catch(() => null),
        jiraClient.fetchBoardSprints(this.selectedBoardId).catch(() => []),
        jiraClient.fetchBoardIssues(this.selectedBoardId, {
          assignedToMe: st.filters.assignedToMe,
          activeSprint: st.filters.activeSprint,
          sprintId: st.filters.sprintId,
          statusName: st.filters.statusName,
          query: st.filters.query,
        }),
      ]);
      this.boardConfig = cfg;
      this.boardSprints = sprints;
      this.boardIssues = searchRes.issues || [];
    } catch (err) {
      this.cb.onNotify(`Erro ao carregar quadro #${this.selectedBoardId}: ${(err as Error).message}`);
      this.boardIssues = [];
    } finally {
      this.boardLoading = false;
      this.render();
    }
  }

  private getEffectiveIssues(st: JiraStoreState): JiraIssueSummary[] {
    const source = this.selectedBoardId && this.boardIssues !== null ? this.boardIssues : st.issues;
    const q = this.searchFilter.trim().toLowerCase();
    return source
      .map((issue) => {
        const opt = this.optimisticStatusByKey.get(issue.key);
        return opt ? { ...issue, status: opt } : issue;
      })
      .filter((issue) => {
        if (!q) return true;
        return (
          issue.key.toLowerCase().includes(q) ||
          issue.summary.toLowerCase().includes(q) ||
          (issue.assignee?.displayName || '').toLowerCase().includes(q)
        );
      });
  }

  private buildColumns(issues: JiraIssueSummary[]): Array<{ status: JiraStatus; items: JiraIssueSummary[] }> {
    // When an official Jira Board is selected, mirror its exact column configuration & order
    if (this.selectedBoardId && this.boardConfig && this.boardConfig.columns.length > 0) {
      const statusById = new Map(this.statuses.map((s) => [s.id, s]));
      const cols: Array<{ status: JiraStatus; statusIds: Set<string>; items: JiraIssueSummary[] }> =
        this.boardConfig.columns.map((col) => {
          const matchedStatus = col.statusIds.map((id) => statusById.get(id)).find(Boolean);
          const status: JiraStatus = matchedStatus
            ? { ...matchedStatus, name: col.name }
            : { id: col.statusIds[0] || col.name, name: col.name, categoryKey: 'indeterminate', categoryName: col.name };
          return { status, statusIds: new Set(col.statusIds), items: [] };
        });

      for (const issue of issues) {
        const target =
          cols.find((c) => c.statusIds.has(issue.status.id)) ||
          cols.find((c) => c.status.name.toLowerCase() === issue.status.name.toLowerCase());
        if (target) target.items.push(issue);
      }

      const mapped = cols.map(({ status, items }) => ({ status, items }));
      if (this.showEmptyColumns) return mapped;
      const nonEmpty = mapped.filter((c) => c.items.length > 0);
      return nonEmpty.length > 0 ? nonEmpty : mapped;
    }

    const map = new Map<string, { status: JiraStatus; items: JiraIssueSummary[] }>();

    // Seed with Jira's dynamically configured statuses first (preserves Jira workflow order & colors)
    for (const s of this.statuses) {
      const k = s.name.toLowerCase();
      if (!map.has(k)) {
        map.set(k, { status: s, items: [] });
      }
    }

    // Ensure every issue's status is represented even if not returned by project meta
    for (const issue of issues) {
      const k = (issue.status?.name || 'Unknown').toLowerCase();
      let col = map.get(k);
      if (!col) {
        col = { status: issue.status, items: [] };
        map.set(k, col);
      }
      col.items.push(issue);
    }

    const allCols = Array.from(map.values());
    if (this.showEmptyColumns) return allCols;
    const nonEmpty = allCols.filter((c) => c.items.length > 0);
    return nonEmpty.length > 0 ? nonEmpty : allCols;
  }

  private async handleDrop(issueKey: string, targetStatus: JiraStatus) {
    const st = jiraClient.getState();
    const issue = st.issues.find((i) => i.key === issueKey);
    if (!issue) return;
    if (issue.status.name.toLowerCase() === targetStatus.name.toLowerCase()) return;

    // Optimistic update for instant fluid UX
    this.optimisticStatusByKey.set(issueKey, targetStatus);
    this.movingKeys.add(issueKey);
    this.render();

    try {
      await jiraClient.transitionIssue(issueKey, targetStatus.name);
      this.optimisticStatusByKey.delete(issueKey);
      this.cb.onNotify(`${issueKey} movido para "${targetStatus.name}".`);
      void jiraClient.refreshIssues();
    } catch (err) {
      // Rollback cleanly if Jira workflow rejects the transition
      this.optimisticStatusByKey.delete(issueKey);
      this.cb.onNotify(`Não foi possível mover ${issueKey} para "${targetStatus.name}": ${(err as Error).message}`);
    } finally {
      this.movingKeys.delete(issueKey);
      this.render();
    }
  }

  private renderCard(issue: JiraIssueSummary, palette: StatusPalette): string {
    const isMoving = this.movingKeys.has(issue.key);
    const estimate = issue.timeTracking?.originalEstimate || '—';
    const ownerName = issue.assignee?.displayName || 'Sem responsável';
    const ownerAvatar = issue.assignee?.avatarUrl
      ? `<img class="jk-avatar-img" src="${esc(issue.assignee.avatarUrl)}" alt="${esc(ownerName)}" />`
      : `<span class="jk-avatar-initials">${esc(getInitials(issue.assignee?.displayName))}</span>`;

    return `
      <article
        class="jk-card ${isMoving ? 'jk-card-syncing' : ''}"
        draggable="true"
        data-issue-key="${esc(issue.key)}"
        data-issue-summary="${esc(issue.summary)}"
        style="--jk-card-accent:${palette.accent}"
        title="Clique para abrir ${esc(issue.key)} em uma nova aba ou arraste para mudar o status"
      >
        <div class="jk-card-top">
          <span class="jk-card-key" style="background:${palette.softBg};color:${palette.badgeText};border-color:${palette.border}">
            ${esc(issue.key)}
          </span>
          <span class="jk-card-estimate" title="Original Estimate">
            ${iconSvg('clock', 11)}
            <span>${esc(estimate)}</span>
          </span>
        </div>
        <div class="jk-card-title">${esc(issue.summary)}</div>
        <div class="jk-card-footer">
          <div class="jk-owner" title="Owner: ${esc(ownerName)}">
            ${ownerAvatar}
            <span class="jk-owner-name">${esc(ownerName)}</span>
          </div>
          ${isMoving ? '<span class="jk-sync-pill">Atualizando...</span>' : ''}
        </div>
      </article>
    `;
  }

  public render() {
    const st = jiraClient.getState();
    const issues = this.getEffectiveIssues(st);
    const columns = this.buildColumns(issues);
    const activeProject = st.filters.projectKey || '';
    const activeStatusFilter = st.filters.statusName || '';
    const sprintSelectValue = st.filters.sprintId
      ? `id:${st.filters.sprintId}`
      : st.filters.activeSprint
        ? 'active'
        : 'all';

    this.container.innerHTML = `
      <div class="jk-root">
        <header class="jk-toolbar">
          <div class="jk-toolbar-left">
            <span class="jk-brand">${iconSvg('jira', 16)} <strong>Jira Kanban</strong></span>
            <span class="jk-total-pill">${issues.length} ${issues.length === 1 ? 'card' : 'cards'}</span>
            <div class="jk-scope-group" role="group" aria-label="Escopo de visualização">
              <button type="button" class="jk-scope-btn ${st.filters.assignedToMe ? 'active' : ''}" id="jk-scope-mine" title="Exibir apenas os meus Jiras (padrão)">Meus Jiras</button>
              <button type="button" class="jk-scope-btn ${!st.filters.assignedToMe ? 'active' : ''}" id="jk-scope-team" title="Exibir todos os Jiras da minha equipe/projeto">Minha Equipe</button>
            </div>
            <select id="jk-board-select" class="jk-select" title="Selecionar Quadro / Time oficial do Jira">
              <option value="">Sem quadro (Por Projeto)</option>
              ${this.boards
                .map(
                  (b) =>
                    `<option value="${b.id}" ${b.id === this.selectedBoardId ? 'selected' : ''}>${esc(b.name)} (${esc(b.type)})</option>`,
                )
                .join('')}
            </select>
            <select id="jk-project-select" class="jk-select" title="Filtrar por projeto">
              <option value="">Todos os projetos</option>
              ${st.projects
                .map(
                  (p) =>
                    `<option value="${esc(p.key)}" ${p.key === activeProject ? 'selected' : ''}>${esc(p.key)} — ${esc(p.name)}</option>`,
                )
                .join('')}
            </select>
            <select id="jk-status-select" class="jk-select" title="Filtrar por status">
              <option value="">Todos os status</option>
              ${this.statuses
                .map(
                  (s) =>
                    `<option value="${esc(s.name)}" ${s.name.toLowerCase() === activeStatusFilter.toLowerCase() ? 'selected' : ''}>${esc(s.name)}</option>`,
                )
                .join('')}
            </select>
            <select id="jk-sprint-select" class="jk-select" title="Filtrar por sprint">
              <option value="all" ${sprintSelectValue === 'all' ? 'selected' : ''}>Todas as sprints</option>
              <option value="active" ${sprintSelectValue === 'active' ? 'selected' : ''}>Sprint Ativa</option>
              ${(this.selectedBoardId && this.boardSprints.length > 0 ? this.boardSprints : st.activeSprints)
                .map(
                  (sp) =>
                    `<option value="id:${sp.id}" ${sprintSelectValue === `id:${sp.id}` ? 'selected' : ''}>${esc(sp.name)} (${esc(sp.state)})</option>`,
                )
                .join('')}
            </select>
            <input
              type="text"
              id="jk-search-input"
              class="jk-search"
              placeholder="Filtrar por ID, título ou owner..."
              value="${esc(this.searchFilter)}"
            />
          </div>
          <div class="jk-toolbar-right">
            <label class="jk-toggle">
              <input type="checkbox" id="jk-empty-toggle" ${this.showEmptyColumns ? 'checked' : ''} />
              <span>Colunas vazias</span>
            </label>
            <button type="button" class="btn-secondary jk-btn" id="jk-refresh-btn" title="Sincronizar com Jira">
              ${iconSvg('refresh', 13)} <span>Atualizar</span>
            </button>
            <button type="button" class="btn-primary jk-btn" id="jk-create-btn">
              ${iconSvg('plus', 13)} <span>Nova Task</span>
            </button>
          </div>
        </header>

        ${
          st.error
            ? `<div class="jk-error-bar">${esc(st.error)}</div>`
            : ''
        }

        <div class="jk-board" id="jk-board">
          ${
            columns.length === 0
              ? `<div class="jk-empty-board">
                  <strong>Nenhuma task encontrada para os filtros atuais.</strong>
                  <p>Ajuste o projeto, desmarque "Minhas" ou clique em Atualizar.</p>
                </div>`
              : columns
                  .map(({ status, items }) => {
                    const palette = resolveJiraStatusPalette(status);
                    const totalSec = items.reduce((acc, it) => acc + (it.timeTracking?.originalEstimateSeconds || 0), 0);
                    const estTotal = formatSecondsCompact(totalSec);
                    return `
                      <section
                        class="jk-column"
                        data-status-id="${esc(status.id)}"
                        data-status-name="${esc(status.name)}"
                        style="--jk-col-accent:${palette.accent};--jk-col-soft:${palette.softBg};--jk-col-border:${palette.border}"
                      >
                        <div class="jk-col-header">
                          <div class="jk-col-title-wrap">
                            <span class="jk-col-dot" style="background:${palette.accent}"></span>
                            <h3 class="jk-col-title" title="${esc(status.name)}">${esc(status.name)}</h3>
                            <span class="jk-col-count">${items.length}</span>
                          </div>
                          ${estTotal ? `<span class="jk-col-est" title="Soma de Original Estimate">${esc(estTotal)}</span>` : ''}
                        </div>
                        <div class="jk-col-body" data-drop-status="${esc(status.name)}">
                          ${
                            items.length === 0
                              ? '<div class="jk-col-empty">Solte um cartão aqui</div>'
                              : items.map((item) => this.renderCard(item, palette)).join('')
                          }
                        </div>
                      </section>
                    `;
                  })
                  .join('')
          }
        </div>
      </div>
    `;

    this.bindEvents(columns);
  }

  private bindEvents(columns: Array<{ status: JiraStatus; items: JiraIssueSummary[] }>) {
    this.container.querySelector<HTMLSelectElement>('#jk-board-select')?.addEventListener('change', (e) => {
      const raw = (e.target as HTMLSelectElement).value;
      this.selectedBoardId = raw ? Number(raw) : null;
      try {
        if (this.selectedBoardId) localStorage.setItem('eddy_jira_kanban_board_id', String(this.selectedBoardId));
        else localStorage.removeItem('eddy_jira_kanban_board_id');
      } catch {
        // ignore
      }
      void this.loadBoardData();
    });

    this.container.querySelector<HTMLSelectElement>('#jk-project-select')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      jiraClient.setFilters({ projectKey: val }, true);
      void this.loadStatusesAndRender();
    });

    const searchInput = this.container.querySelector<HTMLInputElement>('#jk-search-input');
    searchInput?.addEventListener('input', () => {
      this.searchFilter = searchInput.value;
      const pos = searchInput.selectionStart ?? this.searchFilter.length;
      this.render();
      const restored = this.container.querySelector<HTMLInputElement>('#jk-search-input');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(pos, pos);
      }
    });

    this.container.querySelector('#jk-scope-mine')?.addEventListener('click', () => {
      jiraClient.setFilters({ assignedToMe: true, teamScope: false, customJql: '' }, true);
    });

    this.container.querySelector('#jk-scope-team')?.addEventListener('click', () => {
      const cur = jiraClient.getState();
      const firstIssue = cur.issues[0] as (JiraIssueSummary & { project?: { key?: string } }) | undefined;
      const inferredProject =
        cur.filters.projectKey ||
        cur.status?.defaultProject ||
        firstIssue?.project?.key ||
        firstIssue?.projectKey ||
        '';
      jiraClient.setFilters(
        { assignedToMe: false, teamScope: true, projectKey: inferredProject, customJql: '' },
        true,
      );
    });

    this.container.querySelector<HTMLSelectElement>('#jk-status-select')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      jiraClient.setFilters({ statusName: val || undefined }, true);
    });

    this.container.querySelector<HTMLSelectElement>('#jk-sprint-select')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      if (val === 'active') {
        jiraClient.setFilters({ activeSprint: true, sprintId: undefined }, true);
      } else if (val.startsWith('id:')) {
        const id = Number(val.slice(3));
        jiraClient.setFilters({ activeSprint: false, sprintId: Number.isFinite(id) ? id : undefined }, true);
      } else {
        jiraClient.setFilters({ activeSprint: false, sprintId: undefined }, true);
      }
    });

    this.container.querySelector<HTMLInputElement>('#jk-empty-toggle')?.addEventListener('change', (e) => {
      this.showEmptyColumns = (e.target as HTMLInputElement).checked;
      this.render();
    });

    this.container.querySelector('#jk-refresh-btn')?.addEventListener('click', async () => {
      await jiraClient.refreshIssues();
      await this.loadStatusesAndRender();
    });

    this.container.querySelector('#jk-create-btn')?.addEventListener('click', () => {
      const proj = jiraClient.getState().filters.projectKey || undefined;
      this.cb.onCreateTask(proj);
    });

    // Card click & drag
    let didDrag = false;
    this.container.querySelectorAll<HTMLElement>('.jk-card').forEach((card) => {
      const key = card.dataset.issueKey!;
      const summary = card.dataset.issueSummary || '';

      card.addEventListener('dragstart', (e) => {
        didDrag = true;
        this.draggingKey = key;
        card.classList.add('jk-dragging');
        e.dataTransfer?.setData('text/plain', key);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });

      card.addEventListener('dragend', () => {
        this.draggingKey = null;
        card.classList.remove('jk-dragging');
        this.container.querySelectorAll('.jk-column.jk-drop-over').forEach((el) => el.classList.remove('jk-drop-over'));
        window.setTimeout(() => {
          didDrag = false;
        }, 50);
      });

      card.addEventListener('click', () => {
        if (didDrag) return;
        this.cb.onOpenIssue(key, summary);
      });
    });

    // Column drop targets
    const statusByName = new Map(columns.map((c) => [c.status.name.toLowerCase(), c.status]));
    this.container.querySelectorAll<HTMLElement>('.jk-column').forEach((colEl) => {
      const targetName = (colEl.dataset.statusName || '').toLowerCase();

      colEl.addEventListener('dragover', (e) => {
        if (!this.draggingKey) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        colEl.classList.add('jk-drop-over');
      });

      colEl.addEventListener('dragleave', (e) => {
        if (!colEl.contains(e.relatedTarget as Node | null)) {
          colEl.classList.remove('jk-drop-over');
        }
      });

      colEl.addEventListener('drop', (e) => {
        e.preventDefault();
        colEl.classList.remove('jk-drop-over');
        const key = e.dataTransfer?.getData('text/plain') || this.draggingKey;
        const targetStatus = statusByName.get(targetName);
        if (key && targetStatus) {
          void this.handleDrop(key, targetStatus);
        }
      });
    });
  }
}
