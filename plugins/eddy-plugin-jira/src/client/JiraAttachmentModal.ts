const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.ogg', '.mov', '.mkv', '.m4v']);
const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.cs', '.py', '.java', '.go', '.rs',
  '.html', '.htm', '.xml', '.xaml', '.csproj', '.sln', '.css', '.scss', '.less', '.sql',
  '.yaml', '.yml', '.toml', '.ini', '.conf', '.env', '.sh', '.bash', '.ps1', '.bat', '.cmd',
  '.md', '.txt', '.log', '.csv', '.http', '.rest',
]);

function getExt(filename: string): string {
  const clean = filename.split('?')[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot) : '';
}

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightCode(code: string, ext: string): string {
  let html = esc(code);
  // Comments
  html = html.replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[^\n]*)/g, '<span style="color:#64748b;font-style:italic">$1</span>');
  // Strings
  html = html.replace(/(&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;|'(?:\\.|[^'])*')/g, '<span style="color:#4ade80">$1</span>');
  // Numbers
  html = html.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span style="color:#fbbf24">$1</span>');
  if (ext !== '.txt' && ext !== '.log' && ext !== '.csv') {
    // Common keywords
    html = html.replace(
      /\b(const|let|var|function|return|if|else|for|while|switch|case|break|import|export|from|default|class|interface|type|extends|implements|public|private|protected|static|async|await|try|catch|finally|throw|new|null|undefined|true|false|SELECT|FROM|WHERE|JOIN|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|ORDER|BY|GROUP|AS|AND|OR|NOT|IN|def|elif|pass|None|True|False|using|namespace|void|int|string|bool)\b/g,
      '<span style="color:#60a5fa;font-weight:600">$1</span>',
    );
  }
  return html;
}

export interface JiraAttachmentPreviewOptions {
  filename: string;
  mimeType?: string;
  size?: number;
  rawJiraUrl: string;
  proxyUrl: string;
  onNotify: (msg: string) => void;
}

export function openJiraAttachmentModal(opts: JiraAttachmentPreviewOptions) {
  const ext = getExt(opts.filename);
  const mime = (opts.mimeType || '').toLowerCase();
  const isImage = mime.startsWith('image/') || IMAGE_EXTS.has(ext);
  const isVideo = mime.startsWith('video/') || VIDEO_EXTS.has(ext);
  const isCode = !isImage && !isVideo && (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') || CODE_EXTS.has(ext));

  const backdrop = document.createElement('div');
  backdrop.style.cssText =
    'position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,0.72);display:flex;align-items:center;justify-content:center;padding:20px;';

  const modal = document.createElement('div');
  modal.style.cssText =
    'width:min(1080px,94vw);max-height:90vh;background:var(--bg-panel);border:1px solid var(--border);border-radius:10px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,0.55);';

  const close = () => backdrop.remove();
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
      window.removeEventListener('keydown', onKey);
    }
  };
  window.addEventListener('keydown', onKey);

  const triggerSaveAs = async (btn?: HTMLButtonElement) => {
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Salvando...';
    }
    try {
      const token = sessionStorage.getItem('eddy_token') || new URLSearchParams(window.location.search).get('token') || '';
      const resp = await fetch('/api/plugins/run/jira/attachment/save', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-Eddy-Token': token } : {}),
        },
        body: JSON.stringify({ url: opts.rawJiraUrl, filename: opts.filename }),
      });
      const data = (await resp.json()) as { ok?: boolean; cancelled?: boolean; savedPath?: string; error?: string };
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
      if (data.cancelled) {
        opts.onNotify('Download cancelado.');
      } else if (data.savedPath) {
        opts.onNotify(`Arquivo salvo em: ${data.savedPath}`);
      }
    } catch (err) {
      opts.onNotify(`Falha ao salvar anexo: ${(err as Error).message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Baixar arquivo...';
      }
    }
  };

  const header = document.createElement('div');
  header.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid var(--border);background:var(--bg-elevated);flex-shrink:0;';

  const titleWrap = document.createElement('div');
  titleWrap.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';
  titleWrap.innerHTML = `<strong style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(opts.filename)}</strong>`;

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;';

  const body = document.createElement('div');
  body.style.cssText =
    'flex:1;min-height:220px;overflow:auto;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--bg);';

  if (isImage) {
    let zoom = 1;
    let fit = true;
    const img = document.createElement('img');
    img.src = opts.proxyUrl;
    img.alt = opts.filename;
    img.draggable = false;
    img.style.cssText = 'max-width:100%;max-height:74vh;object-fit:contain;transition:transform 0.1s ease-out;transform-origin:center center;';

    const zoomLbl = document.createElement('span');
    zoomLbl.style.cssText = 'font-size:11px;color:var(--fg-muted);min-width:40px;text-align:center;';
    zoomLbl.textContent = 'Fit';

    const applyZoom = () => {
      if (fit) {
        img.style.maxWidth = '100%';
        img.style.maxHeight = '74vh';
        img.style.transform = '';
        zoomLbl.textContent = 'Fit';
      } else {
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
        img.style.transform = `scale(${zoom})`;
        zoomLbl.textContent = `${Math.round(zoom * 100)}%`;
      }
    };

    const mkBtn = (label: string, title: string, fn: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'jira-btn';
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };

    actions.append(
      mkBtn('−', 'Zoom Out', () => { fit = false; zoom = Math.max(0.15, +(zoom - 0.25).toFixed(2)); applyZoom(); }),
      zoomLbl,
      mkBtn('+', 'Zoom In', () => { fit = false; zoom = Math.min(6, +(zoom + 0.25).toFixed(2)); applyZoom(); }),
      mkBtn('1:1', 'Tamanho real (100%)', () => { fit = false; zoom = 1; applyZoom(); }),
      mkBtn('Fit', 'Ajustar à tela', () => { fit = true; applyZoom(); }),
    );

    body.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      fit = false;
      zoom = Math.max(0.15, Math.min(6, +(zoom + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)));
      applyZoom();
    }, { passive: false });

    body.appendChild(img);
  } else if (isVideo) {
    const video = document.createElement('video');
    video.src = opts.proxyUrl;
    video.controls = true;
    video.preload = 'metadata';
    video.style.cssText = 'max-width:100%;max-height:74vh;border-radius:6px;background:#000;';

    const speed = document.createElement('select');
    speed.className = 'jira-btn';
    for (const r of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
      const o = document.createElement('option');
      o.value = String(r);
      o.textContent = `${r}x`;
      if (r === 1) o.selected = true;
      speed.appendChild(o);
    }
    speed.addEventListener('change', () => { video.playbackRate = Number(speed.value) || 1; });
    actions.appendChild(speed);
    body.appendChild(video);
  } else if (isCode) {
    body.style.alignItems = 'stretch';
    body.style.justifyContent = 'flex-start';
    body.innerHTML = '<div style="color:var(--fg-muted);font-size:12px">Carregando conteúdo do arquivo...</div>';
    void fetch(opts.proxyUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      })
      .then((text) => {
        const pre = document.createElement('pre');
        pre.style.cssText =
          'margin:0;width:100%;font-family:var(--font-mono);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;color:var(--fg);';
        pre.innerHTML = highlightCode(text.slice(0, 200_000), ext);
        body.innerHTML = '';
        body.appendChild(pre);
      })
      .catch((err) => {
        body.innerHTML = `<div style="color:#f87171;font-size:12px">Erro ao carregar arquivo: ${esc((err as Error).message)}</div>`;
      });
  } else {
    const box = document.createElement('div');
    box.style.cssText = 'text-align:center;max-width:420px;display:flex;flex-direction:column;gap:12px;align-items:center;padding:24px;';
    box.innerHTML = `
      <div style="font-size:36px">📎</div>
      <div style="font-size:14px;font-weight:600;color:var(--fg)">Não é possível pré-visualizar este arquivo</div>
      <div style="font-size:12px;color:var(--fg-muted)">O formato <code>${esc(ext || mime || 'desconhecido')}</code> não possui visualização inline. Deseja fazer o download e escolher onde salvar?</div>
    `;
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'jira-btn jira-btn-primary';
    dlBtn.textContent = 'Baixar arquivo...';
    dlBtn.addEventListener('click', () => void triggerSaveAs(dlBtn));
    box.appendChild(dlBtn);
    body.appendChild(box);
  }

  if (isImage || isVideo || isCode) {
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'jira-btn';
    dlBtn.textContent = 'Baixar arquivo...';
    dlBtn.addEventListener('click', () => void triggerSaveAs(dlBtn));
    actions.appendChild(dlBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'jira-btn';
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', close);
  actions.appendChild(closeBtn);

  header.append(titleWrap, actions);
  modal.append(header, body);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
}
