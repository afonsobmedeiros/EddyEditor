import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import type { ThemeId } from '../../shared/types.js';

interface Palette {
  dark: boolean;
  bg: string;
  fg: string;
  gutterBg: string;
  gutterFg: string;
  activeLine: string;
  selection: string;
  cursor: string;
  comment: string;
  keyword: string;
  string: string;
  number: string;
  func: string;
  type: string;
  variable: string;
  property: string;
  operator: string;
  tag: string;
  attribute: string;
  meta: string;
}

const PALETTES: Record<ThemeId, Palette> = {
  'eddy-dark': {
    dark: true,
    bg: '#14171d',
    fg: '#d8dee9',
    gutterBg: '#14171d',
    gutterFg: '#4c566a',
    activeLine: 'rgba(136, 192, 208, 0.07)',
    selection: 'rgba(97, 175, 239, 0.24)',
    cursor: '#61afef',
    comment: '#6a7588',
    keyword: '#c678dd',
    string: '#98c379',
    number: '#d19a66',
    func: '#61afef',
    type: '#e5c07b',
    variable: '#d8dee9',
    property: '#88c0d0',
    operator: '#56b6c2',
    tag: '#e06c75',
    attribute: '#d19a66',
    meta: '#56b6c2',
  },
  monokai: {
    dark: true,
    bg: '#23241f',
    fg: '#f8f8f2',
    gutterBg: '#23241f',
    gutterFg: '#6c6a5c',
    activeLine: 'rgba(255, 255, 255, 0.05)',
    selection: 'rgba(166, 226, 46, 0.22)',
    cursor: '#f8f8f0',
    comment: '#75715e',
    keyword: '#f92672',
    string: '#e6db74',
    number: '#ae81ff',
    func: '#a6e22e',
    type: '#66d9ef',
    variable: '#f8f8f2',
    property: '#66d9ef',
    operator: '#f92672',
    tag: '#f92672',
    attribute: '#a6e22e',
    meta: '#fd971f',
  },
  'vscode-dark': {
    dark: true,
    bg: '#1e1e1e',
    fg: '#d4d4d4',
    gutterBg: '#1e1e1e',
    gutterFg: '#6e7681',
    activeLine: 'rgba(255, 255, 255, 0.045)',
    selection: 'rgba(38, 79, 120, 0.72)',
    cursor: '#aeafad',
    comment: '#6a9955',
    keyword: '#c586c0',
    string: '#ce9178',
    number: '#b5cea8',
    func: '#dcdcaa',
    type: '#4ec9b0',
    variable: '#9cdcfe',
    property: '#9cdcfe',
    operator: '#d4d4d4',
    tag: '#569cd6',
    attribute: '#9cdcfe',
    meta: '#569cd6',
  },
  // Inspired by Gloom (Dayle Rees Colour Schemes / Rainglow — MIT License)
  gloom: {
    dark: true,
    bg: '#232a24',
    fg: '#d8ebe5',
    gutterBg: '#232a24',
    gutterFg: '#627866',
    activeLine: 'rgba(38, 166, 166, 0.09)',
    selection: 'rgba(255, 93, 56, 0.24)',
    cursor: '#ff5d38',
    comment: '#6c8570',
    keyword: '#ff5d38',
    string: '#bcd42a',
    number: '#ff8e53',
    func: '#26a6a6',
    type: '#7ee0c8',
    variable: '#d8ebe5',
    property: '#8cc9b9',
    operator: '#ff5d38',
    tag: '#ff5d38',
    attribute: '#bcd42a',
    meta: '#26a6a6',
  },
  // Inspired by MagicPython & Chromodynamics (MagicStack — MIT License)
  'magic-python': {
    dark: true,
    bg: '#1e1f26',
    fg: '#e2e6f0',
    gutterBg: '#1e1f26',
    gutterFg: '#62687e',
    activeLine: 'rgba(122, 162, 247, 0.08)',
    selection: 'rgba(199, 146, 234, 0.24)',
    cursor: '#c792ea',
    comment: '#6d7591',
    keyword: '#c792ea',
    string: '#9ece6a',
    number: '#ff9e64',
    func: '#7aa2f7',
    type: '#7dcfff',
    variable: '#e2e6f0',
    property: '#73daca',
    operator: '#89ddff',
    tag: '#f7768e',
    attribute: '#e0af68',
    meta: '#bb9af7',
  },
  'eddy-light': {
    dark: false,
    bg: '#fafbfc',
    fg: '#24292f',
    gutterBg: '#fafbfc',
    gutterFg: '#8c959f',
    activeLine: 'rgba(9, 105, 218, 0.06)',
    selection: 'rgba(9, 105, 218, 0.18)',
    cursor: '#0969da',
    comment: '#6e7781',
    keyword: '#cf222e',
    string: '#0a3069',
    number: '#0550ae',
    func: '#8250df',
    type: '#953800',
    variable: '#24292f',
    property: '#0550ae',
    operator: '#cf222e',
    tag: '#116329',
    attribute: '#0550ae',
    meta: '#8250df',
  },
};

export function createEditorTheme(
  themeId: ThemeId,
  typography: { fontFamily: string; fontSize: number; lineHeight: number },
): Extension {
  const p = PALETTES[themeId] || PALETTES['eddy-dark'];

  const editorUi = EditorView.theme(
    {
      '&': {
        backgroundColor: p.bg,
        color: p.fg,
        height: '100%',
        fontSize: `${typography.fontSize}px`,
        fontFamily: typography.fontFamily,
      },
      '.cm-scroller': {
        fontFamily: typography.fontFamily,
        lineHeight: String(typography.lineHeight),
        overflow: 'auto',
      },
      '.cm-content': {
        caretColor: p.cursor,
        padding: '10px 0 48px 0',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: p.cursor,
        borderLeftWidth: '2px',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: p.selection,
      },
      '.cm-activeLine': {
        backgroundColor: p.activeLine,
      },
      '.cm-gutters': {
        backgroundColor: p.gutterBg,
        color: p.gutterFg,
        border: 'none',
        paddingRight: '8px',
        userSelect: 'none',
      },
      '.cm-activeLineGutter': {
        backgroundColor: p.activeLine,
        color: p.fg,
      },
      '.cm-foldPlaceholder': {
        backgroundColor: p.dark ? '#252b37' : '#e6ebf1',
        border: `1px solid ${p.dark ? '#384152' : '#d0d7de'}`,
        color: p.fg,
        borderRadius: '4px',
        padding: '0 6px',
        margin: '0 4px',
      },
      '.cm-matchingBracket': {
        backgroundColor: p.dark ? 'rgba(97, 175, 239, 0.25)' : 'rgba(9, 105, 218, 0.18)',
        outline: `1px solid ${p.dark ? 'rgba(97, 175, 239, 0.55)' : 'rgba(9, 105, 218, 0.45)'}`,
        borderRadius: '2px',
      },
      '.cm-selectionMatch': {
        backgroundColor: p.dark ? 'rgba(229, 192, 123, 0.2)' : 'rgba(210, 153, 34, 0.2)',
        borderRadius: '2px',
      },
      '.cm-tooltip': {
        backgroundColor: p.dark ? '#1b2029' : '#ffffff',
        border: `1px solid ${p.dark ? '#2f3747' : '#d0d7de'}`,
        borderRadius: '6px',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.32)',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: p.dark ? '#283347' : '#ddf4ff',
        color: p.fg,
      },
      '.cm-panels': {
        backgroundColor: p.dark ? '#191d24' : '#f3f4f6',
        color: p.fg,
        borderBottom: `1px solid ${p.dark ? '#2a3140' : '#d8dee4'}`,
      },
      '.cm-searchMatch': {
        backgroundColor: p.dark ? 'rgba(229, 192, 123, 0.28)' : 'rgba(255, 212, 59, 0.4)',
      },
      '.cm-searchMatch.cm-searchMatch-selected': {
        backgroundColor: p.dark ? 'rgba(97, 175, 239, 0.45)' : 'rgba(9, 105, 218, 0.3)',
      },
    },
    { dark: p.dark },
  );

  const highlight = HighlightStyle.define([
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: p.comment, fontStyle: 'italic' },
    { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword], color: p.keyword },
    { tag: [t.string, t.special(t.string), t.regexp], color: p.string },
    { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom], color: p.number },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: p.func },
    { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: p.type },
    { tag: [t.variableName, t.self], color: p.variable },
    { tag: [t.propertyName, t.definition(t.propertyName)], color: p.property },
    { tag: [t.operator, t.operatorKeyword, t.derefOperator], color: p.operator },
    { tag: [t.tagName], color: p.tag },
    { tag: [t.attributeName], color: p.attribute },
    { tag: [t.meta, t.processingInstruction, t.macroName, t.annotation], color: p.meta },
    { tag: [t.heading], color: p.func, fontWeight: 'bold' },
    { tag: [t.emphasis], fontStyle: 'italic' },
    { tag: [t.strong], fontWeight: 'bold' },
    { tag: [t.link], color: p.property, textDecoration: 'underline' },
  ]);

  return [editorUi, syntaxHighlighting(highlight)];
}

export function getXtermTheme(themeId: ThemeId) {
  const p = PALETTES[themeId] || PALETTES['eddy-dark'];
  if (!p.dark) {
    return {
      background: '#f6f8fa',
      foreground: '#24292f',
      cursor: '#0969da',
      selectionBackground: 'rgba(9, 105, 218, 0.22)',
      black: '#24292f',
      red: '#cf222e',
      green: '#116329',
      yellow: '#4d2d00',
      blue: '#0969da',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
    };
  }
  const termBgMap: Partial<Record<ThemeId, string>> = {
    monokai: '#1c1d19',
    'vscode-dark': '#181818',
    gloom: '#1b211c',
    'magic-python': '#17181e',
  };
  return {
    background: termBgMap[themeId] || '#101318',
    foreground: p.fg,
    cursor: p.cursor,
    selectionBackground: p.selection,
    black: '#282c34',
    red: themeId === 'gloom' ? '#ff5d38' : themeId === 'magic-python' ? '#f7768e' : '#e06c75',
    green: themeId === 'gloom' ? '#bcd42a' : themeId === 'magic-python' ? '#9ece6a' : '#98c379',
    yellow: themeId === 'magic-python' ? '#e0af68' : '#e5c07b',
    blue: themeId === 'gloom' ? '#26a6a6' : themeId === 'magic-python' ? '#7aa2f7' : '#61afef',
    magenta: themeId === 'magic-python' ? '#c792ea' : '#c678dd',
    cyan: themeId === 'gloom' ? '#7ee0c8' : themeId === 'magic-python' ? '#7dcfff' : '#56b6c2',
    white: '#abb2bf',
  };
}
