import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DotnetWorkspaceInfo, NetcoredbgInstallResult } from '../../shared/debugTypes.js';
import { inspectDotnetProject } from './launchProfiles.js';

interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GithubReleaseResponse {
  tag_name?: string;
  assets?: GithubReleaseAsset[];
}

const GITHUB_RELEASES_LATEST_URL = 'https://api.github.com/repos/Samsung/netcoredbg/releases/latest';
const GITHUB_RELEASES_LIST_URL = 'https://api.github.com/repos/Samsung/netcoredbg/releases?per_page=5';
const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'bin',
  'obj',
  '.vs',
  '.vscode',
  '.eddy',
  'dist',
  'packages',
  'TestResults',
]);

let activeInstallPromise: Promise<NetcoredbgInstallResult> | null = null;

export function getNetcoredbgInstallDir(): string {
  return path.join(os.homedir(), '.eddy', 'tools', 'netcoredbg');
}

export function getNetcoredbgBinaryName(): string {
  return process.platform === 'win32' ? 'netcoredbg.exe' : 'netcoredbg';
}

export function getNetcoredbgBinaryPath(): string {
  return path.join(getNetcoredbgInstallDir(), getNetcoredbgBinaryName());
}

/**
 * Quickly checks whether the workspace contains a .NET project (.csproj / .sln / .slnx)
 * and distinguishes modern SDK-style .NET Core / .NET 5+ projects from legacy .NET Framework 4.x.
 */
export function detectWorkspaceDotnetStatus(workspaceRoot: string): DotnetWorkspaceInfo {
  let hasDotnet = false;
  let isModernDotnet = false;
  let sampleProject: string | undefined;
  let scannedDirs = 0;
  const maxDirs = 250;

  const scan = (dir: string, depth: number) => {
    if (depth > 4 || isModernDotnet || scannedDirs >= maxDirs) return;
    scannedDirs++;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const subdirs: string[] = [];
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP_SCAN_DIRS.has(e.name) && !e.name.startsWith('.')) {
          subdirs.push(path.join(dir, e.name));
        }
        continue;
      }
      if (!e.isFile()) continue;

      const lower = e.name.toLowerCase();
      const fullPath = path.join(dir, e.name);
      const rel = path.relative(workspaceRoot, fullPath).split(path.sep).join('/');

      if (lower.endsWith('.csproj')) {
        hasDotnet = true;
        if (!sampleProject) sampleProject = rel;
        const info = inspectDotnetProject(fullPath);
        if (!info.isNetFramework) {
          isModernDotnet = true;
          sampleProject = rel;
          return;
        }
      } else if (lower.endsWith('.slnx')) {
        hasDotnet = true;
        isModernDotnet = true;
        sampleProject = rel;
        return;
      } else if (lower.endsWith('.sln')) {
        hasDotnet = true;
        if (!sampleProject) sampleProject = rel;
      }
    }

    for (const sub of subdirs) {
      if (isModernDotnet || scannedDirs >= maxDirs) break;
      scan(sub, depth + 1);
    }
  };

  scan(workspaceRoot, 0);
  return { hasDotnet, isModernDotnet, sampleProject };
}

function selectReleaseAsset(assets: GithubReleaseAsset[]): GithubReleaseAsset | null {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'win32') {
    return (
      assets.find((a) => /^netcoredbg-win64\.zip$/i.test(a.name)) ||
      assets.find((a) => /win64.*\.zip$/i.test(a.name)) ||
      assets.find((a) => /win.*\.zip$/i.test(a.name)) ||
      null
    );
  }

  if (platform === 'linux') {
    if (arch === 'arm64') {
      return (
        assets.find((a) => /^netcoredbg-linux-arm64\.tar\.gz$/i.test(a.name)) ||
        assets.find((a) => /linux.*arm64.*\.tar\.gz$/i.test(a.name)) ||
        null
      );
    }
    return (
      assets.find((a) => /^netcoredbg-linux-amd64\.tar\.gz$/i.test(a.name)) ||
      assets.find((a) => /linux.*(?:amd64|x64).*\.tar\.gz$/i.test(a.name)) ||
      null
    );
  }

  if (platform === 'darwin') {
    if (arch === 'arm64') {
      return (
        assets.find((a) => /osx.*arm64.*\.(?:zip|tar\.gz)$/i.test(a.name)) ||
        assets.find((a) => /osx.*amd64.*\.(?:zip|tar\.gz)$/i.test(a.name)) ||
        assets.find((a) => /osx.*\.(?:zip|tar\.gz)$/i.test(a.name)) ||
        null
      );
    }
    return (
      assets.find((a) => /osx.*amd64.*\.(?:zip|tar\.gz)$/i.test(a.name)) ||
      assets.find((a) => /osx.*\.(?:zip|tar\.gz)$/i.test(a.name)) ||
      null
    );
  }

  return null;
}

function execFileStdout(command: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

async function fetchJsonWithOsFallback<T>(url: string): Promise<T> {
  const headers = {
    'User-Agent': 'eddy-editor',
    Accept: 'application/vnd.github+json',
  };
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } catch (fetchErr) {
    // Fallback to OS HTTP client (curl uses native Windows Schannel / macOS Keychain / Linux CA store,
    // which transparently trusts enterprise root CAs without weakening TLS verification).
    try {
      const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
      const raw = await execFileStdout(
        curlBin,
        ['-fsSL', '-H', 'User-Agent: eddy-editor', '-H', 'Accept: application/vnd.github+json', url],
        30_000,
      );
      return JSON.parse(raw) as T;
    } catch {
      throw fetchErr;
    }
  }
}

async function fetchLatestRelease(): Promise<{ tag: string; asset: GithubReleaseAsset }> {
  let release: GithubReleaseResponse | null = null;
  try {
    release = await fetchJsonWithOsFallback<GithubReleaseResponse>(GITHUB_RELEASES_LATEST_URL);
  } catch {
    const list = await fetchJsonWithOsFallback<GithubReleaseResponse[]>(GITHUB_RELEASES_LIST_URL);
    release = list.find((r) => Array.isArray(r.assets) && r.assets.length > 0) || null;
  }

  if (!release || !Array.isArray(release.assets) || release.assets.length === 0) {
    throw new Error('No downloadable assets found in Samsung/netcoredbg GitHub releases.');
  }

  const asset = selectReleaseAsset(release.assets);
  if (!asset) {
    throw new Error(`No prebuilt netcoredbg release asset found for ${process.platform}/${process.arch}.`);
  }

  return {
    tag: release.tag_name || 'latest',
    asset,
  };
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'eddy-editor' },
      redirect: 'follow',
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      throw new Error(`Download failed with HTTP ${res.status} for ${url}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1024) {
      throw new Error('Downloaded netcoredbg archive appears empty or corrupted.');
    }
    fs.writeFileSync(destPath, buf);
    return;
  } catch (fetchErr) {
    // Fallback to OS native curl (uses Windows Schannel / macOS Keychain / system CA store)
    const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
    try {
      await execFileAsync(curlBin, ['-fsSL', '-A', 'eddy-editor', '-o', destPath, url], 120_000);
    } catch {
      if (process.platform === 'win32') {
        const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Invoke-WebRequest -UseBasicParsing -Uri ${psQuote(url)} -OutFile ${psQuote(destPath)} -Headers @{'User-Agent'='eddy-editor'}`,
          ],
          120_000,
        );
      } else {
        throw fetchErr;
      }
    }

    if (!fs.existsSync(destPath) || fs.statSync(destPath).size < 1024) {
      throw new Error('Downloaded netcoredbg archive appears empty or corrupted.');
    }
  }
}

function execFileAsync(command: string, args: string[], timeoutMs = 90_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, _stdout, stderr) => {
        if (err) {
          const detail = stderr?.trim() || err.message;
          reject(new Error(`Archive extraction failed: ${detail}`));
          return;
        }
        resolve();
      },
    );
  });
}

async function extractArchive(archivePath: string, extractDir: string): Promise<void> {
  fs.mkdirSync(extractDir, { recursive: true });
  const lower = archivePath.toLowerCase();

  if (lower.endsWith('.zip')) {
    if (process.platform === 'win32') {
      const psQuote = (p: string) => `'${p.replace(/'/g, "''")}'`;
      await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath ${psQuote(archivePath)} -DestinationPath ${psQuote(extractDir)} -Force`,
      ]);
      return;
    }
    await execFileAsync('unzip', ['-oq', archivePath, '-d', extractDir]);
    return;
  }

  await execFileAsync('tar', ['-xzf', archivePath, '-C', extractDir]);
}

function isRegularFile(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findExtractedBinaryDir(extractDir: string, binName: string): string | null {
  if (isRegularFile(path.join(extractDir, binName))) {
    return extractDir;
  }
  try {
    const entries = fs.readdirSync(extractDir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const candidateDir = path.join(extractDir, e.name);
      if (isRegularFile(path.join(candidateDir, binName))) {
        return candidateDir;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function runInstallNetcoredbg(): Promise<NetcoredbgInstallResult> {
  const { tag, asset } = await fetchLatestRelease();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-netcoredbg-'));

  try {
    const archivePath = path.join(tempRoot, asset.name);
    const extractDir = path.join(tempRoot, 'extracted');

    await downloadFile(asset.browser_download_url, archivePath);
    await extractArchive(archivePath, extractDir);

    const binName = getNetcoredbgBinaryName();
    const sourceDir = findExtractedBinaryDir(extractDir, binName);
    if (!sourceDir) {
      throw new Error(`Extracted archive "${asset.name}" did not contain "${binName}".`);
    }

    const installDir = getNetcoredbgInstallDir();
    fs.mkdirSync(installDir, { recursive: true });

    // On Linux/macOS, clean up any stale nested directory named "netcoredbg" left by older installs
    const installedPath = path.join(installDir, binName);
    if (process.platform !== 'win32') {
      try {
        if (fs.existsSync(installedPath) && fs.statSync(installedPath).isDirectory()) {
          fs.rmSync(installedPath, { recursive: true, force: true });
        }
      } catch {
        // ignore cleanup errors
      }
    }

    // Copy all extracted binaries/DLLs into ~/.eddy/tools/netcoredbg/
    fs.cpSync(sourceDir, installDir, { recursive: true, force: true });

    if (!isRegularFile(installedPath)) {
      throw new Error(`Installation finished but "${installedPath}" was not found.`);
    }

    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(installedPath, 0o755);
      } catch {
        // ignore chmod failure on non-POSIX mounts
      }
    }

    return {
      installedPath,
      installDir,
      version: tag,
      assetName: asset.name,
    };
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

/**
 * Downloads and installs Samsung's official MIT-licensed `netcoredbg` into `~/.eddy/tools/netcoredbg/`.
 * Concurrent calls share the same in-flight installation promise.
 */
export function installNetcoredbg(): Promise<NetcoredbgInstallResult> {
  if (!activeInstallPromise) {
    activeInstallPromise = runInstallNetcoredbg().finally(() => {
      activeInstallPromise = null;
    });
  }
  return activeInstallPromise;
}
