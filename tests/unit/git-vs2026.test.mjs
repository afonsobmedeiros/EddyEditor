import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GitService } from '../../dist/server/git/gitService.js';
import { parseRemoteUrl } from '../../dist/server/git/hostingProvider.js';

function git(cwd, args) {
  return execFileSync('git', ['-c', 'safe.directory=*', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Eddy Test',
      GIT_AUTHOR_EMAIL: 'eddy-test@example.com',
      GIT_COMMITTER_NAME: 'Eddy Test',
      GIT_COMMITTER_EMAIL: 'eddy-test@example.com',
    },
  });
}

test('parseRemoteUrl detects GitHub default, GitLab native, and Custom providers', () => {
  const gh = parseRemoteUrl('https://github.com/acme/demo-repo.git');
  assert.equal(gh?.providerKind, 'github');
  assert.equal(gh?.projectPath, 'acme/demo-repo');

  const gl = parseRemoteUrl('git@gitlab.com:acme/sub/demo-repo.git');
  assert.equal(gl?.providerKind, 'gitlab');
  assert.equal(gl?.projectPath, 'acme/sub/demo-repo');

  const custom = parseRemoteUrl('https://git.company.com/team/sample-app.git', [
    {
      id: 'corp-custom',
      name: 'Company Git',
      kind: 'custom',
      baseUrl: 'https://git.company.com',
    },
  ]);
  assert.equal(custom?.providerKind, 'custom');
  assert.equal(custom?.projectPath, 'team/sample-app');
  assert.equal(custom?.webUrl, 'https://git.company.com/team/sample-app');
});

test('GitService detects merge conflicts, reads 3-way stages, and resolves conflicts end-to-end', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-git-conflict-'));
  try {
    git(tmp, ['init', '-b', 'main']);
    fs.writeFileSync(path.join(tmp, 'app.txt'), 'line 1\nbase line\nline 3\n', 'utf8');
    git(tmp, ['add', 'app.txt']);
    git(tmp, ['commit', '-m', 'initial']);

    git(tmp, ['checkout', '-b', 'feature/a']);
    fs.writeFileSync(path.join(tmp, 'app.txt'), 'line 1\nfeature change\nline 3\n', 'utf8');
    git(tmp, ['commit', '-am', 'feature change']);

    git(tmp, ['checkout', 'main']);
    fs.writeFileSync(path.join(tmp, 'app.txt'), 'line 1\nmain change\nline 3\n', 'utf8');
    git(tmp, ['commit', '-am', 'main change']);

    // Trigger a real merge conflict
    let mergeFailed = false;
    try {
      git(tmp, ['merge', 'feature/a']);
    } catch {
      mergeFailed = true;
    }
    assert.equal(mergeFailed, true);

    const svc = new GitService(tmp);
    const status = await svc.getStatus();
    assert.equal(status.inMerge, true);
    assert.equal(status.conflictedCount, 1);
    const conflicted = status.files.find((f) => f.repoPath === 'app.txt');
    assert.equal(conflicted?.conflicted, true);
    assert.equal(conflicted?.conflictKind, 'both-modified');

    const stages = await svc.getConflictStages('app.txt');
    assert.equal(stages.isBinary, false);
    assert.match(stages.base || '', /base line/);
    assert.match(stages.ours || '', /main change/);
    assert.match(stages.theirs || '', /feature change/);

    const resolved = await svc.resolveConflict('app.txt', 'theirs');
    assert.equal(resolved.ok, true);
    assert.equal(resolved.status.conflictedCount, 0);
    assert.match(fs.readFileSync(path.join(tmp, 'app.txt'), 'utf8'), /feature change/);

    const overview = await svc.getRepositoryOverview(20);
    assert.ok(overview.commits.length >= 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
