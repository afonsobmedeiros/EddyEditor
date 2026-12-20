# Plugin Eddy — Inteligência Jira × Git & GitHub (`jira-github-bridge`)

Plugin dependente (`"dependencies": ["jira"]`) que conecta **Jira**, **Git** e **GitHub** diretamente dentro das tasks do Jira no Eddy Editor.

## Funcionalidades
- **Dependência Inter-Plugin (`dependencies: ["jira"]`):** aguarda automaticamente a ativação do plugin `jira`, consome sua API de serviço (`ctx.getPluginService('jira')`) e injeta conteúdo nas abas de issues via Extension Slot (`jira:issue-detail`).
- **Branches da Task:** lista todas as branches locais e remotas que correspondem à chave Jira com checkout em 1 clique.
- **Branches de Sub-Jiras:** mapeia e exibe individualmente as branches Git e PRs de cada subtarefa.
- **Pull Requests Pendentes e Visualizador Inline:** lista PRs abertos/draft, abre uma aba dedicada de **PR Viewer** dentro do Eddy (descrição Markdown, reviews, arquivos alterados e diff colorido) e cria novos PRs pré-preenchidos.
- **Contador Exato de Merges:** contabiliza e lista todos os merges Git e PRs mergeados referenciando a chave Jira e suas Sub-Jiras.
- **CLI:** `eddy jira-gh <CHAVE-JIRA> [--json]`

## Configuração (`Configurações → Plugins → Jira × Git & GitHub Intelligence`)
| Configuração | Padrão | Descrição |
|---|---|---|
| `githubRepo` | `""` | Sobrescrita opcional `owner/repo` (detectado automaticamente via `git remote origin` quando vazio). |
| `githubApiBase` | `"https://api.github.com"` | URL base da GitHub REST API (ex.: `https://github.company.com/api/v3` para GitHub Enterprise). |
| `defaultBaseBranch` | `""` | Branch alvo padrão para novos PRs (detectada via `origin/HEAD` quando vazia). |
| `githubToken` *(segredo)* | — | GitHub PAT criptografado (`repo` / `pull_requests`) salvo em `~/.eddy/secrets.json`. |

### Prioridade de Autenticação
1. **`githubToken` PAT criptografado** (GitHub REST API direta).
2. **GitHub CLI (`gh`) local** (`gh auth login`, com `GH_TELEMETRY=false` e `DO_NOT_TRACK=1` injetados automaticamente).
3. **Fallback somente Git:** branches locais/remotas, Sub-Jiras e contagem de merges continuam funcionando, e **+ Create PR** abre a URL de comparação no navegador.
