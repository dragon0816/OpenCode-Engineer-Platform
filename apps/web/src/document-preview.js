import { message, setAttribute, setText } from './i18n.js';
import { request } from './api.js';
import { appendMarkdown } from './markdown.js';
import { showBrowserHandoff } from './browser-handoff.js';
import { googleEmbed } from './google-embed.js';

const documentElements = new Set(`a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del
  details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p picture
  pre q rp rt ruby s samp section small span strong sub summary sup table tbody td th thead tfoot time tr u ul var wbr`.split(/\s+/));
const documentAttributes = new Set('class id title lang dir colspan rowspan scope start width height alt open role aria-label'.split(' '));
// In-page links stay usable without scripts. A plain "#id" in srcdoc resolves against the parent page's URL,
// while "about:srcdoc#id" is a same-document fragment navigation inside the sandboxed frame.
const fragment = /^#[^\s\x00-\x1f\x7f]{1,256}$/;
const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[\w+/]+=*$/i;
const textBlocks = 'address,article,aside,blockquote,caption,dd,div,dt,figcaption,footer,h1,h2,h3,h4,h5,h6,header,li,main,nav,p,pre,section,summary,td,th';

export const htmlFile = (name) => /\.html?$/i.test(name);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) setText(node, text);
  if (className) node.className = className;
  return node;
}

export function externalURL(value) {
  try {
    const url = new URL(value);
    if (url.href.length <= 2048 && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Relative paths and other schemes stay inactive. */ }
}

export function openBrowserLink(url, label, body, signal) {
  const button = element('button', label);
  button.type = 'button';
  button.className = 'preview-browser';
  const status = element('span');
  status.setAttribute('role', 'status');
  button.addEventListener('click', async () => {
    try { await request('/api/preview/open', { data: { url }, signal }); }
    catch { if (!signal?.aborted) setText(status, message('preview.openFailed')); }
  });
  body.append(button, status);
  return button;
}

export function standaloneHTML(path) {
  const link = element('a', message('chat.open-in-browser'));
  link.href = '/document-preview.html#' + path;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function markQuote(fragment, quote) {
  const words = quote.trim().split(/\s+/).map(word => RegExp.escape(word));
  if (!words[0]) return false;
  const pattern = new RegExp(words.join('\\s+'));
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: node => node.nodeType === Node.TEXT_NODE || node.localName === 'br' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
  });
  let block;
  let text = '';
  let parts = [];
  function highlight() {
    const match = pattern.exec(text);
    if (!match) return false;
    const end = match.index + match[0].length;
    let first = true;
    for (const { node, at } of parts) {
      const start = Math.max(0, match.index - at);
      const last = Math.min(node.length, end - at);
      if (start >= last) continue;
      const mark = element('mark');
      mark.dataset.previewQuote = first ? 'start' : 'part';
      first = false;
      mark.textContent = node.data.slice(start, last);
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.localName === 'details') parent.open = true;
      }
      node.replaceWith(node.data.slice(0, start), mark, node.data.slice(last));
    }
    return true;
  }
  for (let node; (node = walker.nextNode());) {
    const parent = node.parentElement?.closest(textBlocks);
    if (parent !== block) {
      if (highlight()) return true;
      block = parent;
      text = '';
      parts = [];
    }
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push({ node, at: text.length });
      text += node.data;
    } else text += ' ';
  }
  return highlight();
}

// The app's CSP keeps the HTML parser from applying `style` attributes, so `node.style` stays empty for parsed markup.
// A constructed sheet reads the declarations instead. Only the first rule's declarations are kept, and they come back
// serialized by the browser, so an attribute value cannot add rules of its own.
function inlineStyle(node) {
  const value = node.getAttribute('style');
  if (!value) return '';
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('x{' + value + '}');
    return sheet.cssRules[0]?.style?.cssText ?? '';
  } catch {
    return node.style.cssText;
  }
}

export async function renderHTML(body, response, title, signal, { quote, locator, imageSource, loadImage, showLinks = true, allowInlineImages = true, inPageLinks = false } = {}) {
  if (Number(response.headers.get('Content-Length')) > 2 * 1024 * 1024) throw new Error('HTML preview size');
  const source = await response.text();
  signal.throwIfAborted();
  if (source.length > 2 * 1024 * 1024) throw new Error('HTML preview size');
  const nonce = document.querySelector('meta[name="oep-preview-style"]')?.content;
  if (!nonce) throw new Error('HTML preview CSP');
  const template = document.createElement('template');
  template.innerHTML = source;
  const links = new Map();
  const images = [...template.content.querySelectorAll('img')].map(node =>
    ({ node, asset: imageSource?.(node), src: node.getAttribute('src') }));
  const styles = [`body{margin:1.25rem;font:16px/1.55 system-ui,sans-serif;color:#1b2630;background:white;overflow-wrap:anywhere}
    img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}th,td{padding:.3em .55em;border:1px solid #cbd5e1}
    pre{white-space:pre-wrap}`];
  let rule = 0;
  for (const node of template.content.querySelectorAll('*')) {
    if (!template.content.contains(node)) continue;
    const tag = node.localName;
    // A <picture> source stays only as one inline raster image (attachments store their sources that way).
    if (tag === 'source' && node.namespaceURI === 'http://www.w3.org/1999/xhtml' && node.parentElement?.localName === 'picture' &&
        allowInlineImages && raster.test(node.getAttribute('srcset') ?? '')) {
      for (const attr of [...node.attributes]) if (!['srcset', 'media', 'type'].includes(attr.name)) node.removeAttributeNode(attr);
      continue;
    }
    if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !documentElements.has(tag)) {
      if (tag === 'style' && node.namespaceURI === 'http://www.w3.org/1999/xhtml') styles.push(node.textContent);
      node.remove();
      continue;
    }
    const url = showLinks && tag === 'a' && externalURL(node.getAttribute('href'));
    if (url && links.size < 50 && !links.has(url)) links.set(url, node.textContent.trim().slice(0, 160) || url);
    const inline = inlineStyle(node);
    const jump = inPageLinks && tag === 'a' && fragment.exec(node.getAttribute('href') ?? '')?.[0];
    for (const attr of [...node.attributes]) {
      if (!documentAttributes.has(attr.name) && !(inPageLinks && tag === 'a' && attr.name === 'name')) node.removeAttributeNode(attr);
    }
    if (jump) node.setAttribute('href', 'about:srcdoc' + jump);
    if (inline) {
      node.setAttribute('data-preview-style', ++rule);
      styles.push(`[data-preview-style="${rule}"]{${inline}}`);
    }
  }
  const anchor = locator?.startsWith('#') && template.content.getElementById(locator.slice(1));
  if (quote && !(anchor && markQuote(anchor, quote)) && !markQuote(template.content, quote)) return false;
  await Promise.all(images.map(async ({ node, src, asset }) => {
    if (!template.content.contains(node) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
    const value = (asset && await loadImage(asset)) || (allowInlineImages && src);
    if (value && raster.test(value)) node.setAttribute('src', value);
  }));
  signal.throwIfAborted();
  if (quote) styles.push(`
    [data-preview-quote]{background:#ffe36e!important;color:#1b2630!important}
    [data-preview-quote="start"]{scroll-initial-target:nearest!important;scroll-margin-block:1rem}
  `);
  const frame = element('iframe', undefined, 'html-preview');
  frame.title = title;
  frame.setAttribute('sandbox', '');
  frame.referrerPolicy = 'no-referrer';
  const policy = `default-src 'none'; script-src 'none'; style-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none'`;
  // A fresh document starts with our policy. The source never supplies its head, active elements or navigation attributes.
  const content = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<style nonce="${nonce}">${styles.join('\n').replaceAll('<', '\\3c ')}</style><body>${template.innerHTML}</body>`;
  body.replaceChildren(frame);
  // The document is created only once the page has laid the frame out. The sandboxed frame runs in its own process, and a
  // document parsed before the frame had its size chose each <picture> source against a 0-wide view and never chose
  // again, so a source with a width media query showed its fallback (DECISIONS 2026-12-12).
  // A frame in a hidden or collapsed container reports width 0 first; it waits until it is shown with a real width.
  const sized = new ResizeObserver((entries) => {
    if (!entries.some((entry) => entry.contentRect.width > 0)) return;
    sized.disconnect();
    if (signal.aborted) return;
    frame.addEventListener('load', () => { frame.dataset.loaded = 'true'; }, { once: true });
    frame.srcdoc = content;
  });
  sized.observe(frame);
  signal.addEventListener('abort', () => sized.disconnect(), { once: true });
  if (links.size) {
    const details = element('details', undefined, 'preview-links');
    details.append(element('summary', message('preview.links')));
    const list = element('ul');
    for (const [url, label] of links) {
      const row = element('li');
      const button = openBrowserLink(url, label, row, signal);
      button.dataset.uiContent = '';
      list.append(row);
    }
    details.append(list);
    body.append(details);
  }
  return true;
}

export function bindReaderLinks(body, openPanel) {
  for (const link of body.querySelectorAll('a')) {
    if (link.origin === location.origin && /^#(?:oep-doc=|doctor=|assistant=)/.test(link.hash)) continue;
    const url = externalURL(link.href);
    if (!url) continue;
    const button = element('button', undefined, 'reader-link');
    button.type = 'button';
    button.dataset.readerUrl = url;
    button.append(...link.childNodes);
    button.addEventListener('click', () => openReader(openPanel, url, button));
    link.replaceWith(button);
  }
}

/**
 * Google Slides, Docs, Sheets and Drive file links open Google's own embed page in the panel. The adapter checks (without
 * any account) whether the file is shared publicly and the panel says clearly when Google will refuse to show it.
 */
const googleKinds = { slides: () => message('google.slides'), document: () => message('google.document'),
  spreadsheet: () => message('google.spreadsheet'), drive: () => message('google.drive') };

function openGoogle(openPanel, google, opener) {
  const kind = googleKinds[google.kind]();
  const { body, signal } = openPanel(JSON.stringify(['google', google.embed]), kind, opener);
  if (body.childElementCount) return;
  const actions = element('div', undefined, 'file-actions');
  openBrowserLink(google.open, message('chat.open-in-browser'), actions, signal);
  const status = element('p', message('google.checking'), 'google-embed-status');
  status.setAttribute('role', 'status');
  const frame = element('iframe', undefined, 'google-embed');
  frame.dataset.googleKind = google.kind;
  setAttribute(frame, 'title', message('google.frame', { kind }));
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation');
  frame.setAttribute('allow', 'fullscreen');
  frame.setAttribute('allowfullscreen', '');
  frame.src = google.embed;
  body.append(actions, status, frame);
  void request('/api/preview/google', { data: { url: google.open }, signal }).then(({ sharing }) => {
    if (signal.aborted) return;
    status.dataset.sharing = sharing;
    setText(status, sharing === 'public' ? message('google.public') : sharing === 'private' ? message('google.private', { kind })
      : message('google.unknown', { kind }));
  }).catch(() => {
    if (signal.aborted) return;
    status.dataset.sharing = 'unknown';
    setText(status, message('google.unknown', { kind }));
  });
}

export function openReader(openPanel, value, opener) {
  const url = externalURL(value);
  if (!url) return;
  const google = googleEmbed(url);
  if (google) return openGoogle(openPanel, google, opener);
  const { body, signal, setTitle } = openPanel(JSON.stringify(['web-reader', url]), message('preview.reader'), opener);
  if (body.childElementCount) return;
  const actions = element('div', undefined, 'file-actions');
  openBrowserLink(url, message('chat.open-in-browser'), actions, signal);
  body.append(actions);
  const status = element('p', message('chat.loading-preview'));
  status.setAttribute('role', 'status');
  body.append(status);
  const issues = {
    blocked: message('preview.readerBlocked'), timeout: message('preview.readerTimeout'),
    unsupported: message('preview.readerUnsupported'), empty: message('preview.readerEmpty'),
    unavailable: message('preview.readerUnavailable'),
    'proxy-unreachable': message('web.network-proxy-unreachable'), 'proxy-auth': message('web.network-proxy-auth'),
    'proxy-blocked': message('web.network-proxy-blocked'), 'proxy-upstream': message('web.network-proxy-upstream'),
    dns: message('web.network-dns'), script: message('web.read-script'),
  };
  void load().catch(() => {
    if (!signal.aborted) setText(status, message('preview.readerFailed'));
  });

  async function load() {
    let result;
    do {
      status.hidden = false;
      result = await request('/api/preview/reader', { data: { url }, signal });
      if (result.issue !== 'handoff' || signal.aborted) break;
      status.hidden = true;
      await showBrowserHandoff(body, signal);
    } while (!signal.aborted);
    if (signal.aborted) return;
    const { source, title, markdown, issue } = result;
    if (typeof markdown !== 'string' || !markdown.trim()) {
      setText(status, Object.hasOwn(issues, issue) ? issues[issue] : issues.empty);
      return;
    }
    if (title) setTitle(title);
    const article = element('article', undefined, 'external-reader');
    const origin = new URL(source);
    const address = element('p', message('preview.source', { url: origin.host + origin.pathname }));
    address.dataset.uiContent = '';
    const text = element('div');
    text.dataset.uiContent = '';
    appendMarkdown(text, markdown);
    if (text.firstElementChild?.matches('h2') && text.firstElementChild.textContent === title) text.firstElementChild.remove();
    for (const link of text.querySelectorAll('a')) {
      const value = externalURL(link.href);
      const controls = element('span');
      if (value) openBrowserLink(value, link.textContent, controls, signal);
      else controls.textContent = link.textContent;
      link.replaceWith(controls);
    }
    article.append(address, text);
    body.insertBefore(article, actions);
    status.remove();
  }
}
