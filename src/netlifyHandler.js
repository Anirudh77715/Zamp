// Netlify Functions (v2) adapter: turns a web Request into the shared API's request object, and its result into a
// Response. Kept apart from netlify/functions/api.mjs so tests can pass a stand-in for Netlify Blobs.

import { BlobStore } from './blobStore.js';
import { createApi, MB } from './api.js';
import { tooLarge } from './http.js';

/** Netlify buffers function requests up to 6 MB, and a binary body is base64-encoded on the way (about 4.5 MB of file). */
export const HOSTED_MAX_UPLOAD = 4 * MB;

async function readBody(request, limit) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit);
  const buffer = Buffer.from(await request.arrayBuffer());
  if (buffer.length > limit) throw tooLarge(limit);
  return buffer;
}

/**
 * @param getBlobs  () => a Netlify Blobs store; called on every request, because the credentials come with each invocation
 * @param options   passed to createApi (stageDelayMs, maxUploadBytes, staleAfterMs)
 */
export function createHandler({ getBlobs, ...options }) {
  let api = null; // kept while the instance is warm, with the runs it has already read
  return async function handler(request, context) {
    const blobs = getBlobs();
    if (!api) api = createApi({ store: new BlobStore(blobs), hosted: true, maxUploadBytes: HOSTED_MAX_UPLOAD, ...options });
    else api.store.use(blobs);
    const url = new URL(request.url);
    const out = await api.handle({
      method: request.method,
      pathname: url.pathname,
      searchParams: url.searchParams,
      header: (name) => request.headers.get(name),
      readBody: (limit) => readBody(request, limit),
    });
    // The pipeline keeps running after the response (stage by stage, saved to Blobs) until the function's time limit.
    if (out.background && context && typeof context.waitUntil === 'function') context.waitUntil(out.background);
    return new Response(request.method === 'HEAD' ? null : out.body, { status: out.status, headers: out.headers });
  };
}
