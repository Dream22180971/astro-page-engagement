const VISITOR_RE = /^[A-Za-z0-9-]{8,64}$/;

const STRINGS = {
  zh: {
    views: '阅读',
    like: '点赞',
    liked: '已点赞',
    viewsTitle: '该页阅读次数',
    likeAria: '觉得这页有帮助，点赞',
    unlikeAria: '取消点赞',
    likeTitle: '觉得这页有帮助？点个赞',
    unlikeTitle: '已点赞，再点可取消',
    unavailable: '统计暂不可用',
    failed: '操作未成功，请稍后重试',
  },
  en: {
    views: 'Views',
    like: 'Like',
    liked: 'Liked',
    viewsTitle: 'Page views',
    likeAria: 'Like this page',
    unlikeAria: 'Remove like',
    likeTitle: 'Found this page helpful? Like it',
    unlikeTitle: 'Liked. Click again to unlike',
    unavailable: 'Stats unavailable',
    failed: 'Action failed. Please try again.',
  },
};

const EYE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z"/><circle cx="12" cy="12" r="3"/></svg>`;
const HEART_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.6-9.2C1 8.2 3.1 5 6.3 5c2 0 3.7 1.1 4.7 2.7h2c1-1.6 2.7-2.7 4.7-2.7 3.2 0 5.3 3.2 3.9 6.3-2.1 4.6-9.6 9.2-9.6 9.2z"/></svg>`;

const STYLES = `
  :host {
    display: inline-flex;
    align-items: center;
    color: var(--pe-fg, #374151);
    font-family: var(--pe-font, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
    font-size: 0.875rem;
    line-height: 1.4;
    -webkit-tap-highlight-color: transparent;
  }
  .root {
    display: inline-flex;
    align-items: center;
    gap: var(--pe-gap, 0.5rem);
    flex-wrap: wrap;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-height: 2.25rem;
    padding: 0.35rem 0.7rem;
    border: 1px solid var(--pe-border, #d1d5db);
    border-radius: var(--pe-radius, 999px);
    background: var(--pe-bg, transparent);
    color: inherit;
    font: inherit;
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
    box-sizing: border-box;
    white-space: nowrap;
  }
  svg {
    width: 1.05rem;
    height: 1.05rem;
    flex: none;
  }
  b {
    font-weight: 700;
    color: var(--pe-count-fg, inherit);
  }
  .like {
    position: relative;
    cursor: pointer;
    touch-action: manipulation;
    transition: color 0.16s ease, border-color 0.16s ease, background-color 0.16s ease;
  }
  .like:hover:not(:disabled) {
    background: var(--pe-hover-bg, rgba(127, 127, 127, 0.08));
  }
  .like:focus-visible {
    outline: 2px solid var(--pe-focus, #2563eb);
    outline-offset: 2px;
  }
  .like:disabled {
    cursor: default;
    opacity: 0.72;
  }
  .like.is-liked {
    color: var(--pe-accent, #b45309);
    border-color: var(--pe-accent, #b45309);
    background: var(--pe-accent-bg, rgba(180, 83, 9, 0.08));
  }
  .like.is-liked svg path {
    fill: currentColor;
    fill-opacity: 0.16;
  }
  .like.is-popping svg {
    animation: pe-pop 0.32s ease;
  }
  .plus {
    position: absolute;
    left: 50%;
    top: -0.1rem;
    color: var(--pe-accent, #b45309);
    font-size: 0.78rem;
    font-weight: 800;
    pointer-events: none;
    animation: pe-plus 0.62s ease-out forwards;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  @keyframes pe-pop {
    0% { transform: scale(1); }
    40% { transform: scale(1.24); }
    100% { transform: scale(1); }
  }
  @keyframes pe-plus {
    0% { opacity: 0; transform: translate(-50%, 0.25rem) scale(0.85); }
    25% { opacity: 1; }
    100% { opacity: 0; transform: translate(-50%, -1.35rem) scale(1.05); }
  }
  @media (prefers-reduced-motion: reduce) {
    .like.is-popping svg,
    .plus {
      animation: none;
    }
    .plus {
      display: none;
    }
  }
`;

function getVisitorId(storageKey) {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved && VISITOR_RE.test(saved)) return saved;
    const created =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem(storageKey, created);
    return created;
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

function defaultSlug() {
  try {
    const trimmed = decodeURI(window.location.pathname).replace(/^\/+|\/+$/g, '');
    return trimmed || 'home';
  } catch {
    return 'home';
  }
}

function formatCount(value, locale) {
  try {
    return new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US').format(value);
  } catch {
    return String(value);
  }
}

export class PageEngagement extends HTMLElement {
  connectedCallback() {
    if (this._mounted) return;
    this._mounted = true;

    const lang = (this.getAttribute('locale') || document.documentElement.lang || 'en').toLowerCase();
    this._locale = lang.startsWith('zh') ? 'zh' : 'en';
    this._strings = STRINGS[this._locale];
    this._endpoint = this.getAttribute('endpoint') || '/api/page-stats';
    this._slug = this.getAttribute('slug') || defaultSlug();
    this._storageKey = this.getAttribute('storage-key') || 'page-engagement:visitor-id';
    this._state = { views: 0, likes: 0, liked: false };
    this._loaded = false;
    this._pending = false;
    this._status = '';

    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>${STYLES}</style>
      <div class="root" part="root">
        <span class="pill views" part="views" title="${this._strings.viewsTitle}">
          ${EYE_ICON}
          <span class="label" part="views-label">${this._strings.views}</span>
          <b data-views part="views-count">—</b>
        </span>
        <span class="sr-only" data-status role="status" aria-live="polite"></span>
        <button type="button" class="pill like" part="like" data-like aria-pressed="false" disabled>
          ${HEART_ICON}
          <span data-like-label part="like-label">${this._strings.like}</span>
          <b data-likes part="likes-count">—</b>
        </button>
      </div>
    `;

    this._viewsEl = this.shadowRoot.querySelector('[data-views]');
    this._likesEl = this.shadowRoot.querySelector('[data-likes]');
    this._statusEl = this.shadowRoot.querySelector('[data-status]');
    this._likeBtn = this.shadowRoot.querySelector('[data-like]');
    this._likeLabelEl = this.shadowRoot.querySelector('[data-like-label]');
    this._likeBtn.addEventListener('click', () => void this._toggleLike());

    this._render();
    void this._load();
  }

  async _load() {
    const ok = await this._request('view');
    this._loaded = ok;
    this._status = ok ? '' : this._strings.unavailable;
    this._render();
    this.dispatchEvent(
      new CustomEvent('engagement:loaded', {
        detail: { ok, ...this._state },
        bubbles: true,
        composed: true,
      }),
    );
  }

  async _toggleLike() {
    if (!this._loaded || this._pending) return;
    this._pending = true;
    this._render();

    const wantLike = !this._state.liked;
    const ok = await this._request(wantLike ? 'like' : 'unlike');
    this._pending = false;
    if (!ok) {
      this._status = this._strings.failed;
      this._render();
      return;
    }

    this._status = '';
    this._render();
    this.dispatchEvent(
      new CustomEvent('engagement:changed', {
        detail: { ...this._state },
        bubbles: true,
        composed: true,
      }),
    );

    if (wantLike && this._state.liked) this._animatePlus();
  }

  async _request(action) {
    try {
      const response = await fetch(this._endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: this._slug,
          action,
          visitorId: getVisitorId(this._storageKey),
        }),
        cache: 'no-store',
      });
      if (!response.ok) return false;
      const data = await response.json();
      if (!data || typeof data.views !== 'number' || typeof data.likes !== 'number') return false;
      this._state = {
        views: data.views,
        likes: data.likes,
        liked: Boolean(data.liked),
      };
      return true;
    } catch {
      return false;
    }
  }

  _render() {
    const s = this._strings;
    const liked = this._loaded && this._state.liked;
    this._viewsEl.textContent = this._loaded ? formatCount(this._state.views, this._locale) : '—';
    this._likesEl.textContent = this._loaded ? formatCount(this._state.likes, this._locale) : '—';
    this._statusEl.textContent = this._status;
    this._likeBtn.disabled = !this._loaded || this._pending;
    this._likeBtn.classList.toggle('is-liked', liked);
    this._likeBtn.setAttribute('aria-pressed', String(liked));
    this._likeBtn.setAttribute('aria-label', liked ? s.unlikeAria : s.likeAria);
    this._likeBtn.title = liked ? s.unlikeTitle : s.likeTitle;
    this._likeLabelEl.textContent = liked ? s.liked : s.like;
  }

  _animatePlus() {
    const button = this._likeBtn;
    button.classList.remove('is-popping');
    void button.offsetWidth;
    button.classList.add('is-popping');

    const plus = document.createElement('span');
    plus.className = 'plus';
    plus.textContent = '+1';
    plus.setAttribute('aria-hidden', 'true');
    button.appendChild(plus);
    const removePlus = () => plus.remove();
    plus.addEventListener('animationend', removePlus, { once: true });
    window.setTimeout(removePlus, 800);
    window.setTimeout(() => button.classList.remove('is-popping'), 500);
  }
}

export function definePageEngagement(tagName = 'page-engagement') {
  if (typeof customElements === 'undefined' || customElements.get(tagName)) return;
  customElements.define(tagName, PageEngagement);
}

if (typeof customElements !== 'undefined') definePageEngagement();
