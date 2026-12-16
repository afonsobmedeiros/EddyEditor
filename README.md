# eddy.

> A lightweight, customizable, reading-first web code editor launched straight from your terminal (`eddy` / `eddy .`).

**[Documentação Multi-Página (GitHub Pages)](https://afonsobmedeiros.github.io/EddyEditor/)** · **[Screenshots & 6 Temas](https://afonsobmedeiros.github.io/EddyEditor/screenshots.html)** · **[Guia de Dependências](./docs/DEPENDENCIES.md)** · **[Benchmark & Limites (Win10 · 8GB · i7 6ª gen)](./docs/PERFORMANCE.md)** · **[Releases & Downloads (`v0.4.0-beta.1`)](https://github.com/afonsobmedeiros/EddyEditor/releases/latest)** · **[Changelog & Diff](./CHANGELOG.md)**

![Eddy — Editor + AI Chat & Agent](./docs/assets/screenshots/01-editor-ai-chat.png)

Inspired by the speed of **Sublime Text**, the clean typography and reading focus of **Zed**, and the familiar ergonomics of **VS Code** — without the heavy Electron footprint.

---

## Highlights

- **Welcome Screen, Multi-Workspace Switching & Clean Auto-Shutdown**: Run `eddy` (or `eddy --welcome`) to open the Welcome Screen with recent workspaces, native **Open Local Folder**, **Clone Git Repository**, and **Desktop Shortcut** (`eddy shortcut`), or run `eddy .` / `eddy MySolution.sln` to jump straight into a folder, file, or `.NET` Solution View. Runs strictly on `127.0.0.1` with an ephemeral session token, dedicated **App window mode** (`mode=app`, default), Windows System Tray icon, and graceful auto-shutdown when the last window closes (`--keep-alive` / `--no-open` to stay running).
- **Monorepo Project & Solution Switcher**: Auto-discovers `.sln`/`.slnx`, `.csproj`, Node, Python, Go, Rust, Java, PHP, Ruby, and C++ projects across parent monorepos with instant switching, pinning, and `.NET` Solution-scoped Explorer views.
- **Reading-First CodeMirror 6 Engine (~380 kB gzipped)**:
  - **6 synchronized themes**: `eddy-dark` (Zed-inspired), `monokai` (Sublime), `vscode-dark` (VS Dark+), `gloom` (inspired by Dayle Rees' MIT Gloom), `magic-python` (inspired by MagicStack's MIT Chromodynamics/MagicPython), and `eddy-light`.
  - **VS Code-style Vertical Activity Bar & Full-Tab Settings (`Ctrl+,`)**: Instant settings search, visual theme cards, dynamic plugin sections, and `Ctrl+S` save.
  - **Sticky Scroll**, **Side-by-Side Split View** (`Ctrl+\`), **Preview Tabs**, Read-Only mode, Zen Reading Mode (`Alt+Z`), code folding, and per-workspace session persistence.
  - **GitHub Flavored Markdown Preview** (`Ctrl+Shift+V` / `Ctrl+Shift+M`): `Code | Split | Preview` with GFM tables, checklists, GitHub Alerts, `highlight.js` + Copy, KaTeX math, Mermaid diagrams (`securityLevel: 'strict'`), footnotes, local workspace images, relative `.md` links, and scroll sync.
  - **Quick Navigation**: Quick Open (`Ctrl+P`), Command Palette (`Ctrl+Shift+P`), Outline / Go to Symbol (`Ctrl+Shift+O`), Go to Line (`Ctrl+G`), and Workspace Search (`Ctrl+Shift+F`).
- **12+ Languages & VS Code-Style Multi-LSP Engine**:
  - **C#** (Microsoft Roslyn LSP with VS 2026 parity, Pull Diagnostics, dynamic monorepo `.sln`/`.slnx` + `csharp-ls`), **Python** (Pyright + `pylsp` + status bar Virtual Environment picker), **JS/TS**, **Java**, **HTML/CSS/JSON**, **XML/XAML/csproj**, **Kivy** (`.kv`), **SQL**, **PowerShell**, **Ruby**, **Markdown**, **YAML**, **Shell**, and **TOML**.
  - **Quick Import (`Ctrl+.`)**, optional auto-import, Signature Help (`Ctrl+Shift+Space`), Hover Docs, Go to Definition (`F12` / `Ctrl+Click`), Diagnostics, and editable **LSP Servers** table.
- **Multi-Instance Integrated Terminal (`Ctrl+'`)**: Powered by `xterm.js` + `@lydell/node-pty` (ConPTY on Windows) with auto-detected shells (`pwsh`, PowerShell, CMD, Git Bash, WSL, Nushell, Bash, Zsh, Fish) and custom profiles.
- **Isolated Plug-and-Play Debug Plugin (`F5` / `Ctrl+Shift+D`)**:
  - **Python** (`debugpy` + TCP attach + reloader subprocesses), **JS/TS** (native Node.js Inspector bridge), **C#/.NET** (`netcoredbg` 1-click installer, `dotnet build`, `launchSettings.json`, **IIS Express**, and **Local IIS `w3wp.exe`** attach), and **Ruby** (`rdbg`).
  - Visual `.eddy/launch.json` editor, conditional breakpoints (`F9`), floating toolbar (`F5`/`F6`/`F10`/`F11`/`Shift+F11`), Variables/Watch/Call Stack/Breakpoints, and **Debug Console + REPL** with smart **SQL/EF** and **HTTP/IIS** noise filters.
- **Native Git Source Control & Split/Unified Diff Tab (`Ctrl+Shift+G`)**:
  - Dedicated **Git** sidebar tab with collapsible changed/created tree (`Tree | List`, `All | Tracked | Created`), full monorepo support (`Repo | Folder`, parent `.gitignore`, instant search across 1,000+ branches), full-tab **Split / Unified Diff Viewer** with intra-line diff and hunk navigation, Explorer/Tab/Status Bar/Gutter indicators, and all **10 grouped Git operations** (Add, Commit, Amend, Pull, Push, Merge, Rebase, Squash, Reset, Revert).
- **Full-Stack Extensible Plugin System (`eddy plugin` & Settings → Plugins)**:
  - Global (`~/.eddy/plugins/<id>`) and Workspace (`<project>/.eddy/plugins/<id>`) plugins via `eddy-plugin.json` (`server.mjs`, `client.js`, `styles.css`, `cli.mjs`), inter-plugin dependencies (`dependencies`), shared services (`provideService`/`getPluginService`), UI Extension Slots, encrypted per-plugin secrets, and CLI/UI installation from local folder, `.zip`/`.eddy-plugin`, Git URL, or scaffold templates (`full` | `ui` | `cli`).
  - **Official Installable Plugins (`plugins/`):**
    - **`eddy-plugin-jira` (`jira`, `Ctrl+Shift+J` / `eddy jira`)**: Jira Server/DC (v2 + PAT) & Cloud (v3 + Basic), `/mypermissions` verification, Inbox Activity Bar badge & configurable polling, Original Estimate & **Log Work**, Git branch linking, and customizable **AI Insights & Develop** workflow (`.insights/<KEY>/` with approval gate).
    - **`eddy-plugin-jira-github` (`jira-github-bridge`, `eddy jira-gh`)**: Dependent plugin injecting **Git & GitHub Intelligence** into Jira issues — task & Sub-Jira branches (1-click checkout), exact Git merge counter, pending PRs, inline **PR Viewer tab**, and `+ Create PR` modal.
- **Isolated AI Chat, Agent & `Ctrl+K` Inline Edit (`Ctrl+L` / `Ctrl+K`)**:
  - Zero-dependency streaming for **Antigravity PRO (`agy acp --stdio`)**, **Claude Code** (bidirectional `stream-json` interactive permission approvals + monorepo `--add-dir`), Gemini CLI, Codex CLI, **Google Gemini API**, **Anthropic Claude API**, and any **OpenAI-Compatible** endpoint (OpenAI, **Ollama**, **LM Studio**, OpenRouter, DeepSeek, Groq).
  - On-demand **⚡ Auto-Import**, `Ask | Agent` tools with colored diff previews & 1-click Undo, collapsible Thinking cards, `Ctrl+V` / drag-drop images, `.eddy/rules.md` / `AGENTS.md` / `CLAUDE.md`, **stdio MCP servers**, effort grouping, slash commands, and floating `Ctrl+K` inline editing preserving `Ctrl+Z`.
- **Unified Encrypted Secrets Vault**: All tokens, API keys, and PATs are encrypted at rest with **AES-256-GCM** + **Windows DPAPI** (or PBKDF2/`0600` on POSIX) in `~/.eddy/secrets.json` — never written in plaintext to `config.json`.

---

## Installation & Usage

### Windows Standalone Release (Recommended)

Download the latest release from [GitHub Releases](https://github.com/afonsobmedeiros/EddyEditor/releases/latest):
- Bundles Node.js runtime (no external Node installation required).
- Available as standalone Portable ZIP (`npm run build:portable`) or Inno Setup installer (`npm run build:installer`, with optional Desktop Shortcut launching the Welcome Screen).

### From Source (Windows / Linux / macOS)

Requires **Node.js 20+**.

```bash
git clone https://github.com/afonsobmedeiros/EddyEditor.git
cd EddyEditor
npm install
npm run build
npm link
```

### CLI Commands & Parameters

```bash
# Open the Welcome Screen (recent workspaces, Open Folder, Clone Git Repo)
eddy
eddy --welcome

# Open current directory, file, or .NET Solution (.sln/.slnx) in App mode (default)
eddy .
eddy ./src/index.ts
eddy ./MySolution.slnx

# Launch modes, browser selection, port & lifecycle
eddy . mode=app                         # Dedicated Chromium --app window (default)
eddy . mode=browser                     # Open in a regular browser tab
eddy . --browser chrome                 # Force browser: default|custom|none|chrome|edge|brave|firefox|<path>
eddy . --browser-exe "C:\...\brave.exe" --user-data-dir "C:\...\eddy-profile"
eddy . --no-open --port 4170            # Start server only (stays alive)
eddy . --keep-alive --no-tray           # Keep server running after window close; hide Windows tray

# Create a Desktop Shortcut opening the Welcome Screen
eddy shortcut

# Manage external plugins (list, info, create, install, remove, enable, disable, secret)
eddy plugin list
eddy plugin install ./plugins/eddy-plugin-jira --scope global
eddy plugin install ./plugins/eddy-plugin-jira-github --scope global
eddy plugin create my-plugin --template full --scope global
eddy plugin secret jira-github-bridge --key githubToken --value "<PAT>"

# Plugin CLIs (when installed)
eddy jira list --mine --open
eddy jira view EDDY-142
eddy jira worklog EDDY-142 --time 2h --comment "Implemented feature"
eddy jira insights EDDY-142
eddy jira approve-insights EDDY-142
eddy jira-gh EDDY-142 --json
```

| CLI Flag / Argument | Default | Description |
|---|---|---|
| `[directory\|file\|.sln]` | *(none → Welcome Screen)* | Target workspace folder, file, or `.NET` solution (`.sln`/`.slnx`). |
| `--welcome` / `--home` | `true` if no target | Opens the Welcome Screen explicitly. |
| `mode=app` / `--mode app` / `--app` | `app` | Opens in a dedicated Chromium `--app` window. |
| `mode=browser` / `--mode browser` / `--no-app` | — | Opens in a regular browser tab. |
| `--port <number>` | `0` (random) | Local TCP port on `127.0.0.1`. |
| `--browser <value>` | `default` | `default`, `custom`, `none`, or browser shortcut (`chrome`, `edge`, `brave`, `firefox`). |
| `--browser-exe <path>` | `""` | Explicit browser executable path (implies `--browser custom`). |
| `--user-data-dir <path>` | `""` | Isolated browser profile directory. |
| `--no-open` | `false` | Starts local server without launching a browser (disables auto-shutdown). |
| `--no-tray` | `false` | Disables the Windows system tray icon. |
| `--keep-alive` | `false` | Keeps the server running after the last editor window closes. |
| `eddy shortcut` | — | Creates a Desktop shortcut opening the Welcome Screen. |
| `eddy plugin <subcmd>` | — | Manages plugins (`list`, `info`, `create`, `install`, `remove`, `enable`, `disable`, `secret`, all supporting `--json`). |
| `-v` / `--version` | — | Prints the installed Eddy version. |
| `-h` / `--help` | — | Prints CLI usage summary. |

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+P` | Quick Open file (or `:line` to jump) |
| `Ctrl+Shift+P` | Command Palette |
| `Ctrl+Shift+O` | Go to Symbol (Outline) |
| `Ctrl+Shift+F` | Search text / regex across workspace |
| `Ctrl+F` | Find / Replace in current file |
| `Ctrl+G` | Go to Line |
| `Ctrl+\` | Toggle Split Editor View (side-by-side) |
| `Ctrl+Shift+V` | Toggle GitHub Markdown Preview |
| `Ctrl+Shift+M` | Toggle Side-by-Side Markdown Split Preview |
| `F12` / `Ctrl+Click` | Go to Definition (LSP) |
| `Ctrl+.` | Quick Fix / Interactive Auto-Import (LSP) |
| `Ctrl+Shift+Space` | Signature Help (parameter hints) |
| `Ctrl+Space` | Trigger Autocomplete |
| `Ctrl+S` | Save current file (or save Settings when Settings tab is active) |
| `Ctrl+B` | Toggle Sidebar |
| `Ctrl+'` | Toggle Terminal panel |
| `Ctrl+L` | Toggle AI Chat & Agent panel (auto-attaches selection) |
| `Ctrl+K` | AI Inline Edit on selection or cursor (diff preview + native `Ctrl+Z`) |
| `Ctrl+Shift+E` | Switch sidebar to Explorer tab |
| `Ctrl+Shift+D` | Toggle Run & Debug sidebar tab |
| `Ctrl+Shift+G` | Toggle Git Source Control sidebar tab |
| `Ctrl+Shift+J` | Toggle Jira sidebar tab *(requires `eddy-plugin-jira` plugin)* |
| `F5` / `F6` / `Shift+F5` | Start or Continue Debug · Pause Debug · Stop Debug |
| `Ctrl+Shift+F5` | Restart Debug session |
| `F9` | Toggle Breakpoint on current line |
| `F10` / `F11` / `Shift+F11` | Step Over · Step Into · Step Out |
| `Alt+Z` | Toggle Zen reading mode |
| `Alt+W` | Close active tab |
| `Ctrl+,` | Open Full-Tab Settings (Editor, Autocomplete, LSP, Debug, AI Chat, Plugins, Browser, Terminal, Raw JSON) |

---

## Configuration & Environment Variables

Settings can be edited directly via the full-tab **Settings view (`Ctrl+,`)** or manually in:
- **Global**: `~/.eddy/config.json`
- **Per-workspace override**: `<workspace>/.eddy/config.json`

| Environment Variable | Scope | Purpose |
|---|---|---|
| `EDDY_HOME_DIR` | Core / Vault / Plugins | Overrides default `~/.eddy` directory. |
| `EDDY_VAULT_DISABLE_DPAPI` | Secrets Vault (Windows) | Set to `1` to bypass Windows DPAPI and use PBKDF2 + AES-256-GCM. |
| `EDDY_WORKSPACE` | Integrated Terminal *(injected)* | Automatically set to the active workspace absolute path in every terminal. |
| `JIRA_TOKEN`, `EDDY_JIRA_TOKEN`, `JIRA_PAT` | Plugin `jira` | Fallback Jira token if none is stored in the encrypted vault. |
| `GEMINI_API_KEY`, `GOOGLE_API_KEY` | AI Chat | Fallback API key for Google Gemini. |
| `ANTHROPIC_API_KEY` | AI Chat | Fallback API key for Anthropic Claude. |
| `OPENAI_API_KEY` | AI Chat | Fallback API key for OpenAI-compatible providers. |

---

## Privacidade e Uso de Dados (Privacy & Data Usage)

**O EddyEditor não realiza qualquer coleta de dados para nenhum fim.**

- **Zero telemetria própria:** O núcleo do Eddy (servidor local, frontend, CLI, plugins oficiais e site no GitHub Pages) não possui SDKs de analytics, telemetria de uso, crash reporters, cookies, Google Fonts, CDNs ou checagem automática de atualizações.
- **100% Local-First:** O servidor vincula-se estritamente a `127.0.0.1` com token efêmero de sessão. Ações externas como *AI Auto-Import* e o instalador de `netcoredbg` só ocorrem mediante ação explícita do usuário.
- **Cofre Criptografado:** Tokens, PATs e chaves de API nunca são gravados em texto puro no `config.json` — ficam criptografados em `~/.eddy/secrets.json` (AES-256-GCM + Windows DPAPI / PBKDF2).
- **Opt-Out Automático para Ferramentas Terceiras:** O Eddy passa `--telemetryLevel=off` ao Microsoft Roslyn LSP, descarta eventos internos `telemetry` do `debugpy` e, com `privacy.disableThirdPartyTelemetry: true` (padrão), injeta `DO_NOT_TRACK=1`, `DOTNET_CLI_TELEMETRY_OPTOUT=1`, `POWERSHELL_TELEMETRY_OPTOUT=1`, `GH_TELEMETRY=false`, `GH_NO_UPDATE_NOTIFIER=1` e `GEMINI_TELEMETRY_ENABLED=false` em subprocessos terceiros (além de opção opt-in `privacy.disableAiCliTelemetry` para CLIs de IA externos).
- **Tecnologias Terceiras a Critério do Usuário:** Qualquer coleta ou envio de dados externos que venha a ocorrer decorre exclusivamente de tecnologias terceiras instaladas ou configuradas pelo próprio usuário (servidores LSP/SDKs, provedores/CLIs de IA em nuvem, instâncias Jira/GitHub ou o navegador hospedeiro). Para operação 100% offline/open source sem coleta, utilize **Ollama / LM Studio** (ou `ai.enabled: false`), **`csharp-ls` / `basedpyright` / `pylsp`** e **Ungoogled Chromium** ou **Firefox** via `browser.customExecutable`.

---

## Contributing & Security Checks

Before committing any changes to this repository, follow [AGENTS.md](./AGENTS.md) and enable the pre-commit security hook:

```bash
npm run hooks:install
npm run check:security
```

See [`docs/DEPENDENCIES.md`](./docs/DEPENDENCIES.md) for the complete dependency matrix and [`context.md`](./context.md) for the full architecture, REST/WebSocket API reference, and Git rollback snapshot index.
