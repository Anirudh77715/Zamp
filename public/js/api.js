// Thin fetch wrapper with readable error messages for a non-technical reviewer.

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api(path, { method = 'GET', json, body, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: json !== undefined ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: json !== undefined ? JSON.stringify(json) : body,
    });
  } catch {
    throw new ApiError('Cannot reach the demo server. Check that it is still running (npm start) and refresh the page.', 0, 'offline');
  }
  let data = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || `The server returned an error (${res.status}).`;
    throw new ApiError(msg, res.status, data && data.error && data.error.code);
  }
  return data;
}

export const getMeta = () => api('/api/meta');
export const listRuns = () => api('/api/runs').then((d) => d.runs);
export const getRun = (id) => api(`/api/runs/${encodeURIComponent(id)}`).then((d) => d.run);
export const startDemo = (demoId) => api('/api/runs', { method: 'POST', json: { demoId } });
// Any supported invoice file (PDF, JPEG/PNG, EDI 210, CSV, Excel). The server works out the type from the bytes.
export const uploadFile = (file) =>
  api('/api/runs', {
    method: 'POST',
    body: file,
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
  });
export const recordAction = (id, payload) => api(`/api/runs/${encodeURIComponent(id)}/actions`, { method: 'POST', json: payload }).then((d) => d.run);
export const resetDemo = () => api('/api/demo/reset', { method: 'POST' });
export const getRules = () => api('/api/rules');
export const saveRules = (rules) => api('/api/rules', { method: 'PUT', json: rules }).then((d) => d.rules);
export const resetRules = () => api('/api/rules/reset', { method: 'POST' }).then((d) => d.rules);
export const getReference = () => api('/api/reference');
export const getPoPosition = (id) => api(`/api/runs/${encodeURIComponent(id)}/po-position`);
