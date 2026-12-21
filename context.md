# Eddy — AI-Friendly Project Context

> **Purpose:** Living architectural, API, configuration, and snapshot context for **Eddy** (`eddy`), a lightweight, customizable, reading-focused web code editor launched via `eddy .`. Designed to be immediately actionable for AI agents and human contributors.

---

## 1. Vision & Implemented Capabilities (Phase 1 + Phase 2 Complete)

- **CLI Entry (`eddy`):** Global command linked via `npm link` (`bin: { "eddy": "./dist/server/cli.js" }`). Supports `eddy .`, `eddy <dir>`, and `eddy <file>`.
- **Configurable Browser Launch:**
  - `mode: "default"` — opens in the OS default/current browser.
  - `mode: "custom"` — ignores the current browser and launches a configured executable or alias (`chrome`, `edge`, `brave`, `firefox`, or full path), with optional `--app` dedicated window mode and isolated `--user-data-dir` profile.
  - `mode: "none"` / `--no-open` — prints URL only.
  - Auto-detects installed browsers (`/api/browsers`) for one-click selection in Settings.
- **Reading-First Code Editor (CodeMirror 6):**
  - Pure TypeScript + Vite SPA (~380 kB gzipped total bundle, zero React/Vue runtime overhead).
  - 4 synchronized themes: `eddy-dark` (Zed-inspired), `monokai` (Sublime), `vscode-dark` (VS Dark+), `eddy-light`.
  - **Sticky Scroll:** lightweight reading bar pinning enclosing class/function/Kivy rule/heading while scrolling (`editor.stickyScroll`).
  - **Side-by-Side Split View (`Ctrl+\`):** dual `EditorPane` instances with draggable divider, secondary open-tab selector, focus tracking, "Open to the Side" tab context action, and live cross-pane sync.
  - **GitHub Flavored Markdown Preview (`Ctrl+Shift+V` / `Ctrl+Shift+M`):** lazy-loaded `Code | Split | Preview` modes for `.md`/`.markdown`/`.mdx` files with full GFM (tables, task lists, strikethrough, autolinks), GitHub Alerts (`[!NOTE]`/`[!TIP]`/`[!IMPORTANT]`/`[!WARNING]`/`[!CAUTION]`), syntax-highlighted code blocks with Copy button (`highlight.js`), KaTeX math (`$`/`$$`/`math`), Mermaid diagrams (`mermaid`), footnotes (`[^1]`), `<details>`/`<kbd>`, DOMPurify XSS sanitization, relative workspace images via `/api/fs/raw`, relative `.md` link navigation, proportional scroll sync, and GitHub Dark/Light themes.
  - **Session Persistence:** restores open tabs, active/secondary split files, sidebar, and terminal visibility per workspace root in `localStorage`.
  - Code folding, bracket matching, active-line & selection-match highlights, Read-Only toggle, Zen Reading Mode (`Alt+Z`), live disk reload.
- **Directory Tree (Explorer):**
  - Lazy-loaded tree respecting `.gitignore` and configurable `excludePatterns` / `showHidden`.
  - Quick filter input, language badges, context menu (New File, New Folder, Rename, Delete, Copy Relative Path), real-time `chokidar` updates.
- **Internal Editor Tabs:**
  - Tabs inside the web page with **Preview Tabs** (italic on single-click, pinned on double-click or edit), dirty dot, drag-to-reorder, middle-click close, and context menu.
- **Syntax Highlighting (12+ Languages):**
  - **C#**, **Python**, **JavaScript**, **TypeScript**, **Java**, **CSS/SCSS**, **HTML**, **XML & derivatives** (`.xml`, `.xaml`, `.axaml`, `.csproj`, `.vbproj`, `.fsproj`, `.props`, `.targets`, `.svg`, `.config`, `.plist`, `.resx`), **Kivy** (`.kv` custom StreamLanguage parser), **SQL**, **JSON**, **PowerShell** (`.ps1`, `.psm1`, `.psd1`), plus Markdown, YAML, Shell, and TOML.
- **VS Code-Style Autocomplete & Zero-Config Multi-LSP Engine:**
  - **Layer 1 (Keywords & Snippets only — no `"word"` noise):** user JSON snippets (`${1:placeholder}`), built-in snippets, language keywords, and Kivy `.kv` contextual widget IDs.
  - **Layer 2 (Zero-Config Auto LSP):** bidirectional JSON-RPC 2.0 bridge (`src/server/lspManager.ts`) + frontend client (`src/client/editor/lspClient.ts`). Automatically discovers `.sln`/`.csproj` (sending Roslyn `solution/open` / `project/open`), `.venv`/`venv` Python environments, and unwraps `.dotnet/tools/*.cmd` shims on Windows.
  - **Multi-Server Registry & Combobox:** 6th Settings tab (**LSP Servers**) provides an editable table with `+ Add Row` (Language, Name, Executable/Path, Args, Status). Ships pre-configured with 2 servers for C# (**Microsoft Roslyn LSP** + **`csharp-ls`**), 2 for Python (**Microsoft Pyright** + **`pylsp`**), plus TS/JS, Microsoft HTML/CSS/JSON (`vscode-langservers-extracted`), SQL, Java, XML, and PowerShell — switchable via per-language combobox in **Autocomplete**.
  - **IntelliSense UX:** colored `CompletionItemKind` badges & real kind/type labels (`Method`, `Property`, `Variable`, `Class`, `Interface`, etc.), `completionItem/resolve` docs, immediate `didChange` flush before requests, dynamic `triggerCharacters`, **Signature Help**, **`Ctrl+.` Quick Fix / Interactive Auto-Import menu** (plus configurable `autoImportOnAccept`), **Hover Docs**, **Go to Definition (`F12` / `Ctrl+Click`)**, **Diagnostics**, and live **Status Bar** indexing progress (`$/progress`).
- **Quick Navigation Palettes (`QuickOpenModal.ts`):**
  - Quick Open (`Ctrl+P` + `:line` shortcut), Command Palette (`Ctrl+Shift+P`), Outline / Go to Symbol (`Ctrl+Shift+O` via `src/client/editor/outline.ts`), Go to Line (`Ctrl+G`), Workspace Search (`Ctrl+Shift+F`).
- **Multi-Instance Integrated Terminal:**
  - Docked resizable bottom panel (`@xterm/xterm` + `@lydell/node-pty` / ConPTY on Windows), auto-detecting installed shells (PowerShell 7, Windows PowerShell, CMD, Git Bash, WSL, Nushell, Bash, Zsh, Fish) + custom profiles, supporting multiple concurrent terminal tabs, rename, kill, clear, maximize, scrollback replay, and Ctrl+C/Ctrl+V ergonomics.
- **Isolated Plug-and-Play Debug Plugin (`src/server/debug/` + `src/client/debug/`):**
  - **100% Isolated & Easily Removable:** Self-contained backend + frontend plugin wired through 1 optional hook in `cli.ts`/`server.ts` and 1 `mountDebugFeature()` call in `main.ts`, plus a runtime master kill-switch (`debug.enabled` in Settings → `Debug`).
  - **Plug & Play (Zero-Config `F5`):** Auto-detects and launches **Python** (`debugpy` using the active venv), **JavaScript & TypeScript** (built-in native Node.js Inspector CDP bridge), **C# / .NET** (`netcoredbg` with 1-click auto-installer, automatic `.csproj` + `launchSettings.json` discovery, `dotnet build` → `.dll` resolution, **IIS Express** auto-configured launch via temporary `applicationhost.config`, and **Local IIS `w3wp.exe`** process attach), and **Ruby** (`rdbg` DAP over TCP).
  - **Visual Studio-Style Configurability:** Multi-profile **Launch Profiles Modal** + `.eddy/launch.json` (program/module/dll, CLI args, `cwd`, `env` & `.env`, `preLaunchTask`, `launch`/`attach` port & PID, **IIS Express / Local IIS**, `stopOnEntry`, `justMyCode`, adapter override) + editable **Debug Adapters** table in Settings (`+ Add Row`).
  - **Full Debugging UX:** Clickable CodeMirror breakpoint gutter (`F9`, right-click conditional breakpoints), paused-line highlight, hover variable evaluation, **Run & Debug Sidebar (`Ctrl+Shift+D`)** (Variables tree, Watch, Call Stack, Breakpoints, Exceptions), floating control toolbar (`F5`/`F10`/`F11`/`Shift+F11`/`Shift+F5`), and docked **Debug Console & REPL**.

- **Isolated Git Source Control Plugin (`src/server/git/` + `src/client/git/`):**
  - Unified top sidebar tab (`Explorer | Debug | Git | Jira`, `Ctrl+Shift+G`), collapsible changed/created file tree (`Tree | List`, `All | Tracked | Created`), full monorepo parent `.git` auto-discovery with `Repo | Folder` scope toggle, parent `.gitignore` inheritance, syntax-colored diff renderer (`gitDiffRenderer.ts`), Explorer/Tab/Status-Bar/Gutter Git indicators, and all **10 grouped Git operations** (Add, Commit, Amend, Pull, Push, Merge, Rebase, Squash, Reset, Revert).

- **Isolated Jira Integration, AI Insights Workflow & Unified Encrypted Secrets Vault (`src/server/jira/`, `src/client/jira/`, `src/server/secretsVault.ts`):**
  - **100% Isolated & Easily Removable:** Self-contained backend + frontend plugin (`jira.enabled` kill-switch) plus full CLI (`eddy jira <action>`). Auto-detects Jira Server/DC (REST v2 + PAT Bearer) and Jira Cloud (REST v3 + Basic Auth), verifies live permissions via `/mypermissions` before every write (`CREATE_ISSUES`, `EDIT_ISSUES`, `TRANSITION_ISSUES`, `ADD_COMMENTS`, `ASSIGN_ISSUES`, `WORK_ON_ISSUES`), and supports read-only mode (`allowWriteActions: false`).
  - **Rich Issue View & Time Tracking:** Sidebar grouped by status with quick filters & JQL search; issue tabs with Markdown description, inline editing, transitions, comments, Git branch linking, **Original Estimate & Time Tracking**, and **Log Work** modal/CLI (`POST /api/jira/issue/:key/worklog` & `eddy jira worklog`).
  - **AI Insights & Autonomous Development Workflow:** `Gerar Insights` creates an untracked `.insights/<JIRA_ID>/` folder (excluded via `.git/info/exclude`), saves `00-jira-task.md`, discovers project `.md` docs, and launches the configured AI CLI (AI Chat Agent mode or Integrated Terminal). `Desenvolver Task` stays locked until real insight `.md` files exist **and** the user approves them via the *Insights & Contexto* approval checkbox (persisted in `.insights/<JIRA_ID>/.meta.json` or via `eddy jira approve-insights`). Button visibility (`showInsightsButton`, `showDevelopButton`) and prompt templates (`customInsightsPrompt`, `customDevelopPrompt` with `{{...}}` placeholders) are fully configurable in **Settings → Jira**.
  - **Unified Encrypted Secrets Vault (`secretsVault.ts`):** Encrypts ALL secrets (Jira tokens, AI API keys, passwords, passkeys) at rest with **AES-256-GCM** (random 12-byte IV + namespace AAD) in `~/.eddy/secrets.json` (v2), wrapping the master key via **Windows DPAPI (`CurrentUser`)** in `~/.eddy/.vault.key` (PBKDF2 + `0600` on POSIX), auto-migrating legacy v1 keys and sanitizing `config.json`.

- **Auto-Shutdown on Editor Window Close:**
  - When the last connected editor window closes (`beforeunload`/`pagehide` beacon + WS disconnect), the server waits a short grace period (surviving `F5` reloads) and cleanly terminates the server, Windows tray icon, LSPs, debugger, and PTY terminals (`--keep-alive` or `--no-open` disables auto-shutdown).

- **Isolated Plug-and-Play AI Chat & Agent Plugin (`src/server/ai/` + `src/client/ai/` — Phase 1 + Phase 2 + Phase 3):**
  - **100% Isolated & Easily Removable:** Self-contained backend + frontend plugin wired through 1 optional hook in `cli.ts`/`server.ts`, 1 `mountAiFeature()` call in `main.ts`, and a runtime master kill-switch (`ai.enabled` in Settings → `AI Chat`).
  - **Multi-Provider Zero-Dependency Streaming:** Built on native Node.js `fetch` SSE streaming + **Antigravity ACP (`agy acp --stdio`)** persistent JSON-RPC client + CLI subprocess streaming covering **CLI Agents** (**Antigravity PRO / `agy`** with live tool cards, session resume, and interactive permissions; **Claude Code** with bidirectional `stream-json` `--permission-prompt-tool stdio --permission-prompts host` interactive Approve/Reject prompts & live tool cards; Gemini CLI; Codex; Custom), **Google Gemini API**, **Anthropic Claude API**, and any **OpenAI-Compatible** endpoint (OpenAI, Ollama, LM Studio, OpenRouter, DeepSeek, Groq, proxies).
  - **Agent Mode (`Ask` | `Agent`) with Tool Calling, Diffs, Approvals & Undo:**
    - Built-in workspace tool loop (`agentRunner.ts` + `toolRegistry.ts`) for HTTP API models with 6 path-safe tools (`list_dir`, `read_file`, `search_workspace`, `edit_file`, `write_file`, `run_command`), colored unified diff previews before approval, interactive **Approve / Approve Always / Reject** cards, configurable auto-approve flags (`autoApproveEdits`, `autoApproveCommands`, `autoApproveMcpTools`), iteration cap, and **1-click Undo (`POST /api/ai/undo`)** to revert file writes/edits.
    - Persistent **Antigravity ACP (`acpClient.ts`)** client keeping `agy acp --stdio` warm across turns with live `session/set_model`, `tool_call` / `tool_call_update` collapsible cards, `usage_update` token telemetry, clickable workspace `file://#L` links, and interactive `session/request_permission` approvals right inside the chat panel.
  - **Workspace/Global Rules, Stdio MCP Servers & Conversation Compaction (Phase 3):**
    - Automatically discovers and injects `.eddy/rules.md`, `AGENTS.md`, `CLAUDE.md`, and `~/.eddy/rules.md` (`rulesLoader.ts`), with a live Rules badge in the chat footer and 1-click starter creation.
    - Zero-dependency **MCP stdio client (`mcpClient.ts`)** configurable in Settings → `AI Chat` (`+ Add MCP Server` + live `Test` ping), exposing MCP server tools dynamically to both HTTP Agent loops and Antigravity ACP sessions.
    - Real-time **Context/Token meter** (`ai:usage`), built-in slash commands (`/compact`, `/new`, `/ask`, `/agent`, `/rules`), and 1-click **Compact** (`POST /api/ai/chats/:id/compact`) to summarize long chats without losing context.
  - **Privacy-Respecting Auto-Import & Manual Import:** Explicit on-demand **⚡ Auto-Import** (`POST /api/ai/discover`) detects installed CLIs (`agy models`, `claude`, `gemini`, `codex`), Ollama/LM Studio models, and env vars — presenting a confirmation checklist + 1-click **Login (`agy acp --login`)** inside Eddy's integrated terminal. **Import...** supports custom non-standard CLI paths (`Browse...` + model probe) and JSON configs (with safe secret migration to `~/.eddy/secrets.json`), plus **Export** (secret-free).
  - **Secure Secret Storage:** API keys saved via Settings go exclusively to `~/.eddy/secrets.json` (never written into `.eddy/config.json`) or resolve from configurable environment variables (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`).
  - **Configurable Chat History Scope:** Users choose between **Project** (`.eddy/chats/`) and **Editor** (`~/.eddy/chats/`) storage scopes — configurable in Settings and switchable live from the chat header.
  - **Dockable Chat UX (`Ctrl+L` + Topbar `AI` button):** Resizable right-side panel with rich GitHub Markdown rendering (syntax highlighting, Copy + 1-click **Insert at cursor**), automatic active-file context toggle, selection capture on `Ctrl+L`, `@ File` workspace picker, chat history drawer (switch/rename/delete), and inline live connection tester (`Test`) in Settings.

---

## 2. Repository Map

```text
EddyEditor/
├── AGENTS.md                       # Formal security, privacy & pre-commit rules
├── .agents/rules/                  # Always-on agent security & privacy rules
├── .githooks/pre-commit            # Pre-commit sensitive data validator hook
├── README.md                       # GitHub-ready project overview & usage guide
├── CHANGELOG.md                    # Release notes & unreleased changes
├── context.md                      # AI-friendly living architecture & API reference (this file)
├── package.json                    # Scripts, deps, bin: { "eddy": "./dist/server/cli.js" }
├── tsconfig.json                   # Client + shared TS check
├── tsconfig.server.json            # Server + shared TS compilation -> dist/
├── vite.config.ts                  # Client build -> dist/public/
├── index.html                      # SPA entry HTML
├── docs/                           # GitHub Pages site (index.html, style.css, DEPENDENCIES.md, screenshots)
├── installer/eddy.iss              # Inno Setup 6 Windows standalone installer
├── scripts/
│   ├── build-installer.mjs         # Windows installer & --portable ZIP builder
│   ├── build-plugins.mjs           # esbuild bundler for official TypeScript plugins
│   ├── check-sensitive-data.mjs    # Security scanner (--staged / --all) for secrets & proprietary leaks
│   └── generate-icons.mjs          # Headless Chromium SVG -> ICO/PNG generator
├── plugins/
│   ├── eddy-plugin-jira/           # Official installable Jira + AI Insights + Inbox/Polling plugin (`jira`)
│   └── eddy-plugin-jira-github/    # Official dependent Jira × Git & GitHub Intelligence plugin (`jira-github-bridge`)
└── src/
    ├── shared/
    │   ├── types.ts                # Shared config (incl. privacy), FS, shell, terminal, LSP & WS protocol contracts
    │   ├── debugTypes.ts           # Isolated Debug, IIS Express/Local IIS & DAP protocol contracts
    │   ├── aiTypes.ts              # Isolated AI Chat, multi-provider & WS protocol contracts
    │   ├── gitTypes.ts             # Isolated Git Source Control contracts
    │   ├── jiraTypes.ts            # Shared Jira Integration, Worklog & AI Insights workflow contracts
    │   └── pluginTypes.ts          # Full-stack Plugin manifest, runtime, slot & settings contracts
    ├── server/
    │   ├── cli.ts                  # `eddy` CLI parser, Welcome/Solution launch, `eddy plugin`, `eddy shortcut`, plugin CLI dispatch
    │   ├── config.ts               # Deep-merge global + workspace config, privacy defaults & secret sanitization
    │   ├── privacyEnv.ts           # Third-party telemetry opt-out env helper (DO_NOT_TRACK, DOTNET, PowerShell, gh, AI CLIs)
    │   ├── secretsVault.ts         # Unified AES-256-GCM + Windows DPAPI/PBKDF2 encrypted vault (~/.eddy/secrets.json v2)
    │   ├── workspaceRegistry.ts    # Recent workspaces, native OS folder browse, Git clone & Desktop shortcut creator
    │   ├── projectDiscovery.ts     # Monorepo solution/project scanner (.sln/.slnx, Node, Python, Go, Rust, Java, etc.)
    │   ├── browser.ts              # Installed browser detector & default/custom/--app launcher
    │   ├── server.ts               # Localhost-only (127.0.0.1) HTTP + authenticated WS server + dynamic workspace switching
    │   ├── fsService.ts            # Path-safe FS CRUD, async lazy tree, .gitignore inheritance, native fs.watch/chokidar
    │   ├── shells.ts               # Cross-platform installed shell auto-detection + custom profiles
    │   ├── terminalManager.ts      # Multi-instance node-pty session manager + 150KB replay buffer + venv & privacy env injection
    │   ├── pythonEnv.ts            # Python virtualenv detector (workspace, Poetry, Conda, Pipenv, Pyenv, System) + OS browse dialog
    │   ├── lspManager.ts           # Lazy JSON-RPC 2.0 LSP bridge (incl. Roslyn Pull Diagnostics) & installed server auto-detector
    │   ├── debug/                  # Isolated backend Debug plugin (index, adapters, dapClient, nodeDapBridge, launchProfiles, iisSupport, netcoredbgInstaller, debugManager)
    │   ├── ai/                     # Isolated backend AI plugin (index, aiManager, agentRunner, acpClient, toolRegistry, mcpClient, rulesLoader, chatStore, secrets, discovery, providers/*)
    │   ├── git/                    # Native backend Git Source Control (index, gitService)
    │   └── plugins/                # Full-stack Plugin Manager (index, pluginManager, pluginCli, pluginScaffold)
    └── client/
        ├── main.ts                 # SPA bootstrap, Vertical Activity Bar, split layout, shortcuts, Welcome & Plugin wiring
        ├── api.ts                  # Authenticated fetch wrapper + auto-reconnecting WS client + closing beacon
        ├── state.ts                # Reactive application state store (tabs, split panes, config, workspaces)
        ├── icons.ts                # Crisp zero-dependency Lucide-style SVG icons
        ├── session.ts              # Per-workspace localStorage session persistence
        ├── styles.css              # Theme variables & layout/split/sticky/LSP styling
        ├── welcome.css             # Welcome Screen styling
        ├── editor/
        │   ├── themes.ts           # 4 CodeMirror 6 + xterm.js synchronized themes
        │   ├── languages.ts        # 12+ language descriptors including custom Kivy (.kv) mode
        │   ├── outline.ts          # Multi-language symbol extractor for Outline & Sticky Scroll
        │   ├── markdownRenderer.ts # Lazy GitHub Flavored Markdown renderer (GFM, Alerts, hljs, KaTeX, Mermaid, DOMPurify)
        │   ├── autocomplete.ts     # Layered Layer 1 + Layer 2 (LSP) completion & snippet engine
        │   └── lspClient.ts        # CodeMirror 6 LSP client (hover, F12/Ctrl+Click def, diagnostics)
        ├── components/
        │   ├── WelcomeView.ts      # Welcome Screen (recent workspaces, Open Folder, Clone Git Repo, Desktop Shortcut)
        │   ├── ProjectSwitcherPanel.ts # Monorepo solution/project switcher & .NET Solution View picker
        │   ├── FileTree.ts         # Lazy explorer with event delegation, filter, Git badges & CRUD context menu
        │   ├── TabBar.ts           # Internal tabs (preview, dirty dot, Settings, Git Diff, Plugin tabs, drag-reorder)
        │   ├── EditorPane.ts       # CodeMirror 6 host with Sticky Scroll & live Compartments
        │   ├── MarkdownPreview.ts  # GitHub Markdown Preview pane (Code/Split/Preview, scroll sync, copy, link nav)
        │   ├── TerminalPanel.ts    # Resizable multi-instance xterm.js panel + shell picker
        │   ├── SettingsModal.ts    # Full-tab Settings view (settings://eddy) with instant search, theme cards & plugin sections
        │   ├── settings.css        # Full-tab Settings styling
        │   ├── PythonEnvModal.ts   # Status bar Python virtualenv/interpreter picker (auto-scan, manual path, OS browse)
        │   └── QuickOpenModal.ts   # Multi-mode palette (Files, Search, Outline, Commands, Go to Line)
        ├── debug/                  # Isolated frontend Debug plugin (incl. SQL/HTTP Debug Console filters)
        ├── ai/                     # Isolated frontend AI Chat, Agent & Ctrl+K Inline Edit plugin
        ├── git/                    # Native frontend Git plugin (GitSidebar, GitDiffView Split/Unified, GitOperationModal, gitDiffRenderer, gitGutterExtension)
        └── plugins/                # Frontend Plugin Host & UI (index, pluginClient, pluginHost, PluginsSettingsTab, plugins.css)
```

---

## 3. API & WebSocket Protocol Reference

### Authentication & Security Invariants
- Server binds **exclusively** to `127.0.0.1`.
- Each boot generates a 48-char random hex `authToken`.
- Browser receives `/?token=<hex>`, stores in `sessionStorage`, strips from URL via `history.replaceState`, and sends `X-Eddy-Token: <hex>` (REST) or `?token=<hex>` (WS).
- WebSocket upgrades additionally enforce `Origin` matching `http://127.0.0.1:*` or `http://localhost:*`.
- All filesystem operations pass through `FsService.resolveSafePath()` to block directory traversal (`403`).

### REST Endpoints
| Method & Path | Description |
|---|---|
| `GET /api/health` | Basic liveness check `{ ok: true, name: "eddy" }` |
| `GET /api/bootstrap` | Returns `WorkspaceBootstrap` (workspace, config, shells, terminals, detected LSP servers) |
| `GET /api/browsers` | Returns detected installed browsers on the host |
| `GET /api/lsp/servers` | Returns detected + recommended language servers on the host |
| `GET /api/debug/adapters` | Returns detected + configured DAP debug adapters (Python, JS/TS, C#, Ruby, custom) |
| `GET /api/debug/profiles` | Loads workspace `.eddy/launch.json` debug launch profiles |
| `PUT /api/debug/profiles` | Saves visual/JSON launch profiles to `.eddy/launch.json` |
| `GET /api/debug/state` | Returns current active debug session snapshot |
| `GET /api/debug/iis-info` | Detects IIS Express, AspNetCoreModuleV2, Local IIS, and active `w3wp.exe` worker processes |
| `POST /api/debug/install-netcoredbg` | Downloads & installs MIT-licensed Samsung `netcoredbg` into `~/.eddy/tools/netcoredbg/` |
| `GET /api/plugins` / `POST /api/plugins/{reload,browse,install,create}` | Lists installed plugins, hot-reloads plugins, browses local folder/zip, installs from folder/zip/Git URL, or scaffolds a new plugin |
| `DELETE /api/plugins/:id` / `POST /api/plugins/:id/{toggle,settings,secret,reveal}` | Uninstalls (with config/secret cleanup), toggles enabled state, saves plugin settings/encrypted secrets, or reveals plugin folder |
| `GET /api/plugins/assets/:id/*` & `* /api/plugins/run/:id/*` | Serves plugin frontend assets (`client.js`, `styles.css`) and dispatches plugin backend REST routes (e.g. `/api/plugins/run/jira/*`, `/api/plugins/run/jira-github-bridge/*`) |
| `GET /api/workspaces/{recent,projects}` / `POST /api/workspaces/{open,close,clone,browse,reveal,recent/pin,recent/remove,projects/pin}` | Welcome Screen workspace manager, dynamic workspace switching, Git clone, and Monorepo Solution/Project Switcher |
| `POST /api/system/desktop-shortcut` & `POST /api/config/reload` | Creates OS Desktop Shortcut launching Welcome Screen; reloads config from disk |
| `POST /api/client/closing` | Beacon fired on browser/app window close to schedule graceful auto-shutdown |
| `GET /api/ai/profiles` | Returns configured AI model profiles (key status only, never plaintext) & chat storage paths |
| `PUT /api/ai/secret` | Saves or clears a profile's API key exclusively in `~/.eddy/secrets.json` |
| `POST /api/ai/test` | Runs a live connectivity ping against a configured AI provider/model |
| `POST /api/ai/discover` | On-demand privacy-respecting auto-discovery of installed AI CLIs (`agy models`, `claude`, `gemini`, `codex`), Ollama/LM Studio, and env APIs |
| `POST /api/ai/probe-cli` | Probes a custom non-standard CLI executable path (and lists its models when supported) |
| `POST /api/ai/import-json` | Imports AI model profiles from a JSON file path or pasted JSON (migrating any embedded `apiKey` to `~/.eddy/secrets.json`) |
| `POST /api/ai/browse` | Opens native OS file picker dialog for selecting a CLI executable or JSON config file |
| `POST /api/ai/undo` | Reverts an Agent `edit_file` / `write_file` snapshot back to its exact previous state |
| `GET /api/ai/rules` | Lists active workspace & global AI rule files (`.eddy/rules.md`, `AGENTS.md`, `CLAUDE.md`, `~/.eddy/rules.md`) |
| `POST /api/ai/rules/create` | Creates starter `.eddy/rules.md` or `~/.eddy/rules.md` rule file |
| `GET /api/ai/mcp` / `POST /api/ai/mcp/test` | Lists configured stdio MCP server statuses or tests MCP handshake + `tools/list` |
| `POST /api/ai/chats/:id/compact` | Summarizes older chat turns into a compact handoff summary and resets CLI/ACP session cleanly |
| `POST /api/ai/inline-edit` | Runs a scoped inline code edit/generation on the active editor selection or cursor (`Ctrl+K`) and returns replacement + unified diff without touching disk |
| `GET /api/ai/chats?scope=workspace\|global` | Lists saved chats for Project (`.eddy/chats`) or Editor (`~/.eddy/chats`) scope |
| `POST /api/ai/chats` | Creates a new chat session in the selected scope |
| `GET / PATCH / DELETE /api/ai/chats/:id` | Reads, renames, or deletes a chat session |
| `GET /api/python/envs` | Scans workspace + Poetry/Conda/Pipenv/Pyenv/System for Python environments |
| `POST /api/python/select` | Validates & saves selected Python interpreter/venv (workspace or global) and hot-reloads Python LSP + terminals |
| `POST /api/python/browse` | Opens native OS file/folder dialog on host to pick a venv folder or `python.exe` |
| `GET /api/config` | Returns `{ merged, global, workspace, paths }` |
| `PUT /api/config` | Saves `{ scope: "global" | "workspace", config }` and hot-reloads FS, Terminal, and LSP hooks |
| `GET /api/fs/tree?path=<dir>` | Lazy immediate directory listing (folders first, `.gitignore`-filtered) |
| `GET /api/fs/files` | Flat list of workspace files for Quick Open (up to 6,000) |
| `GET /api/fs/file?path=<file>` | Reads UTF-8 text or detects binary file (8MB limit) |
| `GET /api/fs/raw?path=<file>` | Streams workspace raw assets (images/SVG/media up to 25MB) for Markdown Preview |
| `PUT /api/fs/file` | Writes `{ path, content }` |
| `POST /api/fs/create` | Creates `{ path, type: "file" | "dir", content? }` |
| `POST /api/fs/rename` | Renames `{ oldPath, newPath }` |
| `DELETE /api/fs/delete?path=<p>` | Recursively deletes file or folder inside workspace |
| `GET /api/fs/search?q=<q>&caseSensitive=&regex=` | Workspace-wide search returning `{ path, line, column, preview }[]` |
| `POST /api/fs/reveal` | Reveals a file or folder inside the host OS file manager (`explorer /select` on Windows, `open -R` on macOS, `xdg-open` on Linux) |

### WebSocket Messages (`/ws?token=...`)
- **Terminal (Client → Server):** `terminal:create`, `terminal:attach`, `terminal:input`, `terminal:resize`, `terminal:rename`, `terminal:kill`
- **Terminal (Server → Client):** `terminal:created`, `terminal:buffer`, `terminal:output`, `terminal:exit`, `terminal:list`, `terminal:error`
- **LSP (Client → Server):** `lsp:open`, `lsp:change`, `lsp:save`, `lsp:close`, `lsp:restart`, `lsp:completion`, `lsp:completionResolve`, `lsp:hover`, `lsp:definition`, `lsp:signatureHelp`, `lsp:codeAction`, `lsp:codeActionResolve`
- **LSP (Server → Client):** `lsp:completionResult`, `lsp:completionResolveResult`, `lsp:hoverResult`, `lsp:definitionResult`, `lsp:signatureHelpResult`, `lsp:codeActionResult`, `lsp:codeActionResolveResult`, `lsp:diagnostics`, `lsp:status`
- **Debug (Client → Server):** `debug:start`, `debug:stop`, `debug:restart`, `debug:continue`, `debug:pause`, `debug:next`, `debug:stepIn`, `debug:stepOut`, `debug:setBreakpoints`, `debug:setExceptionBreakpoints`, `debug:selectFrame`, `debug:scopes`, `debug:variables`, `debug:evaluate`
- **Debug (Server → Client):** `debug:state`, `debug:output`, `debug:breakpointsUpdated`, `debug:scopesResult`, `debug:variablesResult`, `debug:evaluateResult`, `debug:error`
- **AI Chat (Client → Server):** `ai:send`, `ai:abort`, `ai:approveTool`
- **AI Chat (Server → Client):** `ai:streamStart`, `ai:streamDelta`, `ai:thoughtDelta`, `ai:toolUpdate`, `ai:usage`, `ai:commands`, `ai:streamEnd`, `ai:error`, `ai:chatUpdated`
- **Filesystem (Server → Client):** `fs:change`
- **Plugins (Server → Client):** `plugin:event`, `plugin:changed`

---

## 4. Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+P` | Quick Open file (type `:N` to jump to line N) |
| `Ctrl+Shift+P` | Command Palette |
| `Ctrl+Shift+O` | Go to Symbol (Outline) |
| `Ctrl+Shift+F` | Search text / regex across workspace |
| `Ctrl+G` | Go to Line |
| `Ctrl+\` | Toggle Split Editor View (side-by-side) |
| `Ctrl+Shift+V` | Toggle GitHub Markdown Preview (full) |
| `Ctrl+Shift+M` | Toggle GitHub Markdown Side-by-Side Split Preview |
| `F12` / `Ctrl+Click` | Go to Definition (LSP) |
| `Ctrl+.` | Quick Fix / Interactive Auto-Import tooltip (LSP) |
| `Ctrl+Shift+Space` | Signature Help (parameter hints) |
| `Ctrl+Space` | Trigger autocomplete manually |
| `Ctrl+S` | Save current file (or save Settings when Settings tab is active) |
| `Ctrl+F` | Find / Replace in current file |
| `Ctrl+B` | Toggle Explorer sidebar |
| `Ctrl+'` | Toggle Terminal panel |
| `Ctrl+L` | Toggle AI Chat panel (auto-attaches active editor selection if any) |
| `Ctrl+K` | AI Inline Edit on current selection or cursor position (diff preview + Accept/Retry/Reject) |
| `Ctrl+Shift+E` | Switch sidebar to Explorer tab |
| `Ctrl+Shift+D` | Toggle Run & Debug sidebar tab |
| `Ctrl+Shift+G` | Toggle Git Source Control sidebar tab |
| `Ctrl+Shift+J` | Toggle Jira sidebar tab *(requires `eddy-plugin-jira` plugin)* |
| `F5` / `F6` / `Shift+F5` | Start or Continue Debug · Pause Debug · Stop Debug |
| `Ctrl+Shift+F5` | Restart Debug session |
| `F9` | Toggle Breakpoint on current line (right-click gutter for condition) |
| `F10` / `F11` / `Shift+F11` | Step Over · Step Into · Step Out |
| `Alt+Z` | Toggle Zen reading mode |
| `Alt+W` | Close active editor tab |
| `Ctrl+,` | Open Full-Tab Settings (`settings://eddy`) |

---

## 5. Git Snapshots & Rollback History

Use `git checkout <tag>` to inspect or `git reset --hard <tag>` to roll back to any milestone:

- [x] **`snapshot-01`** (`chore: init project structure and dependencies`) — Repo setup, TS/Vite configs, shared types, dependencies, `context.md`.
- [x] **`snapshot-02`** (`feat(server): add CLI, config manager, browser launcher, and core HTTP/WS server`) — `eddy` CLI, hierarchical config, browser detection/launcher, authenticated `127.0.0.1` HTTP/WS server.
- [x] **`snapshot-03`** (`feat(fs): implement filesystem API, gitignore filter, and live watcher`) — Path-safe FS API, lazy tree, Quick Open index, global search, `.gitignore`, `chokidar` live watcher.
- [x] **`snapshot-04`** (`feat(terminal): add shell auto-detection and multi-instance PTY manager`) — Cross-platform shell detector + `@lydell/node-pty` multi-instance session backend.
- [x] **`snapshot-05`** (`feat(editor): build CodeMirror 6 editor, file tree, tabs, and 12+ languages`) — Reading-focused CodeMirror 6 UI, 4 themes, FileTree, TabBar with preview tabs, 12+ languages (incl. custom Kivy `.kv`, C#, PowerShell).
- [x] **`snapshot-06`** (`feat(config): add configurable autocomplete engine, quick open, and settings UI`) — Layered configurable autocomplete + custom snippets, 5-tab Settings Modal, Quick Open (`Ctrl+P`) & Search (`Ctrl+Shift+F`).
- [x] **`snapshot-07`** (`feat(terminal-ui): integrate multi-instance xterm.js panel with shell selector`) — Resizable multi-instance `xterm.js` panel, auto-detected shell picker, rename/kill/clear/maximize, theme sync.
- [x] **`snapshot-08`** (`chore: end-to-end verification and global eddy CLI link`) — Phase 1 E2E verification, `npm link` global `eddy` CLI, `context.md`.
- [x] **`snapshot-09`** (`feat(reading): add session persistence, outline, sticky scroll, go-to-line, and command palette`) — Workspace session restore, multi-language symbol extractor, Sticky Scroll reading bar, Outline (`Ctrl+Shift+O`), Go to Line (`Ctrl+G`), Command Palette (`Ctrl+Shift+P`).
- [x] **`snapshot-10`** (`feat(layout): implement side-by-side Split Editor View`) — Dual-pane side-by-side reading (`Ctrl+\`), draggable divider, secondary open-tab selector, "Open to the Side", live cross-pane sync.
- [x] **`snapshot-11`** (`feat(lsp): add lazy JSON-RPC 2.0 LSP backend bridge and auto-detection`) — Zero-startup-cost LSP manager with installed server auto-detection, stdio JSON-RPC framing, completion/hover/definition/diagnostics over WS.
- [x] **`snapshot-12`** (`feat(lsp-ui): integrate LSP hover, Go to Definition, diagnostics, semantic autocomplete, and Settings UI`) — CodeMirror 6 LSP client, hover docs, `F12`/`Ctrl+Click` Go to Definition, wavy diagnostic underlines, Layer 2 semantic autocomplete, per-language LSP Settings UI.
- [x] **`snapshot-13`** (`docs: add GitHub README, Phase 2 E2E verification, and final context.md`) — GitHub-ready `README.md`, full Phase 2 E2E verification (including live LSP test), and updated `context.md`.
- [x] **`snapshot-14`** (`fix(shortcuts): change terminal panel toggle shortcut to Ctrl+'`) — Updated terminal toggle shortcut to `Ctrl+'` (also matching physical `Backquote` for ABNT2/US layouts), allowed toggle even when focused inside `xterm.js`, and updated UI labels/docs.
- [x] **`snapshot-15`** (`feat(lsp): bidirectional LSP engine, zero-config auto-discovery, multi-server registry, codeAction & signatureHelp`) — Rebuilt `src/server/lspManager.ts` with bidirectional server→client RPCs (`workspace/configuration`, `client/registerCapability`, `workDoneProgress`), `.sln`/`.csproj` (Roslyn `solution/open` + `project/open`) and Python `.venv` auto-discovery, multi-server registry (Microsoft Roslyn LSP + `csharp-ls` for C#, Microsoft Pyright + `pylsp` for Python, TS/JS, HTML, CSS, JSON, SQL, Java, XML, PowerShell), `completionItem/resolve`, `codeAction`/`codeAction/resolve`, `signatureHelp`, and `$/progress` status streaming.
- [x] **`snapshot-16`** (`feat(intellisense): VS Code-style autocomplete popup, Ctrl+. Quick Import, Signature Help, and LSP Servers Settings tab`) — Overhauled `lspClient.ts` (immediate `didChange` flush, dynamic triggers, `Ctrl+.` Quick Fix/Auto-Import menu, Signature Help), redesigned `autocomplete.ts` (zero `"word"`/`"LSP"` clutter, colored `CompletionItemKind` badges, `completionItem/resolve` docs, optional `autoImportOnAccept`), added 6th Settings tab (**LSP Servers** table with `+ Add Row`), per-language LSP server combobox in **Autocomplete**, and live status bar LSP indicator.
- [x] **`snapshot-17`** (`fix(lsp): Roslyn .cmd shim unwrapping, workspace/configuration null compliance, and full 5-LSP E2E verification`) — Unwrapped Windows `.dotnet/tools/*.cmd` shims to native `.exe`, fixed `workspace/configuration` `null` responses & `completionItemKind.valueSet`, verified 5 real LSPs end-to-end (Microsoft Roslyn LSP, `csharp-ls`, Microsoft Pyright, `pylsp`, Microsoft CSS LS) + `Ctrl+.` Quick Import, updated `README.md` & `context.md`.
- [x] **`snapshot-18`** (`perf(lsp): manual Ctrl+Space on-demand LSP, fixed body tooltips, $/cancelRequest, prefix filtering & client cache`) — Switched autocomplete to manual `Ctrl+Space` by default (`activateOnTyping: false`) with zero idle LSP traffic until triggered, fixed `Ctrl+Space` capture (`e.code === 'Space'` + `Prec.highest`), mounted tooltips on `document.body` (`tooltips({ position: 'fixed', parent: document.body })`) to prevent `overflow: hidden` clipping, added `$/cancelRequest` stale-request cancellation, backend prefix filtering/ranking, client completion cache, and live cursor loading spinner (`⏳`).
- [x] **`snapshot-19`** (`perf(lsp): direct Node.js Pyright unwrap, background pre-warm, and smart project-load indexing gate`) — Unwrapped `pip`'s `pyright-langserver.exe` directly to `node.exe + langserver.index.js` (~10x faster boot), added silent background pre-warm on file open (keeping `Ctrl+Space` manual with zero typing popups), refined `waitIfIndexing` to gate only on actual solution/project loading (`2.5s` cap), and verified visually in real headless Chrome via CDP (Python `2.8s` cold / `<60ms` warm; C# Roslyn `1.5s`, down from `12.9s`).
- [x] **`snapshot-20`** (`feat(python): add status bar Python virtualenv indicator, auto-discovery picker modal, OS browse, and LSP/terminal sync`) — Added `src/server/pythonEnv.ts` (scans workspace `.venv`/`venv`/`pyvenv.cfg`, Poetry, Conda, Pipenv, Pyenv, System + native OS folder/file picker), REST routes `/api/python/envs`, `/api/python/select`, `/api/python/browse`, clickable status bar badge, `src/client/components/PythonEnvModal.ts`, and automatic sync into Pyright/`pylsp` + newly created integrated terminals.
- [x] **`snapshot-21`** (`fix(autocomplete): set csharp-ls default for .NET, warm up Roslyn semantic model, and restore smart anti-noise auto-typing`) — Switched default C# LSP from Roslyn to `csharp-ls` (keeping Roslyn selectable in Settings) after diagnosing Roslyn's empty local-member completion on `.slnx`, added post-load Roslyn semantic/completion warm-up & multi-token `$/progress` tracking, canceled stale in-flight identifier queries on structural triggers (`.`) and `Ctrl+Space` so CodeMirror never swallows member access, re-enabled `activateOnTyping: true` with `syntaxTree` anti-noise guards (comments, strings, numbers, decimal dots, camelCase backend ranking, no keyword dump when LSP is active), and verified live in headless Chrome against a sample `.slnx` project.
- [x] **`snapshot-22`** (`feat(markdown): add GitHub Flavored Markdown Preview with Alerts, Mermaid, KaTeX, hljs, and Split mode`) — Added lazy-loaded GitHub Markdown Preview (`Code | Split | Preview` segmented toggle, `Ctrl+Shift+V` / `Ctrl+Shift+M`) via `src/client/editor/markdownRenderer.ts` and `src/client/components/MarkdownPreview.ts`, supporting GFM tables/task lists/strikethrough, GitHub Alerts (`[!NOTE]`/`[!TIP]`/`[!IMPORTANT]`/`[!WARNING]`/`[!CAUTION]`), `highlight.js` syntax highlighting + Copy button, KaTeX math (`$`/`$$`), lazy Mermaid SVG diagrams, footnotes, `<details>`/`<kbd>`, DOMPurify XSS sanitization, safe `/api/fs/raw` local workspace images, relative `.md` link navigation, proportional scroll sync, and GitHub Dark/Light styling; verified end-to-end in headless Chrome.
- [x] **`snapshot-23`** (`fix(ui): show status bar Python virtual environment indicator only for Python/Kivy files`) — Hid `#status-python` in the status bar unless the active file uses a Python environment (`python` / `kivy`), keeping the Command Palette action available anytime.
- [x] **`snapshot-24`** (`feat(debug): add isolated plug-and-play DAP Debug plugin for Python, JS/TS, C#, and Ruby with Visual Studio launch profiles`) — Built a 100% isolated, removable Debug plugin (`src/shared/debugTypes.ts`, `src/server/debug/`, `src/client/debug/`) with master `debug.enabled` kill-switch, native DAP client (stdio/TCP), built-in zero-dep Node.js Inspector CDP bridge (JS/TS), zero-config Plug & Play support for Python (`debugpy` + active venv), JavaScript/TypeScript, C# (`netcoredbg` + auto `dotnet build`), and Ruby (`rdbg` + syntax highlighting), Visual Studio-style Launch Profiles modal (`.eddy/launch.json`), editable Debug Adapters table in Settings, clickable breakpoint gutter (`F9`/conditional), paused-line highlight, hover variable evaluation, Run & Debug sidebar (`Variables`/`Watch`/`Call Stack`/`Breakpoints`), floating toolbar (`F5`/`F10`/`F11`/`Shift+F11`), and Debug Console + REPL; verified end-to-end across all 4 languages + headless Chrome UI.
- [x] **`snapshot-25`** (`fix(debug-ui): opaque Launch Profiles modal background, wildcard tooltips/chips, and Bottle/Web template`) — Fixed transparent background on `LaunchProfileModal` (`modal-card` + opaque `var(--bg-panel)` styling), added field tooltips (`?`) and clickable wildcard reference chips (`${workspaceFolder}`, `${file}`, `${fileDirname}`, `${fileBasename}`, `${fileBasenameNoExtension}`), and added a 1-click `+ Bottle / Web` profile template (`subProcess: true`).
- [x] **`snapshot-26`** (`fix(debug): direct TCP attach for debugpy, non-destructive detach on attach, and silent bin/obj build locks`) — Fixed Python `attach` (`host`/`port`) to connect directly over TCP to `debugpy --listen` (instead of spawning a second stdio adapter) with automatic `pathMappings`, changed DAP `disconnect` to use `terminateDebuggee: false` for `attach` sessions so detaching keeps external servers alive, suppressed transient Windows `EBUSY` watcher noise on `bin`/`obj` during `dotnet build`, and validated both Launch + Attach end-to-end on real Bottle and ASP.NET Core sample projects.
- [x] **`snapshot-27`** (`feat(debug): handle debugpyAttach subprocesses (Bottle/Flask/Django reloader), filter telemetry noise, and pass -Xfrozen_modules=off`) — Added automatic `debugpyAttach` child-session attachment in `DapBackedSession` (syncing all breakpoints/exceptions to reloader subprocesses and routing step/variables/REPL commands to the active paused process), filtered `telemetry` output (`ptvsddebugpy`), silenced Python 3.11+ `frozen_modules` warnings via `-Xfrozen_modules=off` + `PYDEVD_DISABLE_FILE_VALIDATION=1`, and verified live HTTP breakpoint hit inside a sample Bottle `main.py` (`reloader=True`).
- [x] **`snapshot-28`** (`fix(debug): suppress post-stop shutdown tracebacks in Debug Console`) — Guarded DAP `event:output` and `stderr` handlers with `if (this.terminated) return;` so stopping a debug session while paused at a breakpoint no longer prints `debugpy`'s `KeyboardInterrupt` shutdown traceback into Debug Console; verified full Chrome UI Bottle breakpoint/pause/Continue/Stop flow.
- [x] **`snapshot-29`** (`fix(debug): await Windows process-tree teardown on stop/restart to prevent netcoredbg PDB locks`) — Added `killProcessTree()` (`taskkill /PID <pid> /T /F` fallback on Windows) and `DapClient.disposeAsync()` awaited during `stop()` / `restart()` across DAP and Node Inspector sessions so `netcoredbg.exe` / `dotnet.exe` always exit and release `.pdb`/`.dll` locks before subsequent `dotnet build` runs.
- [x] **`snapshot-30`** (`fix(debug): dispose DAP adapter process on program exit/crash to prevent netcoredbg PDB locks`) — Updated `DapBackedSession` `finishTerminated()` to immediately dispose child and parent DAP adapters via `disposeAsync()` whenever the debugged program exits or crashes on its own, preventing `netcoredbg.exe` from remaining alive and locking `.pdb` files.
- [x] **`snapshot-31`** (`feat(debug-ui): add bottom-left Explorer/Debug text switcher and full-height collapsible Debug sections`) — Moved sidebar mode switching to a bottom-left text switcher (`Explorer` | `Debug` with live session indicator dot) inside `#sidebar`, hid the redundant Explorer header while in Debug mode, removed the `210px` body cap, and made Debug sections (`Variables`, `Watch`, `Call Stack`, `Breakpoints`) collapsible for maximum vertical workspace.
- [x] **`snapshot-32`** / **`v0.1.0-beta.1`** (`release: v0.1.0-beta.1 — brand icon, mode=app default, tray icon, Windows installer, GitHub Pages docs`) — Created official Eddy SVG/PNG/ICO icons (`assets/eddy.svg`, `assets/eddy.ico`, `public/`, `docs/assets/`, `scripts/generate-icons.mjs`), changed CLI default launch mode to App window (`mode=app` default; `mode=browser` opens normal browser tab), added Windows System Tray (`src/server/tray.ts`) with clean dispose & parent-PID watchdog, created standalone Inno Setup 6 Windows Installer (`installer/eddy.iss`, `scripts/build-installer.mjs`, bundled Node.js runtime + User `PATH` option + zero Desktop shortcut), built minimalist GitHub Pages landing page & complete documentation (`docs/index.html`, `docs/style.css`, `docs/.nojekyll`), published first GitHub Beta Release `v0.1.0-beta.1`, and enabled GitHub Pages at `https://afonsobmedeiros.github.io/EddyEditor/`.
- [x] **`snapshot-33`** (`feat(ai): add isolated AI Chat & Agent plugin (Phases 1-3: multi-provider, Antigravity ACP, tools/diff/undo, Rules, MCP, effort grouping & slash commands)`) — Built a 100% isolated, removable AI plugin (`src/shared/aiTypes.ts`, `src/server/ai/`, `src/client/ai/`) with master `ai.enabled` kill-switch, zero-dependency streaming for **Google Gemini API**, **Anthropic Claude API**, **OpenAI-Compatible** (OpenAI, Ollama, LM Studio, OpenRouter, DeepSeek, Groq), and **CLI Agents** (**Antigravity PRO / `agy`** via persistent `agy acp --stdio` client, Claude Code, Gemini CLI, Codex, Custom), secure `~/.eddy/secrets.json` API key vault, explicit on-demand **Auto-Import** (`agy models`, CLIs, Ollama/LM Studio, env APIs) + **Import...** (non-standard CLI paths & JSON configs) + **Login (`agy acp --login`)** inside Eddy's terminal, configurable **Project (`.eddy/chats`) vs Editor (`~/.eddy/chats`)** chat storage, **`Ask | Agent`** mode toggle with path-safe `WorkspaceToolRegistry` (6 workspace tools, colored diff preview, interactive approvals, 1-click Undo via `POST /api/ai/undo`), automatic workspace/global rules (`rulesLoader.ts` for `.eddy/rules.md`, `AGENTS.md`, `CLAUDE.md`, `~/.eddy/rules.md`), zero-dependency stdio **MCP client (`mcpClient.ts`)** wired into both HTTP agents and Antigravity ACP, live token usage meter (`ai:usage`), `/compact` summarization, automatic reasoning-effort grouping (`modelGroups.ts` for `Low`/`Medium`/`High`/`XHigh`), interactive `/` slash-command & `/model` popup, and clickable `file:///...#L<line>` navigation; verified end-to-end across Gemini API, HTTP Agent tool loop, stdio MCP server, and live Antigravity PRO ACP.
- [x] **`snapshot-34`** (`feat(ai): add collapsible Thinking cards and multimodal Ctrl+V / drag-and-drop image attachments (Phase 4)`) — Added live collapsible Thinking/Reasoning cards (`ai:thoughtDelta`) streaming thoughts from **Antigravity ACP** (`agent_thought_chunk`), **Gemini** (`part.thought`), **Anthropic** (`thinking_delta`), and **OpenAI-compatible** (`reasoning_content`/`reasoning`), plus multimodal image attachment support (`Ctrl+V` clipboard screenshot paste, drag-and-drop, and `+ Image` picker with thumbnail chips) across Antigravity ACP (`type: 'image'`) and all 3 HTTP providers (Gemini `inlineData`, Anthropic `image`, OpenAI `image_url`) with lean metadata-only persistence in chat JSON; verified live E2E against both HTTP Vision/Reasoning and Antigravity PRO ACP.
- [x] **`snapshot-35`** (`feat(ai,debug): add Ctrl+K Inline Edit overlay and fix Debug sidebar tab view`) — Added `Ctrl+K` **AI Inline Edit** (`POST /api/ai/inline-edit` + `src/client/ai/InlineEditWidget.ts`) floating directly inside `#editor-host` with instruction prompt, scoped prefix/suffix context, ephemeral non-destructive Antigravity ACP & HTTP provider execution, colored unified diff preview, and **Accept (`Ctrl+Enter`)** / **Retry** / **Reject (`Esc`)** preserving CodeMirror's native `Ctrl+Z` undo stack; also fixed the Debug sidebar so **Explorer | Debug** renders as a true top tab bar (`role="tablist"`) that cleanly hides Explorer (`sidebar-header`, `sidebar-filter`, `#tree-container`) when Debug is active (plus `Ctrl+Shift+E` to return to Explorer).
- [x] **`snapshot-36`** (`feat(ui,fs): add crisp SVG icons across menus/explorer/tabs/AI and Open Containing Folder`) — Created zero-dependency Lucide-style SVG icon registry (`src/client/icons.ts`) and applied crisp icons across the Topbar (Menu, Workspace folder pill, Quick Open search, Outline, Search, Split, Read-Only, Zen, Terminal, AI sparkles, Settings), Explorer header/filter/tree (chevrons, open/closed folders, file-type icons), TabBar, Breadcrumbs, Context Menus, and AI Chat panel (History, New, Settings, Close, Send/Stop), plus added global `.hidden` styling (fixing the exposed `<input type="file">` inside the AI composer) and cross-platform **Open Containing Folder** (`POST /api/fs/reveal`) available in Explorer context menu, Tab context menu, clickable workspace pill, and Command Palette.
- [x] **`snapshot-37`** (`feat(ui): improve layout responsiveness with adaptive breakpoints, container queries, and overlay drawers`) — Upgraded Eddy's responsiveness across laptop, half-screen, tablet, and narrow viewports: fluid topbar that collapses action labels to icon-only at `<= 1220px` and compacts brand/search progressively down to `<= 600px`; fluid `clamp()` Sidebar and AI Panel with JS `window.resize` clamping; slide-over Sidebar drawer with click-away scrim & auto-close on file open at `<= 860px` and slide-over AI drawer at `<= 720px`; CSS `@container ai-panel` adaptive header/model-bar/composer-footer + horizontally scrollable Markdown tables inside chat; vertical split-view stacking + vertical resizer drag at `<= 760px`; scrollable Settings tabs, 1-column mobile forms, and clean Status Bar truncation.
- [x] **`snapshot-38`** / **`v0.2.0-beta.1`** (`release: v0.2.0-beta.1 — docs, GitHub Pages feature screenshots, CHANGELOG, portable build & Settings tab fix`) — Bumped version to `0.2.0-beta.1` (`package.json`, `src/server/cli.ts`, `installer/eddy.iss`), added `--portable` standalone Windows x64 ZIP mode to `scripts/build-installer.mjs`, fixed `.settings-tabs { flex-shrink: 0; }` vertical clipping in `src/client/styles.css`, captured 6 live high-resolution screenshots of Eddy's main features into `docs/assets/screenshots/`, added interactive Screenshot Showcase Gallery + Lightbox + AI/`Ctrl+K`/Changelog documentation to GitHub Pages (`docs/index.html`, `docs/style.css`), created `CHANGELOG.md` with categorized patch notes & `v0.1.0-beta.1...v0.2.0-beta.1` diff link, updated `README.md`, and published GitHub Release `v0.2.0-beta.1`.
- [x] **`snapshot-39`** (`feat(csharp): Visual Studio 2026-parity Roslyn LSP (auto-detect, Pull Diagnostics, dynamic monorepo .sln/.slnx, unimported namespaces, isIncomplete) and C# Debug upgrades`) — Upgraded `src/server/lspManager.ts`, `src/client/editor/autocomplete.ts`, `src/client/editor/lspClient.ts`, `src/server/debug/launchProfiles.ts`, and `src/server/debug/debugManager.ts` after auditing 34+ real .NET projects in a multi-solution monorepo (`.NET 5/6/8/10`, `.slnx`, multi-project `.sln`, and Legacy `.NET Framework 4.x`): auto-detects Microsoft's official `Microsoft.CodeAnalysis.LanguageServer` (including `BuildHost-net472` for Legacy .NET Framework) from VS Code/Cursor/Antigravity C# extensions and promotes it to primary C# LSP; implements LSP 3.17 Pull Diagnostics (`textDocument/diagnostic`) + `workspace/projectInitializationComplete` + post-restore diagnostics refresh; dynamically resolves & switches the owning `.sln`/`.slnx`/`.csproj` per opened file in monorepos; responds to Roslyn `workspace/configuration` with VS 2026 defaults (unimported namespace completions, reference assembly search, open-file analyzers); fixes truncated completion caching (`isIncomplete: true` when backend slices 300+ DbSet members so CodeMirror re-queries on prefix typing); and upgrades C# Debug to detect `Microsoft.NET.Sdk.Worker`, load `Properties/launchSettings.json` (`ASPNETCORE_ENVIRONMENT`, `ASPNETCORE_URLS`, `commandLineArgs`), resolve multi-TFM/RID/x64 `.dll` paths, and clearly report `.NET Framework 4.x` vs `.NET 5+` debug compatibility.
- [x] **`snapshot-40`** (`feat(debug): add automatic netcoredbg prompt and 1-click installer for .NET projects`) — Added `src/server/debug/netcoredbgInstaller.ts` (`POST /api/debug/install-netcoredbg` + `dotnetProject` detection on `GET /api/debug/adapters`) that downloads and extracts Samsung's official MIT-licensed `netcoredbg` release (with native OS `curl`/PowerShell TLS store fallback for enterprise proxies) directly into `~/.eddy/tools/netcoredbg/`, plus `src/client/debug/NetcoredbgPrompt.ts` (auto-prompts when opening a `.NET` project or `.cs`/`.csproj`/`.sln`/`.slnx` file if `netcoredbg` is missing, with **Install**, **Later**, **Don't ask again**, plus 1-click **Install** button in **Settings → Debug** and Command Palette); verified end-to-end with live `netcoredbg` `3.2.0-1092` installation and real `F5` breakpoints, call stack, local variables, watch expression evaluation, `F10` step-over, and clean `Shift+F5` teardown on sample `.NET 8` Web SDK and `.NET 10` Worker SDK projects.
- [x] **`snapshot-41`** (`feat(git): add Git repository management tab, changed file tree, visual indicators, and 10 grouped operations`) — Built an isolated Git Repository Management plugin (`src/shared/gitTypes.ts`, `src/server/git/`, `src/client/git/`) with a unified 3-tab sidebar switcher (**Explorer | Debug | Git**, `Ctrl+Shift+G`), collapsible changed/created file tree (`Tree | List` + `All | Tracked | Created` filters + Staged & Working Tree sections + syntax-colored Diff viewer modal + Branch switcher/creator + Recent Commits history + Conflict Continue/Skip/Abort banner), full visual Git context across Eddy (**Explorer** colored filenames + `M`/`A`/`U`/`D`/`R`/`!` badges + parent folder dots, **Tab Bar** status badges, **Status Bar** clickable branch/ahead/behind/count pill, and **CodeMirror Git Gutter** added/modified/deleted bars), and all **10 standard Git operations grouped by context** (**Stage & Commit:** Add, Commit, Amend; **Remote Sync:** Pull, Push; **Branch & History:** Merge, Rebase, Squash; **Undo & Recovery:** Reset, Revert) each with descriptive tooltips, full flag/option modals, live command preview, and destructive confirmations; verified E2E across all 10 operations against a real bare remote + local repo and visually in headless Edge.
- [x] **`snapshot-42`** (`fix(git,fs): full monorepo subdirectory tracking, Repo/Folder scope toggle, parent .gitignore inheritance, and branch search`) — Upgraded `GitService`, `FsService`, `GitSidebar`, and `GitOperationModal` so opening any subfolder inside a Git monorepo automatically discovers the parent `.git` repository (`safe.directory` + ancestor fallback), exposes all repository changes with `repoPath` + `workspacePath` + `inWorkspace`, adds a monorepo bar (`Repo (N) | Folder (M)`) with scoped staging (`workspace` vs `repo`) and full diff/stage/unstage/discard support for both subfolder and sibling monorepo files, adds live branch filtering for 1,000+ branch monorepos, and inherits parent `.gitignore` files in `FsService`.
- [x] **`snapshot-43`** (`feat(jira,security): add isolated Jira integration, encrypted AES-256-GCM+DPAPI vault, eddy jira CLI, AI Insights workflow & auto-shutdown`) — Built a 100% isolated Jira plugin (`src/shared/jiraTypes.ts`, `src/server/jira/`, `src/client/jira/`) with `Explorer | Debug | Git | Jira` sidebar (`Ctrl+Shift+J`), rich issue tabs, live `/mypermissions` verification, `eddy jira` CLI, unified encrypted secrets vault (`src/server/secretsVault.ts`: AES-256-GCM + Windows DPAPI / PBKDF2 with automatic v1→v2 migration and `config.json` sanitization), AI Insights & Development workflow creating untracked `.insights/<JIRA_ID>/` folders (`.git/info/exclude`), and automatic graceful server/tray shutdown when closing the last editor window (`--keep-alive` opt-out).
- [x] **`snapshot-44`** (`feat(debug,jira): add .NET Web IIS Express & Local IIS (w3wp.exe) debugging and Jira Original Estimate`) — Added `src/server/debug/iisSupport.ts` with automatic IIS Express + `AspNetCoreModuleV2` detection, temporary `applicationhost.config` generation (dual `localhost`/`127.0.0.1` bindings, In-Process & Out-of-Process), live `w3wp.exe` worker process discovery for Local IIS attach, Launch Profile templates (`+ .NET IIS Express` / `+ .NET IIS (w3wp)`), and Jira Original Estimate / Time Tracking display & editing.
- [x] **`snapshot-45`** / **`v0.3.0-beta.1`** (`feat(ai,jira): interactive Claude Code permissions, customizable workflow prompts, button visibility, Insights approval gate, Log Work & v0.3.0-beta.1 release`) — Upgraded `cliAgent.ts` (`claude` preset) to bidirectional `stream-json` (`--permission-prompt-tool stdio --permission-prompts host`) so every `can_use_tool` request prompts interactively inside Eddy's AI Chat; added customizable Insights & Develop prompt templates with `{{...}}` variables and per-button visibility toggles in Settings → Jira; enforced Insights approval gate (`.insights/<KEY>/.meta.json` checkbox + `eddy jira approve-insights`) before enabling `Desenvolver Task`; added Jira **Log Work** (`POST /api/jira/issue/:key/worklog`, modal, and `eddy jira worklog` gated by `WORK_ON_ISSUES`); bumped version to `0.3.0-beta.1`, captured 3 new feature screenshots, updated `CHANGELOG.md`, `README.md`, `context.md`, and GitHub Pages (`docs/index.html`), and published GitHub Release `v0.3.0-beta.1`.
- [x] **`snapshot-46`** / **`v0.4.0-beta.1`** (`release: v0.4.0-beta.1 — plugin system, Welcome Screen, Activity Bar, Git Diff Tab, guided LSP installer, 6 themes, perf optimizations & multi-page docs`) — Full-Stack External Plugin System (`eddy plugin`, Global/Workspace scopes, inter-plugin dependencies, shared services, UI Extension Slots) + official plugins `eddy-plugin-jira` & `eddy-plugin-jira-github`; Welcome Screen (`eddy` / `eddy shortcut`), multi-workspace switching & Monorepo Project/Solution Switcher; Vertical Activity Bar & Full-Tab Settings (`settings://eddy`); Git Diff Tab (Split/Unified with intra-line diff); Debug Console smart SQL/HTTP noise filters; local capability detector (`environmentCapabilities.ts`), scoped anti-telemetry flags (`privacyEnv.ts`), guided transparent LSP installer (`lspInstaller.ts`: Pyright, `pylsp`, Roslyn VS 2026, `csharp-ls`, `ts-ls`) with resilient failure recovery (`toolInstallFailure.ts`); 2 new MIT-inspired themes (`gloom`, `magic-python` — 6 synchronized themes); client perf optimizations (`EditorPane` async `extractSymbols` + O(1) cache, incremental `TabBar`, Markdown `content-visibility: auto` + adaptive debounce) documented in `docs/PERFORMANCE.md` & `docs/DEPENDENCIES.md`; repository security/privacy governance (`AGENTS.md`, `.githooks/pre-commit`, `check-sensitive-data.mjs`); 8-page GitHub Pages with interactive 6-theme picker and 16 freshly captured clean screenshots; published GitHub Release `v0.4.0-beta.1`.

---

## 6. Ideas & Roadmap for Future Releases

### Planned for Next Release (`v0.5.0-beta.1`) — Windows Wizard Installer (`installer/eddy.iss`)
- [ ] **Install Scope Selection (Current User vs. All Users) & Conditional Admin Elevation (UAC):** Configure `PrivilegesRequired=lowest` + `PrivilegesRequiredOverridesAllowed=dialog` + `DefaultDirName={autopf}\Eddy` so per-user installs require no elevation (`%LOCALAPPDATA%\Programs\Eddy`) while per-machine / protected-path installs automatically request Administrator privileges via UAC (`Program Files\Eddy`).
- [ ] **Custom Installation Directory Wizard Step:** Keep directory selection page explicitly enabled (`DisableDirPage=no`) with scope-aware defaults.
- [ ] **Environment Variable (`PATH`) Checkbox (Scope-Aware):** Add/remove `{app}\bin` in `HKCU\Environment` (current user) or `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment` (all users via `IsAdminInstallMode`).
- [ ] **Windows Explorer Context Menu Integration ("Adicionar Eddy no menu de contexto do Windows Explorer"):** Optional `[Tasks]` checkbox writing `HKA\Software\Classes\*\shell\OpenWithEddy`, `Directory\shell\OpenWithEddy`, and `Directory\Background\shell\OpenWithEddy` (with `assets\eddy.ico` icon and clean `uninsdeletekey` removal on uninstall).
- [ ] **Automated `.exe` Setup Release Build:** Produce `Eddy-<version>-Setup.exe` (via Inno Setup / `ISCC.exe` locally or GitHub Actions `windows-latest`) alongside the portable ZIP.

### Próximas Implementações — Linux, i18n & Ecossistema de Plugins (Game Dev)
- [ ] **Finalizar Hardening Linux (coexistência 100% isolada do Windows):**
  - Adicionar handler `.on('error')` em todas as chamadas `spawn('xdg-open')` (`browser.ts`, `fsService.ts`, `workspaceRegistry.ts`) para evitar crash `ENOENT` em ambientes sem `xdg-utils`.
  - Corrigir/otimizar File Watcher no Linux (`fsService.ts` — `chokidar` / `fs.watch({ recursive: true })` no Node 22+) garantindo disparo imediato de `fs:change`.
  - Unificar seletores nativos Linux (`zenity` + fallback `kdialog`) em helper compartilhado e ocultar templates exclusivos do Windows (`+ .NET IIS Express` / `+ .NET IIS (w3wp)`) na UI quando `platform !== 'win32'`.
- [ ] **Internacionalização (i18n) Completa (`src/client/i18n.ts`):**
  - Expandir dicionários `en` (padrão) e `pt-BR` para 100% dos modais, painéis (Git, Debug, AI Chat, Terminal, Welcome Screen, MergeConflictModal) e plugins oficiais.
- [ ] **Extensão da API de Plugins — `ctx.registerCompletionSource(languageIds, provider)`:**
  - Expor hook no `pluginHost.ts` + `autocomplete.ts` para que plugins externos injetem provedores de autocomplete contextual no CodeMirror 6.
- [ ] **Plugin `eddy-plugin-pygame-preview` (Live Output em Aba):**
  - Executar scripts Pygame com `SDL_VIDEODRIVER=dummy` + shim Python (sem alterar o código do jogo) capturando `pygame.display.flip()`/`update()`.
  - Abrir aba dedicada via `openViewTab` com `<canvas>` HTML5 (30–60 FPS via localhost `127.0.0.1`), controles Run/Stop/FPS e captura interativa de teclado/mouse injetada via `pygame.event.post(...)` (100% multiplataforma Linux/Windows).
- [ ] **Plugin `eddy-plugin-rpgmaker` (RPG Maker MV / MZ — Autocomplete & Live Preview):**
  - Plugin único genérico com detecção automática (`auto`: `Game.rpgproject` + `js/rpg_*.js` para **MV** vs. `game.rmmzproject` + `js/rmmz_*.js` para **MZ**) + seletor manual (`auto` | `MV` | `MZ`) em Configurações.
  - Autocomplete contextual via `registerCompletionSource` (globais `$game*`/`$data*`, diferenças de API MV vs. MZ, snippets de cabeçalho `@param`/`@command`/`@arg` e leitura dinâmica de `data/System.json` / `data/Items.json` para sugerir IDs e nomes reais de switches, variáveis e itens).
  - **Live Preview nativo em aba** via `openViewTab` servindo o projeto HTML5/PixiJS em `<iframe>` (60 FPS, WebGL, áudio e input nativos no Chromium) com hot-reload ao salvar plugins `.js`.

### Backlog / Ideas
- **Minimap (Opt-in):** Lightweight Canvas minimap toggleable in Editor settings.
- **Keyboard Shortcut Customizer:** Remap shortcuts declaratively via `config.keybindings`.
- **Multi-Tab Split Groups:** Independent tab bars per split pane.
- **Markdown External Image Blocker (Opt-in):** Setting to block remote `https://` images inside Markdown Preview for strict air-gapped reading.

---

## Checkpoint — 2026-12-18 (Merge Integrado + Esteira de Testes/Playwright + Jira Imagens)

- **Merge Conflict Resolver integrado ao Git (`src/client/components/MergeConflictModal.ts`, `src/client/git/GitSidebar.ts`, `src/client/git/index.ts`):**
  - Clique em arquivos em conflito (`!`) no painel Git abre direto o Merge lado a lado com checkboxes ordenados (`[#1]`, `[#2]`), preview editável, auto-stage (`git add`) ao aceitar e menu de contexto com o nome real da branch local.
- **Esteira de Testes & Demonstração:**
  - Demonstrações automatizadas com Playwright (`playwright` + Chromium; `tests/e2e/demo-merge.mjs`).
- **Plugin Jira (`plugins/eddy-plugin-jira/`):**
  - Corrigidos dois pontos que impediam renderização de imagens/anexos: leitura do token em `sessionStorage.getItem('eddy_token')` e prefixo correto `/api/plugins/run/jira/...`.
