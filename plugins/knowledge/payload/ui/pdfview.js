// The PDF preview of 1 原始資料 (1.0.5). Copied and adapted from OEP's own PDF preview (apps/web/src/pdf-preview.js,
// renderPDF): page ‹ n / N ›, zoom − + and 符合寬度, one page drawn on a canvas at a time. Differences for the page frame:
// - pdf.js is OEP's pinned copy, shipped under ui/vendor/pdfjs/ by the build (scripts/plugins/knowledge.mjs);
// - it runs on the page's own thread (pdf.js's "fake worker": the worker module is imported and set as
//   globalThis.pdfjsWorker), because the frame cannot start a worker from a file (worker-src blob: only);
// - CMaps, standard fonts and decoders come from OEP's copy of pdf.js through the bridge call assets.pdf, as in the
//   frozen Applications' shim (plugins/shared-ui/src/shims/pdfjs.js); without them pdf.js falls back to built-in fonts;
// - no text layer (it needs pdf.js's viewer styles); the text is in 原始碼.
import { h } from './dom.js';
import { t } from './i18n.js';
import { app } from './state.js';

let library;
async function pdfjs() {
  library ??= (async () => {
    const worker = await import('./vendor/pdfjs/pdf.worker.min.mjs');
    globalThis.pdfjsWorker = worker;
    return import('./vendor/pdfjs/pdf.min.mjs');
  })();
  try { return await library; } catch (error) { library = undefined; throw error; }
}

const folders = { cMapUrl: 'cmaps/', standardFontDataUrl: 'standard_fonts/', wasmUrl: 'wasm/' };

async function readAsset({ kind, filename }) {
  if (!Object.hasOwn(folders, kind)) throw new Error('Unknown pdf.js data');
  const { bytes: data } = await app.core.oep.call('assets.pdf', { path: folders[kind] + filename });
  return new Uint8Array(data);
}

/** Renders `bytes` (a Uint8Array of a PDF) into `body`. Resolves once the first page is drawn; rejects when unreadable. */
export async function renderPdf(body, bytes, signal) {
  const { getDocument, AnnotationMode } = await pdfjs();
  signal.throwIfAborted();
  // pdf.js calls new BinaryDataFactory({ cMapUrl, … }) and then its method named fetch({ kind, filename }); the answer
  // comes through the bridge, never from the network (the frame has connect-src 'none').
  class BridgeData {}
  BridgeData.prototype.fetch = readAsset;
  // A copy: pdf.js takes the buffer over, and the kept bytes must stay usable for the next preview.
  const loading = getDocument({ data: bytes.slice(), ...folders, useWorkerFetch: false, BinaryDataFactory: BridgeData,
    isEvalSupported: false, maxImageSize: 48_000_000, canvasMaxAreaInBytes: 64 * 1024 * 1024 });
  let renderTask;
  let resize;
  let revision = 0;
  const dispose = () => {
    resize?.disconnect();
    renderTask?.cancel();
    void loading.destroy().catch(() => {});
  };
  signal.addEventListener('abort', dispose, { once: true });
  let pdf;
  try { pdf = await loading.promise; }
  catch (error) { dispose(); throw error; }
  signal.throwIfAborted();

  let current = 1;
  let zoom = null;
  let scale = 1;
  let width = -1;
  const paper = h('div', { class: 'pdf-paper', id: 'pdf-paper' });
  const scroller = h('div', { class: 'pdf-scroll', tabindex: '0', 'aria-label': t('preview.pdfDocument') }, paper);
  const status = h('p', { class: 'muted', role: 'status', hidden: true });
  const button = (label, click, symbol, id) => h('button', { type: 'button', id, 'aria-label': label, title: label, onclick: click }, symbol);
  const previous = button(t('preview.pdfPrevious'), () => go(current - 1), '‹', 'pdf-previous');
  const next = button(t('preview.pdfNext'), () => go(current + 1), '›', 'pdf-next');
  const index = h('input', { type: 'number', class: 'pdf-page-index', id: 'pdf-page', min: '1', max: String(pdf.numPages), 'aria-label': t('preview.pdfPage') });
  index.addEventListener('change', () => go(index.valueAsNumber));
  const count = h('span', { class: 'pdf-page-count', id: 'pdf-count' }, `/ ${pdf.numPages}`);
  const percent = h('output', { class: 'pdf-zoom-value', 'aria-label': t('preview.pdfZoom') });
  const fit = button(t('preview.pdfFit'), () => { zoom = null; void draw(); }, t('preview.pdfFit'), 'pdf-fit');
  const controls = h('div', { class: 'pdf-controls' },
    h('div', { class: 'pdf-controls' }, previous, index, count, next),
    h('div', { class: 'pdf-controls' }, button(t('preview.pdfZoomOut'), () => changeZoom(0.8), '−'), percent,
      button(t('preview.pdfZoomIn'), () => changeZoom(1.25), '+'), fit));
  body.replaceChildren(controls, status, scroller);

  function go(page) {
    if (!Number.isSafeInteger(page) || page < 1 || page > pdf.numPages || page === current) {
      index.value = String(current);
      return;
    }
    current = page;
    scroller.scrollTo(0, 0);
    void draw();
  }

  function changeZoom(amount) {
    zoom = Math.min(4, Math.max(0.1, scale * amount));
    void draw();
  }

  async function draw() {
    const request = ++revision;
    renderTask?.cancel();
    const pageNumber = current;
    const stale = () => signal.aborted || request !== revision;
    index.value = String(pageNumber);
    previous.disabled = pageNumber === 1;
    next.disabled = pageNumber === pdf.numPages;
    fit.setAttribute('aria-pressed', String(zoom === null));
    try {
      const page = await pdf.getPage(pageNumber);
      if (stale()) return;
      const size = page.getViewport({ scale: 1 });
      width = scroller.clientWidth;
      scale = zoom ?? Math.min(4, Math.max(0.05, ((width || 600) - 18) / size.width));
      percent.textContent = `${Math.round(scale * 100)}%`;
      const viewport = page.getViewport({ scale });
      const ratio = Math.min(devicePixelRatio || 1, 4096 / viewport.width, 4096 / viewport.height);
      const canvas = h('canvas', {});
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      renderTask = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE,
        transform: [ratio, 0, 0, ratio, 0, 0] });
      await renderTask.promise;
      if (stale()) return;
      paper.replaceChildren(canvas);
      paper.dataset.rendered = String(pageNumber);
      status.hidden = true;
      page.cleanup();
    } catch {
      if (stale()) return;
      paper.replaceChildren();
      delete paper.dataset.rendered;
      status.textContent = t('preview.pdfPageFailed');
      status.hidden = false;
    }
  }

  resize = new ResizeObserver(() => {
    if (zoom === null && scroller.clientWidth > 0 && scroller.clientWidth !== width) void draw();
  });
  resize.observe(scroller);
  await draw();
  return pdf.numPages;
}
