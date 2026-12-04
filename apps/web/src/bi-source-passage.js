import { request } from './api.js';
import { openBrowserLink, externalURL, renderHTML } from './document-preview.js';
import { joinText, message, resolveText, setAttribute, setText } from './i18n.js';

function decodeHTML(base64, charset) {
  const bytes = Uint8Array.fromBase64(base64);
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
  const utf8 = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const meta = /<meta[^>]+charset=["']?([a-z0-9_-]+)/i.exec(new TextDecoder().decode(bytes.subarray(0, 4096)))?.[1];
  for (const encoding of [utf16 || utf8 && 'utf-8', meta, charset, 'utf-8']) {
    if (!encoding) continue;
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch { /* Try the next encoding from the conversion's detection order. */ }
  }
  throw new Error('HTML preview encoding');
}

export async function showSavedCopy(api, target, title, id, signal, citation) {
  const { base64, charset, images } = await api.call('bi.originalhtml', { id }, signal);
  const refs = new Map();
  for (const { asset, urls } of images) for (const url of urls) if (!refs.has(url)) refs.set(url, asset);
  const assets = new Map();
  return renderHTML(target, new Response(decodeHTML(base64, charset)), resolveText(title), signal, {
    ...citation, showLinks: false,
    imageSource(img) {
      const responsive = [...(img.parentElement?.matches('picture') ? img.parentElement.querySelectorAll('source') : []), img]
        .flatMap(node => (node.getAttribute('srcset') ?? '').split(',').map(entry => entry.trim().split(/\s+/, 1)[0]));
      const candidates = ['data-src', 'data-original', 'data-lazy-src'].map(attr => img.getAttribute(attr))
        .concat(responsive, img.getAttribute('src'));
      return candidates.map(ref => refs.get(ref)).find(Boolean);
    },
    loadImage(asset) {
      if (!assets.has(asset)) assets.set(asset, api.call('bi.conversionasset', { id, asset }, signal)
        .then(({ mime, base64 }) => 'data:' + mime + ';base64,' + base64).catch(() => undefined));
      return assets.get(asset);
    },
  });
}

export function sourceViews(api, { body, signal }, run, title, converted, citation, savedFirst = false) {
  const address = externalURL(run.source.url);
  const controls = document.createElement('div');
  controls.className = 'bi-actions bi-source-views';
  controls.setAttribute('role', 'group');
  setAttribute(controls, 'aria-label', message('biSource.view'));
  if (address) openBrowserLink(address, message('biSource.original'), controls, signal);
  if (address || run.source.originalHTML) body.append(controls);
  if (!run.source.originalHTML) {
    body.append(converted);
    return;
  }
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const savedCopy = document.createElement('div');
  const hint = document.createElement('p');
  hint.className = 'bi-source-saved-hint';
  setText(hint, address ? message('biSource.savedCopyWebHint') : message('biSource.savedCopyHint'));
  const preview = document.createElement('div');
  savedCopy.append(hint, preview);
  const htmlTab = document.createElement('button');
  const textTab = document.createElement('button');
  for (const [control, view, label] of [[htmlTab, 'saved', message('biSource.savedCopy')], [textTab, 'converted', message('biSource.converted')]]) {
    control.type = 'button';
    control.dataset.biSourceView = view;
    setText(control, label);
  }
  let pending;
  function select(showHTML) {
    htmlTab.setAttribute('aria-pressed', String(showHTML));
    textTab.setAttribute('aria-pressed', String(!showHTML));
    savedCopy.hidden = !showHTML;
    converted.hidden = showHTML;
  }
  function report(label) {
    setText(status, label ?? '');
    status.hidden = !label;
  }
  function unavailable(label) {
    if (signal.aborted) return;
    report(label);
    select(false);
    if (document.activeElement === htmlTab) textTab.focus();
    htmlTab.disabled = true;
  }
  function openSavedCopy() {
    select(true);
    if (pending) return;
    report(message('chat.loading-preview'));
    pending = showSavedCopy(api, preview, title, run.id, signal, citation)
      .then(found => {
        if (signal.aborted) return;
        if (found) report();
        else unavailable(message('biSource.quoteUnavailable'));
      })
      .catch(() => unavailable(message('chat.could-not-load-the-preview')));
  }
  htmlTab.addEventListener('click', openSavedCopy);
  textTab.addEventListener('click', () => select(false));
  controls.append(htmlTab, textTab);
  body.append(status, savedCopy, converted);
  if (savedFirst) openSavedCopy();
  else select(false);
}

export function sourceSegment(sourceId) {
  const match = /^source-extract-[a-f0-9]{64}-(\d+)$/.exec(sourceId ?? '');
  return match ? Number(match[1]) : undefined;
}

export function highlightQuote(excerpt, text, quote = '', offset) {
  const start = offset >= 0 && text.slice(offset, offset + quote.length) === quote ? offset : text.indexOf(quote);
  if (!quote || start < 0) {
    excerpt.textContent = text;
    return;
  }
  const mark = document.createElement('mark');
  mark.textContent = quote;
  excerpt.replaceChildren(text.slice(0, start), mark, text.slice(start + quote.length));
  return mark;
}

export function sourceLocation(locator = '', { segment, sourceId, ocr } = {}) {
  const recognized = /^(.*) \[OCR: (.+)\]$/.exec(locator);
  const place = recognized?.[1] ?? locator;
  const engine = ocr?.engine ?? recognized?.[2];
  const paragraph = Number.isSafeInteger(segment) && segment > 0 ? segment : sourceSegment(sourceId);
  const edited = /^owner-markdown:[a-f0-9]{64}:\d+:(\d+)-(\d+)$/.exec(place);
  const row = /#row=(\d+)$/.exec(place);
  const original = message('biMarkdown.originalVersion');
  let location;
  if (edited) {
    location = joinText([message('biMarkdown.editedVersion'), paragraph && message('biMarkdown.paragraph', { number: paragraph }),
      message('biMarkdown.characters', { first: Number(edited[1]) + 1, last: Number(edited[2]) })]);
  } else if (/^paragraph:\d+$/.test(place)) {
    location = joinText([original, message('biMarkdown.paragraph', { number: Number(place.slice(10)) })]);
  } else if (/^page:\d+$/.test(place)) {
    location = joinText([original, message('biMarkdown.page', { number: Number(place.slice(5)) })]);
  } else if (/^image:\d+$/.test(place)) {
    location = joinText([original, message('biMarkdown.image', { number: Number(place.slice(6)) })]);
  } else if (/^#L\d+(?:-L\d+)?$/.test(place)) {
    const [first, last = first] = place.slice(2).split('-L');
    location = first === last ? message('biMarkdown.lineNumber', { number: first }) : message('biMarkdown.lines', { first, last });
  } else if (row) {
    location = message('biMarkdown.rowNumber', { number: Number(row[1]) });
  } else if (/^markdown:\d+-\d+$/.test(place)) {
    const [first, last] = place.slice(9).split('-').map(Number);
    location = message('biMarkdown.characters', { first: first + 1, last });
  } else if (/^#[\p{L}][\p{L} -]{0,60}$/u.test(place) && !/[a-f0-9]{40,}/i.test(place)) {
    location = message('biMarkdown.section', { title: place.slice(1) });
  } else if (paragraph) {
    location = joinText([original, message('biMarkdown.paragraph', { number: paragraph })]);
  } else {
    location = message('cards.source-passage');
  }
  return joinText([location, engine && message('biOcr.evidence', { engine })]);
}

export async function loadEditedPassage(locator, quote, signal) {
  if (!locator.startsWith('owner-markdown:')) return { text: quote };
  try {
    const passage = await request('/api/knowledge/conversion-passage', { data: { locator }, signal });
    if (typeof passage.text === 'string' && passage.text.includes(quote)) return passage;
  } catch { /* Portable editions can open their frozen excerpt without the local conversion. */ }
  return { text: quote };
}
