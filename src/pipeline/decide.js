// Decision engine + plain-English explanation. Fully deterministic.

import { fmtMoney } from '../util.js';

export const STAGES = [
  { key: 'received', label: 'Document received' },
  { key: 'extracted', label: 'Fields extracted' },
  { key: 'vendor', label: 'Vendor verified' },
  { key: 'duplicate', label: 'Duplicate check completed' },
  { key: 'po', label: 'Purchase order matched' },
  { key: 'amounts', label: 'Amounts and tolerances checked' },
  { key: 'decision', label: 'Decision recorded' },
];

export const OUTCOME_LABELS = {
  approved: 'Approved for payment',
  review: 'Needs human review',
  blocked: 'Rejected / blocked',
};

export const DECISION_RULE =
  'Blocked if any check blocks. Otherwise, Needs human review if any check needs review. Otherwise, Approved for payment.';

export function stageStatus(checks) {
  if (!checks.length) return 'pass';
  if (checks.some((c) => c.outcome === 'block')) return 'block';
  if (checks.some((c) => c.outcome === 'review')) return 'review';
  if (checks.every((c) => c.outcome === 'not_evaluated')) return 'skipped';
  return 'pass';
}

export function decide(checks) {
  const blocks = checks.filter((c) => c.outcome === 'block');
  const reviews = checks.filter((c) => c.outcome === 'review');
  const outcome = blocks.length ? 'blocked' : reviews.length ? 'review' : 'approved';
  return { outcome, label: OUTCOME_LABELS[outcome], reasons: (blocks.length ? blocks : reviews).map((c) => c.id), blocking: blocks.map((c) => c.id), reviewing: reviews.map((c) => c.id) };
}

const find = (checks, id) => checks.find((c) => c.id === id);

/** Builds the "How this decision was made" text: a headline and one sentence per stage. */
export function explain({ decision, checks, fields, vendor, po, poComparison, poBalance, fuelIndex, totals, duplicateOf, extractionFailed, readAs = "the PDF's text" }) {
  const steps = [];
  const f = fields || {};

  // 1. Reading the document
  if (extractionFailed) {
    steps.push({ stage: 'extracted', status: 'review', text: extractionFailed });
  } else {
    const ext2 = find(checks, 'EXT-02');
    const ext3 = find(checks, 'EXT-03');
    const ext4 = find(checks, 'EXT-04');
    const ext5 = find(checks, 'EXT-05');
    const problems = [ext2, ext3, ext4, ext5].filter((c) => c && c.outcome !== 'pass' && c.outcome !== 'info');
    steps.push({
      stage: 'extracted',
      status: problems.length ? 'review' : 'pass',
      text: problems.length
        ? `We read ${readAs}, but some details could not be read reliably or need a person to confirm them. ${problems.map((p) => p.summary).join(' ')}`
        : `We read ${readAs} and found every required field with high confidence, plus ${(totals && totals.lineCount) || 0} charge lines.`,
    });
  }

  // 2. Vendor
  const v1 = find(checks, 'VEN-01');
  if (v1) {
    const vProblems = checks.filter((c) => c.stage === 'vendor' && (c.outcome === 'review' || c.outcome === 'block'));
    steps.push({
      stage: 'vendor',
      status: vProblems.some((c) => c.outcome === 'block') ? 'block' : vProblems.length ? 'review' : 'pass',
      text: vendor
        ? vProblems.length
          ? `The vendor is ${vendor.name} (${vendor.vendorId}) in the sample vendor list, but: ${vProblems.map((c) => c.summary).join(' ')}`
          : `The vendor, ${vendor.name} (${vendor.vendorId}), is in the sample vendor list, is active, and its name${f.remitTo && f.remitTo.value ? ' and remit-to address' : ''} match the record.`
        : v1.summary,
    });
  }

  // 3. Duplicates
  const d1 = find(checks, 'DUP-01');
  if (d1) {
    const dProblems = checks.filter((c) => c.stage === 'duplicate' && (c.outcome === 'review' || c.outcome === 'block'));
    steps.push({
      stage: 'duplicate',
      status: dProblems.some((c) => c.outcome === 'block') ? 'block' : dProblems.length ? 'review' : 'pass',
      text: dProblems.length ? dProblems.map((c) => c.summary).join(' ') : `No earlier run has this vendor and invoice number, and this file has not been seen before.`,
      link: duplicateOf || null,
    });
  }

  // 4. PO
  const p1 = find(checks, 'PO-01');
  if (p1) {
    const pProblems = checks.filter((c) => c.stage === 'po' && (c.outcome === 'review' || c.outcome === 'block'));
    steps.push({
      stage: 'po',
      status: pProblems.some((c) => c.outcome === 'block') ? 'block' : pProblems.length ? 'review' : 'pass',
      text: po
        ? pProblems.length
          ? `It references ${po.poNumber}, but: ${pProblems.map((c) => c.summary).join(' ')}`
          : `It references ${po.poNumber} (${po.lane}), which is open, belongs to this vendor and uses the same currency.`
        : p1.summary,
    });
  }

  // 5. Amounts
  const amt = checks.filter((c) => c.stage === 'amounts');
  if (amt.length) {
    const aProblems = amt.filter((c) => c.outcome === 'review' || c.outcome === 'block');
    let text;
    if (aProblems.length) {
      text = aProblems.map((c) => c.summary).join(' ');
    } else {
      const parts = ['The line items, subtotal and total add up.'];
      if (poComparison) {
        parts.push(
          poComparison.variance === 0
            ? `The freight charges compared to the PO (${fmtMoney(poComparison.invoiceCompared)}) equal the PO amount.`
            : poComparison.variance < 0
              ? `The freight charges compared to the PO (${fmtMoney(poComparison.invoiceCompared)}) are under the PO amount (${fmtMoney(poComparison.poAmount)}).`
              : `The freight charges compared to the PO (${fmtMoney(poComparison.invoiceCompared)}) are ${fmtMoney(poComparison.variance)} above the PO amount (${fmtMoney(poComparison.poAmount)}), inside the ${fmtMoney(poComparison.allowed)} allowed.`
        );
      }
      if (poBalance) {
        const pb = poBalance;
        if (pb.reason === 'no_other_runs') parts.push(`No other invoices are approved or pending on ${pb.poNumber}, so the full PO balance was available.`);
        else if (pb.reason === 'within' || pb.reason === 'within_with_pending')
          parts.push(
            `Across runs, ${fmtMoney(pb.approvedTotal)} of ${pb.poNumber} was already approved, leaving ${fmtMoney(pb.remainingBefore)}; after this invoice ${pb.remainingAfter < 0 ? `it is ${fmtMoney(-pb.remainingAfter)} over the PO, inside the tolerance` : `${fmtMoney(pb.remainingAfter)} remains`}.${pb.pending.length ? ` Pending exposure of ${fmtMoney(pb.pendingTotal)} from unresolved runs also fits.` : ''}`
          );
      }
      const fsc = find(checks, 'FSC-01');
      if (fsc && fsc.outcome === 'pass') parts.push(fsc.summary);
      else if (fsc && fsc.outcome === 'not_evaluated' && fuelIndex && fuelIndex.reason !== 'no_fuel_line' && fuelIndex.reason !== 'rule_off') parts.push(`Fuel vs the EIA diesel index was not checked: ${fsc.summary}`);
      const a1 = find(checks, 'AUD-01');
      if (a1 && a1.outcome === 'pass') {
        const auds = ['AUD-02', 'AUD-03', 'AUD-04', 'AUD-05'].map((id) => find(checks, id)).filter((c) => c && c.outcome === 'pass');
        parts.push(`Carrier audit: ${a1.summary} ${auds.map((c) => c.summary).join(' ')}`.trim());
      }
      const acc = find(checks, 'ACC-02');
      if (acc && acc.outcome === 'pass') parts.push(`Accessorial charges (${fmtMoney(totals.accSum)}) are on the contract schedule and under the auto-approval cap. They are checked separately and are not part of the PO balance.`);
      if (!poComparison) parts.push('The PO amount check was not run because no PO was confidently matched. Amounts are never compared to a guessed PO.');
      text = parts.join(' ');
    }
    // Grey (not green) when the PO amount check could not run, so a partial check never looks like a full pass.
    // When BAL-01 flags, link the step to the earlier approved run on the same PO.
    const balFlag = aProblems.some((c) => c.id === 'BAL-01');
    const balLink = balFlag && poBalance && poBalance.consumed && poBalance.consumed.length ? poBalance.consumed[poBalance.consumed.length - 1].runId : null;
    steps.push({ stage: 'amounts', status: aProblems.length ? 'review' : poComparison ? 'pass' : 'skipped', text, link: balLink });
  }

  let headline;
  if (decision.outcome === 'approved') {
    headline = 'Every check passed, so the demo workflow approved this invoice for payment. This is a workflow status only: no payment has been made or sent.';
  } else if (decision.outcome === 'blocked') {
    const b = decision.blocking.map((id) => find(checks, id)).filter(Boolean);
    headline = `Blocked: ${b.map((c) => c.summary).join(' ')} A blocked invoice is not approved unless a reviewer overrides it with a recorded reason.`;
  } else {
    const r = decision.reviewing.map((id) => find(checks, id)).filter(Boolean);
    headline = `Needs a person because ${r.length} check${r.length === 1 ? '' : 's'} could not pass automatically: ${r.map(flagLabel).join('; ')}. The system did not guess or fill in any values.`;
  }
  return { headline, steps };
}

const FLAG_LABELS = {
  'DOC-02': 'the file could not be opened or its structure is damaged',
  'EXT-01': 'no readable text in the document',
  'EXT-02': 'required fields missing',
  'EXT-03': 'uncertain values',
  'EXT-04': 'line items could not be read',
  'EXT-05': 'values were read from an image by OCR and need a person to confirm them',
  'VEN-01': 'vendor not found',
  'VEN-02': 'vendor name does not match the vendor ID',
  'VEN-03': 'vendor not active',
  'VEN-04': 'remit-to address differs from the vendor master',
  'DUP-01': 'duplicate check could not be completed',
  'DUP-02': 'same file processed before',
  'DUP-03': 'look-alike of an earlier invoice',
  'PO-01': 'no confident PO match',
  'PO-02': 'PO belongs to another vendor',
  'PO-03': 'PO is not open',
  'PO-04': 'currency differs from the PO',
  'PO-05': 'load reference differs from the PO',
  'AMT-01': 'line math does not add up',
  'AMT-02': 'lines do not add up to the subtotal',
  'AMT-03': 'subtotal + tax does not equal the total',
  'AMT-04': 'printed group totals do not match the lines',
  'AMT-05': 'over the PO tolerance',
  'AMT-06': 'charge type not on the PO',
  'ACC-01': 'accessorial outside the contract schedule',
  'ACC-02': 'accessorials over the auto-approval cap',
  'AMT-07': 'unrecognized charge type',
  'BAL-01': 'over the remaining PO balance',
  'FSC-01': 'fuel surcharge above the diesel-index table',
  'AUD-01': 'load documents missing',
  'AUD-02': 'linehaul above the rate confirmation',
  'AUD-03': 'pickup date differs from the BOL',
  'AUD-04': 'delivery not confirmed by a clean POD',
  'AUD-05': 'accessorial not supported by the load documents',
};

function flagLabel(c) {
  return c.flagLabel || FLAG_LABELS[c.id] || c.title.toLowerCase();
}
