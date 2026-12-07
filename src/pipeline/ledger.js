// Cumulative PO ledger (rule BAL-01). Works out how much of a PO earlier runs have already used,
// so a new invoice is compared with the PO's remaining balance, not only with its full amount.
//
// How a run counts against a PO (by its current status):
//   approved (by the system or a reviewer)            -> uses PO balance
//   needs review, more info requested, processing     -> pending exposure (could still be approved)
//   rejected / blocked                                -> not counted
//   same invoice seen again (vendor + number, or file) -> counted once
// Runs whose PO number was uncertain but list this PO as a candidate count as possible pending exposure.
//
// Scopes: uploads and the seeded history share the "main" ledger. Each one-click demo session is its
// own sandbox, so replaying a scenario never sees (or uses up) the balance of another session.

import { fmtMoney } from '../util.js';
import { STATUS_LABELS, currentStatus } from './status.js';

export const LEDGER_STATUS_TABLE = [
  { status: 'Approved for payment (system or reviewer)', counts: 'Uses PO balance' },
  { status: 'Needs human review · More info requested · Processing', counts: 'Pending exposure: shown, and sends a new invoice to review if it could overcommit the PO' },
  { status: 'Rejected / blocked', counts: 'Not counted' },
  { status: 'Duplicate of an earlier run (same vendor + invoice number, or same file)', counts: 'Counted once, under the first run' },
];

export function ledgerScope(run) {
  return run && run.source && run.source.sessionId ? `session:${run.source.sessionId}` : 'main';
}

export function scopeLabel(scope) {
  return scope === 'main' ? 'the main history (uploads and seeded runs)' : `demo session ${scope.slice('session:'.length)} (isolated)`;
}

/** How the run counts in the ledger right now: 'approved' | 'pending' | 'excluded'. */
export function ledgerStatus(run) {
  if (run.status === 'processing') return 'pending';
  const st = currentStatus(run);
  if (st === 'approved') return 'approved';
  if (st === 'rejected') return 'excluded';
  return 'pending';
}

/** How the run refers to this PO: 'matched' (confident match), 'candidate' (uncertain PO number), or null. */
export function poLink(run, poNumber) {
  const m = run.matches || {};
  if (m.po && m.po.poNumber === poNumber) return 'matched';
  if ((m.poCandidates || []).some((c) => c.poNumber === poNumber)) return 'candidate';
  return null;
}

/** PO-covered charges of a run, in cents, as that run classified them. Null when they cannot be known. */
export function poCoveredAmount(run, poNumber) {
  const m = run.matches || {};
  if (m.poComparison && m.poComparison.poNumber === poNumber) return m.poComparison.invoiceCompared;
  const lines = run.lineItems || [];
  if (!lines.length) return null;
  const covered = lines.filter((l) => l.comparedToPo);
  if (covered.some((l) => l.amount == null)) return null;
  return covered.reduce((s, l) => s + l.amount, 0);
}

/** Tolerance allowance on a PO amount (cents), shared by AMT-05 and BAL-01. */
export function poAllowance(poAmount, rules) {
  const pctAllow = Math.round((poAmount * rules.tolerancePct) / 100);
  const absAllow = Math.round(rules.toleranceAbs * 100);
  const greater = rules.toleranceMode === 'greater';
  const allowed = greater ? Math.max(pctAllow, absAllow) : Math.min(pctAllow, absAllow);
  return {
    pctAllow,
    absAllow,
    allowed,
    text: `${greater ? 'larger' : 'smaller'} of ${rules.tolerancePct}% × ${fmtMoney(poAmount)} = ${fmtMoney(pctAllow)} and ${fmtMoney(absAllow)} → ${fmtMoney(allowed)}`,
  };
}

function runKeys(run) {
  const keys = [];
  if (run.dupIndex && run.dupIndex.dupKey) keys.push(`inv:${run.dupIndex.dupKey}`);
  const sha = (run.dupIndex && run.dupIndex.sha256) || (run.source && run.source.sha256);
  if (sha) keys.push(`file:${sha}`);
  return keys;
}

function statusLabelOf(run) {
  const st = currentStatus(run);
  const last = run.reviewerActions && run.reviewerActions[run.reviewerActions.length - 1];
  return `${STATUS_LABELS[st] || st}${last ? ' (reviewer)' : run.status === 'failed' ? ' (processing failed)' : ''}`;
}

/**
 * Builds the ledger of other runs against one PO.
 * @param runs   the runs in the same scope (the current run may be included; it is skipped)
 * @param run    the run being evaluated (used to skip itself and to spot "same invoice" repeats)
 */
export function buildPoLedger({ runs, po, run }) {
  const poNumber = po.poNumber;
  const ordered = runs
    .filter((r) => r.id !== run.id && poLink(r, poNumber))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id)));

  // Group runs that are the same invoice, so it is counted once.
  const groupOf = new Map();
  const groups = [];
  for (const r of ordered) {
    const keys = runKeys(r);
    let g = keys.map((k) => groupOf.get(k)).find((x) => x != null);
    if (g == null) {
      g = groups.length;
      groups.push([]);
    }
    groups[g].push(r);
    for (const k of keys) groupOf.set(k, g);
  }

  const consumed = [];
  const pending = [];
  const notCounted = [];
  for (const members of groups) {
    const rep = members.find((r) => ledgerStatus(r) === 'approved') || members.find((r) => ledgerStatus(r) === 'pending') || null;
    for (const r of members) {
      const status = ledgerStatus(r);
      const entry = {
        runId: r.id,
        invoiceNumber: (r.summary && r.summary.invoiceNumber) || null,
        createdAt: r.createdAt,
        link: poLink(r, poNumber),
        statusLabel: statusLabelOf(r),
        amount: poCoveredAmount(r, poNumber),
      };
      if (r === rep && status === 'approved') consumed.push({ ...entry, by: r.reviewerActions && r.reviewerActions.length ? 'reviewer' : 'system' });
      else if (r === rep && status === 'pending') pending.push(entry);
      else if (status === 'excluded') notCounted.push({ ...entry, note: 'Rejected or blocked: does not use PO balance.' });
      else notCounted.push({ ...entry, note: `Same invoice as ${rep ? rep.id : 'an earlier run'}: counted once.` });
    }
  }

  // The run being evaluated repeats an invoice already in the ledger.
  const myKeys = runKeys(run);
  const dupGroup = myKeys.map((k) => groupOf.get(k)).find((x) => x != null);
  const currentDuplicateOf = dupGroup != null ? groups[dupGroup][0].id : null;

  return { poNumber, consumed, pending, notCounted, currentDuplicateOf };
}

/**
 * Evaluates the remaining PO balance for an invoice whose PO-covered charges are `current` (cents).
 * Returns the full position used by BAL-01 and by the review screen.
 */
export function evaluatePoBalance({ po, ledger, current, currentLines = [], rules, scope }) {
  const authorized = Math.round(po.authorizedTotal * 100);
  const tol = poAllowance(authorized, rules);
  const toleranceApplied = rules.poBalanceTolerance !== false;
  const allowance = toleranceApplied ? tol.allowed : 0;
  const limit = authorized + allowance;

  const approvedUnknown = ledger.consumed.filter((e) => e.amount == null);
  const approvedTotal = ledger.consumed.reduce((s, e) => s + (e.amount ?? 0), 0);
  const pendingUnknown = ledger.pending.filter((e) => e.amount == null);
  const pendingTotal = ledger.pending.reduce((s, e) => s + (e.amount ?? 0), 0);
  const others = ledger.consumed.length + ledger.pending.length;

  const remainingBefore = authorized - approvedTotal;
  const usableBefore = limit - approvedTotal;
  const afterApproved = approvedTotal + current;
  const remainingAfter = authorized - afterApproved;
  const overPo = Math.max(0, afterApproved - authorized);
  const overLimit = Math.max(0, afterApproved - limit);
  const withPending = afterApproved + pendingTotal;
  const overLimitWithPending = Math.max(0, withPending - limit);

  let outcome;
  let reason;
  if (!others) {
    // Nothing else is billed against this PO: AMT-05 already compares this invoice with the full PO.
    outcome = overLimit ? 'info' : 'pass';
    reason = overLimit ? 'single_over' : 'no_other_runs';
  } else if (approvedUnknown.length) {
    outcome = 'review';
    reason = 'approved_unknown';
  } else if (overLimit) {
    outcome = 'review';
    reason = 'overage';
  } else if (pendingUnknown.length) {
    outcome = 'review';
    reason = 'pending_unknown';
  } else if (overLimitWithPending) {
    outcome = 'review';
    reason = 'pending_overcommit';
  } else {
    outcome = 'pass';
    reason = ledger.pending.length ? 'within_with_pending' : 'within';
  }

  return {
    poNumber: po.poNumber,
    lane: po.lane,
    scope,
    scopeLabel: scopeLabel(scope),
    authorized,
    allowance,
    allowanceIfApplied: tol.allowed,
    allowanceText: tol.text,
    toleranceApplied,
    limit,
    consumed: ledger.consumed,
    approvedTotal,
    approvedUnknown: approvedUnknown.length,
    pending: ledger.pending,
    pendingTotal,
    pendingUnknown: pendingUnknown.length,
    notCounted: ledger.notCounted,
    remainingBefore,
    usableBefore,
    current,
    currentLines,
    afterApproved,
    remainingAfter,
    overPo,
    overLimit,
    withPending,
    overLimitWithPending,
    outcome,
    reason,
  };
}

const runList = (entries) => entries.map((e) => `${e.runId} (${e.amount == null ? 'amount unknown' : fmtMoney(e.amount)})`).join(', ');

/** Plain-English summary + calculation lines for a position. */
export function describePoBalance(p) {
  const tolNote = p.toleranceApplied ? `the ${fmtMoney(p.allowance)} tolerance` : 'the PO amount (tolerance not applied to the cumulative total)';
  let summary;
  let flagLabel = null;
  switch (p.reason) {
    case 'no_other_runs':
      summary = `No other approved or pending invoices on ${p.poNumber} in ${p.scopeLabel}, so the full ${fmtMoney(p.authorized)} is available. This invoice uses ${fmtMoney(p.current)}${p.overPo ? ` (${fmtMoney(p.overPo)} of ${tolNote})` : `, leaving ${fmtMoney(p.remainingAfter)}`}.`;
      break;
    case 'single_over':
      summary = `No other invoices on ${p.poNumber} yet. This invoice alone is ${fmtMoney(p.overPo)} over the PO, which AMT-05 already flags, so BAL-01 does not flag it a second time.`;
      break;
    case 'approved_unknown':
      summary = `An approved run on ${p.poNumber} has no readable PO-covered amount (${runList(p.consumed.filter((e) => e.amount == null))}), so the remaining balance cannot be worked out. Routed to review instead of assuming the balance is available.`;
      flagLabel = 'PO balance cannot be confirmed';
      break;
    case 'overage':
      summary = `Approving this would put ${fmtMoney(p.afterApproved)} of PO charges on ${p.poNumber} (${fmtMoney(p.authorized)} authorized): ${fmtMoney(p.overPo)} over the PO${p.toleranceApplied ? ` and ${fmtMoney(p.overLimit)} beyond the ${fmtMoney(p.allowance)} tolerance` : ''}. Already approved: ${runList(p.consumed)}. Remaining before this invoice: ${fmtMoney(p.remainingBefore)}.`;
      flagLabel = 'over the remaining PO balance';
      break;
    case 'pending_unknown':
      summary = `Unresolved run${p.pendingUnknown === 1 ? '' : 's'} ${runList(p.pending.filter((e) => e.amount == null))} on ${p.poNumber} could still be approved, but the PO-covered amount is unknown. The remaining balance is ambiguous, so this invoice goes to review.`;
      flagLabel = 'PO balance is ambiguous (pending runs)';
      break;
    case 'pending_overcommit':
      summary = `Approved charges plus this invoice fit (${fmtMoney(p.afterApproved)} of ${fmtMoney(p.limit)}), but unresolved run${p.pending.length === 1 ? '' : 's'} ${runList(p.pending)} could still be approved and would overcommit ${p.poNumber} by ${fmtMoney(p.overLimitWithPending)}. Routed to review instead of assuming the balance is available.`;
      flagLabel = 'pending invoices could overcommit the PO';
      break;
    case 'within_with_pending':
      summary = `Remaining PO balance before this invoice: ${fmtMoney(p.remainingBefore)}${p.consumed.length ? ` (after ${runList(p.consumed)})` : ''}. This invoice uses ${fmtMoney(p.current)}. Pending exposure of ${fmtMoney(p.pendingTotal)} from ${runList(p.pending)} also fits within ${fmtMoney(p.limit)}.`;
      break;
    default:
      summary = `Remaining PO balance before this invoice: ${fmtMoney(p.remainingBefore)} (after ${runList(p.consumed)}). This invoice uses ${fmtMoney(p.current)}, leaving ${fmtMoney(p.remainingAfter)}${p.overPo ? `, inside ${tolNote}` : ''}.`;
  }

  const calc = [
    `${p.poNumber} authorized: ${fmtMoney(p.authorized)}`,
    p.consumed.length ? `Already approved: ${p.consumed.map((e) => `${e.runId} ${e.amount == null ? '(unknown)' : fmtMoney(e.amount)}`).join(' + ')} = ${fmtMoney(p.approvedTotal)}` : 'Already approved: none',
    `Remaining before this invoice: ${fmtMoney(p.authorized)} − ${fmtMoney(p.approvedTotal)} = ${fmtMoney(p.remainingBefore)}`,
    p.toleranceApplied
      ? `Tolerance on the cumulative total: ${p.allowanceText}, applied once to the PO → limit ${fmtMoney(p.limit)}, usable before this invoice ${fmtMoney(p.usableBefore)}`
      : `Tolerance on the cumulative total: not applied (Rules) → limit ${fmtMoney(p.limit)}`,
    `This invoice, PO-covered: ${p.currentLines.length ? `${p.currentLines.map((l) => `${l.label} ${fmtMoney(l.amount)}`).join(' + ')} = ` : ''}${fmtMoney(p.current)}`,
    `After this invoice: ${fmtMoney(p.remainingBefore)} − ${fmtMoney(p.current)} = ${fmtMoney(p.remainingAfter)}${p.remainingAfter < 0 ? ` → over the PO by ${fmtMoney(p.overPo)}` : ' remaining'}`,
  ];
  if (p.reason === 'overage') calc.push(`Result: ${fmtMoney(p.afterApproved)} > limit ${fmtMoney(p.limit)} → over by ${fmtMoney(p.overLimit)} ✗`);
  else if (p.reason === 'single_over') calc.push(`Result: only this invoice is on the PO; the overage is AMT-05's flag (not counted twice)`);
  else if (p.reason !== 'approved_unknown') calc.push(`Result: ${fmtMoney(p.afterApproved)} ≤ limit ${fmtMoney(p.limit)} ✓`);
  calc.push(
    p.pending.length
      ? `Pending exposure: ${p.pending.map((e) => `${e.runId} ${e.amount == null ? '(unknown)' : fmtMoney(e.amount)}${e.link === 'candidate' ? ' (PO not confirmed)' : ''}`).join(' + ')} = ${fmtMoney(p.pendingTotal)} → with pending ${fmtMoney(p.withPending)} ${p.overLimitWithPending ? `> ${fmtMoney(p.limit)} ✗` : `≤ ${fmtMoney(p.limit)} ✓`}`
      : 'Pending exposure: none'
  );
  if (p.notCounted.length) calc.push(`Not counted: ${p.notCounted.map((e) => `${e.runId} (${e.note.replace(/\.$/, '')})`).join('; ')}`);
  return { summary, flagLabel, calculation: calc };
}

/** Live position of a run's PO, computed from the current history (used on the review screen). */
export function livePoPosition({ runs, run, po, rules }) {
  const scope = ledgerScope(run);
  const inScope = runs.filter((r) => ledgerScope(r) === scope);
  const ledger = buildPoLedger({ runs: inScope, po, run });
  const current = poCoveredAmount(run, po.poNumber);
  const currentLines = (run.lineItems || []).filter((l) => l.comparedToPo && l.amount != null).map((l) => ({ label: l.categoryLabel, amount: l.amount }));
  const p = evaluatePoBalance({ po, ledger, current: current ?? 0, currentLines, rules, scope });
  return { ...p, ...describePoBalance(p), currentUnknown: current == null, currentDuplicateOf: ledger.currentDuplicateOf, computedAt: new Date().toISOString() };
}
