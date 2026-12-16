// Frontend ESM entry for Jira × Git & GitHub Intelligence (depends on plugin "jira")

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderColoredDiff(diffText) {
  if (!diffText || !diffText.trim()) return '<span style="color:var(--fg-dim)">No diff available.</span>';
  return diffText
    .split(/\r?\n/)
    .map((line) => {
      const safe = esc(line);
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
        return `<span style="color:var(--fg-muted);font-weight:600;display:block">${safe}</span>`;
      }
      if (line.startsWith('@@')) return `<span class="jgh-diff-hunk">${safe}</span>`;
      if (line.startsWith('+')) return `<span class="jgh-diff-add">${safe}</span>`;
      if (line.startsWith('-')) return `<span class="jgh-diff-del">${safe}</span>`;
      return `<span style="display:block">${safe}</span>`;
    })
    .join('');
}

export function activate(ctx) {
  const openPrViewerTab = (prNumber, titleHint) => {
    const viewHandle = ctx.ui.openViewTab({
      id: `pr:${prNumber}`,
      title: `PR #${prNumber}${titleHint ? `: ${titleHint}` : ''}`,
      icon: 'gitBranch',
      render: (container) => {
        container.innerHTML = `<div class="jgh-pr-view"><div style="color:var(--fg-muted)">Loading Pull Request #${prNumber}...</div></div>`;
        void ctx.api
          .fetch(`/pr/${prNumber}`)
          .then((pr) => {
            viewHandle.setTitle(`PR #${pr.number}: ${pr.title}`);
            const stateClass = pr.state === 'MERGED' ? 'merged' : pr.isDraft ? 'draft' : 'open';
            const filesHtml = (pr.files || [])
              .map(
                (f) => `
                  <div class="jgh-row">
                    <span class="jgh-mono">${esc(f.path)}</span>
                    <div style="display:flex;gap:8px;font-family:var(--font-mono);font-size:11.5px">
                      <span style="color:#4ade80">+${f.additions}</span>
                      <span style="color:#f87171">-${f.deletions}</span>
                    </div>
                  </div>
                `,
              )
              .join('');

            const reviewsHtml = (pr.reviews || []).length
              ? (pr.reviews || [])
                  .map(
                    (rv) => `
                      <div class="jgh-row">
                        <div class="jgh-row-left">
                          <strong>${esc(rv.author)}</strong>
                          <span class="jgh-pill ${rv.state === 'APPROVED' ? 'open' : rv.state === 'CHANGES_REQUESTED' ? 'changes' : ''}">${esc(rv.state)}</span>
                          ${rv.body ? `<span style="color:var(--fg-muted)">${esc(rv.body)}</span>` : ''}
                        </div>
                      </div>
                    `,
                  )
                  .join('')
              : '<div style="font-size:12px;color:var(--fg-dim)">No reviews submitted yet.</div>';

            container.innerHTML = `
              <div class="jgh-pr-view">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                      <span class="jgh-pill ${stateClass}">${esc(pr.isDraft ? 'DRAFT' : pr.state)}</span>
                      <span class="jgh-mono">#${pr.number}</span>
                      <span style="font-size:12px;color:var(--fg-muted)">by <strong>${esc(pr.author)}</strong></span>
                    </div>
                    <h2 style="margin:6px 0 4px;font-size:19px">${esc(pr.title)}</h2>
                    <div class="jgh-mono" style="color:var(--fg-muted)">${esc(pr.baseRefName)} &larr; ${esc(pr.headRefName)} &bull; ${pr.changedFiles} file(s) (<span style="color:#4ade80">+${pr.additions}</span> / <span style="color:#f87171">-${pr.deletions}</span>)</div>
                  </div>
                  ${pr.url ? `<button type="button" class="btn btn-primary" id="jgh-pr-open-web">${ctx.ui.iconSvg('externalLink', 13)} Open on GitHub</button>` : ''}
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">Description</div>
                  <div class="jgh-card-body">${ctx.ui.renderMarkdown(pr.body || '')}</div>
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">Reviews (${(pr.reviews || []).length})</div>
                  <div class="jgh-card-body">${reviewsHtml}</div>
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">Changed Files (${(pr.files || []).length})</div>
                  <div class="jgh-card-body">${filesHtml || '<div style="color:var(--fg-dim)">No files listed.</div>'}</div>
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">Unified Diff</div>
                  <div class="jgh-card-body">
                    <pre class="jgh-diff-pre">${renderColoredDiff(pr.diff)}</pre>
                  </div>
                </div>
              </div>
            `;

            container.querySelector('#jgh-pr-open-web')?.addEventListener('click', () => {
              void ctx.api.fetch('/open-url', { method: 'POST', body: JSON.stringify({ url: pr.url }) });
            });
          })
          .catch((err) => {
            container.innerHTML = `<div class="jgh-pr-view"><div class="jgh-warn-banner">Failed to load PR #${prNumber}: ${esc(err.message)}</div></div>`;
          });
      },
    });
  };

  const openCreatePrModal = (overview, onCreated) => {
    const backdrop = ctx.ui.getModalBackdrop();
    const defaultHead = overview.mainBranches.find((b) => !b.isRemote)?.name || overview.currentBranch || '';
    const defaultBase = overview.defaultBaseBranch || 'main';
    const defaultTitle = `[${overview.key}] ${overview.summary || ''}`.trim();
    const defaultBody = `## Jira Task\n- **Key:** ${overview.key}${overview.issueUrl ? ` (${overview.issueUrl})` : ''}\n- **Summary:** ${overview.summary || ''}\n\n## Changes\n- `;

    backdrop.innerHTML = `
      <div class="modal-card" style="width:min(580px, 92vw)">
        <div class="modal-header">
          <span>Create Pull Request for ${esc(overview.key)}</span>
          <button type="button" class="icon-btn" id="jgh-m-close">✕</button>
        </div>
        <div class="modal-body">
          <div class="form-grid">
            <div class="form-field full">
              <label>PR Title</label>
              <input type="text" id="jgh-pr-title" value="${esc(defaultTitle)}" />
            </div>
            <div class="form-field">
              <label>Head Branch (source)</label>
              <input type="text" id="jgh-pr-head" value="${esc(defaultHead)}" />
            </div>
            <div class="form-field">
              <label>Base Branch (target)</label>
              <input type="text" id="jgh-pr-base" value="${esc(defaultBase)}" />
            </div>
            <label class="checkbox-row full">
              <input type="checkbox" id="jgh-pr-draft" />
              <span>Create as Draft Pull Request</span>
            </label>
            <div class="form-field full">
              <label>Description (Markdown)</label>
              <textarea id="jgh-pr-body" style="min-height:130px">${esc(defaultBody)}</textarea>
            </div>
          </div>
          <div id="jgh-pr-err" style="margin-top:8px;font-size:12px;color:#f87171"></div>
        </div>
        <div class="modal-footer">
          ${overview.createPrWebUrl ? `<button type="button" class="btn" id="jgh-pr-web-fallback">Open in Browser ↗</button>` : '<span></span>'}
          <div style="display:flex;gap:8px">
            <button type="button" class="btn" id="jgh-m-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="jgh-pr-submit">Create Pull Request</button>
          </div>
        </div>
      </div>
    `;
    backdrop.classList.remove('hidden');

    const close = () => {
      backdrop.classList.add('hidden');
      backdrop.innerHTML = '';
    };
    backdrop.querySelector('#jgh-m-close')?.addEventListener('click', close);
    backdrop.querySelector('#jgh-m-cancel')?.addEventListener('click', close);
    backdrop.querySelector('#jgh-pr-web-fallback')?.addEventListener('click', () => {
      void ctx.api.fetch('/open-url', { method: 'POST', body: JSON.stringify({ url: overview.createPrWebUrl }) });
      close();
    });
    backdrop.querySelector('#jgh-pr-submit')?.addEventListener('click', async () => {
      const btn = backdrop.querySelector('#jgh-pr-submit');
      const errEl = backdrop.querySelector('#jgh-pr-err');
      btn.disabled = true;
      btn.textContent = 'Creating...';
      if (errEl) errEl.textContent = '';
      try {
        const res = await ctx.api.fetch('/pr/create', {
          method: 'POST',
          body: JSON.stringify({
            title: backdrop.querySelector('#jgh-pr-title')?.value || '',
            head: backdrop.querySelector('#jgh-pr-head')?.value || '',
            base: backdrop.querySelector('#jgh-pr-base')?.value || '',
            body: backdrop.querySelector('#jgh-pr-body')?.value || '',
            draft: Boolean(backdrop.querySelector('#jgh-pr-draft')?.checked),
          }),
        });
        ctx.ui.notify(`Pull Request created${res.number ? ` (#${res.number})` : ''}!`);
        close();
        onCreated?.();
        if (res.number) openPrViewerTab(res.number, res.title);
      } catch (err) {
        if (errEl) errEl.textContent = err.message;
        btn.disabled = false;
        btn.textContent = 'Create Pull Request';
      }
    });
  };

  const overviewCache = new Map();
  const overviewInFlight = new Map();

  const fetchOverviewCached = (issueKey, force = false) => {
    const k = String(issueKey || '').toUpperCase();
    if (!force && overviewCache.has(k)) {
      return Promise.resolve(overviewCache.get(k));
    }
    if (!force && overviewInFlight.has(k)) {
      return overviewInFlight.get(k);
    }
    const p = ctx.api
      .fetch(`/issue/${encodeURIComponent(k)}/overview`)
      .then((ov) => {
        overviewCache.set(k, ov);
        overviewInFlight.delete(k);
        return ov;
      })
      .catch((err) => {
        overviewInFlight.delete(k);
        throw err;
      });
    overviewInFlight.set(k, p);
    return p;
  };

  const renderIssueBridgeCard = (container, issueKey, openIssueFn) => {
    const load = async (force = false) => {
      const k = String(issueKey || '').toUpperCase();
      if (force || !overviewCache.has(k)) {
        container.innerHTML = `
          <div class="jgh-card">
            <div class="jgh-card-header">
              <span class="jgh-header-title">${ctx.ui.iconSvg('gitBranch', 14)} Git &amp; GitHub Intelligence</span>
              <span style="font-size:11px;color:var(--fg-dim)">Loading branches, Sub-Jiras, PRs &amp; merges...</span>
            </div>
          </div>
        `;
      }
      try {
        const ov = await fetchOverviewCached(k, force);

        const renderBranchScopePills = (b) => {
          const hasLocal = typeof b.hasLocal === 'boolean' ? b.hasLocal : !b.isRemote;
          const hasRemote = typeof b.hasRemote === 'boolean' ? b.hasRemote : Boolean(b.isRemote);
          const remoteTitle = (b.remotes && b.remotes.length ? b.remotes : ['origin']).join(', ');
          return (
            (b.isCurrent ? '<span class="jgh-pill current">current</span>' : '') +
            (hasLocal ? '<span class="jgh-pill">local</span>' : '') +
            (hasRemote ? `<span class="jgh-pill" title="Remote: ${esc(remoteTitle)}">remote</span>` : '')
          );
        };

        const mainBranchesHtml = ov.mainBranches.length
          ? ov.mainBranches
              .map(
                (b) => `
                  <div class="jgh-row">
                    <div class="jgh-row-left">
                      <span class="jgh-mono">${esc(b.shortName || b.name)}</span>
                      ${renderBranchScopePills(b)}
                      <span style="font-size:11px;color:var(--fg-dim)">${esc(b.shortHash)} &bull; ${esc(b.date)}</span>
                    </div>
                    ${
                      !b.isCurrent
                        ? `<button type="button" class="jgh-mini-btn" data-jgh-checkout="${esc(b.shortName || b.name)}">Checkout</button>`
                        : ''
                    }
                  </div>
                `,
              )
              .join('')
          : `<div style="font-size:12px;color:var(--fg-dim)">No local or remote branches matching <code>${esc(ov.key)}</code>.</div>`;

        const subtasksHtml = ov.subtaskLinks.length
          ? `
            <div class="jgh-subsec">
              <div class="jgh-subsec-title">Sub-Jiras &amp; Branches (${ov.subtaskLinks.length})</div>
              ${ov.subtaskLinks
                .map(
                  (st) => `
                    <div class="jgh-subtask-block">
                      <div class="jgh-subtask-head">
                        <button type="button" class="jgh-link-btn" data-jgh-open-issue="${esc(st.key)}" data-jgh-summary="${esc(st.summary)}">${esc(st.key)}</button>
                        <span style="color:var(--fg)">${esc(st.summary)}</span>
                        ${st.status ? `<span class="jgh-pill">${esc(st.status)}</span>` : ''}
                        <span class="jgh-pill" style="margin-left:auto">${st.branches.length} branch(es) &bull; ${st.pendingPrs.length} open PR(s) &bull; ${st.mergeCount} merge(s)</span>
                      </div>
                      ${
                        st.branches.length
                          ? st.branches
                              .map(
                                (b) => `
                                  <div class="jgh-row">
                                    <div class="jgh-row-left">
                                      <span class="jgh-mono">${esc(b.shortName || b.name)}</span>
                                      ${renderBranchScopePills(b)}
                                    </div>
                                    ${!b.isCurrent ? `<button type="button" class="jgh-mini-btn" data-jgh-checkout="${esc(b.shortName || b.name)}">Checkout</button>` : ''}
                                  </div>
                                `,
                              )
                              .join('')
                          : `<div style="font-size:11.5px;color:var(--fg-dim)">No branches linked to ${esc(st.key)}.</div>`
                      }
                    </div>
                  `,
                )
                .join('')}
            </div>
          `
          : '';

        const pendingPrsHtml = ov.pendingPrs.length
          ? ov.pendingPrs
              .map(
                (pr) => `
                  <div class="jgh-row">
                    <div class="jgh-row-left">
                      <span class="jgh-pill ${pr.isDraft ? 'draft' : 'open'}">${pr.isDraft ? 'DRAFT' : 'OPEN'}</span>
                      <strong>#${pr.number}</strong>
                      <span>${esc(pr.title)}</span>
                      <span class="jgh-mono" style="color:var(--fg-dim)">(${esc(pr.baseRefName)} &larr; ${esc(pr.headRefName)})</span>
                      ${pr.forKey && pr.forKey !== ov.key ? `<span class="jgh-pill">${esc(pr.forKey)}</span>` : ''}
                      ${pr.reviewDecision ? `<span class="jgh-pill ${pr.reviewDecision === 'APPROVED' ? 'open' : pr.reviewDecision === 'CHANGES_REQUESTED' ? 'changes' : ''}">${esc(pr.reviewDecision)}</span>` : ''}
                    </div>
                    <div style="display:flex;gap:5px">
                      <button type="button" class="jgh-mini-btn primary" data-jgh-view-pr="${pr.number}" data-jgh-pr-title="${esc(pr.title)}">View PR</button>
                      ${pr.url ? `<button type="button" class="jgh-mini-btn" data-jgh-open-url="${esc(pr.url)}">GitHub ↗</button>` : ''}
                    </div>
                  </div>
                `,
              )
              .join('')
          : `<div style="font-size:12px;color:var(--fg-dim)">No pending Pull Requests for ${esc(ov.key)}.</div>`;

        const gitMergesHtml =
          ov.merges.length > 0
            ? `
              <details>
                <summary style="cursor:pointer;font-size:12px;font-weight:600;color:var(--fg-muted)">
                  Git Merges for ${esc(ov.key)} (${ov.merges.length})
                </summary>
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
                  ${ov.merges
                    .map(
                      (m) => `
                        <div class="jgh-row">
                          <div class="jgh-row-left">
                            <span class="jgh-pill merged">MERGE</span>
                            <span class="jgh-mono">[${esc(m.shortHash)}]</span>
                            <span>${esc(m.subject)}</span>
                            <span style="font-size:11px;color:var(--fg-dim)">${esc(m.author)} &bull; ${esc(m.date)}</span>
                          </div>
                        </div>
                      `,
                    )
                    .join('')}
                </div>
              </details>
            `
            : '';

        const mergedPrsHtml =
          ov.mergedPrs.length > 0
            ? `
              <details>
                <summary style="cursor:pointer;font-size:12px;font-weight:600;color:var(--fg-muted)">
                  Merged Pull Requests (${ov.mergedPrs.length})
                </summary>
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
                  ${ov.mergedPrs
                    .map(
                      (pr) => `
                        <div class="jgh-row">
                          <div class="jgh-row-left">
                            <span class="jgh-pill merged">MERGED PR</span>
                            <strong>#${pr.number}</strong>
                            <span>${esc(pr.title)}</span>
                            <span style="font-size:11px;color:var(--fg-dim)">by ${esc(pr.author)}</span>
                          </div>
                          <div style="display:flex;gap:5px">
                            <button type="button" class="jgh-mini-btn" data-jgh-view-pr="${pr.number}" data-jgh-pr-title="${esc(pr.title)}">View PR</button>
                            ${pr.url ? `<button type="button" class="jgh-mini-btn" data-jgh-open-url="${esc(pr.url)}">GitHub ↗</button>` : ''}
                          </div>
                        </div>
                      `,
                    )
                    .join('')}
                </div>
              </details>
            `
            : '';

        const mergesListHtml = `${gitMergesHtml}${mergedPrsHtml}`;

        container.innerHTML = `
          <div class="jgh-card">
            <div class="jgh-card-header">
              <span class="jgh-header-title">
                ${ctx.ui.iconSvg('gitBranch', 14)}
                <span>Git &amp; GitHub Intelligence</span>
                ${ov.repo ? `<span class="jgh-pill">${esc(ov.repo.slug)}</span>` : ''}
                <span class="jgh-pill">${esc(ov.githubSource)}</span>
              </span>
              <div class="jgh-header-actions">
                <button type="button" class="jgh-mini-btn primary" id="jgh-btn-create-pr">+ Create PR</button>
                <button type="button" class="jgh-mini-btn" id="jgh-btn-refresh">Refresh</button>
              </div>
            </div>

            <div class="jgh-card-body">
              <div class="jgh-kpis">
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num accent">${ov.mainBranches.length}</span>
                  <span class="jgh-kpi-label">Task Branches</span>
                </div>
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num ${ov.pendingPrs.length > 0 ? 'warn' : ''}">${ov.pendingPrs.length}</span>
                  <span class="jgh-kpi-label">Pending PRs</span>
                </div>
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num ${ov.mergeCount > 0 ? 'ok' : ''}">${ov.mergeCount}</span>
                  <span class="jgh-kpi-label">Total Merges</span>
                </div>
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num">${ov.subtaskLinks.length}</span>
                  <span class="jgh-kpi-label">Sub-Jiras</span>
                </div>
              </div>

              ${ov.githubWarning ? `<div class="jgh-warn-banner">${esc(ov.githubWarning)}</div>` : ''}

              <div class="jgh-subsec">
                <div class="jgh-subsec-title">Branches for ${esc(ov.key)}</div>
                ${mainBranchesHtml}
              </div>

              ${subtasksHtml}

              <div class="jgh-subsec">
                <div class="jgh-subsec-title">Pending Pull Requests (${ov.pendingPrs.length})</div>
                ${pendingPrsHtml}
              </div>

              ${mergesListHtml}
            </div>
          </div>
        `;

        container.querySelector('#jgh-btn-refresh')?.addEventListener('click', () => void load(true));
        container.querySelector('#jgh-btn-create-pr')?.addEventListener('click', () => {
          openCreatePrModal(ov, () => void load(true));
        });
        container.querySelectorAll('[data-jgh-view-pr]').forEach((btn) => {
          btn.addEventListener('click', () => {
            openPrViewerTab(Number(btn.dataset.jghViewPr), btn.dataset.jghPrTitle || '');
          });
        });
        container.querySelectorAll('[data-jgh-open-url]').forEach((btn) => {
          btn.addEventListener('click', () => {
            void ctx.api.fetch('/open-url', { method: 'POST', body: JSON.stringify({ url: btn.dataset.jghOpenUrl }) });
          });
        });
        container.querySelectorAll('[data-jgh-checkout]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              const res = await ctx.api.fetch('/branch/checkout', {
                method: 'POST',
                body: JSON.stringify({ branch: btn.dataset.jghCheckout }),
              });
              if (res.ok === false) throw new Error(res.error || 'Checkout failed');
              ctx.ui.notify(`Switched to branch ${btn.dataset.jghCheckout}`);
              ctx.host.git.refresh();
              ctx.host.git.onWorkspaceMutated();
              void load();
            } catch (err) {
              ctx.ui.notify(`Checkout failed: ${err.message}`);
            }
          });
        });
        container.querySelectorAll('[data-jgh-open-issue]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const k = btn.dataset.jghOpenIssue;
            const sum = btn.dataset.jghSummary || '';
            if (openIssueFn) openIssueFn(k, sum);
            else ctx.getPluginService('jira')?.openIssue?.(k, sum);
          });
        });
      } catch (err) {
        container.innerHTML = `
          <div class="jgh-card">
            <div class="jgh-card-header">
              <span class="jgh-header-title">${ctx.ui.iconSvg('gitBranch', 14)} Git &amp; GitHub Intelligence</span>
              <button type="button" class="jgh-mini-btn" id="jgh-btn-retry">Retry</button>
            </div>
            <div class="jgh-card-body">
              <div class="jgh-warn-banner">${esc(err.message)}</div>
            </div>
          </div>
        `;
        container.querySelector('#jgh-btn-retry')?.addEventListener('click', () => void load());
      }
    };
    void load();
  };

  // Contribute automatically inside EVERY Jira Issue View via Extension Slot!
  ctx.extensions.contributeToSlot('jira:issue-detail', (slotContainer, payload) => {
    const p = payload || {};
    if (!p.key) return;
    renderIssueBridgeCard(slotContainer, p.key, p.openIssue);
  });
}

export function deactivate() {
  // Eddy cleans up slot contributors, view tabs, and styles automatically
}
