/**
 * Automated Playwright demonstration for EddyEditor Merge Conflict Resolver.
 * Creates a temporary Git repository with a real merge conflict, opens Eddy,
 * clicks the conflicted file in the Git sidebar, selects both branches in order,
 * and captures a screenshot.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const headed = process.argv.includes('--headed');
const port = 4198;

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, stdio: 'pipe', windowsHide: true }).toString('utf8');
}

async function main() {
  const playwright = await import('playwright');
  const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-merge-demo-'));

  // Create real Git merge conflict
  git(demoDir, ['init', '-b', 'main']);
  git(demoDir, ['config', 'user.email', 'demo@example.com']);
  git(demoDir, ['config', 'user.name', 'Demo User']);
  const filePath = path.join(demoDir, 'app.ts');
  fs.writeFileSync(filePath, 'export function greet() {\n  return "Hello";\n}\n', 'utf8');
  git(demoDir, ['add', '.']);
  git(demoDir, ['commit', '-m', 'init']);

  git(demoDir, ['checkout', '-b', 'feature/greeting']);
  fs.writeFileSync(filePath, 'export function greet() {\n  return "Hello from feature/greeting!";\n}\n', 'utf8');
  git(demoDir, ['commit', '-am', 'feature greeting']);

  git(demoDir, ['checkout', 'main']);
  fs.writeFileSync(filePath, 'export function greet() {\n  return "Hello from main (local)!";\n}\n', 'utf8');
  git(demoDir, ['commit', '-am', 'main greeting']);

  try {
    git(demoDir, ['merge', 'feature/greeting']);
  } catch {
    // Expected merge conflict!
  }

  const server = spawn(process.execPath, ['dist/server/cli.js', demoDir, '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let tokenUrl = '';
  server.stdout.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    const m = /https?:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]+/i.exec(text);
    if (m) tokenUrl = m[0];
  });

  try {
    await waitForServer(`http://127.0.0.1:${port}/api/health`);
    const targetUrl = tokenUrl || `http://127.0.0.1:${port}/`;
    const browser = await playwright.chromium.launch({ headless: !headed });
    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    await page.goto(targetUrl, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);

    // Open Git sidebar
    const gitTab = page.locator('#sidebar-tabs button[data-tab="git"], #sidebar-tabs button[title*="Git"]').first();
    await gitTab.waitFor({ state: 'visible', timeout: 8000 });
    await gitTab.click();
    await page.waitForTimeout(800);

    // Click conflicted file app.ts -> opens Merge Conflict Resolver directly!
    const conflictRow = page.locator('.git-file-row[data-git-conflicted="1"]').first();
    await conflictRow.waitFor({ state: 'visible', timeout: 8000 });
    await conflictRow.click();
    await page.waitForTimeout(700);

    // Select Branch Y as well so both are stacked in selection order [#1] then [#2]
    const chkY = page.locator('.merge-chk[data-side="y"]').first();
    if (await chkY.isVisible().catch(() => false)) {
      await chkY.check();
      await page.waitForTimeout(500);
    }

    const outShot = path.join(os.tmpdir(), 'eddy-merge-demo.png');
    await page.screenshot({ path: outShot, fullPage: false });
    console.log(`[demo] Merge screenshot saved: ${outShot}`);
    if (headed) {
      await page.waitForTimeout(4000);
    }
    await browser.close();
  } finally {
    server.kill();
    fs.rmSync(demoDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
