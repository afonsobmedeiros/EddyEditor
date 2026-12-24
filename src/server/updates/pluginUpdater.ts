import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UpdateChannel } from '../../shared/updateTypes.js';
import { createInstallSnapshot, rollbackFromSnapshot } from './snapshotManager.js';
import { compareSemVer, isReleaseEligibleForChannel } from './versionCompare.js';

export interface PluginRegistryEntry {
  id: string;
  name: string;
  version: string;
  channel: UpdateChannel;
  minEddyVersion?: string;
  downloadUrl: string;
  sha256?: string;
  notes?: string;
}

export interface PluginUpdateStatus {
  id: string;
  installedVersion: string;
  availableVersion: string | null;
  updateAvailable: boolean;
  compatible: boolean;
  minEddyVersion?: string;
  notes?: string;
  downloadUrl?: string;
}

const DEFAULT_REGISTRY_URL =
  'https://raw.githubusercontent.com/afonsobmedeiros/EddyEditor/main/plugins-registry.json';

export async function fetchPluginRegistry(registryUrl = DEFAULT_REGISTRY_URL): Promise<PluginRegistryEntry[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(registryUrl, {
      headers: { 'User-Agent': 'EddyEditor-PluginUpdater' },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { plugins?: PluginRegistryEntry[] };
    return Array.isArray(data.plugins) ? data.plugins : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function checkPluginUpdates(
  installedPlugins: Array<{ id: string; version: string }>,
  eddyVersion: string,
  channel: UpdateChannel,
): Promise<PluginUpdateStatus[]> {
  const registry = await fetchPluginRegistry();
  return installedPlugins.map((inst) => {
    const candidates = registry
      .filter((r) => r.id === inst.id && isReleaseEligibleForChannel(r.channel || 'stable', channel))
      .sort((a, b) => compareSemVer(b.version, a.version));
    const latest = candidates[0] || null;
    if (!latest) {
      return {
        id: inst.id,
        installedVersion: inst.version,
        availableVersion: null,
        updateAvailable: false,
        compatible: true,
      };
    }
    const updateAvailable = compareSemVer(latest.version, inst.version) > 0;
    const compatible = !latest.minEddyVersion || compareSemVer(eddyVersion, latest.minEddyVersion) >= 0;
    return {
      id: inst.id,
      installedVersion: inst.version,
      availableVersion: latest.version,
      updateAvailable,
      compatible,
      minEddyVersion: latest.minEddyVersion,
      notes: latest.notes,
      downloadUrl: latest.downloadUrl,
    };
  });
}

/**
 * Safely wraps a plugin directory update with an automatic snapshot & rollback on any error.
 */
export async function updatePluginWithRollback(opts: {
  pluginId: string;
  currentVersion: string;
  pluginDir: string;
  snapshotsRoot?: string;
  applyFn: (pluginDir: string) => Promise<void>;
}): Promise<{ ok: boolean; rolledBack: boolean; error?: string }> {
  const snapsRoot = opts.snapshotsRoot || path.join(os.homedir(), '.eddy', 'snapshots', 'plugins', opts.pluginId);
  const snapshot = createInstallSnapshot({
    version: opts.currentVersion,
    installDir: opts.pluginDir,
    snapshotsRoot: snapsRoot,
  });

  try {
    await opts.applyFn(opts.pluginDir);
    if (!fs.existsSync(path.join(opts.pluginDir, 'eddy-plugin.json'))) {
      throw new Error('Updated plugin is missing eddy-plugin.json');
    }
    return { ok: true, rolledBack: false };
  } catch (err) {
    rollbackFromSnapshot(snapshot.snapshotDir);
    return {
      ok: false,
      rolledBack: true,
      error: (err as Error).message,
    };
  }
}
