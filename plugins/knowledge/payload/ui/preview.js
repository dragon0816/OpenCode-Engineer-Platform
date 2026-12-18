// 1 原始資料, right pane (1.0.5): the chosen raw file in two views.
// - 預覽 draws the file itself: HTML in a sandboxed frame with no scripts (sanitised first), PDF with pdf.js
//   (pdfview.js), PNG and JPEG as images, Markdown as safe Markdown, other text as text. Office files show their
//   converted text with 用系統開啟: OEP's Office preview lives in the workbench and an Application page cannot reach it
//   (its frame may load nothing but its own files and blob: URLs).
// - 原始碼 shows the file's own text for text types (HTML source, Markdown, CSV, …) and the stored text rendition (the
//   text the cards are made from) for everything else.
// The bytes come in ranges through the worker (rawbytes.js); see there for the job budget.
import { rawTextView } from './card.js';
import { bytes as sizeText, h } from './dom.js';
import { describe } from './errors.js';
import { t } from './i18n.js';
import { appendMarkdown } from './markdown.js';
import { renderPdf } from './pdfview.js';
import { AUTO_BYTES, loadBytes, loadedBytes, loadState, rangesFor } from './rawbytes.js';
import { app } from './state.js';

const extension = name => (/\.([a-z0-9]+)$/i.exec(String(name ?? ''))?.[1] ?? '').toLowerCase();
const kinds = {
  html: 'html', htm: 'html', xhtml: 'html', pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image',
  md: 'markdown', markdown: 'markdown',
  txt: 'text', text: 'text', csv: 'text', tsv: 'text', json: 'text', jsonl: 'text', xml: 'text', yaml: 'text', yml: 'text', log: 'text', ini: 'text',
  doc: 'office', docx: 'office', docm: 'office', ppt: 'office', pptx: 'office', pptm: 'office', xls: 'office', xlsx: 'office',
  xlsm: 'office', odt: 'office', odp: 'office', ods: 'office', rtf: 'office',
};
/** What 預覽 does with a file: 'html' | 'pdf' | 'image' | 'markdown' | 'text' | 'office' | 'other'. */
export const previewKind = name => kinds[extension(name)] ?? 'other';
const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
// Types whose 原始碼 is the file's own text rather than the rendition.
const textual = new Set(['html', 'markdown', 'text']);
const SOURCE_CHARS = 400_000; // characters of a file's own text shown at once

// ---- loading (one load at a time: the file on screen) ----

let active = null;
const failures = new Map();

/** Stops loading the file on screen (another file, another tab, another knowledge base). Loaded ranges are kept. */
export function stopPreviewLoad() {
  active?.controller.abort();
  active = null;
}

function startLoad(kb, item) {
  const key = kb + ':' + item.sha256;
  if (active?.key === key) return active;
  stopPreviewLoad();
  failures.delete(key);
  const state = { key, controller: new AbortController(), listeners: new Set() };
  state.promise = loadBytes(kb, item, { signal: state.controller.signal, onProgress: () => { for (const listen of state.listeners) listen(); } });
  state.promise.then(() => { if (active === state) active = null; }, error => {
    if (active === state) active = null;
    if (!state.controller.signal.aborted && error?.name !== 'AbortError') failures.set(key, error);
  });
  active = state;
  return state;
}

/**
 * The bytes of `item` for a view drawn into `box`: draws progress (or 載入預覽 for a large file) until they are there,
 * then calls `draw(bytes)`. Drawing the screen again joins the load in flight; it never starts a second one.
 */
function withBytes(box, kb, item, draw, redraw) {
  const ready = loadedBytes(item.sha256);
  if (ready) { draw(ready); return; }
  const key = kb + ':' + item.sha256;
  const failed = failures.get(key);
  if (failed) {
    box.replaceChildren(h('p', { class: 'error', role: 'alert', id: 'preview-error' }, failed.code === 'raw-missing' ? t('preview.missing') : describe(failed).text),
      // 再試一次 starts the load again at once, also for a large file that waited for 載入預覽 (review N9).
      h('button', { type: 'button', id: 'preview-retry', onclick: () => { failures.delete(key); startLoad(kb, item); redraw(); } }, t('action.retry')));
    return;
  }
  // An unknown size (null or empty) is unknown, not 0 bytes (review N8).
  const known = item.bytes === null || item.bytes === undefined || item.bytes === '' ? NaN : Number(item.bytes);
  const started = loadState(item.sha256).received > 0 || active?.key === key;
  if (!started && !(Number.isFinite(known) && known <= AUTO_BYTES)) {
    box.replaceChildren(h('p', { class: 'muted', id: 'preview-large' }, Number.isFinite(known)
      ? t('preview.large', { size: sizeText(known), count: rangesFor(known) }) : t('preview.unknownSize')),
    h('button', { type: 'button', id: 'preview-load', onclick: () => { startLoad(kb, item); redraw(); } }, t('preview.load')));
    return;
  }
  const state = startLoad(kb, item);
  const line = h('p', { class: 'muted', role: 'status', id: 'preview-loading' });
  const show = () => {
    const { received, size, waiting } = loadState(item.sha256);
    line.textContent = [size ? t('preview.loading', { percent: Math.min(100, Math.round(received * 100 / size)) }) : t('page.loading'),
      waiting ? t('preview.waiting') : ''].filter(Boolean).join(' ');
  };
  show();
  box.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), line);
  state.listeners.add(show);
  void state.promise.then(data => { if (box.isConnected) draw(data); }, () => { if (box.isConnected) redraw(); })
    .finally(() => state.listeners.delete(show));
}

// ---- text ----

/** A file's own text: BOM, then strict UTF-8, then the charset an HTML file names, then Big5 and windows-1252. */
export function decodeText(data, kind = 'text') {
  const head = data.subarray(0, 4);
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { /* another encoding */ }
  const labels = [];
  if (kind === 'html') {
    const named = /charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(data.subarray(0, 4096)));
    if (named) labels.push(named[1]);
  }
  for (const label of [...labels, 'big5', 'windows-1252']) {
    try { return new TextDecoder(label, { fatal: true }).decode(data); } catch { /* next */ }
  }
  return new TextDecoder('utf-8').decode(data);
}

function textBlock(text, id) {
  const shown = text.length > SOURCE_CHARS ? text.slice(0, SOURCE_CHARS) : text;
  return [text.length > SOURCE_CHARS ? h('p', { class: 'muted' }, t('preview.partText', { shown: SOURCE_CHARS, total: text.length })) : null,
    h('pre', { class: 'raw-body', tabindex: '0', id }, shown)];
}

// ---- HTML: sanitised, in a frame without scripts ----
// Copied and adapted from OEP's document preview (apps/web/src/document-preview.js, renderHTML): the same element and
// attribute allowlist, only inline raster images, and a sandboxed frame (sandbox="" — no scripts, no same origin, no
// forms, no navigation). Differences: the source is parsed with DOMParser (an inert document) instead of a template,
// links are not offered (the page has no browser of its own), and the frame's styles come from preview-frame.css.

const documentElements = new Set(`a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del
  details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p picture
  pre q rp rt ruby s samp section small span strong sub summary sup table tbody td th thead tfoot time tr u ul var wbr`.split(/\s+/));
const documentAttributes = new Set('class id title lang dir colspan rowspan scope start width height alt open role aria-label'.split(' '));
const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[\w+/]+=*$/i;

/** The HTML document the sandboxed frame shows: only allowlisted elements and attributes, no scripts or styles. */
export function sanitizedHtml(source) {
  const parsed = new DOMParser().parseFromString(String(source), 'text/html');
  const body = parsed.body ?? parsed.createElement('body');
  // The body's own attributes (onload, style, background, …) are never kept (review S4): only its children are.
  for (const attribute of [...body.attributes]) body.removeAttributeNode(attribute);
  for (const node of [...body.querySelectorAll('*')]) {
    if (!body.contains(node)) continue;
    const tag = node.localName;
    if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !documentElements.has(tag)) {
      node.remove();
      continue;
    }
    const src = tag === 'img' ? node.getAttribute('src') ?? '' : '';
    for (const attribute of [...node.attributes]) if (!documentAttributes.has(attribute.name)) node.removeAttributeNode(attribute);
    if (tag === 'img' && raster.test(src)) node.setAttribute('src', src);
  }
  const title = parsed.title ? `<title>${parsed.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</title>` : '';
  return `<!doctype html><html><head><meta charset="utf-8">${title}<link rel="stylesheet" href="preview-frame.css"></head>${body.outerHTML}</html>`;
}

function htmlFrame(text, name) {
  const frame = h('iframe', { class: 'html-preview', id: 'preview-html', title: t('preview.htmlTitle', { name }), sandbox: '', referrerpolicy: 'no-referrer' });
  frame.srcdoc = sanitizedHtml(text);
  return frame;
}

// ---- images ----

const imageURLs = new Map();
function imageURL(sha256, data, type) {
  let url = imageURLs.get(sha256);
  if (!url) {
    url = URL.createObjectURL(new Blob([data], { type }));
    imageURLs.set(sha256, url);
    while (imageURLs.size > 6) {
      const [oldest, link] = imageURLs.entries().next().value;
      URL.revokeObjectURL(link);
      imageURLs.delete(oldest);
    }
  }
  return url;
}

// ---- the pane ----

/**
 * The right pane for `item` ({ sha256, path, name, bytes?, converted? }) of knowledge base `kb`. `state.mode` is
 * 'preview' or 'source'; `onMode(mode)` switches. `cache` is the view's map of text renditions (rawTextView).
 */
export function previewPane(kb, item, state, { onMode, cache, onClose }) {
  const kind = previewKind(item.name || item.path);
  const mode = state.mode === 'source' ? 'source' : 'preview';
  const pane = h('section', { class: 'step preview-pane', id: 'raw-preview', 'aria-labelledby': 'raw-preview-title', dataset: { kind, mode } });
  const body = h('div', { class: 'preview-body', id: 'preview-body', role: 'region', 'aria-label': mode === 'source' ? t('preview.source') : t('preview.preview') });
  const redraw = () => pane.replaceWith(previewPane(kb, item, state, { onMode, cache, onClose }));
  const toggle = (value, label) => h('button', { type: 'button', id: `preview-mode-${value}`, 'aria-pressed': String(mode === value),
    onclick: () => { if (mode !== value) onMode(value); } }, label);
  const open = h('button', { type: 'button', id: 'preview-open', onclick: async () => {
    try { await app.core.call('nav.open', { target: 'repo-file', id: kb, path: item.path }); }
    catch (error) { body.prepend(h('p', { class: 'error', role: 'alert' }, describe(error).text)); }
  } }, t('preview.openSystem'));
  pane.append(
    h('div', { class: 'panel-head' },
      h('h2', { id: 'raw-preview-title' }, item.name || item.path),
      onClose ? h('button', { type: 'button', id: 'raw-preview-close', class: 'close', 'aria-label': t('preview.close'), onclick: onClose }, '✕') : null),
    h('div', { class: 'actions preview-actions' },
      h('div', { class: 'segmented', role: 'group', 'aria-label': t('preview.views') }, toggle('preview', t('preview.preview')), toggle('source', t('preview.source'))),
      open),
    body);

  if (mode === 'source') {
    if (textual.has(kind)) withBytes(body, kb, item, data => body.replaceChildren(...textBlock(decodeText(data, kind), 'preview-source')), redraw);
    else body.replaceChildren(rawTextView(kb, { sha256: item.sha256, path: item.path, name: item.name }, [], cache));
    return pane;
  }
  switch (kind) {
    case 'html':
      withBytes(body, kb, item, data => body.replaceChildren(htmlFrame(decodeText(data, 'html'), item.name || item.path)), redraw);
      break;
    case 'markdown':
      withBytes(body, kb, item, data => {
        const box = h('div', { class: 'markdown preview-markdown', id: 'preview-markdown' });
        appendMarkdown(box, decodeText(data), label => h('span', {}, label));
        body.replaceChildren(box);
      }, redraw);
      break;
    case 'text':
      withBytes(body, kb, item, data => body.replaceChildren(...textBlock(decodeText(data), 'preview-text')), redraw);
      break;
    case 'image':
      withBytes(body, kb, item, data => body.replaceChildren(h('img', { class: 'preview-image', id: 'preview-image', alt: item.name || '',
        src: imageURL(item.sha256, data, imageTypes[extension(item.name || item.path)] ?? 'image/png') })), redraw);
      break;
    case 'pdf':
      withBytes(body, kb, item, data => {
        const controller = new AbortController();
        const box = h('div', { class: 'pdf-view', id: 'preview-pdf' }, h('p', { class: 'muted', role: 'status' }, t('page.loading')));
        body.replaceChildren(box);
        // The document is closed when the pane leaves the screen (a new pane is drawn for every change).
        const watch = new MutationObserver(() => { if (!box.isConnected) { controller.abort(); watch.disconnect(); } });
        watch.observe(document.body, { childList: true, subtree: true });
        renderPdf(box, data, controller.signal).catch(() => {
          watch.disconnect(); // review N11: a failed document watches nothing any more
          if (controller.signal.aborted) return;
          box.replaceChildren(h('p', { class: 'error', role: 'alert', id: 'preview-pdf-error' }, t('preview.pdfFailed')));
        });
      }, redraw);
      break;
    default:
      // Office files and other types: the converted text, and the file itself opens in the system.
      body.replaceChildren(h('p', { class: 'muted', id: 'preview-fallback' }, kind === 'office' ? t('preview.office') : t('preview.other')),
        rawTextView(kb, { sha256: item.sha256, path: item.path, name: item.name }, [], cache));
  }
  return pane;
}

/** The right pane before a file is chosen. */
export function emptyPane() {
  return h('section', { class: 'step preview-pane', id: 'raw-preview', 'aria-labelledby': 'raw-preview-title' },
    h('h2', { id: 'raw-preview-title' }, t('preview.title')),
    h('p', { class: 'muted', id: 'preview-empty' }, t('preview.choose')));
}
