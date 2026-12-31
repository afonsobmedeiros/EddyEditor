---
description: Regra obrigatória de isolamento do núcleo (core) contra contaminação por dependências, tipos ou referências de plugins.
---

# Isolamento do Core e Checagem de Dependências de Plugins

O núcleo do **EddyEditor** (`src/client/`, `src/server/`, `src/shared/`) deve permanecer **100% agnóstico e desacoplado** de qualquer plugin específico localizado em `plugins/`.

## 1. Proibições Estritas no Core (`src/`)

- **Zero imports de `plugins/`:** nenhum arquivo em `src/` pode importar código, tipos, estilos ou ativos de `plugins/*` ou de pacotes exclusivos de um plugin.
- **Zero referências hardcoded a plugins específicos:** o core não deve conter lógica condicional, `tab.kind`, tipos compartilhados, rotas, ícones específicos ou nomes de plugins específicos (ex.: `jira`, `eddy-plugin-jira`, `eddy-plugin-react`, `eddy-plugin-rpgmaker`, `eddy-plugin-pygame-preview`, etc.) — exceto no registro genérico de avisos de migração/descoberta se estritamente necessário e isolado.
- **Contratos genéricos via Plugin API:** toda extensão de UI (abas, painéis, comandos, configurações, barras de status, rotas HTTP) deve passar exclusivamente pelos contratos genéricos de `src/shared/pluginTypes.ts`, `src/client/plugins/` e `src/server/plugins/`.
- **Dependências de `package.json`:** o `package.json` raiz não deve conter dependências usadas exclusivamente por plugins; cada plugin gerencia suas próprias dependências ou usa apenas o runtime/SDK exposto pelo core.

## 2. Validação Obrigatória Antes de Cada Commit

Antes de finalizar qualquer tarefa ou executar `git commit`:

1. Verifique que nenhum arquivo em `src/` referencia `plugins/`, IDs de plugins específicos ou tipos dedicados a plugins (ex.: `npm run check:plugin-isolation`, quando configurado, ou busca estática em `src/`).
2. Caso encontre contaminação legada em arquivos tocados pela tarefa, remova o acoplamento migrando para a API genérica de plugins.
3. Nunca adicione novos `tab.kind` ou tipos no core dedicados a um plugin específico — use sempre `kind: 'plugin'` e o sistema genérico de extensões.
