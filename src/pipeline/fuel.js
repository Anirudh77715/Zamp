// FSC-01: fuel surcharge vs the public EIA weekly diesel index.
//
// The diesel prices are REAL public reference data (U.S. EIA, stored as a dated snapshot in
// src/data/eia_diesel_weekly.json). The vendor fuel tables that apply them are FICTIONAL contract terms
// (src/data/vendors.json). Nothing is fetched while an invoice is processed, and nothing is guessed:
// if the pickup date, the vendor table or the index week is missing, the check is not evaluated, and the
// fuel line is still compared with the PO by AMT-05.

import { fmtMoney } from '../util.js';
import { result, v } from './checks.js';

const TITLE = 'Fuel surcharge vs EIA diesel index';
/** "Summit Cold Chain Carriers'", "Prairie Line Trucking LLC's". */
const possessive = (name) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);
const FLAG = 'fuel surcharge above the diesel-index table';

// Integer units keep the band arithmetic exact: prices in mills ($0.001), rates in basis points (0.01%).
const mills = (dollars) => Math.round(Number(dollars) * 1000);
const bp = (pct) => Math.round(Number(pct) * 100);

/** "9.5%", "15.0%", "15.13%". */
export function fmtRate(basisPoints) {
  if (basisPoints == null || !Number.isFinite(basisPoints)) return '—';
  return `${(basisPoints / 100).toFixed(basisPoints % 10 === 0 ? 1 : 2)}%`;
}
const fmtPrice = (dollars) => `$${Number(dollars).toFixed(3)}`;
const fmtStep = (dollars) => `$${Number(dollars).toFixed(2)}`;
const fmtPts = (pts) => `${Number(pts)} percentage point${Number(pts) === 1 ? '' : 's'}`;
/** ISO date -> MM/DD/YYYY, the format printed on the invoices. */
export const mdY = (iso) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '—');

/** The EIA survey week for a date: the Monday on or before it (EIA dates each weekly value by its Monday). */
export function indexWeekFor(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** Looks the pickup week up in the snapshot. Never falls back to a neighbouring week. */
export function lookupIndexWeek(snapshot, pickupIso) {
  const week = indexWeekFor(pickupIso);
  const weeks = (snapshot && snapshot.weeks) || [];
  if (!week || !weeks.length) return { week, entry: null, reason: 'no_snapshot' };
  const entry = weeks.find((w) => w.week === week) || null;
  if (entry) return { week, entry, reason: null };
  const first = weeks[0].week;
  const last = weeks[weeks.length - 1].week;
  return { week, entry: null, reason: week > last ? 'after_snapshot' : week < first ? 'before_snapshot' : 'gap', first, last };
}

/** The contract table rate for a diesel price: anchor % plus one step for every full price band above the anchor. */
export function contractRate(table, price) {
  const p = mills(price);
  const anchor = mills(table.anchorPrice);
  const step = mills(table.stepPrice);
  const exact = (p - anchor) / step;
  const bands = Math.floor(exact + 1e-9);
  const raw = bp(table.anchorPct) + bands * bp(table.stepPct);
  const floorBp = bp(table.minPct || 0);
  return { bands, exactBands: exact, rateBp: Math.max(raw, floorBp), flooredAtMin: raw < floorBp };
}

export function describeTable(t) {
  return `${fmtRate(bp(t.anchorPct))} at ${fmtPrice(t.anchorPrice)}/gal, ${fmtRate(bp(t.stepPct))} per ${fmtStep(t.stepPrice)} band${t.minPct ? `, min ${fmtRate(bp(t.minPct))}` : ''}`;
}

/** Recent weeks around the pickup week, stored on the run so the card shows what the check saw. */
function seriesAround(snapshot, week, before = 9, after = 3) {
  const weeks = snapshot.weeks || [];
  const i = weeks.findIndex((w) => w.week === week);
  if (i < 0) return weeks.slice(-before - 1);
  return weeks.slice(Math.max(0, i - before), Math.min(weeks.length, i + after + 1));
}

/**
 * ctx: { parsed, lines, vendor, rules, reference: { dieselIndex } }
 * Returns { checks: [FSC-01], fuelIndex } where fuelIndex is the record shown on the review screen.
 */
export function fuelSurchargeCheck(ctx) {
  const { parsed, lines, vendor, rules, reference } = ctx;
  const snapshot = reference && reference.dieselIndex;
  const tolPts = Number(rules.fuelSurchargeTolerancePts ?? 0.25);
  const rule = `The fuel surcharge must follow the vendor's contract fuel table applied to the EIA weekly U.S. No 2 diesel retail price for the pickup week (the Monday on or before the pickup date printed on the invoice). The table rate is the anchor rate plus one step for each full price band above the anchor price (minus one step for each band below). Billed fuel ÷ linehaul may be up to ${fmtPts(tolPts)} above the table rate. If the pickup date, the vendor table or that week's index value is missing, the check is not evaluated; the invoice date is never used instead.`;
  const base = { id: 'FSC-01', stage: 'amounts', title: TITLE, rule };
  const source = snapshot ? snapshot.source : null;
  const record = { outcome: 'not_evaluated', source, tolerancePts: tolPts };

  const notEvaluated = (summary, reason, extra = {}, compared = []) => ({
    checks: [result({ ...base, outcome: 'not_evaluated', summary, compared, fields: extra.fields || [] })],
    fuelIndex: { ...record, ...extra, reason, summary },
  });
  const fallback = ' The fuel line is still compared with the PO (AMT-05).';

  if (rules.fuelSurchargeCheck === false) return notEvaluated('The fuel surcharge vs diesel index check is turned off in the rules.' + fallback, 'rule_off');

  const fuelLines = lines.filter((l) => l.category === 'fuel_surcharge');
  const haulLines = lines.filter((l) => l.category === 'base_freight');
  if (!fuelLines.length) return notEvaluated('No fuel surcharge line on this invoice, so there is nothing to compare with the diesel index.', 'no_fuel_line');
  if (!haulLines.length) return notEvaluated(`No linehaul (base freight) line was read, so the fuel percentage can't be worked out.${fallback}`, 'no_linehaul');
  if ([...fuelLines, ...haulLines].some((l) => l.amount == null)) return notEvaluated(`A linehaul or fuel line has no readable amount.${fallback}`, 'amount_unknown');
  if (!vendor) return notEvaluated(`No verified vendor, so no contract fuel table applies. A table is never assumed for an unmatched vendor.${fallback}`, 'no_vendor');
  const table = vendor.fuelSurcharge;
  if (!table) return notEvaluated(`${vendor.name} has no contract fuel table in the vendor master.${fallback}`, 'no_table');

  const pickup = parsed.fields.pickupDate;
  const fuelCents = fuelLines.reduce((s, l) => s + l.amount, 0);
  const haulCents = haulLines.reduce((s, l) => s + l.amount, 0);
  const billedBp = Math.round((fuelCents * 10000) / haulCents);
  const known = { vendorId: vendor.vendorId, vendorName: vendor.name, table, fuelCents, linehaulCents: haulCents, billedBp };
  const billedRow = v('Fuel surcharge on invoice', `${fmtMoney(fuelCents)} = ${fmtRate(billedBp)} of ${fmtMoney(haulCents)} linehaul`, 'invoice');
  const tableRow = v(`${vendor.name} fuel table (fictional contract)`, describeTable(table), 'database');

  if (!pickup || pickup.value == null || pickup.status !== 'ok') {
    const printed = pickup && pickup.status === 'uncertain';
    return notEvaluated(
      printed
        ? `The pickup date could not be read with confidence ("${pickup.raw ?? ''}"), so the diesel-index week can't be chosen. The invoice date is not used instead.${fallback}`
        : `No pickup or ship date is printed on the invoice, so the diesel-index week can't be chosen. The invoice date is not used instead.${fallback}`,
      printed ? 'pickup_uncertain' : 'no_pickup_date',
      { ...known, fields: ['pickupDate'] },
      [v('Pickup date on invoice', printed ? `Unclear: "${pickup.raw ?? ''}"` : 'Not printed', 'invoice'), tableRow, billedRow]
    );
  }

  const look = lookupIndexWeek(snapshot, pickup.value);
  if (!look.entry) {
    const latest = source ? `The stored EIA snapshot ends with the week of ${mdY(look.last)} (released ${mdY(source.releaseDate)}); refresh it with "npm run refresh-diesel".` : 'No EIA snapshot is loaded.';
    const why =
      look.reason === 'after_snapshot'
        ? `Pickup ${mdY(pickup.value)} falls in the week of ${mdY(look.week)}, which is newer than the stored EIA data. ${latest}`
        : look.reason === 'before_snapshot'
          ? `Pickup ${mdY(pickup.value)} is before the first week in the stored EIA snapshot (${mdY(look.first)}).`
          : look.reason === 'gap'
            ? `The stored EIA snapshot has no value for the week of ${mdY(look.week)}. A neighbouring week is not used instead.`
            : latest;
    return notEvaluated(
      `${why}${fallback}`,
      `week_${look.reason}`,
      { ...known, pickupDate: pickup.value, week: look.week, fields: ['pickupDate'] },
      [v('Pickup date on invoice', pickup.display, 'invoice'), v('EIA diesel index week', `Week of ${mdY(look.week)}: not in the snapshot`, 'reference'), tableRow, billedRow]
    );
  }

  const price = look.entry.price;
  const rate = contractRate(table, price);
  const tableCents = Math.round((haulCents * rate.rateBp) / 10000);
  const tolCents = Math.round((haulCents * bp(tolPts)) / 10000);
  const limitCents = tableCents + tolCents;
  const overTable = fuelCents - tableCents;
  const overLimit = Math.max(0, fuelCents - limitCents);
  const outcome = overLimit > 0 ? 'review' : 'pass';
  const weekText = `week of ${mdY(look.week)}`;

  let summary;
  if (outcome === 'review') {
    summary = `Fuel ${fmtMoney(fuelCents)} is ${fmtRate(billedBp)} of linehaul, but ${possessive(vendor.name)} fuel table gives ${fmtRate(rate.rateBp)} (${fmtMoney(tableCents)}) for EIA diesel at ${fmtPrice(price)}/gal (${weekText}, the pickup week). That is ${fmtMoney(overTable)} above the table, beyond the ${fmtPts(tolPts)} (${fmtMoney(tolCents)}) tolerance.`;
  } else if (overTable === 0) {
    summary = `Fuel ${fmtMoney(fuelCents)} is exactly the table rate of ${fmtRate(rate.rateBp)} for EIA diesel at ${fmtPrice(price)}/gal (${weekText}, the pickup week).`;
  } else if (overTable < 0) {
    summary = `Fuel ${fmtMoney(fuelCents)} (${fmtRate(billedBp)}) is ${fmtMoney(-overTable)} below the table rate of ${fmtRate(rate.rateBp)} for EIA diesel at ${fmtPrice(price)}/gal (${weekText}). Billing under the table is allowed.`;
  } else {
    summary = `Fuel ${fmtMoney(fuelCents)} (${fmtRate(billedBp)}) is ${fmtMoney(overTable)} above the table rate of ${fmtRate(rate.rateBp)} for EIA diesel at ${fmtPrice(price)}/gal (${weekText}), inside the ${fmtPts(tolPts)} (${fmtMoney(tolCents)}) tolerance.`;
  }

  const bandsText = `floor((${fmtPrice(price)} − ${fmtPrice(table.anchorPrice)}) ÷ ${fmtStep(table.stepPrice)}) = floor(${rate.exactBands.toFixed(2)}) = ${rate.bands}`;
  const calculation = [
    `Pickup ${mdY(pickup.value)} → EIA week of ${mdY(look.week)} (Monday on or before pickup): ${fmtPrice(price)}/gal, from the snapshot released ${mdY(source.releaseDate)}`,
    `Price bands from the anchor: ${bandsText}`,
    `Table rate: ${fmtRate(bp(table.anchorPct))} ${rate.bands < 0 ? '−' : '+'} ${Math.abs(rate.bands)} × ${fmtRate(bp(table.stepPct))} = ${fmtRate(rate.rateBp)}${rate.flooredAtMin ? ' (raised to the table minimum)' : ''}`,
    `Table amount: ${fmtMoney(haulCents)} × ${fmtRate(rate.rateBp)} = ${fmtMoney(tableCents)}`,
    `Billed: ${fmtMoney(fuelCents)} ÷ ${fmtMoney(haulCents)} = ${fmtRate(billedBp)}`,
    `Limit: ${fmtMoney(tableCents)} + ${fmtPts(tolPts)} (${fmtMoney(tolCents)}) = ${fmtMoney(limitCents)} → billed ${fmtMoney(fuelCents)} ${overLimit ? `is ${fmtMoney(overLimit)} over the limit ✗` : '✓'}`,
  ];

  const check = result({
    ...base,
    outcome,
    summary,
    ...(outcome === 'review' ? { flagLabel: FLAG } : {}),
    compared: [
      v('Pickup date on invoice', pickup.display, 'invoice'),
      v('EIA diesel index week', `Week of ${mdY(look.week)} (Monday on or before pickup)`, 'reference'),
      v('EIA U.S. No 2 diesel retail price', `${fmtPrice(price)}/gal · released ${mdY(source.releaseDate)}`, 'reference'),
      tableRow,
      v('Table rate for that price', `${fmtRate(rate.rateBp)} of linehaul = ${fmtMoney(tableCents)}`, 'calculation'),
      billedRow,
      v('Tolerance above the table', `${fmtPts(tolPts)} = ${fmtMoney(tolCents)}`, 'rules'),
      v(overTable >= 0 ? 'Billed above the table' : 'Billed below the table', fmtMoney(Math.abs(overTable)), 'calculation'),
    ],
    calculation,
    fields: ['pickupDate'],
  });

  return {
    checks: [check],
    fuelIndex: {
      ...record,
      ...known,
      outcome,
      summary,
      reason: outcome === 'review' ? 'over_table' : overTable < 0 ? 'below_table' : 'within',
      pickupDate: pickup.value,
      week: look.week,
      price,
      bands: rate.bands,
      tableBp: rate.rateBp,
      tableCents,
      toleranceCents: tolCents,
      limitCents,
      overTableCents: overTable,
      overLimitCents: overLimit,
      series: seriesAround(snapshot, look.week),
    },
  };
}
