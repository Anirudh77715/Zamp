// Unit tests for the carrier audit (AUD-01..05). Load records are the fictional TMS fixtures in src/data/loads.json;
// the diesel prices are the real EIA snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { accessorialProof, carrierAuditChecks, facilityFor, fmtDuration } from '../src/pipeline/audit.js';
import { DEFAULT_RULES } from '../src/config/defaults.js';

const read = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8'));
const loads = read('../src/data/loads.json').loads;
const vendors = read('../src/data/vendors.json').vendors;
const dieselIndex = read('../src/data/eia_diesel_weekly.json');
const prairie = vendors.find((v) => v.vendorId === 'V-1001');
const harbor = vendors.find((v) => v.vendorId === 'V-1002');
const rules = { ...DEFAULT_RULES };
const load = (ref) => structuredClone(loads.find((l) => l.loadRef === ref));

const detention = (qty, desc = 'Detention at consignee (beyond 2 free hours)', rate = 7500) => ({ lineNo: 3, category: 'detention', categoryLabel: 'Detention', description: desc, qty, rate, amount: Math.round(qty * rate) });
const happyLines = () => [
  { lineNo: 1, category: 'base_freight', amount: 285000 },
  { lineNo: 2, category: 'fuel_surcharge', amount: 43120 },
  detention(1.5),
];

function run({ loadRef = 'LD-88412', pickup = '2026-11-18', lines = happyLines(), vendor = prairie, r = rules, loadsList = loads, loadStatus = 'ok' } = {}) {
  const fields = {
    loadRef: loadRef == null ? { value: null, status: 'not_found' } : { value: loadRef, status: loadStatus, raw: loadRef },
    pickupDate: pickup == null ? { value: null, status: 'not_found' } : { value: pickup, status: 'ok', display: `${pickup.slice(5, 7)}/${pickup.slice(8, 10)}/${pickup.slice(0, 4)}` },
  };
  return carrierAuditChecks({ parsed: { fields }, lines, vendor, po: null, rules: r, reference: { loads: loadsList, dieselIndex } });
}
const outcomes = (res) => Object.fromEntries(res.checks.map((c) => [c.id, c.outcome]));
const check = (res, id) => res.checks.find((c) => c.id === id);

test('detention facility comes from the line wording, never assumed', () => {
  assert.equal(facilityFor('Detention at shipper (beyond 2 free hours)'), 'pickup');
  assert.equal(facilityFor('Detention at consignee'), 'delivery');
  assert.equal(facilityFor('Detention at receiver'), 'delivery');
  assert.equal(facilityFor('Detention'), null);
  assert.equal(fmtDuration(200), '3 h 20 min');
});

test('detention proof: dwell minus free time, rounded up to the rule increment', () => {
  const l = load('LD-93305'); // POD at the receiver 08:10 to 11:30 = 3 h 20 min, 2 h free
  const p = accessorialProof(detention(3, 'Detention at receiver', 8000), { load: l, vendor: prairie, rules });
  assert.equal(p.dwellMin, 200);
  assert.equal(p.documentedQty, 1.5); // 80 min -> 90 min with 15-min rounding
  assert.equal(p.supported, false);
  assert.equal(p.unsupportedCents, 12000);
  const coarse = accessorialProof(detention(1.5, 'Detention at receiver', 8000), { load: l, vendor: prairie, rules: { ...rules, detentionRoundingMinutes: 60 } });
  assert.equal(coarse.documentedQty, 2);
  assert.equal(coarse.supported, true);
  const vague = accessorialProof(detention(1, 'Detention', 8000), { load: l, vendor: prairie, rules });
  assert.equal(vague.supported, false);
  assert.match(vague.evidence, /does not say whether/);
});

test('chassis days come from the terminal gate records; a liftgate needs a BOL note; other types need a record', () => {
  const l = load('CN-MSKU7731042'); // out 11/09, in 11/10
  const chassis = (qty) => ({ lineNo: 3, category: 'chassis', categoryLabel: 'Chassis', description: 'Chassis rental', qty, rate: 4500, amount: qty * 4500 });
  assert.equal(accessorialProof(chassis(2), { load: l, vendor: harbor, rules }).supported, true);
  const three = accessorialProof(chassis(3), { load: l, vendor: harbor, rules });
  assert.equal(three.supported, false);
  assert.equal(three.unsupportedCents, 4500);
  const lift = { lineNo: 3, category: 'liftgate', categoryLabel: 'Liftgate', description: 'Liftgate', qty: 1, rate: 9500, amount: 9500 };
  assert.equal(accessorialProof(lift, { load: l, vendor: harbor, rules }).supported, false);
  const noted = { ...l, bol: { ...l.bol, notedAccessorials: ['liftgate'] } };
  assert.equal(accessorialProof(lift, { load: noted, vendor: harbor, rules }).supported, true);
  const storage = { lineNo: 4, category: 'storage', categoryLabel: 'Storage', description: 'Storage', qty: 1, rate: 6000, amount: 6000 };
  assert.equal(accessorialProof(storage, { load: l, vendor: harbor, rules }).supported, false);
});

test('a clean load passes all five checks, citing the documents', () => {
  const res = run();
  assert.deepEqual(outcomes(res), { 'AUD-01': 'pass', 'AUD-02': 'pass', 'AUD-03': 'pass', 'AUD-04': 'pass', 'AUD-05': 'pass' });
  assert.ok(check(res, 'AUD-01').compared.some((x) => x.source === 'documents'));
  assert.equal(res.loadAudit.load.loadRef, 'LD-88412'); // a copy of the record is kept on the run
});

test('missing load number, unknown load or another carrier -> AUD-01 review, the rest not evaluated', () => {
  for (const o of [{ loadRef: null }, { loadRef: 'LD-00000' }, { loadRef: 'LD-88412', vendor: harbor }, { loadRef: 'LD-884', loadStatus: 'uncertain' }]) {
    const res = run(o);
    assert.equal(check(res, 'AUD-01').outcome, 'review', JSON.stringify(o));
    assert.ok(['AUD-02', 'AUD-03', 'AUD-04', 'AUD-05'].every((id) => check(res, id).outcome === 'not_evaluated'));
  }
  assert.equal(check(run({ vendor: null }), 'AUD-01').outcome, 'not_evaluated');
  assert.ok(run({ r: { ...rules, carrierAuditCheck: false } }).checks.every((c) => c.outcome === 'not_evaluated'));
});

test('rate confirmation: above it is review with the fuel effect; below it (partial billing) passes; unsigned is review', () => {
  const over = run({ loadRef: 'LD-93118', pickup: '2026-11-24', lines: [{ lineNo: 1, category: 'base_freight', amount: 185000 }, { lineNo: 2, category: 'fuel_surcharge', amount: 23125 }] });
  assert.equal(check(over, 'AUD-02').outcome, 'review');
  assert.equal(over.loadAudit.rateConfirmation.overCents, 15000);
  assert.equal(over.loadAudit.rateConfirmation.fuelImpactCents, 1875);
  const partial = run({ lines: [{ lineNo: 1, category: 'base_freight', amount: 140000 }, { lineNo: 2, category: 'fuel_surcharge', amount: 21100 }] });
  assert.equal(check(partial, 'AUD-02').outcome, 'pass');
  assert.match(check(partial, 'AUD-02').summary, /partial billing/);
  const unsigned = loads.map((l) => (l.loadRef === 'LD-88412' ? { ...l, rateConfirmation: { ...l.rateConfirmation, status: 'draft' } } : l));
  assert.equal(check(run({ loadsList: unsigned }), 'AUD-02').outcome, 'review');
});

test('BOL: a different pickup date is review with the fuel effect at the BOL week; no pickup date is info only', () => {
  const res = run({ loadRef: 'CN-MRKU4410277', vendor: harbor, pickup: '2026-11-02', lines: [{ lineNo: 1, category: 'base_freight', amount: 132000 }, { lineNo: 2, category: 'fuel_surcharge', amount: 25740 }] });
  assert.equal(check(res, 'AUD-03').outcome, 'review');
  assert.deepEqual(res.loadAudit.bol.fuel, { week: '2026-11-23', price: 5.695, tableBp: 1350, tableCents: 17820, diffCents: 7920 });
  assert.ok(check(res, 'AUD-03').compared.some((x) => x.source === 'reference'));
  assert.equal(check(run({ pickup: null }), 'AUD-03').outcome, 'info');
});

test('POD: missing, unsigned, short or with exceptions -> review', () => {
  const variant = (pod) => loads.map((l) => (l.loadRef === 'LD-88412' ? { ...l, pod } : l));
  const base = load('LD-88412').pod;
  assert.equal(check(run({ loadsList: variant(undefined) }), 'AUD-04').outcome, 'review');
  assert.equal(check(run({ loadsList: variant({ ...base, status: 'unsigned' }) }), 'AUD-04').outcome, 'review');
  assert.equal(check(run({ loadsList: variant({ ...base, piecesDelivered: 20 }) }), 'AUD-04').outcome, 'review');
  const exc = run({ loadRef: 'LD-93460', pickup: '2026-11-25', lines: [{ lineNo: 1, category: 'base_freight', amount: 128000 }, { lineNo: 2, category: 'fuel_surcharge', amount: 16000 }] });
  assert.equal(check(exc, 'AUD-04').outcome, 'review');
  assert.match(check(exc, 'AUD-04').summary, /22 of 24 pallets delivered; 2 of 24 pallets refused/);
  assert.equal(check(exc, 'AUD-04').flagLabel, 'delivery exception on the POD');
});

test('accessorial proof drives AUD-05; no accessorials means not evaluated', () => {
  const res = run({ lines: [...happyLines().slice(0, 2), detention(3)] }); // 3 h billed, 1.5 h on the POD
  assert.equal(check(res, 'AUD-05').outcome, 'review');
  assert.equal(res.loadAudit.unsupportedCents, 11250);
  assert.equal(check(run({ lines: happyLines().slice(0, 2) }), 'AUD-05').outcome, 'not_evaluated');
});
