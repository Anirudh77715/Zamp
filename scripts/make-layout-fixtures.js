// Writes fictional carrier invoices in layouts unlike the demo invoices, for the extraction benchmark in
// test/fixtures/layouts (npm run accuracy). Existing files are never rewritten. All names, numbers and addresses are
// fictional. Usage: node scripts/make-layout-fixtures.js

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'layouts');
const FICTIONAL = 'Fictional sample for testing. All names, numbers and addresses are invented. Not a payment demand.';

function write(file, draw) {
  const out = path.join(DIR, file);
  if (fs.existsSync(out)) return console.log(`kept    ${file}`);
  const doc = new PDFDocument({ size: 'LETTER', margin: 40, info: { Title: file, CreationDate: new Date('2026-08-01T00:00:00Z') } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', resolve));
  draw(doc);
  doc.end();
  return done.then(() => {
    fs.writeFileSync(out, Buffer.concat(chunks));
    console.log(`wrote   ${file}`);
  });
}

const t = (doc, s, x, y, o = {}) => doc.text(s, x, y, { lineBreak: false, ...o });
const right = (doc, s, xRight, y) => t(doc, s, xRight - doc.widthOfString(s), y);

// Stacked header boxes (label above value, no colons), item-code table, totals printed as single text runs with a
// payment already received, and the remit-to address on one line.
const stacked = (doc) => {
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111');
  t(doc, 'Keystone Lane Logistics Inc.', 40, 40);
  doc.font('Helvetica').fontSize(8).fillColor('#444');
  t(doc, '515 Market Street, Harrisburg, PA 17101  ·  dispatch@keystonelane.example', 40, 64);
  doc.font('Helvetica-Bold').fontSize(14).fillColor('#111');
  t(doc, 'FREIGHT INVOICE', 420, 40);
  const boxes = [
    ['INVOICE #', 'KLL-48213'],
    ['DATE', '07/14/2026'],
    ['TERMS', 'Net 45'],
    ['CUSTOMER PO #', '4471-0098'],
    ['SHIP DATE', '07/09/2026'],
    ['PRO NUMBER', '7730021984'],
  ];
  boxes.forEach(([label, value], i) => {
    const x = 40 + (i % 3) * 180;
    const y = 100 + Math.floor(i / 3) * 40;
    doc.rect(x, y, 170, 32).lineWidth(0.5).strokeColor('#999').stroke();
    doc.font('Helvetica-Bold').fontSize(7).fillColor('#666');
    t(doc, label, x + 6, y + 5);
    doc.font('Helvetica').fontSize(10).fillColor('#111');
    t(doc, value, x + 6, y + 16);
  });
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#111');
  t(doc, 'BILL TO', 40, 200);
  doc.font('Helvetica').fontSize(9);
  t(doc, 'Harmon Paper Products Co., Accounts Payable', 40, 212);
  t(doc, '90 Mill Road, Albany, NY 12205', 40, 224);
  // Table
  const cols = { item: 40, desc: 100, qty: 380, unit: 470, ext: 572 };
  doc.font('Helvetica-Bold').fontSize(8);
  t(doc, 'Item', cols.item, 260);
  t(doc, 'Description', cols.desc, 260);
  right(doc, 'Qty', cols.qty, 260);
  right(doc, 'Unit Price', cols.unit, 260);
  right(doc, 'Ext. Amount', cols.ext, 260);
  doc.moveTo(40, 272).lineTo(572, 272).lineWidth(0.5).strokeColor('#999').stroke();
  const rows = [
    ['LH-01', 'Linehaul, Harrisburg PA to Albany NY', '1', '1,640.00', '1,640.00'],
    ['FS-01', 'Fuel surcharge (24% of linehaul)', '1', '393.60', '393.60'],
    ['AC-07', 'Driver assist unload, hours', '2', '58.20', '116.40'],
  ];
  doc.font('Helvetica').fontSize(9);
  rows.forEach(([item, desc, qty, unit, ext], i) => {
    const y = 280 + i * 16;
    t(doc, item, cols.item, y);
    t(doc, desc, cols.desc, y);
    right(doc, qty, cols.qty, y);
    right(doc, unit, cols.unit, y);
    right(doc, ext, cols.ext, y);
  });
  doc.font('Helvetica').fontSize(9);
  ['Subtotal: $2,150.00', 'Sales tax: $0.00', 'Less payment received: ($200.00)'].forEach((s, i) => right(doc, s, 572, 350 + i * 14));
  doc.font('Helvetica-Bold').fontSize(11);
  right(doc, 'Balance due: $1,950.00', 572, 396);
  doc.font('Helvetica').fontSize(8).fillColor('#444');
  t(doc, 'All amounts in USD.', 40, 350);
  t(doc, 'Remit to: Keystone Lane Logistics Inc., PO Box 7721, Harrisburg, PA 17105', 40, 440);
  doc.fontSize(7).fillColor('#888');
  t(doc, FICTIONAL, 40, 740);
};

// Label and value in separate columns of a header table (no colons), a drayage charge table headed
// "Charge Description / Amount", no subtotal or tax line, and a REMIT TO block with an email under the address.
const columns = (doc) => {
  doc.font('Helvetica-Bold').fontSize(16).fillColor('#0b3b5a');
  t(doc, 'Gulf Coast Drayage LLC', 40, 40);
  doc.font('Helvetica').fontSize(8).fillColor('#444');
  t(doc, 'Port drayage and container logistics', 40, 60);
  doc.font('Helvetica-Bold').fontSize(13).fillColor('#0b3b5a');
  t(doc, 'INVOICE', 480, 40);
  const head = [
    ['Invoice Number', 'GCD-00917'],
    ['Invoice Date', '2026-08-03'],
    ['PO Number', 'PO-2026-07311'],
    ['Container', 'MSCU 4415029'],
    ['Pickup Date', '2026-07-29'],
    ['Terms', 'Due on receipt'],
    ['Currency', 'USD'],
  ];
  head.forEach(([label, value], i) => {
    const y = 96 + i * 15;
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#333');
    t(doc, label, 330, y);
    doc.font('Helvetica').fontSize(9).fillColor('#111');
    t(doc, value, 440, y);
  });
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#333');
  t(doc, 'CUSTOMER', 40, 96);
  doc.font('Helvetica').fontSize(9).fillColor('#111');
  t(doc, 'Baytown Home Supply Inc.', 40, 108);
  t(doc, '4100 Decker Drive, Baytown, TX 77520', 40, 120);
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#0b3b5a');
  t(doc, 'Charge Description', 40, 240);
  right(doc, 'Amount', 572, 240);
  doc.moveTo(40, 252).lineTo(572, 252).lineWidth(0.5).strokeColor('#0b3b5a').stroke();
  const rows = [
    ['Drayage, Port of Houston to Baytown warehouse', '$850.00'],
    ['Chassis rental, 3 days', '$105.00'],
    ['Pre-pull and yard storage', '$150.00'],
    ['Fuel surcharge 22%', '$187.00'],
  ];
  doc.font('Helvetica').fontSize(9).fillColor('#111');
  rows.forEach(([d, a], i) => {
    t(doc, d, 40, 260 + i * 16);
    right(doc, a, 572, 260 + i * 16);
  });
  doc.font('Helvetica-Bold').fontSize(9);
  t(doc, 'Total Charges', 400, 340);
  right(doc, '$1,292.00', 572, 340);
  doc.fontSize(11);
  t(doc, 'Amount Due', 400, 358);
  right(doc, '$1,292.00', 572, 358);
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#333');
  t(doc, 'REMIT TO', 40, 420);
  doc.font('Helvetica').fontSize(9).fillColor('#111');
  ['Gulf Coast Drayage LLC', '2200 Barbours Cut Blvd', 'La Porte, TX 77571', 'ar@gulfcoastdrayage.example'].forEach((s, i) => t(doc, s, 40, 432 + i * 12));
  doc.fontSize(7).fillColor('#888');
  t(doc, FICTIONAL, 40, 740);
};

fs.mkdirSync(DIR, { recursive: true });
await write('keystone-lane-logistics_stacked-labels.pdf', stacked);
await write('gulf-coast-drayage_label-columns.pdf', columns);
