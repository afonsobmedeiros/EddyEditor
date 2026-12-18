const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.ogg', '.mov', '.mkv', '.m4v']);

export type MediaKind = 'image' | 'video';

export function detectMediaKind(filePath: string): MediaKind | null {
  const clean = filePath.split('?')[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = clean.slice(dot);
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return null;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class MediaViewer {
  private container: HTMLElement;
  private zoom = 1;
  private fitMode = true;
  private checkerboard = true;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  public show(opts: { name: string; url: string; kind: MediaKind; size?: number }) {
    this.zoom = 1;
    this.fitMode = true;
    this.container.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.className = 'media-viewer';

    const toolbar = document.createElement('div');
    toolbar.className = 'media-viewer-toolbar';

    const titleEl = document.createElement('span');
    titleEl.className = 'media-viewer-title';
    titleEl.textContent = opts.name;

    const metaEl = document.createElement('span');
    metaEl.className = 'media-viewer-meta';
    metaEl.textContent = opts.size ? formatBytes(opts.size) : '';

    const controls = document.createElement('div');
    controls.className = 'media-viewer-controls';

    const stage = document.createElement('div');
    stage.className = 'media-viewer-stage' + (opts.kind === 'image' && this.checkerboard ? ' checkerboard' : '');

    if (opts.kind === 'image') {
      const img = document.createElement('img');
      img.className = 'media-viewer-img fit';
      img.src = opts.url;
      img.alt = opts.name;
      img.draggable = false;

      const zoomLabel = document.createElement('span');
      zoomLabel.className = 'media-viewer-zoom-label';
      zoomLabel.textContent = 'Fit';

      const applyZoom = () => {
        img.classList.toggle('fit', this.fitMode);
        if (this.fitMode) {
          img.style.transform = '';
          zoomLabel.textContent = 'Fit';
        } else {
          img.style.transform = `scale(${this.zoom})`;
          zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
        }
      };

      img.addEventListener('load', () => {
        const dims = `${img.naturalWidth} × ${img.naturalHeight}px`;
        metaEl.textContent = opts.size ? `${dims} · ${formatBytes(opts.size)}` : dims;
      });

      const mkBtn = (label: string, title: string, onClick: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'icon-btn';
        b.textContent = label;
        b.title = title;
        b.addEventListener('click', onClick);
        return b;
      };

      controls.append(
        mkBtn('−', 'Zoom Out', () => {
          this.fitMode = false;
          this.zoom = Math.max(0.1, +(this.zoom - 0.25).toFixed(2));
          applyZoom();
        }),
        zoomLabel,
        mkBtn('+', 'Zoom In', () => {
          this.fitMode = false;
          this.zoom = Math.min(8, +(this.zoom + 0.25).toFixed(2));
          applyZoom();
        }),
        mkBtn('1:1', 'Actual Size (100%)', () => {
          this.fitMode = false;
          this.zoom = 1;
          applyZoom();
        }),
        mkBtn('Fit', 'Fit to Viewport', () => {
          this.fitMode = true;
          applyZoom();
        }),
        mkBtn('Grid', 'Toggle Transparency Grid', () => {
          this.checkerboard = !this.checkerboard;
          stage.classList.toggle('checkerboard', this.checkerboard);
        }),
      );

      stage.addEventListener(
        'wheel',
        (e) => {
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          this.fitMode = false;
          this.zoom = Math.max(0.1, Math.min(8, +(this.zoom + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)));
          applyZoom();
        },
        { passive: false },
      );

      stage.appendChild(img);
    } else {
      const video = document.createElement('video');
      video.className = 'media-viewer-video';
      video.src = opts.url;
      video.controls = true;
      video.preload = 'metadata';

      video.addEventListener('loadedmetadata', () => {
        const mins = Math.floor(video.duration / 60);
        const secs = Math.floor(video.duration % 60)
          .toString()
          .padStart(2, '0');
        const dims = video.videoWidth ? `${video.videoWidth} × ${video.videoHeight}px` : '';
        const parts = [dims, isFinite(video.duration) ? `${mins}:${secs}` : '', opts.size ? formatBytes(opts.size) : ''].filter(Boolean);
        metaEl.textContent = parts.join(' · ');
      });

      const speedSelect = document.createElement('select');
      speedSelect.className = 'shell-select';
      speedSelect.title = 'Playback Speed';
      for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
        const opt = document.createElement('option');
        opt.value = String(rate);
        opt.textContent = `${rate}x`;
        if (rate === 1) opt.selected = true;
        speedSelect.appendChild(opt);
      }
      speedSelect.addEventListener('change', () => {
        video.playbackRate = Number(speedSelect.value) || 1;
      });
      controls.appendChild(speedSelect);
      stage.appendChild(video);
    }

    toolbar.append(titleEl, metaEl, controls);
    wrap.append(toolbar, stage);
    this.container.appendChild(wrap);
  }

  public clear() {
    this.container.innerHTML = '';
  }
}
