(function () {
  const EDDY_THEMES = [
    {
      id: 'eddy-dark',
      label: 'Eddy Dark',
      sub: 'Zed-inspired',
      bg: '#14171d',
      dots: ['#61afef', '#98c379', '#c678dd'],
    },
    {
      id: 'monokai',
      label: 'Monokai',
      sub: 'Sublime',
      bg: '#23241f',
      dots: ['#f92672', '#a6e22e', '#66d9ef'],
    },
    {
      id: 'vscode-dark',
      label: 'VS Code Dark+',
      sub: 'Classic Dark+',
      bg: '#1e1e1e',
      dots: ['#569cd6', '#ce9178', '#4ec9b0'],
    },
    {
      id: 'gloom',
      label: 'Gloom',
      sub: 'Earthy Dark · MIT',
      bg: '#232a24',
      dots: ['#ff5d38', '#bcd42a', '#26a6a6'],
    },
    {
      id: 'magic-python',
      label: 'MagicPython',
      sub: 'Chromodynamics · MIT',
      bg: '#1e1f26',
      dots: ['#c792ea', '#9ece6a', '#7aa2f7'],
    },
    {
      id: 'eddy-light',
      label: 'Eddy Light',
      sub: 'Daylight',
      bg: '#fafbfc',
      dots: ['#0969da', '#1a7f37', '#8250df'],
    },
  ];

  const STORAGE_KEY = 'eddy-docs-theme';
  const root = document.documentElement;

  function normalizeTheme(raw) {
    if (raw === 'light') return 'eddy-light';
    if (raw === 'dark' || !raw) return 'eddy-dark';
    return EDDY_THEMES.some((t) => t.id === raw) ? raw : 'eddy-dark';
  }

  let currentTheme = normalizeTheme(localStorage.getItem(STORAGE_KEY));

  function applyTheme(themeId, persist = true) {
    const id = normalizeTheme(themeId);
    currentTheme = id;
    root.setAttribute('data-theme', id);
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, id);
      } catch {
        // ignore storage restrictions
      }
    }

    const themeMeta = EDDY_THEMES.find((t) => t.id === id) || EDDY_THEMES[0];
    const labelEl = document.getElementById('theme-current-label');
    const dotEl = document.getElementById('theme-current-dot');
    if (labelEl) labelEl.textContent = themeMeta.label;
    if (dotEl) dotEl.style.background = themeMeta.dots[0];

    document.querySelectorAll('.theme-option').forEach((btn) => {
      const isActive = btn.getAttribute('data-theme-choice') === id;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-checked', String(isActive));
    });

    document.querySelectorAll('[data-theme-card]').forEach((card) => {
      const isActive = card.getAttribute('data-theme-card') === id;
      card.classList.toggle('active-theme', isActive);
      const applyBtn = card.querySelector('[data-apply-theme]');
      if (applyBtn) {
        applyBtn.textContent = isActive ? 'Tema ativo' : 'Aplicar no site';
      }
    });
  }

  // Build the 6-theme dropdown menu inside #theme-picker
  const pickerHost = document.getElementById('theme-picker');
  if (pickerHost) {
    const optionsHtml = EDDY_THEMES.map(
      (t) => `
        <button type="button" class="theme-option" role="menuitemradio" aria-checked="false" data-theme-choice="${t.id}">
          <span class="theme-option-left">
            <span class="theme-option-swatch" style="background:${t.bg}">
              <i style="background:${t.dots[0]}"></i>
              <i style="background:${t.dots[1]}"></i>
              <i style="background:${t.dots[2]}"></i>
            </span>
            <span class="theme-option-text">
              <span class="theme-option-name">${t.label}</span>
              <span class="theme-option-sub">${t.sub}</span>
            </span>
          </span>
          <span class="theme-option-check" aria-hidden="true">&#10003;</span>
        </button>
      `,
    ).join('');

    pickerHost.innerHTML = `
      <button type="button" class="icon-btn theme-picker-btn" id="theme-picker-btn" aria-haspopup="menu" aria-expanded="false" title="Escolher tema do Eddy">
        <span class="theme-picker-btn-left">
          <span class="theme-swatch-dot" id="theme-current-dot"></span>
          <span id="theme-current-label">Eddy Dark</span>
        </span>
        <span class="theme-picker-caret" aria-hidden="true">&#9662;</span>
      </button>
      <div class="theme-menu" id="theme-menu" role="menu" aria-label="Temas disponíveis no Eddy" hidden>
        <div class="theme-menu-header">Temas do Eddy (6)</div>
        ${optionsHtml}
      </div>
    `;

    const trigger = document.getElementById('theme-picker-btn');
    const menu = document.getElementById('theme-menu');

    const closeMenu = () => {
      if (!menu || !trigger) return;
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    };

    trigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!menu) return;
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      trigger.setAttribute('aria-expanded', String(willOpen));
    });

    menu?.querySelectorAll('.theme-option').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = btn.getAttribute('data-theme-choice');
        if (chosen) applyTheme(chosen, true);
        closeMenu();
      });
    });

    document.addEventListener('click', (e) => {
      if (!pickerHost.contains(e.target)) closeMenu();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMenu();
    });
  }

  // Wire any inline "Aplicar no site" buttons in theme showcase cards
  document.querySelectorAll('[data-apply-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-apply-theme');
      if (id) applyTheme(id, true);
    });
  });

  applyTheme(currentTheme, false);

  // Mobile nav drawer toggle
  const navToggle = document.getElementById('nav-toggle');
  const topnav = document.querySelector('.topnav');
  if (navToggle && topnav) {
    navToggle.addEventListener('click', () => {
      const open = topnav.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', String(open));
    });
  }

  // Copy code buttons
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.closest('.code-block')?.querySelector('pre code')?.textContent || '';
      try {
        await navigator.clipboard.writeText(code);
        const prev = btn.textContent;
        btn.textContent = 'Copiado!';
        setTimeout(() => (btn.textContent = prev), 1400);
      } catch {
        btn.textContent = 'Erro';
      }
    });
  });

  // Scrollspy for in-page TOC links (#section)
  const tocLinks = Array.from(document.querySelectorAll('.toc a[href^="#"]'));
  if (tocLinks.length > 0) {
    const sections = tocLinks
      .map((a) => document.querySelector(a.getAttribute('href')))
      .filter(Boolean);

    const updateActive = () => {
      const y = window.scrollY + 120;
      let current = sections[0];
      for (const sec of sections) {
        if (sec.offsetTop <= y) current = sec;
      }
      tocLinks.forEach((a) => {
        a.classList.toggle('active', Boolean(current) && a.getAttribute('href') === '#' + current.id);
      });
    };

    window.addEventListener('scroll', updateActive, { passive: true });
    updateActive();
  }

  // Lightbox zoom for screenshots
  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxCaption = document.getElementById('lightbox-caption');
  const lightboxClose = document.getElementById('lightbox-close');

  const closeLightbox = () => {
    if (lightbox) lightbox.hidden = true;
    document.body.style.overflow = '';
  };

  document.querySelectorAll('[data-lightbox-src]').forEach((el) => {
    el.addEventListener('click', () => {
      if (!lightbox || !lightboxImg || !lightboxCaption) return;
      lightboxImg.src = el.getAttribute('data-lightbox-src') || '';
      lightboxImg.alt = el.querySelector('img')?.alt || 'Eddy screenshot';
      lightboxCaption.textContent = el.getAttribute('data-lightbox-caption') || '';
      lightbox.hidden = false;
      document.body.style.overflow = 'hidden';
    });
  });

  lightboxClose?.addEventListener('click', closeLightbox);
  lightbox?.addEventListener('click', (e) => {
    if (e.target === lightbox) closeLightbox();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && lightbox && !lightbox.hidden) closeLightbox();
  });
})();
