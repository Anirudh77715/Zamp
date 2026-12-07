// Small deterministic helpers shared by the pipeline. Money is always handled in integer cents.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function nowIso() {
  return new Date().toISOString();
}

/** Parse a printed number such as "$3,393.70", "(12.00)", "USD 1,200", "1.5". Returns a float or null. */
export function parseNumber(text) {
  if (text == null) return null;
  let s = String(text).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/^(USD|US\$)\s*/i, '').replace(/\s*(USD)$/i, '').replace(/[$\s]/g, '');
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(s)) return null;
  const n = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

export function toCents(n) {
  return n == null ? null : Math.round(n * 100);
}

export function parseMoneyCents(text) {
  return toCents(parseNumber(text));
}

export function fmtMoney(cents, currency = 'USD') {
  if (cents == null) return '—';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents) / 100;
  const sym = currency === 'USD' || !currency ? '$' : currency + ' ';
  return sign + sym + abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtSignedMoney(cents) {
  if (cents == null) return '—';
  return (cents > 0 ? '+' : cents < 0 ? '-' : '±') + fmtMoney(Math.abs(cents));
}

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/** Parse common invoice date formats. US convention (MM/DD/YYYY) for slash dates. Returns {iso, format} or null. */
export function parseDate(text) {
  if (!text) return null;
  const s = String(text).trim();
  let y, m, d, format;
  let mt;
  if ((mt = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) {
    [m, d, y] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
    format = 'MM/DD/YYYY (US)';
  } else if ((mt = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) {
    [y, m, d] = [Number(mt[1]), Number(mt[2]), Number(mt[3])];
    format = 'YYYY-MM-DD';
  } else if ((mt = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/))) {
    m = MONTHS[mt[1].slice(0, 4).toLowerCase()] || MONTHS[mt[1].slice(0, 3).toLowerCase()];
    [d, y] = [Number(mt[2]), Number(mt[3])];
    format = 'Month D, YYYY';
  } else if ((mt = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})$/))) {
    m = MONTHS[mt[2].slice(0, 4).toLowerCase()] || MONTHS[mt[2].slice(0, 3).toLowerCase()];
    [d, y] = [Number(mt[1]), Number(mt[3])];
    format = 'D Month YYYY';
  } else {
    return null;
  }
  if (!m || m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return { iso: dt.toISOString().slice(0, 10), format };
}

// Runs after punctuation is replaced by spaces, so dotted forms like "L.L.C." arrive as "l l c".
const CORP_SUFFIX = /\b(llc|l l c|inc|incorporated|corp|corporation|co|company|ltd|limited|lp|l p|llp|l l p|plc)$/;

export function normalizeVendorName(name) {
  if (!name) return '';
  let s = String(name).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 2; i++) s = s.replace(CORP_SUFFIX, '').trim();
  return s;
}

export function normalizeInvoiceNumber(s) {
  return s ? String(s).toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

export function normalizePo(s) {
  return s ? String(s).toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

const ADDRESS_WORDS = [
  [/\bpost office box\b|\bp o box\b|\bp\.o\. box\b/g, 'po box'],
  [/\bsuite\b/g, 'ste'],
  [/\bstreet\b/g, 'st'],
  [/\bdrive\b/g, 'dr'],
  [/\bavenue\b/g, 'ave'],
  [/\bboulevard\b/g, 'blvd'],
  [/\broad\b/g, 'rd'],
];

export function normalizeAddress(s) {
  if (!s) return '';
  let t = String(s).toLowerCase().replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [re, rep] of ADDRESS_WORDS) t = t.replace(re, rep);
  return t.replace(/\s+/g, ' ').trim();
}

export function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[m][n];
}

export function fmtQty(q) {
  if (q == null) return '—';
  return Number.isInteger(q) ? String(q) : String(+q.toFixed(4));
}
