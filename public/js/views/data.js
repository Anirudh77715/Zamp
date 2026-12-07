// Sample data page: the fictional vendor master, purchase orders and demo invoice files (PDF, photo, scan, EDI, statements).

import * as API from '../api.js';
import { esc, icon, money } from '../format.js';

export async function mount(root) {
  root.innerHTML = '<div class="skeleton" style="height:420px"></div>';
  let ref;
  let meta;
  try {
    [ref, meta] = await Promise.all([API.getReference(), API.getMeta()]);
  } catch (err) {
    root.innerHTML = `<div class="card empty"><h3>Could not load sample data</h3><p>${esc(err.message)}</p></div>`;
    return;
  }
  const c = (d) => money(Math.round(d * 100));
  const vendorName = (id) => (ref.vendors.find((v) => v.vendorId === id) || {}).name || id;
  const positions = Object.fromEntries((ref.poPositions || []).map((p) => [p.poNumber, p]));
  const runLinks = (list) => list.map((r) => `<a class="mono" href="#/run/${esc(r.runId)}">${esc(r.runId)}</a>${r.possible ? ' <span class="muted">possible PO, not confirmed</span>' : ''}`).join(', ');
  const balanceCell = (poNumber) => {
    const p = positions[poNumber];
    if (!p) return '<span class="muted">—</span>';
    const rem = p.remainingBefore;
    return `<strong class="${rem < 0 ? 'diff-pos' : ''}">${rem < 0 ? `over by ${esc(money(-rem))}` : `${esc(money(rem))} left`}</strong>
      <span class="sub">approved ${esc(money(p.approvedTotal))}${p.approvedRuns.length ? ` (${runLinks(p.approvedRuns)})` : ''}</span>
      ${p.pendingRuns.length ? `<span class="sub">pending ${esc(money(p.pendingTotal))} (${runLinks(p.pendingRuns)})</span>` : ''}`;
  };
  const pct = (n) => `${Number(n).toFixed(1)}%`;
  const mdY = (iso) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '—');
  const dieselSection = () => {
    const d = ref.dieselIndex;
    if (!d || !d.weeks || !d.weeks.length) return '';
    const s = d.source;
    const recent = d.weeks.slice(-12).reverse();
    const change = (i) => {
      const prev = d.weeks[d.weeks.length - 2 - i];
      if (!prev) return '';
      const delta = recent[i].price - prev.price;
      return `<span class="${delta > 0 ? 'diff-pos' : delta < 0 ? 'diff-neg' : 'muted'}">${delta > 0 ? '+' : delta < 0 ? '−' : '±'}$${Math.abs(delta).toFixed(3)}</span>`;
    };
    return `<section class="card" aria-labelledby="eia-h">
        <div class="card-head"><h2 id="eia-h">Public reference data: EIA weekly diesel price</h2><span class="src src-reference">Public reference</span><span class="muted" style="font-size:13px">Real data, not fictional. Used by FSC-01.</span></div>
        <div class="card-pad eia-grid">
          <dl class="kv">
            <dt>Series</dt><dd>${esc(s.title)}<span class="mono" style="display:block;font-weight:500;font-size:12.5px;color:var(--muted)">${esc(s.series)}</span></dd>
            <dt>Publisher</dt><dd>${esc(s.publisher || 'U.S. Energy Information Administration')}<span style="display:block;font-weight:500;font-size:12.5px;color:var(--muted)">U.S. government data, public domain</span></dd>
            <dt>Snapshot</dt><dd>${esc(d.weeks.length)} weeks, ${esc(mdY(d.weeks[0].week))} to ${esc(mdY(d.weeks[d.weeks.length - 1].week))}</dd>
            <dt>EIA release</dt><dd>${esc(mdY(s.releaseDate))}${s.nextReleaseDate ? ` <span class="muted" style="font-weight:500">(next release ${esc(mdY(s.nextReleaseDate))})</span>` : ''}</dd>
            <dt>Retrieved</dt><dd>${esc(mdY(s.retrievedAt))}</dd>
            <dt>Source</dt><dd><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">EIA history page ${icon('external', 'icon-sm')}</a></dd>
          </dl>
          <div class="table-wrap"><table class="table table-compact">
            <thead><tr><th>Week of (Monday)</th><th class="num">$/gal</th><th class="num">vs prior week</th></tr></thead>
            <tbody>${recent.map((w, i) => `<tr><td class="mono">${esc(mdY(w.week))}</td><td class="num"><strong>$${esc(w.price.toFixed(3))}</strong></td><td class="num">${change(i)}</td></tr>`).join('')}</tbody>
          </table></div>
          <p class="muted" style="font-size:13px;grid-column:1/-1;margin:0">The app never fetches this while processing an invoice: every run uses this stored snapshot and records the week, price and release date it used, so a decision can be audited later. To pull the latest weeks, run <span class="mono">npm run refresh-diesel</span> and restart the server. The vendor fuel tables that apply these prices are fictional.</p>
        </div>
      </section>`;
  };
  const hm = (iso) => (iso ? iso.slice(11, 16) : '—');
  const onSite = (t) => (t && t.arrived && t.departed ? `${hm(t.arrived)} to ${hm(t.departed)}` : null);
  const loadsSection = () => {
    const loads = ref.loads || [];
    if (!loads.length) return '';
    return `<section class="card" aria-labelledby="loads-h">
        <div class="card-head"><h2 id="loads-h">Load records (fictional TMS)</h2><span class="src src-documents">Load documents</span><span class="muted" style="font-size:13px">Rate confirmation, bill of lading and proof of delivery per load. Used by AUD-01 to AUD-05.</span></div>
        <div class="table-wrap"><table class="table table-cards">
          <thead><tr><th>Load</th><th>Carrier / PO</th><th>Rate confirmation</th><th>Bill of lading</th><th>Proof of delivery</th><th>Accessorial records</th></tr></thead>
          <tbody>
            ${loads
              .map((l) => {
                const rc = l.rateConfirmation;
                const bol = l.bol;
                const pod = l.pod;
                const records = [
                  rc && rc.accessorials && rc.accessorials.detention ? `detention: ${rc.accessorials.detention.freeHours} h free` : null,
                  bol && onSite(bol.pickup) ? `shipper ${onSite(bol.pickup)}` : null,
                  pod && onSite(pod.delivery) ? `receiver ${onSite(pod.delivery)}` : null,
                  l.chassis ? `chassis out ${mdY(l.chassis.outGate.slice(0, 10))} ${hm(l.chassis.outGate)}, in ${mdY(l.chassis.inGate.slice(0, 10))} ${hm(l.chassis.inGate)}` : null,
                  bol && bol.notedAccessorials && bol.notedAccessorials.length ? `BOL notes: ${bol.notedAccessorials.join(', ')}` : null,
                ].filter(Boolean);
                return `<tr>
              <td class="mono" data-label="Load"><strong>${esc(l.loadRef)}</strong><span class="sub" style="font-family:var(--font)">${esc(l.mode || '')}</span></td>
              <td data-label="Carrier / PO">${esc(vendorName(l.vendorId))}<span class="sub">${esc(l.vendorId)} · ${esc(l.poNumber || '—')}</span></td>
              <td data-label="Rate confirmation">${rc ? `<strong>${esc(c(rc.linehaul))}</strong> linehaul<span class="sub">${esc(rc.number)} · ${rc.status === 'signed' ? `signed ${esc(mdY(rc.signedAt))}` : esc(rc.status)}</span>${rc.note ? `<span class="sub">${esc(rc.note)}</span>` : ''}` : '<span class="diff-pos">none on file</span>'}</td>
              <td data-label="Bill of lading">${bol ? `shipped <strong>${esc(mdY(bol.shipDate))}</strong><span class="sub">${esc(bol.number)} · ${esc(String(bol.pieces))} ${esc(bol.packaging)}</span><span class="sub">${esc(bol.shipper)} to ${esc(bol.consignee)}</span>` : '<span class="diff-pos">none on file</span>'}</td>
              <td data-label="Proof of delivery">${pod && pod.status !== 'missing' ? `${pod.status === 'signed' ? `signed by ${esc(pod.receivedBy)}` : `<span class="diff-pos">${esc(pod.status)}</span>`}<span class="sub">${esc(mdY((pod.deliveredAt || '').slice(0, 10)))} · ${esc(String(pod.piecesDelivered ?? '—'))} delivered</span>${(pod.exceptions || []).map((e) => `<span class="sub diff-pos">${esc(e)}</span>`).join('')}` : '<span class="diff-pos">none on file</span>'}</td>
              <td class="stack" data-label="Accessorial records" style="font-size:13px">${records.length ? records.map((r) => `<div>${esc(r)}</div>`).join('') : '<span class="muted">none</span>'}</td>
            </tr>`;
              })
              .join('')}
          </tbody>
        </table></div>
      </section>`;
  };
  const files = (s) => (s.files && s.files.length ? s.files : [s.file]);
  const fileLabel = (name, i, all) => (all.length > 1 ? ` part ${i + 1}` : '');
  // Format of each sample file, from its extension. Statements open in a spreadsheet app, so they only get Download.
  const FORMAT_CHIP = { pdf: 'PDF', jpg: 'Photo (JPEG)', jpeg: 'Photo (JPEG)', png: 'Image (PNG)', edi: 'EDI 210', csv: 'CSV statement', xlsx: 'Excel statement' };
  const extOf = (file) => (String(file).match(/.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  const viewable = (file) => ['pdf', 'jpg', 'jpeg', 'png', 'edi'].includes(extOf(file));
  const formatChip = (s) => {
    const ext = extOf(files(s)[0]);
    const label = s.id === 'scanned-invoice' ? 'Scanned PDF (OCR)' : FORMAT_CHIP[ext] || ext.toUpperCase();
    return `<span class="cat-chip">${esc(label)}</span>`;
  };
  const expectedPill = (s) => {
    const one = (e) => (e === 'approved' ? 'Approve' : e === 'blocked' ? 'Block' : 'Review');
    if (s.format && s.runs && s.runs.length > 1) return `<span class="pill pill-info" title="${esc(s.runs.map((r) => `${r.part}: ${one(r.expected)}`).join(' · '))}">${s.runs.length} invoices</span>`;
    return `<span class="pill pill-${s.expected === 'approved' ? 'approved' : s.expected === 'blocked' ? 'blocked' : 'review'}">${one(s.expected)}</span>`;
  };

  root.innerHTML = `
    <div class="run-head">
      <div>
        <h1>Sample data</h1>
        <p class="muted" style="margin-top:6px;max-width:860px">Everything on this page is <strong>fictional</strong> and exists only for the PS-4 demo. The buyer, <strong>${esc(ref.buyer.name)}</strong>, and every vendor, PO, load record and invoice are invented. The app reads these records from local JSON files and is not connected to any accounting system. The one exception is the <strong>EIA weekly diesel price</strong>, which is real public reference data, stored as a dated snapshot.</p>
      </div>
    </div>
    <div class="data-grid">
      <section class="card">
        <div class="card-head"><h2>Demo invoices</h2><span class="muted" style="font-size:13.5px">PDFs, a phone photo, a scan, an EDI 210 file and CSV / Excel statements. Download any of these to try the upload path, or run them from the dashboard.</span></div>
        <ul class="file-list">
          ${meta.scenarios
            .map(
              (s) => `<li>
            ${expectedPill(s)}
            <div class="grow"><strong>${esc(s.title)}</strong>${s.bonus ? ' <span class="muted">(bonus)</span>' : ''} · ${esc(s.vendor)} ${formatChip(s)}<div class="muted" style="font-size:13.5px">${esc(s.description)}</div>${s.format && s.runs && s.runs.length > 1 ? `<div class="muted" style="font-size:13px">${s.runs.map((r) => esc(`${r.part} → ${r.expected === 'approved' ? 'approve' : r.expected === 'blocked' ? 'block' : 'review'}`)).join(' · ')}</div>` : ''}</div>
            ${files(s)
              .map(
                (file, i, all) => `${viewable(file) ? `<a class="btn btn-sm" href="/demo-invoices/${encodeURIComponent(file)}" target="_blank" rel="noopener">${icon('external', 'icon-sm')} View${fileLabel(file, i, all)}</a>` : ''}
            <a class="btn btn-sm" href="/demo-invoices/${encodeURIComponent(file)}" download>${icon('download', 'icon-sm')} Download${fileLabel(file, i, all)}</a>`
              )
              .join('')}
          </li>`
            )
            .join('')}
          <li>
            <span class="pill pill-info">Seed</span>
            <div class="grow"><strong>${esc(meta.seed.title)}</strong><div class="muted" style="font-size:13.5px">${esc(meta.seed.description)}</div></div>
            <a class="btn btn-sm" href="/demo-invoices/${encodeURIComponent(meta.seed.file)}" target="_blank" rel="noopener">${icon('external', 'icon-sm')} View</a>
          </li>
          ${meta.edgeCases
            .map(
              (e) => `<li>
            <span class="pill pill-not_evaluated">Edge case</span>
            <div class="grow"><strong>${esc(e.title)}</strong><div class="muted" style="font-size:13.5px">${esc(e.description)}</div></div>
            <a class="btn btn-sm" href="/demo-invoices/${encodeURIComponent(e.file)}" download>${icon('download', 'icon-sm')} Download</a>
          </li>`
            )
            .join('')}
        </ul>
      </section>

      <section class="card">
        <div class="card-head"><h2>Vendor master</h2><span class="src src-database">Sample database</span></div>
        <div class="table-wrap"><table class="table table-cards">
          <thead><tr><th>Vendor ID</th><th>Name</th><th>Status</th><th>Terms</th><th>Remit to</th><th>Contract accessorial schedule</th><th>Fuel table (FSC-01)</th></tr></thead>
          <tbody>
            ${ref.vendors
              .map(
                (v) => `<tr>
              <td class="mono" data-label="Vendor ID">${esc(v.vendorId)}</td>
              <td data-label="Name"><strong>${esc(v.name)}</strong><span class="sub">${esc(v.category)}${v.aliases && v.aliases.length ? ` · alias: ${esc(v.aliases.join(', '))}` : ''}</span></td>
              <td data-label="Status"><span class="pill ${v.status === 'Active' ? 'pill-pass' : 'pill-block'}">${esc(v.status)}</span>${v.statusReason ? `<span class="sub">${esc(v.statusReason)}</span>` : ''}</td>
              <td data-label="Terms">${esc(v.paymentTerms)}</td>
              <td data-label="Remit to">${esc(v.remitTo)}</td>
              <td class="stack" data-label="Contract accessorial schedule" style="font-size:13px">${Object.entries(v.accessorialSchedule || {})
                .map(([k, s]) => `<div><strong>${esc(k.replace(/_/g, ' '))}</strong>: ${esc(c(s.rate))}/${esc(s.unit)}, max ${esc(s.maxQty)}${s.note ? ` <span class="muted">(${esc(s.note)})</span>` : ''}</div>`)
                .join('')}</td>
              <td class="stack" data-label="Fuel table (FSC-01)" style="font-size:13px">${v.fuelSurcharge ? `<strong>${esc(pct(v.fuelSurcharge.anchorPct))} at $${esc(v.fuelSurcharge.anchorPrice.toFixed(2))}/gal</strong><span class="sub">${esc(pct(v.fuelSurcharge.stepPct))} per $${esc(v.fuelSurcharge.stepPrice.toFixed(2))} of diesel · % of linehaul</span>` : '<span class="muted">none on file</span>'}</td>
            </tr>`
              )
              .join('')}
          </tbody>
        </table></div>
      </section>

      ${dieselSection()}

      <section class="card">
        <div class="card-head"><h2>Purchase orders</h2><span class="src src-database">Sample database</span><span class="src src-history">Run history</span><span class="muted" style="font-size:13px">Balance = PO-covered charges in the ${esc(ref.poPositionsScope || 'main history')}.</span></div>
        <div class="table-wrap"><table class="table table-cards">
          <thead><tr><th>PO #</th><th>Vendor</th><th>Status</th><th>Lane / load</th><th>Lines</th><th class="num">Authorized</th><th>Balance (main history)</th></tr></thead>
          <tbody>
            ${ref.purchaseOrders
              .map(
                (p) => `<tr>
              <td class="mono" data-label="PO #"><strong>${esc(p.poNumber)}</strong><span class="sub" style="font-family:var(--font)">issued ${esc(p.issueDate)}</span></td>
              <td data-label="Vendor">${esc(vendorName(p.vendorId))}<span class="sub">${esc(p.vendorId)}</span></td>
              <td data-label="Status"><span class="pill ${p.status === 'Open' ? 'pill-pass' : 'pill-not_evaluated'}">${esc(p.status)}</span></td>
              <td data-label="Lane / load">${esc(p.lane)}<span class="sub">load ${esc(p.loadRef)}</span></td>
              <td class="stack" data-label="Lines"><ul class="po-lines">${p.lines.map((l) => `<li>${esc(l.description)}: <strong>${esc(c(l.amount))}</strong></li>`).join('')}</ul></td>
              <td class="num" data-label="Authorized"><strong>${esc(c(p.authorizedTotal))}</strong></td>
              <td class="stack" data-label="Balance (main history)">${balanceCell(p.poNumber)}</td>
            </tr>`
              )
              .join('')}
          </tbody>
        </table></div>
      </section>

      ${loadsSection()}
    </div>`;
}
