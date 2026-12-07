// X12 EDI 210 (Motor Carrier Freight Details and Invoice) reader, plus a writer for the fictional samples.
// EDI is already structured, so values are taken from named elements, never searched for in free text.
// Every field points back to the segment and element it came from (for example segment 4, B302).
// Envelope problems (control numbers, segment counts) are reported, never repaired.
//
// Elements used (X12 004010 210, a common subset):
//   B3   B302 invoice number, B303 shipment ID, B306 invoice date (CCYYMMDD), B307 net amount due (N2), B311 SCAC
//   C3   C301 currency            ITD  ITD07 terms net days
//   N9   N901 PO = purchase order, LO = load number, BM = bill of lading
//   G62  G6201 86 = actual pickup, 11 = shipped on, G6202 date
//   N1   N101 CA = carrier (N103 92 = buyer-assigned ID in N104), RE = remit-to; N3/N4 address lines
//   LX   one charge loop: L5 L502 description, L0 L002 billed quantity, L1 L102 rate, L104 charge (N2), L108 charge code
//   L3   L305 total charges (N2)

import { C, finalizeFields, mkField, notFound, validate } from '../pipeline/parse.js';

export class EdiError extends Error {}

const MAX_TRANSACTIONS = 200;
const SPECIAL_CHARGES = { 400: 'Freight', FUE: 'Fuel surcharge', DET: 'Detention', LFT: 'Liftgate service', CHS: 'Chassis rental', LMP: 'Lumper', LAY: 'Layover', STP: 'Stop-off charge', TON: 'Tarp' };
const STRUCTURED = 0.99;

/**
 * Splits an interchange into segments and 210 transaction sets, checking the envelope.
 * @returns {{ separators, segments, isa, gs, transactions: Array<{index, control, start, end, segments, errors}>, errors: string[], notes: string[], usage: string|null }}
 */
export function readInterchange(input) {
  let text = Buffer.isBuffer(input) ? input.toString('latin1') : String(input);
  text = text.replace(/^﻿/, '').replace(/^\s+/, '');
  const errors = [];
  const notes = [];
  const sep = detectSeparators(text);
  const segments = text
    .split(sep.segment)
    .map((s) => s.replace(/^[\r\n\s]+|[\r\n\s]+$/g, ''))
    .filter(Boolean)
    .map((raw, i) => ({ n: i + 1, id: raw.split(sep.element)[0].trim(), elements: raw.split(sep.element), text: raw }));
  if (!segments.length) throw new EdiError('The EDI file has no segments.');

  const isa = segments.find((s) => s.id === 'ISA') || null;
  const iea = segments.find((s) => s.id === 'IEA') || null;
  const gsList = segments.filter((s) => s.id === 'GS');
  const geList = segments.filter((s) => s.id === 'GE');
  if (!isa) errors.push('No ISA interchange header: the transaction was read without its envelope, so sender and control numbers cannot be checked.');
  else {
    if (isa.elements.length < 17) errors.push(`The ISA header has ${isa.elements.length - 1} elements; 16 are required.`);
    if (!iea) errors.push('The interchange trailer (IEA) is missing, so the file may be cut off.');
    else {
      if (el(iea, 2) !== el(isa, 13)) errors.push(`Interchange control numbers differ: ISA13 is ${el(isa, 13) || 'blank'}, IEA02 is ${el(iea, 2) || 'blank'}.`);
      if (Number(el(iea, 1)) !== gsList.length) errors.push(`IEA01 says ${el(iea, 1)} functional group(s), but the file has ${gsList.length}.`);
    }
  }
  if (isa && !gsList.length) errors.push('No GS functional group header.');
  gsList.forEach((gs, i) => {
    const ge = geList[i];
    if (!ge) {
      errors.push(`Functional group ${el(gs, 6) || i + 1} has no GE trailer.`);
      return;
    }
    if (el(ge, 2) !== el(gs, 6)) errors.push(`Group control numbers differ: GS06 is ${el(gs, 6) || 'blank'}, GE02 is ${el(ge, 2) || 'blank'}.`);
    const stCount = segments.filter((s) => s.id === 'ST' && s.n > gs.n && s.n < ge.n).length;
    if (Number(el(ge, 1)) !== stCount) errors.push(`GE01 says ${el(ge, 1)} transaction set(s) in group ${el(gs, 6)}, but the group has ${stCount}.`);
    if (el(gs, 1) && el(gs, 1) !== 'IM') notes.push(`Functional group ${el(gs, 6)} has identifier ${el(gs, 1)}; freight invoices normally use IM.`);
  });

  const transactions = [];
  const other = {};
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].id !== 'ST') continue;
    const st = segments[i];
    let j = i + 1;
    while (j < segments.length && !['SE', 'ST', 'GE', 'IEA'].includes(segments[j].id)) j++;
    const se = segments[j] && segments[j].id === 'SE' ? segments[j] : null;
    if (el(st, 1) !== '210') {
      other[el(st, 1)] = (other[el(st, 1)] || 0) + 1;
      i = se ? j : j - 1;
      continue;
    }
    const txErrors = [];
    if (!se) txErrors.push(`Transaction ${el(st, 2) || '?'} has no SE trailer, so it may be cut off.`);
    else {
      const count = j - i + 1;
      if (Number(el(se, 1)) !== count) txErrors.push(`SE01 says ${el(se, 1)} segments, but transaction ${el(st, 2)} has ${count} (ST through SE).`);
      if (el(se, 2) !== el(st, 2)) txErrors.push(`Transaction control numbers differ: ST02 is ${el(st, 2) || 'blank'}, SE02 is ${el(se, 2) || 'blank'}.`);
    }
    transactions.push({ index: transactions.length, control: el(st, 2), start: st.n, end: se ? se.n : segments[j - 1].n, segments: segments.slice(i, se ? j + 1 : j), errors: txErrors });
    if (transactions.length > MAX_TRANSACTIONS) throw new EdiError(`The file has more than ${MAX_TRANSACTIONS} invoices. Split it into smaller files.`);
    i = se ? j : j - 1;
  }
  for (const [type, n] of Object.entries(other)) notes.push(`${n} transaction set(s) of type ${type} ignored (only 210 freight invoices are read).`);
  if (!transactions.length) throw new EdiError('The file has no EDI 210 freight invoice transaction sets.');
  const gs = gsList[0] || null;
  return { separators: sep, segments, isa, iea, gs, transactions, errors, notes, usage: isa ? el(isa, 15) : null };
}

function detectSeparators(text) {
  if (text.startsWith('ISA') && text.length > 106) {
    const element = text[3];
    let pos = 3;
    for (let k = 0; k < 15; k++) {
      pos = text.indexOf(element, pos + 1);
      if (pos < 0) break;
    }
    if (pos > 0) {
      const component = text[pos + 1];
      const segment = text[pos + 2];
      if (segment && !/[A-Za-z0-9]/.test(segment)) return { element, component, segment: segment === '\r' ? /\r\n?/ : segment };
    }
  }
  const m = text.match(/^\s*ST([*|^])/m) || text.match(/ST([*|^])\d{3}/);
  const element = m ? m[1] : '*';
  return { element, component: '>', segment: text.includes('~') ? '~' : /\r?\n/ };
}

const el = (seg, i) => (seg && seg.elements[i] != null ? seg.elements[i].trim() : '');
const elName = (seg, i) => `${seg.id}${String(i).padStart(2, '0')}`;
const ev = (seg, i, extra = {}) => ({ page: null, segment: seg.n, element: elName(seg, i), text: seg.text, ...extra });

function ediDate(raw) {
  const m = String(raw).match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

/** N2 amounts carry two implied decimals ("157740" = 1,577.40). A decimal point is read as dollars, with a note. */
function n2Cents(raw) {
  const s = String(raw).trim();
  if (/^-?\d+$/.test(s)) return { cents: Number(s), note: null };
  if (/^-?\d+\.\d{1,2}$/.test(s)) return { cents: Math.round(Number(s) * 100), note: `"${s}" has a decimal point although the element has two implied decimals; read as dollars.` };
  return null;
}

const fmtCents = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Maps one 210 transaction set to invoice fields and line items, in the same shape the PDF parser returns. */
export function parseEdi210(tx, rules) {
  const segs = tx.segments;
  const fields = {};
  const notes = [];
  const find = (id, pred = () => true) => segs.find((s) => s.id === id && pred(s));

  const b3 = find('B3');
  const textField = (key, seg, i, label) => {
    if (!seg) return notFound(key);
    const raw = el(seg, i);
    if (!raw) return mkField(key, { value: null, raw: '', confidence: 0, status: 'missing', method: 'edi', evidence: ev(seg, i), note: `${elName(seg, i)} (${label}) is blank.` });
    const v = validate(key, raw, rules);
    return mkField(key, {
      value: v.value,
      display: v.display,
      raw,
      confidence: v.valid ? STRUCTURED : v.confidence,
      statusOverride: v.valid ? undefined : 'uncertain',
      method: 'edi',
      evidence: ev(seg, i),
      note: v.note && !/^Read as/.test(v.note) ? v.note : null,
    });
  };
  const dateField = (key, seg, i, label) => {
    if (!seg) return notFound(key);
    const raw = el(seg, i);
    if (!raw) return mkField(key, { value: null, raw: '', confidence: 0, status: 'missing', method: 'edi', evidence: ev(seg, i), note: `${elName(seg, i)} (${label}) is blank.` });
    const iso = ediDate(raw);
    return iso
      ? mkField(key, { value: iso, display: iso, raw, confidence: STRUCTURED, method: 'edi', evidence: ev(seg, i), note: `EDI date ${raw} (CCYYMMDD) read as ${iso}.` })
      : mkField(key, { value: null, display: raw, raw, confidence: C.unparseable, statusOverride: 'uncertain', method: 'edi', evidence: ev(seg, i), note: `"${raw}" in ${elName(seg, i)} is not a valid CCYYMMDD date.` });
  };
  const moneyField = (key, seg, i, label) => {
    if (!seg) return notFound(key);
    const raw = el(seg, i);
    if (!raw) return mkField(key, { value: null, raw: '', confidence: 0, status: 'missing', method: 'edi', evidence: ev(seg, i), note: `${elName(seg, i)} (${label}) is blank.` });
    const n = n2Cents(raw);
    return n
      ? mkField(key, { value: n.cents, display: fmtCents(n.cents), raw, confidence: n.note ? 0.95 : STRUCTURED, method: 'edi', evidence: ev(seg, i), note: n.note || `${elName(seg, i)} ${raw} has two implied decimals: ${fmtCents(n.cents)}.` })
      : mkField(key, { value: null, display: raw, raw, confidence: C.unparseable, statusOverride: 'uncertain', method: 'edi', evidence: ev(seg, i), note: `"${raw}" in ${elName(seg, i)} is not a number.` });
  };

  if (!b3) notes.push('The transaction has no B3 segment, so invoice number, date and amount due are missing.');
  fields.invoiceNumber = textField('invoiceNumber', b3, 2, 'invoice number');
  fields.invoiceDate = dateField('invoiceDate', b3, 6, 'invoice date');
  fields.total = moneyField('total', b3, 7, 'net amount due');

  const n9 = (q) => find('N9', (s) => el(s, 1) === q);
  fields.poNumber = textField('poNumber', n9('PO'), 2, 'PO number');
  if (n9('LO')) fields.loadRef = textField('loadRef', n9('LO'), 2, 'load number');
  else if (n9('BM')) fields.loadRef = textField('loadRef', n9('BM'), 2, 'bill of lading');
  else if (b3 && el(b3, 3)) {
    fields.loadRef = textField('loadRef', b3, 3, 'shipment ID');
    fields.loadRef.note = 'No N9 load or BOL reference; taken from the shipment ID in B303.';
  }

  const g62 = find('G62', (s) => ['86', '11'].includes(el(s, 1)));
  fields.pickupDate = dateField('pickupDate', g62, 2, 'pickup date');
  if (g62) fields.pickupDate.note = `${el(g62, 1) === '86' ? 'Actual pickup date' : 'Shipped-on date'} (G6201 = ${el(g62, 1)}). ${fields.pickupDate.note || ''}`.trim();

  fields.currency = textField('currency', find('C3'), 1, 'currency');

  const itd = find('ITD');
  if (itd && el(itd, 7)) {
    const days = el(itd, 7);
    fields.terms = /^\d{1,3}$/.test(days)
      ? mkField('terms', { value: `Net ${Number(days)}`, raw: days, confidence: STRUCTURED, method: 'edi', evidence: ev(itd, 7), note: `ITD07 terms net days = ${days}.` })
      : mkField('terms', { value: null, display: days, raw: days, confidence: C.unparseable, statusOverride: 'uncertain', method: 'edi', evidence: ev(itd, 7), note: `"${days}" in ITD07 is not a number of days.` });
  } else fields.terms = notFound('terms');

  // Parties: N1 loops (N1 followed by N2/N3/N4 until the next N1 or a non-party segment).
  const parties = [];
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].id !== 'N1') continue;
    const p = { n1: segs[i], n3: null, n4: null };
    for (let j = i + 1; j < segs.length && ['N2', 'N3', 'N4', 'PER'].includes(segs[j].id); j++) {
      if (segs[j].id === 'N3' && !p.n3) p.n3 = segs[j];
      if (segs[j].id === 'N4' && !p.n4) p.n4 = segs[j];
    }
    parties.push(p);
  }
  const carrier = parties.find((p) => el(p.n1, 1) === 'CA');
  const remit = parties.find((p) => el(p.n1, 1) === 'RE');
  if (carrier && el(carrier.n1, 2)) {
    fields.vendorName = mkField('vendorName', { value: el(carrier.n1, 2), raw: el(carrier.n1, 2), confidence: STRUCTURED, method: 'edi', evidence: ev(carrier.n1, 2), note: 'Carrier party (N101 = CA).' });
  } else if (remit && el(remit.n1, 2)) {
    fields.vendorName = mkField('vendorName', { value: el(remit.n1, 2), raw: el(remit.n1, 2), confidence: C.labelBelow, method: 'edi', evidence: ev(remit.n1, 2), note: 'No carrier party (N1*CA); the name was taken from the remit-to party (N1*RE).' });
  } else fields.vendorName = notFound('vendorName');
  if (carrier && el(carrier.n1, 4)) {
    if (el(carrier.n1, 3) === '92') {
      fields.vendorId = textField('vendorId', carrier.n1, 4, 'vendor ID');
      fields.vendorId.note = fields.vendorId.note || 'Buyer-assigned vendor ID (N103 = 92).';
    } else {
      fields.vendorId = mkField('vendorId', { value: null, raw: el(carrier.n1, 4), confidence: 0, status: 'not_found', method: 'edi', evidence: ev(carrier.n1, 4), note: `N104 "${el(carrier.n1, 4)}" uses qualifier ${el(carrier.n1, 3) || 'blank'}, not 92 (buyer-assigned), so it is not treated as the vendor ID.` });
    }
  }
  if (remit) {
    const street = remit.n3 ? [el(remit.n3, 1), el(remit.n3, 2)].filter(Boolean) : [];
    const cityLine = remit.n4 ? `${el(remit.n4, 1)}${el(remit.n4, 2) ? `, ${el(remit.n4, 2)}` : ''}${el(remit.n4, 3) ? ` ${el(remit.n4, 3)}` : ''}`.trim() : '';
    const address = [...street, cityLine].filter(Boolean).join(', ');
    const segsUsed = [remit.n1, remit.n3, remit.n4].filter(Boolean);
    fields.remitTo = mkField('remitTo', {
      value: address || null,
      raw: segsUsed.map((s) => s.text).join(' / '),
      confidence: address ? STRUCTURED : 0,
      method: 'edi',
      evidence: { page: null, segment: remit.n1.n, segments: segsUsed.map((s) => s.n), element: 'N1*RE', text: segsUsed.map((s) => s.text).join(' / ') },
      extra: { remitName: el(remit.n1, 2) || null },
      note: address ? 'Remit-to party (N1*RE) with its N3/N4 address.' : 'Remit-to party found but it has no N3/N4 address.',
    });
  } else fields.remitTo = notFound('remitTo');

  fields.subtotal = moneyField('subtotal', find('L3'), 5, 'total charges');
  if (fields.subtotal.status !== 'not_found') fields.subtotal.note = `Total charges from L305. ${fields.subtotal.note || ''}`.trim();
  // 210 has no separate freight / accessorial / tax subtotals in this subset; they stay "not found", never derived.

  // Line items: one per L1 charge, with the description and quantity of its LX loop.
  const lineItems = [];
  let loop = { l5: null, l0: null, lx: null };
  for (const s of segs) {
    if (s.id === 'LX') loop = { l5: null, l0: null, lx: s };
    else if (s.id === 'L5') loop.l5 = s;
    else if (s.id === 'L0') loop.l0 = s;
    else if (s.id === 'L3' || s.id === 'SE') loop = { l5: null, l0: null, lx: null };
    else if (s.id === 'L1') lineItems.push(lineFrom(s, loop, lineItems.length + 1));
  }

  return { fields: finalizeFields(fields, rules), lineItems, tableHeader: null, notes };
}

function lineFrom(l1, loop, lineNo) {
  const issues = [];
  const code = el(l1, 8);
  let description = loop.l5 ? el(loop.l5, 2) : '';
  if (!description && code && SPECIAL_CHARGES[code]) {
    description = SPECIAL_CHARGES[code];
    issues.push(`No L5 description; named from charge code ${code}.`);
  }
  const amt = n2Cents(el(l1, 4));
  const rateRaw = el(l1, 2);
  const rate = /^-?\d+(\.\d+)?$/.test(rateRaw) ? Math.round(Number(rateRaw) * 100) : null;
  const qtyRaw = loop.l0 ? el(loop.l0, 2) : '';
  const qty = /^\d+(\.\d+)?$/.test(qtyRaw) ? Number(qtyRaw) : null;
  let confidence = STRUCTURED;
  if (!description) {
    issues.push('No description for this charge.');
    confidence = 0.5;
  }
  if (!amt) {
    issues.push(`L104 "${el(l1, 4)}" is not an amount.`);
    confidence = 0.3;
  } else if (qty == null || rate == null) {
    issues.push('Quantity (L002) or rate (L102) not sent; only the amount is used.');
    confidence = Math.min(confidence, 0.88);
  }
  if (amt && amt.note) issues.push(amt.note);
  const used = [loop.lx, loop.l5, loop.l0, l1].filter(Boolean);
  return {
    lineNo,
    description,
    qty,
    rate,
    amount: amt ? amt.cents : null,
    confidence,
    issues,
    chargeCode: code || null,
    evidence: { page: null, segment: l1.n, segments: used.map((s) => s.n), element: 'L104', text: used.map((s) => s.text).join(' / ') },
  };
}

// --- writer (fictional samples only) ------------------------------------------------------------------

const pad = (s, n) => String(s).slice(0, n).padEnd(n, ' ');
const n2 = (cents) => String(Math.round(cents));
const ccyymmdd = (mdY) => {
  const m = String(mdY).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? `${m[3]}${m[1]}${m[2]}` : '';
};
const rateStr = (cents) => (cents / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');

/**
 * Builds a test-indicator ("T") X12 interchange with one 210 per invoice record.
 * record: { invoiceNumber, invoiceDate (MM/DD/YYYY), vendorName, vendorId, scac, poNumber, loadRef, pickupDate, currency,
 *           termsDays, origin, destination, items:[{desc, qty, rate, amount, code}], subtotal, total, remit:[name, street, cityStateZip] }
 */
export function buildEdi210(records, { sender, receiver = 'COBALTRIDGE', control = 101, date = '12/01/2026', time = '0930' }) {
  const d = ccyymmdd(date);
  const segs = [];
  segs.push(`ISA*00*${pad('', 10)}*00*${pad('', 10)}*ZZ*${pad(sender, 15)}*ZZ*${pad(receiver, 15)}*${d.slice(2)}*${time}*U*00401*${String(control).padStart(9, '0')}*0*T*>`);
  segs.push(`GS*IM*${sender}*${receiver}*${d}*${time}*${control}*X*004010`);
  records.forEach((r, i) => {
    const st = String(i + 1).padStart(4, '0');
    const body = [];
    body.push(`ST*210*${st}`);
    body.push(`B3**${r.invoiceNumber}*${r.loadRef || ''}*PP**${ccyymmdd(r.invoiceDate)}*${n2(r.total)}****${r.scac || ''}*${ccyymmdd(r.invoiceDate)}`);
    if (r.currency) body.push(`C3*${r.currency}`);
    if (r.termsDays != null) body.push(`ITD*01*3*****${r.termsDays}`);
    if (r.poNumber) body.push(`N9*PO*${r.poNumber}`);
    if (r.loadRef) body.push(`N9*LO*${r.loadRef}`);
    if (r.pickupDate) body.push(`G62*86*${ccyymmdd(r.pickupDate)}`);
    body.push(`N1*CA*${r.vendorName}*92*${r.vendorId}`);
    if (r.remit && r.remit.length) {
      const [name, ...addr] = r.remit;
      const cityLine = addr[addr.length - 1] || '';
      const street = addr.slice(0, -1);
      const m = cityLine.match(/^(.*),\s*([A-Z]{2})\s+(\d{5})$/);
      body.push(`N1*RE*${name}`);
      if (street.length) body.push(`N3*${street.join('*')}`);
      if (m) body.push(`N4*${m[1]}*${m[2]}*${m[3]}`);
    }
    if (r.origin) body.push(`N1*SH*${r.origin.name}`, ...(r.origin.city ? [`N4*${r.origin.city}*${r.origin.state || ''}`] : []));
    if (r.destination) body.push(`N1*CN*${r.destination.name}`, ...(r.destination.city ? [`N4*${r.destination.city}*${r.destination.state || ''}`] : []));
    r.items.forEach((it, k) => {
      body.push(`LX*${k + 1}`);
      body.push(`L5*${k + 1}*${it.desc}`);
      body.push(`L0*${k + 1}*${it.qty}*${it.unit || 'FR'}`);
      body.push(`L1*${k + 1}*${rateStr(it.rate)}*${it.unit === 'HR' ? 'PH' : 'FR'}*${n2(it.amount)}****${it.code || '400'}`);
    });
    body.push(`L3*****${n2(r.subtotal)}`);
    body.push(`SE*${body.length + 1}*${st}`);
    segs.push(...body);
  });
  segs.push(`GE*${records.length}*${control}`);
  segs.push(`IEA*1*${String(control).padStart(9, '0')}`);
  return segs.map((s) => `${s}~`).join('\n') + '\n';
}
