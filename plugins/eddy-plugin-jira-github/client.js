// Frontend ESM entry for Jira × Git & GitHub Intelligence (depends on plugin "jira")
// Self-contained i18n engine (independent of Eddy Editor core i18n).

const JGH_STRINGS = {
  'pt-BR': {
    pluginTitle: 'Git & GitHub Intelligence',
    noDiff: 'Nenhum diff disponível.',
    loadingPr: 'Carregando Pull Request #{number}...',
    noReviews: 'Nenhuma revisão enviada ainda.',
    by: 'por',
    filesCount: '{count} arquivo(s)',
    openOnGitHub: 'Abrir no GitHub',
    description: 'Descrição',
    reviews: 'Revisões ({count})',
    changedFiles: 'Arquivos Alterados ({count})',
    noFilesListed: 'Nenhum arquivo listado.',
    unifiedDiff: 'Diff Unificado',
    failedLoadPr: 'Falha ao carregar PR #{number}: {error}',
    createPrTitle: 'Criar Pull Request para {key}',
    prTitle: 'Título do PR',
    headBranch: 'Branch de origem (head)',
    baseBranch: 'Branch de destino (base)',
    createAsDraft: 'Criar como Rascunho (Draft Pull Request)',
    descriptionMd: 'Descrição (Markdown)',
    openInBrowser: 'Abrir no Navegador ↗',
    cancel: 'Cancelar',
    createPrBtn: 'Criar Pull Request',
    creatingPr: 'Criando...',
    prTitleRequired: 'Título, branch de origem e branch de destino são obrigatórios.',
    prCreatedOk: 'PR #{number} criado com sucesso!',
    loadingOverview: 'Carregando branches, Sub-Jiras, PRs e merges...',
    current: 'atual',
    local: 'local',
    remote: 'remota',
    checkout: 'Checkout',
    noBranchesLinked: 'Nenhuma branch vinculada a {key}.',
    subJirasTitle: 'Sub-Jiras ({count})',
    noPendingPrs: 'Nenhum Pull Request pendente para {key}.',
    viewPr: 'Ver PR',
    gitMergesTitle: 'Merges no Git para {key} ({count})',
    mergedPrsTitle: 'Pull Requests Mergeados ({count})',
    createPrShort: '+ Criar PR',
    refresh: 'Atualizar',
    retry: 'Tentar novamente',
    taskBranches: 'Branches da Task',
    pendingPrs: 'PRs Pendentes',
    totalMerges: 'Total de Merges',
    subJiras: 'Sub-Jiras',
    branchesFor: 'Branches de {key}',
    pendingPrsSection: 'Pull Requests Pendentes ({count})',
    switchedBranch: 'Alternado para a branch {branch}',
    checkoutFailed: 'Falha no checkout: {error}',
    // PR & Review states
    state_OPEN: 'Aberto',
    state_DRAFT: 'Rascunho',
    state_MERGED: 'Mergeado',
    state_CLOSED: 'Fechado',
    review_APPROVED: 'Aprovado',
    review_CHANGES_REQUESTED: 'Alterações Solicitadas',
    review_CHANGES_REQUESTED_RESOLVED: 'Alterações Solicitadas • Resolvido',
    review_COMMENTED: 'Comentado',
    review_DISMISSED: 'Dispensado',
    review_PENDING: 'Pendente',
    review_REVIEW_REQUIRED: 'Revisão Necessária',
  },
  en: {
    pluginTitle: 'Git & GitHub Intelligence',
    noDiff: 'No diff available.',
    loadingPr: 'Loading Pull Request #{number}...',
    noReviews: 'No reviews submitted yet.',
    by: 'by',
    filesCount: '{count} file(s)',
    openOnGitHub: 'Open on GitHub',
    description: 'Description',
    reviews: 'Reviews ({count})',
    changedFiles: 'Changed Files ({count})',
    noFilesListed: 'No files listed.',
    unifiedDiff: 'Unified Diff',
    failedLoadPr: 'Failed to load PR #{number}: {error}',
    createPrTitle: 'Create Pull Request for {key}',
    prTitle: 'PR Title',
    headBranch: 'Head Branch (source)',
    baseBranch: 'Base Branch (target)',
    createAsDraft: 'Create as Draft Pull Request',
    descriptionMd: 'Description (Markdown)',
    openInBrowser: 'Open in Browser ↗',
    cancel: 'Cancel',
    createPrBtn: 'Create Pull Request',
    creatingPr: 'Creating...',
    prTitleRequired: 'Title, head branch, and base branch are required.',
    prCreatedOk: 'PR #{number} created successfully!',
    loadingOverview: 'Loading branches, Sub-Jiras, PRs & merges...',
    current: 'current',
    local: 'local',
    remote: 'remote',
    checkout: 'Checkout',
    noBranchesLinked: 'No branches linked to {key}.',
    subJirasTitle: 'Sub-Jiras ({count})',
    noPendingPrs: 'No pending Pull Requests for {key}.',
    viewPr: 'View PR',
    gitMergesTitle: 'Git Merges for {key} ({count})',
    mergedPrsTitle: 'Merged Pull Requests ({count})',
    createPrShort: '+ Create PR',
    refresh: 'Refresh',
    retry: 'Retry',
    taskBranches: 'Task Branches',
    pendingPrs: 'Pending PRs',
    totalMerges: 'Total Merges',
    subJiras: 'Sub-Jiras',
    branchesFor: 'Branches for {key}',
    pendingPrsSection: 'Pending Pull Requests ({count})',
    switchedBranch: 'Switched to branch {branch}',
    checkoutFailed: 'Checkout failed: {error}',
    // PR & Review states
    state_OPEN: 'Open',
    state_DRAFT: 'Draft',
    state_MERGED: 'Merged',
    state_CLOSED: 'Closed',
    review_APPROVED: 'Approved',
    review_CHANGES_REQUESTED: 'Changes Requested',
    review_CHANGES_REQUESTED_RESOLVED: 'Changes Requested • Resolved',
    review_COMMENTED: 'Commented',
    review_DISMISSED: 'Dismissed',
    review_PENDING: 'Pending',
    review_REVIEW_REQUIRED: 'Review Required',
  },
};

function createTranslator(lang) {
  const dict = JGH_STRINGS[lang === 'en' ? 'en' : 'pt-BR'] || JGH_STRINGS['pt-BR'];
  return (key, vars) => {
    let text = dict[key] ?? JGH_STRINGS.en[key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v ?? ''));
      }
    }
    return text;
  };
}

function formatReviewLabel(t, state, resolved) {
  const st = String(state || '').toUpperCase();
  if (st === 'CHANGES_REQUESTED' && resolved) {
    return t('review_CHANGES_REQUESTED_RESOLVED');
  }
  const key = `review_${st}`;
  const translated = t(key);
  return translated === key ? st : translated;
}

function formatPrStateLabel(t, state, isDraft) {
  if (isDraft) return t('state_DRAFT');
  const st = String(state || 'OPEN').toUpperCase();
  const key = `state_${st}`;
  const translated = t(key);
  return translated === key ? st : translated;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderColoredDiff(diffText, t) {
  if (!diffText || !diffText.trim()) return `<span style="color:var(--fg-dim)">${esc(t('noDiff'))}</span>`;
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
  let currentLang = 'pt-BR';

  const openPrViewerTab = (prNumber, titleHint) => {
    const tInit = createTranslator(currentLang);
    const viewHandle = ctx.ui.openViewTab({
      id: `pr:${prNumber}`,
      title: `PR #${prNumber}${titleHint ? `: ${titleHint}` : ''}`,
      icon: 'gitBranch',
      render: (container) => {
        container.innerHTML = `<div class="jgh-pr-view"><div style="color:var(--fg-muted)">${esc(tInit('loadingPr', { number: prNumber }))}</div></div>`;
        void ctx.api
          .fetch(`/pr/${prNumber}`)
          .then((pr) => {
            if (pr.language) currentLang = pr.language;
            const t = createTranslator(currentLang);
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

            const threadsHtml = (pr.reviewThreads || []).length
              ? `
                <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px">
                  ${(pr.reviewThreads || [])
                    .map(
                      (th) => `
                        <div style="border:1px solid var(--border);border-radius:7px;background:var(--bg-editor);overflow:hidden">
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-bottom:1px solid var(--border);background:rgba(97,175,239,0.04);font-size:11.5px">
                            <span class="jgh-mono">${esc(th.path)}${th.line ? `:${th.line}` : ''}</span>
                            <span class="jgh-pill ${th.isResolved ? 'resolved' : 'changes'}">${esc(th.isResolved ? (currentLang === 'en' ? 'Resolved' : 'Resolvido') : currentLang === 'en' ? 'Open' : 'Aberto')}</span>
                          </div>
                          <div style="padding:8px 10px;display:flex;flex-direction:column;gap:8px">
                            ${(th.comments || [])
                              .map(
                                (c) => `
                                  <div style="font-size:12px">
                                    <div style="display:flex;align-items:center;gap:6px;margin-bottom:3px">
                                      <strong>${esc(c.author)}</strong>
                                      ${c.createdAt ? `<span style="font-size:11px;color:var(--fg-dim)">${esc(c.createdAt)}</span>` : ''}
                                    </div>
                                    <div style="color:var(--fg-muted)">${ctx.ui.renderMarkdown(c.body || '')}</div>
                                  </div>
                                `,
                              )
                              .join('')}
                          </div>
                        </div>
                      `,
                    )
                    .join('')}
                </div>
              `
              : '';

            const reviewsHtml = (pr.reviews || []).length
              ? (pr.reviews || [])
                  .map((rv) => {
                    const pillCls =
                      rv.state === 'APPROVED'
                        ? 'open'
                        : rv.state === 'CHANGES_REQUESTED'
                          ? rv.resolved
                            ? 'resolved'
                            : 'changes'
                          : '';
                    const label = formatReviewLabel(t, rv.state, rv.resolved);
                    return `
                      <div class="jgh-row" style="flex-direction:column;align-items:stretch;gap:6px">
                        <div class="jgh-row-left">
                          <strong>${esc(rv.author)}</strong>
                          <span class="jgh-pill ${pillCls}">${esc(label)}</span>
                        </div>
                        ${rv.body ? `<div style="font-size:12px;color:var(--fg-muted)">${ctx.ui.renderMarkdown(rv.body)}</div>` : ''}
                      </div>
                    `;
                  })
                  .join('') + threadsHtml
              : threadsHtml || `<div style="font-size:12px;color:var(--fg-dim)">${esc(t('noReviews'))}</div>`;

            container.innerHTML = `
              <div class="jgh-pr-view">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                      <span class="jgh-pill ${stateClass}">${esc(formatPrStateLabel(t, pr.state, pr.isDraft))}</span>
                      <span class="jgh-mono">#${pr.number}</span>
                      <span style="font-size:12px;color:var(--fg-muted)">${esc(t('by'))} <strong>${esc(pr.author)}</strong></span>
                    </div>
                    <h2 style="margin:6px 0 4px;font-size:19px">${esc(pr.title)}</h2>
                    <div class="jgh-mono" style="color:var(--fg-muted)">${esc(pr.baseRefName)} &larr; ${esc(pr.headRefName)} &bull; ${esc(t('filesCount', { count: pr.changedFiles }))} (<span style="color:#4ade80">+${pr.additions}</span> / <span style="color:#f87171">-${pr.deletions}</span>)</div>
                  </div>
                  ${pr.url ? `<button type="button" class="btn btn-primary" id="jgh-pr-open-web">${ctx.ui.iconSvg('externalLink', 13)} ${esc(t('openOnGitHub'))}</button>` : ''}
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">${esc(t('description'))}</div>
                  <div class="jgh-card-body">${ctx.ui.renderMarkdown(pr.body || '')}</div>
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">${esc(t('reviews', { count: (pr.reviews || []).length }))}</div>
                  <div class="jgh-card-body">${reviewsHtml}</div>
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">${esc(t('changedFiles', { count: (pr.files || []).length }))}</div>
                  <div class="jgh-card-body">${filesHtml || `<div style="color:var(--fg-dim)">${esc(t('noFilesListed'))}</div>`}</div>
                </div>

                <div class="jgh-card">
                  <div class="jgh-card-header">${esc(t('unifiedDiff'))}</div>
                  <div class="jgh-card-body">
                    <pre class="jgh-diff-pre">${renderColoredDiff(pr.diff, t)}</pre>
                  </div>
                </div>
              </div>
            `;

            container.querySelector('#jgh-pr-open-web')?.addEventListener('click', () => {
              void ctx.api.fetch('/open-url', { method: 'POST', body: JSON.stringify({ url: pr.url }) });
            });
          })
          .catch((err) => {
            const t = createTranslator(currentLang);
            container.innerHTML = `<div class="jgh-pr-view"><div class="jgh-warn-banner">${esc(t('failedLoadPr', { number: prNumber, error: err.message }))}</div></div>`;
          });
      },
    });
  };

  const openCreatePrModal = (overview, onCreated) => {
    const t = createTranslator(overview.language || currentLang);
    const backdrop = ctx.ui.getModalBackdrop();
    const defaultHead = overview.mainBranches.find((b) => !b.isRemote)?.name || overview.currentBranch || '';
    const defaultBase = overview.defaultBaseBranch || 'main';
    const defaultTitle = `[${overview.key}] ${overview.summary || ''}`.trim();
    const defaultBody = `## Jira Task\n- **Key:** ${overview.key}${overview.issueUrl ? ` (${overview.issueUrl})` : ''}\n- **Summary:** ${overview.summary || ''}\n\n## Changes\n- `;

    backdrop.innerHTML = `
      <div class="modal-card" style="width:min(580px, 92vw)">
        <div class="modal-header">
          <span>${esc(t('createPrTitle', { key: overview.key }))}</span>
          <button type="button" class="icon-btn" id="jgh-m-close">✕</button>
        </div>
        <div class="modal-body">
          <div class="form-grid">
            <div class="form-field full">
              <label>${esc(t('prTitle'))}</label>
              <input type="text" id="jgh-pr-title" value="${esc(defaultTitle)}" />
            </div>
            <div class="form-field">
              <label>${esc(t('headBranch'))}</label>
              <input type="text" id="jgh-pr-head" value="${esc(defaultHead)}" />
            </div>
            <div class="form-field">
              <label>${esc(t('baseBranch'))}</label>
              <input type="text" id="jgh-pr-base" value="${esc(defaultBase)}" />
            </div>
            <label class="checkbox-row full">
              <input type="checkbox" id="jgh-pr-draft" />
              <span>${esc(t('createAsDraft'))}</span>
            </label>
            <div class="form-field full">
              <label>${esc(t('descriptionMd'))}</label>
              <textarea id="jgh-pr-body" style="min-height:130px">${esc(defaultBody)}</textarea>
            </div>
          </div>
          <div id="jgh-pr-err" style="margin-top:8px;font-size:12px;color:#f87171"></div>
        </div>
        <div class="modal-footer">
          ${overview.createPrWebUrl ? `<button type="button" class="btn" id="jgh-pr-web-fallback">${esc(t('openInBrowser'))}</button>` : '<span></span>'}
          <div style="display:flex;gap:8px">
            <button type="button" class="btn" id="jgh-m-cancel">${esc(t('cancel'))}</button>
            <button type="button" class="btn btn-primary" id="jgh-m-submit">${esc(t('createPrBtn'))}</button>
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
    });
    backdrop.querySelector('#jgh-m-submit')?.addEventListener('click', async () => {
      const title = backdrop.querySelector('#jgh-pr-title')?.value?.trim() || '';
      const head = backdrop.querySelector('#jgh-pr-head')?.value?.trim() || '';
      const base = backdrop.querySelector('#jgh-pr-base')?.value?.trim() || '';
      const body = backdrop.querySelector('#jgh-pr-body')?.value || '';
      const draft = Boolean(backdrop.querySelector('#jgh-pr-draft')?.checked);
      const errEl = backdrop.querySelector('#jgh-pr-err');
      const submitBtn = backdrop.querySelector('#jgh-m-submit');
      if (!title || !head || !base) {
        if (errEl) errEl.textContent = t('prTitleRequired');
        return;
      }
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = t('creatingPr');
      }
      try {
        const res = await ctx.api.fetch('/pr/create', {
          method: 'POST',
          body: JSON.stringify({ title, head, base, body, draft }),
        });
        close();
        ctx.ui.notify(t('prCreatedOk', { number: res.number || '' }));
        onCreated?.();
      } catch (err) {
        if (errEl) errEl.textContent = err.message;
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = t('createPrBtn');
        }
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
        if (ov.language) currentLang = ov.language;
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
      const tInit = createTranslator(currentLang);
      if (force || !overviewCache.has(k)) {
        container.innerHTML = `
          <div class="jgh-card">
            <div class="jgh-card-header">
              <span class="jgh-header-title">${ctx.ui.iconSvg('gitBranch', 14)} ${esc(tInit('pluginTitle'))}</span>
              <span style="font-size:11px;color:var(--fg-dim)">${esc(tInit('loadingOverview'))}</span>
            </div>
          </div>
        `;
      }
      try {
        const ov = await fetchOverviewCached(k, force);
        const t = createTranslator(ov.language || currentLang);

        const renderBranchScopePills = (b) => {
          const hasLocal = typeof b.hasLocal === 'boolean' ? b.hasLocal : !b.isRemote;
          const hasRemote = typeof b.hasRemote === 'boolean' ? b.hasRemote : Boolean(b.isRemote);
          const remoteTitle = (b.remotes && b.remotes.length ? b.remotes : ['origin']).join(', ');
          return (
            (b.isCurrent ? `<span class="jgh-pill current">${esc(t('current'))}</span>` : '') +
            (hasLocal ? `<span class="jgh-pill">${esc(t('local'))}</span>` : '') +
            (hasRemote ? `<span class="jgh-pill" title="Remote: ${esc(remoteTitle)}">${esc(t('remote'))}</span>` : '')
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
                    ${!b.isCurrent ? `<button type="button" class="jgh-mini-btn" data-jgh-checkout="${esc(b.shortName || b.name)}">${esc(t('checkout'))}</button>` : ''}
                  </div>
                `,
              )
              .join('')
          : `<div style="font-size:12px;color:var(--fg-dim)">${esc(t('noBranchesLinked', { key: ov.key }))}</div>`;

        const subtasksHtml = ov.subtaskLinks.length
          ? `
            <div class="jgh-subsec">
              <div class="jgh-subsec-title">${esc(t('subJirasTitle', { count: ov.subtaskLinks.length }))}</div>
              ${ov.subtaskLinks
                .map(
                  (st) => `
                    <div class="jgh-subtask-block">
                      <div class="jgh-subtask-head">
                        <button type="button" class="jgh-link-btn" data-jgh-open-issue="${esc(st.key)}" data-jgh-summary="${esc(st.summary)}">
                          <strong>${esc(st.key)}</strong> &mdash; ${esc(st.summary)}
                        </button>
                        ${st.status ? `<span class="jgh-pill">${esc(st.status)}</span>` : ''}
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
                                    ${!b.isCurrent ? `<button type="button" class="jgh-mini-btn" data-jgh-checkout="${esc(b.shortName || b.name)}">${esc(t('checkout'))}</button>` : ''}
                                  </div>
                                `,
                              )
                              .join('')
                          : `<div style="font-size:11.5px;color:var(--fg-dim)">${esc(t('noBranchesLinked', { key: st.key }))}</div>`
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
                      <span class="jgh-pill ${pr.isDraft ? 'draft' : 'open'}">${esc(formatPrStateLabel(t, 'OPEN', pr.isDraft))}</span>
                      <strong>#${pr.number}</strong>
                      <span>${esc(pr.title)}</span>
                      <span class="jgh-mono" style="color:var(--fg-dim)">(${esc(pr.baseRefName)} &larr; ${esc(pr.headRefName)})</span>
                      ${pr.forKey && pr.forKey !== ov.key ? `<span class="jgh-pill">${esc(pr.forKey)}</span>` : ''}
                      ${pr.reviewDecision ? `<span class="jgh-pill ${pr.reviewDecision === 'APPROVED' ? 'open' : pr.reviewDecision === 'CHANGES_REQUESTED' ? 'changes' : ''}">${esc(formatReviewLabel(t, pr.reviewDecision, false))}</span>` : ''}
                    </div>
                    <div style="display:flex;gap:5px">
                      <button type="button" class="jgh-mini-btn primary" data-jgh-view-pr="${pr.number}" data-jgh-pr-title="${esc(pr.title)}">${esc(t('viewPr'))}</button>
                      ${pr.url ? `<button type="button" class="jgh-mini-btn" data-jgh-open-url="${esc(pr.url)}">GitHub ↗</button>` : ''}
                    </div>
                  </div>
                `,
              )
              .join('')
          : `<div style="font-size:12px;color:var(--fg-dim)">${esc(t('noPendingPrs', { key: ov.key }))}</div>`;

        const gitMergesHtml =
          ov.merges.length > 0
            ? `
              <details>
                <summary style="cursor:pointer;font-size:12px;font-weight:600;color:var(--fg-muted)">
                  ${esc(t('gitMergesTitle', { key: ov.key, count: ov.merges.length }))}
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
                  ${esc(t('mergedPrsTitle', { count: ov.mergedPrs.length }))}
                </summary>
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
                  ${ov.mergedPrs
                    .map(
                      (pr) => `
                        <div class="jgh-row">
                          <div class="jgh-row-left">
                            <span class="jgh-pill merged">${esc(t('state_MERGED'))}</span>
                            <strong>#${pr.number}</strong>
                            <span>${esc(pr.title)}</span>
                            <span style="font-size:11px;color:var(--fg-dim)">${esc(t('by'))} ${esc(pr.author)}</span>
                          </div>
                          <div style="display:flex;gap:5px">
                            <button type="button" class="jgh-mini-btn" data-jgh-view-pr="${pr.number}" data-jgh-pr-title="${esc(pr.title)}">${esc(t('viewPr'))}</button>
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
                <span>${esc(t('pluginTitle'))}</span>
                ${ov.repo ? `<span class="jgh-pill">${esc(ov.repo.slug)}</span>` : ''}
                <span class="jgh-pill">${esc(ov.githubSource)}</span>
              </span>
              <div class="jgh-header-actions">
                <button type="button" class="jgh-mini-btn primary" id="jgh-btn-create-pr">${esc(t('createPrShort'))}</button>
                <button type="button" class="jgh-mini-btn" id="jgh-btn-refresh">${esc(t('refresh'))}</button>
              </div>
            </div>

            <div class="jgh-card-body">
              <div class="jgh-kpis">
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num accent">${ov.mainBranches.length}</span>
                  <span class="jgh-kpi-label">${esc(t('taskBranches'))}</span>
                </div>
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num ${ov.pendingPrs.length > 0 ? 'warn' : ''}">${ov.pendingPrs.length}</span>
                  <span class="jgh-kpi-label">${esc(t('pendingPrs'))}</span>
                </div>
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num ${ov.mergeCount > 0 ? 'ok' : ''}">${ov.mergeCount}</span>
                  <span class="jgh-kpi-label">${esc(t('totalMerges'))}</span>
                </div>
                <div class="jgh-kpi">
                  <span class="jgh-kpi-num">${ov.subtaskLinks.length}</span>
                  <span class="jgh-kpi-label">${esc(t('subJiras'))}</span>
                </div>
              </div>

              ${ov.githubWarning ? `<div class="jgh-warn-banner">${esc(ov.githubWarning)}</div>` : ''}

              <div class="jgh-subsec">
                <div class="jgh-subsec-title">${esc(t('branchesFor', { key: ov.key }))}</div>
                ${mainBranchesHtml}
              </div>

              ${subtasksHtml}

              <div class="jgh-subsec">
                <div class="jgh-subsec-title">${esc(t('pendingPrsSection', { count: ov.pendingPrs.length }))}</div>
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
              ctx.ui.notify(t('switchedBranch', { branch: btn.dataset.jghCheckout }));
              ctx.host.git.refresh();
              ctx.host.git.onWorkspaceMutated();
              void load();
            } catch (err) {
              ctx.ui.notify(t('checkoutFailed', { error: err.message }));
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
        const t = createTranslator(currentLang);
        container.innerHTML = `
          <div class="jgh-card">
            <div class="jgh-card-header">
              <span class="jgh-header-title">${ctx.ui.iconSvg('gitBranch', 14)} ${esc(t('pluginTitle'))}</span>
              <button type="button" class="jgh-mini-btn" id="jgh-btn-retry">${esc(t('retry'))}</button>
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
