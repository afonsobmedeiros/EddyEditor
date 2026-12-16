import { debugClient } from './debugClient.js';
import { debugStore, type DebugConsoleEntry, type DebugState } from './debugStore.js';

type CategoryFilter = 'all' | 'errors' | 'app' | 'console';

interface ConsoleFilterPrefs {
  category: CategoryFilter;
  hideSql: boolean;
  hideHttp: boolean;
}

const FILTER_PREFS_KEY = 'eddy.debug.consoleFilters';

function loadFilterPrefs(): ConsoleFilterPrefs {
  try {
    const raw = window.localStorage.getItem(FILTER_PREFS_KEY);
    if (!raw) return { category: 'all', hideSql: false, hideHttp: false };
    const parsed = JSON.parse(raw) as Partial<ConsoleFilterPrefs>;
    const cat = parsed.category;
    return {
      category: cat === 'errors' || cat === 'app' || cat === 'console' ? cat : 'all',
      hideSql: Boolean(parsed.hideSql),
      hideHttp: Boolean(parsed.hideHttp),
    };
  } catch {
    return { category: 'all', hideSql: false, hideHttp: false };
  }
}

function saveFilterPrefs(prefs: ConsoleFilterPrefs) {
  try {
    window.localStorage.setItem(FILTER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

const SQL_START_RE =
  /^\s*(?:SELECT(?:\s+TOP|\s+DISTINCT|\s*$|\s+\[|\s+[\w*])|INSERT\s+INTO\b|UPDATE\s+\[?[\w.]|DELETE\s+FROM\b|MERGE\s+INTO\b|EXEC(?:UTE)?\s+\[?[\w.@]|DECLARE\s+@|SET\s+(?:NOCOUNT|TRANSACTION|ARITHABORT)|WITH\s+\[?\w+\]?\s+AS\s*\()/i;
const EF_META_LINE_RE =
  /^\s*--\s*(?:p__linq__|@\w+\s*:|Executing(?:\s+asynchronously)?\s+at\b|Completed in \d+\s*ms|Failed in \d+\s*ms|Opened connection|Closed connection|Started transaction|Committed transaction|Disposed transaction)/i;
const EF_END_LINE_RE =
  /^\s*--\s*(?:Completed in \d+\s*ms|Failed in \d+\s*ms|Closed connection|Committed transaction|Disposed transaction)/i;
const EF_CORE_SQL_RE = /Microsoft\.EntityFrameworkCore\.Database\.Command|Executed DbCommand/i;
const SQL_CONTINUATION_RE =
  /^\s*(?:FROM\b|WHERE\b|INNER\s+JOIN\b|LEFT\s+(?:OUTER\s+)?JOIN\b|RIGHT\s+(?:OUTER\s+)?JOIN\b|CROSS\s+JOIN\b|GROUP\s+BY\b|ORDER\s+BY\b|HAVING\b|UNION\b|VALUES\b|SET\b|AND\b|OR\b|CASE\b|WHEN\b|END\b|\)\s+AS\b|\[(?:Extent\d+|GroupBy\d+|Project\d+|Filter\d+|Limit\d+|UnionAll\d+|dbo)\]|--)/i;
const HTTP_NOISE_RE =
  /^\s*(?:Response sent:|Request started:|Request starting\b|Request finished\b|Executed endpoint\b|Executing endpoint\b|Route matched\b)/i;

interface ClassifiedEntry {
  entry: DebugConsoleEntry;
  isSql: boolean;
  isHttp: boolean;
}

/**
 * Classifies console entries into SQL (EF6 / EF Core / raw SQL blocks) and verbose HTTP/IIS lines
 * without discarding anything from the store, so users can toggle filters on/off at any time.
 */
export function classifyDebugConsoleEntries(entries: DebugConsoleEntry[]): ClassifiedEntry[] {
  const result: ClassifiedEntry[] = [];
  let inSqlBlock = false;
  let blankStreakInSql = 0;

  for (const entry of entries) {
    if (entry.category === 'input' || entry.category === 'result' || entry.category === 'important') {
      inSqlBlock = false;
      blankStreakInSql = 0;
      result.push({ entry, isSql: false, isHttp: false });
      continue;
    }

    const text = entry.text || '';
    const trimmed = text.trim();

    if (HTTP_NOISE_RE.test(trimmed)) {
      inSqlBlock = false;
      blankStreakInSql = 0;
      result.push({ entry, isSql: false, isHttp: true });
      continue;
    }

    if (EF_CORE_SQL_RE.test(text) || SQL_START_RE.test(text) || EF_META_LINE_RE.test(text)) {
      inSqlBlock = !EF_END_LINE_RE.test(text);
      blankStreakInSql = 0;
      result.push({ entry, isSql: true, isHttp: false });
      continue;
    }

    if (inSqlBlock) {
      if (!trimmed) {
        blankStreakInSql++;
        if (blankStreakInSql <= 3) {
          result.push({ entry, isSql: true, isHttp: false });
          continue;
        }
        inSqlBlock = false;
        blankStreakInSql = 0;
      } else if (SQL_CONTINUATION_RE.test(text) || /^\s{2,}/.test(text)) {
        blankStreakInSql = 0;
        if (EF_END_LINE_RE.test(text)) {
          inSqlBlock = false;
        }
        result.push({ entry, isSql: true, isHttp: false });
        continue;
      } else {
        inSqlBlock = false;
        blankStreakInSql = 0;
      }
    }

    result.push({ entry, isSql: false, isHttp: false });
  }

  return result;
}

export class DebugConsole {
  private panelEl: HTMLElement;
  private resizerEl: HTMLElement;
  private logEl: HTMLElement;
  private inputEl: HTMLInputElement;
  private searchInputEl: HTMLInputElement;
  private filterCountEl: HTMLElement;
  private hideSqlBtn: HTMLButtonElement;
  private hideHttpBtn: HTMLButtonElement;
  private history: string[] = [];
  private historyIdx = -1;
  private lastRenderSig = '';
  private lastLogsRef: DebugConsoleEntry[] | null = null;
  private prefs: ConsoleFilterPrefs = loadFilterPrefs();
  private searchQuery = '';

  constructor(hostColumn: HTMLElement) {
    this.resizerEl = document.createElement('div');
    this.resizerEl.className = 'dbg-console-resizer hidden';

    this.panelEl = document.createElement('section');
    this.panelEl.className = 'dbg-console-panel hidden';
    this.panelEl.id = 'dbg-console-panel';
    this.panelEl.innerHTML = `
      <div class="dbg-console-header">
        <div class="dbg-console-left">
          <span class="dbg-console-title">Debug Console</span>
          <span class="dbg-console-filtered-badge hidden" id="dbg-console-filtered-badge"></span>
        </div>
        <div class="dbg-console-filters">
          <div class="dbg-filter-seg" role="group" aria-label="Log category filter">
            <button type="button" class="dbg-filter-chip" data-dbg-cat="all" title="Show all console output">All</button>
            <button type="button" class="dbg-filter-chip" data-dbg-cat="errors" title="Show only stderr / errors">Errors</button>
            <button type="button" class="dbg-filter-chip" data-dbg-cat="app" title="Show only application stdout/stderr">App</button>
            <button type="button" class="dbg-filter-chip" data-dbg-cat="console" title="Show only debugger & Debug.WriteLine console">Console</button>
          </div>
          <button type="button" class="dbg-toggle-chip" id="dbg-toggle-hide-sql" title="Hide Entity Framework / SQL query blocks (non-destructive — toggle off anytime to see all queries)">Hide SQL</button>
          <button type="button" class="dbg-toggle-chip" id="dbg-toggle-hide-http" title="Hide repetitive IIS Express / ASP.NET HTTP request-response lines">Hide HTTP</button>
          <input type="text" class="dbg-console-search" id="dbg-console-search" placeholder="Filter output..." autocomplete="off" spellcheck="false" />
        </div>
        <div class="dbg-console-actions">
          <button type="button" class="dbg-link-btn" id="dbg-console-clear">Clear</button>
          <button type="button" class="dbg-mini-btn" id="dbg-console-close" title="Close Debug Console">✕</button>
        </div>
      </div>
      <div class="dbg-console-logs" id="dbg-console-logs"></div>
      <div class="dbg-console-repl">
        <span class="dbg-repl-prompt">&gt;</span>
        <input type="text" id="dbg-repl-input" placeholder="Evaluate expression in active stack frame (REPL)..." autocomplete="off" />
      </div>
    `;

    hostColumn.append(this.resizerEl, this.panelEl);
    this.logEl = this.panelEl.querySelector('#dbg-console-logs')!;
    this.inputEl = this.panelEl.querySelector<HTMLInputElement>('#dbg-repl-input')!;
    this.searchInputEl = this.panelEl.querySelector<HTMLInputElement>('#dbg-console-search')!;
    this.filterCountEl = this.panelEl.querySelector<HTMLElement>('#dbg-console-filtered-badge')!;
    this.hideSqlBtn = this.panelEl.querySelector<HTMLButtonElement>('#dbg-toggle-hide-sql')!;
    this.hideHttpBtn = this.panelEl.querySelector<HTMLButtonElement>('#dbg-toggle-hide-http')!;

    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-dbg-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.dataset.dbgCat as CategoryFilter | undefined;
        if (!cat) return;
        this.prefs.category = cat;
        saveFilterPrefs(this.prefs);
        this.syncFilterButtons();
        this.render(debugStore.get(), true);
      });
    });

    this.hideSqlBtn.addEventListener('click', () => {
      this.prefs.hideSql = !this.prefs.hideSql;
      saveFilterPrefs(this.prefs);
      this.syncFilterButtons();
      this.render(debugStore.get(), true);
    });

    this.hideHttpBtn.addEventListener('click', () => {
      this.prefs.hideHttp = !this.prefs.hideHttp;
      saveFilterPrefs(this.prefs);
      this.syncFilterButtons();
      this.render(debugStore.get(), true);
    });

    this.searchInputEl.addEventListener('input', () => {
      this.searchQuery = this.searchInputEl.value.trim().toLowerCase();
      this.render(debugStore.get(), true);
    });

    this.panelEl.querySelector('#dbg-console-clear')!.addEventListener('click', () => {
      debugStore.set({ consoleLogs: [] });
    });
    this.panelEl.querySelector('#dbg-console-close')!.addEventListener('click', () => {
      debugStore.set({ consoleOpen: false });
    });

    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const expr = this.inputEl.value.trim();
        if (!expr) return;
        this.history.unshift(expr);
        if (this.history.length > 50) this.history.pop();
        this.historyIdx = -1;
        this.inputEl.value = '';
        void this.evalRepl(expr);
      } else if (e.key === 'ArrowUp') {
        if (this.history.length > 0) {
          e.preventDefault();
          this.historyIdx = Math.min(this.history.length - 1, this.historyIdx + 1);
          this.inputEl.value = this.history[this.historyIdx];
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.historyIdx <= 0) {
          this.historyIdx = -1;
          this.inputEl.value = '';
        } else {
          this.historyIdx--;
          this.inputEl.value = this.history[this.historyIdx];
        }
      }
    });

    // Vertical drag resize
    let dragging = false;
    this.resizerEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      this.resizerEl.classList.add('dragging');
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const height = Math.max(120, Math.min(window.innerHeight * 0.65, window.innerHeight - e.clientY - 24));
      this.panelEl.style.height = `${Math.round(height)}px`;
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      this.resizerEl.classList.remove('dragging');
    });

    this.syncFilterButtons();
    debugStore.subscribe((st) => this.render(st));
    this.render(debugStore.get());
  }

  private syncFilterButtons() {
    this.panelEl.querySelectorAll<HTMLButtonElement>('[data-dbg-cat]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dbgCat === this.prefs.category);
    });
    this.hideSqlBtn.classList.toggle('active', this.prefs.hideSql);
    this.hideHttpBtn.classList.toggle('active', this.prefs.hideHttp);
  }

  private matchesFilters(item: ClassifiedEntry): boolean {
    const cat = item.entry.category;
    if (cat === 'input' || cat === 'result' || cat === 'important') {
      if (this.searchQuery && !item.entry.text.toLowerCase().includes(this.searchQuery)) {
        return false;
      }
      return true;
    }

    if (this.prefs.category === 'errors' && cat !== 'stderr') return false;
    if (this.prefs.category === 'app' && cat !== 'stdout' && cat !== 'stderr') return false;
    if (this.prefs.category === 'console' && cat !== 'console') return false;

    if (this.prefs.hideSql && item.isSql) return false;
    if (this.prefs.hideHttp && item.isHttp) return false;
    if (this.searchQuery && !item.entry.text.toLowerCase().includes(this.searchQuery)) return false;

    return true;
  }

  private async evalRepl(expr: string) {
    debugStore.appendConsole('input', `> ${expr}\n`);
    const res = await debugClient.evaluate(expr, 'repl');
    if (res.error) {
      debugStore.appendConsole('stderr', `${res.error}\n`);
    } else {
      const suffix = res.typeName ? ` (${res.typeName})` : '';
      debugStore.appendConsole('result', `${res.result ?? ''}${suffix}\n`);
    }
  }

  public render(state: DebugState, force = false) {
    const visible = state.enabled && state.consoleOpen;
    this.panelEl.classList.toggle('hidden', !visible);
    this.resizerEl.classList.toggle('hidden', !visible);
    if (!visible) return;

    const sig = `${state.consoleLogs.length}|${this.prefs.category}|${this.prefs.hideSql}|${this.prefs.hideHttp}|${this.searchQuery}`;
    if (!force && sig === this.lastRenderSig && state.consoleLogs === this.lastLogsRef) return;
    this.lastRenderSig = sig;
    this.lastLogsRef = state.consoleLogs;

    const classified = classifyDebugConsoleEntries(state.consoleLogs);
    let shown = 0;
    let hiddenCount = 0;

    this.logEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const item of classified) {
      if (!this.matchesFilters(item)) {
        hiddenCount++;
        continue;
      }
      shown++;
      const span = document.createElement('span');
      span.className = `dbg-log-line ${item.entry.category}${item.isSql ? ' is-sql' : ''}`;
      span.textContent = item.entry.text;
      frag.appendChild(span);
    }

    if (shown === 0 && hiddenCount > 0) {
      const emptyNote = document.createElement('div');
      emptyNote.className = 'dbg-console-empty-filtered';
      emptyNote.textContent = `${hiddenCount} log chunk(s) hidden by active filters.`;
      frag.appendChild(emptyNote);
    }

    this.logEl.appendChild(frag);
    this.logEl.scrollTop = this.logEl.scrollHeight;

    if (hiddenCount > 0) {
      this.filterCountEl.textContent = `${hiddenCount} hidden`;
      this.filterCountEl.classList.remove('hidden');
    } else {
      this.filterCountEl.classList.add('hidden');
    }
  }
}
