# eddy.

> Um editor de código web leve, personalizável e focado em leitura, iniciado diretamente do seu terminal (`eddy` / `eddy .`).

**[Documentação Multi-Página (GitHub Pages)](https://afonsobmedeiros.github.io/EddyEditor/)** · **[Screenshots & 6 Temas](https://afonsobmedeiros.github.io/EddyEditor/screenshots.html)** · **[Guia de Dependências](./docs/DEPENDENCIES.md)** · **[Benchmark & Limites (Win10 · 8GB · i7 6ª gen)](./docs/PERFORMANCE.md)** · **[Releases & Downloads](https://github.com/afonsobmedeiros/EddyEditor/releases/latest)** · **[Changelog & Diff](./CHANGELOG.md)**

![Eddy — Editor + AI Chat & Agent](./docs/assets/screenshots/01-editor-ai-chat.png)

Inspirado na velocidade do **Sublime Text**, na tipografia limpa e foco em leitura do **Zed**, e na ergonomia familiar do **VS Code** — sem o peso do Electron.

---

## Destaques

- **Tela Inicial (Welcome Screen), Troca Multi-Workspace e Encerramento Automático:** Execute `eddy` (ou `eddy --welcome`) para abrir a tela inicial com workspaces recentes, **Abrir Pasta Local**, **Clonar Repositório Git** e **Atalho na Área de Trabalho** (`eddy shortcut`), ou execute `eddy .` / `eddy MinhaSolution.sln` para abrir diretamente uma pasta, arquivo ou `.NET` Solution View. Roda estritamente em `127.0.0.1` com token efêmero de sessão, janela dedicada em **modo App** (`mode=app`, padrão), ícone na bandeja do Windows e encerramento automático ao fechar a última janela (`--keep-alive` / `--no-open` para manter ativo).
- **Seletor de Projetos e Solutions em Monorepos:** Descobre automaticamente `.sln`/`.slnx`, `.csproj`, Node, Python, Go, Rust, Java, PHP, Ruby e C++ em monorepos com troca instantânea, fixação de favoritos e visualização escopada por Solution `.NET`.
- **Motor CodeMirror 6 Focado em Leitura (~380 kB gzipped):**
  - **6 temas sincronizados:** `eddy-dark`, `monokai`, `vscode-dark`, `gloom`, `magic-python` e `eddy-light`.
  - **Idioma configurável na interface:** Padrão em **Inglês (`en`)**, com troca direta para **Português (`pt-BR`)** em **Configurações → Editor**.
  - **Activity Bar Vertical e Configurações em Aba Completa (`Ctrl+,`):** Busca instantânea, cards visuais de temas, seções dinâmicas de plugins e salvamento via `Ctrl+S`.
  - **Sticky Scroll**, **Visualização Dividida lado a lado** (`Ctrl+\`), **Abas de Preview**, modo Somente Leitura, Modo Zen (`Alt+Z`), dobramento de código e persistência de sessão por workspace.
  - **Preview de GitHub Flavored Markdown** (`Ctrl+Shift+V` / `Ctrl+Shift+M`): modos `Code | Split | Preview` com tabelas GFM, checklists, GitHub Alerts, `highlight.js` + Copiar, matemática KaTeX, diagramas Mermaid (`securityLevel: 'strict'`), imagens locais, links `.md` relativos e sincronização de rolagem.
  - **Navegação Rápida:** Abertura Rápida (`Ctrl+P`), Paleta de Comandos (`Ctrl+Shift+P`), Outline / Ir para Símbolo (`Ctrl+Shift+O`), Ir para Linha (`Ctrl+G`) e Busca no Workspace (`Ctrl+Shift+F`).
- **12+ Linguagens e Motor Multi-LSP estilo VS Code:**
  - **C#** (Microsoft Roslyn LSP com paridade VS 2026, Pull Diagnostics, `.sln`/`.slnx` dinâmico + `csharp-ls`), **Python** (Pyright + `pylsp` + seletor de Virtualenv na Status Bar), **JS/TS**, **Java**, **HTML/CSS/JSON**, **XML/XAML/csproj**, **Kivy** (`.kv`), **SQL**, **PowerShell**, **Ruby**, **Markdown**, **YAML**, **Shell** e **TOML**.
  - **Quick Import (`Ctrl+.`)**, Signature Help (`Ctrl+Shift+Space`), Hover Docs, Ir para Definição (`F12` / `Ctrl+Clique`), Diagnósticos e instalação guiada de LSPs.
- **Terminal Integrado Multi-Instância e Dockável (`Ctrl+'`):** Baseado em `xterm.js` + `@lydell/node-pty` (ConPTY no Windows e PTY POSIX no Linux/macOS), encaixável em qualquer lado da tela, com detecção automática de shells (`pwsh`, PowerShell, CMD, Git Bash, WSL, Nushell, Bash, Zsh, Fish) e perfis customizados.
- **Plugin Isolado de Depuração Plug-and-Play (`F5` / `Ctrl+Shift+D`):**
  - **Python** (`debugpy` + attach TCP + subprocessos de reloader), **JS/TS** (bridge nativo Node.js Inspector), **C#/.NET** (instalador 1-clique do `netcoredbg`, `dotnet build`, `launchSettings.json`, **IIS Express** e attach em **Local IIS `w3wp.exe`** no Windows) e **Ruby** (`rdbg`).
  - Editor visual `.eddy/launch.json`, breakpoints condicionais (`F9`), barra flutuante (`F5`/`F6`/`F10`/`F11`/`Shift+F11`), Variáveis/Watch/Call Stack/Breakpoints e **Debug Console + REPL** com filtros inteligentes de ruído **SQL/EF** e **HTTP/IIS**.
- **Controle de Versão Git Nativo, Diff Split/Unified e Resolvedor Visual de Merge (`Ctrl+Shift+G`):**
  - Aba dedicada **Git** na sidebar com árvore/lista de arquivos alterados e criados, suporte completo a monorepos (`Repo | Folder`, herança de `.gitignore` pai, busca em 1.000+ branches), aba dedicada de **Diff Split / Unified**, ferramenta visual de **Merge de Conflitos** e todas as **10 operações Git agrupadas** (Add, Commit, Amend, Pull, Push, Merge, Rebase, Squash, Reset, Revert).
- **Visualizador de Mídia e Cliente HTTP Integrado:**
  - Visualizador nativo de imagens e player de vídeo (`Range` `206 Partial Content`) e suporte nativo a arquivos `.http` / `.rest`.
- **Sistema Full-Stack de Plugins Externos (`eddy plugin` e Configurações → Plugins):**
  - Plugins globais (`~/.eddy/plugins/<id>`) e de workspace (`<projeto>/.eddy/plugins/<id>`) com dependências inter-plugin, serviços compartilhados, UI Extension Slots, segredos criptografados e instalação via pasta local, `.zip`/`.eddy-plugin`, URL Git ou templates (`full` | `ui` | `cli`).
  - **Plugins Oficiais (`plugins/`):** `eddy-plugin-jira` (`jira`) e `eddy-plugin-jira-github` (`jira-github-bridge`).
- **AI Chat, Agente e Edição Inline `Ctrl+K` (`Ctrl+L` / `Ctrl+K`):**
  - Streaming sem dependências extras para **Antigravity PRO (`agy acp --stdio`)**, **Claude Code**, Gemini CLI, Codex CLI, **Google Gemini API**, **Anthropic Claude API** e qualquer endpoint **OpenAI-Compatible** (OpenAI, **Ollama**, **LM Studio**, OpenRouter, DeepSeek, Groq).
  - **⚡ Auto-Import**, modos `Ask | Agent` com preview de diff e Undo em 1 clique, cards colapsáveis de Thinking, imagens via `Ctrl+V`/arrastar, `.eddy/rules.md` / `AGENTS.md` / `CLAUDE.md`, servidores **MCP stdio** e edição inline flutuante (`Ctrl+K`) preservando `Ctrl+Z`.
- **Cofre Unificado de Segredos Criptografado:** Todos os tokens, API keys e PATs são armazenados criptografados com **AES-256-GCM** + **Windows DPAPI** (ou Secret Service / PBKDF2 `0600` no Linux/macOS) em `~/.eddy/secrets.json` — nunca gravados em texto puro no `config.json`.

---

## Instalação e Uso

### Pacotes Prontos (Windows & Linux)

Baixe a versão mais recente em [GitHub Releases](https://github.com/afonsobmedeiros/EddyEditor/releases/latest):
- **Windows:** Instalador Wizard (`Eddy-Setup-<versão>.exe`) ou ZIP Portátil (`Eddy-<versão>-Windows-x64-Portable.zip`) com Node.js embutido.
- **Linux (Ubuntu / Debian):** Pacote `.deb` autocontido (`eddy_<versão>_amd64.deb`) com Node.js embutido, comando `/usr/bin/eddy` e integração `.desktop`.

### A partir do Código-Fonte (Windows / Linux / macOS)

Requer **Node.js 20+**.

```bash
git clone https://github.com/afonsobmedeiros/EddyEditor.git
cd EddyEditor
npm install
npm run build
npm link
```

### Comandos e Parâmetros da CLI

```bash
# Abrir a Tela Inicial (workspaces recentes, Abrir Pasta, Clonar Repo Git)
eddy
eddy --welcome

# Abrir pasta atual, arquivo ou Solution .NET (.sln/.slnx) em modo App (padrão)
eddy .
eddy ./src/index.ts
eddy ./MinhaSolution.slnx

# Modos de janela, navegador, porta e ciclo de vida
eddy . mode=app                         # Janela dedicada Chromium --app (padrão)
eddy . mode=browser                     # Abrir em aba normal do navegador
eddy . --browser chrome                 # Forçar navegador: default|custom|none|chrome|edge|brave|firefox|<caminho>
eddy . --no-open --port 4170            # Iniciar apenas o servidor (permanece ativo)
eddy . --keep-alive --no-tray           # Manter servidor ativo após fechar janela; ocultar bandeja no Windows

# Criar atalho na Área de Trabalho abrindo a Tela Inicial
eddy shortcut

# Gerenciar plugins externos
eddy plugin list
eddy plugin install ./plugins/eddy-plugin-jira --scope global
eddy plugin install ./plugins/eddy-plugin-jira-github --scope global
eddy plugin create meu-plugin --template full --scope global
```

---

## Atalhos de Teclado

| Atalho | Ação |
|---|---|
| `Ctrl+P` | Abertura Rápida de arquivo (ou `:linha` para ir à linha) |
| `Ctrl+Shift+P` | Paleta de Comandos |
| `Ctrl+Shift+O` | Ir para Símbolo (Outline) |
| `Ctrl+Shift+F` | Buscar texto / regex no workspace |
| `Ctrl+F` | Localizar / Substituir no arquivo atual |
| `Ctrl+G` | Ir para Linha |
| `Ctrl+\` | Alternar Visualização Dividida (lado a lado) |
| `Ctrl+Shift+V` | Alternar Preview de Markdown |
| `Ctrl+Shift+M` | Alternar Preview Dividido de Markdown |
| `F12` / `Ctrl+Clique` | Ir para Definição (LSP) |
| `Ctrl+.` | Quick Fix / Auto-Import Interativo (LSP) |
| `Ctrl+Shift+Space` | Signature Help (dicas de parâmetros) |
| `Ctrl+Space` | Acionar Autocomplete |
| `Ctrl+S` | Salvar arquivo atual (ou salvar Configurações) |
| `Ctrl+B` | Mostrar/Ocultar Barra Lateral |
| `Ctrl+'` | Mostrar/Ocultar Terminal |
| `Ctrl+L` | Mostrar/Ocultar Painel de AI Chat (anexa seleção automaticamente) |
| `Ctrl+K` | Edição Inline com IA na seleção ou cursor |
| `Ctrl+Shift+E` | Alternar barra lateral para Explorador |
| `Ctrl+Shift+D` | Alternar barra lateral para Depuração |
| `Ctrl+Shift+G` | Alternar barra lateral para Git |
| `Ctrl+Shift+J` | Alternar barra lateral para Jira *(requer plugin `jira`)* |
| `F5` / `F6` / `Shift+F5` | Iniciar/Continuar · Pausar · Parar Depuração |
| `Ctrl+Shift+F5` | Reiniciar sessão de Depuração |
| `F9` | Alternar Breakpoint na linha atual |
| `F10` / `F11` / `Shift+F11` | Step Over · Step Into · Step Out |
| `Alt+Z` | Alternar Modo Zen |
| `Alt+W` | Fechar aba ativa |
| `Ctrl+,` | Abrir Configurações (`settings://eddy`) |

---

## Privacidade e Uso de Dados

**O EddyEditor não realiza qualquer coleta de dados para nenhum fim.**

- **Zero telemetria própria:** O núcleo do Eddy (servidor local, frontend, CLI, plugins oficiais e site no GitHub Pages) não possui SDKs de analytics, telemetria de uso, crash reporters, cookies, Google Fonts ou CDNs.
- **Atualizações transparentes e controláveis (`updates.*`):** A atualização automática na abertura (`updates.autoUpdate`) vem **desativada por padrão** (opt-in). As verificações de versão consultam exclusivamente a API pública de Releases publicados do GitHub (sem envio de dados do usuário) e podem ser desativadas completamente com `updates.checkEnabled: false`.
- **100% Local-First:** O servidor vincula-se estritamente a `127.0.0.1` com token efêmero de sessão.
- **Cofre Criptografado:** Tokens, PATs e chaves de API ficam criptografados em `~/.eddy/secrets.json` (AES-256-GCM + Windows DPAPI / Secret Service / PBKDF2).
- **Opt-Out Automático para Ferramentas Terceiras:** Com `privacy.disableThirdPartyTelemetry: true` (padrão), o Eddy propaga variáveis de opt-out (`DO_NOT_TRACK=1`, `DOTNET_CLI_TELEMETRY_OPTOUT=1`, `POWERSHELL_TELEMETRY_OPTOUT=1`, `GH_TELEMETRY=false`, etc.) aos subprocessos terceiros.

---

## Contribuição e Validação de Segurança

Antes de realizar qualquer commit neste repositório, siga [AGENTS.md](./AGENTS.md) e ative o hook de pré-commit:

```bash
npm run hooks:install
npm run check:security
```

Consulte [`docs/DEPENDENCIES.md`](./docs/DEPENDENCIES.md) para a matriz completa de dependências e [`context.md`](./context.md) para a referência arquitetural completa.
