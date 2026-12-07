// Rules page: the configurable demo rules. Saving creates a new version; existing runs keep the version they used.

import * as API from '../api.js';
import { toast } from '../app.js';
import { dateTime, esc, icon } from '../format.js';

const NUMBER_FIELDS = [
  { key: 'confidenceThreshold', label: 'Extraction confidence threshold', help: 'Values read with lower confidence are marked uncertain and sent to review.', suffix: '%', toUi: (v) => Math.round(v * 100), fromUi: (v) => v / 100, step: 1 },
  { key: 'tolerancePct', label: 'PO tolerance (percent)', help: 'How far above the PO amount the compared charges may go.', suffix: '%', step: 0.1 },
  { key: 'toleranceAbs', label: 'PO tolerance (dollar cap)', help: 'Dollar limit for the same allowance.', suffix: 'USD', step: 1 },
  { key: 'accessorialAutoApproveCap', label: 'Accessorial auto-approval cap', help: 'Accessorials above this total per invoice go to review, even if each is on the contract schedule.', suffix: 'USD', step: 1 },
  { key: 'arithmeticTolerance', label: 'Arithmetic rounding tolerance', help: 'Allowed rounding difference for qty × rate and totals.', suffix: 'USD', step: 0.01 },
];

export async function mount(root) {
  root.innerHTML = '<div class="skeleton" style="height:420px"></div>';
  let data;
  try {
    data = await API.getRules();
  } catch (err) {
    root.innerHTML = `<div class="card empty"><h3>Could not load rules</h3><p>${esc(err.message)}</p></div>`;
    return;
  }
  let rules = data.rules;
  const limits = data.limits;
  const statusTable = data.ledgerStatusTable || [];

  function render() {
    root.innerHTML = `
      <div class="run-head">
        <div>
          <h1>Demo rules</h1>
          <p class="muted" style="margin-top:6px;max-width:820px">These deterministic rules decide every invoice. Changes apply to new runs only. Each run keeps a copy of the rules it used, so earlier decisions stay auditable.</p>
        </div>
        <div class="muted" style="text-align:right;font-size:13.5px"><strong style="color:var(--ink)">Rules v${esc(rules.version)}</strong><br>${rules.updatedAt ? `saved ${esc(dateTime(rules.updatedAt))}` : 'factory defaults'}</div>
      </div>
      <form id="rules-form" novalidate>
        <div class="rules-grid">
          <section class="card">
            <div class="card-head"><h2>Thresholds and tolerances</h2></div>
            ${NUMBER_FIELDS.map((f) => {
              const [min, max] = limits[f.key];
              const toUi = f.toUi || ((v) => v);
              return `<div class="rule-row">
                <div><strong>${esc(f.label)}</strong><div class="help">${esc(f.help)}</div></div>
                <label class="input-affix"><span class="sr-only">${esc(f.label)}</span><input type="number" name="${f.key}" value="${esc(toUi(rules[f.key]))}" min="${toUi(min)}" max="${toUi(max)}" step="${f.step}" required /><span>${esc(f.suffix)}</span></label>
              </div>`;
            }).join('')}
            <div class="rule-row">
              <div><strong>How % and $ combine</strong><div class="help">Allowed amount over the PO = the smaller (stricter) or larger (looser) of the two.</div></div>
              <select class="select" name="toleranceMode"><option value="lesser" ${rules.toleranceMode === 'lesser' ? 'selected' : ''}>Smaller of the two</option><option value="greater" ${rules.toleranceMode === 'greater' ? 'selected' : ''}>Larger of the two</option></select>
            </div>
          </section>
          <section class="card">
            <div class="card-head"><h2>Checks</h2></div>
            ${toggle('flagPossibleDuplicates', 'Flag look-alike invoices', 'Same vendor, date and total but a different invoice number goes to review.')}
            ${toggle('checkRemitTo', 'Compare remit-to address', 'A remit-to address that differs from the vendor master goes to review (payment-redirection fraud check).')}
            ${toggle('ocrEnabled', 'Read photos and scans with OCR', 'JPEG/PNG photos and PDFs that only hold a page image are read with OCR (Tesseract, on this server). Off: such files get no fields and go to review under EXT-01.')}
            ${toggle('ocrRequiresReview', 'Send every OCR-read invoice to review', 'EXT-05: values read from an image always need a person to confirm them, even when every check passes. Off: EXT-05 is recorded as info, and only uncertain values and failed checks send the invoice to review.')}
            <div class="rule-row">
              <div><strong>Invoice against a closed PO</strong><div class="help">What happens when the matched PO is closed.</div></div>
              <select class="select" name="closedPoAction"><option value="review" ${rules.closedPoAction === 'review' ? 'selected' : ''}>Send to review</option><option value="block" ${rules.closedPoAction === 'block' ? 'selected' : ''}>Block</option></select>
            </div>
            <div class="rule-row"><div><strong>Always on</strong><div class="help">Vendor must exist and be Active · exact duplicate (vendor + invoice number, or same file) blocks · PO must match exactly (partial PO numbers are never auto-matched) · line math and totals must add up · unrecognized charges go to review.</div></div><span class="pill pill-info">fixed</span></div>
            <div class="rule-row"><div><strong>Formats</strong><div class="help">PO number <span class="mono">${esc(rules.poNumberPattern)}</span> · Vendor ID <span class="mono">${esc(rules.vendorIdPattern)}</span></div></div><span class="pill pill-info">fixed</span></div>
          </section>
        </div>

        <section class="card" style="margin-top:18px" aria-labelledby="bal-rules-h">
          <div class="card-head"><h2 id="bal-rules-h">Cumulative PO balance</h2><span class="cat-chip mono">BAL-01</span><span class="muted" style="font-size:13.5px">Partial invoices on one PO are added up across runs before approval.</span></div>
          <div class="rules-grid rules-grid-flat">
            <div>
              ${toggle('poBalanceCheck', 'Check the PO balance across runs', "Adds this invoice's PO-covered charges to the PO-covered charges already approved on the same PO. If the total would pass the PO amount (plus tolerance), the invoice goes to review with the overage and the earlier runs. Turning this off records BAL-01 as not evaluated.")}
              ${toggle('poBalanceTolerance', 'Apply the PO tolerance to the cumulative total', 'Uses the same % / $ tolerance as AMT-05, once per PO (not once per invoice). Off: the limit is the exact PO amount.')}
              <div class="rule-row"><div><strong>What counts as PO-covered</strong><div class="help">Charge types switched to "compared to the PO" below (freight and fuel by default), plus any accessorial the matched PO lists as its own line. Other accessorials, such as detention, stay on the vendor-contract checks (ACC-01 / ACC-02) and never use PO balance.</div></div><span class="pill pill-info">fixed</span></div>
              <div class="rule-row"><div><strong>Where runs are counted</strong><div class="help">Uploads, the seeded run and the Duplicate scenario share the main history. Each generated one-click demo runs in its own isolated demo session and is counted only there.</div></div><span class="pill pill-info">fixed</span></div>
            </div>
            <div class="table-wrap"><table class="table table-compact">
              <thead><tr><th>Status of another run on the same PO</th><th>How BAL-01 counts it</th></tr></thead>
              <tbody>${statusTable.map((r) => `<tr><td>${esc(r.status)}</td><td>${esc(r.counts)}</td></tr>`).join('')}
                <tr><td>Reviewer override of a BAL-01 flag</td><td>Allowed with a reason. The flag stays on record; reviewer, reason, time and resulting status go to the audit trail, and the approved amount then uses PO balance.</td></tr>
              </tbody>
            </table></div>
          </div>
        </section>

        <section class="card" style="margin-top:18px" aria-labelledby="fsc-rules-h">
          <div class="card-head"><h2 id="fsc-rules-h">Fuel surcharge vs diesel index</h2><span class="cat-chip mono">FSC-01</span><span class="src src-reference" title="Real public data from the U.S. EIA">Public reference</span><span class="muted" style="font-size:13.5px">Fuel is checked against the vendor's fuel table on the real EIA weekly diesel price.</span></div>
          <div class="rules-grid rules-grid-flat">
            <div>
              ${toggle('fuelSurchargeCheck', 'Check fuel against the EIA diesel index', "Looks up the EIA weekly U.S. No 2 diesel retail price for the pickup week (the Monday on or before the pickup date printed on the invoice), applies the vendor's fuel table and compares the result with the billed fuel ÷ linehaul. Over the table plus tolerance goes to review. Turning this off records FSC-01 as not evaluated; AMT-05 still compares fuel with the PO.")}
              <div class="rule-row">
                <div><strong>Tolerance above the table rate</strong><div class="help">How many percentage points of linehaul the billed fuel rate may exceed the table rate (rounding on carrier invoices). Billing below the table is always allowed.</div></div>
                <label class="input-affix"><span class="sr-only">Fuel tolerance in percentage points</span><input type="number" name="fuelSurchargeTolerancePts" value="${esc(rules.fuelSurchargeTolerancePts ?? 0.25)}" min="${limits.fuelSurchargeTolerancePts ? limits.fuelSurchargeTolerancePts[0] : 0}" max="${limits.fuelSurchargeTolerancePts ? limits.fuelSurchargeTolerancePts[1] : 5}" step="0.05" required /><span>pts</span></label>
              </div>
            </div>
            <div>
              <div class="rule-row"><div><strong>Never guessed</strong><div class="help">No pickup date, an unclear pickup date, no fuel table for the vendor, an unverified vendor, or a week missing from the stored snapshot → FSC-01 is not evaluated, with the reason. The invoice date and neighbouring weeks are never used instead.</div></div><span class="pill pill-info">fixed</span></div>
              <div class="rule-row"><div><strong>Where the prices come from</strong><div class="help">A dated snapshot of the EIA series stored with the app (see Sample data). It is refreshed only when someone runs <span class="mono">npm run refresh-diesel</span>; each run records the week, price and snapshot it used. Vendor fuel tables are fictional.</div></div><span class="pill pill-info">fixed</span></div>
            </div>
          </div>
        </section>

        <section class="card" style="margin-top:18px" aria-labelledby="aud-rules-h">
          <div class="card-head"><h2 id="aud-rules-h">Carrier audit: load documents</h2><span class="cat-chip mono">AUD-01 to 05</span><span class="src src-documents" title="Fictional sample TMS records">Load documents</span><span class="muted" style="font-size:13.5px">The invoice is checked against its load's rate confirmation, bill of lading and proof of delivery.</span></div>
          <div class="rules-grid rules-grid-flat">
            <div>
              ${toggle('carrierAuditCheck', 'Check the invoice against the load documents', "Looks up the invoice's load / BOL number in the sample TMS (same carrier only). AUD-01 documents on file · AUD-02 linehaul not above the signed rate confirmation · AUD-03 pickup date equals the BOL ship date · AUD-04 signed POD with all pieces and no exceptions · AUD-05 every accessorial backed by the documents. Any finding goes to review. Turning this off records AUD-01 to AUD-05 as not evaluated.")}
              <div class="rule-row">
                <div><strong>Detention rounding</strong><div class="help">Billable detention = time on site from the BOL (shipper) or POD (receiver) minus the free time, rounded up to this many minutes. The detention line must say which facility.</div></div>
                <label class="input-affix"><span class="sr-only">Detention rounding in minutes</span><input type="number" name="detentionRoundingMinutes" value="${esc(rules.detentionRoundingMinutes ?? 15)}" min="${limits.detentionRoundingMinutes ? limits.detentionRoundingMinutes[0] : 1}" max="${limits.detentionRoundingMinutes ? limits.detentionRoundingMinutes[1] : 60}" step="1" required /><span>min</span></label>
              </div>
            </div>
            <div>
              <div class="rule-row"><div><strong>Never guessed</strong><div class="help">No load number, an unclear one, a load that is not in the TMS or belongs to another carrier, an unsigned rate confirmation or POD, or a missing document → review, with the reason. The rest of the audit is not evaluated rather than filled in.</div></div><span class="pill pill-info">fixed</span></div>
              <div class="rule-row"><div><strong>What backs each accessorial</strong><div class="help">Detention: facility arrival / departure times · chassis: terminal out-gate and in-gate (calendar days) · liftgate: a note on the BOL · lumper: a receipt. Any other accessorial has no supporting record, so it goes to review. ACC-01 still checks rates against the contract schedule.</div></div><span class="pill pill-info">fixed</span></div>
              <div class="rule-row"><div><strong>Where the documents come from</strong><div class="help">Fictional load records stored with the app (see Sample data). Each run keeps a copy of the record it used.</div></div><span class="pill pill-info">fixed</span></div>
            </div>
          </div>
        </section>

        <section class="card" style="margin-top:18px">
          <div class="card-head"><h2>Charge types</h2><span class="muted" style="font-size:13.5px">Order matters: the first charge type whose keyword appears in a line description wins.</span></div>
          <div class="table-wrap"><table class="table table-cards">
            <thead><tr><th>Charge type</th><th>Keywords (case-insensitive)</th><th>Compared to the PO amount?</th><th>If not compared</th></tr></thead>
            <tbody>
              ${rules.chargeCategories
                .map(
                  (c) => `<tr>
                <td data-label="Charge type"><strong>${esc(c.label)}</strong><span class="sub mono">${esc(c.key)}</span></td>
                <td class="stack" data-label="Keywords">${c.keywords.map((k) => `<span class="cat-chip" style="margin:0 4px 4px 0">${esc(k)}</span>`).join('')}</td>
                <td data-label="Compared to the PO amount?"><label class="switch" title="Compare ${esc(c.label)} to the PO"><input type="checkbox" data-cat="${esc(c.key)}" ${c.comparedToPo ? 'checked' : ''} /><span></span></label></td>
                <td class="muted stack" data-label="If not compared" style="font-size:13px">Treated as an accessorial: checked against the vendor's contract schedule and the auto-approval cap.</td>
              </tr>`
                )
                .join('')}
              <tr><td data-label="Charge type"><strong>Anything else</strong></td><td class="muted" data-label="Keywords">no keyword matched</td><td data-label="Compared to the PO amount?">—</td><td class="muted stack" data-label="Result" style="font-size:13px">Unrecognized charge → Needs human review.</td></tr>
            </tbody>
          </table></div>
        </section>

        <div class="sticky-save">
          <button class="btn btn-primary" type="submit">${icon('check', 'icon-sm')} Save as v${esc(rules.version + 1)}</button>
          <button class="btn" type="button" id="reset-rules">${icon('reset', 'icon-sm')} Restore defaults</button>
          <span id="rules-error" style="flex:1;min-width:240px"></span>
        </div>
      </form>`;

    const form = root.querySelector('#rules-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = root.querySelector('#rules-error');
      err.innerHTML = '';
      const payload = {};
      for (const f of NUMBER_FIELDS) {
        const raw = form.elements[f.key].value;
        const n = Number(raw);
        if (raw === '' || !Number.isFinite(n)) {
          err.innerHTML = `<div class="notice notice-bad">${icon('warn', 'icon-sm')}<span>${esc(f.label)} must be a number.</span></div>`;
          return;
        }
        payload[f.key] = f.fromUi ? f.fromUi(n) : n;
      }
      payload.toleranceMode = form.elements.toleranceMode.value;
      payload.closedPoAction = form.elements.closedPoAction.value;
      payload.flagPossibleDuplicates = form.elements.flagPossibleDuplicates.checked;
      payload.checkRemitTo = form.elements.checkRemitTo.checked;
      payload.ocrEnabled = form.elements.ocrEnabled.checked;
      payload.ocrRequiresReview = form.elements.ocrRequiresReview.checked;
      payload.poBalanceCheck = form.elements.poBalanceCheck.checked;
      payload.poBalanceTolerance = form.elements.poBalanceTolerance.checked;
      payload.fuelSurchargeCheck = form.elements.fuelSurchargeCheck.checked;
      const fuelTol = Number(form.elements.fuelSurchargeTolerancePts.value);
      if (form.elements.fuelSurchargeTolerancePts.value === '' || !Number.isFinite(fuelTol)) {
        err.innerHTML = `<div class="notice notice-bad">${icon('warn', 'icon-sm')}<span>Fuel tolerance must be a number.</span></div>`;
        return;
      }
      payload.fuelSurchargeTolerancePts = fuelTol;
      payload.carrierAuditCheck = form.elements.carrierAuditCheck.checked;
      const rounding = Number(form.elements.detentionRoundingMinutes.value);
      if (form.elements.detentionRoundingMinutes.value === '' || !Number.isInteger(rounding)) {
        err.innerHTML = `<div class="notice notice-bad">${icon('warn', 'icon-sm')}<span>Detention rounding must be a whole number of minutes.</span></div>`;
        return;
      }
      payload.detentionRoundingMinutes = rounding;
      payload.chargeCategories = [...form.querySelectorAll('[data-cat]')].map((i) => ({ key: i.dataset.cat, comparedToPo: i.checked }));
      try {
        rules = await API.saveRules(payload);
        toast(`Saved rules v${rules.version}. New runs will use them.`, 'ok');
        render();
      } catch (ex) {
        err.innerHTML = `<div class="notice notice-bad">${icon('warn', 'icon-sm')}<span>${esc(ex.message)}</span></div>`;
      }
    });
    root.querySelector('#reset-rules').addEventListener('click', async () => {
      if (!confirm('Restore the default demo rules? This saves them as a new version.')) return;
      try {
        rules = await API.resetRules();
        toast(`Defaults restored as v${rules.version}.`, 'ok');
        render();
      } catch (ex) {
        toast(ex.message, 'error');
      }
    });
  }

  function toggle(key, label, help) {
    return `<div class="rule-row"><div><strong>${esc(label)}</strong><div class="help">${esc(help)}</div></div><label class="switch"><span class="sr-only">${esc(label)}</span><input type="checkbox" name="${key}" ${rules[key] ? 'checked' : ''} /><span></span></label></div>`;
  }

  render();
}
