# Guia de Dependências por Funcionalidade — Eddy Editor

Este documento lista **todas as dependências externas, runtimes, binários de sistema, credenciais e permissões** necessárias para cada funcionalidade do **Eddy Editor** (nativas e plugins instaláveis), indicando o que é obrigatório, o que é opcional e qual o comportamento de fallback quando alguma dependência não está instalada.

> **Resumo rápido:** Para editar arquivos e usar o terminal, o Eddy precisa apenas de **Node.js 20+** (ou o executável portátil) e um **navegador Chromium/moderno**. Todas as demais integrações são **opcionais e modulares**.

---

## 1. Núcleo do Editor (Obrigatório)

| Recurso | Dependência | Obrigatória? | Detalhes / Fallback |
|---|---|---|---|
| **Servidor Local & CLI (`eddy`)** | **Node.js `>= 20`** (recomendado **22+**) | Sim (exceto pacote portátil) | O pacote Windows Portable já embute `node.exe`. |
| **Interface Gráfica (App Mode)** | Navegador Chromium (**Edge**, **Chrome**, **Brave** ou **Ungoogled Chromium**) | Recomendado | Usa `--app` para abrir janela dedicada sem barra de endereço. Fallback: qualquer navegador padrão (`mode=browser`, inclusive Firefox). |
| **Ícone na Bandeja (Windows Tray)** | **Windows PowerShell (`powershell.exe`)** | Opcional (Windows) | Nativo no Windows. Pode ser desativado com `--no-tray`. |
| **Abrir Pasta no Explorador** | `explorer.exe` (Win) / `open` (macOS) / `xdg-open` (Linux) | Nativo do SO | Usado em *Open Containing Folder* e botão *Reveal*. |
| **Cofre Criptografado de Segredos** | **Windows DPAPI** via `powershell.exe` (Win) ou PBKDF2 + arquivo `0600` (Linux/macOS) | Nativo do SO | Armazena tokens, PATs e API keys criptografados com **AES-256-GCM** em `~/.eddy/secrets.json`. Pode usar fallback PBKDF2 no Windows via `EDDY_VAULT_DISABLE_DPAPI=1`. |
| **Welcome Screen: Clone Git & Desktop Shortcut** | **`git`** no `PATH` (para *Clone Repository*), `powershell.exe`/`osascript`/`zenity` (seletor nativo de pasta) e **`wscript.exe`** (Windows, para `bin/eddy-welcome.vbs` via `eddy shortcut`) | Opcional | Sem `git`, *Open Local Folder* e *Recent Workspaces* continuam funcionando normalmente. |

---

## 2. Terminal Integrado (Nativo)

| Recurso | Dependência | Obrigatória? | Detalhes / Fallback |
|---|---|---|---|
| **PTY Emulado** | `@lydell/node-pty` (embutido no Eddy) | Embutida | Usa **ConPTY** no Windows 10/11 e PTY POSIX em Linux/macOS. |
| **Shells Auto-Detectados** | Qualquer shell instalado (`pwsh`, `powershell.exe`, `cmd.exe`, `Git Bash`, `wsl.exe`, `nu`, `bash`, `zsh`, `fish`) | Ao menos 1 shell do SO | Detectados automaticamente; perfis customizados configuráveis em **Settings → Terminal**. |

---

## 3. Git Source Control (Nativo / Padrão)

> **Importante:** O gerenciamento de código **Git é 100% nativo** no Eddy e funciona de forma **totalmente independente** dos plugins `jira` e `jira-github-bridge`.

| Recurso | Dependência | Obrigatória? | Detalhes / Fallback |
|---|---|---|---|
| **Aba Git (`Ctrl+Shift+G`), Diff, Gutter, Monorepo, 10 Operações (Add, Commit, Amend, Pull, Push, Merge, Rebase, Squash, Reset, Revert)** | **`git`** no `PATH` (`git --version`) | Sim (para recursos Git) | Se `git` não estiver instalado ou a pasta não for repositório Git, a aba exibe aviso amigável sem afetar o restante do editor. |
| **Pull / Push em repositórios remotos** | Credenciais Git já configuradas no SO (Git Credential Manager, chave SSH ou credential helper) | Somente para operações remotas | O Eddy reutiliza a autenticação nativa do seu `git` local. |

---

## 4. IntelliSense & LSP (Nativo, Sob Demanda)

O Eddy funciona sem LSP (usando syntax highlight + autocomplete básico). Para diagnósticos em tempo real, *Go to Definition (`F12`)*, *Hover*, *Quick Import (`Ctrl+`.)* e *Signature Help*, o Eddy oferece **instalação guiada transparente** (exibindo pacotes, destino `~/.eddy/tools/lsp/`, pré-requisitos e comando exato antes de instalar, com recuperação estruturada caso algum download esteja indisponível + busca assistida por IA condicional se houver CLI de agente configurado) para os **3 ecossistemas principais** — e permite configuração manual para as demais linguagens em **Settings → LSP Servers**:

| Linguagem | Servidor LSP | Instalação Guiada no Eddy | Comando / Requisito | Observações |
|---|---|---|---|---|
| **C# / .NET** (padrão) | **Microsoft Roslyn LSP** *(Visual Studio 2026)* | **Sim** (`~/.eddy/tools/lsp/roslyn`) | `.NET SDK` (`dotnet tool install --tool-path ~/.eddy/tools/lsp/roslyn roslyn-language-server --prerelease`) | Também auto-detectado da extensão C# do VS Code/Cursor/Antigravity; executado com `--telemetryLevel=off`. |
| **C# / .NET** (alternativo) | **csharp-ls** *(MIT Open Source)* | **Sim** (`~/.eddy/tools/lsp/csharp-ls`) | `.NET SDK` (`dotnet tool install --tool-path ~/.eddy/tools/lsp/csharp-ls csharp-ls`) | Alternativa leve MIT ao Roslyn; requer `.NET SDK`. |
| **Python** (padrão) | **Pyright** *(motor open source do VS Code / Pylance)* | **Sim** (`~/.eddy/tools/lsp/pyright`) | `npm` ou `Python 3 + pip` (`pyright`) | Sincroniza automaticamente com o `.venv` / Conda / Poetry selecionado na Status Bar. |
| **Python** (alternativo) | **Python LSP (`pylsp`)** *(Open Source)* | **Sim** (`~/.eddy/tools/lsp/pylsp`) | `Python 3 + pip` (`python-lsp-server`) | Alternativa comunitária ao Pyright. |
| **TypeScript / JavaScript** | **TypeScript Language Server** | **Sim** (`~/.eddy/tools/lsp/ts-ls`) | `Node.js + npm` (`typescript`, `typescript-language-server`) | Cobre `.ts`, `.tsx`, `.js`, `.jsx`. |
| **HTML / CSS / JSON** | **VS Code Extracted Servers** | Apenas configurável | `npm i -g vscode-langservers-extracted` | Configurar caminho em **Settings → LSP Servers**. |
| **SQL** | **SQL Language Server** | Apenas configurável | `npm i -g sql-language-server` | Configurar caminho em **Settings → LSP Servers**. |
| **Java** | **Eclipse JDT.LS** | Apenas configurável | **JDK 17+** + `jdtls` no `PATH` | Configurar caminho em **Settings → LSP Servers**. |
| **XML / XAML / `.csproj`** | **Eclipse LemMinX** | Apenas configurável | Binário `lemminx` no `PATH` | Configurar caminho em **Settings → LSP Servers**. |
| **PowerShell** | **PowerShell Editor Services** | Apenas configurável | Instalar `PowerShellEditorServices` | Configurar caminho em **Settings → LSP Servers**. |

---

## 5. Run & Debug — DAP & .NET IIS (Nativo, Sob Demanda)

| Linguagem / Alvo | Dependências | Como Instalar / Requisitos |
|---|---|---|
| **JavaScript / TypeScript (Node.js)** | **Node.js** (`>= 22` recomendado para `.ts` nativo) | Embutido no runtime do Node.js (bridge Inspector nativo do Eddy). |
| **Python** | **Python 3** + módulo **`debugpy`** | `pip install debugpy` (no `.venv` ativo ou no Python do sistema). |
| **C# / .NET (Console / Kestrel / Web API)** | **.NET SDK (`dotnet`)** + **Samsung `netcoredbg`** | O Eddy oferece **instalador automático em 1 clique** (baixa `netcoredbg` para `~/.eddy/tools/netcoredbg/` usando `curl` ou `powershell.exe` + `tar`/`Expand-Archive`). |
| **C# / .NET — IIS Express** *(somente Windows)* | **.NET SDK** + **`netcoredbg`** + **IIS Express** (`iisexpress.exe`) + **ASP.NET Core Module V2** (`aspnetcorev2.dll` para modo *InProcess*) | Normalmente instalado junto ao Visual Studio ou via instalador standalone do IIS Express + ASP.NET Core Hosting Bundle. |
| **C# / .NET — Local IIS (`w3wp.exe` Attach)** *(somente Windows)* | **Windows IIS** (`C:\Windows\System32\inetsrv\w3wp.exe`), **`netcoredbg`**, **`powershell.exe`** (descoberta via `Win32_Process`) e **privilégios de Administrador** | Requer executar o Eddy em terminal **elevado (Administrador)** para listar e anexar (`attach`) ao processo `w3wp.exe`. |
| **Ruby** | **Ruby 3.1+** + gem **`debug`** (`rdbg`) | `gem install debug` (auto-detecta `C:\Ruby*\bin` no Windows). |

---

## 6. AI Chat, Agent & `Ctrl+K` Inline Edit (Nativo, Opcional)

Você precisa configurar **pelo menos um** provedor (CLI local **ou** API HTTP):

| Modo / Provedor | Dependência / Binário | Autenticação / Variável de Ambiente |
|---|---|---|
| **Antigravity CLI (ACP)** | Binário **`agy`** no `PATH` (ou `~/.gemini/antigravity-cli/bin/agy`) | Login via `agy acp --login` (conta Google). |
| **Claude Code CLI** | Binário **`claude`** no `PATH` (`@anthropic-ai/claude-code`) | Autenticação local do Claude Code (suporta aprovação interativa via `stream-json`). |
| **Gemini CLI** | Binário **`gemini`** no `PATH` | Autenticação local do Gemini CLI. |
| **OpenAI Codex CLI** | Binário **`codex`** no `PATH` | Autenticação local do Codex CLI. |
| **Google Gemini API** | Acesso HTTPS à internet | API Key salva criptografada no cofre do Eddy **ou** `GEMINI_API_KEY` / `GOOGLE_API_KEY`. |
| **Anthropic Claude API** | Acesso HTTPS à internet | API Key salva criptografada no cofre **ou** `ANTHROPIC_API_KEY`. |
| **OpenAI / OpenRouter / DeepSeek / Groq** | Acesso HTTPS à internet | API Key salva criptografada no cofre **ou** `OPENAI_API_KEY`. |
| **Ollama / LM Studio (Local)** | Servidor local HTTP compatível com OpenAI (ex.: `http://localhost:11434/v1`) | Sem API key obrigatória; 100% offline. |
| **Servidores MCP (`stdio`)** | Executável configurado pelo usuário (ex.: `npx`, `uvx`, `node`, `python`) | Conforme cada servidor MCP cadastrado. |
| **Seletor Nativo de Arquivo (Importar Config)** | `powershell.exe` (Win) / `osascript` (macOS) / `zenity` (Linux) | Opcional — fallback: digitar caminho manualmente. |

---

## 7. Sistema de Plugins (Nativo)

| Ação | Dependência | Obrigatória? | Detalhes / Fallback |
|---|---|---|---|
| **Instalar de pasta local** | Nenhuma externa | — | Cópia direta via Node.js `fs`. |
| **Instalar de arquivo `.zip` / `.eddy-plugin`** | `powershell.exe` (`Expand-Archive`, Win) ou `unzip` (Linux/macOS) | Apenas para pacotes `.zip` | — |
| **Instalar de URL Git** | **`git`** no `PATH` | Apenas para instalação via Git URL | Executa `git clone --depth 1`. |
| **Seletor nativo de pasta/zip na UI** | `powershell.exe` (Win) / `osascript` (macOS) / `zenity` (Linux) | Opcional | Pode-se colar o caminho direto no campo de texto. |

---

## 8. Plugins Instaláveis Oficiais

### 8.1. `eddy-plugin-jira` (ID: `jira`)
Local: `plugins/eddy-plugin-jira/`

| Requisito | Obrigatório? | Detalhes |
|---|---|---|
| **Instância Jira Server/Data Center (REST v2) ou Jira Cloud (REST v3)** | Sim | Acesso de rede/VPN corporativa à URL configurada (ex.: `https://jira.empresa.com`). |
| **Credencial de Autenticação** | Sim | **Jira Server/DC:** Personal Access Token (**PAT**) salvo criptografado em `~/.eddy/secrets.json` (ou env `JIRA_TOKEN` / `EDDY_JIRA_TOKEN` / `JIRA_PAT`).<br>**Jira Cloud:** E-mail + Atlassian API Token (Basic Auth). |
| **Permissões no projeto Jira** | Conforme ação | Verificadas automaticamente via `/mypermissions`: `BROWSE_PROJECTS` (leitura), `CREATE_ISSUES`, `EDIT_ISSUES`, `TRANSITION_ISSUES`, `ADD_COMMENTS`, `ASSIGN_ISSUES`, `WORK_ON_ISSUES` (Log Work). |
| **`git` no `PATH`** | Opcional | Necessário apenas para *Link Branch* e exibição de commits locais da task. |
| **CLI/Perfil de IA configurado no Eddy** | Opcional | Necessário apenas para os botões **Gerar Insights** e **Desenvolver Task**. |

---

### 8.2. `eddy-plugin-jira-github` (ID: `jira-github-bridge`)
Local: `plugins/eddy-plugin-jira-github/`

> **Dependência entre plugins:** Requer o plugin **`jira` (`eddy-plugin-jira`) instalado e habilitado** (`"dependencies": ["jira"]`). Se o plugin `jira` não estiver instalado, o Eddy exibe o badge `Missing: jira` e mantém o bridge inativo até o `jira` ser instalado.

| Requisito | Obrigatório? | Detalhes / Fallback |
|---|---|---|
| **Plugin `jira` instalado e configurado** | **Sim** | Fornece os metadados da task e lista de Sub-Jiras via serviço inter-plugin (`ctx.getPluginService('jira')`). |
| **`git` no `PATH` + repositório Git com remote GitHub** | **Sim** | Usado para descobrir branches da task e das Sub-Jiras (locais e remotas), checkout e contagem exata de merge commits (`git log --all --merges`). |
| **GitHub PAT** **OU** **GitHub CLI (`gh`) autenticado** (`gh auth login`) | Recomendado (um dos dois) | **Prioridade 1:** GitHub PAT salvo criptografado em **Settings → Plugins → Jira × Git & GitHub Intelligence → `githubToken`** (escopo `repo` / `pull_requests:read`, ou `pull_requests:write` para criar PR), consumindo diretamente a GitHub REST API.<br>**Prioridade 2 (fallback automático):** `gh` CLI no `PATH` (ideal para SSO/Enterprise sem configurar token extra; respeita a autenticação própria do `gh` e recebe `GH_TELEMETRY=false` e `DO_NOT_TRACK=1` do Eddy).<br>**Sem nenhum dos dois:** Branches, Sub-Jiras e contagem de merges via Git local continuam funcionando normalmente, e o botão **+ Create PR** abre a página de criação no navegador. |
| **URL customizada de GitHub Enterprise** *(se aplicável)* | Apenas para GHE on-prem | Configurar `githubApiBase` (ex.: `https://github.company.com/api/v3`) nas configurações do plugin. |

---

## 9. Variáveis de Ambiente Reconhecidas ou Injetadas pelo Eddy

| Variável | Funcionalidade | Finalidade |
|---|---|---|
| `EDDY_HOME_DIR` | Core / Plugins / Cofre | Sobrescreve o diretório padrão `~/.eddy` (útil para perfis isolados ou CI/testes). |
| `EDDY_VAULT_DISABLE_DPAPI` | Cofre de Segredos (Windows) | Quando definida como `1`, desativa Windows DPAPI e usa fallback PBKDF2 + AES-256-GCM. |
| `EDDY_WORKSPACE` | Terminal Integrado *(injetada)* | Injetada automaticamente pelo Eddy no ambiente de todas as sessões de terminal com o caminho absoluto do workspace ativo. |
| `JIRA_TOKEN`, `EDDY_JIRA_TOKEN`, `JIRA_PAT` | Plugin `jira` | Fallback de PAT do Jira caso não haja token salvo no cofre criptografado (também aceita nome customizado via `jira.tokenEnv`). |
| `GEMINI_API_KEY`, `GOOGLE_API_KEY` | AI Chat | Fallback de API Key para Google Gemini. |
| `ANTHROPIC_API_KEY` | AI Chat | Fallback de API Key para Anthropic Claude. |
| `OPENAI_API_KEY` | AI Chat | Fallback de API Key para provedores OpenAI-compatible (também aceita env customizada em `profile.apiKeyEnv`). |
| `DO_NOT_TRACK`, `DOTNET_CLI_TELEMETRY_OPTOUT`, `POWERSHELL_TELEMETRY_OPTOUT`, `GH_TELEMETRY`, `GH_NO_UPDATE_NOTIFIER`, `GEMINI_TELEMETRY_ENABLED` | Privacidade *(injetadas)* | Injetadas automaticamente pelo Eddy em subprocessos terceiros quando `privacy.disableThirdPartyTelemetry` está ativo (padrão: `true`), respeitando valores já definidos no ambiente do usuário. |
| `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | Privacidade AI CLIs *(injetadas, opt-in)* | Injetadas em CLIs de IA externos quando `privacy.disableAiCliTelemetry: true` está habilitado em Settings. |

---

## 10. Privacidade, Telemetria e Uso de Dados

**O EddyEditor não realiza qualquer coleta de dados para nenhum fim.**

- **Zero telemetria própria:** O núcleo do Eddy, suas dependências npm empacotadas, os plugins oficiais e o site no GitHub Pages não possuem SDKs de analytics, crash reporters, cookies, Google Fonts, CDNs nem checagem automática de atualizações.
- **100% Local-First:** O servidor vincula-se exclusivamente a `127.0.0.1` com token efêmero de sessão. Ações externas como *AI Auto-Import* e o download do `netcoredbg` ocorrem apenas mediante clique explícito do usuário.
- **Medidas ativas contra telemetria de terceiros:**
  - Microsoft Roslyn LSP é iniciado com `--telemetryLevel=off`.
  - Eventos internos `telemetry` do `debugpy` são descartados localmente.
  - Por padrão (`privacy.disableThirdPartyTelemetry: true`), o Eddy injeta `DO_NOT_TRACK=1`, `DOTNET_CLI_TELEMETRY_OPTOUT=1`, `POWERSHELL_TELEMETRY_OPTOUT=1`, `GH_TELEMETRY=false`, `GH_NO_UPDATE_NOTIFIER=1` e `GEMINI_TELEMETRY_ENABLED=false` em LSPs, terminais, builds de debug e `gh` CLI.
  - Opcionalmente (`privacy.disableAiCliTelemetry: true`), o Eddy também injeta `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1` e `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` em CLIs de IA externos.
- **Tecnologias terceiras a critério do usuário:** Eventual coleta ou envio de dados externos decorre exclusivamente de ferramentas terceiras escolhidas/configuradas pelo usuário (LSPs/SDKs, provedores de IA em nuvem, plugins Jira/GitHub ou o navegador hospedeiro). Para operação 100% offline/open source sem telemetria, utilize **Ollama / LM Studio** para IA (ou `ai.enabled: false`), **`csharp-ls`** / **`basedpyright`** / **`pylsp`** para LSP e **Ungoogled Chromium** ou **Firefox** em `browser.customExecutable`.
