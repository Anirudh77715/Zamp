// Static checks that need no server: every JavaScript file parses, every data file is valid JSON, every demo
// scenario's sample file is present, and the demo data stays internally consistent (vendors, POs and loads that the
// scenarios refer to exist). Run: npm run check
//
// Nothing is written; the exit code is 1 if any check fails.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
let checked = 0;

const walk = (dir, keep) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p, keep);
    return keep(e.name) ? [p] : [];
  });
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

// 1. JavaScript syntax (node --check), server and browser code alike.
const jsFiles = [path.join(ROOT, 'server.js'), ...['src', 'public/js', 'scripts', 'test', 'netlify/functions'].flatMap((d) => walk(path.join(ROOT, d), (n) => /\.m?js$/.test(n)))];
for (const file of jsFiles) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  checked++;
  if (r.status !== 0) problems.push(`${rel(file)}: ${(r.stderr || '').trim().split('\n').slice(0, 4).join(' | ')}`);
}

// 2. Data files are valid JSON.
const data = {};
for (const file of walk(path.join(ROOT, 'src', 'data'), (n) => n.endsWith('.json'))) {
  checked++;
  try {
    data[path.basename(file, '.json')] = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    problems.push(`${rel(file)}: not valid JSON (${err.message})`);
  }
}

// 3. Demo scenarios point at files that exist and at records that exist.
const scenarios = data.demo_scenarios;
if (scenarios) {
  const demoDir = path.join(ROOT, 'demo-invoices');
  const groups = new Set((scenarios.groups || []).map((g) => g.id));
  const ids = new Set();
  for (const s of scenarios.scenarios) {
    checked++;
    if (ids.has(s.id)) problems.push(`demo_scenarios.json: scenario id "${s.id}" is used twice`);
    ids.add(s.id);
    if (s.group && !groups.has(s.group)) problems.push(`demo_scenarios.json: scenario "${s.id}" is in unknown group "${s.group}"`);
    if (!['approved', 'review', 'blocked'].includes(s.expected)) problems.push(`demo_scenarios.json: scenario "${s.id}" has expected outcome "${s.expected}"`);
    for (const f of s.files && s.files.length ? s.files : [s.file]) {
      if (!f || !fs.existsSync(path.join(demoDir, f))) problems.push(`demo-invoices/${f}: sample file for scenario "${s.id}" is missing (run ${s.makeScript || 'npm run make-invoices'})`);
    }
  }
  for (const e of [scenarios.seed, ...(scenarios.edgeCases || [])]) {
    checked++;
    if (e && !fs.existsSync(path.join(demoDir, e.file))) problems.push(`demo-invoices/${e.file}: sample file is missing`);
  }
}

// 4. Reference data is consistent: every PO names a known vendor, every load a known carrier, IDs are unique.
if (data.vendors && data.purchase_orders) {
  const vendorIds = new Set(data.vendors.vendors.map((v) => v.vendorId));
  checked++;
  if (vendorIds.size !== data.vendors.vendors.length) problems.push('vendors.json: a vendor ID is used twice');
  const poNumbers = new Set();
  for (const po of data.purchase_orders.purchaseOrders) {
    checked++;
    if (poNumbers.has(po.poNumber)) problems.push(`purchase_orders.json: ${po.poNumber} is listed twice`);
    poNumbers.add(po.poNumber);
    if (!vendorIds.has(po.vendorId)) problems.push(`purchase_orders.json: ${po.poNumber} refers to unknown vendor ${po.vendorId}`);
  }
  const loadRefs = new Set();
  for (const load of (data.loads && data.loads.loads) || []) {
    checked++;
    if (loadRefs.has(load.loadRef)) problems.push(`loads.json: ${load.loadRef} is listed twice`);
    loadRefs.add(load.loadRef);
    if (!vendorIds.has(load.vendorId)) problems.push(`loads.json: ${load.loadRef} refers to unknown carrier ${load.vendorId}`);
    if (load.poNumber && !poNumbers.has(load.poNumber)) problems.push(`loads.json: ${load.loadRef} refers to unknown PO ${load.poNumber}`);
  }
}

if (problems.length) {
  console.log(`${problems.length} problem(s) in ${checked} checks:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`OK: ${checked} checks (${jsFiles.length} JavaScript files parse, data files are valid JSON, every demo sample file exists, reference data is consistent).`);
