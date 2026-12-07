// Unit tests for the cumulative PO balance (BAL-01) ledger. All runs and POs here are fictional fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPoLedger, evaluatePoBalance, ledgerScope, ledgerStatus, poAllowance, poCoveredAmount } from '../src/pipeline/ledger.js';
import { poBalanceCheck } from '../src/pipeline/checks.js';
import { DEFAULT_RULES } from '../src/config/defaults.js';

const PO = { poNumber: 'PO-2026-04817', lane: 'Dallas, TX to Memphis, TN', authorizedTotal: 3277.5, lines: [] };
const rules = { ...DEFAULT_RULES };

let seq = 0;
/** A finished run on PO-2026-04817 with `covered` cents of PO-covered charges. */
function run({ covered, outcome = 'approved', action = null, inv = `INV-${++seq}`, sha = `sha-${seq}`, link = 'matched', sessionId = null, status = 'done' }) {
  return {
    id: `RUN-${String(seq).padStart(4, '0')}`,
    createdAt: `2026-12-01T10:00:${String(seq).padStart(2, '0')}.000Z`,
    status,
    source: { sha256: sha, ...(sessionId ? { sessionId } : {}) },
    summary: { invoiceNumber: inv },
    dupIndex: { dupKey: `v-1001|${inv}`, sha256: sha },
    matches: link === 'matched' ? { po: { poNumber: PO.poNumber }, poCandidates: [], poComparison: { poNumber: PO.poNumber, invoiceCompared: covered } } : { po: null, poCandidates: [{ poNumber: PO.poNumber }] },
    lineItems: [{ comparedToPo: true, amount: covered }],
    decision: { outcome },
    reviewerActions: action ? [{ action, reviewer: 'Test reviewer', at: '2026-12-01T11:00:00Z' }] : [],
  };
}
const current = (covered) => ({ id: 'RUN-CURRENT', source: { sha256: 'sha-current' }, dupIndex: { dupKey: 'v-1001|CURRENT', sha256: 'sha-current' }, matches: {}, lineItems: [] });
const evaluate = (runs, covered, r = rules) => evaluatePoBalance({ po: PO, ledger: buildPoLedger({ runs, po: PO, run: current(covered) }), current: covered, rules: r, scope: 'main' });

test('tolerance on PO-2026-04817 is the smaller of 2% and $100: $65.55', () => {
  assert.equal(poAllowance(327750, rules).allowed, 6555);
});

test('known scenario: $1,611.00 approved, then $1,842.00 is $175.50 over the PO and goes to review', () => {
  const p = evaluate([run({ covered: 161100 })], 184200);
  assert.equal(p.approvedTotal, 161100);
  assert.equal(p.remainingBefore, 166650);
  assert.equal(p.afterApproved, 345300);
  assert.equal(p.overPo, 17550);
  assert.equal(p.overLimit, 10995);
  assert.equal(p.outcome, 'review');
  assert.equal(p.reason, 'overage');
  assert.equal(p.consumed[0].runId.startsWith('RUN-'), true);
});

test('legitimate partial invoices that fit the PO pass', () => {
  const p = evaluate([run({ covered: 161100 })], 160000);
  assert.equal(p.outcome, 'pass');
  assert.equal(p.reason, 'within');
  assert.equal(p.remainingAfter, 6650);
});

test('over the PO but inside the tolerance passes, and the tolerance is shown', () => {
  const p = evaluate([run({ covered: 161100 })], 170000); // total 3,311.00: $33.50 over PO, within $65.55
  assert.equal(p.overPo, 3350);
  assert.equal(p.overLimit, 0);
  assert.equal(p.outcome, 'pass');
  assert.equal(p.limit, 334305);
});

test('with the tolerance turned off, the limit is the exact PO amount', () => {
  const p = evaluate([run({ covered: 161100 })], 170000, { ...rules, poBalanceTolerance: false });
  assert.equal(p.limit, 327750);
  assert.equal(p.outcome, 'review');
});

test('rejected and blocked runs do not use PO balance', () => {
  const runs = [run({ covered: 161100, outcome: 'blocked' }), run({ covered: 161100, outcome: 'approved', action: 'reject' })];
  const p = evaluate(runs, 300000);
  assert.equal(p.approvedTotal, 0);
  assert.equal(p.notCounted.length, 2);
  assert.equal(p.outcome, 'pass');
});

test('pending runs are exposure, and send the invoice to review when they could overcommit the PO', () => {
  const p = evaluate([run({ covered: 161100, outcome: 'review' })], 184200);
  assert.equal(p.approvedTotal, 0);
  assert.equal(p.pendingTotal, 161100);
  assert.equal(p.outcome, 'review');
  assert.equal(p.reason, 'pending_overcommit');
});

test('pending exposure that still fits passes with a note', () => {
  const p = evaluate([run({ covered: 100000, outcome: 'review' })], 100000);
  assert.equal(p.outcome, 'pass');
  assert.equal(p.reason, 'within_with_pending');
});

test('info requested and processing runs count as pending', () => {
  assert.equal(ledgerStatus(run({ covered: 1, outcome: 'review', action: 'request_info' })), 'pending');
  assert.equal(ledgerStatus(run({ covered: 1, status: 'processing' })), 'pending');
  assert.equal(ledgerStatus(run({ covered: 1, outcome: 'review', action: 'approve' })), 'approved');
});

test('a pending run whose amount is unknown makes the balance ambiguous -> review', () => {
  const r = run({ covered: 0, outcome: 'review' });
  r.matches.poComparison = null;
  r.lineItems = [];
  const p = evaluate([run({ covered: 100000 }), r], 50000);
  assert.equal(p.outcome, 'review');
  assert.equal(p.reason, 'pending_unknown');
});

test('the same invoice is counted once (duplicate resubmission is not double counted)', () => {
  const original = run({ covered: 161100, inv: 'PLT-1' });
  const dup = run({ covered: 161100, inv: 'PLT-1', outcome: 'approved', action: null }); // same vendor + invoice number
  const p = evaluate([original, dup], 100000);
  assert.equal(p.approvedTotal, 161100);
  assert.equal(p.consumed.length, 1);
  assert.match(p.notCounted[0].note, /counted once/);
});

test('a run whose PO is only a candidate (uncertain PO number) is pending exposure, never consumption', () => {
  const p = evaluate([run({ covered: 50000, outcome: 'review', link: 'candidate' })], 100000);
  assert.equal(p.approvedTotal, 0);
  assert.equal(p.pending[0].link, 'candidate');
});

test('demo sessions are their own scope', () => {
  assert.equal(ledgerScope(run({ covered: 1 })), 'main');
  assert.equal(ledgerScope(run({ covered: 1, sessionId: 'DS-0003' })), 'session:DS-0003');
});

test('no other runs: BAL-01 passes, or defers to AMT-05 when the invoice alone is over', () => {
  assert.equal(evaluate([], 300000).reason, 'no_other_runs');
  const p = evaluate([], 400000);
  assert.equal(p.outcome, 'info');
  assert.equal(p.reason, 'single_over');
});

test('poCoveredAmount uses the stored PO comparison when it is for the same PO', () => {
  assert.equal(poCoveredAmount(run({ covered: 12345 }), PO.poNumber), 12345);
});

test('poBalanceCheck: turned off, no PO, or a duplicate are recorded as not evaluated', () => {
  const lines = [{ comparedToPo: true, amount: 1000, categoryLabel: 'Base freight' }];
  const ledger = buildPoLedger({ runs: [], po: PO, run: current(1000) });
  assert.equal(poBalanceCheck({ po: PO, rules: { ...rules, poBalanceCheck: false }, lines, ledger, scope: 'main' }).checks[0].outcome, 'not_evaluated');
  assert.equal(poBalanceCheck({ po: null, rules, lines, ledger, scope: 'main' }).checks[0].outcome, 'not_evaluated');
  const dup = poBalanceCheck({ po: PO, rules, lines, ledger, duplicateOf: 'RUN-0002', scope: 'main' });
  assert.equal(dup.checks[0].outcome, 'not_evaluated');
  assert.equal(dup.checks[0].links[0].runId, 'RUN-0002');
});

test('poBalanceCheck: the flag carries the BAL-01 code, sources and the calculation', () => {
  const lines = [
    { comparedToPo: true, amount: 160000, categoryLabel: 'Base freight / linehaul' },
    { comparedToPo: true, amount: 24200, categoryLabel: 'Fuel surcharge' },
    { comparedToPo: false, kind: 'accessorial', amount: 11250, categoryLabel: 'Detention' },
  ];
  const ledger = buildPoLedger({ runs: [run({ covered: 161100 })], po: PO, run: current(184200) });
  const { checks, poBalance } = poBalanceCheck({ po: PO, rules, lines, ledger, scope: 'main' });
  const c = checks[0];
  assert.equal(c.id, 'BAL-01');
  assert.equal(c.outcome, 'review');
  assert.equal(poBalance.current, 184200); // detention is not PO-covered
  assert.deepEqual([...new Set(c.compared.map((x) => x.source))].sort(), ['calculation', 'database', 'history', 'rules']);
  assert.ok(c.calculation.some((l) => /over by \$109\.95/.test(l)));
  assert.match(c.summary, /\$175\.50 over the PO/);
});
