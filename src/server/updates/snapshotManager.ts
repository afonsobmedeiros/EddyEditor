import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SnapshotManifest, SnapshotManifestEntry } from '../../shared/updateTypes.js';

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function collectFilesRecursive(baseDir: string, currentDir: string, out: string[]): void {
  if (!fs.existsSync(currentDir)) return;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(baseDir, abs, out);
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, abs));
    }
  }
}

export interface CreateSnapshotOptions {
  version: string;
  installDir: string;
  /** Relative paths (files or directories) inside installDir to snapshot. Empty = all files in installDir. */
  targets?: string[];
  /** Path to config.json to preserve alongside the installation snapshot. */
  configPath?: string;
  /** Directory where snapshots are stored (defaults to ~/.eddy/snapshots). */
  snapshotsRoot?: string;
}

export interface CreatedSnapshot {
  snapshotDir: string;
  manifest: SnapshotManifest;
}

/**
 * Creates an exact, SHA-256 verified snapshot of the installed files and config.json
 * prior to applying any update.
 */
export function createInstallSnapshot(opts: CreateSnapshotOptions): CreatedSnapshot {
  const snapshotsRoot = opts.snapshotsRoot || path.join(os.homedir(), '.eddy', 'snapshots');
  const safeVer = opts.version.replace(/[^0-9A-Za-z._-]/g, '_');
  const id = `${safeVer}-${Date.now()}`;
  const snapshotDir = path.join(snapshotsRoot, id);
  const filesDir = path.join(snapshotDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });

  const installDir = path.resolve(opts.installDir);
  const relFiles: string[] = [];

  if (opts.targets && opts.targets.length > 0) {
    for (const rel of opts.targets) {
      const abs = path.join(installDir, rel);
      if (!fs.existsSync(abs)) continue;
      const st = fs.statSync(abs);
      if (st.isDirectory()) {
        collectFilesRecursive(installDir, abs, relFiles);
      } else if (st.isFile()) {
        relFiles.push(path.relative(installDir, abs));
      }
    }
  } else {
    collectFilesRecursive(installDir, installDir, relFiles);
  }

  const manifestEntries: SnapshotManifestEntry[] = [];
  for (const rel of relFiles) {
    const src = path.join(installDir, rel);
    const dst = path.join(filesDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    const stat = fs.statSync(src);
    manifestEntries.push({
      relativePath: rel.replace(/\\/g, '/'),
      sha256: sha256File(dst),
      size: stat.size,
    });
  }

  let configBackedUp = false;
  const configPath = opts.configPath ? path.resolve(opts.configPath) : null;
  if (configPath && fs.existsSync(configPath) && fs.statSync(configPath).isFile()) {
    fs.copyFileSync(configPath, path.join(snapshotDir, 'config.json.bak'));
    configBackedUp = true;
  }

  const manifest: SnapshotManifest = {
    id,
    version: opts.version,
    createdAt: new Date().toISOString(),
    installDir,
    configPath,
    configBackedUp,
    files: manifestEntries,
  };

  fs.writeFileSync(
    path.join(snapshotDir, 'snapshot-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8',
  );

  return { snapshotDir, manifest };
}

export interface RollbackResult {
  ok: boolean;
  restoredFiles: number;
  configRestored: boolean;
  mismatches: string[];
}

/**
 * Restores every file and config.json from a snapshot and verifies SHA-256 integrity.
 */
export function rollbackFromSnapshot(snapshotDir: string): RollbackResult {
  const manifestPath = path.join(snapshotDir, 'snapshot-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Snapshot manifest not found: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SnapshotManifest;
  const filesDir = path.join(snapshotDir, 'files');
  const mismatches: string[] = [];
  let restoredFiles = 0;

  for (const entry of manifest.files) {
    const src = path.join(filesDir, entry.relativePath);
    const dst = path.join(manifest.installDir, entry.relativePath);
    if (!fs.existsSync(src)) {
      mismatches.push(`Missing snapshot file: ${entry.relativePath}`);
      continue;
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    const restoredHash = sha256File(dst);
    if (restoredHash !== entry.sha256) {
      mismatches.push(`SHA-256 mismatch after restore: ${entry.relativePath}`);
    } else {
      restoredFiles++;
    }
  }

  let configRestored = false;
  const configBak = path.join(snapshotDir, 'config.json.bak');
  if (manifest.configBackedUp && manifest.configPath && fs.existsSync(configBak)) {
    fs.mkdirSync(path.dirname(manifest.configPath), { recursive: true });
    fs.copyFileSync(configBak, manifest.configPath);
    configRestored = true;
  }

  return {
    ok: mismatches.length === 0,
    restoredFiles,
    configRestored,
    mismatches,
  };
}
