// @ts-check
/* FeedDrop · 全站共享脚本：主题切换、统一顶栏、Toast 与常用工具 */
(function () {
  const THEME_KEY = 'fd_theme';
  const MARK_FD = '<svg viewBox="-108 -108 216 216" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M 0 -58 L 0 4 M -28 -22 L 0 6 L 28 -22" stroke-width="14"/><path d="M -52 24 L -52 46 Q -52 58 -40 58 L 40 58 Q 52 58 52 46 L 52 24" stroke-width="14"/><circle cx="48" cy="-42" r="22" fill="var(--coin, #A87424)" stroke="none"/></svg>';
  const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

  function getTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) {}
    return 'light';
  }

  /** @param {string} sel @returns {HTMLElement[]} */
  const all = sel => /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll(sel)));

  function i18n() {
    return /** @type {any} */ (window).FDI18N;
  }

  /** @param {string} key @param {Record<string, string | number>} [vars] @returns {string} */
  function t(key, vars) {
    const api = i18n();
    return api ? api.t(key, vars) : key;
  }

  function applyTheme(tMode) {
    document.documentElement.setAttribute('data-theme', tMode);
    all('[data-fd-theme]').forEach(btn => {
      btn.innerHTML = tMode === 'dark' ? SUN : MOON;
      btn.title = tMode === 'dark' ? t('theme.to_light') : t('theme.to_dark');
      btn.setAttribute('aria-label', btn.title);
    });
  }

  function toggleTheme() {
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
    applyTheme(next);
  }

  applyTheme(getTheme());

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function when(iso) {
    if (!iso) return t('common.never');
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 16);
    const min = Math.round((Date.now() - d.getTime()) / 60000);
    if (min < 1) return t('common.just_now');
    if (min < 60) return t('common.mins_ago', { n: min });
    if (min < 60 * 24) return t('common.hours_ago', { n: Math.round(min / 60) });
    const api = i18n();
    const loc = api ? api.getLang() : 'zh-CN';
    return d.toLocaleString(loc, { hour12: false }).slice(5, 16);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  let toastEl = null;
  let toastTimer = null;
  function toast(msg, bad = false) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'fd-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.className = 'fd-toast ' + (bad ? 'err' : 'ok');
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, bad ? 5000 : 2400);
  }

  function bindThemeButtons() {
    all('[data-fd-theme]').forEach(btn => {
      if (btn.dataset.fdBound) return;
      btn.dataset.fdBound = '1';
      btn.onclick = toggleTheme;
    });
    applyTheme(getTheme());
  }

  function bindLangSelectors() {
    const api = i18n();
    if (!api) return;
    const list = api.locales();
    const cur = api.getLang();
    document.querySelectorAll('[data-fd-lang]').forEach(el => {
      if (!(el instanceof HTMLSelectElement)) return;
      if (!el.dataset.fdBound) {
        el.dataset.fdBound = '1';
        el.innerHTML = list.map(l => `<option value="${esc(l.code)}">${esc(l.native)}</option>`).join('');
        el.onchange = () => api.setLang(el.value);
      }
      el.value = cur;
      el.setAttribute('aria-label', t('nav.lang_label'));
    });
  }

  function mountNav(active) {
    const host = document.getElementById('fd-nav');
    if (!host) return;
    const items = [
      { id: 'feeds', href: '/', key: 'nav.feeds', label: t('nav.feeds') },
      { id: 'settings', href: '/settings', key: 'nav.settings', label: t('nav.settings') },
    ];
    host.className = 'fd-nav';
    host.innerHTML = `<div class="fd-nav-in">
      <a class="fd-brand" href="/"><span class="fd-brand-mark">${MARK_FD}</span><span>FeedDrop</span></a>
      <nav class="fd-links">${items.map(it =>
        `<a href="${it.href}" data-i18n="${it.key}"${it.id === active ? ' class="active"' : ''}>${it.label}</a>`
      ).join('')}</nav>
      <div class="fd-nav-right">
        <select class="fd-lang-sel" data-fd-lang></select>
        <button type="button" class="fd-theme-btn" data-fd-theme></button>
      </div>
    </div>`;
    bindThemeButtons();
    bindLangSelectors();
    if (!document.querySelector('.fd-colophon')) {
      const f = document.createElement('footer');
      f.className = 'fd-colophon';
      f.innerHTML = `<a class="fd-colophon-brand" href="https://inkandcoin.com/" target="_blank" rel="noopener">Ink &amp; Coin Studio</a>`;
      document.body.appendChild(f);
    }
  }

  function applyI18n() {
    const api = i18n();
    if (!api) return;
    document.documentElement.lang = api.getLang();
    const titleKey = document.body && document.body.dataset.i18nTitle;
    if (titleKey) document.title = t(titleKey);
    all('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n || ''); });
    all('[data-i18n-placeholder]').forEach(el => {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.placeholder = t(el.dataset.i18nPlaceholder || '');
      }
    });
    all('[data-i18n-title]').forEach(el => {
      if (el !== document.body) el.title = t(el.dataset.i18nTitle || '');
    });
  }

  /** @type {any} */ (window).FD = { esc, when, copy, toast, mountNav, toggleTheme, getTheme, t, applyI18n };

  document.addEventListener('DOMContentLoaded', () => {
    applyI18n();
    mountNav(document.body.dataset.nav || '');
    bindThemeButtons();
    bindLangSelectors();
  });
})();
