// The Netlify function path: the real handler (src/netlifyHandler.js) over an in-memory stand-in for Netlify Blobs.
// Two handlers share one store, like two function instances, and requests are interleaved with random delays.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, HOSTED_MAX_UPLOAD } from '../src/netlifyHandler.js';
import { MemoryBlobs } from './helpers/memoryBlobs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scenarios = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/demo_scenarios.json'), 'utf8'));
const seedFile = path.join(ROOT, 'demo-invoices', scenarios.seed.file);

/** One function instance: a handler of its own over the shared store, collecting the waitUntil() promises. */
function instance(blobs) {
  const handler = createHandler({ getBlobs: () => blobs, stageDelayMs: 0 });
  const background = [];
  async function call(method, urlPath, { json, body, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (json !== undefined) {
      init.body = JSON.stringify(json);
      init.headers['content-type'] = 'application/json';
    } else if (body !== undefined) init.body = body;
    const res = await handler(new Request(`http://localhost${urlPath}`, init), { waitUntil: (p) => background.push(p) });
    const bytes = Buffer.from(await res.arrayBuffer());
    const isJson = (res.headers.get('content-type') || '').startsWith('application/json') && !res.headers.get('content-disposition');
    return { status: res.status, headers: res.headers, data: isJson ? JSON.parse(bytes.toString('utf8')) : bytes };
  }
  async function settle() {
    while (background.length) await background.shift();
  }
  return { call, settle };
}

const getRun = async (inst, id) => (await inst.call('GET', `/api/runs/${id}`)).data.run;

test('Netlify handler over Blobs: two instances share one history', async (t) => {
  const blobs = new MemoryBlobs({ maxDelayMs: 4 });
  const a = instance(blobs);
  const b = instance(blobs);

  await t.test('the first requests seed the history exactly once, even when they arrive together', async () => {
    await Promise.all([a.call('GET', '/api/runs'), b.call('GET', '/api/runs')]);
    const { data } = await b.call('GET', '/api/runs');
    assert.equal(data.runs.length, 1);
    assert.equal(data.runs[0].id, 'RUN-0001');
    const meta = (await a.call('GET', '/api/meta')).data;
    assert.equal(meta.hosted, true);
    assert.equal(meta.maxUploadBytes, HOSTED_MAX_UPLOAD);
  });

  let happyA;
  let happyB;
  await t.test('demo clicks on two instances at once get different run and session numbers', async () => {
    const [ra, rb] = await Promise.all([a.call('POST', '/api/runs', { json: { demoId: 'happy-path' } }), b.call('POST', '/api/runs', { json: { demoId: 'happy-path' } })]);
    assert.equal(ra.status, 202);
    assert.equal(rb.status, 202);
    happyA = ra.data.id;
    happyB = rb.data.id;
    assert.notEqual(happyA, happyB);
    assert.notEqual(ra.data.sessionId, rb.data.sessionId);
    // The other instance can already see the new run while it is processed.
    const early = await b.call('GET', `/api/runs/${happyA}`);
    assert.equal(early.status, 200);
    await Promise.all([a.settle(), b.settle()]);
    const [runA, runB] = [await getRun(b, happyA), await getRun(a, happyB)];
    assert.equal(runA.decision.outcome, 'approved');
    assert.equal(runB.decision.outcome, 'approved');
    assert.notEqual(runA.summary.invoiceNumber, runB.summary.invoiceNumber);
    assert.ok(runA.stages.every((s) => s.status !== 'pending' && s.status !== 'running'));
  });

  let uploadId;
  await t.test('an upload is stored in Blobs, served back, and caught as a duplicate of the seed', async () => {
    const bytes = fs.readFileSync(seedFile);
    const res = await b.call('POST', '/api/runs', { body: bytes, headers: { 'content-type': 'application/pdf', 'x-file-name': encodeURIComponent(scenarios.seed.file) } });
    assert.equal(res.status, 202);
    uploadId = res.data.id;
    await b.settle();
    const run = await getRun(a, uploadId);
    assert.equal(run.decision.outcome, 'blocked');
    assert.ok(run.decision.reasons.includes('DUP-02'));
    const file = await a.call('GET', `/api/runs/${uploadId}/file`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'application/pdf');
    assert.ok(Buffer.compare(file.data, bytes) === 0, 'the stored file has the uploaded bytes');
  });

  await t.test('an EDI 210 demo becomes one run per invoice, linked as siblings', async () => {
    const res = await a.call('POST', '/api/runs', { json: { demoId: 'edi-210-batch' } });
    assert.equal(res.status, 202);
    assert.equal(res.data.ids.length, 2);
    await a.settle();
    const second = await getRun(b, res.data.ids[1]);
    assert.ok(second.decision);
    assert.deepEqual(second.siblings.map((s) => s.id), [res.data.ids[0]]);
    const file = await b.call('GET', `/api/runs/${res.data.ids[1]}/file`);
    assert.equal(file.status, 200);
    assert.match(file.data.toString('utf8'), /^ISA\*/);
  });

  await t.test('uploads over the hosted limit are refused with 413', async () => {
    const res = await a.call('POST', '/api/runs', { body: Buffer.alloc(HOSTED_MAX_UPLOAD + 1), headers: { 'content-type': 'application/pdf' } });
    assert.equal(res.status, 413);
    assert.match(res.data.error.message, /larger than 4 MB/);
  });

  await t.test('rules saved on one instance are used by the other', async () => {
    const put = await a.call('PUT', '/api/rules', { json: { tolerancePct: 3 } });
    assert.equal(put.status, 200);
    const { data } = await b.call('GET', '/api/rules');
    assert.equal(data.rules.tolerancePct, 3);
    assert.equal(data.rules.version, 2);
  });

  await t.test('a reviewer action on one instance is seen by the other', async () => {
    const res = await b.call('POST', `/api/runs/${uploadId}/actions`, { json: { action: 'reject', reason: 'Duplicate of the earlier submission.', reviewer: 'Test Reviewer' } });
    assert.equal(res.status, 200);
    const run = await getRun(a, uploadId);
    assert.equal(run.reviewerActions.length, 1);
    assert.equal(run.reviewerActions[0].action, 'reject');
  });

  await t.test('a run cut off by the time limit is routed to review, not left processing', async () => {
    const stuck = JSON.parse(await blobs.get(`runs/${happyA}`));
    Object.assign(stuck, { id: 'RUN-0900', status: 'processing', decision: null, explanation: null, createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() });
    for (const s of stuck.stages) s.status = 'pending';
    await blobs.set('runs/RUN-0900', JSON.stringify(stuck));
    const run = await getRun(b, 'RUN-0900');
    assert.equal(run.status, 'failed');
    assert.equal(run.decision.outcome, 'review');
    assert.match(run.error, /time limit/);
  });

  await t.test('a demo reset clears runs and files, re-seeds once, and never reuses a run number', async () => {
    const res = await b.call('POST', '/api/demo/reset');
    assert.equal(res.status, 200);
    assert.equal(res.data.runs.length, 1);
    assert.ok(Number(res.data.runs[0].id.split('-')[1]) > 900, `new seed ${res.data.runs[0].id} comes after every earlier run`);
    const { data } = await a.call('GET', '/api/runs');
    assert.deepEqual(data.runs.map((r) => r.id), [res.data.runs[0].id]);
    assert.equal((await blobs.list({ prefix: 'uploads/' })).blobs.length, 1, 'only the new seed file is left');
  });
});
