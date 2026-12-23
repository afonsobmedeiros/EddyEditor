import type { AiToolCallRecord } from '../../shared/types.js';
import { api } from '../api.js';
import { getUiLanguage } from '../i18n.js';

type BadgeKind = 'approval' | 'done' | 'error';

const TITLE_PREFIXES: Record<BadgeKind, string> = {
  approval: '(!) ',
  done: '(✓) ',
  error: '(✕) ',
};

const ALL_PREFIXES = Object.values(TITLE_PREFIXES);

function stripTitlePrefix(title: string): string {
  for (const p of ALL_PREFIXES) {
    if (title.startsWith(p)) return title.slice(p.length);
  }
  return title;
}

function truncateText(raw: string, maxLen: number): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, Math.max(0, maxLen - 1)) + '…';
}

function rememberBounded(set: Set<string>, key: string, max = 200): boolean {
  if (!key) return true;
  if (set.has(key)) return false;
  if (set.size >= max) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(key);
  return true;
}

export function isEddyWindowFocused(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.hidden) return false;
  return typeof document.hasFocus === 'function' ? document.hasFocus() : true;
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

class AiNotificationManager {
  private isEnabledFn: () => boolean = () => true;
  private onOpenPanelFn: () => void = () => {};
  private listenersBound = false;
  private permissionAsked = false;

  private activeBadge: BadgeKind | null = null;
  private baseTitle: string | null = null;
  private activeNotifications = new Set<Notification>();
  private notifiedApprovalKeys = new Set<string>();
  private notifiedDoneKeys = new Set<string>();

  public bind(opts: { isEnabled: () => boolean; onOpenPanel: () => void }) {
    this.isEnabledFn = opts.isEnabled;
    this.onOpenPanelFn = opts.onOpenPanel;

    if (!this.listenersBound && typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.listenersBound = true;
      const onRegainFocus = () => {
        if (isEddyWindowFocused()) {
          this.clearAttentionState();
        }
      };
      window.addEventListener('focus', onRegainFocus);
      document.addEventListener('visibilitychange', onRegainFocus);
    }
  }

  public ensurePermissionOnGesture(): void {
    if (!this.isEnabledFn()) return;
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission === 'default' && !this.permissionAsked) {
      this.permissionAsked = true;
      try {
        void Notification.requestPermission().catch(() => {});
      } catch {
        // ignore older browsers rejecting non-promise signature
      }
    }
  }

  public async requestPermissionNow(): Promise<NotificationPermission | 'unsupported'> {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    this.permissionAsked = true;
    try {
      return await Notification.requestPermission();
    } catch {
      return Notification.permission;
    }
  }

  public notifyApprovalNeeded(tool: AiToolCallRecord): void {
    const dedupeKey = tool.approvalId || tool.id;
    if (!rememberBounded(this.notifiedApprovalKeys, dedupeKey)) return;
    if (!this.isEnabledFn() || isEddyWindowFocused()) return;

    const pt = getUiLanguage() === 'pt-BR';
    const title = pt ? 'Eddy AI — Autorização necessária' : 'Eddy AI — Approval Needed';
    const detail = tool.title || tool.name || (pt ? 'A IA aguarda sua decisão.' : 'AI is waiting for your decision.');
    const withFile =
      tool.filePath && !detail.includes(tool.filePath) ? `${detail} (${tool.filePath})` : detail;
    const body = truncateText(withFile, 180);

    this.deliver({
      badge: 'approval',
      title,
      body,
      tag: `eddy-ai-approval-${dedupeKey}`,
      requireInteraction: true,
      kind: 'warning',
      timeoutMs: 10000,
    });
  }

  public notifyCompleted(opts: { requestId?: string; messageId?: string; content?: string }): void {
    const dedupeKey = opts.requestId || opts.messageId || '';
    if (dedupeKey && !rememberBounded(this.notifiedDoneKeys, dedupeKey)) return;
    if (!this.isEnabledFn() || isEddyWindowFocused()) return;

    const pt = getUiLanguage() === 'pt-BR';
    const title = pt ? 'Eddy AI — Processamento concluído' : 'Eddy AI — Processing Finished';
    const preview = opts.content ? truncateText(opts.content, 160) : '';
    const body =
      preview ||
      (pt ? 'A IA terminou de responder sua solicitação.' : 'AI finished processing your request.');

    this.deliver({
      badge: 'done',
      title,
      body,
      tag: dedupeKey ? `eddy-ai-done-${dedupeKey}` : 'eddy-ai-done',
      requireInteraction: false,
      kind: 'info',
      timeoutMs: 6000,
    });
  }

  public notifyError(opts: { requestId?: string; message: string }): void {
    const dedupeKey = opts.requestId ? `err-${opts.requestId}` : '';
    if (dedupeKey && !rememberBounded(this.notifiedDoneKeys, dedupeKey)) return;
    if (!this.isEnabledFn() || isEddyWindowFocused()) return;

    const pt = getUiLanguage() === 'pt-BR';
    const title = pt ? 'Eddy AI — Erro' : 'Eddy AI — Error';
    const body = truncateText(opts.message || (pt ? 'Ocorreu um erro na IA.' : 'An AI error occurred.'), 180);

    this.deliver({
      badge: 'error',
      title,
      body,
      tag: dedupeKey ? `eddy-ai-${dedupeKey}` : 'eddy-ai-error',
      requireInteraction: false,
      kind: 'error',
      timeoutMs: 7000,
    });
  }

  private setTitleBadge(badge: BadgeKind): void {
    if (typeof document === 'undefined') return;
    // Keep higher-priority approval badge visible until user returns
    if (this.activeBadge === 'approval' && badge !== 'approval') return;

    if (this.baseTitle === null) {
      this.baseTitle = stripTitlePrefix(document.title);
    } else {
      const currentClean = stripTitlePrefix(document.title);
      if (currentClean) this.baseTitle = currentClean;
    }

    this.activeBadge = badge;
    document.title = `${TITLE_PREFIXES[badge]}${this.baseTitle}`;
  }

  private clearAttentionState(): void {
    if (typeof document !== 'undefined' && this.activeBadge !== null) {
      const currentClean = stripTitlePrefix(document.title);
      document.title = currentClean || this.baseTitle || 'Eddy — Code Editor';
      this.activeBadge = null;
      this.baseTitle = null;
    }

    for (const n of this.activeNotifications) {
      try {
        n.close();
      } catch {
        // ignore
      }
    }
    this.activeNotifications.clear();
  }

  private deliver(opts: {
    badge: BadgeKind;
    title: string;
    body: string;
    tag: string;
    requireInteraction: boolean;
    kind: 'info' | 'warning' | 'error';
    timeoutMs: number;
  }): void {
    this.setTitleBadge(opts.badge);

    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification(opts.title, {
          body: opts.body,
          icon: '/eddy-192.png',
          tag: opts.tag,
          requireInteraction: opts.requireInteraction,
        });
        this.activeNotifications.add(n);
        n.onclose = () => {
          this.activeNotifications.delete(n);
        };
        n.onclick = () => {
          try {
            window.focus();
          } catch {
            // ignore
          }
          this.onOpenPanelFn();
          n.close();
        };
        return;
      } catch {
        // fall through to OS tray fallback
      }
    }

    // Fallback: ask local server to show a Windows System Tray balloon if available
    const token = api.getToken();
    if (!token) return;
    void fetch('/api/system/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Eddy-Token': token,
      },
      body: JSON.stringify({
        title: opts.title,
        body: opts.body,
        kind: opts.kind,
        timeoutMs: opts.timeoutMs,
      }),
    }).catch(() => {
      // silent fallback failure
    });
  }
}

export const aiNotifier = new AiNotificationManager();
