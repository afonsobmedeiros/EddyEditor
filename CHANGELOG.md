# Changelog

Todas as mudanças notáveis do **Eddy** são documentadas neste arquivo, organizadas por release e acompanhadas dos links de comparação (diff) no GitHub.

---

## [Unreleased]

### Adicionado (Added)
- **Revisão Completa de Git, GitHub, GitLab & Provedores Customizados (Padrão Visual Studio 2026):**
  - **Resolução de Conflitos & Merge Editor 3-Way (`GitMergeView.ts`, `gitService.ts`):** detecção completa de `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD` e classificação de conflitos (`both-modified`, `both-added`, `both-deleted`, `deleted-by-us`, `deleted-by-them`); leitura dos 3 estágios reais do índice (`:1:` Base, `:2:` Current, `:3:` Incoming); suporte a marcadores `diff2` e `diff3`/`zdiff3`, navegação `◀ / ▶`, toggle de Base, resolução de conflitos estruturais e binários, seção dedicada **`Unmerged Changes`** no topo do painel Git e banner de operação em andamento.
  - **Git Changes & Fluxo Completo:** barra rápida (`Fetch`, `Pull`, `Push`, `Sync`), checkbox inline `Amend`, `Commit & Push`, `Stash All`, banner pós-push para criação de PR/MR, `Clone Repository`, `.gitignore` (`POST /api/git/ignore`), staging/revert parcial por hunk (`POST /api/git/hunk/apply`), gerenciamento de branches (`rename`/`delete`/`set-upstream`) e configuração Git Local/Global (`GET/POST /api/git/config`).
  - **Janela `Git Repository` (`GitRepositoryView.ts`):** aba dedicada com **History & Graph** (badges `↑ Outgoing` / `↓ Incoming`, branches, remotes, tags, submodules, worktrees, cherry-pick, revert e diff inline), **Pull / Merge Requests** (listagem, criação, revisão inline, comentários e merge) e **Settings & Clone**.
  - **Provedores Agnósticos de Repositório (`hostingProvider.ts`):** suporte nativo a **GitHub** (padrão, Cloud + Enterprise), **GitLab** (Cloud + Self-Hosted API v4) e **Provedores Customizados**, com tokens armazenados exclusivamente no cofre criptografado (`~/.eddy/secrets.json`).
- **Isolamento do Core contra Contaminação de Plugins (`.agents/rules/plugin-isolation.md`, `scripts/check-plugin-isolation.mjs`):**
  - Novo script `npm run check:plugin-isolation` integrado ao hook `.githooks/pre-commit`, garantindo zero dependências ou referências hardcoded de plugins em `src/`.
  - Remoção de referências legadas do plugin Jira no core (`src/shared/jiraTypes.ts` removido; limpeza em `types.ts`, `state.ts`, `main.ts`, `TabBar.ts`, `git/index.ts` e `pluginHost.ts`).
- **Plugin Jira (`eddy-plugin-jira`) — Quadro Kanban Dinâmico & Boards Oficiais (Agile REST API v1.0):**
  - Quadro **Kanban** em aba dedicada (`JiraKanbanView.ts`) com colunas e cores 100% dinâmicas conforme configuração do Jira, cartões exibindo ID, título completo, Original Estimate e Owner, Drag & Drop fluido com atualização otimista em tempo real e clique para abrir em nova aba.
  - Filtros de escopo **`Meus Jiras` (padrão) | `Minha Equipe`**, **Status**, **Sprint** e seletor oficial de **Quadro / Time (Board)** via `/rest/agile/1.0/board` (espelhando colunas, ordem, sprints e tickets oficiais do quadro).
- **Eddy como Editor de Texto Padrão do Windows (`installer/eddy.iss`, `instanceRegistry.ts`):**
  - Registro oficial no instalador Inno Setup (`Capabilities`, `RegisteredApplications` e `Eddy.File` ProgID) para 23 extensões de texto e código (`.txt`, `.md`, `.json`, `.yaml`, `.xml`, `.log`, `.ts`, `.js`, `.py`, `.cs`, `.html`, `.css`, `.sql`, `.http`, etc.) com `ChangesAssociations=yes`.
  - **Instância única para abertura de arquivos avulsos (`~/.eddy/active-instance.json` + `/api/instance/open-file`):** ao dar duplo-clique em um arquivo no Explorer ou executar `eddy arquivo.txt` com o Eddy aberto, o arquivo abre instantaneamente em uma nova aba na janela existente.
  - Botão **Abrir Aplicativos Padrão / Open Default Apps** nas Configurações Gerais (`POST /api/system/open-default-apps` → `ms-settings:defaultapps`).

### Corrigido (Fixed)
- **Busca de Arquivos (`FileTree.ts` e `QuickOpenModal.ts`):** filtro do Explorer agora busca em todo o workspace (incluindo pastas fechadas) via `/api/fs/files`, e o Quick Open (`Ctrl+P`) abre instantaneamente re-filtrando com o texto digitado e exibindo erros de carregamento sem silenciá-los.
- **Debug `.NET` (`debugManager.ts`):**
  - Validação segura de `cwd` em `Pre-Launch Task` (fallback automático para pasta do `Module (.csproj)` ou `workspaceRoot`, evitando `spawn cmd.exe ENOENT`) e exibição explícita de `[cwd]` no Debug Console.
  - Build interno `.NET` otimizado para `-c Debug --nologo --tl:off -v:q -clp:ErrorsOnly`.
  - Normalização de caminhos de breakpoints no Windows (`fs.realpathSync.native` + remoção de prefixo `ext:` em projetos referenciados de Solutions), `justMyCode: false` por padrão no attach do IIS Express e log `[breakpoint unverified]` no Debug Console.

---

## [v0.8.0-beta.1] — 2026-12-24

> **Full Changelog / Diff:** [`v0.7.0-beta.1...v0.8.0-beta.1`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.7.0-beta.1...v0.8.0-beta.1)

### Importante (Important)
- **[IMPORTANTE] Configurações de IA sem limites por padrão (`0 = ilimitado`):** `maxAgentIterations`, `maxHistoryMessages`, `maxAttachmentChars`, `maxToolOutputChars`, `maxRuleFileChars` e `maxPriorContextChars` agora vêm configurados como `0` (sem limite) por padrão, e `ai.preferEddyToolsOverMcp` passou a ser `false` por padrão (opt-in).
- **[IMPORTANTE] Prompts salvos em arquivos Markdown (`.md`):** o System Prompt da IA e os prompts personalizados do plugin Jira passaram a ser armazenados em arquivos `.md` dentro de `~/.eddy/` (apontados pelo `config.json`) em vez de strings inline no JSON.
- **[IMPORTANTE] Padronização de configurações de plugins (`plugins.settings.<plugin-id>`):** chaves legadas de plugins na raiz do `config.json` passam a ser sinalizadas na nova aba **Warnings / Avisos** com opção de migração automática ou manutenção consciente pelo usuário.

### Adicionado (Added)
- **Sistema de Atualizações (Core & Plugins):**
  - Suporte a canais de release (**Estável / `stable`**, **Avaliativo / `beta`**, **Em desenvolvimento / `dev`**) considerando exclusivamente **Releases publicados** (nunca tags soltas sem release ou drafts).
  - Modo `updates.autoUpdate` na abertura (CLI/ícone) com checagem prévia de permissões de diretório (reaproveitando privilégios de Administrador já ativos sem re-exibir prompt), **snapshot exato** (arquivos + `config.json` com SHA-256) e **rollback automático** em qualquer falha.
  - Modo manual com checagem na abertura e a cada **2 horas**, exibindo toast *"Há uma atualização pendente"* com **Atualizar** e **Ignorar (24h)**.
  - **Release Notes acumulados** ordenados da versão mais recente para a mais antiga com destaque visual para blocos **`[IMPORTANTE]` / `[IMPORTANT]`**.
  - **Nova aba `Warnings / Avisos` (EN & PT-BR):** detecta inconsistências no `config.json` (chaves legadas, renomeadas ou desconhecidas) com ações de migração, remoção ou aceite consciente.
  - **Atualização individual de plugins (`pluginUpdater.ts`):** validação de `minEddyVersion` e snapshot/rollback automático por plugin.
- **Editores de Prompt em Markdown + Autocomplete exclusivo de tags `{{...}}`:** botão **Editar no Editor** na aba de IA e no plugin Jira, com autocomplete contextual de variáveis `{{...}}` desacoplado via API `ctx.editor.registerCompletionProvider`.

---

## [v0.7.0-beta.1] — 2026-12-23

> **Full Changelog / Diff:** [`v0.6.0-beta.2...v0.7.0-beta.1`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.6.0-beta.2...v0.7.0-beta.1)

### Adicionado (Added)
- **Integração Nativa com WSL (`wslService.ts`, `bin/eddy`, `eddy --wsl`):** execução nativa do servidor Eddy dentro de distribuições WSL (ext4, Git, LSP, Debug e Terminal nativos no Linux) com wizard de primeira execução (`~/.eddy/.wsl-initialized` + banner `EddY`), download automático de `@lydell/node-pty-linux-x64` via `curl | tar`, abertura automática em **App mode** no navegador Windows, indicador **`>< WSL: <distro>`** no canto inferior esquerdo da barra de status (e badge na Topbar), detecção de caminhos `\\wsl$\` / `\\wsl.localhost\` e endpoint `GET /api/wsl/distros`.
- **IA — Limites Desativados por Padrão (`0`), WebSocket Heartbeat & Economia de Tokens:**
  - `maxAgentIterations`, `commandTimeoutSeconds`, `mcpTimeoutSeconds` e `requestTimeoutSeconds` agora configuráveis com padrão `0` (ilimitado) + heartbeat WebSocket a cada 25s em `server.ts` para streams longos.
  - **MCP Sob Demanda (`onDemand`)** + **Diretiva Eddy-First (`ai.preferEddyToolsOverMcp`)** + tools nativas somente-leitura (`eddy_docs`, `git_status`, `git_diff`, `read_file` por range) sem pedir aprovação indevida.
  - **Novos comandos CLI estruturados (`--json`):** `eddy doctor`, `eddy fs <tree|read|search>`, `eddy git <status|diff|branches|ghost>` e `eddy http <file.http>`.
  - **UX no Chat de IA:** alerta preventivo de contexto (≥80%) no botão **Compact**, botão **Apply** nos blocos de código e correção do layout horizontal da tabela `Configured AI Models & Providers`.
- **Plugin oficial `eddy-plugin-react` (`eddy-react`):** preview isolado de componentes React (painel embutido + popup destacável com `esbuild`, reload ao salvar, editor de props e toggles de viewport) e runner de mockup em navegador externo com servidor Fake API configurável (`tests/unit/eddy-react.test.mjs` + `npm run demo:react`).
- **Central de Documentações (`Settings → Documentations`, `/eddydoc` e `eddy doc`):** novo serviço `docsService.ts` + endpoints `GET /api/docs`, `/api/docs/content` e `/api/docs/search` listando todas as documentações do núcleo (**Editor**) e de cada **Plugin** instalado, acessível na aba **Documentations** em Configurações, no chat de IA via `/eddydoc` e pelo CLI `eddy doc [list|show|search] [--json]`.
- **Git Ghost Repo ("Not Tracked Files") & Untracked Worktree (`ghostRepoService.ts`, `UntrackedWorktree.ts`):** versionamento isolado de arquivos não rastreados em `~/.eddy/ghost-repos/<hash>/` (sem interferir no repositório Git principal) com seção **Not Tracked Files (Ghost Repo)** no painel Git e painel hierárquico **Untracked Worktree** no Explorer.
- **Git Branches Local-First (estilo Visual Studio):** ao selecionar uma branch remota no seletor separado (**Local Branches** / **Remote Branches**), o Eddy cria/alterna automaticamente para a branch local com o mesmo nome (`git checkout -b <nome> --track <remota>`), enviando ao remoto apenas no `push`.
- **IA Chat — Segredos Seguros (`/secret`) & Notificações Sem Foco:** armazenamento criptografado de segredos de chat em `~/.eddy/secrets.json` (injetados apenas como variáveis de ambiente em subprocessos e mascarados com `[REDACTED:NOME]` em outputs), importação de `settings.json` do Claude Code, e notificações do navegador + Windows Tray Balloon quando o Eddy estiver sem foco (`ai.notifyWhenUnfocused`).
- **Plugin Jira — Editar/Excluir Comentários, Modal de Anexos & Grupos "In Progress":** edição (`PUT`) e exclusão (`DELETE`) inline de comentários, visualizador modal de anexos com salvamento nativo (`POST /attachment/save`), e configuração `inProgressStatuses` para manter grupos em andamento expandidos na sidebar.
- **Plugin oficial `eddy-plugin-rpgmaker` (`rpgmaker`):** suporte a projetos **RPG Maker MV e MZ** com detecção automática de versão (`Game.rpgproject` / `game.rmmzproject`), autocomplete contextual (globais do engine + leitura dinâmica de Switches e Variáveis de `data/System.json`) e **Live Preview HTML5/PixiJS** em aba dedicada do editor (com servidor estático local em `127.0.0.1`).
- **Plugin oficial `eddy-plugin-pygame-preview` (`pygame-preview`):** executa jogos **Pygame** em modo headless (`SDL_VIDEODRIVER=dummy`) com auto-detecção de `.venv`, captura de frames PNG em aba dedicada do editor, envio interativo de teclado (incluindo setas, Space, Enter, Escape, WASD) e cliques do mouse, e isolamento de sessão para evitar flickering ao reiniciar.
- **API de Autocomplete para Plugins (`ctx.editor.registerCompletionProvider`):** permite que plugins externos registrem provedores contextuais de autocomplete por linguagem diretamente no CodeMirror 6 (`pluginHost.ts`, `autocomplete.ts`).
- **Internacionalização da interface (`src/client/i18n.ts`):** seletor de idioma (**Português (Brasil)** / **English**) em **Configurações** com persistência em `config.json`.
- **Indicador de privilégios elevados (`Admin` / `Root`):** detecção automática de execução como Administrador (Windows) ou `root` (Linux/macOS) em `environmentCapabilities.ts`, exposta via `/api/bootstrap` e exibida como badge na barra superior.
- **Terminal integrado dockável:** o painel do terminal agora pode ser arrastado pelo cabeçalho e encaixado em qualquer lado do editor (**topo**, **base**, **esquerda** ou **direita**), com persistência da posição e redimensionamento adaptativo (`TerminalPanel.ts`).
- **Abertura de arquivos externos ao projeto/solution e Drag & Drop:** suporte a abrir arquivos fora do workspace via seletor nativo (`POST /api/fs/browse-file` + allowlist explícita em `fsService.ts`) e arrastar arquivos diretamente sobre a janela do Eddy.
- **Visualizador de Imagens e Player de Vídeo (`MediaViewer.ts`):** suporte nativo a visualização de imagens (zoom, fit, 1:1, grade de transparência e dimensões) e reprodução de vídeos com controle de velocidade e streaming HTTP `Range` (`206 Partial Content`) em `/api/fs/raw`.
- **Expandir Todos / Colapsar Todos no Explorer:** adicionado botão `Expand All Folders` ao lado de `Collapse All Folders` na árvore de arquivos (`FileTree.ts`).
- **Ferramenta visual de Merge em Aba Dedicada (`GitMergeView.ts`, `GitSidebar.ts`):** replanejada de modal para **aba dedicada do editor** (`kind: 'merge'`, `merge://<arquivo>`), com detecção automática de conflitos (`<<<<<<< / ======= / >>>>>>>`), comparação lado a lado com checkboxes que preservam a ordem de seleção (`[#1]`, `[#2]`), preview consolidado editável, auto-stage (`git add`) ao aceitar e ações rápidas no menu de contexto com o nome real da branch local.
- **Suporte a arquivos `.http` / `.rest` (`HttpRunnerBar.ts`):** parser de variáveis (`@var`) e blocos `###`, proxy de execução no servidor (`POST /api/http/execute`), inserção rápida de templates e painel de resposta com status, tempo, tamanho e JSON formatado.
- **Plugin Jira — Upload de imagens nos comentários e ordem elástica de status:** botão `📷` no compositor de comentários (`POST /issue/:key/attachments` + inserção automática `!arquivo|thumbnail!`) e ordenação elástica na árvore de status (`BACKLOG → TO DO → IN PROGRESS → WAITING → DONE`).

### Correções (Fixed)
- **Feedback visual no Commit rápido (`GitSidebar.ts`):** corrigida a ordem de limpeza do rascunho no `doQuickCommit` para limpar a caixa de mensagem ao concluir o commit e exibir o toast de confirmação (`Commit realizado: "..."`).
- **Quebra de linha com `Shift + Enter` no terminal integrado:** interceptado `Shift + Enter` no `xterm.js` enviando `\n` (`LF` / `Ctrl+J`) para quebrar linha corretamente no Claude Code CLI e demais TUIs no Windows ConPTY.
- **Overflow / Collapse de abas abertas (`TabBar.ts`):** quando muitas abas estão abertas, a barra mantém rolagem horizontal (incluindo roda do mouse) e exibe um botão dropdown fixo com contagem, seleção e fechamento direto de qualquer aba.
- **Plugin Jira — Imagens na descrição/comentários, anexos e status compartilhado dos Insights:**
  - Proxy autenticado `GET /api/plugins/run/jira/attachment` (usando o token de sessão em `sessionStorage`) para exibir imagens embutidas (`!arquivo|thumbnail!`) na descrição e nos comentários, além de novo card **Attachments** com thumbnails e links diretos.
  - Gravação automática de `.insights/<KEY>/status.json` e endpoint `GET /issue/:key/insights/status` para que agentes de IA identifiquem se a task já está aprovada para desenvolvimento.

---

## [v0.6.0-beta.2] — 2026-12-16

> **Full Changelog / Diff:** [`v0.6.0-beta.1...v0.6.0-beta.2`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.6.0-beta.1...v0.6.0-beta.2)

### Correções (Fixed)
- **Acesso a arquivos do mesmo repositório Git em monorepos (`src/server/fsService.ts`):** `FsService.resolveSafePath` agora reconhece a raiz do repositório Git ancestral (`findEnclosingGitRoot`), permitindo abrir e editar arquivos em `<repoRoot>/.insights/<KEY>/*.md` e outros arquivos do mesmo repositório sem erro `Access denied outside workspace` quando um subprojeto/solution está aberto, mantendo o bloqueio para caminhos fora do repositório.

---

## [v0.6.0-beta.1] — 2026-12-16

> **Full Changelog / Diff:** [`v0.5.0-beta.1...v0.6.0-beta.1`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.5.0-beta.1...v0.6.0-beta.1)

### Correções e Melhorias (Plugin Jira & API de Plugins)
- **Terminal dos fluxos de IA do Jira na raiz do repositório Git:** os botões **Gerar Insights** e **Desenvolver Task** agora abrem o terminal integrado na raiz do repositório Git (`git rev-parse --show-toplevel`, com fallback para a pasta do projeto quando fora de um repositório Git), dando à IA contexto completo em monorepos. O atalho/toggle normal do terminal do editor permanece inalterado (abre na pasta do projeto aberto).
- **API de Plugins desacoplada (`ctx.terminal.runCommand`):** suporte ao parâmetro opcional `cwd?: string` em `ctx.terminal.runCommand(command, title, cwd)` e `TerminalPanel.runCommandInNewTerminal`, mantendo toda a lógica de Git isolada dentro do plugin Jira.

---

## [v0.5.0-beta.1] — 2026-12-16

> **Full Changelog / Diff:** [`v0.4.0-beta.1...v0.5.0-beta.1`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.4.0-beta.1...v0.5.0-beta.1)

### Instalador Windows com Wizard Completo (`Eddy-Setup-0.5.0-beta.1.exe`)
- **Wizard completo (Inno Setup 6):** seleção livre de pasta (`{autopf}\Eddy`), escopo de instalação *Usuário local* vs. *Todos os usuários* (`PrivilegesRequiredOverridesAllowed=dialog`) com elevação UAC sob demanda.
- **Integração com o Windows:** checkbox opcional para adicionar `{app}\bin` no `PATH` (`HKCU`/`HKLM` conforme escopo) e checkbox **"Abrir com Eddy"** no menu de contexto do Windows Explorer (arquivos, pastas e fundo de diretório, com launcher silencioso `bin/eddy-open.vbs` e remoção limpa na desinstalação).
- **Distribuição executável + portátil:** suporte a `--all` em `scripts/build-installer.mjs` gerando `Eddy-Setup-<versão>.exe` e `Eddy-<versão>-Windows-x64-Portable.zip`.

### Suporte Nativo a Linux/Ubuntu com Pacote `.deb`
- **Pacote `.deb` autocontido (`scripts/build-deb.mjs` / `npm run build:deb`):** embarca o runtime do Node.js em `/opt/eddy/runtime/node`, cria symlink `/usr/bin/eddy` (comando `eddy` disponível imediatamente no terminal sem editar `.bashrc`/`.zshrc`), instala `.desktop` e ícone em `/usr/share/icons/hicolor/` com associação *"Abrir com Eddy"*.
- **Coexistência Windows/Linux sem dependências obrigatórias:** recursos exclusivos do Windows (DPAPI, `.vbs`, IIS Express, registro) permanecem intactos no Windows; no Linux, adicionado suporte opcional ao **Secret Service** (`secret-tool`/`libsecret`) em `secretsVault.ts` com *fallback* automático para `pbkdf2-aes-256-gcm`. Dependências opcionais no `.deb` declaradas em `Recommends`/`Suggests`.
- **CI/Release automatizado (`.github/workflows/release.yml`):** matriz Windows + Ubuntu compilando, validando (`apt-get install`, `which eddy`, `eddy --version`) e anexando `.exe`, `.zip` e `.deb` na Release do GitHub.

### Welcome Screen & Solution Explorer (.NET)
- **Solutions recentes no Welcome Screen:** `.sln`/`.slnx` são registradas separadamente das pastas nos recentes (`workspaceRegistry.ts`), com ícone distinto (**Solution** vs. **Folder**), badge de linguagem/stack (`C# / .NET`, `TypeScript`, `Python`, `Go`, `Rust` etc.) e abertura direta no modo **Solution View**.
- **Ícones por tipo de projeto `.NET` na árvore da Solution:** classificação automática de `.csproj`/`.fsproj`/`.vbproj` em `Web API`, `Web App`, `Class Library`, `Windows Forms`, `WPF`, `Worker Service`, `Console App`, `Test Project` e `MAUI / Mobile`, com ícones SVG dedicados e cores distintas em `FileTree.ts`.

### Plugin Jira & GitHub Pages
- **Comentários paginados no plugin Jira:** ordenação do mais recente para o mais antigo, exibindo de 5 em 5 até o limite de 20 comentários (com aviso para visualizar o restante no site).
- **Insights na raiz do repositório (monorepo):** `jiraInsights.ts` agora resolve `.insights/<KEY>/` e `.git/info/exclude` sempre na raiz do repositório Git (`git rev-parse --show-toplevel`), independente do subprojeto/solution aberto.
- **Menu do GitHub Pages otimizado:** navegação superior compactada em linha única (`flex-wrap: nowrap`) com rótulos enxutos em todas as páginas de `docs/`.

---

## [v0.4.0-beta.1] — 2026-12-16

> **Full Changelog / Diff:** [`v0.3.0-beta.1...v0.4.0-beta.1`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.3.0-beta.1...v0.4.0-beta.1)

### Novidades (Added)
- **Sistema Full-Stack de Plugins Externos (`eddy plugin` + Settings → Plugins):**
  - Arquitetura extensível (`src/shared/pluginTypes.ts`, `src/server/plugins/`, `src/client/plugins/`) com escopos **Global** (`~/.eddy/plugins/<id>`) e **Workspace** (`<projeto>/.eddy/plugins/<id>`), manifesto `eddy-plugin.json` e entrypoints ESM (`server.mjs`, `client.js`, `styles.css`, `cli.mjs`).
  - Suporte a dependências inter-plugin (`dependencies`, ordenação topológica, detecção de `Missing: <id>`), serviços compartilhados (`provideService` / `getPluginService`), **Extension Slots** de UI (`renderSlot` / `contributeToSlot`), cleanup automático de configurações/segredos na desinstalação e hot reload.
  - Instalação via pasta local, arquivo `.zip`/`.eddy-plugin`, URL Git ou geração via template (`full` | `ui` | `cli`) tanto pela aba **Settings → Plugins** quanto pela CLI `eddy plugin <list|info|create|install|remove|enable|disable|secret>`.
- **Plugin Oficial `eddy-plugin-jira-github` (`jira-github-bridge` + `eddy jira-gh`):**
  - Plugin dependente de `jira` (`plugins/eddy-plugin-jira-github/`) que injeta o card **Git & GitHub Intelligence** nas tasks do Jira via Extension Slot `jira:issue-detail`: branches da task (com checkout 1-clique), mapeamento individual de **Sub-Jiras**, contagem exata de merges via Git, lista de PRs pendentes, **PR Viewer inline em aba do editor** (descrição Markdown, reviews, arquivos alterados e diff colorido), criação de PRs pré-preenchidos e CLI `eddy jira-gh <KEY> [--json]`.
- **Welcome Screen, Gerenciador Multi-Workspace & Atalho na Área de Trabalho (`eddy` / `eddy shortcut`):**
  - Executar `eddy` sem argumentos (ou `eddy --welcome` / `--home`) abre a nova **Welcome Screen** com lista de workspaces recentes (fixar/remover/abrir pasta), **Open Local Folder**, modal **Clone Git Repository** (HTTPS/SSH, branch, `--depth 1`) e criação de atalho na Área de Trabalho (`eddy shortcut`, `bin/eddy-welcome.vbs` e tarefa opcional no instalador Inno Setup).
  - Troca dinâmica de workspace em runtime sem reiniciar o servidor via menu na pílula do projeto na Topbar.
- **Monorepo Project / Solution Switcher & `.NET Solution View`:**
  - Descoberta automática de soluções e projetos no repositório Git ancestral (`.sln`/`.slnx`, `.csproj`, Node, Python, Go, Rust, Java, PHP, Ruby, C++), fixação de favoritos e abertura direta de `.sln`/`.slnx` escopando o Explorer aos projetos da solução.
- **Activity Bar Vertical & Settings em Aba Completa (`settings://eddy`):**
  - Nova **Activity Bar vertical** estilo VS Code na lateral esquerda com abas dinâmicas de plugins e atalhos rápidos para **Plugins** e **Settings**.
  - Configurações migradas de modal para **aba completa no editor** com busca instantânea, cards visuais de temas, seções dinâmicas de plugins e salvamento via `Ctrl+S`.
- **Git Diff Tab Split/Unified (`src/client/git/GitDiffView.ts`):**
  - Diff agora abre como aba dedicada no editor com alternância **Split (lado a lado) | Unified**, diff intra-linha, navegação por hunks, toggle Wrap, Stage/Unstage direto e suporte a arquivos untracked UTF-16LE/BE.
- **Filtros Inteligentes no Debug Console:**
  - Categorias (`All | Errors | App | Console`) e toggles persistidos para ocultar ruído **SQL/EF** e logs verbosos de **HTTP/IIS**.
- **GitHub Pages Multi-Página, Seletor Interativo dos 6 Temas & Screenshots Limpos (`docs/`):**
  - Landing page dividida em **8 páginas dedicadas por seção** (`index.html`, `screenshots.html`, `instalacao.html`, `editor.html`, `debug-git.html`, `ia-plugins.html`, `atalhos-config.html`, `privacidade-performance.html`) com navegação unificada, 100% auto-hospedada (zero Google Fonts, CDNs ou trackers).
  - Substituído o botão simples *Tema Claro / Escuro* por um **seletor interativo com todos os 6 temas nativos do Eddy** (`eddy-dark`, `monokai`, `vscode-dark`, `gloom`, `magic-python`, `eddy-light`), sincronizado via `localStorage` e acompanhado de galeria de screenshots reais de cada tema.
  - Todos os **16 screenshots** em `docs/assets/screenshots/` foram regerados do zero em um workspace sintético isolado (`eddy-demo`, sem caminhos de usuário, segredos ou dados proprietários), exibindo a Activity Bar vertical, Settings em aba, Git Diff Tab Split, plugin Jira, Debug .NET IIS Express e os 6 temas nativos.
- **Privacidade, Capacidades Condicionais, Instalação Guiada de LSPs & Governança de Segurança:**
  - Novo detector local de capacidades (`src/server/environmentCapabilities.ts`, `GET /api/capabilities`): configurações e flags anti-telemetria dependentes de ferramentas opcionais (`.NET SDK`, `PowerShell 7`, `gh` CLI, CLIs de IA) permanecem **inativas** na UI e não são injetadas em subprocessos não relacionados enquanto a dependência não existir no computador (e nunca poluem o processo da aplicação depurada no Debug).
  - **Instalação guiada e transparente dos LSPs principais (`Settings → LSP Servers`, `GET /api/lsp/install-plans`, `POST /api/lsp/install`):** oferece instalação isolada em `~/.eddy/tools/lsp/` (exibindo pacotes, pré-requisitos, destino e comando exato antes de confirmar) para **Python** (**Pyright** [motor do VS Code/Pylance] e **`pylsp`**), **C# / .NET** (**Microsoft Roslyn LSP** [motor do Visual Studio 2026] e **`csharp-ls`**) e **TypeScript/JavaScript** (`typescript-language-server` + `typescript`); demais linguagens permanecem configuráveis manualmente.
  - **Recuperação resiliente em falhas de download (`src/server/toolInstallFailure.ts`):** quando qualquer download de dependência (LSPs ou `netcoredbg`) falhar ou ficar indisponível, exibe erro estruturado, passos manuais, link oficial e — **somente se houver um CLI de agente de IA configurado no computador** — botão de busca assistida por IA (sem executar nada sem aprovação).
  - Corrigida inicialização em **Welcome Mode** para expor `plugins` globais, `shells`, `lspServers`, `debugAdapters` e `capabilities` sem erros `404`, e corrigida sanitização de aspas em argumentos de caminho no CLI Windows (`eddy plugin install "<path>"`).
  - Guia completo de dependências por funcionalidade ([docs/DEPENDENCIES.md](./docs/DEPENDENCIES.md)), estudo estatístico de desempenho e limites para **Windows 10 + 8 GB RAM + Intel Core i7 6ª geração** ([docs/PERFORMANCE.md](./docs/PERFORMANCE.md)) e seção formal de **Privacidade e Uso de Dados**.
  - Regras formais de segurança/privacidade ([AGENTS.md](./AGENTS.md) e `.agents/rules/security-and-privacy.md`), scanner automatizado (`npm run check:security` / `npm run check:staged`) e hook Git pré-commit versionado (`.githooks/pre-commit`, ativável via `npm run hooks:install`).

### Alterações & Melhorias (Changed & Fixed)
- **Extração do Jira para Plugin Oficial (`plugins/eddy-plugin-jira`):** a integração Jira foi removida do núcleo (`src/server/jira/`, `src/client/jira/`) e convertida no plugin instalável oficial `jira`, agora incluindo **Inbox Badge na Activity Bar** com polling periódico configurável (`badgeStatuses`, `pollEnabled`, `pollIntervalMinutes`, `notifyNewTasks`), serviço inter-plugin e slot `jira:issue-detail`.
- **Hardening de Segurança:** allowlist de namespaces em `ctx.secrets.*Scoped` para plugins, separador `--` e validação de flags em `git clone` na instalação de plugins, proteção de prefixo com separador de diretório em static serving e descoberta de `.md`, sanitização automática de campos sensíveis em `config.plugins.settings`, e `.gitignore` ampliado (`.env*`, `.insights/`, `*.key`, `*.pem`, `.vault.key`, `secrets.json`).
- **2 Novos Temas Nativos (`gloom` & `magic-python` — 6 temas sincronizados):**
  - **`Gloom`** (`gloom`): paleta escura musgo/ardósia com coral (`#ff5d38`), esmeralda (`#26a6a6`) e lima (`#bcd42a`), inspirada no clássico *Gloom* de Dayle Rees / Rainglow (licença MIT).
  - **`MagicPython`** (`magic-python`): paleta carvão moderna com lavanda (`#c792ea`), azul suave (`#7aa2f7`), menta (`#9ece6a`) e ciano (`#7dcfff`), inspirada no *MagicPython / Chromodynamics* da MagicStack (licença MIT).
- **Performance & Estabilidade:** listagem assíncrona e watcher nativo `fs.watch({ recursive: true })` com batching em `fsService.ts`, event delegation no `FileTree`, **reconciliação incremental na `TabBar`** (troca com 100–250 abas 2,5× mais rápida), **`extractSymbols` assíncrono com guard > 1,2 MB + cache hit O(1) em `EditorPane`** (100k linhas abrindo em ~80 ms sob Skylake `2,5×`), **`content-visibility: auto` + debounce adaptativo no Markdown Preview** (2,2× mais rápido em `.md` de 2k linhas), suporte a monorepos no Claude Code (`--add-dir`), e proteções contra `EPIPE` em stdin (ACP, MCP, DAP, LSP, CLI Agents).
- **Atalhos & CLI:** adicionado handler funcional para `F6` (Pause Debug), movido `Ctrl+Shift+E` (Explorer) para `main.ts` (funciona mesmo com `debug.enabled: false`), e atualizada a ajuda de `eddy jira --help` com todas as flags suportadas.

---

## [v0.3.0-beta.1] — 2026-12-09

> **Full Changelog / Diff:** [`v0.2.0-beta.1...v0.3.0-beta.1`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.2.0-beta.1...v0.3.0-beta.1)

### Novidades (Added)
- **Plugin Isolado de Integração com Jira (`Ctrl+Shift+J` + CLI `eddy jira`):**
  - Arquitetura 100% isolada (`src/shared/jiraTypes.ts`, `src/server/jira/`, `src/client/jira/`) com kill-switch (`jira.enabled`), suporte automático a **Jira Server / Data Center (REST v2 + PAT Bearer)** e **Jira Cloud (REST v3 + Basic Auth)**, além de modo somente leitura configurável (`allowWriteActions`).
  - **Sidebar & Editor de Tasks:** aba **Jira** no topo da sidebar (`Explorer | Debug | Git | Jira`) agrupada por status, filtros rápidos (*Assigned to Me*, *Active Sprint*, *Open Tasks*) e busca JQL; abertura de cada task como aba rica com descrição em Markdown, transição de status, edição inline, comentários, vínculo/criação de branch Git, **Original Estimate & Time Tracking** e **Log Work** (modal + histórico de worklogs + permissão `WORK_ON_ISSUES`).
  - **CLI `eddy jira <ação>` com verificação de permissões (`/mypermissions`):** subcomandos `status`, `config`, `list`, `view`, `create`, `edit`, `transition`, `comment`, `assign`, `worklog` (`log-work`), `link-branch`, `insights`, `approve-insights` e `develop`, bloqueando automaticamente qualquer ação não autorizada no servidor Jira (`JIRA_PERMISSION_DENIED`).
- **Workflow de IA para Tasks do Jira (`Gerar Insights` & `Desenvolver Task`):**
  - Cria automaticamente a pasta **não trackeada** `.insights/<JIRA_ID>/` na raiz do projeto (excluída via `.git/info/exclude`), salva o snapshot `00-jira-task.md`, descobre arquivos `.md` de documentação do projeto e executa a CLI de IA configurada (no **AI Chat Panel em modo Agent** ou no **Terminal Integrado**).
  - **Trava de Aprovação dos Insights:** o botão **Desenvolver Task** só é habilitado quando existem arquivos reais de insights em `.insights/<JIRA_ID>/` **e** o usuário marca explicitamente **"Insights revisados e aprovados"** na seção *Insights & Contexto* (persistido em `.insights/<JIRA_ID>/.meta.json` e também controlável via `eddy jira approve-insights`).
  - **Prompts 100% Customizáveis & Visibilidade Configurável:** em *Configurações → Jira*, o usuário pode exibir/ocultar individualmente os botões **Gerar Insights** e **Desenvolver Task**, editar livremente os prompts com variáveis (`{{KEY}}`, `{{SUMMARY}}`, `{{INSIGHTS_DIR}}`, `{{TEAM_STANDARDS}}`, etc.), carregar o modelo padrão ou restaurar o padrão com 1 clique.
- **Cofre Unificado de Segredos Criptografado (`src/server/secretsVault.ts`):**
  - Todo segredo do editor (tokens Jira PAT/API, chaves de API de IA, senhas, passkeys) passa a ser criptografado em repouso com **AES-256-GCM** (IV aleatório de 12 bytes + AAD por namespace) em `~/.eddy/secrets.json` (formato v2), com chave mestra protegida por **Windows DPAPI (`CurrentUser`)** em `~/.eddy/.vault.key` (e PBKDF2 + `0600` em POSIX).
  - Migração automática de chaves legadas v1 em texto puro e sanitização automática de qualquer campo sensível em `config.json`.
- **Permissões Interativas do Claude Code no AI Chat (Protocolo Bidirecional `stream-json`):**
  - Reescrita do runner `claude` em `src/server/ai/providers/cliAgent.ts` usando `--output-format stream-json --input-format stream-json --permission-prompt-tool stdio --permission-prompts host`, convertendo cada `control_request` (`can_use_tool`) em cards interativos de **Approve / Approve Always / Reject** diretamente no painel AI Chat (com status ao vivo das ferramentas e reasoning/thinking), eliminando negações silenciosas de escrita de arquivos.
- **Depuração .NET Web com IIS Express & Local IIS (`w3wp.exe`) + `netcoredbg` 1-Clique:**
  - Novo módulo `src/server/debug/iisSupport.ts` com detecção automática de **IIS Express** e **AspNetCoreModuleV2**, geração de `applicationhost.config` temporário (sem sujar o repositório, com binding dual `localhost` + `127.0.0.1`), modelos In-Process e Out-of-Process, descoberta ao vivo de processos **`w3wp.exe`** do Local IIS para attach e templates `+ .NET IIS Express` / `+ .NET IIS (w3wp)` no modal de Launch Profiles.
  - Instalador automático de 1 clique para **`netcoredbg`** (`src/server/debug/netcoredbgInstaller.ts` + `NetcoredbgPrompt.ts`) quando projetos `.NET` são abertos sem o depurador instalado.
- **Plugin Isolado de Controle de Versão Git (`Ctrl+Shift+G`):**
  - Aba dedicada **Git** na sidebar (`src/server/git/` + `src/client/git/`) com árvore/lista de arquivos alterados e criados, filtros (*All* / *Tracked* / *Created*), suporte completo a **monorepos** (detecção de `.git` ancestral + alternador de escopo **Repo | Folder** + herança de `.gitignore` pai + busca em listas com 1.000+ branches), visualizador de diff colorido (`gitDiffRenderer.ts`), indicadores visuais no Explorer, Abas, Status Bar e gutter do editor, e todas as **10 operações Git agrupadas** (Add, Commit, Amend, Pull, Push, Merge, Rebase, Squash, Reset, Revert).
- **Roslyn LSP C# com Paridade Visual Studio 2026:**
  - Detecção automática do `Microsoft.CodeAnalysis.LanguageServer` oficial (incluindo `BuildHost-net472` para `.NET Framework 4.x`), Pull Diagnostics (`textDocument/diagnostic`), resolução dinâmica de `.sln`/`.slnx`/`.csproj` em monorepos, namespaces não importados e `isIncomplete` para listas extensas de membros.
- **Auto-Encerramento ao Fechar a Janela do Editor:**
  - Ao fechar a última janela/aba do Eddy, o servidor aguarda um período de carência (permitindo recarregamentos `F5` sem queda) e encerra automaticamente o processo Node, ícone da bandeja, servidores LSP, depurador e terminais. Use `--keep-alive` ou `--no-open` para manter o servidor ativo em segundo plano.

### Melhorias & Correções (Changed & Fixed)
- Corrigida a geração de `applicationhost.config` do IIS Express para evitar duplicação de `AspNetCoreModuleV2` em `<modules>` (HTTP 500.19) e rejeição de `127.0.0.1` (HTTP 400).
- Corrigido o layout de checkboxes com tags `<code>` em Configurações → Jira para evitar quebras de linha indesejadas.
- Suporte a `EDDY_HOME_DIR` em `config.ts` e `secretsVault.ts` para testes e perfis completamente isolados.

---

## [v0.2.0-beta.1] — 2026-12-08

> **Full Changelog / Diff:** [`v0.1.0-beta.1...v0.2.0-beta.1`](https://github.com/afonsobmedeiros/EddyEditor/compare/v0.1.0-beta.1...v0.2.0-beta.1)

### Novidades (Added)
- **Plugin Isolado de AI Chat & Agent (`Ctrl+L` — Fases 1–4):**
  - Arquitetura 100% isolada (`src/server/ai/` + `src/client/ai/`) com kill-switch geral (`ai.enabled`) e zero novas dependências npm.
  - **Multi-provedor com streaming nativo:** **Antigravity PRO (`agy acp --stdio`)** via cliente ACP persistente, Claude Code, Gemini CLI, Codex, Google Gemini API (`gemini-3.5-flash-lite`), Anthropic Claude API e endpoints OpenAI-Compatible (OpenAI, Ollama, LM Studio, OpenRouter, DeepSeek, Groq).
  - **⚡ Auto-Import sob demanda + Import/Export JSON:** detecta CLIs, modelos do Antigravity (`agy models`), Ollama/LM Studio e variáveis de ambiente mediante ação explícita do usuário, com login integrado (`agy acp --login`) e importação de executáveis/JSONs em caminhos não convencionais.
  - **Cofre seguro de segredos:** chaves de API salvas pela interface ficam exclusivamente em `~/.eddy/secrets.json` (nunca gravadas no `.eddy/config.json` do projeto).
  - **Histórico com escopo configurável:** alterne ao vivo entre **Project** (`.eddy/chats/`) e **Editor** (`~/.eddy/chats/`).
  - **Modo `Ask` | `Agent`:** loop de ferramentas com segurança de path (`list_dir`, `read_file`, `search_workspace`, `edit_file`, `write_file`, `run_command`), preview de diff colorido, aprovações interativas e **Undo com 1 clique** (`POST /api/ai/undo`).
  - **Regras, MCP & Compaction:** carregamento automático de `.eddy/rules.md`, `AGENTS.md`, `CLAUDE.md` e `~/.eddy/rules.md`; cliente **MCP stdio** configurável em Settings; medidor de tokens (`ai:usage`), `/compact` e menu interativo de slash commands (`/model`, `/compact`, `/new`, `/agent`, `/ask`, `/rules`).
  - **Agrupamento inteligente de esforço:** modelos com variantes (`Low` / `Medium` / `High` / `XHigh`) aparecem como 1 modelo único + seletor de esforço dedicado.
  - **Cards colapsáveis de Thinking/Reasoning & Anexos Multimodais:** streaming em tempo real de pensamentos + cola de screenshots via `Ctrl+V`, drag-and-drop e botão `+ Image`.
- **Edição Inline com IA (`Ctrl+K`):**
  - Overlay flutuante sobre o CodeMirror 6 (`POST /api/ai/inline-edit` + `InlineEditWidget.ts`) que gera refatorações/código sem tocar no disco, exibe unified diff colorido e aplica preservando o **`Ctrl+Z` nativo** do editor.
- **Sistema de Ícones SVG Zero-Dependências (`src/client/icons.ts`):**
  - Ícones SVG nítidos estilo Lucide/Zed em Topbar, Explorer (pastas aberta/fechada, chevrons, tipos de arquivo), Abas, Breadcrumbs, Menus de Contexto e Painel de IA.
- **Open Containing Folder (`POST /api/fs/reveal`):**
  - Nova ação multiplataforma (`explorer.exe /select`, `open -R`, `xdg-open`) disponível no menu de contexto do Explorer, no menu de contexto das Abas, no clique da pílula do projeto e na Command Palette (`Ctrl+Shift+P`).
- **Pacote Portátil Windows x64 (`npm run build:portable`):**
  - Suporte ao modo `--portable` em `scripts/build-installer.mjs` gerando `Eddy-<version>-Windows-x64-Portable.zip` com Node.js embutido.
- **GitHub Pages renovado:**
  - Galeria interativa de 6 screenshots reais das principais funcionalidades com zoom em Lightbox, documentação completa de IA/`Ctrl+K` e seção de Patch Notes.

### Melhorias & Correções (Changed & Fixed)
- **Aba Debug real na Sidebar:** movida a barra **Explorer | Debug** (`role="tablist"`) para o topo de `#sidebar` com regra CSS de ocultação para `.sidebar-header.hidden`, `.sidebar-filter.hidden` e `.tree-container.hidden` (+ atalho `Ctrl+Shift+E` para voltar ao Explorer).
- **Responsividade completa:**
  - Topbar adaptativa recolhendo rótulos de botões para ícones abaixo de `1220px` e compactando busca/marca progressivamente até `600px`.
  - Sidebar e AI Panel com larguras fluidas (`clamp()`) + clamp automático no `window.resize`.
  - Drawers flutuantes para Sidebar (`<= 860px`, com scrim clicável e fechamento automático ao abrir arquivo) e AI Panel (`<= 720px`).
  - CSS Container Queries (`@container ai-panel`) adaptando cabeçalho, barra de modelos, rodapé e tabelas Markdown com scroll horizontal dentro do chat.
  - Empilhamento vertical automático do Split Editor e Split Markdown abaixo de `760px` (com arraste vertical do divisor).
- **Correções de UI:**
  - Regra global `.hidden { display: none !important; }` eliminando o vazamento visual do `<input type="file">` no compositor do AI Chat.
  - Corrigido achatamento vertical da barra `.settings-tabs` no modal de Configurações (`flex-shrink: 0`).
  - Eliminada duplicação de mensagens no AI Chat via renderização atômica com `DocumentFragment` + sequência monotônica (`renderSeq`).
  - Preservação de slash commands ACP (sem prefixar regras antes de `/cmd`) e atualização do modelo padrão Gemini para `gemini-3.5-flash-lite`.

---

## [v0.1.0-beta.1] — 2026-12-07

- Primeira release beta pública do **Eddy**: CLI (`eddy .`) com modo App padrão (`mode=app`), bandeja do sistema no Windows, CodeMirror 6 com 4 temas, Sticky Scroll, Split View, GitHub Flavored Markdown Preview (GFM + Alerts + KaTeX + Mermaid), Multi-LSP (C#, Python, TS/JS, HTML/CSS/JSON, SQL, Java, XML, PowerShell), seletor de ambiente Python, Terminal integrado multi-instância (`node-pty` + `xterm.js`), plugin isolado de Debug DAP (Python, Node/TS, C#, Ruby), instalador Windows standalone e site inicial no GitHub Pages.
