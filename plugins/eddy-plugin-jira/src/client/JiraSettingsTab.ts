import type {
  JiraAiRunnerMode,
  JiraAuthType,
  JiraConfig,
  JiraInstanceType,
  JiraPluginLanguage,
} from '../jiraTypes.js';
import { jt, setJiraLanguage } from './i18n.js';
import { iconSvg } from './runtimeBridge.js';
import { jiraClient } from './jiraClient.js';

export type AiProfileStatus = {
  id: string;
  name: string;
  model: string;
  enabled: boolean;
  provider?: string;
  cliCommand?: string;
  cliPreset?: string;
};
export type EddyConfigLike = { jira?: JiraConfig; [k: string]: unknown };

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface JiraSettingsTabOptions {
  onMutate: () => void;
  onNotify: (msg: string) => void;
  getAiProfiles: () => AiProfileStatus[];
  onOpenAiSettings: () => void;
  onOpenFile?: (relPath: string) => void;
}

export function renderJiraSettingsTab(
  container: HTMLElement,
  draft: EddyConfigLike,
  opts: JiraSettingsTabOptions,
): void {
  const { onMutate, onNotify, getAiProfiles, onOpenAiSettings, onOpenFile } = opts;
  if (!draft.jira) {
    draft.jira = {
      enabled: true,
      baseUrl: '',
      instanceType: 'auto',
      authType: 'pat',
      email: '',
      tokenEnv: 'JIRA_TOKEN',
      defaultProject: '',
      defaultJql: 'assignee = currentUser() ORDER BY updated DESC',
      maxResults: 50,
      branchPrefix: 'feature/',
      allowWriteActions: true,
    };
  }
  if (!draft.jira.workflow) {
    draft.jira.workflow = {
      runnerMode: 'ai-chat',
      aiProfileId: '',
      cliCommand: '',
      showInsightsButton: true,
      showDevelopButton: true,
      autoDiscoverMdFiles: true,
      projectMdFiles: [],
      baseBranch: 'develop',
      branchPattern: 'feature/{ID-TASK}-{slug-curto}',
      commitPattern: 'Conventional Commits -> feat({ID-TASK}): descrição imperativa em minúsculo',
      testCommand: '',
      prTemplate: 'Resumo técnico, motivação, como testar e checklist de impacto',
      defaultReviewers: '',
      customInsightsPrompt: '',
      customDevelopPrompt: '',
    };
  }

  const j = draft.jira;
  setJiraLanguage(j.language);
  const wf = j.workflow!;
  const status = jiraClient.getState().status;
  const aiProfiles = getAiProfiles();

  const profileOpts = [
    `<option value="" ${!wf.aiProfileId ? 'selected' : ''}>${escapeHtml(jt('settings.useActiveAiProfile'))}</option>`,
    ...aiProfiles.map((p) => {
      const tag = p.provider === 'cli-agent' ? `[CLI: ${p.cliCommand || p.cliPreset || 'cli'}]` : `[${p.provider}]`;
      return `<option value="${escapeAttr(p.id)}" ${wf.aiProfileId === p.id ? 'selected' : ''}>${escapeHtml(tag)} ${escapeHtml(p.name)}</option>`;
    }),
  ].join('');

  const vaultBadgeHtml = status?.vault
    ? `<span class="jira-vault-badge">${iconSvg('shield', 13)} ${escapeHtml(jt('settings.vaultTitle'))}: ${escapeHtml(status.vault.algorithm.toUpperCase())} (${escapeHtml(status.vault.keyProtection)})</span>`
    : `<span class="jira-vault-badge">${iconSvg('shield', 13)} ${escapeHtml(jt('settings.vaultTitle'))}: AES-256-GCM (OS-Protected Master Key)</span>`;

  const tokenStatusText = status?.hasToken
    ? jt('settings.tokenStored', {
        source: status.tokenSource === 'vault' ? jt('settings.tokenSourceVault') : jt('settings.tokenSourceEnv'),
      })
    : jt('settings.tokenMissing');

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <label class="checkbox-row">
          <input type="checkbox" id="jira-cfg-enabled" ${j.enabled !== false ? 'checked' : ''} />
          <strong>${escapeHtml(jt('settings.enableIntegration'))}</strong> ${jt('settings.enableIntegrationHint')}
        </label>
        ${vaultBadgeHtml}
      </div>

      <div class="form-grid">
        <div class="form-field full">
          <label>${escapeHtml(jt('settings.language'))}</label>
          <select id="jira-cfg-language">
            <option value="pt-BR" ${(j.language || 'pt-BR') === 'pt-BR' ? 'selected' : ''}>Português (Brasil)</option>
            <option value="en" ${j.language === 'en' ? 'selected' : ''}>English</option>
          </select>
          <span class="settings-hint">${escapeHtml(jt('settings.languageHint'))}</span>
        </div>

        <div class="form-field full">
          <label>${escapeHtml(jt('settings.baseUrl'))}</label>
          <input type="text" id="jira-cfg-url" value="${escapeAttr(j.baseUrl || '')}" placeholder="https://jira.company.com or https://company.atlassian.net" />
        </div>

        <div class="form-field">
          <label>${escapeHtml(jt('settings.instanceType'))}</label>
          <select id="jira-cfg-instance">
            <option value="auto" ${(j.instanceType || 'auto') === 'auto' ? 'selected' : ''}>${escapeHtml(jt('settings.instanceAuto'))}</option>
            <option value="server" ${j.instanceType === 'server' ? 'selected' : ''}>${escapeHtml(jt('settings.instanceServer'))}</option>
            <option value="cloud" ${j.instanceType === 'cloud' ? 'selected' : ''}>${escapeHtml(jt('settings.instanceCloud'))}</option>
          </select>
        </div>

        <div class="form-field">
          <label>Authentication Mode</label>
          <select id="jira-cfg-auth">
            <option value="pat" ${(j.authType || 'pat') === 'pat' ? 'selected' : ''}>Personal Access Token — PAT (Bearer)</option>
            <option value="basic" ${j.authType === 'basic' ? 'selected' : ''}>Basic Auth (Email/Username + API Token)</option>
          </select>
        </div>

        <div class="form-field">
          <label>Email / Username (required only for Basic Auth)</label>
          <input type="text" id="jira-cfg-email" value="${escapeAttr(j.email || '')}" placeholder="user@company.com" />
        </div>

        <div class="form-field">
          <label>Fallback Environment Variable</label>
          <input type="text" id="jira-cfg-token-env" value="${escapeAttr(j.tokenEnv || 'JIRA_TOKEN')}" placeholder="JIRA_TOKEN" />
        </div>

        <div class="form-field full" style="background:var(--bg-editor);border:1px solid var(--border);border-radius:6px;padding:10px 12px">
          <label style="display:flex;justify-content:space-between;align-items:center">
            <span>Personal Access Token (PAT) / API Token</span>
            <span style="font-size:11px;color:${status?.hasToken ? '#4ade80' : 'var(--fg-dim)'}" id="jira-token-status">${escapeHtml(tokenStatusText)}</span>
          </label>
          <div style="display:flex;gap:8px;margin-top:6px">
            <input type="password" id="jira-cfg-token" placeholder="${status?.hasToken ? '•••••••••••••••• (enter new token to replace)' : 'Paste Jira PAT or API token...'}" style="flex:1" autocomplete="off" />
            <button type="button" class="btn btn-primary" id="jira-btn-save-token">Save Encrypted</button>
            <button type="button" class="btn" id="jira-btn-clear-token">Clear</button>
          </div>
          <div style="font-size:11px;color:var(--fg-muted);margin-top:5px">
            Never stored in <code>config.json</code>. Encrypted with AES-256-GCM before writing to <code>~/.eddy/secrets.json</code> (with Windows DPAPI / OS-protected key wrapping).
          </div>
        </div>

        <div class="form-field">
          <label>Default Project Key (optional)</label>
          <input type="text" id="jira-cfg-project" value="${escapeAttr(j.defaultProject || '')}" placeholder="e.g. PROJ, APP" />
        </div>

        <div class="form-field">
          <label>Git Branch Prefix</label>
          <input type="text" id="jira-cfg-branch-prefix" value="${escapeAttr(j.branchPrefix || 'feature/')}" placeholder="feature/" />
        </div>

        <div class="form-field full">
          <label>Default JQL Filter</label>
          <input type="text" id="jira-cfg-jql" value="${escapeAttr(j.defaultJql || 'assignee = currentUser() ORDER BY updated DESC')}" />
        </div>

        <div class="form-field">
          <label>Max Issues Per Query</label>
          <input type="number" id="jira-cfg-max" min="10" max="100" value="${j.maxResults || 50}" />
        </div>

        <label class="checkbox-row" style="align-self:end;padding-bottom:6px">
          <input type="checkbox" id="jira-cfg-writes" ${j.allowWriteActions !== false ? 'checked' : ''} />
          Allow Write Actions (Create / Edit / Transition / Comment)
        </label>
      </div>

      <div style="display:flex;align-items:center;gap:10px;padding-top:4px;border-top:1px solid var(--border)">
        <button type="button" class="btn" id="jira-btn-test">${iconSvg('jira', 13)} Test Connection &amp; Permissions</button>
        <span style="font-size:11.5px;color:var(--fg-muted)">CLI usage: <code>eddy jira list --mine</code> · <code>eddy jira view KEY-123</code></span>
      </div>
      <div id="jira-test-result" style="font-size:12px"></div>

      <div class="jira-settings-section">
        <div class="jira-settings-section-title">
          <span style="display:inline-flex;align-items:center;gap:6px">${iconSvg('jira', 14)} Badge da Barra Lateral &amp; Notificações de Novas Tasks</span>
        </div>
        <div style="font-size:11.5px;color:var(--fg-muted)">
          O contador no ícone do Jira conta <strong>apenas tasks atribuídas a você</strong> que estejam nos status configurados abaixo. Periodicamente o Eddy verifica novas tasks nesses status e exibe um toast de notificação.
        </div>
        <div class="form-grid">
          <div class="form-field full">
            <label>Status monitorados para o Badge e Notificações (separados por vírgula)</label>
            <input type="text" id="jira-cfg-badge-statuses" value="${escapeAttr((j.badgeStatuses && j.badgeStatuses.length ? j.badgeStatuses : ['Backlog', 'To Do']).join(', '))}" placeholder="ex: Backlog, To Do, Open, A Fazer" />
          </div>
          <div class="form-field full">
            <label>Status que representam &ldquo;In Progress&rdquo; — expandidos por padrão na barra lateral (separados por vírgula)</label>
            <input type="text" id="jira-cfg-inprogress-statuses" value="${escapeAttr((j.inProgressStatuses && j.inProgressStatuses.length ? j.inProgressStatuses : ['In Progress']).join(', '))}" placeholder="ex: In Progress, Em Andamento, Doing, In Dev" />
          </div>
          <label class="checkbox-row">
            <input type="checkbox" id="jira-cfg-poll-enabled" ${j.pollEnabled !== false ? 'checked' : ''} />
            <span>Verificar novas tasks periodicamente em segundo plano</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="jira-cfg-notify-new" ${j.notifyNewTasks !== false ? 'checked' : ''} />
            <span>Exibir notificação (toast) quando chegar uma nova task</span>
          </label>
          <div class="form-field">
            <label>Intervalo de verificação (minutos)</label>
            <input type="number" id="jira-cfg-poll-interval" min="1" max="60" value="${Math.max(1, Math.min(60, Number(j.pollIntervalMinutes) || 5))}" />
          </div>
        </div>
      </div>

      <div class="jira-settings-section">
        <div class="jira-settings-section-title">
          <span style="display:inline-flex;align-items:center;gap:6px">${iconSvg('sparkles', 14)} AI Insights &amp; Development Workflow (<code>.insights/&lt;JIRA_ID&gt;/</code>)</span>
          <button type="button" class="btn" id="jira-btn-open-ai-settings" style="height:24px;font-size:11px;padding:0 8px">Configure AI CLIs...</button>
        </div>
        <div style="font-size:11.5px;color:var(--fg-muted)">
          Escolha qual CLI / Agente de IA executar nos botões <strong>Gerar Insights</strong> e <strong>Desenvolver Task</strong>, configure visibilidade, personalize os prompts e defina os padrões da equipe (pode salvar em <strong>Workspace</strong> para configurar por projeto).
        </div>
        <div class="form-grid">
          <label class="checkbox-row">
            <input type="checkbox" id="jira-wf-show-insights" ${wf.showInsightsButton !== false ? 'checked' : ''} />
            <span>Exibir botão <strong>Gerar Insights</strong> na janela da task</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="jira-wf-show-develop" ${wf.showDevelopButton !== false ? 'checked' : ''} />
            <span>Exibir botão <strong>Desenvolver Task</strong> na janela da task</span>
          </label>
          <div class="form-field">
            <label>Modo de Execução da IA</label>
            <select id="jira-wf-runner">
              <option value="ai-chat" ${(wf.runnerMode || 'ai-chat') === 'ai-chat' ? 'selected' : ''}>Eddy AI Chat Panel (Agent Mode — recomendado)</option>
              <option value="terminal" ${wf.runnerMode === 'terminal' ? 'selected' : ''}>Terminal Integrado (executar CLI diretamente)</option>
            </select>
          </div>
          <div class="form-field">
            <label>CLI / Perfil de IA (Eddy AI Chat)</label>
            <select id="jira-wf-profile">${profileOpts}</select>
          </div>
          <div class="form-field">
            <label>Comando CLI no Terminal (ex: claude, agy, gemini, codex)</label>
            <input type="text" id="jira-wf-cli" value="${escapeAttr(wf.cliCommand || '')}" placeholder="claude ou agy ou C:\\path\\to\\cli.exe" />
          </div>
          <label class="checkbox-row" style="align-self:end;padding-bottom:6px">
            <input type="checkbox" id="jira-wf-autodiscover-md" ${wf.autoDiscoverMdFiles !== false ? 'checked' : ''} />
            <span>Auto-descobrir arquivos <code>.md</code> do projeto (README, CLAUDE, AGENTS, docs)</span>
          </label>
          <div class="form-field full">
            <label>Arquivos <code>.md</code> de contexto adicionais do projeto (separados por vírgula)</label>
            <input type="text" id="jira-wf-md-files" value="${escapeAttr((wf.projectMdFiles || []).join(', '))}" placeholder="ex: docs/architecture.md, docs/conventions.md, .eddy/rules.md" />
          </div>

          <div class="form-field">
            <label>Branch Base</label>
            <input type="text" id="jira-wf-base-branch" value="${escapeAttr(wf.baseBranch || 'develop')}" placeholder="develop / main / release" />
          </div>
          <div class="form-field">
            <label>Padrão de Nome de Branch</label>
            <input type="text" id="jira-wf-branch-pattern" value="${escapeAttr(wf.branchPattern || 'feature/{ID-TASK}-{slug-curto}')}" placeholder="feature/{ID-TASK}-{slug-curto}" />
          </div>
          <div class="form-field full">
            <label>Padrão de Commit</label>
            <input type="text" id="jira-wf-commit-pattern" value="${escapeAttr(wf.commitPattern || 'Conventional Commits -> feat({ID-TASK}): descrição imperativa em minúsculo')}" />
          </div>
          <div class="form-field">
            <label>Comando de Testes Unitários/Integração</label>
            <input type="text" id="jira-wf-test-cmd" value="${escapeAttr(wf.testCommand || '')}" placeholder="ex: dotnet test / npm test / pytest" />
          </div>
          <div class="form-field">
            <label>Revisores Padrão de PR (opcional)</label>
            <input type="text" id="jira-wf-reviewers" value="${escapeAttr(wf.defaultReviewers || '')}" placeholder="ex: @tech-lead, @qa-owner" />
          </div>
          <div class="form-field full">
            <label>Template / Padrão de PR</label>
            <input type="text" id="jira-wf-pr-template" value="${escapeAttr(wf.prTemplate || 'Resumo técnico, motivação, como testar e checklist de impacto')}" />
          </div>

          <div class="form-field full" style="margin-top:4px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <label style="margin:0">Prompt Personalizado — <strong>Gerar Insights</strong> (Markdown)</label>
              <div style="display:flex;gap:5px">
                <button type="button" class="btn" id="jira-wf-edit-insights-tpl" style="height:24px;font-size:11.5px;padding:0 10px">Editar no Editor</button>
                <button type="button" class="btn" id="jira-wf-load-insights-tpl" style="height:24px;font-size:11px;padding:0 7px">Carregar Modelo Padrão</button>
                <button type="button" class="btn" id="jira-wf-clear-insights-tpl" style="height:24px;font-size:11px;padding:0 7px">Restaurar Padrão</button>
              </div>
            </div>
            <span class="settings-hint" id="jira-wf-insights-path" style="font-family:var(--font-mono);font-size:11px;display:block">
              ${escapeHtml(wf.customInsightsPromptFile || '~/.eddy/jira-insights-prompt.md (usando padrão do Eddy)')}
            </span>
          </div>

          <div class="form-field full">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <label style="margin:0">Prompt Personalizado — <strong>Desenvolver Task</strong> (Markdown)</label>
              <div style="display:flex;gap:5px">
                <button type="button" class="btn" id="jira-wf-edit-develop-tpl" style="height:24px;font-size:11.5px;padding:0 10px">Editar no Editor</button>
                <button type="button" class="btn" id="jira-wf-load-develop-tpl" style="height:24px;font-size:11px;padding:0 7px">Carregar Modelo Padrão</button>
                <button type="button" class="btn" id="jira-wf-clear-develop-tpl" style="height:24px;font-size:11px;padding:0 7px">Restaurar Padrão</button>
              </div>
            </div>
            <span class="settings-hint" id="jira-wf-develop-path" style="font-family:var(--font-mono);font-size:11px;display:block">
              ${escapeHtml(wf.customDevelopPromptFile || '~/.eddy/jira-develop-prompt.md (usando padrão do Eddy)')}
            </span>
            <div class="jira-tpl-vars" style="margin-top:6px">
              <span style="font-size:10.5px;color:var(--fg-dim)">Variáveis (autocomplete <code>{{</code> ativo no editor):</span>
              ${['{{KEY}}', '{{SUMMARY}}', '{{INSIGHTS_DIR}}', '{{SNAPSHOT_FILE}}', '{{PROJECT_MD_FILES}}', '{{EXISTING_INSIGHTS}}', '{{TEAM_STANDARDS}}', '{{CONTEXT_SECTION}}', '{{BASE_BRANCH}}', '{{BRANCH_PATTERN}}', '{{COMMIT_PATTERN}}', '{{TEST_COMMAND}}', '{{PR_TEMPLATE}}']
                .map((v) => `<button type="button" class="jira-var-chip" data-copy-var="${v}">${v}</button>`)
                .join('')}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const sync = () => {
    j.enabled = Boolean((container.querySelector('#jira-cfg-enabled') as HTMLInputElement).checked);
    const langSel = container.querySelector('#jira-cfg-language') as HTMLSelectElement | null;
    if (langSel) {
      const nextLang = (langSel.value === 'en' ? 'en' : 'pt-BR') as JiraPluginLanguage;
      if (j.language !== nextLang) {
        j.language = nextLang;
        setJiraLanguage(nextLang);
        onMutate();
        renderJiraSettingsTab(container, draft, opts);
        return;
      }
      j.language = nextLang;
    }
    j.baseUrl = (container.querySelector('#jira-cfg-url') as HTMLInputElement).value.trim();
    j.instanceType = (container.querySelector('#jira-cfg-instance') as HTMLSelectElement).value as JiraInstanceType;
    j.authType = (container.querySelector('#jira-cfg-auth') as HTMLSelectElement).value as JiraAuthType;
    j.email = (container.querySelector('#jira-cfg-email') as HTMLInputElement).value.trim();
    j.tokenEnv = (container.querySelector('#jira-cfg-token-env') as HTMLInputElement).value.trim();
    j.defaultProject = (container.querySelector('#jira-cfg-project') as HTMLInputElement).value.trim().toUpperCase();
    j.branchPrefix = (container.querySelector('#jira-cfg-branch-prefix') as HTMLInputElement).value;
    j.defaultJql = (container.querySelector('#jira-cfg-jql') as HTMLInputElement).value.trim();
    j.maxResults = Math.max(10, Math.min(100, Number((container.querySelector('#jira-cfg-max') as HTMLInputElement).value) || 50));
    j.allowWriteActions = Boolean((container.querySelector('#jira-cfg-writes') as HTMLInputElement).checked);
    const badgeStatusesRaw = (container.querySelector('#jira-cfg-badge-statuses') as HTMLInputElement)?.value || '';
    const parsedBadgeStatuses = badgeStatusesRaw.split(',').map((s) => s.trim()).filter(Boolean);
    j.badgeStatuses = parsedBadgeStatuses.length > 0 ? parsedBadgeStatuses : ['Backlog', 'To Do'];
    const inProgressRaw = (container.querySelector('#jira-cfg-inprogress-statuses') as HTMLInputElement)?.value || '';
    const parsedInProgress = inProgressRaw.split(',').map((s) => s.trim()).filter(Boolean);
    j.inProgressStatuses = parsedInProgress.length > 0 ? parsedInProgress : ['In Progress'];
    j.pollEnabled = Boolean((container.querySelector('#jira-cfg-poll-enabled') as HTMLInputElement)?.checked);
    j.notifyNewTasks = Boolean((container.querySelector('#jira-cfg-notify-new') as HTMLInputElement)?.checked);
    j.pollIntervalMinutes = Math.max(
      1,
      Math.min(60, Number((container.querySelector('#jira-cfg-poll-interval') as HTMLInputElement)?.value) || 5),
    );

    wf.showInsightsButton = Boolean((container.querySelector('#jira-wf-show-insights') as HTMLInputElement).checked);
    wf.showDevelopButton = Boolean((container.querySelector('#jira-wf-show-develop') as HTMLInputElement).checked);
    wf.runnerMode = (container.querySelector('#jira-wf-runner') as HTMLSelectElement).value as JiraAiRunnerMode;
    wf.aiProfileId = (container.querySelector('#jira-wf-profile') as HTMLSelectElement).value;
    wf.cliCommand = (container.querySelector('#jira-wf-cli') as HTMLInputElement).value.trim();
    wf.autoDiscoverMdFiles = Boolean((container.querySelector('#jira-wf-autodiscover-md') as HTMLInputElement).checked);
    const mdRaw = (container.querySelector('#jira-wf-md-files') as HTMLInputElement).value;
    wf.projectMdFiles = mdRaw.split(',').map((s) => s.trim()).filter(Boolean);
    wf.baseBranch = (container.querySelector('#jira-wf-base-branch') as HTMLInputElement).value.trim();
    wf.branchPattern = (container.querySelector('#jira-wf-branch-pattern') as HTMLInputElement).value.trim();
    wf.commitPattern = (container.querySelector('#jira-wf-commit-pattern') as HTMLInputElement).value.trim();
    wf.testCommand = (container.querySelector('#jira-wf-test-cmd') as HTMLInputElement).value.trim();
    wf.defaultReviewers = (container.querySelector('#jira-wf-reviewers') as HTMLInputElement).value.trim();
    wf.prTemplate = (container.querySelector('#jira-wf-pr-template') as HTMLInputElement).value.trim();

    onMutate();
  };

  const openJiraPromptFile = async (kind: 'insights' | 'develop', action: 'open' | 'loadDefault' | 'reset') => {
    try {
      const currentPath = kind === 'insights' ? wf.customInsightsPromptFile : wf.customDevelopPromptFile;
      const inlineFallback = kind === 'insights' ? wf.customInsightsPrompt : wf.customDevelopPrompt;
      const res = await jiraClient.ensurePromptFile({ kind, action, filePath: currentPath, inlineFallback });
      if (kind === 'insights') {
        wf.customInsightsPromptFile = action === 'reset' ? '' : res.filePath;
        wf.customInsightsPrompt = '';
        const el = container.querySelector<HTMLElement>('#jira-wf-insights-path');
        if (el) el.textContent = wf.customInsightsPromptFile || '~/.eddy/jira-insights-prompt.md (usando padrão do Eddy)';
      } else {
        wf.customDevelopPromptFile = action === 'reset' ? '' : res.filePath;
        wf.customDevelopPrompt = '';
        const el = container.querySelector<HTMLElement>('#jira-wf-develop-path');
        if (el) el.textContent = wf.customDevelopPromptFile || '~/.eddy/jira-develop-prompt.md (usando padrão do Eddy)';
      }
      onMutate();
      if (action === 'reset') {
        onNotify(`Prompt de ${kind === 'insights' ? 'Insights' : 'Desenvolver Task'} restaurado para o padrão do Eddy.`);
      } else {
        onOpenFile?.(res.openPath);
        onNotify(
          action === 'loadDefault'
            ? `Modelo padrão de ${kind === 'insights' ? 'Insights' : 'Desenvolver Task'} carregado no editor.`
            : `Prompt de ${kind === 'insights' ? 'Insights' : 'Desenvolver Task'} aberto no editor.`,
        );
      }
    } catch (err) {
      onNotify(`Falha ao abrir prompt: ${(err as Error).message}`);
    }
  };

  container.querySelector('#jira-wf-edit-insights-tpl')?.addEventListener('click', () => void openJiraPromptFile('insights', 'open'));
  container.querySelector('#jira-wf-load-insights-tpl')?.addEventListener('click', () => void openJiraPromptFile('insights', 'loadDefault'));
  container.querySelector('#jira-wf-clear-insights-tpl')?.addEventListener('click', () => void openJiraPromptFile('insights', 'reset'));
  container.querySelector('#jira-wf-edit-develop-tpl')?.addEventListener('click', () => void openJiraPromptFile('develop', 'open'));
  container.querySelector('#jira-wf-load-develop-tpl')?.addEventListener('click', () => void openJiraPromptFile('develop', 'loadDefault'));
  container.querySelector('#jira-wf-clear-develop-tpl')?.addEventListener('click', () => void openJiraPromptFile('develop', 'reset'));
  container.querySelectorAll<HTMLButtonElement>('[data-copy-var]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const token = btn.dataset.copyVar || '';
      void navigator.clipboard.writeText(token).then(
        () => onNotify(`Variável ${token} copiada`),
        () => onNotify(token),
      );
    });
  });

  container.querySelector('#jira-btn-open-ai-settings')?.addEventListener('click', () => {
    sync();
    onOpenAiSettings();
  });

  container.querySelectorAll('input, select').forEach((el) => {
    if (el.id === 'jira-cfg-token') return;
    el.addEventListener('change', sync);
    el.addEventListener('input', sync);
  });

  const tokenInput = container.querySelector('#jira-cfg-token') as HTMLInputElement;
  const tokenStatusEl = container.querySelector('#jira-token-status') as HTMLElement;

  container.querySelector('#jira-btn-save-token')?.addEventListener('click', async () => {
    const val = tokenInput.value.trim();
    if (!val) {
      onNotify('Enter a Jira token to save.');
      return;
    }
    try {
      const res = await jiraClient.saveTokenSecret(val);
      tokenInput.value = '';
      tokenInput.placeholder = '•••••••••••••••• (stored encrypted)';
      tokenStatusEl.textContent = `Token stored encrypted (${res.vault.algorithm.toUpperCase()} / ${res.vault.keyProtection})`;
      tokenStatusEl.style.color = '#4ade80';
      onNotify('Jira token encrypted and saved to ~/.eddy/secrets.json');
    } catch (err) {
      onNotify(`Failed to save token: ${(err as Error).message}`);
    }
  });

  container.querySelector('#jira-btn-clear-token')?.addEventListener('click', async () => {
    try {
      await jiraClient.saveTokenSecret('');
      tokenInput.value = '';
      tokenInput.placeholder = 'Paste Jira PAT or API token...';
      tokenStatusEl.textContent = 'Token cleared';
      tokenStatusEl.style.color = 'var(--fg-dim)';
      onNotify('Jira token removed from vault');
    } catch (err) {
      onNotify(`Failed to clear token: ${(err as Error).message}`);
    }
  });

  const testResultEl = container.querySelector('#jira-test-result') as HTMLElement;
  container.querySelector('#jira-btn-test')?.addEventListener('click', async () => {
    sync();
    const btn = container.querySelector('#jira-btn-test') as HTMLButtonElement;
    btn.disabled = true;
    testResultEl.innerHTML = `<span style="color:var(--fg-muted)">Testing Jira connection &amp; checking permissions...</span>`;
    try {
      const res = await jiraClient.testConnection({
        baseUrl: j.baseUrl,
        instanceType: j.instanceType,
        authType: j.authType,
        email: j.email,
        token: tokenInput.value.trim() || undefined,
      });

      if (res.connected) {
        const corePermKeys = [
          'BROWSE_PROJECTS',
          'CREATE_ISSUES',
          'EDIT_ISSUES',
          'TRANSITION_ISSUES',
          'ADD_COMMENTS',
          'ASSIGN_ISSUES',
          'WORK_ON_ISSUES',
          'DELETE_ISSUES',
        ];
        const permPills = res.permissions
          ? corePermKeys
              .filter((k) => k in res.permissions!)
              .map((k) => {
                const ok = Boolean(res.permissions![k]);
                return `<span class="jira-perm-pill ${ok ? 'ok' : 'no'}">${ok ? '✓' : '✗'} ${escapeHtml(k)}</span>`;
              })
              .join('')
          : '';
        testResultEl.innerHTML = `
          <div style="padding:10px 12px;border-radius:6px;background:rgba(34,197,94,0.1);border:1px solid rgba(34,197,94,0.3)">
            <div style="color:#4ade80;font-weight:600">
              Connected to ${escapeHtml(res.serverInfo?.serverTitle || 'Jira')} ${escapeHtml(res.serverInfo?.version || '')} (${escapeHtml(res.serverInfo?.deploymentType || '')})
            </div>
            <div style="color:var(--fg);margin-top:3px">
              Signed in as <strong>${escapeHtml(res.user?.displayName || '')}</strong> (${escapeHtml(res.user?.name || '')})
            </div>
            ${permPills ? `<div class="jira-perm-pills">${permPills}</div>` : ''}
          </div>
        `;
      } else {
        testResultEl.innerHTML = `
          <div style="padding:10px 12px;border-radius:6px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);color:#f87171">
            Connection failed: ${escapeHtml(res.error || 'Unknown error')}
          </div>
        `;
      }
    } catch (err) {
      testResultEl.innerHTML = `<div style="color:#f87171">Test failed: ${escapeHtml((err as Error).message)}</div>`;
    } finally {
      btn.disabled = false;
    }
  });
}
