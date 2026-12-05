import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { StreamLanguage, type StringStream } from '@codemirror/language';
import { csharp } from '@codemirror/legacy-modes/mode/clike';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import type { Extension } from '@codemirror/state';

/**
 * Custom CodeMirror 6 StreamLanguage for Kivy (.kv) files.
 * Highlights directives (#:kivy, #:import, #:set), class rules (<MyWidget@BoxLayout>:),
 * widget declarations, canvas blocks, property keys, events (on_*), Python expressions,
 * strings, numbers, and comments.
 */
const kivyLanguage = StreamLanguage.define<{ inString: string | null }>({
  name: 'kivy',
  startState: () => ({ inString: null }),
  token(stream: StringStream, state) {
    if (state.inString) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === '\\') {
          stream.next();
        } else if (ch === state.inString) {
          state.inString = null;
          return 'string';
        }
      }
      return 'string';
    }

    if (stream.eatSpace()) return null;

    // Kivy directives: #:kivy 2.0, #:import, #:set, #:include
    if (stream.sol() && stream.match(/^#:[a-zA-Z_]+/)) {
      return 'meta';
    }

    // Comments
    if (stream.peek() === '#') {
      stream.skipToEnd();
      return 'comment';
    }

    // Rule headers: <MyWidget@BoxLayout>: or <Button>:
    if (stream.match(/^<[^>]+>:/)) {
      return 'className';
    }

    // Strings
    const quote = stream.peek();
    if (quote === '"' || quote === "'") {
      stream.next();
      state.inString = quote;
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === '\\') {
          stream.next();
        } else if (ch === state.inString) {
          state.inString = null;
          break;
        }
      }
      return 'string';
    }

    // Canvas blocks
    if (stream.match(/^(?:canvas\.before|canvas\.after|canvas)(?=\s*:)/)) {
      return 'keyword';
    }

    // Event handlers: on_press:, on_release:, on_touch_down:
    if (stream.match(/^on_[a-zA-Z0-9_]+(?=\s*:)/)) {
      return 'function';
    }

    // Widget declaration (PascalCase followed by :)
    if (stream.match(/^[A-Z][a-zA-Z0-9_]*(?=\s*:)/)) {
      return 'typeName';
    }

    // Property key (snake_case followed by :)
    if (stream.match(/^[a-z_][a-zA-Z0-9_]*(?=\s*:)/)) {
      return 'propertyName';
    }

    // Built-in Kivy/Python keywords
    if (
      stream.match(
        /^(?:self|root|app|args|True|False|None|if|else|elif|for|in|not|and|or|lambda|dp|sp|pt|px|cm|mm|inch)\b/,
      )
    ) {
      return 'keyword';
    }

    // Numbers (including dp/sp units)
    if (stream.match(/^-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)(?:dp|sp|px|pt|cm|mm)?\b/)) {
      return 'number';
    }

    // Operators / punctuation
    if (stream.match(/^[+\-*/%=<>!&|:@,.()[\]{}]/)) {
      return 'operator';
    }

    // Identifiers
    if (stream.match(/^[a-zA-Z_][a-zA-Z0-9_]*/)) {
      return 'variableName';
    }

    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '#' },
  },
});

const csharpLanguage = StreamLanguage.define(csharp);
const powershellLanguage = StreamLanguage.define(powerShell);
const rubyLanguage = StreamLanguage.define(ruby);
const shellLanguage = StreamLanguage.define(shell);
const tomlLanguage = StreamLanguage.define(toml);

export interface LanguageDescriptor {
  id: string;
  label: string;
  badge: string;
  color: string;
  extension: () => Extension;
}

const LANGUAGES: Record<string, LanguageDescriptor> = {
  csharp: {
    id: 'csharp',
    label: 'C#',
    badge: 'C#',
    color: '#9b72cf',
    extension: () => csharpLanguage,
  },
  python: {
    id: 'python',
    label: 'Python',
    badge: 'PY',
    color: '#4b8bbe',
    extension: () => python(),
  },
  ruby: {
    id: 'ruby',
    label: 'Ruby',
    badge: 'RB',
    color: '#cc342d',
    extension: () => rubyLanguage,
  },
  javascript: {
    id: 'javascript',
    label: 'JavaScript',
    badge: 'JS',
    color: '#f0db4f',
    extension: () => javascript({ jsx: true }),
  },
  typescript: {
    id: 'typescript',
    label: 'TypeScript',
    badge: 'TS',
    color: '#3178c6',
    extension: () => javascript({ typescript: true, jsx: true }),
  },
  java: {
    id: 'java',
    label: 'Java',
    badge: 'JV',
    color: '#e76f00',
    extension: () => java(),
  },
  css: {
    id: 'css',
    label: 'CSS',
    badge: 'CS',
    color: '#42a5f5',
    extension: () => css(),
  },
  html: {
    id: 'html',
    label: 'HTML',
    badge: 'HT',
    color: '#e44d26',
    extension: () => html(),
  },
  xml: {
    id: 'xml',
    label: 'XML',
    badge: 'XM',
    color: '#e5924c',
    extension: () => xml(),
  },
  kivy: {
    id: 'kivy',
    label: 'Kivy',
    badge: 'KV',
    color: '#56b6c2',
    extension: () => kivyLanguage,
  },
  sql: {
    id: 'sql',
    label: 'SQL',
    badge: 'SQ',
    color: '#d19a66',
    extension: () => sql(),
  },
  json: {
    id: 'json',
    label: 'JSON',
    badge: '{}',
    color: '#98c379',
    extension: () => json(),
  },
  powershell: {
    id: 'powershell',
    label: 'PowerShell',
    badge: 'PS',
    color: '#5391fe',
    extension: () => powershellLanguage,
  },
  markdown: {
    id: 'markdown',
    label: 'Markdown',
    badge: 'MD',
    color: '#88c0d0',
    extension: () => markdown(),
  },
  yaml: {
    id: 'yaml',
    label: 'YAML',
    badge: 'YM',
    color: '#e06c75',
    extension: () => yaml(),
  },
  shell: {
    id: 'shell',
    label: 'Shell',
    badge: 'SH',
    color: '#89e051',
    extension: () => shellLanguage,
  },
  toml: {
    id: 'toml',
    label: 'TOML',
    badge: 'TM',
    color: '#9c4221',
    extension: () => tomlLanguage,
  },
  plaintext: {
    id: 'plaintext',
    label: 'Plain Text',
    badge: 'TX',
    color: '#7f8999',
    extension: () => [],
  },
};

const EXT_TO_LANG: Record<string, string> = {
  // C#
  cs: 'csharp',
  csx: 'csharp',
  // Python
  py: 'python',
  pyw: 'python',
  pyi: 'python',
  // Ruby
  rb: 'ruby',
  rake: 'ruby',
  gemspec: 'ruby',
  // JavaScript
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  // TypeScript
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  // Java
  java: 'java',
  // CSS & derivatives
  css: 'css',
  scss: 'css',
  less: 'css',
  // HTML & derivatives
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  // XML & derivatives (.csproj, .xaml, .svg, etc.)
  xml: 'xml',
  xaml: 'xml',
  axaml: 'xml',
  csproj: 'xml',
  vbproj: 'xml',
  fsproj: 'xml',
  sln: 'plaintext',
  props: 'xml',
  targets: 'xml',
  svg: 'xml',
  config: 'xml',
  plist: 'xml',
  resx: 'xml',
  // Kivy
  kv: 'kivy',
  // SQL
  sql: 'sql',
  ddl: 'sql',
  dml: 'sql',
  // JSON
  json: 'json',
  jsonc: 'json',
  // PowerShell
  ps1: 'powershell',
  psm1: 'powershell',
  psd1: 'powershell',
  // Extras
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  toml: 'toml',
};

export function detectLanguage(filePath: string): LanguageDescriptor {
  const base = filePath.split('/').pop() || filePath;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx > 0) {
    const ext = base.slice(dotIdx + 1).toLowerCase();
    const langId = EXT_TO_LANG[ext];
    if (langId && LANGUAGES[langId]) {
      return LANGUAGES[langId];
    }
  }
  return LANGUAGES.plaintext;
}

export function getAllLanguages(): LanguageDescriptor[] {
  return Object.values(LANGUAGES);
}
