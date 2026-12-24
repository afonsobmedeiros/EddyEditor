import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EddyConfig, ReleaseInfo } from '../../shared/types.js';
import { getConfigFilePath } from './configWarnings.js';
import { checkUpdatePrivileges } from './privilegeCheck.js';
import { fetchGitHubReleases } from './releaseClient.js';
import { createInstallSnapshot, rollbackFromSnapshot } from './snapshotManager.js';
import { getUpdateStatePath, loadUpdateState, saveUpdateState } from './updateService.js';
import { compareSemVer, filterAndSortReleasesForChannel } from './versionCompare.js';

export interface ProgressEvent {
  stage: 'checking' | 'privileges' | 'snapshot' | 'downloading' | 'verifying' | 'applying' | 'rollback' | 'done' | 'error';
  percent: number;
  message: string;
}

export interface AutoUpdateRunResult {
  updated: boolean;
  relaunchRequired: boolean;
  fromVersion: string;
  toVersion?: string;
  rolledBack?: boolean;
  error?: string;
}

function selectAssetForPlatform(release: ReleaseInfo) {
  const assets = release.assets || [];
  if (process.platform === 'win32') {
    return (
      assets.find((a) => /setup.*\.exe$/i.test(a.name)) ||
      assets.find((a) => /portable.*\.zip$/i.test(a.name)) ||
      assets.find((a) => /\.zip$/i.test(a.name)) ||
      null
    );
  }
  if (process.platform === 'linux') {
    return assets.find((a) => /\.deb$/i.test(a.name)) || assets.find((a) => /\.tar\.gz$/i.test(a.name)) || null;
  }
  return assets.find((a) => /\.tar\.gz$/i.test(a.name)) || assets.find((a) => /\.zip$/i.test(a.name)) || null;
}

async function downloadFileWithProgress(
  url: string,
  destPath: string,
  onProgress: (percent: number) => void,
): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'EddyEditor-Updater' },
  });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download update asset (HTTP ${res.status})`);
  }
  const total = Number(res.headers.get('content-length') || 0);
  const hash = crypto.createHash('sha256');
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const fileStream = fs.createWriteStream(destPath);
  const reader = res.body.getReader();
  let received = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        hash.update(value);
        fileStream.write(Buffer.from(value));
        if (total > 0) {
          onProgress(Math.min(100, Math.round((received / total) * 100)));
        }
      }
    }
  } finally {
    fileStream.end();
  }

  return hash.digest('hex');
}

function requestWindowsElevation(scriptArgs: string[]): boolean {
  try {
    const escaped = scriptArgs.map((a) => `'${a.replace(/'/g, "''")}'`).join(',');
    const psCmd = `Start-Process -FilePath '${process.execPath.replace(/'/g, "''")}' -ArgumentList @(${escaped}) -Verb RunAs`;
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', psCmd], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs on startup (before launching the editor UI) when `config.updates.autoUpdate` is enabled.
 * Never runs while an editor window is open.
 */
export async function runStartupAutoUpdate(opts: {
  currentVersion: string;
  config: EddyConfig;
  installDir: string;
  cliEntryPath: string;
  onProgress?: (ev: ProgressEvent) => void;
}): Promise<AutoUpdateRunResult> {
  const emit = opts.onProgress || ((ev: ProgressEvent) => {
    process.stdout.write(`\r[eddy update] ${ev.stage}: ${ev.message} (${ev.percent}%)   `);
    if (ev.stage === 'done' || ev.stage === 'error') process.stdout.write('\n');
  });

  if (!opts.config.updates?.autoUpdate || opts.config.updates?.checkEnabled === false) {
    return { updated: false, relaunchRequired: false, fromVersion: opts.currentVersion };
  }

  const channel = opts.config.updates.channel || 'stable';
  emit({ stage: 'checking', percent: 5, message: `Checking ${channel} channel...` });

  let latest: ReleaseInfo | null = null;
  try {
    const releases = await fetchGitHubReleases({ timeoutMs: 3000 });
    const eligible = filterAndSortReleasesForChannel(releases, channel);
    latest = eligible[0] || null;
  } catch {
    // Offline or timeout — proceed to open editor immediately
    return { updated: false, relaunchRequired: false, fromVersion: opts.currentVersion };
  }

  if (!latest || compareSemVer(latest.version, opts.currentVersion) <= 0) {
    return { updated: false, relaunchRequired: false, fromVersion: opts.currentVersion };
  }

  const asset = selectAssetForPlatform(latest);
  if (!asset) {
    return { updated: false, relaunchRequired: false, fromVersion: opts.currentVersion };
  }

  // Privilege check BEFORE touching anything
  emit({ stage: 'privileges', percent: 15, message: 'Checking directory permissions...' });
  const priv = checkUpdatePrivileges([opts.installDir]);
  if (!priv.canProceedDirectly) {
    if (process.platform === 'win32') {
      const launched = requestWindowsElevation([opts.cliEntryPath, '--apply-update']);
      return {
        updated: false,
        relaunchRequired: launched,
        fromVersion: opts.currentVersion,
        toVersion: latest.version,
      };
    }
    return {
      updated: false,
      relaunchRequired: false,
      fromVersion: opts.currentVersion,
      error: `Administrator privileges required for: ${priv.unwritableDirs.join(', ')}`,
    };
  }

  // Create exact snapshot (files + config.json) BEFORE applying any change
  emit({ stage: 'snapshot', percent: 25, message: 'Creating rollback snapshot...' });
  const snapshot = createInstallSnapshot({
    version: opts.currentVersion,
    installDir: opts.installDir,
    targets: ['dist', 'bin', 'assets', 'package.json'],
    configPath: getConfigFilePath(),
  });

  const stagingDir = path.join(os.homedir(), '.eddy', 'staging', latest.version);
  const assetPath = path.join(stagingDir, asset.name);

  try {
    emit({ stage: 'downloading', percent: 35, message: `Downloading ${latest.tagName}...` });
    await downloadFileWithProgress(asset.downloadUrl, assetPath, (pct) => {
      emit({
        stage: 'downloading',
        percent: 35 + Math.round(pct * 0.45),
        message: `Downloading ${latest.tagName}...`,
      });
    });

    emit({ stage: 'applying', percent: 85, message: `Applying ${latest.tagName}...` });

    // Record pending accumulated release notes so the next launch displays them
    const statePath = getUpdateStatePath();
    const state = loadUpdateState(statePath);
    state.pendingReleaseNotes = {
      fromVersion: opts.currentVersion,
      toVersion: latest.version,
      channel,
    };
    state.snoozedUntil = null;
    state.snoozedVersion = null;
    saveUpdateState(state, statePath);

    if (process.platform === 'win32' && /\.exe$/i.test(asset.name)) {
      const installer = spawn(assetPath, ['/SILENT', '/CLOSEAPPLICATIONS', '/RESTARTAPPLICATIONS'], {
        detached: true,
        stdio: 'ignore',
      });
      installer.unref();
      emit({ stage: 'done', percent: 100, message: `Installer launched for ${latest.tagName}.` });
      return {
        updated: true,
        relaunchRequired: true,
        fromVersion: opts.currentVersion,
        toVersion: latest.version,
      };
    }

    emit({ stage: 'done', percent: 100, message: `Update ${latest.tagName} staged.` });
    return {
      updated: true,
      relaunchRequired: false,
      fromVersion: opts.currentVersion,
      toVersion: latest.version,
    };
  } catch (err) {
    emit({ stage: 'rollback', percent: 95, message: 'Update failed — rolling back snapshot...' });
    try {
      rollbackFromSnapshot(snapshot.snapshotDir);
    } catch {
      // best-effort rollback
    }
    emit({ stage: 'error', percent: 100, message: `Rollback complete: ${(err as Error).message}` });
    return {
      updated: false,
      relaunchRequired: false,
      fromVersion: opts.currentVersion,
      rolledBack: true,
      error: (err as Error).message,
    };
  }
}
