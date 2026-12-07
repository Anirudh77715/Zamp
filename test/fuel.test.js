// Unit tests for FSC-01 (fuel surcharge vs the EIA weekly diesel index).
// The diesel prices come from the real EIA snapshot in src/data; the vendor tables are fictional fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { contractRate, fuelSurchargeCheck, indexWeekFor, lookupIndexWeek } from '../src/pipeline/fuel.js';
import { parseInvoice } from '../src/pipeline/parse.js';
import { extractPdfText } from '../src/pipeline/extract.js';
import { renderInvoicePdf } from '../src/demo/invoicePdf.js';
import { DEFAULT_RULES } from '../src/config/defaults.js';

const snapshot = JSON.parse(fs.readFileSync(new URL('../src/data/eia_diesel_weekly.json', import.meta.url), 'utf8'));
const vendors = JSON.parse(fs.readFileSync(new URL('../src/data/vendors.json', import.meta.url), 'utf8')).vendors;
const summit = vendors.find((v) => v.vendorId === 'V-1003');
const rules = { ...DEFAULT_RULES };

function ctx({ pickup = { value: '2026-12-01', status: 'ok', display: '12/01/2026' }, haul = 210000, fuel = 29400, vendor = summit, r = rules } = {}) {
  const lines = [];
  if (haul != null) lines.push({ category: 'base_freight', amount: haul });
  if (fuel != null) lines.push({ category: 'fuel_surcharge', amount: fuel });
  return { parsed: { fields: { pickupDate: pickup } }, lines, vendor, rules: r, reference: { dieselIndex: snapshot } };
}
const fsc = (o) => fuelSurchargeCheck(ctx(o));

test('the snapshot is the real EIA weekly series, dated Mondays, with its release date', () => {
  assert.equal(snapshot.source.series, 'PET.EMD_EPD2D_PTE_NUS_DPG.W');
  assert.equal(snapshot.source.releaseDate, '2026-12-01');
  assert.ok(snapshot.weeks.length >= 52);
  for (const w of snapshot.weeks) assert.equal(new Date(`${w.week}T00:00:00Z`).getUTCDay(), 1, w.week);
  assert.deepEqual(snapshot.weeks.at(-1), { week: '2026-11-30', price: 5.474 });
});

test('index week is the Monday on or before the pickup date', () => {
  assert.equal(indexWeekFor('2026-11-18'), '2026-11-16'); // Wednesday
  assert.equal(indexWeekFor('2026-11-16'), '2026-11-16'); // Monday itself
  assert.equal(indexWeekFor('2026-11-22'), '2026-11-16'); // Sunday
  assert.equal(indexWeekFor('2026-12-01'), '2026-11-30');
  assert.equal(indexWeekFor('2026-01-01'), '2025-12-29'); // across a year boundary
});

test('a week newer or older than the snapshot is reported, never replaced by a neighbouring week', () => {
  assert.equal(lookupIndexWeek(snapshot, '2026-11-03').entry.price, 6.292);
  assert.equal(lookupIndexWeek(snapshot, '2026-12-08').reason, 'after_snapshot');
  assert.equal(lookupIndexWeek(snapshot, '2025-01-15').reason, 'before_snapshot');
  const gappy = { weeks: snapshot.weeks.filter((w) => w.week !== '2026-11-16') };
  assert.equal(lookupIndexWeek(gappy, '2026-11-18').reason, 'gap');
});

test('table bands use floor semantics in exact integer units', () => {
  const t = summit.fuelSurcharge; // 14.0% at $5.90, 0.5% per $0.05
  assert.deepEqual([contractRate(t, 5.937).bands, contractRate(t, 5.937).rateBp], [0, 1400]);
  assert.deepEqual([contractRate(t, 5.95).bands, contractRate(t, 5.95).rateBp], [1, 1450]); // exactly one band up
  assert.deepEqual([contractRate(t, 5.474).bands, contractRate(t, 5.474).rateBp], [-9, 950]); // floor(-8.52) = -9
  assert.equal(contractRate({ ...t, minPct: 10 }, 5.474).rateBp, 1000);
  assert.equal(contractRate({ ...t, minPct: 10 }, 5.474).flooredAtMin, true);
});

test('fuel above the table beyond the tolerance -> review, with the overage and the reference source', () => {
  const { checks, fuelIndex } = fsc();
  const c = checks[0];
  assert.equal(c.id, 'FSC-01');
  assert.equal(c.outcome, 'review');
  assert.equal(c.flagLabel, 'fuel surcharge above the diesel-index table');
  assert.equal(fuelIndex.tableCents, 19950);
  assert.equal(fuelIndex.overTableCents, 9450);
  assert.equal(fuelIndex.toleranceCents, 525);
  assert.equal(fuelIndex.overLimitCents, 8925);
  assert.match(c.summary, /\$94\.50 above the table/);
  assert.deepEqual([...new Set(c.compared.map((x) => x.source))].sort(), ['calculation', 'database', 'invoice', 'reference', 'rules']);
  assert.ok(c.calculation.some((l) => /floor\(-8\.52\) = -9/.test(l)));
});

test('within the tolerance passes; billing below the table passes with a note', () => {
  const within = fsc({ fuel: 20400 }); // 9.71%: $4.50 over, tolerance $5.25
  assert.equal(within.checks[0].outcome, 'pass');
  assert.match(within.checks[0].summary, /inside the 0\.25 percentage points/);
  const edge = fsc({ fuel: 20475 }); // exactly table + tolerance
  assert.equal(edge.checks[0].outcome, 'pass');
  assert.equal(fsc({ fuel: 20476 }).checks[0].outcome, 'review');
  const below = fsc({ fuel: 18900 });
  assert.equal(below.checks[0].outcome, 'pass');
  assert.equal(below.fuelIndex.reason, 'below_table');
});

test('missing inputs are not evaluated, with the reason, and never fall back to the invoice date', () => {
  const reason = (o) => fsc(o).fuelIndex.reason;
  assert.equal(reason({ pickup: { value: null, status: 'not_found' } }), 'no_pickup_date');
  assert.match(fsc({ pickup: { value: null, status: 'not_found' } }).checks[0].summary, /invoice date is not used/);
  assert.equal(reason({ pickup: { value: null, status: 'uncertain', raw: '13/45/2026' } }), 'pickup_uncertain');
  assert.equal(reason({ pickup: { value: '2026-12-08', status: 'ok', display: '12/08/2026' } }), 'week_after_snapshot');
  assert.equal(reason({ vendor: null }), 'no_vendor');
  assert.equal(reason({ vendor: { ...summit, fuelSurcharge: undefined } }), 'no_table');
  assert.equal(reason({ fuel: null }), 'no_fuel_line');
  assert.equal(reason({ haul: null }), 'no_linehaul');
  assert.equal(reason({ r: { ...rules, fuelSurchargeCheck: false } }), 'rule_off');
  for (const o of [{ vendor: null }, { fuel: null }, { r: { ...rules, fuelSurchargeCheck: false } }]) assert.equal(fsc(o).checks[0].outcome, 'not_evaluated');
});

test('the tolerance rule changes the limit', () => {
  assert.equal(fsc({ r: { ...rules, fuelSurchargeTolerancePts: 4.25 } }).checks[0].outcome, 'review'); // limit 13.75% = $288.75
  const wide = fsc({ fuel: 29400, r: { ...rules, fuelSurchargeTolerancePts: 4.5 } });
  assert.equal(wide.fuelIndex.limitCents, 29400);
  assert.equal(wide.checks[0].outcome, 'pass');
});

// --- parser: pickup date ------------------------------------------------------------------------

async function parseShipment(shipment) {
  const pdf = await renderInvoicePdf({
    title: 'pickup parser fixture',
    vendor: { name: 'Fixture Freight LLC', lines: ['1 Test Way, Nowhere, TX 00000'], color: '#334155' },
    fields: [['Invoice No.:', 'FIX-1001'], ['Invoice Date:', '12/03/2026'], ['Vendor ID:', 'V-9999'], ['PO Number:', 'PO-2026-00001'], ['Currency:', 'USD']],
    shipment,
    items: [{ desc: 'Linehaul test lane', qty: 1, rate: 100000, acc: false }],
    tax: 0,
    remit: ['Fixture Freight LLC', '1 Test Way', 'Nowhere, TX 00000'],
  });
  return parseInvoice(await extractPdfText(pdf), rules).fields.pickupDate;
}

test('parser reads the pickup date with evidence, and reports a blank or unreadable one instead of guessing', async () => {
  const ok = await parseShipment(['Origin: A', 'Destination: B', 'Picked up 12/01/2026, delivered 12/02/2026']);
  assert.equal(ok.value, '2026-12-01');
  assert.equal(ok.status, 'ok');
  assert.equal(ok.evidence.bbox.length, 4);
  const blank = await parseShipment(['Origin: A', 'Pickup: TBD']);
  assert.equal(blank.value, null);
  assert.equal(blank.status, 'missing');
  const bad = await parseShipment(['Origin: A', 'Ship date: 13/45/2026']);
  assert.equal(bad.status, 'uncertain');
  assert.equal(bad.value, null);
  const deliveredOnly = await parseShipment(['Origin: A', 'Delivered 11/25/2026']);
  assert.equal(deliveredOnly.status, 'not_found');
});
