import { closeCompletion, startCompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
} from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
  tooltips,
} from '@codemirror/view';
import type { EddyConfig, GitBlameLine } from '../../shared/types.js';
import { detectLanguage } from '../editor/languages.js';
import { lspClient } from '../editor/lspClient.js';
import { extractSymbols, getStickyScopes, getSymbolBadge, type DocumentSymbol } from '../editor/outline.js';
import { createEditorTheme } from '../editor/themes.js';
import type { OpenTab } from '../state.js';

export interface EditorPaneCallbacks {
  onContentChange: (path: string, content: string) => void;
  onCursorChange: (path: string, line: number, col: number) => void;
  onSaveRequest: (path: string) => void;
  onFocus?: () => void;
  onScrollRatio?: (path: string, ratio: number) => void;
  getAutocompleteExtension?: (filePath: string, languageId: string, config: EddyConfig) => Extension;
  getLspExtension?: (path: string, languageId: string, config: EddyConfig) => Extension;
  getDebugExtension?: (filePath: string, config: EddyConfig) => Extension;
  onMoveSelectionToSecret?: (selectedText: string, languageId: string, replaceFn: (replacement: string) => void) => void;
  onFormatDocument?: (path: string, content: string, languageId: string, applyFn: (formatted: string) => void) => void;
  onFormatSelection?: (path: string, selectedText: string, languageId: string, replaceFn: (formatted: string) => void) => void;
  onGoToDefinition?: (path: string, line: number, col: number) => void;
  onToggleGitBlame?: (path: string, currentlyActive: boolean) => void;
  onOpenGitCommit?: (hash: string) => void;
  isPtBr?: () => boolean;
}

class BlameGutterMarker extends GutterMarker {
  constructor(
    private readonly info: GitBlameLine,
    private readonly isContinuation: boolean,
    private readonly onOpenCommit?: (hash: string) => void,
  ) {
    super();
  }

  public override toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.className = `cm-blame-marker${this.isContinuation ? ' cont' : ''}`;
    el.title = this.info.uncommitted
      ? 'Not Committed Yet'
      : `${this.info.shortHash} • ${this.info.author} (${this.info.date})\n${this.info.summary}`;

    if (this.isContinuation) {
      el.textContent = '·';
      return el;
    }

    const authorSpan = document.createElement('span');
    authorSpan.className = 'cm-blame-author';
    const shortAuthor =
      this.info.author.length > 11 ? `${this.info.author.slice(0, 10)}…` : this.info.author;
    authorSpan.textContent = shortAuthor;
    el.appendChild(authorSpan);

    if (this.info.date) {
      const dateSpan = document.createElement('span');
      dateSpan.className = 'cm-blame-date';
      dateSpan.textContent = this.info.date;
      el.appendChild(dateSpan);
    }

    if (!this.info.uncommitted) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'cm-blame-link';
      link.textContent = this.info.shortHash;
      link.title = `Open commit ${this.info.shortHash}`;
      link.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onOpenCommit?.(this.info.hash);
      });
      el.appendChild(link);
    }

    return el;
  }
}

export class EditorPane {
  private mount: HTMLElement;
  private emptyState: HTMLElement;
  private callbacks: EditorPaneCallbacks;
  private stickyBar: HTMLElement;
  private cmHost: HTMLElement;
  private view: EditorView | null = null;
  private activePath: string | null = null;
  private activeLangId = 'plaintext';
  private cachedSymbols: DocumentSymbol[] = [];
  private stickyRaf: number | null = null;
  private symbolTimer: number | null = null;
  private symbolIdleId: number | null = null;
  private symbolSeq = 0;
  private config: EddyConfig | null = null;
  private readOnly = false;
  private suppressChange = false;

  // Compartments for zero-flicker live reconfiguration
  private themeComp = new Compartment();
  private langComp = new Compartment();
  private wrapComp = new Compartment();
  private readOnlyComp = new Compartment();
  private lineNumComp = new Compartment();
  private foldComp = new Compartment();
  private activeLineComp = new Compartment();
  private bracketComp = new Compartment();
  private indentComp = new Compartment();
  private autocompleteComp = new Compartment();
  private lspComp = new Compartment();
  private debugComp = new Compartment();
  private blameComp = new Compartment();
  private blameActivePath: string | null = null;

  // Preserve scroll/cursor/undo state per open file path (contentRef enables O(1) cache validation)
  private savedStates = new Map<
    string,
    { state: EditorState; scrollTop: number; scrollLeft: number; contentRef: string }
  >();
  private activeContentRef = '';

  constructor(mount: HTMLElement, emptyState: HTMLElement, callbacks: EditorPaneCallbacks) {
    this.mount = mount;
    this.emptyState = emptyState;
    this.callbacks = callbacks;

    this.mount.innerHTML = '';
    this.mount.classList.add('editor-pane-inner');
    this.stickyBar = document.createElement('div');
    this.stickyBar.className = 'sticky-scroll-bar hidden';
    this.cmHost = document.createElement('div');
    this.cmHost.className = 'cm-host';
    this.mount.append(this.stickyBar, this.cmHost);

    this.cmHost.addEventListener('contextmenu', (e) => {
      if (!this.view || !this.activePath) return;
      const view = this.view;
      const filePath = this.activePath;
      const sel = view.state.selection.main;
      const hasSelection = !sel.empty;
      const selectedText = hasSelection ? view.state.sliceDoc(sel.from, sel.to) : '';
      const posInfo = view.state.doc.lineAt(sel.head);
      const curLine = posInfo.number;
      const curCol = sel.head - posInfo.from + 1;

      e.preventDefault();
      document.querySelectorAll('.eddy-editor-ctx-menu').forEach((el) => el.remove());

      const menu = document.createElement('div');
      menu.className = 'context-menu eddy-editor-ctx-menu';
      menu.style.left = `${Math.min(e.clientX, window.innerWidth - 250)}px`;
      menu.style.top = `${Math.min(e.clientY, window.innerHeight - 220)}px`;

      const isPt = Boolean(this.callbacks.isPtBr?.());
      const addItem = (label: string, onClick: () => void) => {
        const btn = document.createElement('button');
        btn.textContent = label;
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          menu.remove();
          onClick();
        });
        menu.appendChild(btn);
      };
      const addSep = () => {
        const sep = document.createElement('div');
        sep.className = 'context-menu-sep';
        menu.appendChild(sep);
      };

      if (this.callbacks.onFormatDocument) {
        addItem(isPt ? 'Formatar Documento' : 'Format Document', () => {
          const fullText = view.state.doc.toString();
          this.callbacks.onFormatDocument?.(filePath, fullText, this.activeLangId, (formatted) => {
            if (formatted !== fullText) {
              view.dispatch({
                changes: { from: 0, to: view.state.doc.length, insert: formatted },
              });
            }
          });
        });
      }

      if (hasSelection && this.callbacks.onFormatSelection) {
        addItem(isPt ? 'Formatar Seleção' : 'Format Selection', () => {
          const from = sel.from;
          const to = sel.to;
          this.callbacks.onFormatSelection?.(filePath, selectedText, this.activeLangId, (formatted) => {
            if (formatted !== selectedText) {
              view.dispatch({ changes: { from, to, insert: formatted } });
            }
          });
        });
      }

      if (this.callbacks.onGoToDefinition) {
        addItem(isPt ? 'Encontrar Definição' : 'Go to Definition', () => {
          this.callbacks.onGoToDefinition?.(filePath, curLine, curCol);
        });
      }

      if (this.callbacks.onToggleGitBlame) {
        const blameOn = this.isGitBlameActive();
        addItem(
          blameOn
            ? isPt
              ? 'Git Blame: Ocultar'
              : 'Git Blame: Hide'
            : isPt
              ? 'Git Blame: Exibir'
              : 'Git Blame: Show',
          () => {
            this.callbacks.onToggleGitBlame?.(filePath, blameOn);
          },
        );
      }

      if (hasSelection && selectedText.trim() && this.callbacks.onMoveSelectionToSecret) {
        addSep();
        addItem(isPt ? 'Incluir string nos segredos...' : 'Move string to Secrets...', () => {
          const from = sel.from;
          const to = sel.to;
          this.callbacks.onMoveSelectionToSecret?.(selectedText, this.activeLangId, (replacement) => {
            view.dispatch({ changes: { from, to, insert: replacement } });
          });
        });
      }

      document.body.appendChild(menu);

      const dismiss = () => {
        menu.remove();
        document.removeEventListener('click', dismiss);
      };
      window.setTimeout(() => document.addEventListener('click', dismiss), 0);
    });
  }

  public isGitBlameActive(): boolean {
    return Boolean(this.activePath && this.blameActivePath === this.activePath);
  }

  public setGitBlame(lines: GitBlameLine[] | null): void {
    if (!this.view) return;
    if (!lines || lines.length === 0) {
      this.blameActivePath = null;
      this.view.dispatch({ effects: this.blameComp.reconfigure([]) });
      return;
    }
    this.blameActivePath = this.activePath;
    const byLine = new Map<number, GitBlameLine>();
    for (const item of lines) byLine.set(item.line, item);

    const blameGutter = gutter({
      class: 'cm-blame-gutter',
      lineMarker: (view, lineBlock) => {
        const lineNo = view.state.doc.lineAt(lineBlock.from).number;
        const info = byLine.get(lineNo);
        if (!info) return null;
        const prev = byLine.get(lineNo - 1);
        const isCont = Boolean(prev && prev.hash === info.hash);
        return new BlameGutterMarker(info, isCont, this.callbacks.onOpenGitCommit);
      },
    });
    this.view.dispatch({ effects: this.blameComp.reconfigure(blameGutter) });
  }

  public getActivePath(): string | null {
    return this.activePath;
  }

  public getCurrentLine(): number {
    if (!this.view) return 1;
    return this.view.state.doc.lineAt(this.view.state.selection.main.head).number;
  }

  public getSelectionContext(): {
    path: string;
    languageId: string;
    startLine: number;
    endLine: number;
    text: string;
  } | null {
    if (!this.view || !this.activePath) return null;
    const sel = this.view.state.selection.main;
    if (sel.empty) return null;
    const text = this.view.state.sliceDoc(sel.from, sel.to);
    if (!text) return null;
    const startLine = this.view.state.doc.lineAt(sel.from).number;
    const endLine = this.view.state.doc.lineAt(sel.to).number;
    return {
      path: this.activePath,
      languageId: this.activeLangId,
      startLine,
      endLine,
      text,
    };
  }

  public insertTextAtCursor(text: string): boolean {
    if (!this.view || !this.activePath || this.readOnly) return false;
    const sel = this.view.state.selection.main;
    this.view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: text },
      selection: { anchor: sel.from + text.length },
      scrollIntoView: true,
    });
    this.view.focus();
    return true;
  }

  public getInlineEditTarget(): {
    path: string;
    languageId: string;
    from: number;
    to: number;
    startLine: number;
    endLine: number;
    selectedText: string;
    prefixContext: string;
    suffixContext: string;
    readOnly: boolean;
  } | null {
    if (!this.view || !this.activePath) return null;
    const doc = this.view.state.doc;
    const sel = this.view.state.selection.main;
    const from = sel.from;
    const to = sel.to;
    const startLine = doc.lineAt(from).number;
    const endLine = doc.lineAt(to).number;
    const selectedText = sel.empty ? '' : this.view.state.sliceDoc(from, to);
    const prefixStart = Math.max(0, from - 3500);
    const suffixEnd = Math.min(doc.length, to + 3500);
    return {
      path: this.activePath,
      languageId: this.activeLangId,
      from,
      to,
      startLine,
      endLine,
      selectedText,
      prefixContext: this.view.state.sliceDoc(prefixStart, from),
      suffixContext: this.view.state.sliceDoc(to, suffixEnd),
      readOnly: this.readOnly,
    };
  }

  public replaceRange(path: string, from: number, to: number, replacement: string): boolean {
    if (!this.view || this.activePath !== path || this.readOnly) return false;
    const docLen = this.view.state.doc.length;
    const safeFrom = Math.max(0, Math.min(from, docLen));
    const safeTo = Math.max(safeFrom, Math.min(to, docLen));
    this.view.dispatch({
      changes: { from: safeFrom, to: safeTo, insert: replacement },
      selection: { anchor: safeFrom, head: safeFrom + replacement.length },
      scrollIntoView: true,
    });
    this.view.focus();
    return true;
  }

  private cancelPendingSymbols() {
    if (this.symbolTimer !== null) {
      window.clearTimeout(this.symbolTimer);
      this.symbolTimer = null;
    }
    if (this.symbolIdleId !== null) {
      const cancelIdle = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      cancelIdle?.(this.symbolIdleId);
      this.symbolIdleId = null;
    }
  }

  private recomputeSymbols(docText: string, debounceMs = 0) {
    this.cancelPendingSymbols();
    const seq = ++this.symbolSeq;

    // Skip expensive full-file regex scan when Sticky Scroll is off or on very large files (>1.2MB / ~30k+ lines)
    if (!this.config?.editor.stickyScroll || docText.length > 1_200_000) {
      this.cachedSymbols = [];
      this.stickyBar.classList.add('hidden');
      return;
    }

    const targetPath = this.activePath;
    const targetLang = this.activeLangId;
    const runExtract = () => {
      this.symbolTimer = null;
      this.symbolIdleId = null;
      if (seq !== this.symbolSeq || this.activePath !== targetPath || !this.config?.editor.stickyScroll) return;
      this.cachedSymbols = extractSymbols(docText, targetLang);
      this.scheduleStickyUpdate();
    };

    if (debounceMs > 0) {
      this.symbolTimer = window.setTimeout(runExtract, debounceMs);
      return;
    }

    const reqIdle = (window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (reqIdle) {
      this.symbolIdleId = reqIdle(runExtract, { timeout: 200 });
    } else {
      this.symbolTimer = window.setTimeout(runExtract, 0);
    }
  }

  private scheduleStickyUpdate() {
    if (this.stickyRaf !== null) return;
    this.stickyRaf = requestAnimationFrame(() => {
      this.stickyRaf = null;
      this.updateStickyScroll();
    });
  }

  private updateStickyScroll() {
    if (!this.view || !this.config?.editor.stickyScroll || this.cachedSymbols.length === 0) {
      this.stickyBar.classList.add('hidden');
      return;
    }

    const scrollTop = this.view.scrollDOM.scrollTop;
    if (scrollTop < 12) {
      this.stickyBar.classList.add('hidden');
      return;
    }

    const topBlock = this.view.lineBlockAtHeight(scrollTop + 4);
    const topLine = this.view.state.doc.lineAt(topBlock.from).number;
    const scopes = getStickyScopes(this.cachedSymbols, topLine);

    if (scopes.length === 0) {
      this.stickyBar.classList.add('hidden');
      return;
    }

    this.stickyBar.classList.remove('hidden');
    this.stickyBar.innerHTML = '';
    for (const sym of scopes) {
      const badge = getSymbolBadge(sym.kind);
      const row = document.createElement('button');
      row.className = 'sticky-scope-row';
      row.title = `Jump to line ${sym.line}`;
      row.innerHTML = `<span class="sticky-line-num">${sym.line}</span><span class="tree-badge" style="color:${badge.color}">${badge.label}</span><span class="sticky-scope-name">${sym.name}</span>`;
      row.addEventListener('click', () => this.goToLine(sym.line, 1));
      this.stickyBar.appendChild(row);
    }
  }

  public applyConfig(config: EddyConfig, readOnly: boolean) {
    this.config = config;
    this.readOnly = readOnly;
    if (!this.view || !this.activePath) return;

    const lang = detectLanguage(this.activePath);
    this.view.dispatch({
      effects: [
        this.themeComp.reconfigure(
          createEditorTheme(config.editor.theme, {
            fontFamily: config.editor.fontFamily,
            fontSize: config.editor.fontSize,
            lineHeight: config.editor.lineHeight,
          }),
        ),
        this.wrapComp.reconfigure(config.editor.wordWrap ? EditorView.lineWrapping : []),
        this.readOnlyComp.reconfigure(EditorState.readOnly.of(readOnly)),
        this.lineNumComp.reconfigure(config.editor.lineNumbers ? lineNumbers() : []),
        this.foldComp.reconfigure(config.editor.codeFolding ? foldGutter() : []),
        this.activeLineComp.reconfigure(
          config.editor.highlightActiveLine
            ? [highlightActiveLine(), highlightActiveLineGutter()]
            : [],
        ),
        this.bracketComp.reconfigure(config.editor.bracketMatching ? bracketMatching() : []),
        this.indentComp.reconfigure(
          indentUnit.of(config.editor.insertSpaces ? ' '.repeat(config.editor.tabSize) : '\t'),
        ),
        this.autocompleteComp.reconfigure(
          this.callbacks.getAutocompleteExtension
            ? this.callbacks.getAutocompleteExtension(this.activePath, lang.id, config)
            : [],
        ),
        this.lspComp.reconfigure(
          this.callbacks.getLspExtension
            ? this.callbacks.getLspExtension(this.activePath, lang.id, config)
            : [],
        ),
        this.debugComp.reconfigure(
          this.callbacks.getDebugExtension
            ? this.callbacks.getDebugExtension(this.activePath, config)
            : [],
        ),
      ],
    });
    this.recomputeSymbols(this.view.state.doc.toString());
  }

  private buildExtensions(filePath: string, languageId: string, config: EddyConfig, readOnly: boolean): Extension[] {
    return [
      tooltips({ position: 'fixed', parent: document.body }),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      rectangularSelection(),
      highlightSelectionMatches(),
      search({ top: true }),
      keymap.of([
        {
          key: 'Mod-s',
          run: () => {
            if (this.activePath) this.callbacks.onSaveRequest(this.activePath);
            return true;
          },
        },
        ...searchKeymap,
        ...foldKeymap,
        ...historyKeymap,
        ...defaultKeymap,
        indentWithTab,
      ]),
      EditorState.tabSize.of(config.editor.tabSize),
      this.indentComp.of(
        indentUnit.of(config.editor.insertSpaces ? ' '.repeat(config.editor.tabSize) : '\t'),
      ),
      this.themeComp.of(
        createEditorTheme(config.editor.theme, {
          fontFamily: config.editor.fontFamily,
          fontSize: config.editor.fontSize,
          lineHeight: config.editor.lineHeight,
        }),
      ),
      this.langComp.of([]),
      this.wrapComp.of(config.editor.wordWrap ? EditorView.lineWrapping : []),
      this.readOnlyComp.of(EditorState.readOnly.of(readOnly)),
      this.lineNumComp.of(config.editor.lineNumbers ? lineNumbers() : []),
      this.blameComp.of([]),
      this.foldComp.of(config.editor.codeFolding ? foldGutter() : []),
      this.activeLineComp.of(
        config.editor.highlightActiveLine
          ? [highlightActiveLine(), highlightActiveLineGutter()]
          : [],
      ),
      this.bracketComp.of(config.editor.bracketMatching ? bracketMatching() : []),
      this.autocompleteComp.of(
        this.callbacks.getAutocompleteExtension
          ? this.callbacks.getAutocompleteExtension(filePath, languageId, config)
          : [],
      ),
      this.lspComp.of(
        this.callbacks.getLspExtension
          ? this.callbacks.getLspExtension(filePath, languageId, config)
          : [],
      ),
      this.debugComp.of(
        this.callbacks.getDebugExtension
          ? this.callbacks.getDebugExtension(filePath, config)
          : [],
      ),
      EditorView.domEventHandlers({
        keydown: (ev, view) => {
          // Guaranteed Ctrl+Space handler across Windows/ABNT2/US/Chromium layouts
          if (ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && (ev.code === 'Space' || ev.key === ' ')) {
            ev.preventDefault();
            ev.stopPropagation();
            lspClient.cancelActiveCompletion();
            closeCompletion(view);
            window.setTimeout(() => startCompletion(view), 0);
            return true;
          }
          return false;
        },
        scroll: (_ev, view) => {
          this.scheduleStickyUpdate();
          if (this.activePath && this.callbacks.onScrollRatio) {
            const maxScroll = view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight;
            if (maxScroll > 0) {
              this.callbacks.onScrollRatio(this.activePath, view.scrollDOM.scrollTop / maxScroll);
            }
          }
          return false;
        },
        focus: () => {
          this.callbacks.onFocus?.();
          return false;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (!this.activePath) return;
        if (update.docChanged && !this.suppressChange) {
          const text = update.state.doc.toString();
          this.activeContentRef = text;
          this.callbacks.onContentChange(this.activePath, text);
          this.recomputeSymbols(text, 250);
        }
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          this.callbacks.onCursorChange(this.activePath, line.number, head - line.from + 1);
        }
      }),
    ];
  }

  public showTab(tab: OpenTab | null, config: EddyConfig, readOnly: boolean) {
    this.config = config;
    this.readOnly = readOnly;

    // Save previous tab's EditorState + scroll
    if (this.view && this.activePath) {
      this.savedStates.set(this.activePath, {
        state: this.view.state,
        scrollTop: this.view.scrollDOM.scrollTop,
        scrollLeft: this.view.scrollDOM.scrollLeft,
        contentRef: this.activeContentRef,
      });
    }

    if (!tab) {
      this.cancelPendingSymbols();
      this.activePath = null;
      this.activeContentRef = '';
      this.cachedSymbols = [];
      this.stickyBar.classList.add('hidden');
      if (this.view) {
        this.view.destroy();
        this.view = null;
      }
      this.cmHost.innerHTML = '';
      this.emptyState.classList.remove('hidden');
      return;
    }

    this.emptyState.classList.add('hidden');
    this.activePath = tab.path;

    if (tab.isBinary) {
      this.stickyBar.classList.add('hidden');
      if (this.view) {
        this.view.destroy();
        this.view = null;
      }
      this.cmHost.innerHTML = `<div class="empty-state"><div style="font-size:15px;font-weight:600">Binary File</div><div>${tab.path} (${tab.size.toLocaleString()} bytes) cannot be displayed as text.</div></div>`;
      return;
    }

    const lang = detectLanguage(tab.path);
    this.activeLangId = lang.id;
    this.activeContentRef = tab.content;
    const cached = this.savedStates.get(tab.path);
    let nextState: EditorState;

    const cacheHit =
      Boolean(cached) &&
      (cached!.contentRef === tab.content ||
        (cached!.state.doc.length === tab.content.length && cached!.state.doc.toString() === tab.content));

    if (cacheHit && cached) {
      nextState = cached.state;
    } else {
      const exts = this.buildExtensions(tab.path, lang.id, config, readOnly);
      nextState = EditorState.create({
        doc: tab.content,
        extensions: exts,
      });
    }

    if (!this.view) {
      this.cmHost.innerHTML = '';
      this.view = new EditorView({
        state: nextState,
        parent: this.cmHost,
      });
    } else {
      this.view.setState(nextState);
    }

    // Apply language + current config compartments
    this.view.dispatch({
      effects: [
        this.langComp.reconfigure(lang.extension()),
        this.themeComp.reconfigure(
          createEditorTheme(config.editor.theme, {
            fontFamily: config.editor.fontFamily,
            fontSize: config.editor.fontSize,
            lineHeight: config.editor.lineHeight,
          }),
        ),
        this.wrapComp.reconfigure(config.editor.wordWrap ? EditorView.lineWrapping : []),
        this.readOnlyComp.reconfigure(EditorState.readOnly.of(readOnly)),
        this.lineNumComp.reconfigure(config.editor.lineNumbers ? lineNumbers() : []),
        this.foldComp.reconfigure(config.editor.codeFolding ? foldGutter() : []),
        this.activeLineComp.reconfigure(
          config.editor.highlightActiveLine
            ? [highlightActiveLine(), highlightActiveLineGutter()]
            : [],
        ),
        this.bracketComp.reconfigure(config.editor.bracketMatching ? bracketMatching() : []),
        this.indentComp.reconfigure(
          indentUnit.of(config.editor.insertSpaces ? ' '.repeat(config.editor.tabSize) : '\t'),
        ),
        this.autocompleteComp.reconfigure(
          this.callbacks.getAutocompleteExtension
            ? this.callbacks.getAutocompleteExtension(this.activePath, lang.id, config)
            : [],
        ),
        this.lspComp.reconfigure(
          this.callbacks.getLspExtension
            ? this.callbacks.getLspExtension(tab.path, lang.id, config)
            : [],
        ),
      ],
    });

    this.recomputeSymbols(tab.content);

    if (cached) {
      requestAnimationFrame(() => {
        if (!this.view) return;
        this.view.scrollDOM.scrollTop = cached.scrollTop;
        this.view.scrollDOM.scrollLeft = cached.scrollLeft;
        this.scheduleStickyUpdate();
      });
    }

    this.view.focus();
  }

  public updateExternalContent(path: string, newContent: string) {
    this.savedStates.delete(path);
    if (this.activePath === path && this.view) {
      this.suppressChange = true;
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: newContent },
      });
      this.suppressChange = false;
    }
  }

  public goToLine(lineNumber: number, column = 1) {
    if (!this.view) return;
    const clampedLine = Math.max(1, Math.min(lineNumber, this.view.state.doc.lines));
    const line = this.view.state.doc.line(clampedLine);
    const pos = Math.min(line.to, line.from + Math.max(0, column - 1));
    this.view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    this.view.focus();
  }

  public dropCachedTab(path: string) {
    this.savedStates.delete(path);
  }

  public focus() {
    this.view?.focus();
  }

  public triggerAutocomplete() {
    if (this.view) {
      this.view.focus();
      startCompletion(this.view);
    }
  }
}
