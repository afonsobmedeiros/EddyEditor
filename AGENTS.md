---
description: Diretrizes obrigatórias de segurança, privacidade, proteção contra vazamento de segredos e dados proprietários no EddyEditor.
---

# Regras de Segurança, Privacidade e Proteção contra Vazamentos

Estas diretrizes são **obrigatórias** para qualquer pessoa ou agente de IA que edite, revise ou faça commit neste repositório.

## 1. Zero Segredos, Tokens ou Credenciais no Repositório

- **Nunca** commite API keys, Personal Access Tokens (PAT), senhas, passkeys, JWTs, cookies de sessão, chaves privadas (`BEGIN ... PRIVATE KEY`), strings de conexão ou arquivos `.env` / `secrets.json` / `.vault.key`.
- Todo segredo em runtime deve ser armazenado exclusivamente no cofre criptografado (`~/.eddy/secrets.json`, AES-256-GCM + DPAPI/PBKDF2) ou lido de variáveis de ambiente — nunca gravado em `config.json`, código-fonte, testes, documentação ou exemplos.
- Nunca inclua credenciais ou headers reais (`Authorization: Bearer ...`, `Basic ...`) em logs, mensagens de erro, fixtures ou screenshots.

## 2. Zero Dados Proprietários ou Corporativos

Este é um projeto **open source público**. É estritamente proibido incluir qualquer referência a entidades privadas, empresas, clientes, times internos ou ambientes corporativos em código, comentários, placeholders, testes, commits, tags, documentação ou screenshots:

- **URLs e domínios internos:** nunca utilize URLs reais de Jira, GitHub Enterprise, Confluence, Bitbucket, Azure DevOps, Slack, intranets ou registros npm privados. Use apenas placeholders genéricos como `https://jira.company.com`, `https://company.atlassian.net`, `https://github.company.com/api/v3` ou `https://example.com`.
- **Chaves e prefixos de tickets:** nunca use prefixos reais de projetos/tickets corporativos em placeholders, comentários, regex de exemplo, testes ou screenshots. Utilize apenas exemplos genéricos: `PROJ`, `APP`, `EDDY`, `DEMO`, `TASK` (ex.: `PROJ-123`, `EDDY-142`).
- **Nomes de projetos, repositórios e serviços privados:** nunca cite nomes de monorepos, serviços internos, soluções ou branches corporativas. Utilize exemplos genéricos como `my-monorepo`, `acme-monorepo`, `SampleWebApi`, `SampleWorker`.
- **Caminhos locais e nomes de usuário:** nunca exponha caminhos com nomes de usuário reais (`C:\Users\<usuario>`, `/Users/<usuario>`, `/home/<usuario>`) ou diretórios reais de trabalho em código, docs ou screenshots.
- **Screenshots e ativos visuais:** antes de adicionar ou atualizar qualquer imagem em `docs/assets/`, revise visualmente cada elemento (sidebar, busca, placeholders, títulos de abas, terminal, URLs, nomes de projetos, usuários e tickets) para garantir ausência total de dados sensíveis ou proprietários.
- **Identidade Git:** todos os commits e tags neste repositório devem usar exclusivamente o e-mail pessoal ou `@users.noreply.github.com` do contribuidor — **nunca** um e-mail corporativo.

## 3. Política de Privacidade e Telemetria

- O núcleo do **EddyEditor** deve manter **zero telemetria própria**, **zero analytics**, **zero cookies** e **zero requisições externas automáticas** em segundo plano.
- Todos os ativos visuais do editor e do GitHub Pages (`docs/`) devem permanecer 100% auto-hospedados (sem Google Fonts, CDNs ou trackers).
- Qualquer integração externa (LSP, DAP, IA, plugins) deve ser estritamente sob demanda ou configurada explicitamente pelo usuário, e novas integrações com potencial de telemetria devem respeitar as variáveis de opt-out do Eddy e ser documentadas na seção de **Privacidade e Uso de Dados**.

## 4. Validação Obrigatória Antes de Cada Commit

Antes de realizar **qualquer** `git commit`:

1. Execute obrigatoriamente a validação automatizada:
   ```bash
   npm run check:staged
   ```
   *(ou `npm run check:security` para auditar o repositório inteiro).*
2. Confirme que o hook de pre-commit está ativo no repositório:
   ```bash
   npm run hooks:install
   ```
3. Confirme que `git config user.email` local não aponta para nenhum e-mail corporativo.
4. **Antes de realizar `git push` ou operações no GitHub**, valide o usuário autenticado na CLI do GitHub com `gh auth status`; caso não seja `afonsobmedeiros`, realize a troca com:
   ```bash
   gh auth switch --user afonsobmedeiros
   ```
   *(ou `gh auth switch` seguido de `gh auth setup-git`, se necessário).*
5. Nunca use `git commit --no-verify` para contornar a verificação de segurança. Caso ocorra um falso positivo legítimo, ajuste a regra com justificativa explícita ou use um exemplo genérico seguro.
