// Renders the stored invoice PDF with pdf.js and overlays boxes where each value was found.

import * as pdfjsLib from '/vendor/pdfjs/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';

/**
 * @param {HTMLElement} host
 * @param {string} url
 * @param {{boxes: Array<{key:string,page:number,bbox:number[],kind:string,label:string}>, onBoxClick?: (key:string)=>void}} opts
 */
export async function createPdfViewer(host, url, { boxes = [], onBoxClick } = {}) {
  host.innerHTML = '<div class="skeleton" style="height:420px"></div>';
  let doc;
  try {
    doc = await pdfjsLib.getDocument({ url, isEvalSupported: false }).promise;
  } catch (err) {
    host.innerHTML = `<div class="notice notice-warn">The PDF preview could not be shown (${String(err && err.message ? err.message : err)}). The extracted values and checks below are unaffected.</div>`;
    return { highlight() {}, setPage() {}, pageCount: 0, dispose() {} };
  }

  let pageNo = 1;
  let zoom = 1;
  let active = null;
  let renderTask = null;
  let disposed = false;
  const stage = document.createElement('div');
  stage.className = 'pdf-stage';
  const canvas = document.createElement('canvas');
  const overlay = document.createElement('div');
  overlay.className = 'pdf-overlay';
  stage.append(canvas, overlay);
  host.innerHTML = '';
  host.appendChild(stage);

  async function render() {
    if (disposed) return;
    const page = await doc.getPage(pageNo);
    const avail = Math.max(260, host.clientWidth);
    const base = page.getViewport({ scale: 1 });
    const scale = (avail / base.width) * zoom;
    const viewport = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    stage.style.width = `${viewport.width}px`;
    stage.style.height = `${viewport.height}px`;
    if (renderTask) renderTask.cancel();
    renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
    try {
      await renderTask.promise;
    } catch (e) {
      if (e && e.name === 'RenderingCancelledException') return;
      throw e;
    }
    overlay.innerHTML = '';
    for (const b of boxes.filter((x) => x.page === pageNo && x.bbox)) {
      const [x, y, w, h] = b.bbox;
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([x - 2, y - 1, x + w + 2, y + h + 1]);
      const el = document.createElement('div');
      el.className = `hl hl-${b.kind}${active === b.key ? ' active' : ''}`;
      el.style.left = `${Math.min(x1, x2)}px`;
      el.style.top = `${Math.min(y1, y2)}px`;
      el.style.width = `${Math.abs(x2 - x1)}px`;
      el.style.height = `${Math.abs(y2 - y1)}px`;
      el.dataset.key = b.key;
      el.title = b.label;
      el.innerHTML = `<span class="tag">${escapeHtml(b.label)}</span>`;
      el.addEventListener('click', () => onBoxClick && onBoxClick(b.key));
      overlay.appendChild(el);
    }
  }

  let t = 0;
  const ro = new ResizeObserver(() => {
    clearTimeout(t);
    t = setTimeout(() => render().catch(() => {}), 120);
  });
  ro.observe(host);
  await render();

  return {
    pageCount: doc.numPages,
    get page() {
      return pageNo;
    },
    async setPage(n) {
      pageNo = Math.min(Math.max(1, n), doc.numPages);
      await render();
    },
    async setZoom(z) {
      zoom = Math.min(2.5, Math.max(0.6, z));
      await render();
    },
    get zoom() {
      return zoom;
    },
    async highlight(key) {
      active = key;
      const b = boxes.find((x) => x.key === key);
      if (b && b.page !== pageNo) {
        pageNo = b.page;
        await render();
      }
      overlay.querySelectorAll('.hl').forEach((el) => el.classList.toggle('active', el.dataset.key === key));
      const el = overlay.querySelector(`.hl[data-key="${CSS.escape(key)}"]`);
      if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    dispose() {
      disposed = true;
      ro.disconnect();
      if (renderTask) renderTask.cancel();
      doc.destroy();
    },
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
