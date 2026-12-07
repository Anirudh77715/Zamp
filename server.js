// Freight Invoice Review Desk — PS-4 case study demo server.
// Plain Node.js (no framework). Serves the UI, the JSON API and the stored PDFs.
// Fictional data only. Not connected to any accounting system; never sends payments.

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './src/store.js';
import { createRunner, currentStatus, summarize, STATUS_LABELS } from './src/pipeline/run.js';
import { STAGES, DECISION_RULE } from './src/pipeline/decide.js';
import { DEFAULT_RULES, EDITABLE_NUMBER_LIMITS } from './src/config/defaults.js';
import { LEDGER_STATUS_TABLE, ledgerScope, livePoPosition, poAllowance } from './src/pipeline/ledger.js';
import { buildDemoInvoices, isGeneratedScenario, STATIC_INVOICES } from './src/demo/catalog.js';
import { renderInvoicePdf } from './src/demo/invoicePdf.js';
import { normalizeInvoiceNumber } from './src/util.js';
import { detectFormat, FORMAT_MIME } from './src/intake/detect.js';
import { readInterchange } from './src/intake/edi210.js';
import { readStatement } from './src/intake/statement.js';
import { buildFormatDemo, isFormatScenario } from './src/demo/formats.js';
import { terminateOcr } from './src/pipeline/ocr.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5180);
const HOST = process.env.HOST || '127.0.0.1';
const STAGE_DELAY_MS = process.env.STAGE_DELAY_MS != null ? Number(process.env.STAGE_DELAY_MS) : 550;
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error(`PORT must be a whole number from 1 to 65535 (got "${process.env.PORT}").`);
if (!Number.isFinite(STAGE_DELAY_MS) || STAGE_DELAY_MS < 0) throw new Error(`STAGE_DELAY_MS must be 0 or more milliseconds (got "${process.env.STAGE_DELAY_MS}").`);
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const MAX_UPLOAD = 15 * 1024 * 1024;

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(__dirname, rel), 'utf8'));
const vendorsDb = readJson('src/data/vendors.json');
const poDb = readJson('src/data/purchase_orders.json');
const scenariosDb = readJson('src/data/demo_scenarios.json');
// The EIA diesel series is real public reference data (a dated snapshot, refreshed with "npm run refresh-diesel").
const dieselIndex = readJson('src/data/eia_diesel_weekly.json');
// Fictional TMS load records (rate confirmation, BOL, POD) for the carrier audit.
const loadsDb = readJson('src/data/loads.json');
const reference = { vendors: vendorsDb.vendors, purchaseOrders: poDb.purchaseOrders, buyer: poDb.buyer, dieselIndex, loads: loadsDb.loads };
const DEMO_DIR = path.join(__dirname, 'demo-invoices');

const store = new Store(DATA_DIR).load();
const runner = createRunner({ store, reference, delayMs: STAGE_DELAY_MS });

// Runs left half-finished by a server stop are marked as failed so nothing looks approved by accident.
for (const run of store.listRuns()) {
  if (run.status === 'processing') {
    run.status = 'failed';
    run.error = 'Processing was interrupted because the server stopped.';
    run.decision = run.decision || { outcome: 'review', label: 'Needs human review', reasons: [], blocking: [], reviewing: [], rule: DECISION_RULE, decidedAt: new Date().toISOString(), rulesVersion: run.rulesVersion };
    run.explanation = run.explanation || { headline: 'Processing was interrupted before a decision was made, so the invoice needs a person to review it.', steps: [] };
    for (const s of run.stages) if (s.status === 'running' || s.status === 'pending') s.status = 'skipped';
    run.audit.push({ at: new Date().toISOString(), actor: 'system', type: 'error', message: run.error, details: null });
    store.saveRun(run);
  }
}

async function seedIfEmpty() {
  if (store.listRuns().length) return;
  const file = path.join(DEMO_DIR, scenariosDb.seed.file);
  if (!fs.existsSync(file)) return;
  const { done } = runner.start({
    buffer: fs.readFileSync(file),
    fileName: scenariosDb.seed.file,
    source: { kind: 'seed', demoId: scenariosDb.seed.id, demoTitle: scenariosDb.seed.title },
    delay: 0,
  });
  await done;
}

// --- helpers -----------------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.edi': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
};

const STATIC_ROOTS = [
  ['/vendor/three/', path.join(__dirname, 'node_modules', 'three', 'build')],
  ['/vendor/pdfjs/', path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build')],
  ['/demo-invoices/', DEMO_DIR],
  ['/', path.join(__dirname, 'public')],
];

// Sent with every response. The page itself also gets a Content-Security-Policy (see pageHeaders).
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

// The only inline script in index.html is the import map; it is allowed by its hash, so no other inline script can run.
const INDEX_HTML = path.join(__dirname, 'public', 'index.html');
const importMapHash = (() => {
  const m = fs.readFileSync(INDEX_HTML, 'utf8').match(/<script type="importmap">([\s\S]*?)<\/script>/);
  return m ? `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'` : '';
})();
const CSP = [
  "default-src 'self'",
  `script-src 'self' ${importMapHash}`.trim(),
  "style-src 'self' 'unsafe-inline'", // the views set inline style attributes
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': isBuf ? 'application/octet-stream' : typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

const fail = (res, status, message, code = 'error') => send(res, status, { error: { message, code } });
const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });

/** Content-Disposition with a plain-ASCII fallback name and the exact name in UTF-8 (RFC 6266 / 5987). */
function contentDisposition(type, fileName) {
  const ascii = String(fileName).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** True when `file` is `root` or inside it (a plain prefix test would also accept a sibling such as public-old/). */
function isInside(root, file) {
  const rel = path.relative(root, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function serveStatic(req, res, urlPath) {
  for (const [prefix, root] of STATIC_ROOTS) {
    if (!urlPath.startsWith(prefix)) continue;
    let rel;
    try {
      rel = decodeURIComponent(urlPath.slice(prefix.length));
    } catch {
      return fail(res, 400, 'Malformed address.', 'bad_path');
    }
    if (rel.includes('\0')) return fail(res, 400, 'Malformed address.', 'bad_path');
    if (prefix === '/' && (rel === '' || !path.extname(rel))) rel = 'index.html';
    const file = path.resolve(root, rel);
    if (!isInside(root, file)) return fail(res, 403, 'Forbidden', 'forbidden');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (prefix === '/') continue;
      return fail(res, 404, 'Not found', 'not_found');
    }
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': prefix.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-store',
      ...(file === INDEX_HTML ? { 'Content-Security-Policy': CSP } : {}),
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
    return;
  }
  fail(res, 404, 'Not found', 'not_found');
}

function readBody(req, limit) {
  const tooBig = () => httpError(413, limit >= 1024 * 1024 ? `The file is larger than ${Math.round(limit / 1024 / 1024)} MB. Please upload a smaller file.` : 'The request is too large.', 'too_large');
  // Refuse before reading when the client says up front that the body is too large.
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    return Promise.reject(tooBig());
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        reject(tooBig());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Reads a small JSON request body, which must be an object. */
async function readJsonBody(req, limit = 16 * 1024) {
  const text = (await readBody(req, limit)).toString('utf8').trim();
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw httpError(400, 'The request body is not valid JSON.', 'bad_json');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'The request body must be a JSON object.', 'bad_json');
  return body;
}

/**
 * Starts one run per invoice in the file: one for a PDF or photo, one per EDI 210 transaction set or statement row.
 * The file is stored once (with the first run); every run keeps its own fingerprint for the duplicate check.
 * Throws with status 415 (unsupported type) or 422 (supported type, but unreadable) before any run is created.
 */
function startFile({ buffer, fileName, source }) {
  const fmt = detectFormat(buffer, fileName);
  if (!fmt.ok) throw Object.assign(new Error(fmt.message), { status: 415, code: fmt.code });
  let parts = null;
  if (fmt.format === 'edi') {
    let ic;
    try {
      ic = readInterchange(buffer);
    } catch (err) {
      throw Object.assign(new Error(`"${fileName}" could not be read as an EDI 210 file: ${err.message}`), { status: 422, code: 'unreadable_edi' });
    }
    parts = ic.transactions.map((tx) => ({ kind: 'edi', tx, interchange: ic, index: tx.index }));
  } else if (fmt.format === 'csv' || fmt.format === 'xlsx') {
    let st;
    try {
      st = readStatement(buffer, fmt.format, store.getRules());
    } catch (err) {
      throw Object.assign(new Error(`"${fileName}" could not be read as a statement: ${err.message}`), { status: 422, code: 'unreadable_statement' });
    }
    parts = st.rows.map((row, index) => ({ kind: 'statement', stmt: st, row, index }));
  }
  if (!parts) return [runner.start({ buffer, fileName, source, format: fmt }).run];
  const runs = [];
  parts.forEach((part, i) => {
    const n = parts.length;
    const batch = { kind: part.kind, index: i, count: n, label: part.kind === 'edi' ? `EDI transaction ${i + 1} of ${n}` : `statement row ${part.row.rowNumber}, invoice ${i + 1} of ${n}` };
    // The first invoice is shown stage by stage; the rest of the file is processed straight after it.
    const { run } = runner.start({ buffer, fileName, source, format: fmt, part, batch, fileRunId: runs.length ? runs[0].id : null, ...(i ? { delay: 0 } : {}) });
    runs.push(run);
  });
  return runs;
}

function validateRules(input, current) {
  const next = structuredClone(current);
  for (const [key, [min, max]] of Object.entries(EDITABLE_NUMBER_LIMITS)) {
    if (input[key] === undefined) continue;
    const n = Number(input[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw Object.assign(new Error(`"${key}" must be a number between ${min} and ${max}.`), { status: 400 });
    next[key] = Math.round(n * 10000) / 10000;
  }
  if (input.detentionRoundingMinutes !== undefined && !Number.isInteger(next.detentionRoundingMinutes)) {
    throw Object.assign(new Error('"detentionRoundingMinutes" must be a whole number of minutes.'), { status: 400 });
  }
  if (input.toleranceMode !== undefined) {
    if (!['lesser', 'greater'].includes(input.toleranceMode)) throw Object.assign(new Error('toleranceMode must be "lesser" or "greater".'), { status: 400 });
    next.toleranceMode = input.toleranceMode;
  }
  if (input.closedPoAction !== undefined) {
    if (!['review', 'block'].includes(input.closedPoAction)) throw Object.assign(new Error('closedPoAction must be "review" or "block".'), { status: 400 });
    next.closedPoAction = input.closedPoAction;
  }
  for (const key of ['flagPossibleDuplicates', 'checkRemitTo', 'poBalanceCheck', 'poBalanceTolerance', 'fuelSurchargeCheck', 'carrierAuditCheck', 'ocrEnabled', 'ocrRequiresReview']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') throw Object.assign(new Error(`"${key}" must be true or false.`), { status: 400 });
    next[key] = input[key];
  }
  if (Array.isArray(input.chargeCategories)) {
    for (const c of input.chargeCategories) {
      const target = next.chargeCategories.find((x) => x.key === c.key);
      if (!target || c.comparedToPo === undefined) continue;
      if (typeof c.comparedToPo !== 'boolean') throw Object.assign(new Error(`"comparedToPo" for ${target.key} must be true or false.`), { status: 400 });
      target.comparedToPo = c.comparedToPo;
    }
  }
  return next;
}

const todayMdY = () => {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
};

/** Every invoice number already used by a run or a static sample PDF (normalized). */
function usedInvoiceNumbers() {
  const staticNumber = (x) => ((x.spec.fields || []).find((f) => f[0] === 'Invoice No.:') || [])[1] || '';
  const used = new Set(STATIC_INVOICES.map((x) => normalizeInvoiceNumber(staticNumber(x))).filter(Boolean));
  for (const r of store.listRuns()) if (r.summary && r.summary.invoiceNumber) used.add(normalizeInvoiceNumber(r.summary.invoiceNumber));
  return used;
}

/** Fresh fictional invoice number for a generated demo invoice; never one the history has seen. */
function allocateInvoiceNumber(format, taken) {
  for (let i = 0; i < 10000; i++) {
    const candidate = format(store.nextDemoInvoiceSeq());
    const key = normalizeInvoiceNumber(candidate);
    if (!taken.has(key)) {
      taken.add(key);
      return candidate;
    }
  }
  throw new Error('Could not allocate a fresh demo invoice number.');
}

/** Cumulative position of every PO in the main history (uploads, seed, Duplicate scenario). */
function mainPoPositions() {
  const rules = store.getRules();
  const runs = store.listRuns().filter((r) => ledgerScope(r) === 'main');
  return reference.purchaseOrders.map((po) => {
    const probe = { id: '__probe__', source: {}, matches: { po: null, poCandidates: [] }, lineItems: [], summary: {} };
    const p = livePoPosition({ runs, run: probe, po, rules });
    return {
      poNumber: po.poNumber,
      authorized: p.authorized,
      allowance: p.allowance,
      approvedTotal: p.approvedTotal,
      approvedRuns: p.consumed.map((e) => ({ runId: e.runId, amount: e.amount })),
      pendingTotal: p.pendingTotal,
      pendingRuns: p.pending.map((e) => ({ runId: e.runId, amount: e.amount, possible: e.link === 'candidate' })),
      remainingBefore: p.remainingBefore,
      overPo: p.remainingBefore < 0,
    };
  });
}

function runPayload(run) {
  const st = currentStatus(run);
  // Other invoices from the same statement or EDI file.
  const fileId = run.source && (run.source.fileRunId || (run.source.batch ? run.id : null));
  const siblings = fileId
    ? store
        .listRuns()
        .filter((r) => r.id !== run.id && (r.id === fileId || (r.source && r.source.fileRunId === fileId)))
        .map((r) => ({ id: r.id, label: r.source.batch ? r.source.batch.label : r.id, invoiceNumber: r.summary.invoiceNumber, decision: r.decision ? r.decision.label : null }))
        .sort((a, b) => a.id.localeCompare(b.id))
    : [];
  return { ...run, currentStatus: st, currentStatusLabel: STATUS_LABELS[st], siblings };
}

// --- routes ------------------------------------------------------------------------------------

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  if (parts[1] === 'health') return send(res, 200, { ok: true, runs: store.runs.size });

  if (parts[1] === 'meta' && method === 'GET') {
    return send(res, 200, {
      notice: 'Fictional demo data for the PS-4 case study. Not connected to any accounting system. No payments are made.',
      scenarios: scenariosDb.scenarios,
      seed: scenariosDb.seed,
      edgeCases: scenariosDb.edgeCases,
      stages: STAGES,
      statusLabels: STATUS_LABELS,
      decisionRule: DECISION_RULE,
      stageDelayMs: STAGE_DELAY_MS,
      groups: scenariosDb.groups,
      ledgerStatusTable: LEDGER_STATUS_TABLE,
    });
  }

  if (parts[1] === 'reference' && method === 'GET') return send(res, 200, { ...reference, notice: vendorsDb._notice, poPositions: mainPoPositions(), poPositionsScope: 'main history (uploads, seeded run and the Duplicate scenario; isolated demo sessions are not included)' });

  if (parts[1] === 'rules') {
    if (parts.length === 2 && method === 'GET') return send(res, 200, { rules: store.getRules(), defaults: DEFAULT_RULES, limits: EDITABLE_NUMBER_LIMITS, ledgerStatusTable: LEDGER_STATUS_TABLE });
    if (parts.length === 2 && method === 'PUT') {
      const body = await readJsonBody(req, 64 * 1024);
      const saved = store.saveRules(validateRules(body, store.getRules()));
      return send(res, 200, { rules: saved });
    }
    if (parts[2] === 'reset' && method === 'POST') return send(res, 200, { rules: store.resetRules() });
  }

  if (parts[1] === 'demo' && parts[2] === 'reset' && method === 'POST') {
    store.resetRuns();
    await seedIfEmpty();
    return send(res, 200, { ok: true, runs: store.listRuns().map(summarize) });
  }

  if (parts[1] === 'runs') {
    if (parts.length === 2 && method === 'GET') return send(res, 200, { runs: store.listRuns().map(summarize) });

    if (parts.length === 2 && method === 'POST') {
      const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type === 'application/json') {
        const body = await readJsonBody(req);
        const sc = scenariosDb.scenarios.find((s) => s.id === body.demoId);
        if (!sc) return fail(res, 404, `Unknown demo invoice "${body.demoId}".`, 'unknown_demo');
        if (sc.mode === 'generated' && isGeneratedScenario(sc.id)) {
          // Fresh fictional invoice(s) in an isolated demo session: a new invoice number every click, so the
          // scenario can be replayed. Uploads still see these runs in their duplicate check.
          const sessionId = store.nextDemoSessionId();
          const taken = usedInvoiceNumbers();
          const invoices = buildDemoInvoices(sc.id, { allocate: (fmt) => allocateInvoiceNumber(fmt, taken), date: todayMdY(), sessionId });
          const ids = [];
          for (let i = 0; i < invoices.length; i++) {
            const inv = invoices[i];
            const buffer = await renderInvoicePdf(inv.spec);
            const isLast = i === invoices.length - 1;
            const { run } = runner.start({
              buffer,
              fileName: inv.fileName,
              source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title, sessionId, sessionPart: inv.part, generated: true },
              ...(isLast ? {} : { delay: 0 }),
            });
            ids.push(run.id);
          }
          return send(res, 202, { id: ids[ids.length - 1], ids, sessionId });
        }
        if (sc.mode === 'generated' && isFormatScenario(sc.id)) {
          // One fresh fictional EDI interchange or statement per click (new invoice numbers), split into one run per invoice.
          const sessionId = store.nextDemoSessionId();
          const taken = usedInvoiceNumbers();
          const demo = await buildFormatDemo(sc.id, { allocate: (fmt) => allocateInvoiceNumber(fmt, taken), date: todayMdY(), sessionId });
          const runs = startFile({ buffer: demo.buffer, fileName: demo.fileName, source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title, sessionId, generated: true } });
          return send(res, 202, { id: runs[0].id, ids: runs.map((r) => r.id), sessionId });
        }
        const file = path.join(DEMO_DIR, sc.file);
        if (!fs.existsSync(file)) return fail(res, 500, `Demo file ${sc.file} is missing. Run "${sc.makeScript || 'npm run make-invoices'}".`, 'missing_demo_file');
        if (sc.mode === 'isolated') {
          // A fixed sample file (photo, scan) replayed in its own demo session, so a second click is not a duplicate.
          const sessionId = store.nextDemoSessionId();
          const runs = startFile({ buffer: fs.readFileSync(file), fileName: sc.file, source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title, sessionId } });
          return send(res, 202, { id: runs[0].id, ids: runs.map((r) => r.id), sessionId });
        }
        const runs = startFile({ buffer: fs.readFileSync(file), fileName: sc.file, source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title } });
        return send(res, 202, { id: runs[0].id, ids: runs.map((r) => r.id) });
      }
      const buffer = await readBody(req, MAX_UPLOAD);
      let fileName = 'upload';
      try {
        fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'upload')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'upload';
      } catch {
        /* keep default */
      }
      if (!buffer.length) return fail(res, 400, 'The file is empty. Choose an invoice file and try again.', 'empty_file');
      let runs;
      try {
        runs = startFile({ buffer, fileName, source: { kind: 'upload' } });
      } catch (err) {
        if (err.status) return fail(res, err.status, err.message, err.code);
        throw err;
      }
      return send(res, 202, { id: runs[0].id, ids: runs.map((r) => r.id), format: runs[0].source.format });
    }

    const run = store.getRun(parts[2]);
    if (!run) return fail(res, 404, `Run ${parts[2]} was not found. It may have been cleared by a demo reset.`, 'not_found');

    if (parts.length === 3 && method === 'GET') return send(res, 200, { run: runPayload(run) });

    if (parts[3] === 'po-position' && method === 'GET') {
      // Live PO balance for this run's PO, computed from the current history (not part of the stored decision).
      const poNumber = (run.matches && run.matches.po && run.matches.po.poNumber) || url.searchParams.get('po');
      const po = poNumber && reference.purchaseOrders.find((p) => p.poNumber === poNumber);
      if (!po) return send(res, 200, { position: null, reason: 'This run has no confirmed PO match, so no PO balance is worked out.' });
      return send(res, 200, { position: livePoPosition({ runs: store.listRuns(), run, po, rules: store.getRules() }), allowanceNow: poAllowance(Math.round(po.authorizedTotal * 100), store.getRules()) });
    }

    // The original upload ("/pdf" is kept for links from runs made before other formats were supported).
    if ((parts[3] === 'file' || parts[3] === 'pdf') && method === 'GET') {
      const p = store.uploadFile(run);
      if (!p) return fail(res, 404, 'The original file for this run is not available.');
      const mime = run.source.mime || FORMAT_MIME[run.source.subtype] || 'application/pdf';
      const inline = /^(application\/pdf|image\/|text\/)/.test(mime);
      res.writeHead(200, {
        ...BASE_HEADERS,
        'Content-Type': mime,
        'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', run.source.fileName),
        'Cache-Control': 'no-store',
      });
      return fs.createReadStream(p).pipe(res);
    }

    if (parts[3] === 'audit' && method === 'GET') {
      const exportDoc = {
        notice: 'Fictional demo audit export (PS-4 case study). "Approved for payment" is a demo workflow status only; no payment was made.',
        exportedAt: new Date().toISOString(),
        run: runPayload(run),
      };
      return send(res, 200, JSON.stringify(exportDoc, null, 2), {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': contentDisposition('attachment', `${run.id}-audit.json`),
      });
    }

    if (parts[3] === 'actions' && method === 'POST') {
      if (run.status === 'processing') return fail(res, 409, 'This invoice is still being processed. Wait for the decision before acting on it.', 'processing');
      const body = await readJsonBody(req);
      const action = String(body.action || '');
      const reason = String(body.reason || '').trim();
      const reviewer = String(body.reviewer || '').trim().slice(0, 80);
      if (!['approve', 'reject', 'request_info'].includes(action)) return fail(res, 400, 'Choose approve, reject or request more information.', 'bad_action');
      if (reason.length < 5) return fail(res, 400, 'Please give a reason (at least 5 characters). It is recorded in the audit trail.', 'reason_required');
      if (!reviewer) return fail(res, 400, 'Please enter the reviewer name.', 'reviewer_required');
      runner.recordAction(run, { action, reason: reason.slice(0, 1000), reviewer, overrideConfirmed: !!body.overrideConfirmed });
      return send(res, 200, { run: runPayload(run) });
    }
  }

  return fail(res, 404, 'Unknown API route.');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
    return serveStatic(req, res, url.pathname);
  } catch (err) {
    if (err.status && err.status < 500) {
      if (!res.headersSent) fail(res, err.status, err.message, err.code || 'bad_request');
      return;
    }
    console.error(err);
    if (!res.headersSent) fail(res, 500, `Something went wrong on the demo server: ${err.message}`, 'server_error');
    else res.end();
  }
});

await seedIfEmpty();
server.listen(PORT, HOST, () => {
  console.log(`\n  Freight Invoice Review Desk (PS-4 demo) running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`  Data folder: ${DATA_DIR}`);
  console.log('  Fictional data only. Not connected to any accounting system; no payments are made.\n');
  if (!['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
    console.warn(`  Warning: listening on ${HOST}, so other machines on the network can reach this demo. It has no sign-in; use it on a trusted network only.\n`);
  }
});
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `  Port ${PORT} is already in use. Stop the other server or choose another port, e.g. $env:PORT=5190; npm start` : err);
  process.exit(1);
});

// Ctrl+C / service stop: close the server, stop the OCR worker, exit. A run cut off mid-way is marked as
// interrupted (Needs human review) on the next start, never left looking approved.
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log('\n  Stopping the demo server...');
    server.close();
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 3000).unref();
    terminateOcr().finally(() => process.exit(0));
  });
}

export { server };
