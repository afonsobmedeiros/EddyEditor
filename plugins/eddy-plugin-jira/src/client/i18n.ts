/**
 * Independent i18n engine for the Jira plugin (`eddy-plugin-jira`).
 * Does NOT depend on Eddy Editor's core i18n engine.
 */

export type JiraPluginLanguage = 'pt-BR' | 'en';

let currentLang: JiraPluginLanguage = 'pt-BR';

export function setJiraLanguage(lang?: string): void {
  currentLang = lang === 'en' ? 'en' : 'pt-BR';
}

export function getJiraLanguage(): JiraPluginLanguage {
  return currentLang;
}

const DICT: Record<JiraPluginLanguage, Record<string, string>> = {
  'pt-BR': {
    // Settings
    'settings.language': 'Idioma do Plugin Jira',
    'settings.languageHint': 'Define o idioma exclusivo da interface deste plugin (independente do idioma do editor).',
    'settings.enableIntegration': 'Habilitar Integração com Jira',
    'settings.enableIntegrationHint': '(Aba lateral, abas de Issues no editor e CLI <code>eddy jira</code>)',
    'settings.vaultTitle': 'Cofre Criptografado',
    'settings.baseUrl': 'URL Base do Jira',
    'settings.instanceType': 'Tipo de Instância',
    'settings.instanceAuto': 'Detectar automaticamente',
    'settings.instanceServer': 'Jira Server / Data Center (PAT / v2)',
    'settings.instanceCloud': 'Jira Cloud (Atlassian.net)',
    'settings.authType': 'Autenticação',
    'settings.authPat': 'Personal Access Token (PAT — Bearer)',
    'settings.authBasic': 'E-mail + API Token (Basic)',
    'settings.email': 'E-mail (Jira Cloud / Basic)',
    'settings.tokenStored': 'Token armazenado com segurança ({source})',
    'settings.tokenSourceVault': 'Criptografado em ~/.eddy/secrets.json',
    'settings.tokenSourceEnv': 'Variável de ambiente',
    'settings.tokenMissing': 'Nenhum token salvo ainda',
    'settings.useActiveAiProfile': 'Usar perfil/CLI ativo do AI Chat',
    // Sidebar
    'sidebar.title': 'Jira',
    'sidebar.searchPlaceholder': 'Buscar issues ou digitar chave (ex: PROJ-123)...',
    'sidebar.newIssue': 'Nova Issue',
    'sidebar.refresh': 'Atualizar',
    'sidebar.settings': 'Configurações do Jira',
    'sidebar.notConfigured': 'Jira ainda não configurado.',
    'sidebar.configureNow': 'Configurar Jira',
    'sidebar.loading': 'Carregando issues...',
    'sidebar.noIssues': 'Nenhuma issue encontrada.',
    'sidebar.filterMy': 'Minhas Issues',
    'sidebar.filterAll': 'Todas',
    'sidebar.filterOpen': 'Abertas',
    // Issue View
    'issue.loading': 'Carregando {key}...',
    'issue.generateInsights': 'Gerar Insights',
    'issue.generatingInsights': 'Gerando Insights...',
    'issue.developTask': 'Desenvolver Task',
    'issue.startingDevelop': 'Iniciando...',
    'issue.insightsTitle': 'Insights & Contexto',
    'issue.insightsApproved': 'Insights revisados e aprovados',
    'issue.insightsApprovedHint': 'habilitar botão Desenvolver Task',
    'issue.noInsightsYet': 'Nenhum insight gerado ainda para {key}.',
    'issue.description': 'Descrição',
    'issue.noDescription': 'Sem descrição.',
    'issue.comments': 'Comentários',
    'issue.addComment': 'Adicionar Comentário',
    'issue.commentPlaceholder': 'Escreva um comentário...',
    'issue.sendComment': 'Enviar',
    'issue.attachments': 'Anexos',
    'issue.subtasks': 'Subtarefas',
    'issue.worklog': 'Registro de Trabalho',
    'issue.createBranch': 'Criar Branch',
    'issue.openInBrowser': 'Abrir no Jira',
    'issue.status': 'Status',
    'issue.priority': 'Prioridade',
    'issue.assignee': 'Responsável',
    'issue.reporter': 'Relator',
    'issue.unassigned': 'Não atribuído',
    // Modals
    'modal.createIssue': 'Criar Issue no Jira',
    'modal.project': 'Projeto',
    'modal.issueType': 'Tipo',
    'modal.summary': 'Resumo',
    'modal.cancel': 'Cancelar',
    'modal.create': 'Criar',
    'modal.close': 'Fechar',
  },
  en: {
    // Settings
    'settings.language': 'Jira Plugin Language',
    'settings.languageHint': 'Sets the display language exclusively for this plugin (independent of the editor language).',
    'settings.enableIntegration': 'Enable Jira Integration',
    'settings.enableIntegrationHint': '(Sidebar tab, Issue Editor tabs &amp; <code>eddy jira</code> CLI)',
    'settings.vaultTitle': 'Encrypted Vault',
    'settings.baseUrl': 'Jira Base URL',
    'settings.instanceType': 'Instance Type',
    'settings.instanceAuto': 'Auto-detect',
    'settings.instanceServer': 'Jira Server / Data Center (PAT / v2)',
    'settings.instanceCloud': 'Jira Cloud (Atlassian.net)',
    'settings.authType': 'Authentication',
    'settings.authPat': 'Personal Access Token (PAT — Bearer)',
    'settings.authBasic': 'Email + API Token (Basic)',
    'settings.email': 'Email (Jira Cloud / Basic)',
    'settings.tokenStored': 'Token stored securely ({source})',
    'settings.tokenSourceVault': 'Encrypted in ~/.eddy/secrets.json',
    'settings.tokenSourceEnv': 'Environment variable',
    'settings.tokenMissing': 'No token stored yet',
    'settings.useActiveAiProfile': 'Use active AI Chat profile/CLI',
    // Sidebar
    'sidebar.title': 'Jira',
    'sidebar.searchPlaceholder': 'Search issues or enter key (e.g. PROJ-123)...',
    'sidebar.newIssue': 'New Issue',
    'sidebar.refresh': 'Refresh',
    'sidebar.settings': 'Jira Settings',
    'sidebar.notConfigured': 'Jira is not configured yet.',
    'sidebar.configureNow': 'Configure Jira',
    'sidebar.loading': 'Loading issues...',
    'sidebar.noIssues': 'No issues found.',
    'sidebar.filterMy': 'My Issues',
    'sidebar.filterAll': 'All',
    'sidebar.filterOpen': 'Open',
    // Issue View
    'issue.loading': 'Loading {key}...',
    'issue.generateInsights': 'Generate Insights',
    'issue.generatingInsights': 'Generating Insights...',
    'issue.developTask': 'Develop Task',
    'issue.startingDevelop': 'Starting...',
    'issue.insightsTitle': 'Insights & Context',
    'issue.insightsApproved': 'Insights reviewed and approved',
    'issue.insightsApprovedHint': 'enable Develop Task button',
    'issue.noInsightsYet': 'No insights generated yet for {key}.',
    'issue.description': 'Description',
    'issue.noDescription': 'No description.',
    'issue.comments': 'Comments',
    'issue.addComment': 'Add Comment',
    'issue.commentPlaceholder': 'Write a comment...',
    'issue.sendComment': 'Send',
    'issue.attachments': 'Attachments',
    'issue.subtasks': 'Subtasks',
    'issue.worklog': 'Worklog',
    'issue.createBranch': 'Create Branch',
    'issue.openInBrowser': 'Open in Jira',
    'issue.status': 'Status',
    'issue.priority': 'Priority',
    'issue.assignee': 'Assignee',
    'issue.reporter': 'Reporter',
    'issue.unassigned': 'Unassigned',
    // Modals
    'modal.createIssue': 'Create Jira Issue',
    'modal.project': 'Project',
    'modal.issueType': 'Issue Type',
    'modal.summary': 'Summary',
    'modal.cancel': 'Cancel',
    'modal.create': 'Create',
    'modal.close': 'Close',
  },
};

export function jt(key: string, vars?: Record<string, string | number>): string {
  let text = DICT[currentLang]?.[key] ?? DICT.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return text;
}
