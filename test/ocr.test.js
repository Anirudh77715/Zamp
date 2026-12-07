// OCR on the fictional sample photo and scan: values carry image evidence and OCR word confidence, and nothing
// that OCR could not read is filled in. Runs Tesseract locally (tesseract.js, English model in node_modules).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RULES } from '../src/config/defaults.js';
import { imageInfo } from '../src/intake/image.js';
import { ocrImage, ocrScannedPdf, applyOcr, terminateOcr } from '../src/pipeline/ocr.js';
import { parseInvoice } from '../src/pipeline/parse.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo-invoices');
const sample = (name) => fs.readFileSync(path.join(DIR, name));
after(() => terminateOcr());

const read = async (extraction) => applyOcr(parseInvoice(extraction, DEFAULT_RULES), extraction.ocr, DEFAULT_RULES);

test('phone photo: OCR reads the invoice; every value has a box on the image and an OCR word confidence', { timeout: 180000 }, async () => {
  const buf = sample('PLT-58460_prairie-line_phone-photo.jpg');
  const extraction = await ocrImage(buf, imageInfo(buf));
  assert.ok(extraction.ocr.words > 80, `only ${extraction.ocr.words} words`);
  assert.ok(Math.abs(extraction.ocr.skewDegrees[0]) > 0.5, 'the photo is taken at an angle and the skew is measured');
  const parsed = await read(extraction);
  const f = parsed.fields;
  assert.equal(f.invoiceNumber.value, 'PLT-58460');
  assert.equal(f.vendorId.value, 'V-1001');
  for (const field of Object.values(f)) {
    if (field.value == null) continue;
    assert.ok(field.evidence && field.evidence.bbox && field.evidence.bbox.length === 4, `${field.key} has a box`);
    if (field.evidence.ocr) {
      assert.ok(field.extra.ocr.minWordConfidence >= 0 && field.extra.ocr.minWordConfidence <= 100);
      assert.ok(field.confidence <= field.extra.ocr.minWordConfidence / 100 + 1e-9, `${field.key} confidence is capped by OCR`);
    }
  }
});

test('scanned PDF: OCR reads the page image placed on the page; boxes are in PDF points', { timeout: 180000 }, async () => {
  const extraction = await ocrScannedPdf(sample('PLT-58461_prairie-line_scanned.pdf'));
  assert.equal(extraction.ocr.pagesWithImages, 1);
  const parsed = await read(extraction);
  assert.equal(parsed.fields.invoiceNumber.value, 'PLT-58461');
  const [x, y, w, h] = parsed.fields.invoiceNumber.evidence.bbox;
  assert.ok(x >= 0 && y >= 0 && x + w <= 612 && y + h <= 792, 'box inside the Letter page');
});

test('a PDF with no text and no page image: nothing for OCR to read', { timeout: 60000 }, async () => {
  const extraction = await ocrScannedPdf(sample('edge_scanned-no-text-layer.pdf'));
  assert.equal(extraction.ocr.pagesWithImages, 0);
  assert.equal(extraction.ocr.words, 0);
});
