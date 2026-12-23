function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function activate(ctx) {
  let status = null;
  let components = [];
  let filterText = '';
  let rootEl = null;

  function buildPreviewUrl(relPath, propsObj, theme) {
    const token =
      sessionStorage.getItem('eddy_token') ||
      new URLSearchParams(window.location.search).get('token') ||
      '';
    const params = new URLSearchParams({
      file: relPath,
      theme: theme || 'dark',
      props: JSON.stringify(propsObj || {}),
    });
    if (token) params.set('token', token);
    return `/api/plugins/run/eddy-react/preview-html?${params.toString()}`;
  }

  function openLivePreview(comp) {
    const relPath = typeof comp === 'string' ? comp : comp.relPath;
    const defaultProps = {};
    if (typeof comp === 'object' && Array.isArray(comp.props)) {
      for (const p of comp.props) {
        defaultProps[p.name] = p.defaultValue;
      }
    }

    let propsJson = JSON.stringify(defaultProps, null, 2);
    let viewport = 'desktop';
    let canvasTheme = 'dark';
    let propsOpen = true;

    ctx.ui.openViewTab({
      id: `react-preview:${relPath}`,
      title: `Preview: ${relPath.split('/').pop() || relPath}`,
      icon: 'code',
      render: (container) => {
        const draw = () => {
          let parsedProps = {};
          try {
            parsedProps = JSON.parse(propsJson || '{}');
          } catch {
            parsedProps = {};
          }
          const url = buildPreviewUrl(relPath, parsedProps, canvasTheme);
          const frameWidth = viewport === 'mobile' ? '375px' : viewport === 'tablet' ? '768px' : '100%';

          container.innerHTML = `
            <div class="ereact-preview-wrap">
              <div class="ereact-preview-bar">
                <div class="ereact-preview-left">
                  <strong>Live Preview: ${esc(relPath.split('/').pop())}</strong>
                  <span class="ereact-live-dot">● Auto-reload on save</span>
                </div>
                <div class="ereact-preview-controls">
                  <button class="ereact-btn ${viewport === 'mobile' ? 'active' : ''}" data-vp="mobile" title="Mobile 375px">📱</button>
                  <button class="ereact-btn ${viewport === 'tablet' ? 'active' : ''}" data-vp="tablet" title="Tablet 768px">▭</button>
                  <button class="ereact-btn ${viewport === 'desktop' ? 'active' : ''}" data-vp="desktop" title="Desktop 100%">🖥</button>
                  <button class="ereact-btn" id="ereact-theme-btn" title="Toggle Canvas Theme">${canvasTheme === 'dark' ? '🌙' : '☀'}</button>
                  <button class="ereact-btn" id="ereact-reload-btn" title="Reload Preview">↻</button>
                  <button class="ereact-btn primary" id="ereact-popup-btn">⬈ Popout Window</button>
                </div>
              </div>
              <div class="ereact-canvas-stage">
                <iframe class="ereact-iframe" id="ereact-iframe" style="width:${frameWidth}" src="${esc(url)}"></iframe>
              </div>
              <div class="ereact-props-panel ${propsOpen ? '' : 'collapsed'}">
                <div class="ereact-props-header">
                  <button class="ereact-props-toggle" id="ereact-props-toggle">${propsOpen ? '▾' : '▸'} PROPS &amp; MOCKS</button>
                  <div class="ereact-presets">
                    <button class="ereact-pill" data-preset="default">Default</button>
                    <button class="ereact-pill" data-preset="loading">Loading</button>
                    <button class="ereact-pill" data-preset="error">Error</button>
                    <button class="ereact-btn primary" id="ereact-apply-props">Apply</button>
                  </div>
                </div>
                ${
                  propsOpen
                    ? `<textarea class="ereact-props-editor" id="ereact-props-editor">${esc(propsJson)}</textarea>`
                    : ''
                }
              </div>
            </div>
          `;

          container.querySelectorAll('[data-vp]').forEach((btn) => {
            btn.addEventListener('click', () => {
              viewport = btn.dataset.vp;
              draw();
            });
          });
          container.querySelector('#ereact-theme-btn')?.addEventListener('click', () => {
            canvasTheme = canvasTheme === 'dark' ? 'light' : 'dark';
            draw();
          });
          container.querySelector('#ereact-reload-btn')?.addEventListener('click', () => draw());
          container.querySelector('#ereact-popup-btn')?.addEventListener('click', () => {
            window.open(url, `eddy-react-preview-${relPath}`, 'width=960,height=720,resizable=yes');
          });
          container.querySelector('#ereact-props-toggle')?.addEventListener('click', () => {
            propsOpen = !propsOpen;
            draw();
          });
          const editorEl = container.querySelector('#ereact-props-editor');
          editorEl?.addEventListener('input', () => {
            propsJson = editorEl.value;
          });
          container.querySelector('#ereact-apply-props')?.addEventListener('click', () => draw());
          container.querySelectorAll('[data-preset]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const p = btn.dataset.preset;
              if (p === 'default') propsJson = JSON.stringify(defaultProps, null, 2);
              else if (p === 'loading') propsJson = JSON.stringify({ ...defaultProps, loading: true, isLoading: true }, null, 2);
              else if (p === 'error') propsJson = JSON.stringify({ ...defaultProps, error: 'Simulated error state' }, null, 2);
              draw();
            });
          });
        };
        draw();
      },
    });
  }

  async function refresh() {
    try {
      const [st, comps] = await Promise.all([ctx.api.fetch('/status'), ctx.api.fetch('/components')]);
      if (st.ok) status = st;
      if (comps.ok) components = comps.components || [];
    } catch (err) {
      ctx.ui.notify(err.message || String(err));
    }
    render();
  }

  function render() {
    if (!rootEl) return;
    const filtered = components.filter((c) => !filterText || c.relPath.toLowerCase().includes(filterText));
    const routesJson = JSON.stringify(status?.mockRoutes || [], null, 2);
    const logs = status?.mockLogs || [];

    rootEl.innerHTML = `
      <div class="ereact-sb">
        <div class="ereact-card">
          <div class="ereact-section-hdr">
            <span>COMPONENTS (${filtered.length})</span>
            <button class="ereact-mini" id="ereact-refresh">↻</button>
          </div>
          <input type="text" id="ereact-filter" value="${esc(filterText)}" placeholder="Filter .tsx / .jsx components..." />
          <button class="ereact-btn" id="ereact-preview-active">▶ Preview Active Editor File</button>
          <div class="ereact-comp-list">
            ${
              filtered.length === 0
                ? '<div class="ereact-empty">No .tsx / .jsx components found.</div>'
                : filtered
                    .slice(0, 40)
                    .map(
                      (c) => `
                  <div class="ereact-comp-row" title="${esc(c.relPath)}">
                    <span class="ereact-comp-name">${esc(c.name)}</span>
                    <button class="ereact-mini primary" data-preview="${esc(c.relPath)}">▶</button>
                  </div>
                `,
                    )
                    .join('')
            }
          </div>
        </div>

        <div class="ereact-card">
          <div class="ereact-section-hdr">
            <span>FAKE API SERVER</span>
            <span class="ereact-badge ${status?.mockRunning ? 'on' : 'off'}">
              ${status?.mockRunning ? `Running :${status.mockPort}` : 'Stopped'}
            </span>
          </div>
          <div class="ereact-row">
            <select id="ereact-scenario" title="Mock Response Scenario">
              <option value="default" ${status?.scenario === 'default' ? 'selected' : ''}>Scenario: Success</option>
              <option value="empty" ${status?.scenario === 'empty' ? 'selected' : ''}>Scenario: Empty</option>
              <option value="error" ${status?.scenario === 'error' ? 'selected' : ''}>Scenario: Error 500</option>
            </select>
            <button class="ereact-btn" id="ereact-toggle-mock">${status?.mockRunning ? 'Stop' : 'Start'}</button>
          </div>
          <button class="ereact-btn primary full" id="ereact-launch-mockup">🚀 Launch Mockup in Browser</button>
          <details>
            <summary class="ereact-summary">Routes JSON (${(status?.mockRoutes || []).length})</summary>
            <textarea id="ereact-routes" class="ereact-routes">${esc(routesJson)}</textarea>
            <button class="ereact-btn full" id="ereact-save-routes">Save Routes</button>
          </details>
          ${
            logs.length > 0
              ? `
            <details open>
              <summary class="ereact-summary">Request Log (${logs.length})</summary>
              <div class="ereact-logs">
                ${logs.slice(0, 8).map((l) => `<div class="ereact-log-row"><span>${esc(l.method)} ${esc(l.path)}</span><strong>${l.status}</strong></div>`).join('')}
              </div>
            </details>
          `
              : ''
          }
        </div>
      </div>
    `;

    rootEl.querySelector('#ereact-refresh')?.addEventListener('click', () => void refresh());
    rootEl.querySelector('#ereact-filter')?.addEventListener('input', (e) => {
      filterText = e.target.value.trim().toLowerCase();
      render();
    });
    rootEl.querySelector('#ereact-preview-active')?.addEventListener('click', () => {
      const active = ctx.editor.getActiveFile();
      if (!active || !/\.(tsx|jsx)$/i.test(active.path)) {
        ctx.ui.notify('Open a .tsx or .jsx file in the editor first.');
        return;
      }
      const match = components.find((c) => c.relPath === active.path);
      openLivePreview(match || active.path);
    });
    rootEl.querySelectorAll('[data-preview]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const match = components.find((c) => c.relPath === btn.dataset.preview);
        if (match) openLivePreview(match);
      });
    });
    rootEl.querySelector('#ereact-scenario')?.addEventListener('change', async (e) => {
      await ctx.api.fetch('/mock/routes', {
        method: 'POST',
        body: JSON.stringify({ scenario: e.target.value }),
      });
      void refresh();
    });
    rootEl.querySelector('#ereact-toggle-mock')?.addEventListener('click', async () => {
      const ep = status?.mockRunning ? '/mock/stop' : '/mock/start';
      const res = await ctx.api.fetch(ep, { method: 'POST', body: '{}' });
      if (!res.ok) ctx.ui.notify(res.error);
      void refresh();
    });
    rootEl.querySelector('#ereact-launch-mockup')?.addEventListener('click', async () => {
      const res = await ctx.api.fetch('/mockup/launch', { method: 'POST', body: '{}' });
      ctx.ui.notify(res.ok ? `Opened ${res.appUrl} (Fake API: ${res.mockUrl})` : res.error);
      void refresh();
    });
    rootEl.querySelector('#ereact-save-routes')?.addEventListener('click', async () => {
      try {
        const parsed = JSON.parse(rootEl.querySelector('#ereact-routes').value);
        const res = await ctx.api.fetch('/mock/routes', {
          method: 'POST',
          body: JSON.stringify({ routes: parsed }),
        });
        ctx.ui.notify(res.ok ? 'Fake API routes saved to .eddy/react-mocks.json' : res.error);
        void refresh();
      } catch (err) {
        ctx.ui.notify(`Invalid JSON: ${err.message}`);
      }
    });
  }

  ctx.ui.registerSidebarTab({
    id: 'react',
    title: 'React',
    icon: 'code',
    render: (container) => {
      rootEl = container;
      void refresh();
    },
  });
}
