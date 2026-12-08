# Changelog

Todas as mudanças notáveis do **Eddy** são documentadas neste arquivo, organizadas por release e acompanhadas dos links de comparação (diff) no GitHub.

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
