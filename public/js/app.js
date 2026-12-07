// Hash router + global UI (toasts, banner). Each view exports mount(root, params) -> cleanup().

import { esc, icon } from './format.js';

const routes = [
  { name: 'dashboard', re: /^#?\/?$/, load: () => import('./views/dashboard.js') },
  { name: 'run', re: /^#\/run\/([A-Za-z0-9-]+)$/, load: () => import('./views/run.js') },
  { name: 'rules', re: /^#\/rules$/, load: () => import('./views/rules.js') },
  { name: 'data', re: /^#\/data$/, load: () => import('./views/data.js') },
];

const root = document.getElementById('main');
let cleanup = null;
let navToken = 0;

async function route() {
  const hash = location.hash || '#/';
  const match = routes.map((r) => ({ r, m: hash.match(r.re) })).find((x) => x.m);
  const token = ++navToken;
  if (cleanup) {
    try {
      cleanup();
    } catch (e) {
      console.warn(e);
    }
    cleanup = null;
  }
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', !!match && a.dataset.nav === (match.r.name === 'run' ? 'dashboard' : match.r.name)));
  if (!match) {
    root.innerHTML = `<div class="card empty"><h3>Page not found</h3><p>That address does not exist in this demo.</p><a class="btn" href="#/">Go to the dashboard</a></div>`;
    return;
  }
  try {
    const mod = await match.r.load();
    if (token !== navToken) return;
    root.innerHTML = '';
    cleanup = (await mod.mount(root, match.m.slice(1))) || null;
    window.scrollTo({ top: 0 });
  } catch (err) {
    console.error(err);
    root.innerHTML = `<div class="card empty"><h3>Something went wrong</h3><p>${esc(err.message || err)}</p><a class="btn" href="#/">Back to dashboard</a></div>`;
  }
}

export function toast(message, type = 'info', ms = 4200) {
  const host = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `${icon(type === 'error' ? 'warn' : type === 'ok' ? 'check' : 'info', 'icon-sm')}<span>${esc(message)}</span>`;
  host.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export function setBanner(message) {
  document.getElementById('banner').textContent = message || '';
}

window.addEventListener('hashchange', route);
window.addEventListener('unhandledrejection', (e) => {
  if (e.reason && e.reason.code === 'offline') setBanner(e.reason.message);
});

// 100vw includes the vertical scrollbar, so the full-bleed hero needs its width to line up with the page.
const setScrollbarWidth = () => document.documentElement.style.setProperty('--sbw', `${Math.max(0, window.innerWidth - document.documentElement.clientWidth)}px`);
new ResizeObserver(setScrollbarWidth).observe(document.body);
window.addEventListener('resize', setScrollbarWidth);
setScrollbarWidth();

route();
