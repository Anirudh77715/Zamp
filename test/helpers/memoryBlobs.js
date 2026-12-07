// In-memory stand-in for a Netlify Blobs store, following the documented @netlify/blobs API: get / getWithMetadata
// (type: text | json | arrayBuffer), set / setJSON with onlyIfNew / onlyIfMatch (returns { modified, etag }),
// list({ prefix }) and delete. Several handlers can share one instance, like function instances share a store.
// An optional random delay per call makes concurrent requests interleave.

import crypto from 'node:crypto';

export class MemoryBlobs {
  constructor({ maxDelayMs = 0 } = {}) {
    this.items = new Map(); // key -> { data: Buffer, etag }
    this.maxDelayMs = maxDelayMs;
    this.calls = 0;
  }

  async _tick() {
    this.calls += 1;
    if (this.maxDelayMs) await new Promise((r) => setTimeout(r, Math.random() * this.maxDelayMs));
  }

  static async _toBuffer(value) {
    if (typeof value === 'string') return Buffer.from(value, 'utf8');
    if (value instanceof ArrayBuffer) return Buffer.from(value);
    if (ArrayBuffer.isView(value)) throw new TypeError('Netlify Blobs takes an ArrayBuffer, Blob or string, not a typed array.');
    if (value && typeof value.arrayBuffer === 'function') return Buffer.from(await value.arrayBuffer());
    throw new TypeError(`Unsupported blob value: ${typeof value}`);
  }

  static _as(item, type) {
    if (!item) return null;
    if (type === 'json') return JSON.parse(item.data.toString('utf8'));
    if (type === 'arrayBuffer') return item.data.buffer.slice(item.data.byteOffset, item.data.byteOffset + item.data.byteLength);
    return item.data.toString('utf8');
  }

  async get(key, { type } = {}) {
    await this._tick();
    return MemoryBlobs._as(this.items.get(key), type);
  }

  async getWithMetadata(key, { type } = {}) {
    await this._tick();
    const item = this.items.get(key);
    return item ? { data: MemoryBlobs._as(item, type), etag: item.etag, metadata: {} } : null;
  }

  async set(key, value, { onlyIfNew, onlyIfMatch } = {}) {
    const data = await MemoryBlobs._toBuffer(value);
    await this._tick();
    const current = this.items.get(key);
    if (onlyIfNew && current) return { modified: false };
    if (onlyIfMatch && (!current || current.etag !== onlyIfMatch)) return { modified: false };
    const etag = `"${crypto.randomUUID()}"`;
    this.items.set(key, { data, etag });
    return { modified: true, etag };
  }

  async setJSON(key, value, options) {
    return this.set(key, JSON.stringify(value), options);
  }

  async list({ prefix = '' } = {}) {
    await this._tick();
    const blobs = [...this.items].filter(([key]) => key.startsWith(prefix)).map(([key, item]) => ({ key, etag: item.etag }));
    return { blobs, directories: [] };
  }

  async delete(key) {
    await this._tick();
    this.items.delete(key);
  }
}
