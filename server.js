// Freight Invoice Review Desk — PS-4 case study demo server (local).
// Plain Node.js (no framework). Serves the UI and the stored files, and passes /api/* to the shared API handler
// (src/api.js), which the Netlify function (netlify/functions/api.mjs) also uses.
// Fictional data only. Not connected to any accounting system; never sends payments.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore } from './src/store.js';
import { createApi, DEMO_DIR, MB } from './src/api.js';
import { interruptRun } from './src/pipeline/run.js';
import { BASE_HEADERS, buildCsp, tooLarge } from './src/http.js';
import { terminateOcr } from './src/pipeline/ocr.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5180);
const HOST = process.env.HOST || '127.0.0.1';
const STAGE_DELAY_MS = process.env.STAGE_DELAY_MS != null ? Number(process.env.STAGE_DELAY_MS) : 550;
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error(`PORT must be a whole number from 1 to 65535 (got "${process.env.PORT}").`);
if (!Number.isFinite(STAGE_DELAY_MS) || STAGE_DELAY_MS < 0) throw new Error(`STAGE_DELAY_MS must be 0 or more milliseconds (got "${process.env.STAGE_DELAY_MS}").`);
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');

const store = new FileStore(DATA_DIR).load();
const api = createApi({ store, stageDelayMs: STAGE_DELAY_MS, maxUploadBytes: 15 * MB });

// Runs left half-finished by a server stop are marked as failed so nothing looks approved by accident.
for (const run of store.listRuns()) {
  if (run.status === 'processing') store.saveRun(interruptRun(run, 'Processing was interrupted because the server stopped.'));
}

// --- static files ------------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.edi': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
};

const STATIC_ROOTS = [
  ['/vendor/three/', path.join(__dirname, 'node_modules', 'three', 'build')],
  ['/vendor/pdfjs/', path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build')],
  ['/demo-invoices/', DEMO_DIR],
  ['/', path.join(__dirname, 'public')],
];

const INDEX_HTML = path.join(__dirname, 'public', 'index.html');
const CSP = buildCsp(fs.readFileSync(INDEX_HTML, 'utf8'));

function sendError(res, status, message, code) {
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: { message, code } }));
}

/** True when `file` is `root` or inside it (a plain prefix test would also accept a sibling such as public-old/). */
function isInside(root, file) {
  const rel = path.relative(root, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function serveStatic(req, res, urlPath) {
  for (const [prefix, root] of STATIC_ROOTS) {
    if (!urlPath.startsWith(prefix)) continue;
    let rel;
    try {
      rel = decodeURIComponent(urlPath.slice(prefix.length));
    } catch {
      return sendError(res, 400, 'Malformed address.', 'bad_path');
    }
    if (rel.includes('\0')) return sendError(res, 400, 'Malformed address.', 'bad_path');
    if (prefix === '/' && (rel === '' || !path.extname(rel))) rel = 'index.html';
    const file = path.resolve(root, rel);
    if (!isInside(root, file)) return sendError(res, 403, 'Forbidden', 'forbidden');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (prefix === '/') continue;
      return sendError(res, 404, 'Not found', 'not_found');
    }
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': prefix.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-store',
      ...(file === INDEX_HTML ? { 'Content-Security-Policy': CSP } : {}),
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
    return;
  }
  sendError(res, 404, 'Not found', 'not_found');
}

// --- API adapter -------------------------------------------------------------------------------

function readBody(req, limit) {
  // Refuse before reading when the client says up front that the body is too large.
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    return Promise.reject(tooLarge(limit));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        reject(tooLarge(limit));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function serveApi(req, res, url) {
  const out = await api.handle({
    method: req.method,
    pathname: url.pathname,
    searchParams: url.searchParams,
    header: (name) => req.headers[name.toLowerCase()] ?? null,
    readBody: (limit) => readBody(req, limit),
  });
  // Processing continues in this process after the response; errors are already logged by the runner.
  if (out.background) out.background.catch(() => {});
  res.writeHead(out.status, out.headers);
  res.end(req.method === 'HEAD' ? undefined : out.body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await serveApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'Method not allowed', 'method_not_allowed');
    return serveStatic(req, res, url.pathname);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendError(res, 500, `Something went wrong on the demo server: ${err.message}`, 'server_error');
    else res.end();
  }
});

await api.seedIfEmpty();
server.listen(PORT, HOST, () => {
  console.log(`\n  Freight Invoice Review Desk (PS-4 demo) running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`  Data folder: ${DATA_DIR}`);
  console.log('  Fictional data only. Not connected to any accounting system; no payments are made.\n');
  if (!['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
    console.warn(`  Warning: listening on ${HOST}, so other machines on the network can reach this demo. It has no sign-in; use it on a trusted network only.\n`);
  }
});
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `  Port ${PORT} is already in use. Stop the other server or choose another port, e.g. $env:PORT=5190; npm start` : err);
  process.exit(1);
});

// Ctrl+C / service stop: close the server, stop the OCR worker, exit. A run cut off mid-way is marked as
// interrupted (Needs human review) on the next start, never left looking approved.
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log('\n  Stopping the demo server...');
    server.close();
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 3000).unref();
    terminateOcr().finally(() => process.exit(0));
  });
}

export { server };
