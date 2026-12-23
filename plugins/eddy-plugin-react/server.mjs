import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

let cachedEsbuild = null;
async function loadEsbuild(workspaceRoot) {
  if (cachedEsbuild) return cachedEsbuild;
  const searchRoots = [
    workspaceRoot,
    process.cwd(),
    path.dirname(process.argv[1] || process.cwd()),
    path.resolve(path.dirname(process.argv[1] || process.cwd()), '..', '..'),
  ].filter(Boolean);

  for (const base of searchRoots) {
    try {
      const req = createRequire(path.join(base, 'package.json'));
      cachedEsbuild = req('esbuild');
      return cachedEsbuild;
    } catch {
      // try next root
    }
  }
  cachedEsbuild = await import('esbuild');
  return cachedEsbuild;
}

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', '.eddy']);

export function extractPropsFromSource(source) {
  const props = [];
  const ifaceMatch = /(?:interface|type)\s+\w*Props\w*\s*(?:=\s*)?\{([\s\S]*?)\}/m.exec(source);
  if (!ifaceMatch) return props;
  const body = ifaceMatch[1];
  for (const line of body.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(\?)?\s*:\s*([^;,\n]+)/.exec(line);
    if (!m) continue;
    const name = m[1];
    const optional = Boolean(m[2]);
    const rawType = m[3].trim();
    let defaultValue = '';
    if (/boolean/i.test(rawType)) defaultValue = true;
    else if (/number/i.test(rawType)) defaultValue = 42;
    else if (/\[\]|Array</i.test(rawType)) defaultValue = [];
    else if (/string/i.test(rawType)) defaultValue = `Demo ${name}`;
    else defaultValue = null;
    props.push({ name, optional, type: rawType, defaultValue });
  }
  return props;
}

export function discoverReactComponents(rootDir, maxFiles = 120) {
  const results = [];
  function walk(dir, depth) {
    if (depth > 6 || results.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          walk(path.join(dir, entry.name), depth + 1);
        }
      } else if (/\.(tsx|jsx)$/i.test(entry.name)) {
        const abs = path.join(dir, entry.name);
        const rel = path.relative(rootDir, abs).split(path.sep).join('/');
        let props = [];
        try {
          const src = fs.readFileSync(abs, 'utf8');
          props = extractPropsFromSource(src);
        } catch {
          // ignore
        }
        results.push({ name: entry.name, relPath: rel, props });
      }
    }
  }
  walk(rootDir, 0);
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export function matchMockRoute(routes, method, urlPath) {
  const upperMethod = (method || 'GET').toUpperCase();
  for (const r of routes) {
    if ((r.method || 'GET').toUpperCase() !== upperMethod) continue;
    const pattern = String(r.path || '');
    if (pattern === urlPath) return r;
    const regexStr = '^' + pattern.replace(/:[^/]+/g, '[^/]+') + '$';
    if (new RegExp(regexStr).test(urlPath)) return r;
  }
  return null;
}

const FALLBACK_REACT_SHIM = `
const ReactShim = (() => {
  const Fragment = Symbol.for('eddy.react.fragment');
  let hookState = [];
  let hookIdx = 0;
  let rerenderFn = null;

  function useState(init) {
    const idx = hookIdx++;
    if (!(idx in hookState)) hookState[idx] = typeof init === 'function' ? init() : init;
    const setState = (val) => {
      hookState[idx] = typeof val === 'function' ? val(hookState[idx]) : val;
      if (rerenderFn) rerenderFn();
    };
    return [hookState[idx], setState];
  }
  function useEffect(fn) { try { fn(); } catch {} }
  function useMemo(fn) { return fn(); }
  function useCallback(fn) { return fn; }
  function useRef(val) { return { current: val }; }

  function createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children: children.flat(Infinity) } };
  }
  function jsx(type, props) {
    return { type, props: props || {} };
  }
  function toDom(node) {
    if (node == null || typeof node === 'boolean') return document.createTextNode('');
    if (typeof node === 'string' || typeof node === 'number') return document.createTextNode(String(node));
    if (Array.isArray(node)) {
      const frag = document.createDocumentFragment();
      for (const c of node) frag.appendChild(toDom(c));
      return frag;
    }
    if (node.type === Fragment) {
      return toDom(node.props?.children);
    }
    if (typeof node.type === 'function') {
      return toDom(node.type(node.props || {}));
    }
    const el = document.createElement(String(node.type || 'div'));
    for (const [k, v] of Object.entries(node.props || {})) {
      if (k === 'children' || v == null || v === false) continue;
      if (k === 'className') el.className = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
    if (node.props?.children != null) el.appendChild(toDom(node.props.children));
    return el;
  }
  function renderRoot(container, Component, props) {
    rerenderFn = () => {
      hookIdx = 0;
      container.innerHTML = '';
      container.appendChild(toDom(createElement(Component, props)));
    };
    rerenderFn();
  }
  return { Fragment, createElement, jsx, jsxs: jsx, useState, useEffect, useMemo, useCallback, useRef, renderRoot };
})();
export default ReactShim;
export const { Fragment, createElement, jsx, jsxs, useState, useEffect, useMemo, useCallback, useRef, renderRoot } = ReactShim;
`;

export async function bundleIsolatedComponent({ absFile, workspaceRoot, propsObj }) {
  const hasLocalReact = fs.existsSync(path.join(workspaceRoot, 'node_modules', 'react', 'package.json'));
  const hasLocalReactDom = fs.existsSync(path.join(workspaceRoot, 'node_modules', 'react-dom', 'package.json'));
  const useLocalReact = hasLocalReact && hasLocalReactDom;
  const posixEntry = absFile.split(path.sep).join('/');

  const harnessCode = useLocalReact
    ? `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import * as Mod from ${JSON.stringify(posixEntry)};
      const Comp = Mod.default || Object.values(Mod).find((v) => typeof v === 'function');
      const props = ${JSON.stringify(propsObj || {})};
      class ErrorBoundary extends React.Component {
        constructor(p) { super(p); this.state = { error: null }; }
        static getDerivedStateFromError(error) { return { error }; }
        render() {
          if (this.state.error) {
            return React.createElement('pre', { style: { color: '#f87171', padding: '12px', whiteSpace: 'pre-wrap' } }, String(this.state.error.stack || this.state.error));
          }
          return this.props.children;
        }
      }
      const rootEl = document.getElementById('root');
      if (!Comp) {
        rootEl.innerHTML = '<div style="color:#fbbf24;padding:12px">No exported React component found in this file.</div>';
      } else {
        createRoot(rootEl).render(React.createElement(ErrorBoundary, null, React.createElement(Comp, props)));
      }
    `
    : `
      import React, { renderRoot } from 'eddy-react-shim';
      import * as Mod from ${JSON.stringify(posixEntry)};
      const Comp = Mod.default || Object.values(Mod).find((v) => typeof v === 'function');
      const props = ${JSON.stringify(propsObj || {})};
      const rootEl = document.getElementById('root');
      try {
        if (!Comp) {
          rootEl.innerHTML = '<div style="color:#fbbf24;padding:12px">No exported React component found in this file.</div>';
        } else {
          renderRoot(rootEl, Comp, props);
        }
      } catch (err) {
        rootEl.innerHTML = '<pre style="color:#f87171;padding:12px;white-space:pre-wrap">' + String(err && err.stack || err) + '</pre>';
      }
    `;

  const shimPlugin = {
    name: 'eddy-react-isolated',
    setup(build) {
      build.onResolve({ filter: /^eddy-react-shim(\/jsx-runtime|\/jsx-dev-runtime)?$/ }, () => ({
        path: 'eddy-react-shim',
        namespace: 'eddy-shim',
      }));
      if (!useLocalReact) {
        build.onResolve({ filter: /^react(\/jsx-runtime|\/jsx-dev-runtime)?$/ }, () => ({
          path: 'eddy-react-shim',
          namespace: 'eddy-shim',
        }));
      }
      build.onLoad({ filter: /.*/, namespace: 'eddy-shim' }, () => ({
        contents: FALLBACK_REACT_SHIM,
        loader: 'js',
      }));
      // Auto-stub missing CSS or unknown bare modules so isolated components never crash on unrelated imports
      build.onResolve({ filter: /\.css$/ }, (args) => {
        const resolved = path.resolve(args.resolveDir, args.path);
        if (!fs.existsSync(resolved)) {
          return { path: args.path, namespace: 'eddy-empty-css' };
        }
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'eddy-empty-css' }, () => ({ contents: '', loader: 'css' }));
    },
  };

  const esbuild = await loadEsbuild(workspaceRoot);
  const result = await esbuild.build({
    stdin: {
      contents: harnessCode,
      resolveDir: workspaceRoot,
      sourcefile: 'eddy-react-harness.tsx',
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    jsxImportSource: useLocalReact ? 'react' : 'eddy-react-shim',
    nodePaths: [path.join(workspaceRoot, 'node_modules')],
    plugins: [shimPlugin],
    define: { 'process.env.NODE_ENV': '"development"' },
  });

  const jsFile = result.outputFiles.find((f) => f.path.endsWith('.js')) || result.outputFiles[0];
  const cssFile = result.outputFiles.find((f) => f.path.endsWith('.css'));
  return {
    js: jsFile ? jsFile.text : '',
    css: cssFile ? cssFile.text : '',
    usedLocalReact: useLocalReact,
  };
}

function openExternalUrl(url) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

export function activate(ctx) {
  const mocksFilePath = path.join(ctx.workspaceRoot, '.eddy', 'react-mocks.json');
  let mockServer = null;
  let mockPort = 4195;
  let scenario = 'default';
  let mockLogs = [];
  let mockRoutes = [
    { method: 'GET', path: '/api/users', status: 200, delayMs: 0, body: [{ id: 1, name: 'Demo User', role: 'Senior Developer', isActive: true }] },
    { method: 'GET', path: '/api/items', status: 200, delayMs: 0, body: [{ id: 1, title: 'Sample Item A' }, { id: 2, title: 'Sample Item B' }] },
    { method: 'POST', path: '/api/orders', status: 201, delayMs: 120, body: { ok: true, id: 101 } },
  ];

  try {
    if (fs.existsSync(mocksFilePath)) {
      const saved = JSON.parse(fs.readFileSync(mocksFilePath, 'utf8'));
      if (Array.isArray(saved.routes)) mockRoutes = saved.routes;
    }
  } catch {
    // use defaults
  }

  let devProc = null;
  let lastChangeTs = Date.now();
  let watcher = null;

  try {
    watcher = fs.watch(ctx.workspaceRoot, { recursive: true }, (_ev, filename) => {
      if (filename && /\.(tsx|jsx|ts|js|css)$/i.test(filename) && !filename.includes('node_modules')) {
        lastChangeTs = Date.now();
      }
    });
  } catch {
    // ignore if recursive watch unsupported
  }

  function startMockApi(port) {
    return new Promise((resolve, reject) => {
      if (mockServer) {
        resolve({ running: true, port: mockPort });
        return;
      }
      mockPort = Number(port) || 4195;
      const srv = http.createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
        const urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        const started = Date.now();
        const match = matchMockRoute(mockRoutes, req.method, urlPath);

        const respond = () => {
          let status = match ? match.status || 200 : 404;
          let payload = match ? match.body : { error: `Mock route not found: ${req.method} ${urlPath}` };
          if (match && scenario === 'empty') {
            payload = Array.isArray(match.body) ? [] : {};
          } else if (match && scenario === 'error') {
            status = 500;
            payload = { error: 'Simulated 500 Internal Server Error (Eddy React Mock)' };
          }
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
          mockLogs.unshift({
            time: new Date().toISOString().slice(11, 19),
            method: req.method || 'GET',
            path: urlPath,
            status,
            elapsedMs: Date.now() - started,
          });
          if (mockLogs.length > 50) mockLogs.pop();
        };

        const delay = match && Number(match.delayMs) > 0 ? Math.min(10000, Number(match.delayMs)) : 0;
        if (delay > 0) setTimeout(respond, delay);
        else respond();
      });
      srv.on('error', reject);
      srv.listen(mockPort, '127.0.0.1', () => {
        mockServer = srv;
        resolve({ running: true, port: mockPort });
      });
    });
  }

  const wrap = (fn) => async (reqCtx) => {
    try {
      return await fn(reqCtx);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  ctx.registerRoute('GET', '/status', wrap(async () => ({
    ok: true,
    mockRunning: Boolean(mockServer),
    mockPort,
    scenario,
    mockRoutes,
    mockLogs: mockLogs.slice(0, 20),
    devRunning: Boolean(devProc && !devProc.killed),
    lastChangeTs,
  })));

  ctx.registerRoute('GET', '/components', wrap(async () => ({
    ok: true,
    components: discoverReactComponents(ctx.workspaceRoot),
  })));

  ctx.registerRoute('POST', '/mock/routes', wrap(async ({ body }) => {
    if (Array.isArray(body.routes)) {
      mockRoutes = body.routes;
      fs.mkdirSync(path.dirname(mocksFilePath), { recursive: true });
      fs.writeFileSync(mocksFilePath, JSON.stringify({ routes: mockRoutes }, null, 2) + '\n', 'utf8');
    }
    if (typeof body.scenario === 'string') {
      scenario = body.scenario;
    }
    return { ok: true, mockRoutes, scenario };
  }));

  ctx.registerRoute('POST', '/mock/start', wrap(async ({ body }) => {
    const cfg = ctx.getConfig?.() || {};
    const res = await startMockApi(body.port || cfg.mockApiPort || 4195);
    return { ok: true, ...res };
  }));

  ctx.registerRoute('POST', '/mock/stop', wrap(async () => {
    if (mockServer) {
      mockServer.close();
      mockServer = null;
    }
    return { ok: true, running: false };
  }));

  ctx.registerRoute('POST', '/mockup/launch', wrap(async ({ body }) => {
    const cfg = ctx.getConfig?.() || {};
    await startMockApi(cfg.mockApiPort || 4195);
    const appUrl = String(body.appUrl || cfg.appUrl || 'http://localhost:5173');
    const devCommand = String(body.devCommand || cfg.devCommand || 'npm run dev');
    const apiEnvVar = String(cfg.apiEnvVar || 'VITE_API_URL');
    if (!devProc || devProc.killed) {
      const shell = process.platform === 'win32' ? 'cmd' : 'sh';
      const args = process.platform === 'win32' ? ['/c', devCommand] : ['-c', devCommand];
      devProc = spawn(shell, args, {
        cwd: ctx.workspaceRoot,
        env: {
          ...process.env,
          [apiEnvVar]: `http://127.0.0.1:${mockPort}`,
          VITE_API_URL: `http://127.0.0.1:${mockPort}`,
          REACT_APP_API_URL: `http://127.0.0.1:${mockPort}`,
        },
        windowsHide: true,
        stdio: 'ignore',
      });
    }
    openExternalUrl(appUrl);
    return { ok: true, appUrl, mockUrl: `http://127.0.0.1:${mockPort}` };
  }));

  ctx.registerRoute('GET', '/preview-html', async ({ query, res }) => {
    const relFile = query.file || '';
    const theme = query.theme === 'light' ? 'light' : 'dark';
    let propsObj = {};
    if (query.props) {
      try {
        propsObj = JSON.parse(query.props);
      } catch {
        propsObj = {};
      }
    }

    let bundleJs = '';
    let bundleCss = '';
    let bundleError = '';

    if (relFile) {
      const abs = path.resolve(ctx.workspaceRoot, relFile);
      if (abs.startsWith(path.resolve(ctx.workspaceRoot)) && fs.existsSync(abs)) {
        try {
          const out = await bundleIsolatedComponent({ absFile: abs, workspaceRoot: ctx.workspaceRoot, propsObj });
          bundleJs = out.js;
          bundleCss = out.css;
        } catch (err) {
          bundleError = err instanceof Error ? err.message : String(err);
        }
      } else {
        bundleError = `Component file not found: ${relFile}`;
      }
    } else {
      bundleError = 'Select a .tsx or .jsx component to preview.';
    }

    const bg = theme === 'light' ? '#f8fafc' : '#0f172a';
    const fg = theme === 'light' ? '#0f172a' : '#e2e8f0';
    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <title>Eddy React Preview — ${relFile || 'Component'}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: ${bg}; color: ${fg}; padding: 20px; min-height: 100vh; }
    ${bundleCss}
  </style>
</head>
<body>
  <div id="root">${bundleError ? `<pre style="color:#f87171;white-space:pre-wrap;font-family:monospace">${bundleError.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>` : ''}</div>
  ${bundleJs ? `<script>${bundleJs.replace(/<\/script>/gi, '<\\/script>')}</script>` : ''}
  <script>
    let lastTs = ${lastChangeTs};
    setInterval(async () => {
      try {
        const token = new URLSearchParams(window.location.search).get('token') || '';
        const r = await fetch('/api/plugins/run/eddy-react/status' + (token ? '?token=' + encodeURIComponent(token) : ''));
        const d = await r.json();
        if (d.lastChangeTs && d.lastChangeTs !== lastTs) {
          window.location.reload();
        }
      } catch {}
    }, 1000);
  </script>
</body>
</html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  return () => {
    if (mockServer) mockServer.close();
    if (devProc && !devProc.killed) devProc.kill();
    if (watcher) watcher.close();
  };
}
