// Netlify Blobs backend for the hosted demo.
//
// A Netlify function instance can be new for every request and several can run at once, so:
// - sync() re-reads the counters, the rules and every run that changed since this instance last saw it (by etag);
// - writes go out in order per key, and repeated saves of the same run while a write is waiting are merged;
// - run IDs, demo session IDs and demo invoice numbers are reserved up front with a conditional write on the
//   counters (compare-and-swap on the etag), so two instances never hand out the same number;
// - the seeded "earlier submission" run is claimed once with the same mechanism.
//
// Keys: "meta" (counters), "rules", "runs/<RUN-id>" (JSON), "uploads/<RUN-id><ext>" (the file as received).

import { MemoryStore, maxRunSeq, withRuleDefaults } from './store.js';

const META = 'meta';
const RULES = 'rules';
const RUN_PREFIX = 'runs/';
const UPLOAD_PREFIX = 'uploads/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = () => Object.assign(new Error('The demo is busy right now. Please try again in a moment.'), { status: 503, code: 'busy' });

/** Runs `fn` over `items` with at most `limit` calls in flight. */
async function mapLimit(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export class BlobStore extends MemoryStore {
  /** @param blobs a Netlify Blobs store, from getStore({ name, consistency: 'strong' }), or an object with the same methods */
  constructor(blobs, { concurrency = 12 } = {}) {
    super();
    this.blobs = blobs;
    this.concurrency = concurrency;
    this.etags = new Map(); // run id -> etag of the copy held in memory
    this.chains = new Map(); // key -> last queued write for that key
    this.waiting = new Map(); // key -> newest run JSON whose write has not started yet
    this.pending = new Set();
    this.errors = [];
    this.pool = { runIds: [], sessions: [], invoiceSeqs: [] };
  }

  /** A fresh client for this request (the Blobs credentials come with each invocation). */
  use(blobs) {
    if (blobs) this.blobs = blobs;
    return this;
  }

  async sync() {
    await this.flush();
    const [meta, rules, listing] = await Promise.all([this.blobs.get(META, { type: 'json' }), this.blobs.get(RULES, { type: 'json' }), this.blobs.list({ prefix: RUN_PREFIX })]);
    this.meta = { nextSeq: 1, ...(meta || {}) };
    this.rules = withRuleDefaults(rules);
    const listed = new Map(listing.blobs.map((b) => [b.key.slice(RUN_PREFIX.length), b.etag]));
    for (const id of [...this.runs.keys()]) {
      if (!listed.has(id)) {
        this.runs.delete(id);
        this.etags.delete(id);
      }
    }
    const changed = [...listed].filter(([id, etag]) => !this.runs.has(id) || !etag || this.etags.get(id) !== etag);
    await mapLimit(changed, this.concurrency, async ([id, etag]) => {
      const run = await this.blobs.get(RUN_PREFIX + id, { type: 'json' });
      if (!run || !run.id) return; // deleted since the listing
      this.runs.set(id, run);
      this.etags.set(id, etag);
    });
    this.pool = { runIds: [], sessions: [], invoiceSeqs: [] };
  }

  /** Waits for every write queued so far. Throws (503) if one of them failed. */
  async flush() {
    await Promise.all([...this.pending]);
    if (this.errors.length) {
      const err = this.errors[0];
      this.errors = [];
      throw Object.assign(new Error(`The demo could not save to its storage (${err.message}). Please try again.`), { status: 503, code: 'storage' });
    }
  }

  async reserve({ runIds = 0, sessions = 0, invoiceSeqs = 0 } = {}) {
    if (!runIds && !sessions && !invoiceSeqs) return;
    const { result: first } = await this._updateMeta((m) => {
      const start = { run: m.nextSeq, session: m.demoSessionSeq + 1, invoice: m.demoInvoiceSeq + 1 };
      m.nextSeq += runIds;
      m.demoSessionSeq += sessions;
      m.demoInvoiceSeq += invoiceSeqs;
      return start;
    });
    for (let i = 0; i < runIds; i++) this.pool.runIds.push(first.run + i);
    for (let i = 0; i < sessions; i++) this.pool.sessions.push(first.session + i);
    for (let i = 0; i < invoiceSeqs; i++) this.pool.invoiceSeqs.push(first.invoice + i);
  }

  async claimSeed() {
    if (this.runs.size) return false;
    const { result } = await this._updateMeta((m) => {
      if (m.seeded) return false;
      m.seeded = true;
      return true;
    });
    return result === true;
  }

  nextRunId() {
    return `RUN-${String(this._take('runIds')).padStart(4, '0')}`;
  }

  nextDemoSessionId() {
    return `DS-${String(this._take('sessions')).padStart(4, '0')}`;
  }

  nextDemoInvoiceSeq() {
    return this._take('invoiceSeqs');
  }

  _take(pool) {
    if (!this.pool[pool].length) throw new Error(`No ${pool} were reserved for this request.`);
    return this.pool[pool].shift();
  }

  /**
   * Read-modify-write of the counters with a conditional write; retried when another instance got there first.
   * `update` mutates its argument and returns a result; returning false means "no change needed".
   */
  async _updateMeta(update) {
    for (let attempt = 0; attempt < 25; attempt++) {
      const current = await this.blobs.getWithMetadata(META, { type: 'json' });
      const exists = !!(current && current.data);
      const meta = { nextSeq: 1, demoSessionSeq: 0, demoInvoiceSeq: 0, seeded: false, ...(exists ? current.data : {}) };
      // Never hand out a run number at or below one already stored (for example if the counters were lost).
      meta.nextSeq = Math.max(meta.nextSeq, maxRunSeq(this.runs.keys()) + 1);
      const result = update(meta);
      if (result === false) return { meta, result };
      const { modified } = await this.blobs.setJSON(META, meta, exists ? { onlyIfMatch: current.etag } : { onlyIfNew: true });
      if (modified) {
        this.meta = meta;
        return { meta, result };
      }
      await sleep(15 + Math.random() * 40 * (attempt + 1));
    }
    throw busy();
  }

  // --- writes ---

  _enqueue(key, task) {
    const previous = this.chains.get(key) || Promise.resolve();
    const p = previous.then(task).catch((err) => {
      this.errors.push(err);
      console.error(`Blob write failed for ${key}:`, err);
    });
    this.chains.set(key, p);
    this.pending.add(p);
    p.finally(() => {
      this.pending.delete(p);
      if (this.chains.get(key) === p) this.chains.delete(key);
    });
  }

  _writeRun(run) {
    const key = RUN_PREFIX + run.id;
    const alreadyWaiting = this.waiting.has(key);
    this.waiting.set(key, JSON.stringify(run)); // a snapshot: the run object keeps changing while it is processed
    if (alreadyWaiting) return; // the queued write will send this newer snapshot
    this._enqueue(key, async () => {
      const body = this.waiting.get(key);
      this.waiting.delete(key);
      const res = await this.blobs.set(key, body);
      if (res && res.etag) this.etags.set(run.id, res.etag);
      else this.etags.delete(run.id);
    });
  }

  _writeRules() {
    const body = JSON.stringify(this.rules);
    this._enqueue(RULES, () => this.blobs.set(RULES, body));
  }

  _writeMeta() {
    // Counters change only through reserve() and claimSeed().
  }

  _writeUpload(id, buffer, ext) {
    const key = `${UPLOAD_PREFIX}${id}${ext}`;
    const data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    this._enqueue(key, () => this.blobs.set(key, data));
  }

  async readUpload(run) {
    const name = this.uploadName(run);
    if (!name) return null;
    const data = await this.blobs.get(UPLOAD_PREFIX + name, { type: 'arrayBuffer' });
    return data ? Buffer.from(data) : null;
  }

  /** Clears the history (runs + uploads). Rules are kept, and run numbers keep counting so none is reused. */
  async resetRuns() {
    await this.flush();
    const [runs, uploads] = await Promise.all([this.blobs.list({ prefix: RUN_PREFIX }), this.blobs.list({ prefix: UPLOAD_PREFIX })]);
    // Remember the highest run number before the runs go, so the counter never falls back below it.
    const highest = maxRunSeq([...runs.blobs.map((b) => b.key.slice(RUN_PREFIX.length)), ...this.runs.keys()]);
    await mapLimit([...runs.blobs, ...uploads.blobs], this.concurrency, (b) => this.blobs.delete(b.key));
    this.runs.clear();
    this.etags.clear();
    await this._updateMeta((m) => {
      m.seeded = false;
      m.nextSeq = Math.max(m.nextSeq, highest + 1);
      return true;
    });
  }
}
