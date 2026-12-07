// Reads the PDF's embedded text layer with Mozilla pdf.js and rebuilds it into lines and cells
// with page coordinates, so every extracted value can point back to where it was printed.
// No OCR: a PDF without a text layer is reported as unreadable rather than guessed at.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STANDARD_FONTS = pathToFileURL(path.join(__dirname, '..', '..', 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep).href;
const MAX_PAGES = 10;

export class PdfReadError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export async function extractPdfText(buffer) {
  let doc;
  try {
    doc = await getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      standardFontDataUrl: STANDARD_FONTS,
      verbosity: 0,
    }).promise;
  } catch (err) {
    if (err && err.name === 'PasswordException') {
      throw new PdfReadError('The PDF is password-protected, so its contents cannot be read.', 'password');
    }
    throw new PdfReadError(`The PDF could not be opened (${err && err.message ? err.message : 'unknown error'}). It may be damaged.`, 'corrupt');
  }

  const pages = [];
  let rotatedIgnored = 0;
  let textChars = 0;
  const pageCount = doc.numPages;
  try {
    for (let p = 1; p <= Math.min(pageCount, MAX_PAGES); p++) {
      const page = await doc.getPage(p);
      const [x0, y0, x1, y1] = page.view;
      const tc = await page.getTextContent();
      const raw = [];
      for (const it of tc.items) {
        if (typeof it.str !== 'string') continue;
        const text = it.str.replace(/\s+/g, ' ');
        if (!text.trim()) continue;
        const [a, b, c, d, e, f] = it.transform;
        if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01) {
          // Rotated text = watermarks / stamps / handwriting overlays. Not used as evidence.
          rotatedIgnored++;
          continue;
        }
        const fontSize = Math.abs(d) || Math.abs(a) || 10;
        raw.push({ text, x: e, y: f, w: it.width, h: it.height || fontSize, fontSize });
        textChars += text.trim().length;
      }
      pages.push({ pageNumber: p, width: x1 - x0, height: y1 - y0, originX: x0, originY: y0, lines: buildLines(raw, p) });
    }
  } finally {
    await doc.destroy();
  }

  return { pageCount, pagesParsed: pages.length, pages, textChars, rotatedIgnored };
}

/**
 * Groups positioned text items into lines (same baseline) and cells (items closer than mergeGap x font size).
 * Items that carry OCR word data keep it in cell.words, so evidence can point back to the original word boxes.
 */
export function buildLines(items, pageNumber, { mergeGap = 0.35, canMerge = null } = {}) {
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const tol = Math.max(2, it.fontSize * 0.3);
    let line = lines.find((l) => Math.abs(l.y - it.y) <= tol);
    if (!line) {
      line = { page: pageNumber, y: it.y, items: [] };
      lines.push(line);
    }
    line.items.push(it);
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map((l) => {
    l.items.sort((a, b) => a.x - b.x);
    const cells = [];
    for (const it of l.items) {
      const prev = cells[cells.length - 1];
      const gap = prev ? it.x - (prev.x + prev.w) : Infinity;
      if (prev && (canMerge ? canMerge(prev, it, gap) : gap < it.fontSize * mergeGap)) {
        const needsSpace = gap > it.fontSize * 0.08 && !prev.text.endsWith(' ') && !it.text.startsWith(' ');
        prev.text += (needsSpace ? ' ' : '') + it.text;
        prev.w = it.x + it.w - prev.x;
        prev.h = Math.max(prev.h, it.h);
        prev.fontSize = Math.max(prev.fontSize, it.fontSize);
        if (prev.words && it.ocr) prev.words.push(it.ocr);
      } else {
        cells.push({ ...it, page: pageNumber, ...(it.ocr ? { words: [it.ocr] } : {}) });
      }
    }
    for (const c of cells) c.text = c.text.trim();
    const clean = cells.filter((c) => c.text);
    return { page: pageNumber, y: l.y, cells: clean, text: clean.map((c) => c.text).join('   ') };
  });
}

/** Bounding box in PDF user space [x, yBottom, width, height] for highlighting. */
export function cellBox(cell) {
  return [round(cell.x), round(cell.y - cell.fontSize * 0.25), round(cell.w), round(cell.fontSize * 1.2)];
}

export function unionBox(cells) {
  const boxes = cells.map(cellBox);
  const x0 = Math.min(...boxes.map((b) => b[0]));
  const y0 = Math.min(...boxes.map((b) => b[1]));
  const x1 = Math.max(...boxes.map((b) => b[0] + b[2]));
  const y1 = Math.max(...boxes.map((b) => b[1] + b[3]));
  return [round(x0), round(y0), round(x1 - x0), round(y1 - y0)];
}

const round = (n) => Math.round(n * 10) / 10;
