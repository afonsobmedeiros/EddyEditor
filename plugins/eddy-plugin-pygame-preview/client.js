export function activate(ctx) {
  function openPygameTab(scriptPath) {
    const targetPath = scriptPath || ctx.editor.getActiveFile()?.path || '';
    if (!targetPath || !targetPath.toLowerCase().endsWith('.py')) {
      ctx.ui.notify('Abra um arquivo Python (.py) com Pygame para iniciar o preview.');
      return;
    }

    let pollTimer = null;
    let disposed = false;
    let lastSessionId = -1;
    let lastSeq = -1;

    ctx.ui.openViewTab({
      id: 'pygame-live-preview',
      title: `Pygame: ${targetPath.split('/').pop()}`,
      icon: 'play',
      render(container) {
        container.innerHTML = `
          <div style="display:flex;flex-direction:column;height:100%;background:var(--bg-editor);color:var(--text-primary);">
            <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--border);background:var(--bg-panel);">
              <strong>Pygame Preview</strong>
              <span style="opacity:0.75;font-size:12px;">${targetPath}</span>
              <div style="flex:1"></div>
              <span id="pg-meta" style="font-size:12px;opacity:0.8;">Idle</span>
              <button id="pg-run" type="button" class="icon-btn">▶ Run</button>
              <button id="pg-stop" type="button" class="icon-btn">⏹ Stop</button>
            </div>
            <div style="flex:1;display:flex;align-items:center;justify-content:center;overflow:auto;padding:12px;">
              <img id="pg-screen" tabindex="0" alt="Pygame Output" style="max-width:100%;max-height:100%;border:1px solid var(--border);outline:none;image-rendering:pixelated;background:#000;min-width:320px;min-height:240px;" />
            </div>
            <pre id="pg-logs" style="margin:0;padding:8px 12px;max-height:140px;overflow:auto;border-top:1px solid var(--border);background:var(--bg-panel);font-size:12px;"></pre>
          </div>
        `;

        const img = container.querySelector('#pg-screen');
        const meta = container.querySelector('#pg-meta');
        const logs = container.querySelector('#pg-logs');
        const btnRun = container.querySelector('#pg-run');
        const btnStop = container.querySelector('#pg-stop');

        const sendInput = (payload) => {
          ctx.api.fetch('/input', { method: 'POST', body: JSON.stringify(payload) }).catch(() => {});
        };

        img.addEventListener('keydown', (e) => {
          e.preventDefault();
          sendInput({ type: 'keydown', key: e.key, unicode: e.key.length === 1 ? e.key : '' });
        });
        img.addEventListener('keyup', (e) => {
          e.preventDefault();
          sendInput({ type: 'keyup', key: e.key });
        });
        img.addEventListener('mousedown', (e) => {
          img.focus();
          const r = img.getBoundingClientRect();
          const scaleX = (img.naturalWidth || r.width) / r.width;
          const scaleY = (img.naturalHeight || r.height) / r.height;
          sendInput({ type: 'mousedown', x: Math.round((e.clientX - r.left) * scaleX), y: Math.round((e.clientY - r.top) * scaleY), button: e.button + 1 });
        });

        async function startGame() {
          btnRun.disabled = true;
          try {
            const res = await ctx.api.fetch('/start', { method: 'POST', body: JSON.stringify({ path: targetPath }) });
            if (typeof res?.sessionId === 'number') {
              lastSessionId = res.sessionId;
              lastSeq = -1;
            }
            img.focus();
          } finally {
            btnRun.disabled = false;
          }
        }

        btnRun.addEventListener('click', startGame);
        btnStop.addEventListener('click', () => {
          ctx.api.fetch('/stop', { method: 'POST' }).catch(() => {});
        });

        async function pollFrame() {
          if (disposed) return;
          try {
            const st = await ctx.api.fetch('/frame');
            if (typeof st.sessionId === 'number' && st.sessionId !== lastSessionId) {
              lastSessionId = st.sessionId;
              lastSeq = -1;
            }
            if (st.frame && st.frameSeq > lastSeq) {
              lastSeq = st.frameSeq;
              img.src = 'data:image/png;base64,' + st.frame;
            }
            meta.textContent = st.running ? `Running · ${st.width}x${st.height}` : 'Stopped';
            logs.textContent = (st.logs || []).join('\n');
          } catch {}
          if (!disposed) {
            pollTimer = setTimeout(pollFrame, 50);
          }
        }

        startGame().catch(() => {});
        pollTimer = setTimeout(pollFrame, 50);

        return () => {
          disposed = true;
          if (pollTimer) clearTimeout(pollTimer);
          ctx.api.fetch('/stop', { method: 'POST' }).catch(() => {});
        };
      },
    });
  }

  ctx.ui.registerCommand({
    id: 'preview-active',
    title: 'Pygame: Preview Active File',
    subtitle: 'Executa o jogo Pygame em uma aba do editor',
    run: () => openPygameTab(),
  });
}
