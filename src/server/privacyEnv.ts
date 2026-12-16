import type { EnvironmentCapabilities, PrivacyConfig } from '../shared/types.js';
import { detectEnvironmentCapabilities } from './environmentCapabilities.js';

export type PrivacyToolScope =
  | 'dotnet'
  | 'powershell'
  | 'gh'
  | 'gemini-cli'
  | 'claude-cli'
  | 'terminal';

/**
 * Builds scoped telemetry opt-out environment variables strictly for the specific
 * third-party tool being invoked — never injecting flags for optional dependencies
 * that are not installed or unrelated to the spawned tool.
 *
 * Existing user-defined environment variables always take precedence.
 */
export function getPrivacyTelemetryEnv(
  privacy?: PrivacyConfig,
  opts?: {
    scope: PrivacyToolScope;
    shellId?: string;
    capabilities?: EnvironmentCapabilities;
  },
): Record<string, string> {
  const env: Record<string, string> = {};
  const scope = opts?.scope;
  if (!scope) return env;

  const thirdPartyEnabled = privacy?.disableThirdPartyTelemetry !== false;
  const aiCliEnabled = privacy?.disableAiCliTelemetry === true;

  const setIfUnset = (key: string, val: string) => {
    if (process.env[key] === undefined) env[key] = val;
  };

  if (scope === 'dotnet') {
    if (thirdPartyEnabled) {
      setIfUnset('DO_NOT_TRACK', '1');
      setIfUnset('DOTNET_CLI_TELEMETRY_OPTOUT', '1');
    }
    return env;
  }

  if (scope === 'powershell') {
    if (thirdPartyEnabled) {
      setIfUnset('DO_NOT_TRACK', '1');
      setIfUnset('POWERSHELL_TELEMETRY_OPTOUT', '1');
    }
    return env;
  }

  if (scope === 'gh') {
    if (thirdPartyEnabled) {
      setIfUnset('DO_NOT_TRACK', '1');
      setIfUnset('GH_TELEMETRY', 'false');
      setIfUnset('GH_NO_UPDATE_NOTIFIER', '1');
    }
    return env;
  }

  if (scope === 'gemini-cli') {
    if (thirdPartyEnabled) {
      setIfUnset('GEMINI_TELEMETRY_ENABLED', 'false');
    }
    return env;
  }

  if (scope === 'claude-cli') {
    if (aiCliEnabled) {
      setIfUnset('DISABLE_TELEMETRY', '1');
      setIfUnset('DISABLE_ERROR_REPORTING', '1');
      setIfUnset('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1');
    }
    return env;
  }

  if (scope === 'terminal') {
    if (!thirdPartyEnabled) return env;
    const caps = opts?.capabilities || detectEnvironmentCapabilities();
    const isPwshShell = opts?.shellId === 'pwsh' || (opts?.shellId || '').toLowerCase().includes('pwsh');

    // Only inject tool-specific opt-out variables when that optional tool is actually installed
    if (isPwshShell || caps.pwsh.available) {
      setIfUnset('POWERSHELL_TELEMETRY_OPTOUT', '1');
    }
    if (caps.dotnet.available) {
      setIfUnset('DOTNET_CLI_TELEMETRY_OPTOUT', '1');
    }
    if (caps.gh.available) {
      setIfUnset('GH_TELEMETRY', 'false');
      setIfUnset('GH_NO_UPDATE_NOTIFIER', '1');
    }
    if (caps.aiClis.some((c) => c.id === 'gemini' && c.available)) {
      setIfUnset('GEMINI_TELEMETRY_ENABLED', 'false');
    }
    if (caps.telemetryToolsDetected.length > 0 || isPwshShell) {
      setIfUnset('DO_NOT_TRACK', '1');
    }
    return env;
  }

  return env;
}
