---
description: Regra obrigatória de verificação funcional ponta a ponta antes de reportar qualquer tarefa como concluída.
---

# Verificação Funcional Obrigatória Antes de Concluir

Nunca reporte uma tarefa, correção ou funcionalidade como finalizada apenas por compilar, passar em análise estática ou "parecer correta" na leitura do código.

Antes de informar ao usuário que a entrega está pronta:

1. **Valide o fluxo real ponta a ponta (como um usuário final):**
   - Teste a integração real entre cliente, servidor, CLI, rotas HTTP, manifestos e ambiente instalado (ex.: `eddy plugin install`, chamadas HTTP reais às rotas, carregamento de módulos ESM, execução de comandos).
   - Verifique explicitamente os contratos de API usados (nomes de campos, formato de retorno, rotas, parâmetros, permissões e headers).
2. **Não assuma sucesso silencioso:**
   - Sempre valide o estado real retornado (códigos HTTP, corpo da resposta, logs de erro, ausência de exceções silenciadas por `catch {}`).
3. **Se não for possível testar algum passo no ambiente atual:**
   - Informe explicitamente o que foi testado e verificado com certeza funcional e o que ainda depende de validação manual do usuário — nunca afirme que está 100% funcional sem evidência direta.
