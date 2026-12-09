import { debugClient } from './debugClient.js';
import { debugStore } from './debugStore.js';

const SKIP_PROMPT_KEY = 'eddy_skip_netcoredbg_prompt';
const DOTNET_FILE_RE = /\.(?:cs|csproj|sln|slnx|razor|cshtml)$/i;

export function isDotnetFilePath(filePath?: string): boolean {
  return Boolean(filePath && DOTNET_FILE_RE.test(filePath));
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class NetcoredbgPromptController {
  private el: HTMLElement | null = null;
  private dismissedThisSession = false;
  private installing = false;
  private onNotify: (msg: string) => void;

  constructor(onNotify: (msg: string) => void) {
    this.onNotify = onNotify;
    debugStore.subscribe((st) => {
      if (!st.enabled || this.isNetcoredbgInstalled()) {
        this.hide();
      }
    });
  }

  public isNetcoredbgInstalled(): boolean {
    const adapters = debugStore.get().adapters;
    const adapter = adapters.find((a) => a.id === 'netcoredbg' || a.languageId === 'csharp');
    return Boolean(adapter?.detected);
  }

  private isSkippedForever(): boolean {
    try {
      return window.localStorage.getItem(SKIP_PROMPT_KEY) === '1';
    } catch {
      return false;
    }
  }

  private setSkippedForever(skip: boolean) {
    try {
      if (skip) window.localStorage.setItem(SKIP_PROMPT_KEY, '1');
      else window.localStorage.removeItem(SKIP_PROMPT_KEY);
    } catch {
      // ignore storage failure
    }
  }

  public maybePrompt(reason: 'project' | 'file', detail?: string, isModernDotnet = true) {
    const st = debugStore.get();
    if (!st.enabled) return;
    if (this.isNetcoredbgInstalled()) return;
    if (this.dismissedThisSession || this.isSkippedForever()) return;
    if (this.el && !this.el.classList.contains('hidden')) return;

    this.show(reason, detail, isModernDotnet);
  }

  public promptOnMissingAdapter(detail?: string) {
    const st = debugStore.get();
    if (!st.enabled || this.isNetcoredbgInstalled()) return;
    this.show('file', detail, true);
  }

  public async installNow(): Promise<boolean> {
    if (this.installing) return false;
    this.setSkippedForever(false);
    this.dismissedThisSession = false;

    if (!this.el || this.el.classList.contains('hidden')) {
      this.show('project');
    }
    return this.runInstall();
  }

  private show(reason: 'project' | 'file', detail?: string, isModernDotnet = true) {
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.id = 'dbg-netcoredbg-prompt';
      this.el.className = 'dbg-install-prompt';
      this.el.setAttribute('role', 'dialog');
      this.el.setAttribute('aria-label', 'Install .NET Debugger (netcoredbg)');
      document.body.appendChild(this.el);
    }

    const contextLine =
      reason === 'file' && detail
        ? `Detected .NET file <code>${escapeHtml(detail.split('/').pop() || detail)}</code>.`
        : detail
          ? `Detected .NET project <code>${escapeHtml(detail)}</code>.`
          : 'Detected a .NET project in this workspace.';

    const legacyNote = isModernDotnet
      ? ''
      : '<div class="dbg-install-note">Note: <code>netcoredbg</code> supports .NET Core / .NET 5+ projects (not legacy .NET Framework 4.x).</div>';

    this.el.innerHTML = `
      <div class="dbg-install-header">
        <span class="dbg-install-badge">C# / .NET</span>
        <strong class="dbg-install-title">Install .NET Debugger (netcoredbg)?</strong>
        <button type="button" class="dbg-install-close" data-action="later" title="Dismiss">✕</button>
      </div>
      <div class="dbg-install-body">
        <p>${contextLine} <strong>netcoredbg</strong> is not installed yet.</p>
        <p class="dbg-install-sub">
          Eddy can download Samsung's official <code>netcoredbg</code> (MIT) and configure it automatically in
          <code>~/.eddy/tools/netcoredbg/</code> for F5 breakpoints and variable inspection.
        </p>
        ${legacyNote}
        <div class="dbg-install-status hidden" id="dbg-install-status"></div>
      </div>
      <div class="dbg-install-actions">
        <button type="button" class="btn-primary dbg-install-btn-primary" data-action="install">Install netcoredbg</button>
        <button type="button" class="btn-secondary" data-action="later">Later</button>
        <button type="button" class="dbg-install-link" data-action="never">Don't ask again</button>
      </div>
    `;

    this.el.classList.remove('hidden');

    this.el.querySelector('[data-action="install"]')?.addEventListener('click', () => {
      void this.runInstall();
    });
    this.el.querySelectorAll('[data-action="later"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.installing) return;
        this.dismissedThisSession = true;
        this.hide();
      });
    });
    this.el.querySelector('[data-action="never"]')?.addEventListener('click', () => {
      if (this.installing) return;
      this.setSkippedForever(true);
      this.dismissedThisSession = true;
      this.hide();
      this.onNotify('You can install netcoredbg anytime from Settings → Debug or Command Palette.');
    });
  }

  private async runInstall(): Promise<boolean> {
    if (this.installing) return false;
    this.installing = true;

    const statusEl = this.el?.querySelector<HTMLElement>('#dbg-install-status');
    const installBtn = this.el?.querySelector<HTMLButtonElement>('[data-action="install"]');
    const allBtns = this.el ? Array.from(this.el.querySelectorAll<HTMLButtonElement>('button')) : [];

    for (const b of allBtns) b.disabled = true;
    if (installBtn) installBtn.textContent = 'Installing...';
    if (statusEl) {
      statusEl.className = 'dbg-install-status';
      statusEl.textContent = 'Downloading official netcoredbg release and configuring ~/.eddy/tools/netcoredbg/...';
    }

    try {
      const res = await debugClient.installNetcoredbg();
      this.onNotify(`netcoredbg (${res.version}) installed at ${res.installedPath} — C# F5 debugging ready!`);
      this.hide();
      return true;
    } catch (err) {
      const msg = (err as Error).message || 'Installation failed';
      if (statusEl) {
        statusEl.className = 'dbg-install-status error';
        statusEl.textContent = `Install failed: ${msg}`;
      }
      if (installBtn) installBtn.textContent = 'Retry Install';
      for (const b of allBtns) b.disabled = false;
      this.onNotify(`Failed to install netcoredbg: ${msg}`);
      return false;
    } finally {
      this.installing = false;
    }
  }

  public hide() {
    if (this.el) {
      this.el.classList.add('hidden');
    }
  }
}
