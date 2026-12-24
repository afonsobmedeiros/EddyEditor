import type { ReleaseInfo, UpdateCheckResult } from '../../shared/updateTypes.js';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface UpdateUiCallbacks {
  getToken: () => string;
  getLanguage: () => 'en' | 'pt-BR';
  onNotify: (msg: string) => void;
}

export class UpdateUiController {
  private toastEl: HTMLElement | null = null;
  private modalBackdrop: HTMLElement | null = null;
  private cb: UpdateUiCallbacks;
  private pollTimer: number | null = null;

  constructor(cb: UpdateUiCallbacks) {
    this.cb = cb;
  }

  private async api<T>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'X-Eddy-Token': this.cb.getToken() };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  public start(): void {
    void this.checkReleaseNotes();
    void this.checkStatus();
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    // Re-check status every 2 hours on the client side as well
    this.pollTimer = window.setInterval(() => {
      void this.checkStatus();
    }, 120 * 60 * 1000);
  }

  public async checkStatus(): Promise<void> {
    try {
      const status = await this.api<UpdateCheckResult>('/api/updates/status');
      if (status.updateAvailable && !status.snoozed && status.latestRelease) {
        this.showUpdateToast(status);
      }
    } catch {
      // silent when offline or unavailable
    }
  }

  public async checkReleaseNotes(): Promise<void> {
    try {
      const data = await this.api<{
        hasPending: boolean;
        fromVersion: string | null;
        toVersion: string | null;
        releases: ReleaseInfo[];
      }>('/api/updates/release-notes');
      if (data.hasPending && data.releases.length > 0) {
        this.showReleaseNotesModal(data.fromVersion, data.toVersion, data.releases);
      }
    } catch {
      // ignore
    }
  }

  public showUpdateToast(status: UpdateCheckResult): void {
    this.dismissToast();
    const isPt = this.cb.getLanguage() === 'pt-BR';
    const latest = status.latestRelease;
    if (!latest) return;

    const el = document.createElement('div');
    el.className = 'eddy-update-toast';
    el.style.cssText =
      'position:fixed;right:18px;bottom:34px;z-index:9500;max-width:360px;background:var(--bg-elevated,#1e222a);color:var(--fg,#e6edf3);border:1px solid var(--border,#30363d);border-radius:8px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,0.45);font-size:12.5px;';

    const title = isPt ? 'Há uma atualização pendente' : 'An update is available';
    const subtitle = isPt
      ? `Versão ${escapeHtml(latest.tagName)} disponível (atual: ${escapeHtml(status.currentVersion)}).`
      : `Version ${escapeHtml(latest.tagName)} is available (current: ${escapeHtml(status.currentVersion)}).`;
    const btnUpdateLabel = isPt ? 'Atualizar' : 'Update';
    const btnIgnoreLabel = isPt ? 'Ignorar (24h)' : 'Ignore (24h)';

    el.innerHTML = `
      <div style="font-weight:600;margin-bottom:4px">${title}</div>
      <div style="color:var(--fg-dim,#9aa4b2);margin-bottom:10px">${subtitle}</div>
      ${
        latest.hasImportantChanges
          ? `<div style="margin-bottom:10px;padding:6px 8px;border-radius:5px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);color:#fbbf24;font-size:11.5px">
              <strong>${isPt ? 'Importante:' : 'Important:'}</strong> ${escapeHtml(latest.importantHighlights[0] || '')}
            </div>`
          : ''
      }
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button type="button" class="btn" data-upd-ignore style="height:26px;font-size:11.5px;padding:0 10px">${btnIgnoreLabel}</button>
        <button type="button" class="btn btn-primary" data-upd-apply style="height:26px;font-size:11.5px;padding:0 12px">${btnUpdateLabel}</button>
      </div>
    `;

    el.querySelector('[data-upd-ignore]')?.addEventListener('click', async () => {
      try {
        await this.api('/api/updates/snooze', 'POST', { version: latest.version });
        this.cb.onNotify(isPt ? 'Atualização silenciada por 24 horas.' : 'Update notification snoozed for 24 hours.');
      } finally {
        this.dismissToast();
      }
    });

    el.querySelector('[data-upd-apply]')?.addEventListener('click', () => {
      if (latest.htmlUrl) {
        window.open(latest.htmlUrl, '_blank', 'noopener');
      }
      this.cb.onNotify(
        isPt
          ? `Feche o editor para concluir a atualização para ${latest.tagName}.`
          : `Close the editor to complete the update to ${latest.tagName}.`,
      );
      this.dismissToast();
    });

    document.body.appendChild(el);
    this.toastEl = el;
  }

  public dismissToast(): void {
    this.toastEl?.remove();
    this.toastEl = null;
  }

  public showReleaseNotesModal(
    fromVersion: string | null,
    toVersion: string | null,
    releases: ReleaseInfo[],
  ): void {
    this.modalBackdrop?.remove();
    const isPt = this.cb.getLanguage() === 'pt-BR';

    const backdrop = document.createElement('div');
    backdrop.style.cssText =
      'position:fixed;inset:0;z-index:9600;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:24px;';

    const sectionsHtml = releases
      .map((rel) => {
        const importantHtml =
          rel.hasImportantChanges && rel.importantHighlights.length > 0
            ? `<div style="margin:8px 0;padding:8px 10px;border-radius:6px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);color:#fbbf24;font-size:12px">
                <div style="font-weight:700;margin-bottom:4px">⚠ ${isPt ? 'IMPORTANTE — Mudanças de comportamento / configuração' : 'IMPORTANT — Behavior / configuration changes'}</div>
                <ul style="margin:0;padding-left:18px">${rel.importantHighlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>
              </div>`
            : '';
        return `
          <section style="margin-bottom:18px;padding-bottom:14px;border-bottom:1px solid var(--border,#30363d)">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
              <h3 style="margin:0;font-size:15px">${escapeHtml(rel.name || rel.tagName)}</h3>
              <span style="font-size:11px;color:var(--fg-dim,#9aa4b2)">${escapeHtml((rel.publishedAt || '').slice(0, 10))}</span>
            </div>
            ${importantHtml}
            <pre style="white-space:pre-wrap;font-family:var(--font-sans,sans-serif);font-size:12.5px;line-height:1.55;margin:6px 0 0;color:var(--fg,#e6edf3)">${escapeHtml(rel.body || '')}</pre>
          </section>
        `;
      })
      .join('');

    const title = isPt
      ? `Novidades da Atualização (${fromVersion || '?'} → ${toVersion || '?'})`
      : `What's New (${fromVersion || '?'} → ${toVersion || '?'})`;

    backdrop.innerHTML = `
      <div style="width:min(720px,95vw);max-height:82vh;display:flex;flex-direction:column;background:var(--bg-elevated,#1e222a);color:var(--fg,#e6edf3);border:1px solid var(--border,#30363d);border-radius:10px;overflow:hidden;box-shadow:0 16px 40px rgba(0,0,0,0.55)">
        <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--border,#30363d)">
          <strong style="font-size:15px">${escapeHtml(title)}</strong>
          <button type="button" class="btn" data-rn-close style="height:26px;padding:0 10px">${isPt ? 'Fechar' : 'Close'}</button>
        </div>
        <div style="padding:16px 18px;overflow:auto;flex:1">${sectionsHtml}</div>
      </div>
    `;

    const close = () => {
      void this.api('/api/updates/release-notes/ack', 'POST').catch(() => {});
      backdrop.remove();
      this.modalBackdrop = null;
    };

    backdrop.querySelector('[data-rn-close]')?.addEventListener('click', close);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });

    document.body.appendChild(backdrop);
    this.modalBackdrop = backdrop;
  }
}
