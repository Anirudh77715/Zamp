// Writes the fictional sample files for the other invoice formats into demo-invoices/:
//   - an EDI 210 interchange (2 invoices), a CSV statement (3) and an Excel statement (3)
//   - a phone photo (JPEG) and a scanned PDF (page image only, no text layer) of one invoice, for OCR
//
//   npm run make-format-samples            writes only the files that are missing (existing files keep their bytes)
//
// The photo and scan are drawn from a demo PDF with pdf.js and @napi-rs/canvas (installed with pdfjs-dist as an
// optional dependency). If that package is not available, those two files are skipped with a message.
// Every company, address and number is invented for the PS-4 case study.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { SPECS } from '../src/demo/catalog.js';
import { renderInvoicePdf } from '../src/demo/invoicePdf.js';
import { buildFormatSample } from '../src/demo/formats.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
// SAMPLES_OUT_DIR lets a test write the samples somewhere else.
const OUT_DIR = process.env.SAMPLES_OUT_DIR ? path.resolve(process.env.SAMPLES_OUT_DIR) : path.join(ROOT, 'demo-invoices');
fs.mkdirSync(OUT_DIR, { recursive: true });

export const FORMAT_SAMPLES = {
  edi: { scenario: 'edi-210-batch', numbers: ['HVD-79120', 'HVD-79121'], date: '11/30/2026' },
  csv: { scenario: 'csv-statement', numbers: ['PLT-58440', 'PLT-58441', 'PLT-58442'], date: '11/30/2026' },
  xlsx: { scenario: 'xlsx-statement', numbers: ['SCC-2026-1240', 'SCC-2026-1241', 'SCC-2026-1242'], date: '12/04/2026' },
};
export const PHOTO_FILE = 'PLT-58460_prairie-line_phone-photo.jpg';
export const SCAN_FILE = 'PLT-58461_prairie-line_scanned.pdf';

let written = 0;
let kept = 0;
const write = async (file, make) => {
  const target = path.join(OUT_DIR, file);
  if (fs.existsSync(target)) {
    kept++;
    return;
  }
  fs.writeFileSync(target, await make());
  written++;
  console.log(`  wrote ${file}`);
};

for (const s of Object.values(FORMAT_SAMPLES)) {
  const sample = buildFormatSample(s.scenario, s.numbers, s.date);
  await write(sample.fileName, () => sample.buffer);
}

let canvasOk = true;
try {
  await import('@napi-rs/canvas');
} catch {
  canvasOk = false;
  console.log('  skipped the photo and scan samples: @napi-rs/canvas (an optional pdf.js dependency) is not installed.');
}
if (canvasOk) {
  await write(PHOTO_FILE, async () => phonePhoto(await renderInvoicePdf({ ...SPECS.happyPath({ invoiceNumber: 'PLT-58460', date: '11/30/2026' }), footerNote: 'Sample phone photo for the OCR demo.' })));
  await write(SCAN_FILE, async () => scannedPdf(await renderInvoicePdf({ ...SPECS.happyPath({ invoiceNumber: 'PLT-58461', date: '12/01/2026' }), footerNote: 'Sample scan for the OCR demo.' })));
}
console.log(`Wrote ${written} fictional sample file(s), kept ${kept} existing file(s) in ${OUT_DIR}`);

// --- drawing ------------------------------------------------------------------------------------------

/** Deterministic pseudo-random numbers, so the samples come out the same every time. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function renderPage(pdfBuffer, dpi) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({
    data: new Uint8Array(pdfBuffer),
    standardFontDataUrl: path.join(ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep,
    disableFontFace: true,
    useSystemFonts: false,
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: dpi / 72 });
  const { canvas, context } = doc.canvasFactory.create(Math.ceil(vp.width), Math.ceil(vp.height));
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport: vp }).promise;
  await doc.destroy();
  return canvas;
}

/** The invoice on a desk, photographed slightly crooked under warm light, with sensor noise. */
async function phonePhoto(pdfBuffer) {
  const { createCanvas } = await import('@napi-rs/canvas');
  const page = await renderPage(pdfBuffer, 200);
  const W = 1900;
  const H = 2460;
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  const desk = g.createLinearGradient(0, 0, W, H);
  desk.addColorStop(0, '#6b5a48');
  desk.addColorStop(1, '#4a3d31');
  g.fillStyle = desk;
  g.fillRect(0, 0, W, H);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((-1.6 * Math.PI) / 180);
  g.transform(1, 0.004, -0.006, 1, 0, 0);
  g.shadowColor = 'rgba(0,0,0,0.45)';
  g.shadowBlur = 40;
  g.shadowOffsetX = 14;
  g.shadowOffsetY = 18;
  g.drawImage(page, -page.width / 2, -page.height / 2);
  g.restore();
  // Warm light from the top left, falling off towards the bottom right.
  const light = g.createRadialGradient(W * 0.3, H * 0.2, 100, W * 0.5, H * 0.55, H * 0.85);
  light.addColorStop(0, 'rgba(255,244,214,0.10)');
  light.addColorStop(1, 'rgba(20,12,0,0.22)');
  g.fillStyle = light;
  g.fillRect(0, 0, W, H);
  const img = g.getImageData(0, 0, W, H);
  const rand = rng(58460);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rand() - 0.5) * 18;
    img.data[i] = clamp(img.data[i] + n);
    img.data[i + 1] = clamp(img.data[i + 1] + n);
    img.data[i + 2] = clamp(img.data[i + 2] + n);
  }
  g.putImageData(img, 0, 0);
  return c.toBuffer('image/jpeg', 84);
}

/** A grey office scan: a little crooked, with toner speckles, embedded in a PDF with no text layer. */
async function scannedPdf(pdfBuffer) {
  const { createCanvas } = await import('@napi-rs/canvas');
  const page = await renderPage(pdfBuffer, 200);
  const W = page.width;
  const H = page.height;
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((0.7 * Math.PI) / 180);
  g.drawImage(page, -W / 2, -H / 2);
  g.restore();
  const img = g.getImageData(0, 0, W, H);
  const rand = rng(58461);
  const gray = new Uint8ClampedArray(W * H * 4);
  for (let i = 0, p = 0; i < img.data.length; i += 4, p++) {
    let v = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
    v = v > 200 ? 246 - (rand() < 0.0015 ? 140 : 0) : v * 0.85 + (rand() - 0.5) * 24;
    gray[i] = gray[i + 1] = gray[i + 2] = clamp(v);
    gray[i + 3] = 255;
  }
  img.data.set(gray);
  g.putImageData(img, 0, 0);
  const png = c.toBuffer('image/png');
  const doc = new PDFDocument({ size: 'LETTER', margin: 0, info: { Title: 'Fictional demo invoice - scanned copy', Author: 'PS-4 case study demo generator', Subject: 'FICTIONAL DEMO DATA - scanned page image, no text layer' } });
  const chunks = [];
  doc.on('data', (d) => chunks.push(d));
  const done = new Promise((resolve) => doc.on('end', resolve));
  doc.image(png, 0, 0, { width: 612, height: 792 });
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

function clamp(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
