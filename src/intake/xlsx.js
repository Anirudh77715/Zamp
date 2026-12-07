// Excel .xlsx reader (and a small writer for the fictional sample statements). No dependencies:
// an .xlsx file is a ZIP of XML parts. Only cell values are read; formulas use their cached result.
// Dates are stored by Excel as serial day numbers; a number is treated as a date only when the cell's
// own number format is a date format, and the conversion is recorded so it can be shown as evidence.

import { readZip, writeZip, ZipError } from './zip.js';

export class XlsxError extends Error {}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

/**
 * @returns {{ sheetName: string, sheetCount: number, rows: Array<Array<{ref:string,col:string,text:string,number?:number,date?:string,serial?:number}|null>> }}
 *   rows[i] is spreadsheet row i+1; each cell is null or its value.
 */
export function readXlsx(buffer) {
  let parts;
  try {
    parts = readZip(buffer);
  } catch (err) {
    throw new XlsxError(err instanceof ZipError ? err.message : 'The workbook could not be opened.');
  }
  const text = (name) => (parts.has(name) ? parts.get(name).toString('utf8') : null);
  const workbook = text('xl/workbook.xml');
  if (!workbook) throw new XlsxError('This ZIP file is not an Excel workbook (xl/workbook.xml is missing).');
  const date1904 = /<workbookPr[^>]*\bdate1904="(?:1|true)"/.test(workbook);
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => ({ name: decode(attr(m[1], 'name') || 'Sheet'), rid: attr(m[1], 'r:id') }));
  if (!sheets.length) throw new XlsxError('The workbook has no worksheets.');
  const rels = text('xl/_rels/workbook.xml.rels') || '';
  const target = (rid) => {
    const m = [...rels.matchAll(/<Relationship\b([^>]*)\/?>/g)].find((r) => attr(r[1], 'Id') === rid);
    if (!m) return null;
    const t = attr(m[1], 'Target');
    return t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.\//, '')}`;
  };
  const shared = parseSharedStrings(text('xl/sharedStrings.xml'));
  const dateStyles = parseDateStyles(text('xl/styles.xml'));

  // First worksheet that has any cell values.
  for (const sh of sheets) {
    const xml = text(target(sh.rid) || '');
    if (!xml) continue;
    const rows = parseSheet(xml, shared, dateStyles, date1904);
    if (rows.some((r) => r && r.some(Boolean))) return { sheetName: sh.name, sheetCount: sheets.length, rows, date1904 };
  }
  throw new XlsxError('The workbook has no cell values in any worksheet.');
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decode(t[1])).join(''));
}

function parseDateStyles(xml) {
  if (!xml) return new Set();
  const custom = new Map([...xml.matchAll(/<numFmt\b([^>]*)\/?>/g)].map((m) => [Number(attr(m[1], 'numFmtId')), decode(attr(m[1], 'formatCode') || '')]));
  const cellXfs = (xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || '';
  const out = new Set();
  [...cellXfs.matchAll(/<xf\b([^>]*)\/?>/g)].forEach((m, idx) => {
    const id = Number(attr(m[1], 'numFmtId') || 0);
    if (BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)))) out.add(idx);
  });
  return out;
}

function isDateFormat(code) {
  const plain = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[dmy]/i.test(plain) && !/^[#0.,%\s]*$/.test(plain);
}

function parseSheet(xml, shared, dateStyles, date1904) {
  const rows = [];
  for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const r = Number(attr(rm[1], 'r'));
    const cells = [];
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = cm[1];
      const ref = attr(a, 'r');
      if (!ref) continue;
      const col = ref.replace(/\d+/g, '');
      const t = attr(a, 't') || 'n';
      const s = Number(attr(a, 's') || 0);
      const body = cm[2] || '';
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let cell = null;
      if (t === 's' && v != null) cell = { text: shared[Number(v)] ?? '' };
      else if (t === 'inlineStr') cell = { text: [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => decode(x[1])).join('') };
      else if ((t === 'str' || t === 'e') && v != null) cell = { text: decode(v) };
      else if (t === 'b' && v != null) cell = { text: v === '1' ? 'TRUE' : 'FALSE' };
      else if (t === 'd' && v != null) cell = { text: decode(v), date: decode(v).slice(0, 10) };
      else if (v != null && v !== '') {
        const n = Number(v);
        cell = { text: v, number: n };
        if (Number.isFinite(n) && dateStyles.has(s)) {
          const iso = serialToIso(n, date1904);
          if (iso) Object.assign(cell, { date: iso, serial: n });
        }
      }
      if (!cell) continue;
      cells[colIndex(col)] = { ref, col, ...cell };
    }
    rows[r - 1] = cells;
  }
  return Array.from(rows, (r) => r || []);
}

export function serialToIso(n, date1904 = false) {
  if (!Number.isFinite(n) || n < 1) return null;
  // 1900 system: serial 1 = 1900-01-01, with Excel's fictitious 1900-02-29 (serial 60).
  const days = Math.floor(n);
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const offset = date1904 ? days : days > 59 ? days - 1 : days;
  const d = new Date(base + offset * 86400000);
  const y = d.getUTCFullYear();
  return y < 1990 || y > 2100 ? null : d.toISOString().slice(0, 10);
}

export function isoToSerial(iso) {
  const ms = Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 31);
  return Math.round(ms / 86400000) + 1;
}

export function colIndex(col) {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function attr(s, name) {
  const m = s.match(new RegExp(`(?:^|\\s)${name.replace(':', '\\:')}="([^"]*)"`));
  return m ? m[1] : null;
}

function decode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const enc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Writes a one-sheet workbook. rows: Array<Array<string|number|{date:'YYYY-MM-DD'}|{money:number}|null>>.
 * Strings go to the shared-string table, dates are stored as serial numbers with a date format, as Excel does.
 */
export function writeXlsx({ sheetName = 'Sheet1', rows, widths = [] }) {
  const strings = [];
  const sIndex = new Map();
  const si = (s) => {
    if (!sIndex.has(s)) {
      sIndex.set(s, strings.length);
      strings.push(s);
    }
    return sIndex.get(s);
  };
  const body = rows
    .map((row, ri) => {
      const r = ri + 1;
      const cells = row
        .map((v, ci) => {
          if (v == null || v === '') return '';
          const ref = `${colName(ci)}${r}`;
          if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
          if (typeof v === 'object' && v.date) return `<c r="${ref}" s="1"><v>${isoToSerial(v.date)}</v></c>`;
          if (typeof v === 'object' && v.money != null) return `<c r="${ref}" s="2"><v>${v.money}</v></c>`;
          if (typeof v === 'object' && v.bold != null) return `<c r="${ref}" t="s" s="3"><v>${si(String(v.bold))}</v></c>`;
          return `<c r="${ref}" t="s"><v>${si(String(v))}</v></c>`;
        })
        .join('');
      return `<row r="${r}">${cells}</row>`;
    })
    .join('');
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return writeZip([
    [
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>',
    ],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${ns}><sheets><sheet name="${enc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    [
      'xl/_rels/workbook.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
    ],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${ns}>${cols}<sheetData>${body}</sheetData></worksheet>`],
    [
      'xl/styles.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ${ns.split(' ')[0]}><numFmts count="1"><numFmt numFmtId="164" formatCode="mm/dd/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`,
    ],
    ['xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst ${ns.split(' ')[0]} count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${enc(s)}</t></si>`).join('')}</sst>`],
  ]);
}
