import type { EnvVarEntry } from '../../shared/types.js';
import { api } from '../api.js';
import { iconSvg } from '../icons.js';

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function openEnvViewerModal(opts: {
  isPt: boolean;
  onNotify: (msg: string) => void;
}): Promise<void> {
  const { isPt, onNotify } = opts;
  const backdrop = document.getElementById('modal-backdrop');
  if (!backdrop) return;

  const revealed = new Map<string, string>();
  let allEntries: EnvVarEntry[] = [];
  let filterText = '';
  let sourceFilter = 'all';

  const close = () => {
    revealed.clear();
    backdrop.classList.add('hidden');
    backdrop.innerHTML = '';
  };

  const render = () => {
    const q = filterText.trim().toLowerCase();
    const filtered = allEntries.filter((e) => {
      if (sourceFilter !== 'all' && e.source !== sourceFilter) return false;
      if (q && !e.key.toLowerCase().includes(q) && !e.source.toLowerCase().includes(q)) return false;
      return true;
    });

    const rowsHtml = filtered.length
      ? filtered
          .map((e) => {
            const idKey = `${e.source}::${e.key}`;
            const isRevealed = revealed.has(idKey);
            const displayVal = e.isSecret
              ? isRevealed
                ? revealed.get(idKey) ?? ''
                : '*****'
              : e.value ?? '';
            const sourceBadge =
              e.source === 'vault:project'
                ? isPt
                  ? 'Cofre (Projeto)'
                  : 'Vault (Project)'
                : e.source === 'vault:global'
                  ? isPt
                    ? 'Cofre (Global)'
                    : 'Vault (Global)'
                  : e.source;

            return `
              <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-bottom:1px solid var(--border);font-size:12px">
                <span style="font-family:var(--font-mono);font-weight:600;min-width:190px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.key)}">${esc(e.key)}</span>
                <span style="font-size:10.5px;padding:1px 6px;border-radius:99px;border:1px solid var(--border);color:var(--fg-muted);white-space:nowrap">${esc(sourceBadge)}</span>
                <span style="font-family:var(--font-mono);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${e.isSecret && !isRevealed ? 'var(--fg-dim)' : 'var(--fg)'}" title="${e.isSecret && !isRevealed ? '*****' : esc(displayVal)}">${esc(displayVal)}</span>
                ${
                  e.isSecret
                    ? `<button type="button" class="icon-btn" data-env-reveal="${esc(idKey)}" data-env-source="${esc(e.source)}" data-env-key="${esc(e.key)}" title="${isRevealed ? (isPt ? 'Ocultar valor' : 'Hide value') : isPt ? 'Exibir valor (apenas local)' : 'Reveal value (local only)'}">${iconSvg(isRevealed ? 'eyeOff' : 'eye', 13)}</button>`
                    : ''
                }
                ${
                  e.source === 'vault:project' || e.source === 'vault:global'
                    ? `<button type="button" class="icon-btn" data-env-del-scope="${e.source === 'vault:global' ? 'global' : 'project'}" data-env-del-key="${esc(e.key)}" title="${isPt ? 'Remover do cofre' : 'Delete from vault'}">✕</button>`
                    : ''
                }
              </div>
            `;
          })
          .join('')
      : `<div style="padding:18px;text-align:center;color:var(--fg-dim);font-size:12px">${isPt ? 'Nenhuma variável encontrada.' : 'No variables found.'}</div>`;

    backdrop.innerHTML = `
      <div class="modal-card" style="width:min(780px, 94vw);max-height:86vh;display:flex;flex-direction:column">
        <div class="modal-header">
          <span>${iconSvg('shield', 14)} ${isPt ? 'Variáveis de Ambiente e Segredos (Somente Local)' : 'Environment Variables & Secrets (Local Only)'}</span>
          <button type="button" class="icon-btn" id="env-m-close">✕</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:10px;overflow:hidden">
          <div style="font-size:11.5px;color:var(--fg-muted);padding:6px 10px;border-radius:6px;background:rgba(97,175,239,0.08);border:1px solid var(--border)">
            ${
              isPt
                ? 'Segurança: todos os segredos permanecem exclusivamente locais (127.0.0.1, AES-256-GCM + DPAPI) e nunca são enviados pela rede. Valores marcados como segredo ficam ocultos (*****) até você clicar no ícone de olho.'
                : 'Security: all secrets stay strictly local (127.0.0.1, AES-256-GCM + DPAPI) and are never transmitted over any network. Secret values remain masked (*****) until you click the eye icon.'
            }
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input type="text" id="env-m-filter" value="${esc(filterText)}" placeholder="${isPt ? 'Filtrar por nome ou origem...' : 'Filter by key or source...'}" style="flex:1;min-width:200px" />
            <select id="env-m-source">
              <option value="all" ${sourceFilter === 'all' ? 'selected' : ''}>${isPt ? 'Todas as origens' : 'All sources'}</option>
              <option value="vault:project" ${sourceFilter === 'vault:project' ? 'selected' : ''}>${isPt ? 'Cofre (Projeto)' : 'Vault (Project)'}</option>
              <option value="vault:global" ${sourceFilter === 'vault:global' ? 'selected' : ''}>${isPt ? 'Cofre (Global)' : 'Vault (Global)'}</option>
              <option value=".env" ${sourceFilter === '.env' ? 'selected' : ''}>.env</option>
              <option value="process.env" ${sourceFilter === 'process.env' ? 'selected' : ''}>process.env</option>
            </select>
          </div>
          <div style="overflow:auto;max-height:52vh;border:1px solid var(--border);border-radius:6px">
            ${rowsHtml}
          </div>
        </div>
        <div class="modal-footer">
          <span style="font-size:11.5px;color:var(--fg-dim)">${filtered.length} / ${allEntries.length}</span>
          <button type="button" class="btn" id="env-m-done">${isPt ? 'Fechar' : 'Close'}</button>
        </div>
      </div>
    `;
    backdrop.classList.remove('hidden');

    backdrop.querySelector('#env-m-close')?.addEventListener('click', close);
    backdrop.querySelector('#env-m-done')?.addEventListener('click', close);

    const filterInput = backdrop.querySelector<HTMLInputElement>('#env-m-filter');
    filterInput?.addEventListener('input', () => {
      filterText = filterInput.value;
      render();
      const el = backdrop.querySelector<HTMLInputElement>('#env-m-filter');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    backdrop.querySelector<HTMLSelectElement>('#env-m-source')?.addEventListener('change', (ev) => {
      sourceFilter = (ev.target as HTMLSelectElement).value;
      render();
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-env-reveal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idKey = btn.dataset.envReveal || '';
        const source = btn.dataset.envSource as EnvVarEntry['source'];
        const key = btn.dataset.envKey || '';
        if (revealed.has(idKey)) {
          revealed.delete(idKey);
          render();
          return;
        }
        try {
          const res = await api.revealEnvOrSecret(source, key);
          revealed.set(idKey, res.value);
          render();
        } catch (err) {
          onNotify((err as Error).message);
        }
      });
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-env-del-key]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const scope = (btn.dataset.envDelScope === 'global' ? 'global' : 'project') as 'project' | 'global';
        const key = btn.dataset.envDelKey || '';
        try {
          await api.deleteUserSecret(scope, key);
          allEntries = allEntries.filter(
            (e) => !(e.key === key && e.source === (scope === 'global' ? 'vault:global' : 'vault:project')),
          );
          onNotify(isPt ? `Segredo "${key}" removido do cofre.` : `Secret "${key}" removed from vault.`);
          render();
        } catch (err) {
          onNotify((err as Error).message);
        }
      });
    });
  };

  try {
    const res = await api.getEnvAndSecrets();
    allEntries = res.entries;
    render();
  } catch (err) {
    onNotify((err as Error).message);
  }
}
