---
description: Regra de segurança, privacidade e validação pré-commit contra vazamento de segredos, tokens e dados proprietários.
trigger: always_on
---

# Segurança, Segredos e Proteção contra Dados Proprietários

Siga rigorosamente todas as diretrizes definidas em `AGENTS.md` na raiz do repositório:

1. **Segredos e Tokens:** Nunca grave tokens, API keys, PATs, senhas, chaves privadas, `.env`, `secrets.json` ou `.vault.key` em qualquer arquivo versionado.
2. **Dados Proprietários:** Nunca inclua nomes de empresas, e-mails corporativos, URLs internas (Jira, GitHub Enterprise, Confluence, Azure DevOps, intranets), nomes de repositórios/serviços privados, prefixos de tickets corporativos ou caminhos locais com nomes de usuário em código, comentários, bundles compilados, documentação, mensagens de commit, tags ou screenshots.
   - Use apenas placeholders genéricos (`PROJ`, `APP`, `EDDY`, `DEMO`, `TASK`, `https://jira.company.com`, `https://github.company.com/api/v3`, `my-monorepo`, `SampleWebApi`).
3. **Privacidade e Telemetria:** Mantenha zero telemetria própria e zero requisições externas automáticas no núcleo do EddyEditor. Sempre propague as flags de opt-out de telemetria aos subprocessos terceiros conforme configuração de privacidade.
4. **Gate Obrigatório Pré-Commit & Identidade GitHub (`gh`):**
   - **Antes de todo `git commit`**, execute `npm run check:staged` (e valide também `npm run check:security` em revisões amplas).
   - Verifique que `git config user.email` no repositório local não é um e-mail corporativo.
   - **Nunca** execute `git commit --no-verify` nem ignore alertas do scanner de segurança sem corrigir a causa raiz.
   - **Antes de todo `git push` ou operação remota no GitHub**, valide a conta ativa com `gh auth status`. Caso o usuário ativo não seja `afonsobmedeiros`, execute `gh auth switch --user afonsobmedeiros` (ou `gh auth switch`) para trocar de conta antes de realizar o push.
