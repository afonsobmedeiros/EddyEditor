import {
  autocompletion,
  completionKeymap,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import type { EddyConfig, SnippetItem } from '../../shared/types.js';
import { store } from '../state.js';
import { lspClient } from './lspClient.js';

const BUILTIN_KEYWORDS: Record<string, string[]> = {
  csharp: [
    'abstract', 'as', 'async', 'await', 'base', 'bool', 'break', 'byte', 'case', 'catch',
    'char', 'class', 'const', 'continue', 'decimal', 'default', 'delegate', 'do', 'double',
    'else', 'enum', 'event', 'explicit', 'false', 'finally', 'float', 'for', 'foreach',
    'get', 'if', 'implicit', 'in', 'init', 'int', 'interface', 'internal', 'is', 'lock',
    'long', 'namespace', 'new', 'null', 'object', 'override', 'params', 'partial', 'private',
    'protected', 'public', 'readonly', 'record', 'ref', 'return', 'sealed', 'set', 'short',
    'static', 'string', 'struct', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'using',
    'var', 'virtual', 'void', 'while', 'yield', 'Task', 'IEnumerable', 'List', 'Dictionary',
    'Console', 'StringBuilder', 'DateTime', 'Guid',
  ],
  python: [
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'True', 'try', 'while', 'with', 'yield', 'match', 'case', 'self', 'cls', 'print',
    'len', 'range', 'enumerate', 'isinstance', 'dict', 'list', 'tuple', 'set', 'str', 'int',
    'float', 'bool', 'Path', 'dataclass', 'Optional', 'Any',
  ],
  javascript: [
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
    'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
    'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of', 'return', 'static',
    'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void',
    'while', 'yield', 'Promise', 'Array', 'Object', 'Map', 'Set', 'console', 'document', 'window',
  ],
  typescript: [
    'abstract', 'any', 'as', 'async', 'await', 'boolean', 'break', 'case', 'catch', 'class',
    'const', 'continue', 'declare', 'default', 'else', 'enum', 'export', 'extends', 'false',
    'finally', 'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'infer',
    'interface', 'is', 'keyof', 'let', 'namespace', 'never', 'new', 'null', 'number', 'of',
    'override', 'private', 'protected', 'public', 'readonly', 'Record', 'Partial', 'Pick',
    'Omit', 'Promise', 'return', 'satisfies', 'static', 'string', 'super', 'switch', 'this',
    'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'unknown', 'void', 'while',
  ],
  java: [
    'abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'continue',
    'default', 'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally', 'float',
    'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'new',
    'null', 'package', 'private', 'protected', 'public', 'record', 'return', 'sealed', 'short',
    'static', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'true', 'try',
    'var', 'void', 'while', 'String', 'List', 'Map', 'Set', 'Optional', 'System', 'Override',
  ],
  css: [
    'align-items', 'background', 'background-color', 'border', 'border-radius', 'box-shadow',
    'box-sizing', 'color', 'cursor', 'display', 'flex', 'flex-direction', 'font-family',
    'font-size', 'font-weight', 'gap', 'grid', 'grid-template-columns', 'height', 'inset',
    'justify-content', 'line-height', 'margin', 'max-width', 'min-height', 'opacity', 'overflow',
    'padding', 'position', 'relative', 'absolute', 'fixed', 'sticky', 'transition', 'transform',
    'width', 'z-index', 'var', '@media', '@keyframes', ':hover', ':focus', ':root',
  ],
  html: [
    'div', 'span', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'button',
    'input', 'label', 'form', 'select', 'option', 'textarea', 'table', 'thead', 'tbody', 'tr',
    'td', 'th', 'ul', 'ol', 'li', 'a', 'img', 'script', 'style', 'link', 'meta', 'title',
    'class', 'id', 'href', 'src', 'type', 'placeholder', 'aria-label',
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
      detail: 'HTML5 document boilerplate',
      apply: '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <title>${1:Document}</title>\n</head>\n<body>\n  ${2}\n</body>\n</html>',
      type: 'snippet',
    },
  ],
};

function collectWords(text: string, minLen: number, out: Set<string>, limit = 400) {
  const regex = /[A-Za-z_$#][A-Za-z0-9_$-]{1,64}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (out.size >= limit) break;
    const word = match[0];
    if (word.length >= minLen) {
      out.add(word);
    }
  }
}

function toCompletion(item: SnippetItem): Completion {
  if (item.apply.includes('${')) {
    return snippetCompletion(item.apply, {
      label: item.label,
      detail: item.detail || 'snippet',
      type: item.type || 'snippet',
      boost: 10,
    });
  }
  return {
    label: item.label,
    detail: item.detail,
    apply: item.apply,
    type: item.type || 'snippet',
    boost: 8,
  };
}

export function createAutocompleteExtension(languageId: string, config: EddyConfig): Extension {
  const ac = config.autocomplete;
  const langOverride = ac.languages?.[languageId];
  const isEnabled = langOverride?.enabled ?? ac.enabled;

  if (!isEnabled) {
    return [];
  }

  const useKeywords = langOverride?.keywords ?? true;
  const useBufferWords = langOverride?.bufferWords ?? true;
  const useOpenTabsWords = langOverride?.openTabsWords ?? ac.includeOpenTabs;
  const minWordLen = Math.max(1, ac.minWordLength || 2);
  const maxResults = Math.max(5, ac.maxResults || 30);

  const source = (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[\w$#:.-]+/);
    if (!word) return null;
    if (!context.explicit && word.text.length < minWordLen) return null;

    const prefix = word.text.toLowerCase();
    const options: Completion[] = [];
    const seen = new Set<string>();

    // 1. User custom snippets (highest priority)
    const userSnippets = [
      ...(ac.customSnippets?.[languageId] || []),
      ...(ac.customSnippets?.['*'] || []),
      ...(langOverride?.snippets || []),
    ];
    for (const snip of userSnippets) {
      if (!snip.label || seen.has(`s:${snip.label}`)) continue;
      if (snip.label.toLowerCase().includes(prefix)) {
        seen.add(`s:${snip.label}`);
        options.push(toCompletion(snip));
      }
    }

    // 2. Built-in language snippets
    for (const snip of BUILTIN_SNIPPETS[languageId] || []) {
      if (seen.has(`s:${snip.label}`)) continue;
      if (snip.label.toLowerCase().includes(prefix)) {
        seen.add(`s:${snip.label}`);
        options.push(toCompletion(snip));
      }
    }

    // 3. Language keywords
    if (useKeywords) {
      for (const kw of BUILTIN_KEYWORDS[languageId] || []) {
        if (seen.has(kw)) continue;
        if (kw.toLowerCase().includes(prefix)) {
          seen.add(kw);
          options.push({ label: kw, type: 'keyword', detail: languageId, boost: 2 });
        }
      }
    }

    // 4. Current buffer & open tabs words
    const harvested = new Set<string>();
    if (useBufferWords) {
      collectWords(context.state.doc.toString(), minWordLen, harvested, 500);
    }
    if (useOpenTabsWords) {
      const currentPath = store.get().activeTabPath;
      for (const tab of store.get().tabs) {
        if (tab.path === currentPath || tab.isBinary) continue;
        collectWords(tab.content, minWordLen, harvested, 800);
      }
    }

    for (const w of harvested) {
      if (w === word.text || seen.has(w)) continue;
      if (w.toLowerCase().includes(prefix)) {
        seen.add(w);
        options.push({ label: w, type: 'text', detail: 'word' });
      }
    }

    if (options.length === 0) return null;

    return {
      from: word.from,
      options: options.slice(0, maxResults),
    };
  };

  const useLsp = lspClient.isLspEnabled(languageId, config);

  const lspSource = async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (!useLsp) return null;
    const activeTab = store.getActiveTab();
    if (!activeTab) return null;

    const word = context.matchBefore(/[\w$]+/);
    if (!context.explicit && (!word || word.text.length < minWordLen)) {
      // Also allow member access completion after '.'
      const dot = context.matchBefore(/\.\w*/);
      if (!dot) return null;
    }

    const lineObj = context.state.doc.lineAt(context.pos);
    const items = await lspClient.requestCompletion(
      activeTab.path,
      languageId,
      lineObj.number - 1,
      context.pos - lineObj.from,
    );
    if (items.length === 0) return null;

    const from = word ? word.from : context.pos;
    const options: Completion[] = items.slice(0, maxResults).map((it) => ({
      label: it.label,
      detail: it.detail || 'LSP',
      info: it.documentation,
      apply: it.insertText || it.label,
      type: lspKindToCmType(it.kind),
      boost: 15,
    }));

    return { from, options };
  };

  return [
    autocompletion({
      override: useLsp ? [lspSource, source] : [source],
      activateOnTyping: ac.activateOnTyping,
      maxRenderedOptions: maxResults,
      closeOnBlur: true,
    }),
    keymap.of(completionKeymap),
  ];
}

function lspKindToCmType(kind?: number): string {
  switch (kind) {
    case 2:
    case 3:
    case 4:
      return 'function';
    case 5:
    case 10:
      return 'property';
    case 6:
      return 'variable';
    case 7:
      return 'class';
    case 8:
      return 'interface';
    case 9:
      return 'namespace';
    case 14:
      return 'keyword';
    case 15:
      return 'snippet';
    default:
      return 'text';
  }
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
