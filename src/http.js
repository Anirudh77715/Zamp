// HTTP details shared by the local server, the API handler and the Netlify build (scripts/build-netlify.js), so the
// page gets the same security headers wherever it is served from.

import crypto from 'node:crypto';

/** Sent with every response. The page itself also gets a Content-Security-Policy (see buildCsp). */
export const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/** CSP for index.html. Its only inline script is the import map, allowed by its hash, so no other inline script can run. */
export function buildCsp(indexHtml) {
  const m = String(indexHtml).match(/<script type="importmap">([\s\S]*?)<\/script>/);
  const importMapHash = m ? `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'` : '';
  return [
    "default-src 'self'",
    `script-src 'self' ${importMapHash}`.trim(),
    "style-src 'self' 'unsafe-inline'", // the views set inline style attributes
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

export const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });

/** The 413 error for a body over `limit` bytes. */
export const tooLarge = (limit) => httpError(413, limit >= 1024 * 1024 ? `The file is larger than ${Math.round(limit / 1024 / 1024)} MB. Please upload a smaller file.` : 'The request is too large.', 'too_large');

/** Content-Disposition with a plain-ASCII fallback name and the exact name in UTF-8 (RFC 6266 / 5987). */
export function contentDisposition(type, fileName) {
  const ascii = String(fileName).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
