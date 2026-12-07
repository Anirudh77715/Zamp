// Writes the fictional sample invoice PDFs in demo-invoices/ (used by the Sample data page, the seeded
// history and the Duplicate scenario). One-click demo runs generate their own fresh invoices instead.
//
//   npm run make-invoices            writes only the files that are missing (existing files keep their bytes)
//   npm run make-invoices -- --force rewrites every file
//
// Every company, address and number is invented for the PS-4 case study.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATIC_INVOICES } from '../src/demo/catalog.js';
import { renderInvoicePdf, renderScannedPdf } from '../src/demo/invoicePdf.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, '..', 'demo-invoices');
const force = process.argv.includes('--force');
fs.mkdirSync(OUT_DIR, { recursive: true });

const jobs = [...STATIC_INVOICES.map((x) => ({ file: x.file, render: () => renderInvoicePdf(x.spec) })), { file: 'edge_scanned-no-text-layer.pdf', render: renderScannedPdf }];

let written = 0;
let kept = 0;
for (const job of jobs) {
  const target = path.join(OUT_DIR, job.file);
  if (!force && fs.existsSync(target)) {
    kept += 1;
    continue;
  }
  fs.writeFileSync(target, await job.render());
  written += 1;
  console.log(`  wrote ${job.file}`);
}
console.log(`Wrote ${written} fictional PDF(s), kept ${kept} existing file(s) in ${OUT_DIR}${force ? '' : ' (use --force to rewrite all)'}`);
