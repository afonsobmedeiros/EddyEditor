import type { ToolInstallFailure } from '../shared/types.js';
import { detectEnvironmentCapabilities } from './environmentCapabilities.js';

export interface BuildToolInstallFailureInput {
  toolId: string;
  toolName: string;
  attemptedTarget: string;
  errorCode?: string;
  errorMessage: string;
  officialUrl: string;
  manualSteps: string[];
}

/**
 * Builds a structured, actionable failure response whenever a downloadable tool/dependency
 * cannot be fetched or installed (e.g. broken URL, 404, moved release, proxy/network block).
 *
 * Conditionally enables the AI Agent lookup option ONLY when at least one AI CLI
 * (agy, claude, gemini, codex) is detected on the user's machine.
 */
export function buildToolInstallFailure(input: BuildToolInstallFailureInput): ToolInstallFailure {
  const caps = detectEnvironmentCapabilities();
  const detectedAiClis = caps.aiClis.filter((c) => c.available);
  const canUseAiAssistant = detectedAiClis.length > 0;
  const osName = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
  const arch = process.arch;

  const aiAssistantPrompt = [
    `A instalação automática da dependência "${input.toolName}" (${input.toolId}) no EddyEditor falhou.`,
    `Sistema Operacional: ${osName} (${arch})`,
    `Alvo/Comando tentado: ${input.attemptedTarget}`,
    `Erro retornado: ${input.errorMessage}`,
    `Página oficial conhecida: ${input.officialUrl}`,
    '',
    'Por favor:',
    '1. Verifique se o pacote, feed ou URL oficial de release foi atualizado ou movido.',
    '2. Informe o link oficial mais recente e o comando de instalação seguro para este sistema operacional.',
    '3. Se aplicável, sugira uma alternativa open source equivalente sem coleta de dados.',
    '4. NÃO execute instalações automaticamente sem minha aprovação explícita.',
  ].join('\n');

  return {
    toolId: input.toolId,
    toolName: input.toolName,
    attemptedTarget: input.attemptedTarget,
    errorCode: input.errorCode,
    errorMessage: input.errorMessage,
    officialUrl: input.officialUrl,
    manualSteps: input.manualSteps,
    os: osName,
    arch,
    aiAssistantPrompt,
    canUseAiAssistant,
    detectedAiClis,
  };
}
