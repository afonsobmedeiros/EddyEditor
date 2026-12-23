import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { detectEnvironmentCapabilities, isProcessElevated } from './environmentCapabilities.js';
import { GhostRepoService } from './git/ghostRepoService.js';
import { GitService } from './git/gitService.js';
import { LspManager } from './lspManager.js';
import { detectInstalledShells } from './shells.js';

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const prefix = `${flag}=`;
  const found = args.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

export async function runDoctorCli(args: string[], cwd: string): Promise<number> {
  const asJson = args.includes('--json');
  const cfg = loadConfig(cwd);
  const lsp = new LspManager(cwd, cfg);
  const [capabilities, shells, lspServers] = await Promise.all([
    Promise.resolve(detectEnvironmentCapabilities()),
    Promise.resolve(detectInstalledShells(cfg.terminal.customProfiles)),
    Promise.resolve(lsp.toServerHooks().getDetectedServers()),
  ]);

  const report = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    elevated: isProcessElevated(),
    cwd,
    capabilities,
    shells: shells.map((s) => ({ id: s.id, name: s.name })),
    lspServers: lspServers.map((s) => ({
      id: s.id,
      languageId: s.languageId,
      name: s.name,
      detected: s.detected,
    })),
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Eddy Doctor (${report.platform}/${report.arch}, Node ${report.node}, elevated=${report.elevated})`);
    console.log(`Shells detected: ${report.shells.length}`);
    console.log(
      `LSPs detected: ${report.lspServers.filter((s) => s.detected).length}/${report.lspServers.length}`,
    );
    for (const s of report.lspServers.filter((x) => x.detected)) {
      console.log(`  ✓ ${s.languageId}: ${s.name}`);
    }
  }
  return 0;
}

export async function runFsCli(args: string[], cwd: string): Promise<number> {
  const asJson = args.includes('--json');
  const sub = (args[0] || 'tree').toLowerCase();

  if (sub === 'read') {
    const target = args[1];
    if (!target) {
      console.error('Usage: eddy fs read <file> [--lines START:END] [--json]');
      return 1;
    }
    const abs = path.resolve(cwd, target);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      console.error(`[eddy fs] File not found: ${target}`);
      return 1;
    }
    const allLines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    const linesFlag = getFlagValue(args, '--lines');
    let start = 1;
    let end = Math.min(allLines.length, 200);
    if (linesFlag) {
      const [sRaw, eRaw] = linesFlag.split(':');
      start = Math.max(1, Number(sRaw) || 1);
      end = Math.min(allLines.length, Number(eRaw) || start + 199);
    }
    const slice = allLines.slice(start - 1, end);
    if (asJson) {
      console.log(JSON.stringify({ path: target, totalLines: allLines.length, startLine: start, endLine: end, lines: slice }, null, 2));
    } else {
      slice.forEach((l, i) => console.log(`${start + i}: ${l}`));
    }
    return 0;
  }

  if (sub === 'search') {
    const query = args[1];
    if (!query) {
      console.error('Usage: eddy fs search <query> [--max N] [--json]');
      return 1;
    }
    const max = Math.max(1, Math.min(200, Number(getFlagValue(args, '--max')) || 50));
    const needle = query.toLowerCase();
    const matches: Array<{ file: string; line: number; text: string }> = [];
    const walk = (dir: string) => {
      if (matches.length >= max) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (matches.length >= max) break;
        if (e.name === '.git' || e.name === 'node_modules' || e.name === 'dist') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full);
        } else if (e.isFile()) {
          try {
            const st = fs.statSync(full);
            if (st.size > 512 * 1024) continue;
            const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].toLowerCase().includes(needle)) {
                matches.push({
                  file: path.relative(cwd, full).replace(/\\/g, '/'),
                  line: i + 1,
                  text: lines[i].trim().slice(0, 160),
                });
                if (matches.length >= max) break;
              }
            }
          } catch {
            // ignore binary/unreadable
          }
        }
      }
    };
    walk(cwd);
    if (asJson) {
      console.log(JSON.stringify({ query, matches }, null, 2));
    } else {
      for (const m of matches) console.log(`${m.file}:${m.line}: ${m.text}`);
    }
    return 0;
  }

  // default: tree
  const targetDir = args[1] && !args[1].startsWith('-') ? path.resolve(cwd, args[1]) : cwd;
  const maxDepth = Math.max(1, Math.min(6, Number(getFlagValue(args, '--depth')) || 3));
  const out: string[] = [];
  const walkTree = (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= 400) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= 400) break;
      if (e.name === '.git' || e.name === 'node_modules' || e.name === 'dist') continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(targetDir, full).replace(/\\/g, '/');
      out.push(e.isDirectory() ? `${rel}/` : rel);
      if (e.isDirectory()) walkTree(full, depth + 1);
    }
  };
  walkTree(targetDir, 1);
  if (asJson) {
    console.log(JSON.stringify({ root: targetDir, entries: out }, null, 2));
  } else {
    for (const item of out) console.log(item);
  }
  return 0;
}

export async function runGitCli(args: string[], cwd: string): Promise<number> {
  const asJson = args.includes('--json');
  const sub = (args[0] || 'status').toLowerCase();
  const git = new GitService(cwd);

  if (sub === 'branches') {
    const data = await git.getBranches();
    if (asJson) console.log(JSON.stringify(data, null, 2));
    else {
      for (const b of data.branches) {
        console.log(`${b.current ? '* ' : '  '}${b.name}${b.isRemote ? ' (remote)' : ''}`);
      }
    }
    return 0;
  }

  if (sub === 'diff') {
    const file = args[1] && !args[1].startsWith('-') ? args[1] : '';
    if (!file) {
      console.error('Usage: eddy git diff <file> [--staged] [--max-lines N] [--json]');
      return 1;
    }
    const staged = args.includes('--staged');
    const maxLines = Math.max(10, Math.min(2000, Number(getFlagValue(args, '--max-lines')) || 200));
    const res = await git.getDiff(file, staged);
    const lines = res.diff.split(/\r?\n/);
    const truncated = lines.length > maxLines ? [...lines.slice(0, maxLines), `... (${lines.length - maxLines} more lines)`].join('\n') : res.diff;
    if (asJson) console.log(JSON.stringify({ ...res, diff: truncated }, null, 2));
    else console.log(truncated);
    return 0;
  }

  if (sub === 'ghost') {
    const ghostAction = (args[1] || 'status').toLowerCase();
    const status = await git.getStatus();
    const workTree = status.repoRoot || cwd;
    const untracked = status.files.filter((f) => f.untracked);
    const ghost = new GhostRepoService(cwd);
    if (ghostAction === 'snapshot') {
      const msg = getFlagValue(args, '--message');
      const res = await ghost.snapshotFiles(workTree, untracked.map((f) => f.repoPath), msg);
      if (asJson) console.log(JSON.stringify(res, null, 2));
      else console.log(res.summary);
      return res.ok ? 0 : 1;
    }
    const gs = await ghost.getStatus(workTree, untracked);
    if (asJson) console.log(JSON.stringify(gs, null, 2));
    else {
      console.log(`Ghost Repo (${gs.files.length} file(s), ${gs.commits.length} snapshot(s))`);
      for (const f of gs.files) console.log(`  [${f.status.toUpperCase()}] ${f.path}`);
    }
    return 0;
  }

  // default: status
  const status = await git.getStatus();
  if (asJson) {
    console.log(JSON.stringify(status, null, 2));
  } else {
    console.log(`Branch: ${status.branch} (staged=${status.stagedCount}, unstaged=${status.unstagedCount}, untracked=${status.untrackedCount})`);
    for (const f of status.files) {
      console.log(`  ${f.displayCode} ${f.path}`);
    }
  }
  return 0;
}

export async function runHttpCli(args: string[], cwd: string): Promise<number> {
  const asJson = args.includes('--json');
  const file = args[0];
  if (!file || file.startsWith('-')) {
    console.error('Usage: eddy http <file.http> [--block N] [--json]');
    return 1;
  }
  const abs = path.resolve(cwd, file);
  if (!fs.existsSync(abs)) {
    console.error(`[eddy http] File not found: ${file}`);
    return 1;
  }
  const raw = fs.readFileSync(abs, 'utf8');
  const vars: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*@([A-Za-z0-9_.-]+)\s*=\s*(.+)\s*$/);
    if (m) vars[m[1]] = m[2].trim();
  }
  const interpolate = (s: string) => s.replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);

  const blocks = raw
    .split(/^###.*$/m)
    .map((b) => b.trim())
    .filter((b) => /(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+https?:\/\//i.test(interpolate(b)));

  const blockIdx = Math.max(1, Number(getFlagValue(args, '--block')) || 1) - 1;
  const block = blocks[blockIdx];
  if (!block) {
    console.error(`[eddy http] Request block #${blockIdx + 1} not found (${blocks.length} available).`);
    return 1;
  }

  const lines = interpolate(block).split(/\r?\n/);
  const reqIdx = lines.findIndex((l) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i.test(l.trim()));
  const [method, url] = lines[reqIdx].trim().split(/\s+/);
  const headers: Record<string, string> = {};
  let bodyStart = lines.length;
  for (let i = reqIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) {
      bodyStart = i + 1;
      break;
    }
    const colon = l.indexOf(':');
    if (colon > 0) {
      headers[l.slice(0, colon).trim()] = l.slice(colon + 1).trim();
    }
  }
  const bodyText = lines.slice(bodyStart).join('\n').trim();
  const started = Date.now();
  const resp = await fetch(url, {
    method: method.toUpperCase(),
    headers,
    body: bodyText && !['GET', 'HEAD'].includes(method.toUpperCase()) ? bodyText : undefined,
  });
  const text = await resp.text();
  const latencyMs = Date.now() - started;

  if (asJson) {
    console.log(JSON.stringify({ method: method.toUpperCase(), url, status: resp.status, statusText: resp.statusText, latencyMs, body: text }, null, 2));
  } else {
    console.log(`${method.toUpperCase()} ${url} -> ${resp.status} ${resp.statusText} (${latencyMs}ms)`);
    console.log(text.slice(0, 4000));
  }
  return resp.ok ? 0 : 1;
}
