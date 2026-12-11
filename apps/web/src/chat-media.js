// Inline previews of images and PDFs in the conversation (owner request 2026-12-11). They use only files the page is
// already served: the conversation's attachments and the files a helper produced. An image opens larger in a dialog; a
// PDF shows its first page and opens the existing PDF preview. Each preview is made once and reused by later refreshes.
import { request } from './api.js';
import { message, setAttribute, setText } from './i18n.js';

const imageTypes = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'],
  ['webp', 'image/webp'], ['bmp', 'image/bmp']]);
const items = new Map();

/**
 * Keeps at most `limit` previews. Previews no longer on the page go first, oldest first; `keep` (the one just made)
 * stays. An evicted preview's object URL is revoked, so its image bytes are let go.
 */
export function evictMedia(entries, limit, keep, revoke = url => URL.revokeObjectURL(url)) {
  while (entries.size > limit) {
    const keys = [...entries.keys()].filter(key => key !== keep);
    if (!keys.length) return;
    const key = keys.find(candidate => !entries.get(candidate).button?.isConnected) ?? keys[0];
    const entry = entries.get(key);
    entries.delete(key);
    entry.objectURL?.then(revoke, () => {});
  }
}
const thumbnailWidth = 168;
const largest = 20 * 1024 * 1024;
let dialog;

/** 'image', 'pdf' or undefined for a file by its type and name. */
export function mediaKind(file) {
  const extension = String(file.name ?? '').split('.').at(-1).toLowerCase();
  if (file.mime === 'application/pdf' || extension === 'pdf') return 'pdf';
  if ([...imageTypes.values()].includes(file.mime) || imageTypes.has(extension)) return 'image';
}

function viewer() {
  if (dialog?.isConnected) return dialog;
  dialog = document.createElement('dialog');
  dialog.className = 'chat-media-dialog';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'chat-media-close';
  setText(close, '×');
  setAttribute(close, 'aria-label', message('chat.media-close'));
  close.addEventListener('click', () => dialog.close());
  const figure = document.createElement('figure');
  figure.append(document.createElement('img'), document.createElement('figcaption'));
  dialog.append(close, figure);
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  document.body.append(dialog);
  return dialog;
}

function showImage(source, name, opener) {
  const view = viewer();
  const image = view.querySelector('img');
  image.src = source;
  image.alt = name;
  view.querySelector('figcaption').textContent = name;
  setAttribute(view, 'aria-label', message('chat.media-image-label', { name }));
  view.addEventListener('close', () => { if (opener.isConnected) opener.focus({ preventScroll: true }); }, { once: true });
  view.showModal();
}

/** An image's address: the attachment preview, or a typed copy of a helper file, which is served as plain bytes. */
async function imageSource(entry) {
  if (!entry.typed) return entry.source;
  entry.objectURL ??= request(entry.source, { raw: true }).then(async response => {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > largest) throw new Error('too large');
    return URL.createObjectURL(new Blob([bytes], { type: entry.typed }));
  });
  return entry.objectURL;
}

const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    entry.target.oepLoad?.();
  }
}, { rootMargin: '300px 0px' }) : undefined;

function lazily(element, load) {
  element.oepLoad = () => { element.oepLoad = undefined; void load(); };
  if (observer) observer.observe(element);
  else element.oepLoad();
}

/**
 * One preview button. `file` has a name and mime; `source` is the address of the image or the PDF bytes; `openPDF`
 * opens the existing PDF preview. The same file at the same address reuses its button.
 */
export function mediaItem(file, source, { openPDF, typed } = {}) {
  const kind = mediaKind(file);
  if (!kind) return;
  const key = kind + '\0' + source;
  let entry = items.get(key);
  if (!entry) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-media-item';
    button.dataset.media = kind;
    const frame = document.createElement('span');
    frame.className = 'chat-media-frame';
    const name = document.createElement('span');
    name.className = 'chat-media-name';
    name.textContent = file.name;
    button.append(frame, name);
    entry = { button, source, typed: kind === 'image' && typed ? imageTypes.get(file.name.split('.').at(-1).toLowerCase()) : undefined };
    items.set(key, entry);
    if (kind === 'image') {
      setAttribute(button, 'aria-label', message('chat.media-open-image', { name: file.name }));
      const image = document.createElement('img');
      image.alt = '';
      image.decoding = 'async';
      image.addEventListener('load', () => { button.dataset.loaded = 'true'; });
      image.addEventListener('error', () => { button.dataset.loaded = 'error'; });
      frame.append(image);
      lazily(button, async () => {
        try { image.src = await imageSource(entry); }
        catch { button.dataset.loaded = 'error'; }
      });
      button.addEventListener('click', async () => {
        try { showImage(await imageSource(entry), file.name, button); }
        catch { button.dataset.loaded = 'error'; }
      });
    } else {
      setAttribute(button, 'aria-label', message('chat.media-open-pdf', { name: file.name }));
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      frame.append(canvas);
      const badge = document.createElement('span');
      badge.className = 'chat-media-badge';
      badge.textContent = 'PDF';
      frame.append(badge);
      lazily(button, async () => {
        try {
          const response = await request(source, { raw: true });
          const bytes = await response.arrayBuffer();
          if (bytes.byteLength > largest * 2) throw new Error('too large');
          const { renderPDFThumbnail } = await import('./pdf-preview.js');
          const pages = await renderPDFThumbnail(canvas, bytes, thumbnailWidth);
          button.dataset.loaded = 'true';
          button.dataset.pages = String(pages);
        } catch { button.dataset.loaded = 'error'; }
      });
      button.addEventListener('click', () => button.oepOpen?.(button));
    }
    evictMedia(items, 300, key);
  }
  // The conversation's current context opens the PDF; a reused button gets the newest one.
  if (openPDF) entry.button.oepOpen = openPDF;
  // A refresh moves the button into a new message list. Observing it again asks for a fresh visibility check, which a
  // moved element does not always get, so a preview that is still waiting loads once it is on screen.
  if (entry.button.oepLoad && observer) { observer.unobserve(entry.button); observer.observe(entry.button); }
  return entry.button;
}

/** A strip of previews under a message, or undefined when there is nothing to show. */
export function mediaStrip(buttons, label) {
  const shown = buttons.filter(Boolean);
  if (!shown.length) return;
  const strip = document.createElement('div');
  strip.className = 'chat-media';
  strip.setAttribute('role', 'group');
  setAttribute(strip, 'aria-label', label);
  strip.append(...shown);
  return strip;
}
