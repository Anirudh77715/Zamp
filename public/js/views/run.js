// Run page: live processing view, then the full review screen (decision, evidence, PO comparison, checks,
// reviewer action and audit trail).

import * as API from '../api.js';
import { toast, setBanner } from '../app.js';
import {
  CHECK_OUTCOME,
  bytes,
  checkPill,
  confColor,
  dateTime,
  esc,
  icon,
  legend,
  money,
  outcomePill,
  qty,
  signedMoney,
  srcChip,
  statusPill,
  timeOnly,
  timeWithMs,
} from '../format.js';
import { createPipelineScene } from '../three/pipelineScene.js';

const STAGE_ICON = { pass: 'check', review: 'warn', block: 'block', error: 'x', skipped: 'dash' };
const OUTCOME_ICON = { approved: 'check', review: 'warn', blocked: 'block' };

export async function mount(root, [id]) {
  root.innerHTML = `<div class="skeleton" style="height:28px;width:260px"></div><div class="skeleton" style="height:340px;margin-top:16px"></div>`;
  let run;
  try {
    run = await API.getRun(id);
    setBanner('');
  } catch (err) {
    root.innerHTML = `<div class="card empty"><h3>${err.status === 404 ? 'Run not found' : 'Could not load this run'}</h3><p>${esc(err.message)}</p><a class="btn" href="#/">Back to the dashboard</a></div>`;
    return;
  }

  root.innerHTML = `
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#/">${icon('back', 'icon-sm')} Dashboard</a><span>/</span><span class="mono">${esc(run.id)}</span></nav>
    <div class="run-head" id="head"></div>
    <section class="card process" aria-labelledby="process-title">
      <div class="process-scene">
        <span class="scene-title" id="process-title">Processing pipeline</span>
        <div class="scene-host" id="scene"><span class="scene-loading">Loading 3D view…</span></div>
      </div>
      <div>
        <ol class="stages" id="stages"></ol>
        <p class="sr-only" id="live" aria-live="polite"></p>
      </div>
    </section>
    <div id="decision"></div>
    <div id="details"></div>
  `;

  const sceneHost = root.querySelector('#scene');
  let scene = null;
  try {
    scene = createPipelineScene(sceneHost, { mode: 'live' });
  } catch (e) {
    console.warn('3D unavailable', e);
  }
  const sceneFallback = () => {
    sceneHost.innerHTML = '<div class="scene-fallback">3D view unavailable (WebGL is off or was reset). The stage list shows the same progress.</div>';
  };
  if (!scene) sceneFallback();
  // A lost WebGL context leaves the canvas blank: swap in the text fallback (the stage list carries the same progress).
  sceneHost.addEventListener('scenelost', sceneFallback, { once: true });

  let viewer = null;
  let poll = null;
  let disposed = false;
  let announced = new Set();

  function renderHead() {
    const f = run.extraction ? run.extraction.fields : null;
    const inv = run.summary.invoiceNumber;
    const vendor = run.summary.vendorName;
    const title = inv ? `Invoice ${inv}` : run.status === 'processing' ? 'Processing invoice…' : 'Invoice with missing or unclear number';
    root.querySelector('#head').innerHTML = `
      <div>
        <h1>${esc(title)}${vendor ? ` <span class="muted" style="font-weight:500">· ${esc(vendor)}</span>` : ''}</h1>
        <div class="run-meta">
          <span>${icon('clock', 'icon-sm')} Received ${esc(dateTime(run.createdAt))}</span>
          <span>${icon('doc', 'icon-sm')} <a href="${esc(fileUrl(run))}" target="_blank" rel="noopener">${esc(run.source.fileName)}</a> (${esc(formatName(run.source))}, ${esc(bytes(run.source.sizeBytes))}${run.source.pages ? `, ${run.source.pages} page${run.source.pages > 1 ? 's' : ''}` : ''})</span>
          <span>${esc(sourceLabel(run.source))}</span>
          ${run.source.batch ? `<span class="session-chip" title="This file holds ${run.source.batch.count} invoices. Each one is a separate run with its own checks and decision.">${icon('layers', 'icon-sm')} ${esc(run.source.batch.label)}</span>` : ''}
          ${run.source.sessionId ? `<span class="session-chip" title="Generated demo invoice in an isolated session: duplicate and PO balance checks only see runs of this session.">${icon('shield', 'icon-sm')} Isolated demo session ${esc(run.source.sessionId)}${run.source.sessionPart ? ` · ${esc(run.source.sessionPart)}` : ''}</span>` : ''}
          <span>Rules v${esc(run.rulesVersion)}</span>
          ${f && f.total && f.total.value != null ? `<span>Total ${esc(money(f.total.value, run.summary.currency))}</span>` : ''}
        </div>
      </div>
      <div>${statusPill(run.currentStatus)}</div>`;
  }

  function renderStages() {
    const ol = root.querySelector('#stages');
    ol.innerHTML = run.stages
      .map((s, i) => {
        const inner = s.status === 'running' ? '<span class="spinner"></span>' : STAGE_ICON[s.status] ? icon(STAGE_ICON[s.status], 'icon-sm') : String(i + 1);
        const sum = s.status === 'pending' ? 'Waiting…' : s.status === 'running' ? 'Working…' : s.summary || '';
        return `<li class="stage stage-${esc(s.status)}">
          <span class="stage-icon" aria-hidden="true">${inner}</span>
          <div><div class="stage-name">${esc(s.label)}<span class="sr-only">: ${esc(s.status)}</span></div><div class="stage-summary">${esc(sum)}</div></div>
          <span class="stage-time">${s.completedAt && s.status !== 'running' ? esc(timeOnly(s.completedAt)) : ''}</span>
        </li>`;
      })
      .join('');
    const live = root.querySelector('#live');
    for (const s of run.stages) {
      if (['pass', 'review', 'block', 'error', 'skipped'].includes(s.status) && !announced.has(s.key)) {
        announced.add(s.key);
        live.textContent = `${s.label}: ${s.status}.`;
      }
    }
    if (scene) {
      scene.setStages(run.stages.map((s) => s.status));
      if (run.decision && run.status !== 'processing') scene.setOutcome(run.decision.outcome);
    }
  }

  // --- decision ---------------------------------------------------------------------------------
  function renderDecision() {
    const d = run.decision;
    const ex = run.explanation || { headline: '', steps: [] };
    const stageLabel = Object.fromEntries(run.stages.map((s) => [s.key, s.label]));
    const total = run.summary.total;
    const host = root.querySelector('#decision');
    host.innerHTML = `
      <section class="decision decision-${esc(d.outcome)}" id="sec-decision" aria-labelledby="decision-h">
        <div class="decision-top">
          <div class="decision-badge" aria-hidden="true">${icon(OUTCOME_ICON[d.outcome] || 'info')}</div>
          <div class="decision-title">
            <div class="kicker">System decision · ${esc(run.id)}${run.status === 'failed' ? ' · processing failed' : ''}</div>
            <h2 id="decision-h">${esc(d.label)}</h2>
            <p>${esc(ex.headline)}</p>
          </div>
          <div class="decision-side">
            <div class="decision-amount">${total != null ? esc(money(total, run.summary.currency)) : '<span class="muted" style="font-size:15px">Total not read</span>'}</div>
            <div class="final-status">Current status ${statusPill(run.currentStatus)}</div>
            <button class="btn btn-primary btn-sm" type="button" data-scroll="sec-action">${icon('user', 'icon-sm')} Review and act</button>
          </div>
        </div>
        <div class="howto">
          <h3>How this decision was made</h3>
          <ol>
            ${ex.steps
              .map(
                (s) => `<li>
                  <span class="dot dot-${esc(s.status)}" aria-hidden="true">${icon(STAGE_ICON[s.status] || 'check', '')}</span>
                  <span class="what">${esc(stageLabel[s.stage] || s.stage)}</span>
                  <span class="text">${esc(s.text)}${s.link ? ` <a href="#/run/${esc(s.link)}">Open ${esc(s.link)} →</a>` : ''}</span>
                </li>`
              )
              .join('')}
          </ol>
        </div>
        <p class="decision-rule"><strong>Decision rule:</strong> ${esc(d.rule)} ${d.reasons.length ? `Triggered by ${d.reasons.map((r) => `<span class="mono">${esc(r)}</span>`).join(', ')}.` : ''} Rules v${esc(d.rulesVersion)} · decided ${esc(dateTime(d.decidedAt))}.</p>
      </section>`;
  }

  // --- details -----------------------------------------------------------------------------------
  function renderDetails() {
    const host = root.querySelector('#details');
    const flagged = run.checks.filter((c) => c.outcome === 'review' || c.outcome === 'block').length;
    host.innerHTML = `
      <nav class="subnav" aria-label="Sections">
        ${[
          ['sec-decision', 'Decision'],
          ['sec-doc', 'Document & fields'],
          ['sec-po', 'Line items & PO'],
          ['sec-checks', `Checks & evidence${flagged ? ` <span class="count${run.checks.some((c) => c.outcome === 'block') ? ' count-bad' : ''}">${flagged}</span>` : ''}`],
          ['sec-action', 'Reviewer action'],
          ['sec-audit', 'Audit trail'],
        ]
          .map(([t, l]) => `<button type="button" data-scroll="${t}">${l}</button>`)
          .join('')}
      </nav>
      <div class="section-title" id="sec-doc"><h2>Document & extracted fields</h2><p>${esc(docIntro(run))}</p></div>
      <div style="margin-bottom:12px">${legend()}</div>
      ${run.siblings && run.siblings.length ? siblingsCard(run) : ''}
      <div class="doc-grid">
        <section class="card viewer" aria-label="Invoice document">
          <div class="card-head">
            <h3>${esc(viewerTitle(run))}</h3><span class="spacer"></span>
            <div class="viewer-tools">
              ${isRecord(run) ? '' : `<button class="btn btn-sm" type="button" id="zoom-out" aria-label="Zoom out">${icon('zoomOut', 'icon-sm')}</button>
              <button class="btn btn-sm" type="button" id="zoom-in" aria-label="Zoom in">${icon('zoomIn', 'icon-sm')}</button>`}
              <span id="pager"></span>
              <a class="btn btn-sm" href="${esc(fileUrl(run))}" target="_blank" rel="noopener" title="Open or download the file exactly as it was received">${icon('external', 'icon-sm')} Original</a>
            </div>
          </div>
          <p class="viewer-note">${viewerNote(run)}</p>
          <div class="viewer-body"><div id="pdf-host" style="overflow:auto"></div></div>
        </section>
        <section class="card" aria-labelledby="fields-h">
          <div class="card-head"><h3 id="fields-h">Extracted fields</h3>${srcChip('invoice')}<span class="spacer"></span><span class="muted" style="font-size:13px">Confidence threshold ${run.extraction ? Math.round(run.extraction.confidenceThreshold * 100) : Math.round(run.rulesSnapshot.confidenceThreshold * 100)}%</span></div>
          ${fieldsTable()}
          ${extractionNotes()}
        </section>
      </div>

      <div class="section-title" id="sec-po"><h2>Line items & PO comparison</h2><p>Which charges were compared to the PO, and which were checked separately.</p></div>
      ${lineItemsCard()}
      ${compareCards()}
      ${toleranceCard()}
      ${fuelCard()}
      ${loadAuditCard()}
      ${poBalanceCard()}

      <div class="section-title" id="sec-checks"><h2>Checks & evidence</h2><p>Every rule that ran, the values it compared and the result. Flagged checks are expanded.</p></div>
      ${checksSection()}

      <div class="section-title" id="sec-action"><h2>Reviewer action</h2><p>Your action and reason are recorded in the audit trail.</p></div>
      <div id="action-host"></div>

      <div class="section-title" id="sec-audit"><h2>Audit trail</h2><p>Timestamped record of every system step and reviewer action.</p><span style="flex:1"></span><a class="btn btn-sm" href="/api/runs/${esc(run.id)}/audit" download>${icon('download', 'icon-sm')} Export JSON</a></div>
      <div id="audit-host"></div>
    `;
    renderActions();
    renderAudit();
    wireDetails();
    mountViewer();
    const liveHost = root.querySelector('#bal-live-host');
    const liveBtn = root.querySelector('#bal-live-btn');
    if (liveBtn && liveHost) liveBtn.addEventListener('click', () => loadLivePosition(liveHost));
    if (liveHost && liveHost.dataset.auto) loadLivePosition(liveHost);
  }

  function fieldStatus(f) {
    if (f.status === 'ok') return '<span class="pill pill-pass">' + icon('check', 'icon-sm') + 'Read</span>';
    if (f.status === 'uncertain') return '<span class="pill pill-review">' + icon('warn', 'icon-sm') + 'Uncertain</span>';
    if (f.status === 'missing') return f.required ? '<span class="pill pill-block">' + icon('x', 'icon-sm') + 'Blank</span>' : '<span class="pill pill-not_evaluated">Blank</span>';
    return f.required ? '<span class="pill pill-block">' + icon('x', 'icon-sm') + 'Not found</span>' : '<span class="pill pill-not_evaluated">Not on invoice</span>';
  }

  function fieldValue(f) {
    if (f.value == null) {
      if (f.status === 'uncertain' && f.raw) return `<span>${esc(f.raw)}</span>`;
      return '<span class="muted" style="font-weight:500">—</span>';
    }
    if (f.type === 'money') return esc(money(f.value, run.summary.currency));
    if (f.type === 'date') return `${esc(f.display)} <span class="muted" style="font-weight:500">(${esc(f.value)})</span>`;
    if (f.key === 'remitTo' && f.extra && f.extra.remitName) return `${esc(f.extra.remitName)}<br>${esc(f.value)}`;
    return esc(f.display ?? f.value);
  }

  function fieldsTable() {
    if (!run.extraction) return `<div class="card-pad"><div class="notice notice-warn">${icon('warn')}<span>No fields were extracted because the file could not be read. Nothing has been filled in.</span></div></div>`;
    const th = run.extraction.confidenceThreshold;
    const rows = Object.values(run.extraction.fields)
      .map((f) => {
        const flag = f.status === 'uncertain' || (f.required && f.status !== 'ok');
        const ev = f.evidence ? `<span class="evidence">${esc(evidenceWhere(f.evidence, f.extra && f.extra.ocr))} · “${esc(truncate(f.evidence.text, 90))}”</span>` : '';
        const note = f.note && (f.status !== 'ok' || f.key === 'vendorName' || f.type === 'date') ? `<span class="${f.status === 'ok' ? 'evidence' : 'field-note'}" style="font-family:var(--font)">${esc(f.note)}</span>` : '';
        const pct = Math.round((f.confidence || 0) * 100);
        return `<tr class="${flag ? (f.status === 'uncertain' ? 'flag' : 'flag-missing') : ''}" data-field="${esc(f.key)}" tabindex="0" title="${f.evidence ? 'Show on document' : 'Not located on the document'}">
          <td data-label="Field"><strong style="font-weight:650">${esc(f.label)}</strong>${f.required ? '<span class="sub">required</span>' : '<span class="sub">optional</span>'}</td>
          <td class="value stack" data-label="Value read from the document">${fieldValue(f)}${ev}${note}</td>
          <td data-label="Confidence"><div class="conf"><div class="conf-bar"><span style="width:${pct}%;background:${confColor(f.confidence, th)}"></span></div><span class="conf-text">${pct}%</span></div></td>
          <td data-label="Status">${fieldStatus(f)}</td>
        </tr>`;
      })
      .join('');
    return `<div class="table-wrap"><table class="table fields table-cards"><thead><tr><th>Field</th><th>Value read from the document</th><th>Confidence</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function extractionNotes() {
    if (!run.extraction) return '';
    const notes = run.extraction.notes || [];
    return `<div class="card-pad" style="border-top:1px solid var(--line);font-size:13px;color:var(--muted);display:grid;gap:4px">
      <div><strong style="color:var(--ink-2)">Method:</strong> ${esc(run.extraction.method)}</div>
      ${notes.map((n) => `<div>• ${esc(n)}</div>`).join('')}
    </div>`;
  }

  function lineItemsCard() {
    const lines = run.lineItems || [];
    if (!lines.length) {
      return `<div class="card card-pad"><div class="notice notice-warn">${icon('warn')}<span>No charge lines could be read from this document.</span></div></div>`;
    }
    const sum = (arr) => arr.reduce((s, l) => s + (l.amount || 0), 0);
    const po = lines.filter((l) => l.comparedToPo);
    const acc = lines.filter((l) => l.kind === 'accessorial' && !l.comparedToPo);
    const unk = lines.filter((l) => l.kind === 'unclassified');
    return `<section class="card" aria-label="Charge lines">
      <div class="card-head"><h3>Charge lines</h3>${srcChip('invoice')}${srcChip('calculation')}<span class="spacer"></span><span class="muted" style="font-size:13px">Charge type comes from keyword rules (see Rules page)</span></div>
      <div class="table-wrap"><table class="table table-cards table-lines">
        <thead><tr><th>#</th><th>Description (as printed)</th><th>Charge type</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th><th>In PO comparison?</th></tr></thead>
        <tbody>
          ${lines
            .map(
              (l) => `<tr data-line="${l.lineNo}" class="clickable" title="Show on document">
                <td class="mono" data-label="Line">${l.lineNo}</td>
                <td class="stack" data-label="Description (as printed)">${esc(l.description || '(no description)')}${l.issues && l.issues.length ? `<span class="field-note">${esc(l.issues.join(' '))}</span>` : ''}</td>
                <td data-label="Charge type"><span class="cat-chip">${esc(l.categoryLabel)}</span>${l.matchedKeyword ? `<span class="sub">keyword “${esc(l.matchedKeyword)}”</span>` : '<span class="sub">no keyword matched</span>'}</td>
                <td class="num" data-label="Qty">${esc(qty(l.qty))}</td>
                <td class="num" data-label="Rate">${esc(money(l.rate))}</td>
                <td class="num" data-label="Amount"><strong>${esc(money(l.amount))}</strong></td>
                <td data-label="In PO comparison?">${l.comparedToPo && l.coverage === 'po_line' ? '<span class="inpo-yes">Yes, listed on the PO</span><span class="sub">the PO names this accessorial, so it counts toward the PO balance</span>' : l.comparedToPo ? '<span class="inpo-yes">Yes</span><span class="sub">compared to the PO amount</span>' : l.kind === 'accessorial' ? '<span class="inpo-no">No, accessorial</span><span class="sub">checked against the contract schedule and cap</span>' : '<span class="diff-pos">No, unrecognized</span><span class="sub">sent to review</span>'}</td>
              </tr>`
            )
            .join('')}
        </tbody>
        <tfoot>
          <tr><td></td><td colspan="4" style="text-align:right;color:var(--muted)">Compared to PO</td><td class="num"><strong>${esc(money(sum(po)))}</strong></td><td></td></tr>
          <tr><td></td><td colspan="4" style="text-align:right;color:var(--muted)">Accessorials (checked separately)</td><td class="num"><strong>${esc(money(sum(acc)))}</strong></td><td></td></tr>
          ${unk.length ? `<tr><td></td><td colspan="4" style="text-align:right;color:var(--bad)">Unrecognized</td><td class="num"><strong>${esc(money(sum(unk)))}</strong></td><td></td></tr>` : ''}
          <tr><td></td><td colspan="4" style="text-align:right;color:var(--muted)">All lines</td><td class="num"><strong>${esc(money(sum(lines)))}</strong></td><td></td></tr>
        </tfoot>
      </table></div>
    </section>`;
  }

  function compareCards() {
    const f = run.extraction ? run.extraction.fields : {};
    const val = (k, money_ = false) => (f[k] && f[k].value != null ? (money_ ? money(f[k].value, run.summary.currency) : f[k].display ?? f[k].value) : f[k] && f[k].status === 'uncertain' && f[k].raw ? `${f[k].raw} (uncertain)` : null);
    const dl = (pairs) => `<dl class="kv">${pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v == null || v === '' ? '<span class="muted" style="font-weight:500">—</span>' : esc(v)}</dd>`).join('')}</dl>`;
    const v = run.matches.vendor;
    const po = run.matches.po;
    const cands = run.matches.poCandidates || [];
    return `<div class="compare-grid" style="margin-top:14px">
      <section class="card compare-card"><h3>On the invoice ${srcChip('invoice')}</h3>${dl([
        ['Vendor', val('vendorName')],
        ['Vendor ID', val('vendorId')],
        ['Invoice #', val('invoiceNumber') || (f.invoiceNumber && f.invoiceNumber.status === 'missing' ? 'Blank on document' : null)],
        ['Invoice date', val('invoiceDate')],
        ['PO #', val('poNumber')],
        ['Currency', val('currency')],
        ['Load / BOL', val('loadRef')],
        ['Remit to', val('remitTo')],
        ['Total due', val('total', true)],
      ])}</section>
      <section class="card compare-card"><h3>Vendor master ${srcChip('database')}</h3>${
        v
          ? dl([
              ['Vendor ID', v.vendorId],
              ['Name', v.name],
              ['Status', v.status + (v.statusReason ? ` (${v.statusReason})` : '')],
              ['Category', v.category],
              ['Terms', v.paymentTerms],
              ['Remit to', v.remitTo],
              ['Accessorials', Object.entries(v.accessorialSchedule || {}).map(([k, s]) => `${k.replace(/_/g, ' ')} ${money(Math.round(s.rate * 100))}/${s.unit} (max ${s.maxQty})`).join('; ')],
            ])
          : `<div class="notice notice-warn">${icon('warn', 'icon-sm')}<span>No vendor record matched. The system does not guess a vendor.</span></div>`
      }</section>
      <section class="card compare-card"><h3>Purchase order ${srcChip('database')}</h3>${
        po
          ? dl([
              ['PO #', po.poNumber],
              ['Vendor', po.vendorId],
              ['Status', po.status],
              ['Lane', po.lane],
              ['Load ref', po.loadRef],
              ['Issued', po.issueDate],
              ['Lines', po.lines.map((l) => `${l.description}: ${money(Math.round(l.amount * 100))}`).join(' · ')],
              ['Authorized', money(Math.round(po.authorizedTotal * 100))],
            ])
          : `<div class="notice notice-warn">${icon('warn', 'icon-sm')}<span>No confident PO match, so no PO was selected.${cands.length ? ' Possible POs for the reviewer to confirm:' : ''}</span></div>
             ${cands.length ? `<ul class="po-lines" style="margin-top:10px">${cands.map((c) => `<li style="padding:6px 0;border-bottom:1px solid var(--line)"><strong class="mono">${esc(c.poNumber)}</strong> · ${esc(c.lane)}<br><span class="muted">Load ${esc(c.loadRef)} · authorized ${esc(money(Math.round(c.authorizedTotal * 100)))}</span></li>`).join('')}</ul>` : ''}`
      }</section>
    </div>`;
  }

  function toleranceCard() {
    const pc = run.matches.poComparison;
    const amt5 = run.checks.find((c) => c.id === 'AMT-05');
    if (!pc) {
      return `<section class="card card-pad" style="margin-top:14px"><h3 style="margin-bottom:10px">Amount vs PO tolerance ${srcChip('calculation')}</h3>
        <div class="notice notice-warn">${icon('warn')}<span>Not evaluated. ${esc(amt5 ? amt5.summary : 'No confident PO match.')} Amounts are never compared against a guessed PO.</span></div></section>`;
    }
    const limit = pc.poAmount + pc.allowed;
    // Zoom the scale around the PO amount so small differences are visible.
    const span = Math.max(pc.allowed, Math.abs(pc.variance), 100) * 2.2;
    const lo = Math.max(0, Math.min(pc.poAmount, pc.invoiceCompared) - span * 0.6);
    const hi = Math.max(limit, pc.invoiceCompared) + span * 0.35;
    const pct = (x) => Math.max(0, Math.min(100, ((x - lo) / (hi - lo)) * 100));
    const pos = (x) => `${pct(x).toFixed(2)}%`;
    const over = pc.variance > pc.allowed;
    const close = Math.abs(pct(pc.invoiceCompared) - pct(pc.poAmount)) < 14;
    return `<section class="card" style="margin-top:14px" aria-label="Amount versus PO tolerance">
      <div class="card-head"><h3>Amount vs PO tolerance</h3>${srcChip('calculation')}<span class="spacer"></span>${checkPill(amt5 ? amt5.outcome : 'info')}</div>
      <div class="card-pad" style="display:grid;gap:16px">
        <div class="tol-bar" style="margin-top:${close ? 46 : 28}px" role="img" aria-label="Invoice ${esc(money(pc.invoiceCompared))} against PO ${esc(money(pc.poAmount))} plus allowed ${esc(money(pc.allowed))}">
          <div class="zone" style="left:0;width:${pos(limit)}"></div>
          <div class="zone" style="left:${pos(limit)};right:0;background:rgba(239,68,68,0.22)"></div>
          <div class="marker top" style="left:${pos(pc.poAmount)};background:var(--src-database)"><span style="color:var(--src-database)">PO ${esc(money(pc.poAmount))}</span></div>
          <div class="marker" style="left:${pos(limit)};background:#15803d"><span style="color:#15803d">Limit ${esc(money(limit))} (PO + ${esc(money(pc.allowed))})</span></div>
          <div class="marker top" style="left:${pos(pc.invoiceCompared)};background:${over ? '#b91c1c' : '#1d4ed8'}"><span style="color:${over ? '#b91c1c' : '#1d4ed8'};${close ? 'top:-40px' : ''}">Invoice ${esc(money(pc.invoiceCompared))}</span></div>
        </div>
        <p class="muted" style="font-size:12.5px;margin-top:-4px">Green = within tolerance, red = over the limit. Scale is zoomed around the PO amount.</p>
        <div class="src-note-mobile">Invoice ${srcChip('invoice')} PO ${srcChip('database')} Difference ${srcChip('calculation')}</div>
        <div class="table-wrap"><table class="table table-compact">
          <thead><tr><th>Charge type</th><th class="num">Invoice ${srcChip('invoice')}</th><th class="num">PO ${srcChip('database')}</th><th class="num">Difference ${srcChip('calculation')}</th></tr></thead>
          <tbody>
            ${pc.rows.map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${esc(money(r.invoice))}</td><td class="num">${esc(money(r.po))}</td><td class="num ${r.diff > 0 ? 'diff-pos' : r.diff < 0 ? 'diff-neg' : ''}">${esc(signedMoney(r.diff))}</td></tr>`).join('')}
            <tr><td><strong>Total compared to PO</strong></td><td class="num"><strong>${esc(money(pc.invoiceCompared))}</strong></td><td class="num"><strong>${esc(money(pc.poAmount))}</strong></td><td class="num ${pc.variance > 0 ? 'diff-pos' : pc.variance < 0 ? 'diff-neg' : ''}"><strong>${esc(signedMoney(pc.variance))}</strong> (${pc.variancePct >= 0 ? '+' : ''}${pc.variancePct.toFixed(2)}%)</td></tr>
          </tbody>
        </table></div>
        ${amt5 && amt5.calculation ? `<pre class="calc">${amt5.calculation.map((l) => colorCalc(l)).join('\n')}</pre>` : ''}
      </div>
    </section>`;
  }

  // --- fuel surcharge vs the EIA diesel index (FSC-01) --------------------------------------------
  function fuelCard() {
    const c = run.checks.find((x) => x.id === 'FSC-01');
    if (!c) return ''; // decided before FSC-01 existed
    const fi = run.matches.fuelIndex || {};
    const src = fi.source || {};
    const head = `<div class="card-head"><h3>Fuel surcharge vs EIA diesel index</h3><span class="cat-chip mono">FSC-01</span>${checkPill(c.outcome)}<span class="spacer"></span>${srcChip('reference')}</div>`;
    const note = `<p class="fsc-note">${icon('info', 'icon-sm')} Diesel prices are real public data from the U.S. Energy Information Administration (${esc(src.series || 'weekly U.S. No 2 diesel retail price')}), stored as a snapshot released ${esc(mdY(src.releaseDate))} and retrieved ${esc(mdY(src.retrievedAt))}; nothing is fetched while an invoice is processed. ${src.url ? `<a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">EIA source ${icon('external', 'icon-sm')}</a>.` : ''} Vendor fuel tables are fictional demo contract terms.</p>`;
    if (fi.price == null) {
      const rows = [];
      if (fi.pickupDate || fi.reason === 'no_pickup_date' || fi.reason === 'pickup_uncertain') rows.push(['Pickup date', fi.pickupDate ? mdY(fi.pickupDate) : fi.reason === 'pickup_uncertain' ? 'Printed but unclear' : 'Not printed', 'invoice']);
      if (fi.week) rows.push(['EIA index week', `Week of ${mdY(fi.week)}: not in the stored snapshot`, 'reference']);
      if (fi.table) rows.push([`${fi.vendorName} fuel table`, tableText(fi.table), 'database']);
      if (fi.fuelCents != null) rows.push(['Fuel on invoice', `${money(fi.fuelCents)} = ${rate(fi.billedBp)} of ${money(fi.linehaulCents)} linehaul`, 'invoice']);
      return `<section class="card fsc-card" style="margin-top:14px" aria-label="Fuel surcharge versus EIA diesel index">${head}
        <div class="card-pad" style="display:grid;gap:14px">
          <div class="notice notice-warn">${icon('info')}<span>Not evaluated. ${esc(c.summary)}</span></div>
          ${rows.length ? `<div class="table-wrap"><table class="table table-compact"><tbody>${rows.map(([k, v, s]) => `<tr><td>${esc(k)}</td><td>${srcChip(s)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>` : ''}
          ${note}
        </div></section>`;
    }
    const over = c.outcome === 'review';
    const tone = over ? 'notice-warn' : 'notice-info';
    return `<section class="card fsc-card" style="margin-top:14px" aria-label="Fuel surcharge versus EIA diesel index">${head}
      <div class="card-pad" style="display:grid;gap:16px">
        <div class="notice ${tone}">${icon(over ? 'warn' : 'check')}<span>${esc(c.summary)}</span></div>
        <div class="fsc-grid">
          <figure class="fsc-figure">
            ${dieselSpark(fi)}
            <figcaption>EIA weekly U.S. No 2 diesel retail price, $/gal. Marked: week of ${esc(mdY(fi.week))}, the pickup week.</figcaption>
          </figure>
          <div>
            <div class="fsc-ladder-title">${esc(fi.vendorName)} fuel table around this price ${srcChip('database')}</div>
            ${bandLadder(fi)}
          </div>
        </div>
        <div class="src-note-mobile">Invoice ${srcChip('invoice')} EIA ${srcChip('reference')} Table ${srcChip('database')} Tolerance ${srcChip('rules')}</div>
        <div class="table-wrap"><table class="table table-compact bal-table">
          <thead><tr><th>Step</th><th>Source</th><th class="num">Value</th></tr></thead>
          <tbody>
            <tr><td><strong>Pickup date</strong><span class="sub">printed on the invoice; the invoice date is never used instead</span></td><td>${srcChip('invoice')}</td><td class="num">${esc(mdY(fi.pickupDate))}</td></tr>
            <tr><td><strong>EIA index week</strong><span class="sub">the Monday on or before pickup</span></td><td>${srcChip('calculation')}</td><td class="num">${esc(mdY(fi.week))}</td></tr>
            <tr class="bal-key"><td><strong>EIA diesel price that week</strong><span class="sub">${esc(src.title || '')}</span></td><td>${srcChip('reference')}</td><td class="num"><strong>$${esc(fi.price.toFixed(3))}/gal</strong></td></tr>
            <tr><td><strong>Vendor fuel table</strong><span class="sub">${esc(tableText(fi.table))}; fictional contract</span></td><td>${srcChip('database')}</td><td class="num">${fi.bands === 0 ? 'anchor band' : `${fi.bands > 0 ? '+' : '−'}${Math.abs(fi.bands)} band${Math.abs(fi.bands) === 1 ? '' : 's'}`}</td></tr>
            <tr class="bal-key"><td><strong>Table rate → table amount</strong><span class="sub">${esc(rate(fi.tableBp))} of ${esc(money(fi.linehaulCents))} linehaul</span></td><td>${srcChip('calculation')}</td><td class="num"><strong>${esc(money(fi.tableCents))}</strong></td></tr>
            <tr><td><strong>Fuel billed</strong><span class="sub">${esc(rate(fi.billedBp))} of linehaul</span></td><td>${srcChip('invoice')}</td><td class="num"><strong>${esc(money(fi.fuelCents))}</strong></td></tr>
            <tr><td><strong>Tolerance above the table</strong><span class="sub">${esc(String(fi.tolerancePts))} percentage points of linehaul</span></td><td>${srcChip('rules')}</td><td class="num">+${esc(money(fi.toleranceCents))}<span class="sub">limit ${esc(money(fi.limitCents))}</span></td></tr>
            <tr class="bal-key"><td><strong>Result</strong><span class="sub">${fi.overTableCents > 0 ? `${esc(money(fi.overTableCents))} above the table${fi.overLimitCents ? `, ${esc(money(fi.overLimitCents))} beyond the limit` : ', inside the tolerance'}` : fi.overTableCents < 0 ? `${esc(money(-fi.overTableCents))} below the table (allowed)` : 'exactly the table amount'}</span></td><td>${srcChip('calculation')}</td><td class="num">${checkPill(c.outcome)}</td></tr>
          </tbody>
        </table></div>
        ${c.calculation ? `<details class="bal-calc"><summary>Calculation</summary><pre class="calc">${c.calculation.map((l) => colorCalc(l)).join('\n')}</pre></details>` : ''}
        ${note}
      </div>
    </section>`;
  }

  /** Small line chart of the weekly prices stored on the run, with the pickup week marked. */
  function dieselSpark(fi) {
    const pts = fi.series || [];
    if (pts.length < 2) return '';
    const W = 360, H = 150, L = 44, R = 12, T = 26, B = 24;
    const prices = pts.map((p) => p.price);
    const lo = Math.min(...prices), hi = Math.max(...prices);
    const pad = Math.max((hi - lo) * 0.12, 0.05);
    const y0 = lo - pad, y1 = hi + pad;
    const x = (i) => L + (i * (W - L - R)) / (pts.length - 1);
    const y = (p) => T + ((y1 - p) * (H - T - B)) / (y1 - y0);
    const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.price).toFixed(1)}`).join(' ');
    const k = pts.findIndex((p) => p.week === fi.week);
    const kx = k >= 0 ? x(k) : null, ky = k >= 0 ? y(pts[k].price) : null;
    const anchorY = fi.table && fi.table.anchorPrice >= y0 && fi.table.anchorPrice <= y1 ? y(fi.table.anchorPrice) : null;
    const labelX = kx == null ? 0 : Math.min(Math.max(kx, L + 40), W - R - 40);
    return `<svg class="fsc-spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`EIA diesel price by week from ${mdY(pts[0].week)} to ${mdY(pts[pts.length - 1].week)}, ranging $${lo.toFixed(3)} to $${hi.toFixed(3)}. Pickup week ${mdY(fi.week)}: $${fi.price.toFixed(3)} per gallon.`)}">
      <line x1="${L}" x2="${W - R}" y1="${y(hi).toFixed(1)}" y2="${y(hi).toFixed(1)}" class="grid" />
      <line x1="${L}" x2="${W - R}" y1="${y(lo).toFixed(1)}" y2="${y(lo).toFixed(1)}" class="grid" />
      <text x="${L - 6}" y="${(y(hi) + 4).toFixed(1)}" text-anchor="end" class="axis">$${hi.toFixed(2)}</text>
      <text x="${L - 6}" y="${(y(lo) + 4).toFixed(1)}" text-anchor="end" class="axis">$${lo.toFixed(2)}</text>
      ${anchorY != null ? `<line x1="${L}" x2="${W - R}" y1="${anchorY.toFixed(1)}" y2="${anchorY.toFixed(1)}" class="anchor" /><text x="${L + 4}" y="${(anchorY + 13).toFixed(1)}" class="axis anchor-label">table anchor $${fi.table.anchorPrice.toFixed(2)}</text>` : ''}
      <path d="${path}" class="line" />
      ${pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.price).toFixed(1)}" r="2" class="pt" />`).join('')}
      ${kx != null ? `<line x1="${kx.toFixed(1)}" x2="${kx.toFixed(1)}" y1="${T - 6}" y2="${H - B}" class="mark-line" /><circle cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}" r="5" class="mark" /><text x="${labelX.toFixed(1)}" y="${T - 10}" text-anchor="middle" class="mark-label">$${fi.price.toFixed(3)} · wk ${mdY(fi.week).slice(0, 5)}</text>` : ''}
      <text x="${L}" y="${H - 6}" class="axis">${mdY(pts[0].week).slice(0, 5)}</text>
      <text x="${W - R}" y="${H - 6}" text-anchor="end" class="axis">${mdY(pts[pts.length - 1].week).slice(0, 5)}</text>
    </svg>`;
  }

  /** Price bands of the vendor table between the actual diesel price and the price the billed rate implies. */
  function bandLadder(fi) {
    const t = fi.table;
    const stepBp = Math.round(t.stepPct * 100);
    const anchorBp = Math.round(t.anchorPct * 100);
    const billedBand = Math.floor((fi.billedBp - anchorBp) / stepBp);
    // One band either side of the table band and of the billed band; a gap row stands for the bands between.
    const keep = [];
    for (let b = Math.max(fi.bands, billedBand) + 1; b >= Math.min(fi.bands, billedBand) - 1; b--) {
      if (Math.abs(b - fi.bands) <= 1 || Math.abs(b - billedBand) <= 1) keep.push(b);
    }
    const bands = [];
    keep.forEach((b, i) => {
      if (i && keep[i - 1] - b > 1) bands.push(null);
      bands.push(b);
    });
    const priceAt = (b) => t.anchorPrice + b * t.stepPrice;
    const rows = bands
      .map((b) => {
        if (b === null) return '<tr class="fsc-gap"><td colspan="3">⋮</td></tr>';
        const isTable = b === fi.bands;
        const isBilled = b === billedBand;
        const r = Math.max(anchorBp + b * stepBp, Math.round((t.minPct || 0) * 100));
        return `<tr class="${isTable ? 'fsc-row-table' : ''} ${isBilled && !isTable ? 'fsc-row-billed' : ''}">
          <td class="mono">$${priceAt(b).toFixed(3)} – $${(priceAt(b + 1) - 0.001).toFixed(3)}</td>
          <td class="num">${esc(rate(r))}</td>
          <td>${isTable ? `<span class="fsc-tag fsc-tag-table">EIA $${fi.price.toFixed(3)}</span>` : ''}${isBilled ? `<span class="fsc-tag ${isTable ? 'fsc-tag-ok' : 'fsc-tag-billed'}">billed ${esc(rate(fi.billedBp))}</span>` : ''}</td>
        </tr>`;
      })
      .join('');
    return `<div class="table-wrap"><table class="table table-compact fsc-ladder"><thead><tr><th>Diesel $/gal</th><th class="num">Fuel %</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      ${billedBand !== fi.bands ? `<p class="muted" style="font-size:12.5px;margin-top:6px">The billed ${esc(rate(fi.billedBp))} matches the band for diesel at $${priceAt(billedBand).toFixed(3)}–$${(priceAt(billedBand + 1) - 0.001).toFixed(3)}; the EIA price for the pickup week was $${fi.price.toFixed(3)}.</p>` : ''}`;
  }

  // --- carrier audit: the invoice against its load documents (AUD-01..05) --------------------------
  function loadAuditCard() {
    const ids = ['AUD-01', 'AUD-02', 'AUD-03', 'AUD-04', 'AUD-05'];
    const cs = Object.fromEntries(ids.map((id) => [id, run.checks.find((x) => x.id === id)]));
    if (!cs['AUD-01']) return ''; // decided before the carrier audit existed
    const la = run.matches.loadAudit || {};
    const short = { 'AUD-01': 'Load documents', 'AUD-02': 'Rate confirmation', 'AUD-03': 'BOL pickup date', 'AUD-04': 'Proof of delivery', 'AUD-05': 'Accessorial proof' };
    const outcomeOf = (id) => (cs[id] ? cs[id].outcome : 'not_evaluated');
    const strip = `<div class="aud-strip">${ids
      .map((id) => {
        const m = CHECK_OUTCOME[outcomeOf(id)] || CHECK_OUTCOME.info;
        return `<button type="button" class="aud-step aud-step-${esc(outcomeOf(id))}" data-goto-check="${id}" title="${esc(`${id} ${cs[id] ? cs[id].title : ''}: ${m.label}. Opens the evidence below.`)}"><span class="aud-step-id">${icon(m.icon, 'icon-sm')}${id}</span><span class="aud-step-t">${esc(short[id])}</span><span class="aud-step-o">${esc(m.label)}</span></button>`;
      })
      .join('')}</div>`;
    const head = `<div class="card-head"><h3>Carrier audit: load documents</h3><span class="cat-chip mono">AUD-01 to 05</span><span class="spacer"></span>${srcChip('documents')}</div>`;
    const note = `<p class="fsc-note">${icon('info', 'icon-sm')} Load records (rate confirmations, bills of lading, proofs of delivery, terminal gate records) come from a fictional sample TMS stored with the app. A missing document is reported as a finding; nothing is filled in or assumed.</p>`;
    const wrap = (body) => `<section class="card aud-card" style="margin-top:14px" aria-label="Carrier audit against the load documents">${head}<div class="card-pad" style="display:grid;gap:16px">${strip}${body}${note}</div></section>`;

    if (!la.load) {
      const a1 = cs['AUD-01'];
      const off = a1.outcome === 'not_evaluated';
      const ref = run.extraction && run.extraction.fields && run.extraction.fields.loadRef;
      return wrap(`<div class="notice notice-warn">${icon(off ? 'info' : 'warn')}<span>${off ? 'Not evaluated. ' : ''}${esc(a1.summary)}${off ? '' : ' The other carrier checks were not run: there are no load documents to compare with.'}</span></div>
        ${!off && ref && ref.evidence ? `<div class="links"><button class="btn btn-sm" type="button" data-show-field="loadRef">${icon('doc', 'icon-sm')} Show the load / BOL number on the document</button></div>` : ''}`);
    }

    const l = la.load;
    const rc = l.rateConfirmation || null;
    const bol = l.bol || null;
    const pod = l.pod && l.pod.status !== 'missing' ? l.pod : null;
    const ra = la.rateConfirmation || null;
    const ba = la.bol || null;
    const flagged = ids.filter((id) => outcomeOf(id) === 'review');
    const quiet = ids.filter((id) => ['info', 'not_evaluated'].includes(outcomeOf(id))).map((id) => cs[id].summary);
    const summary = flagged.length
      ? `${flagged.length} carrier check${flagged.length === 1 ? ' needs' : 's need'} review for load ${l.loadRef}: ${flagged.map((id) => cs[id].flagLabel || cs[id].title.toLowerCase()).join('; ')}.`
      : `No carrier audit problems for load ${l.loadRef}.${quiet.length ? ` ${quiet.join(' ')}` : ''}`;

    const panel = (title, number, id, rows, missing) => `<article class="aud-doc ${outcomeOf(id) === 'review' ? 'is-review' : ''}" aria-label="${esc(title)}">
        <header><h4>${esc(title)}</h4>${number ? `<span class="mono">${esc(number)}</span>` : ''}${checkPill(outcomeOf(id))}</header>
        ${missing ? `<div class="aud-missing">${icon('warn', 'icon-sm')}<span>${esc(missing)}</span></div>` : `<dl class="kv">${rows.filter(Boolean).map(([k, val]) => `<dt>${esc(k)}</dt><dd>${val}</dd>`).join('')}</dl>`}
      </article>`;
    const onSite = (t) => (t && t.arrived && t.departed ? `${esc(hm(t.arrived))} to ${esc(hm(t.departed))}<span class="sub">${esc(dur(mins(t.arrived, t.departed)))} on site</span>` : '<span class="muted">Not recorded</span>');

    const rcRows = rc
      ? [
          ['Status', rc.status === 'signed' ? `Signed ${esc(mdY(rc.signedAt))}<span class="sub">${esc(rc.signedBy || '')}</span>` : `<span class="aud-bad">Not signed (${esc(rc.status)})</span>`],
          ['Agreed linehaul', esc(money(Math.round(rc.linehaul * 100)))],
          ra ? ['Billed linehaul', `${esc(money(ra.haulCents))}${srcChip('invoice')}`] : null,
          ra && ra.overCents > 0 ? ['Above agreed', `<span class="${ra.outcome === 'review' ? 'aud-bad' : ''}">${esc(money(ra.overCents))}</span>${ra.fuelImpactCents ? `<span class="sub">+ ${esc(money(ra.fuelImpactCents))} fuel billed on top of it</span>` : ''}`] : null,
          ra && ra.overCents < 0 ? ['Below agreed', `${esc(money(-ra.overCents))}<span class="sub">billing under the agreed rate is allowed</span>`] : null,
          ['Fuel basis', esc(rc.fuel ? (rc.fuel.basis === 'fsc_table' ? rc.fuel.text || 'Carrier FSC table' : `Flat ${money(Math.round((rc.fuel.amount || 0) * 100))}`) : 'Not stated')],
          rc.accessorials && rc.accessorials.detention ? ['Detention free time', `${esc(String(rc.accessorials.detention.freeHours))} h`] : null,
          rc.note ? ['Note', `<span style="font-weight:500">${esc(rc.note)}</span>`] : null,
        ]
      : [];
    const pf = run.extraction && run.extraction.fields && run.extraction.fields.pickupDate;
    const bolRows = bol
      ? [
          ['Ship date', esc(mdY(bol.shipDate))],
          ['Pickup on invoice', ba && ba.pickupDate ? `<span class="${ba.match === false ? 'aud-bad' : ''}">${esc(mdY(ba.pickupDate))}</span>${srcChip('invoice')}` : `<span class="muted">${pf && pf.status === 'uncertain' ? 'Printed but unclear' : 'Not printed'}</span>${srcChip('invoice')}`],
          ba && ba.fuel ? ['Fuel at the BOL week', `${esc(rate(ba.fuel.tableBp))} = ${esc(money(ba.fuel.tableCents))}<span class="sub ${ba.fuel.diffCents > 0 ? 'aud-bad' : ''}">${ba.fuel.diffCents > 0 ? `${esc(money(ba.fuel.diffCents))} less than billed` : ba.fuel.diffCents < 0 ? `${esc(money(-ba.fuel.diffCents))} more than billed` : 'the same as billed'}</span><span class="sub">EIA diesel, week of ${esc(mdY(ba.fuel.week))}: $${esc(ba.fuel.price.toFixed(3))}/gal${srcChip('reference')}</span>`] : null,
          ['Route', `${esc(bol.shipper)}<span class="sub">to ${esc(bol.consignee)}</span>`],
          ['Freight', `${esc(String(bol.pieces))} ${esc(bol.packaging)}${bol.weightLb ? ` · ${esc(Number(bol.weightLb).toLocaleString('en-US'))} lb` : ''}`],
          ['At the shipper', onSite(bol.pickup)],
          l.chassis ? ['Chassis gate', `out ${esc(dt(l.chassis.outGate))}<span class="sub">in ${esc(dt(l.chassis.inGate))}</span>`] : null,
          ['Noted on the BOL', bol.notedAccessorials && bol.notedAccessorials.length ? esc(bol.notedAccessorials.join(', ')) : '<span class="muted">No accessorials noted</span>'],
        ]
      : [];
    const short4 = pod && bol && pod.piecesDelivered != null && pod.piecesDelivered < bol.pieces;
    const podRows = pod
      ? [
          ['Status', pod.status === 'signed' ? `Signed by ${esc(pod.receivedBy)}<span class="sub">${esc(dt(pod.deliveredAt))}</span>` : `<span class="aud-bad">Not signed (${esc(pod.status)})</span>`],
          ['Delivered', `<span class="${short4 ? 'aud-bad' : ''}">${esc(String(pod.piecesDelivered ?? '—'))} of ${esc(String(bol ? bol.pieces : '—'))} ${esc(bol ? bol.packaging : '')}</span>`],
          ['At the receiver', onSite(pod.delivery)],
          ['Exceptions', pod.exceptions && pod.exceptions.length ? pod.exceptions.map((e) => `<span class="aud-bad">${esc(e)}</span>`).join('<br>') : '<span class="muted">None</span>'],
        ]
      : [];

    const proofs = la.accessorials || [];
    const proofHtml = proofs.length
      ? `<div class="aud-proofs">
          <h4 class="aud-sub">Accessorial proof ${srcChip('documents')}<span class="muted" style="font-weight:500">each charge against the facility times and records of the load</span></h4>
          ${proofs.map(proofBlock).join('')}
          ${la.unsupportedCents ? `<p class="aud-total">${icon('warn', 'icon-sm')} <strong>${esc(money(la.unsupportedCents))}</strong> of accessorial charges is not supported by the load documents.</p>` : ''}
        </div>`
      : '';

    return wrap(`<div class="notice ${flagged.length ? 'notice-warn' : 'notice-info'}">${icon(flagged.length ? 'warn' : 'check')}<span>${esc(summary)}</span></div>
      <div class="aud-load">Load <span class="mono">${esc(l.loadRef)}</span> · ${esc(l.mode || '')} · ${esc(l.poNumber || '')} <span class="muted">· record in the sample TMS</span></div>
      <div class="aud-docs">
        ${panel('Rate confirmation', rc && rc.number, 'AUD-02', rcRows, rc ? null : `No rate confirmation is on file for load ${l.loadRef}.`)}
        ${panel('Bill of lading', bol && bol.number, 'AUD-03', bolRows, bol ? null : `No bill of lading is on file for load ${l.loadRef}.`)}
        ${panel('Proof of delivery', null, 'AUD-04', podRows, pod ? null : `No proof of delivery is on file for load ${l.loadRef}: delivery is not confirmed.`)}
      </div>
      ${proofHtml}`);
  }

  /** One accessorial line against its proof; detention gets a facility-time bar. */
  function proofBlock(p) {
    const unit = p.unit ? ` ${p.unit}` : '';
    const documented = p.dwellMin != null || p.outGate || p.documentedQty ? `${qty(p.documentedQty)}${unit}` : 'none';
    return `<div class="aud-proof ${p.supported ? '' : 'is-review'}">
      <div class="aud-proof-head"><span class="mono muted">Line ${esc(String(p.lineNo))}</span><strong>${esc(p.label || p.category)}</strong><span class="muted">${esc(p.description || '')}</span>${checkPill(p.supported ? 'pass' : 'review')}</div>
      ${p.category === 'detention' && p.dwellMin != null ? dwellBar(p) : ''}
      <div class="aud-proof-nums">
        <span>Billed ${srcChip('invoice')} <strong>${esc(`${qty(p.billedQty ?? 1)}${unit}`)}</strong> × ${esc(money(p.rateCents))} = <strong>${esc(money(p.amountCents))}</strong></span>
        <span>Documented ${srcChip('documents')} <strong>${esc(documented)}</strong></span>
        ${p.supported ? '' : `<span>Not supported ${srcChip('calculation')} <strong class="aud-bad">${esc(money(p.unsupportedCents))}</strong></span>`}
      </div>
      <p class="aud-evidence">${esc(p.evidence)}</p>
    </div>`;
  }

  /** Time on site as a bar: free time, billable time the documents support, and anything billed beyond it. */
  function dwellBar(p) {
    const free = p.freeHours * 60;
    const docEnd = free + p.documentedQty * 60;
    const billedEnd = free + (p.billedQty ?? 0) * 60;
    const max = Math.max(p.dwellMin, docEnd, billedEnd, 1) * 1.04;
    const pc = (m) => Math.max(0, Math.min(100, (m / max) * 100));
    const seg = (a, b, cls) => (b > a ? `<div class="seg ${cls}" style="left:${pc(a).toFixed(2)}%;width:${(pc(b) - pc(a)).toFixed(2)}%"></div>` : '');
    const covered = Math.min(docEnd, billedEnd);
    const dep = pc(p.dwellMin);
    const align = dep > 72 ? 'right' : dep < 32 ? 'left' : 'center';
    const beyondH = (billedEnd - docEnd) / 60;
    return `<div>
      <div class="dwell" role="img" aria-label="${esc(`At the ${p.where}: ${dur(p.dwellMin)} on site, ${p.freeHours} h free, ${qty(p.documentedQty)} h billable on the ${p.doc}, ${qty(p.billedQty)} h billed`)}">
        <div class="dwell-track">
          ${seg(0, free, 'seg-free')}
          ${seg(free, covered, 'seg-doc')}
          ${seg(covered, docEnd, 'seg-doc-unbilled')}
          ${seg(docEnd, billedEnd, 'seg-beyond')}
        </div>
        <span class="dwell-start">arrived ${esc(hm(p.arrived))}</span>
        <div class="mk mk-${align}" style="left:${dep.toFixed(2)}%"><span>departed ${esc(hm(p.departed))} · ${esc(dur(p.dwellMin))} on site</span></div>
      </div>
      <div class="dwell-legend">
        <span><i class="sw sw-free"></i>${esc(String(p.freeHours))} h free time</span>
        <span><i class="sw sw-doc"></i>${esc(qty(p.documentedQty))} h billable on the ${esc(p.doc)} (rounded up to ${esc(String(p.roundingMin))} min)</span>
        ${docEnd > billedEnd ? `<span><i class="sw sw-doc-unbilled"></i>${esc(qty((docEnd - billedEnd) / 60))} h documented, not billed</span>` : ''}
        ${beyondH > 0 ? `<span><i class="sw sw-beyond"></i>${esc(qty(beyondH))} h billed beyond the documents</span>` : ''}
      </div>
    </div>`;
  }

  // --- cumulative PO balance (BAL-01) -------------------------------------------------------------
  function poBalanceCard() {
    const bal = run.checks.find((c) => c.id === 'BAL-01');
    const snap = run.matches.poBalance;
    const head = (pill) => `<div class="card-head"><h3>PO balance across runs</h3><span class="cat-chip mono">BAL-01</span>${pill || ''}<span class="spacer"></span>${snap ? scopeChip(snap.scope, snap.scopeLabel) : ''}</div>`;
    let body;
    if (snap) {
      body = `${balanceBody(snap, { live: false, check: bal })}
        <div class="bal-live">
          <button class="btn btn-sm" type="button" id="bal-live-btn">${icon('reset', 'icon-sm')} Show the PO position now</button>
          <span class="muted" style="font-size:12.5px">The figures above are the snapshot used for this decision. Later approvals or rejections on the same PO change the position.</span>
          <div id="bal-live-host"></div>
        </div>`;
    } else if (bal) {
      body = `<div class="notice notice-warn">${icon('info')}<span>Not evaluated. ${esc(bal.summary)}</span></div>
        ${bal.links && bal.links.length ? `<div class="links" style="margin-top:10px">${bal.links.map((l) => `<a href="#/run/${esc(l.runId)}">${icon('external', 'icon-sm')} Open ${esc(l.label)}</a>`).join('')}</div>` : ''}`;
    } else if (run.matches.po) {
      body = `<div class="notice notice-info">${icon('info')}<span>This run was decided before the cumulative PO balance rule existed, so BAL-01 is not part of its decision. The position below is <strong>computed now</strong> from the current history, for reference only.</span></div><div id="bal-live-host" data-auto="1"></div>`;
    } else {
      body = `<div class="notice notice-warn">${icon('warn')}<span>No confident PO match, so no PO balance is worked out. A balance is never computed for a guessed PO.</span></div>`;
    }
    return `<section class="card bal-card" style="margin-top:14px" aria-label="PO balance across runs">
      ${head(bal ? checkPill(bal.outcome) : '')}
      <div class="card-pad" style="display:grid;gap:16px">${body}${accessorialSection()}</div>
    </section>`;
  }

  function scopeChip(scope, label) {
    const main = scope === 'main';
    return `<span class="scope-chip ${main ? '' : 'scope-session'}" title="Runs counted: ${esc(label)}">${icon(main ? 'doc' : 'shield', 'icon-sm')} ${main ? 'Main history' : esc(label.replace(/ \(isolated\)$/, ''))}</span>`;
  }

  function entryRow(e, sign) {
    const by = e.by ? ` by ${esc(e.by)}` : '';
    const cand = e.link === 'candidate' ? ' · <span class="diff-pos">possible PO, not confirmed</span>' : '';
    return `<tr class="bal-sub"><td><a class="mono" href="#/run/${esc(e.runId)}">${esc(e.runId)}</a> · ${e.invoiceNumber ? `<span class="mono">${esc(e.invoiceNumber)}</span>` : '<span class="muted">invoice # unclear</span>'} · ${esc(e.statusLabel)}${by}${cand}</td><td>${srcChip('history')}</td><td class="num">${e.amount == null ? '<span class="diff-pos">amount unknown</span>' : esc(sign + money(e.amount))}</td></tr>`;
  }

  function balanceBody(p, { live, check }) {
    const over = p.remainingAfter < 0;
    const scaleMax = Math.max(p.limit, p.afterApproved + (p.pendingTotal || 0), p.authorized, 1) * 1.06;
    const w = (x) => `${Math.max(0, Math.min(100, (x / scaleMax) * 100)).toFixed(2)}%`;
    const tone = p.outcome === 'review' ? 'notice-warn' : p.outcome === 'pass' ? 'notice-info' : 'notice-info';
    const curBad = p.afterApproved > p.limit;
    const remainLabel = (x) => (x < 0 ? `over by ${money(-x)}` : money(x));
    return `
      ${live ? '' : `<div class="notice ${tone}">${icon(p.outcome === 'review' ? 'warn' : 'info')}<span>${esc(p.summary || (check && check.summary) || '')}</span></div>`}
      <div class="bal-bar-wrap">
        <div class="bal-bar" role="img" aria-label="${esc(`Approved earlier ${money(p.approvedTotal)}, this invoice ${money(p.current)}, pending ${money(p.pendingTotal || 0)}, against ${money(p.authorized)} authorized`)}">
          <span class="seg seg-approved" style="left:0;width:${w(p.approvedTotal)}"></span>
          <span class="seg ${curBad ? 'seg-over' : 'seg-current'}" style="left:${w(p.approvedTotal)};width:${w(p.current)}"></span>
          ${p.pendingTotal ? `<span class="seg seg-pending" style="left:${w(p.afterApproved)};width:${w(p.pendingTotal)}"></span>` : ''}
          <span class="mk mk-po" style="left:${w(p.authorized)}"><span>PO ${esc(money(p.authorized))}</span></span>
          ${p.toleranceApplied && p.allowance ? `<span class="mk mk-limit" style="left:${w(p.limit)}"><span>Limit ${esc(money(p.limit))}</span></span>` : ''}
        </div>
        <div class="legend bal-legend">
          <span><i class="sw sw-approved"></i>Approved earlier ${esc(money(p.approvedTotal))}</span>
          <span><i class="sw ${curBad ? 'sw-over' : 'sw-current'}"></i>This invoice ${esc(money(p.current))}</span>
          <span><i class="sw sw-pending"></i>Pending exposure ${esc(money(p.pendingTotal || 0))}</span>
        </div>
      </div>
      <div class="table-wrap"><table class="table table-compact bal-table">
        <thead><tr><th>Step</th><th>Source</th><th class="num">Amount</th></tr></thead>
        <tbody>
          <tr><td><strong>Original PO amount</strong><span class="sub">${esc(p.poNumber)}${p.lane ? ` · ${esc(p.lane)}` : ''}</span></td><td>${srcChip('database')}</td><td class="num"><strong>${esc(money(p.authorized))}</strong></td></tr>
          <tr><td><strong>${live ? 'Other approved PO-covered charges' : 'Earlier approved PO-covered charges'}</strong><span class="sub">${p.consumed.length ? `${p.consumed.length} run${p.consumed.length === 1 ? '' : 's'} on this PO in ${esc(p.scopeLabel)}` : `none yet in ${esc(p.scopeLabel)}`}</span></td><td>${srcChip('history')}</td><td class="num">${p.approvedTotal ? esc('−' + money(p.approvedTotal)) : esc(money(0))}</td></tr>
          ${p.consumed.map((e) => entryRow(e, '')).join('')}
          <tr class="bal-key"><td><strong>${live ? 'Remaining balance without this invoice' : 'Remaining balance before this invoice'}</strong></td><td>${srcChip('calculation')}</td><td class="num ${p.remainingBefore < 0 ? 'diff-pos' : ''}"><strong>${esc(remainLabel(p.remainingBefore))}</strong></td></tr>
          <tr><td><strong>Pending exposure</strong><span class="sub">runs on this PO not yet approved or rejected; shown, not subtracted</span></td><td>${srcChip('history')}</td><td class="num">${p.pending.length ? esc(money(p.pendingTotal)) + (p.pendingUnknown ? ' + unknown' : '') : 'None'}</td></tr>
          ${p.pending.map((e) => entryRow(e, '')).join('')}
          <tr><td><strong>This invoice's PO-covered charges</strong>${live && p.currentUnknown ? '<span class="sub diff-pos">no PO-covered amount could be read</span>' : ''}</td><td>${srcChip('calculation')}</td><td class="num"><strong>${esc('−' + money(p.current))}</strong></td></tr>
          ${(p.currentLines || []).map((l) => `<tr class="bal-sub"><td>${esc(l.label)}</td><td>${srcChip('invoice')}</td><td class="num">${esc(money(l.amount))}</td></tr>`).join('')}
          <tr class="bal-key"><td><strong>${over ? (live ? 'Overage with this invoice' : 'Overage after this invoice') : live ? 'Remaining balance with this invoice' : 'Remaining balance after this invoice'}</strong></td><td>${srcChip('calculation')}</td><td class="num ${over ? 'diff-pos' : 'diff-neg'}"><strong>${over ? esc(money(p.overPo) + ' over') : esc(money(p.remainingAfter))}</strong></td></tr>
          <tr><td><strong>Tolerance on the cumulative total</strong><span class="sub">${p.toleranceApplied ? `${esc(p.allowanceText)}; applied once to the PO, not per invoice` : 'turned off in the rules: the limit is the PO amount'}</span></td><td>${srcChip('rules')}</td><td class="num">${p.toleranceApplied ? esc('+' + money(p.allowance)) : esc(money(0))}<span class="sub">limit ${esc(money(p.limit))}</span></td></tr>
          <tr class="bal-key"><td><strong>Result</strong><span class="sub">${esc(resultText(p))}</span></td><td>${srcChip('calculation')}</td><td class="num">${checkPill(p.outcome)}</td></tr>
        </tbody>
      </table></div>
      ${p.notCounted && p.notCounted.length ? `<div class="bal-notcounted"><strong>Not counted:</strong> ${p.notCounted.map((e) => `<a class="mono" href="#/run/${esc(e.runId)}">${esc(e.runId)}</a> <span class="muted">(${esc(e.note || e.statusLabel)})</span>`).join(' · ')}</div>` : ''}
      ${!live && check && check.calculation ? `<details class="bal-calc"><summary>Calculation</summary><pre class="calc">${check.calculation.map((l) => colorCalc(l)).join('\n')}</pre></details>` : ''}`;
  }

  function resultText(p) {
    const r = p.reason;
    if (r === 'no_other_runs') return 'No other invoices on this PO yet, so AMT-05 covers the comparison with the full PO.';
    if (r === 'single_over') return 'Only invoice on this PO and over it on its own: AMT-05 already flags that, so BAL-01 adds no second flag.';
    if (r === 'approved_unknown') return 'An approved run on this PO has no readable PO-covered amount, so the balance cannot be worked out.';
    if (r === 'overage') return `${money(p.afterApproved)} > limit ${money(p.limit)}: over by ${money(p.overLimit)}.`;
    if (r === 'pending_unknown') return 'A pending run on this PO has no readable amount, so the balance is ambiguous.';
    if (r === 'pending_overcommit') return `Fits on its own, but with pending exposure ${money(p.withPending)} > limit ${money(p.limit)}.`;
    if (r === 'within_with_pending') return `${money(p.withPending)} including pending ≤ limit ${money(p.limit)}.`;
    return `${money(p.afterApproved)} ≤ limit ${money(p.limit)}.`;
  }

  function accessorialSection() {
    const accLines = (run.lineItems || []).filter((l) => l.kind === 'accessorial' && !l.comparedToPo);
    const poListed = (run.lineItems || []).filter((l) => l.coverage === 'po_line');
    if (!accLines.length && !poListed.length) return '';
    const acc1 = run.checks.find((c) => c.id === 'ACC-01');
    const acc2 = run.checks.find((c) => c.id === 'ACC-02');
    const vendor = run.matches.vendor;
    const verdict = (l) => {
      const line = acc1 && acc1.calculation ? acc1.calculation.find((x) => x.startsWith(`Line ${l.lineNo} `)) : null;
      if (!line) return acc1 ? checkPill(acc1.outcome) : '';
      return line.includes('✓') ? checkPill('pass') : checkPill('review');
    };
    return `<div class="bal-acc">
      <h4>Accessorials ${srcChip('database')} <span class="muted" style="font-weight:500">checked against the vendor contract, not the PO balance</span></h4>
      ${
        accLines.length
          ? `<div class="table-wrap"><table class="table table-compact">
        <thead><tr><th>Line</th><th class="num">Billed ${srcChip('invoice')}</th><th>Contract ${srcChip('database')}</th><th>ACC-01</th></tr></thead>
        <tbody>${accLines
          .map((l) => {
            const sch = vendor && vendor.accessorialSchedule ? vendor.accessorialSchedule[l.category] : null;
            return `<tr><td>${esc(l.categoryLabel)}<span class="sub">${esc(l.description || '')}</span></td><td class="num">${esc(qty(l.qty))} × ${esc(money(l.rate))} = <strong>${esc(money(l.amount))}</strong></td><td>${sch ? `${esc(money(Math.round(sch.rate * 100)))}/${esc(sch.unit)}, max ${esc(sch.maxQty ?? '—')}${sch.note ? `<span class="sub">${esc(sch.note)}</span>` : ''}` : vendor ? '<span class="diff-pos">not on the schedule</span>' : '<span class="muted">vendor not verified</span>'}</td><td>${verdict(l)}</td></tr>`;
          })
          .join('')}</tbody></table></div>`
          : ''
      }
      ${acc2 && acc2.outcome !== 'not_evaluated' ? `<p class="muted" style="font-size:13px;margin-top:8px"><span class="mono">ACC-02</span> ${checkPill(acc2.outcome)} ${esc(acc2.summary)}</p>` : ''}
      ${poListed.length ? `<p class="muted" style="font-size:13px;margin-top:8px">${poListed.map((l) => esc(l.categoryLabel)).join(', ')} ${poListed.length === 1 ? 'is' : 'are'} listed on the PO, so ${poListed.length === 1 ? 'it counts' : 'they count'} toward the PO balance above.</p>` : ''}
    </div>`;
  }

  async function loadLivePosition(target) {
    target.innerHTML = '<div class="muted" style="font-size:13px;margin-top:10px"><span class="spinner"></span> Computing from the current history…</div>';
    try {
      const res = await API.getPoPosition(run.id);
      if (!res.position) {
        target.innerHTML = `<div class="notice notice-warn" style="margin-top:10px">${icon('warn')}<span>${esc(res.reason || 'No PO position available.')}</span></div>`;
        return;
      }
      const p = res.position;
      target.innerHTML = `<div class="bal-live-box">
        <div class="bal-live-head">${icon('clock', 'icon-sm')} <strong>Position now</strong> · computed ${esc(dateTime(p.computedAt))} from ${esc(p.scopeLabel)} · not part of this run's stored decision</div>
        ${balanceBody(p, { live: true })}
      </div>`;
    } catch (err) {
      target.innerHTML = `<div class="notice notice-bad" style="margin-top:10px">${icon('warn')}<span>${esc(err.message)}</span></div>`;
    }
  }

  function checksSection() {
    return run.stages
      .filter((s) => s.key !== 'decision')
      .map((s) => {
        const checks = run.checks.filter((c) => c.stage === s.key);
        return `<section class="card checks-group" aria-label="${esc(s.label)}">
          <header><h3>${esc(s.label)}</h3>${stagePill(s.status)}<span class="muted" style="font-size:13px;margin-left:auto">${checks.length} check${checks.length === 1 ? '' : 's'}</span></header>
          ${checks.length ? checks.map(checkRow).join('') : `<div class="card-pad muted" style="font-size:14px">${esc(s.summary || 'No checks ran in this stage.')}</div>`}
        </section>`;
      })
      .join('');
  }

  function checkRow(c) {
    const open = c.outcome === 'review' || c.outcome === 'block';
    return `<details class="check" ${open ? 'open' : ''} data-check="${esc(c.id)}">
      <summary>
        <span>${checkPill(c.outcome)}</span>
        <span class="cid">${esc(c.id)}</span>
        <span><div class="ctitle">${esc(c.title)}</div><div class="csum">${esc(c.summary)}</div></span>
        <span class="chev">${icon('chevron', 'icon-sm')}</span>
      </summary>
      <div class="check-body">
        ${c.rule ? `<div class="rule"><strong>Rule ${esc(c.id)}:</strong> ${esc(c.rule)}</div>` : ''}
        ${
          c.compared && c.compared.length
            ? `<div class="table-wrap"><table class="table table-compact"><thead><tr><th>Value compared</th><th>Value</th><th>Source</th></tr></thead><tbody>${c.compared
                .map((v) => `<tr><td>${esc(v.label)}</td><td><strong style="font-weight:650">${esc(v.value)}</strong></td><td>${srcChip(v.source)}</td></tr>`)
                .join('')}</tbody></table></div>`
            : ''
        }
        ${c.calculation && c.calculation.length ? `<pre class="calc">${c.calculation.map((l) => colorCalc(l)).join('\n')}</pre>` : ''}
        ${
          (c.links && c.links.length) || (c.fields && c.fields.length)
            ? `<div class="links">${(c.links || []).map((l) => `<a href="#/run/${esc(l.runId)}">${icon('external', 'icon-sm')} Open ${c.id === 'BAL-01' ? '' : 'earlier run '}${esc(l.label)}</a>`).join('')}${(c.fields || [])
                .filter((k) => run.extraction && run.extraction.fields[k] && run.extraction.fields[k].evidence)
                .map((k) => `<button class="btn btn-sm" type="button" data-show-field="${esc(k)}">${icon('doc', 'icon-sm')} Show ${esc(run.extraction.fields[k].label.toLowerCase())} on document</button>`)
                .join('')}</div>`
            : ''
        }
      </div>
    </details>`;
  }

  // --- reviewer action ------------------------------------------------------------------------------
  function renderActions() {
    const host = root.querySelector('#action-host');
    if (!host) return;
    const d = run.decision;
    const savedName = localStorage.getItem('ps4-reviewer') || 'Demo reviewer';
    host.innerHTML = `<div class="action-panel">
      <form class="card card-pad form-stack" id="action-form" novalidate>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:14px">System decision ${outcomePill(d.outcome)} <span class="muted">→</span> Current status ${statusPill(run.currentStatus)}</div>
        <fieldset style="border:none;padding:0;margin:0">
          <legend class="sr-only">Choose an action</legend>
          <div class="action-choices">
            ${choice('approve', 'check', 'Approve for payment', 'Demo workflow status only')}
            ${choice('reject', 'block', 'Reject', 'Vendor must re-bill or invoice is invalid')}
            ${choice('request_info', 'question', 'Request more info', 'Ask the vendor or team for documents')}
          </div>
        </fieldset>
        <div id="override" hidden class="notice notice-bad">${icon('warn')}<label class="check-row"><input type="checkbox" id="override-ok" /> <span>The system <strong>blocked</strong> this invoice (${esc(d.blocking.join(', '))}). I confirm I am overriding the block and my reason explains why.</span></label></div>
        <div id="flag-note" hidden class="notice notice-warn">${icon('warn')}<span>The system flagged this invoice for review (${esc(d.reviewing.join(', '))}). Approving records your override next to these flags; the flags stay on record.</span></div>
        <div id="po-effect" hidden class="notice notice-info">${icon('info')}<span id="po-effect-text">Working out the PO effect…</span></div>
        <label class="field">Reviewer name<input class="input" id="reviewer" maxlength="80" value="${esc(savedName)}" autocomplete="name" /></label>
        <label class="field">Reason <span class="muted" style="font-weight:500">(required, saved to the audit trail)</span><textarea class="textarea" id="reason" maxlength="1000" placeholder="${esc(reasonHint(d))}"></textarea></label>
        <div id="form-error" aria-live="assertive"></div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <button class="btn btn-primary" type="submit" id="submit">${icon('check', 'icon-sm')} Record action</button>
          <span class="muted" style="font-size:13px">Approving only changes the status in this demo. No payment is sent.</span>
        </div>
      </form>
      <section class="card" aria-labelledby="log-h">
        <div class="card-head"><h3 id="log-h">Reviewer actions</h3></div>
        <div class="card-pad">
          ${
            run.reviewerActions.length
              ? `<ul class="action-log">${run.reviewerActions
                  .slice()
                  .reverse()
                  .map(
                    (a) => `<li><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><strong>${esc(a.label)}</strong>${a.override ? '<span class="pill pill-review">override</span>' : ''}</div>
                      <div style="margin:4px 0">“${esc(a.reason)}”</div>
                      ${a.previousStatus && a.resultingStatus ? `<div class="act-meta">Status: ${statusPill(a.previousStatus)} → ${statusPill(a.resultingStatus)}</div>` : ''}
                      ${a.flagsPreserved && a.flagsPreserved.length ? `<div class="act-meta">Flags kept on record: ${a.flagsPreserved.map((x) => `<span class="mono">${esc(x)}</span>`).join(', ')}</div>` : ''}
                      ${a.poNote ? `<div class="act-meta">${esc(a.poNote)}</div>` : ''}
                      <div class="who">${icon('user', 'icon-sm')} ${esc(a.reviewer)} · ${esc(dateTime(a.at))}</div></li>`
                  )
                  .join('')}</ul>`
              : '<div class="empty" style="padding:20px"><p>No reviewer actions yet. The system decision stands until a reviewer acts.</p></div>'
          }
        </div>
      </section>
    </div>`;

    const form = host.querySelector('#action-form');
    let selected = null;
    form.querySelectorAll('input[name="action"]').forEach((r) =>
      r.addEventListener('change', () => {
        selected = r.value;
        form.querySelectorAll('.choice').forEach((c) => (c.className = `choice${c.dataset.v === selected ? ` sel-${selected}` : ''}`));
        host.querySelector('#override').hidden = !(selected === 'approve' && d.outcome === 'blocked');
        host.querySelector('#flag-note').hidden = !(selected === 'approve' && d.outcome === 'review');
        const eff = host.querySelector('#po-effect');
        eff.hidden = !(selected === 'approve' && run.matches.po && run.currentStatus !== 'approved');
        if (!eff.hidden && !eff.dataset.loaded) {
          eff.dataset.loaded = '1';
          API.getPoPosition(run.id)
            .then((res) => {
              const p = res.position;
              host.querySelector('#po-effect-text').innerHTML = p
                ? `<strong>If you approve:</strong> ${esc(p.poNumber)} would have ${esc(money(p.afterApproved))} of PO-covered charges approved against ${esc(money(p.authorized))} authorized (${p.remainingAfter < 0 ? `<strong>over by ${esc(money(-p.remainingAfter))}</strong>` : `${esc(money(p.remainingAfter))} remaining`}${p.pendingTotal ? `; ${esc(money(p.pendingTotal))} still pending` : ''}). Computed now from ${esc(p.scopeLabel)}.`
                : esc(res.reason || 'No PO position available.');
            })
            .catch((err) => (host.querySelector('#po-effect-text').textContent = err.message));
        }
      })
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = host.querySelector('#form-error');
      const reviewer = host.querySelector('#reviewer').value.trim();
      const reason = host.querySelector('#reason').value.trim();
      const showErr = (m) => (errBox.innerHTML = `<div class="notice notice-bad">${icon('warn', 'icon-sm')}<span>${esc(m)}</span></div>`);
      if (!selected) return showErr('Choose approve, reject or request more information.');
      if (!reviewer) return showErr('Enter the reviewer name.');
      if (reason.length < 5) return showErr('Give a reason of at least 5 characters. It is saved in the audit trail.');
      const overrideOk = host.querySelector('#override-ok').checked;
      if (selected === 'approve' && d.outcome === 'blocked' && !overrideOk) return showErr('Tick the override confirmation to approve a blocked invoice.');
      const btn = host.querySelector('#submit');
      btn.disabled = true;
      try {
        localStorage.setItem('ps4-reviewer', reviewer);
        run = await API.recordAction(run.id, { action: selected, reason, reviewer, overrideConfirmed: overrideOk });
        toast(`Recorded: ${run.reviewerActions[run.reviewerActions.length - 1].label}.`, 'ok');
        renderHead();
        renderDecision();
        renderActions();
        renderAudit();
        wireScrollButtons(root.querySelector('#decision'));
      } catch (err) {
        showErr(err.message);
        btn.disabled = false;
      }
    });
  }

  function choice(v, ic, title, sub) {
    return `<label class="choice" data-v="${v}"><input type="radio" name="action" value="${v}" /><strong>${icon(ic, 'icon-sm')} ${esc(title)}</strong><span>${esc(sub)}</span></label>`;
  }

  // --- audit -----------------------------------------------------------------------------------------
  function renderAudit() {
    const host = root.querySelector('#audit-host');
    if (!host) return;
    host.innerHTML = `<section class="card"><ol class="timeline">
      ${run.audit
        .map((e) => {
          const human = e.type === 'reviewer_action';
          const dot = human ? 'reviewer' : e.type === 'po_balance' || e.type === 'reference_data' || e.type === 'load_documents' ? { pass: 'pass', review: 'review', info: '' }[e.details && (e.details.outcome || (/FSC-01 (\w+)/.exec(e.message) || [])[1])] || '' : e.type === 'stage' ? e.details.status : e.type === 'decision' ? { approved: 'pass', review: 'review', blocked: 'block' }[e.details.outcome] : e.type === 'error' ? 'error' : '';
          let details = '';
          if (e.type === 'stage' && e.details.checks && e.details.checks.length) {
            details = `<details><summary>${e.details.checks.length} check${e.details.checks.length === 1 ? '' : 's'}: ${Object.entries(e.details.counts)
              .filter(([, n]) => n)
              .map(([k, n]) => `${n} ${CHECK_OUTCOME[k] ? CHECK_OUTCOME[k].label.toLowerCase() : k}`)
              .join(', ')}</summary><ul class="tl-checks">${e.details.checks.map((c) => `<li>${checkPill(c.outcome)} <span class="mono">${esc(c.id)}</span> ${esc(c.title)}</li>`).join('')}</ul></details>`;
          } else if (e.type === 'decision') {
            details = `<details><summary>Decision rule</summary><div style="font-size:13px;margin-top:4px">${esc(e.details.rule)}</div></details>`;
          } else if (e.type === 'po_balance' && e.details) {
            details = `<details><summary>BAL-01 calculation${e.details.runs && e.details.runs.length ? ` · ${e.details.runs.length} other run${e.details.runs.length === 1 ? '' : 's'}` : ''}</summary>${e.details.calculation ? `<pre class="calc" style="margin-top:6px">${e.details.calculation.map((l) => colorCalc(l)).join('\n')}</pre>` : ''}${e.details.runs && e.details.runs.length ? `<div class="links" style="margin-top:6px">${e.details.runs.map((l) => `<a href="#/run/${esc(l.runId)}">${esc(l.label)}</a>`).join('')}</div>` : ''}</details>`;
          } else if (e.type === 'reference_data' && e.details) {
            details = `<details><summary>Public reference data ${srcChip('reference')}</summary><dl class="kv" style="margin-top:6px;font-size:13px">
              <dt>Series</dt><dd class="mono">${esc(e.details.series || '—')}</dd>
              <dt>Week / price</dt><dd>${esc(mdY(e.details.week))} · $${esc(Number(e.details.price).toFixed(3))}/gal</dd>
              <dt>Snapshot</dt><dd>released ${esc(mdY(e.details.releaseDate))}, retrieved ${esc(mdY(e.details.retrievedAt))}</dd>
              <dt>Rates</dt><dd>table ${esc(String(e.details.tableRate))}% · billed ${esc(String(e.details.billedRate))}%</dd>
            </dl>${e.details.url ? `<div class="links" style="margin-top:6px"><a href="${esc(e.details.url)}" target="_blank" rel="noopener noreferrer">${icon('external', 'icon-sm')} EIA source page</a></div>` : ''}</details>`;
          } else if (e.type === 'load_documents' && e.details) {
            const outs = Object.entries(e.details.outcomes || {});
            details = `<details><summary>Carrier audit ${srcChip('documents')}</summary><ul class="tl-checks">${outs.map(([id, o]) => `<li>${checkPill(o)} <span class="mono">${esc(id)}</span></li>`).join('')}</ul>${e.details.unsupportedCents ? `<div style="font-size:13px;margin-top:4px">Accessorials not supported by the documents: <strong>${esc(money(e.details.unsupportedCents))}</strong></div>` : ''}</details>`;
          } else if (e.type === 'received' && e.details && e.details.sha256) {
            details = `<div class="evidence">SHA-256 ${esc(e.details.sha256)}</div>`;
          } else if (human && e.details && e.details.note) {
            details = `<div class="evidence" style="font-family:var(--font)">${esc(e.details.note)}</div>`;
          }
          return `<li class="tl">
            <span class="tl-time">${esc(timeWithMs(e.at))}</span>
            <span class="tl-dot ${esc(dot)}" aria-hidden="true"></span>
            <div><div class="tl-actor ${human ? 'human' : ''}">${human ? `${icon('user', 'icon-sm')} ${esc(e.actor)}` : `${icon('cpu', 'icon-sm')} System`}</div><div class="tl-msg">${esc(e.message)}</div>${details}</div>
          </li>`;
        })
        .join('')}
    </ol></section>`;
  }

  // --- wiring ---------------------------------------------------------------------------------------
  function wireScrollButtons(scope) {
    scope.querySelectorAll('[data-scroll]').forEach((el) =>
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const t = root.querySelector(`#${el.dataset.scroll}`);
        if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
    );
  }

  function wireDetails() {
    wireScrollButtons(root);
    root.querySelectorAll('tr[data-field]').forEach((tr) => {
      const go = () => showField(tr.dataset.field);
      tr.addEventListener('click', go);
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          go();
        }
      });
    });
    root.querySelectorAll('tr[data-line]').forEach((tr) => tr.addEventListener('click', () => showField(`line-${tr.dataset.line}`, true)));
    root.querySelectorAll('[data-show-field]').forEach((b) => b.addEventListener('click', () => showField(b.dataset.showField, true)));
    root.querySelectorAll('[data-goto-check]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = root.querySelector(`details.check[data-check="${b.dataset.gotoCheck}"]`);
        if (!d) return;
        d.open = true;
        d.scrollIntoView({ behavior: 'smooth', block: 'center' });
        d.classList.add('flash');
        setTimeout(() => d.classList.remove('flash'), 1400);
      })
    );
  }

  function showField(key, scrollToViewer = false) {
    root.querySelectorAll('tr[data-field]').forEach((tr) => tr.classList.toggle('active', tr.dataset.field === key));
    if (viewer) viewer.highlight(key);
    const vEl = root.querySelector('.viewer');
    if (vEl && (scrollToViewer || window.innerWidth <= 1100)) {
      const r = vEl.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) vEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  async function mountViewer() {
    const host = root.querySelector('#pdf-host');
    if (!host) return;
    // One entry per located value: a box on a page (PDF, photo, scan) or a reference to EDI segments / statement cells.
    const marks = [];
    if (run.extraction) {
      const kindOf = (f) => (f.status === 'ok' ? 'ok' : f.status === 'uncertain' ? 'uncertain' : 'missing');
      for (const f of Object.values(run.extraction.fields)) {
        if (!f.evidence) continue;
        marks.push({ key: f.key, evidence: f.evidence, kind: kindOf(f), label: `${f.label}${f.status === 'missing' ? ' (blank)' : f.status === 'uncertain' ? ' (uncertain)' : ''}` });
      }
      for (const l of run.lineItems || []) {
        if (l.evidence) marks.push({ key: `line-${l.lineNo}`, evidence: l.evidence, kind: 'line', label: `Line ${l.lineNo}: ${l.categoryLabel}` });
      }
    }
    const onBoxClick = (key) => {
      if (key.startsWith('line-')) {
        const tr = root.querySelector(`tr[data-line="${key.slice(5)}"]`);
        if (tr) tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
        viewer.highlight(key);
        return;
      }
      showField(key);
      const tr = root.querySelector(`tr[data-field="${key}"]`);
      if (tr) tr.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    const boxes = marks.filter((m) => m.evidence.bbox).map((m) => ({ key: m.key, page: m.evidence.page, bbox: m.evidence.bbox, kind: m.kind, label: m.label }));
    const doc = run.extraction && run.extraction.document;
    const format = run.source.format || 'pdf';
    try {
      if (doc && (doc.kind === 'edi' || doc.kind === 'table')) {
        const { createRecordViewer } = await import('../docView.js');
        if (disposed) return;
        const refs = marks.map((m) => ({
          key: m.key,
          kind: m.kind,
          label: m.label,
          segments: m.evidence.segments || (m.evidence.segment != null ? [m.evidence.segment] : []),
          element: m.evidence.element,
          cols: m.evidence.cols || (m.evidence.col ? [m.evidence.col] : []),
        }));
        viewer = createRecordViewer(host, { doc, refs, onBoxClick });
        return;
      }
      if (format === 'edi' || format === 'csv' || format === 'xlsx') {
        host.innerHTML = `<div class="notice notice-warn">${icon('warn')}<span>There is nothing to preview because the file could not be read. Use "Original" to open the file as it was received.</span></div>`;
        return;
      }
      if (format === 'image') {
        const { createImageViewer } = await import('../docView.js');
        if (disposed) return;
        const page = run.extraction && run.extraction.pageSizes && run.extraction.pageSizes[0];
        viewer = await createImageViewer(host, fileUrl(run), { boxes, page, onBoxClick });
      } else {
        const { createPdfViewer } = await import('../pdfView.js');
        if (disposed) return;
        viewer = await createPdfViewer(host, fileUrl(run), { boxes, onBoxClick });
      }
      if (disposed) return viewer.dispose();
      const pager = root.querySelector('#pager');
      const renderPager = () => {
        if (viewer.pageCount > 1) {
          pager.innerHTML = `<button class="btn btn-sm" type="button" id="pp" aria-label="Previous page">‹</button> <span class="muted" style="font-size:13px">Page ${viewer.page} / ${viewer.pageCount}</span> <button class="btn btn-sm" type="button" id="np" aria-label="Next page">›</button>`;
          pager.querySelector('#pp').onclick = () => viewer.setPage(viewer.page - 1).then(renderPager);
          pager.querySelector('#np').onclick = () => viewer.setPage(viewer.page + 1).then(renderPager);
        }
      };
      renderPager();
      const zin = root.querySelector('#zoom-in');
      const zout = root.querySelector('#zoom-out');
      if (zin) zin.onclick = () => viewer.setZoom(viewer.zoom + 0.25);
      if (zout) zout.onclick = () => viewer.setZoom(viewer.zoom - 0.25);
    } catch (err) {
      host.innerHTML = `<div class="notice notice-warn">${icon('warn')}<span>The document preview could not be loaded (${esc(err.message)}). The extracted values and checks are unaffected.</span></div>`;
    }
  }

  // --- lifecycle --------------------------------------------------------------------------------------
  function renderAllDone() {
    renderHead();
    renderStages();
    renderDecision();
    renderDetails();
  }

  renderHead();
  renderStages();
  if (run.status === 'processing') {
    let failures = 0;
    const tick = async () => {
      if (disposed) return;
      try {
        run = await API.getRun(run.id);
        failures = 0;
        setBanner('');
        renderHead();
        renderStages();
        if (run.status !== 'processing') {
          setTimeout(() => {
            if (disposed) return;
            renderDecision();
            renderDetails();
            root.querySelector('#decision').scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 700);
          return;
        }
      } catch (err) {
        failures += 1;
        if (failures > 3) setBanner(err.message);
      }
      poll = setTimeout(tick, failures ? 1500 : 280);
    };
    poll = setTimeout(tick, 250);
  } else {
    renderAllDone();
  }

  return () => {
    disposed = true;
    clearTimeout(poll);
    if (scene) scene.dispose();
    if (viewer) viewer.dispose();
  };
}

// --- helpers -----------------------------------------------------------------------------------------

function stagePill(status) {
  const map = { pass: 'pass', review: 'review', block: 'block', skipped: 'not_evaluated', error: 'block', pending: 'not_evaluated', running: 'info' };
  const label = { pass: 'Passed', review: 'Needs review', block: 'Blocked', skipped: 'Skipped', error: 'Error', pending: 'Pending', running: 'Running' }[status] || status;
  return `<span class="pill pill-${map[status] || 'info'}">${esc(label)}</span>`;
}

function sourceLabel(src) {
  if (src.kind === 'demo') return `Demo scenario: ${src.demoTitle || src.demoId}${src.generated ? ' (generated invoice)' : ''}`;
  if (src.kind === 'seed') return 'Seeded earlier submission';
  return 'Uploaded file';
}

// --- file formats ----------------------------------------------------------------------------------------

/** The file as received. Invoices from one EDI or statement file share the file stored with the first run. */
function fileUrl(run) {
  return `/api/runs/${encodeURIComponent(run.id)}/file`;
}

function formatName(src) {
  const f = src.format || 'pdf';
  if (f === 'image') return src.subtype === 'png' ? 'PNG image' : 'JPEG image';
  return { pdf: 'PDF', edi: 'EDI 210', csv: 'CSV statement', xlsx: 'Excel statement' }[f] || f.toUpperCase();
}

function isRecord(run) {
  const d = run.extraction && run.extraction.document;
  return Boolean(d && (d.kind === 'edi' || d.kind === 'table'));
}

function isOcr(run) {
  return Boolean(run.extraction && run.extraction.ocr);
}

function docIntro(run) {
  const f = run.source.format || 'pdf';
  if (f === 'edi') return 'Click a field to see the EDI segment and element it came from.';
  if (f === 'csv' || f === 'xlsx') return 'Click a field to see the statement cell it came from.';
  if (isOcr(run)) return 'Click a field to see where OCR read it on the image. Every value read by OCR needs a person to confirm it.';
  return 'Click a field to see where it was printed on the invoice.';
}

function viewerTitle(run) {
  const f = run.source.format || 'pdf';
  if (f === 'edi') return 'EDI 210 transaction';
  if (f === 'csv' || f === 'xlsx') return 'Statement row';
  if (f === 'image') return 'Invoice image';
  return isOcr(run) ? 'Scanned invoice' : 'Invoice document';
}

function viewerNote(run) {
  const colours = '<span style="color:#1d4ed8;font-weight:650">blue</span> = confident, <span style="color:#b45309;font-weight:650">amber</span> = uncertain, <span style="color:#b91c1c;font-weight:650">red dashed</span> = value blank';
  if (isRecord(run)) {
    const where = run.extraction.document.kind === 'edi' ? 'segments' : 'cells';
    return `Tags show which ${where} each value was read from: ${colours.replace(/ dashed/, '')}, <span style="color:#0f766e;font-weight:650">teal</span> = charge line. Values are taken as written; nothing is read off a page.`;
  }
  const ocr = isOcr(run) ? ' Values were read from the image by OCR; the box is drawn around the words OCR matched.' : '';
  return `Boxes mark where values were read: ${colours.replace('value blank', 'label printed but value missing')}, <span style="color:#0f766e;font-weight:650">teal</span> = charge line.${ocr}`;
}

/** Where a value was found, in the terms of its format: page, OCR word confidence, EDI segment, or statement cell. */
function evidenceWhere(e, ocr) {
  if (e.segment != null) {
    const segs = e.segments && e.segments.length > 1 ? `segments ${e.segments.join(', ')}` : `segment ${e.segment}`;
    return `${segs} · ${e.element}`;
  }
  if (e.row != null) {
    const cols = e.cols && e.cols.length > 1 ? `cells ${e.cols.map((c) => `${c}${e.row}`).join(', ')}` : `cell ${e.col}${e.row}`;
    return `${cols}${e.header && !(e.cols && e.cols.length > 1) ? ` (${e.header})` : ''}`;
  }
  if (e.ocr) return `p${e.page} · OCR${ocr && ocr.minWordConfidence != null ? ` ${Math.round(ocr.minWordConfidence)}%` : ''}`;
  return `p${e.page}`;
}

function siblingsCard(run) {
  const b = run.source.batch;
  const what = b && b.kind === 'edi' ? 'EDI interchange' : 'statement';
  return `<div class="card card-pad batch-card" style="margin-bottom:12px">
    <div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap"><strong>${icon('layers', 'icon-sm')} ${esc(run.source.fileName)}</strong><span class="muted" style="font-size:13px">This ${what} holds ${b ? b.count : run.siblings.length + 1} invoices. Each one is a separate run with its own checks and decision.</span></div>
    <ul class="batch-list">
      ${[...run.siblings, { id: run.id, current: true, label: b ? b.label : '', invoiceNumber: run.summary.invoiceNumber }]
        .sort((x, y) => x.id.localeCompare(y.id))
        .map((s) =>
          s.current
            ? `<li class="current" aria-current="page"><span class="mono">${esc(s.id)}</span> ${esc(s.label)}${s.invoiceNumber ? ` · ${esc(s.invoiceNumber)}` : ''} <span class="muted">(this run)</span></li>`
            : `<li><a class="mono" href="#/run/${esc(s.id)}">${esc(s.id)}</a> ${esc(s.label)}${s.invoiceNumber ? ` · ${esc(s.invoiceNumber)}` : ''} <span class="muted">· ${esc(s.decision || 'processing')}</span></li>`
        )
        .join('')}
    </ul>
  </div>`;
}

function reasonHint(d) {
  if (d.outcome === 'blocked') return 'e.g. Confirmed with the vendor that HVD-77120 was already paid; this is a resubmission.';
  if (d.outcome === 'review') return 'e.g. Carrier sent a signed rate confirmation for the higher linehaul rate (ref RC-1182).';
  return 'e.g. Spot-checked against the BOL and rate confirmation; OK to release.';
}

function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/** ISO date -> MM/DD/YYYY, as printed on the invoices. */
function mdY(iso) {
  return iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '—';
}

/** Facility times are local and stored without a zone: "2026-11-19T13:35" -> "13:35". */
function hm(iso) {
  return iso ? iso.slice(11, 16) : '—';
}

function dt(iso) {
  return iso ? `${mdY(iso.slice(0, 10))} ${hm(iso)}` : '—';
}

function mins(a, b) {
  return Math.round((Date.parse(`${b}Z`) - Date.parse(`${a}Z`)) / 60000);
}

function dur(min) {
  if (min == null || !Number.isFinite(min)) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
}

/** Basis points -> "9.5%" / "15.13%". */
function rate(bp) {
  if (bp == null || !Number.isFinite(bp)) return '—';
  return `${(bp / 100).toFixed(bp % 10 === 0 ? 1 : 2)}%`;
}

function tableText(t) {
  if (!t) return '—';
  return `${rate(Math.round(t.anchorPct * 100))} at $${t.anchorPrice.toFixed(2)}/gal, ${rate(Math.round(t.stepPct * 100))} per $${t.stepPrice.toFixed(2)} band`;
}

function colorCalc(line) {
  const e = esc(line);
  if (/✗|over tolerance|>\s/.test(line) && !/≤/.test(line)) return `<span class="bad">${e}</span>`;
  if (/✓|within tolerance/.test(line)) return `<span class="ok">${e}</span>`;
  return e;
}
