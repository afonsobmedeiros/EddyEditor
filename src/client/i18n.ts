import type { UiLanguage } from '../shared/types.js';

export type TranslationKey = keyof typeof EN_DICT;

const EN_DICT = {
  // General / Settings
  'settings.title': 'Settings',
  'settings.searchPlaceholder': 'Search settings...',
  'settings.scope.global': 'Global (~/.eddy/config.json)',
  'settings.scope.workspace': 'Workspace (.eddy/config.json)',
  'settings.save': 'Save',
  'settings.saved': 'Saved',
  'settings.reset': 'Reset',
  'settings.language.label': 'Interface Language',
  'settings.language.desc': 'Display language for Eddy menus, settings, and panels (default: English).',
  'settings.language.en': 'English (Default)',
  'settings.language.ptBR': 'Português (Brasil)',
  'settings.tab.editor': 'Editor',
  'settings.tab.autocomplete': 'Autocomplete',
  'settings.tab.lsp': 'LSP Servers',
  'settings.tab.debug': 'Debug',
  'settings.tab.ai': 'AI Chat',
  'settings.tab.plugins': 'Plugins',
  'settings.tab.browser': 'Browser',
  'settings.tab.terminal': 'Terminal',
  'settings.tab.explorer': 'Explorer',
  'settings.tab.privacy': 'Privacy',
  'settings.tab.raw': 'Raw JSON',

  // Activity Bar & Sidebar
  'activity.explorer': 'Explorer',
  'activity.debug': 'Run & Debug',
  'activity.git': 'Source Control',
  'activity.plugins': 'Plugins',
  'activity.settings': 'Settings',

  // Topbar
  'topbar.quickOpen': 'Quick Open (Ctrl+P)',
  'topbar.search': 'Search Workspace (Ctrl+Shift+F)',
  'topbar.split': 'Split Editor (Ctrl+\\)',
  'topbar.terminal': "Terminal (Ctrl+')",
  'topbar.ai': 'AI Chat (Ctrl+L)',
  'topbar.zen': 'Zen Mode (Alt+Z)',

  // Welcome Screen
  'welcome.openFolder': 'Open Local Folder',
  'welcome.cloneRepo': 'Clone Git Repository',
  'welcome.createShortcut': 'Create Desktop Shortcut',
  'welcome.recent': 'Recent Workspaces',
  'welcome.noRecent': 'No recent workspaces yet.',

  // Merge Conflict Modal
  'merge.title': 'Merge Conflict Resolver',
  'merge.acceptLocal': 'Accept branch {branch} (local)',
  'merge.acceptIncoming': 'Accept branch {branch} (incoming)',
  'merge.acceptMerge': 'Accept Merge',
  'merge.cancel': 'Cancel',
  'merge.preview': 'Result Preview',
} as const;

const PT_BR_DICT: Record<TranslationKey, string> = {
  // General / Settings
  'settings.title': 'Configurações',
  'settings.searchPlaceholder': 'Buscar configurações...',
  'settings.scope.global': 'Global (~/.eddy/config.json)',
  'settings.scope.workspace': 'Workspace (.eddy/config.json)',
  'settings.save': 'Salvar',
  'settings.saved': 'Salvo',
  'settings.reset': 'Restaurar',
  'settings.language.label': 'Idioma da Interface',
  'settings.language.desc': 'Idioma de exibição para menus, configurações e painéis do Eddy (padrão: Inglês).',
  'settings.language.en': 'English (Padrão)',
  'settings.language.ptBR': 'Português (Brasil)',
  'settings.tab.editor': 'Editor',
  'settings.tab.autocomplete': 'Autocomplete',
  'settings.tab.lsp': 'Servidores LSP',
  'settings.tab.debug': 'Depuração',
  'settings.tab.ai': 'AI Chat',
  'settings.tab.plugins': 'Plugins',
  'settings.tab.browser': 'Navegador',
  'settings.tab.terminal': 'Terminal',
  'settings.tab.explorer': 'Explorador',
  'settings.tab.privacy': 'Privacidade',
  'settings.tab.raw': 'JSON Bruto',

  // Activity Bar & Sidebar
  'activity.explorer': 'Explorador',
  'activity.debug': 'Executar e Depurar',
  'activity.git': 'Controle de Versão',
  'activity.plugins': 'Plugins',
  'activity.settings': 'Configurações',

  // Topbar
  'topbar.quickOpen': 'Abertura Rápida (Ctrl+P)',
  'topbar.search': 'Buscar no Workspace (Ctrl+Shift+F)',
  'topbar.split': 'Dividir Editor (Ctrl+\\)',
  'topbar.terminal': "Terminal (Ctrl+')",
  'topbar.ai': 'AI Chat (Ctrl+L)',
  'topbar.zen': 'Modo Zen (Alt+Z)',

  // Welcome Screen
  'welcome.openFolder': 'Abrir Pasta Local',
  'welcome.cloneRepo': 'Clonar Repositório Git',
  'welcome.createShortcut': 'Criar Atalho na Área de Trabalho',
  'welcome.recent': 'Workspaces Recentes',
  'welcome.noRecent': 'Nenhum workspace recente ainda.',

  // Merge Conflict Modal
  'merge.title': 'Resolvedor de Conflitos de Merge',
  'merge.acceptLocal': 'Aceitar alteração da branch {branch} (local)',
  'merge.acceptIncoming': 'Aceitar alteração da branch {branch} (entrada)',
  'merge.acceptMerge': 'Aceitar Merge',
  'merge.cancel': 'Cancelar',
  'merge.preview': 'Prévia do Resultado',
};

let currentLang: UiLanguage = 'en';
const listeners = new Set<(lang: UiLanguage) => void>();

export function getUiLanguage(): UiLanguage {
  return currentLang;
}

export function setUiLanguage(lang?: UiLanguage | string): void {
  const next: UiLanguage = lang === 'pt-BR' ? 'pt-BR' : 'en';
  if (next === currentLang) return;
  currentLang = next;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next;
  }
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // ignore listener errors
    }
  }
}

export function onUiLanguageChange(fn: (lang: UiLanguage) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key: TranslationKey, params?: Record<string, string | number>): string {
  const dict = currentLang === 'pt-BR' ? PT_BR_DICT : EN_DICT;
  let str: string = dict[key] ?? EN_DICT[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
  }
  return str;
}
