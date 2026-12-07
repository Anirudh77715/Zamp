// Netlify function: the whole /api/* JSON API (see src/api.js), with runs, uploads and rules in Netlify Blobs.
// The static app is served from dist/ (npm run build:netlify). Fictional data only; no payments are made.

import { getStore } from '@netlify/blobs';
import { createHandler } from '../../src/netlifyHandler.js';

const stageDelay = Number(process.env.STAGE_DELAY_MS);

export default createHandler({
  getBlobs: () => getStore({ name: 'invoice-desk', consistency: 'strong' }),
  ...(Number.isFinite(stageDelay) && stageDelay >= 0 ? { stageDelayMs: stageDelay } : {}),
});

export const config = { path: '/api/*' };
