// Extraction on invoice layouts the parser was not written for (test/fixtures/layouts, correct values in
// expected.json), and the decision checks that depend on what is read from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPdfText } from '../src/pipeline/extract.js';
import { parseInvoice, validate, describePattern } from '../src/pipeline/parse.js';
import { classifyLines, amountChecks } from '../src/pipeline/checks.js';
import { DEFAULT_RULES } from '../src/config/defaults.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'layouts');
const expected = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));
const parse = async (file) => parseInvoice(await extractPdfText(fs.readFileSync(path.join(DIR, file))), DEFAULT_RULES);
const matches = (want, got) => (want && typeof want === 'object' && Array.isArray(want.anyOf) ? want.anyOf.includes(got) : want === got);

/** The amount checks for a parsed invoice with no vendor or PO match (as for a carrier not in the records). */
const amounts = (parsed) => {
  const { checks } = amountChecks({ parsed, lines: classifyLines(parsed.lineItems, DEFAULT_RULES), po: null, vendor: null, rules: DEFAULT_RULES });
  return Object.fromEntries(checks.map((c) => [c.id, c]));
};

for (const inv of expected.invoices) {
  test(`${inv.file}: every field and line amount as printed, nothing filled in`, async () => {
    const parsed = await parse(inv.file);
    for (const [key, want] of Object.entries(inv.fields)) {
      const f = parsed.fields[key];
      assert.ok(matches(want, f.value), `${key}: got ${JSON.stringify(f.value)}, want ${JSON.stringify(want)}`);
      if (f.value != null) {
        assert.equal(f.status, 'ok', `${key} was read correctly and should not be flagged as uncertain`);
        assert.ok(f.evidence && f.evidence.bbox.length === 4, `${key} should point to where it was read`);
      }
    }
    assert.deepEqual(parsed.lineItems.map((l) => l.amount), inv.lineAmounts);
  });
}

test('values separated by " | " on one line are read one by one', async () => {
  const f = (await parse('summit-freightways_pipe-separated-header.pdf')).fields;
  assert.equal(f.invoiceDate.display, 'June 12, 2026');
  assert.equal(f.poNumber.raw, '7719035');
  assert.equal(f.terms.value, 'Net 30');
  assert.equal(f.currency.value, 'USD');
});

test('a heading next to a label is never read as a reference number', async () => {
  const f = (await parse('keystone-lane-logistics_stacked-labels.pdf')).fields;
  assert.equal(f.invoiceNumber.value, 'KLL-48213'); // not "DATE", the heading of the next box
  assert.equal(f.invoiceNumber.method, 'label-below');
  assert.equal(f.poNumber.value, '4471-0098'); // not "SHIP DATE"
  const heading = validate('invoiceNumber', 'DATE', DEFAULT_RULES);
  assert.equal(heading.valid, false);
  assert.match(heading.note, /no digits/);
});

test('a value found under a general label says so and is not trusted as much', async () => {
  const f = (await parse('keystone-lane-logistics_stacked-labels.pdf')).fields;
  assert.equal(f.invoiceDate.value, '2026-07-14');
  assert.equal(f.invoiceDate.confidence, 0.9);
  assert.match(f.invoiceDate.note, /general label "DATE"/);
});

test('PO numbers: another numbering scheme is a clean read, a near miss of the company format is uncertain', () => {
  assert.deepEqual(describePattern('^PO-\\d{4}-\\d{5}$'), { shape: 'AA-9999-99999', example: 'PO-NNNN-NNNNN' });
  assert.equal(describePattern('^(PO|SO)-\\d+$'), null);
  for (const clean of ['7719035', '45009117', 'PO-640882', '4471-0098']) {
    const r = validate('poNumber', clean, DEFAULT_RULES);
    assert.equal(r.valid, true, clean);
    assert.match(r.note, /not in this company's PO format \(PO-NNNN-NNNNN\)/);
  }
  for (const partial of ['PO-2026-0485', 'P0-2026-04851', 'PO-2026-O4851']) {
    const r = validate('poNumber', partial, DEFAULT_RULES);
    assert.equal(r.valid, false, partial);
    assert.equal(r.confidence, 0.45);
    assert.match(r.note, /incomplete or partly unreadable/);
  }
  assert.equal(validate('poNumber', 'PO-2026-04817', DEFAULT_RULES).valid, true);
});

test('no subtotal printed: the line items are checked against the total instead', async () => {
  const c = amounts(await parse('summit-freightways_pipe-separated-header.pdf'));
  assert.equal(c['AMT-02'].outcome, 'not_evaluated');
  assert.match(c['AMT-02'].summary, /No subtotal is printed/);
  assert.equal(c['AMT-03'].outcome, 'pass');
  assert.equal(c['AMT-03'].compared[0].label, 'Sum of line items (no subtotal printed)');
  // "Transportation charges $418.00" is the linehaul alone, with fuel listed apart: still consistent.
  assert.equal(c['AMT-04'].outcome, 'pass');
});

test('a charge added to the total twice is caught and pointed out', async () => {
  const c = amounts(await parse('blue-ridge-motor-freight_summary-rows.pdf'));
  assert.equal(c['AMT-03'].outcome, 'review');
  assert.match(c['AMT-03'].summary, /\$1,587\.80 .* but the total due is \$1,868\.60 \(\+\$280\.80\)/);
  assert.match(c['AMT-03'].summary, /equals line 2 \(Fuel surcharge, \$280\.80\): it may have been billed twice/);
});

test('payments and credits printed on the invoice reduce the total due', async () => {
  const parsed = await parse('keystone-lane-logistics_stacked-labels.pdf');
  assert.equal(Math.abs(parsed.fields.credits.value), 20000);
  const c = amounts(parsed);
  assert.equal(c['AMT-02'].outcome, 'pass');
  assert.equal(c['AMT-03'].outcome, 'pass');
  assert.match(c['AMT-03'].summary, /\$2,150\.00 \+ tax \$0\.00 − payments\/credits \$200\.00 = \$1,950\.00/);
});

test('common freight accessorials are recognised by name', async () => {
  const lines = classifyLines((await parse('summit-freightways_pipe-separated-header.pdf')).lineItems, DEFAULT_RULES);
  assert.deepEqual(
    lines.map((l) => l.category),
    ['base_freight', 'fuel_surcharge', 'liftgate', 'limited_access', 'appointment', 'unclassified']
  );
  // A reweigh adjustment is left unrecognised, so a person looks at it.
  assert.equal(lines[5].description.startsWith('Reweigh'), true);
});

test('summary rows under a charge table are not read as charges', async () => {
  const parsed = await parse('blue-ridge-motor-freight_summary-rows.pdf');
  assert.equal(parsed.lineItems.length, 5);
  assert.ok(!parsed.lineItems.some((l) => /accessorials/i.test(l.description)));
});

test('remit-to under a "CARRIER / REMIT TO" heading skips carrier IDs and stops at the ZIP code', async () => {
  const f = (await parse('prairie-line-transport_charge-column.pdf')).fields;
  assert.equal(f.remitTo.value, '4820 W 47th Street, Chicago, IL 60632');
  assert.equal(f.remitTo.extra.remitName, 'Prairie Line Transport LLC');
  assert.equal(f.vendorName.confidence, 0.95); // the letterhead name is confirmed by the remit-to block
});
