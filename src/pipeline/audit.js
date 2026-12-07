// Carrier audit (AUD-01 to AUD-05): the invoice against its load's documents in the sample TMS
// (src/data/loads.json, fictional): the signed rate confirmation, the bill of lading (BOL) and the proof of
// delivery (POD). Accessorials must be backed by those documents (facility times, chassis gate records).
//
// Nothing is guessed: a missing document is a finding (review), never filled in, and a value the invoice does
// not print is reported as not compared.

import { fmtMoney, fmtQty } from '../util.js';
import { result, v } from './checks.js';
import { contractRate, fmtRate, indexWeekFor, lookupIndexWeek, mdY } from './fuel.js';

const STAGE = 'amounts';
const CORE = new Set(['base_freight', 'fuel_surcharge', 'unclassified']);

export const AUDIT_TITLES = {
  'AUD-01': 'Load documents on file',
  'AUD-02': 'Linehaul matches the signed rate confirmation',
  'AUD-03': 'Pickup date matches the bill of lading',
  'AUD-04': 'Signed proof of delivery without exceptions',
  'AUD-05': 'Accessorials are supported by the load documents',
};

const RULES = {
  'AUD-01': "The invoice's load / BOL number must match a load record in the TMS for the same carrier, with its rate confirmation, bill of lading and proof of delivery. Without them, delivery and the agreed rate can't be confirmed, so the invoice goes to review.",
  'AUD-02': 'Billed linehaul must not exceed the linehaul on the signed rate confirmation for the load (within the arithmetic rounding tolerance). Billing less is allowed, for example a partial billing. This is per invoice; billing across several invoices on one PO is covered by BAL-01.',
  'AUD-03': "The pickup date printed on the invoice must equal the ship date on the bill of lading. The BOL is the shipping record; a different date can move the diesel-index week used for fuel, so the fuel effect is shown.",
  'AUD-04': 'A signed proof of delivery must be on file, dated on or after the BOL ship date, with all pieces delivered and no exceptions (shortage, damage, refusal). Otherwise the invoice is held for review.',
  'AUD-05': "Every accessorial must be backed by the load documents: detention by the arrival and departure times at the facility named on the line (minus the contract's free time, rounded up to the rule's increment), chassis days by the terminal gate records, a liftgate by a note on the BOL, a lumper by a receipt. Anything billed beyond the documented quantity goes to review.",
};

const FLAGS = {
  'AUD-01': 'load documents missing',
  'AUD-02': 'linehaul above the rate confirmation',
  'AUD-03': 'pickup date differs from the BOL',
  'AUD-04': 'delivery not confirmed by a clean POD',
  'AUD-05': 'accessorial not supported by the load documents',
};

const make = (id, outcome, summary, extra = {}) =>
  result({ id, stage: STAGE, title: AUDIT_TITLES[id], rule: RULES[id], outcome, summary, ...(outcome === 'review' ? { flagLabel: extra.flagLabel || FLAGS[id] } : {}), ...extra });

// --- time helpers (facility times are local, stored without a zone) -------------------------------
const minutesBetween = (a, b) => Math.round((Date.parse(`${b}Z`) - Date.parse(`${a}Z`)) / 60000);
export const hhmm = (iso) => (iso ? iso.slice(11, 16) : '—');
export const dateTime = (iso) => (iso ? `${mdY(iso.slice(0, 10))} ${hhmm(iso)}` : '—');
export function fmtDuration(min) {
  if (min == null || !Number.isFinite(min)) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
}
const calendarDays = (a, b) => Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86400000) + 1;
const normRef = (s) => String(s || '').toUpperCase().replace(/[\s-]/g, '');

/** Where a detention line says it happened: the pickup (shipper) or the delivery (receiver) facility. */
export function facilityFor(desc) {
  const d = String(desc || '').toLowerCase();
  if (/\b(shipper|pick-?up|origin|loading)\b/.test(d)) return 'pickup';
  if (/\b(consignee|receiver|delivery|destination|unloading)\b/.test(d)) return 'delivery';
  return null;
}

/** The documented quantity for one accessorial line, with the evidence text. */
export function accessorialProof(line, { load, vendor, rules }) {
  const base = { lineNo: line.lineNo, category: line.category, label: line.categoryLabel, description: line.description, billedQty: line.qty, rateCents: line.rate, amountCents: line.amount };
  const unsupported = (reason, extra = {}) => ({ ...base, supported: false, documentedQty: 0, unsupportedCents: line.amount ?? 0, evidence: reason, ...extra });
  const bol = load.bol || {};
  const pod = load.pod || {};

  if (line.category === 'detention') {
    const facility = facilityFor(line.description);
    if (!facility) return unsupported('The line does not say whether the wait was at the shipper or at the receiver, so it can’t be matched to facility times.', { unit: 'h' });
    const times = facility === 'pickup' ? bol.pickup : pod.delivery;
    const doc = facility === 'pickup' ? 'BOL' : 'POD';
    const where = facility === 'pickup' ? 'shipper' : 'receiver';
    if (!times || !times.arrived || !times.departed) return unsupported(`No arrival / departure times at the ${where} on the ${doc}.`, { unit: 'h', facility, doc });
    const rc = load.rateConfirmation || {};
    const freeHours = (rc.accessorials && rc.accessorials.detention && rc.accessorials.detention.freeHours) ?? (vendor && vendor.accessorialSchedule && vendor.accessorialSchedule.detention && vendor.accessorialSchedule.detention.freeHours);
    if (freeHours == null) return unsupported('No free time is defined for detention on the rate confirmation or the contract.', { unit: 'h', facility, doc });
    const step = Math.max(1, Number(rules.detentionRoundingMinutes) || 15);
    const dwell = minutesBetween(times.arrived, times.departed);
    const billableMin = Math.max(0, dwell - freeHours * 60);
    const documentedMin = Math.ceil(billableMin / step) * step;
    const documentedQty = documentedMin / 60;
    const billed = line.qty ?? (line.rate ? line.amount / line.rate : null);
    if (billed == null) return unsupported('The billed hours could not be read from the line.', { unit: 'h', facility, doc });
    const supported = billed <= documentedQty + 1e-9;
    const rate = line.rate ?? (line.qty ? Math.round(line.amount / line.qty) : 0);
    return {
      ...base,
      unit: 'h',
      facility,
      doc,
      where,
      arrived: times.arrived,
      departed: times.departed,
      dwellMin: dwell,
      freeHours,
      roundingMin: step,
      documentedQty,
      supported,
      unsupportedCents: supported ? 0 : Math.round((billed - documentedQty) * rate),
      evidence: `${doc} at the ${where}: arrived ${hhmm(times.arrived)}, departed ${hhmm(times.departed)} = ${fmtDuration(dwell)}; ${freeHours} h free → ${fmtQty(documentedQty)} h billable (rounded up to ${step} min)`,
    };
  }

  if (line.category === 'chassis') {
    const ch = load.chassis;
    if (!ch || !ch.outGate || !ch.inGate) return unsupported('No chassis out-gate / in-gate record for the load.', { unit: 'day' });
    const days = calendarDays(ch.outGate, ch.inGate);
    const supported = (line.qty ?? 1) <= days;
    return {
      ...base,
      unit: 'day',
      documentedQty: days,
      outGate: ch.outGate,
      inGate: ch.inGate,
      supported,
      unsupportedCents: supported ? 0 : Math.round(((line.qty ?? 1) - days) * (line.rate ?? 0)),
      evidence: `Terminal gate records: chassis out ${dateTime(ch.outGate)}, in ${dateTime(ch.inGate)} → ${days} calendar day${days === 1 ? '' : 's'}`,
    };
  }

  if (line.category === 'liftgate') {
    const noted = (bol.notedAccessorials || []).includes('liftgate');
    return noted
      ? { ...base, unit: 'event', documentedQty: 1, supported: (line.qty ?? 1) <= 1, unsupportedCents: 0, evidence: `BOL ${bol.number} notes "liftgate required"` }
      : unsupported(`BOL ${bol.number || ''} does not note a liftgate.`.replace('  ', ' '), { unit: 'event' });
  }

  if (line.category === 'lumper') {
    const receipt = (load.receipts || []).find((r) => r.type === 'lumper');
    if (!receipt) return unsupported('No lumper receipt is on file for the load.', { unit: 'event' });
    const cents = Math.round(receipt.amount * 100);
    const supported = (line.amount ?? 0) <= cents;
    return { ...base, unit: 'event', documentedQty: 1, supported, unsupportedCents: supported ? 0 : (line.amount ?? 0) - cents, evidence: `Lumper receipt ${receipt.number}: ${fmtMoney(cents)}` };
  }

  return unsupported(`The load documents hold no record that could support ${String(line.categoryLabel || line.category).toLowerCase()}.`, { unit: '' });
}

function proofSentence(p) {
  const qty = `${fmtQty(p.billedQty ?? 1)}${p.unit ? ` ${p.unit}` : ''}`;
  if (p.category === 'detention' && p.dwellMin != null) {
    return p.supported
      ? `Detention ${qty} at the ${p.where} is supported by the ${p.doc} times (arrived ${hhmm(p.arrived)}, departed ${hhmm(p.departed)}: ${fmtDuration(p.dwellMin)}, ${p.freeHours} h free).`
      : `Line ${p.lineNo} bills ${qty} of detention, but the ${p.doc} shows ${fmtQty(p.documentedQty)} h billable at the ${p.where} (arrived ${hhmm(p.arrived)}, departed ${hhmm(p.departed)}: ${fmtDuration(p.dwellMin)}, ${p.freeHours} h free). ${fmtMoney(p.unsupportedCents)} is not supported.`;
  }
  return p.supported ? `${p.label} ${qty}: ${p.evidence}.` : `Line ${p.lineNo} (${String(p.label).toLowerCase()}, ${fmtMoney(p.amountCents)}): ${p.evidence}`;
}

/**
 * ctx: { parsed, lines, vendor, po, rules, reference: { loads, dieselIndex } }
 * Returns { checks: [AUD-01..AUD-05], loadAudit } (loadAudit is stored on the run and shown on the review screen).
 */
export function carrierAuditChecks(ctx) {
  const { parsed, lines, vendor, po, rules, reference } = ctx;
  const f = parsed.fields;
  const ids = Object.keys(AUDIT_TITLES);
  const rest = (from, summary) => ids.slice(ids.indexOf(from)).map((id) => make(id, 'not_evaluated', summary));

  if (rules.carrierAuditCheck === false) {
    return { checks: rest('AUD-01', 'The carrier audit is turned off in the rules.'), loadAudit: { reason: 'rule_off' } };
  }
  if (!vendor) {
    return { checks: rest('AUD-01', 'No verified vendor, so the load documents are not looked up. Documents are never matched to an unconfirmed carrier.'), loadAudit: { reason: 'no_vendor' } };
  }

  // AUD-01 load documents ---------------------------------------------------------------------------
  const lr = f.loadRef;
  const noDocs = 'No load documents to compare with.';
  if (!lr || lr.value == null || lr.status !== 'ok') {
    const how = !lr || lr.status === 'not_found' ? 'No load / BOL number is printed' : lr.status === 'missing' ? 'The load / BOL number is blank' : `The load / BOL number is unclear ("${lr.raw ?? ''}")`;
    return {
      checks: [
        make('AUD-01', 'review', `${how}, so the rate confirmation, BOL and proof of delivery can't be pulled. Delivery is not confirmed.`, { compared: [v('Load / BOL # on invoice', lr && lr.value ? lr.value : 'Not read', 'invoice')], fields: ['loadRef'] }),
        ...rest('AUD-02', noDocs),
      ],
      loadAudit: { reason: 'no_load_ref' },
    };
  }
  const load = ((reference && reference.loads) || []).find((l) => normRef(l.loadRef) === normRef(lr.value)) || null;
  if (!load) {
    return {
      checks: [
        make('AUD-01', 'review', `No load record for ${lr.value} in the TMS sample data, so there is no rate confirmation, BOL or proof of delivery to check the invoice against.`, {
          compared: [v('Load / BOL # on invoice', lr.value, 'invoice'), v('TMS load record', 'Not found', 'documents')],
          fields: ['loadRef'],
        }),
        ...rest('AUD-02', noDocs),
      ],
      loadAudit: { reason: 'load_not_found', loadRef: lr.value },
    };
  }
  if (load.vendorId !== vendor.vendorId) {
    return {
      checks: [
        make('AUD-01', 'review', `Load ${load.loadRef} in the TMS belongs to carrier ${load.vendorId}, not ${vendor.name} (${vendor.vendorId}).`, {
          compared: [v('Load / BOL # on invoice', lr.value, 'invoice'), v('Carrier on the load record', load.vendorId, 'documents'), v('Carrier on the invoice', vendor.vendorId, 'database')],
          fields: ['loadRef'],
        }),
        ...rest('AUD-02', 'The load record belongs to another carrier, so its documents are not used.'),
      ],
      loadAudit: { reason: 'other_carrier', loadRef: load.loadRef },
    };
  }
  const rc = load.rateConfirmation || null;
  const bol = load.bol || null;
  const pod = load.pod || null;
  const docsOnFile = [rc && `rate confirmation ${rc.number}`, bol && `BOL ${bol.number}`, pod && pod.status !== 'missing' && 'a proof of delivery'].filter(Boolean);
  const docsText = docsOnFile.length > 1 ? `${docsOnFile.slice(0, -1).join(', ')} and ${docsOnFile[docsOnFile.length - 1]}` : docsOnFile.join('');
  const checks = [];
  checks.push(
    make('AUD-01', 'pass', `Load ${load.loadRef} is in the TMS with ${docsText || 'no documents'}.${po && load.poNumber !== po.poNumber ? ` Note: the load record lists ${load.poNumber}, the invoice was matched to ${po.poNumber}.` : ''}`, {
      compared: [
        v('Load / BOL # on invoice', lr.value, 'invoice'),
        v('TMS load record', `${load.loadRef} · ${load.mode} · ${load.poNumber}`, 'documents'),
        v('Documents on file', docsOnFile.join(' · ') || 'None', 'documents'),
      ],
      fields: ['loadRef'],
    })
  );

  const haulLines = lines.filter((l) => l.category === 'base_freight');
  const fuelLines = lines.filter((l) => l.category === 'fuel_surcharge');
  const haulCents = haulLines.every((l) => l.amount != null) ? haulLines.reduce((s, l) => s + l.amount, 0) : null;
  const fuelCents = fuelLines.every((l) => l.amount != null) ? fuelLines.reduce((s, l) => s + l.amount, 0) : null;
  const tol = Math.round((rules.arithmeticTolerance ?? 0.01) * 100);
  const audit = { reason: 'evaluated', loadRef: load.loadRef, load: structuredClone(load), vendorId: vendor.vendorId };

  // AUD-02 rate confirmation -----------------------------------------------------------------------
  if (!rc) {
    checks.push(make('AUD-02', 'review', `No rate confirmation is on file for load ${load.loadRef}, so the agreed rate can't be confirmed.`));
  } else if (rc.status !== 'signed') {
    checks.push(make('AUD-02', 'review', `Rate confirmation ${rc.number} for load ${load.loadRef} is not signed (status: ${rc.status}).`, { compared: [v('Rate confirmation', `${rc.number} · ${rc.status}`, 'documents')] }));
  } else if (!haulLines.length || haulCents == null) {
    checks.push(make('AUD-02', 'not_evaluated', 'No readable linehaul (base freight) amount on the invoice to compare with the rate confirmation.'));
  } else {
    const rcCents = Math.round(rc.linehaul * 100);
    const over = haulCents - rcCents;
    const fuelImpact = over > tol && fuelCents && haulCents ? Math.round((fuelCents * over) / haulCents) : 0;
    const fuelBasis = rc.fuel ? (rc.fuel.basis === 'fsc_table' ? `${rc.fuel.text || 'Carrier FSC table'} (checked by FSC-01)` : `Flat ${fmtMoney(Math.round((rc.fuel.amount || 0) * 100))}`) : 'Not stated';
    let outcome = 'pass';
    let summary;
    if (over > tol) {
      outcome = 'review';
      summary = `Linehaul ${fmtMoney(haulCents)} is ${fmtMoney(over)} above the signed rate confirmation ${rc.number} (${fmtMoney(rcCents)}, signed ${mdY(rc.signedAt)}).${fuelImpact ? ` Fuel billed as a percentage of linehaul adds ${fmtMoney(fuelImpact)}, so the invoice is ${fmtMoney(over + fuelImpact)} above the agreed terms.` : ''}`;
    } else if (over < -tol) {
      summary = `Linehaul ${fmtMoney(haulCents)} is ${fmtMoney(-over)} below rate confirmation ${rc.number} (${fmtMoney(rcCents)}); billing under the agreed rate is allowed (for example a partial billing).`;
    } else {
      summary = `Linehaul ${fmtMoney(haulCents)} matches signed rate confirmation ${rc.number} (signed ${mdY(rc.signedAt)} by ${rc.signedBy}).`;
    }
    let fuelFlat = null;
    if (rc.fuel && rc.fuel.basis === 'flat' && fuelCents != null) {
      const flat = Math.round((rc.fuel.amount || 0) * 100);
      if (fuelCents - flat > tol) {
        outcome = 'review';
        fuelFlat = fuelCents - flat;
        summary += ` Fuel ${fmtMoney(fuelCents)} is ${fmtMoney(fuelFlat)} above the flat fuel amount on the rate confirmation (${fmtMoney(flat)}).`;
      }
    }
    audit.rateConfirmation = { rcCents, haulCents, overCents: over, fuelImpactCents: fuelImpact, fuelBasis, outcome };
    checks.push(
      make('AUD-02', outcome, summary, {
        compared: [
          v('Linehaul on invoice', fmtMoney(haulCents), 'invoice'),
          v(`Linehaul on ${rc.number}`, fmtMoney(rcCents), 'documents'),
          v('Rate confirmation status', `Signed ${mdY(rc.signedAt)} · ${rc.signedBy}`, 'documents'),
          v('Fuel basis agreed', fuelBasis, 'documents'),
          v(over > 0 ? 'Billed above the agreed linehaul' : 'Difference', over > 0 ? fmtMoney(over) : over < 0 ? `${fmtMoney(-over)} under` : '$0.00', 'calculation'),
          v('Rounding tolerance', fmtMoney(tol), 'rules'),
        ],
        calculation: [
          `Invoice linehaul ${fmtMoney(haulCents)} − rate confirmation ${fmtMoney(rcCents)} = ${over >= 0 ? '+' : '−'}${fmtMoney(Math.abs(over))}  ${over > tol ? '✗ above the agreed rate' : '✓'}`,
          ...(fuelImpact ? [`Fuel effect: ${fmtMoney(fuelCents)} × ${fmtMoney(over)} ÷ ${fmtMoney(haulCents)} = ${fmtMoney(fuelImpact)} (fuel is billed as a percentage of linehaul)`] : []),
          ...(rc.note ? [`Rate confirmation note: ${rc.note}`] : []),
        ],
      })
    );
  }

  // AUD-03 bill of lading --------------------------------------------------------------------------
  const pickup = f.pickupDate;
  if (!bol || !bol.shipDate) {
    checks.push(make('AUD-03', 'review', `No bill of lading with a ship date is on file for load ${load.loadRef}.`));
  } else if (!pickup || pickup.value == null || pickup.status !== 'ok') {
    checks.push(
      make('AUD-03', 'info', `BOL ${bol.number} shows the load shipped ${mdY(bol.shipDate)}. The invoice prints no readable pickup date, so there is nothing to compare.`, {
        compared: [v('Pickup date on invoice', 'Not printed', 'invoice'), v(`Ship date on ${bol.number}`, mdY(bol.shipDate), 'documents')],
        fields: ['pickupDate'],
      })
    );
    audit.bol = { shipDate: bol.shipDate, pickupDate: null, match: null };
  } else if (pickup.value === bol.shipDate) {
    checks.push(
      make('AUD-03', 'pass', `Pickup ${mdY(pickup.value)} matches BOL ${bol.number} (shipped ${mdY(bol.shipDate)}, ${bol.pieces} ${bol.packaging}, ${bol.shipper} → ${bol.consignee}).`, {
        compared: [v('Pickup date on invoice', pickup.display, 'invoice'), v(`Ship date on ${bol.number}`, mdY(bol.shipDate), 'documents'), v('Shipper → consignee', `${bol.shipper} → ${bol.consignee}`, 'documents')],
        fields: ['pickupDate'],
      })
    );
    audit.bol = { shipDate: bol.shipDate, pickupDate: pickup.value, match: true };
  } else {
    let fuelText = '';
    let bolFuel = null;
    const compared = [v('Pickup date on invoice', pickup.display, 'invoice'), v(`Ship date on ${bol.number}`, mdY(bol.shipDate), 'documents'), v('Shipper → consignee', `${bol.shipper} → ${bol.consignee}`, 'documents')];
    const table = vendor.fuelSurcharge;
    const snapshot = reference && reference.dieselIndex;
    if (table && snapshot && fuelCents && haulCents) {
      const look = lookupIndexWeek(snapshot, bol.shipDate);
      if (look.entry) {
        const r = contractRate(table, look.entry.price);
        const tableCents = Math.round((haulCents * r.rateBp) / 10000);
        const diff = fuelCents - tableCents;
        bolFuel = { week: look.week, price: look.entry.price, tableBp: r.rateBp, tableCents, diffCents: diff };
        fuelText = ` FSC-01 used the pickup date printed on the invoice (week of ${mdY(indexWeekFor(pickup.value))}). At the BOL ship date (week of ${mdY(look.week)}, EIA diesel $${look.entry.price.toFixed(3)}/gal) the fuel table gives ${fmtRate(r.rateBp)} = ${fmtMoney(tableCents)}, ${diff > 0 ? `${fmtMoney(diff)} less than billed` : diff < 0 ? `${fmtMoney(-diff)} more than billed` : 'the same as billed'}.`;
        compared.push(v(`EIA diesel, week of ${mdY(look.week)}`, `$${look.entry.price.toFixed(3)}/gal`, 'reference'), v('Fuel table at the BOL date', `${fmtRate(r.rateBp)} = ${fmtMoney(tableCents)} (billed ${fmtMoney(fuelCents)})`, 'calculation'));
      }
    }
    checks.push(make('AUD-03', 'review', `The invoice says pickup ${mdY(pickup.value)}, but BOL ${bol.number} shows the load shipped ${mdY(bol.shipDate)}.${fuelText}`, { compared, fields: ['pickupDate'] }));
    audit.bol = { shipDate: bol.shipDate, pickupDate: pickup.value, match: false, fuel: bolFuel };
  }

  // AUD-04 proof of delivery -----------------------------------------------------------------------
  if (!pod || pod.status === 'missing') {
    checks.push(make('AUD-04', 'review', `No proof of delivery is on file for load ${load.loadRef}: delivery is not confirmed, so the invoice is not released.`, { compared: [v('Proof of delivery', 'Not on file', 'documents')] }));
    audit.pod = { status: 'missing', issues: ['No POD on file'] };
  } else if (pod.status !== 'signed') {
    checks.push(make('AUD-04', 'review', `The proof of delivery for load ${load.loadRef} is not signed (status: ${pod.status}).`, { compared: [v('Proof of delivery', pod.status, 'documents')] }));
    audit.pod = { status: pod.status, issues: ['POD not signed'] };
  } else {
    const issues = [];
    if (bol && bol.shipDate && pod.deliveredAt && pod.deliveredAt.slice(0, 10) < bol.shipDate) issues.push(`the POD delivery date ${mdY(pod.deliveredAt.slice(0, 10))} is before the BOL ship date ${mdY(bol.shipDate)}`);
    if (bol && bol.pieces != null && pod.piecesDelivered != null && pod.piecesDelivered < bol.pieces) issues.push(`${pod.piecesDelivered} of ${bol.pieces} ${bol.packaging} delivered`);
    for (const e of pod.exceptions || []) issues.push(e);
    const delivered = `${pod.piecesDelivered ?? '—'} of ${bol ? bol.pieces : '—'} ${bol ? bol.packaging : ''}`.trim();
    const compared = [
      v('Proof of delivery', `Signed by ${pod.receivedBy} · ${dateTime(pod.deliveredAt)}`, 'documents'),
      v('Pieces delivered', delivered, 'documents'),
      v('Exceptions noted', (pod.exceptions || []).length ? pod.exceptions.join('; ') : 'None', 'documents'),
    ];
    checks.push(
      issues.length
        ? make('AUD-04', 'review', `The POD signed by ${pod.receivedBy} on ${dateTime(pod.deliveredAt)} notes a problem: ${issues.join('; ')}. Hold the invoice until the claim is settled.`, { compared, flagLabel: 'delivery exception on the POD' })
        : make('AUD-04', 'pass', `Signed by ${pod.receivedBy} on ${dateTime(pod.deliveredAt)}: ${delivered} delivered, no exceptions.`, { compared })
    );
    audit.pod = { status: 'signed', issues };
  }

  // AUD-05 accessorial proof -----------------------------------------------------------------------
  const acc = lines.filter((l) => !CORE.has(l.category));
  if (!acc.length) {
    checks.push(make('AUD-05', 'not_evaluated', 'No accessorial charges are billed, so no accessorial proof is needed.'));
    audit.accessorials = [];
  } else {
    const proofs = acc.map((l) => accessorialProof(l, { load, vendor, rules }));
    const bad = proofs.filter((p) => !p.supported);
    const unsupported = bad.reduce((s, p) => s + (p.unsupportedCents || 0), 0);
    const compared = proofs.flatMap((p) => [
      v(`Line ${p.lineNo} ${String(p.label).toLowerCase()} billed`, `${fmtQty(p.billedQty ?? 1)}${p.unit ? ` ${p.unit}` : ''} = ${fmtMoney(p.amountCents)}`, 'invoice'),
      v(`Line ${p.lineNo} documented`, p.documentedQty != null && p.unit ? `${fmtQty(p.documentedQty)} ${p.unit} · ${p.evidence}` : p.evidence, 'documents'),
    ]);
    if (proofs.some((p) => p.category === 'detention')) compared.push(v('Detention rounding', `Up to ${Math.max(1, Number(rules.detentionRoundingMinutes) || 15)} min`, 'rules'));
    if (bad.length) compared.push(v('Not supported', fmtMoney(unsupported), 'calculation'));
    checks.push(
      make('AUD-05', bad.length ? 'review' : 'pass', bad.length ? bad.map(proofSentence).join(' ') : proofs.map(proofSentence).join(' '), {
        compared,
        calculation: proofs.map((p) => `Line ${p.lineNo} ${String(p.label).toLowerCase()}: billed ${fmtQty(p.billedQty ?? 1)}${p.unit ? ` ${p.unit}` : ''}, documented ${p.documentedQty != null ? fmtQty(p.documentedQty) : '—'}${p.unit ? ` ${p.unit}` : ''}  ${p.supported ? '✓' : `✗ ${fmtMoney(p.unsupportedCents)} not supported`}`),
      })
    );
    audit.accessorials = proofs;
    audit.unsupportedCents = unsupported;
  }

  audit.outcomes = Object.fromEntries(checks.map((c) => [c.id, c.outcome]));
  return { checks, loadAudit: audit };
}
