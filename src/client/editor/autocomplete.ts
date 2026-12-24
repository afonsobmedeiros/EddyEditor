import {
  autocompletion,
  closeCompletion,
  completionKeymap,
  snippet,
  snippetCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { Prec, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { EddyConfig, LspCompletionItem, SnippetItem } from '../../shared/types.js';
import { lspClient, lspEditToChangeSpec } from './lspClient.js';

export interface PluginCompletionItem {
  label: string;
  detail?: string;
  info?: string;
  apply?: string;
  type?: string;
  boost?: number;
}

export type PluginCompletionProvider = (ctx: {
  languageId: string;
  filePath: string;
  lineBeforeCursor: string;
  prefix: string;
  explicit: boolean;
}) => PluginCompletionItem[] | Promise<PluginCompletionItem[]>;

const pluginCompletionProviders = new Map<
  string,
  { languageIds: Set<string>; provider: PluginCompletionProvider }
>();

export function registerPluginCompletionProvider(
  id: string,
  languageIds: string[],
  provider: PluginCompletionProvider,
): () => void {
  pluginCompletionProviders.set(id, {
    languageIds: new Set(languageIds.map((l) => l.toLowerCase())),
    provider,
  });
  return () => {
    pluginCompletionProviders.delete(id);
  };
}

interface KindMeta {
  cmType: string;
  label: string;
  badge: string;
  color: string;
}

const LSP_KIND_META: Record<number, KindMeta> = {
  1: { cmType: 'text', label: 'Text', badge: 'T', color: '#7f8a9c' },
  2: { cmType: 'method', label: 'Method', badge: 'M', color: '#c678dd' },
  3: { cmType: 'function', label: 'Function', badge: 'ƒ', color: '#c678dd' },
  4: { cmType: 'class', label: 'Constructor', badge: 'C', color: '#e5c07b' },
  5: { cmType: 'property', label: 'Field', badge: 'F', color: '#61afef' },
  6: { cmType: 'variable', label: 'Variable', badge: 'V', color: '#61afef' },
  7: { cmType: 'class', label: 'Class', badge: 'C', color: '#e5c07b' },
  8: { cmType: 'interface', label: 'Interface', badge: 'I', color: '#56b6c2' },
  9: { cmType: 'namespace', label: 'Module', badge: 'M', color: '#88c0d0' },
  10: { cmType: 'property', label: 'Property', badge: 'P', color: '#61afef' },
  11: { cmType: 'constant', label: 'Unit', badge: 'U', color: '#d19a66' },
  12: { cmType: 'constant', label: 'Value', badge: '#', color: '#d19a66' },
  13: { cmType: 'enum', label: 'Enum', badge: 'E', color: '#e5c07b' },
  14: { cmType: 'keyword', label: 'Keyword', badge: 'K', color: '#c678dd' },
  15: { cmType: 'snippet', label: 'Snippet', badge: 'S', color: '#98c379' },
  16: { cmType: 'constant', label: 'Color', badge: '■', color: '#e06c75' },
  17: { cmType: 'text', label: 'File', badge: 'F', color: '#88c0d0' },
  18: { cmType: 'variable', label: 'Reference', badge: 'R', color: '#88c0d0' },
  19: { cmType: 'namespace', label: 'Folder', badge: 'D', color: '#e5c07b' },
  20: { cmType: 'enum', label: 'EnumMember', badge: 'E', color: '#d19a66' },
  21: { cmType: 'constant', label: 'Constant', badge: 'K', color: '#d19a66' },
  22: { cmType: 'class', label: 'Struct', badge: 'S', color: '#e5c07b' },
  23: { cmType: 'function', label: 'Event', badge: '⚡', color: '#e06c75' },
  24: { cmType: 'keyword', label: 'Operator', badge: '±', color: '#56b6c2' },
  25: { cmType: 'type', label: 'TypeParam', badge: 'T', color: '#56b6c2' },
};

const FALLBACK_KIND_BY_TYPE: Record<string, KindMeta> = {
  snippet: LSP_KIND_META[15],
  keyword: LSP_KIND_META[14],
  class: LSP_KIND_META[7],
  function: LSP_KIND_META[3],
  property: LSP_KIND_META[10],
  variable: LSP_KIND_META[6],
  interface: LSP_KIND_META[8],
};

function getKindMeta(kind?: number, cmType?: string): KindMeta {
  if (kind && LSP_KIND_META[kind]) return LSP_KIND_META[kind];
  if (cmType && FALLBACK_KIND_BY_TYPE[cmType]) return FALLBACK_KIND_BY_TYPE[cmType];
  return { cmType: cmType || 'variable', label: 'Symbol', badge: '•', color: '#88c0d0' };
}

interface EddyCompletion extends Completion {
  _kindMeta?: KindMeta;
}

const BUILTIN_KEYWORDS: Record<string, string[]> = {
  csharp: [
    'abstract', 'as', 'async', 'await', 'base', 'bool', 'break', 'byte', 'case', 'catch',
    'char', 'class', 'const', 'continue', 'decimal', 'default', 'delegate', 'do', 'double',
    'else', 'enum', 'event', 'false', 'finally', 'float', 'for', 'foreach', 'get', 'if',
    'in', 'init', 'int', 'interface', 'internal', 'is', 'lock', 'long', 'namespace', 'new',
    'null', 'object', 'override', 'partial', 'private', 'protected', 'public', 'readonly',
    'record', 'ref', 'return', 'sealed', 'set', 'short', 'static', 'string', 'struct',
    'switch', 'this', 'throw', 'true', 'try', 'typeof', 'using', 'var', 'virtual', 'void',
    'while', 'yield',
  ],
  python: [
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'True', 'try', 'while', 'with', 'yield', 'match', 'case', 'self', 'cls',
  ],
  javascript: [
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
    'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
    'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of', 'return', 'static',
    'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void',
    'while', 'yield',
  ],
  typescript: [
    'abstract', 'any', 'as', 'async', 'await', 'boolean', 'break', 'case', 'catch', 'class',
    'const', 'continue', 'declare', 'default', 'else', 'enum', 'export', 'extends', 'false',
    'finally', 'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'infer',
    'interface', 'is', 'keyof', 'let', 'namespace', 'never', 'new', 'null', 'number', 'of',
    'override', 'private', 'protected', 'public', 'readonly', 'return', 'satisfies', 'static',
    'string', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined',
    'unknown', 'void', 'while',
  ],
  java: [
    'abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'continue',
    'default', 'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally', 'float',
    'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'new',
    'null', 'package', 'private', 'protected', 'public', 'record', 'return', 'sealed', 'short',
    'static', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'true', 'try',
    'var', 'void', 'while',
  ],
  css: [
    'align-items', 'background', 'background-color', 'border', 'border-radius', 'box-shadow',
    'box-sizing', 'color', 'cursor', 'display', 'flex', 'flex-direction', 'font-family',
    'font-size', 'font-weight', 'gap', 'grid', 'grid-template-columns', 'height', 'inset',
    'justify-content', 'line-height', 'margin', 'max-width', 'min-height', 'opacity', 'overflow',
    'padding', 'position', 'relative', 'absolute', 'fixed', 'sticky', 'transition', 'transform',
    'width', 'z-index', 'var', '@media', '@keyframes',
  ],
  html: [
    'div', 'span', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'button',
    'input', 'label', 'form', 'select', 'option', 'textarea', 'table', 'thead', 'tbody', 'tr',
    'td', 'th', 'ul', 'ol', 'li', 'a', 'img', 'script', 'style', 'link', 'meta', 'title',
  ],
  xml: [
    'version', 'encoding', 'xmlns', 'Project', 'PropertyGroup', 'ItemGroup', 'PackageReference',
    'TargetFramework', 'Include', 'Version', 'Grid', 'StackPanel', 'Button', 'TextBlock',
  ],
  kivy: [
    '#:kivy', '#:import', '#:set', '#:include', 'BoxLayout', 'GridLayout', 'FloatLayout',
    'RelativeLayout', 'AnchorLayout', 'StackLayout', 'ScrollView', 'ScreenManager', 'Screen',
    'Button', 'ToggleButton', 'Label', 'TextInput', 'Image', 'Slider', 'ProgressBar', 'CheckBox',
    'Switch', 'Popup', 'ModalView', 'RecycleView', 'Spinner', 'TabbedPanel', 'Widget',
    'canvas', 'canvas.before', 'canvas.after', 'Color', 'Rectangle', 'RoundedRectangle', 'Line',
    'orientation', 'size_hint', 'size_hint_x', 'size_hint_y', 'pos_hint', 'padding', 'spacing',
    'cols', 'rows', 'text', 'font_size', 'color', 'background_color', 'halign', 'valign',
    'text_size', 'multiline', 'hint_text', 'on_press', 'on_release', 'on_text', 'on_enter',
    'self', 'root', 'app', 'args', 'dp', 'sp', 'id',
  ],
  sql: [
    'SELECT', 'DISTINCT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'LIKE', 'BETWEEN', 'IS NULL',
    'IS NOT NULL', 'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN', 'ON', 'GROUP BY',
    'HAVING', 'ORDER BY', 'ASC', 'DESC', 'LIMIT', 'OFFSET', 'INSERT INTO', 'VALUES', 'UPDATE',
    'SET', 'DELETE FROM', 'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'CREATE INDEX', 'PRIMARY KEY',
    'FOREIGN KEY', 'REFERENCES', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'CASE', 'WHEN',
    'THEN', 'ELSE', 'END', 'WITH', 'UNION', 'UNION ALL',
  ],
  json: ['true', 'false', 'null'],
  powershell: [
    'param', 'function', 'filter', 'class', 'enum', 'begin', 'process', 'end', 'if', 'elseif',
    'else', 'switch', 'for', 'foreach', 'while', 'do', 'until', 'try', 'catch', 'finally',
    'throw', 'return', 'break', 'continue', 'CmdletBinding', 'Parameter', 'Mandatory',
    'Get-ChildItem', 'Get-Content', 'Set-Content', 'Get-Item', 'Test-Path', 'New-Item',
    'Remove-Item', 'Copy-Item', 'Move-Item', 'Where-Object', 'ForEach-Object', 'Select-Object',
    'Sort-Object', 'Group-Object', 'Measure-Object', 'Write-Host', 'Write-Output', 'Write-Error',
    'Write-Warning', 'Invoke-RestMethod', 'Invoke-WebRequest', 'ConvertTo-Json', 'ConvertFrom-Json',
    'Import-Module', 'Export-ModuleMember', '$true', '$false', '$null', '$PSVersionTable', '$PSScriptRoot',
  ],
};

const BUILTIN_SNIPPETS: Record<string, SnippetItem[]> = {
  csharp: [
    { label: 'cw', detail: 'Console.WriteLine', apply: 'Console.WriteLine(${1:value});', type: 'snippet' },
    { label: 'prop', detail: 'Auto-property', apply: 'public ${1:string} ${2:Name} { get; set; }', type: 'snippet' },
    { label: 'class', detail: 'Class declaration', apply: 'public class ${1:MyClass}\n{\n    ${2}\n}', type: 'snippet' },
    { label: 'asyncm', detail: 'Async method', apply: 'public async Task<${1:void}> ${2:RunAsync}()\n{\n    ${3}\n}', type: 'snippet' },
  ],
  python: [
    { label: 'def', detail: 'Function definition', apply: 'def ${1:name}(${2:args}):\n    ${3:pass}', type: 'snippet' },
    { label: 'class', detail: 'Class definition', apply: 'class ${1:MyClass}:\n    def __init__(self${2}):\n        ${3:pass}', type: 'snippet' },
    { label: 'ifmain', detail: '__main__ guard', apply: 'if __name__ == "__main__":\n    ${1:main()}', type: 'snippet' },
  ],
  javascript: [
    { label: 'clg', detail: 'console.log', apply: 'console.log(${1});', type: 'snippet' },
    { label: 'afn', detail: 'Async arrow function', apply: 'const ${1:fn} = async (${2}) => {\n  ${3}\n};', type: 'snippet' },
  ],
  typescript: [
    { label: 'clg', detail: 'console.log', apply: 'console.log(${1});', type: 'snippet' },
    { label: 'iface', detail: 'Interface declaration', apply: 'export interface ${1:Name} {\n  ${2:id}: ${3:string};\n}', type: 'snippet' },
    { label: 'afn', detail: 'Async function', apply: 'export async function ${1:name}(${2}): Promise<${3:void}> {\n  ${4}\n}', type: 'snippet' },
  ],
  java: [
    { label: 'psvm', detail: 'Main method', apply: 'public static void main(String[] args) {\n    ${1}\n}', type: 'snippet' },
    { label: 'sout', detail: 'System.out.println', apply: 'System.out.println(${1});', type: 'snippet' },
  ],
  kivy: [
    {
      label: 'kvrule',
      detail: 'Kivy widget rule',
      apply: '<${1:MyWidget}@BoxLayout>:\n    orientation: "${2:vertical}"\n    padding: dp(12)\n    spacing: dp(8)\n    ${3}',
      type: 'snippet',
    },
    {
      label: 'kvcanvas',
      detail: 'Canvas background block',
      apply: 'canvas.before:\n    Color:\n        rgba: ${1:0.15, 0.17, 0.22, 1}\n    RoundedRectangle:\n        pos: self.pos\n        size: self.size\n        radius: [dp(${2:8})]',
      type: 'snippet',
    },
    {
      label: 'kvbtn',
      detail: 'Kivy Button',
      apply: 'Button:\n    text: "${1:Click}"\n    size_hint_y: None\n    height: dp(${2:44})\n    on_release: ${3:root.on_click()}',
      type: 'snippet',
    },
  ],
  sql: [
    { label: 'sel', detail: 'SELECT query', apply: 'SELECT ${1:*}\nFROM ${2:table_name}\nWHERE ${3:1 = 1};', type: 'snippet' },
    { label: 'ctable', detail: 'CREATE TABLE', apply: 'CREATE TABLE ${1:table_name} (\n    id INT PRIMARY KEY,\n    ${2:name} VARCHAR(255) NOT NULL\n);', type: 'snippet' },
  ],
  powershell: [
    {
      label: 'psfn',
      detail: 'PowerShell function',
      apply: 'function ${1:Invoke-Task} {\n    [CmdletBinding()]\n    param(\n        [Parameter(Mandatory)]\n        [string]$${2:Name}\n    )\n    ${3}\n}',
      type: 'snippet',
    },
    {
      label: 'pstry',
      detail: 'Try/Catch block',
      apply: 'try {\n    ${1}\n} catch {\n    Write-Error $_.Exception.Message\n}',
      type: 'snippet',
    },
  ],
  html: [
    {
      label: 'html5',
      detail: 'HTML5 boilerplate',
      apply: '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <title>${1:Document}</title>\n</head>\n<body>\n  ${2}\n</body>\n</html>',
      type: 'snippet',
    },
  ],
};

function convertLspSnippetToCm(text: string): string {
  // Convert LSP snippet syntax ($0, $1, ${1:placeholder}) to CodeMirror snippet syntax (${placeholder}, ${})
  return text
    .replace(/\$\{(\d+):([^}]+)\}/g, '${$2}')
    .replace(/\$\{\d+\}/g, '${}')
    .replace(/\$0\b/g, '${}')
    .replace(/\$\d+\b/g, '${}');
}

function toSnippetOption(item: SnippetItem): EddyCompletion {
  const kindMeta = getKindMeta(undefined, item.type || 'snippet');
  const detail = item.detail ? `Snippet · ${item.detail}` : 'Snippet';
  if (item.apply.includes('${')) {
    const comp = snippetCompletion(item.apply, {
      label: item.label,
      detail,
      type: 'snippet',
      boost: 6,
    }) as EddyCompletion;
    comp._kindMeta = kindMeta;
    return comp;
  }
  return {
    label: item.label,
    detail,
    apply: item.apply,
    type: item.type || 'snippet',
    boost: 5,
    _kindMeta: kindMeta,
  };
}

function buildInfoNode(kindMeta: KindMeta, item: LspCompletionItem, autoImportEnabled: boolean): HTMLElement {
  const box = document.createElement('div');
  box.className = 'cm-lsp-info-card';

  const header = document.createElement('div');
  header.className = 'cm-lsp-info-header';
  const badge = document.createElement('span');
  badge.className = 'cm-kind-badge';
  badge.style.color = kindMeta.color;
  badge.style.borderColor = kindMeta.color;
  badge.textContent = kindMeta.label;
  header.appendChild(badge);

  if (item.labelDescription) {
    const src = document.createElement('span');
    src.className = 'cm-lsp-info-source';
    src.textContent = item.labelDescription;
    header.appendChild(src);
  }
  box.appendChild(header);

  if (item.detail) {
    const sig = document.createElement('pre');
    sig.className = 'cm-lsp-info-sig';
    sig.textContent = item.detail;
    box.appendChild(sig);
  }

  if (item.documentation) {
    const doc = document.createElement('div');
    doc.className = 'cm-lsp-info-doc';
    doc.textContent = item.documentation;
    box.appendChild(doc);
  }

  if (item.additionalTextEdits?.length && !autoImportEnabled) {
    const hint = document.createElement('div');
    hint.className = 'cm-lsp-info-hint';
    hint.textContent = 'Import available via Ctrl+. (or enable Auto-Import in Settings)';
    box.appendChild(hint);
  }

  return box;
}

function lspItemToCompletion(
  item: LspCompletionItem,
  index: number,
  languageId: string,
  autoImportOnAccept: boolean,
): EddyCompletion {
  const kindMeta = getKindMeta(item.kind);
  const shortDetail = item.detail && item.detail.length <= 36 ? item.detail : item.labelDescription;
  const detailText = shortDetail ? `${kindMeta.label} · ${shortDetail}` : kindMeta.label;
  const isSnippet = item.insertTextFormat === 2;

  // Higher boost for preselected and earlier sortText items (VS Code ranking)
  const boost = (item.preselect ? 80 : 40) - Math.min(index, 35) * 0.5;

  const applyFn = (view: EditorView, completion: Completion, from: number, to: number) => {
    const rawInsert = item.textEdit?.newText ?? item.insertText ?? item.label;
    const extraEdits = autoImportOnAccept ? item.additionalTextEdits : undefined;

    if (isSnippet) {
      // Apply additionalTextEdits first if autoImportOnAccept is enabled, then expand snippet
      const cmSnip = convertLspSnippetToCm(rawInsert);
      let insertFrom = from;
      let insertTo = to;
      if (item.textEdit) {
        const spec = lspEditToChangeSpec(view.state.doc, item.textEdit) as { from: number; to: number };
        insertFrom = spec.from;
        insertTo = spec.to;
      }
      snippet(cmSnip)(view, completion, insertFrom, insertTo);
      if (extraEdits?.length) {
        const changes = extraEdits.map((e) => lspEditToChangeSpec(view.state.doc, e));
        view.dispatch({ changes });
      }
      return;
    }

    const mainChange = item.textEdit
      ? lspEditToChangeSpec(view.state.doc, item.textEdit)
      : { from, to, insert: rawInsert };

    const allChanges = [
      mainChange,
      ...(extraEdits ? extraEdits.map((e) => lspEditToChangeSpec(view.state.doc, e)) : []),
    ];

    const mainSpec = mainChange as { from: number; to: number; insert: string };
    // Estimate cursor after main insert (adjusted if an import was inserted above)
    let offsetShift = 0;
    if (extraEdits?.length) {
      for (const e of extraEdits) {
        const spec = lspEditToChangeSpec(view.state.doc, e) as { from: number; to: number; insert: string };
        if (spec.to <= mainSpec.from) {
          offsetShift += spec.insert.length - (spec.to - spec.from);
        }
      }
    }

    view.dispatch({
      changes: allChanges,
      selection: { anchor: mainSpec.from + offsetShift + mainSpec.insert.length },
    });
  };

  return {
    label: item.filterText || item.label,
    displayLabel: item.labelDetail ? `${item.label}${item.labelDetail}` : item.label,
    detail: detailText,
    type: kindMeta.cmType,
    boost,
    _kindMeta: kindMeta,
    apply: applyFn,
    info: async () => {
      let fullItem = item;
      if (item.canResolve && item.id && (!item.documentation || !item.detail)) {
        const resolved = await lspClient.resolveCompletion(languageId, item.id);
        if (resolved) {
          fullItem = { ...item, ...resolved };
        }
      }
      return buildInfoNode(kindMeta, fullItem, autoImportOnAccept);
    },
  };
}

function getKivyContextualIds(docText: string): EddyCompletion[] {
  const ids: EddyCompletion[] = [];
  const seen = new Set<string>();
  const re = /^\s*id:\s*([A-Za-z_][A-Za-z0-9_]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(docText)) !== null) {
    const name = m[1];
    if (seen.has(name)) continue;
    seen.add(name);
    ids.push({
      label: name,
      detail: 'Widget ID',
      type: 'variable',
      boost: 12,
      _kindMeta: LSP_KIND_META[6],
    });
  }
  return ids;
}

function isSuppressedAtPos(state: EditorState, pos: number, languageId: string): boolean {
  const node = syntaxTree(state).resolveInner(pos, -1);
  const name = node.name.toLowerCase();
  // Never auto-popup inside comments
  if (name.includes('comment')) return true;
  // Never auto-popup inside strings/numbers (except markup/stylesheet/json where values are structured)
  if (name.includes('number')) return true;
  if (
    name.includes('string') &&
    languageId !== 'html' &&
    languageId !== 'css' &&
    languageId !== 'json' &&
    languageId !== 'xml'
  ) {
    return true;
  }
  return false;
}

function getAutoTriggerChars(languageId: string, serverTriggers: string[]): string[] {
  // Keep only high-signal structural triggers during automatic typing (avoid noisy space, quote, parens, braces)
  const allowed = new Set<string>(['.']);
  if (languageId === 'css' || languageId === 'kivy') allowed.add(':');
  if (languageId === 'html' || languageId === 'xml') {
    allowed.add('<');
    allowed.add('/');
  }
  if (languageId === 'powershell') allowed.add('-');
  return serverTriggers.filter((ch) => allowed.has(ch));
}

export function createAutocompleteExtension(
  filePath: string,
  languageId: string,
  config: EddyConfig,
): Extension {
  const ac = config.autocomplete;
  const langOverride = ac.languages?.[languageId];
  const isEnabled = langOverride?.enabled ?? ac.enabled;

  if (!isEnabled) {
    return [];
  }

  const useKeywords = langOverride?.keywords ?? true;
  const minWordLen = Math.max(1, ac.minWordLength || 2);
  const maxResults = Math.max(10, ac.maxResults || 40);
  const activateOnTyping = Boolean(ac.activateOnTyping);
  const useLsp = lspClient.isLspEnabled(languageId, config);

  const smartSource = async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (!activateOnTyping && !context.explicit) {
      return null;
    }

    // Anti-noise: never auto-popup inside comments, strings, or numeric literals
    if (!context.explicit && isSuppressedAtPos(context.state, context.pos, languageId)) {
      return null;
    }

    const serverTriggers = useLsp ? lspClient.getTriggerCharacters(languageId) : [];
    const autoTriggers = getAutoTriggerChars(languageId, serverTriggers);

    const charBefore = context.pos > 0 ? context.state.doc.sliceString(context.pos - 1, context.pos) : '';
    const twoBefore = context.pos > 1 ? context.state.doc.sliceString(context.pos - 2, context.pos) : '';
    // Ignore decimal point after digits (e.g. "3.") so typing floats never pops up member completion
    const isDecimalDot = charBefore === '.' && /^\d\.$/.test(twoBefore);

    const isTriggerChar =
      useLsp &&
      !isDecimalDot &&
      charBefore.length === 1 &&
      (context.explicit ? /\S/.test(charBefore) && serverTriggers.includes(charBefore) : autoTriggers.includes(charBefore));

    const word = context.matchBefore(/[\w$#:.-]+/);
    const ident = context.matchBefore(/[\w$]+/);

    // Ignore pure numeric tokens on automatic typing
    if (!context.explicit && ident && /^\d+$/.test(ident.text)) {
      return null;
    }

    if (!context.explicit && !isTriggerChar) {
      if (!ident || ident.text.length < minWordLen) {
        if (!(languageId === 'kivy' && word && word.text.startsWith('#:'))) {
          return null;
        }
      }
    }

    const from = isTriggerChar ? context.pos : ident ? ident.from : context.pos;
    const prefix = isTriggerChar ? '' : (ident?.text || '').toLowerCase();

    const options: EddyCompletion[] = [];
    const seenLabels = new Set<string>();

    // 1. Layer 2: Semantic LSP completions
    let lspReturnedItems = false;
    let lspIsIncomplete = false;
    if (useLsp && filePath) {
      const lineObj = context.state.doc.lineAt(context.pos);
      const docText = context.state.doc.toString();
      const view = context.view;

      // Only display loading badge on explicit Ctrl+Space (never distract while typing!)
      const showSpinner = context.explicit && !isTriggerChar && Boolean(view);
      if (showSpinner && view) {
        const status = lspClient.getStatus(languageId);
        const label =
          status?.status === 'ready'
            ? `Searching ${status.serverName || languageId}...`
            : `Starting ${status?.serverName || languageId} LSP...`;
        lspClient.showLoadingBadge(view, context.pos, label);
      }

      try {
        const requestLimit = isTriggerChar ? Math.max(maxResults, 80) : maxResults;
        const { items, isIncomplete } = await lspClient.requestCompletion(
          filePath,
          languageId,
          docText,
          lineObj.number - 1,
          context.pos - lineObj.from,
          {
            prefix,
            maxResults: requestLimit,
            triggerCharacter: isTriggerChar ? charBefore : undefined,
          },
        );

        if (context.aborted) return null;

        lspIsIncomplete = Boolean(isIncomplete);
        if (items.length > 0) {
          lspReturnedItems = true;
          items.slice(0, requestLimit).forEach((item, idx) => {
            const key = `${item.label}:${item.kind ?? 0}`;
            if (seenLabels.has(key)) return;
            seenLabels.add(key);
            options.push(lspItemToCompletion(item, idx, languageId, Boolean(ac.autoImportOnAccept)));
          });
        }
      } finally {
        if (showSpinner) lspClient.hideLoadingBadge();
      }
    }

    // 2. Layer 1: Snippets (strict prefix match when auto-typing; never on member access after '.')
    if (!isTriggerChar) {
      const matchesPrefix = (label: string) => {
        if (!prefix) return context.explicit;
        const lower = label.toLowerCase();
        return context.explicit ? lower.includes(prefix) : lower.startsWith(prefix);
      };

      const userSnippets = [
        ...(ac.customSnippets?.[languageId] || []),
        ...(ac.customSnippets?.['*'] || []),
        ...(langOverride?.snippets || []),
      ];
      for (const snip of userSnippets) {
        if (!snip.label || seenLabels.has(`snip:${snip.label}`)) continue;
        if (matchesPrefix(snip.label)) {
          seenLabels.add(`snip:${snip.label}`);
          options.push(toSnippetOption(snip));
        }
      }

      for (const snip of BUILTIN_SNIPPETS[languageId] || []) {
        if (seenLabels.has(`snip:${snip.label}`)) continue;
        if (matchesPrefix(snip.label)) {
          seenLabels.add(`snip:${snip.label}`);
          options.push(toSnippetOption(snip));
        }
      }

      // 3. Language keywords: ONLY for languages without an active LSP, or on explicit Ctrl+Space when LSP returned nothing
      const allowKeywords = useKeywords && (!useLsp || (context.explicit && !lspReturnedItems));
      if (allowKeywords) {
        for (const kw of BUILTIN_KEYWORDS[languageId] || []) {
          if (seenLabels.has(`kw:${kw}`)) continue;
          if (matchesPrefix(kw)) {
            seenLabels.add(`kw:${kw}`);
            options.push({
              label: kw,
              detail: 'Keyword',
              type: 'keyword',
              boost: 2,
              _kindMeta: LSP_KIND_META[14],
            });
          }
        }
      }

      // 4. Contextual Kivy widget IDs
      if (languageId === 'kivy') {
        for (const idOpt of getKivyContextualIds(context.state.doc.toString())) {
          if (matchesPrefix(idOpt.label)) {
            options.push(idOpt);
          }
        }
      }
    }

    if (options.length === 0) {
      return null;
    }

    const resultLimit = isTriggerChar ? Math.max(maxResults, 80) : maxResults;
    // When the LSP result was truncated/incomplete (e.g. DbContext with 300+ entities),
    // omit validFor so CodeMirror re-queries the LSP as the user types the member prefix!
    return {
      from,
      options: options.slice(0, resultLimit),
      ...(lspIsIncomplete ? {} : { validFor: /^[\w$]*$/ }),
    };
  };

  const forceTriggerCompletion = (view: EditorView) => {
    lspClient.cancelActiveCompletion();
    closeCompletion(view);
    // Defer 1 tick so CodeMirror drops any just-resolved previous source from `this.running`
    window.setTimeout(() => {
      startCompletion(view);
    }, 0);
    return true;
  };

  // Immediately trigger member completion when typing a structural trigger char (e.g. '.'),
  // canceling any slower in-flight identifier query so CodeMirror never swallows '.'!
  const triggerCharWatcher = activateOnTyping && useLsp
    ? EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        const isTyping = update.transactions.some((tr) => tr.isUserEvent('input.type'));
        if (!isTyping) return;
        const pos = update.state.selection.main.head;
        if (pos <= 0 || isSuppressedAtPos(update.state, pos, languageId)) return;
        const charBefore = update.state.doc.sliceString(pos - 1, pos);
        const twoBefore = pos > 1 ? update.state.doc.sliceString(pos - 2, pos) : '';
        if (twoBefore === '{{') {
          const langLower = languageId.toLowerCase();
          const hasPluginForLang = [...pluginCompletionProviders.values()].some(
            (p) => p.languageIds.has('*') || p.languageIds.has(langLower),
          );
          if (getPromptTagList(filePath, config) || hasPluginForLang) {
            forceTriggerCompletion(update.view);
            return;
          }
        }
        if (charBefore === '.' && /^\d\.$/.test(twoBefore)) return;
        const autoTriggers = getAutoTriggerChars(languageId, lspClient.getTriggerCharacters(languageId));
        if (autoTriggers.includes(charBefore)) {
          forceTriggerCompletion(update.view);
        }
      })
    : [];

  const pluginSource = async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (pluginCompletionProviders.size === 0) return null;
    const langLower = languageId.toLowerCase();
    const matching = [...pluginCompletionProviders.values()].filter(
      (p) => p.languageIds.has('*') || p.languageIds.has(langLower),
    );
    if (matching.length === 0) return null;

    const line = context.state.doc.lineAt(context.pos);
    const lineBeforeCursor = line.text.slice(0, context.pos - line.from);
    const braceMatch = context.matchBefore(/\{\{[A-Za-z0-9_]*\}?\}?/);
    const word = braceMatch || context.matchBefore(/[\w$@.-]+/);
    const prefix = word ? word.text : '';
    if (!context.explicit && prefix.length < 1 && !lineBeforeCursor.endsWith('.')) {
      return null;
    }

    const collected: EddyCompletion[] = [];
    for (const entry of matching) {
      try {
        const items = await entry.provider({
          languageId,
          filePath: filePath || '',
          lineBeforeCursor,
          prefix,
          explicit: context.explicit,
        });
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          if (!item?.label) continue;
          const meta = getKindMeta(undefined, item.type || 'keyword');
          collected.push({
            label: item.label,
            detail: item.detail,
            info: item.info,
            type: item.type || 'keyword',
            boost: item.boost ?? 5,
            apply: item.apply,
            _kindMeta: meta,
          });
        }
      } catch {
        // isolate plugin completion errors
      }
    }

    if (collected.length === 0) return null;
    const from = word ? word.from : context.pos;
    if (braceMatch) {
      const afterCursor = context.state.doc.sliceString(context.pos, context.pos + 2);
      const to = afterCursor === '}}' ? context.pos + 2 : afterCursor.startsWith('}') ? context.pos + 1 : context.pos;
      return { from, to, options: collected, validFor: /^\{\{[A-Za-z0-9_]*\}?\}?$/ };
    }
    return { from, options: collected, validFor: /^[\w$@.-]*$/ };
  };

  const promptTagSource = (context: CompletionContext): CompletionResult | null => {
    const tags = getPromptTagList(filePath, config);
    if (!tags) return null;
    const match = context.matchBefore(/\{\{[A-Za-z0-9_]*\}?\}?/);
    if (!match) {
      if (!context.explicit) return null;
      const meta = getKindMeta(undefined, 'variable');
      return {
        from: context.pos,
        options: tags.map((t) => ({
          label: t.token,
          detail: 'Prompt tag',
          info: t.description,
          type: 'variable',
          boost: 20,
          apply: t.token,
          _kindMeta: meta,
        })),
      };
    }
    const meta = getKindMeta(undefined, 'variable');
    const afterCursor = context.state.doc.sliceString(context.pos, context.pos + 2);
    const to = afterCursor === '}}' ? context.pos + 2 : afterCursor.startsWith('}') ? context.pos + 1 : context.pos;
    return {
      from: match.from,
      to,
      validFor: /^\{\{[A-Za-z0-9_]*\}?\}?$/,
      options: tags.map((t) => ({
        label: t.token,
        detail: 'Prompt tag',
        info: t.description,
        type: 'variable',
        boost: 20,
        apply: t.token,
        _kindMeta: meta,
      })),
    };
  };

  return [
    autocompletion({
      override: [promptTagSource, smartSource, pluginSource],
      activateOnTyping,
      activateOnTypingDelay: 120,
      defaultKeymap: false, // Registered explicitly at Prec.highest below so Ctrl+Space & Enter always win
      maxRenderedOptions: maxResults,
      closeOnBlur: true,
      icons: false,
      addToOptions: [
        {
          render(completion) {
            const c = completion as EddyCompletion;
            const meta = c._kindMeta || getKindMeta(undefined, c.type);
            const icon = document.createElement('span');
            icon.className = 'cm-eddy-kind-icon';
            icon.textContent = meta.badge;
            icon.style.color = meta.color;
            icon.style.borderColor = meta.color;
            icon.title = meta.label;
            return icon;
          },
          position: 20,
        },
      ],
    }),
    triggerCharWatcher,
    Prec.highest(
      keymap.of([
        { key: 'Ctrl-Space', run: forceTriggerCompletion },
        ...completionKeymap,
      ]),
    ),
  ];
}

interface PromptTagDef {
  token: string;
  description: string;
}

const AI_SYSTEM_PROMPT_TAGS: PromptTagDef[] = [
  { token: '{{WORKSPACE_ROOT}}', description: 'Caminho raiz do workspace atual' },
  { token: '{{DATE}}', description: 'Data atual (YYYY-MM-DD)' },
  { token: '{{OS}}', description: 'Sistema operacional atual (win32, linux, darwin)' },
];

function normalizePromptPath(p?: string): string {
  if (!p) return '';
  return p.replace(/^ext:/i, '').replace(/\\/g, '/').toLowerCase().trim();
}

function getPromptTagList(filePath: string | undefined, config: EddyConfig): PromptTagDef[] | null {
  const norm = normalizePromptPath(filePath);
  if (!norm) return null;
  const base = norm.split('/').pop() || '';
  const aiPromptPath = normalizePromptPath(config.ai?.systemPromptFile);
  if (base === 'ai-system-prompt.md' || (aiPromptPath && aiPromptPath === norm)) {
    return AI_SYSTEM_PROMPT_TAGS;
  }
  return null;
}

export const CONFIGURABLE_LANGUAGES = [
  'csharp',
  'python',
  'javascript',
  'typescript',
  'java',
  'css',
  'html',
  'xml',
  'kivy',
  'sql',
  'json',
  'powershell',
];
