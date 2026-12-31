import type {
  EddyConfig,
  InstalledPluginInfo,
  PluginScaffoldTemplate,
  PluginScope,
  PluginsOverviewResponse,
} from '../../shared/types.js';
import type { SettingsTab } from '../components/SettingsModal.js';
import { iconSvg, renderIconOrGlyph } from '../icons.js';
import { pluginClient } from './pluginClient.js';
import type { PluginHost } from './pluginHost.js';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface PluginsSettingsTabContext {
  host: PluginHost;
  onNotify: (msg: string) => void;
  onJumpToTab?: (tab: SettingsTab) => void;
}

export function renderPluginsSettingsTab(
  container: HTMLElement,
  draft: EddyConfig,
  onMutate: () => void,
  tabCtx: PluginsSettingsTabContext,
) {
  if (!draft.plugins) {
    draft.plugins = { enabled: true, disabledIds: [], settings: {} };
  }

  let overview: PluginsOverviewResponse | null = tabCtx.host.getOverview();
  let openDrawer: 'none' | 'install' | 'create' = 'none';
  let expandedSettingsId: string | null = null;
  let statusBanner: { kind: 'ok' | 'err'; text: string } | null = null;
  let busy = false;

  const setBanner = (kind: 'ok' | 'err', text: string) => {
    statusBanner = { kind, text };
  };

  const refreshAndRender = async (preloaded?: PluginsOverviewResponse) => {
    try {
      overview = await tabCtx.host.syncFromServer(preloaded);
    } catch (err) {
      setBanner('err', (err as Error).message);
    }
    render();
  };

  const renderSettingField = (p: InstalledPluginInfo, f: NonNullable<InstalledPluginInfo['manifest']['contributes']>['settings'] extends Array<infer T> | undefined ? T : never) => {
    const val = p.settings[f.key];
    const fieldId = `plg-cfg-${p.id}-${f.key}`;
    if (f.type === 'secret') {
      const saved = p.secretKeys.includes(f.key);
      return `
        <div class="form-field full">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <label for="${escapeHtml(fieldId)}">${escapeHtml(f.label)} <span class="plg-badge">AES-256-GCM</span></label>
            <span style="font-size:11px;color:${saved ? '#4ade80' : 'var(--fg-dim)'}">${saved ? 'Saved encrypted in ~/.eddy/secrets.json' : 'Not set'}</span>
          </div>
          <div style="display:flex;gap:6px">
            <input type="password" id="${escapeHtml(fieldId)}" data-secret-input="${escapeHtml(p.id)}:${escapeHtml(f.key)}" placeholder="${escapeHtml(saved ? '•••••••• (enter new value to replace)' : f.placeholder || 'Enter secret...')}" style="flex:1" />
            <button type="button" class="btn btn-primary" data-save-secret="${escapeHtml(p.id)}" data-secret-key="${escapeHtml(f.key)}" style="height:30px">Save Encrypted</button>
            ${saved ? `<button type="button" class="btn" data-clear-secret="${escapeHtml(p.id)}" data-secret-key="${escapeHtml(f.key)}" style="height:30px">Clear</button>` : ''}
          </div>
          ${f.description ? `<div style="font-size:11px;color:var(--fg-dim)">${escapeHtml(f.description)}</div>` : ''}
        </div>
      `;
    }
    if (f.type === 'boolean') {
      return `
        <label class="checkbox-row full">
          <input type="checkbox" id="${escapeHtml(fieldId)}" data-plg-setting="${escapeHtml(f.key)}" ${val ? 'checked' : ''} />
          <span>${escapeHtml(f.label)}${f.description ? ` — <span style="color:var(--fg-dim)">${escapeHtml(f.description)}</span>` : ''}</span>
        </label>
      `;
    }
    if (f.type === 'select') {
      const opts = (f.options || [])
        .map((o) => `<option value="${escapeHtml(o.value)}" ${String(val ?? '') === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`)
        .join('');
      return `
        <div class="form-field">
          <label for="${escapeHtml(fieldId)}">${escapeHtml(f.label)}</label>
          <select id="${escapeHtml(fieldId)}" data-plg-setting="${escapeHtml(f.key)}">${opts}</select>
          ${f.description ? `<div style="font-size:11px;color:var(--fg-dim)">${escapeHtml(f.description)}</div>` : ''}
        </div>
      `;
    }
    if (f.type === 'textarea') {
      return `
        <div class="form-field full">
          <label for="${escapeHtml(fieldId)}">${escapeHtml(f.label)}</label>
          <textarea id="${escapeHtml(fieldId)}" data-plg-setting="${escapeHtml(f.key)}" placeholder="${escapeHtml(f.placeholder || '')}" style="min-height:72px">${escapeHtml(String(val ?? ''))}</textarea>
          ${f.description ? `<div style="font-size:11px;color:var(--fg-dim)">${escapeHtml(f.description)}</div>` : ''}
        </div>
      `;
    }
    return `
      <div class="form-field">
        <label for="${escapeHtml(fieldId)}">${escapeHtml(f.label)}</label>
        <input type="${f.type === 'number' ? 'number' : 'text'}" id="${escapeHtml(fieldId)}" data-plg-setting="${escapeHtml(f.key)}" data-setting-type="${f.type}" value="${escapeHtml(String(val ?? ''))}" placeholder="${escapeHtml(f.placeholder || '')}" />
        ${f.description ? `<div style="font-size:11px;color:var(--fg-dim)">${escapeHtml(f.description)}</div>` : ''}
      </div>
    `;
  };

  const render = () => {
    const ov = overview;
    const plugins = ov?.plugins || [];
    const builtins = ov?.builtins || [];

    const installDrawerHtml =
      openDrawer === 'install'
        ? `
          <div class="plg-drawer-box" id="plg-install-drawer">
            <div class="plg-drawer-header">
              <span style="display:inline-flex;align-items:center;gap:6px">${iconSvg('download', 14)} Install Plugin (Folder, .zip or Git URL)</span>
              <button type="button" class="btn" id="plg-close-drawer" style="height:24px;padding:0 8px;font-size:11px">Close</button>
            </div>
            <div class="form-grid">
              <div class="form-field full">
                <label>Plugin Source (Local folder, .zip/.eddy-plugin file, or Git repository URL)</label>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <input type="text" id="plg-install-source" placeholder="C:\\path\\to\\my-plugin  OR  plugin.zip  OR  https://github.com/user/eddy-plugin.git" style="flex:1;min-width:240px" />
                  <button type="button" class="btn" id="plg-browse-folder" style="height:30px">Browse Folder...</button>
                  <button type="button" class="btn" id="plg-browse-zip" style="height:30px">Browse .zip...</button>
                </div>
              </div>
              <div class="form-field">
                <label>Install Scope</label>
                <select id="plg-install-scope">
                  <option value="global">Global (~/.eddy/plugins) — all projects</option>
                  <option value="workspace">Workspace (.eddy/plugins) — this project only</option>
                </select>
              </div>
              <label class="checkbox-row" style="align-self:end;padding-bottom:6px">
                <input type="checkbox" id="plg-install-force" />
                <span>Overwrite if plugin ID already exists</span>
              </label>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn btn-primary" id="plg-do-install" ${busy ? 'disabled' : ''}>
                ${busy ? 'Installing...' : 'Install & Activate'}
              </button>
            </div>
          </div>
        `
        : '';

    const createDrawerHtml =
      openDrawer === 'create'
        ? `
          <div class="plg-drawer-box" id="plg-create-drawer">
            <div class="plg-drawer-header">
              <span style="display:inline-flex;align-items:center;gap:6px">${iconSvg('plus', 14)} Create New Eddy Plugin (Scaffold Template)</span>
              <button type="button" class="btn" id="plg-close-drawer" style="height:24px;padding:0 8px;font-size:11px">Close</button>
            </div>
            <div class="form-grid">
              <div class="form-field">
                <label>Plugin ID (lowercase slug)</label>
                <input type="text" id="plg-create-id" placeholder="e.g. team-notes" />
              </div>
              <div class="form-field">
                <label>Display Name</label>
                <input type="text" id="plg-create-name" placeholder="e.g. Team Notes" />
              </div>
              <div class="form-field full">
                <label>Description</label>
                <input type="text" id="plg-create-desc" placeholder="Short description of what your plugin does" />
              </div>
              <div class="form-field">
                <label>Template</label>
                <select id="plg-create-template">
                  <option value="full">Full-Stack (Frontend UI + Backend REST + CLI + Secrets)</option>
                  <option value="ui">Frontend UI Only (Sidebar + Custom View + Status Bar + Commands)</option>
                  <option value="cli">Backend + CLI Only (REST Routes + eddy &lt;cmd&gt; + Secrets)</option>
                </select>
              </div>
              <div class="form-field">
                <label>Destination Scope</label>
                <select id="plg-create-scope">
                  <option value="global">Global (~/.eddy/plugins)</option>
                  <option value="workspace">Workspace (.eddy/plugins)</option>
                </select>
              </div>
              <div class="form-field">
                <label>CLI Command Name (optional)</label>
                <input type="text" id="plg-create-cli" placeholder="Defaults to plugin ID (eddy <id>)" />
              </div>
              <div class="form-field">
                <label>Author (optional)</label>
                <input type="text" id="plg-create-author" placeholder="Your name" />
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" class="btn btn-primary" id="plg-do-create" ${busy ? 'disabled' : ''}>
                ${busy ? 'Creating...' : 'Create & Activate Plugin'}
              </button>
            </div>
          </div>
        `
        : '';

    const installedCardsHtml =
      plugins.length === 0
        ? `
          <div class="plg-empty">
            No external plugins installed yet.<br />
            Click <strong>+ Create Plugin</strong> to scaffold a ready-to-run plugin, <strong>+ Install Plugin</strong> to install from a folder, <code>.zip</code>, or Git URL, or use <code>eddy plugin create &lt;id&gt;</code> in the terminal.
          </div>
        `
        : plugins
            .map((p) => {
              const clientErr = tabCtx.host.getClientError(p.id);
              const errMsg = p.error || clientErr;
              const missingDeps = p.missingDependencies || [];
              const deps = p.manifest.dependencies || [];
              const dependents = p.dependentPlugins || [];
              const isExpanded = expandedSettingsId === p.id;
              const settingsFields = p.manifest.contributes?.settings || [];
              const caps: string[] = [];
              if (p.hasClient) caps.push('UI');
              if (p.hasServer) caps.push('Backend');
              if (p.hasCli) caps.push('CLI');
              if (p.secretKeys.length > 0) caps.push(`Secrets (${p.secretKeys.length})`);

              return `
                <div class="plg-card ${p.enabled ? '' : 'disabled'} ${errMsg ? 'has-error' : ''}" data-plugin-card="${escapeHtml(p.id)}">
                  <div class="plg-card-top">
                    <div class="plg-card-meta">
                      <div class="plg-card-icon">${renderIconOrGlyph(p.manifest.icon, 15)}</div>
                      <div style="min-width:0">
                        <div class="plg-card-title-row">
                          <span class="plg-card-name">${escapeHtml(p.manifest.name)}</span>
                          <span class="plg-badge">v${escapeHtml(p.manifest.version)}</span>
                          <span class="plg-badge scope-${p.scope}">${p.scope === 'workspace' ? 'Workspace' : 'Global'}</span>
                          ${
                            errMsg
                              ? `<span class="plg-badge status-error">Error</span>`
                              : missingDeps.length > 0
                                ? `<span class="plg-badge status-error" title="Install &amp; enable required plugins">Missing: ${escapeHtml(missingDeps.join(', '))}</span>`
                                : p.enabled
                                  ? `<span class="plg-badge status-active">Active</span>`
                                  : `<span class="plg-badge">Disabled</span>`
                          }
                          ${deps.length > 0 ? `<span class="plg-badge" title="Depends on plugins">Requires: ${escapeHtml(deps.join(', '))}</span>` : ''}
                          ${dependents.length > 0 ? `<span class="plg-badge" title="Used by other installed plugins">Used by: ${escapeHtml(dependents.join(', '))}</span>` : ''}
                          ${caps.map((c) => `<span class="plg-badge">${escapeHtml(c)}</span>`).join('')}
                        </div>
                        <div class="plg-card-desc">${escapeHtml(p.manifest.description || 'No description provided.')}</div>
                        <div class="plg-card-sub">id: ${escapeHtml(p.id)} &bull; ${escapeHtml(p.installDir)}</div>
                      </div>
                    </div>
                    <div class="plg-card-actions">
                      <button type="button" class="btn" data-plg-toggle="${escapeHtml(p.id)}" data-next-enabled="${p.enabled ? '0' : '1'}" ${busy ? 'disabled' : ''}>
                        ${p.enabled ? 'Disable' : 'Enable'}
                      </button>
                      ${
                        settingsFields.length > 0
                          ? `<button type="button" class="btn" data-plg-configure="${escapeHtml(p.id)}">${isExpanded ? 'Hide Settings' : 'Settings'}</button>`
                          : ''
                      }
                      <button type="button" class="btn" data-plg-update="${escapeHtml(p.id)}" title="Update plugin to latest bundled version" ${busy ? 'disabled' : ''}>Update</button>
                      <button type="button" class="btn" data-plg-reveal="${escapeHtml(p.id)}" title="Open plugin folder in file manager">Folder</button>
                      <button type="button" class="btn plg-btn-danger" data-plg-remove="${escapeHtml(p.id)}" data-plg-scope="${p.scope}" data-plg-dependents="${escapeHtml(dependents.join(', '))}" ${busy ? 'disabled' : ''}>Remove</button>
                    </div>
                  </div>
                  ${
                    missingDeps.length > 0
                      ? `<div class="plg-error-box">Waiting for required plugin(s): <strong>${escapeHtml(missingDeps.join(', '))}</strong>. Install and enable them to activate this plugin automatically.</div>`
                      : ''
                  }
                  ${errMsg ? `<div class="plg-error-box">${escapeHtml(errMsg)}</div>` : ''}
                  ${
                    isExpanded && settingsFields.length > 0
                      ? `
                        <div class="plg-config-panel" data-plg-settings-form="${escapeHtml(p.id)}">
                          <div class="form-grid">
                            ${settingsFields.map((f) => renderSettingField(p, f)).join('')}
                          </div>
                          ${
                            settingsFields.some((f) => f.type !== 'secret')
                              ? `<div style="display:flex;justify-content:flex-end">
                                  <button type="button" class="btn btn-primary" data-plg-save-settings="${escapeHtml(p.id)}" style="height:28px;font-size:12px">Save Plugin Settings</button>
                                </div>`
                              : ''
                          }
                        </div>
                      `
                      : ''
                  }
                </div>
              `;
            })
            .join('');

    const builtinsHtml = builtins
      .map((b) => {
        const isEnabled =
          b.id === 'debug'
            ? draft.debug.enabled
            : b.id === 'ai'
              ? draft.ai.enabled
              : true;
        const canToggle = b.id !== 'git';
        return `
          <div class="plg-card ${isEnabled ? '' : 'disabled'}">
            <div class="plg-card-top">
              <div class="plg-card-meta">
                <div class="plg-card-icon builtin">${iconSvg(b.id === 'debug' ? 'bug' : b.id === 'git' ? 'gitBranch' : 'sparkles', 15)}</div>
                <div>
                  <div class="plg-card-title-row">
                    <span class="plg-card-name">${escapeHtml(b.name)}</span>
                    <span class="plg-badge">Built-in</span>
                    <span class="plg-badge ${isEnabled ? 'status-active' : ''}">${isEnabled ? 'Enabled' : 'Disabled'}</span>
                  </div>
                  <div class="plg-card-desc">${escapeHtml(b.description)}</div>
                </div>
              </div>
              <div class="plg-card-actions">
                ${
                  canToggle
                    ? `<label class="checkbox-row" style="font-size:12px;margin-right:4px">
                        <input type="checkbox" data-builtin-toggle="${b.id}" ${isEnabled ? 'checked' : ''} />
                        <span>Enabled</span>
                      </label>`
                    : ''
                }
                ${
                  b.settingsTab && tabCtx.onJumpToTab
                    ? `<button type="button" class="btn" data-builtin-jump="${b.settingsTab}">Configure →</button>`
                    : ''
                }
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `
      <div class="plg-settings-wrap">
        <div class="plg-header-bar">
          <label class="checkbox-row" style="font-weight:600">
            <input type="checkbox" id="plg-master-enabled" ${draft.plugins.enabled !== false ? 'checked' : ''} />
            <span>Enable External Plugins (UI, Backend REST, CLI &amp; Encrypted Secrets)</span>
          </label>
          <div class="plg-header-actions">
            <button type="button" class="btn btn-primary" id="plg-btn-open-create">${iconSvg('plus', 13)} Create Plugin</button>
            <button type="button" class="btn" id="plg-btn-open-install">${iconSvg('download', 13)} Install Plugin</button>
            <button type="button" class="btn" id="plg-btn-reload" ${busy ? 'disabled' : ''}>${iconSvg('refresh', 13)} Reload All</button>
          </div>
        </div>

        ${
          ov
            ? `<div class="plg-dirs-info">
                <span><strong>Global:</strong> <code>${escapeHtml(ov.directories.global)}</code></span>
                <span><strong>Workspace:</strong> <code>${escapeHtml(ov.directories.workspace)}</code></span>
              </div>`
            : ''
        }

        ${statusBanner ? `<div class="plg-status-msg ${statusBanner.kind}">${escapeHtml(statusBanner.text)}</div>` : ''}

        ${installDrawerHtml}
        ${createDrawerHtml}

        <div class="plg-section-title">Installed External Plugins (${plugins.length})</div>
        <div class="plg-list">${installedCardsHtml}</div>

        <div class="plg-section-title" style="margin-top:6px">Built-in Eddy Plugins (${builtins.length})</div>
        <div class="plg-list">${builtinsHtml}</div>
      </div>
    `;

    // Wire events
    container.querySelector('#plg-master-enabled')?.addEventListener('change', (e) => {
      draft.plugins.enabled = (e.target as HTMLInputElement).checked;
      onMutate();
    });

    container.querySelector('#plg-btn-open-create')?.addEventListener('click', () => {
      openDrawer = openDrawer === 'create' ? 'none' : 'create';
      statusBanner = null;
      render();
    });

    container.querySelector('#plg-btn-open-install')?.addEventListener('click', () => {
      openDrawer = openDrawer === 'install' ? 'none' : 'install';
      statusBanner = null;
      render();
    });

    container.querySelector('#plg-close-drawer')?.addEventListener('click', () => {
      openDrawer = 'none';
      render();
    });

    container.querySelector('#plg-btn-reload')?.addEventListener('click', async () => {
      busy = true;
      render();
      try {
        const next = await pluginClient.reloadAll();
        await refreshAndRender(next);
        setBanner('ok', `Reloaded ${next.plugins.length} plugin(s).`);
        tabCtx.onNotify('Plugins reloaded.');
      } catch (err) {
        setBanner('err', (err as Error).message);
      } finally {
        busy = false;
        render();
      }
    });

    // Install drawer handlers
    container.querySelector('#plg-browse-folder')?.addEventListener('click', async () => {
      const res = await pluginClient.browse('folder').catch(() => ({ path: null }));
      const inp = container.querySelector('#plg-install-source') as HTMLInputElement | null;
      if (res.path && inp) inp.value = res.path;
    });

    container.querySelector('#plg-browse-zip')?.addEventListener('click', async () => {
      const res = await pluginClient.browse('zip').catch(() => ({ path: null }));
      const inp = container.querySelector('#plg-install-source') as HTMLInputElement | null;
      if (res.path && inp) inp.value = res.path;
    });

    container.querySelector('#plg-do-install')?.addEventListener('click', async () => {
      const source = (container.querySelector('#plg-install-source') as HTMLInputElement | null)?.value.trim() || '';
      const scope = ((container.querySelector('#plg-install-scope') as HTMLSelectElement | null)?.value || 'global') as PluginScope;
      const force = Boolean((container.querySelector('#plg-install-force') as HTMLInputElement | null)?.checked);
      if (!source) {
        setBanner('err', 'Provide a folder path, .zip/.eddy-plugin archive, or Git URL.');
        render();
        return;
      }
      busy = true;
      render();
      try {
        const res = await pluginClient.install({ source, scope, force });
        openDrawer = 'none';
        if (res.plugin.missingDependencies?.length) {
          setBanner(
            'err',
            `Installed "${res.plugin.manifest.name}" (${res.plugin.id}), but it requires plugin(s): ${res.plugin.missingDependencies.join(', ')}. Install & enable them to activate it.`,
          );
          tabCtx.onNotify(`Installed ${res.plugin.manifest.name} (missing: ${res.plugin.missingDependencies.join(', ')})`);
        } else {
          setBanner('ok', `Installed & activated "${res.plugin.manifest.name}" (${res.plugin.id}) in ${res.plugin.scope} scope.`);
          tabCtx.onNotify(`Plugin installed: ${res.plugin.manifest.name}`);
        }
        await refreshAndRender(res.overview);
      } catch (err) {
        setBanner('err', (err as Error).message);
      } finally {
        busy = false;
        render();
      }
    });

    // Create drawer handler
    container.querySelector('#plg-do-create')?.addEventListener('click', async () => {
      const id = (container.querySelector('#plg-create-id') as HTMLInputElement | null)?.value.trim() || '';
      const name = (container.querySelector('#plg-create-name') as HTMLInputElement | null)?.value.trim() || '';
      const description = (container.querySelector('#plg-create-desc') as HTMLInputElement | null)?.value.trim() || '';
      const template = ((container.querySelector('#plg-create-template') as HTMLSelectElement | null)?.value || 'full') as PluginScaffoldTemplate;
      const scope = ((container.querySelector('#plg-create-scope') as HTMLSelectElement | null)?.value || 'global') as PluginScope;
      const cliCommand = (container.querySelector('#plg-create-cli') as HTMLInputElement | null)?.value.trim() || '';
      const author = (container.querySelector('#plg-create-author') as HTMLInputElement | null)?.value.trim() || '';

      if (!id) {
        setBanner('err', 'Plugin ID is required (e.g. "my-plugin").');
        render();
        return;
      }
      busy = true;
      render();
      try {
        const res = await pluginClient.create({
          id,
          name: name || id,
          description,
          template,
          scope,
          cliCommand: cliCommand || undefined,
          author: author || undefined,
        });
        openDrawer = 'none';
        setBanner('ok', `Created & activated "${res.plugin?.manifest.name || id}" at ${res.dir} (${res.files.join(', ')}).`);
        tabCtx.onNotify(`Plugin created: ${res.plugin?.manifest.name || id}`);
        await refreshAndRender(res.overview);
      } catch (err) {
        setBanner('err', (err as Error).message);
      } finally {
        busy = false;
        render();
      }
    });

    // Card actions
    container.querySelectorAll<HTMLButtonElement>('[data-plg-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.plgToggle!;
        const nextEnabled = btn.dataset.nextEnabled === '1';
        busy = true;
        render();
        try {
          const res = await pluginClient.toggle(id, nextEnabled);
          setBanner('ok', `Plugin "${res.plugin.manifest.name}" ${nextEnabled ? 'enabled' : 'disabled'}.`);
          await refreshAndRender(res.overview);
        } catch (err) {
          setBanner('err', (err as Error).message);
        } finally {
          busy = false;
          render();
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-plg-configure]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.plgConfigure!;
        expandedSettingsId = expandedSettingsId === id ? null : id;
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-plg-update]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.plgUpdate!;
        btn.disabled = true;
        try {
          const res = await pluginClient.updatePlugin(id);
          tabCtx.onNotify(`Plugin "${id}" updated (${res.updatedFrom} → ${res.updatedTo}).`);
          render();
        } catch (err) {
          tabCtx.onNotify((err as Error).message);
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-plg-reveal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.plgReveal!;
        try {
          await pluginClient.revealFolder(id);
        } catch (err) {
          tabCtx.onNotify((err as Error).message);
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-plg-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.plgRemove!;
        const scope = btn.dataset.plgScope as PluginScope;
        const depsWarning = btn.dataset.plgDependents
          ? `\n\nWarning: the following installed plugin(s) depend on "${id}" and will be deactivated: ${btn.dataset.plgDependents}.`
          : '';
        if (!window.confirm(`Remove plugin "${id}" from ${scope} scope? Its folder, saved configuration, and encrypted secrets/tokens will be deleted.${depsWarning}`)) {
          return;
        }
        busy = true;
        render();
        try {
          const res = await pluginClient.remove(id, scope);
          if (expandedSettingsId === id) expandedSettingsId = null;
          setBanner('ok', `Removed plugin "${id}" (${res.removedDir}).`);
          tabCtx.onNotify(`Plugin removed: ${id}`);
          await refreshAndRender(res.overview);
        } catch (err) {
          setBanner('err', (err as Error).message);
        } finally {
          busy = false;
          render();
        }
      });
    });

    // Save plugin non-secret settings
    container.querySelectorAll<HTMLButtonElement>('[data-plg-save-settings]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.plgSaveSettings!;
        const form = container.querySelector(`[data-plg-settings-form="${CSS.escape(id)}"]`);
        if (!form) return;
        const patch: Record<string, unknown> = {};
        form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[data-plg-setting]').forEach((el) => {
          const key = el.dataset.plgSetting!;
          if (el instanceof HTMLInputElement && el.type === 'checkbox') {
            patch[key] = el.checked;
          } else if (el instanceof HTMLInputElement && el.dataset.settingType === 'number') {
            patch[key] = Number(el.value);
          } else {
            patch[key] = el.value;
          }
        });
        busy = true;
        render();
        try {
          const res = await pluginClient.updateSettings(id, patch);
          setBanner('ok', `Saved settings for "${res.plugin.manifest.name}".`);
          tabCtx.onNotify(`Plugin settings saved: ${res.plugin.manifest.name}`);
          await refreshAndRender(res.overview);
        } catch (err) {
          setBanner('err', (err as Error).message);
        } finally {
          busy = false;
          render();
        }
      });
    });

    // Save / Clear encrypted plugin secrets
    container.querySelectorAll<HTMLButtonElement>('[data-save-secret]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.saveSecret!;
        const key = btn.dataset.secretKey!;
        const input = container.querySelector<HTMLInputElement>(`[data-secret-input="${CSS.escape(`${id}:${key}`)}"]`);
        const val = input?.value.trim() || '';
        if (!val) {
          setBanner('err', `Enter a value for secret "${key}" before saving.`);
          render();
          return;
        }
        try {
          const res = await pluginClient.setSecret(id, key, val);
          setBanner('ok', `Encrypted secret "${key}" saved for plugin "${id}" (AES-256-GCM).`);
          tabCtx.onNotify(`Secret "${key}" saved encrypted.`);
          await refreshAndRender(res.overview);
        } catch (err) {
          setBanner('err', (err as Error).message);
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-clear-secret]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.clearSecret!;
        const key = btn.dataset.secretKey!;
        try {
          const res = await pluginClient.setSecret(id, key, '');
          setBanner('ok', `Cleared secret "${key}" for plugin "${id}".`);
          await refreshAndRender(res.overview);
        } catch (err) {
          setBanner('err', (err as Error).message);
        }
      });
    });

    // Built-in toggles & configure jumps
    container.querySelectorAll<HTMLInputElement>('[data-builtin-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.builtinToggle;
        if (id === 'debug') draft.debug.enabled = cb.checked;
        else if (id === 'ai') draft.ai.enabled = cb.checked;
        onMutate();
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-builtin-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.builtinJump as SettingsTab;
        tabCtx.onJumpToTab?.(tab);
      });
    });
  };

  render();
  if (!overview) {
    void refreshAndRender();
  }
}
