// CSV reader (RFC 4180: quoted fields, doubled quotes, line breaks inside quotes) with delimiter
// auto-detection for comma, semicolon, tab and pipe. No dependencies.

export class CsvError extends Error {}

const DELIMS = [',', ';', '\t', '|'];

/** Strips a UTF-8 BOM and decodes. UTF-16 files are decoded too (Excel's "Unicode text" export). */
export function decodeText(buffer) {
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return buffer.subarray(3).toString('utf8');
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buffer.toString('utf8');
}

/** Picks the delimiter that gives the most consistent column count over the first lines (outside quotes). */
export function detectDelimiter(text) {
  const sample = text.slice(0, 8000);
  let best = { d: ',', score: -1 };
  for (const d of DELIMS) {
    const counts = [];
    let n = 0;
    let q = false;
    for (let i = 0; i < sample.length && counts.length < 12; i++) {
      const ch = sample[i];
      if (ch === '"') q = !q;
      else if (!q && ch === d) n++;
      else if (!q && ch === '\n') {
        counts.push(n);
        n = 0;
      }
    }
    if (n) counts.push(n);
    const nonZero = counts.filter((c) => c > 0);
    if (!nonZero.length) continue;
    const freq = new Map();
    for (const c of nonZero) freq.set(c, (freq.get(c) || 0) + 1);
    const [mode, times] = [...freq].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    const score = times * 10 + mode;
    if (score > best.score) best = { d, score };
  }
  return best.d;
}

/** @returns {{ delimiter: string, rows: string[][] }} rows[i] is line-record i+1 (record numbers, not raw line numbers). */
export function parseCsv(input, { delimiter } = {}) {
  const text = Buffer.isBuffer(input) ? decodeText(input) : String(input).replace(/^﻿/, '');
  if (text.includes('\u0000')) throw new CsvError('The file contains binary data, so it is not a CSV text file.');
  const d = delimiter || detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  let wasQuoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '' && !wasQuoted) {
      q = true;
      wasQuoted = true;
    } else if (ch === d) {
      row.push(wasQuoted ? field : field.trim());
      field = '';
      wasQuoted = false;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(wasQuoted ? field : field.trim());
      rows.push(row);
      row = [];
      field = '';
      wasQuoted = false;
    } else field += ch;
  }
  if (q) throw new CsvError('A quoted field is never closed, so the file looks cut off or damaged.');
  if (field !== '' || row.length) {
    row.push(wasQuoted ? field : field.trim());
    rows.push(row);
  }
  return { delimiter: d, rows };
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function writeCsv(rows) {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
