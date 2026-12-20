# Plugin Eddy — Integração Jira & Fluxo de IA (`jira`)

Plugin oficial instalável de integração com o Jira para o **Eddy Editor**.

## Funcionalidades
- **Jira Server/Data Center (REST v2 + PAT Bearer)** e **Jira Cloud (REST v3 + Basic Auth)** com detecção automática e verificação de permissões via `/mypermissions`
- **Armazenamento criptografado de PAT/API Token** em `~/.eddy/secrets.json` (AES-256-GCM + Windows DPAPI / Secret Service / PBKDF2)
- **Aba dedicada na Sidebar (`Ctrl+Shift+J`)**, abas ricas de visualização de tasks, edição inline, transições de status, comentários com upload de imagens, vínculo de branch Git, Estimativa Original e **Registro de Trabalho (Log Work)**
- **Badge de Inbox na Activity Bar e Polling em Segundo Plano:** contabiliza tasks atribuídas em status configuráveis (`badgeStatuses`, padrão `["Backlog", "To Do"]`), realiza polling periódico (`pollEnabled`, `pollIntervalMinutes` 1–60, padrão `5`) e notifica novas tasks (`notifyNewTasks`)
- **Fluxo de IA (`Gerar Insights` e `Desenvolver Task`):** cria pasta não trackeada `.insights/<JIRA_ID>/` na raiz do repositório Git (via `.git/info/exclude`), exige aprovação humana explícita antes de liberar o desenvolvimento e suporta prompts customizáveis com 15 variáveis de template
- **CLI completa `eddy jira`:** `config`, `test`, `me`, `permissions`, `projects`, `list`, `search`, `view`, `transitions`, `create`, `update`, `transition`, `comment`, `worklog`, `assign`, `insights`, `approve-insights`, `develop`, `link-branch`, `open` (todos com suporte a `--json`)
- **Serviço Inter-Plugin e UI Extension Slot:** exporta API de serviço (`ctx.provideService`) e slot `jira:issue-detail` para plugins dependentes como `jira-github-bridge`

## Variáveis de Ambiente (Fallback Opcional)
Se nenhum token criptografado estiver salvo em `~/.eddy/secrets.json`, o plugin verifica `process.env[jira.tokenEnv]` (padrão `JIRA_TOKEN`), `EDDY_JIRA_TOKEN` e `JIRA_PAT`.

## Instalação
- **Pela UI:** Abra **Configurações → Plugins → + Install Plugin** e selecione esta pasta (`plugins/eddy-plugin-jira`)
- **Pela CLI:** `eddy plugin install ./plugins/eddy-plugin-jira --scope global`
