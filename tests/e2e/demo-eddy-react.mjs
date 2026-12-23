/**
 * Automated Playwright demonstration & E2E verification for EddyEditor + Eddy React.
 *
 * Usage:
 *   node tests/e2e/demo-eddy-react.mjs            # headless + saves screenshot
 *   node tests/e2e/demo-eddy-react.mjs --headed   # visible browser live demo
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const headed = process.argv.includes('--headed');
const port = 4199;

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

async function main() {
  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    console.error('[demo] Playwright is not installed. Run: npm install -D playwright && npx playwright install chromium');
    process.exit(1);
  }

  const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-react-demo-'));
  const compPath = path.join(demoDir, 'UserCard.tsx');
  fs.writeFileSync(
    compPath,
    `interface UserCardProps {
  name: string;
  role: string;
  isActive: boolean;
}

export default function UserCard({ name, role, isActive }: UserCardProps) {
  return (
    <div style={{ padding: 20, borderRadius: 10, background: '#1e293b', color: '#f8fafc', maxWidth: 340 }}>
      <h2 style={{ margin: '0 0 6px' }}>{name}</h2>
      <p style={{ margin: '0 0 12px', color: '#94a3b8' }}>{role}</p>
      <span style={{ padding: '3px 10px', borderRadius: 999, background: isActive ? '#16a34a' : '#64748b', fontSize: 12 }}>
        {isActive ? 'Active' : 'Offline'}
      </span>
    </div>
  );
}
`,
    'utf8',
  );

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

    // Click Eddy React sidebar tab specifically in the Activity Bar
    const reactTab = page.locator('#sidebar-tabs button[data-tab*="eddy-react"], #sidebar-tabs button[title*="React"]').first();
    await reactTab.waitFor({ state: 'visible', timeout: 8000 });
    await reactTab.click();
    await page.waitForTimeout(800);

    const previewBtn = page.locator('[data-preview="UserCard.tsx"]').first();
    await previewBtn.waitFor({ state: 'visible', timeout: 8000 });
    await previewBtn.click();
    await page.waitForTimeout(1500);

    const outShot = path.join(os.tmpdir(), 'eddy-react-demo.png');
    await page.screenshot({ path: outShot, fullPage: false });
    console.log(`[demo] Screenshot saved: ${outShot}`);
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
