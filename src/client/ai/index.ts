import type {
  AiChatMode,
  AiContextAttachment,
  AiProfileStatus,
  AiStoragePaths,
  AiWsServerMessage,
  EddyConfig,
} from '../../shared/types.js';
import { api } from '../api.js';
import type { PaletteCommand } from '../components/QuickOpenModal.js';
import { iconSvg } from '../icons.js';
import './ai.css';
import { aiClient } from './aiClient.js';
import { AiPanel, type ActiveFileInfo, type SelectionContextInfo } from './AiPanel.js';
import { renderAiSettingsTab } from './AiSettingsTab.js';
import { aiStore } from './aiStore.js';
import { InlineEditWidget, type InlineEditTarget } from './InlineEditWidget.js';

export interface AiHostBridge {
  getActiveFileInfo: () => ActiveFileInfo | null;
  getSelectionContext: () => SelectionContextInfo | null;
  getInlineEditTarget: () => InlineEditTarget | null;
  applyRangeEdit: (path: string, from: number, to: number, replacement: string) => boolean;
  getConfig: () => EddyConfig | null;
  insertTextAtCursor: (text: string) => boolean;
  openFile: (path: string, line?: number) => void;
  openSettingsTab: (tab: string) => void;
  runInTerminal?: (command: string, title?: string) => void;
  notify: (msg: string) => void;
}

export interface AiWorkflowLaunchOptions {
  title: string;
  prompt: string;
  profileId?: string;
  mode?: AiChatMode;
  attachmentPaths?: string[];
}

export interface AiFeatureHandle {
  onBootstrap: (
    workspaceRoot: string,
    config: EddyConfig,
    profiles: AiProfileStatus[],
    storagePaths?: AiStoragePaths,
  ) => void;
  onConfigChanged: (config: EddyConfig, profiles?: AiProfileStatus[]) => void;
  onActiveFileChanged: () => void;
  handleWsMessage: (msg: AiWsServerMessage) => void;
  getPaletteCommands: () => PaletteCommand[];
  renderSettingsTab: (container: HTMLElement, draft: EddyConfig, onMutate: () => void) => void;
  togglePanel: () => void;
  getProfiles: () => AiProfileStatus[];
  runWorkflowPrompt: (opts: AiWorkflowLaunchOptions) => Promise<boolean>;
}

/**
 * Single isolated frontend entry point for Eddy's AI Chat Plugin.
 * To remove AI from the client completely, delete src/client/ai/ and the 1 mount call in main.ts.
 */
export function mountAiFeature(host: AiHostBridge): AiFeatureHandle {
  const topbarRight = document.querySelector<HTMLElement>('.topbar-right')!;
  const settingsBtn = document.getElementById('btn-settings');
  const workspaceBody = document.querySelector<HTMLElement>('.workspace-body')!;
  const editorHostEl = document.getElementById('editor-host')!;

  // Inject AI button into topbar right (right before Settings)
  const aiTopBtn = document.createElement('button');
  aiTopBtn.className = 'icon-btn';
  aiTopBtn.id = 'btn-ai-chat';
  aiTopBtn.title = 'Toggle AI Chat Panel (Ctrl+L)';
  aiTopBtn.innerHTML = `${iconSvg('sparkles', 14)}<span>AI</span>`;
  if (settingsBtn && settingsBtn.parentElement === topbarRight) {
    topbarRight.insertBefore(aiTopBtn, settingsBtn);
  } else {
    topbarRight.appendChild(aiTopBtn);
  }

  // Inject right-side resizer + dockable AI chat panel into .workspace-body
  const resizerEl = document.createElement('div');
  resizerEl.className = 'ai-resizer hidden';
  resizerEl.id = 'ai-resizer';

  const panelEl = document.createElement('aside');
  panelEl.className = 'ai-panel hidden';
  panelEl.id = 'ai-panel';

  workspaceBody.append(resizerEl, panelEl);

  const openPanel = (attachSelection = false) => {
    if (!aiStore.get().enabled) return;
    aiStore.set({ panelOpen: true });
    if (attachSelection) {
      panel.attachSelectionIfPresent();
    }
    void ensureChatsLoaded();
    panel.refreshContextBar();
    panel.focusInput();
  };

  aiClient.bindCallbacks({
    onNotify: host.notify,
    isUnfocusedNotifyEnabled: () => host.getConfig()?.ai?.notifyWhenUnfocused !== false,
    onOpenPanel: () => openPanel(false),
  });

  const panel = new AiPanel(panelEl, resizerEl, {
    getActiveFileInfo: host.getActiveFileInfo,
    getSelectionContext: host.getSelectionContext,
    getConfig: host.getConfig,
    insertTextAtCursor: host.insertTextAtCursor,
    openFile: host.openFile,
    openAiSettings: () => host.openSettingsTab('ai'),
    notify: host.notify,
  });

  const inlineWidget = new InlineEditWidget(editorHostEl, {
    getInlineEditTarget: host.getInlineEditTarget,
    applyRangeEdit: host.applyRangeEdit,
    notify: host.notify,
  });

  const syncTopButton = () => {
    const st = aiStore.get();
    aiTopBtn.classList.toggle('hidden', !st.enabled);
    aiTopBtn.classList.toggle('active', st.enabled && st.panelOpen);
  };
  aiStore.subscribe(syncTopButton);

  let initialChatsLoaded = false;

  const ensureChatsLoaded = async () => {
    if (initialChatsLoaded) return;
    initialChatsLoaded = true;
    const scope = aiStore.get().scope;
    try {
      void aiClient.fetchRules().catch(() => {});
      const chats = await aiClient.listChats(scope);
      if (chats.length > 0 && !aiStore.get().activeChat) {
        await aiClient.loadChat(scope, chats[0].id);
      }
    } catch {
      initialChatsLoaded = false;
    }
  };

  const togglePanel = (attachSelection = false) => {
    const st = aiStore.get();
    if (!st.enabled) return;
    if (st.panelOpen) {
      // If user pressed Ctrl+L while having a selection in editor, attach it and focus input instead of closing
      if (attachSelection && panel.attachSelectionIfPresent()) {
        panel.focusInput();
        return;
      }
      aiStore.set({ panelOpen: false });
    } else {
      openPanel(attachSelection);
    }
  };

  aiTopBtn.addEventListener('click', () => togglePanel(false));

  // Global shortcuts: Ctrl+L (AI Chat panel) and Ctrl+K (Inline Edit overlay)
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'l') {
      if (!aiStore.get().enabled) return;
      e.preventDefault();
      togglePanel(true);
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      if (!aiStore.get().enabled) return;
      e.preventDefault();
      if (inlineWidget.isOpen()) {
        inlineWidget.close();
      } else {
        inlineWidget.open();
      }
    }
  });

  return {
    onBootstrap: (workspaceRoot, config, profiles, storagePaths) => {
      const enabled = config.ai?.enabled !== false;
      const scope = config.ai?.chatStorageScope === 'global' ? 'global' : 'workspace';
      const mode = config.ai?.defaultMode === 'ask' ? 'ask' : 'agent';
      const activeProfileId =
        config.ai?.activeProfileId || profiles[0]?.id || '';
      aiStore.set({
        enabled,
        mode,
        scope,
        workspaceRoot,
        profiles,
        activeProfileId,
        includeActiveFile: config.ai?.includeActiveFileByDefault !== false,
        rulesEnabled: config.ai?.loadRulesFiles !== false,
        storagePaths: storagePaths || { global: '', workspace: '' },
      });
      syncTopButton();
    },

    onConfigChanged: (config, profiles) => {
      const prevScope = aiStore.get().scope;
      const nextScope = config.ai?.chatStorageScope === 'global' ? 'global' : 'workspace';
      const nextMode = config.ai?.defaultMode === 'ask' ? 'ask' : 'agent';
      const nextProfiles = profiles || aiStore.get().profiles;
      const nextActiveProfileId =
        config.ai?.activeProfileId && nextProfiles.some((p) => p.id === config.ai.activeProfileId)
          ? config.ai.activeProfileId
          : aiStore.get().activeProfileId || nextProfiles[0]?.id || '';

      aiStore.set({
        enabled: config.ai?.enabled !== false,
        mode: nextMode,
        scope: nextScope,
        profiles: nextProfiles,
        activeProfileId: nextActiveProfileId,
        includeActiveFile: config.ai?.includeActiveFileByDefault !== false,
      });

      if (nextScope !== prevScope && aiStore.get().panelOpen) {
        void panel.switchScope(nextScope);
      }
      syncTopButton();
    },

    onActiveFileChanged: () => {
      if (aiStore.get().panelOpen) {
        panel.refreshContextBar();
      }
    },

    handleWsMessage: (msg) => aiClient.handleWsMessage(msg),

    getPaletteCommands: (): PaletteCommand[] => {
      if (!aiStore.get().enabled) return [];
      return [
        {
          id: 'ai-toggle',
          label: 'AI: Toggle AI Chat Panel',
          shortcut: 'Ctrl+L',
          run: () => togglePanel(true),
        },
        {
          id: 'ai-inline-edit',
          label: 'AI: Inline Edit Selection / Cursor',
          shortcut: 'Ctrl+K',
          run: () => inlineWidget.open(),
        },
        {
          id: 'ai-new-chat',
          label: 'AI: Start New Chat',
          run: () => {
            openPanel(false);
            void panel.startNewChat();
          },
        },
        {
          id: 'ai-ask-selection',
          label: 'AI: Ask About Current Selection',
          run: () => openPanel(true),
        },
        {
          id: 'ai-compact-chat',
          label: 'AI: Compact Active Chat History',
          run: () => {
            openPanel(false);
            void panel.compactCurrentChat();
          },
        },
        {
          id: 'ai-settings',
          label: 'AI: Configure Models, Rules & MCP Servers',
          run: () => host.openSettingsTab('ai'),
        },
      ];
    },

    renderSettingsTab: (container, draft, onMutate) =>
      renderAiSettingsTab(container, draft, {
        onDraftMutated: onMutate,
        onNotify: host.notify,
        onOpenFile: (relPath) => host.openFile(relPath),
        onRunInTerminal: host.runInTerminal,
      }),

    togglePanel: () => togglePanel(false),

    getProfiles: () => aiStore.get().profiles,

    runWorkflowPrompt: async (opts) => {
      const st = aiStore.get();
      if (!st.enabled) {
        host.notify('AI Chat is disabled. Enable it in Settings → AI Chat.');
        return false;
      }
      if (st.streaming) {
        host.notify('AI Chat is already running a response. Wait or stop the current run first.');
        aiStore.set({ panelOpen: true });
        return false;
      }

      const targetProfileId =
        opts.profileId && st.profiles.some((p) => p.id === opts.profileId)
          ? opts.profileId
          : st.activeProfileId || st.profiles[0]?.id || '';

      aiStore.set({
        panelOpen: true,
        mode: opts.mode || 'agent',
        ...(targetProfileId ? { activeProfileId: targetProfileId } : {}),
      });
      void ensureChatsLoaded();

      // Load markdown context files as attachments (bounded cleanly to avoid oversized payloads)
      const attachments: AiContextAttachment[] = [];
      let totalChars = 0;
      const MAX_TOTAL_CHARS = 40_000;
      const MAX_FILE_CHARS = 12_000;
      for (const relPath of opts.attachmentPaths || []) {
        if (totalChars >= MAX_TOTAL_CHARS) break;
        try {
          const file = await api.readFile(relPath);
          if (file.isBinary || !file.content.trim()) continue;
          const content =
            file.content.length > MAX_FILE_CHARS
              ? file.content.slice(0, MAX_FILE_CHARS) + '\n... [truncated]'
              : file.content;
          totalChars += content.length;
          attachments.push({
            kind: 'file',
            path: relPath,
            languageId: relPath.toLowerCase().endsWith('.md') ? 'markdown' : 'plaintext',
            content,
          });
        } catch {
          // skip unreadable files
        }
      }

      const chat = await aiClient.createChat(st.scope, targetProfileId);
      if (opts.title) {
        await aiClient.renameChat(st.scope, chat.id, opts.title).catch(() => {});
      }
      await aiClient.sendPrompt(opts.prompt, attachments);
      return true;
    },
  };
}
