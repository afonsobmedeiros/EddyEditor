export interface ClientConfigWarningItem {
  id: string;
  keyPath: string;
  kind: 'legacy-plugin-root' | 'renamed' | 'removed' | 'unknown';
  pluginId?: string;
  recommendedPath?: string;
  acknowledged: boolean;
  messageEn: string;
  messagePt: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function renderWarningsSettingsTab(
  container: HTMLElement,
  opts: {
    getToken: () => string;
    language: 'en' | 'pt-BR';
    onNotify: (msg: string) => void;
    onConfigMutated?: () => void;
  },
): Promise<void> {
  const isPt = opts.language === 'pt-BR';
  container.innerHTML = `<div class="stv-card"><div class="stv-card-header">${isPt ? 'Avisos de Configuração' : 'Configuration Warnings'}</div><div style="padding:12px;color:var(--fg-dim)">${isPt ? 'Verificando configurações...' : 'Checking configurations...'}</div></div>`;

  let warnings: ClientConfigWarningItem[] = [];
  try {
    const res = await fetch('/api/updates/warnings', {
      headers: { 'X-Eddy-Token': opts.getToken() },
    });
    if (res.ok) {
      const data = (await res.json()) as { warnings?: ClientConfigWarningItem[] };
      warnings = Array.isArray(data.warnings) ? data.warnings : [];
    }
  } catch {
    warnings = [];
  }

  if (warnings.length === 0) {
    container.innerHTML = `
      <div class="stv-card">
        <div class="stv-card-header">${isPt ? 'Avisos de Configuração' : 'Configuration Warnings'}</div>
        <div style="padding:14px;color:var(--fg-dim);font-size:12.5px">
          ${isPt ? 'Nenhuma inconsistência encontrada no config.json. Tudo está consistente.' : 'No inconsistencies found in config.json. Everything looks good.'}
        </div>
      </div>
    `;
    return;
  }

  const rowsHtml = warnings
    .map((w) => {
      const msg = isPt ? w.messagePt : w.messageEn;
      const badge = w.acknowledged
        ? `<span style="font-size:10.5px;padding:2px 6px;border-radius:4px;background:rgba(148,163,184,0.2);color:var(--fg-dim)">${isPt ? 'Mantida pelo usuário' : 'Kept by user'}</span>`
        : `<span style="font-size:10.5px;padding:2px 6px;border-radius:4px;background:rgba(245,158,11,0.18);color:#fbbf24">${isPt ? 'Atenção' : 'Warning'}</span>`;

      const migrateBtn =
        w.kind === 'legacy-plugin-root' && w.recommendedPath
          ? `<button type="button" class="btn btn-primary" data-warn-action="migrate" data-warn-id="${escapeHtml(w.id)}" style="height:24px;font-size:11px;padding:0 9px">${isPt ? 'Migrar para plugins.settings' : 'Migrate to plugins.settings'}</button>`
          : '';

      const keepBtn = !w.acknowledged
        ? `<button type="button" class="btn" data-warn-action="acknowledge" data-warn-id="${escapeHtml(w.id)}" style="height:24px;font-size:11px;padding:0 9px">${isPt ? 'Manter mesmo assim (ciente)' : 'Keep anyway (aware)'}</button>`
        : '';

      const removeBtn = `<button type="button" class="btn" data-warn-action="remove" data-warn-id="${escapeHtml(w.id)}" style="height:24px;font-size:11px;padding:0 9px">${isPt ? 'Remover chave' : 'Remove key'}</button>`;

      return `
        <div style="padding:12px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <code style="font-size:12px;font-weight:600">${escapeHtml(w.keyPath)}</code>
            ${badge}
          </div>
          <div style="font-size:12px;color:var(--fg-dim);line-height:1.45">${escapeHtml(msg)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">${migrateBtn}${keepBtn}${removeBtn}</div>
        </div>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="stv-card">
      <div class="stv-card-header">${isPt ? 'Avisos de Configuração (Inconsistências)' : 'Configuration Warnings (Inconsistencies)'}</div>
      <div style="padding:10px 12px;font-size:11.5px;color:var(--fg-dim);border-bottom:1px solid var(--border)">
        ${
          isPt
            ? 'Configurações de plugins devem ficar em <code>plugins.settings.&lt;plugin-id&gt;</code>. Você pode migrar automaticamente ou optar por manter uma chave não reconhecida sob sua própria responsabilidade.'
            : 'Plugin configurations should live under <code>plugins.settings.&lt;plugin-id&gt;</code>. You can migrate automatically or choose to keep an unrecognized key at your own discretion.'
        }
      </div>
      <div>${rowsHtml}</div>
    </div>
  `;

  container.querySelectorAll<HTMLButtonElement>('[data-warn-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.warnId || '';
      const action = btn.dataset.warnAction as 'migrate' | 'acknowledge' | 'remove';
      btn.disabled = true;
      try {
        const res = await fetch('/api/updates/warnings/resolve', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Eddy-Token': opts.getToken(),
          },
          body: JSON.stringify({ id, action }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        opts.onNotify(isPt ? 'Aviso atualizado com sucesso.' : 'Warning updated successfully.');
        opts.onConfigMutated?.();
        await renderWarningsSettingsTab(container, opts);
      } catch (err) {
        opts.onNotify(`${isPt ? 'Falha ao atualizar aviso' : 'Failed to update warning'}: ${(err as Error).message}`);
        btn.disabled = false;
      }
    });
  });
}
