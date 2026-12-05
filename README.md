# eddy.

> A lightweight, customizable, reading-first web code editor launched straight from your terminal (`eddy .`).

**[Documentação & Landing Page (GitHub Pages)](https://afonsobmedeiros.github.io/EddyEditor/)** · **[Download Windows Installer (`v0.1.0-beta.1`)](https://github.com/afonsobmedeiros/EddyEditor/releases/latest)**

Inspired by the speed of **Sublime Text**, the clean typography and reading focus of **Zed**, and the familiar ergonomics of **VS Code** — without the heavy Electron footprint.

---

## Highlights

- **One-Command Launch (`eddy .`)**: Starts a localhost-only (`127.0.0.1`) server with an ephemeral session token and opens directly in dedicated **App window mode** (`mode=app`, default) with a **Windows System Tray icon**. Pass `mode=browser` anytime to open in a regular browser tab.
- **Configurable Browser Mode**: Use your OS Chromium browser in `--app` mode by default, switch to `mode=browser`, or target a specific executable (`chrome`, `edge`, `brave`, `firefox`, or custom path) with isolated `userDataDir`.
- **Reading-First CodeMirror 6 Engine (~380 kB gzipped)**:
  - **4 synchronized themes**: `eddy-dark` (Zed-inspired), `monokai` (Sublime), `vscode-dark` (VS Dark+), and `eddy-light`.
  - **Sticky Scroll** pinning enclosing classes/functions/Kivy rules at the top while scrolling.
  - **Side-by-Side Split View** (`Ctrl+\`) with draggable divider and live cross-pane sync.
  - **GitHub Flavored Markdown Preview** (`Ctrl+Shift+V` / `Ctrl+Shift+M`): `Code | Split | Preview` modes with GFM tables, task lists, GitHub Alerts (`[!NOTE]`/`[!TIP]`/`[!IMPORTANT]`/`[!WARNING]`/`[!CAUTION]`), syntax-highlighted code blocks with Copy button, KaTeX math, Mermaid diagrams, footnotes, local workspace images, relative `.md` link navigation, and live scroll sync (lazy-loaded on demand).
  - **Preview Tabs**, Read-Only mode, Zen Reading Mode (`Alt+Z`), code folding, and workspace session persistence.
  - **Quick Navigation**: Quick Open (`Ctrl+P`), Command Palette (`Ctrl+Shift+P`), Outline / Go to Symbol (`Ctrl+Shift+O`), Go to Line (`Ctrl+G`), and Workspace Search (`Ctrl+Shift+F`).
- **12+ Languages Out of the Box**:
  - **C#**, **Python**, **JavaScript**, **TypeScript**, **Java**, **CSS/SCSS**, **HTML**, **XML & derivatives** (`.xml`, `.csproj`, `.xaml`, `.svg`), **Kivy** (`.kv` custom parser), **SQL**, **JSON**, **PowerShell** (`.ps1`, `.psm1`, `.psd1`), plus Markdown, YAML, Shell, and TOML.
- **VS Code-Style IntelliSense & Multi-LSP Engine**:
  - **Zero-Config Auto-Activation (`mode: "auto"`)**: Automatically detects installed LSP servers, `.sln`/`.csproj` (C#), and `.venv`/`venv` (Python) with zero manual project setup.
  - **Rich Symbol Popup**: Displays real symbol categories (`Class`, `Interface`, `Method`, `Function`, `Property`, `Field`, `Variable`, `Enum`, `Module`, `Keyword`, `Snippet`) with colored badges, type signatures, and lazy documentation (`completionItem/resolve`) — no noisy `"word"` or generic `"LSP"` labels.
  - **Interactive Quick Import (`Ctrl+.`) + Configurable Auto-Import**: Press `Ctrl+.` to choose imports/usings (e.g. `using System.Text;`) from a floating tooltip, or enable automatic auto-import on completion accept in Settings.
  - **Signature Help** (`(` / `,` / `Ctrl+Shift+Space`), **Hover Docs**, **Go to Definition (`F12` / `Ctrl+Click`)**, **Diagnostics**, and a live **Status Bar** indexing indicator.
  - **Dedicated `LSP Servers` Tab & Per-Language Combobox**: Manage installed LSP paths in an editable table (`+ Add Row`) and switch freely between multiple servers per language (e.g. **Microsoft Roslyn LSP** vs **`csharp-ls`** for C#; **Microsoft Pyright** vs **`pylsp`** for Python).
  - **Python Virtual Environment Picker (Status Bar)**: Click the bottom status bar Python indicator to auto-discover `.venv` / Poetry / Conda / Pipenv / Pyenv / System environments, type a custom path, or browse your computer natively — automatically syncing Pyright/`pylsp` and new integrated terminals.
- **Multi-Instance Integrated Terminal**:
  - Docked resizable panel (`Ctrl+'`) powered by `xterm.js` + `@lydell/node-pty` (ConPTY on Windows).
  - Auto-detects installed shells (PowerShell 7, Windows PowerShell, CMD, Git Bash, WSL, Nushell, Bash, Zsh, Fish) + custom profiles, allowing multiple concurrent terminal instances.
- **Isolated Plug-and-Play Debug Plugin (`F5` / `Ctrl+Shift+D`)**:
  - **Plug & Play out of the box** for **Python** (`debugpy` using selected venv), **JavaScript & TypeScript** (built-in native Node.js Inspector bridge), **C# / .NET** (`netcoredbg` with automatic `dotnet build`), and **Ruby** (`rdbg`).
  - **Visual Studio-style Configurability**: Visual Launch Profiles editor + `.eddy/launch.json` (args, env/`.env`, `cwd`, `preLaunchTask`, `launch`/`attach` port & PID, `stopOnEntry`, `justMyCode`), plus an editable **Debug Adapters** table in Settings.
  - **Complete Debugging UX**: Breakpoint gutter (`F9` + right-click conditional breakpoints), paused-line highlight, hover variable inspection, Run & Debug sidebar (`Variables`, `Watch`, `Call Stack`, `Breakpoints`), floating control toolbar (`F5`/`F10`/`F11`/`Shift+F11`), and Debug Console + interactive REPL.
  - **100% Isolated & Easily Removable**: Master kill-switch (`debug.enabled` in Settings) disables everything instantly, and all code lives cleanly inside `src/server/debug/` + `src/client/debug/`.

---

## Installation & Usage

### Windows Installer (Recommended — Standalone)

Download **`Eddy-0.1.0-beta.1-Setup.exe`** from the [GitHub Releases](https://github.com/afonsobmedeiros/EddyEditor/releases/latest) page:
- Bundles Node.js runtime (no external Node installation required).
- Option to add `eddy` to your user `PATH` (enabled by default).
- Does **not** create a Desktop shortcut.
- Shows the Eddy icon in the Windows notification area (system tray) while running.

### From Source (Windows / Linux / macOS)

Requires **Node.js 20+**.

```bash
git clone https://github.com/afonsobmedeiros/EddyEditor.git
cd EddyEditor
npm install
npm run build
npm link
```

Then run `eddy` from any project directory:

```bash
# Open the current directory in App window mode (default)
eddy .

# Explicitly open in App mode
eddy . mode=app

# Open in a regular browser tab
eddy . mode=browser

# Open a specific file directly
eddy ./src/index.ts

# Ignore default browser and open Chrome in App mode
eddy . --browser chrome

# Start server without opening a browser
eddy . --no-open --port 4170
```

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+P` | Quick Open file (or `:line` to jump) |
| `Ctrl+Shift+P` | Command Palette |
| `Ctrl+Shift+O` | Go to Symbol (Outline) |
| `Ctrl+Shift+F` | Search text / regex across workspace |
| `Ctrl+G` | Go to Line |
| `Ctrl+\` | Toggle Split Editor View (side-by-side) |
| `Ctrl+Shift+V` | Toggle GitHub Markdown Preview |
| `Ctrl+Shift+M` | Toggle Side-by-Side Markdown Split Preview |
| `F12` / `Ctrl+Click` | Go to Definition (LSP) |
| `Ctrl+.` | Quick Fix / Interactive Auto-Import (LSP) |
| `Ctrl+Shift+Space` | Signature Help (parameter hints) |
| `Ctrl+Space` | Trigger Autocomplete |
| `Ctrl+S` | Save current file |
| `Ctrl+B` | Toggle Explorer sidebar |
| `Ctrl+'` | Toggle Terminal panel |
| `Ctrl+Shift+D` | Toggle Run & Debug sidebar |
| `F5` / `Shift+F5` | Start / Continue Debug · Stop Debug |
| `F9` | Toggle Breakpoint on current line |
| `F10` / `F11` / `Shift+F11` | Step Over · Step Into · Step Out |
| `Alt+Z` | Toggle Zen reading mode |
| `Alt+W` | Close active tab |
| `Ctrl+,` | Open Settings (Editor, Autocomplete/LSP, Browser, Terminal, Raw JSON) |

---

## Configuration

Settings can be edited directly via the in-app **Settings Modal (`Ctrl+,`)** or manually in:
- **Global**: `~/.eddy/config.json`
- **Per-workspace override**: `<workspace>/.eddy/config.json`

See [`context.md`](./context.md) for the full architecture, REST/WebSocket API reference, configuration schema, and Git rollback snapshot index.
