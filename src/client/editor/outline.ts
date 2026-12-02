export interface DocumentSymbol {
  name: string;
  kind: 'class' | 'interface' | 'function' | 'method' | 'property' | 'rule' | 'heading' | 'section' | 'namespace';
  line: number; // 1-based
  endLine: number; // 1-based
  indent: number;
  detail?: string;
}

const KIND_BADGE: Record<DocumentSymbol['kind'], { label: string; color: string }> = {
  namespace: { label: 'NS', color: '#88c0d0' },
  class: { label: 'CL', color: '#e5c07b' },
  interface: { label: 'IF', color: '#56b6c2' },
  function: { label: 'FN', color: '#61afef' },
  method: { label: 'MT', color: '#61afef' },
  property: { label: 'PR', color: '#98c379' },
  rule: { label: 'KV', color: '#c678dd' },
  heading: { label: 'H#', color: '#61afef' },
  section: { label: 'SC', color: '#d19a66' },
};

export function getSymbolBadge(kind: DocumentSymbol['kind']) {
  return KIND_BADGE[kind];
}

function getIndent(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') count++;
    else if (line[i] === '\t') count += 4;
    else break;
  }
  return count;
}

/**
 * Lightweight, zero-overhead multi-language symbol extractor for Outline (Ctrl+Shift+O)
 * and Sticky Scroll reading context. Supports all 12+ Eddy languages without heavy AST overhead.
 */
export function extractSymbols(content: string, languageId: string): DocumentSymbol[] {
  const lines = content.split(/\r?\n/);
  const symbols: DocumentSymbol[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const lineNum = i + 1;
    const indent = getIndent(raw);

    if (languageId === 'python') {
      const mClass = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (mClass) {
        symbols.push({ name: mClass[1], kind: 'class', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mDef = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (mDef) {
        symbols.push({
          name: mDef[1],
          kind: indent > 0 ? 'method' : 'function',
          line: lineNum,
          endLine: lineNum,
          indent,
        });
      }
    } else if (languageId === 'kivy') {
      const mRule = trimmed.match(/^<([^>]+)>:/);
      if (mRule) {
        symbols.push({ name: `<${mRule[1]}>`, kind: 'rule', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mWidget = trimmed.match(/^([A-Z][A-Za-z0-9_]*):$/);
      if (mWidget) {
        symbols.push({ name: mWidget[1], kind: 'class', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mEvent = trimmed.match(/^(on_[a-zA-Z0-9_]+):/);
      if (mEvent) {
        symbols.push({ name: mEvent[1], kind: 'method', line: lineNum, endLine: lineNum, indent });
      }
    } else if (languageId === 'typescript' || languageId === 'javascript') {
      const mClass = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (mClass) {
        symbols.push({ name: mClass[1], kind: 'class', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mIface = trimmed.match(/^(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (mIface) {
        symbols.push({ name: mIface[1], kind: 'interface', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mFn = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
      if (mFn) {
        symbols.push({ name: mFn[1], kind: 'function', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mArrow = trimmed.match(/^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/);
      if (mArrow) {
        symbols.push({ name: mArrow[1], kind: 'function', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mMethod = trimmed.match(/^(?:public|private|protected|static|readonly|async|\s)*([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^;]*\)\s*(?::\s*[^={]+)?\{/);
      if (
        mMethod &&
        indent > 0 &&
        !['if', 'for', 'while', 'switch', 'catch', 'else', 'return', 'new'].includes(mMethod[1])
      ) {
        symbols.push({ name: mMethod[1], kind: 'method', line: lineNum, endLine: lineNum, indent });
      }
    } else if (languageId === 'csharp' || languageId === 'java') {
      const mNs = trimmed.match(/^(?:namespace|package)\s+([A-Za-z_][A-Za-z0-9_.]*)/);
      if (mNs) {
        symbols.push({ name: mNs[1], kind: 'namespace', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mType = trimmed.match(/^(?:public|private|protected|internal|abstract|sealed|static|partial|final|\s)*(?:class|record|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (mType) {
        symbols.push({ name: mType[1], kind: 'class', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mIface = trimmed.match(/^(?:public|private|protected|internal|partial|\s)*interface\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (mIface) {
        symbols.push({ name: mIface[1], kind: 'interface', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mMethod = trimmed.match(/^(?:public|private|protected|internal|static|virtual|override|async|abstract|final|synchronized|\s)+(?:[A-Za-z_][A-Za-z0-9_<>,[\]?.\s]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:\{|=>|$)/);
      if (
        mMethod &&
        !['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock', 'return', 'new'].includes(mMethod[1])
      ) {
        symbols.push({ name: mMethod[1], kind: 'method', line: lineNum, endLine: lineNum, indent });
      }
    } else if (languageId === 'powershell') {
      const mClass = trimmed.match(/^(?:class|enum)\s+([A-Za-z_][A-Za-z0-9_-]*)/i);
      if (mClass) {
        symbols.push({ name: mClass[1], kind: 'class', line: lineNum, endLine: lineNum, indent });
        continue;
      }
      const mFn = trimmed.match(/^(?:function|filter)\s+([A-Za-z_][A-Za-z0-9_:-]*)/i);
      if (mFn) {
        symbols.push({ name: mFn[1], kind: 'function', line: lineNum, endLine: lineNum, indent });
      }
    } else if (languageId === 'sql') {
      const mSql = trimmed.match(/^CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW|PROCEDURE|FUNCTION|TRIGGER|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\[\]A-Za-z0-9_.]+)/i);
      if (mSql) {
        symbols.push({
          name: mSql[2],
          kind: mSql[1].toUpperCase() === 'TABLE' || mSql[1].toUpperCase() === 'VIEW' ? 'class' : 'function',
          line: lineNum,
          endLine: lineNum,
          indent,
          detail: mSql[1].toUpperCase(),
        });
      }
    } else if (languageId === 'css') {
      const mSel = trimmed.match(/^([.@#:a-zA-Z][^{};]{1,60})\s*\{$/);
      if (mSel) {
        symbols.push({ name: mSel[1].trim(), kind: 'section', line: lineNum, endLine: lineNum, indent });
      }
    } else if (languageId === 'html' || languageId === 'xml') {
      const mId = trimmed.match(/^<([A-Za-z][A-Za-z0-9:_-]*)[^>]*\b(?:id|name|x:Name)=["']([^"']+)["']/);
      if (mId) {
        symbols.push({ name: `<${mId[1]}#${mId[2]}>`, kind: 'section', line: lineNum, endLine: lineNum, indent });
      }
    } else if (languageId === 'markdown') {
      const mHead = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (mHead) {
        symbols.push({
          name: mHead[2].trim(),
          kind: 'heading',
          line: lineNum,
          endLine: lineNum,
          indent: (mHead[1].length - 1) * 2,
        });
      }
    } else if (languageId === 'json') {
      if (indent <= 2) {
        const mKey = trimmed.match(/^"([^"]+)"\s*:\s*[\[{]/);
        if (mKey) {
          symbols.push({ name: mKey[1], kind: 'property', line: lineNum, endLine: lineNum, indent });
        }
      }
    }
  }

  // Estimate block endLine using indentation / next sibling heuristic
  for (let i = 0; i < symbols.length; i++) {
    const cur = symbols[i];
    let end = lines.length;
    for (let j = i + 1; j < symbols.length; j++) {
      if (symbols[j].indent <= cur.indent) {
        end = symbols[j].line - 1;
        break;
      }
    }
    cur.endLine = Math.max(cur.line, end);
  }

  return symbols;
}

/**
 * Computes the active enclosing scope chain for Sticky Scroll at a given top visible line.
 */
export function getStickyScopes(symbols: DocumentSymbol[], topLine: number): DocumentSymbol[] {
  if (symbols.length === 0 || topLine <= 1) return [];
  const enclosing: DocumentSymbol[] = [];
  for (const sym of symbols) {
    if (sym.line < topLine && sym.endLine >= topLine) {
      // Keep strictly increasing indent hierarchy (max 3 sticky levels for clean reading)
      while (enclosing.length > 0 && enclosing[enclosing.length - 1].indent >= sym.indent) {
        enclosing.pop();
      }
      enclosing.push(sym);
    }
  }
  return enclosing.slice(0, 3);
}
