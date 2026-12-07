// Local persistence: one JSON file per run, original PDFs kept next to them, rules with a version number.
// Everything lives under ./data so the dashboard history survives refreshes and server restarts.

import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RULES } from './config/defaults.js';

export class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    this.runsDir = path.join(dataDir, 'runs');
    this.uploadsDir = path.join(dataDir, 'uploads');
    this.rulesFile = path.join(dataDir, 'rules.json');
    this.metaFile = path.join(dataDir, 'meta.json');
    this.runs = new Map();
    this.meta = { nextSeq: 1 };
    this.rules = null;
  }

  load() {
    fs.mkdirSync(this.runsDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    this.meta = readJson(this.metaFile, { nextSeq: 1 });
    // Saved rules keep their values; settings added in later versions of the demo get their defaults.
    const saved = readJson(this.rulesFile, null);
    this.rules = saved ? { ...structuredClone(DEFAULT_RULES), ...saved } : structuredClone(DEFAULT_RULES);
    this.runs.clear();
    for (const name of fs.readdirSync(this.runsDir)) {
      if (!name.endsWith('.json')) continue;
      const run = readJson(path.join(this.runsDir, name), null);
      if (run && run.id) this.runs.set(run.id, run);
    }
    const maxSeq = Math.max(0, ...[...this.runs.keys()].map((id) => Number(id.split('-')[1]) || 0));
    if (this.meta.nextSeq <= maxSeq) this.meta.nextSeq = maxSeq + 1;
    return this;
  }

  nextRunId() {
    const id = `RUN-${String(this.meta.nextSeq).padStart(4, '0')}`;
    this.meta.nextSeq += 1;
    writeJson(this.metaFile, this.meta);
    return id;
  }

  /** Next isolated demo session id (DS-0001, ...). Never reused, even after a demo reset. */
  nextDemoSessionId() {
    this.meta.demoSessionSeq = (this.meta.demoSessionSeq || 0) + 1;
    writeJson(this.metaFile, this.meta);
    return `DS-${String(this.meta.demoSessionSeq).padStart(4, '0')}`;
  }

  /** Next sequence number for generated demo invoice numbers. Never reused. */
  nextDemoInvoiceSeq() {
    this.meta.demoInvoiceSeq = (this.meta.demoInvoiceSeq || 0) + 1;
    writeJson(this.metaFile, this.meta);
    return this.meta.demoInvoiceSeq;
  }

  listRuns() {
    return [...this.runs.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
  }

  getRun(id) {
    return this.runs.get(id) || null;
  }

  saveRun(run) {
    this.runs.set(run.id, run);
    writeJson(path.join(this.runsDir, `${run.id}.json`), run);
  }

  savePdf(id, buffer) {
    this.saveUpload(id, buffer, '.pdf');
  }

  /** Stores the original upload as uploads/<run id><ext> (.pdf, .jpg, .png, .edi, .csv, .xlsx). */
  saveUpload(id, buffer, ext) {
    if (!/^\.[a-z0-9]{2,5}$/.test(ext)) throw new Error(`Unsupported upload extension ${ext}`);
    fs.writeFileSync(path.join(this.uploadsDir, `${id}${ext}`), buffer);
  }

  pdfPath(id) {
    const p = path.join(this.uploadsDir, `${id}.pdf`);
    return fs.existsSync(p) ? p : null;
  }

  /** The stored original for a run. Parts of one statement or EDI file share the file of the first part. Runs from before
   *  other formats were supported have no format and are PDFs. */
  uploadFile(run) {
    const id = (run.source && run.source.fileRunId) || run.id;
    const ext = { jpeg: '.jpg', png: '.png', edi: '.edi', csv: '.csv', xlsx: '.xlsx' }[run.source && run.source.subtype] || '.pdf';
    if (!/^RUN-\d+$/.test(id)) return null;
    const p = path.join(this.uploadsDir, `${id}${ext}`);
    return fs.existsSync(p) ? p : null;
  }

  getRules() {
    return structuredClone(this.rules);
  }

  saveRules(next) {
    this.rules = { ...next, version: (this.rules.version || 1) + 1, updatedAt: new Date().toISOString() };
    writeJson(this.rulesFile, this.rules);
    return this.getRules();
  }

  resetRules() {
    return this.saveRules({ ...structuredClone(DEFAULT_RULES) });
  }

  /** Clears demo history (runs + stored PDFs). Rules are kept. */
  resetRuns() {
    for (const dir of [this.runsDir, this.uploadsDir]) {
      for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true });
    }
    this.runs.clear();
    this.meta.nextSeq = 1;
    writeJson(this.metaFile, this.meta);
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  const text = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch {
    // Windows can refuse a rename while another process (e.g. antivirus) holds the file; write directly instead.
    fs.writeFileSync(file, text);
    fs.rmSync(tmp, { force: true });
  }
}
