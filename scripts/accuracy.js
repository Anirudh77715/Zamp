// Extraction accuracy on invoice layouts the parser was not written for (test/fixtures/layouts, with the correct
// values in expected.json). For each invoice it counts:
//   - fields with the right value (a field the invoice does not print must be left empty, never filled in);
//   - right values that are also marked ok (not left for review as uncertain);
//   - whether the line-item amounts are exactly right.
// Usage: npm run accuracy            (table)
//        npm run accuracy -- --json  (machine-readable)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPdfText } from '../src/pipeline/extract.js';
import { parseInvoice } from '../src/pipeline/parse.js';
import { DEFAULT_RULES } from '../src/config/defaults.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'layouts');
const expected = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));

const matches = (want, got) => (want && typeof want === 'object' && Array.isArray(want.anyOf) ? want.anyOf.includes(got) : want === got);
const show = (v) => (v == null ? '—' : typeof v === 'object' && v.anyOf ? v.anyOf.join(' or ') : String(v));

export async function measure() {
  const results = [];
  for (const inv of expected.invoices) {
    const extraction = await extractPdfText(fs.readFileSync(path.join(DIR, inv.file)));
    const parsed = parseInvoice(extraction, DEFAULT_RULES);
    const fields = Object.entries(inv.fields).map(([key, want]) => {
      const f = parsed.fields[key];
      const got = f ? f.value : null;
      const right = matches(want, got);
      return { key, want, got, status: f ? f.status : 'absent', right, rightAndOk: right && (got == null || f.status === 'ok') };
    });
    const gotAmounts = parsed.lineItems.map((l) => l.amount);
    results.push({
      file: inv.file,
      fields,
      lines: { want: inv.lineAmounts, got: gotAmounts, right: JSON.stringify(gotAmounts) === JSON.stringify(inv.lineAmounts) },
    });
  }
  const all = results.flatMap((r) => r.fields);
  return {
    results,
    totals: {
      fields: all.length,
      right: all.filter((f) => f.right).length,
      rightAndOk: all.filter((f) => f.rightAndOk).length,
      invented: all.filter((f) => f.want === null && f.got != null).length,
      lineTables: results.length,
      lineTablesRight: results.filter((r) => r.lines.right).length,
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { results, totals } = await measure();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ results, totals }, null, 2));
  } else {
    const pct = (n, d) => `${((100 * n) / d).toFixed(1)}%`;
    for (const r of results) {
      console.log(`\n${r.file}`);
      for (const f of r.fields) {
        const mark = f.right ? (f.rightAndOk ? 'ok   ' : 'ok*  ') : 'WRONG';
        console.log(`  ${mark} ${f.key.padEnd(17)} ${f.right ? show(f.got) : `got ${show(f.got)} (${f.status}), want ${show(f.want)}`}`);
      }
      console.log(`  ${r.lines.right ? 'ok   ' : 'WRONG'} line amounts      ${r.lines.right ? r.lines.got.length + ' lines' : `got [${r.lines.got.join(', ')}], want [${r.lines.want.join(', ')}]`}`);
    }
    console.log(`\nFields right: ${totals.right}/${totals.fields} (${pct(totals.right, totals.fields)}) · right and marked ok: ${totals.rightAndOk}/${totals.fields} (${pct(totals.rightAndOk, totals.fields)}) · values invented for fields not printed: ${totals.invented} · line-item tables exactly right: ${totals.lineTablesRight}/${totals.lineTables}`);
    console.log('ok* = right value, but marked for review (uncertain).');
  }
}
