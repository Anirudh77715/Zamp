// Orchestrates one invoice run through the seven visible stages and records the audit trail.
// Runs are processed one at a time (a queue) so the duplicate check always sees earlier runs.

import crypto from 'node:crypto';
import { extractPdfText } from './extract.js';
import { parseInvoice } from './parse.js';
import { applyOcr, OCR_ENGINE, ocrImage, ocrScannedPdf } from './ocr.js';
import { detectFormat } from '../intake/detect.js';
import { imageInfo, ORIENTATION_TEXT } from '../intake/image.js';
import { parseEdi210 } from '../intake/edi210.js';
import { parseStatementRow, rowFingerprint, cellShown } from '../intake/statement.js';
import { amountChecks, classifyLines, duplicateChecks, extractionChecks, poBalanceCheck, poChecks, vendorChecks } from './checks.js';
import { DECISION_RULE, OUTCOME_LABELS, STAGES, decide, explain, stageStatus } from './decide.js';
import { buildPoLedger, ledgerScope, livePoPosition, scopeLabel } from './ledger.js';
import { fuelSurchargeCheck, mdY } from './fuel.js';
import { carrierAuditChecks } from './audit.js';
import { ACTION_LABELS, STATUS_LABELS, currentStatus } from './status.js';
import { fmtMoney, normalizeInvoiceNumber, normalizeVendorName, nowIso, sleep } from '../util.js';

export { STATUS_LABELS, currentStatus };

export function summarize(run) {
  const st = currentStatus(run);
  const last = run.reviewerActions && run.reviewerActions[run.reviewerActions.length - 1];
  return {
    id: run.id,
    createdAt: run.createdAt,
    completedAt: run.completedAt,
    status: run.status,
    source: run.source,
    vendorName: run.summary.vendorName,
    vendorId: run.summary.vendorId,
    vendorVerified: run.summary.vendorVerified,
    invoiceNumber: run.summary.invoiceNumber,
    total: run.summary.total,
    currency: run.summary.currency,
    decision: run.decision ? { outcome: run.decision.outcome, label: run.decision.label } : null,
    lastAction: last ? { action: last.action, label: ACTION_LABELS[last.action], reviewer: last.reviewer, at: last.at } : null,
    currentStatus: st,
    currentStatusLabel: STATUS_LABELS[st],
    duplicateOf: run.matches ? run.matches.duplicateOf : null,
  };
}

/**
 * Marks a run whose processing was cut off (server stopped, hosting time limit) as failed and routed to review, so
 * nothing looks approved by accident. Mutates the run; the caller saves it.
 */
export function interruptRun(run, message) {
  run.status = 'failed';
  run.error = message;
  run.decision = run.decision || { outcome: 'review', label: OUTCOME_LABELS.review, reasons: [], blocking: [], reviewing: [], rule: DECISION_RULE, decidedAt: nowIso(), rulesVersion: run.rulesVersion };
  run.explanation = run.explanation || { headline: 'Processing was interrupted before a decision was made, so the invoice needs a person to review it.', steps: [] };
  for (const s of run.stages) if (s.status === 'running' || s.status === 'pending') s.status = 'skipped';
  run.audit.push({ at: nowIso(), actor: 'system', type: 'error', message, details: null });
  return run;
}

export function createRunner({ store, reference, delayMs = 550 }) {
  let queue = Promise.resolve();

  /**
   * @param format  detectFormat() result (worked out here when not given)
   * @param part    one invoice of a multi-invoice file: { kind: 'edi', tx, interchange } or { kind: 'statement', stmt, row }
   * @param fileRunId  the run that already stored this file (batch parts store the file once)
   */
  function start({ buffer, fileName, source, delay = delayMs, format = null, part = null, fileRunId = null, batch = null }) {
    const id = store.nextRunId();
    const fmt = format || detectFormat(buffer, fileName);
    if (!fmt.ok) throw Object.assign(new Error(fmt.message), { status: 415, code: fmt.code });
    const fileSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    // A batch part is fingerprinted on its own content, so the duplicate check compares invoices, not whole files.
    const sha256 = part ? crypto.createHash('sha256').update(partFingerprint(part)).digest('hex') : fileSha256;
    const rules = store.getRules();
    const run = {
      id,
      createdAt: nowIso(),
      completedAt: null,
      status: 'processing',
      source: {
        ...source,
        fileName,
        sizeBytes: buffer.length,
        sha256,
        fileSha256,
        format: fmt.format,
        subtype: fmt.subtype,
        mime: fmt.mime,
        pages: null,
        ...(fileRunId ? { fileRunId } : {}),
        ...(batch ? { batch } : {}),
      },
      rulesVersion: rules.version,
      rulesSnapshot: rules,
      stages: STAGES.map((s) => ({ key: s.key, label: s.label, status: 'pending', startedAt: null, completedAt: null, summary: null })),
      extraction: null,
      lineItems: [],
      matches: { vendor: null, po: null, poCandidates: [], duplicateOf: null, poComparison: null },
      checks: [],
      decision: null,
      explanation: null,
      reviewerActions: [],
      audit: [],
      summary: { vendorName: null, vendorId: null, vendorVerified: false, invoiceNumber: null, total: null, currency: null },
      dupIndex: null,
      error: null,
    };
    audit(run, 'system', 'received', `Document received: ${fileName} (${(buffer.length / 1024).toFixed(1)} KB, ${fmt.label}${batch ? `, ${batch.label}` : ''}) via ${sourceLabel(source)}.`, { sha256, ...(part ? { fileSha256 } : {}), format: fmt.format });
    if (!fileRunId) store.saveUpload(id, buffer, fmt.ext);
    store.saveRun(run);
    const job = queue.then(() => processRun(run, buffer, rules, delay, fmt, part));
    queue = job.catch(() => {});
    return { run, done: job };
  }

  async function processRun(run, buffer, rules, delay, fmt, part) {
    const ctx = { runId: run.id, rules, reference, sha256: run.source.sha256, fingerprintUnit: part ? (part.kind === 'edi' ? 'transaction' : 'row') : 'file' };
    let opened = null;
    try {
      // 1. Document received ------------------------------------------------------------
      await stage(run, 'received', delay, async () => {
        const checks = [doc01(buffer, fmt, part)];
        const r = await openDocument(run, buffer, fmt, part);
        checks.push(r.check);
        opened = r.doc;
        return checks;
      });

      if (!opened) {
        skipRemaining(run, 'Skipped: the file could not be opened.');
        return finish(run, ctx, { extractionFailed: 'The file could not be opened, so nothing could be read from it. It needs a person to look at the original file.' });
      }

      // 2. Fields extracted ------------------------------------------------------------
      let parsed = null;
      let extraction = null;
      await stage(run, 'extracted', delay, async () => {
        const r = await readFields(buffer, fmt, part, opened, rules);
        parsed = r.parsed;
        extraction = r.extraction;
        ctx.read = r.read;
        const lines = classifyLines(parsed.lineItems, rules);
        run.extraction = {
          method: r.method,
          format: fmt.format,
          readWith: r.read.method,
          pageCount: extraction.pageCount,
          pagesParsed: extraction.pagesParsed,
          textChars: extraction.textChars,
          pageSizes: (extraction.pages || []).map((p) => ({ page: p.pageNumber, width: p.width, height: p.height, originX: p.originX, originY: p.originY })),
          fields: parsed.fields,
          tableHeader: parsed.tableHeader,
          notes: [...(r.notes || []), ...parsed.notes],
          confidenceThreshold: rules.confidenceThreshold,
          ...(r.ocr ? { ocr: r.ocr } : {}),
          ...(r.document ? { document: r.document } : {}),
          ...(opened.info ? { image: opened.info } : {}),
        };
        run.lineItems = lines;
        ctx.parsed = parsed;
        ctx.lines = lines;
        ctx.extraction = extraction;
        const f = parsed.fields;
        run.summary.vendorName = f.vendorName.value;
        run.summary.invoiceNumber = f.invoiceNumber.status === 'ok' ? f.invoiceNumber.value : null;
        run.summary.total = f.total.value;
        run.summary.currency = f.currency.value;
        return extractionChecks(ctx);
      });

      if (extraction.textChars < 20) {
        skipRemaining(run, 'Skipped: no readable text to check.');
        const why =
          ctx.read.method === 'ocr'
            ? ctx.read.ocr.noImages
              ? 'The PDF has no text layer and no page image to run OCR on'
              : `OCR found almost no text in ${ctx.read.ocr.source} (${extraction.textChars} characters). The image may be blank, blurred, too small or sideways`
            : ctx.read.ocrSkipped
              ? `The document has no readable text layer (it looks like a scanned image), and ${ctx.read.ocrSkipped}`
              : 'The document has no readable text';
        return finish(run, ctx, { extractionFailed: `${why}, so no values were extracted and nothing was guessed. A person needs to look at the original file.` });
      }

      // 3. Vendor verified ---------------------------------------------------------------
      await stage(run, 'vendor', delay, async () => {
        const r = vendorChecks(ctx);
        ctx.vendor = r.vendor;
        run.matches.vendor = r.vendor;
        if (r.vendor) {
          run.summary.vendorName = r.vendor.name;
          run.summary.vendorId = r.vendor.vendorId;
          run.summary.vendorVerified = true;
        } else {
          run.summary.vendorId = ctx.parsed.fields.vendorId.value;
        }
        return r.checks;
      });

      // 4. Duplicate check ----------------------------------------------------------------
      await stage(run, 'duplicate', delay, async () => {
        // Uploads and seeded runs are checked against every earlier run, demo sessions included.
        // A demo session only looks at its own runs, so replaying a scenario gives the same result.
        const scope = ledgerScope(run);
        ctx.historyLabel = scope === 'main' ? 'the full history' : scopeLabel(scope);
        ctx.history = store
          .listRuns()
          .filter((r) => r.id !== run.id && r.dupIndex && (scope === 'main' || ledgerScope(r) === scope))
          .map((r) => ({ id: r.id, createdAt: r.createdAt, ...r.dupIndex, outcomeLabel: r.decision ? r.decision.label.toLowerCase() : null }))
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
        const r = duplicateChecks(ctx);
        run.matches.duplicateOf = r.duplicateOf;
        return r.checks;
      });

      // 5. Purchase order matched ---------------------------------------------------------
      await stage(run, 'po', delay, async () => {
        const r = poChecks(ctx);
        ctx.po = r.po;
        run.matches.po = r.po;
        run.matches.poCandidates = r.candidates;
        return r.checks;
      });

      // 6. Amounts and tolerances -----------------------------------------------------------
      await stage(run, 'amounts', delay, async () => {
        const r = amountChecks(ctx);
        ctx.poComparison = r.poComparison;
        ctx.totals = { ...r.totals, lineCount: ctx.lines.length };
        run.matches.poComparison = r.poComparison;
        run.totals = ctx.totals;

        // BAL-01: the PO's remaining balance across runs in the same scope.
        ctx.scope = ledgerScope(run);
        ctx.duplicateOf = run.matches.duplicateOf;
        ctx.ledger = ctx.po ? buildPoLedger({ runs: store.listRuns().filter((x) => ledgerScope(x) === ctx.scope), po: ctx.po, run }) : null;
        const b = poBalanceCheck(ctx);
        run.matches.poBalance = b.poBalance;
        ctx.poBalance = b.poBalance;
        const checks = [...r.checks];
        const at = checks.findIndex((c) => c.id === 'AMT-06');
        checks.splice(at >= 0 ? at + 1 : checks.length, 0, ...b.checks);

        // FSC-01: fuel line vs the vendor's (fictional) fuel table on the real EIA diesel index.
        const fsc = fuelSurchargeCheck(ctx);
        run.matches.fuelIndex = fsc.fuelIndex;
        ctx.fuelIndex = fsc.fuelIndex;
        checks.push(...fsc.checks);

        // AUD-01..05: carrier audit against the load's rate confirmation, BOL and POD (fictional TMS records).
        const aud = carrierAuditChecks(ctx);
        run.matches.loadAudit = aud.loadAudit;
        checks.push(...aud.checks);
        return checks;
      });
      const bal = run.checks.find((c) => c.id === 'BAL-01');
      if (bal) {
        audit(run, 'system', 'po_balance', `PO balance (BAL-01, ${bal.outcome === 'not_evaluated' ? 'not evaluated' : bal.outcome}): ${bal.summary}`, {
          outcome: bal.outcome,
          poNumber: ctx.poBalance ? ctx.poBalance.poNumber : null,
          scope: ctx.poBalance ? ctx.poBalance.scopeLabel : null,
          calculation: bal.calculation,
          runs: bal.links,
        });
        store.saveRun(run);
      }
      const fi = run.matches.fuelIndex;
      if (fi && fi.price != null) {
        const src = fi.source || {};
        audit(
          run,
          'system',
          'reference_data',
          `Public reference data used: EIA weekly U.S. No 2 diesel retail price, week of ${mdY(fi.week)} = $${fi.price.toFixed(3)}/gal (snapshot released ${mdY(src.releaseDate)}, retrieved ${mdY(src.retrievedAt)}). FSC-01 ${fi.outcome}: ${fi.summary}`,
          { outcome: fi.outcome, series: src.series, url: src.url, week: fi.week, price: fi.price, releaseDate: src.releaseDate, retrievedAt: src.retrievedAt, pickupDate: fi.pickupDate, vendorTable: fi.table, tableRate: fi.tableBp / 100, billedRate: fi.billedBp / 100 }
        );
        store.saveRun(run);
      }

      const la = run.matches.loadAudit;
      if (la && la.load) {
        const l = la.load;
        const docs = [l.rateConfirmation && `rate confirmation ${l.rateConfirmation.number} (${l.rateConfirmation.status})`, l.bol && `BOL ${l.bol.number} (shipped ${mdY(l.bol.shipDate)})`, l.pod && `POD (${l.pod.status}${l.pod.deliveredAt ? `, delivered ${mdY(l.pod.deliveredAt.slice(0, 10))}` : ''})`].filter(Boolean).join(', ');
        const flagged = Object.entries(la.outcomes || {}).filter(([, o]) => o === 'review').map(([id]) => id);
        audit(run, 'system', 'load_documents', `Load documents used: ${l.loadRef} from the sample TMS: ${docs}. Carrier audit ${flagged.length ? `flags ${flagged.join(', ')}` : 'found no problems'}.`, {
          outcome: flagged.length ? 'review' : 'pass',
          loadRef: l.loadRef,
          outcomes: la.outcomes,
          unsupportedCents: la.unsupportedCents || 0,
        });
        store.saveRun(run);
      }

      return finish(run, ctx, {});
    } catch (err) {
      console.error(`[${run.id}] processing failed:`, err);
      run.error = err.message || String(err);
      for (const s of run.stages) {
        if (s.status === 'running' || s.status === 'pending') {
          s.status = s.status === 'running' ? 'error' : 'skipped';
          s.summary = s.status === 'error' ? `Processing error: ${run.error}` : 'Skipped after a processing error.';
          s.completedAt = nowIso();
        }
      }
      return finish(run, ctx, { extractionFailed: `Processing failed with an unexpected error (${run.error}). The invoice was routed to human review; nothing was decided automatically.`, failed: true });
    }
  }

  async function stage(run, key, delay, fn) {
    const s = run.stages.find((x) => x.key === key);
    s.status = 'running';
    s.startedAt = nowIso();
    store.saveRun(run);
    if (delay) await sleep(delay);
    const t0 = performance.now();
    const checks = await fn();
    s.computeMs = Math.round((performance.now() - t0) * 10) / 10;
    s.status = stageStatus(checks);
    s.completedAt = nowIso();
    s.summary = stageSummary(key, checks);
    s.checkIds = checks.map((c) => c.id);
    run.checks.push(...checks);
    const counts = countOutcomes(checks);
    audit(run, 'system', 'stage', `${s.label}: ${s.summary}`, {
      stage: key,
      status: s.status,
      counts,
      checks: checks.map((c) => ({ id: c.id, title: c.title, outcome: c.outcome, summary: c.summary })),
    });
    store.saveRun(run);
  }

  function skipRemaining(run, why) {
    for (const s of run.stages) {
      if (s.key === 'decision') continue;
      if (s.status === 'pending') {
        s.status = 'skipped';
        s.summary = why;
        s.startedAt = s.completedAt = nowIso();
      }
    }
  }

  async function finish(run, ctx, { extractionFailed, failed }) {
    const s = run.stages.find((x) => x.key === 'decision');
    s.status = 'running';
    s.startedAt = nowIso();
    store.saveRun(run);
    const d = decide(run.checks);
    if (failed && d.outcome === 'approved') {
      d.outcome = 'review';
      d.label = OUTCOME_LABELS.review;
    }
    const pcts = run.extraction ? run.extraction.fields : null;
    run.decision = { ...d, rule: DECISION_RULE, decidedAt: nowIso(), rulesVersion: run.rulesVersion };
    run.explanation = explain({
      decision: run.decision,
      checks: run.checks,
      fields: pcts,
      vendor: ctx.vendor || null,
      po: ctx.po || null,
      poComparison: ctx.poComparison || null,
      poBalance: ctx.poBalance || null,
      fuelIndex: ctx.fuelIndex || null,
      totals: ctx.totals || null,
      duplicateOf: run.matches.duplicateOf,
      extractionFailed: extractionFailed || null,
      readAs: readAsText(ctx.read, run.source.format),
    });
    s.status = d.outcome === 'approved' ? 'pass' : d.outcome === 'blocked' ? 'block' : 'review';
    s.summary = `${d.label}${d.reasons.length ? ` (${d.reasons.join(', ')})` : ''}.`;
    s.completedAt = nowIso();
    s.checkIds = [];
    run.status = failed ? 'failed' : 'completed';
    run.completedAt = nowIso();

    // Index used by later duplicate checks.
    if (ctx.parsed) {
      const f = ctx.parsed.fields;
      const vendorKey = ctx.vendor ? ctx.vendor.vendorId : f.vendorName.value ? `name:${normalizeVendorName(f.vendorName.value)}` : null;
      const invNo = f.invoiceNumber.status === 'ok' ? normalizeInvoiceNumber(f.invoiceNumber.value) : null;
      run.dupIndex = {
        vendorKey,
        invNo,
        dupKey: vendorKey && invNo ? `${vendorKey}|${invNo}` : null,
        total: f.total.value,
        invoiceDate: f.invoiceDate.value,
        sha256: run.source.sha256,
      };
    } else {
      run.dupIndex = { vendorKey: null, invNo: null, dupKey: null, total: null, invoiceDate: null, sha256: run.source.sha256 };
    }

    audit(run, 'system', 'decision', `Decision recorded: ${d.label}. ${d.reasons.length ? `Triggered by ${d.reasons.join(', ')}.` : 'All checks passed.'} Rules v${run.rulesVersion}.`, {
      outcome: d.outcome,
      reasons: d.reasons,
      rule: DECISION_RULE,
      total: run.summary.total != null ? fmtMoney(run.summary.total) : null,
    });
    store.saveRun(run);
    return run;
  }

  function recordAction(run, { action, reason, reviewer, overrideConfirmed }) {
    const previousStatus = currentStatus(run);
    const entry = { at: nowIso(), action, label: ACTION_LABELS[action], reviewer, reason, systemDecision: run.decision ? run.decision.outcome : null, override: false };
    if (action === 'approve' && run.decision && run.decision.outcome !== 'approved') entry.override = true;
    if (action === 'reject' && run.decision && run.decision.outcome === 'approved') entry.override = true;
    if (entry.override && action === 'approve' && run.decision.outcome === 'blocked' && !overrideConfirmed) {
      const e = new Error('Approving a blocked invoice is an override. Tick the confirmation box and give a reason.');
      e.status = 400;
      throw e;
    }
    // The system's flags are never removed: an override is recorded next to them.
    entry.flagsPreserved = entry.override && run.decision ? [...run.decision.reasons] : [];
    entry.previousStatus = previousStatus;
    run.reviewerActions.push(entry);
    entry.resultingStatus = currentStatus(run);

    // What approving does to the PO balance right now (live, from the current history).
    let poNote = null;
    let poPosition = null;
    if (action === 'approve' && run.matches && run.matches.po) {
      const po = reference.purchaseOrders.find((x) => x.poNumber === run.matches.po.poNumber);
      if (po) {
        const live = livePoPosition({ runs: store.listRuns(), run, po, rules: store.getRules() });
        poPosition = { poNumber: live.poNumber, approvedBefore: live.approvedTotal, thisInvoice: live.current, approvedAfter: live.afterApproved, authorized: live.authorized, remainingAfter: live.remainingAfter, pendingTotal: live.pendingTotal };
        poNote = `${live.poNumber} after this approval: ${fmtMoney(live.afterApproved)} approved of ${fmtMoney(live.authorized)} authorized (${live.remainingAfter < 0 ? `over by ${fmtMoney(-live.remainingAfter)}` : `${fmtMoney(live.remainingAfter)} remaining`}${live.pendingTotal ? `; ${fmtMoney(live.pendingTotal)} still pending` : ''}).`;
      }
    }
    entry.poNote = poNote;
    const flagsText = entry.flagsPreserved.length ? ` Flags kept on record: ${entry.flagsPreserved.join(', ')}.` : '';
    audit(
      run,
      reviewer,
      'reviewer_action',
      `${entry.label}${entry.override ? ' (overrides the system decision)' : ''}. Status: ${STATUS_LABELS[previousStatus]} → ${STATUS_LABELS[entry.resultingStatus]}.${flagsText}${poNote ? ` ${poNote}` : ''} Reason: ${reason}`,
      {
        action,
        reason,
        reviewer,
        at: entry.at,
        override: entry.override,
        systemDecision: entry.systemDecision,
        flagsPreserved: entry.flagsPreserved,
        previousStatus,
        resultingStatus: entry.resultingStatus,
        poPosition,
        note: action === 'approve' ? 'Demo workflow status only. No payment is made by this app.' : null,
      }
    );
    store.saveRun(run);
    return run;
  }

  return { start, recordAction };
}

function audit(run, actor, type, message, details = null) {
  run.audit.push({ at: nowIso(), actor, type, message, details });
}

// --- formats ---------------------------------------------------------------------------------------

const check = (o) => ({ stage: 'received', calculation: null, links: [], fields: [], compared: [], ...o });
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const DOC01_RULE =
  "The upload must be a PDF, a JPEG or PNG photo or scan, an X12 EDI 210 file, or a CSV or Excel (.xlsx) statement, under 15 MB. The type is read from the file's bytes, not from its name.";

function partFingerprint(part) {
  if (part.kind === 'edi') return part.tx.segments.map((s) => s.text).join('~');
  return rowFingerprint(part.stmt, part.row);
}

function partLabel(part) {
  if (!part) return null;
  if (part.kind === 'edi') return `EDI transaction ${part.tx.index + 1} of ${part.interchange.transactions.length} (control number ${part.tx.control || 'blank'})`;
  return `statement row ${part.row.rowNumber} (invoice ${part.index + 1} of ${part.stmt.rows.length})`;
}

/** DOC-01: what the file is, from its bytes. */
function doc01(buffer, fmt, part) {
  let summary;
  if (fmt.format === 'pdf') summary = `PDF signature found; ${kb(buffer.length)}.`;
  else if (fmt.format === 'image') summary = `${fmt.subtype === 'jpeg' ? 'JPEG' : 'PNG'} image (photo or scan); ${kb(buffer.length)}. It will be read with OCR.`;
  else if (fmt.format === 'edi') summary = `X12 EDI interchange with ${part.interchange.transactions.length} freight invoice transaction set(s) (210); ${kb(buffer.length)}. This run reads ${partLabel(part)}.`;
  else summary = `${fmt.format === 'xlsx' ? 'Excel workbook' : 'CSV text file'} with ${part.stmt.rows.length} invoice row(s); ${kb(buffer.length)}. This run reads ${partLabel(part)}.`;
  return check({
    id: 'DOC-01',
    title: 'File type is supported',
    rule: DOC01_RULE,
    outcome: 'pass',
    summary,
    compared: [
      { label: 'File type', value: fmt.label, source: 'calculation' },
      { label: 'File signature', value: fmt.signature, source: 'calculation' },
      { label: 'Size', value: kb(buffer.length), source: 'calculation' },
    ],
  });
}

/** DOC-02: the file opens and its structure is intact. Returns the opened document, or null. */
async function openDocument(run, buffer, fmt, part) {
  const title = 'File opens';
  if (fmt.format === 'pdf') {
    const rule = 'The PDF must open without errors and must not be password-protected.';
    try {
      const extraction = await extractPdfText(buffer);
      run.source.pages = extraction.pageCount;
      return {
        doc: { extraction },
        check: check({ id: 'DOC-02', title, rule, outcome: 'pass', summary: `Opened ${extraction.pageCount} page(s). SHA-256 fingerprint ${run.source.sha256.slice(0, 12)}… recorded for the audit trail.`, compared: [{ label: 'Pages', value: String(extraction.pageCount), source: 'calculation' }] }),
      };
    } catch (err) {
      return { doc: null, check: check({ id: 'DOC-02', title, rule, outcome: 'review', summary: err.message }) };
    }
  }
  if (fmt.format === 'image') {
    const rule = 'The image must open and report its size. Phone photos are turned upright using their camera orientation tag.';
    try {
      const info = imageInfo(buffer);
      run.source.pages = 1;
      return {
        doc: { info },
        check: check({
          id: 'DOC-02',
          title,
          rule,
          outcome: 'pass',
          summary: `Opened a ${info.width} × ${info.height} px ${info.type === 'jpeg' ? 'JPEG' : 'PNG'} image (camera orientation: ${ORIENTATION_TEXT[info.orientation] || 'unknown'}). SHA-256 fingerprint ${run.source.sha256.slice(0, 12)}… recorded for the audit trail.`,
          compared: [
            { label: 'Image size', value: `${info.width} × ${info.height} px`, source: 'calculation' },
            { label: 'Camera orientation tag', value: `${info.orientation} (${ORIENTATION_TEXT[info.orientation] || 'unknown'})`, source: 'calculation' },
          ],
        }),
      };
    } catch (err) {
      return { doc: null, check: check({ id: 'DOC-02', title, rule, outcome: 'review', summary: `The image could not be opened: ${err.message}` }) };
    }
  }
  if (fmt.format === 'edi') {
    const ic = part.interchange;
    const errors = [...ic.errors, ...part.tx.errors];
    const isa13 = ic.isa ? ic.isa.elements[13].trim() : null;
    const gs06 = ic.gs ? ic.gs.elements[6].trim() : null;
    return {
      doc: {},
      check: check({
        id: 'DOC-02',
        title,
        rule: 'The EDI envelope must be intact: ISA/IEA and GS/GE control numbers match, each count is right, and ST/SE match with the correct segment count. Problems are reported, not repaired.',
        outcome: errors.length ? 'review' : 'pass',
        summary: errors.length
          ? `The EDI structure has ${errors.length} problem(s), so the file may be incomplete or altered: ${errors.join(' ')} Values were still read from their elements, but a person must confirm the file.`
          : `Envelope checks pass: interchange ${isa13}, group ${gs06}, transaction ${part.tx.control} with ${part.tx.segments.length} segments.${ic.usage === 'T' ? ' The interchange is marked as test data (ISA15 = T).' : ''}`,
        compared: [
          { label: 'Interchange control (ISA13 / IEA02)', value: ic.isa ? `${isa13} / ${ic.iea ? ic.iea.elements[2].trim() : 'missing'}` : 'no ISA', source: 'calculation' },
          { label: 'Group control (GS06 / GE02)', value: ic.gs ? `${gs06}` : 'no GS', source: 'calculation' },
          { label: 'Transaction (ST02 / SE02)', value: part.tx.control || 'blank', source: 'calculation' },
          { label: 'Segments in transaction', value: String(part.tx.segments.length), source: 'calculation' },
          ...(ic.usage ? [{ label: 'Usage indicator (ISA15)', value: ic.usage === 'T' ? 'T (test data)' : ic.usage === 'P' ? 'P (production)' : ic.usage, source: 'calculation' }] : []),
        ],
      }),
    };
  }
  // CSV / Excel statement: already read and split when it was uploaded.
  const st = part.stmt;
  const used = st.columns.filter((c) => c.role !== 'ignored').length;
  return {
    doc: {},
    check: check({
      id: 'DOC-02',
      title,
      rule: 'The statement must have a header row (in the first 10 rows) with at least an invoice number column and a total column.',
      outcome: 'pass',
      summary: `Read the ${fmt.format === 'xlsx' ? `Excel sheet "${st.sheetName}"` : `CSV (${st.delimiter === '\t' ? 'tab' : `"${st.delimiter}"`}-separated)`}: header in row ${st.headerRow}, ${st.columns.length} columns (${used} used), ${st.rows.length} invoice row(s).`,
      compared: [
        { label: 'Header row', value: String(st.headerRow), source: 'calculation' },
        { label: 'Columns used', value: `${used} of ${st.columns.length}`, source: 'calculation' },
        { label: 'Invoice rows', value: String(st.rows.length), source: 'calculation' },
      ],
    }),
  };
}

/** Stage 2: turns the opened file into fields + line items, with how it was read. */
async function readFields(buffer, fmt, part, opened, rules) {
  const ocrOn = rules.ocrEnabled !== false;
  if (fmt.format === 'pdf') {
    let extraction = opened.extraction;
    if (extraction.textChars >= 20) {
      return { extraction, parsed: parseInvoice(extraction, rules), read: { format: 'pdf', method: 'text', ocr: null }, method: 'PDF text layer read with pdf.js, parsed with deterministic label and table rules (no OCR, no AI guessing).' };
    }
    if (!ocrOn) return emptyRead(extraction, { format: 'pdf', method: 'text', ocr: null, ocrSkipped: 'OCR is turned off in the rules' }, 'The PDF has no text layer and OCR is turned off in the rules, so nothing was read.', rules);
    try {
      const scanned = await ocrScannedPdf(buffer);
      const notes = [];
      if (scanned.ocr.pagesSkipped) notes.push(`OCR read the first ${scanned.pagesParsed} of ${scanned.pageCount} pages.`);
      const res = withOcr(scanned, rules, { format: 'pdf', source: scanned.ocr.source });
      res.notes = notes;
      res.method = `The PDF has no text layer, so ${scanned.ocr.source} ${scanned.ocr.pagesWithImages > 1 ? 'were' : 'was'} read with OCR (${OCR_ENGINE}) and parsed with the same deterministic label and table rules. Each OCR value keeps its word confidence and is sent to a person to confirm.`;
      return res;
    } catch (err) {
      return emptyRead(extraction, { format: 'pdf', method: 'text', ocr: null, ocrSkipped: `OCR could not read it (${err.message})` }, 'OCR failed on the scanned PDF, so nothing was read.', rules);
    }
  }
  if (fmt.format === 'image') {
    const blank = { pageCount: 1, pagesParsed: 1, pages: [], textChars: 0, rotatedIgnored: 0 };
    if (!ocrOn) return emptyRead(blank, { format: 'image', method: 'none', ocr: null, ocrSkipped: 'OCR is turned off in the rules' }, 'This is a photo or scan and OCR is turned off in the rules, so nothing was read.', rules);
    const ex = await ocrImage(buffer, opened.info);
    const res = withOcr(ex, rules, { format: 'image', source: 'the photo' });
    res.method = `Photo read with OCR (${OCR_ENGINE}; camera orientation applied, skew corrected), then parsed with the same deterministic label and table rules as PDFs. Each OCR value keeps its word confidence and is sent to a person to confirm.`;
    return res;
  }
  if (fmt.format === 'edi') {
    const tx = part.tx;
    const parsed = parseEdi210(tx, rules);
    const ic = part.interchange;
    const keep = new Set(['ISA', 'GS', 'GE', 'IEA']);
    const segments = [...ic.segments.filter((s) => keep.has(s.id) && s.n < tx.start), ...tx.segments, ...ic.segments.filter((s) => keep.has(s.id) && s.n > tx.end)].map((s) => ({ n: s.n, id: s.id, text: s.text }));
    return {
      extraction: { pageCount: 1, pagesParsed: 1, pages: [], textChars: tx.segments.reduce((n, s) => n + s.text.length, 0) },
      parsed,
      read: { format: 'edi', method: 'edi', ocr: null, part: partLabel(part) },
      notes: ic.notes,
      method: 'X12 EDI 210 transaction set read element by element (B3, C3, ITD, N9, G62, N1/N3/N4, LX/L5/L0/L1, L3). No OCR and no text search: each value comes from a named element.',
      document: { kind: 'edi', segments, range: [tx.start, tx.end], index: tx.index, count: ic.transactions.length, control: tx.control, separator: typeof ic.separators.element === 'string' ? ic.separators.element : '*' },
    };
  }
  const st = part.stmt;
  const parsed = parseStatementRow(st, part.row, rules);
  const cells = st.columns.map((c) => ({ col: c.col, header: c.header, role: c.role, field: c.field || null, text: cellShown(part.row.cells[c.index]) }));
  return {
    extraction: { pageCount: 1, pagesParsed: 1, pages: [], textChars: cells.reduce((n, c) => n + c.text.length, 0) },
    parsed,
    read: { format: fmt.format, method: 'statement', ocr: null, part: partLabel(part) },
    notes: st.notes,
    method: `${fmt.format === 'xlsx' ? 'Excel' : 'CSV'} statement row mapped by its column headers. Each value comes from one cell (Excel dates from date-formatted cells); columns that could not be mapped are listed, not guessed.`,
    document: { kind: 'table', format: fmt.format, sheetName: st.sheetName, headerRow: st.headerRow, rowNumber: part.row.rowNumber, index: part.index, count: st.rows.length, cells },
  };
}

function withOcr(extraction, rules, { format, source }) {
  const parsed = applyOcr(parseInvoice(extraction, rules), extraction.ocr, rules);
  const o = extraction.ocr;
  return {
    extraction,
    parsed,
    read: { format, method: 'ocr', ocr: { words: o.words, chars: o.chars, meanConfidence: o.meanConfidence, source, noImages: o.pagesWithImages === 0 } },
    ocr: { engine: o.engine, source, words: o.words, meanConfidence: o.meanConfidence, skewDegrees: o.skewDegrees },
  };
}

function emptyRead(extraction, read, note, rules) {
  return { extraction: { ...extraction, textChars: extraction.textChars || 0 }, parsed: parseInvoice({ ...extraction, pages: extraction.pages || [] }, rules), read, notes: [note], method: note };
}

function readAsText(read, format) {
  if (!read) return format && format !== 'pdf' ? 'the file' : "the PDF's text";
  if (read.method === 'ocr') return format === 'image' ? 'the photo with OCR' : 'the scanned PDF with OCR';
  if (read.method === 'edi') return 'the EDI 210 data';
  if (read.method === 'statement') return 'the statement row';
  return format === 'image' ? 'the photo' : "the PDF's text";
}

function sourceLabel(source) {
  if (source.kind === 'demo') return `demo scenario "${source.demoTitle || source.demoId}"${source.sessionId ? ` (isolated demo session ${source.sessionId}${source.sessionPart ? `, ${source.sessionPart}` : ''})` : ''}`;
  if (source.kind === 'seed') return 'seeded demo history (loaded at startup)';
  return 'file upload';
}

function countOutcomes(checks) {
  const c = { pass: 0, review: 0, block: 0, info: 0, not_evaluated: 0 };
  for (const x of checks) c[x.outcome] = (c[x.outcome] || 0) + 1;
  return c;
}

const PREFERRED_SUMMARY = { received: ['DOC-02'], extracted: ['EXT-02'], vendor: ['VEN-01'], duplicate: ['DUP-01'], po: ['PO-01'], amounts: ['AMT-05', 'AMT-02'] };

function stageSummary(key, checks) {
  const blocks = checks.filter((c) => c.outcome === 'block');
  if (blocks.length) return blocks.map((c) => c.summary).join(' ');
  const reviews = checks.filter((c) => c.outcome === 'review');
  if (reviews.length) return reviews.map((c) => c.summary).join(' ');
  for (const id of PREFERRED_SUMMARY[key] || []) {
    const c = checks.find((x) => x.id === id && x.outcome !== 'not_evaluated');
    if (c) return c.summary;
  }
  return (checks[0] && checks[0].summary) || 'Done.';
}
