// Formatting, escaping and small shared UI helpers.

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function money(cents, currency) {
  if (cents == null) return '—';
  const sign = cents < 0 ? '-' : '';
  const sym = !currency || currency === 'USD' ? '$' : `${currency} `;
  return sign + sym + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function signedMoney(cents) {
  if (cents == null) return '—';
  return (cents > 0 ? '+' : cents < 0 ? '−' : '±') + money(Math.abs(cents));
}

export function qty(q) {
  if (q == null) return '—';
  return Number.isInteger(q) ? String(q) : String(+q.toFixed(4));
}

export function dateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function timeOnly(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function timeWithMs(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export function ago(iso) {
  if (!iso) return '';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function bytes(n) {
  if (n == null) return '';
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
}

// --- icons (inline SVG, stroke = currentColor) -----------------------------------------------
const P = {
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  block: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  dash: '<path d="M7 12h10"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.01"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"/>',
  doc: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h4"/>',
  layers: '<path d="M12 4l8.5 4.5L12 13 3.5 8.5z"/><path d="M3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M5 20h14"/>',
  reset: '<path d="M4 4v6h6"/><path d="M5.5 15a7.5 7.5 0 101.8-8L4 10"/>',
  user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c1.2-3.8 4-5.5 7-5.5s5.8 1.7 7 5.5"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  zoomIn: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M11 8.5v5M8.5 11h5"/>',
  zoomOut: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M8.5 11h5"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5"/>',
  shield: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6z"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6"/>',
  question: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.5a2.5 2.5 0 114 2c-.9.6-1.6 1.1-1.6 2.3M12 17v.01"/>',
};

export function icon(name, cls = 'icon') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}

// --- status / outcome metadata ---------------------------------------------------------------
export const STATUS = {
  processing: { label: 'Processing', icon: 'clock', cls: 'processing' },
  approved: { label: 'Approved for payment', icon: 'check', cls: 'approved' },
  review: { label: 'Needs human review', icon: 'warn', cls: 'review' },
  rejected: { label: 'Rejected / blocked', icon: 'block', cls: 'rejected' },
  info_requested: { label: 'More info requested', icon: 'question', cls: 'info_requested' },
};

export const OUTCOME = {
  approved: { label: 'Approved for payment', icon: 'check', cls: 'approved' },
  review: { label: 'Needs human review', icon: 'warn', cls: 'review' },
  blocked: { label: 'Rejected / blocked', icon: 'block', cls: 'blocked' },
};

export const CHECK_OUTCOME = {
  pass: { label: 'Pass', icon: 'check', cls: 'pass' },
  review: { label: 'Review', icon: 'warn', cls: 'review' },
  block: { label: 'Block', icon: 'block', cls: 'block' },
  info: { label: 'Info', icon: 'info', cls: 'info' },
  not_evaluated: { label: 'Not evaluated', icon: 'dash', cls: 'not_evaluated' },
};

export function statusPill(status, label) {
  const m = STATUS[status] || { label: label || status, icon: 'info', cls: status };
  return `<span class="pill pill-${m.cls}">${icon(m.icon, 'icon-sm')}${esc(label || m.label)}</span>`;
}

export function outcomePill(outcome) {
  const m = OUTCOME[outcome];
  if (!m) return '<span class="pill pill-pending">—</span>';
  return `<span class="pill pill-${m.cls}">${icon(m.icon, 'icon-sm')}${esc(m.label)}</span>`;
}

export function checkPill(outcome) {
  const m = CHECK_OUTCOME[outcome] || CHECK_OUTCOME.info;
  return `<span class="pill pill-${m.cls}">${icon(m.icon, 'icon-sm')}${esc(m.label)}</span>`;
}

export const SOURCES = {
  invoice: { label: 'From invoice', title: 'Extracted from the uploaded PDF' },
  database: { label: 'Sample database', title: 'From the fictional vendor / PO records' },
  calculation: { label: 'System calculation', title: 'Calculated by the rules engine' },
  history: { label: 'Earlier run', title: 'From the run history stored on this machine' },
  rules: { label: 'Rule setting', title: 'From the configurable demo rules' },
  reference: { label: 'Public reference', title: 'Real public data (U.S. EIA weekly diesel price), from a dated snapshot stored with the app' },
  documents: { label: 'Load documents', title: 'From the fictional sample TMS: rate confirmation, bill of lading, proof of delivery and gate records' },
};

export function srcChip(source) {
  const m = SOURCES[source] || { label: source, title: '' };
  return `<span class="src src-${esc(source)}" title="${esc(m.title)}">${esc(m.label)}</span>`;
}

export function legend() {
  return `<div class="legend" aria-label="Where each value comes from"><span>Where values come from:</span>${['invoice', 'database', 'documents', 'calculation', 'history', 'rules', 'reference'].map(srcChip).join('')}</div>`;
}

export function confColor(c, threshold) {
  if (c >= threshold) return '#16a34a';
  if (c > 0) return '#f59e0b';
  return '#ef4444';
}
