// Works out what kind of invoice file was uploaded from its bytes (the file name is only a hint).
// Supported: PDF, JPEG/PNG photos and scans, X12 EDI 210 freight invoices, CSV and Excel (.xlsx) statements.
// Anything else is refused with a message that says what the file looks like and what to send instead.

import { readZip } from './zip.js';
import { decodeText } from './csv.js';

export const FORMAT_LABELS = {
  pdf: 'PDF',
  image: 'Photo or scan (image)',
  edi: 'EDI 210 (X12)',
  csv: 'CSV statement',
  xlsx: 'Excel statement',
};

export const FORMAT_EXT = { pdf: '.pdf', jpeg: '.jpg', png: '.png', edi: '.edi', csv: '.csv', xlsx: '.xlsx' };

export const FORMAT_MIME = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
  edi: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const reject = (code, message) => ({ ok: false, code, message });

/**
 * @returns {{ ok: true, format: 'pdf'|'image'|'edi'|'csv'|'xlsx', subtype: string, ext: string, mime: string, label: string, signature: string }
 *          | { ok: false, code: string, message: string }}
 */
export function detectFormat(buffer, fileName = '') {
  const name = String(fileName);
  const ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
  const head = buffer.subarray(0, 1024).toString('latin1');
  const signature = buffer.subarray(0, 8).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
  const ok = (format, subtype) => ({ ok: true, format, subtype, ext: FORMAT_EXT[subtype], mime: FORMAT_MIME[subtype], label: FORMAT_LABELS[format], signature });

  if (head.includes('%PDF-')) return ok('pdf', 'pdf');
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return ok('image', 'jpeg');
  if (buffer.length >= 8 && buffer.readUInt32BE(0) === 0x89504e47 && buffer.readUInt32BE(4) === 0x0d0a1a0a) return ok('image', 'png');

  // ISO media containers: iPhone HEIC/HEIF photos.
  if (buffer.length > 12 && buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1');
    if (/^(heic|heix|hevc|hevx|mif1|msf1|heim|heis|avif)$/.test(brand)) {
      return reject('unsupported_heic', `"${name}" is a HEIC/HEIF photo (the iPhone default). Save or export it as JPEG ("Most Compatible" in the camera settings) or as PDF, then upload it again.`);
    }
    return reject('unsupported_type', `"${name}" looks like a video or media file, not an invoice. Upload a PDF, a JPEG/PNG photo, an EDI 210 file or a CSV/Excel statement.`);
  }
  if (head.startsWith('GIF8')) return reject('unsupported_image', `"${name}" is a GIF image. Photos must be JPEG or PNG.`);
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return reject('unsupported_image', `"${name}" is a WebP image. Save it as JPEG or PNG and upload it again.`);
  if (head.startsWith('II*\x00') || head.startsWith('MM\x00*')) return reject('unsupported_image', `"${name}" is a TIFF image. Save it as PDF, JPEG or PNG and upload it again.`);
  if (head.startsWith('BM') && buffer.length > 26 && buffer.readUInt32LE(2) === buffer.length) return reject('unsupported_image', `"${name}" is a BMP image. Save it as JPEG or PNG and upload it again.`);
  if (buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    return reject('unsupported_office', `"${name}" is an older Microsoft Office file (.xls or .doc). Save a spreadsheet as .xlsx or CSV, or a document as PDF, then upload it again.`);
  }

  if (head.startsWith('PK\x03\x04') || head.startsWith('PK\x05\x06')) {
    let parts;
    try {
      parts = readZip(buffer);
    } catch (err) {
      return reject('unreadable_zip', `"${name}" is a ZIP-based file that could not be opened (${err.message}).`);
    }
    if (parts.has('xl/workbook.xml')) return ok('xlsx', 'xlsx');
    if (parts.has('word/document.xml')) return reject('unsupported_office', `"${name}" is a Word document. Save it as PDF and upload it again.`);
    if (parts.has('ppt/presentation.xml')) return reject('unsupported_office', `"${name}" is a PowerPoint file. Save the invoice page as PDF and upload it again.`);
    return reject('unsupported_type', `"${name}" is a ZIP archive. Upload the invoice files one at a time.`);
  }

  // Text formats: EDI or delimited text.
  const sample = buffer.subarray(0, 4096);
  const binary = sample.some((b) => b === 0) && !(buffer[0] === 0xff && buffer[1] === 0xfe) && !(buffer[0] === 0xfe && buffer[1] === 0xff);
  if (binary) return reject('unsupported_type', `"${name}" is not a recognized invoice file. Upload a PDF, a JPEG/PNG photo, an EDI 210 file or a CSV/Excel statement.`);
  const text = decodeText(buffer).replace(/^\s+/, '');
  if (/^ISA[^A-Za-z0-9\s]/.test(text) || /(^|[~\n'])\s*ST[*|^]\d{3}/.test(text.slice(0, 4000))) {
    const types = [...new Set([...text.matchAll(/(?:^|[~\n'])\s*ST([*|^])(\d{3})\1/g)].map((m) => m[2]))];
    if (types.includes('210')) return ok('edi', 'edi');
    const named = { 810: 'an EDI 810 (general invoice)', 214: 'an EDI 214 (shipment status)', 204: 'an EDI 204 (load tender)', 990: 'an EDI 990 (tender response)', 997: 'an EDI 997 (acknowledgment)' };
    const what = types.length ? types.map((t) => named[t] || `an EDI ${t} transaction`).join(', ') : 'an X12 interchange without transaction sets';
    return reject('unsupported_edi', `"${name}" is ${what}. Only freight invoices (EDI 210) are read here.`);
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  const delimited = lines.length >= 2 && lines.filter((l) => /[,;\t|]/.test(l)).length >= Math.min(lines.length, 2);
  if (delimited || ext === 'csv' || ext === 'tsv') return ok('csv', 'csv');
  return reject('unsupported_text', `"${name}" is a plain-text file that is neither an EDI 210 file nor a CSV statement.`);
}
