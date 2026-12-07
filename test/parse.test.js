// Extraction + parsing against the fictional demo PDFs in demo-invoices/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPdfText, PdfReadError } from '../src/pipeline/extract.js';
import { parseInvoice } from '../src/pipeline/parse.js';
import { DEFAULT_RULES } from '../src/config/defaults.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo-invoices');
const load = async (file) => {
  const extraction = await extractPdfText(fs.readFileSync(path.join(DIR, file)));
  return { extraction, parsed: parseInvoice(extraction, DEFAULT_RULES) };
};

test('happy path: every field read with high confidence, values match the PDF', async () => {
  const { parsed } = await load('PLT-58213_prairie-line_happy-path.pdf');
  const f = parsed.fields;
  assert.equal(f.vendorName.value, 'Prairie Line Trucking LLC');
  assert.equal(f.vendorId.value, 'V-1001');
  assert.equal(f.invoiceNumber.value, 'PLT-58213');
  assert.equal(f.invoiceDate.value, '2026-11-21');
  assert.equal(f.poNumber.value, 'PO-2026-04817');
  assert.equal(f.currency.value, 'USD');
  assert.equal(f.subtotal.value, 339370);
  assert.equal(f.tax.value, 0);
  assert.equal(f.total.value, 339370);
  for (const field of Object.values(f)) {
    if (field.required) assert.equal(field.status, 'ok', `${field.key} should be ok`);
    if (field.status === 'ok') assert.ok(field.evidence, `${field.key} should carry evidence`);
  }
  assert.deepEqual(
    parsed.lineItems.map((l) => [l.qty, l.rate, l.amount]),
    [
      [1, 285000, 285000],
      [1, 43120, 43120],
      [1.5, 7500, 11250],
    ]
  );
});

test('missing info: blank invoice number stays missing and the smudged PO stays uncertain', async () => {
  const { parsed } = await load('bayou-crossdock_missing-invoice-number.pdf');
  const f = parsed.fields;
  assert.equal(f.invoiceNumber.value, null);
  assert.equal(f.invoiceNumber.status, 'missing');
  assert.equal(f.invoiceNumber.confidence, 0);
  assert.equal(f.poNumber.status, 'uncertain');
  assert.ok(f.poNumber.confidence < DEFAULT_RULES.confidenceThreshold);
  // The partial value is reported as read, not completed to a real PO.
  assert.equal(f.poNumber.value, 'PO-2026-0485');
});

test('rotated stamps and watermarks are ignored, not read as fields', async () => {
  const { extraction, parsed } = await load('HVD-77120_harborview_resubmitted.pdf');
  assert.ok(extraction.rotatedIgnored >= 1);
  assert.equal(parsed.fields.invoiceNumber.value, 'HVD-77120');
});

test('scanned PDF: no text layer is detected (no OCR guessing)', async () => {
  const { extraction } = await load('edge_scanned-no-text-layer.pdf');
  assert.equal(extraction.pageCount, 1);
  assert.equal(extraction.textChars, 0);
});

test('damaged PDF raises a readable error', async () => {
  await assert.rejects(extractPdfText(Buffer.from('%PDF-1.4\nthis is not really a pdf')), (err) => err instanceof PdfReadError || err instanceof Error);
});
