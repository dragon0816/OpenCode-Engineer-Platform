import { AnnotationMode, getDocument, PDFWorker, TextLayer } from '/pdfjs/build/pdf.mjs';
import { message, setAttribute, setText } from './i18n.js';

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label) setText(node, label);
  return node;
}

export async function renderPDF(body, bytes, signal, { slides = false } = {}) {
  signal.throwIfAborted();
  const port = new Worker('/pdfjs/build/pdf.worker.mjs', { type: 'module' });
  const worker = PDFWorker.create({ port });
  const loading = getDocument({ data: bytes, worker,
    cMapUrl: '/pdfjs/cmaps/', standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/',
    maxImageSize: 48_000_000, canvasMaxAreaInBytes: 64 * 1024 * 1024 });
  let renderTask;
  let textLayer;
  let resize;
  let revision = 0;
  const dispose = () => {
    resize?.disconnect();
    renderTask?.cancel();
    textLayer?.cancel();
    const stop = () => { worker.destroy(); port.terminate(); };
    const deadline = setTimeout(stop, 2000);
    void loading.destroy().catch(() => {}).finally(() => { clearTimeout(deadline); stop(); });
  };
  signal.addEventListener('abort', dispose, { once: true });
  let pdf;
  try {
    pdf = await Promise.race([loading.promise, new Promise((_, reject) => port.addEventListener('error', reject, { once: true }))]);
  } catch (error) {
    if (!signal.aborted) {
      signal.removeEventListener('abort', dispose);
      port.terminate();
      dispose();
    }
    throw error;
  }
  signal.throwIfAborted();

  let current = 1;
  let zoom = null;
  const controls = element('div', 'pdf-controls');
  const paper = element('div', 'pdf-paper');
  const scroller = element('div', 'pdf-scroll');
  const status = element('p', 'pdf-status');
  status.setAttribute('role', 'status');
  const button = (label, click, symbol) => {
    const control = element('button', undefined, symbol || label);
    control.type = 'button';
    setAttribute(control, 'aria-label', label);
    setAttribute(control, 'title', label);
    control.addEventListener('click', click);
    return control;
  };
  const previous = button(slides ? message('preview.slidePrevious') : message('preview.pdfPrevious'), () => go(current - 1), '‹');
  const next = button(slides ? message('preview.slideNext') : message('preview.pdfNext'), () => go(current + 1), '›');
  const index = element('input', 'pdf-page-index');
  index.type = 'number';
  index.min = '1';
  index.max = String(pdf.numPages);
  setAttribute(index, 'aria-label', slides ? message('preview.slidePage') : message('preview.pdfPage'));
  index.addEventListener('change', () => go(index.valueAsNumber));
  const count = element('span', 'pdf-page-count', `/ ${pdf.numPages}`);
  setAttribute(count, 'aria-label', slides ? message('preview.slideCount', { count: pdf.numPages }) : message('preview.pdfCount', { count: pdf.numPages }));
  const pages = element('div', 'pdf-controls');
  pages.append(previous, index, count, next);
  const out = button(message('preview.pdfZoomOut'), () => changeZoom(0.8), '−');
  const percent = element('output', 'pdf-zoom-value');
  setAttribute(percent, 'aria-label', message('preview.pdfZoom'));
  const plus = button(message('preview.pdfZoomIn'), () => changeZoom(1.25), '+');
  const fit = button(message('preview.pdfFitWidth'), () => { zoom = null; void draw(); });
  const zoomControls = element('div', 'pdf-controls');
  zoomControls.append(out, percent, plus, fit);
  controls.append(pages, zoomControls);
  setAttribute(scroller, 'aria-label', slides ? message('preview.slideDocument') : message('preview.pdfDocument'));
  scroller.tabIndex = 0;
  scroller.append(paper);
  body.replaceChildren(controls, status, scroller);
  let scale = 1;
  let width = -1;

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
    textLayer?.cancel();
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
      scale = zoom ?? Math.min(4, Math.max(0.05, (width - 18) / size.width));
      setText(percent, `${Math.round(scale * 100)}%`);
      const viewport = page.getViewport({ scale });
      const pixelRatio = Math.min(devicePixelRatio || 1, 4096 / viewport.width, 4096 / viewport.height);
      const canvas = element('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width * pixelRatio));
      canvas.height = Math.max(1, Math.floor(viewport.height * pixelRatio));
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      const text = element('div', 'pdf-text-layer');
      text.style.setProperty('--total-scale-factor', String(scale * viewport.userUnit));
      paper.dataset.rendered = '';
      textLayer = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
      const selection = textLayer.render().catch(() => {});
      renderTask = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE,
        transform: [pixelRatio, 0, 0, pixelRatio, 0, 0] });
      await Promise.all([renderTask.promise, selection]);
      if (stale()) return;
      paper.replaceChildren(canvas, text);
      paper.dataset.rendered = String(pageNumber);
      status.hidden = true;
      page.cleanup();
    } catch {
      if (stale()) return;
      paper.replaceChildren();
      setText(status, message('chat.could-not-preview-this-file-download-it'));
      status.hidden = false;
    }
  }

  resize = new ResizeObserver(() => {
    if (zoom === null && scroller.clientWidth > 0 && scroller.clientWidth !== width) void draw();
  });
  resize.observe(scroller);
  await draw();
}

/**
 * Draws the first page of a PDF into `canvas`, `width` CSS pixels wide, for the thumbnail of a PDF in the conversation
 * (owner request 2026-12-11). The document and its worker are closed as soon as the page is drawn. Returns the page count.
 */
export async function renderPDFThumbnail(canvas, bytes, width, signal) {
  signal?.throwIfAborted();
  const port = new Worker('/pdfjs/build/pdf.worker.mjs', { type: 'module' });
  const worker = PDFWorker.create({ port });
  const loading = getDocument({ data: bytes, worker,
    cMapUrl: '/pdfjs/cmaps/', standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/',
    maxImageSize: 16_000_000, canvasMaxAreaInBytes: 16 * 1024 * 1024 });
  try {
    const pdf = await Promise.race([loading.promise, new Promise((_, reject) => port.addEventListener('error', reject, { once: true }))]);
    signal?.throwIfAborted();
    const page = await pdf.getPage(1);
    const scale = width / page.getViewport({ scale: 1 }).width;
    const viewport = page.getViewport({ scale });
    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
    canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE, transform: [ratio, 0, 0, ratio, 0, 0] }).promise;
    page.cleanup();
    return pdf.numPages;
  } finally {
    await loading.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}
