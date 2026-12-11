// Deterministic business rules. Each check returns a structured result that shows the rule,
// the values compared (tagged with where each value came from) and the calculation used.
//
// Outcomes: pass | review | block | info | not_evaluated
// Value sources: invoice (extracted) | database (sample records) | calculation (system) | history (earlier runs) | rules (config)

// Core freight charge types. Every other type is an accessorial: it is checked against the vendor's contract
// schedule, unless the rules compare it to the PO or the matched PO lists it explicitly.
const CORE_CATEGORIES = new Set(['base_freight', 'fuel_surcharge']);

import {
  fmtMoney,
  fmtSignedMoney,
  fmtQty,
  levenshtein,
  normalizeAddress,
  normalizeInvoiceNumber,
  normalizePo,
  normalizeVendorName,
} from '../util.js';
import { describePoBalance, evaluatePoBalance, poAllowance } from './ledger.js';
import { describePattern } from './parse.js';

/** "1 line", "2 lines": user-facing counts read naturally. */
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export const v = (label, value, source) => ({ label, value: value == null || value === '' ? '—' : String(value), source });

export function result(o) {
  return {
    id: o.id,
    stage: o.stage,
    title: o.title,
    rule: o.rule,
    outcome: o.outcome,
    summary: o.summary,
    compared: o.compared || [],
    calculation: o.calculation || null,
    links: o.links || [],
    fields: o.fields || [],
    ...(o.flagLabel ? { flagLabel: o.flagLabel } : {}),
  };
}

// --- charge classification -------------------------------------------------------------------

export function classifyLines(lineItems, rules) {
  return lineItems.map((li) => {
    const desc = (li.description || '').toLowerCase();
    let match = null;
    for (const cat of rules.chargeCategories) {
      const kw = cat.keywords.find((k) => desc.includes(k.toLowerCase()));
      if (kw) {
        match = { cat, kw };
        break;
      }
    }
    if (!match) {
      return { ...li, category: 'unclassified', categoryLabel: 'Unrecognized charge', matchedKeyword: null, comparedToPo: false, kind: 'unclassified' };
    }
    return {
      ...li,
      category: match.cat.key,
      categoryLabel: match.cat.label,
      matchedKeyword: match.kw,
      comparedToPo: !!match.cat.comparedToPo,
      kind: match.cat.comparedToPo ? 'po' : 'accessorial',
    };
  });
}

// --- stage: extraction -------------------------------------------------------------------------

/**
 * How the document was read (set by the runner):
 *   ctx.read = { format: 'pdf'|'image'|'edi'|'csv'|'xlsx', method: 'text'|'ocr'|'edi'|'statement', ocr: { words, chars, meanConfidence, minConfidence, source } | null,
 *                part: 'EDI transaction 1 of 2 (control 0001)' | 'statement row 3' | null, ocrSkipped: string | null }
 */
export function extractionChecks(ctx) {
  const { extraction, parsed, rules } = ctx;
  const read = ctx.read || { format: 'pdf', method: 'text', ocr: null };
  const out = [];
  const hasText = extraction.textChars >= 20;
  const structured = read.method === 'edi' || read.method === 'statement';
  const ocrOff = rules.ocrEnabled === false;
  let summary;
  if (structured) summary = `Read ${read.part || 'the record'}: ${extraction.textChars.toLocaleString()} characters of structured data, taken from named ${read.method === 'edi' ? 'segments and elements' : 'columns'} (nothing is searched for in free text).`;
  else if (read.method === 'ocr' && hasText)
    summary = `OCR read ${extraction.textChars.toLocaleString()} characters (${read.ocr.words} words, average word confidence ${read.ocr.meanConfidence}%) from ${read.ocr.source}.`;
  else if (read.method === 'ocr' && read.ocr.noImages) summary = 'The PDF has no text layer and no page image to run OCR on (its content is drawn as shapes), so nothing can be read reliably.';
  else if (read.method === 'ocr') summary = `OCR found only ${extraction.textChars} characters in ${read.ocr.source}. The image may be blank, blurred, too small or sideways, so nothing can be read reliably.`;
  else if (read.format === 'image') summary = `This is a photo or scan, and ${read.ocrSkipped || 'OCR did not run'}, so no text was read.`;
  else if (hasText) summary = `Read ${extraction.textChars.toLocaleString()} characters of text from ${plural(extraction.pagesParsed, 'page')}.`;
  else summary = `Only ${extraction.textChars} characters of text found. The PDF looks scanned or image-only${read.ocrSkipped ? `, and ${read.ocrSkipped}` : ''}, so nothing can be read reliably.`;
  out.push(
    result({
      id: 'EXT-01',
      stage: 'extracted',
      title: 'Document has readable text',
      rule: structured
        ? 'The file must contain the invoice as structured data: an EDI 210 transaction set, or a statement row with values.'
        : `The document must contain machine-readable text (at least 20 characters): the PDF's text layer, or text read by OCR from a photo or scanned page${ocrOff ? ' (OCR is turned off in the rules)' : ''}.`,
      outcome: hasText ? 'pass' : 'review',
      summary,
      compared: [
        v('Characters of text', extraction.textChars, 'calculation'),
        v('Minimum required', 20, 'rules'),
        v('Read with', { text: 'PDF text layer (pdf.js)', ocr: 'OCR (Tesseract, on this server)', edi: 'EDI 210 segments', statement: `${read.format === 'xlsx' ? 'Excel' : 'CSV'} columns`, none: 'Nothing (OCR is off)' }[read.method] || read.method, 'calculation'),
      ],
    })
  );
  if (!hasText) return out;

  const fields = Object.values(parsed.fields);
  const required = fields.filter((f) => f.required);
  const missing = required.filter((f) => f.status === 'missing' || f.status === 'not_found');
  out.push(
    result({
      id: 'EXT-02',
      stage: 'extracted',
      title: 'Required fields are present',
      rule: `These fields must be printed on the invoice: ${required.map((f) => lc(f.label)).join(', ')}.`,
      outcome: missing.length ? 'review' : 'pass',
      summary: missing.length
        ? `Missing: ${missing.map((f) => lc(f.label)).join(', ')}. The system does not fill in missing values.`
        : `All ${required.length} required fields were found.`,
      compared: required.map((f) => v(f.label, f.status === 'missing' ? 'Blank on document' : f.status === 'not_found' ? 'Not found' : f.display, 'invoice')),
      fields: missing.map((f) => f.key),
    })
  );

  const uncertain = fields.filter((f) => f.status === 'uncertain');
  out.push(
    result({
      id: 'EXT-03',
      stage: 'extracted',
      title: 'Extracted values are confident',
      rule: `Every value read from the document must have confidence of at least ${Math.round(rules.confidenceThreshold * 100)}%. Lower-confidence values are sent to a person, not corrected automatically.`,
      outcome: uncertain.length ? 'review' : 'pass',
      summary: uncertain.length
        ? `Uncertain: ${uncertain.map((f) => `${lc(f.label)} ("${f.raw ?? ''}", ${Math.round(f.confidence * 100)}%)`).join('; ')}.`
        : 'All extracted values meet the confidence threshold.',
      compared: [
        v('Threshold', `${Math.round(rules.confidenceThreshold * 100)}%`, 'rules'),
        ...fields.filter((f) => f.value != null || f.status === 'uncertain').map((f) => v(f.label, `${Math.round(f.confidence * 100)}%`, 'calculation')),
      ],
      fields: uncertain.map((f) => f.key),
    })
  );

  const items = ctx.lines;
  const badItems = items.filter((li) => li.amount == null || li.confidence < rules.confidenceThreshold);
  out.push(
    result({
      id: 'EXT-04',
      stage: 'extracted',
      title: 'Line items were read',
      rule: 'At least one charge line with a readable amount must be found in the line-item table.',
      outcome: !items.length || badItems.length ? 'review' : 'pass',
      summary: !items.length
        ? 'No line items could be read from the document.'
        : badItems.length
          ? `${plural(badItems.length, 'line')} could not be read with confidence: ${badItems.map((l) => `line ${l.lineNo} (${l.issues.join(' ')})`).join('; ')}`
          : items.every((li) => li.qty != null && li.rate != null)
            ? `${plural(items.length, 'line item')} read; each has description, quantity, rate and amount.`
            : `${plural(items.length, 'line item')} read; ${plural(items.filter((li) => li.qty == null || li.rate == null).length, 'line gives', 'lines give')} only an amount (no quantity or rate), which is what the document states.`,
      compared: items.map((li) => v(`Line ${li.lineNo}`, `${li.description || '(no description)'}: ${fmtMoney(li.amount)}`, 'invoice')),
    })
  );

  // EXT-05: OCR can misread characters, so values read from an image go to a person by default.
  const ocrFields = read.method === 'ocr' ? fields.filter((f) => f.value != null) : [];
  if (read.method !== 'ocr') {
    out.push(
      result({
        id: 'EXT-05',
        stage: 'extracted',
        title: 'Values read from an image are confirmed by a person',
        rule: `Values read by OCR from a photo or scanned page ${rules.ocrRequiresReview === false ? 'only have to meet the confidence threshold (EXT-03), because the rules no longer send every OCR invoice to review' : 'are always sent to a person to compare with the image before approval'}.`,
        outcome: 'pass',
        summary: structured ? `Nothing was read from an image: every value comes from ${read.method === 'edi' ? 'EDI 210 elements' : 'statement cells'}.` : "Nothing was read from an image: every value comes from the PDF's own text layer.",
        compared: [v('Read with', structured ? (read.method === 'edi' ? 'EDI 210 segments' : 'statement columns') : 'PDF text layer', 'calculation')],
      })
    );
  } else {
    const requires = rules.ocrRequiresReview !== false;
    const low = ocrFields.reduce((m, f) => Math.min(m, f.extra && f.extra.ocr ? f.extra.ocr.minWordConfidence : 100), 100);
    out.push(
      result({
        id: 'EXT-05',
        stage: 'extracted',
        title: 'Values read from an image are confirmed by a person',
        rule: requires
          ? 'Values read by OCR from a photo or scanned page are always sent to a person to compare with the image before approval. OCR can confuse characters such as 0/O, 1/l, 5/S and 8/B.'
          : 'The rules no longer send every OCR invoice to review: OCR values only have to meet the confidence threshold (EXT-03).',
        outcome: requires ? 'review' : 'info',
        summary: requires
          ? `${plural(ocrFields.length, 'value was', 'values were')} read by OCR from ${read.ocr.source} (lowest word confidence ${low}%). A person must compare them with the image; nothing was corrected automatically.`
          : `${plural(ocrFields.length, 'value was', 'values were')} read by OCR (lowest word confidence ${low}%). The rules allow OCR values without a person when they meet the confidence threshold.`,
        compared: [
          v('Values read by OCR', ocrFields.length, 'calculation'),
          v('Average word confidence', `${read.ocr.meanConfidence}%`, 'calculation'),
          v('Lowest word confidence in a value', `${low}%`, 'calculation'),
          v('Person must confirm OCR values', requires ? 'Yes' : 'No', 'rules'),
        ],
        fields: ocrFields.map((f) => f.key),
        ...(requires ? { flagLabel: 'values were read from an image by OCR and need a person to confirm them' } : {}),
      })
    );
  }
  return out;
}

// --- stage: vendor -------------------------------------------------------------------------------

export function vendorChecks(ctx) {
  const { parsed, reference, rules } = ctx;
  const f = parsed.fields;
  const out = [];
  const vendors = reference.vendors;
  let vendor = null;
  let matchedBy = null;

  if (f.vendorId.value && f.vendorId.status === 'ok') {
    vendor = vendors.find((x) => x.vendorId.toUpperCase() === f.vendorId.value.toUpperCase()) || null;
    if (vendor) matchedBy = 'vendor ID';
  }
  if (!vendor && f.vendorName.value) {
    const n = normalizeVendorName(f.vendorName.value);
    const byName = vendors.filter((x) => [x.name, ...(x.aliases || [])].some((nm) => normalizeVendorName(nm) === n));
    if (byName.length === 1) {
      vendor = byName[0];
      matchedBy = 'exact vendor name';
    }
  }

  out.push(
    result({
      id: 'VEN-01',
      stage: 'vendor',
      title: 'Vendor exists in vendor master',
      rule: 'Match on the vendor ID printed on the invoice. If no confident vendor ID is printed, an exact (normalized) name or alias match is allowed. No fuzzy matching.',
      outcome: vendor ? 'pass' : 'review',
      summary: vendor
        ? `Matched ${vendor.name} (${vendor.vendorId}) by ${matchedBy}.`
        : `No vendor record matches vendor ID "${f.vendorId.value ?? '—'}" or name "${f.vendorName.value ?? '—'}".`,
      compared: [
        v('Vendor ID on invoice', f.vendorId.value, 'invoice'),
        v('Vendor name on invoice', f.vendorName.value, 'invoice'),
        v('Vendor master record', vendor ? `${vendor.vendorId} · ${vendor.name}` : 'No match', 'database'),
      ],
      fields: ['vendorId', 'vendorName'],
    })
  );
  if (!vendor) {
    out.push(skip('VEN-02', 'vendor', 'Vendor name matches the vendor record', 'No vendor record to compare against.'));
    out.push(skip('VEN-03', 'vendor', 'Vendor is active', 'No vendor record to compare against.'));
    out.push(skip('VEN-04', 'vendor', 'Remit-to address matches vendor master', 'No vendor record to compare against.'));
    return { checks: out, vendor: null };
  }

  const invName = f.vendorName.value;
  const nameOk = invName && [vendor.name, ...(vendor.aliases || [])].some((nm) => normalizeVendorName(nm) === normalizeVendorName(invName));
  out.push(
    result({
      id: 'VEN-02',
      stage: 'vendor',
      title: 'Vendor name matches the vendor record',
      rule: 'The vendor name on the invoice must equal the vendor master name or a listed alias, ignoring case, punctuation and suffixes such as LLC or Inc.',
      outcome: nameOk ? 'pass' : 'review',
      summary: nameOk
        ? `"${invName}" matches the record for ${vendor.vendorId}.`
        : `The invoice says "${invName ?? '—'}", but ${vendor.vendorId} is registered to "${vendor.name}". The ID and name disagree.`,
      compared: [v('Name on invoice', invName, 'invoice'), v('Name in vendor master', vendor.name, 'database'), v('Aliases in vendor master', (vendor.aliases || []).join(', '), 'database')],
      fields: ['vendorName'],
    })
  );

  const active = vendor.status === 'Active';
  out.push(
    result({
      id: 'VEN-03',
      stage: 'vendor',
      title: 'Vendor is active',
      rule: 'Only vendors with status "Active" can be approved. Vendors that are on hold or inactive are blocked.',
      outcome: active ? 'pass' : 'block',
      summary: active ? `${vendor.name} is Active.` : `${vendor.name} is "${vendor.status}"${vendor.statusReason ? `: ${vendor.statusReason}` : ''}.`,
      compared: [v('Vendor status', vendor.status, 'database'), v('Required status', 'Active', 'rules')],
    })
  );

  if (!rules.checkRemitTo) {
    out.push(skip('VEN-04', 'vendor', 'Remit-to address matches vendor master', 'Remit-to check is turned off in the rules.'));
  } else if (!f.remitTo.value) {
    out.push(
      result({
        id: 'VEN-04',
        stage: 'vendor',
        title: 'Remit-to address matches vendor master',
        rule: 'If a remit-to address is printed, it must match the address on file. A changed payment address is a common fraud pattern.',
        outcome: 'not_evaluated',
        summary: 'No remit-to address is printed on the invoice, so there is nothing to compare.',
        compared: [v('Remit-to on file', vendor.remitTo, 'database')],
      })
    );
  } else {
    const ok = normalizeAddress(f.remitTo.value) === normalizeAddress(vendor.remitTo);
    out.push(
      result({
        id: 'VEN-04',
        stage: 'vendor',
        title: 'Remit-to address matches vendor master',
        rule: 'If a remit-to address is printed, it must match the address on file. A changed payment address is a common fraud pattern.',
        outcome: ok ? 'pass' : 'review',
        summary: ok ? 'The remit-to address matches the vendor master.' : 'The remit-to address differs from the address on file. Confirm the change with the vendor before paying.',
        compared: [v('Remit-to on invoice', f.remitTo.value, 'invoice'), v('Remit-to on file', vendor.remitTo, 'database')],
        fields: ['remitTo'],
      })
    );
  }
  return { checks: out, vendor };
}

// --- stage: duplicate ----------------------------------------------------------------------------

export function duplicateChecks(ctx) {
  const { parsed, vendor, history, sha256, rules, runId, historyLabel } = ctx;
  const f = parsed.fields;
  const out = [];
  const vendorKey = vendor ? vendor.vendorId : f.vendorName.value ? `name:${normalizeVendorName(f.vendorName.value)}` : null;
  const vendorLabel = vendor ? vendor.vendorId : f.vendorName.value || 'unknown vendor';
  const invNo = f.invoiceNumber.status === 'ok' ? normalizeInvoiceNumber(f.invoiceNumber.value) : null;
  const prior = history.filter((r) => r.id !== runId && r.dupKey);
  let duplicateOf = null;

  if (!invNo || !vendorKey) {
    out.push(
      result({
        id: 'DUP-01',
        stage: 'duplicate',
        title: 'Not a duplicate of an earlier invoice',
        rule: 'Block if an earlier run has the same vendor and the same invoice number (compared without spaces, dashes or case).',
        outcome: 'review',
        summary: !invNo
          ? 'The duplicate check could not be completed because the invoice number is missing or uncertain.'
          : 'The duplicate check could not be completed because the vendor is unknown.',
        compared: [v('Vendor', vendorLabel, vendor ? 'database' : 'invoice'), v('Invoice number', f.invoiceNumber.value ?? 'Missing', 'invoice')],
        fields: ['invoiceNumber'],
      })
    );
  } else {
    const key = `${vendorKey}|${invNo}`;
    const matches = prior.filter((r) => r.dupKey === key);
    const first = matches[0];
    if (first) duplicateOf = first.id;
    out.push(
      result({
        id: 'DUP-01',
        stage: 'duplicate',
        title: 'Not a duplicate of an earlier invoice',
        rule: 'Block if an earlier run has the same vendor and the same invoice number (compared without spaces, dashes or case).',
        outcome: first ? 'block' : 'pass',
        summary: first
          ? `Invoice ${f.invoiceNumber.value} from ${vendorLabel} was already submitted in ${first.id} (received ${first.createdAt.slice(0, 16).replace('T', ' ')} UTC${first.outcomeLabel ? `, ${first.outcomeLabel}` : ''}).${matches.length > 1 ? ` ${matches.length} earlier runs match in total.` : ''}`
          : `No earlier run has invoice ${f.invoiceNumber.value} from ${vendorLabel} (${plural(prior.length, 'earlier run')} searched${historyLabel ? ` in ${historyLabel}` : ''}).`,
        compared: [
          v('This invoice: vendor + number', `${vendorLabel} + ${invNo}`, 'calculation'),
          ...(first ? [v(`Earlier run ${first.id}: vendor + number`, `${vendorLabel} + ${invNo}`, 'history')] : [v('Earlier runs searched', prior.length, 'history')]),
        ],
        links: matches.map((m) => ({ runId: m.id, label: `${m.id} · ${m.createdAt.slice(0, 10)}` })),
        fields: ['invoiceNumber'],
      })
    );
  }

  // A statement row or EDI transaction is fingerprinted on its own content, so sibling rows of one file never match each other.
  const unit = ctx.fingerprintUnit || 'file';
  const unitText = { file: 'file', transaction: 'EDI transaction', row: 'statement row' }[unit];
  const sameFile = prior.find((r) => r.sha256 === sha256);
  out.push(
    result({
      id: 'DUP-02',
      stage: 'duplicate',
      title: 'Same file not processed before',
      rule:
        unit === 'file'
          ? 'Block if the exact same file (identical SHA-256 fingerprint) was processed in an earlier run.'
          : `Block if the exact same ${unitText} (identical SHA-256 fingerprint of its ${unit === 'row' ? 'header and cell values' : 'segments'}) was processed in an earlier run.`,
      outcome: sameFile ? 'block' : 'pass',
      summary: sameFile ? `This exact ${unitText} was already processed in ${sameFile.id}.` : `This ${unitText} has not been processed before.`,
      compared: [v(`${unit === 'file' ? 'File' : unitText[0].toUpperCase() + unitText.slice(1)} fingerprint (SHA-256)`, sha256.slice(0, 16) + '…', 'calculation'), ...(sameFile ? [v(`Fingerprint in ${sameFile.id}`, sameFile.sha256.slice(0, 16) + '…', 'history')] : [])],
      links: sameFile ? [{ runId: sameFile.id, label: sameFile.id }] : [],
    })
  );
  if (sameFile && !duplicateOf) duplicateOf = sameFile.id;

  if (rules.flagPossibleDuplicates && vendorKey && f.total.value != null && f.invoiceDate.value) {
    const similar = prior.filter((r) => r.vendorKey === vendorKey && r.total === f.total.value && r.invoiceDate === f.invoiceDate.value && r.invNo !== invNo);
    out.push(
      result({
        id: 'DUP-03',
        stage: 'duplicate',
        title: 'No look-alike invoice',
        rule: 'Send to review if an earlier run has the same vendor, invoice date and total but a different or missing invoice number.',
        outcome: similar.length ? 'review' : 'pass',
        summary: similar.length
          ? `${similar.map((s) => s.id).join(', ')} has the same vendor, date (${f.invoiceDate.value}) and total (${fmtMoney(f.total.value)}) with a different invoice number. Possible re-billing.`
          : 'No earlier run has the same vendor, date and total.',
        compared: [v('Vendor', vendorLabel, vendor ? 'database' : 'invoice'), v('Invoice date', f.invoiceDate.value, 'invoice'), v('Total', fmtMoney(f.total.value), 'invoice')],
        links: similar.map((s) => ({ runId: s.id, label: s.id })),
      })
    );
  } else {
    out.push(skip('DUP-03', 'duplicate', 'No look-alike invoice', rules.flagPossibleDuplicates ? 'Needs vendor, invoice date and total.' : 'Look-alike check is turned off in the rules.'));
  }
  return { checks: out, duplicateOf };
}

// --- stage: purchase order -------------------------------------------------------------------------

export function poChecks(ctx) {
  const { parsed, vendor, reference, rules } = ctx;
  const f = parsed.fields;
  const out = [];
  const pos = reference.purchaseOrders;
  const raw = f.poNumber.value;
  let po = null;
  let candidates = [];

  if (raw && f.poNumber.status === 'ok') {
    po = pos.find((p) => normalizePo(p.poNumber) === normalizePo(raw)) || null;
  }
  if (!po && raw) {
    const n = normalizePo(raw);
    const pool = vendor ? pos.filter((p) => p.vendorId === vendor.vendorId) : pos;
    candidates = pool.filter((p) => {
      const pn = normalizePo(p.poNumber);
      return (n.length >= 6 && pn.startsWith(n)) || levenshtein(pn, n) <= 1;
    });
  }

  if (po) {
    out.push(
      result({
        id: 'PO-01',
        stage: 'po',
        title: 'PO found in purchase order records',
        rule: 'The PO number on the invoice must exactly match a PO in the sample records (ignoring spaces and dashes). Partial or uncertain PO numbers are never auto-matched.',
        outcome: 'pass',
        summary: `Found ${po.poNumber}: ${po.lane}, issued ${po.issueDate}, authorized ${fmtMoney(Math.round(po.authorizedTotal * 100))}.`,
        compared: [v('PO on invoice', raw, 'invoice'), v('PO record', po.poNumber, 'database')],
        fields: ['poNumber'],
      })
    );
  } else {
    const closest = closestByAmount(candidates, ctx.lines, rules);
    out.push(
      result({
        id: 'PO-01',
        stage: 'po',
        title: 'PO found in purchase order records',
        rule: 'The PO number on the invoice must exactly match a PO in the sample records (ignoring spaces and dashes). Partial or uncertain PO numbers are never auto-matched.',
        outcome: 'review',
        summary: !raw
          ? 'No PO number could be read from the invoice, so no PO is matched.'
          : candidates.length
            ? `"${raw}" is not a complete PO number. ${candidates.length === 1 ? '1 open PO' : `${candidates.length} open POs`} for this vendor could fit: ${candidates.map((c) => c.poNumber).join(', ')}. The system will not pick one.${closest ? ` For the reviewer: ${closest} has the closest amounts, but amount similarity is not proof.` : ''}`
            : `"${raw}" does not match any PO in the records.${
                !new RegExp(rules.poNumberPattern, 'i').test(raw)
                  ? ` It is not in this company's PO format (${(describePattern(rules.poNumberPattern) || { example: rules.poNumberPattern }).example}), so it may be the carrier's own reference; a person must find the right PO.`
                  : ''
              }`,
        compared: [
          v('PO on invoice', raw ?? 'Missing', 'invoice'),
          ...(candidates.length
            ? candidates.map((c) => v(`Possible PO`, `${c.poNumber} · ${c.lane} · ${fmtMoney(Math.round(c.authorizedTotal * 100))}`, 'database'))
            : [v('PO record', 'No match', 'database')]),
        ],
        fields: ['poNumber'],
      })
    );
    for (const [id, title] of [
      ['PO-02', 'PO belongs to this vendor'],
      ['PO-03', 'PO is open'],
      ['PO-04', 'Currency matches the PO'],
      ['PO-05', 'Load reference matches the PO'],
    ]) {
      out.push(skip(id, 'po', title, 'No confident PO match.'));
    }
    return { checks: out, po: null, candidates };
  }

  const vendorOk = vendor && po.vendorId === vendor.vendorId;
  out.push(
    result({
      id: 'PO-02',
      stage: 'po',
      title: 'PO belongs to this vendor',
      rule: 'The PO must be issued to the same vendor that sent the invoice.',
      outcome: vendor ? (vendorOk ? 'pass' : 'review') : 'review',
      summary: !vendor
        ? 'The vendor is not verified, so PO ownership cannot be confirmed.'
        : vendorOk
          ? `${po.poNumber} is issued to ${vendor.vendorId}.`
          : `${po.poNumber} is issued to ${po.vendorId}, not to ${vendor.vendorId}.`,
      compared: [v('Invoice vendor', vendor ? vendor.vendorId : '—', 'database'), v('PO vendor', po.vendorId, 'database')],
    })
  );

  const open = po.status === 'Open';
  out.push(
    result({
      id: 'PO-03',
      stage: 'po',
      title: 'PO is open',
      rule: `Only open POs can be billed. A closed PO is ${rules.closedPoAction === 'block' ? 'blocked' : 'sent to review'}.`,
      outcome: open ? 'pass' : rules.closedPoAction === 'block' ? 'block' : 'review',
      summary: open ? `${po.poNumber} is Open.` : `${po.poNumber} is ${po.status}.`,
      compared: [v('PO status', po.status, 'database'), v('Required status', 'Open', 'rules')],
    })
  );

  const cur = f.currency.value;
  const curOk = cur && cur === po.currency;
  out.push(
    result({
      id: 'PO-04',
      stage: 'po',
      title: 'Currency matches the PO',
      rule: 'The invoice currency must equal the PO currency. No currency conversion is done.',
      outcome: cur ? (curOk ? 'pass' : 'review') : 'review',
      summary: !cur ? 'The invoice currency is not stated clearly.' : curOk ? `Both are ${cur}.` : `Invoice is in ${cur}, PO is in ${po.currency}.`,
      compared: [v('Invoice currency', cur, 'invoice'), v('PO currency', po.currency, 'database')],
      fields: ['currency'],
    })
  );

  const ref = f.loadRef.value;
  if (!ref) {
    out.push(
      result({
        id: 'PO-05',
        stage: 'po',
        title: 'Load reference matches the PO',
        rule: 'If a load / BOL reference is printed, it must match the PO load reference.',
        outcome: 'not_evaluated',
        summary: 'No load / BOL reference printed on the invoice.',
        compared: [v('PO load reference', po.loadRef, 'database')],
      })
    );
  } else {
    const ok = ref.toUpperCase() === String(po.loadRef).toUpperCase();
    out.push(
      result({
        id: 'PO-05',
        stage: 'po',
        title: 'Load reference matches the PO',
        rule: 'If a load / BOL reference is printed, it must match the PO load reference.',
        outcome: ok ? 'pass' : 'review',
        summary: ok ? `Load reference ${ref} matches the PO.` : `Invoice references ${ref}, but the PO is for ${po.loadRef}.`,
        compared: [v('Load ref on invoice', ref, 'invoice'), v('PO load reference', po.loadRef, 'database')],
        fields: ['loadRef'],
      })
    );
  }
  return { checks: out, po, candidates: [] };
}

function closestByAmount(candidates, lines, rules) {
  if (candidates.length < 2) return null;
  const billed = lines.filter((l) => l.comparedToPo && l.amount != null).reduce((s, l) => s + l.amount, 0);
  const diffs = candidates.map((c) => ({ c, d: Math.abs(Math.round(c.authorizedTotal * 100) - billed) }));
  diffs.sort((a, b) => a.d - b.d);
  return diffs[0].d < diffs[1].d ? diffs[0].c.poNumber : null;
}

// --- stage: amounts and tolerances -------------------------------------------------------------

export function amountChecks(ctx) {
  const { parsed, lines, po, vendor, rules } = ctx;
  const f = parsed.fields;
  const out = [];
  const tol = Math.round(rules.arithmeticTolerance * 100);

  // An accessorial the matched PO lists explicitly is part of the PO comparison (and the PO balance).
  if (po) {
    const poCats = new Set(po.lines.map((l) => l.category).filter(Boolean));
    for (const l of lines) {
      if (l.comparedToPo) l.coverage = 'rules';
      else if (l.kind === 'accessorial' && !CORE_CATEGORIES.has(l.category) && poCats.has(l.category)) {
        l.comparedToPo = true;
        l.kind = 'po';
        l.coverage = 'po_line';
      }
    }
  }

  // AMT-01 line math
  const mathRows = lines.filter((l) => l.qty != null && l.rate != null && l.amount != null);
  const mathBad = mathRows.filter((l) => Math.abs(Math.round(l.qty * l.rate) - l.amount) > tol);
  out.push(
    result({
      id: 'AMT-01',
      stage: 'amounts',
      title: 'Each line: quantity × rate = amount',
      rule: `For every line, quantity × rate must equal the line amount within ${fmtMoney(tol)}.`,
      outcome: !mathRows.length ? 'not_evaluated' : mathBad.length ? 'review' : 'pass',
      summary: !mathRows.length
        ? 'No line has quantity, rate and amount all printed.'
        : mathBad.length
          ? `${mathBad.length === 1 ? '1 line does' : `${mathBad.length} lines do`} not add up: ${mathBad.map((l) => `line ${l.lineNo}`).join(', ')}.`
          : mathRows.length === 1 ? 'The 1 line adds up.' : `All ${mathRows.length} lines add up.`,
      calculation: mathRows.map((l) => {
        const calc = Math.round(l.qty * l.rate);
        return `Line ${l.lineNo}: ${fmtQty(l.qty)} × ${fmtMoney(l.rate)} = ${fmtMoney(calc)}  vs printed ${fmtMoney(l.amount)}  ${Math.abs(calc - l.amount) <= tol ? '✓' : `✗ off by ${fmtMoney(Math.abs(calc - l.amount))}`}`;
      }),
    })
  );

  // AMT-02 lines sum = subtotal (only when a subtotal is printed; AMT-03 covers invoices without one)
  const lineSum = lines.reduce((s, l) => s + (l.amount ?? 0), 0);
  const sub = f.subtotal.value;
  const subOk = sub != null && Math.abs(lineSum - sub) <= tol;
  out.push(
    result({
      id: 'AMT-02',
      stage: 'amounts',
      title: 'Line items add up to the subtotal',
      rule: `When a subtotal is printed, the sum of all line amounts must equal it within ${fmtMoney(tol)}.`,
      outcome: sub == null ? 'not_evaluated' : !lines.length ? 'review' : subOk ? 'pass' : 'review',
      summary:
        sub == null
          ? 'No subtotal is printed, so the line items are checked against the total due instead (AMT-03).'
          : !lines.length
            ? `A subtotal of ${fmtMoney(sub)} is printed, but no line items could be read to support it.`
            : subOk
              ? `Lines total ${fmtMoney(lineSum)}, matching the subtotal.`
              : `Lines total ${fmtMoney(lineSum)} but the subtotal says ${fmtMoney(sub)}.`,
      compared: [v('Sum of line amounts', fmtMoney(lineSum), 'calculation'), v('Printed subtotal', sub == null ? 'Not printed' : fmtMoney(sub), 'invoice')],
      calculation: lines.length && sub != null ? [`${lines.map((l) => fmtMoney(l.amount)).join(' + ')} = ${fmtMoney(lineSum)}`] : null,
      fields: ['subtotal'],
    })
  );

  // AMT-03 charges + tax - payments/credits = total. The charges are the printed subtotal, or the sum of the line
  // items when no subtotal is printed.
  const tax = f.tax.value;
  const credits = f.credits && f.credits.value != null ? Math.abs(f.credits.value) : null;
  const total = f.total.value;
  const base = sub != null ? sub : lines.length ? lineSum : null;
  const baseLabel = sub != null ? 'Subtotal' : 'Sum of line items (no subtotal printed)';
  const expected = base != null ? base + (tax ?? 0) - (credits ?? 0) : null;
  const totOk = expected != null && total != null && Math.abs(expected - total) <= tol;
  const diff = expected != null && total != null ? total - expected : null;
  // When the total is higher by exactly one line's amount, that charge may have been added twice. A hint for the
  // reviewer, not a conclusion.
  const twice = diff > tol ? lines.find((l) => l.amount != null && Math.abs(l.amount - diff) <= tol) : null;
  const sumText = () => `${fmtMoney(base)}${tax != null ? ` + tax ${fmtMoney(tax)}` : ''}${credits ? ` − payments/credits ${fmtMoney(credits)}` : ''}`;
  out.push(
    result({
      id: 'AMT-03',
      stage: 'amounts',
      title: 'Charges add up to the total due',
      rule: `The subtotal (or, when no subtotal is printed, the sum of the line items) plus tax, minus any printed payments or credits, must equal the total due within ${fmtMoney(tol)}. A tax or credit line that is not printed counts as zero.`,
      outcome: expected == null || total == null ? 'review' : totOk ? 'pass' : 'review',
      summary:
        total == null
          ? 'The total due could not be read.'
          : expected == null
            ? 'Neither a subtotal nor any line items could be read, so the total due cannot be verified.'
            : totOk
              ? `${sumText()} = ${fmtMoney(total)}, the total due.`
              : `${sumText()} = ${fmtMoney(expected)}, but the total due is ${fmtMoney(total)} (${fmtSignedMoney(diff)}).${
                  twice ? ` The difference equals line ${twice.lineNo} (${twice.categoryLabel || 'charge'}, ${fmtMoney(twice.amount)}): it may have been billed twice.` : ''
                }`,
      compared: [
        v(baseLabel, fmtMoney(base), sub != null ? 'invoice' : 'calculation'),
        v('Tax', tax == null ? 'Not printed' : fmtMoney(tax), 'invoice'),
        v('Payments / credits', credits == null ? 'Not printed' : fmtMoney(credits), 'invoice'),
        v('Total due', fmtMoney(total), 'invoice'),
      ],
      calculation: expected != null ? [`${sumText()} = ${fmtMoney(expected)}  vs printed ${fmtMoney(total)}`] : null,
      fields: ['subtotal', 'tax', 'credits', 'total'],
    })
  );

  // AMT-04 printed freight/accessorial totals
  const poLines = lines.filter((l) => l.comparedToPo);
  const accLines = lines.filter((l) => l.kind === 'accessorial');
  const poSum = poLines.reduce((s, l) => s + (l.amount ?? 0), 0);
  const accSum = accLines.reduce((s, l) => s + (l.amount ?? 0), 0);
  const printedChecks = [];
  // Carriers print "freight" or "transportation" totals either with the fuel surcharge or without it, so the printed
  // freight total may equal either the PO-compared lines or the base freight lines alone.
  const baseSum = lines.filter((l) => l.category === 'base_freight').reduce((s, l) => s + (l.amount ?? 0), 0);
  if (f.freightTotal.value != null) {
    const printed = f.freightTotal.value;
    const freightCalc = Math.abs(printed - poSum) > tol && Math.abs(printed - baseSum) <= tol ? baseSum : poSum;
    printedChecks.push([freightCalc === baseSum && baseSum !== poSum ? 'Freight charges (base freight, fuel listed apart)' : 'Freight charges', printed, freightCalc]);
  }
  if (f.accessorialTotal.value != null) printedChecks.push(['Accessorial charges', f.accessorialTotal.value, accSum]);
  const printedBad = printedChecks.filter(([, printed, calc]) => Math.abs(printed - calc) > tol);
  out.push(
    result({
      id: 'AMT-04',
      stage: 'amounts',
      title: 'Printed freight / accessorial totals match the lines',
      rule: 'If the invoice prints separate freight and accessorial totals, each must equal the sum of the lines in that group (grouping by the charge-type rules).',
      outcome: !printedChecks.length ? 'not_evaluated' : printedBad.length ? 'review' : 'pass',
      summary: !printedChecks.length
        ? 'The invoice does not print separate freight / accessorial totals.'
        : printedBad.length
          ? printedBad.map(([n, p, c]) => `${n}: printed ${fmtMoney(p)}, lines add to ${fmtMoney(c)}`).join('; ') + '.'
          : 'Printed group totals match the lines.',
      calculation: printedChecks.map(([n, p, c]) => `${n}: lines ${fmtMoney(c)} vs printed ${fmtMoney(p)} ${Math.abs(p - c) <= tol ? '✓' : '✗'}`),
      fields: ['freightTotal', 'accessorialTotal'],
    })
  );

  // AMT-05 PO tolerance
  let poComparison = null;
  if (!po) {
    out.push(skip('AMT-05', 'amounts', 'PO charges within tolerance', 'No confident PO match, so there is no PO amount to compare against.'));
    out.push(skip('AMT-06', 'amounts', 'Charge types on the PO', 'No confident PO match.'));
  } else {
    const poAmount = Math.round(po.authorizedTotal * 100);
    const variance = poSum - poAmount;
    const { pctAllow, absAllow, allowed } = poAllowance(poAmount, rules);
    const withinTol = variance <= allowed;
    const pct = poAmount ? (variance / poAmount) * 100 : 0;
    const included = poLines.map((l) => `${l.categoryLabel} ${fmtMoney(l.amount)}`);
    out.push(
      result({
        id: 'AMT-05',
        stage: 'amounts',
        title: 'PO charges within tolerance',
        rule: `Charges that are compared to the PO (${rules.chargeCategories.filter((c) => c.comparedToPo).map((c) => c.label.toLowerCase()).join(', ')}, plus any accessorial the PO lists explicitly) may exceed the PO authorized amount by at most the ${rules.toleranceMode === 'greater' ? 'larger' : 'smaller'} of ${rules.tolerancePct}% and ${fmtMoney(absAllow)}. Billing under the PO is allowed.`,
        outcome: withinTol ? 'pass' : 'review',
        summary: withinTol
          ? variance === 0
            ? `PO charges equal the PO amount (${fmtMoney(poAmount)}).`
            : variance < 0
              ? `PO charges are ${fmtMoney(-variance)} under the PO amount.`
              : `PO charges are ${fmtMoney(variance)} over the PO amount, within the ${fmtMoney(allowed)} allowed.`
          : `PO charges are ${fmtMoney(variance)} (${pct.toFixed(2)}%) over the PO amount. Allowed: ${fmtMoney(allowed)}. Over tolerance by ${fmtMoney(variance - allowed)}.`,
        compared: [
          v('Invoice charges compared to PO', fmtMoney(poSum), 'calculation'),
          v('PO authorized amount', fmtMoney(poAmount), 'database'),
          v('Difference', `${fmtSignedMoney(variance)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`, 'calculation'),
          v('Allowed over PO', fmtMoney(allowed), 'calculation'),
        ],
        calculation: [
          `Compared charges: ${included.join(' + ') || 'none'} = ${fmtMoney(poSum)}`,
          `PO authorized (${po.poNumber}): ${fmtMoney(poAmount)}`,
          `Difference: ${fmtMoney(poSum)} − ${fmtMoney(poAmount)} = ${fmtSignedMoney(variance)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`,
          `Allowed: ${rules.toleranceMode === 'greater' ? 'larger' : 'smaller'} of ${rules.tolerancePct}% × ${fmtMoney(poAmount)} = ${fmtMoney(pctAllow)} and ${fmtMoney(absAllow)} → ${fmtMoney(allowed)}`,
          withinTol ? `Result: ${fmtSignedMoney(variance)} ≤ ${fmtMoney(allowed)} → within tolerance` : `Result: ${fmtMoney(variance)} > ${fmtMoney(allowed)} → over tolerance by ${fmtMoney(variance - allowed)}`,
        ],
      })
    );

    // AMT-06 per charge type vs PO lines
    const cats = new Map();
    for (const l of poLines) {
      const e = cats.get(l.category) || { category: l.category, label: l.categoryLabel, invoice: 0, po: 0, invoiceLines: [], poLines: [] };
      e.invoice += l.amount ?? 0;
      e.invoiceLines.push(l.lineNo);
      cats.set(l.category, e);
    }
    for (const pl of po.lines) {
      const cat = rules.chargeCategories.find((c) => c.key === pl.category);
      // Core types follow the rules toggle; an accessorial listed on the PO is always compared.
      if (!cat || (!cat.comparedToPo && CORE_CATEGORIES.has(cat.key))) continue;
      const e = cats.get(pl.category) || { category: pl.category, label: cat.label, invoice: 0, po: 0, invoiceLines: [], poLines: [] };
      e.po += Math.round(pl.amount * 100);
      e.poLines.push(pl.lineNo);
      cats.set(pl.category, e);
    }
    const rows = [...cats.values()].map((e) => ({ ...e, diff: e.invoice - e.po }));
    const notOnPo = rows.filter((r) => r.invoiceLines.length && !r.poLines.length);
    out.push(
      result({
        id: 'AMT-06',
        stage: 'amounts',
        title: 'Charge types on the PO',
        rule: 'Every PO-compared charge type on the invoice must exist on the PO. Differences by charge type are shown so the reviewer can see where an overage comes from.',
        outcome: notOnPo.length ? 'review' : 'info',
        summary: notOnPo.length
          ? `Billed but not on the PO: ${notOnPo.map((r) => r.label).join(', ')}.`
          : rows
              .filter((r) => r.diff !== 0)
              .map((r) => `${r.label} ${fmtSignedMoney(r.diff)}`)
              .join('; ') || 'Every charge type matches the PO exactly.',
        calculation: rows.map((r) => `${r.label}: invoice ${fmtMoney(r.invoice)} − PO ${fmtMoney(r.po)} = ${fmtSignedMoney(r.diff)}`),
      })
    );
    poComparison = { poNumber: po.poNumber, poAmount, invoiceCompared: poSum, variance, variancePct: pct, allowed, pctAllow, absAllow, withinTolerance: withinTol, rows };
  }

  // ACC-01 accessorial schedule
  if (!accLines.length) {
    out.push(
      result({
        id: 'ACC-01',
        stage: 'amounts',
        title: 'Accessorials match the contract schedule',
        rule: "Each accessorial charge must be on the vendor's contract schedule, at or below the contract rate and maximum quantity.",
        outcome: 'not_evaluated',
        summary: 'No accessorial charges on this invoice.',
      })
    );
  } else if (!vendor) {
    out.push(skip('ACC-01', 'amounts', 'Accessorials match the contract schedule', 'Vendor not verified, so no contract schedule is available.'));
  } else {
    const problems = [];
    const calc = [];
    for (const l of accLines) {
      const sch = vendor.accessorialSchedule ? vendor.accessorialSchedule[l.category] : null;
      if (!sch) {
        problems.push(`line ${l.lineNo} (${l.categoryLabel}) is not on the contract schedule`);
        calc.push(`Line ${l.lineNo} ${l.categoryLabel}: not on ${vendor.vendorId} schedule ✗`);
        continue;
      }
      const schRate = Math.round(sch.rate * 100);
      if (l.qty == null || l.rate == null) {
        problems.push(`line ${l.lineNo} has no quantity or rate to compare`);
        calc.push(`Line ${l.lineNo} ${l.categoryLabel}: quantity/rate not printed ✗`);
        continue;
      }
      const rateOk = l.rate <= schRate + tol;
      const qtyOk = sch.maxQty == null || l.qty <= sch.maxQty;
      if (!rateOk) problems.push(`line ${l.lineNo} rate ${fmtMoney(l.rate)} is above the contract ${fmtMoney(schRate)}/${sch.unit}`);
      if (!qtyOk) problems.push(`line ${l.lineNo} quantity ${fmtQty(l.qty)} is above the maximum ${plural(sch.maxQty, sch.unit)}`);
      calc.push(
        `Line ${l.lineNo} ${l.categoryLabel}: ${fmtQty(l.qty)} × ${fmtMoney(l.rate)} vs contract ${fmtMoney(schRate)}/${sch.unit}, max ${sch.maxQty ?? '∞'} ${rateOk && qtyOk ? '✓' : '✗'}`
      );
    }
    out.push(
      result({
        id: 'ACC-01',
        stage: 'amounts',
        title: 'Accessorials match the contract schedule',
        rule: "Each accessorial charge must be on the vendor's contract schedule, at or below the contract rate and maximum quantity.",
        outcome: problems.length ? 'review' : 'pass',
        summary: problems.length ? `Problems: ${problems.join('; ')}.` : `${plural(accLines.length, 'accessorial charge')} ${accLines.length === 1 ? 'matches' : 'match'} ${vendor.name}'s contract schedule.`,
        calculation: calc,
      })
    );
  }

  // ACC-02 cap
  const cap = Math.round(rules.accessorialAutoApproveCap * 100);
  out.push(
    result({
      id: 'ACC-02',
      stage: 'amounts',
      title: 'Accessorials within the auto-approval cap',
      rule: `Accessorial charges are checked separately from the PO and may total at most ${fmtMoney(cap)} per invoice without review.`,
      outcome: !accLines.length ? 'not_evaluated' : accSum <= cap ? 'pass' : 'review',
      summary: !accLines.length ? 'No accessorial charges.' : accSum <= cap ? `Accessorials total ${fmtMoney(accSum)}, within the ${fmtMoney(cap)} cap.` : `Accessorials total ${fmtMoney(accSum)}, above the ${fmtMoney(cap)} cap by ${fmtMoney(accSum - cap)}.`,
      compared: [v('Accessorial total', fmtMoney(accSum), 'calculation'), v('Auto-approval cap', fmtMoney(cap), 'rules')],
      calculation: accLines.length ? [`${accLines.map((l) => fmtMoney(l.amount)).join(' + ')} = ${fmtMoney(accSum)} ${accSum <= cap ? '≤' : '>'} ${fmtMoney(cap)}`] : null,
    })
  );

  // AMT-07 unrecognized charges
  const unknown = lines.filter((l) => l.kind === 'unclassified');
  out.push(
    result({
      id: 'AMT-07',
      stage: 'amounts',
      title: 'Every charge type is recognized',
      rule: 'Each line must match a known charge type by keyword. Unrecognized charges are never assumed to be covered.',
      outcome: unknown.length ? 'review' : lines.length ? 'pass' : 'not_evaluated',
      summary: unknown.length ? `Unrecognized: ${unknown.map((l) => `line ${l.lineNo} "${l.description}"`).join('; ')}.` : 'Every line matched a known charge type.',
      calculation: lines.map((l) => `Line ${l.lineNo} → ${l.categoryLabel}${l.matchedKeyword ? ` (keyword "${l.matchedKeyword}")` : ''} · ${l.comparedToPo ? 'compared to PO' : l.kind === 'accessorial' ? 'accessorial, checked against schedule' : 'needs review'}`),
    })
  );

  return { checks: out, poComparison, totals: { lineSum, poSum, accSum } };
}

// --- BAL-01 cumulative PO balance ------------------------------------------------------------------

const BAL_TITLE = 'PO balance across runs';

/**
 * ctx.ledger is built by the runner from the runs in the same scope (see ledger.js).
 * Returns { checks, poBalance } where poBalance is the full position shown on the review screen.
 */
export function poBalanceCheck(ctx) {
  const { po, rules, lines, ledger, duplicateOf, scope } = ctx;
  const rule = `Before approval, add this invoice's PO-covered charges to the PO-covered charges of runs already approved on the same PO, and compare the total with the PO authorized amount${
    rules.poBalanceTolerance !== false ? ' plus the tolerance (applied once to the PO, not per invoice)' : ''
  }. Runs that still need review, await information or are processing count as pending exposure: if they could overcommit the PO, the invoice goes to review. Rejected or blocked runs do not count; the same invoice is counted once. Accessorials stay on the contract checks unless the PO lists them. Demo sessions are counted separately from uploads.`;
  const base = { id: 'BAL-01', stage: 'amounts', title: BAL_TITLE, rule };

  if (rules.poBalanceCheck === false) return { checks: [result({ ...base, outcome: 'not_evaluated', summary: 'The cumulative PO balance check is turned off in the rules.' })], poBalance: null };
  if (!po) return { checks: [result({ ...base, outcome: 'not_evaluated', summary: 'No confident PO match, so no PO balance is computed. A balance is never worked out for a guessed PO.' })], poBalance: null };
  if (duplicateOf) {
    return {
      checks: [
        result({
          ...base,
          outcome: 'not_evaluated',
          summary: `This invoice repeats ${duplicateOf}. Its PO charges are already counted (or excluded) under that run, so they are not counted twice.`,
          links: [{ runId: duplicateOf, label: duplicateOf }],
        }),
      ],
      poBalance: null,
    };
  }
  if (!lines.length) return { checks: [result({ ...base, outcome: 'not_evaluated', summary: 'No charge lines were read, so the PO-covered amount of this invoice is unknown.' })], poBalance: null };

  const covered = lines.filter((l) => l.comparedToPo);
  const current = covered.reduce((s, l) => s + (l.amount ?? 0), 0);
  const p = evaluatePoBalance({ po, ledger, current, currentLines: covered.map((l) => ({ label: l.categoryLabel, amount: l.amount ?? 0 })), rules, scope });
  const d = describePoBalance(p);
  const runLinks = [...p.consumed, ...p.pending, ...p.notCounted].map((e) => ({ runId: e.runId, label: `${e.runId} · ${e.statusLabel.toLowerCase()}` }));
  const check = result({
    ...base,
    outcome: p.outcome,
    summary: d.summary,
    flagLabel: d.flagLabel,
    compared: [
      v('PO authorized amount', fmtMoney(p.authorized), 'database'),
      v(`Already approved on this PO (${plural(p.consumed.length, 'run')})`, fmtMoney(p.approvedTotal), 'history'),
      v('Remaining PO balance before this invoice', fmtMoney(p.remainingBefore), 'calculation'),
      v(`Pending exposure (${plural(p.pending.length, 'unresolved run')})`, p.pending.length ? fmtMoney(p.pendingTotal) + (p.pendingUnknown ? ' + unknown' : '') : 'None', 'history'),
      v('Tolerance on the cumulative total', p.toleranceApplied ? fmtMoney(p.allowance) : 'Not applied', 'rules'),
      v("This invoice's PO-covered charges", fmtMoney(p.current), 'calculation'),
      v(p.remainingAfter < 0 ? 'Overage after this invoice' : 'Remaining after this invoice', p.remainingAfter < 0 ? fmtMoney(p.overPo) : fmtMoney(p.remainingAfter), 'calculation'),
    ],
    calculation: d.calculation,
    links: runLinks,
  });
  return { checks: [check], poBalance: { ...p, summary: d.summary, flagLabel: d.flagLabel } };
}

function skip(id, stage, title, why) {
  return result({ id, stage, title, rule: '', outcome: 'not_evaluated', summary: why });
}

/** Lower-cases a label for use mid-sentence, but keeps acronyms such as "PO number". */
function lc(label) {
  return String(label).replace(/^([A-Z])(?=[a-z])/, (m) => m.toLowerCase());
}
