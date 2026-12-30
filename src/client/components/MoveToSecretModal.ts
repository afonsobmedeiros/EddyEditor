import type { EddyConfig } from '../../shared/types.js';
import { api } from '../api.js';
import { iconSvg } from '../icons.js';

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unwrapStringLiteral(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('`') && trimmed.endsWith('`')))
  ) {
    return trimmed.slice(1, -1);
  }
  return raw;
}

const FALLBACK_TEMPLATES: Record<string, string> = {
  python: 'os.environ["{{KEY}}"]',
  javascript: 'process.env.{{KEY}}',
  typescript: 'process.env.{{KEY}}',
  csharp: 'Environment.GetEnvironmentVariable("{{KEY}}")',
  json: '"${secret:{{KEY}}}"',
  powershell: '$env:{{KEY}}',
  shell: '"${{KEY}}"',
};

export function openMoveToSecretModal(opts: {
  selectedText: string;
  languageId: string;
  config: EddyConfig | null;
  isPt: boolean;
  onApplyReplacement: (replacement: string) => void;
  onNotify: (msg: string) => void;
}): void {
  const { selectedText, languageId, config, isPt, onApplyReplacement, onNotify } = opts;
  const backdrop = document.getElementById('modal-backdrop');
  if (!backdrop) return;

  const decodedValue = unwrapStringLiteral(selectedText);
  const templates = { ...FALLBACK_TEMPLATES, ...(config?.secrets?.injectionTemplates || {}) };
  const langKey = (languageId || '').toLowerCase();
  const matchedTemplate = templates[langKey] || '';
  let showValue = false;

  const close = () => {
    backdrop.classList.add('hidden');
    backdrop.innerHTML = '';
  };

  const buildSnippet = (keyName: string) => {
    const cleanKey = keyName.trim() || 'MY_SECRET';
    return matchedTemplate ? matchedTemplate.replaceAll('{{KEY}}', cleanKey) : '';
  };

  backdrop.innerHTML = `
    <div class="modal-card" style="width:min(580px, 94vw)">
      <div class="modal-header">
        <span>${iconSvg('shield', 14)} ${isPt ? 'Incluir String nos Segredos' : 'Move String to Secrets'}</span>
        <button type="button" class="icon-btn" id="ms-close">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:10px">
        <div style="font-size:11.5px;color:var(--fg-muted);line-height:1.45;padding:8px 10px;border-radius:6px;background:rgba(97,175,239,0.08);border:1px solid var(--border)">
          ${
            isPt
              ? 'O valor será salvo criptografado (AES-256-GCM + DPAPI) em <code>~/.eddy/secrets.json</code> mantendo o encoding UTF-8 original. Seu código passará a ler uma <strong>variável de ambiente</strong> (pode ser necessário importar uma biblioteca na sua linguagem, ex.: <code>import os</code> em Python).'
              : 'The value will be stored encrypted (AES-256-GCM + DPAPI) in <code>~/.eddy/secrets.json</code> preserving exact UTF-8 encoding. Your code will read an <strong>environment variable</strong> (you may need to import a library in your language, e.g. <code>import os</code> in Python).'
          }
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label>${isPt ? 'Nome da Chave (Variável de Ambiente)' : 'Secret Key Name (Env Var)'}</label>
            <input type="text" id="ms-key" value="MY_SECRET" placeholder="API_KEY" />
          </div>
          <div class="form-field">
            <label>${isPt ? 'Escopo' : 'Scope'}</label>
            <select id="ms-scope">
              <option value="project" selected>${isPt ? 'Projeto atual (Workspace)' : 'Current Project (Workspace)'}</option>
              <option value="global">${isPt ? 'Global (todos os projetos)' : 'Global (all projects)'}</option>
            </select>
          </div>
          <div class="form-field full">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <label style="margin:0">${isPt ? 'Valor a armazenar (UTF-8 exato)' : 'Value to store (exact UTF-8)'}</label>
              <button type="button" class="icon-btn" id="ms-toggle-val" title="${isPt ? 'Exibir/ocultar' : 'Show/hide'}">${iconSvg('eye', 13)}</button>
            </div>
            <input type="password" id="ms-val" value="${esc(decodedValue)}" />
          </div>
          <div class="form-field full">
            <label>${isPt ? `Código de acesso a injetar (${langKey || 'texto'})` : `Access snippet to inject (${langKey || 'plain'})`}</label>
            <input type="text" id="ms-snippet" value="${esc(buildSnippet('MY_SECRET'))}" placeholder="${isPt ? 'Configure um template para esta linguagem em Configurações → Segredos' : 'Configure a template for this language in Settings → Secrets'}" />
            ${
              !matchedTemplate
                ? `<span class="settings-hint" style="color:#f59e0b">${
                    isPt
                      ? `Nenhum template padrão configurado para "${langKey || 'esta linguagem'}". Você pode digitar o trecho acima manualmente ou configurar em Configurações → Segredos.`
                      : `No default template configured for "${langKey || 'this language'}". Type the snippet above manually or configure it in Settings → Secrets.`
                  }</span>`
                : ''
            }
          </div>
        </div>
        <div id="ms-err" style="font-size:12px;color:#f87171"></div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" id="ms-cancel">${isPt ? 'Cancelar' : 'Cancel'}</button>
        <button type="button" class="btn btn-primary" id="ms-save">${isPt ? 'Salvar no Cofre e Aplicar' : 'Save to Vault & Apply'}</button>
      </div>
    </div>
  `;
  backdrop.classList.remove('hidden');

  const keyInput = backdrop.querySelector<HTMLInputElement>('#ms-key')!;
  const scopeSelect = backdrop.querySelector<HTMLSelectElement>('#ms-scope')!;
  const valInput = backdrop.querySelector<HTMLInputElement>('#ms-val')!;
  const snippetInput = backdrop.querySelector<HTMLInputElement>('#ms-snippet')!;
  const errEl = backdrop.querySelector<HTMLElement>('#ms-err')!;

  keyInput.focus();
  keyInput.select();

  keyInput.addEventListener('input', () => {
    if (matchedTemplate) {
      snippetInput.value = buildSnippet(keyInput.value);
    }
  });

  backdrop.querySelector('#ms-toggle-val')?.addEventListener('click', () => {
    showValue = !showValue;
    valInput.type = showValue ? 'text' : 'password';
  });

  backdrop.querySelector('#ms-close')?.addEventListener('click', close);
  backdrop.querySelector('#ms-cancel')?.addEventListener('click', close);

  backdrop.querySelector('#ms-save')?.addEventListener('click', async () => {
    const key = keyInput.value.trim();
    const scope = (scopeSelect.value === 'global' ? 'global' : 'project') as 'project' | 'global';
    const value = valInput.value;
    const snippet = snippetInput.value;
    if (!key) {
      errEl.textContent = isPt ? 'Informe o nome da chave.' : 'Secret key name is required.';
      return;
    }
    try {
      await api.setUserSecret(scope, key, value);
      if (snippet) {
        onApplyReplacement(snippet);
      }
      close();
      onNotify(
        isPt
          ? `Segredo "${key}" salvo no cofre criptografado.`
          : `Secret "${key}" saved to encrypted vault.`,
      );
    } catch (err) {
      errEl.textContent = (err as Error).message;
    }
  });
}
