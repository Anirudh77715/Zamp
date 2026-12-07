// End-to-end check of every demo scenario through the real HTTP API.
// Starts its own server on a spare port with a throwaway data folder, so your demo history is untouched.
// Run: npm run verify

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDemoInvoices } from '../src/demo/catalog.js';
import { renderInvoicePdf } from '../src/demo/invoicePdf.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 5199;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps4-verify-'));

const child = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, STAGE_DELAY_MS: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => (serverLog += d));
child.stderr.on('data', (d) => (serverLog += d));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function api(method, url, body, headers = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: body && !(body instanceof Uint8Array) ? { 'Content-Type': 'application/json', ...headers } : headers,
    // A string is sent as it is (to test malformed JSON); an object is serialized.
    body: body instanceof Uint8Array || typeof body === 'string' ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json, text };
}

// OCR runs (photo, scan) take a few seconds each, so the wait is long; text, EDI and statement runs finish at once.
async function waitFor(id, ms = 180000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const r = await api('GET', `/api/runs/${id}`);
    if (r.json && r.json.run && r.json.run.status !== 'processing') return r.json.run;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  throw new Error(`Run ${id} did not finish`);
}

const outcomeOf = (run, id) => (run.checks.find((c) => c.id === id) || {}).outcome;
const checkOf = (run, id) => run.checks.find((c) => c.id === id) || {};
const pdfUpload = (buf, name) => api('POST', '/api/runs', new Uint8Array(buf), { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(name) });
const fileUpload = (buf, name) => api('POST', '/api/runs', new Uint8Array(buf), { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) });
const CHECK_COUNT = 35;
const demoFile = (name) => fs.readFileSync(path.join(ROOT, 'demo-invoices', name));
const act = (id, action, reason, extra = {}) => api('POST', `/api/runs/${id}/actions`, { action, reason, reviewer: 'Verify reviewer', ...extra });

try {
  for (let i = 0; i < 100; i++) {
    try {
      const h = await api('GET', '/api/health');
      if (h.status === 200) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  console.log('\nSeeded history');
  const list0 = (await api('GET', '/api/runs')).json.runs;
  check('server seeds one earlier run (HVD-77120 original)', list0.length === 1 && list0[0].invoiceNumber === 'HVD-77120', `runs=${list0.length}`);
  check('seed run approved', list0[0] && list0[0].decision.outcome === 'approved', list0[0] && list0[0].decision.label);
  const seedId = list0[0] && list0[0].id;

  console.log('\n1. Happy path');
  let r = await api('POST', '/api/runs', { demoId: 'happy-path' });
  check('accepted (202)', r.status === 202, `status=${r.status}`);
  let run = await waitFor(r.json.id);
  check('outcome = Approved for payment', run.decision.outcome === 'approved', run.decision.label);
  check('all 7 stages finished', run.stages.every((s) => ['pass', 'review', 'block', 'skipped'].includes(s.status)));
  check(`all ${CHECK_COUNT} checks recorded, EXT-05 passes for a text PDF`, run.checks.length === CHECK_COUNT && outcomeOf(run, 'EXT-05') === 'pass' && run.source.format === 'pdf', `${run.checks.length} checks`);
  check('PO tolerance shows +$3.70 within $65.55', /\+\$3\.70/.test(run.checks.find((c) => c.id === 'AMT-05').calculation.join(' ')) && /\$65\.55/.test(run.checks.find((c) => c.id === 'AMT-05').calculation.join(' ')));
  check('detention treated as accessorial, not in PO comparison', run.lineItems.find((l) => l.category === 'detention' && l.comparedToPo === false));
  check('fresh generated invoice number, read back with evidence', /^PLT-7\d{4}$/.test(run.extraction.fields.invoiceNumber.value) && run.extraction.fields.invoiceNumber.evidence.bbox.length === 4, run.extraction.fields.invoiceNumber.value);
  check('runs in an isolated demo session', /^DS-\d{4}$/.test(run.source.sessionId || ''), run.source.sessionId);
  check('BAL-01 passes (no other runs on the PO in this session)', outcomeOf(run, 'BAL-01') === 'pass' && run.matches.poBalance.reason === 'no_other_runs');
  check('detention kept out of the PO balance ($3,281.20 PO-covered)', run.matches.poBalance.current === 328120);
  check('explanation says no payment made', /no payment has been made/i.test(run.explanation.headline));
  const fiHappy = run.matches.fuelIndex;
  check('pickup date read from the shipment block (11/18/2026)', run.extraction.fields.pickupDate.value === '2026-11-18' && run.extraction.fields.pickupDate.evidence.bbox.length === 4);
  check('FSC-01 passes: EIA week 11/16 $5.937 -> table 15.0%, billed 15.13% (+$3.70, within 0.25 pts)', outcomeOf(run, 'FSC-01') === 'pass' && fiHappy.week === '2026-11-16' && fiHappy.price === 5.937 && fiHappy.tableBp === 1500 && fiHappy.billedBp === 1513 && fiHappy.overTableCents === 370, fiHappy && JSON.stringify({ week: fiHappy.week, price: fiHappy.price, tableBp: fiHappy.tableBp }));
  check('EIA value cited as public reference data, with snapshot release date, in the audit trail', checkOf(run, 'FSC-01').compared.some((x) => x.source === 'reference') && run.audit.some((a) => a.type === 'reference_data' && /week of 11\/16\/2026 = \$5\.937/.test(a.message) && a.details.releaseDate === '2026-12-01'));
  const AUD = ['AUD-01', 'AUD-02', 'AUD-03', 'AUD-04', 'AUD-05'];
  check('carrier audit passes: RC-88412 linehaul, BOL ship date 11/18, signed POD, 1.5 h detention on the POD times', AUD.every((id) => outcomeOf(run, id) === 'pass') && run.matches.loadAudit.loadRef === 'LD-88412' && run.matches.loadAudit.accessorials.length === 1 && run.matches.loadAudit.accessorials[0].documentedQty === 1.5, AUD.map((id) => `${id}:${outcomeOf(run, id)}`).join(' '));
  check('load documents cited as their own source and recorded in the audit trail', checkOf(run, 'AUD-01').compared.some((x) => x.source === 'documents') && run.audit.some((a) => a.type === 'load_documents' && /LD-88412/.test(a.message) && /found no problems/.test(a.message)));
  check('carrier audit named in the explanation', /Carrier audit: Load LD-88412 is in the TMS/.test(run.explanation.steps.find((x) => x.stage === 'amounts').text));
  const happyId = run.id;

  console.log('\n2. Duplicate');
  r = await api('POST', '/api/runs', { demoId: 'duplicate' });
  run = await waitFor(r.json.id);
  check('outcome = Rejected / blocked', run.decision.outcome === 'blocked', run.decision.label);
  check('DUP-01 blocks', outcomeOf(run, 'DUP-01') === 'block');
  check('links to the earlier (seed) run', run.matches.duplicateOf === seedId && run.checks.find((c) => c.id === 'DUP-01').links.some((l) => l.runId === seedId), `duplicateOf=${run.matches.duplicateOf}`);

  console.log('\n3. Amount mismatch');
  r = await api('POST', '/api/runs', { demoId: 'amount-mismatch' });
  run = await waitFor(r.json.id);
  check('outcome = Needs human review', run.decision.outcome === 'review', run.decision.label);
  check('AMT-05 is the reason', run.decision.reasons.includes('AMT-05'), run.decision.reasons.join(','));
  const amt = run.matches.poComparison;
  check('exact difference +$399.00 vs PO $4,446.00', amt && amt.variance === 39900 && amt.poAmount === 444600, amt && `variance=${amt.variance}`);
  check('allowed $88.92, over by $310.08', amt && amt.allowed === 8892 && /\$310\.08/.test(run.checks.find((c) => c.id === 'AMT-05').summary));
  const laMis = run.matches.loadAudit;
  check('AUD-02 also flags it: $350.00 above signed RC-90155 + $49.00 fuel on top', outcomeOf(run, 'AUD-02') === 'review' && laMis.rateConfirmation.overCents === 35000 && laMis.rateConfirmation.fuelImpactCents === 4900 && /\$399\.00 above the agreed terms/.test(checkOf(run, 'AUD-02').summary), checkOf(run, 'AUD-02').summary);

  console.log('\n4. Missing / unclear info');
  r = await api('POST', '/api/runs', { demoId: 'missing-info' });
  run = await waitFor(r.json.id);
  check('outcome = Needs human review', run.decision.outcome === 'review', run.decision.label);
  check('invoice number reported missing (not invented)', run.extraction.fields.invoiceNumber.status === 'missing' && run.extraction.fields.invoiceNumber.value === null);
  check('PO number marked uncertain', run.extraction.fields.poNumber.status === 'uncertain');
  check('no PO auto-selected; 2 candidates listed', run.matches.po === null && run.matches.poCandidates.length === 2, run.matches.poCandidates.map((p) => p.poNumber).join(','));
  check('PO tolerance not evaluated (no guess)', outcomeOf(run, 'AMT-05') === 'not_evaluated');
  check('FSC-01 not evaluated: only a delivery date is printed, and the invoice date is not used instead', outcomeOf(run, 'FSC-01') === 'not_evaluated' && run.matches.fuelIndex.reason === 'no_pickup_date' && /invoice date is not used/.test(checkOf(run, 'FSC-01').summary));
  check('duplicate check flagged as incomplete', outcomeOf(run, 'DUP-01') === 'review');
  check('AUD-01 review: blank load number, so no documents are pulled and AUD-02..05 are not evaluated (nothing guessed)', outcomeOf(run, 'AUD-01') === 'review' && run.matches.loadAudit.reason === 'no_load_ref' && ['AUD-02', 'AUD-03', 'AUD-04', 'AUD-05'].every((id) => outcomeOf(run, id) === 'not_evaluated'));

  console.log('\n5. Bonus: vendor on hold');
  r = await api('POST', '/api/runs', { demoId: 'vendor-on-hold' });
  run = await waitFor(r.json.id);
  check('outcome = Rejected / blocked by VEN-03', run.decision.outcome === 'blocked' && run.decision.reasons.includes('VEN-03'), run.decision.reasons.join(','));

  console.log('\n6. Happy path replay (isolated session, new invoice number)');
  const happy1 = await waitFor(happyId);
  r = await api('POST', '/api/runs', { demoId: 'happy-path' });
  run = await waitFor(r.json.id);
  check('replay approved again', run.decision.outcome === 'approved', run.decision.reasons.join(','));
  check('different invoice number and session than the first run', run.summary.invoiceNumber !== happy1.summary.invoiceNumber && run.source.sessionId !== happy1.source.sessionId, `${happy1.summary.invoiceNumber} → ${run.summary.invoiceNumber}`);
  check('not counted against the first run\'s PO balance', outcomeOf(run, 'BAL-01') === 'pass' && run.matches.poBalance.consumed.length === 0);
  const replayId = run.id;

  console.log('\n6b. Logistics scenarios');
  r = await api('POST', '/api/runs', { demoId: 'fuel-within-tolerance' });
  run = await waitFor(r.json.id);
  check('fuel slightly over PO -> Approved', run.decision.outcome === 'approved', run.decision.reasons.join(','));
  check('fuel variance +$18.60 within $29.26', run.matches.poComparison.variance === 1860 && run.matches.poComparison.allowed === 2926);
  check('FSC-01: pickup 11/03 -> EIA $6.292 -> Harborview table 19.5% = $241.80 exactly', outcomeOf(run, 'FSC-01') === 'pass' && run.matches.fuelIndex.price === 6.292 && run.matches.fuelIndex.tableBp === 1950 && run.matches.fuelIndex.overTableCents === 0);
  r = await api('POST', '/api/runs', { demoId: 'detention-within-schedule' });
  run = await waitFor(r.json.id);
  check('detention on contract -> Approved', run.decision.outcome === 'approved', run.decision.reasons.join(','));
  check('detention checked by ACC-01, not compared to the PO', outcomeOf(run, 'ACC-01') === 'pass' && run.lineItems.some((l) => l.category === 'detention' && !l.comparedToPo));
  check('BAL-01 uses freight + fuel only ($2,736.00)', run.matches.poBalance.current === 273600);
  check("FSC-01 passes at Summit's 14% table rate (week of 11/16)", outcomeOf(run, 'FSC-01') === 'pass' && run.matches.fuelIndex.tableBp === 1400);
  r = await api('POST', '/api/runs', { demoId: 'fuel-above-index' });
  run = await waitFor(r.json.id);
  const fiOver = run.matches.fuelIndex;
  check('fuel above diesel index -> Needs human review by FSC-01 only', run.decision.outcome === 'review' && run.decision.reasons.join() === 'FSC-01', run.decision.reasons.join(','));
  check('invoice matches the PO exactly (AMT-05 pass)', outcomeOf(run, 'AMT-05') === 'pass' && run.matches.poComparison.variance === 0);
  check('EIA week 11/30 $5.474 -> table 9.5% = $199.50; billed $294.00 is $94.50 over', fiOver.week === '2026-11-30' && fiOver.price === 5.474 && fiOver.bands === -9 && fiOver.tableBp === 950 && fiOver.tableCents === 19950 && fiOver.overTableCents === 9450 && /\$94\.50 above the table/.test(checkOf(run, 'FSC-01').summary));
  check('explanation names the fuel flag', /fuel surcharge above the diesel-index table/.test(run.explanation.headline), run.explanation.headline);
  r = await api('POST', '/api/runs', { demoId: 'split-po-overrun' });
  check('split PO creates two runs in one session', r.json.ids && r.json.ids.length === 2 && /^DS-/.test(r.json.sessionId), (r.json.ids || []).join(','));
  const split1 = await waitFor(r.json.ids[0]);
  const split2 = await waitFor(r.json.ids[1]);
  check('part 1 ($1,611.00) approved', split1.decision.outcome === 'approved' && split1.matches.poBalance.current === 161100);
  check('part 2 ($1,842.00) -> Needs human review by BAL-01', split2.decision.outcome === 'review' && split2.decision.reasons.join() === 'BAL-01', split2.decision.reasons.join(','));
  const pb = split2.matches.poBalance;
  check('overage $175.50, $109.95 beyond the $65.55 tolerance', pb && pb.overPo === 17550 && pb.overLimit === 10995 && pb.allowance === 6555);
  check('earlier part shown with run link', pb && pb.consumed.length === 1 && pb.consumed[0].runId === split1.id && checkOf(split2, 'BAL-01').links.some((l) => l.runId === split1.id));
  check('each detention ($112.50) on the contract checks, not the PO', checkOf(split2, 'ACC-01').outcome === 'pass' && pb.current === 184200);
  check('split parts pass FSC-01 (15.07% and 15.13% vs 15.0%)', outcomeOf(split1, 'FSC-01') === 'pass' && outcomeOf(split2, 'FSC-01') === 'pass' && split1.matches.fuelIndex.billedBp === 1507 && split2.matches.fuelIndex.billedBp === 1513);
  check('BAL-01 in the explanation and audit trail', /PO charges on PO-2026-04817/.test(split2.explanation.steps.find((x) => x.stage === 'amounts').text) && split2.audit.some((a) => a.type === 'po_balance' && /BAL-01, review/.test(a.message)));
  const split2Id = split2.id;

  console.log('\n6c. Carrier audit scenarios (load documents)');
  r = await api('POST', '/api/runs', { demoId: 'rate-con-overbill' });
  run = await waitFor(r.json.id);
  check('linehaul above the rate confirmation -> Needs human review by AUD-02 only', run.decision.outcome === 'review' && run.decision.reasons.join() === 'AUD-02', run.decision.reasons.join(','));
  check('under the PO (AMT-05 pass) and on the fuel table (FSC-01 pass): only the rate confirmation catches it', outcomeOf(run, 'AMT-05') === 'pass' && outcomeOf(run, 'FSC-01') === 'pass');
  check('$150.00 above RC-93118 ($1,700.00) + $18.75 fuel', run.matches.loadAudit.rateConfirmation.overCents === 15000 && run.matches.loadAudit.rateConfirmation.fuelImpactCents === 1875 && /\$168\.75 above the agreed terms/.test(checkOf(run, 'AUD-02').summary));
  check('explanation names the rate-confirmation flag', /linehaul above the rate confirmation/.test(run.explanation.headline), run.explanation.headline);
  r = await api('POST', '/api/runs', { demoId: 'detention-unsupported' });
  run = await waitFor(r.json.id);
  const det = run.matches.loadAudit.accessorials && run.matches.loadAudit.accessorials[0];
  check('detention beyond the POD times -> Needs human review by AUD-05 only (ACC-01 passes on the contract)', run.decision.outcome === 'review' && run.decision.reasons.join() === 'AUD-05' && outcomeOf(run, 'ACC-01') === 'pass', run.decision.reasons.join(','));
  check('POD 08:10-11:30 = 3 h 20 min, 2 h free -> 1.5 h billable; 3 h billed -> $120.00 not supported', det && det.dwellMin === 200 && det.freeHours === 2 && det.documentedQty === 1.5 && det.unsupportedCents === 12000 && run.matches.loadAudit.unsupportedCents === 12000, det && JSON.stringify({ dwell: det.dwellMin, doc: det.documentedQty, cents: det.unsupportedCents }));
  r = await api('POST', '/api/runs', { demoId: 'pickup-date-mismatch' });
  run = await waitFor(r.json.id);
  const bf = run.matches.loadAudit.bol;
  check('pickup date differs from the BOL -> Needs human review by AUD-03 only', run.decision.outcome === 'review' && run.decision.reasons.join() === 'AUD-03', run.decision.reasons.join(','));
  check('BOL ship date 11/24 -> EIA week 11/23 $5.695 -> 13.5% = $178.20, $79.20 less than billed', bf.match === false && bf.shipDate === '2026-11-24' && bf.fuel && bf.fuel.week === '2026-11-23' && bf.fuel.price === 5.695 && bf.fuel.tableBp === 1350 && bf.fuel.tableCents === 17820 && bf.fuel.diffCents === 7920, JSON.stringify(bf));
  r = await api('POST', '/api/runs', { demoId: 'pod-exception' });
  run = await waitFor(r.json.id);
  check('POD exception -> Needs human review by AUD-04 only', run.decision.outcome === 'review' && run.decision.reasons.join() === 'AUD-04', run.decision.reasons.join(','));
  check('POD shows 22 of 24 pallets and the refusal note', /22 of 24 pallets delivered; 2 of 24 pallets refused/.test(checkOf(run, 'AUD-04').summary) && checkOf(run, 'AUD-04').flagLabel === 'delivery exception on the POD');

  console.log('\n7. Uploads and errors');
  const scanned = new Uint8Array(fs.readFileSync(path.join(ROOT, 'demo-invoices', 'edge_scanned-no-text-layer.pdf')));
  r = await api('POST', '/api/runs', scanned, { 'Content-Type': 'application/pdf', 'X-File-Name': 'scan.pdf' });
  run = await waitFor(r.json.id);
  check('PDF with no text and no page image -> Needs human review (EXT-01: nothing to OCR)', run.decision.outcome === 'review' && outcomeOf(run, 'EXT-01') === 'review' && /no page image/i.test(checkOf(run, 'EXT-01').summary), checkOf(run, 'EXT-01').summary);
  check('later stages skipped, not guessed', run.stages.filter((s) => s.status === 'skipped').length === 4);

  r = await pdfUpload(demoFile('SCC-2026-1184_summit-cold-chain_over-po.pdf'), 'summit.pdf');
  run = await waitFor(r.json.id);
  check('upload of the sample mismatch file -> review (AMT-05)', run.decision.outcome === 'review' && run.decision.reasons.includes('AMT-05') && !run.source.sessionId);
  r = await pdfUpload(demoFile('SCC-2026-1184_summit-cold-chain_over-po.pdf'), 'summit copy.pdf');
  run = await waitFor(r.json.id);
  check('re-upload of same file blocked by DUP-01 + DUP-02', outcomeOf(run, 'DUP-01') === 'block' && outcomeOf(run, 'DUP-02') === 'block');
  const genPdf = await fetch(`${BASE}/api/runs/${replayId}/pdf`).then((x) => x.arrayBuffer());
  r = await pdfUpload(Buffer.from(genPdf), 'downloaded-demo.pdf');
  run = await waitFor(r.json.id);
  check('uploading a generated demo invoice is still caught as a duplicate', run.decision.outcome === 'blocked' && run.matches.duplicateOf === replayId, run.matches.duplicateOf);

  r = await api('POST', '/api/runs', new TextEncoder().encode('hello there, this is not an invoice'), { 'Content-Type': 'application/pdf', 'X-File-Name': 'notes.txt' });
  check('plain text file refused with a clear message (415 or 422, no run)', [415, 422].includes(r.status) && /EDI 210|CSV|statement/.test(r.json.error.message), r.json && `${r.status} ${r.json.error.message}`);
  r = await fileUpload(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(40)]), 'IMG_0412.HEIC');
  check('HEIC photo rejected with a "save as JPEG" message (415)', r.status === 415 && /HEIC/.test(r.json.error.message) && /JPEG/.test(r.json.error.message), r.json && r.json.error.message);
  r = await fileUpload(Buffer.from('GIF89a' + '\0'.repeat(20)), 'scan.gif');
  check('GIF rejected (415)', r.status === 415 && /GIF/.test(r.json.error.message));
  r = await api('POST', '/api/runs', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]), { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent('Rechnung-€-äöü.png') });
  run = r.status === 202 ? await waitFor(r.json.id) : null;
  check('damaged PNG accepted as a photo, recorded as Needs human review (DOC-02), nothing read', run && run.source.format === 'image' && run.decision.outcome === 'review' && outcomeOf(run, 'DOC-02') === 'review', run ? checkOf(run, 'DOC-02').summary : `status ${r.status}`);
  const dl = run ? await fetch(`${BASE}/api/runs/${run.id}/file`) : null;
  const cd = dl ? dl.headers.get('content-disposition') || '' : '';
  check('original file with a non-ASCII name downloads (ASCII fallback + UTF-8 filename*)', dl && dl.status === 200 && /filename="Rechnung-_-___\.png"/.test(cd) && cd.includes(`filename*=UTF-8''${encodeURIComponent('Rechnung-€-äöü.png')}`), cd);

  r = await api('POST', '/api/runs', new Uint8Array([]), { 'Content-Type': 'application/pdf' });
  check('empty upload rejected (400)', r.status === 400);
  r = await api('POST', '/api/runs', new TextEncoder().encode('%PDF-1.7\n this is broken garbage'), { 'Content-Type': 'application/pdf', 'X-File-Name': 'broken.pdf' });
  run = await waitFor(r.json.id);
  check('damaged PDF -> run recorded as Needs human review', run.decision.outcome === 'review' && outcomeOf(run, 'DOC-02') === 'review', run.checks.find((c) => c.id === 'DOC-02').summary);

  console.log('\n7a. Server hardening');
  const raw = (p, init) => fetch(BASE + p, init);
  let h = await raw('/demo-invoices/%2e%2e%2fserver.js');
  check('path traversal out of a static folder is refused (403)', h.status === 403, `status ${h.status}`);
  h = await raw('/demo-invoices/%E0%A4%A');
  check('malformed %-encoding in a path -> 400, not a server error', h.status === 400, `status ${h.status}`);
  h = await raw('/');
  const csp = h.headers.get('content-security-policy') || '';
  check("page sent with a Content-Security-Policy (scripts from this server + the import map's hash only) and nosniff", /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/.test(csp) && /object-src 'none'/.test(csp) && h.headers.get('x-content-type-options') === 'nosniff' && h.headers.get('referrer-policy') === 'no-referrer', csp.slice(0, 80));
  r = await api('POST', '/api/runs', 'null');
  const r2b = await api('POST', '/api/runs', '[1,2]');
  check('a JSON body that is not an object -> 400', r.status === 400 && r2b.status === 400 && r.json.error.code === 'bad_json', `${r.status}/${r2b.status}`);
  r = await api('PUT', '/api/rules', '{"tolerancePct": 3,');
  check('broken JSON -> 400 with a clear message', r.status === 400 && /not valid JSON/.test(r.json.error.message));
  r = await fileUpload(Buffer.alloc(15 * 1024 * 1024 + 1), 'huge.pdf');
  check('an upload over 15 MB is refused before it is read (413)', r.status === 413 && /15 MB/.test(r.json.error.message), r.json && r.json.error.message);
  r = await api('PUT', '/api/rules', { chargeCategories: [{ key: 'detention', comparedToPo: 'yes' }] });
  check('charge-category switches must be true or false', r.status === 400);

  console.log('\n7b. Cumulative PO balance in the main history (uploads)');
  r = await pdfUpload(demoFile('PLT-58301_prairie-line_split-po-part-1.pdf'), 'part1.pdf');
  const up1 = await waitFor(r.json.id);
  check('upload part 1 -> approved (legitimate partial)', up1.decision.outcome === 'approved' && up1.matches.poBalance.scope === 'main');
  r = await pdfUpload(demoFile('PLT-58302_prairie-line_split-po-part-2.pdf'), 'part2.pdf');
  const up2 = await waitFor(r.json.id);
  check('upload part 2 -> review, $175.50 over, linked to part 1', up2.decision.outcome === 'review' && up2.matches.poBalance.overPo === 17550 && up2.matches.poBalance.consumed[0].runId === up1.id);
  check('session runs are not counted in the main history', up2.matches.poBalance.consumed.length === 1);
  r = await act(up1.id, 'reject', 'Vendor is re-billing this leg.');
  check('reviewer rejects part 1', r.status === 200 && r.json.run.currentStatus === 'rejected');
  let pos = (await api('GET', `/api/runs/${up2.id}/po-position`)).json.position;
  check('rejected run no longer uses PO balance (live position)', pos.approvedTotal === 0 && pos.notCounted.some((e) => e.runId === up1.id) && pos.outcome === 'pass');
  const [g1] = buildDemoInvoices('split-po-overrun', { allocate: () => 'PLT-99901', date: '12/03/2026', sessionId: 'VERIFY' });
  r = await pdfUpload(await renderInvoicePdf(g1.spec), 'PLT-99901.pdf');
  const up3 = await waitFor(r.json.id);
  check('new partial that fits alone but not with pending part 2 -> review (pending exposure)', up3.decision.outcome === 'review' && up3.matches.poBalance.reason === 'pending_overcommit' && up3.matches.poBalance.pending.some((e) => e.runId === up2.id), up3.matches.poBalance.reason);
  r = await act(up2.id, 'approve', 'PO amendment on file for the extra leg (verify).');
  const ov = r.json.run;
  const ovEntry = ov.audit.filter((a) => a.type === 'reviewer_action').pop();
  check('reviewer override approves part 2', r.status === 200 && ov.currentStatus === 'approved');
  check('override keeps BAL-01 and records reviewer, reason, time, status change', ovEntry.details.override && ovEntry.details.flagsPreserved.includes('BAL-01') && ovEntry.details.reviewer === 'Verify reviewer' && /PO amendment/.test(ovEntry.details.reason) && ovEntry.details.at && ovEntry.details.previousStatus === 'review' && ovEntry.details.resultingStatus === 'approved');
  check('override audit shows the PO effect', ovEntry.details.poPosition && ovEntry.details.poPosition.approvedAfter === 184200 && /PO-2026-04817 after this approval/.test(ovEntry.message));
  check('system decision still shows the flag', ov.decision.outcome === 'review' && ov.decision.reasons.includes('BAL-01'));
  r = await pdfUpload(demoFile('PLT-58302_prairie-line_split-po-part-2.pdf'), 'part2-again.pdf');
  const up4 = await waitFor(r.json.id);
  check('resubmitted part 2 blocked as duplicate; BAL-01 not counted twice', up4.decision.outcome === 'blocked' && outcomeOf(up4, 'BAL-01') === 'not_evaluated' && /not counted twice/.test(checkOf(up4, 'BAL-01').summary));
  pos = (await api('GET', `/api/runs/${up3.id}/po-position`)).json.position;
  check('ledger counts part 2 once (approved) and lists the rejected and duplicate runs as not counted', pos.consumed.length === 1 && pos.consumed[0].runId === up2.id && pos.notCounted.some((e) => e.runId === up4.id) && pos.notCounted.some((e) => e.runId === up1.id));
  const ref = (await api('GET', '/api/reference')).json;
  const p17 = ref.poPositions.find((p) => p.poNumber === 'PO-2026-04817');
  check('Sample data PO positions show main-history balance', p17 && p17.approvedTotal === 184200 && p17.approvedRuns[0].runId === up2.id);
  check('reference API serves the fictional TMS load records', Array.isArray(ref.loads) && ref.loads.length >= 11 && ref.loads.some((l) => l.loadRef === 'LD-93460' && l.pod.exceptions.length === 1));

  console.log('\n7c. Other formats: EDI 210, CSV and Excel statements');
  const batch = async (demoId) => {
    const res = await api('POST', '/api/runs', { demoId });
    const runs = [];
    for (const id of res.json.ids || [res.json.id]) runs.push(await waitFor(id));
    return { res, runs };
  };
  const reasons = (x) => x.decision.reasons.join(',');
  const fetchBytes = (id) => fetch(`${BASE}/api/runs/${id}/file`).then(async (x) => ({ type: x.headers.get('content-type'), buf: Buffer.from(await x.arrayBuffer()) }));
  let b = await batch('edi-210-batch');
  const [e1, e2] = b.runs;
  check('EDI 210 demo: one interchange -> 2 runs in one isolated session', b.res.status === 202 && b.runs.length === 2 && e1.source.sessionId && e1.source.sessionId === e2.source.sessionId && e1.source.format === 'edi', b.runs.map((x) => x.id).join(','));
  check('EDI invoice 1 (fuel within tolerance) -> Approved; invoice 2 -> Needs human review by AUD-03 only', e1.decision.outcome === 'approved' && e2.decision.outcome === 'review' && reasons(e2) === 'AUD-03', `${e1.decision.label} / ${reasons(e2)}`);
  check(`each EDI invoice runs all ${CHECK_COUNT} checks; EXT-05 passes (nothing read from an image)`, b.runs.every((x) => x.checks.length === CHECK_COUNT && outcomeOf(x, 'EXT-05') === 'pass'));
  const eInv = e1.extraction.fields.invoiceNumber;
  check('EDI values cite their segment and element (B302 invoice #, B307 total), at structured confidence', eInv.evidence.element === 'B302' && Number.isInteger(eInv.evidence.segment) && e1.extraction.fields.total.evidence.element === 'B307' && eInv.confidence >= 0.99 && e1.extraction.document.kind === 'edi', `${eInv.value} @ segment ${eInv.evidence.segment}`);
  check('invoice 2 records its place in the file and points at the stored file of invoice 1', e2.source.batch && e2.source.batch.index === 1 && e2.source.batch.count === 2 && e2.source.fileRunId === e1.id);
  const [f1, f2] = await Promise.all([fetchBytes(e1.id), fetchBytes(e2.id)]);
  check('the EDI file is stored once and served for both runs', f1.buf.length > 0 && f1.buf.equals(f2.buf) && f1.buf.toString('latin1', 0, 3) === 'ISA', `${f1.type}, ${f1.buf.length} bytes`);
  const e1Payload = (await api('GET', `/api/runs/${e1.id}`)).json.run;
  check('run page lists the other invoice from the same file', e1Payload.siblings.length === 1 && e1Payload.siblings[0].id === e2.id);

  b = await batch('csv-statement');
  check('CSV statement demo: 3 rows -> 3 runs: approved, AUD-02 (linehaul above rate con), AUD-04 (POD exception)', b.runs.length === 3 && b.runs[0].decision.outcome === 'approved' && reasons(b.runs[1]) === 'AUD-02' && reasons(b.runs[2]) === 'AUD-04', b.runs.map((x) => `${x.decision.outcome}:${reasons(x)}`).join(' '));
  const cInv = b.runs[0].extraction.fields.invoiceNumber;
  check('CSV values cite their cell (row, column, header)', cInv.evidence.row >= 2 && /^[A-Z]+$/.test(cInv.evidence.col) && cInv.evidence.header && b.runs[0].extraction.document.kind === 'table', `${cInv.evidence.col}${cInv.evidence.row} (${cInv.evidence.header})`);
  check('statement charges without qty/rate are kept as amounts, not filled in', b.runs[0].lineItems.some((l) => l.qty == null && l.rate == null && l.amount > 0));

  b = await batch('xlsx-statement');
  check('Excel statement demo: 3 rows -> approved, FSC-01 (fuel above index), AUD-05 (detention not on POD)', b.runs.length === 3 && b.runs[0].decision.outcome === 'approved' && reasons(b.runs[1]) === 'FSC-01' && reasons(b.runs[2]) === 'AUD-05', b.runs.map((x) => `${x.decision.outcome}:${reasons(x)}`).join(' '));
  const xDate = b.runs[0].extraction.fields.invoiceDate;
  check('Excel dates come from date-formatted cells, with the conversion noted', xDate.status === 'ok' && /^\d{4}-\d{2}-\d{2}$/.test(xDate.value) && xDate.evidence.col && b.runs[0].source.format === 'xlsx', `${xDate.value} (${xDate.note})`);

  r = await fileUpload(demoFile('HVD-79120_harborview_edi-210.edi'), 'HVD-79120_harborview_edi-210.edi');
  check('uploading the sample EDI file -> 202 with one run per invoice', r.status === 202 && r.json.ids && r.json.ids.length === 2 && r.json.format === 'edi', r.json && JSON.stringify(r.json));
  const upE = [];
  for (const id of r.json.ids || []) upE.push(await waitFor(id));
  check('uploaded EDI invoices processed in the main history (no demo session)', upE.length === 2 && upE.every((x) => !x.source.sessionId && x.checks.length === CHECK_COUNT));
  r = await fileUpload(demoFile('HVD-79120_harborview_edi-210.edi'), 'resent.edi');
  const dupE = [];
  for (const id of r.json.ids || []) dupE.push(await waitFor(id));
  check('re-sent EDI file: both invoices blocked as duplicates (DUP-01 and DUP-02 per transaction)', dupE.length === 2 && dupE.every((x) => x.decision.outcome === 'blocked' && outcomeOf(x, 'DUP-01') === 'block' && outcomeOf(x, 'DUP-02') === 'block'), dupE.map((x) => reasons(x)).join(' / '));
  r = await fileUpload(Buffer.from('ISA*00*          *00*          *ZZ*X              *ZZ*Y              *261201*0930*U*00401*000000001*0*T*>~GS*QM*X*Y*20261201*0930*1*X*004010~ST*214*0001~B10*1*2~SE*3*0001~GE*1*1~IEA*1*000000001~'), 'status.edi');
  check('EDI that is not a 210 (a 214 status message) rejected (415)', r.status === 415 && /210/.test(r.json.error.message), r.json && r.json.error.message);
  r = await fileUpload(Buffer.from('Name,Amount\nfoo,12\n'), 'list.csv');
  check('CSV without invoice # and total columns refused with a clear message (422), no run', r.status === 422 && r.json.error && !r.json.id, r.json && r.json.error && r.json.error.message);

  console.log('\n7d. Photos and scans (OCR)');
  r = await api('POST', '/api/runs', { demoId: 'photo-invoice' });
  run = await waitFor(r.json.id);
  const photoVals = run.extraction ? Object.values(run.extraction.fields).filter((f) => f.value != null) : [];
  check('phone photo read by OCR -> Needs human review, EXT-05 among the reasons', run.source.format === 'image' && run.extraction.ocr && run.decision.outcome === 'review' && run.decision.reasons.includes('EXT-05'), `${run.extraction.ocr && run.extraction.ocr.words} words, ${reasons(run)}`);
  check('every OCR value has evidence on the image; most carry OCR word confidence', photoVals.length >= 6 && photoVals.every((f) => f.evidence && f.evidence.bbox && f.evidence.bbox.length === 4) && photoVals.filter((f) => f.evidence.ocr && f.extra && f.extra.ocr).length >= 6, `${photoVals.length} values`);
  check('OCR invoice number read from the photo', run.extraction.fields.invoiceNumber.value === 'PLT-58460' || run.extraction.fields.invoiceNumber.status !== 'ok', run.extraction.fields.invoiceNumber.raw);
  const img = await fetchBytes(run.id);
  check('the original photo is served as JPEG', /image\/jpeg/.test(img.type) && img.buf[0] === 0xff && img.buf[1] === 0xd8);
  r = await api('POST', '/api/runs', { demoId: 'scanned-invoice' });
  run = await waitFor(r.json.id);
  check('scanned PDF (page image, no text layer) read by OCR -> Needs human review (EXT-05)', run.source.format === 'pdf' && run.extraction.ocr && /scan/i.test(run.extraction.ocr.source) && outcomeOf(run, 'EXT-05') === 'review' && run.decision.outcome === 'review', run.extraction.ocr && run.extraction.ocr.source);

  console.log('\n8. Reviewer actions + audit trail');
  const mismatchId = (await api('GET', '/api/runs')).json.runs.find((x) => x.invoiceNumber === 'SCC-2026-1184' && x.decision.outcome === 'review').id;
  r = await api('POST', `/api/runs/${mismatchId}/actions`, { action: 'approve', reason: '', reviewer: 'Demo reviewer' });
  check('reason is required', r.status === 400);
  r = await api('POST', `/api/runs/${mismatchId}/actions`, { action: 'request_info', reason: 'Ask carrier for the signed rate confirmation.', reviewer: 'Demo reviewer' });
  check('request info recorded', r.status === 200 && r.json.run.currentStatus === 'info_requested');
  const dupRunId = (await api('GET', '/api/runs')).json.runs.find((x) => x.invoiceNumber === 'HVD-77120' && x.decision.outcome === 'blocked').id;
  r = await api('POST', `/api/runs/${dupRunId}/actions`, { action: 'approve', reason: 'Testing override without confirmation', reviewer: 'Demo reviewer' });
  check('approving a blocked run needs explicit override', r.status === 400);
  r = await api('POST', `/api/runs/${dupRunId}/actions`, { action: 'reject', reason: 'Confirmed duplicate of the earlier submission.', reviewer: 'Demo reviewer' });
  check('reject recorded', r.status === 200 && r.json.run.currentStatus === 'rejected');
  const audit = await api('GET', `/api/runs/${dupRunId}/audit`);
  check('audit export includes reviewer action + reason', audit.status === 200 && /Confirmed duplicate/.test(audit.text) && /reviewer_action/.test(audit.text));

  console.log('\n9. Rules are configurable');
  r = await api('PUT', '/api/rules', { tolerancePct: 10, toleranceAbs: 500 });
  check('rules saved as a new version', r.status === 200 && r.json.rules.version === 2 && r.json.rules.tolerancePct === 10);
  r = await api('PUT', '/api/rules', { tolerancePct: 'abc' });
  check('invalid rule value rejected', r.status === 400);
  r = await api('PUT', '/api/rules', { poBalanceCheck: false, poBalanceTolerance: false });
  check('BAL-01 toggles are configurable', r.status === 200 && r.json.rules.poBalanceCheck === false && r.json.rules.poBalanceTolerance === false);
  r = await api('POST', '/api/runs', { demoId: 'split-po-overrun' });
  run = await waitFor(r.json.ids[1]);
  check('with BAL-01 off, split part 2 is not flagged (check recorded as not evaluated)', run.decision.outcome === 'approved' && outcomeOf(run, 'BAL-01') === 'not_evaluated');
  await api('POST', '/api/rules/reset');
  r = await api('PUT', '/api/rules', { fuelSurchargeTolerancePts: 9 });
  check('fuel tolerance outside 0-5 points rejected', r.status === 400);
  r = await api('PUT', '/api/rules', { fuelSurchargeCheck: false });
  check('FSC-01 toggle is configurable', r.status === 200 && r.json.rules.fuelSurchargeCheck === false);
  r = await api('POST', '/api/runs', { demoId: 'fuel-above-index' });
  run = await waitFor(r.json.id);
  check('with FSC-01 off, fuel above index is approved (check recorded as not evaluated)', run.decision.outcome === 'approved' && outcomeOf(run, 'FSC-01') === 'not_evaluated' && run.matches.fuelIndex.reason === 'rule_off');
  await api('POST', '/api/rules/reset');
  r = await api('PUT', '/api/rules', { detentionRoundingMinutes: 0 });
  const r2 = await api('PUT', '/api/rules', { detentionRoundingMinutes: 7.5 });
  check('detention rounding outside 1-60 min, or not whole minutes, rejected', r.status === 400 && r2.status === 400);
  r = await api('PUT', '/api/rules', { detentionRoundingMinutes: 60 });
  check('detention rounding is configurable', r.status === 200 && r.json.rules.detentionRoundingMinutes === 60);
  r = await api('POST', '/api/runs', { demoId: 'detention-unsupported' });
  run = await waitFor(r.json.id);
  check('with 60-min rounding, 80 min billable -> 2 h documented; $80.00 still not supported', run.matches.loadAudit.accessorials[0].documentedQty === 2 && run.matches.loadAudit.unsupportedCents === 8000 && outcomeOf(run, 'AUD-05') === 'review');
  await api('POST', '/api/rules/reset');
  r = await api('PUT', '/api/rules', { carrierAuditCheck: false });
  check('carrier audit toggle is configurable', r.status === 200 && r.json.rules.carrierAuditCheck === false);
  r = await api('POST', '/api/runs', { demoId: 'pod-exception' });
  run = await waitFor(r.json.id);
  check('with the carrier audit off, the POD exception is approved (AUD-01..05 recorded as not evaluated)', run.decision.outcome === 'approved' && AUD.every((id) => outcomeOf(run, id) === 'not_evaluated') && run.matches.loadAudit.reason === 'rule_off');
  await api('POST', '/api/rules/reset');
  r = await api('PUT', '/api/rules', { ocrEnabled: 'yes' });
  check('OCR toggle must be true/false', r.status === 400);
  r = await api('PUT', '/api/rules', { ocrRequiresReview: false });
  check('OCR review toggle is configurable', r.status === 200 && r.json.rules.ocrRequiresReview === false);
  r = await api('POST', '/api/runs', { demoId: 'photo-invoice' });
  run = await waitFor(r.json.id);
  check('with OCR review off, EXT-05 is info and not a reason (uncertain values still go to review via EXT-03)', outcomeOf(run, 'EXT-05') === 'info' && !run.decision.reasons.includes('EXT-05'), reasons(run));
  await api('POST', '/api/rules/reset');
  r = await api('PUT', '/api/rules', { ocrEnabled: false });
  check('OCR on/off is configurable', r.status === 200 && r.json.rules.ocrEnabled === false);
  r = await api('POST', '/api/runs', { demoId: 'photo-invoice' });
  run = await waitFor(r.json.id);
  check('with OCR off, a photo gets no values and goes to review by EXT-01 (nothing guessed)', outcomeOf(run, 'EXT-01') === 'review' && run.decision.outcome === 'review' && !(run.extraction && run.extraction.ocr) && (run.extraction ? Object.values(run.extraction.fields) : []).every((f) => f.value == null), checkOf(run, 'EXT-01').summary);
  await api('POST', '/api/rules/reset');

  console.log('\n10. Persistence');
  const before = (await api('GET', '/api/runs')).json.runs.length;
  check('history persisted to disk', fs.readdirSync(path.join(dataDir, 'runs')).length === before, `${before} runs`);
} catch (err) {
  check('verification crashed', false, err.stack);
} finally {
  child.kill();
  setTimeout(() => fs.rmSync(dataDir, { recursive: true, force: true }), 300);
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
if (failed.length) {
  console.log('\nServer log:\n' + serverLog);
  process.exitCode = 1;
}
