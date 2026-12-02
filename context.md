# Eddy — AI-Friendly Project Context

> **Purpose:** Living architectural, API, configuration, and snapshot context for **Eddy** (`eddy`), a lightweight, customizable, reading-focused web code editor launched via `eddy .`. Designed to be immediately actionable for AI agents and human contributors.

---

## 1. Vision & Implemented Capabilities (Phase 1 MVP)

- **CLI Entry (`eddy`):** Global command linked via `npm link` (`bin: { "eddy": "./dist/server/cli.js" }`). Supports `eddy .`, `eddy <dir>`, and `eddy <file>`.
- **Configurable Browser Launch:**
  - `mode: "default"` — opens in the OS default/current browser.
  - `mode: "custom"` — ignores the current browser and launches a configured browser executable or alias (`chrome`, `edge`, `brave`, `firefox`, or full `.exe` path), with optional `--app` dedicated window mode and isolated `--user-data-dir` profile.
  - `mode: "none"` / `--no-open` — prints URL only without opening a browser.
  - Auto-detects installed browsers (`/api/browsers`) for one-click selection in Settings.
- **Reading-First Code Editor (CodeMirror 6):**
  - Pure TypeScript + Vite SPA (zero React/Vue overhead, ~371 kB gzipped total bundle).
  - 4 built-in themes synced across editor chrome, syntax highlighting, and xterm.js: `eddy-dark` (Zed-inspired), `monokai` (Sublime), `vscode-dark` (VS Dark+), `eddy-light`.
  - Code folding, bracket matching, active-line highlight, selection-match highlight, Read-Only toggle, Zen Reading Mode (`Alt+Z`), multi-cursor, undo/redo, live disk reload on external edits.
- **Directory Tree (Explorer):**
  - Lazy-loaded tree respecting `.gitignore` and configurable `excludePatterns` / `showHidden`.
  - Quick filter input, language badges, context menu (New File, New Folder, Rename, Delete, Copy Relative Path), and real-time updates via `chokidar` WebSocket broadcasts.
- **Internal Editor Tabs:**
  - Tabs inside the editor page (not browser tabs), with **Preview Tabs** (italic on single-click, pinned on double-click or edit), dirty indicator dot, drag-to-reorder, middle-click close, and context menu.
- **Syntax Highlighting (12+ Languages):**
  - **C#** (`.cs`, `.csx`), **Python** (`.py`, `.pyw`, `.pyi`), **JavaScript** (`.js`, `.mjs`, `.cjs`, `.jsx`), **TypeScript** (`.ts`, `.mts`, `.cts`, `.tsx`), **Java** (`.java`), **CSS** (`.css`, `.scss`, `.less`), **HTML** (`.html`, `.htm`, `.xhtml`), **XML & derivatives** (`.xml`, `.xaml`, `.axaml`, `.csproj`, `.vbproj`, `.fsproj`, `.props`, `.targets`, `.svg`, `.config`, `.plist`, `.resx`), **Kivy** (`.kv` — custom StreamLanguage parser), **SQL** (`.sql`, `.ddl`, `.dml`), **JSON** (`.json`, `.jsonc`), **PowerShell** (`.ps1`, `.psm1`, `.psd1`), plus Markdown, YAML, Shell, and TOML.
- **Configurable Autocomplete:**
  - Layered provider (`src/client/editor/autocomplete.ts`): custom user snippets (with `${1:placeholder}` syntax) → built-in language snippets → language keywords → words harvested from current buffer and open tabs.
  - Toggleable globally, per language, auto-trigger vs manual (`Ctrl+Space`), min word length, max results, and editable JSON custom snippets in Settings.
  - Schema already reserves `autocomplete.languages.<id>.lsp` for Phase 2 LSP integration.
- **Multi-Instance Integrated Terminal:**
  - Docked resizable bottom panel using `@xterm/xterm` + `FitAddon` + `WebLinksAddon` backed by `@lydell/node-pty` (ConPTY on Windows).
  - Auto-detects installed shells (Windows: PowerShell 7, Windows PowerShell, CMD, Git Bash, WSL, Nushell; Unix: `$SHELL`, Zsh, Bash, Fish, PowerShell, Nushell, sh) + user custom shell profiles.
  - Supports multiple simultaneous terminal instances with tabs, double-click rename, kill, clear, maximize/restore, shell selector dropdown, scrollback replay on browser refresh, and native Ctrl+C/Ctrl+V ergonomics.
- **Quick Navigation:**
  - **Quick Open (`Ctrl+P`):** fuzzy file finder across workspace.
  - **Workspace Search (`Ctrl+Shift+F`):** full-text & regex search jumping directly to `file:line:col`.

---

## 2. Repository Map

```text
C:\Projetos\WebCodeEditor
├── context.md                      # AI-friendly project reference (this file)
├── package.json                    # Scripts, deps, bin: { "eddy": "./dist/server/cli.js" }
├── tsconfig.json                   # Client + shared TS check
├── tsconfig.server.json            # Server + shared TS compilation -> dist/
├── vite.config.ts                  # Client build -> dist/public/
├── index.html                      # SPA entry HTML
└── src/
    ├── shared/
    │   └── types.ts                # Shared config, FS, shell, terminal & WS protocol contracts
    ├── server/
    │   ├── cli.ts                  # `eddy` CLI argument parser, server boot, browser launch
    │   ├── config.ts               # Deep-merge global (~/.eddy/config.json) + workspace (.eddy/config.json)
    │   ├── browser.ts              # Installed browser detector & default/custom/--app launcher
    │   ├── server.ts               # Localhost-only (127.0.0.1) HTTP + authenticated WS server
    │   ├── fsService.ts            # Path-safe FS CRUD, lazy tree, search, .gitignore, chokidar watcher
    │   ├── shells.ts               # Cross-platform installed shell auto-detection + custom profiles
    │   └── terminalManager.ts      # Multi-instance node-pty session manager + 150KB replay ring buffer
    └── client/
        ├── main.ts                 # SPA bootstrap, auth token extraction, shortcuts, component wiring
        ├── api.ts                  # Authenticated fetch wrapper + auto-reconnecting WS client
        ├── state.ts                # Reactive application state store
        ├── styles.css              # Theme variables & layout styling
        ├── editor/
        │   ├── themes.ts           # 4 CodeMirror 6 + xterm.js synchronized themes
        │   ├── languages.ts        # 12+ language descriptors including custom Kivy (.kv) mode
        │   └── autocomplete.ts     # Configurable completion & snippet engine
        └── components/
            ├── FileTree.ts         # Lazy explorer with filter & CRUD context menu
            ├── TabBar.ts           # Internal tabs (preview, dirty dot, drag-reorder)
            ├── EditorPane.ts       # CodeMirror 6 host with live Compartment reconfiguration
            ├── TerminalPanel.ts    # Resizable multi-instance xterm.js panel + shell picker
            ├── SettingsModal.ts    # 5-tab Settings UI (Editor, Autocomplete, Browser, Terminal, Raw JSON)
            └── QuickOpenModal.ts   # Dual-mode Ctrl+P Quick Open & Ctrl+Shift+F Workspace Search
```

---

## 3. API & WebSocket Protocol Reference

### Authentication & Security Invariants
- Server binds **exclusively** to `127.0.0.1`.
- Each boot generates a 48-char random hex `authToken`.
- Browser receives `/?token=<hex>`, saves to `sessionStorage`, removes it from the URL via `history.replaceState`, and sends `X-Eddy-Token: <hex>` (REST) or `?token=<hex>` (WS).
- WebSocket upgrades additionally enforce `Origin` matching `http://127.0.0.1:*` or `http://localhost:*`.
- All filesystem operations pass through `FsService.resolveSafePath()` to block directory traversal (`403`).

### REST Endpoints
| Method & Path | Description |
|---|---|
| `GET /api/health` | Basic liveness check `{ ok: true, name: "eddy" }` |
| `GET /api/bootstrap` | Returns `WorkspaceBootstrap` (workspace info, config, shells, active terminals) |
| `GET /api/browsers` | Returns detected installed browsers on the host |
| `GET /api/config` | Returns `{ merged, global, workspace, paths }` |
| `PUT /api/config` | Saves `{ scope: "global" | "workspace", config }` and hot-reloads server hooks |
| `GET /api/fs/tree?path=<dir>` | Lazy immediate directory listing (folders first, `.gitignore`-filtered) |
| `GET /api/fs/files` | Flat list of workspace files for Quick Open (up to 6,000) |
| `GET /api/fs/file?path=<file>` | Reads UTF-8 text or detects binary file (8MB limit) |
| `PUT /api/fs/file` | Writes `{ path, content }` |
| `POST /api/fs/create` | Creates `{ path, type: "file" | "dir", content? }` |
| `POST /api/fs/rename` | Renames `{ oldPath, newPath }` |
| `DELETE /api/fs/delete?path=<p>` | Recursively deletes file or folder inside workspace |
| `GET /api/fs/search?q=<q>&caseSensitive=&regex=` | Workspace-wide search returning `{ path, line, column, preview }[]` |

### WebSocket Messages (`/ws?token=...`)
- **Client → Server:** `terminal:create`, `terminal:attach`, `terminal:input`, `terminal:resize`, `terminal:rename`, `terminal:kill`
- **Server → Client:** `terminal:created`, `terminal:buffer`, `terminal:output`, `terminal:exit`, `terminal:list`, `terminal:error`, `fs:change`

---

## 4. Configuration Example (`~/.eddy/config.json`)

```json
{
  "browser": {
    "mode": "custom",
    "customExecutable": "chrome",
    "appMode": true,
    "userDataDir": "",
    "extraArgs": []
  },
  "editor": {
    "theme": "eddy-dark",
    "fontSize": 14,
    "lineHeight": 1.6,
    "previewTabs": true,
    "readOnlyByDefault": false
  },
  "autocomplete": {
    "enabled": true,
    "activateOnTyping": true,
    "minWordLength": 2,
    "includeOpenTabs": true,
    "languages": {
      "kivy": { "enabled": true },
      "csharp": { "enabled": true }
    },
    "customSnippets": {
      "kivy": [
        { "label": "kvbox", "detail": "Vertical BoxLayout", "apply": "BoxLayout:\n    orientation: 'vertical'\n    ${1}" }
      ]
    }
  },
  "terminal": {
    "defaultShell": "powershell",
    "fontSize": 13,
    "customProfiles": []
  }
}
```

---

## 5. Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+P` | Quick Open file (fuzzy search) |
| `Ctrl+Shift+F` | Search text / regex across workspace |
| `Ctrl+S` | Save current file |
| `Ctrl+F` | Find / Replace in current file (CodeMirror) |
| `Ctrl+Space` | Trigger autocomplete manually |
| `Ctrl+B` | Toggle Explorer sidebar |
| `` Ctrl+` `` | Toggle Terminal panel |
| `Alt+Z` | Toggle Zen reading mode |
| `Alt+W` | Close active editor tab (avoids browser `Ctrl+W`) |
| `Ctrl+,` | Open Settings modal |

---

## 6. Git Snapshots & Rollback History

Use `git checkout <tag>` to inspect or `git reset --hard <tag>` to roll back to any milestone:

- [x] **`snapshot-01`** (`chore: init project structure and dependencies`) — Repo setup, TS/Vite configs, shared types, dependencies, `context.md`.
- [x] **`snapshot-02`** (`feat(server): add CLI, config manager, browser launcher, and core HTTP/WS server`) — `eddy` CLI, hierarchical config, browser detection/launcher, authenticated `127.0.0.1` HTTP/WS server.
- [x] **`snapshot-03`** (`feat(fs): implement filesystem API, gitignore filter, and live watcher`) — Path-safe FS API, lazy tree, Quick Open index, global search, `.gitignore`, `chokidar` live watcher.
- [x] **`snapshot-04`** (`feat(terminal): add shell auto-detection and multi-instance PTY manager`) — Cross-platform shell detector + `@lydell/node-pty` multi-instance session backend.
- [x] **`snapshot-05`** (`feat(editor): build CodeMirror 6 editor, file tree, tabs, and 12+ languages`) — Reading-focused CodeMirror 6 UI, 4 themes, FileTree, TabBar with preview tabs, 12+ languages (incl. custom Kivy `.kv`, C#, PowerShell).
- [x] **`snapshot-06`** (`feat(config): add configurable autocomplete engine, quick open, and settings UI`) — Layered configurable autocomplete + custom snippets, 5-tab Settings Modal, Quick Open (`Ctrl+P`) & Search (`Ctrl+Shift+F`).
- [x] **`snapshot-07`** (`feat(terminal-ui): integrate multi-instance xterm.js panel with shell selector`) — Resizable multi-instance `xterm.js` panel, auto-detected shell picker, rename/kill/clear/maximize, theme sync.
- [x] **`snapshot-08`** (`chore: end-to-end verification and global eddy CLI link`) — Full E2E verification (HTTP, token security, path traversal, search, multi-instance PTY over WS), `npm link` global `eddy` CLI, final `context.md`.
- [x] **`snapshot-09`** (`feat(reading): add session persistence, outline, sticky scroll, go-to-line, and command palette`) — Per-workspace `localStorage` session restore (`src/client/session.ts`), multi-language symbol extractor (`src/client/editor/outline.ts`), Sticky Scroll reading bar in `EditorPane`, Outline (`Ctrl+Shift+O`), Go to Line (`Ctrl+G` / `:line`), and Command Palette (`Ctrl+Shift+P`).
- [x] **`snapshot-10`** (`feat(layout): implement side-by-side Split Editor View`) — Dual-pane side-by-side reading (`Ctrl+\`, topbar Split toggle, tab context menu "Open to the Side"), draggable divider, secondary open-tab picker, focus tracking, live cross-pane editing sync, and split state persistence.
- [x] **`snapshot-11`** (`feat(lsp): add lazy JSON-RPC 2.0 LSP backend bridge and auto-detection`) — Zero-startup-cost LSP manager (`src/server/lspManager.ts`) with installed language server detection (`GET /api/lsp/servers`), stdio `Content-Length` framing, document sync (`didOpen`/`didChange`/`didSave`/`didClose`), `completion`, `hover`, `definition`, and `publishDiagnostics` over WS.
- [x] **`snapshot-12`** (`feat(lsp-ui): integrate LSP hover, Go to Definition, diagnostics, semantic autocomplete, and Settings UI`) — CodeMirror 6 LSP client (`src/client/editor/lspClient.ts`) with `hoverTooltip`, `F12` / `Ctrl+Click` Go to Definition, wavy diagnostic underlines, Layer 2 async LSP completions merged in `autocomplete.ts`, and per-language LSP configuration in `SettingsModal.ts`.

---

## 7. Phase 2 Roadmap (Next Enhancements)

1. **LSP Bridge (Layer 2 Autocomplete & Code Intelligence):** Spawn configured language servers (`pyright`, `typescript-language-server`, `csharp-ls`, `jdtls`, `PowerShellEditorServices`) in `src/server/lspManager.ts` over WebSocket for Go to Definition (`F12`), Hover Docs, and semantic completions.
2. **Split Editor View:** Side-by-side editor groups for comparing two files while reading.
3. **Sticky Scroll & Outline (`Ctrl+Shift+O`):** Pinned class/function header on scroll + symbol jump palette.
4. **Session Persistence:** Persist open tabs and cursor positions per workspace in `localStorage` or `.eddy/session.json`.
