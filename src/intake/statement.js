// Carrier statements (CSV or Excel): one invoice per row. The header row is found by its labels, each
// column is mapped by header name, and every value points back to its row and column.
// Columns that cannot be mapped are listed, never guessed at. Totals and blank rows are skipped with a note.

import { parseCsv } from './csv.js';
import { colName, readXlsx } from './xlsx.js';
import { C, finalizeFields, mkField, notFound, validate } from '../pipeline/parse.js';
import { parseDate, parseMoneyCents, parseNumber } from '../util.js';

export class StatementError extends Error {}

const MAX_ROWS = 200;
const STRUCTURED = 0.99;

// Header synonyms (compared after lower-casing and collapsing punctuation/spaces).
const COLUMNS = [
  ['invoiceNumber', /^(?:invoice|inv)\s*(?:no|number|num|#)?$/],
  ['invoiceDate', /^(?:invoice|inv)\s*date$|^date$|^billing date$/],
  ['vendorName', /^(?:carrier|vendor|supplier)(?:\s*name)?$/],
  ['vendorId', /^(?:carrier|vendor|supplier)\s*(?:id|no|number|#|code)$/],
  ['poNumber', /^(?:po|purchase\s*order)\s*(?:no|number|#)?$/],
  ['loadRef', /^(?:load|bol|load\s*bol|bill\s*of\s*lading|pro|load\s*ref(?:erence)?)\s*(?:no|number|#)?$/],
  ['pickupDate', /^(?:pick\s*up|pickup|ship|shipped|ship\s*date|pick\s*up\s*date|pickup\s*date)$/],
  ['currency', /^(?:currency|curr|ccy)$/],
  ['terms', /^(?:payment\s*)?terms$/],
  ['freightTotal', /^freight\s*(?:charges|total)$/],
  ['accessorialTotal', /^(?:accessorials?\s*(?:charges|total))$/],
  ['subtotal', /^sub\s*total$/],
  ['tax', /^(?:sales\s*)?tax$/],
  ['total', /^(?:total|total\s*due|amount\s*due|invoice\s*total|balance\s*due|total\s*amount)$/],
  ['remitTo', /^remit(?:\s*to)?(?:\s*address)?$/],
];
const ACC_DESC = /^(?:accessorial|accessorial\s*(?:description|type|desc|charge type))$/;
const ACC_QTY = /^(?:accessorial|acc)\s*(?:qty|quantity|hours|hrs|units)$/;
const ACC_RATE = /^(?:accessorial|acc)\s*rate$/;
const ACC_AMOUNT = /^(?:accessorial|acc)\s*(?:amount|charge|total)$/;
const IGNORED_INFO = /^(?:origin|destination|lane|shipper|consignee|notes?|comments?|status|miles|weight|equipment)$/;

// "Inv. No.", "Invoice #" and "invoice_number" become "inv no", "invoice #" and "invoice number".
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[._:()/\\-]+/g, ' ')
    .replace(/#/g, ' # ')
    .replace(/\s+/g, ' ')
    .trim();

/** Reads the file into a grid of { text, number?, date?, serial? } cells, rows numbered as in the file. */
export function readGrid(buffer, format) {
  if (format === 'xlsx') {
    const wb = readXlsx(buffer);
    return { rows: wb.rows.map((r) => Array.from(r, (c) => c || null)), sheetName: wb.sheetName, sheetCount: wb.sheetCount, delimiter: null };
  }
  const { rows, delimiter } = parseCsv(buffer);
  return { rows: rows.map((r) => r.map((t) => (t === '' ? null : { text: t }))), sheetName: null, sheetCount: 1, delimiter };
}

/**
 * Finds the header, maps columns and lists the invoice rows.
 * @returns {{ sheetName, delimiter, headerRow, columns: Array<{index, col, header, field|null, role}>, rows: Array<{rowNumber, cells}>, notes: string[] }}
 */
export function readStatement(buffer, format, rules) {
  const grid = readGrid(buffer, format);
  const notes = [];
  if (grid.sheetCount > 1) notes.push(`The workbook has ${grid.sheetCount} sheets; only "${grid.sheetName}" (the first with data) was read.`);
  let headerIdx = -1;
  let mapped = null;
  for (let i = 0; i < Math.min(grid.rows.length, 10); i++) {
    const m = mapColumns(grid.rows[i] || [], rules);
    if (m.byField.invoiceNumber != null && m.byField.total != null) {
      headerIdx = i;
      mapped = m;
      break;
    }
  }
  if (headerIdx < 0) {
    throw new StatementError('No header row with both an invoice number column (for example "Invoice #") and a total column (for example "Total" or "Amount Due") was found in the first 10 rows, so the statement cannot be read.');
  }
  if (headerIdx > 0) notes.push(`Rows 1–${headerIdx} above the header were skipped.`);
  const unmapped = mapped.columns.filter((c) => c.role === 'ignored');
  if (unmapped.length) notes.push(`Columns not used: ${unmapped.map((c) => `"${c.header}" (${c.col})`).join(', ')}.`);

  const rows = [];
  for (let i = headerIdx + 1; i < grid.rows.length; i++) {
    const r = grid.rows[i] || [];
    const texts = mapped.columns.map((c) => (r[c.index] ? String(r[c.index].text).trim() : ''));
    if (!texts.some(Boolean)) continue;
    const inv = r[mapped.byField.invoiceNumber];
    const invText = inv ? String(inv.text).trim() : '';
    if (!invText && texts.some((t) => /\btotals?\b/i.test(t))) {
      notes.push(`Row ${i + 1} looks like a statement total line and was skipped.`);
      continue;
    }
    rows.push({ rowNumber: i + 1, cells: r });
  }
  if (!rows.length) throw new StatementError('The statement has a header row but no invoice rows under it.');
  if (rows.length > MAX_ROWS) throw new StatementError(`The statement has ${rows.length} invoice rows; at most ${MAX_ROWS} are read per file. Split it into smaller files.`);
  const header = grid.rows[headerIdx];
  return {
    format,
    sheetName: grid.sheetName,
    delimiter: grid.delimiter,
    headerRow: headerIdx + 1,
    headerText: mapped.columns.map((c) => c.header),
    columns: mapped.columns,
    byField: mapped.byField,
    charges: mapped.charges,
    acc: mapped.acc,
    rows,
    notes,
    header,
  };
}

function mapColumns(row, rules) {
  const columns = [];
  const byField = {};
  const charges = [];
  const acc = {};
  row.forEach((cell, index) => {
    if (!cell || !String(cell.text).trim()) return;
    const header = String(cell.text).trim();
    const n = norm(header);
    const col = { index, col: colName(index), header, field: null, role: 'ignored' };
    const hit = COLUMNS.find(([, re]) => re.test(n));
    if (hit && byField[hit[0]] == null) {
      byField[hit[0]] = index;
      Object.assign(col, { field: hit[0], role: 'field' });
    } else if (ACC_DESC.test(n) && acc.desc == null) {
      acc.desc = index;
      col.role = 'accessorial-description';
    } else if (ACC_QTY.test(n) && acc.qty == null) {
      acc.qty = index;
      col.role = 'accessorial-qty';
    } else if (ACC_RATE.test(n) && acc.rate == null) {
      acc.rate = index;
      col.role = 'accessorial-rate';
    } else if (ACC_AMOUNT.test(n) && acc.amount == null) {
      acc.amount = index;
      col.role = 'accessorial-amount';
    } else if (!IGNORED_INFO.test(n)) {
      const cat = (rules.chargeCategories || []).find((c) => c.keywords.some((k) => n.includes(k.toLowerCase())));
      if (cat) {
        charges.push(index);
        Object.assign(col, { role: 'charge', category: cat.key });
      }
    }
    columns.push(col);
  });
  return { columns, byField, charges, acc };
}

const cellText = (c) => (c ? String(c.text).trim() : '');
/** What the cell holds, as shown to a reviewer: an Excel date cell stores a serial number, so its date is shown next to it. */
export const cellShown = (c) => (c && c.date && c.serial != null ? `${cellText(c)} (date-formatted cell: ${c.date})` : cellText(c));

/** Maps one statement row to invoice fields and line items, in the same shape the PDF parser returns. */
export function parseStatementRow(stmt, row, rules) {
  const fields = {};
  const notes = [];
  const evFor = (index) => {
    const c = row.cells[index];
    const col = stmt.columns.find((x) => x.index === index);
    return { page: null, row: row.rowNumber, col: colName(index), header: col ? col.header : null, text: c ? cellShown(c) : '' };
  };
  const blank = (key, index) => mkField(key, { value: null, raw: '', confidence: 0, status: 'missing', method: stmt.format, evidence: evFor(index), note: `The "${stmt.columns.find((x) => x.index === index).header}" cell is empty in row ${row.rowNumber}.` });

  for (const [key] of COLUMNS) {
    const index = stmt.byField[key];
    if (index == null) {
      fields[key] = notFound(key);
      fields[key].note = 'The statement has no column for this field.';
      continue;
    }
    const cell = row.cells[index];
    const raw = cellText(cell);
    if (!raw) {
      fields[key] = blank(key, index);
      continue;
    }
    const spec = { type: ['subtotal', 'tax', 'total', 'freightTotal', 'accessorialTotal'].includes(key) ? 'money' : ['invoiceDate', 'pickupDate'].includes(key) ? 'date' : 'text' };
    if (spec.type === 'money') {
      const cents = cell.number != null && Number.isFinite(cell.number) ? Math.round(cell.number * 100) : parseMoneyCents(raw);
      fields[key] =
        cents != null
          ? mkField(key, { value: cents, display: (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }), raw, confidence: STRUCTURED, method: stmt.format, evidence: evFor(index) })
          : mkField(key, { value: null, display: raw, raw, confidence: C.unparseable, statusOverride: 'uncertain', method: stmt.format, evidence: evFor(index), note: `"${raw}" is not an amount.` });
    } else if (spec.type === 'date') {
      if (cell.date) {
        fields[key] = mkField(key, {
          value: cell.date,
          display: cell.date,
          raw,
          confidence: STRUCTURED,
          method: stmt.format,
          evidence: evFor(index),
          note: cell.serial != null ? `Excel date serial ${cell.serial} (date-formatted cell) read as ${cell.date}.` : `Read as ${cell.date}.`,
        });
      } else if (cell.number != null && stmt.format === 'xlsx') {
        fields[key] = mkField(key, { value: null, display: raw, raw, confidence: C.unparseable, statusOverride: 'uncertain', method: stmt.format, evidence: evFor(index), note: `"${raw}" is a plain number in a cell without a date format, so it is not read as a date.` });
      } else {
        const d = parseDate(raw);
        fields[key] = d
          ? mkField(key, { value: d.iso, display: raw, raw, confidence: STRUCTURED, method: stmt.format, evidence: evFor(index), note: `Read as ${d.iso} (format ${d.format}).` })
          : mkField(key, { value: null, display: raw, raw, confidence: C.unparseable, statusOverride: 'uncertain', method: stmt.format, evidence: evFor(index), note: `"${raw}" could not be read as a date.` });
      }
    } else if (key === 'terms' && /^\d{1,3}$/.test(raw)) {
      fields[key] = mkField(key, { value: `Net ${Number(raw)}`, raw, confidence: STRUCTURED, method: stmt.format, evidence: evFor(index), note: `"${raw}" read as net days.` });
    } else if (key === 'remitTo' || key === 'vendorName') {
      fields[key] = mkField(key, { value: raw, raw, confidence: STRUCTURED, method: stmt.format, evidence: evFor(index) });
    } else {
      const v = validate(key, raw, rules);
      fields[key] = mkField(key, { value: v.value, display: v.display, raw, confidence: v.valid ? STRUCTURED : v.confidence, statusOverride: v.valid ? undefined : 'uncertain', method: stmt.format, evidence: evFor(index), note: v.note && !/^Read as/.test(v.note) ? v.note : null });
    }
  }

  // Line items: one per charge column with an amount, plus the accessorial group.
  const lineItems = [];
  const money = (c) => (c && c.number != null && Number.isFinite(c.number) ? Math.round(c.number * 100) : c ? parseMoneyCents(cellText(c)) : null);
  for (const index of stmt.charges) {
    const c = row.cells[index];
    const raw = cellText(c);
    if (!raw) continue;
    const amount = money(c);
    const header = stmt.columns.find((x) => x.index === index).header;
    if (amount === 0) continue;
    lineItems.push({
      lineNo: lineItems.length + 1,
      description: header,
      qty: null,
      rate: null,
      amount,
      confidence: amount == null ? 0.3 : STRUCTURED,
      issues: amount == null ? [`"${raw}" in column ${colName(index)} is not an amount.`] : ['Amount only: the statement column gives no quantity or rate.'],
      evidence: { page: null, row: row.rowNumber, col: colName(index), cols: [colName(index)], header, text: `${header}: ${raw}` },
    });
  }
  const a = stmt.acc;
  if (a.amount != null || a.desc != null) {
    const amtCell = a.amount != null ? row.cells[a.amount] : null;
    const descText = a.desc != null ? cellText(row.cells[a.desc]) : '';
    const amtText = cellText(amtCell);
    if (descText || amtText) {
      const amount = money(amtCell);
      const qtyText = a.qty != null ? cellText(row.cells[a.qty]) : '';
      const rateCell = a.rate != null ? row.cells[a.rate] : null;
      const qty = qtyText ? parseNumber(qtyText) : null;
      const rate = rateCell ? money(rateCell) : null;
      const issues = [];
      let confidence = STRUCTURED;
      if (!descText) {
        issues.push('No accessorial description in this row.');
        confidence = 0.5;
      }
      if (amount == null) {
        issues.push(amtText ? `"${amtText}" is not an amount.` : 'The accessorial amount is empty.');
        confidence = 0.3;
      } else if (qty == null || rate == null) {
        issues.push('Quantity or rate not given; only the amount is used.');
        confidence = Math.min(confidence, 0.88);
      }
      const cols = [a.desc, a.qty, a.rate, a.amount].filter((x) => x != null);
      lineItems.push({
        lineNo: lineItems.length + 1,
        description: descText,
        qty,
        rate,
        amount,
        confidence,
        issues,
        evidence: { page: null, row: row.rowNumber, col: colName(a.amount ?? a.desc), cols: cols.map(colName), header: 'Accessorial', text: cols.map((i) => `${stmt.columns.find((x) => x.index === i).header}: ${cellText(row.cells[i]) || '(empty)'}`).join(' · ') },
      });
    }
  }
  if (!stmt.charges.length && a.amount == null) notes.push('The statement has no charge columns (for example "Linehaul" or "Fuel Surcharge"), so no line items could be read.');
  return { fields: finalizeFields(fields, rules), lineItems, tableHeader: null, notes };
}

/** Plain-text fingerprint of a row (header: value pairs), used for the "same row processed before" check. */
export function rowFingerprint(stmt, row) {
  return stmt.columns.map((c) => `${c.header}=${cellText(row.cells[c.index])}`).join('\u001f');
}
