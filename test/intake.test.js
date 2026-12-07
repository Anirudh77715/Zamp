// The other invoice formats: format detection, ZIP/XLSX and CSV readers, EDI 210 and statement mapping.
// Everything runs on the fictional sample files in demo-invoices/ or on small inline fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RULES } from '../src/config/defaults.js';
import { detectFormat } from '../src/intake/detect.js';
import { readZip, writeZip, crc32 } from '../src/intake/zip.js';
import { readXlsx, writeXlsx, serialToIso, isoToSerial, colIndex, colName } from '../src/intake/xlsx.js';
import { parseCsv, detectDelimiter, decodeText, writeCsv } from '../src/intake/csv.js';
import { readInterchange, parseEdi210, buildEdi210, EdiError } from '../src/intake/edi210.js';
import { readStatement, parseStatementRow, rowFingerprint, StatementError } from '../src/intake/statement.js';
import { imageInfo, ImageError } from '../src/intake/image.js';
import { buildFormatSample, specToRecord } from '../src/demo/formats.js';
import { SPECS } from '../src/demo/catalog.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo-invoices');
const sample = (name) => fs.readFileSync(path.join(DIR, name));
const rules = DEFAULT_RULES;

// --- detection ----------------------------------------------------------------------------------------

test('detectFormat: each sample file is recognized from its bytes, not its name', () => {
  assert.equal(detectFormat(sample('PLT-58213_prairie-line_happy-path.pdf'), 'x.bin').format, 'pdf');
  assert.equal(detectFormat(sample('PLT-58460_prairie-line_phone-photo.jpg'), 'invoice.pdf').subtype, 'jpeg');
  assert.equal(detectFormat(sample('HVD-79120_harborview_edi-210.edi'), 'a.txt').format, 'edi');
  assert.equal(detectFormat(sample('PLT-58440_prairie-line_statement.csv'), 'a.txt').format, 'csv');
  assert.equal(detectFormat(sample('SCC-2026-1240_summit-cold-chain_statement.xlsx'), 'a.zip').format, 'xlsx');
});

test('detectFormat: unsupported files are refused with a reason, never guessed', () => {
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(40)]);
  assert.equal(detectFormat(heic, 'IMG_1.HEIC').code, 'unsupported_heic');
  assert.equal(detectFormat(Buffer.from('GIF89a' + '\0'.repeat(20)), 'a.gif').code, 'unsupported_image');
  assert.equal(detectFormat(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]), 'old.xls').code, 'unsupported_office');
  const docx = writeZip([['word/document.xml', '<w:document/>'], ['[Content_Types].xml', '<Types/>']]);
  assert.equal(detectFormat(docx, 'invoice.docx').code, 'unsupported_office');
  const s214 = 'ISA*00*          *00*          *ZZ*X              *ZZ*Y              *261201*0930*U*00401*000000001*0*T*>~GS*QM*X*Y*20261201*0930*1*X*004010~ST*214*0001~B10*1*2~SE*3*0001~GE*1*1~IEA*1*000000001~';
  assert.equal(detectFormat(Buffer.from(s214), 'status.edi').code, 'unsupported_edi');
  assert.equal(detectFormat(Buffer.from('just some notes about an invoice'), 'notes.txt').code, 'unsupported_text');
});

test('detectFormat: a PNG with a damaged body is still a PNG (the damage is reported later by DOC-02)', () => {
  const r = detectFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]), 'photo.png');
  assert.equal(r.ok, true);
  assert.equal(r.format, 'image');
  assert.throws(() => imageInfo(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])), ImageError);
});

test('imageInfo: size of the sample phone photo', () => {
  const info = imageInfo(sample('PLT-58460_prairie-line_phone-photo.jpg'));
  assert.equal(info.type, 'jpeg');
  assert.equal(info.width, 1900);
  assert.equal(info.height, 2460);
  assert.equal(info.orientation, 1);
});

// --- ZIP / XLSX ---------------------------------------------------------------------------------------

test('zip: write then read returns the same bytes; CRC-32 matches the reference value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const files = [['a.txt', 'hello'], ['dir/b.xml', '<x>ü</x>'], ['big.txt', 'z'.repeat(5000)]];
  const back = readZip(writeZip(files));
  for (const [name, content] of files) assert.equal(back.get(name).toString('utf8'), content);
});

test('xlsx: write then read keeps text, numbers and dates (dates only from date-formatted cells)', () => {
  const buf = writeXlsx({ sheetName: 'Invoices', rows: [['Inv No', 'Inv Date', 'Total', 'Plain'], ['SCC-1', { date: '2026-12-04' }, { money: 1234.5 }, 46360]] });
  const wb = readXlsx(buf);
  assert.equal(wb.sheetName, 'Invoices');
  const [head, row] = wb.rows;
  assert.deepEqual(head.map((c) => c.text), ['Inv No', 'Inv Date', 'Total', 'Plain']);
  assert.equal(row[0].text, 'SCC-1');
  assert.equal(row[1].date, '2026-12-04');
  assert.equal(row[2].number, 1234.5);
  assert.equal(row[3].number, 46360);
  assert.equal(row[3].date, undefined, 'a plain number is not turned into a date');
});

test('xlsx helpers: serial dates and column letters', () => {
  assert.equal(serialToIso(46360), '2026-12-04');
  assert.equal(isoToSerial('2026-12-04'), 46360);
  assert.equal(serialToIso(46360 - 1462, true), '2026-12-04', '1904 date system (old Mac workbooks)');
  assert.equal(serialToIso(1), null, 'a date outside 1990-2100 is not a plausible invoice date');
  assert.equal(colIndex('A'), 0);
  assert.equal(colIndex('AA'), 26);
  assert.equal(colName(27), 'AB');
});

// --- CSV ----------------------------------------------------------------------------------------------

test('csv: quoted fields, embedded commas, quotes and newlines (RFC 4180)', () => {
  const { rows } = parseCsv('a,b,c\n"x, y","say ""hi""","line1\nline2"\n');
  assert.deepEqual(rows[1], ['x, y', 'say "hi"', 'line1\nline2']);
  assert.equal(parseCsv(writeCsv(rows)).rows[1][2], 'line1\nline2');
});

test('csv: delimiter and encoding detection (semicolon export, UTF-8 BOM, UTF-16)', () => {
  assert.equal(detectDelimiter('Inv;Total;Date\nA;1,50;01.12.2026\n'), ';');
  assert.equal(detectDelimiter('Inv\tTotal\nA\t1\n'), '\t');
  assert.equal(decodeText(Buffer.from('﻿Inv,Total', 'utf8')), 'Inv,Total');
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Inv,Total', 'utf16le')]);
  assert.equal(decodeText(utf16), 'Inv,Total');
});

// --- EDI 210 ------------------------------------------------------------------------------------------

test('edi: the sample interchange holds two valid 210 transactions', () => {
  const ic = readInterchange(sample('HVD-79120_harborview_edi-210.edi'));
  assert.equal(ic.transactions.length, 2);
  assert.deepEqual(ic.errors, []);
  assert.equal(ic.isa.elements[15], 'T', 'ISA15 marks the file as test data');
});

test('edi: B3, N9, G62, N1 and L-segments map to the invoice fields with segment evidence', () => {
  const ic = readInterchange(sample('HVD-79120_harborview_edi-210.edi'));
  const p = parseEdi210(ic.transactions[0], rules);
  const f = p.fields;
  assert.equal(f.invoiceNumber.value, 'HVD-79120');
  assert.equal(f.invoiceNumber.evidence.element, 'B302');
  assert.ok(Number.isInteger(f.invoiceNumber.evidence.segment));
  assert.equal(f.invoiceDate.value, '2026-11-30');
  assert.match(f.poNumber.value, /^PO-\d{4}-\d{5}$/);
  assert.ok(f.loadRef.value && f.loadRef.evidence.element, 'load / BOL reference read from N9');
  assert.equal(f.currency.value, 'USD');
  assert.equal(f.vendorName.value, 'Harborview Drayage Inc.');
  assert.match(f.vendorId.value, /^V-\d{4}$/);
  assert.ok(f.total.value > 0);
  assert.equal(f.total.value, p.lineItems.reduce((s, l) => s + l.amount, 0), 'line amounts add up to B307');
  for (const field of Object.values(f)) if (field.value != null) assert.equal(field.status, 'ok', `${field.key} should be ok`);
});

test('edi: a blank B302 is reported missing, not filled in; a bad date is uncertain', () => {
  const rec = specToRecord(SPECS.happyPath({ invoiceNumber: 'PLT-1', date: '12/01/2026' }));
  let text = buildEdi210([rec], { sender: 'PRAIRIELINE', date: '12/01/2026' }).toString('latin1');
  text = text.replace(/B3\*([^*]*)\*PLT-1\*/, 'B3*$1**').replace(/(B3\*[^~]*?\*)(\d{8})(\*)/, '$120261341$3');
  const p = parseEdi210(readInterchange(text).transactions[0], rules);
  assert.equal(p.fields.invoiceNumber.value, null);
  assert.equal(p.fields.invoiceNumber.status, 'missing');
  assert.equal(p.fields.invoiceDate.value, null);
  assert.equal(p.fields.invoiceDate.status, 'uncertain');
});

test('edi: envelope count mismatches are recorded as errors; a file with no 210 is refused', () => {
  const rec = specToRecord(SPECS.happyPath({ invoiceNumber: 'PLT-2', date: '12/01/2026' }));
  const text = buildEdi210([rec], { sender: 'PRAIRIELINE', date: '12/01/2026' }).toString('latin1').replace(/SE\*(\d+)\*/, (m, n) => `SE*${Number(n) + 5}*`);
  const ic = readInterchange(text);
  assert.ok(ic.transactions[0].errors.length + ic.errors.length > 0);
  assert.throws(() => readInterchange('ISA*00*          *00*          *ZZ*X              *ZZ*Y              *261201*0930*U*00401*000000001*0*T*>~IEA*0*000000001~'), EdiError);
});

// --- statements ---------------------------------------------------------------------------------------

test('csv statement: header found, totals row skipped, one parsed row per invoice with cell evidence', () => {
  const st = readStatement(sample('PLT-58440_prairie-line_statement.csv'), 'csv', rules);
  assert.equal(st.rows.length, 3);
  const p = parseStatementRow(st, st.rows[0], rules);
  assert.equal(p.fields.invoiceNumber.value, 'PLT-58440');
  assert.equal(p.fields.invoiceNumber.evidence.row, st.rows[0].rowNumber);
  assert.match(p.fields.invoiceNumber.evidence.col, /^[A-Z]+$/);
  assert.ok(p.fields.total.value > 0);
  assert.ok(p.lineItems.length >= 2);
  assert.notEqual(rowFingerprint(st, st.rows[0]), rowFingerprint(st, st.rows[1]));
});

test('xlsx statement: title row above the header, dates from date cells, accessorial columns grouped', () => {
  const st = readStatement(sample('SCC-2026-1240_summit-cold-chain_statement.xlsx'), 'xlsx', rules);
  assert.equal(st.rows.length, 3);
  assert.ok(st.headerRow > 1, 'the title row is skipped');
  const p = parseStatementRow(st, st.rows[0], rules);
  assert.equal(p.fields.invoiceNumber.value, 'SCC-2026-1240');
  assert.match(p.fields.invoiceDate.value, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(p.fields.invoiceDate.note, /serial/i);
  const det = p.lineItems.find((l) => /detention/i.test(l.description));
  assert.ok(det && det.qty > 0 && det.rate > 0, 'accessorial type/hours/rate/charge become one line');
});

test('statement: a sheet without invoice # and total columns is refused', () => {
  assert.throws(() => readStatement(Buffer.from('Name,Amount\nfoo,12\n'), 'csv', rules), StatementError);
});

test('format samples are reproducible from the catalog (same numbers -> same bytes)', () => {
  const a = buildFormatSample('csv-statement', ['PLT-1', 'PLT-2', 'PLT-3'], '11/30/2026');
  const b = buildFormatSample('csv-statement', ['PLT-1', 'PLT-2', 'PLT-3'], '11/30/2026');
  assert.ok(a.buffer.equals(b.buffer));
  assert.ok(sample('PLT-58440_prairie-line_statement.csv').equals(buildFormatSample('csv-statement', ['PLT-58440', 'PLT-58441', 'PLT-58442'], '11/30/2026').buffer));
});
