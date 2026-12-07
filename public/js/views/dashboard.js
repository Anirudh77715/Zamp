// Dashboard: demo buttons, upload, KPIs and searchable run history.

import * as API from '../api.js';
import { toast, setBanner } from '../app.js';
import { ago, dateTime, esc, icon, money, outcomePill, statusPill, STATUS } from '../format.js';
import { createPipelineScene } from '../three/pipelineScene.js';

const FILTER_KEY = 'ps4-dashboard-filters';
// The server says how large an upload may be (15 MB locally, 4 MB on the hosted demo); this is the fallback.
const DEFAULT_MAX_BYTES = 15 * 1024 * 1024;
const mbText = (bytes) => `${Math.round(bytes / 1048576)} MB`;
const EXPECT = { approved: ['Approved', 'expect-approved'], review: ['Review', 'expect-review'], blocked: ['Blocked', 'expect-blocked'] };
// Check IDs in src/pipeline: DOC-01..02, EXT-01..05, VEN-01..04, DUP-01..03, PO-01..05, AMT-01..07, ACC-01..02,
// BAL-01, FSC-01 and AUD-01..05. Update this if a check is added or removed.
const CHECK_COUNT = 35;
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.edi,.x12,.txt,.csv,.xlsx,application/pdf,image/jpeg,image/png,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DROP_TEXT = 'Drag an invoice here, or click to choose a file';
// The hero entrance plays once per page load, not every time you come back to the dashboard.
let heroEntered = false;

export async function mount(root) {
  root.innerHTML = `<div class="hero-skeleton" aria-hidden="true"></div><div class="skeleton" style="height:220px;margin-top:24px"></div>`;
  let meta;
  let runs;
  try {
    [meta, runs] = await Promise.all([API.getMeta(), API.listRuns()]);
    setBanner('');
  } catch (err) {
    root.innerHTML = `<div class="card empty"><h3>Could not load the dashboard</h3><p>${esc(err.message)}</p><button class="btn" id="retry">${icon('reset', 'icon-sm')} Try again</button></div>`;
    root.querySelector('#retry').onclick = () => mount(root);
    return;
  }
  const maxBytes = Number(meta.maxUploadBytes) > 0 ? Number(meta.maxUploadBytes) : DEFAULT_MAX_BYTES;

  const filters = { q: '', status: 'all', vendor: 'all', ...JSON.parse(sessionStorage.getItem(FILTER_KEY) || '{}') };
  const groupOf = (s) => s.group || (s.bonus ? 'more' : 'core');
  const main = meta.scenarios.filter((s) => groupOf(s) === 'core');
  const others = meta.scenarios.filter((s) => groupOf(s) !== 'core');
  const groups = meta.groups && meta.groups.length ? meta.groups : [{ id: 'core', title: 'Core cases' }, { id: 'more', title: 'More' }];

  const enter = !heroEntered;
  heroEntered = true;

  root.innerHTML = `
    <section class="hero${enter ? ' is-entering' : ''}" aria-labelledby="hero-title">
      <div class="hero-inner">
        <div class="hero-copy">
          <span class="eyebrow" data-enter style="--d:0">Accounts payable · US freight · PS-4 demo</span>
          <h1 id="hero-title" data-enter style="--d:1">Freight invoice review, with the evidence behind every decision.</h1>
          <p class="lede" data-enter style="--d:2">Each invoice is read, matched to its vendor and purchase order, checked for duplicates, audited against the load documents and held to your tolerances. Every check shows the rule it applied and the values it compared. Anything missing or unclear goes to a reviewer; nothing is guessed.</p>
          <dl class="hero-facts" data-enter style="--d:3">
            <div><dt>Checks</dt><dd>${CHECK_COUNT}</dd></div>
            <div><dt>Stages</dt><dd>${meta.stages.length}</dd></div>
            <div><dt>Outcomes</dt><dd>3</dd></div>
            <div><dt>Values guessed</dt><dd>0</dd></div>
          </dl>
        </div>
        <div class="hero-scene" data-enter style="--d:2">
          <div class="scene-host" id="hero-scene"><span class="scene-loading">Loading 3D view…</span></div>
          <ol class="scene-static" aria-label="The seven stages">
            ${meta.stages.map((s, i) => `<li><b>${i + 1}</b><span>${esc(s.label)}</span></li>`).join('')}
          </ol>
          <ul class="scene-legend" aria-label="Gate colours in the 3D view">
            <li><i class="lg-pass"></i>Passed</li><li><i class="lg-review"></i>Needs review</li><li><i class="lg-block"></i>Blocked</li>
          </ul>
        </div>
      </div>
      <div class="hero-demos" data-enter style="--d:4">
        <div class="hero-demos-head">
          <h2>Run a demo invoice</h2>
          <span>One click opens the live run. Expected outcome shown on each.</span>
        </div>
        <div class="demo-grid">
          ${main
            .map(
              (s, i) => `
            <button class="demo-btn" data-demo="${esc(s.id)}" type="button">
              <span class="row"><span class="num-badge">${String(i + 1).padStart(2, '0')}</span><span class="expect ${EXPECT[s.expected][1]}">${EXPECT[s.expected][0]}</span></span>
              <strong>${esc(s.title)}</strong>
              <span class="vendor">${esc(s.vendor)}</span>
              ${s.why ? `<span class="why">${esc(s.why)}</span>` : ''}
            </button>`
            )
            .join('')}
        </div>
        <div class="demo-more">
          <span>More scenarios</span>
          ${others.map((s) => `<button type="button" data-jump="${esc(s.id)}">${esc(s.title)} <span class="dm-exp">${EXPECT[s.expected][0]}</span><span class="sr-only"> (show expected outcome and reasoning)</span></button>`).join('')}
          <a href="#/data">Download the demo PDFs</a>
        </div>
      </div>
    </section>

    <section class="card scenarios" id="scenarios" aria-labelledby="scenarios-title">
      <div class="card-head">
        <h2 id="scenarios-title">Demo scenarios</h2>
        <span class="muted" style="font-size:13.5px">Each card shows the expected outcome and why, before you run it.</span>
      </div>
      <div class="scenarios-body">
        <div class="notice notice-info">${icon('shield', 'icon')}<span><strong>Safe to replay.</strong> Most scenarios generate a fresh fictional invoice (new invoice number, today's date) and run it in an <strong>isolated demo session</strong>. Session runs are checked for duplicates and PO balance only against their own session, so they never use up PO balances in the main history. Uploads are still checked against <em>every</em> run, sessions included. The Duplicate scenario runs in the main history on purpose, so it links to the seeded earlier submission.</span></div>
        ${groups
          .map((g) => {
            const list = meta.scenarios.filter((s) => groupOf(s) === g.id);
            if (!list.length) return '';
            return `
          <div class="sc-group">
            <h3>${esc(g.title)}${g.description ? ` <span class="muted">· ${esc(g.description)}</span>` : ''}</h3>
            <div class="sc-grid">${list.map(scenarioCard).join('')}</div>
          </div>`;
          })
          .join('')}
      </div>
    </section>

    <div class="dash-row">
      <section class="card card-pad" aria-labelledby="upload-title">
        <h2 id="upload-title" style="margin-bottom:12px">Upload an invoice</h2>
        <label class="dropzone" id="dropzone" tabindex="0">
          ${icon('upload', 'icon-lg')}
          <strong>${DROP_TEXT}</strong>
          <small>PDF · phone photo or scan (JPEG, PNG; read with OCR on this server) · EDI 210 · CSV or Excel statement (one run per row) · up to ${mbText(maxBytes)}</small>
          <input type="file" id="file" accept="${ACCEPT}" class="sr-only" />
        </label>
        <div class="upload-error" id="upload-error" aria-live="assertive"></div>
        <div class="how-strip" style="margin-top:14px">
          ${meta.stages.map((s, i) => `<span class="step">${i + 1}. ${esc(s.label)}</span>`).join('')}
        </div>
      </section>
      <section class="kpi-side" aria-label="Summary">
        <div class="kpis" id="kpis"></div>
        <div class="notice notice-info">${icon('shield', 'icon')}<span><strong>What “Approved for payment” means here:</strong> the demo workflow passed every rule. No accounting system is connected and no payment is made or scheduled.</span></div>
      </section>
    </div>

    <section class="card history" aria-labelledby="history-title">
      <div class="card-head">
        <h2 id="history-title">Run history</h2>
        <span class="muted" id="run-count"></span>
        <span class="spacer"></span>
        <button class="btn btn-sm btn-danger" id="reset" type="button" title="Clears all runs and stored PDFs on this machine, then reloads the seeded earlier submission.">${icon('reset', 'icon-sm')} Reset demo data</button>
      </div>
      <div class="toolbar" role="search">
        <label class="search"><span class="sr-only">Search runs</span>${icon('search')}<input class="input" id="q" type="search" placeholder="Search vendor, invoice #, run ID or file name" value="${esc(filters.q)}" /></label>
        <label><span class="sr-only">Filter by status</span>
          <select class="select" id="status">
            <option value="all">All statuses</option>
            ${Object.entries(STATUS)
              .map(([k, v]) => `<option value="${k}" ${filters.status === k ? 'selected' : ''}>${esc(v.label)}</option>`)
              .join('')}
          </select>
        </label>
        <label><span class="sr-only">Filter by vendor</span><select class="select" id="vendor"></select></label>
        <button class="btn btn-sm btn-ghost" id="clear" type="button">Clear filters</button>
        <span class="result-count" id="result-count"></span>
      </div>
      <div class="table-wrap" id="table"></div>
    </section>
  `;

  // --- 3D hero -----------------------------------------------------------------------------
  // Without WebGL (or after a lost context) the hero shows the seven stages as a static diagram instead.
  const sceneHost = root.querySelector('#hero-scene');
  const sceneBox = root.querySelector('.hero-scene');
  let scene = null;
  try {
    scene = createPipelineScene(sceneHost, { mode: 'idle' });
  } catch (e) {
    console.warn('3D scene unavailable', e);
  }
  if (!scene) sceneBox.classList.add('no-webgl');
  sceneHost.addEventListener('scenelost', () => sceneBox.classList.add('no-webgl'));

  // --- demo buttons --------------------------------------------------------------------------
  root.querySelectorAll('[data-jump]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const card = root.querySelector(`.sc-card[data-sc="${CSS.escape(btn.dataset.jump)}"]`);
      if (!card) return;
      card.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      card.classList.remove('flash');
      void card.offsetWidth;
      card.classList.add('flash');
      card.querySelector('[data-demo]').focus({ preventScroll: true });
    })
  );
  root.querySelectorAll('[data-demo]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      root.querySelectorAll('[data-demo]').forEach((b) => (b.disabled = true));
      try {
        const { id, ids } = await API.startDemo(btn.dataset.demo);
        if (ids && ids.length > 1) toast(`Started ${ids.length} runs in one demo session: ${ids.join(', ')}. Showing ${id}; the others are in the run history.`, 'info');
        location.hash = `#/run/${id}`;
      } catch (err) {
        toast(err.message, 'error');
        root.querySelectorAll('[data-demo]').forEach((b) => (b.disabled = false));
      }
    })
  );

  // --- upload ---------------------------------------------------------------------------------
  const dz = root.querySelector('#dropzone');
  const fileInput = root.querySelector('#file');
  const errBox = root.querySelector('#upload-error');
  async function handleFile(file) {
    errBox.innerHTML = '';
    if (!file) return;
    // The type is checked on the server from the file's bytes; only empty and oversized files are stopped here.
    if (file.size === 0) return showUploadError(`"${file.name}" is empty.`);
    if (file.size > maxBytes) return showUploadError(`"${file.name}" is ${(file.size / 1048576).toFixed(1)} MB. The limit is ${mbText(maxBytes)}.`);
    dz.style.pointerEvents = 'none';
    dz.querySelector('strong').innerHTML = `<span class="spinner"></span> Uploading ${esc(file.name)}…`;
    try {
      const { id, ids } = await API.uploadFile(file);
      if (ids && ids.length > 1) toast(`${file.name} holds ${ids.length} invoices: one run each (${ids[0]} to ${ids[ids.length - 1]}). Showing the first; the others are in the run history.`, 'info', 7000);
      location.hash = `#/run/${id}`;
    } catch (err) {
      showUploadError(err.message);
      dz.style.pointerEvents = '';
      dz.querySelector('strong').textContent = DROP_TEXT;
    } finally {
      fileInput.value = '';
    }
  }
  function showUploadError(msg) {
    errBox.innerHTML = `<div class="notice notice-bad">${icon('warn', 'icon')}<span>${esc(msg)}</span></div>`;
  }
  fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.add('drag');
    })
  );
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('drag')));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (files.length > 1) toast('Only the first file was used. Upload one invoice at a time.', 'info');
    handleFile(files[0]);
  });

  // --- history / filters ---------------------------------------------------------------------
  const qEl = root.querySelector('#q');
  const statusEl = root.querySelector('#status');
  const vendorEl = root.querySelector('#vendor');

  function saveFilters() {
    sessionStorage.setItem(FILTER_KEY, JSON.stringify(filters));
  }

  function renderVendorOptions() {
    const vendors = [...new Set(runs.map((r) => r.vendorName || 'Unknown vendor'))].sort();
    if (filters.vendor !== 'all' && !vendors.includes(filters.vendor)) filters.vendor = 'all';
    vendorEl.innerHTML = `<option value="all">All vendors</option>${vendors.map((v) => `<option ${filters.vendor === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
  }

  function renderKpis() {
    const count = (st) => runs.filter((r) => r.currentStatus === st).length;
    const approvedValue = runs.filter((r) => r.currentStatus === 'approved').reduce((s, r) => s + (r.total || 0), 0);
    root.querySelector('#kpis').innerHTML = `
      <div class="card kpi kpi-info"><span class="label">Invoices processed</span><span class="value">${runs.length}</span><span class="foot">${runs.filter((r) => r.status === 'processing').length ? 'processing now…' : 'all runs are stored locally'}</span></div>
      <div class="card kpi kpi-ok"><span class="label">${icon('check', 'icon-sm')} Approved for payment</span><span class="value">${count('approved')}</span><span class="foot">${money(approvedValue)} total (demo status only)</span></div>
      <div class="card kpi kpi-warn"><span class="label">${icon('warn', 'icon-sm')} Needs review</span><span class="value">${count('review') + count('info_requested')}</span><span class="foot">${count('info_requested')} waiting on more info</span></div>
      <div class="card kpi kpi-bad"><span class="label">${icon('block', 'icon-sm')} Rejected / blocked</span><span class="value">${count('rejected')}</span><span class="foot">duplicates, holds, rejections</span></div>`;
  }

  function renderTable() {
    const q = filters.q.trim().toLowerCase();
    const shown = runs.filter((r) => {
      if (filters.status !== 'all' && r.currentStatus !== filters.status) return false;
      if (filters.vendor !== 'all' && (r.vendorName || 'Unknown vendor') !== filters.vendor) return false;
      if (!q) return true;
      return [r.id, r.vendorName, r.vendorId, r.invoiceNumber, r.source && r.source.fileName, r.source && r.source.sessionId].some((x) => x && String(x).toLowerCase().includes(q));
    });
    root.querySelector('#run-count').textContent = `${runs.length} run${runs.length === 1 ? '' : 's'}`;
    root.querySelector('#result-count').textContent = shown.length === runs.length ? '' : `Showing ${shown.length} of ${runs.length}`;
    const table = root.querySelector('#table');
    if (!runs.length) {
      table.innerHTML = `<div class="empty"><h3>No invoices processed yet</h3><p>Click a demo invoice above, or upload a PDF, to create the first run.</p></div>`;
      return;
    }
    if (!shown.length) {
      table.innerHTML = `<div class="empty"><h3>No runs match these filters</h3><p>Try a different search term or status.</p><button class="btn" id="clear2" type="button">Clear filters</button></div>`;
      table.querySelector('#clear2').onclick = clearFilters;
      return;
    }
    table.innerHTML = `
      <table class="table table-cards table-history">
        <thead><tr><th>Run</th><th>Received</th><th>Vendor</th><th>Invoice #</th><th class="num">Amount</th><th>System decision</th><th>Current status</th></tr></thead>
        <tbody>
          ${shown
            .map(
              (r) => `
            <tr class="clickable" data-id="${esc(r.id)}">
              <td data-label="Run" style="min-width:104px"><a href="#/run/${esc(r.id)}" class="mono" style="font-weight:650">${esc(r.id)}</a><span class="sub">${esc(sourceLabel(r.source))}</span></td>
              <td data-label="Received" class="nowrap" title="${esc(dateTime(r.createdAt))}">${esc(shortDate(r.createdAt))}<span class="sub">${esc(ago(r.createdAt))}</span></td>
              <td data-label="Vendor" style="min-width:150px">${r.vendorName ? esc(r.vendorName) : '<span class="muted">Unknown vendor</span>'}<span class="sub">${r.vendorId ? esc(r.vendorId) : '—'}${r.status !== 'processing' ? (r.vendorVerified ? ' · verified' : ' · not verified') : ''}</span></td>
              <td data-label="Invoice #" class="mono nowrap">${r.invoiceNumber ? esc(r.invoiceNumber) : r.status === 'processing' ? '…' : '<span class="muted" style="font-family:var(--font)">Missing / unclear</span>'}</td>
              <td data-label="Amount" class="num">${r.total != null ? money(r.total, r.currency) : '—'}</td>
              <td data-label="System decision">${r.status === 'processing' ? statusPill('processing') : outcomePill(r.decision && r.decision.outcome)}${r.duplicateOf ? `<span class="sub">duplicate of ${esc(r.duplicateOf)}</span>` : ''}</td>
              <td data-label="Current status">${statusPill(r.currentStatus)}<span class="sub">${r.lastAction ? `${esc(r.lastAction.label)} by ${esc(r.lastAction.reviewer)}, ${esc(ago(r.lastAction.at))}` : r.status === 'processing' ? '' : 'No reviewer action yet'}</span></td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
    table.querySelectorAll('tr.clickable').forEach((tr) =>
      tr.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        location.hash = `#/run/${tr.dataset.id}`;
      })
    );
  }

  function clearFilters() {
    filters.q = '';
    filters.status = 'all';
    filters.vendor = 'all';
    qEl.value = '';
    statusEl.value = 'all';
    saveFilters();
    renderVendorOptions();
    renderTable();
  }

  qEl.addEventListener('input', () => {
    filters.q = qEl.value;
    saveFilters();
    renderTable();
  });
  statusEl.addEventListener('change', () => {
    filters.status = statusEl.value;
    saveFilters();
    renderTable();
  });
  vendorEl.addEventListener('change', () => {
    filters.vendor = vendorEl.value;
    saveFilters();
    renderTable();
  });
  root.querySelector('#clear').addEventListener('click', clearFilters);

  root.querySelector('#reset').addEventListener('click', async () => {
    if (!confirm('Reset demo data?\n\nThis deletes every run and stored PDF on this machine, then re-creates the seeded earlier submission (Harborview HVD-77120) used by the duplicate scenario. Rules are kept.')) return;
    try {
      const res = await API.resetDemo();
      runs = res.runs;
      renderAll();
      toast('Demo data reset. One seeded earlier run was re-created.', 'ok');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  function renderAll() {
    renderVendorOptions();
    renderKpis();
    renderTable();
  }
  renderAll();

  // Refresh while something is processing (e.g. a run started in another tab).
  const timer = setInterval(async () => {
    if (!runs.some((r) => r.status === 'processing')) return;
    try {
      runs = await API.listRuns();
      renderAll();
    } catch {
      /* transient */
    }
  }, 1500);

  return () => {
    clearInterval(timer);
    if (scene) scene.dispose();
  };
}

function scenarioCard(s) {
  const exp = EXPECT[s.expected];
  const runs = s.runs && s.runs.length ? s.runs : null;
  return `
    <article class="sc-card" data-sc="${esc(s.id)}">
      <header>
        <strong>${esc(s.title)}</strong>
        ${runs ? '' : `<span class="pill pill-${s.expected === 'blocked' ? 'blocked' : s.expected}">Expected: ${exp[0]}</span>`}
      </header>
      <div class="sc-meta">${esc(s.vendor)} · ${s.mode === 'generated' ? 'fresh invoice # · isolated session' : s.mode === 'isolated' ? 'fixed sample · isolated session' : 'fixed sample · main history'}</div>
      ${
        runs
          ? `<ol class="sc-runs">${runs.map((r) => `<li><span>${esc(r.part.replace(/^part/, 'Part'))}</span><span class="pill pill-${r.expected === 'blocked' ? 'blocked' : r.expected}">Expected: ${EXPECT[r.expected][0]}</span></li>`).join('')}</ol>`
          : ''
      }
      <p class="sc-why"><strong>Why:</strong> ${esc(s.why || s.description)}</p>
      <div class="sc-foot">
        <button class="btn btn-sm btn-primary" type="button" data-demo="${esc(s.id)}">${icon('play', 'icon-sm')} Run${runs ? ` (${runs.length} invoices)` : ''}</button>
        <a class="btn btn-sm btn-ghost" href="/demo-invoices/${encodeURIComponent(s.file)}" target="_blank" rel="noopener" title="Open the fixed sample file for this scenario">${icon('external', 'icon-sm')} ${esc(s.sampleLabel || 'Sample PDF')}</a>
      </div>
    </article>`;
}

function sourceLabel(src) {
  if (!src) return '';
  if (src.kind === 'demo') return `Demo: ${src.demoTitle || src.demoId}${src.sessionId ? ` · ${src.sessionId}${src.sessionPart ? ` (${src.sessionPart})` : ''}` : ''}`;
  if (src.kind === 'seed') return 'Seeded earlier submission';
  return `Upload: ${src.fileName}`;
}

function shortDate(iso) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
