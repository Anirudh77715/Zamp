// The JSON API, shared by the local server (server.js) and the Netlify function (netlify/functions/api.mjs).
//
// handle() takes a small request object and returns { status, headers, body, background }, so it depends neither on
// Node's http module nor on the hosting platform:
//   request:  { method, pathname, searchParams, header(name) -> string|null, readBody(limit) -> Promise<Buffer> }
//   background: a promise for the processing still running after the response (null if none). The local server
//   simply lets it run; the Netlify function passes it to context.waitUntil().
//
// Fictional data only. Not connected to any accounting system; never sends payments.

import fs from 'node:fs';
import path from 'node:path';
import { createRunner, currentStatus, interruptRun, summarize, STATUS_LABELS } from './pipeline/run.js';
import { STAGES, DECISION_RULE } from './pipeline/decide.js';
import { DEFAULT_RULES, EDITABLE_NUMBER_LIMITS } from './config/defaults.js';
import { LEDGER_STATUS_TABLE, ledgerScope, livePoPosition, poAllowance } from './pipeline/ledger.js';
import { buildDemoInvoices, generatedInvoiceNumberCount, isGeneratedScenario, STATIC_INVOICES } from './demo/catalog.js';
import { renderInvoicePdf } from './demo/invoicePdf.js';
import { normalizeInvoiceNumber } from './util.js';
import { detectFormat, FORMAT_MIME } from './intake/detect.js';
import { readInterchange } from './intake/edi210.js';
import { readStatement } from './intake/statement.js';
import { buildFormatDemo, formatInvoiceNumberCount, isFormatScenario } from './demo/formats.js';
import { BASE_HEADERS, contentDisposition, httpError } from './http.js';
import { APP_ROOT, DEMO_DIR } from './paths.js';

export { APP_ROOT, DEMO_DIR };
export const MB = 1024 * 1024;

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(APP_ROOT, rel), 'utf8'));
const vendorsDb = readJson('src/data/vendors.json');
const poDb = readJson('src/data/purchase_orders.json');
const scenariosDb = readJson('src/data/demo_scenarios.json');
// The EIA diesel series is real public reference data (a dated snapshot, refreshed with "npm run refresh-diesel").
const dieselIndex = readJson('src/data/eia_diesel_weekly.json');
// Fictional TMS load records (rate confirmation, BOL, POD) for the carrier audit.
const loadsDb = readJson('src/data/loads.json');
export const reference = { vendors: vendorsDb.vendors, purchaseOrders: poDb.purchaseOrders, buyer: poDb.buyer, dieselIndex, loads: loadsDb.loads };

// --- responses ---------------------------------------------------------------------------------

const json = (status, body, headers = {}) => ({
  status,
  headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  body: JSON.stringify(body),
});
const fail = (status, message, code = 'error') => json(status, { error: { message, code } });
const file = (body, headers) => ({ status: 200, headers: { ...BASE_HEADERS, 'Cache-Control': 'no-store', ...headers }, body });

/** Reads a small JSON request body, which must be an object. */
async function readJsonBody(req, limit = 16 * 1024) {
  const text = (await req.readBody(limit)).toString('utf8').trim();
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

function validateRules(input, current) {
  const next = structuredClone(current);
  for (const [key, [min, max]] of Object.entries(EDITABLE_NUMBER_LIMITS)) {
    if (input[key] === undefined) continue;
    const n = Number(input[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw httpError(400, `"${key}" must be a number between ${min} and ${max}.`);
    next[key] = Math.round(n * 10000) / 10000;
  }
  if (input.detentionRoundingMinutes !== undefined && !Number.isInteger(next.detentionRoundingMinutes)) {
    throw httpError(400, '"detentionRoundingMinutes" must be a whole number of minutes.');
  }
  if (input.toleranceMode !== undefined) {
    if (!['lesser', 'greater'].includes(input.toleranceMode)) throw httpError(400, 'toleranceMode must be "lesser" or "greater".');
    next.toleranceMode = input.toleranceMode;
  }
  if (input.closedPoAction !== undefined) {
    if (!['review', 'block'].includes(input.closedPoAction)) throw httpError(400, 'closedPoAction must be "review" or "block".');
    next.closedPoAction = input.closedPoAction;
  }
  for (const key of ['flagPossibleDuplicates', 'checkRemitTo', 'poBalanceCheck', 'poBalanceTolerance', 'fuelSurchargeCheck', 'carrierAuditCheck', 'ocrEnabled', 'ocrRequiresReview']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') throw httpError(400, `"${key}" must be true or false.`);
    next[key] = input[key];
  }
  if (Array.isArray(input.chargeCategories)) {
    for (const c of input.chargeCategories) {
      const target = next.chargeCategories.find((x) => x.key === c.key);
      if (!target || c.comparedToPo === undefined) continue;
      if (typeof c.comparedToPo !== 'boolean') throw httpError(400, `"comparedToPo" for ${target.key} must be true or false.`);
      target.comparedToPo = c.comparedToPo;
    }
  }
  return next;
}

const todayMdY = () => {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
};

// --- the API -----------------------------------------------------------------------------------

/**
 * @param store           FileStore (local) or BlobStore (Netlify)
 * @param stageDelayMs    pause between stages, so the live view can be followed
 * @param maxUploadBytes  largest accepted upload
 * @param hosted          Netlify: seed on first use, and mark runs cut off by the platform's time limit
 * @param staleAfterMs    (hosted) a run still processing after this long was cut off
 */
export function createApi({ store, stageDelayMs = 550, maxUploadBytes = 15 * MB, hosted = false, staleAfterMs = 90_000 }) {
  const runner = createRunner({ store, reference, delayMs: stageDelayMs });

  /** Processes the seeded "earlier submission" once, so the Duplicate scenario has a run to match. */
  async function seedIfEmpty() {
    if (store.listRuns().length) return;
    const seedFile = path.join(DEMO_DIR, scenariosDb.seed.file);
    if (!fs.existsSync(seedFile)) return;
    if (!(await store.claimSeed())) return;
    await store.reserve({ runIds: 1 });
    const { done } = runner.start({
      buffer: fs.readFileSync(seedFile),
      fileName: scenariosDb.seed.file,
      source: { kind: 'seed', demoId: scenariosDb.seed.id, demoTitle: scenariosDb.seed.title },
      delay: 0,
    });
    await done;
    await store.flush();
  }

  /** Hosted: a run still "processing" long after it started was cut off by the platform's time limit. */
  function recoverStale() {
    const now = Date.now();
    for (const run of store.listRuns()) {
      if (run.status === 'processing' && now - Date.parse(run.createdAt) > staleAfterMs) {
        store.saveRun(interruptRun(run, 'Processing did not finish within the hosting time limit, so it was stopped before a decision.'));
      }
    }
  }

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

  /**
   * Starts one run per invoice in the file: one for a PDF or photo, one per EDI 210 transaction set or statement row.
   * The file is stored once (with the first run); every run keeps its own fingerprint for the duplicate check.
   * Throws with status 415 (unsupported type) or 422 (supported type, but unreadable) before any run is created.
   */
  async function startFile(start, { buffer, fileName, source }) {
    const fmt = detectFormat(buffer, fileName);
    if (!fmt.ok) throw httpError(415, fmt.message, fmt.code);
    let parts = null;
    if (fmt.format === 'edi') {
      let ic;
      try {
        ic = readInterchange(buffer);
      } catch (err) {
        throw httpError(422, `"${fileName}" could not be read as an EDI 210 file: ${err.message}`, 'unreadable_edi');
      }
      parts = ic.transactions.map((tx) => ({ kind: 'edi', tx, interchange: ic, index: tx.index }));
    } else if (fmt.format === 'csv' || fmt.format === 'xlsx') {
      let st;
      try {
        st = readStatement(buffer, fmt.format, store.getRules());
      } catch (err) {
        throw httpError(422, `"${fileName}" could not be read as a statement: ${err.message}`, 'unreadable_statement');
      }
      parts = st.rows.map((row, index) => ({ kind: 'statement', stmt: st, row, index }));
    }
    await store.reserve({ runIds: parts ? parts.length : 1 });
    if (!parts) return [start({ buffer, fileName, source, format: fmt }).run];
    const runs = [];
    parts.forEach((part, i) => {
      const n = parts.length;
      const batch = { kind: part.kind, index: i, count: n, label: part.kind === 'edi' ? `EDI transaction ${i + 1} of ${n}` : `statement row ${part.row.rowNumber}, invoice ${i + 1} of ${n}` };
      // The first invoice is shown stage by stage; the rest of the file is processed straight after it.
      const { run } = start({ buffer, fileName, source, format: fmt, part, batch, fileRunId: runs.length ? runs[0].id : null, ...(i ? { delay: 0 } : {}) });
      runs.push(run);
    });
    return runs;
  }

  async function startDemo(start, body) {
    const sc = scenariosDb.scenarios.find((s) => s.id === body.demoId);
    if (!sc) return fail(404, `Unknown demo invoice "${body.demoId}".`, 'unknown_demo');
    if (sc.mode === 'generated' && isGeneratedScenario(sc.id)) {
      // Fresh fictional invoice(s) in an isolated demo session: a new invoice number every click, so the
      // scenario can be replayed. Uploads still see these runs in their duplicate check.
      await store.reserve({ sessions: 1, invoiceSeqs: generatedInvoiceNumberCount(sc.id) });
      const sessionId = store.nextDemoSessionId();
      const taken = usedInvoiceNumbers();
      const invoices = buildDemoInvoices(sc.id, { allocate: (fmt) => allocateInvoiceNumber(fmt, taken), date: todayMdY(), sessionId });
      const buffers = [];
      for (const inv of invoices) buffers.push(await renderInvoicePdf(inv.spec));
      await store.reserve({ runIds: invoices.length });
      const ids = invoices.map((inv, i) => {
        const isLast = i === invoices.length - 1;
        const { run } = start({
          buffer: buffers[i],
          fileName: inv.fileName,
          source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title, sessionId, sessionPart: inv.part, generated: true },
          ...(isLast ? {} : { delay: 0 }),
        });
        return run.id;
      });
      return json(202, { id: ids[ids.length - 1], ids, sessionId });
    }
    if (sc.mode === 'generated' && isFormatScenario(sc.id)) {
      // One fresh fictional EDI interchange or statement per click (new invoice numbers), split into one run per invoice.
      await store.reserve({ sessions: 1, invoiceSeqs: formatInvoiceNumberCount(sc.id) });
      const sessionId = store.nextDemoSessionId();
      const taken = usedInvoiceNumbers();
      const demo = await buildFormatDemo(sc.id, { allocate: (fmt) => allocateInvoiceNumber(fmt, taken), date: todayMdY(), sessionId });
      const runs = await startFile(start, { buffer: demo.buffer, fileName: demo.fileName, source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title, sessionId, generated: true } });
      return json(202, { id: runs[0].id, ids: runs.map((r) => r.id), sessionId });
    }
    const samplePath = path.join(DEMO_DIR, sc.file);
    if (!fs.existsSync(samplePath)) return fail(500, `Demo file ${sc.file} is missing. Run "${sc.makeScript || 'npm run make-invoices'}".`, 'missing_demo_file');
    if (sc.mode === 'isolated') {
      // A fixed sample file (photo, scan) replayed in its own demo session, so a second click is not a duplicate.
      await store.reserve({ sessions: 1 });
      const sessionId = store.nextDemoSessionId();
      const runs = await startFile(start, { buffer: fs.readFileSync(samplePath), fileName: sc.file, source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title, sessionId } });
      return json(202, { id: runs[0].id, ids: runs.map((r) => r.id), sessionId });
    }
    const runs = await startFile(start, { buffer: fs.readFileSync(samplePath), fileName: sc.file, source: { kind: 'demo', demoId: sc.id, demoTitle: sc.title } });
    return json(202, { id: runs[0].id, ids: runs.map((r) => r.id) });
  }

  async function route(req, start) {
    const parts = req.pathname.split('/').filter(Boolean); // ['api', ...]
    const method = req.method === 'HEAD' ? 'GET' : req.method;

    if (parts[1] === 'health') return json(200, { ok: true, runs: store.runs.size, hosted });

    if (parts[1] === 'meta' && method === 'GET') {
      return json(200, {
        notice: 'Fictional demo data for the PS-4 case study. Not connected to any accounting system. No payments are made.',
        scenarios: scenariosDb.scenarios,
        seed: scenariosDb.seed,
        edgeCases: scenariosDb.edgeCases,
        stages: STAGES,
        statusLabels: STATUS_LABELS,
        decisionRule: DECISION_RULE,
        stageDelayMs,
        maxUploadBytes,
        hosted,
        groups: scenariosDb.groups,
        ledgerStatusTable: LEDGER_STATUS_TABLE,
      });
    }

    if (parts[1] === 'reference' && method === 'GET') return json(200, { ...reference, notice: vendorsDb._notice, poPositions: mainPoPositions(), poPositionsScope: 'main history (uploads, seeded run and the Duplicate scenario; isolated demo sessions are not included)' });

    if (parts[1] === 'rules') {
      if (parts.length === 2 && method === 'GET') return json(200, { rules: store.getRules(), defaults: DEFAULT_RULES, limits: EDITABLE_NUMBER_LIMITS, ledgerStatusTable: LEDGER_STATUS_TABLE });
      if (parts.length === 2 && method === 'PUT') {
        const body = await readJsonBody(req, 64 * 1024);
        return json(200, { rules: store.saveRules(validateRules(body, store.getRules())) });
      }
      if (parts[2] === 'reset' && method === 'POST') return json(200, { rules: store.resetRules() });
    }

    if (parts[1] === 'demo' && parts[2] === 'reset' && method === 'POST') {
      await store.resetRuns();
      await seedIfEmpty();
      return json(200, { ok: true, runs: store.listRuns().map(summarize) });
    }

    if (parts[1] === 'runs') {
      if (parts.length === 2 && method === 'GET') return json(200, { runs: store.listRuns().map(summarize) });

      if (parts.length === 2 && method === 'POST') {
        const type = (req.header('content-type') || '').split(';')[0].trim().toLowerCase();
        if (type === 'application/json') return startDemo(start, await readJsonBody(req));
        const buffer = await req.readBody(maxUploadBytes);
        let fileName = 'upload';
        try {
          fileName = decodeURIComponent(String(req.header('x-file-name') || 'upload')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'upload';
        } catch {
          /* keep default */
        }
        if (!buffer.length) return fail(400, 'The file is empty. Choose an invoice file and try again.', 'empty_file');
        const runs = await startFile(start, { buffer, fileName, source: { kind: 'upload' } });
        return json(202, { id: runs[0].id, ids: runs.map((r) => r.id), format: runs[0].source.format });
      }

      const run = store.getRun(parts[2]);
      if (!run) return fail(404, `Run ${parts[2]} was not found. It may have been cleared by a demo reset.`, 'not_found');

      if (parts.length === 3 && method === 'GET') return json(200, { run: runPayload(run) });

      if (parts[3] === 'po-position' && method === 'GET') {
        // Live PO balance for this run's PO, computed from the current history (not part of the stored decision).
        const poNumber = (run.matches && run.matches.po && run.matches.po.poNumber) || req.searchParams.get('po');
        const po = poNumber && reference.purchaseOrders.find((p) => p.poNumber === poNumber);
        if (!po) return json(200, { position: null, reason: 'This run has no confirmed PO match, so no PO balance is worked out.' });
        return json(200, { position: livePoPosition({ runs: store.listRuns(), run, po, rules: store.getRules() }), allowanceNow: poAllowance(Math.round(po.authorizedTotal * 100), store.getRules()) });
      }

      // The original upload ("/pdf" is kept for links from runs made before other formats were supported).
      if ((parts[3] === 'file' || parts[3] === 'pdf') && method === 'GET') {
        const data = await store.readUpload(run);
        if (!data) return fail(404, 'The original file for this run is not available.');
        const mime = run.source.mime || FORMAT_MIME[run.source.subtype] || 'application/pdf';
        const inline = /^(application\/pdf|image\/|text\/)/.test(mime);
        return file(data, { 'Content-Type': mime, 'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', run.source.fileName) });
      }

      if (parts[3] === 'audit' && method === 'GET') {
        const exportDoc = {
          notice: 'Fictional demo audit export (PS-4 case study). "Approved for payment" is a demo workflow status only; no payment was made.',
          exportedAt: new Date().toISOString(),
          run: runPayload(run),
        };
        return file(JSON.stringify(exportDoc, null, 2), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': contentDisposition('attachment', `${run.id}-audit.json`) });
      }

      if (parts[3] === 'actions' && method === 'POST') {
        if (run.status === 'processing') return fail(409, 'This invoice is still being processed. Wait for the decision before acting on it.', 'processing');
        const body = await readJsonBody(req);
        const action = String(body.action || '');
        const reason = String(body.reason || '').trim();
        const reviewer = String(body.reviewer || '').trim().slice(0, 80);
        if (!['approve', 'reject', 'request_info'].includes(action)) return fail(400, 'Choose approve, reject or request more information.', 'bad_action');
        if (reason.length < 5) return fail(400, 'Please give a reason (at least 5 characters). It is recorded in the audit trail.', 'reason_required');
        if (!reviewer) return fail(400, 'Please enter the reviewer name.', 'reviewer_required');
        runner.recordAction(run, { action, reason: reason.slice(0, 1000), reviewer, overrideConfirmed: !!body.overrideConfirmed });
        return json(200, { run: runPayload(run) });
      }
    }

    return fail(404, 'Unknown API route.');
  }

  async function handle(req) {
    const jobs = [];
    const start = (opts) => {
      const started = runner.start(opts);
      jobs.push(started.done);
      return started;
    };
    let res;
    try {
      await store.sync();
      if (hosted) {
        recoverStale();
        await seedIfEmpty();
      }
      res = await route(req, start);
      // The new runs (and their files) must be stored before the browser asks for them, possibly from another instance.
      await store.flush();
    } catch (err) {
      if (err.status && err.status < 500) res = fail(err.status, err.message, err.code || 'bad_request');
      else {
        console.error(err);
        res = fail(err.status || 500, err.status ? err.message : `Something went wrong on the demo server: ${err.message}`, err.code || 'server_error');
      }
    }
    const background = jobs.length
      ? Promise.allSettled(jobs)
          .then(() => store.flush())
          .catch((err) => console.error('Saving the finished runs failed:', err))
      : null;
    return { ...res, background };
  }

  return { handle, seedIfEmpty, runner, store };
}
