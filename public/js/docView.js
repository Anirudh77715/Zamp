// Viewers for the non-PDF invoice formats, with the same interface as pdfView.js
// ({ pageCount, page, setPage, setZoom, zoom, highlight(key), dispose }):
//   - createImageViewer: a photo or scan with boxes where OCR read each value
//   - createRecordViewer: an EDI 210 transaction (segments, the element highlighted) or a statement row (its cells)

/**
 * @param page { width, height }  the page size (points) the box coordinates refer to; y grows upwards, as in PDF
 * @param boxes [{ key, bbox:[x, yBottom, w, h], kind, label }]
 */
export async function createImageViewer(host, url, { boxes = [], page, onBoxClick } = {}) {
  host.innerHTML = '<div class="skeleton" style="height:420px"></div>';
  const img = new Image();
  img.alt = 'Uploaded invoice image';
  img.decoding = 'async';
  try {
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('the image could not be loaded'));
      img.src = url;
    });
  } catch (err) {
    host.innerHTML = `<div class="notice notice-warn">The image preview could not be shown (${escapeHtml(err.message)}). The extracted values and checks below are unaffected.</div>`;
    return { highlight() {}, setPage() {}, setZoom() {}, zoom: 1, page: 1, pageCount: 0, dispose() {} };
  }
  let zoom = 1;
  let active = null;
  const W = page && page.width ? page.width : img.naturalWidth;
  const H = page && page.height ? page.height : img.naturalHeight;
  const stage = document.createElement('div');
  stage.className = 'pdf-stage img-stage';
  img.className = 'img-doc';
  const overlay = document.createElement('div');
  overlay.className = 'pdf-overlay';
  stage.append(img, overlay);
  host.innerHTML = '';
  host.appendChild(stage);
  // Boxes in percent of the page, so they follow the image at any size.
  for (const b of boxes.filter((x) => x.bbox)) {
    const [x, y, w, h] = b.bbox;
    const el = document.createElement('div');
    el.className = `hl hl-${b.kind}`;
    el.style.left = `${((x - 1.5) / W) * 100}%`;
    el.style.top = `${((H - (y + h) - 1) / H) * 100}%`;
    el.style.width = `${((w + 3) / W) * 100}%`;
    el.style.height = `${((h + 2) / H) * 100}%`;
    el.dataset.key = b.key;
    el.title = b.label;
    el.innerHTML = `<span class="tag">${escapeHtml(b.label)}</span>`;
    el.addEventListener('click', () => onBoxClick && onBoxClick(b.key));
    overlay.appendChild(el);
  }
  const size = () => {
    const avail = Math.max(260, host.clientWidth);
    stage.style.width = `${avail * zoom}px`;
    stage.style.height = `${avail * zoom * (H / W)}px`;
  };
  const ro = new ResizeObserver(size);
  ro.observe(host);
  size();
  return {
    pageCount: 1,
    page: 1,
    async setPage() {},
    async setZoom(z) {
      zoom = Math.min(3, Math.max(0.6, z));
      size();
    },
    get zoom() {
      return zoom;
    },
    async highlight(key) {
      active = key;
      overlay.querySelectorAll('.hl').forEach((el) => el.classList.toggle('active', el.dataset.key === active));
      const el = overlay.querySelector(`.hl[data-key="${CSS.escape(key)}"]`);
      if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    },
    dispose() {
      ro.disconnect();
    },
  };
}

/**
 * @param doc   run.extraction.document: { kind: 'edi', segments:[{n,id,text}], range:[start,end], separator }
 *              or { kind: 'table', format, sheetName, headerRow, rowNumber, cells:[{col, header, role, field, text}] }
 * @param refs  [{ key, kind, label, segments:[n], element, cols:[letter] }]
 */
export function createRecordViewer(host, { doc, refs = [], onBoxClick } = {}) {
  const byTarget = new Map();
  const add = (target, ref) => {
    if (!byTarget.has(target)) byTarget.set(target, []);
    byTarget.get(target).push(ref);
  };
  if (doc.kind === 'edi') {
    for (const r of refs) for (const n of r.segments || []) add(`s${n}`, r);
    const [start, end] = doc.range;
    const sep = doc.separator || '*';
    host.innerHTML = `<div class="rec-view">
      <p class="rec-cap">EDI 210 transaction ${doc.index + 1} of ${doc.count} (control number ${escapeHtml(doc.control || '—')}). Envelope segments are greyed; the element each value came from is marked.</p>
      <ol class="edi-list">${doc.segments
        .map((s) => {
          const inTx = s.n >= start && s.n <= end;
          const tags = byTarget.get(`s${s.n}`) || [];
          return `<li class="edi-seg${inTx ? '' : ' edi-env'}" data-target="s${s.n}" data-keys="${escapeHtml(tags.map((t) => t.key).join(' '))}">
            <span class="seg-n">${s.n}</span><code>${escapeHtml(s.text)
              .split(escapeHtml(sep))
              .map((el, i) => `<span class="el" data-el="${escapeHtml(s.id)}${String(i).padStart(2, '0')}">${el}</span>`)
              .join(`<span class="sep">${escapeHtml(sep)}</span>`)}</code>
            ${tags.length ? `<span class="seg-tags">${tags.map((t) => `<span class="rec-tag rec-${t.kind}" data-key="${escapeHtml(t.key)}">${escapeHtml(t.label)}</span>`).join('')}</span>` : ''}
          </li>`;
        })
        .join('')}</ol></div>`;
  } else {
    for (const r of refs) for (const c of r.cols || []) add(`c${c}`, r);
    const where = doc.format === 'xlsx' ? `sheet "${escapeHtml(doc.sheetName || '')}", ` : '';
    host.innerHTML = `<div class="rec-view">
      <p class="rec-cap">${doc.format === 'xlsx' ? 'Excel' : 'CSV'} statement, ${where}row ${doc.rowNumber} (invoice ${doc.index + 1} of ${doc.count}; header in row ${doc.headerRow}). Each value comes from one cell.</p>
      <div class="table-wrap"><table class="table rec-table"><thead><tr><th>Cell</th><th>Column header</th><th>Value in this row</th><th>Used as</th></tr></thead><tbody>${doc.cells
        .map((c) => {
          const tags = byTarget.get(`c${c.col}`) || [];
          const role = tags.length ? tags.map((t) => `<span class="rec-tag rec-${t.kind}" data-key="${escapeHtml(t.key)}">${escapeHtml(t.label)}</span>`).join('') : `<span class="muted">${c.role === 'ignored' ? 'not used' : escapeHtml(c.role.replace('accessorial-', 'accessorial '))}</span>`;
          return `<tr data-target="c${c.col}" data-keys="${escapeHtml(tags.map((t) => t.key).join(' '))}"><td class="mono">${escapeHtml(c.col)}${doc.rowNumber}</td><td>${escapeHtml(c.header)}</td><td class="mono">${c.text ? escapeHtml(c.text) : '<span class="muted">(empty)</span>'}</td><td><div class="rec-tags">${role}</div></td></tr>`;
        })
        .join('')}</tbody></table></div></div>`;
  }
  host.querySelectorAll('[data-key]').forEach((el) =>
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onBoxClick) onBoxClick(el.dataset.key);
    })
  );
  host.querySelectorAll('[data-target]').forEach((el) =>
    el.addEventListener('click', () => {
      const first = (el.dataset.keys || '').split(' ').filter(Boolean)[0];
      if (first && onBoxClick) onBoxClick(first);
    })
  );
  return {
    pageCount: 1,
    page: 1,
    zoom: 1,
    async setPage() {},
    async setZoom() {},
    async highlight(key) {
      const ref = refs.find((r) => r.key === key);
      host.querySelectorAll('.active').forEach((el) => el.classList.remove('active'));
      if (!ref) return;
      const targets = doc.kind === 'edi' ? (ref.segments || []).map((n) => `s${n}`) : (ref.cols || []).map((c) => `c${c}`);
      let first = null;
      for (const t of targets) {
        const el = host.querySelector(`[data-target="${t}"]`);
        if (!el) continue;
        el.classList.add('active');
        first = first || el;
        if (doc.kind === 'edi' && ref.element) el.querySelectorAll(`.el[data-el="${CSS.escape(ref.element)}"]`).forEach((x) => x.classList.add('active'));
      }
      host.querySelectorAll(`.rec-tag[data-key="${CSS.escape(key)}"]`).forEach((el) => el.classList.add('active'));
      if (first) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    dispose() {},
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
