import { api } from '../api.js';

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderColoredDiff(diffText: string): string {
  if (!diffText.trim()) {
    return '<span style="color:var(--fg-dim)">No diff available for this file.</span>';
  }
  return diffText
    .split(/\r?\n/)
    .map((line) => {
      const safe = esc(line);
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
        return `<span style="color:var(--fg-muted);font-weight:600;display:block">${safe}</span>`;
      }
      if (line.startsWith('@@')) {
        return `<span style="color:var(--accent);background:rgba(97,175,239,0.08);display:block">${safe}</span>`;
      }
      if (line.startsWith('+')) {
        return `<span style="color:#4ade80;background:rgba(74,222,128,0.10);display:block">${safe}</span>`;
      }
      if (line.startsWith('-')) {
        return `<span style="color:#f87171;background:rgba(248,113,113,0.10);display:block">${safe}</span>`;
      }
      return `<span style="display:block">${safe}</span>`;
    })
    .join('');
}

export async function openCommitViewerModal(opts: {
  hash: string;
  isPt: boolean;
  onNotify: (msg: string) => void;
}): Promise<void> {
  const { hash, isPt, onNotify } = opts;
  const backdrop = document.getElementById('modal-backdrop');
  if (!backdrop) return;

  const close = () => {
    backdrop.classList.add('hidden');
    backdrop.innerHTML = '';
  };

  backdrop.innerHTML = `
    <div class="modal-card" style="width:94vw;max-width:1400px;height:90vh;display:flex;flex-direction:column">
      <div class="modal-header">
        <span>Commit <code>${esc(hash.slice(0, 7))}</code></span>
        <button type="button" class="icon-btn" id="cv-close">✕</button>
      </div>
      <div class="modal-body" style="color:var(--fg-muted);font-size:12.5px">
        ${isPt ? 'Carregando detalhes e alterações do commit...' : 'Loading commit details and changes...'}
      </div>
    </div>
  `;
  backdrop.classList.remove('hidden');
  backdrop.querySelector('#cv-close')?.addEventListener('click', close);

  try {
    const detail = await api.getGitCommitDetail(hash);
    let selectedPath = detail.files[0]?.path || '';

    const render = () => {
      const activeFile = detail.files.find((f) => f.path === selectedPath) || detail.files[0];
      const filesHtml = detail.files.length
        ? detail.files
            .map(
              (f) => `
                <div data-cv-file="${esc(f.path)}" style="cursor:pointer;display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:5px;border:1px solid ${f.path === selectedPath ? 'var(--accent)' : 'transparent'};background:${f.path === selectedPath ? 'rgba(97,175,239,0.10)' : 'transparent'}">
                  <code style="font-size:10.5px;color:var(--accent);min-width:16px">${esc(f.status)}</code>
                  <span style="font-family:var(--font-mono);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(f.path)}">${esc(f.path)}</span>
                </div>
              `,
            )
            .join('')
        : `<div style="padding:10px;color:var(--fg-dim);font-size:12px">${isPt ? 'Nenhum arquivo listado.' : 'No files listed.'}</div>`;

      backdrop.innerHTML = `
        <div class="modal-card" style="width:94vw;max-width:1400px;height:90vh;display:flex;flex-direction:column">
          <div class="modal-header">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap">
              <code class="git-commit-hash">${esc(detail.shortHash)}</code>
              <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(detail.subject)}</strong>
              <span style="font-size:11.5px;color:var(--fg-muted)">${esc(detail.author)} &bull; ${esc(detail.date)}</span>
              <span style="font-size:10.5px;padding:1px 6px;border-radius:99px;border:1px solid var(--border);color:var(--fg-dim)">${isPt ? 'Somente leitura' : 'Read-only'}</span>
            </div>
            <button type="button" class="icon-btn" id="cv-close">✕</button>
          </div>
          <div class="modal-body" style="display:flex;flex-direction:column;gap:10px;flex:1;overflow:hidden">
            ${
              detail.body
                ? `<div style="font-size:12px;color:var(--fg-muted);white-space:pre-wrap;padding:6px 10px;border-radius:6px;background:var(--bg-app);border:1px solid var(--border);max-height:80px;overflow:auto">${esc(detail.body)}</div>`
                : ''
            }
            <div style="display:grid;grid-template-columns:minmax(220px, 310px) 1fr;gap:10px;flex:1;min-height:0;overflow:hidden">
              <div style="overflow:auto;border:1px solid var(--border);border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:3px">
                <div style="font-size:11px;font-weight:600;color:var(--fg-muted);padding:2px 6px 6px;border-bottom:1px solid var(--border);margin-bottom:4px">
                  ${isPt ? `Arquivos Alterados (${detail.files.length})` : `Changed Files (${detail.files.length})`}
                </div>
                ${filesHtml}
              </div>
              <pre style="margin:0;overflow:auto;border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-app);font-family:var(--font-mono);font-size:12px;line-height:1.5;white-space:pre">${renderColoredDiff(activeFile?.diff || detail.fullDiff)}</pre>
            </div>
          </div>
          <div class="modal-footer">
            <code style="font-size:11px;color:var(--fg-dim)">${esc(detail.hash)}</code>
            <button type="button" class="btn" id="cv-done">${isPt ? 'Fechar' : 'Close'}</button>
          </div>
        </div>
      `;

      backdrop.querySelector('#cv-close')?.addEventListener('click', close);
      backdrop.querySelector('#cv-done')?.addEventListener('click', close);
      backdrop.querySelectorAll<HTMLElement>('[data-cv-file]').forEach((row) => {
        row.addEventListener('click', () => {
          selectedPath = row.dataset.cvFile || '';
          render();
        });
      });
    };

    render();
  } catch (err) {
    onNotify((err as Error).message);
    close();
  }
}
