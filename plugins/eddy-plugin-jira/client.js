// plugins/eddy-plugin-jira/src/client/runtimeBridge.ts
var activeClientCtx = null;
function setClientBridgeContext(ctx) {
  activeClientCtx = ctx;
}
function getClientBridgeContext() {
  if (!activeClientCtx) throw new Error("Jira plugin client context is not initialized.");
  return activeClientCtx;
}
function iconSvg(name, size = 14) {
  return getClientBridgeContext().ui.iconSvg(name, size);
}
function pluginFetch(subPath, init) {
  return getClientBridgeContext().api.fetch(subPath, init);
}
function renderExtensionSlot(slotId, container, payload) {
  getClientBridgeContext().extensions.renderSlot(slotId, container, payload);
}

// plugins/eddy-plugin-jira/src/client/jiraClient.ts
var JiraApiClient = class {
  state = {
    status: null,
    issues: [],
    total: 0,
    activeSprints: [],
    projects: [],
    priorities: [],
    jql: "",
    loading: false,
    error: null,
    filters: {
      query: "",
      assignedToMe: true,
      activeSprint: false,
      openOnly: false,
      projectKey: "",
      customJql: ""
    },
    activeIssueKey: null
  };
  listeners = /* @__PURE__ */ new Set();
  issueCache = /* @__PURE__ */ new Map();
  projectMetaCache = /* @__PURE__ */ new Map();
  issueListeners = /* @__PURE__ */ new Set();
  getState() {
    return this.state;
  }
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  onIssueUpdated(fn) {
    this.issueListeners.add(fn);
    return () => this.issueListeners.delete(fn);
  }
  emit() {
    for (const fn of this.listeners) fn(this.state);
  }
  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }
  setActiveIssueKey(key) {
    if (this.state.activeIssueKey === key) return;
    this.setState({ activeIssueKey: key });
  }
  setFilters(patch, reload = true) {
    this.setState({ filters: { ...this.state.filters, ...patch } });
    if (reload) void this.refreshIssues();
  }
  getCachedIssue(key) {
    return this.issueCache.get(key.toUpperCase());
  }
  async request(endpoint, init) {
    const subPath = endpoint.startsWith("/api/jira") ? endpoint.slice("/api/jira".length) : endpoint;
    return pluginFetch(subPath || "/", init);
  }
  async fetchStatus(verify = false) {
    const status = await this.request(`/api/jira/status?verify=${verify ? "1" : "0"}`);
    this.setState({ status });
    return status;
  }
  async saveTokenSecret(token) {
    const res = await this.request(
      "/api/jira/secret",
      {
        method: "PUT",
        body: JSON.stringify({ token })
      }
    );
    await this.fetchStatus(false).catch(() => void 0);
    return res;
  }
  async testConnection(payload) {
    const data = await this.request("/api/jira/test", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    if (data && typeof data.connected === "boolean") {
      return data;
    }
    throw new Error(data.error || "Connection test failed");
  }
  async refreshAll() {
    const status = await this.fetchStatus(true).catch(() => null);
    if (!status || !status.enabled || !status.configured || !status.connected) {
      this.setState({
        loading: false,
        error: status?.error || null,
        issues: status?.configured ? this.state.issues : []
      });
      return;
    }
    await Promise.all([
      this.refreshIssues(),
      this.fetchProjects().catch(() => []),
      this.fetchPriorities().catch(() => [])
    ]);
  }
  async refreshIssues() {
    if (this.state.status && (!this.state.status.enabled || !this.state.status.configured)) {
      return null;
    }
    this.setState({ loading: true, error: null });
    try {
      const f = this.state.filters;
      const params = new URLSearchParams();
      if (f.customJql.trim()) {
        params.set("jql", f.customJql.trim());
      } else {
        if (f.query.trim()) params.set("q", f.query.trim());
        if (f.assignedToMe) params.set("mine", "1");
        else if (f.teamScope) params.set("team", "1");
        if (f.openOnly) params.set("open", "1");
        if (f.sprintId) params.set("sprintId", String(f.sprintId));
        else if (f.activeSprint) params.set("sprint", "1");
        if (f.statusName && f.statusName.trim()) params.set("status", f.statusName.trim());
        if (f.projectKey) params.set("project", f.projectKey);
      }
      const data = await this.request(`/api/jira/issues?${params.toString()}`);
      this.setState({
        issues: data.issues,
        total: data.total,
        jql: data.jql,
        activeSprints: data.activeSprints.length > 0 ? data.activeSprints : this.state.activeSprints,
        loading: false,
        error: null
      });
      return data;
    } catch (err) {
      this.setState({
        loading: false,
        error: err.message
      });
      return null;
    }
  }
  async fetchMyInbox() {
    return this.request("/api/jira/inbox");
  }
  async fetchProjects() {
    const res = await this.request("/api/jira/projects");
    this.setState({ projects: res.projects || [] });
    return res.projects || [];
  }
  async fetchPriorities() {
    const res = await this.request("/api/jira/priorities");
    this.setState({ priorities: res.priorities || [] });
    return res.priorities || [];
  }
  async fetchStatuses(projectKey) {
    const qs = projectKey ? `?projectKey=${encodeURIComponent(projectKey)}` : "";
    const res = await this.request(`/api/jira/statuses${qs}`);
    return res.statuses || [];
  }
  async fetchBoards(projectKey) {
    const qs = projectKey ? `?projectKey=${encodeURIComponent(projectKey)}` : "";
    const res = await this.request(`/api/jira/boards${qs}`);
    return res.boards || [];
  }
  async fetchBoardConfig(boardId) {
    return this.request(`/api/jira/board/${boardId}/config`);
  }
  async fetchBoardSprints(boardId) {
    const res = await this.request(`/api/jira/board/${boardId}/sprints`);
    return res.sprints || [];
  }
  async fetchBoardIssues(boardId, opts = {}) {
    const params = new URLSearchParams();
    if (opts.assignedToMe) params.set("mine", "1");
    if (opts.sprintId) params.set("sprintId", String(opts.sprintId));
    else if (opts.activeSprint) params.set("sprint", "1");
    if (opts.statusName?.trim()) params.set("status", opts.statusName.trim());
    if (opts.query?.trim()) params.set("q", opts.query.trim());
    const qs = params.toString();
    return this.request(`/api/jira/board/${boardId}/issues${qs ? `?${qs}` : ""}`);
  }
  async fetchProjectMeta(projectKey, force = false) {
    const key = projectKey.toUpperCase();
    if (!force && this.projectMetaCache.has(key)) {
      return this.projectMetaCache.get(key);
    }
    const meta = await this.request(`/api/jira/meta?projectKey=${encodeURIComponent(key)}`);
    this.projectMetaCache.set(key, meta);
    return meta;
  }
  async searchUsers(q, projectKey) {
    const params = new URLSearchParams({ q });
    if (projectKey) params.set("projectKey", projectKey);
    const res = await this.request(`/api/jira/users?${params.toString()}`);
    return res.users || [];
  }
  async fetchIssue(issueKey, force = false) {
    const key = issueKey.toUpperCase();
    if (!force && this.issueCache.has(key)) {
      return this.issueCache.get(key);
    }
    const detail = await this.request(`/api/jira/issue/${encodeURIComponent(key)}`);
    this.issueCache.set(key, detail);
    for (const fn of this.issueListeners) fn(key, detail);
    return detail;
  }
  async createIssue(input) {
    const res = await this.request("/api/jira/issue", {
      method: "POST",
      body: JSON.stringify(input)
    });
    void this.refreshIssues();
    return res;
  }
  async updateIssue(issueKey, patch) {
    const key = issueKey.toUpperCase();
    const res = await this.request(
      `/api/jira/issue/${encodeURIComponent(key)}`,
      {
        method: "PUT",
        body: JSON.stringify(patch)
      }
    );
    this.issueCache.set(key, res.issue);
    for (const fn of this.issueListeners) fn(key, res.issue);
    void this.refreshIssues();
    return res.issue;
  }
  async transitionIssue(issueKey, transitionId) {
    const key = issueKey.toUpperCase();
    const res = await this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/transition`,
      {
        method: "POST",
        body: JSON.stringify({ transitionId })
      }
    );
    await this.fetchIssue(key, true);
    void this.refreshIssues();
    return res.transition;
  }
  async addComment(issueKey, body) {
    const key = issueKey.toUpperCase();
    const res = await this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/comment`,
      {
        method: "POST",
        body: JSON.stringify({ body })
      }
    );
    await this.fetchIssue(key, true);
    return res.comment;
  }
  async updateComment(issueKey, commentId, body) {
    const key = issueKey.toUpperCase();
    const res = await this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(commentId)}`,
      {
        method: "PUT",
        body: JSON.stringify({ body })
      }
    );
    await this.fetchIssue(key, true);
    return res.comment;
  }
  async deleteComment(issueKey, commentId) {
    const key = issueKey.toUpperCase();
    await this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(commentId)}`,
      {
        method: "DELETE"
      }
    );
    await this.fetchIssue(key, true);
  }
  async linkBranch(issueKey, opts = {}) {
    const key = issueKey.toUpperCase();
    const res = await this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/link-branch`,
      {
        method: "POST",
        body: JSON.stringify(opts)
      }
    );
    await this.fetchIssue(key, true);
    return res;
  }
  async openInBrowser(issueKey, url) {
    await this.request("/api/jira/open-browser", {
      method: "POST",
      body: JSON.stringify({ issueKey, url })
    });
  }
  async fetchInsightFiles(issueKey) {
    const key = issueKey.toUpperCase();
    return this.request(`/api/jira/issue/${encodeURIComponent(key)}/insights`);
  }
  async setInsightsApproval(issueKey, approved) {
    const key = issueKey.toUpperCase();
    return this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/insights/approval`,
      {
        method: "PUT",
        body: JSON.stringify({ approved })
      }
    );
  }
  async fetchWorkflowTemplates() {
    return this.request("/api/jira/workflow/templates");
  }
  async ensurePromptFile(params) {
    return this.request("/api/jira/prompt-file", {
      method: "POST",
      body: JSON.stringify(params)
    });
  }
  async addWorklog(issueKey, input) {
    const key = issueKey.toUpperCase();
    const res = await this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/worklog`,
      {
        method: "POST",
        body: JSON.stringify(input)
      }
    );
    await this.fetchIssue(key, true);
    return res.worklog;
  }
  async prepareWorkflow(issueKey, mode) {
    const key = issueKey.toUpperCase();
    const sub = mode === "insights" ? "prepare-insights" : "prepare-develop";
    return this.request(
      `/api/jira/issue/${encodeURIComponent(key)}/${sub}`,
      { method: "POST", body: JSON.stringify({}) }
    );
  }
};
var jiraClient = new JiraApiClient();

// plugins/eddy-plugin-jira/src/client/JiraCreateModal.ts
function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
var JiraModals = class {
  backdrop;
  onNotify;
  onIssueCreated;
  onBranchChanged;
  constructor(backdrop, opts) {
    this.backdrop = backdrop;
    this.onNotify = opts.onNotify;
    this.onIssueCreated = opts.onIssueCreated;
    this.onBranchChanged = opts.onBranchChanged;
  }
  close() {
    this.backdrop.classList.add("hidden");
    this.backdrop.innerHTML = "";
  }
  async openCreateTaskModal(defaultProjectKey) {
    const state = jiraClient.getState();
    let projects = state.projects;
    if (projects.length === 0) {
      projects = await jiraClient.fetchProjects().catch(() => []);
    }
    const priorities = state.priorities.length > 0 ? state.priorities : await jiraClient.fetchPriorities().catch(() => []);
    const selectedProject = defaultProjectKey || state.filters.projectKey || projects[0]?.key || "";
    let meta = null;
    if (selectedProject) {
      meta = await jiraClient.fetchProjectMeta(selectedProject).catch(() => null);
    }
    const renderModal = (projKey, projMeta) => {
      const canCreate = projMeta?.permissions ? projMeta.permissions.CREATE_ISSUES : true;
      const projectOptions = projects.map(
        (p) => `<option value="${escapeHtml(p.key)}" ${p.key === projKey ? "selected" : ""}>${escapeHtml(p.key)} \u2014 ${escapeHtml(p.name)}</option>`
      ).join("");
      const typeNames = projMeta && projMeta.issueTypes.length > 0 ? projMeta.issueTypes.map((t) => t.name) : ["Task", "Bug", "Story"];
      const typeOptions = typeNames.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
      const prioOptions = [
        `<option value="">Default</option>`,
        ...priorities.map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)}</option>`)
      ].join("");
      this.backdrop.classList.remove("hidden");
      this.backdrop.innerHTML = `
        <div class="modal-card" style="width:min(620px, 94vw)">
          <div class="modal-header">
            <span style="display:flex;align-items:center;gap:8px">${iconSvg("jira", 15)} Create Jira Task</span>
            <button class="icon-btn" id="jira-modal-close">\u2715</button>
          </div>
          <div class="modal-body">
            ${!canCreate ? `<div class="jira-perm-banner" style="margin-bottom:12px">${iconSvg("shield", 15)} Your Jira account does not have <code>CREATE_ISSUES</code> permission on project <strong>${escapeHtml(projKey)}</strong>.</div>` : ""}
            <div class="form-grid">
              <div class="form-field">
                <label>Project *</label>
                ${projects.length > 0 ? `<select id="jc-project">${projectOptions}</select>` : `<input type="text" id="jc-project" value="${escapeHtml(projKey)}" placeholder="e.g. PROJ, APP" />`}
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
                <input type="text" id="jc-components" placeholder="${escapeHtml((projMeta?.components || []).slice(0, 3).join(", ") || "Backend")}" />
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <span style="font-size:11px;color:var(--fg-muted)">Permissions verified against Jira before creating</span>
            <div style="display:flex;gap:8px">
              <button class="btn" id="jira-modal-cancel">Cancel</button>
              <button class="btn btn-primary" id="jira-modal-submit" ${canCreate ? "" : "disabled"}>Create Task</button>
            </div>
          </div>
        </div>
      `;
      const close = () => this.close();
      this.backdrop.querySelector("#jira-modal-close")?.addEventListener("click", close);
      this.backdrop.querySelector("#jira-modal-cancel")?.addEventListener("click", close);
      this.backdrop.onclick = (e) => {
        if (e.target === this.backdrop) close();
      };
      const projEl = this.backdrop.querySelector("#jc-project");
      if (projEl && projEl.tagName === "SELECT") {
        projEl.addEventListener("change", async () => {
          const nextProj = projEl.value;
          const nextMeta = await jiraClient.fetchProjectMeta(nextProj).catch(() => null);
          renderModal(nextProj, nextMeta);
        });
      }
      this.backdrop.querySelector("#jira-modal-submit")?.addEventListener("click", async () => {
        const submitBtn = this.backdrop.querySelector("#jira-modal-submit");
        const pKey = this.backdrop.querySelector("#jc-project").value.trim();
        const summary = this.backdrop.querySelector("#jc-summary").value.trim();
        const issueType = this.backdrop.querySelector("#jc-type").value;
        const description = this.backdrop.querySelector("#jc-desc").value;
        const priority = this.backdrop.querySelector("#jc-priority").value;
        const pointsRaw = this.backdrop.querySelector("#jc-points").value.trim();
        const estimateRaw = this.backdrop.querySelector("#jc-estimate").value.trim();
        const labelsRaw = this.backdrop.querySelector("#jc-labels").value;
        const compsRaw = this.backdrop.querySelector("#jc-components").value;
        if (!pKey || !summary) {
          this.onNotify("Project key and Summary are required.");
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = "Creating...";
        try {
          const created = await jiraClient.createIssue({
            projectKey: pKey,
            issueType,
            summary,
            description: description || void 0,
            priority: priority || void 0,
            storyPoints: pointsRaw ? Number(pointsRaw) : null,
            originalEstimate: estimateRaw || void 0,
            labels: labelsRaw ? labelsRaw.split(",").map((s) => s.trim()).filter(Boolean) : void 0,
            components: compsRaw ? compsRaw.split(",").map((s) => s.trim()).filter(Boolean) : void 0
          });
          this.close();
          this.onNotify(`Created Jira task ${created.key}`);
          this.onIssueCreated(created.key, summary);
        } catch (err) {
          this.onNotify(`Create failed: ${err.message}`);
          submitBtn.disabled = false;
          submitBtn.textContent = "Create Task";
        }
      });
      this.backdrop.querySelector("#jc-summary")?.focus();
    };
    renderModal(selectedProject, meta);
  }
  openLinkBranchModal(issue) {
    const git = issue.git;
    if (!git.isRepo) {
      this.onNotify("Current workspace is not a Git repository.");
      return;
    }
    const existingHtml = git.matchedBranches.length > 0 ? `
        <div class="form-field full">
          <label>Existing Branches Matching ${escapeHtml(issue.key)}</label>
          <div style="display:flex;flex-direction:column;gap:5px">
            ${git.matchedBranches.map(
      (b) => `
                  <button type="button" class="jira-btn" data-checkout-existing="${escapeHtml(b)}" style="justify-content:space-between">
                    <span style="font-family:var(--font-mono)">${iconSvg("gitBranch", 13)} ${escapeHtml(b)}</span>
                    <span style="font-size:11px;color:var(--fg-muted)">${b === git.currentBranch ? "Current" : "Switch"}</span>
                  </button>
                `
    ).join("")}
          </div>
        </div>
      ` : "";
    this.backdrop.classList.remove("hidden");
    this.backdrop.innerHTML = `
      <div class="modal-card" style="width:min(500px, 94vw)">
        <div class="modal-header">
          <span style="display:flex;align-items:center;gap:8px">${iconSvg("gitBranch", 15)} Link Git Branch \u2014 ${escapeHtml(issue.key)}</span>
          <button class="icon-btn" id="jira-br-close">\u2715</button>
        </div>
        <div class="modal-body">
          <div class="form-grid">
            ${existingHtml}
            <div class="form-field full">
              <label>Create & Switch to New Branch (from <code>${escapeHtml(git.currentBranch || "HEAD")}</code>)</label>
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
    this.backdrop.querySelector("#jira-br-close")?.addEventListener("click", close);
    this.backdrop.querySelector("#jira-br-cancel")?.addEventListener("click", close);
    this.backdrop.onclick = (e) => {
      if (e.target === this.backdrop) close();
    };
    this.backdrop.querySelectorAll("[data-checkout-existing]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const branch = btn.dataset.checkoutExisting;
        try {
          const res = await jiraClient.linkBranch(issue.key, { branchName: branch, createNew: false });
          this.close();
          this.onNotify(`Switched to branch ${res.branchName}`);
          this.onBranchChanged();
        } catch (err) {
          this.onNotify(`Branch switch failed: ${err.message}`);
        }
      });
    });
    this.backdrop.querySelector("#jira-br-create")?.addEventListener("click", async () => {
      const name = this.backdrop.querySelector("#jira-br-name").value.trim();
      if (!name) return;
      try {
        const res = await jiraClient.linkBranch(issue.key, { branchName: name, createNew: true });
        this.close();
        this.onNotify(`Created and switched to ${res.branchName}`);
        this.onBranchChanged();
      } catch (err) {
        this.onNotify(`Branch creation failed: ${err.message}`);
      }
    });
  }
  openLogWorkModal(issue) {
    const nowLocal = new Date(Date.now() - (/* @__PURE__ */ new Date()).getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
    const recentWorklogs = (issue.worklogs || []).slice(-5).reverse();
    const historyHtml = recentWorklogs.length > 0 ? `
          <div class="form-field full" style="border-top:1px solid var(--border);padding-top:10px;margin-top:4px">
            <label>Recent Worklogs (${issue.worklogs?.length || 0})</label>
            <div style="display:flex;flex-direction:column;gap:5px;max-height:110px;overflow-y:auto">
              ${recentWorklogs.map(
      (w) => `
                    <div style="display:flex;align-items:baseline;gap:8px;font-size:11.5px;padding:4px 8px;border-radius:5px;background:var(--bg-editor);border:1px solid var(--border)">
                      <strong style="color:#60a5fa;font-family:var(--font-mono)">${escapeHtml(w.timeSpent)}</strong>
                      <span style="color:var(--fg)">${escapeHtml(w.author.displayName)}</span>
                      <span style="color:var(--fg-muted);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(w.comment || "\u2014")}</span>
                      <span style="color:var(--fg-dim);font-size:10.5px">${escapeHtml((w.started || "").slice(0, 10))}</span>
                    </div>
                  `
    ).join("")}
            </div>
          </div>
        ` : "";
    this.backdrop.classList.remove("hidden");
    this.backdrop.innerHTML = `
      <div class="modal-card" style="width:min(540px, 94vw)">
        <div class="modal-header">
          <span style="display:flex;align-items:center;gap:8px">${iconSvg("history", 15)} Log Work \u2014 ${escapeHtml(issue.key)}</span>
          <button class="icon-btn" id="jira-wl-close">\u2715</button>
        </div>
        <div class="modal-body">
          <div style="font-size:12px;color:var(--fg-muted);margin-bottom:10px">
            Orig. Estimate: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking?.originalEstimate || "\u2014")}</strong> \xB7
            Remaining: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking?.remainingEstimate || "\u2014")}</strong> \xB7
            Logged: <strong style="color:var(--fg)">${escapeHtml(issue.timeTracking?.timeSpent || "0m")}</strong>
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
    this.backdrop.querySelector("#jira-wl-close")?.addEventListener("click", close);
    this.backdrop.querySelector("#jira-wl-cancel")?.addEventListener("click", close);
    this.backdrop.onclick = (e) => {
      if (e.target === this.backdrop) close();
    };
    const adjustSel = this.backdrop.querySelector("#jira-wl-adjust");
    const newEstIn = this.backdrop.querySelector("#jira-wl-new-est");
    adjustSel.addEventListener("change", () => {
      newEstIn.disabled = adjustSel.value !== "new";
    });
    this.backdrop.querySelector("#jira-wl-submit")?.addEventListener("click", async () => {
      const btn = this.backdrop.querySelector("#jira-wl-submit");
      const timeSpent = this.backdrop.querySelector("#jira-wl-time").value.trim();
      const startedVal = this.backdrop.querySelector("#jira-wl-started").value;
      const comment = this.backdrop.querySelector("#jira-wl-comment").value.trim();
      const adjustEstimate = adjustSel.value;
      const newEstimate = newEstIn.value.trim();
      if (!timeSpent) {
        this.onNotify("Informe o tempo trabalhado (ex: 2h, 1h 30m, 45m).");
        return;
      }
      btn.disabled = true;
      btn.textContent = "Logging...";
      try {
        await jiraClient.addWorklog(issue.key, {
          timeSpent,
          comment: comment || void 0,
          started: startedVal ? new Date(startedVal).toISOString() : void 0,
          adjustEstimate,
          newEstimate: adjustEstimate === "new" && newEstimate ? newEstimate : void 0
        });
        this.close();
        this.onNotify(`Logged ${timeSpent} on ${issue.key}`);
      } catch (err) {
        this.onNotify(`Log Work failed: ${err.message}`);
        btn.disabled = false;
        btn.textContent = "Log Work";
      }
    });
    this.backdrop.querySelector("#jira-wl-time")?.focus();
  }
};

// plugins/eddy-plugin-jira/src/client/i18n.ts
var currentLang = "pt-BR";
function setJiraLanguage(lang) {
  currentLang = lang === "en" ? "en" : "pt-BR";
}
var DICT = {
  "pt-BR": {
    // Settings
    "settings.language": "Idioma do Plugin Jira",
    "settings.languageHint": "Define o idioma exclusivo da interface deste plugin (independente do idioma do editor).",
    "settings.enableIntegration": "Habilitar Integra\xE7\xE3o com Jira",
    "settings.enableIntegrationHint": "(Aba lateral, abas de Issues no editor e CLI <code>eddy jira</code>)",
    "settings.vaultTitle": "Cofre Criptografado",
    "settings.baseUrl": "URL Base do Jira",
    "settings.instanceType": "Tipo de Inst\xE2ncia",
    "settings.instanceAuto": "Detectar automaticamente",
    "settings.instanceServer": "Jira Server / Data Center (PAT / v2)",
    "settings.instanceCloud": "Jira Cloud (Atlassian.net)",
    "settings.authType": "Autentica\xE7\xE3o",
    "settings.authPat": "Personal Access Token (PAT \u2014 Bearer)",
    "settings.authBasic": "E-mail + API Token (Basic)",
    "settings.email": "E-mail (Jira Cloud / Basic)",
    "settings.tokenStored": "Token armazenado com seguran\xE7a ({source})",
    "settings.tokenSourceVault": "Criptografado em ~/.eddy/secrets.json",
    "settings.tokenSourceEnv": "Vari\xE1vel de ambiente",
    "settings.tokenMissing": "Nenhum token salvo ainda",
    "settings.useActiveAiProfile": "Usar perfil/CLI ativo do AI Chat",
    // Sidebar
    "sidebar.title": "Jira",
    "sidebar.searchPlaceholder": "Buscar issues ou digitar chave (ex: PROJ-123)...",
    "sidebar.newIssue": "Nova Issue",
    "sidebar.refresh": "Atualizar",
    "sidebar.settings": "Configura\xE7\xF5es do Jira",
    "sidebar.notConfigured": "Jira ainda n\xE3o configurado.",
    "sidebar.configureNow": "Configurar Jira",
    "sidebar.loading": "Carregando issues...",
    "sidebar.noIssues": "Nenhuma issue encontrada.",
    "sidebar.filterMy": "Minhas Issues",
    "sidebar.filterAll": "Todas",
    "sidebar.filterOpen": "Abertas",
    // Issue View
    "issue.loading": "Carregando {key}...",
    "issue.generateInsights": "Gerar Insights",
    "issue.generatingInsights": "Gerando Insights...",
    "issue.developTask": "Desenvolver Task",
    "issue.startingDevelop": "Iniciando...",
    "issue.insightsTitle": "Insights & Contexto",
    "issue.insightsApproved": "Insights revisados e aprovados",
    "issue.insightsApprovedHint": "habilitar bot\xE3o Desenvolver Task",
    "issue.noInsightsYet": "Nenhum insight gerado ainda para {key}.",
    "issue.description": "Descri\xE7\xE3o",
    "issue.noDescription": "Sem descri\xE7\xE3o.",
    "issue.comments": "Coment\xE1rios",
    "issue.addComment": "Adicionar Coment\xE1rio",
    "issue.commentPlaceholder": "Escreva um coment\xE1rio...",
    "issue.sendComment": "Enviar",
    "issue.attachments": "Anexos",
    "issue.subtasks": "Subtarefas",
    "issue.worklog": "Registro de Trabalho",
    "issue.createBranch": "Criar Branch",
    "issue.openInBrowser": "Abrir no Jira",
    "issue.status": "Status",
    "issue.priority": "Prioridade",
    "issue.assignee": "Respons\xE1vel",
    "issue.reporter": "Relator",
    "issue.unassigned": "N\xE3o atribu\xEDdo",
    // Modals
    "modal.createIssue": "Criar Issue no Jira",
    "modal.project": "Projeto",
    "modal.issueType": "Tipo",
    "modal.summary": "Resumo",
    "modal.cancel": "Cancelar",
    "modal.create": "Criar",
    "modal.close": "Fechar"
  },
  en: {
    // Settings
    "settings.language": "Jira Plugin Language",
    "settings.languageHint": "Sets the display language exclusively for this plugin (independent of the editor language).",
    "settings.enableIntegration": "Enable Jira Integration",
    "settings.enableIntegrationHint": "(Sidebar tab, Issue Editor tabs &amp; <code>eddy jira</code> CLI)",
    "settings.vaultTitle": "Encrypted Vault",
    "settings.baseUrl": "Jira Base URL",
    "settings.instanceType": "Instance Type",
    "settings.instanceAuto": "Auto-detect",
    "settings.instanceServer": "Jira Server / Data Center (PAT / v2)",
    "settings.instanceCloud": "Jira Cloud (Atlassian.net)",
    "settings.authType": "Authentication",
    "settings.authPat": "Personal Access Token (PAT \u2014 Bearer)",
    "settings.authBasic": "Email + API Token (Basic)",
    "settings.email": "Email (Jira Cloud / Basic)",
    "settings.tokenStored": "Token stored securely ({source})",
    "settings.tokenSourceVault": "Encrypted in ~/.eddy/secrets.json",
    "settings.tokenSourceEnv": "Environment variable",
    "settings.tokenMissing": "No token stored yet",
    "settings.useActiveAiProfile": "Use active AI Chat profile/CLI",
    // Sidebar
    "sidebar.title": "Jira",
    "sidebar.searchPlaceholder": "Search issues or enter key (e.g. PROJ-123)...",
    "sidebar.newIssue": "New Issue",
    "sidebar.refresh": "Refresh",
    "sidebar.settings": "Jira Settings",
    "sidebar.notConfigured": "Jira is not configured yet.",
    "sidebar.configureNow": "Configure Jira",
    "sidebar.loading": "Loading issues...",
    "sidebar.noIssues": "No issues found.",
    "sidebar.filterMy": "My Issues",
    "sidebar.filterAll": "All",
    "sidebar.filterOpen": "Open",
    // Issue View
    "issue.loading": "Loading {key}...",
    "issue.generateInsights": "Generate Insights",
    "issue.generatingInsights": "Generating Insights...",
    "issue.developTask": "Develop Task",
    "issue.startingDevelop": "Starting...",
    "issue.insightsTitle": "Insights & Context",
    "issue.insightsApproved": "Insights reviewed and approved",
    "issue.insightsApprovedHint": "enable Develop Task button",
    "issue.noInsightsYet": "No insights generated yet for {key}.",
    "issue.description": "Description",
    "issue.noDescription": "No description.",
    "issue.comments": "Comments",
    "issue.addComment": "Add Comment",
    "issue.commentPlaceholder": "Write a comment...",
    "issue.sendComment": "Send",
    "issue.attachments": "Attachments",
    "issue.subtasks": "Subtasks",
    "issue.worklog": "Worklog",
    "issue.createBranch": "Create Branch",
    "issue.openInBrowser": "Open in Jira",
    "issue.status": "Status",
    "issue.priority": "Priority",
    "issue.assignee": "Assignee",
    "issue.reporter": "Reporter",
    "issue.unassigned": "Unassigned",
    // Modals
    "modal.createIssue": "Create Jira Issue",
    "modal.project": "Project",
    "modal.issueType": "Issue Type",
    "modal.summary": "Summary",
    "modal.cancel": "Cancel",
    "modal.create": "Create",
    "modal.close": "Close"
  }
};
function jt(key, vars) {
  let text = DICT[currentLang]?.[key] ?? DICT.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v ?? ""));
    }
  }
  return text;
}

// plugins/eddy-plugin-jira/src/client/JiraAttachmentModal.ts
var IMAGE_EXTS = /* @__PURE__ */ new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".ico", ".avif"]);
var VIDEO_EXTS = /* @__PURE__ */ new Set([".mp4", ".webm", ".ogg", ".mov", ".mkv", ".m4v"]);
var CODE_EXTS = /* @__PURE__ */ new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".cs",
  ".py",
  ".java",
  ".go",
  ".rs",
  ".html",
  ".htm",
  ".xml",
  ".xaml",
  ".csproj",
  ".sln",
  ".css",
  ".scss",
  ".less",
  ".sql",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".conf",
  ".env",
  ".sh",
  ".bash",
  ".ps1",
  ".bat",
  ".cmd",
  ".md",
  ".txt",
  ".log",
  ".csv",
  ".http",
  ".rest"
]);
function getExt(filename) {
  const clean = filename.split("?")[0].toLowerCase();
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot) : "";
}
function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function highlightCode(code, ext) {
  let html = esc(code);
  html = html.replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[^\n]*)/g, '<span style="color:#64748b;font-style:italic">$1</span>');
  html = html.replace(/(&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;|'(?:\\.|[^'])*')/g, '<span style="color:#4ade80">$1</span>');
  html = html.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span style="color:#fbbf24">$1</span>');
  if (ext !== ".txt" && ext !== ".log" && ext !== ".csv") {
    html = html.replace(
      /\b(const|let|var|function|return|if|else|for|while|switch|case|break|import|export|from|default|class|interface|type|extends|implements|public|private|protected|static|async|await|try|catch|finally|throw|new|null|undefined|true|false|SELECT|FROM|WHERE|JOIN|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|ORDER|BY|GROUP|AS|AND|OR|NOT|IN|def|elif|pass|None|True|False|using|namespace|void|int|string|bool)\b/g,
      '<span style="color:#60a5fa;font-weight:600">$1</span>'
    );
  }
  return html;
}
function openJiraAttachmentModal(opts) {
  const ext = getExt(opts.filename);
  const mime = (opts.mimeType || "").toLowerCase();
  const isImage = mime.startsWith("image/") || IMAGE_EXTS.has(ext);
  const isVideo = mime.startsWith("video/") || VIDEO_EXTS.has(ext);
  const isCode = !isImage && !isVideo && (mime.startsWith("text/") || mime.includes("json") || mime.includes("xml") || CODE_EXTS.has(ext));
  const backdrop = document.createElement("div");
  backdrop.style.cssText = "position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,0.72);display:flex;align-items:center;justify-content:center;padding:20px;";
  const modal = document.createElement("div");
  modal.style.cssText = "width:min(1080px,94vw);max-height:90vh;background:var(--bg-panel);border:1px solid var(--border);border-radius:10px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,0.55);";
  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  const onKey = (e) => {
    if (e.key === "Escape") {
      close();
      window.removeEventListener("keydown", onKey);
    }
  };
  window.addEventListener("keydown", onKey);
  const triggerSaveAs = async (btn) => {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Salvando...";
    }
    try {
      const token = sessionStorage.getItem("eddy_token") || new URLSearchParams(window.location.search).get("token") || "";
      const resp = await fetch("/api/plugins/run/jira/attachment/save", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...token ? { "X-Eddy-Token": token } : {}
        },
        body: JSON.stringify({ url: opts.rawJiraUrl, filename: opts.filename })
      });
      const data = await resp.json();
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
      if (data.cancelled) {
        opts.onNotify("Download cancelado.");
      } else if (data.savedPath) {
        opts.onNotify(`Arquivo salvo em: ${data.savedPath}`);
      }
    } catch (err) {
      opts.onNotify(`Falha ao salvar anexo: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Baixar arquivo...";
      }
    }
  };
  const header = document.createElement("div");
  header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid var(--border);background:var(--bg-elevated);flex-shrink:0;";
  const titleWrap = document.createElement("div");
  titleWrap.style.cssText = "display:flex;align-items:center;gap:8px;min-width:0;";
  titleWrap.innerHTML = `<strong style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(opts.filename)}</strong>`;
  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;align-items:center;gap:6px;flex-shrink:0;";
  const body = document.createElement("div");
  body.style.cssText = "flex:1;min-height:220px;overflow:auto;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--bg);";
  if (isImage) {
    let zoom = 1;
    let fit = true;
    const img = document.createElement("img");
    img.src = opts.proxyUrl;
    img.alt = opts.filename;
    img.draggable = false;
    img.style.cssText = "max-width:100%;max-height:74vh;object-fit:contain;transition:transform 0.1s ease-out;transform-origin:center center;";
    const zoomLbl = document.createElement("span");
    zoomLbl.style.cssText = "font-size:11px;color:var(--fg-muted);min-width:40px;text-align:center;";
    zoomLbl.textContent = "Fit";
    const applyZoom = () => {
      if (fit) {
        img.style.maxWidth = "100%";
        img.style.maxHeight = "74vh";
        img.style.transform = "";
        zoomLbl.textContent = "Fit";
      } else {
        img.style.maxWidth = "none";
        img.style.maxHeight = "none";
        img.style.transform = `scale(${zoom})`;
        zoomLbl.textContent = `${Math.round(zoom * 100)}%`;
      }
    };
    const mkBtn = (label, title, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "jira-btn";
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", fn);
      return b;
    };
    actions.append(
      mkBtn("\u2212", "Zoom Out", () => {
        fit = false;
        zoom = Math.max(0.15, +(zoom - 0.25).toFixed(2));
        applyZoom();
      }),
      zoomLbl,
      mkBtn("+", "Zoom In", () => {
        fit = false;
        zoom = Math.min(6, +(zoom + 0.25).toFixed(2));
        applyZoom();
      }),
      mkBtn("1:1", "Tamanho real (100%)", () => {
        fit = false;
        zoom = 1;
        applyZoom();
      }),
      mkBtn("Fit", "Ajustar \xE0 tela", () => {
        fit = true;
        applyZoom();
      })
    );
    body.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      fit = false;
      zoom = Math.max(0.15, Math.min(6, +(zoom + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)));
      applyZoom();
    }, { passive: false });
    body.appendChild(img);
  } else if (isVideo) {
    const video = document.createElement("video");
    video.src = opts.proxyUrl;
    video.controls = true;
    video.preload = "metadata";
    video.style.cssText = "max-width:100%;max-height:74vh;border-radius:6px;background:#000;";
    const speed = document.createElement("select");
    speed.className = "jira-btn";
    for (const r of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
      const o = document.createElement("option");
      o.value = String(r);
      o.textContent = `${r}x`;
      if (r === 1) o.selected = true;
      speed.appendChild(o);
    }
    speed.addEventListener("change", () => {
      video.playbackRate = Number(speed.value) || 1;
    });
    actions.appendChild(speed);
    body.appendChild(video);
  } else if (isCode) {
    body.style.alignItems = "stretch";
    body.style.justifyContent = "flex-start";
    body.innerHTML = '<div style="color:var(--fg-muted);font-size:12px">Carregando conte\xFAdo do arquivo...</div>';
    void fetch(opts.proxyUrl).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    }).then((text) => {
      const pre = document.createElement("pre");
      pre.style.cssText = "margin:0;width:100%;font-family:var(--font-mono);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;color:var(--fg);";
      pre.innerHTML = highlightCode(text.slice(0, 2e5), ext);
      body.innerHTML = "";
      body.appendChild(pre);
    }).catch((err) => {
      body.innerHTML = `<div style="color:#f87171;font-size:12px">Erro ao carregar arquivo: ${esc(err.message)}</div>`;
    });
  } else {
    const box = document.createElement("div");
    box.style.cssText = "text-align:center;max-width:420px;display:flex;flex-direction:column;gap:12px;align-items:center;padding:24px;";
    box.innerHTML = `
      <div style="font-size:36px">\u{1F4CE}</div>
      <div style="font-size:14px;font-weight:600;color:var(--fg)">N\xE3o \xE9 poss\xEDvel pr\xE9-visualizar este arquivo</div>
      <div style="font-size:12px;color:var(--fg-muted)">O formato <code>${esc(ext || mime || "desconhecido")}</code> n\xE3o possui visualiza\xE7\xE3o inline. Deseja fazer o download e escolher onde salvar?</div>
    `;
    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "jira-btn jira-btn-primary";
    dlBtn.textContent = "Baixar arquivo...";
    dlBtn.addEventListener("click", () => void triggerSaveAs(dlBtn));
    box.appendChild(dlBtn);
    body.appendChild(box);
  }
  if (isImage || isVideo || isCode) {
    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "jira-btn";
    dlBtn.textContent = "Baixar arquivo...";
    dlBtn.addEventListener("click", () => void triggerSaveAs(dlBtn));
    actions.appendChild(dlBtn);
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "jira-btn";
  closeBtn.textContent = "\u2715";
  closeBtn.addEventListener("click", close);
  actions.appendChild(closeBtn);
  header.append(titleWrap, actions);
  modal.append(header, body);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
}

// plugins/eddy-plugin-jira/src/client/jiraDescriptionRenderer.ts
function escapeHtml2(raw) {
  return String(raw ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function escapeAttr(raw) {
  return escapeHtml2(raw).replace(/'/g, "&#39;");
}
function sanitizeColor(raw) {
  const c = raw.trim();
  if (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(c)) return c;
  if (/^[a-zA-Z]{3,24}$/.test(c)) return c.toLowerCase();
  return null;
}
function sanitizeUrl(raw) {
  const u = raw.trim();
  if (/^(https?:\/\/|mailto:)/i.test(u)) return u;
  return null;
}
function parseMacroParams(paramStr) {
  const out = {};
  if (!paramStr) return out;
  for (const part of paramStr.split("|")) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf("=");
    if (eq === -1) {
      if (!out._default) out._default = p;
    } else {
      const k = p.slice(0, eq).trim().toLowerCase();
      const v = p.slice(eq + 1).trim();
      if (k) out[k] = v;
    }
  }
  return out;
}
var activeAttachmentUrlMap;
function renderInline(raw, attachmentUrlMap = activeAttachmentUrlMap) {
  if (!raw) return "";
  const tokens = [];
  const hold = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\0JTOK${idx}\0`;
  };
  let s = raw;
  s = s.replace(/\{\{([^}\n]+)\}\}/g, (_m, code) => hold(`<code>${escapeHtml2(code)}</code>`));
  s = s.replace(
    /\{anchor:([a-zA-Z0-9_-]+)\}/g,
    (_m, name) => hold(`<span class="jira-wiki-anchor" id="jira-anchor-${escapeAttr(name)}"></span>`)
  );
  s = s.replace(/!([^!\s][^!\n]*?)!/g, (_m, inner) => {
    const [targetRaw, ...rest] = inner.split("|");
    const target = targetRaw.trim();
    const params = parseMacroParams(rest.join("|"));
    const label = target.replace(/^\^/, "");
    const mappedUrl = attachmentUrlMap?.get(label.toLowerCase());
    const safeUrl = sanitizeUrl(target) || mappedUrl || null;
    if (safeUrl) {
      const width = params.width && /^\d{2,4}(px|%)?$/.test(params.width) ? ` style="max-width:100%;width:${escapeAttr(/^\d+$/.test(params.width) ? `${params.width}px` : params.width)}"` : "";
      const alt = escapeAttr(params.alt || label.split("/").pop() || "image");
      return hold(`<img class="jira-wiki-img" src="${escapeAttr(safeUrl)}" alt="${alt}" loading="lazy"${width} />`);
    }
    const suffix = params._default === "thumbnail" ? " (thumbnail)" : "";
    return hold(
      `<span class="jira-wiki-attachment" title="Jira attachment: ${escapeAttr(label)}">&#128444; ${escapeHtml2(label)}${escapeHtml2(suffix)}</span>`
    );
  });
  s = s.replace(/\[([^\[\]\n]+)\]/g, (full, inner) => {
    if (/^[xX ]$/.test(inner)) return full;
    if (inner.startsWith("~")) {
      const rawUser = inner.slice(1).trim();
      const display = rawUser.startsWith("accountid:") ? rawUser.slice("accountid:".length) : rawUser;
      if (!display) return full;
      return hold(`<span class="jira-wiki-mention">@${escapeHtml2(display)}</span>`);
    }
    if (inner.startsWith("^")) {
      const fname = inner.slice(1).trim();
      const mappedUrl = attachmentUrlMap?.get(fname.toLowerCase());
      if (mappedUrl) {
        return hold(`<a class="jira-wiki-attachment" href="${escapeAttr(mappedUrl)}" target="_blank" rel="noopener noreferrer">&#128206; ${escapeHtml2(fname)}</a>`);
      }
      return hold(`<span class="jira-wiki-attachment">&#128206; ${escapeHtml2(fname)}</span>`);
    }
    const pipeIdx = inner.indexOf("|");
    if (pipeIdx !== -1) {
      const label = inner.slice(0, pipeIdx).trim();
      const target = inner.slice(pipeIdx + 1).trim();
      if (target.startsWith("^")) {
        const fname = target.slice(1).trim();
        return hold(
          `<span class="jira-wiki-attachment">&#128206; ${escapeHtml2(label || fname)}</span>`
        );
      }
      const safeUrl = sanitizeUrl(target);
      if (safeUrl) {
        return hold(
          `<a href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${renderInline(label || safeUrl)}</a>`
        );
      }
      if (target.startsWith("#")) {
        return hold(`<a href="#jira-anchor-${escapeAttr(target.slice(1))}">${escapeHtml2(label || target)}</a>`);
      }
      return full;
    }
    const safeBare = sanitizeUrl(inner);
    if (safeBare) {
      const label = safeBare.replace(/^mailto:/i, "");
      return hold(`<a href="${escapeAttr(safeBare)}" target="_blank" rel="noopener noreferrer">${escapeHtml2(label)}</a>`);
    }
    return full;
  });
  s = s.replace(/(^|[\s(>])(https?:\/\/[^\s<>"')\]]+)/g, (_m, lead, url) => {
    const trimmed = url.replace(/[.,;:!?]+$/, "");
    const trail = url.slice(trimmed.length);
    return `${lead}${hold(`<a href="${escapeAttr(trimmed)}" target="_blank" rel="noopener noreferrer">${escapeHtml2(trimmed)}</a>`)}${trail}`;
  });
  s = s.replace(/\{color:([^}\n]+)\}([\s\S]*?)\{color\}/gi, (_m, colRaw, body) => {
    const col = sanitizeColor(colRaw);
    const innerHtml = renderInline(body);
    if (!col) return hold(innerHtml);
    return hold(`<span class="jira-wiki-color" style="color:${escapeAttr(col)}">${innerHtml}</span>`);
  });
  s = escapeHtml2(s);
  s = s.replace(/\\\\/g, "<br />");
  s = s.replace(/(^|[\s([{"'.,;:])\?\?([^\s?][^?\n]*?[^\s?]|[^\s?])\?\?(?=$|[\s)\]}"'.,;:!?])/g, "$1<cite>$2</cite>");
  s = s.replace(/(^|[\s([{"'.,;:])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?=$|[\s)\]}"'.,;:!?])/g, "$1<strong>$2</strong>");
  s = s.replace(/(^|[\s([{"'.,;:])_([^\s_][^_\n]*?[^\s_]|[^\s_])_(?=$|[\s)\]}"'.,;:!?])/g, "$1<em>$2</em>");
  s = s.replace(/(^|[\s([{"'.,;:])\+([^\s+][^+\n]*?[^\s+]|[^\s+])\+(?=$|[\s)\]}"'.,;:!?])/g, "$1<u>$2</u>");
  s = s.replace(/(^|[\s([{"'.,;:])-([^\s-][^-\n]*?[^\s-]|[^\s-])-(?=$|[\s)\]}"'.,;:!?])/g, "$1<del>$2</del>");
  s = s.replace(/(^|[\s([{"'.,;:\w])\^([^\s^][^^\n]*?[^\s^]|[^\s^])\^(?=$|[\s)\]}"'.,;:!?])/g, "$1<sup>$2</sup>");
  s = s.replace(/(^|[\s([{"'.,;:\w])~([^\s~][^~\n]*?[^\s~]|[^\s~])~(?=$|[\s)\]}"'.,;:!?])/g, "$1<sub>$2</sub>");
  const EMOTICONS = [
    [/\(\/\)/g, '<span class="jira-wiki-ico" title="Check">&#9989;</span>'],
    [/\(x\)/gi, '<span class="jira-wiki-ico" title="Cross">&#10060;</span>'],
    [/\(!\)/g, '<span class="jira-wiki-ico" title="Warning">&#9888;&#65039;</span>'],
    [/\(i\)/g, '<span class="jira-wiki-ico" title="Info">&#8505;&#65039;</span>'],
    [/\(\?\)/g, '<span class="jira-wiki-ico" title="Question">&#10067;</span>'],
    [/\(\+\)/g, '<span class="jira-wiki-ico" title="Plus">&#10133;</span>'],
    [/\(-\)/g, '<span class="jira-wiki-ico" title="Minus">&#10134;</span>'],
    [/\(on\)/g, '<span class="jira-wiki-ico" title="Lightbulb On">&#128161;</span>'],
    [/\(off\)/g, '<span class="jira-wiki-ico" title="Lightbulb Off">&#9899;</span>'],
    [/\(\*[yrgb]?\)/g, '<span class="jira-wiki-ico" title="Star">&#11088;</span>'],
    [/\(flag\)/g, '<span class="jira-wiki-ico" title="Flag">&#128681;</span>']
  ];
  for (const [rx, rep] of EMOTICONS) {
    s = s.replace(rx, rep);
  }
  s = s.replace(/\u0000JTOK(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? "");
  return s;
}
function parseJiraTableRow(line) {
  const trimmed = line.trim();
  const cells = [];
  let i = 0;
  const readDelim = (pos) => {
    if (trimmed[pos] !== "|") return null;
    if (trimmed[pos + 1] === "|") return { isHeader: true, len: 2 };
    return { isHeader: false, len: 1 };
  };
  let openDelim = readDelim(i);
  if (!openDelim) return cells;
  i += openDelim.len;
  while (i < trimmed.length) {
    let buf = "";
    let bracketDepth = 0;
    let inBang = false;
    let inBrace = 0;
    let closedDelim = null;
    while (i < trimmed.length) {
      const ch = trimmed[i];
      if (ch === "\\" && trimmed[i + 1] === "|") {
        buf += "|";
        i += 2;
        continue;
      }
      if (ch === "[") bracketDepth++;
      else if (ch === "]" && bracketDepth > 0) bracketDepth--;
      else if (ch === "{") inBrace++;
      else if (ch === "}" && inBrace > 0) inBrace--;
      else if (ch === "!" && bracketDepth === 0 && inBrace === 0) inBang = !inBang;
      if (ch === "|" && bracketDepth === 0 && inBrace === 0 && !inBang) {
        closedDelim = readDelim(i);
        i += closedDelim.len;
        break;
      }
      buf += ch;
      i++;
    }
    if (closedDelim && buf === "" && i >= trimmed.length) {
      break;
    }
    cells.push({
      isHeader: openDelim.isHeader,
      content: buf.trim()
    });
    if (!closedDelim || i >= trimmed.length) break;
    openDelim = closedDelim;
  }
  return cells;
}
function renderJiraTable(lines) {
  const parsedRows = lines.map(parseJiraTableRow).filter((r) => r.length > 0);
  if (parsedRows.length === 0) return "";
  const firstAllHeader = parsedRows[0].every((c) => c.isHeader);
  const headRows = firstAllHeader ? [parsedRows[0]] : [];
  const bodyRows = firstAllHeader ? parsedRows.slice(1) : parsedRows;
  const renderRow = (row) => `<tr>${row.map((c) => {
    const tag = c.isHeader ? "th" : "td";
    const cellHtml = c.content ? renderInline(c.content) : "&nbsp;";
    return `<${tag}>${cellHtml}</${tag}>`;
  }).join("")}</tr>`;
  return `
    <div class="jira-wiki-table-wrap">
      <table class="jira-wiki-table">
        ${headRows.length ? `<thead>${headRows.map(renderRow).join("")}</thead>` : ""}
        ${bodyRows.length ? `<tbody>${bodyRows.map(renderRow).join("")}</tbody>` : ""}
      </table>
    </div>
  `;
}
function isListLine(line) {
  const m = line.match(/^\s*([*#-]{1,6})\s+(.*)$/);
  if (!m) return null;
  const marker = m[1];
  if (/^-{3,}$/.test(marker)) return null;
  return { marker, content: m[2] };
}
function listTagForChar(ch) {
  return ch === "#" ? "ol" : "ul";
}
function renderJiraList(lines) {
  const stack = [];
  const out = [];
  let liOpenAtDepth = 0;
  const openList = (ch) => {
    const tag = listTagForChar(ch);
    const cls = ch === "-" ? ' class="jira-wiki-list-dash"' : "";
    stack.push({ tag, cls });
    out.push(`<${tag}${cls}>`);
  };
  const closeList = () => {
    if (liOpenAtDepth >= stack.length) {
      out.push("</li>");
      liOpenAtDepth = stack.length - 1;
    }
    const popped = stack.pop();
    if (popped) out.push(`</${popped.tag}>`);
  };
  for (const rawLine of lines) {
    const parsed = isListLine(rawLine);
    if (!parsed) continue;
    const { marker, content } = parsed;
    const depth = marker.length;
    const leafChar = marker[depth - 1];
    const desiredTag = listTagForChar(leafChar);
    while (stack.length > depth) {
      closeList();
    }
    if (stack.length === depth && stack[depth - 1].tag !== desiredTag) {
      closeList();
    }
    while (stack.length < depth) {
      const ch = marker[stack.length] || leafChar;
      openList(ch);
    }
    if (liOpenAtDepth === depth) {
      out.push("</li>");
    }
    let itemHtml = "";
    const cbMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
    if (cbMatch) {
      const checked = cbMatch[1].toLowerCase() === "x";
      itemHtml = `<label class="jira-wiki-check"><input type="checkbox" disabled ${checked ? "checked" : ""} /><span>${renderInline(cbMatch[2])}</span></label>`;
    } else {
      itemHtml = renderInline(content);
    }
    out.push(`<li>${itemHtml}`);
    liOpenAtDepth = depth;
  }
  while (stack.length > 0) {
    closeList();
  }
  return out.join("");
}
function renderBlocks(raw) {
  const normalized = raw.replace(/\r\n/g, "\n");
  const blockTokens = [];
  const holdBlock = (html) => {
    const idx = blockTokens.length;
    blockTokens.push(html);
    return `
\0JBLK${idx}\0
`;
  };
  let text = normalized;
  text = text.replace(/\{code(?::([^}\n]*))?\}([\s\S]*?)\{code\}/gi, (_m, paramStr = "", body = "") => {
    const params = parseMacroParams(paramStr);
    const lang = params.language || params.lang || params._default || "";
    const title = params.title || "";
    const trimmedBody = String(body).replace(/^\n/, "").replace(/\n$/, "");
    const header = title || lang ? `<div class="jira-wiki-code-head">${title ? `<span class="jira-wiki-code-title">${escapeHtml2(title)}</span>` : ""}${lang ? `<span class="jira-wiki-code-lang">${escapeHtml2(lang)}</span>` : ""}</div>` : "";
    return holdBlock(
      `<div class="jira-wiki-code-wrap">${header}<pre><code>${escapeHtml2(trimmedBody)}</code></pre></div>`
    );
  });
  text = text.replace(/\{noformat(?::([^}\n]*))?\}([\s\S]*?)\{noformat\}/gi, (_m, paramStr = "", body = "") => {
    const params = parseMacroParams(paramStr);
    const title = params.title || "";
    const trimmedBody = String(body).replace(/^\n/, "").replace(/\n$/, "");
    const header = title ? `<div class="jira-wiki-code-head"><span class="jira-wiki-code-title">${escapeHtml2(title)}</span></div>` : "";
    return holdBlock(
      `<div class="jira-wiki-code-wrap jira-wiki-noformat">${header}<pre><code>${escapeHtml2(trimmedBody)}</code></pre></div>`
    );
  });
  text = text.replace(/\{panel(?::([^}\n]*))?\}([\s\S]*?)\{panel\}/gi, (_m, paramStr = "", body = "") => {
    const params = parseMacroParams(paramStr);
    const title = params.title || "";
    const borderCol = params.bordercolor ? sanitizeColor(params.bordercolor) : null;
    const styleAttr = borderCol ? ` style="border-left-color:${escapeAttr(borderCol)}"` : "";
    const titleHtml = title ? `<div class="jira-wiki-panel-title">${renderInline(title)}</div>` : "";
    const innerHtml = renderBlocks(String(body).trim());
    return holdBlock(`<div class="jira-wiki-panel"${styleAttr}>${titleHtml}<div class="jira-wiki-panel-body">${innerHtml}</div></div>`);
  });
  text = text.replace(/\{quote\}([\s\S]*?)\{quote\}/gi, (_m, body = "") => {
    return holdBlock(`<blockquote class="jira-wiki-quote">${renderBlocks(String(body).trim())}</blockquote>`);
  });
  const lines = text.split("\n");
  const htmlParts = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    const blkMatch = trimmed.match(/^\u0000JBLK(\d+)\u0000$/);
    if (blkMatch) {
      htmlParts.push(blockTokens[Number(blkMatch[1])] ?? "");
      i++;
      continue;
    }
    if (/^-{4,}\s*$/.test(trimmed)) {
      htmlParts.push('<hr class="jira-wiki-hr" />');
      i++;
      continue;
    }
    const hMatch = trimmed.match(/^h([1-6])\.\s*(.*)$/i);
    if (hMatch) {
      const lvl = hMatch[1];
      htmlParts.push(`<h${lvl}>${renderInline(hMatch[2])}</h${lvl}>`);
      i++;
      continue;
    }
    const bqMatch = trimmed.match(/^bq\.\s+(.*)$/i);
    if (bqMatch) {
      const bqLines = [bqMatch[1]];
      i++;
      while (i < lines.length) {
        const nextBq = lines[i].trim().match(/^bq\.\s+(.*)$/i);
        if (!nextBq) break;
        bqLines.push(nextBq[1]);
        i++;
      }
      htmlParts.push(`<blockquote class="jira-wiki-quote">${bqLines.map(renderInline).join("<br />")}</blockquote>`);
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const tblLines = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        tblLines.push(lines[i]);
        i++;
      }
      htmlParts.push(renderJiraTable(tblLines));
      continue;
    }
    if (isListLine(line)) {
      const listLines = [];
      while (i < lines.length && isListLine(lines[i])) {
        listLines.push(lines[i]);
        i++;
      }
      htmlParts.push(renderJiraList(listLines));
      continue;
    }
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (!curTrim || /^\u0000JBLK\d+\u0000$/.test(curTrim) || /^-{4,}\s*$/.test(curTrim) || /^h[1-6]\.\s*/i.test(curTrim) || /^bq\.\s+/i.test(curTrim) || /^\s*\|/.test(cur) || isListLine(cur)) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    if (paraLines.length > 0) {
      const rendered = paraLines.map((pl) => pl.replace(/\u0000JBLK(\d+)\u0000/g, (_m, idx) => blockTokens[Number(idx)] ?? "")).map((pl) => pl.includes('<div class="jira-wiki-') || pl.includes('<blockquote class="jira-wiki-') ? pl : renderInline(pl)).join("<br />");
      htmlParts.push(`<p>${rendered}</p>`);
    }
  }
  return htmlParts.join("\n");
}
function renderJiraDescription(raw, emptyFallback = "No description provided.", attachmentUrlMap) {
  if (!raw || !raw.trim()) {
    return `<p style="color:var(--fg-dim);font-style:italic">${escapeHtml2(emptyFallback)}</p>`;
  }
  activeAttachmentUrlMap = attachmentUrlMap;
  try {
    return renderBlocks(raw);
  } finally {
    activeAttachmentUrlMap = void 0;
  }
}

// plugins/eddy-plugin-jira/src/client/JiraIssueView.ts
function escapeHtml3(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function initials(name) {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
function formatRelativeTime(iso) {
  if (!iso) return "\u2014";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 6e4);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? "" : "s"} ago`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days} day${days === 1 ? "" : "s"} ago`;
  return date.toLocaleString(void 0, { dateStyle: "medium", timeStyle: "short" });
}
function formatDateTime(iso) {
  if (!iso) return "\u2014";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = /* @__PURE__ */ new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const timeStr = date.toLocaleTimeString(void 0, { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return `Today, ${timeStr}`;
  return date.toLocaleDateString(void 0, { month: "short", day: "numeric", year: "numeric" }) + `, ${timeStr}`;
}
var JiraIssueView = class {
  container;
  callbacks;
  currentKey = null;
  currentIssue = null;
  currentMeta = null;
  insightsState = null;
  runningWorkflow = null;
  loading = false;
  error = null;
  editingTitle = false;
  editingDescription = false;
  commentDraft = "";
  editingCommentId = null;
  editingCommentDraft = "";
  visibleComments = 5;
  constructor(container, callbacks) {
    this.container = container;
    this.callbacks = callbacks;
    jiraClient.onIssueUpdated((key, detail) => {
      if (this.currentKey === key && detail) {
        this.currentIssue = detail;
        this.render();
      }
    });
  }
  show(issueKey) {
    if (!issueKey) {
      this.currentKey = null;
      this.container.classList.add("hidden");
      return;
    }
    const key = issueKey.toUpperCase();
    this.container.classList.remove("hidden");
    if (this.currentKey === key && this.currentIssue) {
      this.render();
      return;
    }
    this.currentKey = key;
    this.editingTitle = false;
    this.editingDescription = false;
    this.commentDraft = "";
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
  hide() {
    this.container.classList.add("hidden");
  }
  rerender() {
    if (this.currentKey && !this.container.classList.contains("hidden")) {
      this.render();
    }
  }
  async refreshCurrent() {
    if (!this.currentKey) return;
    await this.loadIssue(this.currentKey, true);
  }
  refreshInsights() {
    if (!this.currentKey) return;
    void this.loadInsightFiles(this.currentKey);
  }
  async loadInsightFiles(key) {
    try {
      const resp = await jiraClient.fetchInsightFiles(key);
      if (this.currentKey !== key) return;
      this.insightsState = resp;
      this.render();
    } catch {
    }
  }
  async loadIssue(key, force) {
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
      this.error = err.message;
      this.render();
    }
  }
  async loadProjectMeta(projectKey) {
    if (!projectKey) return;
    try {
      const meta = await jiraClient.fetchProjectMeta(projectKey);
      if (this.currentIssue?.project.key === projectKey) {
        this.currentMeta = meta;
        this.render();
      }
    } catch {
    }
  }
  render() {
    if (this.loading && !this.currentIssue) {
      this.container.innerHTML = `
        <div class="jira-view-wrap">
          <div style="padding:36px 0;text-align:center;color:var(--fg-muted)">
            Loading Jira issue <strong>${escapeHtml3(this.currentKey || "")}</strong>...
          </div>
        </div>
      `;
      return;
    }
    if (this.error && !this.currentIssue) {
      this.container.innerHTML = `
        <div class="jira-view-wrap">
          <div class="jira-perm-banner" style="background:rgba(239,68,68,0.12);border-color:rgba(239,68,68,0.35);color:#f87171">
            ${iconSvg("alertTriangle", 16)}
            <span>Could not load ${escapeHtml3(this.currentKey || "")}: ${escapeHtml3(this.error)}</span>
            <button type="button" class="jira-btn" id="jira-v-retry" style="margin-left:auto">Retry</button>
          </div>
        </div>
      `;
      this.container.querySelector("#jira-v-retry")?.addEventListener("click", () => {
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
    const priorities = this.currentMeta?.priorities?.length ? this.currentMeta.priorities : jiraClient.getState().priorities;
    const sprints = this.currentMeta?.sprints || [];
    const statusOptions = [
      `<option value="" selected>${escapeHtml3(issue.status.name.toUpperCase())}</option>`,
      ...issue.transitions.filter((t) => t.to.name.toLowerCase() !== issue.status.name.toLowerCase()).map(
        (t) => `<option value="${escapeHtml3(t.id)}">${escapeHtml3(t.to.name.toUpperCase())} (${escapeHtml3(t.name)})</option>`
      )
    ];
    const prioNames = new Set(priorities.map((p) => p.name));
    if (issue.priority?.name) prioNames.add(issue.priority.name);
    const prioOptions = Array.from(prioNames).map(
      (name) => `<option value="${escapeHtml3(name)}" ${issue.priority?.name === name ? "selected" : ""}>${escapeHtml3(name)}</option>`
    );
    const assigneeOptions = [];
    const curAssigneeVal = issue.assignee ? issue.assignee.name : "__unassigned__";
    if (issue.assignee) {
      const isMe = me && (me.name === issue.assignee.name || me.id === issue.assignee.id);
      assigneeOptions.push(
        `<option value="${escapeHtml3(issue.assignee.name)}" selected>${escapeHtml3(issue.assignee.displayName)}${isMe ? " (Me)" : ""}</option>`
      );
    }
    if (me && (!issue.assignee || me.name !== issue.assignee.name && me.id !== issue.assignee.id)) {
      assigneeOptions.push(`<option value="me">${escapeHtml3(me.displayName)} (Me)</option>`);
    }
    assigneeOptions.push(
      `<option value="__unassigned__" ${!issue.assignee ? "selected" : ""}>Unassigned</option>`
    );
    const sprintMap = /* @__PURE__ */ new Map();
    if (issue.sprint) sprintMap.set(issue.sprint.id, issue.sprint.name);
    for (const sp of sprints) {
      if (!sprintMap.has(sp.id)) sprintMap.set(sp.id, `${sp.name}${sp.state === "active" ? " (Active)" : ""}`);
    }
    const sprintOptions = [
      `<option value="">\u2014</option>`,
      ...Array.from(sprintMap.entries()).map(
        ([id, name]) => `<option value="${id}" ${issue.sprint?.id === id ? "selected" : ""}>${escapeHtml3(name)}</option>`
      )
    ];
    const gitHtml = issue.git.isRepo ? `
        <div class="jira-card">
          <div class="jira-git-card-body">
            <div class="jira-git-branch-line">
              <span style="color:var(--fg-muted);display:inline-flex;align-items:center;gap:5px">
                ${iconSvg("gitBranch", 14)} Git Branch:
              </span>
              ${issue.git.connectedBranch ? `<span class="jira-git-branch-name">${escapeHtml3(issue.git.connectedBranch)}</span><span class="jira-git-connected">(connected)</span>` : `<span style="color:var(--fg-dim)">Not linked (current: <code>${escapeHtml3(issue.git.currentBranch || "HEAD")}</code>)</span>`}
              <button type="button" class="jira-btn" id="jira-v-git-link-inline" style="margin-left:auto;height:24px;font-size:11px">
                ${iconSvg("gitBranch", 12)} ${issue.git.connectedBranch ? "Switch / New Branch" : "Link Branch"}
              </button>
            </div>
            ${issue.git.commits.length > 0 ? `<div style="display:flex;flex-direction:column;gap:4px">
                    ${issue.git.commits.slice(0, 4).map(
      (c) => `
                          <div class="jira-git-commit">
                            <span style="color:var(--fg-dim)">Commits:</span>
                            <span class="jira-git-hash">[${escapeHtml3(c.shortHash)}]</span>
                            <span style="color:var(--fg)">"${escapeHtml3(c.subject)}"</span>
                            <span style="margin-left:auto;font-size:11px;color:var(--fg-dim)">${escapeHtml3(c.date)}</span>
                          </div>
                        `
    ).join("")}
                  </div>` : `<div style="font-size:11.5px;color:var(--fg-dim)">No local commits referencing ${escapeHtml3(issue.key)} yet.</div>`}
          </div>
        </div>
      ` : "";
    const relationsHtml = issue.parent || issue.subtasks && issue.subtasks.length > 0 ? `
          <div class="jira-card">
            <div class="jira-card-header">
              <span>Hierarchy & Related Tasks</span>
            </div>
            <div class="jira-card-body" style="display:flex;flex-direction:column;gap:7px">
              ${issue.parent ? `<div style="display:flex;align-items:center;gap:8px;font-size:12px">
                      <span style="color:var(--fg-muted)">Parent:</span>
                      <button type="button" class="jira-link-issue-btn" data-open-rel="${escapeHtml3(issue.parent.key)}" data-open-summary="${escapeHtml3(issue.parent.summary)}">${escapeHtml3(issue.parent.key)}</button>
                      <span>${escapeHtml3(issue.parent.summary)}</span>
                      ${issue.parent.status ? `<span class="jira-status-pill new" style="margin-left:auto">${escapeHtml3(issue.parent.status)}</span>` : ""}
                    </div>` : ""}
              ${issue.subtasks && issue.subtasks.length > 0 ? issue.subtasks.map(
      (st) => `
                          <div style="display:flex;align-items:center;gap:8px;font-size:12px">
                            <span style="color:var(--fg-muted)">Subtask:</span>
                            <button type="button" class="jira-link-issue-btn" data-open-rel="${escapeHtml3(st.key)}" data-open-summary="${escapeHtml3(st.summary)}">${escapeHtml3(st.key)}</button>
                            <span>${escapeHtml3(st.summary)}</span>
                            ${st.status ? `<span class="jira-status-pill new" style="margin-left:auto">${escapeHtml3(st.status)}</span>` : ""}
                          </div>
                        `
    ).join("") : ""}
            </div>
          </div>
        ` : "";
    const insightsCardHtml = `
      <div class="jira-card">
        <div class="jira-card-header">
          <span style="display:inline-flex;align-items:center;gap:7px">
            ${iconSvg("sparkles", 14)}
            <span>Insights &amp; Contexto</span>
            <span class="jira-insights-badge">.insights/${escapeHtml3(issue.key)}/</span>
            ${insightsApproved ? `<span class="jira-approved-badge">${iconSvg("check", 11)} Aprovado</span>` : ""}
          </span>
          <div style="display:flex;align-items:center;gap:5px">
            <button type="button" class="jira-sb-icon-btn" id="jira-v-insights-refresh" title="Atualizar lista de arquivos .insights/${escapeHtml3(issue.key)}/">
              ${iconSvg("refresh", 13)}
            </button>
            <button type="button" class="jira-sb-icon-btn" id="jira-v-insights-config" title="Configurar CLI de IA, prompts, visibilidade dos bot\xF5es e padr\xF5es da equipe">
              ${iconSvg("settings", 13)}
            </button>
          </div>
        </div>
        <div class="jira-card-body" style="padding:11px 14px">
          ${insightFiles.length > 0 ? `<div class="jira-insights-list">
                  ${insightFiles.map(
      (f) => `
                        <button type="button" class="jira-insight-chip" data-open-insight="${escapeHtml3(f.relativePath)}" title="Abrir ${escapeHtml3(f.relativePath)} no editor">
                          ${iconSvg("fileMarkdown", 13)}
                          <span>${escapeHtml3(f.name)}</span>
                        </button>
                      `
    ).join("")}
                </div>
                <div style="font-size:11px;color:var(--fg-dim);margin-top:8px">
                  Pasta n\xE3o trackeada no Git (<code>.git/info/exclude</code>). Clique em qualquer arquivo <code>.md</code> acima para abrir e revisar.
                </div>` : `<div style="font-size:12px;color:var(--fg-muted);line-height:1.45">
                  Nenhum insight gerado ainda para <strong>${escapeHtml3(issue.key)}</strong>. Clique em <strong>\u2728 Gerar Insights</strong> para criar <code>.insights/${escapeHtml3(issue.key)}/</code> (n\xE3o trackeada) e gerar os documentos <code>.md</code> separados por contexto com sua CLI de IA.
                </div>`}
          <div class="jira-insight-approval-row ${insightsApproved ? "approved" : ""}">
            <label class="checkbox-row" style="font-size:12px;cursor:${hasInsights ? "pointer" : "not-allowed"};opacity:${hasInsights ? "1" : "0.55"}">
              <input type="checkbox" id="jira-v-insights-approve" ${insightsApproved ? "checked" : ""} ${hasInsights ? "" : "disabled"} />
              <span><strong>Insights revisados e aprovados</strong> \u2014 habilitar bot\xE3o <code>Desenvolver Task</code></span>
            </label>
            ${!hasInsights ? `<span style="font-size:11px;color:var(--fg-dim)">Gere os arquivos de insights primeiro</span>` : this.insightsState?.approvedAt ? `<span style="font-size:11px;color:#4ade80">Aprovado ${escapeHtml3(formatRelativeTime(this.insightsState.approvedAt))}</span>` : ""}
          </div>
        </div>
      </div>
    `;
    const COMMENT_PAGE = 5;
    const COMMENT_MAX = 20;
    const sortedComments = [...issue.comments].sort(
      (a, b) => new Date(b.created).getTime() - new Date(a.created).getTime()
    );
    const cappedComments = sortedComments.slice(0, COMMENT_MAX);
    const shownCount = Math.min(this.visibleComments, cappedComments.length);
    const hasMoreToLoad = shownCount < cappedComments.length;
    const exceedsLimit = sortedComments.length > COMMENT_MAX && !hasMoreToLoad;
    const commentsFooterHtml = (hasMoreToLoad ? `<button type="button" class="jira-btn" id="jira-v-load-more-comments" style="margin-bottom:10px">Load more comments (${Math.min(COMMENT_PAGE, cappedComments.length - shownCount)})</button>` : "") + (exceedsLimit ? `<div style="font-size:12px;color:var(--fg-dim);margin-bottom:10px">O Restante dos coment\xE1rios dever\xE1 ser visualizado no site.</div>` : "");
    const tokenParam = encodeURIComponent(
      sessionStorage.getItem("eddy_token") || new URLSearchParams(window.location.search).get("token") || ""
    );
    const attachmentUrlMap = /* @__PURE__ */ new Map();
    const attachments = issue.attachments || [];
    for (const att of attachments) {
      if (att.filename && att.content) {
        const proxyUrl = `/api/plugins/run/jira/attachment?url=${encodeURIComponent(att.content)}${tokenParam ? `&token=${tokenParam}` : ""}`;
        attachmentUrlMap.set(att.filename.toLowerCase(), proxyUrl);
      }
    }
    const attachmentsCardHtml = attachments.length > 0 ? `
          <div class="jira-card">
            <div class="jira-card-header">
              <span>Attachments (${attachments.length})</span>
            </div>
            <div class="jira-card-body">
              <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px">
                ${attachments.map((att, idx) => {
      const proxyUrl = `/api/plugins/run/jira/attachment?url=${encodeURIComponent(att.content)}${tokenParam ? `&token=${tokenParam}` : ""}`;
      const isImg = att.mimeType.startsWith("image/");
      const sizeKb = att.size >= 1024 * 1024 ? `${(att.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(att.size / 1024))} KB`;
      return `
                      <button type="button" class="jira-att-card" data-att-idx="${idx}" style="display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--border);border-radius:6px;text-align:left;cursor:pointer;color:var(--fg);background:var(--bg)">
                        ${isImg ? `<img src="${escapeHtml3(proxyUrl)}" alt="${escapeHtml3(att.filename)}" loading="lazy" style="width:100%;height:96px;object-fit:cover;border-radius:4px;background:var(--bg-elevated)" />` : `<div style="height:48px;display:flex;align-items:center;justify-content:center;font-size:20px;background:var(--bg-elevated);border-radius:4px">\u{1F4CE}</div>`}
                        <span style="font-size:11.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;width:100%" title="${escapeHtml3(att.filename)}">${escapeHtml3(att.filename)}</span>
                        <span style="font-size:10.5px;color:var(--fg-muted)">${escapeHtml3(sizeKb)}</span>
                      </button>
                    `;
    }).join("")}
              </div>
            </div>
          </div>
        ` : "";
    const commentsListHtml = issue.comments.length > 0 ? cappedComments.slice(0, shownCount).map((cm) => {
      const isEditingThis = this.editingCommentId === cm.id;
      const actionsHtml = canComment && !isEditingThis ? `<span style="margin-left:auto;display:inline-flex;gap:4px">
                      <button type="button" class="jira-btn" style="padding:1px 6px;font-size:11px" data-edit-comment="${escapeHtml3(cm.id)}" title="Edit comment">\u270F\uFE0F</button>
                      <button type="button" class="jira-btn" style="padding:1px 6px;font-size:11px;color:#f87171" data-delete-comment="${escapeHtml3(cm.id)}" title="Delete comment">\u{1F5D1}\uFE0F</button>
                    </span>` : "";
      const bodyHtml = isEditingThis ? `<div style="display:flex;flex-direction:column;gap:6px;margin-top:6px">
                    <textarea class="jira-comment-input" id="jira-v-edit-comment-input" rows="3">${escapeHtml3(this.editingCommentDraft)}</textarea>
                    <div style="display:flex;gap:6px">
                      <button type="button" class="jira-btn jira-btn-primary" id="jira-v-edit-comment-save" data-comment-id="${escapeHtml3(cm.id)}">Save</button>
                      <button type="button" class="jira-btn" id="jira-v-edit-comment-cancel">Cancel</button>
                    </div>
                  </div>` : `<div class="jira-markdown-body jira-desc-wiki">${renderJiraDescription(cm.body, "Empty comment.", attachmentUrlMap)}</div>`;
      return `
                <div class="jira-comment-item" data-comment-item="${escapeHtml3(cm.id)}">
                  <div class="jira-avatar">${escapeHtml3(initials(cm.author.displayName))}</div>
                  <div class="jira-comment-content">
                    <div class="jira-comment-meta" style="display:flex;align-items:center;gap:6px">
                      <span class="jira-comment-author">${escapeHtml3(cm.author.displayName)}</span>
                      <span class="jira-comment-time">\u2022 ${escapeHtml3(formatRelativeTime(cm.created))}</span>
                      ${actionsHtml}
                    </div>
                    ${bodyHtml}
                  </div>
                </div>
              `;
    }).join("") + commentsFooterHtml : `<div style="font-size:12px;color:var(--fg-dim);margin-bottom:10px">No comments yet.</div>`;
    const titleSection = this.editingTitle ? `
        <div class="jira-view-title-row">
          <input type="text" class="jira-title-edit-input" id="jira-v-title-input" value="${escapeHtml3(issue.summary)}" />
          <button type="button" class="jira-btn jira-btn-primary" id="jira-v-title-save">Save</button>
          <button type="button" class="jira-btn" id="jira-v-title-cancel">Cancel</button>
        </div>
      ` : `
        <div class="jira-view-title-row">
          <h1 class="jira-view-title">${escapeHtml3(issue.summary)}</h1>
          ${canEdit ? `<button type="button" class="jira-sb-icon-btn" id="jira-v-title-edit" title="Edit summary">${iconSvg("pencil", 14)}</button>` : ""}
        </div>
      `;
    const descriptionBody = this.editingDescription ? `
        <textarea class="jira-desc-editor" id="jira-v-desc-textarea">${escapeHtml3(issue.description || "")}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px">
          <button type="button" class="jira-btn" id="jira-v-desc-cancel">Cancel</button>
          <button type="button" class="jira-btn jira-btn-primary" id="jira-v-desc-save">Save Description</button>
        </div>
      ` : `<div class="jira-markdown-body jira-desc-wiki">${renderJiraDescription(issue.description || "", "No description provided.", attachmentUrlMap)}</div>`;
    this.container.innerHTML = `
      <div class="jira-view-wrap">
        <div class="jira-view-breadcrumb">
          <span>${escapeHtml3(issue.project.name)} (${escapeHtml3(issue.project.key)})</span>
          <span>/</span>
          <strong style="color:var(--fg)">${escapeHtml3(issue.key)}</strong>
          ${issue.issueType ? `<span class="pill-tag" style="margin-left:4px">${escapeHtml3(issue.issueType.name)}</span>` : ""}
          ${!writesAllowed ? `<span class="pill-tag readonly" style="margin-left:auto" title="allowWriteActions is disabled in Settings \u2192 Jira">JIRA READ-ONLY MODE</span>` : ""}
        </div>

        ${titleSection}

        <div class="jira-view-toolbar">
          ${showInsightsBtn ? `<button type="button" class="jira-btn jira-btn-insights" id="jira-v-gen-insights" ${this.runningWorkflow ? "disabled" : ""}>
                  ${iconSvg("sparkles", 13)} ${escapeHtml3(this.runningWorkflow === "insights" ? jt("issue.generatingInsights") : jt("issue.generateInsights"))}
                </button>` : ""}
          ${showDevelopBtn ? `<button type="button" class="jira-btn jira-btn-develop" id="jira-v-develop-task" ${canDevelop ? "" : "disabled"}>
                  ${iconSvg("code", 13)} ${escapeHtml3(this.runningWorkflow === "develop" ? jt("issue.startingDevelop") : jt("issue.developTask"))}
                </button>` : ""}
          <button type="button" class="jira-btn jira-btn-primary" id="jira-v-create" ${canCreate ? "" : "disabled"}>
            ${iconSvg("plus", 13)} ${escapeHtml3(jt("sidebar.newIssue"))}
          </button>
          <button type="button" class="jira-btn" id="jira-v-log-work" ${canLogWork ? "" : "disabled"}>
            ${iconSvg("history", 13)} ${escapeHtml3(jt("issue.worklog"))}
          </button>
          <button type="button" class="jira-btn" id="jira-v-link-branch" ${issue.git.isRepo ? "" : "disabled"}>
            ${iconSvg("gitBranch", 13)} ${escapeHtml3(jt("issue.createBranch"))}
          </button>
          <button type="button" class="jira-btn" id="jira-v-open-browser">
            ${iconSvg("externalLink", 13)} ${escapeHtml3(jt("issue.openInBrowser"))}
          </button>
          <button type="button" class="jira-btn" id="jira-v-refresh">
            ${iconSvg("refresh", 13)} Refresh
          </button>
          <button type="button" class="jira-btn" id="jira-v-sync">
            ${iconSvg("rotateCcw", 13)} Sync
          </button>
        </div>

        <div class="jira-issue-grid">
          <div class="jira-issue-main">
            <div class="jira-card">
              <div class="jira-card-header">
                <span>Description</span>
                <button type="button" class="jira-btn" id="jira-v-edit-desc" style="height:24px;font-size:11.5px" ${canEdit ? "" : "disabled"} title="${canEdit ? "Edit description" : "Requires EDIT_ISSUES permission"}">
                  ${iconSvg("pencil", 12)} ${this.editingDescription ? "Editing..." : "Edit Description"}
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
                  <textarea id="jira-v-comment-input" placeholder="${canComment ? "Add a comment... (Markdown supported)" : "Commenting disabled (no ADD_COMMENTS permission or Read-Only mode)"}" ${canComment ? "" : "disabled"}>${escapeHtml3(this.commentDraft)}</textarea>
                  <div class="jira-comment-toolbar">
                    <div class="jira-fmt-btns">
                      <button type="button" class="jira-fmt-btn" data-fmt="bold" title="Bold" ${canComment ? "" : "disabled"}><strong>B</strong></button>
                      <button type="button" class="jira-fmt-btn" data-fmt="italic" title="Italic" ${canComment ? "" : "disabled"}><em>I</em></button>
                      <button type="button" class="jira-fmt-btn" data-fmt="strike" title="Strikethrough" ${canComment ? "" : "disabled"}><s>S</s></button>
                      <button type="button" class="jira-fmt-btn" data-fmt="code" title="Code" ${canComment ? "" : "disabled"}>&lt;&gt;</button>
                      <button type="button" class="jira-fmt-btn" data-fmt="ul" title="Bullet list" ${canComment ? "" : "disabled"}>\u2022</button>
                      <button type="button" class="jira-fmt-btn" data-fmt="ol" title="Numbered list" ${canComment ? "" : "disabled"}>1.</button>
                      <button type="button" class="jira-fmt-btn" id="jira-v-attach-img" title="Upload and insert image into comment" ${canComment ? "" : "disabled"}>\u{1F4F7}</button>
                      <input type="file" id="jira-v-attach-img-input" accept="image/*" style="display:none" />
                    </div>
                    <button type="button" class="jira-btn jira-btn-primary" id="jira-v-post-comment" style="height:26px" ${canComment ? "" : "disabled"}>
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
                <select id="jira-m-status" ${canTransition ? "" : "disabled"}>${statusOptions.join("")}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Priority</span>
              <div class="jira-meta-control">
                <select id="jira-m-priority" ${canEdit ? "" : "disabled"}>${prioOptions.join("")}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Assignee</span>
              <div class="jira-meta-control">
                <select id="jira-m-assignee" ${canAssign ? "" : "disabled"}>${assigneeOptions.join("")}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Reporter</span>
              <div class="jira-meta-control">
                <div class="jira-meta-readonly">
                  <span class="jira-avatar sm">${escapeHtml3(initials(issue.reporter?.displayName))}</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml3(issue.reporter?.displayName || "Unknown")}</span>
                </div>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Story Points</span>
              <div class="jira-meta-control">
                <input type="number" id="jira-m-points" min="0" step="0.5" value="${issue.storyPoints !== null && issue.storyPoints !== void 0 ? String(issue.storyPoints) : ""}" placeholder="\u2014" ${canEdit ? "" : "disabled"} />
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Orig. Estimate</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-estimate" value="${escapeHtml3(issue.timeTracking?.originalEstimate || "")}" placeholder="ex: 1d 2h, 4h, 30m" ${canEdit ? "" : "disabled"} />
              </div>
            </div>
            ${issue.timeTracking?.remainingEstimate || issue.timeTracking?.timeSpent || canLogWork ? `<div class="jira-meta-row">
                    <span class="jira-meta-label">Time Tracking</span>
                    <div class="jira-meta-ts-val" style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;color:var(--fg-muted)">
                      <span>
                        ${issue.timeTracking?.remainingEstimate ? `Rem: <strong style="color:var(--fg)">${escapeHtml3(issue.timeTracking.remainingEstimate)}</strong>` : ""}
                        ${issue.timeTracking?.remainingEstimate && issue.timeTracking?.timeSpent ? " \xB7 " : ""}
                        ${issue.timeTracking?.timeSpent ? `Logged: <strong style="color:var(--fg)">${escapeHtml3(issue.timeTracking.timeSpent)}</strong>` : !issue.timeTracking?.remainingEstimate ? "0m logged" : ""}
                      </span>
                      ${canLogWork ? `<button type="button" class="jira-link-issue-btn" id="jira-m-log-work" style="font-size:11px">+ Log</button>` : ""}
                    </div>
                  </div>` : ""}

            <div class="jira-meta-row">
              <span class="jira-meta-label">Sprint</span>
              <div class="jira-meta-control">
                <select id="jira-m-sprint" ${canEdit ? "" : "disabled"}>${sprintOptions.join("")}</select>
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Components</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-components" value="${escapeHtml3(issue.components.join(", "))}" placeholder="e.g. Backend, API" ${canEdit ? "" : "disabled"} />
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Labels</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-labels" value="${escapeHtml3(issue.labels.join(", "))}" placeholder="e.g. bug, urgent" ${canEdit ? "" : "disabled"} />
              </div>
            </div>

            <div class="jira-meta-row">
              <span class="jira-meta-label">Fix Version</span>
              <div class="jira-meta-control">
                <input type="text" id="jira-m-versions" value="${escapeHtml3(issue.fixVersions.join(", "))}" placeholder="e.g. v2.4.0" ${canEdit ? "" : "disabled"} />
              </div>
            </div>

            <div class="jira-meta-timestamps">
              <div class="jira-meta-row">
                <span class="jira-meta-label">Created</span>
                <span class="jira-meta-ts-val">${escapeHtml3(formatDateTime(issue.created))}</span>
              </div>
              <div class="jira-meta-row">
                <span class="jira-meta-label">Updated</span>
                <span class="jira-meta-ts-val">${escapeHtml3(formatRelativeTime(issue.updated))}</span>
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
  bindEvents(issue, initialAssignee) {
    const runWorkflow = async (mode) => {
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
    this.container.querySelector("#jira-v-gen-insights")?.addEventListener("click", () => {
      void runWorkflow("insights");
    });
    this.container.querySelector("#jira-v-develop-task")?.addEventListener("click", () => {
      void runWorkflow("develop");
    });
    this.container.querySelector("#jira-v-insights-refresh")?.addEventListener("click", () => {
      void this.loadInsightFiles(issue.key);
    });
    this.container.querySelector("#jira-v-insights-config")?.addEventListener("click", () => {
      this.callbacks.onOpenSettings();
    });
    this.container.querySelector("#jira-v-insights-approve")?.addEventListener("change", async (e) => {
      const checked = e.target.checked;
      try {
        this.insightsState = await jiraClient.setInsightsApproval(issue.key, checked);
        this.render();
        this.callbacks.onNotify(
          checked ? `Insights de ${issue.key} aprovados \u2014 "Desenvolver Task" habilitado!` : `Aprova\xE7\xE3o dos insights de ${issue.key} removida.`
        );
      } catch (err) {
        this.callbacks.onNotify(err.message);
        this.render();
      }
    });
    this.container.querySelector("#jira-v-log-work")?.addEventListener("click", () => {
      this.callbacks.onLogWork(issue);
    });
    this.container.querySelector("#jira-m-log-work")?.addEventListener("click", () => {
      this.callbacks.onLogWork(issue);
    });
    this.container.querySelectorAll("[data-open-insight]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const relPath = btn.dataset.openInsight;
        this.callbacks.onOpenFile(relPath);
      });
    });
    this.container.querySelector("#jira-v-create")?.addEventListener("click", () => {
      this.callbacks.onCreateTask(issue.project.key);
    });
    this.container.querySelector("#jira-v-link-branch")?.addEventListener("click", () => {
      this.callbacks.onLinkBranch(issue);
    });
    this.container.querySelector("#jira-v-git-link-inline")?.addEventListener("click", () => {
      this.callbacks.onLinkBranch(issue);
    });
    this.container.querySelector("#jira-v-open-browser")?.addEventListener("click", () => {
      void jiraClient.openInBrowser(issue.key, issue.browseUrl).catch((err) => this.callbacks.onNotify(`Open browser failed: ${err.message}`));
    });
    this.container.querySelector("#jira-v-refresh")?.addEventListener("click", () => {
      void this.loadIssue(issue.key, true);
      this.callbacks.onNotify(`Refreshed ${issue.key}`);
    });
    this.container.querySelector("#jira-v-sync")?.addEventListener("click", () => {
      void this.loadIssue(issue.key, true);
      this.callbacks.onSyncAll();
      this.callbacks.onNotify(`Synced Jira & Git for ${issue.key}`);
    });
    this.container.querySelectorAll("[data-open-rel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.callbacks.onOpenIssueKey(btn.dataset.openRel, btn.dataset.openSummary);
      });
    });
    this.container.querySelector("#jira-v-title-edit")?.addEventListener("click", () => {
      this.editingTitle = true;
      this.render();
      this.container.querySelector("#jira-v-title-input")?.focus();
    });
    this.container.querySelector("#jira-v-title-cancel")?.addEventListener("click", () => {
      this.editingTitle = false;
      this.render();
    });
    this.container.querySelector("#jira-v-title-save")?.addEventListener("click", async () => {
      const val = this.container.querySelector("#jira-v-title-input").value.trim();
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
        this.callbacks.onNotify(`Update failed: ${err.message}`);
      }
    });
    this.container.querySelector("#jira-v-edit-desc")?.addEventListener("click", () => {
      this.editingDescription = !this.editingDescription;
      this.render();
      this.container.querySelector("#jira-v-desc-textarea")?.focus();
    });
    this.container.querySelector("#jira-v-desc-cancel")?.addEventListener("click", () => {
      this.editingDescription = false;
      this.render();
    });
    this.container.querySelector("#jira-v-desc-save")?.addEventListener("click", async () => {
      const text = this.container.querySelector("#jira-v-desc-textarea").value;
      try {
        await jiraClient.updateIssue(issue.key, { description: text });
        this.editingDescription = false;
        this.callbacks.onNotify(`Updated description for ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Update failed: ${err.message}`);
      }
    });
    this.container.querySelector("#jira-v-load-more-comments")?.addEventListener("click", () => {
      this.visibleComments = Math.min(this.visibleComments + 5, 20);
      this.render();
    });
    const commentInput = this.container.querySelector("#jira-v-comment-input");
    commentInput?.addEventListener("input", () => {
      this.commentDraft = commentInput.value;
    });
    this.container.querySelectorAll("[data-fmt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!commentInput) return;
        const fmt = btn.dataset.fmt;
        const start = commentInput.selectionStart;
        const end = commentInput.selectionEnd;
        const sel = commentInput.value.slice(start, end) || "text";
        let replacement = sel;
        if (fmt === "bold") replacement = `**${sel}**`;
        else if (fmt === "italic") replacement = `*${sel}*`;
        else if (fmt === "strike") replacement = `~~${sel}~~`;
        else if (fmt === "code") replacement = sel.includes("\n") ? `\`\`\`
${sel}
\`\`\`` : `\`${sel}\``;
        else if (fmt === "ul") replacement = `- ${sel}`;
        else if (fmt === "ol") replacement = `1. ${sel}`;
        commentInput.value = commentInput.value.slice(0, start) + replacement + commentInput.value.slice(end);
        this.commentDraft = commentInput.value;
        commentInput.focus();
        commentInput.setSelectionRange(start, start + replacement.length);
      });
    });
    const attachments = issue.attachments || [];
    const tokenParam = encodeURIComponent(
      sessionStorage.getItem("eddy_token") || new URLSearchParams(window.location.search).get("token") || ""
    );
    this.container.querySelectorAll(".jira-att-card").forEach((card) => {
      card.addEventListener("click", () => {
        const idx = Number(card.dataset.attIdx);
        const att = attachments[idx];
        if (!att) return;
        const proxyUrl = `/api/plugins/run/jira/attachment?url=${encodeURIComponent(att.content)}${tokenParam ? `&token=${tokenParam}` : ""}`;
        openJiraAttachmentModal({
          filename: att.filename,
          mimeType: att.mimeType,
          size: att.size,
          rawJiraUrl: att.content,
          proxyUrl,
          onNotify: this.callbacks.onNotify
        });
      });
    });
    this.container.querySelectorAll(".jira-wiki-img").forEach((imgEl) => {
      imgEl.style.cursor = "zoom-in";
      imgEl.addEventListener("click", (e) => {
        e.preventDefault();
        const src = imgEl.getAttribute("src") || "";
        const alt = imgEl.getAttribute("alt") || "image.png";
        const matched = attachments.find((a) => a.filename.toLowerCase() === alt.toLowerCase());
        openJiraAttachmentModal({
          filename: matched?.filename || alt,
          mimeType: matched?.mimeType || "image/png",
          size: matched?.size,
          rawJiraUrl: matched?.content || src,
          proxyUrl: src,
          onNotify: this.callbacks.onNotify
        });
      });
    });
    this.container.querySelectorAll("a.jira-wiki-attachment").forEach((linkEl) => {
      linkEl.addEventListener("click", (e) => {
        e.preventDefault();
        const href = linkEl.getAttribute("href") || "";
        const name = (linkEl.textContent || "").replace(/^📎\s*/, "").trim() || "attachment";
        const matched = attachments.find((a) => a.filename.toLowerCase() === name.toLowerCase());
        openJiraAttachmentModal({
          filename: matched?.filename || name,
          mimeType: matched?.mimeType,
          size: matched?.size,
          rawJiraUrl: matched?.content || href,
          proxyUrl: href,
          onNotify: this.callbacks.onNotify
        });
      });
    });
    const attachImgBtn = this.container.querySelector("#jira-v-attach-img");
    const attachImgInput = this.container.querySelector("#jira-v-attach-img-input");
    attachImgBtn?.addEventListener("click", () => attachImgInput?.click());
    attachImgInput?.addEventListener("change", async () => {
      const file = attachImgInput.files?.[0];
      if (!file) return;
      attachImgBtn && (attachImgBtn.disabled = true);
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const base64 = btoa(bin);
        const token = sessionStorage.getItem("eddy_token") || new URLSearchParams(window.location.search).get("token") || "";
        const resp = await fetch(`/api/plugins/run/jira/issue/${encodeURIComponent(issue.key)}/attachments`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...token ? { "X-Eddy-Token": token } : {}
          },
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type || "image/png",
            base64
          })
        });
        const data = await resp.json();
        if (!resp.ok || !data.attachment) {
          throw new Error(data.error || `Upload failed (${resp.status})`);
        }
        const snippet = `
!${data.attachment.filename}|thumbnail!
`;
        if (commentInput) {
          commentInput.value += snippet;
          this.commentDraft = commentInput.value;
        }
        this.callbacks.onNotify(`Uploaded "${data.attachment.filename}" and inserted into comment.`);
      } catch (err) {
        this.callbacks.onNotify(`Image upload failed: ${err.message}`);
      } finally {
        if (attachImgBtn) attachImgBtn.disabled = false;
        attachImgInput.value = "";
      }
    });
    this.container.querySelector("#jira-v-post-comment")?.addEventListener("click", async () => {
      const btn = this.container.querySelector("#jira-v-post-comment");
      const body = commentInput?.value.trim() || "";
      if (!body) {
        this.callbacks.onNotify("Write a comment before posting.");
        return;
      }
      btn.disabled = true;
      btn.textContent = "Posting...";
      try {
        await jiraClient.addComment(issue.key, body);
        this.commentDraft = "";
        this.callbacks.onNotify(`Posted comment on ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Comment failed: ${err.message}`);
        btn.disabled = false;
        btn.textContent = "Post Comment";
      }
    });
    this.container.querySelectorAll("[data-edit-comment]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cid = btn.dataset.editComment || "";
        const target = issue.comments.find((c) => c.id === cid);
        if (!target) return;
        this.editingCommentId = cid;
        this.editingCommentDraft = target.body;
        this.render();
      });
    });
    const editCommentInput = this.container.querySelector("#jira-v-edit-comment-input");
    editCommentInput?.addEventListener("input", () => {
      this.editingCommentDraft = editCommentInput.value;
    });
    this.container.querySelector("#jira-v-edit-comment-cancel")?.addEventListener("click", () => {
      this.editingCommentId = null;
      this.editingCommentDraft = "";
      this.render();
    });
    this.container.querySelector("#jira-v-edit-comment-save")?.addEventListener("click", async () => {
      const btn = this.container.querySelector("#jira-v-edit-comment-save");
      const cid = btn?.dataset.commentId || this.editingCommentId || "";
      const updatedBody = (editCommentInput?.value || this.editingCommentDraft).trim();
      if (!cid || !updatedBody) {
        this.callbacks.onNotify("Comment text cannot be empty.");
        return;
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Saving...";
      }
      try {
        await jiraClient.updateComment(issue.key, cid, updatedBody);
        this.editingCommentId = null;
        this.editingCommentDraft = "";
        this.callbacks.onNotify(`Updated comment on ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Update comment failed: ${err.message}`);
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Save";
        }
      }
    });
    this.container.querySelectorAll("[data-delete-comment]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cid = btn.dataset.deleteComment || "";
        if (!cid) return;
        if (!window.confirm("Delete this comment from Jira?")) return;
        btn.disabled = true;
        try {
          await jiraClient.deleteComment(issue.key, cid);
          this.callbacks.onNotify(`Deleted comment on ${issue.key}`);
        } catch (err) {
          this.callbacks.onNotify(`Delete comment failed: ${err.message}`);
          btn.disabled = false;
        }
      });
    });
    const statusSel = this.container.querySelector("#jira-m-status");
    const prioSel = this.container.querySelector("#jira-m-priority");
    const assigneeSel = this.container.querySelector("#jira-m-assignee");
    const pointsIn = this.container.querySelector("#jira-m-points");
    const estimateIn = this.container.querySelector("#jira-m-estimate");
    const sprintSel = this.container.querySelector("#jira-m-sprint");
    const compsIn = this.container.querySelector("#jira-m-components");
    const labelsIn = this.container.querySelector("#jira-m-labels");
    const versionsIn = this.container.querySelector("#jira-m-versions");
    const saveBtn = this.container.querySelector("#jira-m-save");
    const initialPoints = issue.storyPoints !== null && issue.storyPoints !== void 0 ? String(issue.storyPoints) : "";
    const initialEstimate = issue.timeTracking?.originalEstimate || "";
    const initialSprint = issue.sprint ? String(issue.sprint.id) : "";
    const initialComps = issue.components.join(", ");
    const initialLabels = issue.labels.join(", ");
    const initialVersions = issue.fixVersions.join(", ");
    const checkDirty = () => {
      const dirty = statusSel.value !== "" || prioSel.value !== (issue.priority?.name || "") || assigneeSel.value !== initialAssignee || pointsIn.value.trim() !== initialPoints || estimateIn.value.trim() !== initialEstimate || sprintSel.value !== initialSprint || compsIn.value.trim() !== initialComps || labelsIn.value.trim() !== initialLabels || versionsIn.value.trim() !== initialVersions;
      saveBtn.disabled = !dirty;
      saveBtn.classList.toggle("jira-btn-primary", dirty);
    };
    [statusSel, prioSel, assigneeSel, pointsIn, estimateIn, sprintSel, compsIn, labelsIn, versionsIn].forEach((el) => {
      el?.addEventListener("change", checkDirty);
      el?.addEventListener("input", checkDirty);
    });
    saveBtn?.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        const patch = {};
        if (statusSel.value) patch.transitionId = statusSel.value;
        if (prioSel.value !== (issue.priority?.name || "")) patch.priority = prioSel.value;
        if (assigneeSel.value !== initialAssignee) {
          patch.assignee = assigneeSel.value === "__unassigned__" ? null : assigneeSel.value;
        }
        if (pointsIn.value.trim() !== initialPoints) {
          patch.storyPoints = pointsIn.value.trim() === "" ? null : Number(pointsIn.value.trim());
        }
        if (estimateIn.value.trim() !== initialEstimate) {
          patch.originalEstimate = estimateIn.value.trim();
        }
        if (sprintSel.value !== initialSprint) {
          patch.sprintId = sprintSel.value === "" ? null : Number(sprintSel.value);
        }
        if (compsIn.value.trim() !== initialComps) {
          patch.components = compsIn.value.split(",").map((s) => s.trim()).filter(Boolean);
        }
        if (labelsIn.value.trim() !== initialLabels) {
          patch.labels = labelsIn.value.split(",").map((s) => s.trim()).filter(Boolean);
        }
        if (versionsIn.value.trim() !== initialVersions) {
          patch.fixVersions = versionsIn.value.split(",").map((s) => s.trim()).filter(Boolean);
        }
        await jiraClient.updateIssue(issue.key, patch);
        this.callbacks.onNotify(`Saved changes to ${issue.key}`);
      } catch (err) {
        this.callbacks.onNotify(`Save failed: ${err.message}`);
        saveBtn.disabled = false;
        saveBtn.textContent = "Save Changes";
      }
    });
    const extSlot = this.container.querySelector("#jira-v-ext-slot");
    if (extSlot) {
      renderExtensionSlot("jira:issue-detail", extSlot, {
        issue,
        key: issue.key,
        openIssue: (k, summary) => this.callbacks.onOpenIssueKey(k, summary)
      });
    }
  }
};

// plugins/eddy-plugin-jira/src/client/JiraKanbanView.ts
function esc2(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function resolveJiraStatusPalette(status) {
  const color = (status.colorName || "").toLowerCase().trim();
  const cat = status.categoryKey;
  if (color === "green" || color === "success" || cat === "done") {
    return {
      accent: "#22c55e",
      softBg: "rgba(34, 197, 94, 0.10)",
      border: "rgba(34, 197, 94, 0.35)",
      badgeText: "#4ade80"
    };
  }
  if (color === "yellow" || color === "inprogress" || color === "amber") {
    return {
      accent: "#f59e0b",
      softBg: "rgba(245, 158, 11, 0.11)",
      border: "rgba(245, 158, 11, 0.38)",
      badgeText: "#fbbf24"
    };
  }
  if (color === "blue" || color === "in-progress" || cat === "indeterminate") {
    return {
      accent: "#3b82f6",
      softBg: "rgba(59, 130, 246, 0.11)",
      border: "rgba(59, 130, 246, 0.38)",
      badgeText: "#60a5fa"
    };
  }
  if (color === "warm-red" || color === "red" || color === "crimson") {
    return {
      accent: "#ef4444",
      softBg: "rgba(239, 68, 68, 0.11)",
      border: "rgba(239, 68, 68, 0.38)",
      badgeText: "#f87171"
    };
  }
  if (color === "purple" || color === "violet" || color === "magenta") {
    return {
      accent: "#a855f7",
      softBg: "rgba(168, 85, 247, 0.11)",
      border: "rgba(168, 85, 247, 0.38)",
      badgeText: "#c084fc"
    };
  }
  if (color === "brown" || color === "orange") {
    return {
      accent: "#f97316",
      softBg: "rgba(249, 115, 22, 0.11)",
      border: "rgba(249, 115, 22, 0.38)",
      badgeText: "#fb923c"
    };
  }
  return {
    accent: "#64748b",
    softBg: "rgba(100, 116, 139, 0.12)",
    border: "rgba(100, 116, 139, 0.35)",
    badgeText: "#94a3b8"
  };
}
function getInitials(name) {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
function formatSecondsCompact(sec) {
  if (!sec || sec <= 0) return "";
  const hours = Math.floor(sec / 3600);
  const mins = Math.round(sec % 3600 / 60);
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
}
var JiraKanbanView = class {
  container;
  cb;
  statuses = [];
  boards = [];
  selectedBoardId = null;
  boardConfig = null;
  boardSprints = [];
  boardIssues = null;
  boardLoading = false;
  showEmptyColumns = false;
  searchFilter = "";
  draggingKey = null;
  movingKeys = /* @__PURE__ */ new Set();
  optimisticStatusByKey = /* @__PURE__ */ new Map();
  unsub = null;
  constructor(container, cb) {
    this.container = container;
    this.cb = cb;
    try {
      const saved = localStorage.getItem("eddy_jira_kanban_board_id");
      if (saved && Number.isFinite(Number(saved)) && Number(saved) > 0) {
        this.selectedBoardId = Number(saved);
      }
    } catch {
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
  dispose() {
    this.unsub?.();
    this.unsub = null;
  }
  async loadStatusesAndRender() {
    const st = jiraClient.getState();
    const projectKey = st.filters.projectKey || st.status?.defaultProject || void 0;
    const [statuses, boards] = await Promise.all([
      jiraClient.fetchStatuses(projectKey).catch(() => []),
      jiraClient.fetchBoards(projectKey).catch(() => [])
    ]);
    this.statuses = statuses;
    this.boards = boards;
    if (this.selectedBoardId) {
      await this.loadBoardData();
    } else {
      this.render();
    }
  }
  async loadBoardData() {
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
          query: st.filters.query
        })
      ]);
      this.boardConfig = cfg;
      this.boardSprints = sprints;
      this.boardIssues = searchRes.issues || [];
    } catch (err) {
      this.cb.onNotify(`Erro ao carregar quadro #${this.selectedBoardId}: ${err.message}`);
      this.boardIssues = [];
    } finally {
      this.boardLoading = false;
      this.render();
    }
  }
  getEffectiveIssues(st) {
    const source = this.selectedBoardId && this.boardIssues !== null ? this.boardIssues : st.issues;
    const q = this.searchFilter.trim().toLowerCase();
    return source.map((issue) => {
      const opt = this.optimisticStatusByKey.get(issue.key);
      return opt ? { ...issue, status: opt } : issue;
    }).filter((issue) => {
      if (!q) return true;
      return issue.key.toLowerCase().includes(q) || issue.summary.toLowerCase().includes(q) || (issue.assignee?.displayName || "").toLowerCase().includes(q);
    });
  }
  buildColumns(issues) {
    if (this.selectedBoardId && this.boardConfig && this.boardConfig.columns.length > 0) {
      const statusById = new Map(this.statuses.map((s) => [s.id, s]));
      const cols = this.boardConfig.columns.map((col) => {
        const matchedStatus = col.statusIds.map((id) => statusById.get(id)).find(Boolean);
        const status = matchedStatus ? { ...matchedStatus, name: col.name } : { id: col.statusIds[0] || col.name, name: col.name, categoryKey: "indeterminate", categoryName: col.name };
        return { status, statusIds: new Set(col.statusIds), items: [] };
      });
      for (const issue of issues) {
        const target = cols.find((c) => c.statusIds.has(issue.status.id)) || cols.find((c) => c.status.name.toLowerCase() === issue.status.name.toLowerCase());
        if (target) target.items.push(issue);
      }
      const mapped = cols.map(({ status, items }) => ({ status, items }));
      if (this.showEmptyColumns) return mapped;
      const nonEmpty2 = mapped.filter((c) => c.items.length > 0);
      return nonEmpty2.length > 0 ? nonEmpty2 : mapped;
    }
    const map = /* @__PURE__ */ new Map();
    for (const s of this.statuses) {
      const k = s.name.toLowerCase();
      if (!map.has(k)) {
        map.set(k, { status: s, items: [] });
      }
    }
    for (const issue of issues) {
      const k = (issue.status?.name || "Unknown").toLowerCase();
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
  async handleDrop(issueKey, targetStatus) {
    const st = jiraClient.getState();
    const issue = st.issues.find((i) => i.key === issueKey);
    if (!issue) return;
    if (issue.status.name.toLowerCase() === targetStatus.name.toLowerCase()) return;
    this.optimisticStatusByKey.set(issueKey, targetStatus);
    this.movingKeys.add(issueKey);
    this.render();
    try {
      await jiraClient.transitionIssue(issueKey, targetStatus.name);
      this.optimisticStatusByKey.delete(issueKey);
      this.cb.onNotify(`${issueKey} movido para "${targetStatus.name}".`);
      void jiraClient.refreshIssues();
    } catch (err) {
      this.optimisticStatusByKey.delete(issueKey);
      this.cb.onNotify(`N\xE3o foi poss\xEDvel mover ${issueKey} para "${targetStatus.name}": ${err.message}`);
    } finally {
      this.movingKeys.delete(issueKey);
      this.render();
    }
  }
  renderCard(issue, palette) {
    const isMoving = this.movingKeys.has(issue.key);
    const estimate = issue.timeTracking?.originalEstimate || "\u2014";
    const ownerName = issue.assignee?.displayName || "Sem respons\xE1vel";
    const ownerAvatar = issue.assignee?.avatarUrl ? `<img class="jk-avatar-img" src="${esc2(issue.assignee.avatarUrl)}" alt="${esc2(ownerName)}" />` : `<span class="jk-avatar-initials">${esc2(getInitials(issue.assignee?.displayName))}</span>`;
    return `
      <article
        class="jk-card ${isMoving ? "jk-card-syncing" : ""}"
        draggable="true"
        data-issue-key="${esc2(issue.key)}"
        data-issue-summary="${esc2(issue.summary)}"
        style="--jk-card-accent:${palette.accent}"
        title="Clique para abrir ${esc2(issue.key)} em uma nova aba ou arraste para mudar o status"
      >
        <div class="jk-card-top">
          <span class="jk-card-key" style="background:${palette.softBg};color:${palette.badgeText};border-color:${palette.border}">
            ${esc2(issue.key)}
          </span>
          <span class="jk-card-estimate" title="Original Estimate">
            ${iconSvg("clock", 11)}
            <span>${esc2(estimate)}</span>
          </span>
        </div>
        <div class="jk-card-title">${esc2(issue.summary)}</div>
        <div class="jk-card-footer">
          <div class="jk-owner" title="Owner: ${esc2(ownerName)}">
            ${ownerAvatar}
            <span class="jk-owner-name">${esc2(ownerName)}</span>
          </div>
          ${isMoving ? '<span class="jk-sync-pill">Atualizando...</span>' : ""}
        </div>
      </article>
    `;
  }
  render() {
    const st = jiraClient.getState();
    const issues = this.getEffectiveIssues(st);
    const columns = this.buildColumns(issues);
    const activeProject = st.filters.projectKey || "";
    const activeStatusFilter = st.filters.statusName || "";
    const sprintSelectValue = st.filters.sprintId ? `id:${st.filters.sprintId}` : st.filters.activeSprint ? "active" : "all";
    this.container.innerHTML = `
      <div class="jk-root">
        <header class="jk-toolbar">
          <div class="jk-toolbar-left">
            <span class="jk-brand">${iconSvg("jira", 16)} <strong>Jira Kanban</strong></span>
            <span class="jk-total-pill">${issues.length} ${issues.length === 1 ? "card" : "cards"}</span>
            <div class="jk-scope-group" role="group" aria-label="Escopo de visualiza\xE7\xE3o">
              <button type="button" class="jk-scope-btn ${st.filters.assignedToMe ? "active" : ""}" id="jk-scope-mine" title="Exibir apenas os meus Jiras (padr\xE3o)">Meus Jiras</button>
              <button type="button" class="jk-scope-btn ${!st.filters.assignedToMe ? "active" : ""}" id="jk-scope-team" title="Exibir todos os Jiras da minha equipe/projeto">Minha Equipe</button>
            </div>
            <select id="jk-board-select" class="jk-select" title="Selecionar Quadro / Time oficial do Jira">
              <option value="">Sem quadro (Por Projeto)</option>
              ${this.boards.map(
      (b) => `<option value="${b.id}" ${b.id === this.selectedBoardId ? "selected" : ""}>${esc2(b.name)} (${esc2(b.type)})</option>`
    ).join("")}
            </select>
            <select id="jk-project-select" class="jk-select" title="Filtrar por projeto">
              <option value="">Todos os projetos</option>
              ${st.projects.map(
      (p) => `<option value="${esc2(p.key)}" ${p.key === activeProject ? "selected" : ""}>${esc2(p.key)} \u2014 ${esc2(p.name)}</option>`
    ).join("")}
            </select>
            <select id="jk-status-select" class="jk-select" title="Filtrar por status">
              <option value="">Todos os status</option>
              ${this.statuses.map(
      (s) => `<option value="${esc2(s.name)}" ${s.name.toLowerCase() === activeStatusFilter.toLowerCase() ? "selected" : ""}>${esc2(s.name)}</option>`
    ).join("")}
            </select>
            <select id="jk-sprint-select" class="jk-select" title="Filtrar por sprint">
              <option value="all" ${sprintSelectValue === "all" ? "selected" : ""}>Todas as sprints</option>
              <option value="active" ${sprintSelectValue === "active" ? "selected" : ""}>Sprint Ativa</option>
              ${(this.selectedBoardId && this.boardSprints.length > 0 ? this.boardSprints : st.activeSprints).map(
      (sp) => `<option value="id:${sp.id}" ${sprintSelectValue === `id:${sp.id}` ? "selected" : ""}>${esc2(sp.name)} (${esc2(sp.state)})</option>`
    ).join("")}
            </select>
            <input
              type="text"
              id="jk-search-input"
              class="jk-search"
              placeholder="Filtrar por ID, t\xEDtulo ou owner..."
              value="${esc2(this.searchFilter)}"
            />
          </div>
          <div class="jk-toolbar-right">
            <label class="jk-toggle">
              <input type="checkbox" id="jk-empty-toggle" ${this.showEmptyColumns ? "checked" : ""} />
              <span>Colunas vazias</span>
            </label>
            <button type="button" class="btn-secondary jk-btn" id="jk-refresh-btn" title="Sincronizar com Jira">
              ${iconSvg("refresh", 13)} <span>Atualizar</span>
            </button>
            <button type="button" class="btn-primary jk-btn" id="jk-create-btn">
              ${iconSvg("plus", 13)} <span>Nova Task</span>
            </button>
          </div>
        </header>

        ${st.error ? `<div class="jk-error-bar">${esc2(st.error)}</div>` : ""}

        <div class="jk-board" id="jk-board">
          ${columns.length === 0 ? `<div class="jk-empty-board">
                  <strong>Nenhuma task encontrada para os filtros atuais.</strong>
                  <p>Ajuste o projeto, desmarque "Minhas" ou clique em Atualizar.</p>
                </div>` : columns.map(({ status, items }) => {
      const palette = resolveJiraStatusPalette(status);
      const totalSec = items.reduce((acc, it) => acc + (it.timeTracking?.originalEstimateSeconds || 0), 0);
      const estTotal = formatSecondsCompact(totalSec);
      return `
                      <section
                        class="jk-column"
                        data-status-id="${esc2(status.id)}"
                        data-status-name="${esc2(status.name)}"
                        style="--jk-col-accent:${palette.accent};--jk-col-soft:${palette.softBg};--jk-col-border:${palette.border}"
                      >
                        <div class="jk-col-header">
                          <div class="jk-col-title-wrap">
                            <span class="jk-col-dot" style="background:${palette.accent}"></span>
                            <h3 class="jk-col-title" title="${esc2(status.name)}">${esc2(status.name)}</h3>
                            <span class="jk-col-count">${items.length}</span>
                          </div>
                          ${estTotal ? `<span class="jk-col-est" title="Soma de Original Estimate">${esc2(estTotal)}</span>` : ""}
                        </div>
                        <div class="jk-col-body" data-drop-status="${esc2(status.name)}">
                          ${items.length === 0 ? '<div class="jk-col-empty">Solte um cart\xE3o aqui</div>' : items.map((item) => this.renderCard(item, palette)).join("")}
                        </div>
                      </section>
                    `;
    }).join("")}
        </div>
      </div>
    `;
    this.bindEvents(columns);
  }
  bindEvents(columns) {
    this.container.querySelector("#jk-board-select")?.addEventListener("change", (e) => {
      const raw = e.target.value;
      this.selectedBoardId = raw ? Number(raw) : null;
      try {
        if (this.selectedBoardId) localStorage.setItem("eddy_jira_kanban_board_id", String(this.selectedBoardId));
        else localStorage.removeItem("eddy_jira_kanban_board_id");
      } catch {
      }
      void this.loadBoardData();
    });
    this.container.querySelector("#jk-project-select")?.addEventListener("change", (e) => {
      const val = e.target.value;
      jiraClient.setFilters({ projectKey: val }, true);
      void this.loadStatusesAndRender();
    });
    const searchInput = this.container.querySelector("#jk-search-input");
    searchInput?.addEventListener("input", () => {
      this.searchFilter = searchInput.value;
      const pos = searchInput.selectionStart ?? this.searchFilter.length;
      this.render();
      const restored = this.container.querySelector("#jk-search-input");
      if (restored) {
        restored.focus();
        restored.setSelectionRange(pos, pos);
      }
    });
    this.container.querySelector("#jk-scope-mine")?.addEventListener("click", () => {
      jiraClient.setFilters({ assignedToMe: true, teamScope: false, customJql: "" }, true);
    });
    this.container.querySelector("#jk-scope-team")?.addEventListener("click", () => {
      const cur = jiraClient.getState();
      const firstIssue = cur.issues[0];
      const inferredProject = cur.filters.projectKey || cur.status?.defaultProject || firstIssue?.project?.key || firstIssue?.projectKey || "";
      jiraClient.setFilters(
        { assignedToMe: false, teamScope: true, projectKey: inferredProject, customJql: "" },
        true
      );
    });
    this.container.querySelector("#jk-status-select")?.addEventListener("change", (e) => {
      const val = e.target.value;
      jiraClient.setFilters({ statusName: val || void 0 }, true);
    });
    this.container.querySelector("#jk-sprint-select")?.addEventListener("change", (e) => {
      const val = e.target.value;
      if (val === "active") {
        jiraClient.setFilters({ activeSprint: true, sprintId: void 0 }, true);
      } else if (val.startsWith("id:")) {
        const id = Number(val.slice(3));
        jiraClient.setFilters({ activeSprint: false, sprintId: Number.isFinite(id) ? id : void 0 }, true);
      } else {
        jiraClient.setFilters({ activeSprint: false, sprintId: void 0 }, true);
      }
    });
    this.container.querySelector("#jk-empty-toggle")?.addEventListener("change", (e) => {
      this.showEmptyColumns = e.target.checked;
      this.render();
    });
    this.container.querySelector("#jk-refresh-btn")?.addEventListener("click", async () => {
      await jiraClient.refreshIssues();
      await this.loadStatusesAndRender();
    });
    this.container.querySelector("#jk-create-btn")?.addEventListener("click", () => {
      const proj = jiraClient.getState().filters.projectKey || void 0;
      this.cb.onCreateTask(proj);
    });
    let didDrag = false;
    this.container.querySelectorAll(".jk-card").forEach((card) => {
      const key = card.dataset.issueKey;
      const summary = card.dataset.issueSummary || "";
      card.addEventListener("dragstart", (e) => {
        didDrag = true;
        this.draggingKey = key;
        card.classList.add("jk-dragging");
        e.dataTransfer?.setData("text/plain", key);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        this.draggingKey = null;
        card.classList.remove("jk-dragging");
        this.container.querySelectorAll(".jk-column.jk-drop-over").forEach((el) => el.classList.remove("jk-drop-over"));
        window.setTimeout(() => {
          didDrag = false;
        }, 50);
      });
      card.addEventListener("click", () => {
        if (didDrag) return;
        this.cb.onOpenIssue(key, summary);
      });
    });
    const statusByName = new Map(columns.map((c) => [c.status.name.toLowerCase(), c.status]));
    this.container.querySelectorAll(".jk-column").forEach((colEl) => {
      const targetName = (colEl.dataset.statusName || "").toLowerCase();
      colEl.addEventListener("dragover", (e) => {
        if (!this.draggingKey) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        colEl.classList.add("jk-drop-over");
      });
      colEl.addEventListener("dragleave", (e) => {
        if (!colEl.contains(e.relatedTarget)) {
          colEl.classList.remove("jk-drop-over");
        }
      });
      colEl.addEventListener("drop", (e) => {
        e.preventDefault();
        colEl.classList.remove("jk-drop-over");
        const key = e.dataTransfer?.getData("text/plain") || this.draggingKey;
        const targetStatus = statusByName.get(targetName);
        if (key && targetStatus) {
          void this.handleDrop(key, targetStatus);
        }
      });
    });
  }
};

// plugins/eddy-plugin-jira/src/client/JiraSettingsTab.ts
function escapeAttr2(s) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escapeHtml4(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function renderJiraSettingsTab(container, draft, opts) {
  const { onMutate, onNotify, getAiProfiles, onOpenAiSettings, onOpenFile } = opts;
  if (!draft.jira) {
    draft.jira = {
      enabled: true,
      baseUrl: "",
      instanceType: "auto",
      authType: "pat",
      email: "",
      tokenEnv: "JIRA_TOKEN",
      defaultProject: "",
      defaultJql: "assignee = currentUser() ORDER BY updated DESC",
      maxResults: 50,
      branchPrefix: "feature/",
      allowWriteActions: true
    };
  }
  if (!draft.jira.workflow) {
    draft.jira.workflow = {
      runnerMode: "ai-chat",
      aiProfileId: "",
      cliCommand: "",
      showInsightsButton: true,
      showDevelopButton: true,
      autoDiscoverMdFiles: true,
      projectMdFiles: [],
      baseBranch: "develop",
      branchPattern: "feature/{ID-TASK}-{slug-curto}",
      commitPattern: "Conventional Commits -> feat({ID-TASK}): descri\xE7\xE3o imperativa em min\xFAsculo",
      testCommand: "",
      prTemplate: "Resumo t\xE9cnico, motiva\xE7\xE3o, como testar e checklist de impacto",
      defaultReviewers: "",
      customInsightsPrompt: "",
      customDevelopPrompt: ""
    };
  }
  const j = draft.jira;
  setJiraLanguage(j.language);
  const wf = j.workflow;
  const status = jiraClient.getState().status;
  const aiProfiles = getAiProfiles();
  const profileOpts = [
    `<option value="" ${!wf.aiProfileId ? "selected" : ""}>${escapeHtml4(jt("settings.useActiveAiProfile"))}</option>`,
    ...aiProfiles.map((p) => {
      const tag = p.provider === "cli-agent" ? `[CLI: ${p.cliCommand || p.cliPreset || "cli"}]` : `[${p.provider}]`;
      return `<option value="${escapeAttr2(p.id)}" ${wf.aiProfileId === p.id ? "selected" : ""}>${escapeHtml4(tag)} ${escapeHtml4(p.name)}</option>`;
    })
  ].join("");
  const vaultBadgeHtml = status?.vault ? `<span class="jira-vault-badge">${iconSvg("shield", 13)} ${escapeHtml4(jt("settings.vaultTitle"))}: ${escapeHtml4(status.vault.algorithm.toUpperCase())} (${escapeHtml4(status.vault.keyProtection)})</span>` : `<span class="jira-vault-badge">${iconSvg("shield", 13)} ${escapeHtml4(jt("settings.vaultTitle"))}: AES-256-GCM (OS-Protected Master Key)</span>`;
  const tokenStatusText = status?.hasToken ? jt("settings.tokenStored", {
    source: status.tokenSource === "vault" ? jt("settings.tokenSourceVault") : jt("settings.tokenSourceEnv")
  }) : jt("settings.tokenMissing");
  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <label class="checkbox-row">
          <input type="checkbox" id="jira-cfg-enabled" ${j.enabled !== false ? "checked" : ""} />
          <strong>${escapeHtml4(jt("settings.enableIntegration"))}</strong> ${jt("settings.enableIntegrationHint")}
        </label>
        ${vaultBadgeHtml}
      </div>

      <div class="form-grid">
        <div class="form-field full">
          <label>${escapeHtml4(jt("settings.language"))}</label>
          <select id="jira-cfg-language">
            <option value="pt-BR" ${(j.language || "pt-BR") === "pt-BR" ? "selected" : ""}>Portugu\xEAs (Brasil)</option>
            <option value="en" ${j.language === "en" ? "selected" : ""}>English</option>
          </select>
          <span class="settings-hint">${escapeHtml4(jt("settings.languageHint"))}</span>
        </div>

        <div class="form-field full">
          <label>${escapeHtml4(jt("settings.baseUrl"))}</label>
          <input type="text" id="jira-cfg-url" value="${escapeAttr2(j.baseUrl || "")}" placeholder="https://jira.company.com or https://company.atlassian.net" />
        </div>

        <div class="form-field">
          <label>${escapeHtml4(jt("settings.instanceType"))}</label>
          <select id="jira-cfg-instance">
            <option value="auto" ${(j.instanceType || "auto") === "auto" ? "selected" : ""}>${escapeHtml4(jt("settings.instanceAuto"))}</option>
            <option value="server" ${j.instanceType === "server" ? "selected" : ""}>${escapeHtml4(jt("settings.instanceServer"))}</option>
            <option value="cloud" ${j.instanceType === "cloud" ? "selected" : ""}>${escapeHtml4(jt("settings.instanceCloud"))}</option>
          </select>
        </div>

        <div class="form-field">
          <label>Authentication Mode</label>
          <select id="jira-cfg-auth">
            <option value="pat" ${(j.authType || "pat") === "pat" ? "selected" : ""}>Personal Access Token \u2014 PAT (Bearer)</option>
            <option value="basic" ${j.authType === "basic" ? "selected" : ""}>Basic Auth (Email/Username + API Token)</option>
          </select>
        </div>

        <div class="form-field">
          <label>Email / Username (required only for Basic Auth)</label>
          <input type="text" id="jira-cfg-email" value="${escapeAttr2(j.email || "")}" placeholder="user@company.com" />
        </div>

        <div class="form-field">
          <label>Fallback Environment Variable</label>
          <input type="text" id="jira-cfg-token-env" value="${escapeAttr2(j.tokenEnv || "JIRA_TOKEN")}" placeholder="JIRA_TOKEN" />
        </div>

        <div class="form-field full" style="background:var(--bg-editor);border:1px solid var(--border);border-radius:6px;padding:10px 12px">
          <label style="display:flex;justify-content:space-between;align-items:center">
            <span>Personal Access Token (PAT) / API Token</span>
            <span style="font-size:11px;color:${status?.hasToken ? "#4ade80" : "var(--fg-dim)"}" id="jira-token-status">${escapeHtml4(tokenStatusText)}</span>
          </label>
          <div style="display:flex;gap:8px;margin-top:6px">
            <input type="password" id="jira-cfg-token" placeholder="${status?.hasToken ? "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (enter new token to replace)" : "Paste Jira PAT or API token..."}" style="flex:1" autocomplete="off" />
            <button type="button" class="btn btn-primary" id="jira-btn-save-token">Save Encrypted</button>
            <button type="button" class="btn" id="jira-btn-clear-token">Clear</button>
          </div>
          <div style="font-size:11px;color:var(--fg-muted);margin-top:5px">
            Never stored in <code>config.json</code>. Encrypted with AES-256-GCM before writing to <code>~/.eddy/secrets.json</code> (with Windows DPAPI / OS-protected key wrapping).
          </div>
        </div>

        <div class="form-field">
          <label>Default Project Key (optional)</label>
          <input type="text" id="jira-cfg-project" value="${escapeAttr2(j.defaultProject || "")}" placeholder="e.g. PROJ, APP" />
        </div>

        <div class="form-field">
          <label>Git Branch Prefix</label>
          <input type="text" id="jira-cfg-branch-prefix" value="${escapeAttr2(j.branchPrefix || "feature/")}" placeholder="feature/" />
        </div>

        <div class="form-field full">
          <label>Default JQL Filter</label>
          <input type="text" id="jira-cfg-jql" value="${escapeAttr2(j.defaultJql || "assignee = currentUser() ORDER BY updated DESC")}" />
        </div>

        <div class="form-field">
          <label>Max Issues Per Query</label>
          <input type="number" id="jira-cfg-max" min="10" max="100" value="${j.maxResults || 50}" />
        </div>

        <label class="checkbox-row" style="align-self:end;padding-bottom:6px">
          <input type="checkbox" id="jira-cfg-writes" ${j.allowWriteActions !== false ? "checked" : ""} />
          Allow Write Actions (Create / Edit / Transition / Comment)
        </label>
      </div>

      <div style="display:flex;align-items:center;gap:10px;padding-top:4px;border-top:1px solid var(--border)">
        <button type="button" class="btn" id="jira-btn-test">${iconSvg("jira", 13)} Test Connection &amp; Permissions</button>
        <span style="font-size:11.5px;color:var(--fg-muted)">CLI usage: <code>eddy jira list --mine</code> \xB7 <code>eddy jira view KEY-123</code></span>
      </div>
      <div id="jira-test-result" style="font-size:12px"></div>

      <div class="jira-settings-section">
        <div class="jira-settings-section-title">
          <span style="display:inline-flex;align-items:center;gap:6px">${iconSvg("jira", 14)} Badge da Barra Lateral &amp; Notifica\xE7\xF5es de Novas Tasks</span>
        </div>
        <div style="font-size:11.5px;color:var(--fg-muted)">
          O contador no \xEDcone do Jira conta <strong>apenas tasks atribu\xEDdas a voc\xEA</strong> que estejam nos status configurados abaixo. Periodicamente o Eddy verifica novas tasks nesses status e exibe um toast de notifica\xE7\xE3o.
        </div>
        <div class="form-grid">
          <div class="form-field full">
            <label>Status monitorados para o Badge e Notifica\xE7\xF5es (separados por v\xEDrgula)</label>
            <input type="text" id="jira-cfg-badge-statuses" value="${escapeAttr2((j.badgeStatuses && j.badgeStatuses.length ? j.badgeStatuses : ["Backlog", "To Do"]).join(", "))}" placeholder="ex: Backlog, To Do, Open, A Fazer" />
          </div>
          <div class="form-field full">
            <label>Status que representam &ldquo;In Progress&rdquo; \u2014 expandidos por padr\xE3o na barra lateral (separados por v\xEDrgula)</label>
            <input type="text" id="jira-cfg-inprogress-statuses" value="${escapeAttr2((j.inProgressStatuses && j.inProgressStatuses.length ? j.inProgressStatuses : ["In Progress"]).join(", "))}" placeholder="ex: In Progress, Em Andamento, Doing, In Dev" />
          </div>
          <label class="checkbox-row">
            <input type="checkbox" id="jira-cfg-poll-enabled" ${j.pollEnabled !== false ? "checked" : ""} />
            <span>Verificar novas tasks periodicamente em segundo plano</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="jira-cfg-notify-new" ${j.notifyNewTasks !== false ? "checked" : ""} />
            <span>Exibir notifica\xE7\xE3o (toast) quando chegar uma nova task</span>
          </label>
          <div class="form-field">
            <label>Intervalo de verifica\xE7\xE3o (minutos)</label>
            <input type="number" id="jira-cfg-poll-interval" min="1" max="60" value="${Math.max(1, Math.min(60, Number(j.pollIntervalMinutes) || 5))}" />
          </div>
        </div>
      </div>

      <div class="jira-settings-section">
        <div class="jira-settings-section-title">
          <span style="display:inline-flex;align-items:center;gap:6px">${iconSvg("sparkles", 14)} AI Insights &amp; Development Workflow (<code>.insights/&lt;JIRA_ID&gt;/</code>)</span>
          <button type="button" class="btn" id="jira-btn-open-ai-settings" style="height:24px;font-size:11px;padding:0 8px">Configure AI CLIs...</button>
        </div>
        <div style="font-size:11.5px;color:var(--fg-muted)">
          Escolha qual CLI / Agente de IA executar nos bot\xF5es <strong>Gerar Insights</strong> e <strong>Desenvolver Task</strong>, configure visibilidade, personalize os prompts e defina os padr\xF5es da equipe (pode salvar em <strong>Workspace</strong> para configurar por projeto).
        </div>
        <div class="form-grid">
          <label class="checkbox-row">
            <input type="checkbox" id="jira-wf-show-insights" ${wf.showInsightsButton !== false ? "checked" : ""} />
            <span>Exibir bot\xE3o <strong>Gerar Insights</strong> na janela da task</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="jira-wf-show-develop" ${wf.showDevelopButton !== false ? "checked" : ""} />
            <span>Exibir bot\xE3o <strong>Desenvolver Task</strong> na janela da task</span>
          </label>
          <div class="form-field">
            <label>Modo de Execu\xE7\xE3o da IA</label>
            <select id="jira-wf-runner">
              <option value="ai-chat" ${(wf.runnerMode || "ai-chat") === "ai-chat" ? "selected" : ""}>Eddy AI Chat Panel (Agent Mode \u2014 recomendado)</option>
              <option value="terminal" ${wf.runnerMode === "terminal" ? "selected" : ""}>Terminal Integrado (executar CLI diretamente)</option>
            </select>
          </div>
          <div class="form-field">
            <label>CLI / Perfil de IA (Eddy AI Chat)</label>
            <select id="jira-wf-profile">${profileOpts}</select>
          </div>
          <div class="form-field">
            <label>Comando CLI no Terminal (ex: claude, agy, gemini, codex)</label>
            <input type="text" id="jira-wf-cli" value="${escapeAttr2(wf.cliCommand || "")}" placeholder="claude ou agy ou C:\\path\\to\\cli.exe" />
          </div>
          <label class="checkbox-row" style="align-self:end;padding-bottom:6px">
            <input type="checkbox" id="jira-wf-autodiscover-md" ${wf.autoDiscoverMdFiles !== false ? "checked" : ""} />
            <span>Auto-descobrir arquivos <code>.md</code> do projeto (README, CLAUDE, AGENTS, docs)</span>
          </label>
          <div class="form-field full">
            <label>Arquivos <code>.md</code> de contexto adicionais do projeto (separados por v\xEDrgula)</label>
            <input type="text" id="jira-wf-md-files" value="${escapeAttr2((wf.projectMdFiles || []).join(", "))}" placeholder="ex: docs/architecture.md, docs/conventions.md, .eddy/rules.md" />
          </div>

          <div class="form-field">
            <label>Branch Base</label>
            <input type="text" id="jira-wf-base-branch" value="${escapeAttr2(wf.baseBranch || "develop")}" placeholder="develop / main / release" />
          </div>
          <div class="form-field">
            <label>Padr\xE3o de Nome de Branch</label>
            <input type="text" id="jira-wf-branch-pattern" value="${escapeAttr2(wf.branchPattern || "feature/{ID-TASK}-{slug-curto}")}" placeholder="feature/{ID-TASK}-{slug-curto}" />
          </div>
          <div class="form-field full">
            <label>Padr\xE3o de Commit</label>
            <input type="text" id="jira-wf-commit-pattern" value="${escapeAttr2(wf.commitPattern || "Conventional Commits -> feat({ID-TASK}): descri\xE7\xE3o imperativa em min\xFAsculo")}" />
          </div>
          <div class="form-field">
            <label>Comando de Testes Unit\xE1rios/Integra\xE7\xE3o</label>
            <input type="text" id="jira-wf-test-cmd" value="${escapeAttr2(wf.testCommand || "")}" placeholder="ex: dotnet test / npm test / pytest" />
          </div>
          <div class="form-field">
            <label>Revisores Padr\xE3o de PR (opcional)</label>
            <input type="text" id="jira-wf-reviewers" value="${escapeAttr2(wf.defaultReviewers || "")}" placeholder="ex: @tech-lead, @qa-owner" />
          </div>
          <div class="form-field full">
            <label>Template / Padr\xE3o de PR</label>
            <input type="text" id="jira-wf-pr-template" value="${escapeAttr2(wf.prTemplate || "Resumo t\xE9cnico, motiva\xE7\xE3o, como testar e checklist de impacto")}" />
          </div>

          <div class="form-field full" style="margin-top:4px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <label style="margin:0">Prompt Personalizado \u2014 <strong>Gerar Insights</strong> (Markdown)</label>
              <div style="display:flex;gap:5px">
                <button type="button" class="btn" id="jira-wf-edit-insights-tpl" style="height:24px;font-size:11.5px;padding:0 10px">Editar no Editor</button>
                <button type="button" class="btn" id="jira-wf-load-insights-tpl" style="height:24px;font-size:11px;padding:0 7px">Carregar Modelo Padr\xE3o</button>
                <button type="button" class="btn" id="jira-wf-clear-insights-tpl" style="height:24px;font-size:11px;padding:0 7px">Restaurar Padr\xE3o</button>
              </div>
            </div>
            <span class="settings-hint" id="jira-wf-insights-path" style="font-family:var(--font-mono);font-size:11px;display:block">
              ${escapeHtml4(wf.customInsightsPromptFile || "~/.eddy/jira-insights-prompt.md (usando padr\xE3o do Eddy)")}
            </span>
          </div>

          <div class="form-field full">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <label style="margin:0">Prompt Personalizado \u2014 <strong>Desenvolver Task</strong> (Markdown)</label>
              <div style="display:flex;gap:5px">
                <button type="button" class="btn" id="jira-wf-edit-develop-tpl" style="height:24px;font-size:11.5px;padding:0 10px">Editar no Editor</button>
                <button type="button" class="btn" id="jira-wf-load-develop-tpl" style="height:24px;font-size:11px;padding:0 7px">Carregar Modelo Padr\xE3o</button>
                <button type="button" class="btn" id="jira-wf-clear-develop-tpl" style="height:24px;font-size:11px;padding:0 7px">Restaurar Padr\xE3o</button>
              </div>
            </div>
            <span class="settings-hint" id="jira-wf-develop-path" style="font-family:var(--font-mono);font-size:11px;display:block">
              ${escapeHtml4(wf.customDevelopPromptFile || "~/.eddy/jira-develop-prompt.md (usando padr\xE3o do Eddy)")}
            </span>
            <div class="jira-tpl-vars" style="margin-top:6px">
              <span style="font-size:10.5px;color:var(--fg-dim)">Vari\xE1veis (autocomplete <code>{{</code> ativo no editor):</span>
              ${["{{KEY}}", "{{SUMMARY}}", "{{INSIGHTS_DIR}}", "{{SNAPSHOT_FILE}}", "{{PROJECT_MD_FILES}}", "{{EXISTING_INSIGHTS}}", "{{TEAM_STANDARDS}}", "{{CONTEXT_SECTION}}", "{{BASE_BRANCH}}", "{{BRANCH_PATTERN}}", "{{COMMIT_PATTERN}}", "{{TEST_COMMAND}}", "{{PR_TEMPLATE}}"].map((v) => `<button type="button" class="jira-var-chip" data-copy-var="${v}">${v}</button>`).join("")}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
  const sync = () => {
    j.enabled = Boolean(container.querySelector("#jira-cfg-enabled").checked);
    const langSel = container.querySelector("#jira-cfg-language");
    if (langSel) {
      const nextLang = langSel.value === "en" ? "en" : "pt-BR";
      if (j.language !== nextLang) {
        j.language = nextLang;
        setJiraLanguage(nextLang);
        onMutate();
        renderJiraSettingsTab(container, draft, opts);
        return;
      }
      j.language = nextLang;
    }
    j.baseUrl = container.querySelector("#jira-cfg-url").value.trim();
    j.instanceType = container.querySelector("#jira-cfg-instance").value;
    j.authType = container.querySelector("#jira-cfg-auth").value;
    j.email = container.querySelector("#jira-cfg-email").value.trim();
    j.tokenEnv = container.querySelector("#jira-cfg-token-env").value.trim();
    j.defaultProject = container.querySelector("#jira-cfg-project").value.trim().toUpperCase();
    j.branchPrefix = container.querySelector("#jira-cfg-branch-prefix").value;
    j.defaultJql = container.querySelector("#jira-cfg-jql").value.trim();
    j.maxResults = Math.max(10, Math.min(100, Number(container.querySelector("#jira-cfg-max").value) || 50));
    j.allowWriteActions = Boolean(container.querySelector("#jira-cfg-writes").checked);
    const badgeStatusesRaw = container.querySelector("#jira-cfg-badge-statuses")?.value || "";
    const parsedBadgeStatuses = badgeStatusesRaw.split(",").map((s) => s.trim()).filter(Boolean);
    j.badgeStatuses = parsedBadgeStatuses.length > 0 ? parsedBadgeStatuses : ["Backlog", "To Do"];
    const inProgressRaw = container.querySelector("#jira-cfg-inprogress-statuses")?.value || "";
    const parsedInProgress = inProgressRaw.split(",").map((s) => s.trim()).filter(Boolean);
    j.inProgressStatuses = parsedInProgress.length > 0 ? parsedInProgress : ["In Progress"];
    j.pollEnabled = Boolean(container.querySelector("#jira-cfg-poll-enabled")?.checked);
    j.notifyNewTasks = Boolean(container.querySelector("#jira-cfg-notify-new")?.checked);
    j.pollIntervalMinutes = Math.max(
      1,
      Math.min(60, Number(container.querySelector("#jira-cfg-poll-interval")?.value) || 5)
    );
    wf.showInsightsButton = Boolean(container.querySelector("#jira-wf-show-insights").checked);
    wf.showDevelopButton = Boolean(container.querySelector("#jira-wf-show-develop").checked);
    wf.runnerMode = container.querySelector("#jira-wf-runner").value;
    wf.aiProfileId = container.querySelector("#jira-wf-profile").value;
    wf.cliCommand = container.querySelector("#jira-wf-cli").value.trim();
    wf.autoDiscoverMdFiles = Boolean(container.querySelector("#jira-wf-autodiscover-md").checked);
    const mdRaw = container.querySelector("#jira-wf-md-files").value;
    wf.projectMdFiles = mdRaw.split(",").map((s) => s.trim()).filter(Boolean);
    wf.baseBranch = container.querySelector("#jira-wf-base-branch").value.trim();
    wf.branchPattern = container.querySelector("#jira-wf-branch-pattern").value.trim();
    wf.commitPattern = container.querySelector("#jira-wf-commit-pattern").value.trim();
    wf.testCommand = container.querySelector("#jira-wf-test-cmd").value.trim();
    wf.defaultReviewers = container.querySelector("#jira-wf-reviewers").value.trim();
    wf.prTemplate = container.querySelector("#jira-wf-pr-template").value.trim();
    onMutate();
  };
  const openJiraPromptFile = async (kind, action) => {
    try {
      const currentPath = kind === "insights" ? wf.customInsightsPromptFile : wf.customDevelopPromptFile;
      const inlineFallback = kind === "insights" ? wf.customInsightsPrompt : wf.customDevelopPrompt;
      const res = await jiraClient.ensurePromptFile({ kind, action, filePath: currentPath, inlineFallback });
      if (kind === "insights") {
        wf.customInsightsPromptFile = action === "reset" ? "" : res.filePath;
        wf.customInsightsPrompt = "";
        const el = container.querySelector("#jira-wf-insights-path");
        if (el) el.textContent = wf.customInsightsPromptFile || "~/.eddy/jira-insights-prompt.md (usando padr\xE3o do Eddy)";
      } else {
        wf.customDevelopPromptFile = action === "reset" ? "" : res.filePath;
        wf.customDevelopPrompt = "";
        const el = container.querySelector("#jira-wf-develop-path");
        if (el) el.textContent = wf.customDevelopPromptFile || "~/.eddy/jira-develop-prompt.md (usando padr\xE3o do Eddy)";
      }
      onMutate();
      if (action === "reset") {
        onNotify(`Prompt de ${kind === "insights" ? "Insights" : "Desenvolver Task"} restaurado para o padr\xE3o do Eddy.`);
      } else {
        onOpenFile?.(res.openPath);
        onNotify(
          action === "loadDefault" ? `Modelo padr\xE3o de ${kind === "insights" ? "Insights" : "Desenvolver Task"} carregado no editor.` : `Prompt de ${kind === "insights" ? "Insights" : "Desenvolver Task"} aberto no editor.`
        );
      }
    } catch (err) {
      onNotify(`Falha ao abrir prompt: ${err.message}`);
    }
  };
  container.querySelector("#jira-wf-edit-insights-tpl")?.addEventListener("click", () => void openJiraPromptFile("insights", "open"));
  container.querySelector("#jira-wf-load-insights-tpl")?.addEventListener("click", () => void openJiraPromptFile("insights", "loadDefault"));
  container.querySelector("#jira-wf-clear-insights-tpl")?.addEventListener("click", () => void openJiraPromptFile("insights", "reset"));
  container.querySelector("#jira-wf-edit-develop-tpl")?.addEventListener("click", () => void openJiraPromptFile("develop", "open"));
  container.querySelector("#jira-wf-load-develop-tpl")?.addEventListener("click", () => void openJiraPromptFile("develop", "loadDefault"));
  container.querySelector("#jira-wf-clear-develop-tpl")?.addEventListener("click", () => void openJiraPromptFile("develop", "reset"));
  container.querySelectorAll("[data-copy-var]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const token = btn.dataset.copyVar || "";
      void navigator.clipboard.writeText(token).then(
        () => onNotify(`Vari\xE1vel ${token} copiada`),
        () => onNotify(token)
      );
    });
  });
  container.querySelector("#jira-btn-open-ai-settings")?.addEventListener("click", () => {
    sync();
    onOpenAiSettings();
  });
  container.querySelectorAll("input, select").forEach((el) => {
    if (el.id === "jira-cfg-token") return;
    el.addEventListener("change", sync);
    el.addEventListener("input", sync);
  });
  const tokenInput = container.querySelector("#jira-cfg-token");
  const tokenStatusEl = container.querySelector("#jira-token-status");
  container.querySelector("#jira-btn-save-token")?.addEventListener("click", async () => {
    const val = tokenInput.value.trim();
    if (!val) {
      onNotify("Enter a Jira token to save.");
      return;
    }
    try {
      const res = await jiraClient.saveTokenSecret(val);
      tokenInput.value = "";
      tokenInput.placeholder = "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (stored encrypted)";
      tokenStatusEl.textContent = `Token stored encrypted (${res.vault.algorithm.toUpperCase()} / ${res.vault.keyProtection})`;
      tokenStatusEl.style.color = "#4ade80";
      onNotify("Jira token encrypted and saved to ~/.eddy/secrets.json");
    } catch (err) {
      onNotify(`Failed to save token: ${err.message}`);
    }
  });
  container.querySelector("#jira-btn-clear-token")?.addEventListener("click", async () => {
    try {
      await jiraClient.saveTokenSecret("");
      tokenInput.value = "";
      tokenInput.placeholder = "Paste Jira PAT or API token...";
      tokenStatusEl.textContent = "Token cleared";
      tokenStatusEl.style.color = "var(--fg-dim)";
      onNotify("Jira token removed from vault");
    } catch (err) {
      onNotify(`Failed to clear token: ${err.message}`);
    }
  });
  const testResultEl = container.querySelector("#jira-test-result");
  container.querySelector("#jira-btn-test")?.addEventListener("click", async () => {
    sync();
    const btn = container.querySelector("#jira-btn-test");
    btn.disabled = true;
    testResultEl.innerHTML = `<span style="color:var(--fg-muted)">Testing Jira connection &amp; checking permissions...</span>`;
    try {
      const res = await jiraClient.testConnection({
        baseUrl: j.baseUrl,
        instanceType: j.instanceType,
        authType: j.authType,
        email: j.email,
        token: tokenInput.value.trim() || void 0
      });
      if (res.connected) {
        const corePermKeys = [
          "BROWSE_PROJECTS",
          "CREATE_ISSUES",
          "EDIT_ISSUES",
          "TRANSITION_ISSUES",
          "ADD_COMMENTS",
          "ASSIGN_ISSUES",
          "WORK_ON_ISSUES",
          "DELETE_ISSUES"
        ];
        const permPills = res.permissions ? corePermKeys.filter((k) => k in res.permissions).map((k) => {
          const ok = Boolean(res.permissions[k]);
          return `<span class="jira-perm-pill ${ok ? "ok" : "no"}">${ok ? "\u2713" : "\u2717"} ${escapeHtml4(k)}</span>`;
        }).join("") : "";
        testResultEl.innerHTML = `
          <div style="padding:10px 12px;border-radius:6px;background:rgba(34,197,94,0.1);border:1px solid rgba(34,197,94,0.3)">
            <div style="color:#4ade80;font-weight:600">
              Connected to ${escapeHtml4(res.serverInfo?.serverTitle || "Jira")} ${escapeHtml4(res.serverInfo?.version || "")} (${escapeHtml4(res.serverInfo?.deploymentType || "")})
            </div>
            <div style="color:var(--fg);margin-top:3px">
              Signed in as <strong>${escapeHtml4(res.user?.displayName || "")}</strong> (${escapeHtml4(res.user?.name || "")})
            </div>
            ${permPills ? `<div class="jira-perm-pills">${permPills}</div>` : ""}
          </div>
        `;
      } else {
        testResultEl.innerHTML = `
          <div style="padding:10px 12px;border-radius:6px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);color:#f87171">
            Connection failed: ${escapeHtml4(res.error || "Unknown error")}
          </div>
        `;
      }
    } catch (err) {
      testResultEl.innerHTML = `<div style="color:#f87171">Test failed: ${escapeHtml4(err.message)}</div>`;
    } finally {
      btn.disabled = false;
    }
  });
}

// plugins/eddy-plugin-jira/src/client/JiraSidebar.ts
function escapeHtml5(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function priorityTier(name) {
  const n = (name || "").toLowerCase();
  if (n.includes("highest") || n.includes("blocker") || n.includes("critical") || n.includes("high") || n.includes("major")) {
    return { cls: "high", symbol: "\u25B2", label: name || "High" };
  }
  if (n.includes("low") || n.includes("minor") || n.includes("trivial")) {
    return { cls: "low", symbol: "\u25BC", label: name || "Low" };
  }
  return { cls: "medium", symbol: "=", label: name || "Medium" };
}
var DEFAULT_STATUS_ORDER = ["BACKLOG", "TO DO", "IN PROGRESS", "WAITING", "DONE"];
var DEFAULT_IN_PROGRESS_STATUSES = ["In Progress"];
function normalizeStatusToken(raw) {
  return String(raw || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s\-_]+/g, "");
}
function getConfiguredStatusOrder() {
  try {
    const raw = localStorage.getItem("eddy.jira.statusOrder");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
      }
    }
  } catch {
  }
  return DEFAULT_STATUS_ORDER;
}
function statusCategoryOrder(catKey, statusName) {
  const upper = statusName.trim().toUpperCase();
  const order = getConfiguredStatusOrder();
  const exactIdx = order.indexOf(upper);
  if (exactIdx >= 0) return exactIdx;
  const fuzzyIdx = order.findIndex((item) => upper.includes(item) || item.includes(upper));
  if (fuzzyIdx >= 0) return fuzzyIdx;
  const lower = upper.toLowerCase();
  if (lower.includes("backlog")) return 0;
  if (lower.includes("to do") || lower.includes("todo") || lower.includes("open") || catKey === "new") return 1;
  if (lower.includes("progress") || lower.includes("dev") || lower.includes("doing")) return 2;
  if (lower.includes("wait") || lower.includes("review") || lower.includes("qa") || lower.includes("uat") || lower.includes("block") || lower.includes("hold") || catKey === "indeterminate") {
    return 3;
  }
  if (catKey === "done" || lower.includes("done") || lower.includes("closed") || lower.includes("resolved")) return 4;
  return order.length + 1;
}
var JiraSidebar = class {
  container;
  callbacks;
  visible = false;
  filterDrawerOpen = false;
  /** Manual user expand/collapse overrides keyed by uppercase status group name (true = collapsed, false = expanded) */
  groupToggleOverrides = /* @__PURE__ */ new Map();
  searchTimer = null;
  searchInputEl = null;
  constructor(container, callbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.container.classList.add("hidden");
    jiraClient.subscribe((state) => {
      if (this.visible) this.render(state);
    });
  }
  setVisible(visible) {
    this.visible = visible;
    this.container.classList.toggle("hidden", !visible);
    if (visible) {
      this.render(jiraClient.getState());
      const st = jiraClient.getState();
      if (!st.status || st.status.configured && st.issues.length === 0 && !st.loading && !st.error) {
        void jiraClient.refreshAll();
      }
    }
  }
  isGroupCollapsed(groupName) {
    const manual = this.groupToggleOverrides.get(groupName);
    if (manual !== void 0) return manual;
    const configured = this.callbacks.getInProgressStatuses?.();
    const expandedList = configured && configured.length > 0 ? configured : DEFAULT_IN_PROGRESS_STATUSES;
    const expandedTokens = new Set(expandedList.map(normalizeStatusToken).filter(Boolean));
    return !expandedTokens.has(normalizeStatusToken(groupName));
  }
  render(state) {
    const activeEl = document.activeElement;
    const preserveSearchFocus = Boolean(this.searchInputEl && activeEl === this.searchInputEl);
    const selectionStart = preserveSearchFocus ? this.searchInputEl.selectionStart : null;
    const status = state.status;
    const canCreate = Boolean(
      status?.connected && status.allowWriteActions && (status.permissions?.CREATE_ISSUES ?? true)
    );
    const activeSprint = state.activeSprints.find((s) => s.state === "active") || state.activeSprints[0];
    const sprintLabel = activeSprint ? activeSprint.name : "Active Sprint";
    let bodyHtml = "";
    if (status && !status.configured) {
      bodyHtml = `
        <div class="jira-sb-empty">
          <div class="jira-sb-empty-icon">${iconSvg("jira", 20)}</div>
          <div style="font-weight:600;color:var(--fg)">Connect to Jira</div>
          <div style="font-size:11.5px;line-height:1.5">
            Configure your Jira Server/Data Center or Jira Cloud URL and encrypted PAT / API token to view and manage tasks directly inside Eddy.
          </div>
          <button class="jira-btn jira-btn-primary" id="jira-sb-open-settings" style="margin-top:4px">
            ${iconSvg("settings", 13)} Configure Jira
          </button>
        </div>
      `;
    } else if (state.error) {
      bodyHtml = `
        <div class="jira-sb-empty">
          <div class="jira-sb-empty-icon" style="background:rgba(239,68,68,0.14);color:#f87171">${iconSvg("alertTriangle", 18)}</div>
          <div style="font-weight:600;color:var(--fg)">Jira Connection Error</div>
          <div style="font-size:11.5px;line-height:1.45;color:#f87171">${escapeHtml5(state.error)}</div>
          <div style="display:flex;gap:6px;margin-top:4px">
            <button class="jira-btn" id="jira-sb-retry">${iconSvg("refresh", 12)} Retry</button>
            <button class="jira-btn" id="jira-sb-open-settings">${iconSvg("settings", 12)} Settings</button>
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
      const groups = /* @__PURE__ */ new Map();
      for (const issue of state.issues) {
        const gKey = issue.status.name.toUpperCase();
        const existing = groups.get(gKey);
        if (existing) {
          existing.items.push(issue);
        } else {
          groups.set(gKey, {
            name: issue.status.name.toUpperCase(),
            catKey: issue.status.categoryKey,
            items: [issue]
          });
        }
      }
      const sortedGroups = Array.from(groups.values()).sort((a, b) => {
        const ordA = statusCategoryOrder(a.catKey, a.name);
        const ordB = statusCategoryOrder(b.catKey, b.name);
        if (ordA !== ordB) return ordA - ordB;
        return a.name.localeCompare(b.name);
      });
      bodyHtml = sortedGroups.map((grp) => {
        const isCollapsed = this.isGroupCollapsed(grp.name);
        const cardsHtml = grp.items.map((iss) => {
          const prio = priorityTier(iss.priority?.name);
          const isAct = state.activeIssueKey === iss.key;
          const pillCls = iss.status.categoryKey === "done" ? "done" : iss.status.categoryKey === "indeterminate" ? "indeterminate" : "new";
          const showStatusPill = iss.status.categoryKey === "indeterminate";
          return `
                <button type="button" class="jira-issue-card ${isAct ? "active" : ""}" data-issue-key="${escapeHtml5(iss.key)}" title="${escapeHtml5(`${iss.key}: ${iss.summary}`)}">
                  <div class="jira-card-top">
                    <span class="jira-card-icon">${iconSvg("jira", 13)}</span>
                    <span class="jira-card-title"><span class="jira-card-key">${escapeHtml5(iss.key)}:</span> ${escapeHtml5(iss.summary)}</span>
                  </div>
                  <div class="jira-card-meta">
                    <span class="jira-prio ${prio.cls}">
                      <span class="jira-prio-dot"></span>
                      <span>${escapeHtml5(prio.label)}</span>
                    </span>
                    ${showStatusPill ? `<span class="jira-status-pill ${pillCls}">${escapeHtml5(iss.status.name)}</span>` : ""}
                    ${iss.timeTracking?.originalEstimate ? `<span class="jira-status-pill new" title="Original Estimate" style="margin-left:auto">${escapeHtml5(iss.timeTracking.originalEstimate)}</span>` : ""}
                  </div>
                </button>
              `;
        }).join("");
        return `
            <div class="jira-group ${isCollapsed ? "collapsed" : ""}" data-group="${escapeHtml5(grp.name)}">
              <button type="button" class="jira-group-header" data-toggle-group="${escapeHtml5(grp.name)}">
                ${iconSvg(isCollapsed ? "chevronRight" : "chevronDown", 12)}
                <span>${escapeHtml5(grp.name)} (${grp.items.length})</span>
              </button>
              <div class="jira-group-items">${cardsHtml}</div>
            </div>
          `;
      }).join("");
    }
    const projectOpts = [
      `<option value="">All Projects</option>`,
      ...state.projects.map(
        (p) => `<option value="${escapeHtml5(p.key)}" ${state.filters.projectKey === p.key ? "selected" : ""}>${escapeHtml5(p.key)} \u2014 ${escapeHtml5(p.name)}</option>`
      )
    ].join("");
    this.container.innerHTML = `
      <div class="jira-sidebar">
        <div class="jira-sb-header">
          <span class="jira-sb-title">MY TASKS</span>
          <div class="jira-sb-actions">
            <button type="button" class="jira-sb-icon-btn" id="jira-sb-kanban" title="Open Jira Kanban Board">
              ${iconSvg("layers", 13)}
            </button>
            <button type="button" class="jira-sb-create-btn" id="jira-sb-create" ${canCreate ? "" : "disabled"} title="${canCreate ? "Create a new Jira task" : "Create Task (requires CREATE_ISSUES permission & write actions enabled)"}">
              ${iconSvg("plus", 11)}<span>Create Task</span>
            </button>
            <button type="button" class="jira-sb-icon-btn ${this.filterDrawerOpen ? "active" : ""}" id="jira-sb-filter-toggle" title="Advanced Filter & Custom JQL">
              ${iconSvg("filter", 13)}
            </button>
            <button type="button" class="jira-sb-icon-btn" id="jira-sb-refresh" title="Refresh Jira Issues">
              ${iconSvg("refresh", 13)}
            </button>
            <button type="button" class="jira-sb-icon-btn" id="jira-sb-settings" title="Jira Settings">
              ${iconSvg("settings", 13)}
            </button>
          </div>
        </div>

        <div class="jira-sb-search-wrap">
          <span class="jira-sb-search-icon">${iconSvg("search", 13)}</span>
          <input type="text" id="jira-sb-search" placeholder="Search issues or key (e.g. PROJ-123)..." value="${escapeHtml5(state.filters.query)}" />
        </div>

        <div class="jira-sb-chips">
          <button type="button" class="jira-chip ${state.filters.assignedToMe ? "active" : ""}" data-chip="mine">Assigned to Me</button>
          <button type="button" class="jira-chip ${state.filters.activeSprint ? "active" : ""}" data-chip="sprint">${escapeHtml5(sprintLabel)}</button>
          <button type="button" class="jira-chip ${state.filters.openOnly ? "active" : ""}" data-chip="open">Open Tasks</button>
        </div>

        <div class="jira-sb-filter-drawer ${this.filterDrawerOpen ? "" : "hidden"}" id="jira-sb-filter-drawer">
          <label>
            Project
            <select id="jira-sb-project-select">${projectOpts}</select>
          </label>
          <label>
            Custom JQL (overrides quick filters when set)
            <input type="text" id="jira-sb-jql-input" value="${escapeHtml5(state.filters.customJql)}" placeholder="e.g. project = PROJ AND status != Done" />
          </label>
          <div style="display:flex;gap:6px;justify-content:flex-end">
            <button type="button" class="jira-btn" id="jira-sb-jql-clear" style="height:24px;font-size:11px">Clear</button>
            <button type="button" class="jira-btn jira-btn-primary" id="jira-sb-jql-apply" style="height:24px;font-size:11px">Apply</button>
          </div>
        </div>

        <div class="jira-sb-list">${bodyHtml}</div>
      </div>
    `;
    this.searchInputEl = this.container.querySelector("#jira-sb-search");
    if (preserveSearchFocus && this.searchInputEl) {
      this.searchInputEl.focus();
      if (selectionStart !== null) {
        this.searchInputEl.setSelectionRange(selectionStart, selectionStart);
      }
    }
    this.container.querySelector("#jira-sb-kanban")?.addEventListener("click", () => this.callbacks.onOpenKanban?.());
    this.container.querySelector("#jira-sb-create")?.addEventListener("click", () => this.callbacks.onCreateTask());
    this.container.querySelector("#jira-sb-settings")?.addEventListener("click", () => this.callbacks.onOpenSettings());
    this.container.querySelector("#jira-sb-open-settings")?.addEventListener("click", () => this.callbacks.onOpenSettings());
    this.container.querySelector("#jira-sb-retry")?.addEventListener("click", () => void jiraClient.refreshAll());
    this.container.querySelector("#jira-sb-refresh")?.addEventListener("click", () => void jiraClient.refreshAll());
    this.container.querySelector("#jira-sb-filter-toggle")?.addEventListener("click", () => {
      this.filterDrawerOpen = !this.filterDrawerOpen;
      this.render(jiraClient.getState());
    });
    this.container.querySelector("#jira-sb-reset-filters")?.addEventListener("click", () => {
      jiraClient.setFilters({
        query: "",
        assignedToMe: true,
        activeSprint: false,
        openOnly: false,
        projectKey: "",
        customJql: ""
      });
    });
    this.searchInputEl?.addEventListener("input", () => {
      const val = this.searchInputEl.value;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        jiraClient.setFilters({ query: val, customJql: "" });
      }, 360);
    });
    this.searchInputEl?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
        jiraClient.setFilters({ query: this.searchInputEl.value, customJql: "" });
      }
    });
    this.container.querySelectorAll("[data-chip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chip = btn.dataset.chip;
        const cur = jiraClient.getState().filters;
        if (chip === "mine") jiraClient.setFilters({ assignedToMe: !cur.assignedToMe, customJql: "" });
        else if (chip === "sprint") jiraClient.setFilters({ activeSprint: !cur.activeSprint, customJql: "" });
        else if (chip === "open") jiraClient.setFilters({ openOnly: !cur.openOnly, customJql: "" });
      });
    });
    const projSelect = this.container.querySelector("#jira-sb-project-select");
    projSelect?.addEventListener("change", () => {
      jiraClient.setFilters({ projectKey: projSelect.value, customJql: "" });
    });
    const jqlInput = this.container.querySelector("#jira-sb-jql-input");
    this.container.querySelector("#jira-sb-jql-apply")?.addEventListener("click", () => {
      jiraClient.setFilters({ customJql: jqlInput?.value.trim() || "" });
    });
    this.container.querySelector("#jira-sb-jql-clear")?.addEventListener("click", () => {
      jiraClient.setFilters({ customJql: "", projectKey: "", query: "" });
    });
    this.container.querySelectorAll("[data-toggle-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const g = btn.dataset.toggleGroup;
        this.groupToggleOverrides.set(g, !this.isGroupCollapsed(g));
        this.render(jiraClient.getState());
      });
    });
    this.container.querySelectorAll("[data-issue-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.issueKey;
        const issue = state.issues.find((i) => i.key === key);
        if (issue) this.callbacks.onOpenIssue(issue);
      });
    });
  }
};

// plugins/eddy-plugin-jira/src/clientEntry.ts
function activate(ctx) {
  setClientBridgeContext(ctx);
  const JIRA_PROMPT_TAGS = [
    { token: "{{KEY}}", description: "Chave da task no Jira (ex: PROJ-123)" },
    { token: "{{SUMMARY}}", description: "T\xEDtulo/resumo da task no Jira" },
    { token: "{{INSIGHTS_DIR}}", description: "Pasta n\xE3o trackeada .insights/<KEY>" },
    { token: "{{SNAPSHOT_FILE}}", description: "Caminho do snapshot .insights/<KEY>/00-jira-task.md" },
    { token: "{{PROJECT_MD_FILES}}", description: "Lista dos arquivos .md de contexto do projeto" },
    { token: "{{EXISTING_INSIGHTS}}", description: "Lista dos arquivos .md j\xE1 gerados em .insights/<KEY>" },
    { token: "{{TEAM_STANDARDS}}", description: "Bloco completo de Configura\xE7\xF5es e Padr\xF5es da Equipe" },
    { token: "{{CONTEXT_SECTION}}", description: "Bloco completo de Arquivos de Contexto Dispon\xEDveis" },
    { token: "{{BASE_BRANCH}}", description: "Branch base configurada (ex: develop)" },
    { token: "{{BRANCH_PATTERN}}", description: "Padr\xE3o de nome de branch configurado" },
    { token: "{{SUGGESTED_BRANCH}}", description: "Nome de branch sugerido para esta task" },
    { token: "{{COMMIT_PATTERN}}", description: "Padr\xE3o de commit configurado" },
    { token: "{{TEST_COMMAND}}", description: "Comando de testes configurado" },
    { token: "{{PR_TEMPLATE}}", description: "Template/padr\xE3o de PR configurado" },
    { token: "{{REVIEWERS}}", description: "Revisores padr\xE3o configurados" }
  ];
  const normPath = (p) => (p || "").replace(/^ext:/i, "").replace(/\\/g, "/").toLowerCase().trim();
  ctx.editor.registerCompletionProvider(["markdown"], (c) => {
    const fileNorm = normPath(c.filePath);
    if (!fileNorm) return [];
    const base = fileNorm.split("/").pop() || "";
    const wf = getJiraConfig()?.workflow;
    const configuredPaths = [
      normPath(wf?.customInsightsPromptFile),
      normPath(wf?.customDevelopPromptFile)
    ].filter(Boolean);
    const isJiraPrompt = base === "jira-insights-prompt.md" || base === "jira-develop-prompt.md" || configuredPaths.includes(fileNorm);
    if (!isJiraPrompt) return [];
    if (!c.explicit && !c.prefix.startsWith("{{")) return [];
    return JIRA_PROMPT_TAGS.map((t) => ({
      label: t.token,
      detail: "Jira prompt tag",
      info: t.description,
      apply: t.token,
      type: "variable",
      boost: 20
    }));
  });
  const openIssueViews = /* @__PURE__ */ new Map();
  const getJiraConfig = () => {
    const cfg = ctx.host.getEddyConfig();
    return cfg?.jira;
  };
  let openIssueTab;
  const modals = new JiraModals(ctx.ui.getModalBackdrop(), {
    onNotify: (msg) => ctx.ui.notify(msg),
    onIssueCreated: (key, summary) => openIssueTab(key, summary),
    onBranchChanged: () => {
      ctx.host.git.refresh();
      ctx.host.git.onWorkspaceMutated();
      const activeKey = jiraClient.getState().activeIssueKey;
      if (activeKey) void jiraClient.fetchIssue(activeKey, true);
    }
  });
  openIssueTab = (issueKey, summary) => {
    const key = issueKey.trim().toUpperCase();
    if (!key) return;
    jiraClient.setActiveIssueKey(key);
    const viewTitle = summary ? `${key}: ${summary}` : key;
    let viewRef = null;
    let handleRef = null;
    const handle = ctx.ui.openViewTab({
      id: `issue:${key}`,
      title: viewTitle,
      icon: "jira",
      render: (container) => {
        container.classList.add("jira-issue-view-host");
        const view = new JiraIssueView(container, {
          onCreateTask: (projectKey) => {
            void modals.openCreateTaskModal(projectKey);
          },
          onLinkBranch: (issue) => {
            modals.openLinkBranchModal(issue);
          },
          onLogWork: (issue) => {
            modals.openLogWorkModal(issue);
          },
          onOpenIssueKey: (relKey, relSummary) => openIssueTab(relKey, relSummary),
          onOpenSettings: () => ctx.ui.openSettings("settings"),
          onOpenFile: (relPath) => void ctx.editor.openFile(relPath),
          getWorkflowConfig: () => getJiraConfig()?.workflow,
          onRunWorkflow: async (targetKey, mode) => {
            try {
              const prepared = await jiraClient.prepareWorkflow(targetKey, mode);
              const label = mode === "insights" ? "Insights" : "Desenvolvimento";
              if (prepared.runnerMode === "terminal") {
                ctx.terminal.runCommand(prepared.terminalCommand, `Jira ${label}: ${targetKey}`, prepared.terminalCwd);
                ctx.ui.notify(`Workflow ${label} iniciado no terminal para ${targetKey}.`);
              } else {
                const ok = await ctx.host.ai.runWorkflowPrompt({
                  title: `Jira ${label}: ${targetKey}`,
                  prompt: prepared.prompt,
                  profileId: prepared.aiProfileId || void 0,
                  mode: "agent"
                });
                if (ok) {
                  ctx.ui.notify(
                    mode === "insights" ? `Gerando insights em ${prepared.insightsDir}/ com a IA...` : `Fluxo de desenvolvimento iniciado para ${targetKey} no AI Chat!`
                  );
                } else {
                  ctx.ui.notify("AI Chat indispon\xEDvel \u2014 configure uma CLI de IA em Settings \u2192 Jira.");
                }
              }
            } catch (err) {
              ctx.ui.notify(`Falha ao preparar workflow: ${err.message}`);
            }
          },
          onSyncAll: () => {
            void jiraClient.refreshAll();
          },
          onTitleUpdated: (k, sum) => {
            handleRef?.setTitle(`${k}: ${sum}`);
          },
          onNotify: (msg) => ctx.ui.notify(msg)
        });
        viewRef = view;
        view.show(key);
      }
    });
    handleRef = handle;
    if (viewRef) openIssueViews.set(key, { view: viewRef, handle });
  };
  const openKanbanTab = () => {
    ctx.ui.openViewTab({
      id: "kanban",
      title: "Jira Kanban",
      icon: "jira",
      render: (container) => {
        container.classList.add("jira-kanban-view-host");
        new JiraKanbanView(container, {
          onOpenIssue: (key, summary) => openIssueTab(key, summary),
          onCreateTask: (projectKey) => {
            void modals.openCreateTaskModal(projectKey);
          },
          onNotify: (msg) => ctx.ui.notify(msg)
        });
      }
    });
  };
  const sidebarTab = ctx.ui.registerSidebarTab({
    id: "tasks",
    title: "Jira",
    icon: "jira",
    shortcut: "Ctrl+Shift+J",
    render: (mount) => {
      const inner = document.createElement("div");
      inner.style.cssText = "display:flex;flex-direction:column;height:100%;min-height:0;flex:1;";
      mount.appendChild(inner);
      const sidebar = new JiraSidebar(inner, {
        onOpenIssue: (issue) => openIssueTab(issue.key, issue.summary),
        onOpenKanban: () => openKanbanTab(),
        onCreateTask: () => {
          void modals.openCreateTaskModal();
        },
        onOpenSettings: () => ctx.ui.openSettings("settings"),
        onNotify: (msg) => ctx.ui.notify(msg),
        getInProgressStatuses: () => getJiraConfig()?.inProgressStatuses
      });
      sidebar.setVisible(true);
    }
  });
  const knownInboxKeys = /* @__PURE__ */ new Set();
  let inboxSeeded = false;
  let pollTimer = null;
  let inboxDebounceTimer = null;
  let disposed = false;
  const scheduleNextPoll = () => {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (disposed) return;
    const cfg = getJiraConfig();
    if (cfg?.enabled === false || cfg?.pollEnabled === false) return;
    const mins = Math.max(1, Math.min(60, Number(cfg?.pollIntervalMinutes) || 5));
    pollTimer = window.setTimeout(() => {
      void pollInbox(true);
    }, mins * 6e4);
  };
  const pollInbox = async (allowNotify) => {
    if (disposed) return;
    const cfg = getJiraConfig();
    if (cfg?.enabled === false) {
      sidebarTab.setBadge(null);
      return;
    }
    try {
      const snap = await jiraClient.fetchMyInbox();
      if (disposed) return;
      if (!snap.configured) {
        sidebarTab.setBadge(null);
        return;
      }
      sidebarTab.setBadge(snap.count > 0 ? snap.count : null);
      const newTasks = snap.issues.filter((it) => !knownInboxKeys.has(it.key));
      for (const it of snap.issues) {
        knownInboxKeys.add(it.key);
      }
      if (!inboxSeeded) {
        inboxSeeded = true;
      } else if (allowNotify && newTasks.length > 0 && cfg?.notifyNewTasks !== false) {
        if (newTasks.length === 1) {
          const t = newTasks[0];
          const shortSum = t.summary.length > 72 ? `${t.summary.slice(0, 72)}...` : t.summary;
          ctx.ui.notify(`Nova task Jira [${t.status}]: ${t.key} \u2014 ${shortSum}`);
        } else {
          const keysPreview = newTasks.slice(0, 4).map((t) => t.key).join(", ");
          const extra = newTasks.length > 4 ? ` +${newTasks.length - 4}` : "";
          ctx.ui.notify(`${newTasks.length} novas tasks Jira (${keysPreview}${extra})`);
        }
        if (jiraClient.getState().issues.length > 0) {
          void jiraClient.refreshIssues();
        }
      }
    } catch {
    } finally {
      scheduleNextPoll();
    }
  };
  const unsubIssueUpd = jiraClient.onIssueUpdated(() => {
    if (inboxDebounceTimer !== null) window.clearTimeout(inboxDebounceTimer);
    inboxDebounceTimer = window.setTimeout(() => {
      void pollInbox(false);
    }, 350);
  });
  ctx.onDispose(() => {
    disposed = true;
    unsubIssueUpd();
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    if (inboxDebounceTimer !== null) window.clearTimeout(inboxDebounceTimer);
  });
  ctx.ui.registerSettingsSection({
    id: "settings",
    title: "Jira & Workflow",
    description: "Configure Jira Server/Cloud connection, encrypted PAT, Backlog/To-Do badge & notifications, In Progress expanded statuses, Insights/Develop visibility, and custom AI prompts.",
    icon: "jira",
    keywords: "jira pat token badge backlog todo in progress collapse expand polling notification toast insights develop prompt custom worklog log work estimate branch",
    render: (container, draft, onMutate) => {
      renderJiraSettingsTab(container, draft, {
        onMutate,
        onNotify: (msg) => ctx.ui.notify(msg),
        getAiProfiles: () => ctx.host.ai.getProfiles(),
        onOpenAiSettings: () => ctx.ui.openSettings("ai"),
        onOpenFile: (relPath) => void ctx.editor.openFile(relPath)
      });
    }
  });
  ctx.ui.registerCommand({
    id: "toggle",
    title: "Jira: Toggle Jira Tasks Sidebar",
    shortcut: "Ctrl+Shift+J",
    run: () => sidebarTab.activate()
  });
  ctx.ui.registerCommand({
    id: "kanban",
    title: "Jira: Open Kanban Board",
    run: () => openKanbanTab()
  });
  ctx.ui.registerCommand({
    id: "create",
    title: "Jira: Create New Task...",
    run: () => {
      void modals.openCreateTaskModal();
    }
  });
  ctx.ui.registerCommand({
    id: "sync",
    title: "Jira: Sync / Refresh Tasks",
    run: () => {
      void jiraClient.refreshIssues();
      void pollInbox(true);
      ctx.ui.notify("Syncing Jira tasks...");
    }
  });
  ctx.fs.onChange((_ev, relPath) => {
    if (/(^|\/)\.insights(\/|$)/.test(relPath)) {
      for (const entry of openIssueViews.values()) {
        entry.view.refreshInsights();
      }
    }
  });
  ctx.provideService({
    openIssue: (key, summary) => openIssueTab(key, summary),
    getIssues: () => jiraClient.getState().issues,
    getActiveIssueKey: () => jiraClient.getState().activeIssueKey,
    refresh: () => jiraClient.refreshIssues(),
    checkInbox: (allowNotify = true) => pollInbox(allowNotify)
  });
  void jiraClient.fetchStatus(false).then((st) => {
    if (st?.configured) {
      void jiraClient.refreshIssues();
      void pollInbox(false);
    }
  });
}
function deactivate() {
}
export {
  activate,
  deactivate
};
