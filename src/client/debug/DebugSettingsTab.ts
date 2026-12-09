import type { DebugAdapterDefinition, DetectedDebugAdapter, EddyConfig } from '../../shared/types.js';
import { debugClient } from './debugClient.js';
import { debugStore } from './debugStore.js';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Isolated renderer for the "Debug" tab inside Eddy's Settings Modal.
 * Provides the master kill-switch (Enable Debug), global Visual Studio-style options,
 * and the editable Debug Adapters registry table (+ Add Row).
 */
export function renderDebugSettingsTab(
  container: HTMLElement,
  draft: EddyConfig,
  onDraftMutated: () => void,
) {
  if (!draft.debug) {
    draft.debug = {
      enabled: true,
      openConsoleOnStart: true,
      hoverEvaluation: true,
      justMyCode: true,
      breakOnUncaughtExceptions: true,
      breakOnAllExceptions: false,
      adapters: [],
    };
  }

  const detectedAdapters: DetectedDebugAdapter[] = debugStore.get().adapters;
  // Build display table from detected adapters merged with any unsaved draft.debug.adapters
  const byId = new Map<string, DetectedDebugAdapter>();
  for (const d of detectedAdapters) byId.set(d.id, { ...d });
  for (const u of draft.debug.adapters || []) {
    const existing = byId.get(u.id);
    byId.set(u.id, {
      ...(existing || { detected: false }),
      ...u,
    });
  }
  const rows = Array.from(byId.values());

  const tableRowsHtml = rows
    .map(
      (a) => `
      <tr data-adapter-id="${escapeHtml(a.id)}">
        <td><input type="text" class="dbg-tbl-input" data-field="languageId" value="${escapeHtml(a.languageId)}" placeholder="python" /></td>
        <td><input type="text" class="dbg-tbl-input" data-field="name" value="${escapeHtml(a.name)}" placeholder="Adapter Name" /></td>
        <td>
          <select class="dbg-tbl-input" data-field="transport">
            <option value="stdio" ${a.transport === 'stdio' ? 'selected' : ''}>stdio</option>
            <option value="tcp" ${a.transport === 'tcp' ? 'selected' : ''}>tcp</option>
            <option value="builtin-node" ${a.transport === 'builtin-node' ? 'selected' : ''}>builtin-node</option>
          </select>
        </td>
        <td><input type="text" class="dbg-tbl-input" data-field="command" value="${escapeHtml(a.command)}" placeholder="/path/to/adapter" /></td>
        <td><input type="text" class="dbg-tbl-input" data-field="args" value="${escapeHtml((a.args || []).join(' '))}" placeholder="--interpreter=vscode" /></td>
        <td>
          <div class="dbg-status-cell">
            <span class="lsp-status-pill ${a.detected ? 'ok' : 'missing'}" title="${escapeHtml(a.resolvedPath || a.installHint || '')}">
              ${a.detected ? '✓ Ready' : 'Not found'}
            </span>
            ${
              a.id === 'netcoredbg' && !a.detected
                ? '<button type="button" class="dbg-install-inline-btn" data-install-netcoredbg title="Download and install official Samsung netcoredbg into ~/.eddy/tools/netcoredbg/">Install</button>'
                : ''
            }
          </div>
        </td>
        <td>
          ${a.builtIn ? '' : '<button type="button" class="dbg-mini-btn" data-del-adapter title="Remove row">✕</button>'}
        </td>
      </tr>`,
    )
    .join('');

  container.innerHTML = `
    <div class="settings-section">
      <h3>Debug Module (Isolated Plug & Play Plugin)</h3>
      <p class="settings-hint">
        Toggle off below to completely disable and hide all Debug UI, editor gutters, and debug adapters with zero runtime overhead.
      </p>
      <div class="settings-grid">
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-dbg-enabled" ${draft.debug.enabled !== false ? 'checked' : ''} />
          <span><strong>Enable Debug Module</strong> (master kill-switch)</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-dbg-console" ${draft.debug.openConsoleOnStart !== false ? 'checked' : ''} />
          <span>Open Debug Console automatically on session start</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-dbg-hover" ${draft.debug.hoverEvaluation !== false ? 'checked' : ''} />
          <span>Evaluate variables on hover while paused</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-dbg-jmc" ${draft.debug.justMyCode !== false ? 'checked' : ''} />
          <span>Just My Code (skip stdlib/framework internals)</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-dbg-uncaught" ${draft.debug.breakOnUncaughtExceptions !== false ? 'checked' : ''} />
          <span>Break on uncaught exceptions</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-dbg-all-exc" ${Boolean(draft.debug.breakOnAllExceptions) ? 'checked' : ''} />
          <span>Break on all raised exceptions</span>
        </label>
      </div>
    </div>

    <div class="settings-section" style="margin-top:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <h3 style="margin:0">Debug Adapters (DAP Registry)</h3>
        <button type="button" class="btn-secondary" id="cfg-dbg-add-adapter">+ Add Row</button>
      </div>
      <p class="settings-hint">
        Built-in adapters are auto-detected for Python (<code>debugpy</code>), C# (<code>netcoredbg</code>), JavaScript/TypeScript (Node Inspector), and Ruby (<code>rdbg</code>). Override paths or add any DAP adapter below.
      </p>
      <div style="overflow-x:auto">
        <table class="lsp-table" id="cfg-dbg-adapters-table">
          <thead>
            <tr>
              <th>Language</th>
              <th>Name</th>
              <th>Transport</th>
              <th>Command / Path</th>
              <th>Args</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${tableRowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;

  const syncAdaptersToDraft = () => {
    const trs = Array.from(container.querySelectorAll<HTMLTableRowElement>('#cfg-dbg-adapters-table tbody tr'));
    const nextAdapters: DebugAdapterDefinition[] = trs.map((tr) => {
      const id = tr.dataset.adapterId || `custom-${Date.now()}`;
      const orig = byId.get(id);
      const getVal = (field: string) =>
        (tr.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-field="${field}"]`)?.value || '').trim();
      const argsStr = getVal('args');
      return {
        id,
        languageId: getVal('languageId') || 'custom',
        name: getVal('name') || id,
        transport: (getVal('transport') as DebugAdapterDefinition['transport']) || 'stdio',
        command: getVal('command'),
        args: argsStr ? argsStr.split(/\s+/).filter(Boolean) : [],
        builtIn: orig?.builtIn,
        installHint: orig?.installHint,
      };
    });
    draft.debug.adapters = nextAdapters;
    onDraftMutated();
  };

  container.querySelector<HTMLInputElement>('#cfg-dbg-enabled')?.addEventListener('change', (e) => {
    draft.debug.enabled = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });
  container.querySelector<HTMLInputElement>('#cfg-dbg-console')?.addEventListener('change', (e) => {
    draft.debug.openConsoleOnStart = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });
  container.querySelector<HTMLInputElement>('#cfg-dbg-hover')?.addEventListener('change', (e) => {
    draft.debug.hoverEvaluation = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });
  container.querySelector<HTMLInputElement>('#cfg-dbg-jmc')?.addEventListener('change', (e) => {
    draft.debug.justMyCode = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });
  container.querySelector<HTMLInputElement>('#cfg-dbg-uncaught')?.addEventListener('change', (e) => {
    draft.debug.breakOnUncaughtExceptions = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });
  container.querySelector<HTMLInputElement>('#cfg-dbg-all-exc')?.addEventListener('change', (e) => {
    draft.debug.breakOnAllExceptions = (e.target as HTMLInputElement).checked;
    onDraftMutated();
  });

  container.querySelectorAll('#cfg-dbg-adapters-table input, #cfg-dbg-adapters-table select').forEach((el) => {
    el.addEventListener('change', syncAdaptersToDraft);
  });

  container.querySelectorAll<HTMLButtonElement>('[data-del-adapter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.closest('tr')?.remove();
      syncAdaptersToDraft();
    });
  });

  container.querySelector<HTMLButtonElement>('[data-install-netcoredbg]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = 'Installing...';
    try {
      await debugClient.installNetcoredbg();
      renderDebugSettingsTab(container, draft, onDraftMutated);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Retry Install';
      btn.title = (err as Error).message || 'Install failed';
    }
  });

  container.querySelector('#cfg-dbg-add-adapter')?.addEventListener('click', () => {
    const newId = `custom-dap-${Date.now()}`;
    syncAdaptersToDraft();
    draft.debug.adapters.push({
      id: newId,
      languageId: 'go',
      name: 'Custom DAP Adapter',
      transport: 'stdio',
      command: '',
      args: [],
      builtIn: false,
    });
    onDraftMutated();
    renderDebugSettingsTab(container, draft, onDraftMutated);
  });
}
