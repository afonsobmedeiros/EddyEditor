import type {
  AiChatMessage,
  AiChatStorageScope,
  AiContextAttachment,
  AiImageAttachment,
  AiSlashCommand,
  AiToolCallRecord,
  EddyConfig,
} from '../../shared/types.js';
import { api } from '../api.js';
import { getUiLanguage } from '../i18n.js';
import { iconSvg } from '../icons.js';
import { aiClient } from './aiClient.js';
import { aiStore, type AiState } from './aiStore.js';
import {
  findGroupForProfile,
  groupProfilesByEffort,
  parseEffortVariant,
} from './modelGroups.js';

export interface ActiveFileInfo {
  path: string;
  languageId: string;
  content: string;
  isBinary: boolean;
}

export interface SelectionContextInfo {
  path: string;
  languageId: string;
  startLine: number;
  endLine: number;
  text: string;
}

export interface AiPanelHost {
  getActiveFileInfo: () => ActiveFileInfo | null;
  getSelectionContext: () => SelectionContextInfo | null;
  getConfig: () => EddyConfig | null;
  insertTextAtCursor: (text: string) => boolean;
  openFile: (path: string, line?: number) => void;
  openAiSettings: () => void;
  notify: (msg: string) => void;
}

type MarkdownRendererModule = typeof import('../editor/markdownRenderer.js');

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export class AiPanel {
  private readonly panelEl: HTMLElement;
  private readonly resizerEl: HTMLElement;
  private readonly host: AiPanelHost;

  private headerScopeProjectBtn!: HTMLButtonElement;
  private headerScopeEditorBtn!: HTMLButtonElement;
  private modeAskBtn!: HTMLButtonElement;
  private modeAgentBtn!: HTMLButtonElement;
  private btnHistory!: HTMLButtonElement;
  private modelDotEl!: HTMLElement;
  private modelSelectEl!: HTMLSelectElement;
  private effortSelectEl!: HTMLSelectElement;
  private historyDrawerEl!: HTMLElement;
  private messagesEl!: HTMLElement;
  private errorBannerEl!: HTMLElement;
  private contextBarEl!: HTMLElement;
  private filePickerEl!: HTMLElement;
  private filePickerInputEl!: HTMLInputElement;
  private filePickerListEl!: HTMLElement;
  private slashMenuEl!: HTMLElement;
  private secretPopoverEl!: HTMLElement;
  private composerWrapEl!: HTMLElement;
  private imageInputEl!: HTMLInputElement;
  private textareaEl!: HTMLTextAreaElement;
  private sendBtnEl!: HTMLButtonElement;
  private composerFooterEl!: HTMLElement;
  private secretPopoverOpen = false;
  private chatSecretNames: string[] = [];
  private chatSecretsLoaded = false;

  private slashMenuMode: 'none' | 'commands' | 'models' = 'none';
  private slashSelectedIndex = 0;
  private slashVisibleItems: Array<{
    label: string;
    desc: string;
    badge: string;
    pills?: Array<{ label: string; active: boolean; run: () => void }>;
    run: () => void;
  }> = [];

  private mdModulePromise: Promise<MarkdownRendererModule> | null = null;
  private mdModule: MarkdownRendererModule | null = null;
  private copyPayloads = new Map<string, string>();
  private workspaceFilesCache: string[] | null = null;

  private lastRenderedChatId: string | null = null;
  private lastRenderedMsgCount = -1;
  private lastRenderedToolRev = -1;
  private lastRenderedThoughtRev = -1;
  private renderSeq = 0;
  private lastStreamingRenderAt = 0;
  private streamingRenderTimer: number | null = null;
  private wasStreaming = false;
  private userScrolledUp = false;

  constructor(panelEl: HTMLElement, resizerEl: HTMLElement, host: AiPanelHost) {
    this.panelEl = panelEl;
    this.resizerEl = resizerEl;
    this.host = host;

    this.buildDom();
    this.setupResizer();
    this.bindEvents();

    aiStore.subscribe((st) => this.render(st));
    this.render(aiStore.get());
  }

  private getMdModule(): Promise<MarkdownRendererModule> {
    if (!this.mdModulePromise) {
      this.mdModulePromise = import('../editor/markdownRenderer.js').then((mod) => {
        this.mdModule = mod;
        return mod;
      });
    }
    return this.mdModulePromise;
  }

  private buildDom() {
    this.panelEl.innerHTML = `
      <div class="ai-header">
        <div class="ai-header-left">
          <span class="ai-title">AI Chat</span>
          <div class="ai-scope-toggle" role="group" aria-label="Chat storage scope">
            <button type="button" class="ai-scope-btn" id="ai-scope-workspace" title="Save & load chats in this project (.eddy/chats)">Project</button>
            <button type="button" class="ai-scope-btn" id="ai-scope-global" title="Save & load chats globally for Eddy (~/.eddy/chats)">Editor</button>
          </div>
        </div>
        <div class="ai-header-actions">
          <button type="button" class="ai-icon-btn" id="ai-btn-history" title="Chat History">${iconSvg('history', 13)}<span>History</span></button>
          <button type="button" class="ai-icon-btn" id="ai-btn-new" title="New Chat">${iconSvg('plus', 13)}<span>New</span></button>
          <button type="button" class="ai-icon-btn ai-icon-only" id="ai-btn-settings" title="Configure AI Models & Storage">${iconSvg('settings', 14)}</button>
          <button type="button" class="ai-icon-btn ai-icon-only" id="ai-btn-close" title="Close AI Panel (Ctrl+L)">${iconSvg('close', 14)}</button>
        </div>
      </div>

      <div class="ai-model-bar">
        <div class="ai-mode-toggle" role="group" aria-label="AI interaction mode">
          <button type="button" class="ai-mode-btn" id="ai-mode-ask" title="Ask Mode — chat & read-only answers">Ask</button>
          <button type="button" class="ai-mode-btn" id="ai-mode-agent" title="Agent Mode — read/search files, edit code with diff + undo, and run commands with approval">Agent</button>
        </div>
        <span class="ai-model-dot" id="ai-model-dot" title="Model status"></span>
        <select class="ai-model-select" id="ai-model-select" title="Active AI model"></select>
        <select class="ai-effort-select hidden" id="ai-effort-select" title="Reasoning effort level"></select>
        <button type="button" class="ai-icon-btn" id="ai-btn-cfg-models" title="Configure AI Models">Models</button>
      </div>

      <div class="ai-history-drawer hidden" id="ai-history-drawer"></div>

      <div class="ai-messages" id="ai-messages"></div>

      <div class="ai-error-banner hidden" id="ai-error-banner"></div>

      <div class="ai-composer-wrap" id="ai-composer-wrap">
        <div class="ai-slash-menu hidden" id="ai-slash-menu"></div>
        <div class="ai-secret-popover hidden" id="ai-secret-popover"></div>
        <input type="file" id="ai-image-input" accept="image/*" multiple class="hidden ai-file-input-hidden" hidden />
        <div class="ai-context-bar" id="ai-context-bar">
          <div class="ai-file-picker hidden" id="ai-file-picker">
            <input type="text" id="ai-file-picker-input" placeholder="Search workspace files to attach..." />
            <div class="ai-file-picker-list" id="ai-file-picker-list"></div>
          </div>
        </div>
        <div class="ai-input-row">
          <textarea
            class="ai-textarea"
            id="ai-textarea"
            rows="1"
            placeholder="Ask anything or type / for commands..."
          ></textarea>
          <button type="button" class="ai-send-btn" id="ai-send-btn">${iconSvg('send', 13)}<span>Send</span></button>
        </div>
        <div class="ai-composer-footer" id="ai-composer-footer"></div>
      </div>
    `;

    this.headerScopeProjectBtn = this.panelEl.querySelector('#ai-scope-workspace')!;
    this.headerScopeEditorBtn = this.panelEl.querySelector('#ai-scope-global')!;
    this.modeAskBtn = this.panelEl.querySelector('#ai-mode-ask')!;
    this.modeAgentBtn = this.panelEl.querySelector('#ai-mode-agent')!;
    this.btnHistory = this.panelEl.querySelector('#ai-btn-history')!;
    this.modelDotEl = this.panelEl.querySelector('#ai-model-dot')!;
    this.modelSelectEl = this.panelEl.querySelector('#ai-model-select')!;
    this.effortSelectEl = this.panelEl.querySelector('#ai-effort-select')!;
    this.historyDrawerEl = this.panelEl.querySelector('#ai-history-drawer')!;
    this.messagesEl = this.panelEl.querySelector('#ai-messages')!;
    this.errorBannerEl = this.panelEl.querySelector('#ai-error-banner')!;
    this.contextBarEl = this.panelEl.querySelector('#ai-context-bar')!;
    this.filePickerEl = this.panelEl.querySelector('#ai-file-picker')!;
    this.filePickerInputEl = this.panelEl.querySelector('#ai-file-picker-input')!;
    this.filePickerListEl = this.panelEl.querySelector('#ai-file-picker-list')!;
    this.slashMenuEl = this.panelEl.querySelector('#ai-slash-menu')!;
    this.secretPopoverEl = this.panelEl.querySelector('#ai-secret-popover')!;
    this.composerWrapEl = this.panelEl.querySelector('#ai-composer-wrap')!;
    this.imageInputEl = this.panelEl.querySelector('#ai-image-input')!;
    this.textareaEl = this.panelEl.querySelector('#ai-textarea')!;
    this.sendBtnEl = this.panelEl.querySelector('#ai-send-btn')!;
    this.composerFooterEl = this.panelEl.querySelector('#ai-composer-footer')!;
  }

  private setupResizer() {
    let dragging = false;
    const clampPanelWidth = () => {
      if (!this.panelEl.style.width || window.innerWidth <= 720) return;
      const maxW = Math.max(260, Math.min(720, Math.floor(window.innerWidth * 0.6)));
      const cur = parseFloat(this.panelEl.style.width);
      if (Number.isFinite(cur) && cur > maxW) {
        this.panelEl.style.width = `${maxW}px`;
      }
    };

    this.resizerEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      this.resizerEl.classList.add('dragging');
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const maxW = Math.max(260, Math.min(720, Math.floor(window.innerWidth * 0.6)));
      const width = Math.max(260, Math.min(maxW, window.innerWidth - e.clientX));
      this.panelEl.style.width = `${width}px`;
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      this.resizerEl.classList.remove('dragging');
    });
    window.addEventListener('resize', clampPanelWidth);
  }

  private bindEvents() {
    this.headerScopeProjectBtn.addEventListener('click', () => void this.switchScope('workspace'));
    this.headerScopeEditorBtn.addEventListener('click', () => void this.switchScope('global'));
    this.modeAskBtn.addEventListener('click', () => aiStore.set({ mode: 'ask' }));
    this.modeAgentBtn.addEventListener('click', () => aiStore.set({ mode: 'agent' }));

    this.btnHistory.addEventListener('click', () => {
      const next = !aiStore.get().historyOpen;
      aiStore.set({ historyOpen: next });
      if (next) {
        void aiClient.listChats(aiStore.get().scope);
      }
    });

    this.panelEl.querySelector('#ai-btn-new')!.addEventListener('click', () => {
      void this.startNewChat();
    });

    this.panelEl.querySelector('#ai-btn-settings')!.addEventListener('click', () => {
      this.host.openAiSettings();
    });
    this.panelEl.querySelector('#ai-btn-cfg-models')!.addEventListener('click', () => {
      this.host.openAiSettings();
    });
    this.panelEl.querySelector('#ai-btn-close')!.addEventListener('click', () => {
      aiStore.set({ panelOpen: false });
    });

    this.modelSelectEl.addEventListener('change', () => {
      const st = aiStore.get();
      const groups = groupProfilesByEffort(st.profiles);
      const selectedGroup = groups.find((g) => g.groupKey === this.modelSelectEl.value);
      if (!selectedGroup) {
        aiStore.set({ activeProfileId: this.modelSelectEl.value });
        return;
      }
      if (selectedGroup.variants.length > 0) {
        // Keep the user's current effort tier when switching between effort-capable models if available
        const curProfile = st.profiles.find((p) => p.id === st.activeProfileId);
        const curEffort = curProfile ? parseEffortVariant(curProfile).effortKey : null;
        const matchingVariant =
          (curEffort && selectedGroup.variants.find((v) => v.effortKey === curEffort)) || null;
        aiStore.set({
          activeProfileId: (matchingVariant ? matchingVariant.profile : selectedGroup.defaultProfile).id,
        });
      } else {
        aiStore.set({ activeProfileId: selectedGroup.defaultProfile.id });
      }
    });

    this.effortSelectEl.addEventListener('change', () => {
      if (this.effortSelectEl.value) {
        aiStore.set({ activeProfileId: this.effortSelectEl.value });
      }
    });

    this.messagesEl.addEventListener('scroll', () => {
      const distFromBottom =
        this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight;
      this.userScrolledUp = distFromBottom > 48;
    });

    // Delegated clicks inside rendered Markdown (Copy, Insert at cursor, Starter chips)
    this.messagesEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const starter = target.closest<HTMLButtonElement>('.ai-starter-chip');
      if (starter) {
        const prompt = starter.dataset.prompt || '';
        if (prompt) {
          this.textareaEl.value = prompt;
          void this.handleSend();
        }
        return;
      }

      const copyBtn = target.closest<HTMLButtonElement>('.md-copy-btn');
      if (copyBtn) {
        const id = copyBtn.getAttribute('data-copy-id') || '';
        const text = this.copyPayloads.get(id) ?? '';
        if (text && navigator.clipboard) {
          void navigator.clipboard.writeText(text).then(() => {
            copyBtn.textContent = 'Copied';
            window.setTimeout(() => {
              copyBtn.textContent = 'Copy';
            }, 1400);
          });
        }
        return;
      }

      const applyBtn = target.closest<HTMLButtonElement>('[data-apply-id]');
      if (applyBtn) {
        const id = applyBtn.getAttribute('data-apply-id') || '';
        const text = this.copyPayloads.get(id) ?? '';
        const active = this.host.getActiveFileInfo();
        if (text) {
          if (!active) {
            this.host.notify('Open an editable file first to apply code');
            return;
          }
          if (!window.confirm(`Apply this code block to "${active.path}"? (You can still review or undo before saving)`)) {
            return;
          }
          if (this.host.insertTextAtCursor(text)) {
            this.host.notify(`Applied snippet to ${active.path}`);
          }
        }
        return;
      }

      const insertBtn = target.closest<HTMLButtonElement>('.ai-insert-btn');
      if (insertBtn) {
        const id = insertBtn.getAttribute('data-insert-id') || '';
        const text = this.copyPayloads.get(id) ?? '';
        if (text) {
          const ok = this.host.insertTextAtCursor(text);
          if (ok) {
            this.host.notify('Inserted code snippet into active editor');
          } else {
            this.host.notify('Open an editable file first to insert code');
          }
        }
        return;
      }

      const link = target.closest<HTMLAnchorElement>('a[data-eddy-link]');
      if (link) {
        e.preventDefault();
        const rel = link.getAttribute('data-eddy-link');
        const hash = link.getAttribute('data-eddy-hash') || '';
        const lineMatch = hash.match(/L(\d+)/i);
        const lineNum = lineMatch ? Number(lineMatch[1]) : undefined;
        if (rel) this.host.openFile(rel, lineNum);
        return;
      }

      // Click on any image inside AI chat message -> open full-size preview modal
      const clickedImg = target.closest<HTMLImageElement>('.ai-msg-body img');
      if (clickedImg && clickedImg.src) {
        e.preventDefault();
        e.stopPropagation();
        const backdrop = document.getElementById('modal-backdrop');
        if (backdrop) {
          const close = () => {
            backdrop.classList.add('hidden');
            backdrop.innerHTML = '';
          };
          const alt = clickedImg.alt || 'Image Preview';
          backdrop.innerHTML = `
            <div class="modal-card" style="width:auto;max-width:94vw;max-height:92vh;display:flex;flex-direction:column">
              <div class="modal-header">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(alt)}</span>
                <button type="button" class="icon-btn" id="ai-img-m-close">✕</button>
              </div>
              <div class="modal-body" style="padding:10px;display:flex;align-items:center;justify-content:center;overflow:auto;background:var(--bg-app)">
                <img src="${escapeHtml(clickedImg.src)}" alt="${escapeHtml(alt)}" style="max-width:90vw;max-height:80vh;object-fit:contain;border-radius:4px" />
              </div>
            </div>
          `;
          backdrop.classList.remove('hidden');
          backdrop.querySelector('#ai-img-m-close')?.addEventListener('click', close);
          backdrop.addEventListener(
            'click',
            (ev) => {
              if (ev.target === backdrop) close();
            },
            { once: true },
          );
        }
        return;
      }

      // Agent Tool Card interactions: open file, approve/reject, undo
      const openFileBtn = target.closest<HTMLButtonElement>('[data-tool-open-file]');
      if (openFileBtn) {
        e.preventDefault();
        e.stopPropagation();
        const rel = openFileBtn.getAttribute('data-tool-open-file');
        if (rel) this.host.openFile(rel);
        return;
      }

      const approveBtn = target.closest<HTMLButtonElement>('[data-approve-id]');
      if (approveBtn) {
        e.preventDefault();
        e.stopPropagation();
        const approvalId = approveBtn.getAttribute('data-approve-id')!;
        const decision = (approveBtn.getAttribute('data-approve-decision') || 'reject') as
          | 'allow'
          | 'allow_always'
          | 'reject';
        const optionId = approveBtn.getAttribute('data-approve-option-id') || undefined;
        aiClient.approveTool(approvalId, decision, optionId);
        return;
      }

      const undoBtn = target.closest<HTMLButtonElement>('[data-undo-id]');
      if (undoBtn) {
        e.preventDefault();
        e.stopPropagation();
        const undoId = undoBtn.getAttribute('data-undo-id')!;
        undoBtn.disabled = true;
        void aiClient
          .undoEdit(undoId)
          .then((res) => {
            if (res.ok) {
              this.host.notify(`Undid edit: ${res.action} ${res.path || ''}`);
            } else {
              this.host.notify(`Undo failed: ${res.error || 'unknown error'}`);
            }
          })
          .catch((err) => this.host.notify(`Undo failed: ${(err as Error).message}`));
      }
    });

    this.textareaEl.addEventListener('input', () => {
      this.autoGrowTextarea();
      this.syncSlashMenuFromInput();
    });

    // Paste images (Ctrl+V screenshots) directly into chat
    this.textareaEl.addEventListener('paste', (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void this.attachImageFiles(imageFiles);
      }
    });

    // Drag & drop images onto composer
    this.composerWrapEl.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        this.composerWrapEl.classList.add('drag-over');
      }
    });
    this.composerWrapEl.addEventListener('dragleave', () => {
      this.composerWrapEl.classList.remove('drag-over');
    });
    this.composerWrapEl.addEventListener('drop', (e) => {
      this.composerWrapEl.classList.remove('drag-over');
      const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
      if (files.length > 0) {
        e.preventDefault();
        void this.attachImageFiles(files);
      }
    });

    this.imageInputEl.addEventListener('change', () => {
      const files = Array.from(this.imageInputEl.files || []);
      this.imageInputEl.value = '';
      if (files.length > 0) void this.attachImageFiles(files);
    });

    this.textareaEl.addEventListener('keydown', (e) => {
      if (this.slashMenuMode !== 'none' && this.slashVisibleItems.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          this.slashSelectedIndex = (this.slashSelectedIndex + 1) % this.slashVisibleItems.length;
          this.highlightSlashSelection();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          this.slashSelectedIndex =
            (this.slashSelectedIndex - 1 + this.slashVisibleItems.length) % this.slashVisibleItems.length;
          this.highlightSlashSelection();
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
          e.preventDefault();
          const chosen = this.slashVisibleItems[this.slashSelectedIndex];
          if (chosen) chosen.run();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          this.closeSlashMenu();
          return;
        }
      }

      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.handleSend();
      } else if (e.key === 'Escape') {
        if (!this.filePickerEl.classList.contains('hidden')) {
          this.closeFilePicker();
        } else if (this.slashMenuMode !== 'none') {
          this.closeSlashMenu();
        }
      }
    });

    this.sendBtnEl.addEventListener('click', () => {
      if (aiStore.get().streaming) {
        aiClient.abort();
      } else {
        void this.handleSend();
      }
    });

    this.filePickerInputEl.addEventListener('input', () => {
      this.renderFilePickerList(this.filePickerInputEl.value);
    });

    document.addEventListener('mousedown', (e) => {
      const target = e.target as Node;
      if (
        !this.filePickerEl.classList.contains('hidden') &&
        !this.contextBarEl.contains(target)
      ) {
        this.closeFilePicker();
      }
      if (
        this.slashMenuMode !== 'none' &&
        !this.slashMenuEl.contains(target) &&
        target !== this.textareaEl &&
        !this.composerFooterEl.contains(target)
      ) {
        this.closeSlashMenu();
      }
    });
  }

  public focusInput() {
    window.requestAnimationFrame(() => {
      this.textareaEl.focus();
    });
  }

  public refreshContextBar() {
    this.renderContextBar(aiStore.get());
  }

  public attachSelectionIfPresent(): boolean {
    const sel = this.host.getSelectionContext();
    if (!sel || !sel.text.trim()) return false;
    this.addAttachment({
      kind: 'selection',
      path: sel.path,
      languageId: sel.languageId,
      startLine: sel.startLine,
      endLine: sel.endLine,
      content: sel.text,
    });
    return true;
  }

  public addAttachment(att: AiContextAttachment) {
    aiStore.update((prev) => {
      const deduped = prev.attachments.filter(
        (a) => !(a.kind === att.kind && a.path === att.path && a.startLine === att.startLine && a.endLine === att.endLine),
      );
      return { ...prev, attachments: [...deduped, att] };
    });
  }

  public async switchScope(scope: AiChatStorageScope) {
    const st = aiStore.get();
    if (st.streaming) {
      this.host.notify('Stop the active response before switching chat scope.');
      return;
    }
    aiStore.set({ scope, activeChat: null, error: null });
    try {
      const chats = await aiClient.listChats(scope);
      if (chats.length > 0) {
        await aiClient.loadChat(scope, chats[0].id);
      }
    } catch (err) {
      this.host.notify(`Failed to load ${scope} chats: ${(err as Error).message}`);
    }
  }

  public async startNewChat() {
    const st = aiStore.get();
    if (st.streaming) aiClient.abort();
    try {
      await aiClient.createChat(st.scope, st.activeProfileId);
      this.focusInput();
    } catch (err) {
      this.host.notify(`Failed to create chat: ${(err as Error).message}`);
    }
  }

  private autoGrowTextarea() {
    this.textareaEl.style.height = 'auto';
    const nextHeight = Math.min(160, Math.max(38, this.textareaEl.scrollHeight));
    this.textareaEl.style.height = `${nextHeight}px`;
    this.textareaEl.style.overflowY = this.textareaEl.scrollHeight > 160 ? 'auto' : 'hidden';
  }

  private closeSlashMenu() {
    this.slashMenuMode = 'none';
    this.slashVisibleItems = [];
    this.slashSelectedIndex = 0;
    this.slashMenuEl.classList.add('hidden');
    this.slashMenuEl.innerHTML = '';
  }

  private getBuiltInSlashCommands(): AiSlashCommand[] {
    return [
      { name: 'model', description: 'Switch active AI model (or open model settings)', source: 'eddy' },
      { name: 'compact', description: 'Summarize older messages to free context window', source: 'eddy' },
      { name: 'new', description: 'Start a fresh chat conversation', source: 'eddy' },
      { name: 'agent', description: 'Switch to Agent mode (tools, edits & commands)', source: 'eddy' },
      { name: 'ask', description: 'Switch to Ask mode (chat & read-only)', source: 'eddy' },
      { name: 'rules', description: 'Open or create .eddy/rules.md for project rules', source: 'eddy' },
      { name: 'eddydoc', description: 'List or load Eddy & Plugin documentation (/eddydoc [id|query])', source: 'eddy' },
      { name: 'secret', description: 'Securely store a secret in the encrypted vault and reference $NAME', source: 'eddy' },
      { name: 'settings', description: 'Open AI Chat settings (models, Auto-Import, MCP)', source: 'eddy' },
    ];
  }

  private openModelPickerMenu(filter = '') {
    const st = aiStore.get();
    const q = filter.trim().toLowerCase();
    const groups = groupProfilesByEffort(st.profiles);
    const matching = groups.filter(
      (g) =>
        !q ||
        g.displayName.toLowerCase().includes(q) ||
        g.baseModelId.toLowerCase().includes(q) ||
        g.variants.some(
          (v) => v.effortLabel.toLowerCase().includes(q) || v.profile.model.toLowerCase().includes(q),
        ),
    );

    const selectProfile = (profileId: string, label: string) => {
      aiStore.set({ activeProfileId: profileId });
      this.textareaEl.value = '';
      this.autoGrowTextarea();
      this.closeSlashMenu();
      this.host.notify(`Switched AI model to ${label}`);
      this.focusInput();
    };

    const items: typeof this.slashVisibleItems = matching.map((g) => {
      const isGroupActive =
        g.variants.length > 0
          ? g.variants.some((v) => v.profile.id === st.activeProfileId)
          : g.defaultProfile.id === st.activeProfileId;

      const curProfile = st.profiles.find((p) => p.id === st.activeProfileId);
      const curEffort = curProfile ? parseEffortVariant(curProfile).effortKey : null;
      const defaultForEnter =
        g.variants.length > 0
          ? (curEffort && g.variants.find((v) => v.effortKey === curEffort)?.profile) || g.defaultProfile
          : g.defaultProfile;

      return {
        label: g.displayName,
        desc: g.baseModelId,
        badge: isGroupActive
          ? 'active'
          : g.defaultProfile.provider === 'cli-agent'
            ? 'cli'
            : g.defaultProfile.provider,
        pills:
          g.variants.length > 0
            ? g.variants.map((v) => ({
                label: v.effortLabel,
                active: v.profile.id === st.activeProfileId,
                run: () => selectProfile(v.profile.id, `${g.displayName} (${v.effortLabel})`),
              }))
            : undefined,
        run: () => selectProfile(defaultForEnter.id, defaultForEnter.name),
      };
    });

    items.push({
      label: '⚙ Configure / Auto-Import Models...',
      desc: 'Open Settings -> AI Chat',
      badge: 'settings',
      run: () => {
        this.textareaEl.value = '';
        this.autoGrowTextarea();
        this.closeSlashMenu();
        this.host.openAiSettings();
      },
    });

    this.slashMenuMode = 'models';
    this.slashVisibleItems = items;
    this.slashSelectedIndex = 0;
    this.renderSlashMenu('Select AI Model (↑/↓ Enter · click effort tier)');
  }

  private openSlashCommandsMenu(filter = '') {
    const st = aiStore.get();
    const q = filter.trim().toLowerCase();
    const builtIns = this.getBuiltInSlashCommands();
    const builtInNames = new Set(builtIns.map((c) => c.name));
    const agentCmds = st.agentCommands.filter((c) => !builtInNames.has(c.name));
    const combined = [...builtIns, ...agentCmds].filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
    );

    const items = combined.map((cmd) => ({
      label: `/${cmd.name}`,
      desc: cmd.description,
      badge: cmd.source === 'agent' ? 'agent' : 'eddy',
      run: () => {
        if (cmd.source === 'eddy') {
          if (cmd.name === 'model') {
            this.textareaEl.value = '/model ';
            this.autoGrowTextarea();
            this.openModelPickerMenu('');
            return;
          }
          this.textareaEl.value = '';
          this.autoGrowTextarea();
          this.closeSlashMenu();
          void this.executeBuiltInSlash(cmd.name, '');
        } else {
          this.textareaEl.value = `/${cmd.name} `;
          this.autoGrowTextarea();
          this.closeSlashMenu();
          this.focusInput();
        }
      },
    }));

    if (items.length === 0) {
      this.closeSlashMenu();
      return;
    }

    this.slashMenuMode = 'commands';
    this.slashVisibleItems = items;
    this.slashSelectedIndex = 0;
    this.renderSlashMenu('Slash Commands (↑/↓ Enter)');
  }

  private syncSlashMenuFromInput() {
    const raw = this.textareaEl.value;
    if (!raw.startsWith('/') || raw.includes('\n')) {
      if (this.slashMenuMode !== 'none') this.closeSlashMenu();
      return;
    }

    const modelArgMatch = raw.match(/^\/models?\s+(.*)$/i);
    if (modelArgMatch) {
      this.openModelPickerMenu(modelArgMatch[1]);
      return;
    }

    if (raw.includes(' ')) {
      this.closeSlashMenu();
      return;
    }

    this.openSlashCommandsMenu(raw.slice(1));
  }

  private renderSlashMenu(headerTitle: string) {
    this.slashMenuEl.classList.remove('hidden');
    this.slashMenuEl.innerHTML = `
      <div class="ai-slash-header">${escapeHtml(headerTitle)}</div>
      <div class="ai-slash-list">
        ${this.slashVisibleItems
          .map(
            (item, idx) => `
            <div class="ai-slash-item ${idx === this.slashSelectedIndex ? 'selected' : ''}" data-slash-idx="${idx}" role="button" tabindex="-1">
              <div class="ai-slash-item-top">
                <span class="ai-slash-name">${escapeHtml(item.label)}</span>
                <span class="ai-slash-badge ${item.badge === 'active' ? 'active' : ''}">${escapeHtml(item.badge)}</span>
              </div>
              <div class="ai-slash-item-sub">
                ${item.desc ? `<span class="ai-slash-desc">${escapeHtml(item.desc)}</span>` : ''}
                ${
                  item.pills && item.pills.length > 0
                    ? `<span class="ai-effort-pills">${item.pills
                        .map(
                          (pill, pIdx) =>
                            `<button type="button" class="ai-effort-pill ${pill.active ? 'active' : ''}" data-slash-idx="${idx}" data-pill-idx="${pIdx}">${escapeHtml(pill.label)}</button>`,
                        )
                        .join('')}</span>`
                    : ''
                }
              </div>
            </div>`,
          )
          .join('')}
      </div>
    `;

    this.slashMenuEl.querySelectorAll<HTMLButtonElement>('.ai-effort-pill').forEach((pillBtn) => {
      pillBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const idx = Number(pillBtn.dataset.slashIdx);
        const pIdx = Number(pillBtn.dataset.pillIdx);
        const pill = this.slashVisibleItems[idx]?.pills?.[pIdx];
        if (pill) pill.run();
      });
    });

    this.slashMenuEl.querySelectorAll<HTMLElement>('.ai-slash-item').forEach((row) => {
      row.addEventListener('mousedown', (e) => {
        if ((e.target as HTMLElement).closest('.ai-effort-pill')) return;
        e.preventDefault();
        const idx = Number(row.dataset.slashIdx);
        const chosen = this.slashVisibleItems[idx];
        if (chosen) chosen.run();
      });
    });
  }

  private highlightSlashSelection() {
    const rows = Array.from(this.slashMenuEl.querySelectorAll<HTMLElement>('.ai-slash-item'));
    rows.forEach((row, i) => {
      const active = i === this.slashSelectedIndex;
      row.classList.toggle('selected', active);
      if (active) row.scrollIntoView({ block: 'nearest' });
    });
  }

  private async executeBuiltInSlash(cmd: string, arg: string): Promise<boolean> {
    if (cmd === 'model' || cmd === 'models') {
      if (arg.trim()) {
        const q = arg.trim().toLowerCase();
        const match = aiStore
          .get()
          .profiles.find(
            (p) => p.model.toLowerCase().includes(q) || p.name.toLowerCase().includes(q),
          );
        if (match) {
          aiStore.set({ activeProfileId: match.id });
          this.host.notify(`Switched AI model to ${match.name}`);
          return true;
        }
      }
      this.openModelPickerMenu(arg);
      return true;
    }
    if (cmd === 'compact') {
      await this.compactCurrentChat();
      return true;
    }
    if (cmd === 'new' || cmd === 'clear') {
      await this.startNewChat();
      return true;
    }
    if (cmd === 'ask') {
      aiStore.set({ mode: 'ask' });
      this.host.notify('Switched AI Chat to Ask mode');
      return true;
    }
    if (cmd === 'agent') {
      aiStore.set({ mode: 'agent' });
      this.host.notify('Switched AI Chat to Agent mode');
      return true;
    }
    if (cmd === 'rules') {
      await this.openOrCreateRules();
      return true;
    }
    if (cmd === 'eddydoc' || cmd === 'eddy-doc') {
      await this.handleEddyDocCommand(arg);
      return true;
    }
    if (cmd === 'secret' || cmd === 'secrets') {
      await this.openSecretPopover();
      return true;
    }
    if (cmd === 'settings') {
      this.host.openAiSettings();
      return true;
    }
    if (cmd === 'help') {
      this.openSlashCommandsMenu('');
      return true;
    }
    return false;
  }

  private async handleEddyDocCommand(arg: string) {
    const query = arg.trim();
    const token =
      new URLSearchParams(window.location.search).get('token') ||
      window.sessionStorage.getItem('eddy.sessionToken') ||
      '';
    const headers: Record<string, string> = token ? { 'X-Eddy-Token': token } : {};

    try {
      if (!query) {
        const res = await fetch('/api/docs', { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          sections: Array<{ title: string; kind: string; docs: Array<{ id: string; title: string; relPath: string }> }>;
        };
        const lines: string[] = ['[Eddy Documentation Index] Use `/eddydoc <id>` to load a specific document:\n'];
        for (const sec of data.sections) {
          lines.push(`### ${sec.title} (${sec.kind})`);
          for (const d of sec.docs) {
            lines.push(`- \`${d.id}\` — ${d.title} (\`${d.relPath}\`)`);
          }
          lines.push('');
        }
        this.textareaEl.value = lines.join('\n');
        this.textareaEl.dispatchEvent(new Event('input'));
        this.textareaEl.focus();
        this.host.notify('Loaded Eddy documentation index into composer.');
        return;
      }

      if (query.startsWith('editor:') || query.startsWith('plugin:')) {
        const res = await fetch(`/api/docs/content?id=${encodeURIComponent(query)}`, { headers });
        if (!res.ok) throw new Error(`Doc not found: ${query}`);
        const data = (await res.json()) as { doc: { id: string; title: string; relPath: string }; content: string };
        const snippet = data.content.length > 16000 ? `${data.content.slice(0, 16000)}\n\n...[truncated]` : data.content;
        this.textareaEl.value = `Use this Eddy documentation (${data.doc.title} — ${data.doc.relPath}):\n\n\`\`\`markdown\n${snippet}\n\`\`\`\n\nQuestion: `;
        this.textareaEl.dispatchEvent(new Event('input'));
        this.textareaEl.focus();
        this.host.notify(`Loaded doc "${data.doc.title}" into composer.`);
        return;
      }

      const res = await fetch(`/api/docs/search?q=${encodeURIComponent(query)}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        results: Array<{ doc: { id: string; title: string; sectionTitle: string }; matches: string[] }>;
      };
      if (data.results.length === 0) {
        this.host.notify(`No Eddy docs matched "${query}".`);
        return;
      }
      const lines = [`[Eddy Docs matching "${query}"] (load full doc with \`/eddydoc <id>\`):\n`];
      for (const r of data.results.slice(0, 8)) {
        lines.push(`- **${r.doc.sectionTitle} / ${r.doc.title}** (\`${r.doc.id}\`)`);
        for (const m of r.matches.slice(0, 2)) {
          lines.push(`  - ${m}`);
        }
      }
      this.textareaEl.value = lines.join('\n') + '\n';
      this.textareaEl.dispatchEvent(new Event('input'));
      this.textareaEl.focus();
      this.host.notify(`Found ${data.results.length} matching doc(s).`);
    } catch (err) {
      this.host.notify(`/eddydoc failed: ${(err as Error).message}`);
    }
  }

  private async openFilePicker() {
    this.filePickerEl.classList.remove('hidden');
    this.filePickerInputEl.value = '';
    this.filePickerListEl.innerHTML = '<div class="ai-history-empty">Loading workspace files...</div>';
    this.filePickerInputEl.focus();

    try {
      if (!this.workspaceFilesCache) {
        const resp = await api.listAllFiles();
        this.workspaceFilesCache = resp.files || [];
      }
      this.renderFilePickerList('');
    } catch (err) {
      this.filePickerListEl.innerHTML = `<div class="ai-history-empty">Error: ${escapeHtml((err as Error).message)}</div>`;
    }
  }

  private closeFilePicker() {
    this.filePickerEl.classList.add('hidden');
  }

  private renderFilePickerList(filter: string) {
    const files = this.workspaceFilesCache || [];
    const q = filter.trim().toLowerCase();
    const matches = (q ? files.filter((f) => f.toLowerCase().includes(q)) : files).slice(0, 40);

    if (matches.length === 0) {
      this.filePickerListEl.innerHTML = '<div class="ai-history-empty">No matching files</div>';
      return;
    }

    this.filePickerListEl.innerHTML = matches
      .map(
        (f) =>
          `<button type="button" class="ai-file-picker-item" data-file="${escapeHtml(f)}" title="${escapeHtml(f)}">${escapeHtml(f)}</button>`,
      )
      .join('');

    this.filePickerListEl.querySelectorAll<HTMLButtonElement>('.ai-file-picker-item').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const filePath = btn.dataset.file;
        this.closeFilePicker();
        if (!filePath) return;
        try {
          const read = await api.readFile(filePath);
          if (read.isBinary) {
            this.host.notify(`Cannot attach binary file: ${filePath}`);
            return;
          }
          this.addAttachment({
            kind: 'file',
            path: filePath,
            content: read.content,
          });
        } catch (err) {
          this.host.notify(`Failed to read ${filePath}: ${(err as Error).message}`);
        }
      });
    });
  }

  private async openOrCreateRules() {
    const st = aiStore.get();
    const wsRule = st.rules.find((r) => r.scope === 'workspace');
    if (wsRule) {
      this.host.openFile(wsRule.path);
      return;
    }
    try {
      const res = await aiClient.createRulesFile('workspace');
      if (res.relativePath) {
        this.host.openFile(res.relativePath);
      }
      this.host.notify(res.created ? 'Created .eddy/rules.md' : 'Opened .eddy/rules.md');
    } catch (err) {
      this.host.notify(`Failed to create rules file: ${(err as Error).message}`);
    }
  }

  public async compactCurrentChat() {
    const st = aiStore.get();
    if (!st.activeChat || st.streaming || st.compacting) return;
    if (st.activeChat.messages.length <= 2) {
      this.host.notify('Chat is already short (nothing to compact).');
      return;
    }
    try {
      const res = await aiClient.compactChat(st.scope, st.activeChat.id, st.activeProfileId);
      this.host.notify(
        `Compacted chat: ${res.beforeCount} → ${res.afterCount} messages${res.usedModel ? ' (AI summary)' : ''}`,
      );
    } catch (err) {
      this.host.notify(`Compact failed: ${(err as Error).message}`);
    }
  }

  private async attachImageFiles(files: File[]) {
    const MAX_IMAGES = 4;
    const MAX_BYTES = 6 * 1024 * 1024;
    const current = aiStore.get().images;
    const remaining = MAX_IMAGES - current.length;
    if (remaining <= 0) {
      this.host.notify(`Maximum ${MAX_IMAGES} images per message.`);
      return;
    }

    const toAdd: AiImageAttachment[] = [];
    for (const file of files.slice(0, remaining)) {
      if (!file.type.startsWith('image/')) continue;
      if (file.size > MAX_BYTES) {
        this.host.notify(`Image "${file.name || 'clipboard'}" exceeds 6MB limit.`);
        continue;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image'));
        reader.readAsDataURL(file);
      }).catch(() => '');
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) continue;
      const base64 = dataUrl.slice(commaIdx + 1);
      const ext = (file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
      toAdd.push({
        id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name && file.name !== 'image.png' ? file.name : `screenshot-${current.length + toAdd.length + 1}.${ext}`,
        mimeType: file.type || 'image/png',
        data: base64,
      });
    }

    if (toAdd.length > 0) {
      aiStore.update((prev) => ({ ...prev, images: [...prev.images, ...toAdd] }));
      this.host.notify(`Attached ${toAdd.length} image${toAdd.length > 1 ? 's' : ''}`);
    }
  }

  private async handleSend() {
    const st = aiStore.get();
    if (st.streaming) return;
    let prompt = this.textareaEl.value.trim();
    const images = [...st.images];
    if (!prompt && images.length === 0) return;
    if (!prompt && images.length > 0) {
      prompt = 'Analyze the attached image(s).';
    }

    // Intercept built-in Eddy slash commands cleanly (including /model, /models, /clear, /settings, /help)
    const slashMatch = prompt.match(/^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i);
    if (slashMatch) {
      const cmd = slashMatch[1].toLowerCase();
      const arg = (slashMatch[2] || '').trim();
      const builtInSet = new Set([
        'model',
        'models',
        'compact',
        'new',
        'clear',
        'ask',
        'agent',
        'rules',
        'eddydoc',
        'eddy-doc',
        'secret',
        'secrets',
        'settings',
        'help',
      ]);
      if (builtInSet.has(cmd)) {
        this.textareaEl.value = '';
        this.autoGrowTextarea();
        this.closeSlashMenu();
        await this.executeBuiltInSlash(cmd, arg);
        return;
      }
    }

    this.closeSlashMenu();

    const attachments: AiContextAttachment[] = [...st.attachments];
    if (st.includeActiveFile) {
      const active = this.host.getActiveFileInfo();
      if (active && !active.isBinary) {
        const alreadyAttached = attachments.some((a) => a.kind === 'file' && a.path === active.path);
        if (!alreadyAttached) {
          attachments.unshift({
            kind: 'file',
            path: active.path,
            languageId: active.languageId,
            content: active.content,
          });
        }
      }
    }

    this.textareaEl.value = '';
    this.autoGrowTextarea();
    this.userScrolledUp = false;

    try {
      await aiClient.sendPrompt(prompt, attachments, images);
    } catch (err) {
      aiStore.set({ streaming: false, error: (err as Error).message });
    }
  }

  private render(st: AiState) {
    const show = st.enabled && st.panelOpen;
    this.panelEl.classList.toggle('hidden', !show);
    this.resizerEl.classList.toggle('hidden', !show);
    if (!show) return;

    // Scope & Mode buttons
    this.headerScopeProjectBtn.classList.toggle('active', st.scope === 'workspace');
    this.headerScopeEditorBtn.classList.toggle('active', st.scope === 'global');
    this.modeAskBtn.classList.toggle('active', st.mode === 'ask');
    this.modeAgentBtn.classList.toggle('active', st.mode === 'agent');
    this.headerScopeProjectBtn.title = `Project chats (${st.storagePaths.workspace || '.eddy/chats'})`;
    this.headerScopeEditorBtn.title = `Editor global chats (${st.storagePaths.global || '~/.eddy/chats'})`;
    this.btnHistory.classList.toggle('active', st.historyOpen);
    this.textareaEl.placeholder =
      st.mode === 'agent'
        ? 'Agent mode: ask me to inspect, edit, or run commands... (Enter to send)'
        : 'Ask anything... (Enter to send, Shift+Enter for newline)';

    // Grouped model selector + automatic Effort selector (Low / Medium / High / XHigh)
    const groups = groupProfilesByEffort(st.profiles);
    const selectedProfile =
      st.profiles.find((p) => p.id === st.activeProfileId) || st.profiles[0] || null;
    const foundGroup = selectedProfile ? findGroupForProfile(groups, selectedProfile.id) : null;

    this.modelSelectEl.innerHTML = groups
      .map((g) => {
        const isReady = g.variants.length > 0 ? g.variants.some((v) => v.profile.hasApiKey) : g.defaultProfile.hasApiKey;
        const badge = isReady ? '●' : '○';
        const isSelected = foundGroup?.group.groupKey === g.groupKey;
        return `<option value="${escapeHtml(g.groupKey)}" ${isSelected ? 'selected' : ''}>${badge} ${escapeHtml(g.displayName)}</option>`;
      })
      .join('');
    if (groups.length === 0) {
      this.modelSelectEl.innerHTML = '<option value="">No AI models configured</option>';
    }

    if (foundGroup && foundGroup.group.variants.length > 0) {
      this.effortSelectEl.classList.remove('hidden');
      this.effortSelectEl.innerHTML = foundGroup.group.variants
        .map(
          (v) =>
            `<option value="${escapeHtml(v.profile.id)}" ${v.profile.id === selectedProfile?.id ? 'selected' : ''}>${escapeHtml(v.effortLabel)}</option>`,
        )
        .join('');
    } else {
      this.effortSelectEl.classList.add('hidden');
      this.effortSelectEl.innerHTML = '';
    }

    this.modelDotEl.classList.toggle('ready', Boolean(selectedProfile?.hasApiKey));
    this.modelDotEl.title = selectedProfile?.hasApiKey
      ? `Ready (${selectedProfile.apiKeySource === 'none' ? 'local endpoint' : selectedProfile.apiKeySource})`
      : 'API key not configured — click Models to configure';

    // History drawer
    this.renderHistoryDrawer(st);

    // Error banner
    if (st.error) {
      this.errorBannerEl.classList.remove('hidden');
      this.errorBannerEl.innerHTML = `
        <span>${escapeHtml(st.error)}</span>
        <button type="button" class="ai-icon-btn" id="ai-dismiss-err" style="color:var(--danger)">✕</button>
      `;
      this.errorBannerEl.querySelector('#ai-dismiss-err')?.addEventListener('click', () => {
        aiStore.set({ error: null });
      });
    } else {
      this.errorBannerEl.classList.add('hidden');
      this.errorBannerEl.innerHTML = '';
    }

    // Send / Stop button
    this.sendBtnEl.innerHTML = st.streaming
      ? `${iconSvg('squareStop', 12)}<span>Stop</span>`
      : `${iconSvg('send', 13)}<span>Send</span>`;
    this.sendBtnEl.classList.toggle('stop', st.streaming);

    // Context chips + footer (Rules, Token meter, Compact, Secrets)
    this.ensureChatSecretsLoaded();
    this.renderContextBar(st);
    this.renderComposerFooter(st);

    // Messages (full render on structural change, targeted update on tool/thought/stream updates)
    const chatId = st.activeChat?.id || null;
    const msgCount = st.activeChat?.messages.length || 0;
    const toolChanged = st.toolRevision !== this.lastRenderedToolRev;
    const thoughtChanged = st.thoughtRevision !== this.lastRenderedThoughtRev;
    const structuralChange =
      chatId !== this.lastRenderedChatId ||
      msgCount !== this.lastRenderedMsgCount ||
      (this.wasStreaming && !st.streaming);

    this.wasStreaming = st.streaming;

    if (structuralChange) {
      this.lastRenderedChatId = chatId;
      this.lastRenderedMsgCount = msgCount;
      this.lastRenderedToolRev = st.toolRevision;
      this.lastRenderedThoughtRev = st.thoughtRevision;
      this.clearStreamingTimer();
      void this.renderAllMessages(st);
    } else {
      if (toolChanged) {
        this.lastRenderedToolRev = st.toolRevision;
        this.updateToolContainers(st);
      }
      if (thoughtChanged) {
        this.lastRenderedThoughtRev = st.thoughtRevision;
        this.updateThoughtContainers(st);
      }
      if (st.streaming && st.streamingMessageId) {
        this.scheduleStreamingBubbleUpdate(st);
      }
    }
  }

  private renderHistoryDrawer(st: AiState) {
    this.historyDrawerEl.classList.toggle('hidden', !st.historyOpen);
    if (!st.historyOpen) return;

    const activeDir = st.scope === 'global' ? st.storagePaths.global : st.storagePaths.workspace;
    const scopeLabel = st.scope === 'global' ? 'Editor (Global)' : 'Project (Workspace)';

    if (st.chats.length === 0) {
      this.historyDrawerEl.innerHTML = `
        <div class="ai-history-meta" title="${escapeHtml(activeDir)}">${escapeHtml(scopeLabel)}: ${escapeHtml(activeDir)}</div>
        <div class="ai-history-empty">No saved chats in ${escapeHtml(scopeLabel)} yet.</div>
      `;
      return;
    }

    this.historyDrawerEl.innerHTML = `
      <div class="ai-history-meta" title="${escapeHtml(activeDir)}">${escapeHtml(scopeLabel)}: ${escapeHtml(activeDir)}</div>
      ${st.chats
        .map((c) => {
          const isActive = st.activeChat?.id === c.id;
          return `
            <div class="ai-history-item ${isActive ? 'active' : ''}" data-chat-id="${escapeHtml(c.id)}">
              <div class="ai-history-item-main">
                <div class="ai-history-item-title">${escapeHtml(c.title)}</div>
                <div class="ai-history-item-sub">${c.messageCount} msgs · ${formatTime(c.updatedAt)}</div>
              </div>
              <div class="ai-history-item-actions">
                <button type="button" class="ai-icon-btn ai-icon-only" data-rename-chat="${escapeHtml(c.id)}" title="Rename chat">${iconSvg('pencil', 13)}</button>
                <button type="button" class="ai-icon-btn ai-icon-only" data-del-chat="${escapeHtml(c.id)}" title="Delete chat">${iconSvg('close', 13)}</button>
              </div>
            </div>
          `;
        })
        .join('')}
    `;

    this.historyDrawerEl.querySelectorAll<HTMLElement>('.ai-history-item').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        const id = row.dataset.chatId;
        if (id) void aiClient.loadChat(st.scope, id);
      });
    });

    this.historyDrawerEl.querySelectorAll<HTMLButtonElement>('[data-rename-chat]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.renameChat!;
        const current = st.chats.find((c) => c.id === id);
        const nextTitle = window.prompt('Rename chat:', current?.title || '');
        if (nextTitle && nextTitle.trim()) {
          void aiClient.renameChat(st.scope, id, nextTitle.trim());
        }
      });
    });

    this.historyDrawerEl.querySelectorAll<HTMLButtonElement>('[data-del-chat]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.delChat!;
        void aiClient.deleteChat(st.scope, id);
      });
    });
  }

  private renderContextBar(st: AiState) {
    // Preserve the embedded file picker node while refreshing chips
    const picker = this.filePickerEl;
    this.contextBarEl.innerHTML = '';
    this.contextBarEl.appendChild(picker);

    const active = this.host.getActiveFileInfo();
    if (active && !active.isBinary) {
      const baseName = active.path.split('/').pop() || active.path;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `ai-ctx-chip ${st.includeActiveFile ? 'active' : ''}`;
      chip.title = st.includeActiveFile
        ? `Including active file: ${active.path} (click to exclude)`
        : `Click to include active file: ${active.path}`;
      chip.innerHTML = `<span>${st.includeActiveFile ? '✓' : '+'} ${escapeHtml(baseName)}</span>`;
      chip.addEventListener('click', () => {
        aiStore.set({ includeActiveFile: !aiStore.get().includeActiveFile });
      });
      this.contextBarEl.appendChild(chip);
    }

    const selBtn = document.createElement('button');
    selBtn.type = 'button';
    selBtn.className = 'ai-ctx-chip';
    selBtn.title = 'Attach currently selected code from active editor';
    selBtn.innerHTML = '<span>+ Selection</span>';
    selBtn.addEventListener('click', () => {
      if (!this.attachSelectionIfPresent()) {
        this.host.notify('Select some text in the editor first.');
      }
    });
    this.contextBarEl.appendChild(selBtn);

    const fileBtn = document.createElement('button');
    fileBtn.type = 'button';
    fileBtn.className = 'ai-ctx-chip';
    fileBtn.title = 'Attach a workspace file to this prompt';
    fileBtn.innerHTML = '<span>@ File</span>';
    fileBtn.addEventListener('click', () => {
      if (this.filePickerEl.classList.contains('hidden')) {
        void this.openFilePicker();
      } else {
        this.closeFilePicker();
      }
    });
    this.contextBarEl.appendChild(fileBtn);

    const rulesBtn = document.createElement('button');
    rulesBtn.type = 'button';
    rulesBtn.className = `ai-ctx-chip ${st.rules.length > 0 && st.rulesEnabled ? 'active' : ''}`;
    rulesBtn.title =
      st.rules.length > 0
        ? `Active rules: ${st.rules.map((r) => r.label).join(', ')} (click to open)`
        : 'Create .eddy/rules.md for persistent project AI rules';
    rulesBtn.innerHTML = `<span>${
      !st.rulesEnabled ? 'Rules: Off' : st.rules.length > 0 ? `Rules (${st.rules.length})` : '+ Rules'
    }</span>`;
    rulesBtn.addEventListener('click', () => {
      void this.openOrCreateRules();
    });
    this.contextBarEl.appendChild(rulesBtn);

    const imgBtn = document.createElement('button');
    imgBtn.type = 'button';
    imgBtn.className = 'ai-ctx-chip';
    imgBtn.title = 'Attach image (or paste screenshot with Ctrl+V / drag & drop)';
    imgBtn.innerHTML = '<span>+ Image</span>';
    imgBtn.addEventListener('click', () => this.imageInputEl.click());
    this.contextBarEl.appendChild(imgBtn);

    for (let i = 0; i < st.images.length; i++) {
      const img = st.images[i];
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ai-ctx-chip ai-img-chip active';
      chip.title = `${img.name} (click to remove)`;
      chip.innerHTML = `<img class="ai-img-thumb" src="data:${escapeHtml(img.mimeType)};base64,${img.data}" alt="" /><span>${escapeHtml(img.name)}</span><span>✕</span>`;
      chip.addEventListener('click', () => {
        aiStore.update((prev) => ({
          ...prev,
          images: prev.images.filter((item) => item.id !== img.id),
        }));
      });
      this.contextBarEl.appendChild(chip);
    }

    for (let i = 0; i < st.attachments.length; i++) {
      const att = st.attachments[i];
      const baseName = att.path.split('/').pop() || att.path;
      const label =
        att.kind === 'selection' && att.startLine && att.endLine
          ? `${baseName}:${att.startLine}-${att.endLine}`
          : baseName;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ai-ctx-chip active';
      chip.title = `${att.path} (click to remove)`;
      chip.innerHTML = `<span>${escapeHtml(label)}</span><span>✕</span>`;
      chip.addEventListener('click', () => {
        aiStore.update((prev) => ({
          ...prev,
          attachments: prev.attachments.filter((_, idx) => idx !== i),
        }));
      });
      this.contextBarEl.appendChild(chip);
    }
  }

  private clearStreamingTimer() {
    if (this.streamingRenderTimer !== null) {
      window.clearTimeout(this.streamingRenderTimer);
      this.streamingRenderTimer = null;
    }
  }

  private scheduleStreamingBubbleUpdate(st: AiState) {
    const now = performance.now();
    const elapsed = now - this.lastStreamingRenderAt;
    if (elapsed >= 75) {
      this.lastStreamingRenderAt = now;
      void this.updateStreamingBubble(st);
      return;
    }
    if (this.streamingRenderTimer === null) {
      this.streamingRenderTimer = window.setTimeout(() => {
        this.streamingRenderTimer = null;
        this.lastStreamingRenderAt = performance.now();
        void this.updateStreamingBubble(aiStore.get());
      }, 75 - elapsed);
    }
  }

  private async updateStreamingBubble(st: AiState) {
    const msgId = st.streamingMessageId;
    if (!msgId || !st.activeChat) return;
    const msg = st.activeChat.messages.find((m) => m.id === msgId);
    if (!msg) return;

    const mySeq = this.renderSeq;
    const bubbleBody = this.messagesEl.querySelector<HTMLElement>(
      `[data-msg-id="${CSS.escape(msgId)}"] .ai-msg-body`,
    );
    if (!bubbleBody) {
      return;
    }

    await this.renderAssistantMarkdown(bubbleBody, msg.content, true);
    if (mySeq !== this.renderSeq) return;
    this.scrollToBottomIfPinned();
  }

  private async renderAllMessages(st: AiState) {
    const mySeq = ++this.renderSeq;
    const messages = st.activeChat?.messages || [];

    if (messages.length === 0) {
      this.copyPayloads.clear();
      const scopeHint =
        st.scope === 'global'
          ? 'Editor scope (~/.eddy/chats)'
          : 'Project scope (.eddy/chats)';
      this.messagesEl.innerHTML = `
        <div class="ai-empty">
          <div class="ai-empty-badge">AI</div>
          <div class="ai-empty-title">Eddy AI Chat</div>
          <div class="ai-empty-sub">
            Ask questions about your code, brainstorm architectures, or generate snippets.<br/>
            Press <span class="kbd">Ctrl+L</span> anytime · Saving in <strong>${escapeHtml(scopeHint)}</strong>.
          </div>
          <div class="ai-starter-list">
            <button type="button" class="ai-starter-chip" data-prompt="Explain what this file does and summarize its main responsibilities.">Explain active file</button>
            <button type="button" class="ai-starter-chip" data-prompt="Review this code for potential bugs, edge cases, or performance issues.">Review for bugs</button>
            <button type="button" class="ai-starter-chip" data-prompt="Suggest clean refactoring improvements for this code while keeping behavior identical.">Suggest refactor</button>
          </div>
        </div>
      `;
      return;
    }

    // Ensure markdown module is loaded before rendering assistant messages
    if (messages.some((m) => m.role === 'assistant')) {
      await this.getMdModule();
      if (mySeq !== this.renderSeq) return;
    }

    // Build all elements into an off-DOM fragment and abort immediately if a newer render superseded us
    const fragment = document.createDocumentFragment();
    for (const msg of messages) {
      const el = await this.createMessageElement(msg, st.streaming && msg.id === st.streamingMessageId);
      if (mySeq !== this.renderSeq) return;
      fragment.appendChild(el);
    }

    if (mySeq !== this.renderSeq) return;
    this.messagesEl.replaceChildren(fragment);
    this.scrollToBottomIfPinned();
  }

  private updateThoughtContainers(st: AiState) {
    const messages = st.activeChat?.messages || [];
    for (const msg of messages) {
      if (msg.role !== 'assistant' || !msg.thoughts) continue;
      const hostEl = this.messagesEl.querySelector<HTMLElement>(
        `[data-msg-id="${CSS.escape(msg.id)}"] .ai-thought-host`,
      );
      if (!hostEl) continue;
      const isActivelyThinking = st.streaming && msg.id === st.streamingMessageId && !msg.content;
      const existingDetails = hostEl.querySelector<HTMLDetailsElement>('.ai-thought-card');
      const wasOpen = existingDetails ? existingDetails.open : isActivelyThinking;
      hostEl.innerHTML = this.renderThoughtHtml(msg.thoughts, isActivelyThinking, wasOpen);
    }
    this.scrollToBottomIfPinned();
  }

  private renderThoughtHtml(thoughts: string | undefined, isActivelyThinking: boolean, open = false): string {
    if (!thoughts || !thoughts.trim()) return '';
    const label = isActivelyThinking ? 'Thinking…' : 'Thought process';
    return `
      <details class="ai-thought-card ${isActivelyThinking ? 'thinking' : ''}" ${open ? 'open' : ''}>
        <summary class="ai-thought-head">
          <span class="ai-thought-dot"></span>
          <span>${escapeHtml(label)}</span>
        </summary>
        <div class="ai-thought-body">${escapeHtml(thoughts.trim())}</div>
      </details>
    `;
  }

  private updateToolContainers(st: AiState) {
    const messages = st.activeChat?.messages || [];
    for (const msg of messages) {
      if (msg.role !== 'assistant') continue;
      const hostEl = this.messagesEl.querySelector<HTMLElement>(
        `[data-msg-id="${CSS.escape(msg.id)}"] .ai-tools-host`,
      );
      if (!hostEl) continue;
      hostEl.innerHTML = this.renderToolsHtml(msg.toolCalls || []);
    }
    this.scrollToBottomIfPinned();
  }

  private renderDiffHtml(diff: string): string {
    const lines = diff.split('\n').map((line) => {
      let cls = 'ai-diff-line';
      if (line.startsWith('+') && !line.startsWith('+++')) cls += ' add';
      else if (line.startsWith('-') && !line.startsWith('---')) cls += ' del';
      else if (line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++')) cls += ' hunk';
      return `<div class="${cls}">${escapeHtml(line)}</div>`;
    });
    return `<div class="ai-diff-block">${lines.join('')}</div>`;
  }

  private extractActiveSkills(tools: AiToolCallRecord[]): string[] {
    const found = new Set<string>();
    const skillPathRe = /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md/i;
    for (const t of tools) {
      if (t.filePath) {
        const m = t.filePath.match(skillPathRe);
        if (m?.[1]) found.add(m[1]);
      }
      if (t.title) {
        const m = t.title.match(skillPathRe);
        if (m?.[1]) found.add(m[1]);
      }
      if (t.argsPreview) {
        const m = t.argsPreview.match(skillPathRe);
        if (m?.[1]) found.add(m[1]);
        if (/^(skill|use_skill|invoke_skill)$/i.test(t.name || '')) {
          const nm = t.argsPreview.match(/"?(?:skill|name|skillName)"?\s*[:=]\s*"?([a-zA-Z0-9_.:-]+)"?/i);
          if (nm?.[1]) found.add(nm[1]);
        }
      }
    }
    return Array.from(found);
  }

  private renderToolsHtml(tools: AiToolCallRecord[]): string {
    if (!tools || tools.length === 0) return '';
    const activeSkills = this.extractActiveSkills(tools);
    const skillsBanner = activeSkills.length
      ? `<div class="ai-skills-bar" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px">${activeSkills
          .map(
            (sk) =>
              `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;padding:2px 8px;border-radius:99px;background:rgba(167,139,250,0.14);color:#c4b5fd;border:1px solid rgba(167,139,250,0.35)">⚡ Skill: ${escapeHtml(sk)}</span>`,
          )
          .join('')}</div>`
      : '';
    const cards = tools
      .map((t) => {
        const icon =
          t.kind === 'read' ? '📄' : t.kind === 'edit' ? '✏️' : t.kind === 'execute' ? '⌘' : '🔧';
        const pillLabel =
          t.status === 'pending_approval'
            ? '⏳ Approval'
            : t.status === 'running'
              ? '● Running'
              : t.status === 'completed'
                ? t.undone
                  ? '↩ Undone'
                  : '✓ Done'
                : t.status === 'rejected'
                  ? '⊘ Rejected'
                  : '✕ Failed';

        const shouldOpen = t.status === 'pending_approval' || t.status === 'failed' || Boolean(t.diff);
        const fileBtn =
          t.filePath && t.filePath !== '.' && !t.filePath.endsWith('/')
            ? `<button type="button" class="ai-tool-file-btn" data-tool-open-file="${escapeHtml(t.filePath)}" title="Open ${escapeHtml(t.filePath)}">${escapeHtml(t.filePath.split('/').pop() || t.filePath)}</button>`
            : '';

        const undoBtn =
          t.undoId && !t.undone && t.status === 'completed'
            ? `<button type="button" class="ai-mini-btn" data-undo-id="${escapeHtml(t.undoId)}" title="Revert this file edit">↩ Undo</button>`
            : '';

        const approvalBar =
          t.status === 'pending_approval' && t.approvalId
            ? `<div class="ai-approval-bar">
                ${(
                  t.approvalOptions || [
                    { id: 'allow', label: 'Approve', kind: 'allow' as const },
                    { id: 'reject', label: 'Reject', kind: 'reject' as const },
                  ]
                )
                  .map(
                    (opt) =>
                      `<button type="button" class="ai-approve-btn ${opt.kind}" data-approve-id="${escapeHtml(t.approvalId!)}" data-approve-decision="${opt.kind}" data-approve-option-id="${escapeHtml(opt.id)}">${escapeHtml(opt.label)}</button>`,
                  )
                  .join('')}
              </div>`
            : '';

        const argsSection =
          t.args && Object.keys(t.args).length > 0 && !t.diff
            ? `<pre class="ai-tool-pre">${escapeHtml(JSON.stringify(t.args, null, 2).slice(0, 1400))}</pre>`
            : '';

        const diffSection = t.diff ? this.renderDiffHtml(t.diff) : '';
        const outputSection = t.output
          ? `<pre class="ai-tool-pre">${escapeHtml(t.output.slice(0, 1800))}</pre>`
          : '';
        const errSection = t.error
          ? `<div style="color:var(--danger);font-size:11px">${escapeHtml(t.error)}</div>`
          : '';

        return `
          <details class="ai-tool-card ${t.status}" ${shouldOpen ? 'open' : ''}>
            <summary class="ai-tool-head">
              <span class="ai-tool-head-left">
                <span class="ai-tool-icon">${icon}</span>
                <span class="ai-tool-title" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</span>
                ${fileBtn}
              </span>
              <span class="ai-tool-head-right">
                ${undoBtn}
                <span class="ai-tool-pill ${t.status}">${pillLabel}</span>
              </span>
            </summary>
            <div class="ai-tool-body">
              ${approvalBar}
              ${diffSection}
              ${argsSection}
              ${outputSection}
              ${errSection}
            </div>
          </details>
        `;
      })
      .join('');

    return `${skillsBanner}<div class="ai-tools-list">${cards}</div>`;
  }

  private async createMessageElement(msg: AiChatMessage, isStreaming: boolean): Promise<HTMLElement> {
    const wrap = document.createElement('div');
    wrap.className = `ai-msg ${msg.role}`;
    wrap.dataset.msgId = msg.id;

    const meta = document.createElement('div');
    meta.className = 'ai-msg-meta';
    const modeTag = msg.role === 'assistant' && msg.mode ? ` · ${msg.mode === 'agent' ? 'Agent' : 'Ask'}` : '';
    const roleLabel = msg.role === 'user' ? 'You' : `${msg.modelName || 'Assistant'}${modeTag}`;
    meta.innerHTML = `<span class="ai-msg-role">${escapeHtml(roleLabel)}</span><span>${formatTime(msg.createdAt)}</span>`;
    wrap.appendChild(meta);

    if ((msg.attachments && msg.attachments.length > 0) || (msg.images && msg.images.length > 0)) {
      const attWrap = document.createElement('div');
      attWrap.className = 'ai-msg-attachments';
      for (const att of msg.attachments || []) {
        const name = att.path.split('/').pop() || att.path;
        const label =
          att.kind === 'selection' && att.startLine && att.endLine
            ? `${name}:${att.startLine}-${att.endLine}`
            : name;
        const badge = document.createElement('span');
        badge.className = 'ai-att-badge';
        badge.title = att.path;
        badge.textContent = att.kind === 'selection' ? `✂ ${label}` : `📄 ${label}`;
        attWrap.appendChild(badge);
      }
      for (const img of msg.images || []) {
        const badge = document.createElement('span');
        badge.className = 'ai-att-badge';
        badge.title = `${img.name} (${img.mimeType})`;
        badge.textContent = `🖼 ${img.name}`;
        attWrap.appendChild(badge);
      }
      wrap.appendChild(attWrap);
    }

    if (msg.role === 'assistant') {
      const thoughtHost = document.createElement('div');
      thoughtHost.className = 'ai-thought-host';
      const isActivelyThinking = isStreaming && !msg.content;
      thoughtHost.innerHTML = this.renderThoughtHtml(msg.thoughts, isActivelyThinking, isActivelyThinking);
      wrap.appendChild(thoughtHost);

      const toolsHost = document.createElement('div');
      toolsHost.className = 'ai-tools-host';
      toolsHost.innerHTML = this.renderToolsHtml(msg.toolCalls || []);
      wrap.appendChild(toolsHost);
    }

    const body = document.createElement('div');
    body.className = 'ai-msg-body';

    if (msg.role === 'user') {
      body.textContent = msg.content;
    } else {
      await this.renderAssistantMarkdown(body, msg.content, isStreaming);
    }

    wrap.appendChild(body);
    return wrap;
  }

  private renderComposerFooter(st: AiState) {
    const formatTokens = (n: number) => {
      if (n >= 1_000_000) {
        const m = n / 1_000_000;
        return Number.isInteger(m) || m >= 10 ? `${Math.round(m)}M` : `${m.toFixed(1).replace(/\.0$/, '')}M`;
      }
      if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
      return String(n);
    };

    let usageText = '';
    let highUsage = false;
    if (st.usage && st.usage.usedTokens > 0) {
      const prefix = st.usage.estimated ? '~' : '';
      usageText = st.usage.contextLimit
        ? `${prefix}${formatTokens(st.usage.usedTokens)} / ${formatTokens(st.usage.contextLimit)}`
        : `${prefix}${formatTokens(st.usage.usedTokens)} tok`;
      if (st.usage.contextLimit && st.usage.usedTokens / st.usage.contextLimit >= 0.8) {
        highUsage = true;
      }
    }

    const canCompact = Boolean(st.activeChat && st.activeChat.messages.length > 2 && !st.streaming);
    const pt = getUiLanguage() === 'pt-BR';
    const secretCount = this.chatSecretNames.length;
    const secretLabel = secretCount > 0 ? `${pt ? 'Segredo' : 'Secret'} (${secretCount})` : pt ? 'Segredo' : 'Secret';

    this.composerFooterEl.innerHTML = `
      <div class="ai-footer-left">
        <button type="button" class="ai-footer-btn" id="ai-btn-slash" title="Browse slash commands (/model, /compact, /secret, /new, /rules...)">/ Commands</button>
        <button type="button" class="ai-footer-btn ${this.secretPopoverOpen ? 'active' : ''}" id="ai-btn-secret" title="${pt ? 'Enviar segredo de forma segura para o cofre criptografado (nunca salvo no chat ou enviado ao modelo)' : 'Securely add a secret to the encrypted vault (never saved in chat history or sent to the AI model)'}">${iconSvg('lock', 12)}<span>${escapeHtml(secretLabel)}</span></button>
      </div>
      <div class="ai-footer-right">
        ${usageText ? `<span class="ai-usage-pill" style="${highUsage ? 'color:#f59e0b;border-color:#f59e0b' : ''}" title="Context window usage (tokens)${highUsage ? ' — >80%, consider compacting!' : ''}">${escapeHtml(usageText)}</span>` : ''}
        ${
          canCompact
            ? `<button type="button" class="ai-footer-btn" id="ai-btn-compact" style="${highUsage ? 'border-color:#f59e0b;color:#f59e0b' : ''}" ${st.compacting ? 'disabled' : ''} title="Summarize older messages to free context window">${st.compacting ? 'Compacting…' : highUsage ? 'Compact (!)' : 'Compact'}</button>`
            : ''
        }
      </div>
    `;

    this.composerFooterEl.querySelector('#ai-btn-slash')?.addEventListener('click', () => {
      if (this.slashMenuMode !== 'none') {
        this.closeSlashMenu();
      } else {
        this.closeSecretPopover();
        this.openSlashCommandsMenu('');
        this.focusInput();
      }
    });
    this.composerFooterEl.querySelector('#ai-btn-secret')?.addEventListener('click', () => {
      if (this.secretPopoverOpen) {
        this.closeSecretPopover();
      } else {
        this.closeSlashMenu();
        void this.openSecretPopover();
      }
    });
    this.composerFooterEl.querySelector('#ai-btn-compact')?.addEventListener('click', () => {
      void this.compactCurrentChat();
    });
  }

  private ensureChatSecretsLoaded() {
    if (this.chatSecretsLoaded) return;
    this.chatSecretsLoaded = true;
    void aiClient
      .listChatSecrets()
      .then((names) => {
        this.chatSecretNames = names;
        this.renderComposerFooter(aiStore.get());
      })
      .catch(() => {
        this.chatSecretsLoaded = false;
      });
  }

  private closeSecretPopover() {
    if (!this.secretPopoverOpen && this.secretPopoverEl.classList.contains('hidden')) return;
    this.secretPopoverOpen = false;
    // Always wipe any typed secret from DOM immediately on close
    const valInput = this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-value');
    if (valInput) valInput.value = '';
    this.secretPopoverEl.classList.add('hidden');
    this.secretPopoverEl.innerHTML = '';
    this.renderComposerFooter(aiStore.get());
  }

  private insertSecretReference(name: string) {
    const pt = getUiLanguage() === 'pt-BR';
    const cur = this.textareaEl.value;
    if (!cur.trim()) {
      this.textareaEl.value = pt
        ? `Use o segredo $${name} (disponível como variável de ambiente $${name}; não imprima nem registre seu valor). `
        : `Use the secret $${name} (available as environment variable $${name}; do not print or log its value). `;
    } else {
      const sep = /\s$/.test(cur) ? '' : ' ';
      this.textareaEl.value = `${cur}${sep}$${name}`;
    }
    this.autoGrowTextarea();
    this.focusInput();
  }

  private async openSecretPopover() {
    this.closeSlashMenu();
    this.secretPopoverOpen = true;
    this.renderComposerFooter(aiStore.get());
    this.renderSecretPopover();
    this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-name')?.focus();

    try {
      this.chatSecretNames = await aiClient.listChatSecrets();
      this.chatSecretsLoaded = true;
      if (this.secretPopoverOpen) {
        const draftName = this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-name')?.value || '';
        const draftVal = this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-value')?.value || '';
        this.renderSecretPopover(draftName, draftVal);
        this.renderComposerFooter(aiStore.get());
      }
    } catch {
      // keep popover usable even if initial fetch fails
    }
  }

  private renderSecretPopover(initialName = '', initialValue = '', errorMsg = '') {
    const pt = getUiLanguage() === 'pt-BR';
    this.secretPopoverEl.classList.remove('hidden');

    const savedRows =
      this.chatSecretNames.length === 0
        ? `<div class="ai-secret-empty">${pt ? 'Nenhum segredo salvo ainda.' : 'No saved secrets yet.'}</div>`
        : this.chatSecretNames
            .map(
              (name) => `
              <div class="ai-secret-row" data-secret-name="${escapeHtml(name)}">
                <code class="ai-secret-key">$${escapeHtml(name)}</code>
                <div class="ai-secret-row-actions">
                  <button type="button" class="ai-mini-btn" data-insert-secret="${escapeHtml(name)}" title="${pt ? 'Inserir referência no prompt' : 'Insert reference into prompt'}">${pt ? 'Inserir' : 'Insert'}</button>
                  <button type="button" class="ai-mini-btn danger" data-delete-secret="${escapeHtml(name)}" title="${pt ? 'Remover segredo do cofre' : 'Remove secret from vault'}">✕</button>
                </div>
              </div>`,
            )
            .join('');

    this.secretPopoverEl.innerHTML = `
      <div class="ai-secret-head">
        <span class="ai-secret-title">${iconSvg('shield', 13)} ${pt ? 'Segredo Seguro (AES-256-GCM)' : 'Secure Secret (AES-256-GCM)'}</span>
        <button type="button" class="ai-mini-btn" id="ai-secret-close" title="Close (Esc)">✕</button>
      </div>
      <div class="ai-secret-hint">
        ${
          pt
            ? 'Criptografado em <code>~/.eddy/secrets.json</code>. Nunca é salvo no histórico do chat nem enviado ao modelo — fica disponível apenas como variável de ambiente nos comandos e é mascarado nas saídas.'
            : 'Encrypted in <code>~/.eddy/secrets.json</code>. Never saved in chat history or sent to the AI model — exposed only as an env var to commands and redacted from outputs.'
        }
      </div>
      <div class="ai-secret-form">
        <input type="text" id="ai-secret-name" placeholder="${pt ? 'NOME_DA_VAR (ex: API_TOKEN)' : 'VAR_NAME (e.g. API_TOKEN)'}" autocomplete="off" spellcheck="false" value="${escapeHtml(initialName)}" />
        <input type="password" id="ai-secret-value" placeholder="${pt ? 'Cole o valor do segredo (mascarado)...' : 'Paste secret value (masked)...'}" autocomplete="new-password" />
        ${errorMsg ? `<div class="ai-secret-error">${escapeHtml(errorMsg)}</div>` : ''}
        <div class="ai-secret-actions">
          <button type="button" class="ai-mini-btn" id="ai-secret-save-only">${pt ? 'Só Salvar' : 'Save Only'}</button>
          <button type="button" class="ai-secret-primary-btn" id="ai-secret-save-ref">${iconSvg('lock', 12)} <span>${pt ? 'Salvar e Referenciar' : 'Save & Reference'}</span></button>
        </div>
      </div>
      <div class="ai-secret-list-head">${pt ? 'Segredos salvos (somente nomes)' : 'Saved secrets (names only)'}</div>
      <div class="ai-secret-list">${savedRows}</div>
    `;

    const nameEl = this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-name')!;
    const valueEl = this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-value')!;
    if (initialValue) valueEl.value = initialValue;

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeSecretPopover();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void submitSecret(true);
      }
    };
    nameEl.addEventListener('keydown', handleKey);
    valueEl.addEventListener('keydown', handleKey);
    nameEl.addEventListener('input', () => {
      const pos = nameEl.selectionStart;
      nameEl.value = nameEl.value.toUpperCase().replace(/[\s-]+/g, '_');
      if (pos !== null) nameEl.setSelectionRange(pos, pos);
    });

    const submitSecret = async (insertRef: boolean) => {
      const rawName = nameEl.value.trim();
      const rawVal = valueEl.value;
      if (!rawName) {
        this.renderSecretPopover(rawName, rawVal, pt ? 'Informe o nome da variável.' : 'Enter a variable name.');
        this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-name')?.focus();
        return;
      }
      if (!rawVal.trim()) {
        this.renderSecretPopover(rawName, '', pt ? 'Cole o valor do segredo.' : 'Paste the secret value.');
        this.secretPopoverEl.querySelector<HTMLInputElement>('#ai-secret-value')?.focus();
        return;
      }
      // Wipe DOM input immediately before async call completes
      valueEl.value = '';
      try {
        const res = await aiClient.saveChatSecret(rawName, rawVal);
        this.chatSecretNames = res.secrets;
        this.chatSecretsLoaded = true;
        this.host.notify(
          pt
            ? `Segredo $${res.name} salvo no cofre criptografado.`
            : `Secret $${res.name} saved to encrypted vault.`,
        );
        if (insertRef) {
          this.closeSecretPopover();
          this.insertSecretReference(res.name);
        } else {
          this.renderSecretPopover('', '', '');
          this.renderComposerFooter(aiStore.get());
        }
      } catch (err) {
        this.renderSecretPopover(rawName, '', (err as Error).message);
      }
    };

    this.secretPopoverEl.querySelector('#ai-secret-close')?.addEventListener('click', () => this.closeSecretPopover());
    this.secretPopoverEl.querySelector('#ai-secret-save-only')?.addEventListener('click', () => void submitSecret(false));
    this.secretPopoverEl.querySelector('#ai-secret-save-ref')?.addEventListener('click', () => void submitSecret(true));

    this.secretPopoverEl.querySelectorAll<HTMLButtonElement>('[data-insert-secret]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.insertSecret!;
        this.closeSecretPopover();
        this.insertSecretReference(name);
      });
    });

    this.secretPopoverEl.querySelectorAll<HTMLButtonElement>('[data-delete-secret]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.dataset.deleteSecret!;
        try {
          this.chatSecretNames = await aiClient.deleteChatSecret(name);
          this.host.notify(
            pt ? `Segredo $${name} removido do cofre.` : `Secret $${name} removed from vault.`,
          );
          this.renderSecretPopover(nameEl.value, valueEl.value);
          this.renderComposerFooter(aiStore.get());
        } catch (err) {
          this.host.notify((err as Error).message);
        }
      });
    });
  }

  private rewriteWorkspaceFileLinks(markdown: string): string {
    const root = aiStore.get().workspaceRoot;
    if (!root) return markdown;
    const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
    const normRootLower = normRoot.toLowerCase();

    return markdown.replace(
      /\]\(file:\/\/\/([^)\s]+)\)/gi,
      (full, rawTarget: string) => {
        try {
          const [rawPath, hash] = rawTarget.split('#');
          const decoded = decodeURIComponent(rawPath).replace(/\\/g, '/');
          if (decoded.toLowerCase().startsWith(normRootLower + '/')) {
            const rel = decoded.slice(normRoot.length + 1);
            return `](${rel}${hash ? `#${hash}` : ''})`;
          }
        } catch {
          // keep original if malformed URI
        }
        return full;
      },
    );
  }

  private async renderAssistantMarkdown(
    container: HTMLElement,
    markdown: string,
    isStreaming: boolean,
  ) {
    const mod = this.mdModule || (await this.getMdModule());
    const isDark = (this.host.getConfig()?.editor.theme || 'eddy-dark') !== 'eddy-light';

    if (!markdown && isStreaming) {
      container.innerHTML = `<div class="ai-md-content"><span class="ai-streaming-cursor"></span></div>`;
      return;
    }

    const rendered = mod.renderGitHubMarkdown(this.rewriteWorkspaceFileLinks(markdown), {
      filePath: '',
      isDark,
    });

    // Store copy payloads uniquely per message render to avoid collisions across messages
    const prefix = `m-${Math.random().toString(36).slice(2, 7)}-`;
    const temp = document.createElement('div');
    temp.className = 'ai-md-content';
    temp.innerHTML = rendered.html;

    temp.querySelectorAll<HTMLButtonElement>('.md-copy-btn').forEach((copyBtn) => {
      const origId = copyBtn.getAttribute('data-copy-id') || '';
      const rawCode = rendered.copyPayloads.get(origId) || '';
      const uniqueId = `${prefix}${origId}`;
      this.copyPayloads.set(uniqueId, rawCode);
      copyBtn.setAttribute('data-copy-id', uniqueId);

      // Wrap Copy button with an Insert button for 1-click editor insertion
      const actions = document.createElement('span');
      actions.className = 'ai-code-actions';
      const insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'ai-insert-btn';
      insertBtn.setAttribute('data-insert-id', uniqueId);
      insertBtn.title = 'Insert snippet at cursor in active editor';
      insertBtn.textContent = 'Insert';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'ai-insert-btn';
      applyBtn.setAttribute('data-apply-id', uniqueId);
      applyBtn.title = 'Apply snippet to active editor file';
      applyBtn.textContent = 'Apply';

      copyBtn.parentElement?.insertBefore(actions, copyBtn);
      actions.appendChild(applyBtn);
      actions.appendChild(insertBtn);
      actions.appendChild(copyBtn);
    });

    if (isStreaming) {
      const cursor = document.createElement('span');
      cursor.className = 'ai-streaming-cursor';
      temp.appendChild(cursor);
    }

    container.innerHTML = '';
    container.appendChild(temp);

    if (!isStreaming && rendered.mermaidSources.size > 0) {
      void mod.renderMermaidBlocks(temp, rendered.mermaidSources, isDark);
    }
  }

  private scrollToBottomIfPinned() {
    if (this.userScrolledUp) return;
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
}
