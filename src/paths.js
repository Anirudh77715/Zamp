// Where the app's files are. The app folder is found by looking upwards for src/data/vendors.json instead of
// counting "../" from this file, because on Netlify the bundler inlines this module into
// netlify/functions/api.mjs, so "this file" is somewhere else there. node_modules sits in the app folder in both
// layouts (locally, and in the Netlify function bundle).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function findAppRoot(start) {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'src', 'data', 'vendors.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  throw new Error(`Could not find the app folder (src/data/vendors.json) above ${start}.`);
}

export const APP_ROOT = findAppRoot(path.dirname(fileURLToPath(import.meta.url)));
export const DEMO_DIR = path.join(APP_ROOT, 'demo-invoices');
export const fromModules = (...parts) => path.join(APP_ROOT, 'node_modules', ...parts);
/** pdf.js standard fonts, as the file URL pdf.js expects (with a trailing separator). */
export const STANDARD_FONTS_URL = pathToFileURL(fromModules('pdfjs-dist', 'standard_fonts') + path.sep).href;
