import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SVG_PATH = path.join(ROOT, 'assets', 'eddy.svg');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DOCS_ASSETS_DIR = path.join(ROOT, 'docs', 'assets');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEBUG_PORT = 9355;

fs.mkdirSync(PUBLIC_DIR, { recursive: true });
fs.mkdirSync(DOCS_ASSETS_DIR, { recursive: true });

const svgContent = fs.readFileSync(SVG_PATH, 'utf8');
const svgDataUri = `data:image/svg+xml;base64,${Buffer.from(svgContent, 'utf8').toString('base64')}`;

const userDataDir = path.join(ROOT, 'node_modules', '.cache', 'eddy-icon-gen');
fs.rmSync(userDataDir, { recursive: true, force: true });

const chrome = spawn(
  CHROME,
  ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${userDataDir}`, '--no-first-run', '--disable-gpu', 'about:blank'],
  { stdio: 'ignore' },
);

async function waitForTarget() {
  for (let i = 0; i < 30; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Chrome CDP target not found');
}

/**
 * Converts RGBA pixel buffer (top-down) into a Windows ICO DIB (BITMAPINFOHEADER + bottom-up BGRA + AND mask).
 */
function rgbaToIcoBmp(rgba, size) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight (XOR + AND mask)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // BI_RGB

  const xorBuf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const srcRow = (size - 1 - y) * size * 4;
    const dstRow = y * size * 4;
    for (let x = 0; x < size; x++) {
      const s = srcRow + x * 4;
      const d = dstRow + x * 4;
      xorBuf[d] = rgba[s + 2]; // B
      xorBuf[d + 1] = rgba[s + 1]; // G
      xorBuf[d + 2] = rgba[s]; // R
      xorBuf[d + 3] = rgba[s + 3]; // A
    }
  }

  const andRowStride = Math.ceil(size / 32) * 4;
  const andBuf = Buffer.alloc(andRowStride * size, 0);
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const alpha = rgba[(srcY * size + x) * 4 + 3];
      if (alpha < 128) {
        andBuf[y * andRowStride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return Buffer.concat([header, xorBuf, andBuf]);
}

function buildIco(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICON
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(count * 16);
  let offset = 6 + count * 16;

  entries.forEach((e, i) => {
    const base = i * 16;
    dir[base] = e.size >= 256 ? 0 : e.size;
    dir[base + 1] = e.size >= 256 ? 0 : e.size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(e.data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += e.data.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

try {
  const wsUrl = await waitForTarget();
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r));

  let id = 1;
  const pend = new Map();
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const reqId = id++;
      pend.set(reqId, { resolve, reject });
      ws.send(JSON.stringify({ id: reqId, method, params }));
    });
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id && pend.has(m.id)) {
      const p = pend.get(m.id);
      pend.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    }
  });
  await cdp('Runtime.enable');

  const renderSize = async (size) => {
    const res = await cdp('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const img = new Image();
        img.src = ${JSON.stringify(svgDataUri)};
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = ${size};
        canvas.height = ${size};
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, ${size}, ${size});
        ctx.drawImage(img, 0, 0, ${size}, ${size});
        const pngB64 = canvas.toDataURL('image/png').split(',')[1];
        const rgba = Array.from(ctx.getImageData(0, 0, ${size}, ${size}).data);
        return { pngB64, rgba };
      })()`,
    });
    return {
      png: Buffer.from(res.result.value.pngB64, 'base64'),
      rgba: Buffer.from(res.result.value.rgba),
    };
  };

  const icoEntries = [];
  for (const size of [16, 32, 48, 64]) {
    const { rgba } = await renderSize(size);
    icoEntries.push({ size, data: rgbaToIcoBmp(rgba, size) });
  }
  const png256 = (await renderSize(256)).png;
  icoEntries.push({ size: 256, data: png256 });

  const png192 = (await renderSize(192)).png;
  const png512 = (await renderSize(512)).png;
  const icoBuf = buildIco(icoEntries);

  fs.writeFileSync(path.join(ROOT, 'assets', 'eddy.ico'), icoBuf);
  fs.writeFileSync(path.join(ROOT, 'assets', 'eddy-256.png'), png256);
  fs.writeFileSync(path.join(ROOT, 'assets', 'eddy-512.png'), png512);

  fs.copyFileSync(SVG_PATH, path.join(PUBLIC_DIR, 'eddy.svg'));
  fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.ico'), icoBuf);
  fs.writeFileSync(path.join(PUBLIC_DIR, 'eddy-192.png'), png192);
  fs.writeFileSync(path.join(PUBLIC_DIR, 'eddy-512.png'), png512);

  fs.copyFileSync(SVG_PATH, path.join(DOCS_ASSETS_DIR, 'eddy.svg'));
  fs.writeFileSync(path.join(DOCS_ASSETS_DIR, 'eddy-256.png'), png256);
  fs.writeFileSync(path.join(DOCS_ASSETS_DIR, 'favicon.ico'), icoBuf);

  console.log(`✓ Generated assets/eddy.ico (${icoBuf.length} bytes, 16/32/48/64/256px) + PNGs + SVG!`);
  ws.close();
} finally {
  chrome.kill();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {}
}
