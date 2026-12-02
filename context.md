# Eddy — AI-Friendly Project Context

> **Purpose:** Living architectural and implementation context for **Eddy** (`eddy`), a lightweight, customizable, reading-focused web code editor launched from the CLI (`eddy .`). Designed to be concise, structured, and immediately actionable for AI agents and human contributors.

---

## 1. Vision & Requirements Summary

- **CLI Entry:** `eddy .` (or `eddy <dir|file>`) starts a local HTTP + WebSocket server bound to `127.0.0.1` and opens the browser.
- **Configurable Browser Launch:** Supports using the OS default browser OR ignoring the current browser by launching a specific executable (optionally in `--app` mode and/or with a separate `userDataDir`).
- **Reading-First Code Editor:** Built on **CodeMirror 6** with zero heavy frontend frameworks (pure TypeScript + Vite), inspired by VS Code, Zed, and Sublime Text.
- **Directory Tree:** Lazy-loaded workspace explorer, `.gitignore`-aware, live filesystem watcher, basic CRUD operations.
- **Internal Editor Tabs:** Tabs inside the web page (not browser tabs), supporting preview tabs, dirty indicators, drag-to-reorder, and close actions.
- **Languages (Syntax Highlighting):** C#, Python, JavaScript, TypeScript, Java, CSS, HTML, XML (`.xml`, `.csproj`, `.xaml`, `.svg`), Kivy (`.kv`), SQL, JSON, PowerShell (`.ps1`, `.psm1`, `.psd1`), plus Markdown/YAML.
- **Configurable Autocomplete:** Layered design — Layer 1 (buffer words, open-tabs words, language keywords, user-configurable snippets per language) implemented in MVP; Layer 2 (LSP config hooks) reserved in schema for Phase 2.
- **Multi-Instance Integrated Terminal:** Docked bottom panel using `xterm.js` + `@lydell/node-pty` (ConPTY on Windows), supporting multiple simultaneous terminal instances and auto-detection/selection of installed shells (PowerShell 7, Windows PowerShell, CMD, Git Bash, WSL, Nushell, Bash/Zsh/Fish).
- **Security:** Localhost-only binding (`127.0.0.1`) + per-session ephemeral auth token passed on launch and validated on every REST API call and WebSocket upgrade (`Origin` + token check).

---

## 2. Tech Stack

| Layer | Technology | Rationale |
|---|---|---|
| Runtime & CLI | Node.js (ESM) + TypeScript | Fast dev, native `npm link` global `eddy` command, reliable ConPTY support |
| PTY Backend | `@lydell/node-pty` | Prebuilt N-API binaries for Windows/Linux/macOS (no C++ build toolchain needed) |
| Realtime Transport | `ws` (WebSocket) | Bidirectional terminal streams + live `chokidar` filesystem events |
| File Watching & Ignore | `chokidar`, `ignore` | Cross-platform FS events + `.gitignore` filtering |
| Frontend Build | Vite + Vanilla TypeScript | Lean bundle, fast startup, zero virtual-DOM overhead |
| Code Editor Engine | CodeMirror 6 (`@codemirror/*`) | Modular, fast virtualized viewport, easy custom languages (Kivy `.kv`, PS1, C#) |
| Terminal UI | `@xterm/xterm` + `addon-fit` + `addon-web-links` | Full ANSI/interactive terminal emulation in the browser |

---

## 3. Repository Structure

```text
C:\Projetos\WebCodeEditor
├── context.md                 # This file (updated at every milestone snapshot)
├── package.json               # Scripts, dependencies, bin: { "eddy": "./dist/server/cli.js" }
├── tsconfig.json              # Client + shared TS check
├── tsconfig.server.json       # Server + shared TS compilation -> dist/
├── vite.config.ts             # Client build -> dist/public/
├── index.html                 # SPA entry point
└── src/
    ├── shared/
    │   └── types.ts           # Shared config, FS, terminal, and WS protocol types
    ├── server/                # Node.js backend + CLI
    │   ├── cli.ts             # `eddy` CLI argument parser, server boot, browser launcher
    │   ├── config.ts          # Global (~/.eddy/config.json) + workspace (.eddy/config.json) config manager
    │   ├── browser.ts         # Browser launch logic (default vs custom exe / --app / isolated profile)
    │   ├── server.ts          # HTTP static + REST API + authenticated WebSocket server
    │   ├── fsService.ts       # Safe path resolution, lazy tree, file CRUD, .gitignore, chokidar watcher
    │   ├── shells.ts          # OS-aware installed shell auto-detection + custom profiles
    │   └── terminalManager.ts # Multi-instance PTY lifecycle, scrollback ring buffer, resize/kill
    └── client/                # Browser SPA
        ├── main.ts            # Bootstrap, auth token handling, keyboard shortcuts, component wiring
        ├── api.ts             # Authenticated fetch + reconnecting WebSocket client
        ├── state.ts           # Lightweight reactive store (tabs, preview tab, config, active file)
        ├── styles.css         # Theme variables + reading-focused Zed/Sublime/VS Code-inspired layout
        ├── components/
        │   ├── FileTree.ts
        │   ├── TabBar.ts
        │   ├── EditorPane.ts
        │   ├── TerminalPanel.ts
        │   ├── SettingsModal.ts
        │   └── QuickOpenModal.ts
        └── editor/
            ├── languages.ts   # All 12+ languages including custom Kivy (.kv) mode
            ├── autocomplete.ts# Configurable completion provider (keywords, buffer/tabs, custom snippets)
            └── themes.ts      # Built-in themes (Eddy Dark, Monokai, VS Dark, Eddy Light)
```

---

## 4. Configuration Schema Locations

- **Global config:** `~/.eddy/config.json` (auto-created on first save or configurable via UI).
- **Workspace override:** `<workspace>/.eddy/config.json` (deep-merged over global config).
- **CLI overrides:** `--port <n>`, `--browser <default|custom|none>`, `--browser-exe <path>`, `--app`, `--no-app`, `--no-open`.

---

## 5. Snapshot / Milestone History (Git Rollback Points)

Each implemented milestone is committed as a clean Git snapshot for easy rollback (`git log --oneline`).

- [x] **Snapshot 1 (`chore: init project structure and dependencies`)** — Repo setup, TS/Vite configs, shared types, dependencies (`CodeMirror 6`, `xterm.js`, `@lydell/node-pty`, `ws`, `chokidar`, `ignore`), `context.md`.
- [x] **Snapshot 2 (`feat(server): add CLI, config manager, browser launcher, and core HTTP/WS server`)** — `eddy` CLI (`src/server/cli.ts`), hierarchical JSON config (`src/server/config.ts`), browser detection & launch modes (`default`, `custom`, `--app`, `userDataDir` in `src/server/browser.ts`), and authenticated `127.0.0.1` HTTP/WS server (`src/server/server.ts`).
- [x] **Snapshot 3 (`feat(fs): implement filesystem API, gitignore filter, and live watcher`)** — Safe workspace-scoped filesystem service (`src/server/fsService.ts`) with lazy tree, Quick Open file index, global text search, CRUD, `.gitignore` filtering, and `chokidar` live WS watcher.
- [x] **Snapshot 4 (`feat(terminal): add shell auto-detection and multi-instance PTY manager`)** — OS-aware shell detector (`src/server/shells.ts`) + multi-instance `@lydell/node-pty` session manager (`src/server/terminalManager.ts`) with scrollback replay buffer, resize, rename, and custom profiles.
- [x] **Snapshot 5 (`feat(editor): build CodeMirror 6 editor, file tree, tabs, and 12+ languages`)** — Pure TypeScript SPA (`index.html`, `src/client/*`) with CodeMirror 6, 4 reading-focused themes (`eddy-dark`, `monokai`, `vscode-dark`, `eddy-light`), lazy FileTree with CRUD + live refresh, internal TabBar with preview tabs & drag-reorder, Read-Only & Zen Mode, and syntax highlighting for C#, Python, JS, TS, Java, CSS, HTML, XML, Kivy (`.kv`), SQL, JSON, PowerShell (`.ps1`), Markdown, YAML, Shell, TOML.
- [x] **Snapshot 6 (`feat(config): add configurable autocomplete engine, quick open, and settings UI`)** — Layered autocomplete (`src/client/editor/autocomplete.ts`) with buffer/open-tab words, language keywords, built-in + user JSON snippets, per-language toggles; full 5-tab Settings Modal (`src/client/components/SettingsModal.ts`) for Editor, Autocomplete, Browser (`eddy .`), Terminal, and Raw JSON; Quick Open (`Ctrl+P`) & Workspace Search (`Ctrl+Shift+F`) (`src/client/components/QuickOpenModal.ts`).
- [x] **Snapshot 7 (`feat(terminal-ui): integrate multi-instance xterm.js panel with shell selector`)** — Docked resizable terminal panel (`src/client/components/TerminalPanel.ts`) using `@xterm/xterm`, `FitAddon`, `WebLinksAddon`, multiple concurrent terminal tabs (rename, kill, clear, maximize), auto-detected shell selector dropdown, copy/paste ergonomics, and live theme/font sync.
- [ ] **Snapshot 8 (`chore: end-to-end verification and global eddy CLI link`)** — Full build, automated smoke tests, `npm link` verification, final `context.md` update.

---

## 6. Key Invariants & Notes for Future AI Contributors

1. **Path Security:** All filesystem routes MUST resolve paths through `fsService.resolveSafePath(relPath)` to prevent directory traversal outside the workspace root.
2. **Auth Token:** Server generates a random 32-byte hex token per boot. Browser receives it via `/?token=<hex>`, stores it in `sessionStorage`, strips it from the URL via `history.replaceState`, and sends it in `X-Eddy-Token` (REST) and `?token=` (WS).
3. **Zero Framework Coupling:** Keep UI components as self-contained TypeScript classes/modules mounting into DOM containers; avoid introducing React/Vue unless strictly justified.
4. **Phase 2 Ready:** `AutocompleteLanguageConfig.lsp` is already typed in `src/shared/types.ts` so LSP proxy support can be added without breaking existing user configs.
