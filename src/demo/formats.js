// Fictional demo files in the other invoice formats, built from the same invoice designs as the demo PDFs
// (src/demo/catalog.js): an EDI 210 interchange, a CSV statement and an Excel statement. Used by
// scripts/make-format-samples.js for the sample files and by the server for one-click demo runs.
// Every company, number and address here is invented.

import { NUMBER_FORMATS, SPECS } from './catalog.js';
import { invoiceTotals } from './invoicePdf.js';
import { buildEdi210 } from '../intake/edi210.js';
import { writeCsv } from '../intake/csv.js';
import { writeXlsx } from '../intake/xlsx.js';

const SCAC = { 'V-1001': 'PLTL', 'V-1002': 'HVDX', 'V-1003': 'SCCC', 'V-1004': 'BXDC', 'V-1005': 'RIPX' };

/** Flattens a PDF invoice design into the values a structured file carries. */
export function specToRecord(spec) {
  const field = (label) => ((spec.fields.find((f) => f[0] === label) || [])[1] || '').trim();
  const ship = spec.shipment.join(' | ');
  const pickup = (ship.match(/(?:Picked up|Departed)\s+(\d{2}\/\d{2}\/\d{4})/i) || [])[1] || null;
  const place = (prefix) => {
    const line = (spec.shipment.find((s) => s.startsWith(prefix)) || '').slice(prefix.length).trim();
    const m = line.match(/^(.*?),\s*([A-Z]{2})\b/);
    return line ? { name: line, city: m ? m[1] : null, state: m ? m[2] : null } : null;
  };
  const totals = invoiceTotals(spec);
  const vendorId = field('Vendor ID:');
  return {
    invoiceNumber: field('Invoice No.:'),
    invoiceDate: field('Invoice Date:'),
    vendorName: spec.vendor.name,
    vendorId,
    scac: SCAC[vendorId] || null,
    poNumber: field('PO Number:'),
    loadRef: field('Load / BOL #:'),
    currency: field('Currency:'),
    terms: field('Terms:'),
    termsDays: Number((field('Terms:').match(/\d+/) || [])[0]) || null,
    pickupDate: pickup,
    origin: place('Origin:'),
    destination: place('Destination:'),
    items: spec.items.map((it) => ({
      desc: it.desc,
      qty: it.qty,
      rate: it.rate,
      amount: Math.round(it.qty * it.rate),
      acc: !!it.acc,
      kind: /fuel/i.test(it.desc) ? 'fuel' : it.acc ? 'acc' : 'linehaul',
      unit: /detention|hours?\b/i.test(it.desc) ? 'HR' : 'FR',
      code: /fuel/i.test(it.desc) ? 'FUE' : /detention/i.test(it.desc) ? 'DET' : /liftgate/i.test(it.desc) ? 'LFT' : /chassis/i.test(it.desc) ? 'CHS' : '400',
    })),
    subtotal: totals.subtotal,
    tax: totals.tax,
    total: totals.total,
    remit: spec.remit,
  };
}

const money = (c) => (c / 100).toFixed(2);

export function ediFile(records, { date }) {
  const sender = records[0].scac || 'DEMO';
  return Buffer.from(buildEdi210(records, { sender, date, control: 100 + (Number(String(records[0].invoiceNumber).replace(/\D/g, '').slice(-4)) || 1) }), 'latin1');
}

/** Prairie-style CSV statement: one row per invoice, one accessorial per row. */
export function csvStatement(records) {
  const header = ['Invoice #', 'Invoice Date', 'Carrier', 'Vendor ID', 'PO #', 'Load #', 'Pickup Date', 'Origin', 'Destination', 'Linehaul', 'Fuel Surcharge', 'Accessorial', 'Accessorial Qty', 'Accessorial Rate', 'Accessorial Amount', 'Subtotal', 'Total', 'Currency', 'Terms', 'Remit To'];
  const rows = records.map((r) => {
    const lh = r.items.find((i) => i.kind === 'linehaul');
    const fuel = r.items.find((i) => i.kind === 'fuel');
    const acc = r.items.find((i) => i.kind === 'acc');
    return [
      r.invoiceNumber,
      r.invoiceDate,
      r.vendorName,
      r.vendorId,
      r.poNumber,
      r.loadRef,
      r.pickupDate || '',
      r.origin ? r.origin.name : '',
      r.destination ? r.destination.name : '',
      lh ? money(lh.amount) : '',
      fuel ? money(fuel.amount) : '',
      acc ? acc.desc : '',
      acc ? String(acc.qty) : '',
      acc ? money(acc.rate) : '',
      acc ? money(acc.amount) : '',
      money(r.subtotal),
      money(r.total),
      r.currency,
      r.terms,
      r.remit.slice(1).join(', '),
    ];
  });
  const total = records.reduce((s, r) => s + r.total, 0);
  return Buffer.from(writeCsv([header, ...rows, ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Statement total', money(total), '', '', '']]), 'utf8');
}

/** Summit-style Excel statement: a title row above the header, different column names, real Excel dates. */
export function xlsxStatement(records, { title }) {
  const mdyToIso = (s) => {
    const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
  };
  const header = ['Carrier Name', 'Carrier ID', 'Inv No', 'Inv Date', 'PO Number', 'BOL #', 'Ship Date', 'Lane', 'Line Haul', 'Fuel', 'Accessorial Type', 'Accessorial Hours', 'Accessorial Rate', 'Accessorial Charge', 'Subtotal', 'Total Due', 'Currency', 'Terms'];
  const rows = records.map((r) => {
    const lh = r.items.find((i) => i.kind === 'linehaul');
    const fuel = r.items.find((i) => i.kind === 'fuel');
    const acc = r.items.find((i) => i.kind === 'acc');
    return [
      r.vendorName,
      r.vendorId,
      r.invoiceNumber,
      { date: mdyToIso(r.invoiceDate) },
      r.poNumber,
      r.loadRef,
      r.pickupDate ? { date: mdyToIso(r.pickupDate) } : null,
      r.origin && r.destination ? `${r.origin.city || r.origin.name} to ${r.destination.city || r.destination.name}` : '',
      lh ? { money: lh.amount / 100 } : null,
      fuel ? { money: fuel.amount / 100 } : null,
      acc ? acc.desc : null,
      acc ? acc.qty : null,
      acc ? { money: acc.rate / 100 } : null,
      acc ? { money: acc.amount / 100 } : null,
      { money: r.subtotal / 100 },
      { money: r.total / 100 },
      r.currency,
      r.terms,
    ];
  });
  return writeXlsx({
    sheetName: 'Statement',
    rows: [[{ bold: title }], header.map((h) => ({ bold: h })), ...rows],
    widths: [28, 11, 15, 12, 16, 11, 12, 26, 11, 10, 40, 10, 10, 12, 11, 11, 9, 8],
  });
}

// --- one-click demo scenarios -------------------------------------------------------------------------

const FORMAT_DEMOS = {
  'edi-210-batch': { format: 'edi', vendor: 'harbor', slug: 'harborview_edi-210', specs: ['fuelWithinTolerance', 'pickupDateMismatch'] },
  'csv-statement': { format: 'csv', vendor: 'prairie', slug: 'prairie-line_statement', specs: ['happyPath', 'rateConOverbill', 'podException'] },
  'xlsx-statement': { format: 'xlsx', vendor: 'summit', slug: 'summit-cold-chain_statement', specs: ['detentionWithinSchedule', 'fuelAboveIndex', 'detentionUnsupported'] },
};

export function isFormatScenario(id) {
  return Object.prototype.hasOwnProperty.call(FORMAT_DEMOS, id);
}

/** How many fresh invoice numbers one click of a format scenario uses (one per invoice in the file). */
export function formatInvoiceNumberCount(id) {
  return isFormatScenario(id) ? FORMAT_DEMOS[id].specs.length : 0;
}

/** Builds the file for one demo click: fresh invoice numbers, so the scenario can be replayed. */
export function buildFormatDemo(scenarioId, { allocate, date, sessionId }) {
  const plan = FORMAT_DEMOS[scenarioId];
  const records = plan.specs.map((key) => specToRecord(SPECS[key]({ invoiceNumber: allocate(NUMBER_FORMATS[plan.vendor]), date })));
  return buildFile(plan, records, { date, label: `isolated demo session ${sessionId}` });
}

/** Sample files (fixed invoice numbers) for scripts/make-format-samples.js. */
export function buildFormatSample(scenarioId, numbers, date) {
  const plan = FORMAT_DEMOS[scenarioId];
  const records = plan.specs.map((key, i) => specToRecord(SPECS[key]({ invoiceNumber: numbers[i], date })));
  return buildFile(plan, records, { date, label: 'fictional demo sample' });
}

function buildFile(plan, records, { date, label }) {
  const first = records[0].invoiceNumber;
  if (plan.format === 'edi') return { format: 'edi', fileName: `${first}_${plan.slug}.edi`, buffer: ediFile(records, { date }), records };
  if (plan.format === 'csv') return { format: 'csv', fileName: `${first}_${plan.slug}.csv`, buffer: csvStatement(records), records };
  return { format: 'xlsx', fileName: `${first}_${plan.slug}.xlsx`, buffer: xlsxStatement(records, { title: `${records[0].vendorName} - carrier statement (${label}; fictional demo data, not a real invoice)` }), records };
}
