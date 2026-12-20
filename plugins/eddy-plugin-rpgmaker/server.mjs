import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function detectEngine(workspaceRoot, configured) {
  if (configured === 'mv' || configured === 'mz') return configured;
  if (fs.existsSync(path.join(workspaceRoot, 'game.rmmzproject')) || fs.existsSync(path.join(workspaceRoot, 'js', 'rmmz_core.js'))) {
    return 'mz';
  }
  if (fs.existsSync(path.join(workspaceRoot, 'Game.rpgproject')) || fs.existsSync(path.join(workspaceRoot, 'js', 'rpg_core.js'))) {
    return 'mv';
  }
  return 'unknown';
}

function readProjectData(workspaceRoot) {
  const result = { switches: [], variables: [], gameTitle: '' };
  const sysPath = path.join(workspaceRoot, 'data', 'System.json');
  if (fs.existsSync(sysPath)) {
    try {
      const sys = JSON.parse(fs.readFileSync(sysPath, 'utf8'));
      result.gameTitle = String(sys.gameTitle || '');
      if (Array.isArray(sys.switches)) {
        sys.switches.forEach((name, idx) => {
          if (idx > 0 && name) result.switches.push({ id: idx, name: String(name) });
        });
      }
      if (Array.isArray(sys.variables)) {
        sys.variables.forEach((name, idx) => {
          if (idx > 0 && name) result.variables.push({ id: idx, name: String(name) });
        });
      }
    } catch {
      // ignore invalid System.json
    }
  }
  return result;
}

let previewServer = null;
let previewPort = 0;

function startPreviewServer(workspaceRoot) {
  if (previewServer) {
    try { previewServer.close(); } catch {}
    previewServer = null;
    previewPort = 0;
  }

  const rootAbs = path.resolve(workspaceRoot);

  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      let rel = '/';
      try {
        rel = decodeURIComponent(urlPath);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      const trimmed = rel.replace(/^\/+/, '') || 'index.html';
      const abs = path.resolve(rootAbs, trimmed);
      if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Access denied');
        return;
      }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(abs).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      fs.createReadStream(abs).pipe(res);
    });

    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      previewServer = srv;
      previewPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve(previewPort);
    });

    srv.on('error', () => {
      resolve(0);
    });
  });
}

export async function activate(ctx) {
  await startPreviewServer(ctx.workspaceRoot);

  ctx.registerRoute('GET', '/info', async () => {
    const cfg = ctx.getConfig?.() || {};
    const engine = detectEngine(ctx.workspaceRoot, String(cfg.engineVersion || 'auto'));
    const hasIndex = fs.existsSync(path.join(ctx.workspaceRoot, 'index.html'));
    const data = readProjectData(ctx.workspaceRoot);
    if (!previewPort) {
      await startPreviewServer(ctx.workspaceRoot);
    }
    const previewUrl = previewPort ? `http://127.0.0.1:${previewPort}/index.html` : '';
    return { engine, hasIndex, previewUrl, ...data };
  });
}

export function deactivate() {
  if (previewServer) {
    try { previewServer.close(); } catch {}
    previewServer = null;
    previewPort = 0;
  }
}
