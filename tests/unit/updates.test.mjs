import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  compareSemVer,
  extractImportantHighlights,
  filterAndSortReleasesForChannel,
  getAccumulatedReleaseNotes,
} from '../../dist/server/updates/versionCompare.js';
import {
  createInstallSnapshot,
  rollbackFromSnapshot,
} from '../../dist/server/updates/snapshotManager.js';
import { checkUpdatePrivileges } from '../../dist/server/updates/privilegeCheck.js';
import { updatePluginWithRollback } from '../../dist/server/updates/pluginUpdater.js';

test('compareSemVer orders stable, beta, and dev versions accurately', () => {
  assert.ok(compareSemVer('0.8.0', '0.7.0') > 0);
  assert.ok(compareSemVer('0.8.0', '0.8.0-beta.1') > 0);
  assert.ok(compareSemVer('0.8.0-beta.2', '0.8.0-beta.1') > 0);
  assert.ok(compareSemVer('0.8.0-beta.1', '0.8.0-dev.1') < 0); // 'b' < 'd' in semver prerelease
  assert.equal(compareSemVer('v0.7.0-beta.1', '0.7.0-beta.1'), 0);
});

test('channel filtering and accumulated release notes sort newest to oldest', () => {
  const releases = [
    { tagName: 'v0.7.0', version: '0.7.0', channel: 'stable', name: '0.7.0', body: '', publishedAt: '', htmlUrl: '', prerelease: false, hasImportantChanges: false, importantHighlights: [], assets: [] },
    { tagName: 'v0.7.1', version: '0.7.1', channel: 'stable', name: '0.7.1', body: 'Fixes', publishedAt: '', htmlUrl: '', prerelease: false, hasImportantChanges: false, importantHighlights: [], assets: [] },
    { tagName: 'v0.8.0-beta.1', version: '0.8.0-beta.1', channel: 'beta', name: '0.8.0-beta.1', body: 'Beta', publishedAt: '', htmlUrl: '', prerelease: true, hasImportantChanges: false, importantHighlights: [], assets: [] },
    { tagName: 'v0.8.0', version: '0.8.0', channel: 'stable', name: '0.8.0', body: '## Importante\n- Config movida', publishedAt: '', htmlUrl: '', prerelease: false, hasImportantChanges: true, importantHighlights: ['Config movida'], assets: [] },
    { tagName: 'v0.9.0-dev.1', version: '0.9.0-dev.1', channel: 'dev', name: '0.9.0-dev.1', body: 'Dev', publishedAt: '', htmlUrl: '', prerelease: true, hasImportantChanges: false, importantHighlights: [], assets: [] },
  ];

  const stableOnly = filterAndSortReleasesForChannel(releases, 'stable');
  assert.deepEqual(stableOnly.map((r) => r.version), ['0.8.0', '0.7.1', '0.7.0']);

  const accumulated = getAccumulatedReleaseNotes(releases, '0.7.0', '0.8.0', 'stable');
  assert.deepEqual(accumulated.map((r) => r.version), ['0.8.0', '0.7.1']);
});

test('extractImportantHighlights detects IMPORTANT / IMPORTANTE markers', () => {
  const md = `
## Novidades
- Novo recurso

## Importante
- A chave antiga foi movida para plugins.settings
- [IMPORTANTE] Comportamento de timeout alterado
`;
  const highlights = extractImportantHighlights(md);
  assert.equal(highlights.length, 2);
  assert.ok(highlights[0].includes('plugins.settings'));
});

test('createInstallSnapshot and rollbackFromSnapshot restore exact files and config.json', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-snap-test-'));
  const installDir = path.join(tmpRoot, 'install');
  const snapsDir = path.join(tmpRoot, 'snapshots');
  const configPath = path.join(tmpRoot, 'config.json');

  fs.mkdirSync(path.join(installDir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'dist', 'app.js'), 'console.log("v1");', 'utf8');
  fs.writeFileSync(configPath, '{"version":1}', 'utf8');

  const snap = createInstallSnapshot({
    version: '0.7.0',
    installDir,
    configPath,
    snapshotsRoot: snapsDir,
  });

  // Simulate failed update corrupting files & config
  fs.writeFileSync(path.join(installDir, 'dist', 'app.js'), 'CORRUPTED', 'utf8');
  fs.writeFileSync(configPath, '{"broken":true}', 'utf8');

  const rollback = rollbackFromSnapshot(snap.snapshotDir);
  assert.equal(rollback.ok, true);
  assert.equal(rollback.restoredFiles, 1);
  assert.equal(rollback.configRestored, true);
  assert.equal(fs.readFileSync(path.join(installDir, 'dist', 'app.js'), 'utf8'), 'console.log("v1");');
  assert.equal(fs.readFileSync(configPath, 'utf8'), '{"version":1}');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('checkUpdatePrivileges reports writable temp directory as directly proceedable', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-priv-test-'));
  const res = checkUpdatePrivileges([tmpDir]);
  assert.equal(res.requiresElevation, false);
  assert.equal(res.canProceedDirectly, true);
  assert.deepEqual(res.unwritableDirs, []);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('updatePluginWithRollback restores plugin directory on failure', async () => {
  const tmpPlugin = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-plug-upd-'));
  const tmpSnaps = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-plug-snaps-'));
  fs.writeFileSync(path.join(tmpPlugin, 'eddy-plugin.json'), '{"id":"demo","version":"1.0.0"}', 'utf8');
  fs.writeFileSync(path.join(tmpPlugin, 'index.js'), 'export const v = 1;', 'utf8');

  const res = await updatePluginWithRollback({
    pluginId: 'demo-test-plugin',
    currentVersion: '1.0.0',
    pluginDir: tmpPlugin,
    snapshotsRoot: tmpSnaps,
    applyFn: async (dir) => {
      fs.writeFileSync(path.join(dir, 'index.js'), 'BROKEN_CODE', 'utf8');
      throw new Error('Simulated plugin extraction failure');
    },
  });

  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, true);
  assert.equal(fs.readFileSync(path.join(tmpPlugin, 'index.js'), 'utf8'), 'export const v = 1;');
  fs.rmSync(tmpPlugin, { recursive: true, force: true });
  fs.rmSync(tmpSnaps, { recursive: true, force: true });
});
