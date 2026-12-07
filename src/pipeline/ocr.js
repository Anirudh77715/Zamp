// OCR for photos and scanned PDFs, run on this server with Tesseract (tesseract.js, English model from
// node_modules: no network calls). OCR words are turned into the same lines and cells the PDF text layer
// gives, so the same deterministic parser reads them. Every value read this way keeps:
//   - its confidence capped by the lowest OCR word confidence inside it, and
//   - its evidence box drawn around the original word boxes on the image.
// Skew: a phone photo is rarely straight, so word positions are de-rotated (median baseline angle) before
// grouping into lines; the evidence boxes stay on the original image.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getDocument, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildLines } from './extract.js';
import { encodePng } from '../intake/image.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LANG_PATH = path.join(__dirname, '..', '..', 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int');
const STANDARD_FONTS = pathToFileURL(path.join(__dirname, '..', '..', 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep).href;
const OCR_TIMEOUT_MS = 120000;
const MAX_OCR_PAGES = 3;
const LETTER_WIDTH = 612;
export const OCR_ENGINE = 'Tesseract (tesseract.js 7, English model), running on this server';

let workerPromise = null;

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker, OEM, PSM } = await import('tesseract.js');
      const worker = await createWorker('eng', OEM.LSTM_ONLY, { langPath: LANG_PATH, cacheMethod: 'none', gzip: true, logger: () => {}, errorHandler: () => {} });
      // "Single column of text of variable sizes" (PSM 4) found the most invoice text in testing: automatic layout
      // (PSM 3) can swallow a letterhead next to a coloured bar, and sparse mode (PSM 11) drops single digits and
      // white-on-dark totals. Lines and columns are rebuilt from word positions afterwards anyway.
      await worker.setParameters({ tessedit_pageseg_mode: process.env.OCR_PSM || PSM.SINGLE_COLUMN });
      return worker;
    })();
    workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

/** Stops the OCR worker (tests and scripts call this so Node can exit). */
export async function terminateOcr() {
  if (!workerPromise) return;
  const p = workerPromise;
  workerPromise = null;
  try {
    await (await p).terminate();
  } catch {
    /* already gone */
  }
}

async function recognize(png) {
  const worker = await getWorker();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`OCR did not finish within ${OCR_TIMEOUT_MS / 1000} seconds.`)), OCR_TIMEOUT_MS);
  });
  try {
    const { data } = await Promise.race([worker.recognize(png, {}, { blocks: true, text: false }), timeout]);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * OCR one image and place its words on a page.
 * @param map { W, H, a, b, c, d, e, f }: image pixel (x right, y down) -> page point, via the unit square
 *            u = x / W, v = 1 - y / H; X = a*u + c*v + e, Y = b*u + d*v + f (the PDF image convention).
 */
async function ocrToPage(image, map, pageNumber, page) {
  const data = await recognize(image);
  const raw = [];
  let lineId = 0;
  for (const block of data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        lineId++;
        const rowHeight = (line.rowAttributes && line.rowAttributes.row_height) || line.bbox.y1 - line.bbox.y0;
        for (const w of line.words || []) {
          const text = String(w.text || '').trim();
          if (!text) continue;
          raw.push({ text, conf: w.confidence, bbox: w.bbox, baseline: line.baseline, rowHeight, lineId });
        }
      }
    }
  }
  // Noise filter: very low-confidence specks and punctuation-only fragments are not used as text.
  const words = raw.filter((w) => w.conf >= 15 && (/[A-Za-z0-9$%#&]/.test(w.text) || w.conf >= 60));

  // Skew from the long baselines (image y grows downwards, so a positive angle slopes down to the right).
  const angles = (data.blocks || [])
    .flatMap((b) => (b.paragraphs || []).flatMap((p) => p.lines || []))
    .map((l) => l.baseline)
    .filter((b) => b && b.x1 - b.x0 > map.W * 0.12)
    .map((b) => Math.atan2(b.y1 - b.y0, b.x1 - b.x0))
    .sort((a, b) => a - b);
  const theta = angles.length ? angles[Math.floor(angles.length / 2)] : 0;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const cx = map.W / 2;
  const cy = map.H / 2;
  const derot = (x, y) => [cx + (x - cx) * cos + (y - cy) * sin, cy - (x - cx) * sin + (y - cy) * cos];
  const toPage = (x, y) => {
    const u = x / map.W;
    const v = 1 - y / map.H;
    return [map.a * u + map.c * v + map.e, map.b * u + map.d * v + map.f];
  };
  const sx = Math.hypot(map.a, map.b) / map.W;
  const sy = Math.hypot(map.c, map.d) / map.H;
  const box = (x0, y0, x1, y1) => {
    const p = [toPage(x0, y0), toPage(x1, y0), toPage(x0, y1), toPage(x1, y1)];
    const xs = p.map((q) => q[0]);
    const ys = p.map((q) => q[1]);
    const r = (n) => Math.round(n * 10) / 10;
    return [r(Math.min(...xs)), r(Math.min(...ys)), r(Math.max(...xs) - Math.min(...xs)), r(Math.max(...ys) - Math.min(...ys))];
  };

  const items = [];
  let textChars = 0;
  for (const w of words) {
    const { x0, y0, x1, y1 } = w.bbox;
    const wcx = (x0 + x1) / 2;
    const wcy = (y0 + y1) / 2;
    const bl = w.baseline;
    const by = bl && bl.x1 !== bl.x0 ? bl.y0 + ((bl.y1 - bl.y0) * (wcx - bl.x0)) / (bl.x1 - bl.x0) : y1;
    const [dcx, dcy] = derot(wcx, wcy);
    const [, dby] = derot(wcx, by);
    const ww = x1 - x0;
    const wh = y1 - y0;
    const [left, base] = toPage(dcx - ww / 2, dby);
    // A text line's box runs from ascenders to descenders, about 1.15 times the font size.
    const lineH = w.rowHeight * sy;
    const fontSize = Math.max(4, lineH / 1.15);
    const ocr = { text: w.text, conf: Math.round(w.conf), box: box(x0, y0, x1, y1), dbox: box(dcx - ww / 2, dcy - wh / 2, dcx + ww / 2, dcy + wh / 2) };
    items.push({ text: w.text, x: left, y: base, w: ww * sx, h: fontSize, fontSize, lineH, ocrLine: w.lineId, ocr });
    textChars += w.text.length;
  }
  // Words join into one cell only when Tesseract put them on the same text line and the gap is under about one
  // line height (a word space); wider gaps are columns (label, value, amount).
  const lines = buildLines(items, pageNumber, { canMerge: (prev, it, gap) => prev.ocrLine === it.ocrLine && gap < Math.max(prev.lineH, it.lineH) * 0.9 });
  const confs = items.map((i) => i.ocr.conf);
  return {
    page: { ...page, pageNumber, lines },
    words: items.map((i) => ({ ...i.ocr, page: pageNumber })),
    textChars,
    skewDegrees: Math.round((theta * 180) / Math.PI * 10) / 10,
    meanConfidence: confs.length ? Math.round(confs.reduce((s, c) => s + c, 0) / confs.length) : 0,
  };
}

/** OCR a JPEG/PNG photo or scan. The page is scaled to Letter width so the parser's spacing rules apply. */
export async function ocrImage(buffer, info) {
  const W = info.displayWidth;
  const H = info.displayHeight;
  const s = LETTER_WIDTH / W;
  const pageH = Math.round(H * s * 10) / 10;
  const r = await ocrToPage(buffer, { W, H, a: LETTER_WIDTH, b: 0, c: 0, d: pageH, e: 0, f: 0 }, 1, { width: LETTER_WIDTH, height: pageH, originX: 0, originY: 0 });
  return {
    pageCount: 1,
    pagesParsed: 1,
    pages: [r.page],
    textChars: r.textChars,
    rotatedIgnored: 0,
    ocr: { engine: OCR_ENGINE, source: 'the photo', words: r.words.length, chars: r.textChars, meanConfidence: r.meanConfidence, skewDegrees: [r.skewDegrees], wordBoxes: r.words, scale: s },
  };
}

/** OCR the page images of a scanned PDF (no text layer). Uses the largest image on each page. */
export async function ocrScannedPdf(buffer) {
  const doc = await getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    isOffscreenCanvasSupported: false,
    standardFontDataUrl: STANDARD_FONTS,
    verbosity: 0,
  }).promise;
  const pageCount = doc.numPages;
  const pages = [];
  const words = [];
  const skew = [];
  let textChars = 0;
  let confSum = 0;
  let pagesWithImages = 0;
  try {
    for (let p = 1; p <= Math.min(pageCount, MAX_OCR_PAGES); p++) {
      const page = await doc.getPage(p);
      const [vx0, vy0, vx1, vy1] = page.view;
      const pageInfo = { width: vx1 - vx0, height: vy1 - vy0, originX: vx0, originY: vy0 };
      const img = await largestImage(page);
      if (!img) {
        pages.push({ ...pageInfo, pageNumber: p, lines: [] });
        continue;
      }
      pagesWithImages++;
      const [a, b, c, d, e, f] = img.ctm;
      const r = await ocrToPage(img.png, { W: img.width, H: img.height, a, b, c, d, e, f }, p, pageInfo);
      pages.push(r.page);
      words.push(...r.words);
      skew.push(r.skewDegrees);
      textChars += r.textChars;
      confSum += r.meanConfidence * r.words.length;
    }
  } finally {
    await doc.destroy();
  }
  return {
    pageCount,
    pagesParsed: pages.length,
    pages,
    textChars,
    rotatedIgnored: 0,
    ocr: {
      engine: OCR_ENGINE,
      source: pagesWithImages ? `the scanned page image${pagesWithImages > 1 ? 's' : ''}` : 'the PDF (it has no page images to read)',
      words: words.length,
      chars: textChars,
      meanConfidence: words.length ? Math.round(confSum / words.length) : 0,
      skewDegrees: skew,
      wordBoxes: words,
      pagesWithImages,
      pagesSkipped: Math.max(0, pageCount - MAX_OCR_PAGES),
    },
  };
}

async function largestImage(page) {
  const ops = await page.getOperatorList();
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const found = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args);
    else if (fn === OPS.paintImageXObject) found.push({ id: args[0], ctm, area: Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]) });
  }
  found.sort((x, y) => y.area - x.area);
  const [vx0, vy0, vx1, vy1] = page.view;
  const pageArea = (vx1 - vx0) * (vy1 - vy0);
  for (const f of found) {
    if (f.area < pageArea * 0.3) break; // logos and stamps are not a scanned page
    const obj = await getObj(f.id.startsWith('g_') ? page.commonObjs : page.objs, f.id);
    if (!obj || !obj.data || !obj.width || !obj.height) continue;
    const png = toPng(obj);
    if (png) return { png, width: obj.width, height: obj.height, ctm: f.ctm };
  }
  return null;
}

function getObj(objs, id) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 10000);
    try {
      objs.get(id, (o) => {
        clearTimeout(t);
        resolve(o);
      });
    } catch {
      clearTimeout(t);
      resolve(null);
    }
  });
}

/** pdf.js image kinds: 1 = 1-bit gray (bit set = white), 2 = RGB, 3 = RGBA. */
function toPng({ width, height, kind, data }) {
  if (kind === 2) return encodePng({ width, height, channels: 3, data });
  if (kind === 3) return encodePng({ width, height, channels: 4, data });
  if (kind === 1) {
    const rowBytes = (width + 7) >> 3;
    const gray = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) gray[y * width + x] = data[y * rowBytes + (x >> 3)] & (128 >> (x & 7)) ? 255 : 0;
    return encodePng({ width, height, channels: 1, data: gray });
  }
  return null;
}

/**
 * After parsing OCR text: cap each value's confidence by the OCR words inside its evidence box, and move the
 * box onto the original (not de-rotated) word positions so it lines up with the image.
 */
export function applyOcr(parsed, ocr, rules) {
  const words = ocr.wordBoxes || [];
  const inside = (bbox, page) => {
    if (!bbox) return [];
    const [x, y, w, h] = bbox;
    return words.filter((wd) => {
      if (page != null && wd.page !== page) return false;
      const cxw = wd.dbox[0] + wd.dbox[2] / 2;
      const cyw = wd.dbox[1] + wd.dbox[3] / 2;
      return cxw >= x - 1.5 && cxw <= x + w + 1.5 && cyw >= y - 1.5 && cyw <= y + h + 1.5;
    });
  };
  const union = (ws) => {
    const x0 = Math.min(...ws.map((w) => w.box[0]));
    const y0 = Math.min(...ws.map((w) => w.box[1]));
    const x1 = Math.max(...ws.map((w) => w.box[0] + w.box[2]));
    const y1 = Math.max(...ws.map((w) => w.box[1] + w.box[3]));
    const r = (n) => Math.round(n * 10) / 10;
    return [r(x0), r(y0), r(x1 - x0), r(y1 - y0)];
  };
  const threshold = rules.confidenceThreshold;
  for (const f of Object.values(parsed.fields)) {
    if (!f.evidence || !f.evidence.bbox) continue;
    const ws = inside(f.evidence.bbox, f.evidence.page);
    if (!ws.length) continue;
    // Confidence comes from the words of the value itself; the label next to it only has to match its pattern.
    const valueText = String(f.display ?? f.raw ?? '');
    const valueWords = ws.filter((w) => valueText.includes(w.text));
    const min = Math.min(...(valueWords.length ? valueWords : ws).map((w) => w.conf));
    f.evidence.bbox = union(ws);
    f.evidence.ocr = true;
    f.extra = { ...(f.extra || {}), ocr: { minWordConfidence: min, words: ws.length } };
    const capped = Math.round(Math.min(f.confidence, min / 100) * 100) / 100;
    if (capped < f.confidence) f.confidence = capped;
    f.method = `ocr ${f.method || ''}`.trim();
    if (f.value != null && f.status === 'ok' && f.confidence < threshold) {
      f.status = 'uncertain';
      f.note = `${f.note ? `${f.note} ` : ''}OCR word confidence ${min}% is below the threshold.`;
    }
  }
  for (const li of parsed.lineItems) {
    if (!li.evidence || !li.evidence.bbox) continue;
    const ws = inside(li.evidence.bbox, li.evidence.page);
    if (!ws.length) continue;
    const min = Math.min(...ws.map((w) => w.conf));
    li.evidence.bbox = union(ws);
    li.evidence.ocr = true;
    li.ocrMinConfidence = min;
    if (min / 100 < li.confidence) {
      li.confidence = Math.round((min / 100) * 100) / 100;
      if (li.confidence < threshold) li.issues.push(`OCR word confidence ${min}% is below the threshold.`);
    }
  }
  return parsed;
}
