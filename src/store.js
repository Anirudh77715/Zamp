// Persistence: runs, original uploads, rules (with a version number) and the counters for IDs.
//
// MemoryStore holds the state the pipeline reads synchronously (runs, rules, counters). A backend keeps it:
//   FileStore  (this file)          one JSON file per run under ./data, for `npm start`
//   BlobStore  (src/blobStore.js)   Netlify Blobs, for the hosted demo (state is re-read at the start of each request)
//
// The async methods (sync, flush, reserve, claimSeed, readUpload, resetRuns) are no-ops or plain file reads for the
// file backend, so the API code can call them the same way on both.

import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RULES } from './config/defaults.js';

export const UPLOAD_EXT = { jpeg: '.jpg', png: '.png', edi: '.edi', csv: '.csv', xlsx: '.xlsx' };

/** Highest RUN-#### number among the given run IDs (0 when there are none). */
export const maxRunSeq = (ids) => Math.max(0, ...[...ids].map((id) => Number(String(id).split('-')[1]) || 0));

/** Rules as saved, with the defaults of settings added in later versions of the demo. */
export const withRuleDefaults = (saved) => (saved ? { ...structuredClone(DEFAULT_RULES), ...saved } : structuredClone(DEFAULT_RULES));

export class MemoryStore {
  constructor() {
    this.runs = new Map();
    this.meta = { nextSeq: 1 };
    this.rules = withRuleDefaults(null);
  }

  // --- persistence hooks (the backends override these) ---
  _writeRun() {}
  _writeMeta() {}
  _writeRules() {}
  _writeUpload() {}

  /** Re-reads state written by other instances (hosted only). */
  async sync() {}
  /** Waits until every write made so far is stored (hosted only). */
  async flush() {}
  /** Reserves run IDs, demo session IDs and demo invoice numbers for this request (hosted only; locally the counters are used directly). */
  async reserve() {}
  /** True when this caller should create the seeded "earlier submission" run. */
  async claimSeed() {
    return this.runs.size === 0;
  }

  nextRunId() {
    const id = `RUN-${String(this.meta.nextSeq).padStart(4, '0')}`;
    this.meta.nextSeq += 1;
    this._writeMeta();
    return id;
  }

  /** Next isolated demo session id (DS-0001, ...). Never reused, even after a demo reset. */
  nextDemoSessionId() {
    this.meta.demoSessionSeq = (this.meta.demoSessionSeq || 0) + 1;
    this._writeMeta();
    return `DS-${String(this.meta.demoSessionSeq).padStart(4, '0')}`;
  }

  /** Next sequence number for generated demo invoice numbers. Never reused. */
  nextDemoInvoiceSeq() {
    this.meta.demoInvoiceSeq = (this.meta.demoInvoiceSeq || 0) + 1;
    this._writeMeta();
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
    this._writeRun(run);
  }

  /** Stores the original upload as uploads/<run id><ext> (.pdf, .jpg, .png, .edi, .csv, .xlsx). */
  saveUpload(id, buffer, ext) {
    if (!/^\.[a-z0-9]{2,5}$/.test(ext)) throw new Error(`Unsupported upload extension ${ext}`);
    this._writeUpload(id, buffer, ext);
  }

  /** Name of the stored original for a run. Parts of one statement or EDI file share the file of the first part. Runs
   *  from before other formats were supported have no format and are PDFs. Null for an id that is not a run id. */
  uploadName(run) {
    const id = (run.source && run.source.fileRunId) || run.id;
    if (!/^RUN-\d+$/.test(id)) return null;
    return `${id}${UPLOAD_EXT[run.source && run.source.subtype] || '.pdf'}`;
  }

  getRules() {
    return structuredClone(this.rules);
  }

  saveRules(next) {
    this.rules = { ...next, version: (this.rules.version || 1) + 1, updatedAt: new Date().toISOString() };
    this._writeRules();
    return this.getRules();
  }

  resetRules() {
    return this.saveRules({ ...structuredClone(DEFAULT_RULES) });
  }
}

export class FileStore extends MemoryStore {
  constructor(dataDir) {
    super();
    this.dir = dataDir;
    this.runsDir = path.join(dataDir, 'runs');
    this.uploadsDir = path.join(dataDir, 'uploads');
    this.rulesFile = path.join(dataDir, 'rules.json');
    this.metaFile = path.join(dataDir, 'meta.json');
  }

  load() {
    fs.mkdirSync(this.runsDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    this.meta = readJson(this.metaFile, { nextSeq: 1 });
    this.rules = withRuleDefaults(readJson(this.rulesFile, null));
    this.runs.clear();
    for (const name of fs.readdirSync(this.runsDir)) {
      if (!name.endsWith('.json')) continue;
      const run = readJson(path.join(this.runsDir, name), null);
      if (run && run.id) this.runs.set(run.id, run);
    }
    const maxSeq = maxRunSeq(this.runs.keys());
    if (this.meta.nextSeq <= maxSeq) this.meta.nextSeq = maxSeq + 1;
    return this;
  }

  _writeRun(run) {
    writeJson(path.join(this.runsDir, `${run.id}.json`), run);
  }

  _writeMeta() {
    writeJson(this.metaFile, this.meta);
  }

  _writeRules() {
    writeJson(this.rulesFile, this.rules);
  }

  _writeUpload(id, buffer, ext) {
    fs.writeFileSync(path.join(this.uploadsDir, `${id}${ext}`), buffer);
  }

  async readUpload(run) {
    const name = this.uploadName(run);
    const p = name && path.join(this.uploadsDir, name);
    return p && fs.existsSync(p) ? fs.readFileSync(p) : null;
  }

  /** Clears demo history (runs + stored uploads). Rules are kept. */
  async resetRuns() {
    for (const dir of [this.runsDir, this.uploadsDir]) {
      for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true });
    }
    this.runs.clear();
    this.meta.nextSeq = 1;
    this._writeMeta();
  }
}

/** Kept for code that still says `new Store(dir)`: the file backend. */
export { FileStore as Store };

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
