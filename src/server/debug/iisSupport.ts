import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  DebugIisHostingModel,
  IisEnvironmentInfo,
  IisWorkerProcessInfo,
} from '../../shared/debugTypes.js';

export interface IisExpressLaunchSettings {
  profileName?: string;
  applicationUrl?: string;
  sslPort?: number;
  launchBrowser?: boolean;
  launchUrl?: string;
  env: Record<string, string>;
}

export interface PreparedIisExpressSite {
  configPath: string;
  siteName: string;
  httpPort: number;
  sslPort?: number;
  applicationUrl: string;
  browseUrl: string;
  usedCustomConfig: boolean;
  usedProjectWebConfig: boolean;
  tempDir?: string;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function findIisExpressExecutable(overridePath?: string): string | null {
  if (overridePath && overridePath.trim() && fs.existsSync(overridePath.trim())) {
    return overridePath.trim();
  }
  if (process.platform !== 'win32') return null;

  const candidates = [
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'IIS Express', 'iisexpress.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'IIS Express', 'iisexpress.exe'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function detectIisEnvironment(): Omit<IisEnvironmentInfo, 'processes'> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      iisExpressDetected: false,
      hasAspNetCoreModuleV2: false,
      localIisDetected: false,
    };
  }

  const iisExpressPath = findIisExpressExecutable() || undefined;
  const iisDir = iisExpressPath ? path.dirname(iisExpressPath) : '';
  const hasAspNetCoreModuleV2 = Boolean(
    iisDir &&
      (fs.existsSync(path.join(iisDir, 'Asp.Net Core Module', 'V2', 'aspnetcorev2.dll')) ||
        fs.existsSync(path.join(iisDir, 'aspnetcorev2.dll'))),
  );

  const localIisDetected =
    fs.existsSync('C:\\Windows\\System32\\inetsrv\\w3wp.exe') ||
    fs.existsSync('C:\\Windows\\System32\\inetsrv\\appcmd.exe');

  return {
    supported: true,
    iisExpressDetected: Boolean(iisExpressPath),
    iisExpressPath,
    hasAspNetCoreModuleV2,
    localIisDetected,
  };
}

function runPowerShellJson<T>(scriptBody: string): T | null {
  if (process.platform !== 'win32') return null;
  const full = `$ProgressPreference = 'SilentlyContinue'; $ErrorActionPreference = 'SilentlyContinue'; ${scriptBody}`;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: 8000,
      },
    ).trim();
    if (!out) return null;
    return JSON.parse(out) as T;
  } catch {
    return null;
  }
}

export function listIisWorkerProcesses(): IisWorkerProcessInfo[] {
  if (process.platform !== 'win32') return [];

  const raw = runPowerShellJson<
    Array<{ ProcessId?: number; Name?: string; CommandLine?: string }> | { ProcessId?: number; Name?: string; CommandLine?: string }
  >(
    "Get-CimInstance Win32_Process -Filter \"Name='w3wp.exe' OR Name='iisexpress.exe'\" | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
  );

  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const results: IisWorkerProcessInfo[] = [];

  for (const item of list) {
    const pid = Number(item?.ProcessId);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    const name = String(item.Name || '');
    const cmd = String(item.CommandLine || '');

    let appPool: string | undefined;
    let site: string | undefined;

    const apMatch = cmd.match(/-ap\s+"([^"]+)"|-ap\s+(\S+)/i);
    if (apMatch) appPool = apMatch[1] || apMatch[2];

    const iisApMatch = cmd.match(/\/apppool:"([^"]+)"|\/apppool:(\S+)/i);
    if (!appPool && iisApMatch) appPool = iisApMatch[1] || iisApMatch[2];

    const siteMatch = cmd.match(/\/site:"([^"]+)"|\/site:(\S+)/i);
    if (siteMatch) site = siteMatch[1] || siteMatch[2];

    results.push({
      pid,
      name,
      appPool,
      site,
      commandLine: cmd,
    });
  }

  return results.sort((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid);
}

export function getIisEnvironmentWithProcesses(): IisEnvironmentInfo {
  const base = detectIisEnvironment();
  return {
    ...base,
    processes: base.supported ? listIisWorkerProcesses() : [],
  };
}

export function findChildDotnetPid(parentPid: number): number | null {
  if (process.platform !== 'win32') return null;
  const raw = runPowerShellJson<
    Array<{ ProcessId?: number; Name?: string }> | { ProcessId?: number; Name?: string }
  >(
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" | Select-Object ProcessId,Name | ConvertTo-Json -Compress`,
  );
  if (!raw) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  const match = list.find((p) => /^dotnet(\.exe)?$/i.test(String(p?.Name || '')));
  return match && typeof match.ProcessId === 'number' ? match.ProcessId : null;
}

/**
 * Reads Visual Studio's Properties/launchSettings.json for IIS Express settings
 * (`iisSettings.iisExpress` + first `commandName === "IISExpress"` profile).
 */
export function loadIisExpressLaunchSettings(csprojPath: string): IisExpressLaunchSettings | null {
  const lsPath = path.join(path.dirname(csprojPath), 'Properties', 'launchSettings.json');
  try {
    if (!fs.existsSync(lsPath)) return null;
    const raw = fs.readFileSync(lsPath, 'utf8');
    const parsed = JSON.parse(raw) as {
      iisSettings?: {
        iisExpress?: {
          applicationUrl?: string;
          sslPort?: number;
        };
      };
      profiles?: Record<
        string,
        {
          commandName?: string;
          launchBrowser?: boolean;
          launchUrl?: string;
          environmentVariables?: Record<string, string>;
        }
      >;
    };

    const iisExp = parsed.iisSettings?.iisExpress;
    const entries = Object.entries(parsed.profiles || {});
    const iisProfileEntry =
      entries.find(([, p]) => p?.commandName === 'IISExpress') ||
      entries.find(([name]) => name.toLowerCase().includes('iis'));

    const env: Record<string, string> = {};
    if (iisProfileEntry?.[1]?.environmentVariables) {
      for (const [k, v] of Object.entries(iisProfileEntry[1].environmentVariables)) {
        if (v !== undefined && v !== null) env[k] = String(v);
      }
    }

    if (!iisExp && !iisProfileEntry) return null;
    return {
      profileName: iisProfileEntry?.[0] || 'IIS Express',
      applicationUrl: iisExp?.applicationUrl,
      sslPort: typeof iisExp?.sslPort === 'number' && iisExp.sslPort > 0 ? iisExp.sslPort : undefined,
      launchBrowser: iisProfileEntry?.[1]?.launchBrowser,
      launchUrl: iisProfileEntry?.[1]?.launchUrl,
      env,
    };
  } catch {
    return null;
  }
}

export async function getFreeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 5000;
      srv.close(() => resolve(port));
    });
  });
}

function parsePortFromUrl(urlStr?: string): { host: string; port: number } | null {
  if (!urlStr || !urlStr.trim()) return null;
  try {
    const first = urlStr.split(';')[0].trim();
    const u = new URL(first);
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (Number.isFinite(port) && port > 0) {
      return { host: u.hostname || 'localhost', port };
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

/**
 * Generates an isolated temporary `applicationhost.config` derived from IIS Express's
 * machine template so all installed IIS modules (including AspNetCoreModuleV2) work
 * without modifying any file inside the user's repository.
 */
export async function prepareIisExpressSite(opts: {
  iisExpressExe: string;
  projectDir: string;
  dllPath: string;
  siteName?: string;
  applicationUrl?: string;
  sslPort?: number;
  hostingModel?: DebugIisHostingModel;
  customConfigPath?: string;
  launchUrl?: string;
}): Promise<PreparedIisExpressSite> {
  const siteName = (opts.siteName || path.basename(opts.projectDir) || 'EddySite')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .trim();

  const parsedUrl = parsePortFromUrl(opts.applicationUrl);
  const httpPort = parsedUrl ? parsedUrl.port : await getFreeLocalPort();
  const host = parsedUrl?.host || 'localhost';
  const applicationUrl = `http://${host}:${httpPort}`;
  const sslPort = opts.sslPort && opts.sslPort > 0 ? opts.sslPort : undefined;

  const baseBrowse = sslPort ? `https://${host}:${sslPort}` : applicationUrl;
  const relLaunch = (opts.launchUrl || '').trim().replace(/^\/+/, '');
  const browseUrl = relLaunch ? `${baseBrowse}/${relLaunch}` : baseBrowse;

  if (opts.customConfigPath && fs.existsSync(opts.customConfigPath)) {
    return {
      configPath: opts.customConfigPath,
      siteName,
      httpPort,
      sslPort,
      applicationUrl,
      browseUrl,
      usedCustomConfig: true,
      usedProjectWebConfig: true,
    };
  }

  const iisDir = path.dirname(opts.iisExpressExe);
  const machineTemplate = path.join(iisDir, 'AppServer', 'applicationhost.config');
  if (!fs.existsSync(machineTemplate)) {
    throw new Error(`IIS Express template config not found at ${machineTemplate}`);
  }

  let xml = fs.readFileSync(machineTemplate, 'utf8');

  // Ensure AspNetCoreModuleV2 is registered if the DLL exists on disk
  const ancmV2Dll = path.join(iisDir, 'Asp.Net Core Module', 'V2', 'aspnetcorev2.dll');
  if (fs.existsSync(ancmV2Dll)) {
    const hasInGlobal = /<globalModules>[\s\S]*?name="AspNetCoreModuleV2"[\s\S]*?<\/globalModules>/i.test(xml);
    if (!hasInGlobal) {
      xml = xml.replace(
        /<\/globalModules>/i,
        `            <add name="AspNetCoreModuleV2" image="%IIS_BIN%\\Asp.Net Core Module\\V2\\aspnetcorev2.dll" />\n        </globalModules>`,
      );
    }
    const hasInModules = /<modules>[\s\S]*?name="AspNetCoreModuleV2"[\s\S]*?<\/modules>/i.test(xml);
    if (!hasInModules) {
      xml = xml.replace(
        /<\/modules>/i,
        `            <add name="AspNetCoreModuleV2" />\n        </modules>`,
      );
    }
    if (!/name="aspNetCore"/i.test(xml)) {
      xml = xml.replace(
        /<sectionGroup\s+name="system\.webServer">/i,
        `<sectionGroup name="system.webServer">\n            <section name="aspNetCore" overrideModeDefault="Allow" />`,
      );
    }
  }

  const bindingsLines = [
    `                    <binding protocol="http" bindingInformation="*:${httpPort}:${host}" />`,
  ];
  if (host.toLowerCase() === 'localhost') {
    bindingsLines.push(
      `                    <binding protocol="http" bindingInformation="*:${httpPort}:127.0.0.1" />`,
    );
  }
  if (sslPort) {
    bindingsLines.push(
      `                    <binding protocol="https" bindingInformation="*:${sslPort}:${host}" />`,
    );
  }

  const siteBlock = `            <site name="${escapeXmlAttr(siteName)}" id="1" serverAutoStart="true">
                <application path="/" applicationPool="Clr4IntegratedAppPool">
                    <virtualDirectory path="/" physicalPath="${escapeXmlAttr(opts.projectDir)}" />
                </application>
                <bindings>
${bindingsLines.join('\n')}
                </bindings>
            </site>`;

  // Replace the default Development Web Site entry
  const siteRegex = /<site\s+name="Development Web Site"[\s\S]*?<\/site>/i;
  if (siteRegex.test(xml)) {
    xml = xml.replace(siteRegex, siteBlock);
  } else {
    xml = xml.replace(/<sites>/i, `<sites>\n${siteBlock}`);
  }

  // Check if project already has a web.config with <aspNetCore>
  const projectWebConfigPath = path.join(opts.projectDir, 'web.config');
  let usedProjectWebConfig = false;
  if (fs.existsSync(projectWebConfigPath)) {
    try {
      const wc = fs.readFileSync(projectWebConfigPath, 'utf8');
      if (/<aspNetCore\b/i.test(wc)) {
        usedProjectWebConfig = true;
      }
    } catch {
      // ignore unreadable web.config
    }
  }

  if (!usedProjectWebConfig) {
    const hostingModel: DebugIisHostingModel = opts.hostingModel === 'outofprocess' ? 'outofprocess' : 'inprocess';
    const locationBlock = `
    <location path="${escapeXmlAttr(siteName)}" inheritInChildApplications="false">
        <system.webServer>
            <handlers>
                <add name="aspNetCore" path="*" verb="*" modules="AspNetCoreModuleV2" resourceType="Unspecified" />
            </handlers>
            <aspNetCore processPath="dotnet" arguments="${escapeXmlAttr(`"${opts.dllPath}"`)}" stdoutLogEnabled="false" hostingModel="${hostingModel}" />
        </system.webServer>
    </location>
</configuration>`;
    xml = xml.replace(/<\/configuration>\s*$/i, locationBlock);
  }

  const hash = crypto.createHash('sha1').update(`${opts.projectDir}:${siteName}:${httpPort}`).digest('hex').slice(0, 10);
  const tempDir = path.join(os.tmpdir(), `eddy-iisexpress-${hash}`);
  fs.mkdirSync(tempDir, { recursive: true });
  const configPath = path.join(tempDir, 'applicationhost.config');
  fs.writeFileSync(configPath, xml, 'utf8');

  return {
    configPath,
    siteName,
    httpPort,
    sslPort,
    applicationUrl,
    browseUrl,
    usedCustomConfig: false,
    usedProjectWebConfig,
    tempDir,
  };
}

export async function waitForPortListening(host: string, port: number, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const connectHost = host === 'localhost' ? '127.0.0.1' : host;

  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host: connectHost, port });
      const done = (v: boolean) => {
        sock.removeAllListeners();
        try {
          sock.destroy();
        } catch {
          // ignore
        }
        resolve(v);
      };
      sock.setTimeout(500);
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
      sock.once('timeout', () => done(false));
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}
