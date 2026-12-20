import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PYGAME_SHIM = `
import base64, io, json, os, runpy, sys, threading, time
os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
import pygame

_max_fps = max(5, min(60, int(os.environ.get("EDDY_PYGAME_FPS", "30"))))
_min_interval = 1.0 / _max_fps
_last_sent = 0.0
_orig_flip = pygame.display.flip
_orig_update = pygame.display.update

def _emit_frame():
    global _last_sent
    now = time.monotonic()
    if now - _last_sent < _min_interval:
        return
    surf = pygame.display.get_surface()
    if surf is None:
        return
    _last_sent = now
    buf = io.BytesIO()
    pygame.image.save(surf, buf, "frame.png")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    w, h = surf.get_size()
    sys.stdout.write(f"__EDDY_FRAME__:{w}:{h}:{b64}\\n")
    sys.stdout.flush()

def _patched_flip():
    _orig_flip()
    _emit_frame()

def _patched_update(*args, **kwargs):
    _orig_update(*args, **kwargs)
    _emit_frame()

pygame.display.flip = _patched_flip
pygame.display.update = _patched_update

def _map_key(name):
    key_map = {
        "arrowup": "UP",
        "arrowdown": "DOWN",
        "arrowleft": "LEFT",
        "arrowright": "RIGHT",
        " ": "SPACE",
        "spacebar": "SPACE",
        "enter": "RETURN",
        "escape": "ESCAPE",
        "backspace": "BACKSPACE",
        "tab": "TAB",
        "shift": "LSHIFT",
        "control": "LCTRL",
        "alt": "LALT",
    }
    raw = str(name or "")
    low = raw.lower()
    mapped = key_map.get(low, low)
    return getattr(pygame, "K_" + mapped, 0)

def _stdin_loop():
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            ev = json.loads(raw)
            t = ev.get("type")
            if t == "keydown":
                key = _map_key(ev.get("key", ""))
                if key:
                    pygame.event.post(pygame.event.Event(pygame.KEYDOWN, {"key": key, "unicode": ev.get("unicode", "")}))
            elif t == "keyup":
                key = _map_key(ev.get("key", ""))
                if key:
                    pygame.event.post(pygame.event.Event(pygame.KEYUP, {"key": key}))
            elif t == "mousedown":
                pygame.event.post(pygame.event.Event(pygame.MOUSEBUTTONDOWN, {"pos": (int(ev.get("x", 0)), int(ev.get("y", 0))), "button": int(ev.get("button", 1))}))
            elif t == "mouseup":
                pygame.event.post(pygame.event.Event(pygame.MOUSEBUTTONUP, {"pos": (int(ev.get("x", 0)), int(ev.get("y", 0))), "button": int(ev.get("button", 1))}))
            elif t == "mousemove":
                pygame.event.post(pygame.event.Event(pygame.MOUSEMOTION, {"pos": (int(ev.get("x", 0)), int(ev.get("y", 0))), "rel": (0, 0), "buttons": (0, 0, 0)}))
        except Exception:
            pass

threading.Thread(target=_stdin_loop, daemon=True).start()
target = sys.argv[1]
sys.argv = sys.argv[1:]
runpy.run_path(target, run_name="__main__")
`;

let activeStop = null;

export function activate(ctx) {
  let proc = null;
  let sessionCounter = 0;
  let state = {
    sessionId: 0,
    running: false,
    scriptPath: '',
    width: 0,
    height: 0,
    frame: '',
    frameSeq: 0,
    logs: [],
    error: '',
  };

  function stopProc() {
    sessionCounter++;
    const target = proc;
    proc = null;
    state.running = false;
    if (!target) return Promise.resolve();

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      target.once('exit', done);
      target.once('close', done);
      try { target.kill('SIGTERM'); } catch { done(); return; }
      const killTimer = setTimeout(() => {
        try { target.kill('SIGKILL'); } catch {}
        setTimeout(done, 100);
      }, 500);
    });
  }

  activeStop = stopProc;

  function resolvePython() {
    const cfg = ctx.getConfig?.() || {};
    const custom = String(cfg.pythonPath || 'auto').trim();
    if (custom && custom !== 'auto') return custom;

    const venvCandidates = process.platform === 'win32'
      ? [
          path.join(ctx.workspaceRoot, '.venv', 'Scripts', 'python.exe'),
          path.join(ctx.workspaceRoot, 'venv', 'Scripts', 'python.exe'),
        ]
      : [
          path.join(ctx.workspaceRoot, '.venv', 'bin', 'python'),
          path.join(ctx.workspaceRoot, 'venv', 'bin', 'python'),
        ];
    for (const candidate of venvCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return process.platform === 'win32' ? 'python' : 'python3';
  }

  ctx.registerRoute('POST', '/start', async ({ body, res }) => {
    const relPath = String(body?.path || '').trim();
    if (!relPath) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Informe o caminho do arquivo .py.' }));
      return;
    }
    const absPath = path.resolve(ctx.workspaceRoot, relPath);
    if (!fs.existsSync(absPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: `Arquivo não encontrado: ${relPath}` }));
      return;
    }

    await stopProc();
    const mySession = ++sessionCounter;
    const cfg = ctx.getConfig?.() || {};
    const maxFps = Number(cfg.maxFps) || 30;
    const pyBin = resolvePython();

    state = {
      sessionId: mySession,
      running: true,
      scriptPath: relPath,
      width: 0,
      height: 0,
      frame: '',
      frameSeq: 0,
      logs: [`[pygame-preview] Iniciando ${relPath} com ${pyBin} (SDL_VIDEODRIVER=dummy)...`],
      error: '',
    };

    const child = spawn(pyBin, ['-u', '-c', PYGAME_SHIM, absPath], {
      cwd: path.dirname(absPath),
      env: { ...process.env, SDL_VIDEODRIVER: 'dummy', EDDY_PYGAME_FPS: String(maxFps) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    proc = child;

    let buf = '';
    child.stdout.on('data', (chunk) => {
      if (mySession !== sessionCounter) return;
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.startsWith('__EDDY_FRAME__:')) {
          const rest = line.slice('__EDDY_FRAME__:'.length);
          const i1 = rest.indexOf(':');
          const i2 = rest.indexOf(':', i1 + 1);
          if (i1 > 0 && i2 > i1) {
            state.width = Number(rest.slice(0, i1)) || 0;
            state.height = Number(rest.slice(i1 + 1, i2)) || 0;
            state.frame = rest.slice(i2 + 1);
            state.frameSeq++;
          }
        } else if (line) {
          state.logs.push(line);
          if (state.logs.length > 100) state.logs.shift();
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      if (mySession !== sessionCounter) return;
      const txt = chunk.toString('utf8').trim();
      if (txt) {
        state.logs.push(`[stderr] ${txt}`);
        if (state.logs.length > 100) state.logs.shift();
      }
    });

    child.on('error', (err) => {
      if (mySession !== sessionCounter) return;
      state.error = err.message;
      state.running = false;
    });

    child.on('exit', (code) => {
      if (mySession !== sessionCounter) return;
      state.logs.push(`[pygame-preview] Processo encerrado (código ${code ?? 'null'}).`);
      state.running = false;
      if (proc === child) proc = null;
    });

    return { ok: true, sessionId: mySession, scriptPath: relPath };
  });

  ctx.registerRoute('GET', '/frame', async () => {
    return { ...state, logs: [...state.logs] };
  });

  ctx.registerRoute('POST', '/input', async ({ body }) => {
    if (!proc || !proc.stdin?.writable) {
      return { ok: false };
    }
    try {
      proc.stdin.write(JSON.stringify(body || {}) + '\n');
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ctx.registerRoute('POST', '/stop', async () => {
    await stopProc();
    return { ok: true };
  });
}

export async function deactivate() {
  if (activeStop) {
    const fn = activeStop;
    activeStop = null;
    await fn();
  }
}
