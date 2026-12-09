import { StateEffect, StateField, type ChangeSpec, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  hoverTooltip,
  keymap,
  ViewPlugin,
  type DecorationSet,
} from '@codemirror/view';
import type {
  DetectedLspServer,
  EddyConfig,
  LspCodeAction,
  LspCompletionItem,
  LspDiagnostic,
  LspLocation,
  LspSignatureHelp,
  LspTextEdit,
  WsServerMessage,
} from '../../shared/types.js';
import { api } from '../api.js';
import { store } from '../state.js';

interface PendingReq<T> {
  resolve: (value: T) => void;
  timer: number;
}

export interface LspStatusInfo {
  languageId: string;
  serverId?: string;
  serverName?: string;
  status: 'starting' | 'indexing' | 'ready' | 'stopped' | 'error';
  message?: string;
  triggerCharacters: string[];
  signatureTriggerCharacters: string[];
}

const setDiagnosticsEffect = StateEffect.define<LspDiagnostic[]>();

export function lspEditToChangeSpec(doc: EditorView['state']['doc'], edit: LspTextEdit): ChangeSpec {
  const startLineNum = Math.max(1, Math.min(doc.lines, edit.startLine + 1));
  const endLineNum = Math.max(1, Math.min(doc.lines, edit.endLine + 1));
  const startLine = doc.line(startLineNum);
  const endLine = doc.line(endLineNum);
  const from = Math.min(startLine.to, startLine.from + Math.max(0, edit.startChar));
  const to = Math.max(from, Math.min(endLine.to, endLine.from + Math.max(0, edit.endChar)));
  return { from, to, insert: edit.newText };
}

class LspClientService {
  private reqCounter = 0;
  private pendingCompletions = new Map<string, PendingReq<{ items: LspCompletionItem[]; isIncomplete?: boolean }>>();
  private pendingCompletionResolve = new Map<string, PendingReq<LspCompletionItem | null>>();
  private pendingHovers = new Map<string, PendingReq<string | null>>();
  private pendingDefinitions = new Map<string, PendingReq<LspLocation[]>>();
  private pendingSignatureHelp = new Map<string, PendingReq<LspSignatureHelp | null>>();
  private pendingCodeActions = new Map<string, PendingReq<LspCodeAction[]>>();
  private pendingCodeActionResolve = new Map<string, PendingReq<LspCodeAction | null>>();

  private docVersions = new Map<string, number>();
  private openedDocs = new Set<string>();
  private activatedLangs = new Set<string>();
  private lastSentText = new Map<string, string>();
  private changeTimers = new Map<string, number>();
  private diagnosticsByPath = new Map<string, LspDiagnostic[]>();
  private diagnosticListeners = new Map<string, Set<(diags: LspDiagnostic[]) => void>>();

  private completionCache = new Map<string, { items: LspCompletionItem[]; savedAt: number; docText: string }>();
  private activeCompletionReqId: string | null = null;
  private warmedLangs = new Set<string>();

  private statusByLang = new Map<string, LspStatusInfo>();
  private statusListeners = new Set<(langId: string, info: LspStatusInfo) => void>();

  private activeQuickFixMenu: HTMLElement | null = null;
  private activeSigTooltip: HTMLElement | null = null;
  private loadingBadgeEl: HTMLElement | null = null;
  private loadingBadgeTimer: number | null = null;

  private nextId(prefix: string): string {
    return `${prefix}-${++this.reqCounter}-${Date.now()}`;
  }

  public isLspEnabled(
    languageId: string,
    config: EddyConfig | null,
    servers: DetectedLspServer[] = store.get().lspServers,
  ): boolean {
    if (!config) return false;
    const langLsp = config.autocomplete.languages?.[languageId]?.lsp;
    const mode =
      langLsp?.mode ??
      (typeof langLsp?.enabled === 'boolean' ? (langLsp.enabled ? 'on' : 'off') : undefined) ??
      config.autocomplete.defaultLspMode ??
      'auto';

    if (mode === 'off') return false;
    if (langLsp?.command?.trim()) return true;

    const langServers = servers.filter((s) => s.languageId === languageId && s.detected);
    if (langLsp?.serverId) {
      if (langServers.some((s) => s.id === langLsp.serverId)) return true;
    }
    return langServers.length > 0;
  }

  public getStatus(languageId: string): LspStatusInfo | null {
    return this.statusByLang.get(languageId) || null;
  }

  public getTriggerCharacters(languageId: string): string[] {
    return this.statusByLang.get(languageId)?.triggerCharacters || ['.'];
  }

  public getSignatureTriggerCharacters(languageId: string): string[] {
    return this.statusByLang.get(languageId)?.signatureTriggerCharacters || ['(', ','];
  }

  public onStatusChange(listener: (langId: string, info: LspStatusInfo) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  public restartServer(languageId: string) {
    this.activatedLangs.delete(languageId);
    this.warmedLangs.delete(languageId);
    this.openedDocs.clear();
    this.completionCache.clear();
    api.sendWs({ type: 'lsp:restart', languageId });
  }

  public hasPendingCompletion(): boolean {
    return Boolean(this.activeCompletionReqId && this.pendingCompletions.has(this.activeCompletionReqId));
  }

  public cancelActiveCompletion(): void {
    if (this.activeCompletionReqId && this.pendingCompletions.has(this.activeCompletionReqId)) {
      const prev = this.pendingCompletions.get(this.activeCompletionReqId)!;
      window.clearTimeout(prev.timer);
      this.pendingCompletions.delete(this.activeCompletionReqId);
      this.activeCompletionReqId = null;
      prev.resolve({ items: [] });
    }
  }

  public isActivated(languageId: string): boolean {
    return this.activatedLangs.has(languageId);
  }

  public updateLoadingBadge(text: string) {
    if (this.loadingBadgeEl) {
      const span = this.loadingBadgeEl.querySelector('span:last-child');
      if (span) span.textContent = text;
    }
  }

  public showLoadingBadge(view: EditorView, pos: number, label = 'Loading IntelliSense...') {
    this.hideLoadingBadge();
    this.loadingBadgeTimer = window.setTimeout(() => {
      const coords = view.coordsAtPos(pos);
      if (!coords) return;
      const el = document.createElement('div');
      el.className = 'lsp-loading-badge';
      el.innerHTML = `<span class="lsp-spinner"></span><span>${label}</span>`;
      document.body.appendChild(el);
      const rect = el.getBoundingClientRect();
      el.style.left = `${Math.max(8, Math.min(window.innerWidth - rect.width - 12, coords.left))}px`;
      el.style.top = `${Math.min(window.innerHeight - rect.height - 12, coords.bottom + 4)}px`;
      this.loadingBadgeEl = el;
    }, 90);
  }

  public hideLoadingBadge() {
    if (this.loadingBadgeTimer !== null) {
      window.clearTimeout(this.loadingBadgeTimer);
      this.loadingBadgeTimer = null;
    }
    if (this.loadingBadgeEl) {
      this.loadingBadgeEl.remove();
      this.loadingBadgeEl = null;
    }
  }

  /** Background non-blocking pre-warm on file open so Ctrl+Space responds in <50ms with zero typing spam */
  public notifyOpen(path: string, languageId: string, text: string, config: EddyConfig | null) {
    if (!this.isLspEnabled(languageId, config)) return;
    this.activatedLangs.add(languageId);
    const key = `${languageId}:${path}`;
    if (this.openedDocs.has(key)) return;
    this.openedDocs.add(key);
    const version = (this.docVersions.get(path) || 0) + 1;
    this.docVersions.set(path, version);
    this.lastSentText.set(path, text);
    api.sendWs({ type: 'lsp:open', languageId, path, text, version });
  }

  /** Lazy debounced change sync — only sends when LSP is already active for this language */
  public notifyChange(path: string, languageId: string, text: string, config: EddyConfig | null) {
    this.completionCache.clear();
    if (!this.activatedLangs.has(languageId)) return;
    if (!this.isLspEnabled(languageId, config)) return;
    const existing = this.changeTimers.get(path);
    if (existing !== undefined) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      this.changeTimers.delete(path);
      this.flushChangeNow(path, languageId, text);
    }, 500);
    this.changeTimers.set(path, timer);
  }

  /** Activates LSP on demand and ensures document is opened & fully synced before any explicit request */
  private ensureSyncedOnDemand(path: string, languageId: string, text: string) {
    this.activatedLangs.add(languageId);
    const key = `${languageId}:${path}`;
    if (!this.openedDocs.has(key)) {
      this.openedDocs.add(key);
      const version = (this.docVersions.get(path) || 0) + 1;
      this.docVersions.set(path, version);
      this.lastSentText.set(path, text);
      api.sendWs({ type: 'lsp:open', languageId, path, text, version });
      return;
    }
    this.flushChangeNow(path, languageId, text);
  }

  /** Immediately flushes any unsent edits to the LSP before completion/hover/codeAction */
  public flushChangeNow(path: string, languageId: string, text: string) {
    const existing = this.changeTimers.get(path);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      this.changeTimers.delete(path);
    }
    if (this.lastSentText.get(path) === text) return;
    const version = (this.docVersions.get(path) || 0) + 1;
    this.docVersions.set(path, version);
    this.lastSentText.set(path, text);
    api.sendWs({ type: 'lsp:change', languageId, path, text, version });
  }

  public notifySave(path: string, languageId: string, text: string, config: EddyConfig | null) {
    if (!this.activatedLangs.has(languageId)) return;
    if (!this.isLspEnabled(languageId, config)) return;
    this.flushChangeNow(path, languageId, text);
    api.sendWs({ type: 'lsp:save', languageId, path, text });
  }

  public notifyClose(path: string, languageId: string) {
    const existing = this.changeTimers.get(path);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      this.changeTimers.delete(path);
    }
    const key = `${languageId}:${path}`;
    const wasOpened = this.openedDocs.delete(key);
    this.docVersions.delete(path);
    this.lastSentText.delete(path);
    this.diagnosticsByPath.delete(path);
    if (wasOpened) {
      api.sendWs({ type: 'lsp:close', languageId, path });
    }
  }

  public requestCompletion(
    path: string,
    languageId: string,
    docText: string,
    line0: number,
    char0: number,
    opts: { prefix?: string; maxResults?: number; triggerCharacter?: string } = {},
  ): Promise<{ items: LspCompletionItem[]; isIncomplete?: boolean }> {
    const cacheKey = `${languageId}|${path}|${line0}|${char0}|${opts.prefix || ''}`;
    const cached = this.completionCache.get(cacheKey);
    if (cached && cached.docText === docText && Date.now() - cached.savedAt < 8000) {
      return Promise.resolve({ items: cached.items, isIncomplete: false });
    }

    // Cancel any previous pending completion promise on the client side
    this.cancelActiveCompletion();

    const isWarmed = this.warmedLangs.has(languageId);
    this.ensureSyncedOnDemand(path, languageId, docText);
    const requestId = this.nextId('cmp');
    this.activeCompletionReqId = requestId;

    // Allow longer timeout until the server completes its first semantic query (e.g. cold C# Roslyn compile)
    const timeoutMs = isWarmed ? 5000 : 15000;

    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingCompletions.delete(requestId);
        if (this.activeCompletionReqId === requestId) this.activeCompletionReqId = null;
        resolve({ items: [] });
      }, timeoutMs);
      this.pendingCompletions.set(requestId, {
        resolve: (res) => {
          if (this.activeCompletionReqId === requestId) this.activeCompletionReqId = null;
          if (res.items.length > 0) {
            this.warmedLangs.add(languageId);
          }
          if (!res.isIncomplete && res.items.length > 0) {
            this.completionCache.set(cacheKey, { items: res.items, savedAt: Date.now(), docText });
          }
          resolve(res);
        },
        timer,
      });
      api.sendWs({
        type: 'lsp:completion',
        requestId,
        languageId,
        path,
        line: line0,
        character: char0,
        prefix: opts.prefix,
        maxResults: opts.maxResults,
        triggerCharacter: opts.triggerCharacter,
        triggerKind: opts.triggerCharacter ? 2 : 1,
      });
    });
  }

  public resolveCompletion(languageId: string, itemId: string): Promise<LspCompletionItem | null> {
    const requestId = this.nextId('res');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingCompletionResolve.delete(requestId);
        resolve(null);
      }, 2500);
      this.pendingCompletionResolve.set(requestId, { resolve, timer });
      api.sendWs({ type: 'lsp:completionResolve', requestId, languageId, itemId });
    });
  }

  public requestHover(
    path: string,
    languageId: string,
    docText: string,
    line0: number,
    char0: number,
  ): Promise<string | null> {
    // Only hover-query LSP once the language server has been activated (keeps idle reading zero-cost)
    if (!this.activatedLangs.has(languageId)) return Promise.resolve(null);
    this.ensureSyncedOnDemand(path, languageId, docText);
    const requestId = this.nextId('hov');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingHovers.delete(requestId);
        resolve(null);
      }, 2500);
      this.pendingHovers.set(requestId, { resolve, timer });
      api.sendWs({ type: 'lsp:hover', requestId, languageId, path, line: line0, character: char0 });
    });
  }

  public requestDefinition(
    path: string,
    languageId: string,
    docText: string,
    line0: number,
    char0: number,
  ): Promise<LspLocation[]> {
    this.ensureSyncedOnDemand(path, languageId, docText);
    const requestId = this.nextId('def');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingDefinitions.delete(requestId);
        resolve([]);
      }, 8000);
      this.pendingDefinitions.set(requestId, { resolve, timer });
      api.sendWs({ type: 'lsp:definition', requestId, languageId, path, line: line0, character: char0 });
    });
  }

  public requestSignatureHelp(
    path: string,
    languageId: string,
    docText: string,
    line0: number,
    char0: number,
    triggerCharacter?: string,
  ): Promise<LspSignatureHelp | null> {
    this.ensureSyncedOnDemand(path, languageId, docText);
    const requestId = this.nextId('sig');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingSignatureHelp.delete(requestId);
        resolve(null);
      }, 4000);
      this.pendingSignatureHelp.set(requestId, { resolve, timer });
      api.sendWs({
        type: 'lsp:signatureHelp',
        requestId,
        languageId,
        path,
        line: line0,
        character: char0,
        triggerCharacter,
      });
    });
  }

  public requestCodeActions(
    path: string,
    languageId: string,
    docText: string,
    startLine0: number,
    startChar0: number,
    endLine0: number,
    endChar0: number,
  ): Promise<LspCodeAction[]> {
    this.ensureSyncedOnDemand(path, languageId, docText);
    const requestId = this.nextId('ca');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingCodeActions.delete(requestId);
        resolve([]);
      }, 10000);
      this.pendingCodeActions.set(requestId, { resolve, timer });
      api.sendWs({
        type: 'lsp:codeAction',
        requestId,
        languageId,
        path,
        startLine: startLine0,
        startChar: startChar0,
        endLine: endLine0,
        endChar: endChar0,
      });
    });
  }

  public resolveCodeAction(languageId: string, actionId: string): Promise<LspCodeAction | null> {
    const requestId = this.nextId('car');
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingCodeActionResolve.delete(requestId);
        resolve(null);
      }, 3500);
      this.pendingCodeActionResolve.set(requestId, { resolve, timer });
      api.sendWs({ type: 'lsp:codeActionResolve', requestId, languageId, actionId });
    });
  }

  public handleWsMessage(msg: WsServerMessage) {
    if (msg.type === 'lsp:completionResult') {
      const p = this.pendingCompletions.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingCompletions.delete(msg.requestId);
        p.resolve({ items: msg.items, isIncomplete: msg.isIncomplete });
      }
    } else if (msg.type === 'lsp:completionResolveResult') {
      const p = this.pendingCompletionResolve.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingCompletionResolve.delete(msg.requestId);
        p.resolve(msg.item);
      }
    } else if (msg.type === 'lsp:hoverResult') {
      const p = this.pendingHovers.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingHovers.delete(msg.requestId);
        p.resolve(msg.contents);
      }
    } else if (msg.type === 'lsp:definitionResult') {
      const p = this.pendingDefinitions.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingDefinitions.delete(msg.requestId);
        p.resolve(msg.locations);
      }
    } else if (msg.type === 'lsp:signatureHelpResult') {
      const p = this.pendingSignatureHelp.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingSignatureHelp.delete(msg.requestId);
        p.resolve(msg.help);
      }
    } else if (msg.type === 'lsp:codeActionResult') {
      const p = this.pendingCodeActions.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingCodeActions.delete(msg.requestId);
        p.resolve(msg.actions);
      }
    } else if (msg.type === 'lsp:codeActionResolveResult') {
      const p = this.pendingCodeActionResolve.get(msg.requestId);
      if (p) {
        window.clearTimeout(p.timer);
        this.pendingCodeActionResolve.delete(msg.requestId);
        p.resolve(msg.action);
      }
    } else if (msg.type === 'lsp:diagnostics') {
      this.diagnosticsByPath.set(msg.path, msg.diagnostics);
      const listeners = this.diagnosticListeners.get(msg.path);
      if (listeners) {
        for (const fn of listeners) fn(msg.diagnostics);
      }
    } else if (msg.type === 'lsp:status') {
      if (msg.status === 'stopped') {
        for (const key of Array.from(this.openedDocs)) {
          if (key.startsWith(`${msg.languageId}:`)) this.openedDocs.delete(key);
        }
        this.completionCache.clear();
      } else if (msg.status === 'ready') {
        // Clear any pre-restore / pre-solution-switch completion cache once server signals ready
        this.completionCache.clear();
      }
      const prev = this.statusByLang.get(msg.languageId);
      const info: LspStatusInfo = {
        languageId: msg.languageId,
        serverId: msg.serverId ?? prev?.serverId,
        serverName: msg.serverName ?? prev?.serverName,
        status: msg.status,
        message: msg.message,
        triggerCharacters: msg.triggerCharacters || prev?.triggerCharacters || ['.'],
        signatureTriggerCharacters: msg.signatureTriggerCharacters || prev?.signatureTriggerCharacters || ['(', ','],
      };
      this.statusByLang.set(msg.languageId, info);
      if (info.status === 'indexing' && info.message) {
        this.updateLoadingBadge(`${info.serverName || info.languageId}: ${info.message}`);
      }
      for (const l of this.statusListeners) l(msg.languageId, info);
    }
  }

  public getDiagnostics(path: string): LspDiagnostic[] {
    return this.diagnosticsByPath.get(path) || [];
  }

  public subscribeDiagnostics(path: string, listener: (diags: LspDiagnostic[]) => void): () => void {
    let set = this.diagnosticListeners.get(path);
    if (!set) {
      set = new Set();
      this.diagnosticListeners.set(path, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.diagnosticListeners.delete(path);
    };
  }

  public dismissFloatingPopups() {
    this.hideLoadingBadge();
    if (this.activeQuickFixMenu) {
      this.activeQuickFixMenu.remove();
      this.activeQuickFixMenu = null;
    }
    if (this.activeSigTooltip) {
      this.activeSigTooltip.remove();
      this.activeSigTooltip = null;
    }
  }

  private showSignatureTooltip(view: EditorView, pos: number, help: LspSignatureHelp) {
    if (this.activeSigTooltip) {
      this.activeSigTooltip.remove();
      this.activeSigTooltip = null;
    }
    const sig = help.signatures[help.activeSignature] || help.signatures[0];
    if (!sig) return;

    const coords = view.coordsAtPos(pos);
    if (!coords) return;

    const el = document.createElement('div');
    el.className = 'lsp-signature-popup';

    const labelEl = document.createElement('div');
    labelEl.className = 'lsp-sig-label';

    const activeParam = sig.parameters?.[help.activeParameter];
    if (activeParam && Array.isArray(activeParam.label)) {
      const [s, e] = activeParam.label;
      labelEl.append(
        document.createTextNode(sig.label.slice(0, s)),
        Object.assign(document.createElement('strong'), {
          className: 'lsp-sig-active-param',
          textContent: sig.label.slice(s, e),
        }),
        document.createTextNode(sig.label.slice(e)),
      );
    } else if (activeParam && typeof activeParam.label === 'string' && activeParam.label) {
      const idx = sig.label.indexOf(activeParam.label);
      if (idx >= 0) {
        labelEl.append(
          document.createTextNode(sig.label.slice(0, idx)),
          Object.assign(document.createElement('strong'), {
            className: 'lsp-sig-active-param',
            textContent: activeParam.label,
          }),
          document.createTextNode(sig.label.slice(idx + activeParam.label.length)),
        );
      } else {
        labelEl.textContent = sig.label;
      }
    } else {
      labelEl.textContent = sig.label;
    }

    el.appendChild(labelEl);

    const docText = activeParam?.documentation || sig.documentation;
    if (docText) {
      const docEl = document.createElement('div');
      docEl.className = 'lsp-sig-doc';
      docEl.textContent = docText.slice(0, 320);
      el.appendChild(docEl);
    }

    document.body.appendChild(el);
    const rect = el.getBoundingClientRect();
    const top = Math.max(8, coords.top - rect.height - 6);
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 12, coords.left));
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
    this.activeSigTooltip = el;
  }

  private async showQuickFixMenu(
    view: EditorView,
    filePath: string,
    languageId: string,
    onNotify: (msg: string) => void,
  ) {
    if (this.activeQuickFixMenu) {
      this.activeQuickFixMenu.remove();
      this.activeQuickFixMenu = null;
    }

    const sel = view.state.selection.main;
    const startLineObj = view.state.doc.lineAt(sel.from);
    const endLineObj = view.state.doc.lineAt(sel.to);
    const actions = await this.requestCodeActions(
      filePath,
      languageId,
      view.state.doc.toString(),
      startLineObj.number - 1,
      sel.from - startLineObj.from,
      endLineObj.number - 1,
      sel.to - endLineObj.from,
    );

    if (actions.length === 0) {
      onNotify('No imports or quick fixes available at cursor');
      return;
    }

    // Prioritize preferred & import/using actions at the top
    const sorted = [...actions].sort((a, b) => {
      const score = (x: LspCodeAction) => {
        let s = 0;
        if (x.isPreferred) s += 20;
        if (/using|import|add\s+import/i.test(x.title)) s += 15;
        if (x.kind?.startsWith('quickfix')) s += 10;
        return s;
      };
      return score(b) - score(a);
    });

    const coords = view.coordsAtPos(sel.head);
    if (!coords) return;

    const menu = document.createElement('div');
    menu.className = 'lsp-quickfix-menu';

    const header = document.createElement('div');
    header.className = 'lsp-quickfix-header';
    header.innerHTML = `<span>Quick Fix / Import</span><span class="kbd">Enter</span>`;
    menu.appendChild(header);

    const listEl = document.createElement('div');
    listEl.className = 'lsp-quickfix-list';
    menu.appendChild(listEl);

    let selectedIdx = 0;

    const closeMenu = () => {
      menu.remove();
      if (this.activeQuickFixMenu === menu) this.activeQuickFixMenu = null;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onOutside, true);
      view.focus();
    };

    const applyAction = async (action: LspCodeAction) => {
      closeMenu();
      let resolved = action;
      if (!resolved.edits && resolved.needsResolve) {
        const fetched = await this.resolveCodeAction(languageId, resolved.id);
        if (fetched) resolved = fetched;
      }

      const fileEdits = resolved.edits?.[filePath];
      if (fileEdits && fileEdits.length > 0) {
        const changes = fileEdits.map((e) => lspEditToChangeSpec(view.state.doc, e));
        view.dispatch({ changes });
        onNotify(`Applied: ${resolved.title}`);
      } else {
        onNotify(`Action "${resolved.title}" has no direct text edit`);
      }
    };

    const renderItems = () => {
      listEl.innerHTML = '';
      sorted.forEach((act, idx) => {
        const btn = document.createElement('button');
        btn.className = 'lsp-quickfix-item' + (idx === selectedIdx ? ' selected' : '');
        const isImport = /using|import/i.test(act.title);
        const tagLabel = isImport ? 'Import' : act.kind?.startsWith('quickfix') ? 'Fix' : 'Action';
        const tagClass = isImport ? 'qf-tag-import' : 'qf-tag-fix';
        btn.innerHTML = `<span class="qf-tag ${tagClass}">${tagLabel}</span><span class="qf-title"></span>`;
        btn.querySelector('.qf-title')!.textContent = act.title;
        btn.addEventListener('mouseenter', () => {
          selectedIdx = idx;
          renderItems();
        });
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          void applyAction(act);
        });
        listEl.appendChild(btn);
      });
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenu();
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        ev.stopPropagation();
        selectedIdx = (selectedIdx + 1) % sorted.length;
        renderItems();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        ev.stopPropagation();
        selectedIdx = (selectedIdx - 1 + sorted.length) % sorted.length;
        renderItems();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void applyAction(sorted[selectedIdx]);
      }
    };

    const onOutside = (ev: MouseEvent) => {
      if (!menu.contains(ev.target as Node)) {
        closeMenu();
      }
    };

    renderItems();
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 12, coords.left));
    const belowTop = coords.bottom + 4;
    const top =
      belowTop + rect.height > window.innerHeight - 12
        ? Math.max(8, coords.top - rect.height - 4)
        : belowTop;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    this.activeQuickFixMenu = menu;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onOutside, true);
  }

  public createEditorExtension(
    filePath: string,
    languageId: string,
    config: EddyConfig,
    onJump: (loc: LspLocation) => void,
    onNotify: (msg: string) => void,
  ): Extension {
    if (!this.isLspEnabled(languageId, config)) {
      return [];
    }

    const diagnosticsField = StateField.define<DecorationSet>({
      create() {
        return Decoration.none;
      },
      update(deco, tr) {
        let next = deco.map(tr.changes);
        for (const effect of tr.effects) {
          if (effect.is(setDiagnosticsEffect)) {
            const marks: Array<ReturnType<ReturnType<typeof Decoration.mark>['range']>> = [];
            for (const d of effect.value) {
              if (d.line < 1 || d.line > tr.state.doc.lines) continue;
              const startLine = tr.state.doc.line(d.line);
              const from = Math.min(startLine.to, startLine.from + Math.max(0, d.col - 1));
              const endLineObj =
                d.endLine >= 1 && d.endLine <= tr.state.doc.lines
                  ? tr.state.doc.line(d.endLine)
                  : startLine;
              const to = Math.max(
                from + 1,
                Math.min(endLineObj.to, endLineObj.from + Math.max(0, d.endCol - 1)),
              );
              if (from < tr.state.doc.length && from < to) {
                const cls = d.severity === 'error' ? 'cm-lsp-error' : 'cm-lsp-warning';
                marks.push(
                  Decoration.mark({
                    class: cls,
                    attributes: { title: `${d.source ? `[${d.source}] ` : ''}${d.message}` },
                  }).range(from, Math.min(to, tr.state.doc.length)),
                );
              }
            }
            marks.sort((a, b) => a.from - b.from || a.to - b.to);
            next = Decoration.set(marks, true);
          }
        }
        return next;
      },
      provide: (f) => EditorView.decorations.from(f),
    });

    const triggerDefinitionAt = async (view: EditorView, pos: number) => {
      const lineObj = view.state.doc.lineAt(pos);
      const locs = await this.requestDefinition(
        filePath,
        languageId,
        view.state.doc.toString(),
        lineObj.number - 1,
        pos - lineObj.from,
      );
      if (locs.length > 0) {
        onJump(locs[0]);
      } else {
        onNotify('No definition found');
      }
    };

    const triggerSignatureAt = async (view: EditorView, triggerChar?: string) => {
      const pos = view.state.selection.main.head;
      const lineObj = view.state.doc.lineAt(pos);
      const help = await this.requestSignatureHelp(
        filePath,
        languageId,
        view.state.doc.toString(),
        lineObj.number - 1,
        pos - lineObj.from,
        triggerChar,
      );
      if (help && help.signatures.length > 0) {
        this.showSignatureTooltip(view, pos, help);
      } else if (this.activeSigTooltip) {
        this.activeSigTooltip.remove();
        this.activeSigTooltip = null;
      }
    };

    const hoverExt = hoverTooltip(
      async (view, pos) => {
        const lineObj = view.state.doc.lineAt(pos);
        const diags = this.getDiagnostics(filePath).filter((d) => d.line === lineObj.number);
        const hoverText = await this.requestHover(
          filePath,
          languageId,
          view.state.doc.toString(),
          lineObj.number - 1,
          pos - lineObj.from,
        );

        if (!hoverText && diags.length === 0) return null;

        return {
          pos,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'lsp-hover-card';
            if (diags.length > 0) {
              const diagBox = document.createElement('div');
              diagBox.className = 'lsp-hover-diags';
              for (const d of diags) {
                const row = document.createElement('div');
                row.className = `lsp-diag-item ${d.severity}`;
                row.textContent = `${d.severity.toUpperCase()}: ${d.message}`;
                diagBox.appendChild(row);
              }
              dom.appendChild(diagBox);
            }
            if (hoverText) {
              const pre = document.createElement('pre');
              pre.className = 'lsp-hover-text';
              pre.textContent = hoverText;
              dom.appendChild(pre);
            }
            return { dom };
          },
        };
      },
      { hoverTime: 320 },
    );

    const lspKeymap = keymap.of([
      {
        key: 'F12',
        run: (view) => {
          void triggerDefinitionAt(view, view.state.selection.main.head);
          return true;
        },
      },
      {
        key: 'Mod-.',
        run: (view) => {
          void this.showQuickFixMenu(view, filePath, languageId, onNotify);
          return true;
        },
      },
      {
        key: 'Mod-Shift-Space',
        run: (view) => {
          void triggerSignatureAt(view);
          return true;
        },
      },
    ]);

    const interactionHandlers = EditorView.domEventHandlers({
      mousedown: (ev, view) => {
        if (this.activeSigTooltip) {
          this.activeSigTooltip.remove();
          this.activeSigTooltip = null;
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.button === 0) {
          const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
          if (pos !== null) {
            ev.preventDefault();
            void triggerDefinitionAt(view, pos);
            return true;
          }
        }
        return false;
      },
      keydown: (ev) => {
        if (ev.key === 'Escape' && this.activeSigTooltip) {
          this.activeSigTooltip.remove();
          this.activeSigTooltip = null;
        }
        return false;
      },
    });

    const signatureAutoTrigger = EditorView.updateListener.of((update) => {
      // Only auto-show signature help if LSP is already warm/activated (zero idle cost!)
      if (!update.docChanged || !this.activatedLangs.has(languageId)) return;
      let insertedChar = '';
      update.changes.iterChanges((_fA, _tA, _fB, _tB, inserted) => {
        const s = inserted.toString();
        if (s.length === 1) insertedChar = s;
      });
      if (!insertedChar) return;
      if (insertedChar === ')') {
        if (this.activeSigTooltip) {
          this.activeSigTooltip.remove();
          this.activeSigTooltip = null;
        }
        return;
      }
      const sigTriggers = this.getSignatureTriggerCharacters(languageId);
      if (sigTriggers.includes(insertedChar)) {
        void triggerSignatureAt(update.view, insertedChar);
      }
    });

    const diagSubscriber = ViewPlugin.fromClass(
      class {
        private unsub: () => void;
        constructor(view: EditorView) {
          const cached = lspClient.getDiagnostics(filePath);
          if (cached.length > 0) {
            queueMicrotask(() => {
              view.dispatch({ effects: setDiagnosticsEffect.of(cached) });
            });
          }
          this.unsub = lspClient.subscribeDiagnostics(filePath, (diags) => {
            view.dispatch({ effects: setDiagnosticsEffect.of(diags) });
          });
        }
        destroy() {
          this.unsub();
          lspClient.dismissFloatingPopups();
        }
      },
    );

    return [diagnosticsField, hoverExt, lspKeymap, interactionHandlers, signatureAutoTrigger, diagSubscriber];
  }
}

export const lspClient = new LspClientService();
