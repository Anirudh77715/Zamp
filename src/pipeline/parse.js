// Deterministic field parser. Turns pdf.js lines/cells into invoice fields.
// Every field carries: value, raw text, confidence, status, method and the evidence
// (page, the printed line, and a bounding box). Nothing is filled in from the database here.

import { cellBox, unionBox } from './extract.js';
import { parseDate, parseMoneyCents, parseNumber, normalizeVendorName } from '../util.js';

export const FIELD_SPECS = [
  { key: 'vendorName', label: 'Vendor name', required: true, type: 'text' },
  { key: 'vendorId', label: 'Vendor ID', required: false, type: 'text' },
  { key: 'invoiceNumber', label: 'Invoice number', required: true, type: 'text' },
  { key: 'invoiceDate', label: 'Invoice date', required: true, type: 'date' },
  { key: 'pickupDate', label: 'Pickup / ship date', required: false, type: 'date' },
  { key: 'poNumber', label: 'PO number', required: true, type: 'text' },
  { key: 'currency', label: 'Currency', required: true, type: 'text' },
  { key: 'loadRef', label: 'Load / BOL reference', required: false, type: 'text' },
  { key: 'terms', label: 'Payment terms', required: false, type: 'text' },
  { key: 'freightTotal', label: 'Freight charges (printed)', required: false, type: 'money' },
  { key: 'accessorialTotal', label: 'Accessorial charges (printed)', required: false, type: 'money' },
  { key: 'subtotal', label: 'Subtotal', required: true, type: 'money' },
  { key: 'tax', label: 'Tax', required: false, type: 'money' },
  { key: 'total', label: 'Total due', required: true, type: 'money' },
  { key: 'remitTo', label: 'Remit-to address', required: false, type: 'text' },
];

const KV_LABELS = {
  invoiceNumber: [/^(?:invoice|inv\.?)\s*(?:no\.?|number|num\.?|#)\s*:?\s*/i],
  invoiceDate: [/^(?:invoice|inv\.?)\s*date\s*:?\s*/i, /^date\s*of\s*invoice\s*:?\s*/i],
  vendorId: [/^(?:vendor|supplier)\s*(?:id|no\.?|number|#|code)\s*:?\s*/i],
  poNumber: [/^(?:p\.?\s?o\.?|purchase\s*order)\s*(?:no\.?|number|num\.?|#)\s*:?\s*/i, /^purchase\s*order\s*:\s*/i, /^p\.?o\.?\s*:\s*/i],
  loadRef: [/^(?:load\s*\/?\s*bol|load|bol|b\/l|bill\s*of\s*lading|pro)\s*(?:no\.?|number|#|ref\.?)?\s*:\s*/i],
  currency: [/^currency\s*:?\s*/i],
  terms: [/^(?:payment\s*)?terms\s*:?\s*/i],
  vendorLabel: [/^(?:vendor|carrier|supplier|from)\s*(?:name)?\s*:\s*/i],
};

const TOTAL_LABELS = {
  freightTotal: /^(?:freight|linehaul|transportation)\s*(?:charges|total)\b/i,
  accessorialTotal: /^accessorials?(?:\s*(?:charges|total))?\b/i,
  subtotal: /^sub\s*-?\s*total\b/i,
  tax: /^(?:sales\s*)?tax(?:es)?\b/i,
  total: /^(?:total(?:\s*(?:due|amount|invoice))?|amount\s*due|balance\s*due|invoice\s*total)\b/i,
};

// Pickup / ship date for the diesel-index week (FSC-01). Delivery dates are deliberately not accepted.
const PICKUP_LABEL = /^(?:picked\s*up|pick-?up(?:\s*date)?|ship(?:ped|\s*date)|departed)\b\s*(?:on\b)?\s*:?\s*/i;
const DATE_TOKEN = /\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/;

const REMIT_LABEL = /^remit(?:\s*payment)?\s*to\b\s*:?\s*/i;
const HEADER_DESC = /^(?:description|item|service|charge|details)\b/i;
const HEADER_AMOUNT = /^(?:amount|total|ext\.?\s*amount|line\s*total)\b/i;
const HEADER_QTY = /^(?:qty|quantity|units?|hrs|hours|days)\b/i;
const HEADER_RATE = /^(?:rate|unit\s*price|price|unit\s*rate)\b/i;

const ALL_LABELS = [...Object.values(KV_LABELS).flat(), ...Object.values(TOTAL_LABELS), REMIT_LABEL];
const isLabel = (text) => ALL_LABELS.some((re) => re.test(text) && text.replace(re, '').trim() === '');

// Active ISO 4217 currency codes.
const ISO_CURRENCIES = new Set(
  ('AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD ' +
    'EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR ' +
    'LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR ' +
    'SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG').split(' ')
);

export const C = { labeled: 0.97, labelBelow: 0.9, corroborated: 0.95, layoutRepeat: 0.92, layoutOnly: 0.8, formatIssue: 0.5, unparseable: 0.4 };

export function parseInvoice(extraction, rules) {
  const allLines = extraction.pages.flatMap((p) => p.lines);
  const fields = {};
  const notes = [];

  // --- key/value fields -----------------------------------------------------
  for (const key of ['invoiceNumber', 'invoiceDate', 'vendorId', 'poNumber', 'loadRef', 'currency', 'terms']) {
    fields[key] = kvField(key, allLines, rules);
  }

  fields.pickupDate = pickupDateField(allLines);

  // --- totals block -----------------------------------------------------------
  for (const key of Object.keys(TOTAL_LABELS)) {
    fields[key] = totalField(key, allLines);
  }

  // --- remit-to block and vendor name ----------------------------------------
  const remit = findRemitBlock(extraction.pages);
  fields.remitTo = remit
    ? mkField('remitTo', {
        value: remit.address || null,
        raw: remit.lines.join(' / '),
        confidence: remit.address ? C.labeled : 0,
        method: 'label',
        evidence: { page: remit.page, text: remit.lines.join(' / '), bbox: unionBox(remit.cells) },
        extra: { remitName: remit.name },
        note: remit.address ? null : 'Remit-to label found but no address under it.',
      })
    : notFound('remitTo');
  fields.vendorName = vendorNameField(extraction.pages, allLines, remit);

  // Currency fallback: an explicit ISO code anywhere in the text is acceptable evidence; a bare "$" is not.
  if (fields.currency.status === 'not_found') {
    const isoCell = allLines.flatMap((l) => l.cells).find((c) => /^\(?(USD|CAD|MXN)\)?$/.test(c.text) || /\b(?:all amounts in|amounts in)\s+(USD|CAD|MXN)\b/i.test(c.text));
    if (isoCell) {
      const code = (isoCell.text.match(/USD|CAD|MXN/) || [])[0];
      fields.currency = mkField('currency', {
        value: code,
        raw: isoCell.text,
        confidence: C.labelBelow,
        method: 'layout',
        evidence: evidenceFor(isoCell, allLines),
        note: 'No "Currency:" label; ISO code found elsewhere on the page.',
      });
    } else if (allLines.some((l) => l.text.includes('$'))) {
      fields.currency = mkField('currency', {
        value: null,
        raw: '$',
        confidence: C.formatIssue,
        method: 'layout',
        evidence: null,
        statusOverride: 'uncertain',
        note: 'Only "$" symbols found. "$" is used by several currencies (USD, CAD, MXN), so the currency is not assumed.',
      });
    }
  }

  // --- line items --------------------------------------------------------------
  const table = parseLineItems(extraction.pages);
  if (!table.headerFound) notes.push('No line-item table header (Description … Amount) was found.');

  if (extraction.rotatedIgnored) {
    notes.push(`${extraction.rotatedIgnored} rotated text element(s) (watermarks, stamps or handwritten notes) were ignored as evidence.`);
  }
  if (extraction.pageCount > extraction.pagesParsed) {
    notes.push(`Only the first ${extraction.pagesParsed} of ${extraction.pageCount} pages were read.`);
  }

  return { fields: finalizeFields(fields, rules), lineItems: table.rows, tableHeader: table.header, notes };
}

/** Orders fields by spec, fills in the ones never found, and applies the confidence threshold to set status. */
export function finalizeFields(fields, rules) {
  const threshold = rules.confidenceThreshold;
  const ordered = {};
  for (const spec of FIELD_SPECS) {
    const f = fields[spec.key] || notFound(spec.key);
    f.required = spec.required;
    f.type = spec.type;
    f.label = spec.label;
    if (!f.statusOverride && f.value != null) f.status = f.confidence >= threshold ? 'ok' : 'uncertain';
    if (f.statusOverride) f.status = f.statusOverride;
    delete f.statusOverride;
    ordered[spec.key] = f;
  }
  return ordered;
}

// ---------------------------------------------------------------------------------------------

export function mkField(key, o) {
  return {
    key,
    value: o.value ?? null,
    display: o.display ?? (o.value != null ? String(o.value) : null),
    raw: o.raw ?? null,
    confidence: Math.round((o.confidence ?? 0) * 100) / 100,
    status: o.status ?? (o.value == null ? 'missing' : 'ok'),
    statusOverride: o.statusOverride,
    method: o.method ?? null,
    evidence: o.evidence ?? null,
    note: o.note ?? null,
    extra: o.extra ?? null,
  };
}

export function notFound(key) {
  return mkField(key, { value: null, confidence: 0, status: 'not_found', note: 'No label or value for this field was found in the document text.' });
}

function evidenceFor(cell, allLines, extraCells = []) {
  const line = allLines.find((l) => l.cells.includes(cell));
  return { page: cell.page, text: line ? line.text : cell.text, bbox: unionBox([cell, ...extraCells]) };
}

function findLabel(allLines, regexes) {
  for (const line of allLines) {
    for (let i = 0; i < line.cells.length; i++) {
      for (const re of regexes) {
        if (re.test(line.cells[i].text)) return { line, idx: i, cell: line.cells[i], re };
      }
    }
  }
  return null;
}

function kvField(key, allLines, rules) {
  const hit = findLabel(allLines, KV_LABELS[key]);
  if (!hit) return notFound(key);
  const { line, cell, re } = hit;
  // Punctuation left after the label (OCR can read ":" as ";") is not a value.
  const inline = cell.text.replace(re, '').replace(/^[\s:;.,]+/, '').trim();
  let valueCell = null;
  let raw = null;
  let method = 'label';
  let base = C.labeled;

  if (inline) {
    raw = inline;
    valueCell = cell;
  } else {
    valueCell = line.cells.slice(hit.idx + 1).find((c) => c.x >= cell.x + cell.w - 1 && c.x - (cell.x + cell.w) < 220 && !isLabel(c.text));
    if (valueCell) raw = valueCell.text;
  }
  if (!valueCell) {
    // Stacked layout: value printed directly under the label.
    const li = allLines.indexOf(line);
    const next = allLines[li + 1];
    if (next && next.page === line.page && line.y - next.y < cell.fontSize * 2.2) {
      const below = next.cells.find((c) => Math.abs(c.x - cell.x) < 30 && !isLabel(c.text));
      if (below && validate(key, below.text, rules).valid) {
        valueCell = below;
        raw = below.text;
        method = 'label-below';
        base = C.labelBelow;
      }
    }
  }

  if (!valueCell) {
    return mkField(key, {
      value: null,
      raw: '',
      confidence: 0,
      status: 'missing',
      method: 'label',
      evidence: { page: cell.page, text: line.text, bbox: cellBox(cell) },
      note: `The label "${cell.text}" is printed, but no value follows it.`,
    });
  }

  const v = validate(key, raw, rules);
  return mkField(key, {
    value: v.value,
    display: v.display,
    raw,
    confidence: v.valid ? base : v.confidence,
    statusOverride: v.valid ? undefined : 'uncertain',
    method,
    evidence: evidenceFor(valueCell === cell ? cell : valueCell, allLines, valueCell === cell ? [] : [cell]),
    note: v.note,
  });
}

/** The first date after a "Picked up" / "Ship date" / "Departed" label, in the same cell or the next one. */
function pickupDateField(allLines) {
  const hit = findLabel(allLines, [PICKUP_LABEL]);
  if (!hit) return notFound('pickupDate');
  const { line, cell } = hit;
  const after = cell.text.replace(PICKUP_LABEL, '');
  let token = (after.match(DATE_TOKEN) || [])[0];
  let valueCell = cell;
  if (!token) {
    const next = line.cells[hit.idx + 1];
    const t = next && (next.text.match(DATE_TOKEN) || [])[0];
    if (t) {
      token = t;
      valueCell = next;
    }
  }
  const evidence = evidenceFor(valueCell, allLines, valueCell === cell ? [] : [cell]);
  if (!token) {
    // A label with no date (for example "Pickup: TBD") is reported as blank, not guessed.
    return mkField('pickupDate', { value: null, raw: after.trim(), confidence: 0, status: 'missing', method: 'label', evidence, note: `"${cell.text}" has no date after the label.` });
  }
  const d = parseDate(token);
  if (!d) {
    return mkField('pickupDate', { value: null, display: token, raw: token, confidence: C.unparseable, statusOverride: 'uncertain', method: 'label', evidence, note: `"${token}" could not be read as a date.` });
  }
  return mkField('pickupDate', { value: d.iso, display: token, raw: cell.text, confidence: C.labeled, method: 'label', evidence, note: `Read as ${d.iso} from "${cell.text}".` });
}

export function validate(key, raw, rules) {
  const text = String(raw).trim();
  switch (key) {
    case 'invoiceNumber': {
      const ok = /^[A-Z0-9][A-Z0-9\-\/.]{2,29}$/i.test(text);
      return ok
        ? { valid: true, value: text, display: text }
        : { valid: false, value: text, display: text, confidence: C.formatIssue, note: 'Unexpected characters for an invoice number.' };
    }
    case 'vendorId': {
      const ok = new RegExp(rules.vendorIdPattern).test(text);
      return ok
        ? { valid: true, value: text, display: text }
        : { valid: false, value: text, display: text, confidence: C.formatIssue, note: `Does not match the vendor ID format (${rules.vendorIdPattern}).` };
    }
    case 'poNumber': {
      const ok = new RegExp(rules.poNumberPattern, 'i').test(text);
      return ok
        ? { valid: true, value: text.toUpperCase(), display: text.toUpperCase() }
        : {
            valid: false,
            value: text,
            display: text,
            confidence: 0.45,
            note: `"${text}" does not match the PO format (${rules.poNumberPattern}); it looks incomplete or partly unreadable.`,
          };
    }
    case 'invoiceDate': {
      const d = parseDate(text);
      return d
        ? { valid: true, value: d.iso, display: text, note: `Read as ${d.iso} (format ${d.format}).` }
        : { valid: false, value: null, display: text, confidence: C.unparseable, note: `"${text}" could not be read as a date.` };
    }
    case 'currency': {
      const code = text.toUpperCase().replace(/[^A-Z]/g, '');
      if (!/^[A-Z]{3}$/.test(code)) return { valid: false, value: null, display: text, confidence: C.unparseable, note: `"${text}" is not a 3-letter currency code.` };
      // A misread such as "USB" for "USD" is three letters too, so the code must be a real ISO 4217 currency.
      return ISO_CURRENCIES.has(code)
        ? { valid: true, value: code, display: code }
        : { valid: false, value: code, display: text, confidence: C.formatIssue, note: `"${text}" is not an ISO 4217 currency code; it may be misprinted or misread.` };
    }
    default:
      return text ? { valid: true, value: text, display: text } : { valid: false, value: null, confidence: 0 };
  }
}

function totalField(key, allLines) {
  const re = TOTAL_LABELS[key];
  const hits = [];
  for (const line of allLines) {
    line.cells.forEach((cell, i) => {
      if (!re.test(cell.text)) return;
      if (key === 'total' && /^sub/i.test(cell.text)) return;
      const right = line.cells.slice(i + 1).filter((c) => c.x > cell.x && parseMoneyCents(c.text) != null);
      if (right.length) hits.push({ line, cell, valueCell: right[right.length - 1] });
    });
  }
  if (!hits.length) return notFound(key);
  // Grand total is normally the last "Total" printed; the others are the first occurrence.
  const h = key === 'total' ? hits[hits.length - 1] : hits[0];
  const cents = parseMoneyCents(h.valueCell.text);
  return mkField(key, {
    value: cents,
    display: h.valueCell.text,
    raw: `${h.cell.text} ${h.valueCell.text}`,
    confidence: C.labeled,
    method: 'label',
    evidence: { page: h.cell.page, text: h.line.text, bbox: unionBox([h.cell, h.valueCell]) },
  });
}

function findRemitBlock(pages) {
  for (const page of pages) {
    const lines = page.lines;
    for (let li = 0; li < lines.length; li++) {
      const idx = lines[li].cells.findIndex((c) => REMIT_LABEL.test(c.text));
      if (idx < 0) continue;
      const label = lines[li].cells[idx];
      const collected = [];
      const cells = [label];
      const inline = label.text.replace(REMIT_LABEL, '').trim();
      if (inline) collected.push(inline);
      let lastY = label.y;
      for (let j = li + 1; j < lines.length && collected.length < 4; j++) {
        const cell = lines[j].cells.find((c) => Math.abs(c.x - label.x) <= 12);
        if (!cell) continue;
        if (lastY - lines[j].y > Math.max(label.fontSize, cell.fontSize) * 2.4) break;
        if (isLabel(cell.text)) break;
        collected.push(cell.text);
        cells.push(cell);
        lastY = lines[j].y;
      }
      if (!collected.length) return { page: page.pageNumber, name: null, address: null, lines: [label.text], cells };
      return {
        page: page.pageNumber,
        name: collected[0],
        address: collected.slice(1).join(', ') || null,
        lines: collected,
        cells,
      };
    }
  }
  return null;
}

function vendorNameField(pages, allLines, remit) {
  // 1) Explicit "Vendor:" / "Carrier:" label.
  const labeled = findLabel(allLines, KV_LABELS.vendorLabel);
  if (labeled) {
    const inline = labeled.cell.text.replace(labeled.re, '').trim();
    const vc = inline ? labeled.cell : labeled.line.cells[labeled.idx + 1];
    const text = inline || (vc && vc.text);
    if (text) {
      return mkField('vendorName', { value: text, raw: text, confidence: C.labeled, method: 'label', evidence: evidenceFor(vc, allLines) });
    }
  }
  // 2) Letterhead: the largest text near the top of page 1.
  const p1 = pages[0];
  if (!p1) return notFound('vendorName');
  const cut = p1.originY + p1.height * 0.75;
  const candidates = p1.lines
    .filter((l) => l.y >= cut)
    .flatMap((l) => l.cells)
    .filter((c) => /[a-z]/i.test(c.text) && c.text.length >= 3 && !/^(?:tax\s*)?invoice$/i.test(c.text) && !isLabel(c.text));
  if (!candidates.length) return notFound('vendorName');
  candidates.sort((a, b) => b.fontSize - a.fontSize || b.y - a.y);
  const best = candidates[0];
  const norm = normalizeVendorName(best.text);
  let confidence = best.fontSize >= 11 ? C.layoutOnly : 0.6;
  let note = 'Read from the letterhead (largest text at the top of page 1).';
  if (remit && remit.name && normalizeVendorName(remit.name) === norm) {
    confidence = C.corroborated;
    note += ' The same name is printed in the remit-to block.';
  } else if (allLines.flatMap((l) => l.cells).some((c) => c !== best && normalizeVendorName(c.text) === norm)) {
    confidence = C.layoutRepeat;
    note += ' The same name appears again in the document.';
  } else {
    note += ' Not printed anywhere else in the document, so confidence is limited.';
  }
  return mkField('vendorName', { value: best.text, raw: best.text, confidence, method: 'layout', evidence: evidenceFor(best, allLines), note });
}

function parseLineItems(pages) {
  for (const page of pages) {
    const lines = page.lines;
    const hi = lines.findIndex((l) => l.cells.some((c) => HEADER_DESC.test(c.text)) && l.cells.some((c) => HEADER_AMOUNT.test(c.text)));
    if (hi < 0) continue;
    const header = lines[hi];
    const cols = {
      desc: header.cells.find((c) => HEADER_DESC.test(c.text)),
      qty: header.cells.find((c) => HEADER_QTY.test(c.text)),
      rate: header.cells.find((c) => HEADER_RATE.test(c.text)),
      amount: header.cells.filter((c) => HEADER_AMOUNT.test(c.text)).pop(),
    };
    const numericCols = ['qty', 'rate', 'amount'].filter((k) => cols[k]);
    const firstNumericX = Math.min(...numericCols.map((k) => cols[k].x)) - 10;
    const rows = [];
    let lastY = header.y;
    for (let j = hi + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.cells.some((c) => Object.values(TOTAL_LABELS).some((re) => re.test(c.text)) || REMIT_LABEL.test(c.text))) break;
      if (lastY - line.y > 60) break;
      lastY = line.y;
      const row = { desc: [], qty: null, rate: null, amount: null, cells: [] };
      for (const cell of line.cells) {
        const n = parseNumber(cell.text);
        let assigned = false;
        if (n != null) {
          const right = cell.x + cell.w;
          let best = null;
          for (const k of numericCols) {
            const d = Math.abs(cols[k].x + cols[k].w - right);
            if (d <= 45 && (!best || d < best.d)) best = { k, d };
          }
          if (best && row[best.k] == null) {
            row[best.k] = { n, cell };
            assigned = true;
          }
        }
        if (!assigned && cell.x < firstNumericX) row.desc.push(cell);
        if (assigned || cell.x < firstNumericX) row.cells.push(cell);
      }
      const hasNumbers = row.qty || row.rate || row.amount;
      if (!hasNumbers) {
        if (row.desc.length && rows.length) {
          const prev = rows[rows.length - 1];
          prev.description += ' ' + row.desc.map((c) => c.text).join(' ');
          prev._cells.push(...row.desc);
          prev.evidence.bbox = unionBox(prev._cells);
          prev.evidence.text += ' / ' + line.text;
        }
        continue;
      }
      const qty = row.qty ? row.qty.n : null;
      const rate = row.rate ? Math.round(row.rate.n * 100) : null;
      const amount = row.amount ? Math.round(row.amount.n * 100) : null;
      const description = row.desc.map((c) => c.text).join(' ').trim();
      const issues = [];
      let confidence = 0.97;
      if (!description) {
        issues.push('No description printed for this line.');
        confidence = 0.5;
      }
      if (amount == null) {
        issues.push('No amount could be read for this line.');
        confidence = 0.3;
      } else if (qty == null || rate == null) {
        issues.push('Quantity or rate not printed; only the amount is used.');
        confidence = Math.min(confidence, 0.88);
      }
      rows.push({
        lineNo: rows.length + 1,
        description,
        qty,
        rate,
        amount,
        confidence,
        issues,
        evidence: { page: page.pageNumber, text: line.text, bbox: unionBox(row.cells.length ? row.cells : line.cells) },
        _cells: [...row.cells],
      });
    }
    rows.forEach((r) => delete r._cells);
    return {
      headerFound: true,
      header: { page: page.pageNumber, text: header.text, columns: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v ? v.text : null])) },
      rows,
    };
  }
  return { headerFound: false, header: null, rows: [] };
}
