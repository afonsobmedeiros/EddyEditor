import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  EddyConfig,
  InstallableLspId,
  LspInstallPlan,
  ToolInstallFailure,
} from '../shared/types.js';
import { clearEnvironmentCapabilitiesCache, detectEnvironmentCapabilities } from './environmentCapabilities.js';
import { getPrivacyTelemetryEnv } from './privacyEnv.js';
import { buildToolInstallFailure } from './toolInstallFailure.js';

const execFileAsync = promisify(execFile);

export function getManagedLspBaseDir(): string {
  const eddyHome = process.env.EDDY_HOME_DIR || path.join(os.homedir(), '.eddy');
  return path.join(eddyHome, 'tools', 'lsp');
}

export function getManagedLspToolDirs(): string[] {
  const base = getManagedLspBaseDir();
  return [
    path.join(base, 'roslyn'),
    path.join(base, 'csharp-ls'),
    path.join(base, 'ts-ls', 'node_modules', '.bin'),
    path.join(base, 'pyright', 'node_modules', '.bin'),
    path.join(base, 'pyright', 'venv', 'Scripts'),
    path.join(base, 'pyright', 'venv', 'bin'),
    path.join(base, 'pylsp', 'venv', 'Scripts'),
    path.join(base, 'pylsp', 'venv', 'bin'),
  ];
}

export function getLspInstallPlans(): LspInstallPlan[] {
  const caps = detectEnvironmentCapabilities();
  const base = getManagedLspBaseDir();
  const isWin = process.platform === 'win32';
  const venvBin = isWin ? 'Scripts' : 'bin';

  const pyBin = isWin ? 'python' : 'python3';

  // 1. Python — Pyright (open-source engine behind Visual Studio Code's Pylance)
  const pyrightDir = path.join(base, 'pyright');
  const pyrightViaNpm = Boolean(caps.node.npmAvailable);
  const pyrightViaPip = Boolean(caps.python.available && caps.python.pipAvailable);
  const pyrightPrereqMet = pyrightViaNpm || pyrightViaPip;
  const pyrightCmd = pyrightViaNpm
    ? `npm install --prefix "${pyrightDir}" pyright`
    : `${pyBin} -m venv "${path.join(pyrightDir, 'venv')}" && "${path.join(pyrightDir, 'venv', venvBin, isWin ? 'python.exe' : 'python3')}" -m pip install pyright`;

  // 2. Python — pylsp (Python LSP Server)
  const pylspDir = path.join(base, 'pylsp');
  const pylspPrereqMet = Boolean(caps.python.available && caps.python.pipAvailable);
  const pylspCmd = `${pyBin} -m venv "${path.join(pylspDir, 'venv')}" && "${path.join(pylspDir, 'venv', venvBin, isWin ? 'python.exe' : 'python3')}" -m pip install python-lsp-server`;

  // 3. C# / .NET — Microsoft Roslyn LSP (Visual Studio 2026 engine)
  const roslynDir = path.join(base, 'roslyn');
  const dotnetMet = Boolean(caps.dotnet.available);
  const roslynCmd = `dotnet tool install --tool-path "${roslynDir}" roslyn-language-server --prerelease`;

  // 4. C# / .NET — csharp-ls (MIT open-source lightweight C# LSP)
  const csharpLsDir = path.join(base, 'csharp-ls');
  const csharpLsCmd = `dotnet tool install --tool-path "${csharpLsDir}" csharp-ls`;

  // 5. TypeScript / JavaScript — typescript-language-server + typescript
  const tsLsDir = path.join(base, 'ts-ls');
  const npmMet = Boolean(caps.node.npmAvailable);
  const tsLsCmd = `npm install --prefix "${tsLsDir}" typescript typescript-language-server`;

  return [
    {
      serverId: 'pyright',
      name: 'Pyright (Python — VS Code / Pylance Engine)',
      languageId: 'python',
      description: 'Fast open-source static type checker and IntelliSense engine used by Visual Studio Code.',
      ecosystemBadge: 'Python · VS Code standard',
      prerequisite: 'Node.js (npm) or Python 3 (pip)',
      prerequisiteMet: pyrightPrereqMet,
      prerequisiteDetail: pyrightViaNpm
        ? `Using npm (${caps.node.npmPath || 'PATH'})`
        : pyrightViaPip
          ? `Using Python + pip (${caps.python.version || caps.python.path})`
          : !isWin && caps.python.available
            ? `Python (${caps.python.version || caps.python.path}) found, but pip/venv is missing. On Ubuntu/Debian run: sudo apt install python3-pip python3-venv`
            : 'Requires npm (Node.js) or Python 3 with pip installed on your system.',
      installDir: pyrightDir,
      packages: ['pyright'],
      commandPreview: pyrightCmd,
      officialUrl: 'https://github.com/microsoft/pyright/releases',
      manualSteps: [
        'Install via npm: npm install -g pyright',
        'Or via Python pip: pip install pyright',
        'Or use the community fork without Microsoft packaging: pip install basedpyright',
      ],
    },
    {
      serverId: 'pylsp',
      name: 'Python LSP Server (pylsp)',
      languageId: 'python',
      description: 'Community open-source Python Language Server (Jedi + pluggable linters/formatters).',
      ecosystemBadge: 'Python · Open Source',
      prerequisite: 'Python 3 + pip',
      prerequisiteMet: pylspPrereqMet,
      prerequisiteDetail: pylspPrereqMet
        ? `Using Python + pip (${caps.python.version || caps.python.path})`
        : !isWin && caps.python.available
          ? `Python (${caps.python.version || caps.python.path}) found, but pip/venv is missing. On Ubuntu/Debian run: sudo apt install python3-pip python3-venv`
          : 'Requires Python 3 with pip installed on your system.',
      installDir: pylspDir,
      packages: ['python-lsp-server'],
      commandPreview: pylspCmd,
      officialUrl: 'https://github.com/python-lsp/python-lsp-server/releases',
      manualSteps: [
        'Install Python 3 from https://www.python.org/downloads/',
        'Run: pip install python-lsp-server',
        'Refresh LSP Servers in Eddy Settings.',
      ],
    },
    {
      serverId: 'roslyn',
      name: 'Microsoft Roslyn LSP (C# — Visual Studio 2026 Engine)',
      languageId: 'csharp',
      description: 'Official Roslyn Language Server with Pull Diagnostics, .sln/.slnx support, and Visual Studio 2026 parity (run with --telemetryLevel=off).',
      ecosystemBadge: 'C# / .NET · Visual Studio 2026',
      prerequisite: '.NET SDK (dotnet)',
      prerequisiteMet: dotnetMet,
      prerequisiteDetail: dotnetMet
        ? `Using .NET SDK (${caps.dotnet.version || caps.dotnet.path})`
        : 'Requires .NET SDK (dotnet) installed on your system.',
      installDir: roslynDir,
      packages: ['roslyn-language-server'],
      commandPreview: roslynCmd,
      officialUrl: 'https://www.nuget.org/packages/roslyn-language-server',
      manualSteps: [
        'Install .NET SDK from https://dotnet.microsoft.com/download',
        'Run: dotnet tool install --global roslyn-language-server --prerelease',
        'Or install the official C# extension in VS Code (Eddy auto-detects it automatically).',
      ],
    },
    {
      serverId: 'csharp-ls',
      name: 'csharp-ls (C# — Lightweight Open Source)',
      languageId: 'csharp',
      description: 'Lightweight MIT-licensed C# Language Server powered by Roslyn with zero Microsoft extension packaging.',
      ecosystemBadge: 'C# / .NET · Open Source MIT',
      prerequisite: '.NET SDK (dotnet)',
      prerequisiteMet: dotnetMet,
      prerequisiteDetail: dotnetMet
        ? `Using .NET SDK (${caps.dotnet.version || caps.dotnet.path})`
        : 'Requires .NET SDK (dotnet) installed on your system.',
      installDir: csharpLsDir,
      packages: ['csharp-ls'],
      commandPreview: csharpLsCmd,
      officialUrl: 'https://github.com/razzmatazz/csharp-language-server/releases',
      manualSteps: [
        'Install .NET SDK from https://dotnet.microsoft.com/download',
        'Run: dotnet tool install --global csharp-ls',
        'Refresh LSP Servers in Eddy Settings.',
      ],
    },
    {
      serverId: 'ts-ls',
      name: 'TypeScript & JavaScript Language Server',
      languageId: 'typescript',
      description: 'Official TypeScript/JavaScript LSP powering IntelliSense, Go to Definition, Hover, and Diagnostics for .ts, .tsx, .js, and .jsx.',
      ecosystemBadge: 'TypeScript / JavaScript',
      prerequisite: 'Node.js + npm',
      prerequisiteMet: npmMet,
      prerequisiteDetail: npmMet
        ? `Using npm (${caps.node.npmPath || 'PATH'})`
        : 'Requires Node.js + npm installed on your system.',
      installDir: tsLsDir,
      packages: ['typescript', 'typescript-language-server'],
      commandPreview: tsLsCmd,
      officialUrl: 'https://github.com/typescript-language-server/typescript-language-server/releases',
      manualSteps: [
        'Install Node.js LTS from https://nodejs.org/',
        'Run: npm install -g typescript typescript-language-server',
        'Refresh LSP Servers in Eddy Settings.',
      ],
    },
  ];
}

export interface LspInstallResult {
  ok: boolean;
  serverId: InstallableLspId;
  installDir?: string;
  output?: string;
  failure?: ToolInstallFailure;
}

async function execToolCommand(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 180_000,
): Promise<{ stdout: string; stderr: string }> {
  const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  const { stdout, stderr } = await execFileAsync(bin, args, {
    env,
    windowsHide: true,
    shell: isBatch,
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout: stdout || '', stderr: stderr || '' };
}

/**
 * Installs one of Eddy's 5 managed primary Language Servers into `~/.eddy/tools/lsp/<id>/`
 * with full prerequisite validation and structured download-failure recovery.
 */
export async function installManagedLsp(
  serverId: InstallableLspId,
  config: EddyConfig,
  opts?: { simulateDownloadError?: boolean },
): Promise<LspInstallResult> {
  const plans = getLspInstallPlans();
  const plan = plans.find((p) => p.serverId === serverId);
  if (!plan) {
    return {
      ok: false,
      serverId,
      failure: buildToolInstallFailure({
        toolId: serverId,
        toolName: serverId,
        attemptedTarget: serverId,
        errorCode: 'UNSUPPORTED_LSP',
        errorMessage: `Managed installation is only supported for primary LSPs (pyright, pylsp, roslyn, csharp-ls, ts-ls). Configure "${serverId}" manually in Settings → LSP Servers.`,
        officialUrl: 'https://microsoft.github.io/language-server-protocol/implementors/servers/',
        manualSteps: ['Install the server manually and set its executable path in Settings → LSP Servers.'],
      }),
    };
  }

  if (opts?.simulateDownloadError) {
    return {
      ok: false,
      serverId,
      failure: buildToolInstallFailure({
        toolId: plan.serverId,
        toolName: plan.name,
        attemptedTarget: plan.commandPreview,
        errorCode: 'DOWNLOAD_UNAVAILABLE',
        errorMessage: 'Simulated download/feed failure (HTTP 404 Not Found — package or release URL unavailable).',
        officialUrl: plan.officialUrl,
        manualSteps: plan.manualSteps,
      }),
    };
  }

  if (!plan.prerequisiteMet) {
    return {
      ok: false,
      serverId,
      failure: buildToolInstallFailure({
        toolId: plan.serverId,
        toolName: plan.name,
        attemptedTarget: plan.commandPreview,
        errorCode: 'MISSING_PREREQUISITE',
        errorMessage: `Missing prerequisite: ${plan.prerequisite}. ${plan.prerequisiteDetail}`,
        officialUrl: plan.officialUrl,
        manualSteps: plan.manualSteps,
      }),
    };
  }

  const caps = detectEnvironmentCapabilities();
  fs.mkdirSync(plan.installDir, { recursive: true });
  const isWin = process.platform === 'win32';

  try {
    let combinedOutput = '';

    if (serverId === 'pyright') {
      if (caps.node.npmAvailable && caps.node.npmPath) {
        const res = await execToolCommand(
          caps.node.npmPath,
          ['install', '--prefix', plan.installDir, '--no-audit', '--no-fund', 'pyright'],
          { ...process.env },
        );
        combinedOutput = `${res.stdout}\n${res.stderr}`.trim();
      } else if (caps.python.path) {
        const venvDir = path.join(plan.installDir, 'venv');
        await execToolCommand(caps.python.path, ['-m', 'venv', venvDir], { ...process.env });
        const venvPy = path.join(venvDir, isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');
        const res = await execToolCommand(venvPy, ['-m', 'pip', 'install', '--upgrade', 'pyright'], { ...process.env });
        combinedOutput = `${res.stdout}\n${res.stderr}`.trim();
      }
    } else if (serverId === 'pylsp') {
      const venvDir = path.join(plan.installDir, 'venv');
      await execToolCommand(caps.python.path!, ['-m', 'venv', venvDir], { ...process.env });
      const venvPy = path.join(venvDir, isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');
      const res = await execToolCommand(
        venvPy,
        ['-m', 'pip', 'install', '--upgrade', 'python-lsp-server'],
        { ...process.env },
      );
      combinedOutput = `${res.stdout}\n${res.stderr}`.trim();
    } else if (serverId === 'roslyn' || serverId === 'csharp-ls') {
      const dotnetEnv: NodeJS.ProcessEnv = {
        ...process.env,
        ...getPrivacyTelemetryEnv(config.privacy, { scope: 'dotnet' }),
      };
      const pkgArgs =
        serverId === 'roslyn'
          ? ['tool', 'install', '--tool-path', plan.installDir, 'roslyn-language-server', '--prerelease']
          : ['tool', 'install', '--tool-path', plan.installDir, 'csharp-ls'];
      try {
        const res = await execToolCommand(caps.dotnet.path!, pkgArgs, dotnetEnv);
        combinedOutput = `${res.stdout}\n${res.stderr}`.trim();
      } catch (firstErr) {
        // If already installed in tool-path, try `dotnet tool update`
        const msg = String((firstErr as { stderr?: string; message?: string }).stderr || (firstErr as Error).message || '');
        if (/already installed/i.test(msg)) {
          const updArgs = [...pkgArgs];
          updArgs[1] = 'update';
          const res = await execToolCommand(caps.dotnet.path!, updArgs, dotnetEnv);
          combinedOutput = `${res.stdout}\n${res.stderr}`.trim();
        } else {
          throw firstErr;
        }
      }
    } else if (serverId === 'ts-ls') {
      const res = await execToolCommand(
        caps.node.npmPath!,
        ['install', '--prefix', plan.installDir, '--no-audit', '--no-fund', 'typescript', 'typescript-language-server'],
        { ...process.env },
      );
      combinedOutput = `${res.stdout}\n${res.stderr}`.trim();
    }

    clearEnvironmentCapabilitiesCache();
    return {
      ok: true,
      serverId,
      installDir: plan.installDir,
      output: combinedOutput.slice(-2000),
    };
  } catch (err) {
    const e = err as { code?: string | number; stderr?: string; stdout?: string; message?: string };
    const detail = [e.message, e.stderr?.trim()].filter(Boolean).join('\n').slice(0, 1200);
    return {
      ok: false,
      serverId,
      failure: buildToolInstallFailure({
        toolId: plan.serverId,
        toolName: plan.name,
        attemptedTarget: plan.commandPreview,
        errorCode: e.code !== undefined ? String(e.code) : 'INSTALL_FAILED',
        errorMessage: detail || 'Download or package installation failed.',
        officialUrl: plan.officialUrl,
        manualSteps: plan.manualSteps,
      }),
    };
  }
}
