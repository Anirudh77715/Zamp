// Draws a fictional demo invoice PDF (pdfkit) and returns it as a Buffer.
// Used by scripts/make-demo-invoices.js for the sample files and by the server to generate a fresh
// invoice (new invoice number) for each one-click demo run. Every company and number is invented.

import PDFDocument from 'pdfkit';

const BUYER = ['Cobalt Ridge Logistics, Inc.', 'Accounts Payable', '4100 Demo Parkway', 'Columbus, OH 43219'];
const FOOTER = 'Fictional demo document created for the PS-4 case study. Not a real invoice; no real company, account or payment is represented.';

export const cents = (dollars) => Math.round(dollars * 100);
const fmt = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function rtext(doc, str, right, y, opts = {}) {
  const w = doc.widthOfString(str);
  doc.text(str, right - w, y, { lineBreak: false, ...opts });
}

function blobPath(cx, cy, r) {
  // Deterministic irregular "ink smudge" outline (vector shape, no text).
  const pts = [];
  const n = 14;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const wobble = 0.72 + 0.28 * Math.sin(i * 2.7) + 0.12 * Math.cos(i * 5.1);
    pts.push([cx + Math.cos(a) * r * 1.25 * wobble, cy + Math.sin(a) * r * 0.8 * wobble]);
  }
  let d = `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)} `;
  for (let i = 1; i <= n; i++) {
    const p = pts[i % n];
    const prev = pts[i - 1];
    const mx = (prev[0] + p[0]) / 2;
    const my = (prev[1] + p[1]) / 2;
    d += `Q ${prev[0].toFixed(2)} ${prev[1].toFixed(2)} ${mx.toFixed(2)} ${my.toFixed(2)} `;
  }
  return d + 'Z';
}

function toBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
}

/** Totals the invoice spec the same way the PDF prints them (cents). */
export function invoiceTotals(inv) {
  let freight = 0;
  let accessorial = 0;
  for (const it of inv.items) {
    const amount = Math.round(it.qty * it.rate);
    if (it.acc) accessorial += amount;
    else freight += amount;
  }
  const subtotal = freight + accessorial;
  return { freight, accessorial, subtotal, tax: inv.tax || 0, total: subtotal + (inv.tax || 0) };
}

/**
 * @param inv { title, vendor:{name,lines,color}, fields:[[label,value,opts]], shipment:[...], items:[{desc,qty,rate(cents),acc}],
 *              tax, remit:[...], stamp?, handNote?, footerNote? }
 */
export function renderInvoicePdf(inv) {
  const doc = new PDFDocument({
    size: 'LETTER',
    margin: 0,
    info: {
      Title: `Fictional demo invoice - ${inv.title}`,
      Author: 'PS-4 case study demo generator',
      Subject: 'FICTIONAL DEMO DATA - not a real invoice',
    },
  });
  const done = toBuffer(doc);

  const L = 48;
  const R = 564;
  const ink = '#0f172a';
  const muted = '#64748b';

  // Faint diagonal watermark (rotated text; the extractor ignores rotated text).
  doc.save();
  doc.rotate(-32, { origin: [306, 430] });
  doc.font('Helvetica-Bold').fontSize(64).fillColor('#0f172a').fillOpacity(0.045);
  doc.text('FICTIONAL DEMO', 60, 400, { lineBreak: false });
  doc.restore();
  doc.fillOpacity(1);

  // Letterhead
  doc.rect(0, 0, 612, 7).fill(inv.vendor.color);
  doc.font('Helvetica-Bold').fontSize(20).fillColor(ink).text(inv.vendor.name, L, 38, { lineBreak: false });
  doc.font('Helvetica').fontSize(8.5).fillColor(muted);
  inv.vendor.lines.forEach((ln, i) => doc.text(ln, L, 64 + i * 12, { lineBreak: false }));

  doc.font('Helvetica-Bold').fontSize(22).fillColor(inv.vendor.color);
  rtext(doc, 'INVOICE', R, 36);

  // Key/value block
  const KX = 380;
  const VX = 462;
  let y = 72;
  for (const [label, value, opts] of inv.fields) {
    doc.font('Helvetica').fontSize(9).fillColor(muted).text(label, KX, y, { lineBreak: false });
    if (value) doc.font('Helvetica-Bold').fontSize(9).fillColor(ink).text(value, VX, y, { lineBreak: false });
    if (opts && opts.blot) {
      const w = doc.font('Helvetica-Bold').fontSize(9).widthOfString(value);
      doc.save();
      doc.fillColor('#1e293b').fillOpacity(0.88);
      doc.path(blobPath(VX + w + 6, y + 4, 6.2)).fill();
      doc.fillOpacity(0.35);
      doc.path(blobPath(VX + w + 13, y + 6, 3.2)).fill();
      doc.restore();
      doc.fillOpacity(1);
    }
    y += 14;
  }

  // Bill to
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(muted).text('BILL TO', L, 118, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text(BUYER[0], L, 130, { lineBreak: false });
  doc.font('Helvetica').fontSize(9).fillColor('#334155');
  BUYER.slice(1).forEach((ln, i) => doc.text(ln, L, 144 + i * 12, { lineBreak: false }));

  // Shipment
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(muted).text('SHIPMENT', L, 196, { lineBreak: false });
  doc.font('Helvetica').fontSize(9).fillColor('#334155');
  inv.shipment.forEach((ln, i) => doc.text(ln, L, 208 + i * 12, { lineBreak: false }));

  // Line item table
  const TY = 258;
  doc.rect(L, TY, R - L, 20).fill('#eef2f7');
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#334155');
  doc.text('Description', L + 8, TY + 6, { lineBreak: false });
  rtext(doc, 'Qty', 372, TY + 6);
  rtext(doc, 'Rate', 452, TY + 6);
  rtext(doc, 'Amount', R - 8, TY + 6);

  let ry = TY + 28;
  for (const it of inv.items) {
    const amount = Math.round(it.qty * it.rate);
    doc.font('Helvetica').fontSize(9).fillColor(ink);
    doc.text(it.desc, L + 8, ry, { lineBreak: false });
    rtext(doc, String(it.qty), 372, ry);
    rtext(doc, fmt(it.rate), 452, ry);
    rtext(doc, fmt(amount), R - 8, ry);
    doc.moveTo(L, ry + 15).lineTo(R, ry + 15).lineWidth(0.5).strokeColor('#e2e8f0').stroke();
    ry += 22;
  }

  // Totals
  const t = invoiceTotals(inv);
  let tyy = ry + 14;
  for (const [label, val] of [
    ['Freight charges', fmt(t.freight)],
    ['Accessorial charges', fmt(t.accessorial)],
    ['Subtotal', fmt(t.subtotal)],
    ['Tax', fmt(t.tax)],
  ]) {
    doc.font('Helvetica').fontSize(9).fillColor('#334155').text(label, 380, tyy, { lineBreak: false });
    doc.font('Helvetica').fontSize(9).fillColor(ink);
    rtext(doc, val, R - 8, tyy);
    tyy += 15;
  }
  doc.rect(372, tyy - 3, R - 372, 22).fill('#0f172a');
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#ffffff').text('Total Due', 380, tyy + 3, { lineBreak: false });
  rtext(doc, '$' + fmt(t.total), R - 8, tyy + 3);

  // Remit to
  const RY = Math.max(tyy + 60, 560);
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(muted).text('REMIT PAYMENT TO', L, RY, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(ink).text(inv.remit[0], L, RY + 13, { lineBreak: false });
  doc.font('Helvetica').fontSize(9).fillColor('#334155');
  inv.remit.slice(1).forEach((ln, i) => doc.text(ln, L, RY + 27 + i * 12, { lineBreak: false }));
  doc.font('Helvetica').fontSize(8).fillColor(muted);
  doc.text('Please reference the invoice number with your payment.', L, RY + 70, { lineBreak: false });

  // Optional rotated "stamp" (visual only)
  if (inv.stamp) {
    doc.save();
    doc.rotate(-9, { origin: [420, 640] });
    doc.lineWidth(2).strokeColor(inv.stamp.color).roundedRect(300, 620, 240, 34, 4).stroke();
    doc.font('Helvetica-Bold').fontSize(15).fillColor(inv.stamp.color).text(inv.stamp.text, 312, 630, { lineBreak: false });
    doc.restore();
  }

  // Optional handwritten-style note (rotated, visual only)
  if (inv.handNote) {
    doc.save();
    doc.rotate(-6, { origin: [470, 190] });
    doc.font('Times-Italic').fontSize(11).fillColor('#1e3a8a').text(inv.handNote, 400, 176, { lineBreak: false });
    doc.restore();
  }

  // Footer
  doc.moveTo(L, 730).lineTo(R, 730).lineWidth(0.5).strokeColor('#e2e8f0').stroke();
  doc.font('Helvetica').fontSize(7).fillColor('#94a3b8').text(inv.footerNote ? `${FOOTER} ${inv.footerNote}` : FOOTER, L, 738, { width: R - L, align: 'center' });

  doc.end();
  return done;
}

/** A "scanned" page: only vector shapes, no text layer at all. */
export function renderScannedPdf() {
  const doc = new PDFDocument({ size: 'LETTER', margin: 0, info: { Title: 'Fictional edge case - scanned page without text layer', Subject: 'FICTIONAL DEMO DATA' } });
  const done = toBuffer(doc);
  doc.rect(0, 0, 612, 792).fill('#f4f1ea');
  doc.fillColor('#3f3f46').fillOpacity(0.55);
  doc.rect(48, 40, 220, 16).fill();
  doc.rect(420, 38, 140, 20).fill();
  for (let i = 0; i < 7; i++) doc.rect(380, 76 + i * 14, 70 + ((i * 37) % 60), 7).fill();
  for (let i = 0; i < 4; i++) doc.rect(48, 130 + i * 13, 150 - i * 12, 7).fill();
  doc.fillOpacity(0.25).rect(48, 258, 516, 20).fill();
  doc.fillOpacity(0.5);
  for (let i = 0; i < 4; i++) {
    doc.rect(56, 290 + i * 22, 230 - i * 18, 7).fill();
    doc.rect(480, 290 + i * 22, 76, 7).fill();
  }
  doc.end();
  return done;
}
