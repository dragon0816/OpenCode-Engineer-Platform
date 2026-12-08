// Localizes the external images of an attached HTML file when it is attached, so viewing never contacts another host
// (owner decision Q8, DECISIONS 2026-12-08). Each image becomes a `data:` image inside the stored file. An image that
// cannot be fetched safely stays as a placeholder (its alt text), and the attach itself still succeeds.
//
// Images are found in `<img>`, in `<picture><source srcset>`, and in CSS `url(...)` inside `style` attributes and
// `<style>` blocks. The page is not parsed into a DOM here: the stored file is sanitized again by the web renderer, whose
// CSP allows only `data:` images. A reference this scan misses can therefore only stay unloaded, never reach the network
// at view time.
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { specialIpv4 } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { AttachmentError, attachmentFileLimit } from '../../../../packages/knowledge/src/bi/attachments.ts';

export type ImageTransport = {
  /** IPv4 addresses for a host name. The caller refuses the whole answer when any address is special-use. */
  lookup(host: string, signal: AbortSignal): Promise<string[]>;
  request: typeof httpsRequest;
  /** Tests only: shorter time limits than the 8 s per hop and 30 s in total. */
  hopTimeoutMs?: number;
  totalTimeoutMs?: number;
};

export const imageLimit = 1024 * 1024;
export const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const maxImages = 64;
const maxRedirects = 3;
const hopTimeout = 8_000;
const totalTimeout = 30_000;
const concurrency = 4;

export const defaultImageTransport: ImageTransport = {
  async lookup(host, signal) {
    const answers = await Promise.race([dnsLookup(host, { family: 4, all: true }), new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    })]);
    return answers.map(({ address }) => address);
  },
  request: httpsRequest,
};

export class ImageRefused extends Error {
  readonly reason: 'address' | 'scheme' | 'type' | 'size' | 'status' | 'redirect' | 'timeout' | 'network';
  constructor(reason: ImageRefused['reason']) {
    super('Image refused: ' + reason);
    this.reason = reason;
  }
}

// An attached page is viewed from no address of its own, so a protocol-relative `//host/x.png` loads over HTTPS.
const absolute = (value: string) => value.startsWith('//') ? 'https:' + value : value;

/**
 * Only absolute HTTPS URLs with a public host name are fetched. File and UNC paths (`\\host\share`, `file:`), other schemes,
 * credentials in the URL, explicit ports, IP literals in any notation (the URL parser turns decimal, hex and octal forms
 * into dotted ones) and single-label names such as a file server's are refused before any lookup.
 */
export function imageURL(value: string, base?: URL) {
  const raw = value.trim();
  if (!raw || raw.length > 2048 || /^(?:\\\\|[a-z]:[\\/])/i.test(raw) || raw.includes('\\')) throw new ImageRefused('scheme');
  let url: URL;
  try { url = base ? new URL(absolute(raw), base) : new URL(absolute(raw)); } catch { throw new ImageRefused('scheme'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !host || isIP(host)) {
    throw new ImageRefused(url.protocol === 'https:' && isIP(host) ? 'address' : 'scheme');
  }
  if (!host.replace(/\.$/, '').includes('.')) throw new ImageRefused('address');
  url.hash = '';
  return url;
}

export function imageType(type: string, bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > imageLimit) return false;
  if (type === 'image/png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (type === 'image/jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (type === 'image/gif') return /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'));
  return type === 'image/webp' && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
}

function hop(url: URL, address: string, transport: ImageTransport, signal: AbortSignal) {
  return new Promise<{ redirect?: string; type?: string; bytes?: Buffer }>((resolve, reject) => {
    const upstream = transport.request(url, {
      signal, family: 4, method: 'GET',
      // Connect only to the address that was checked, so a second lookup cannot return a different one.
      lookup: (_host, options, callback) => options?.all ? (callback as unknown as (error: null, list: { address: string; family: 4 }[]) => void)(null, [{ address, family: 4 }]) :
        callback(null, address, 4),
      headers: { Accept: imageTypes.join(', '), 'Accept-Encoding': 'identity' },
    }, response => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;
        if (typeof location !== 'string') reject(new ImageRefused('redirect'));
        else resolve({ redirect: location });
        response.destroy();
        return;
      }
      const type = (response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      const encoding = response.headers['content-encoding'];
      const declared = Number(response.headers['content-length']);
      if (status !== 200 || encoding && encoding !== 'identity' || !(imageTypes as readonly string[]).includes(type) ||
          Number.isFinite(declared) && declared > imageLimit) {
        // Settle before destroying: destroying emits the stream's own error and abort events.
        reject(new ImageRefused(status !== 200 ? 'status' : declared > imageLimit ? 'size' : 'type'));
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > imageLimit) {
          reject(new ImageRefused('size'));
          response.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', () => reject(new ImageRefused('network')));
      response.on('aborted', () => reject(new ImageRefused('network')));
      response.on('end', () => resolve({ type, bytes: Buffer.concat(chunks) }));
    });
    upstream.on('error', error => reject(error instanceof ImageRefused ? error : new ImageRefused(signal.aborted ? 'timeout' : 'network')));
    upstream.end();
  });
}

/** Fetches one image. Redirects are followed only to HTTPS URLs that pass the same checks, at most three times. */
export async function fetchImage(value: string, transport: ImageTransport, stop: AbortSignal, base?: URL) {
  let url = imageURL(value, base);
  for (let redirects = 0; ; redirects++) {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(transport.hopTimeoutMs ?? hopTimeout)]);
    let addresses: string[];
    try { addresses = await transport.lookup(url.hostname, signal); }
    catch { throw new ImageRefused(signal.aborted ? 'timeout' : 'network'); }
    // Every answer must be a public IPv4 address, so a host cannot mix a public and a private record.
    if (!addresses.length || addresses.some(address => isIP(address) !== 4 || specialIpv4(address))) throw new ImageRefused('address');
    const result = await hop(url, addresses[0], transport, signal);
    if (result.redirect === undefined) {
      if (!imageType(result.type!, result.bytes!)) throw new ImageRefused('type');
      return { type: result.type!, bytes: result.bytes! };
    }
    if (redirects >= maxRedirects) throw new ImageRefused('redirect');
    url = imageURL(result.redirect, url);
  }
}

type Attributes = [string, string | undefined][];
type Image = { type: string; bytes: Buffer };

// A `<style>` block, or any start tag. Comments and scripts are not special-cased: see the header.
const markup = /<style\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/style\s*>|<([a-z][a-z0-9-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const styleBlock = /^(<style\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)(<\/style\s*>)$/i;
const attribute = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const cssURL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]*))\s*\)/gi;
const rasterData = /^data:(image\/(?:png|jpeg|gif|webp));base64,([\w+/]+=*)$/i;
const sourceAttributes = new Set(['src', 'srcset', 'sizes', 'data-src', 'data-srcset', 'data-original', 'data-lazy-src', 'loading', 'decoding',
  'fetchpriority', 'crossorigin', 'referrerpolicy', 'usemap', 'ismap']);

function decodeEntities(value: string) {
  return value.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (match, decimal, hex, name) => {
    if (name) return ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' } as Record<string, string>)[name.toLowerCase()];
    const point = decimal ? Number(decimal) : parseInt(hex, 16);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}
const escapeAttribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

function parseTag(tag: string, name: string): Attributes {
  const attributes: Attributes = [];
  const body = tag.slice(name.length + 1, tag.endsWith('/>') ? -2 : -1);
  for (const match of body.matchAll(attribute)) {
    const value = match[2] ?? match[3] ?? match[4];
    attributes.push([match[1].toLowerCase(), value === undefined ? undefined : decodeEntities(value)]);
  }
  return attributes;
}

const valueOf = (attributes: Attributes, name: string) => attributes.find(([key]) => key === name)?.[1]?.trim();
const firstCandidate = (srcset: string | undefined) => srcset?.split(',')[0]?.trim().split(/\s+/, 1)[0];

function candidate(attributes: Attributes) {
  return valueOf(attributes, 'data-src') || valueOf(attributes, 'data-original') || valueOf(attributes, 'data-lazy-src') ||
    valueOf(attributes, 'src') || firstCandidate(valueOf(attributes, 'srcset') ?? valueOf(attributes, 'data-srcset')) || '';
}

/** Image references in CSS. In-document references such as `url(#mask)` are not images to fetch. */
function cssReferences(css: string) {
  return [...css.matchAll(cssURL)].map(match => (match[1] ?? match[2] ?? match[3] ?? '').trim()).filter(value => value && !value.startsWith('#'));
}

/** CSS with each image reference stored as a `data:` image or replaced by `none`, which every image property accepts. */
function rewriteCSS(css: string, data: (reference: string) => string | undefined) {
  return css.replace(cssURL, (whole, double, single, bare) => {
    const reference = (double ?? single ?? bare ?? '').trim();
    if (!reference || reference.startsWith('#')) return whole;
    const stored = data(reference);
    return stored ? `url("${stored}")` : 'none';
  });
}

function serialize(name: string, attributes: Attributes) {
  const parts = attributes.map(([key, value]) => value === undefined ? key : `${key}="${escapeAttribute(value)}"`);
  return '<' + name + (parts.length ? ' ' + parts.join(' ') : '') + '>';
}

const withStyle = (attributes: Attributes, data: (reference: string) => string | undefined) =>
  attributes.map(([key, value]): [string, string | undefined] => key === 'style' && value !== undefined ? [key, rewriteCSS(value, data)] : [key, value]);

function placeholderText(reference: string, base?: URL) {
  try {
    const url = base ? new URL(absolute(reference), base) : new URL(absolute(reference));
    return '[' + (decodeURIComponent(url.pathname.split('/').pop() || '') || url.hostname) + ']';
  } catch { return '[image]'; }
}

/**
 * One place in the page that refers to images: its image references in page order, and how it reads when a given set of
 * them is stored. A reference that is not stored becomes a placeholder.
 */
type Slot = { index: number; text: string; references: string[]; render(data: (reference: string) => string | undefined): string };

function slots(html: string, base?: URL): Slot[] {
  const found: Slot[] = [];
  for (const match of html.matchAll(markup)) {
    const text = match[0];
    const block = !match[1] && styleBlock.exec(text);
    if (block) {
      const [, open, css, close] = block;
      const references = cssReferences(css);
      if (references.length) found.push({ index: match.index, text, references, render: data => open + rewriteCSS(css, data) + close });
      continue;
    }
    const name = match[1].toLowerCase();
    if (name !== 'img' && name !== 'source' && !/\bstyle\s*=/i.test(text)) continue;
    const attributes = parseTag(text, name);
    const style = cssReferences(valueOf(attributes, 'style') ?? '');
    if (name === 'img') {
      const reference = candidate(attributes);
      found.push({ index: match.index, text, references: [...(reference ? [reference] : []), ...style], render: data => {
        const src = reference ? data(reference) : undefined;
        const kept: Attributes = withStyle(attributes, data).filter(([key]) => !sourceAttributes.has(key) && !key.startsWith('on'));
        if (!src && !kept.some(([key, value]) => key === 'alt' && value?.trim())) {
          const alt = kept.findIndex(([key]) => key === 'alt');
          if (alt >= 0) kept.splice(alt, 1);
          kept.push(['alt', placeholderText(reference, base)]);
        }
        return serialize('img', src ? [...kept, ['src', src]] : kept);
      } });
    } else if (name === 'source') {
      // A `<picture>` source: stored as a one-candidate srcset, or dropped so the browser falls back to the `<img>`.
      const reference = firstCandidate(valueOf(attributes, 'srcset') ?? valueOf(attributes, 'data-srcset'));
      if (!reference) continue;
      found.push({ index: match.index, text, references: [reference, ...style], render: data => {
        const src = data(reference);
        if (!src) return '';
        const kept = withStyle(attributes, data).filter(([key]) => !['src', 'srcset', 'data-srcset', 'type'].includes(key) && !key.startsWith('on'));
        return serialize('source', [...kept, ['type', /^data:([^;]+);/.exec(src)![1]], ['srcset', src]]);
      } });
    } else if (style.length) {
      found.push({ index: match.index, text, references: style, render: data => serialize(name, withStyle(attributes, data)) });
    }
  }
  return found;
}

export type LocalizedHTML = { html: string; localized: number; failed: number; kept: number };

/**
 * Rewrites every image reference to a stored `data:` image or a placeholder. Existing raster `data:` images are kept.
 * Images that would push the file over the 2 MiB attachment limit become placeholders; only a page over 2 MiB without its
 * images fails.
 */
export async function localizeImages(html: string, signal: AbortSignal, transport: ImageTransport = defaultImageTransport,
  stored?: (reference: string) => Image | undefined, base?: URL): Promise<LocalizedHTML> {
  const places = slots(html, base);
  const inline = (reference: string) => {
    const match = rasterData.exec(reference);
    return Boolean(match && imageType(match[1].toLowerCase(), Buffer.from(match[2], 'base64')));
  };
  const references = [...new Set(places.flatMap(({ references }) => references).filter(value => !rasterData.test(value)))];
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(transport.totalTimeoutMs ?? totalTimeout)]);
  const fetched = new Map<string, Image | undefined>();
  // At most 64 distinct images are fetched; the rest stay placeholders.
  const queue = references.slice(0, maxImages);
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const local = stored?.(next);
      if (local) {
        fetched.set(next, local);
        continue;
      }
      try { fetched.set(next, await fetchImage(next, transport, deadline, base)); }
      catch { fetched.set(next, undefined); }
    }
  }));
  signal.throwIfAborted();

  // Every image first becomes its placeholder (valid inline images stay): the smallest the page can be. Images are then
  // stored in page order while the exact size of each rewritten place still fits, so the estimate never undercounts and an
  // image that does not fit becomes a placeholder instead of failing the attach.
  const counts = { localized: 0, failed: 0, kept: 0 };
  const accepted = places.map(({ references }) => new Set(references.filter(inline)));
  const render = (index: number, chosen: Set<string>) => places[index].render(reference => {
    if (!chosen.has(reference)) return;
    if (inline(reference)) return reference;
    const image = fetched.get(reference)!;
    return `data:${image.type};base64,${image.bytes.toString('base64')}`;
  });
  const output = places.map((_place, index) => render(index, accepted[index]));
  let size = Buffer.byteLength(html) + places.reduce((total, { text }, index) => total + Buffer.byteLength(output[index]) - Buffer.byteLength(text), 0);
  if (size > attachmentFileLimit) throw new AttachmentError('attachment-too-large');
  for (const [index, { references }] of places.entries()) {
    for (const reference of new Set(references)) {
      if (inline(reference)) {
        counts.kept++;
        continue;
      }
      if (!fetched.get(reference)) {
        counts.failed++;
        continue;
      }
      const chosen = new Set([...accepted[index], reference]);
      const trial = render(index, chosen);
      const extra = Buffer.byteLength(trial) - Buffer.byteLength(output[index]);
      if (size + extra > attachmentFileLimit) {
        counts.failed++;
        continue;
      }
      accepted[index] = chosen;
      output[index] = trial;
      size += extra;
      counts.localized++;
    }
  }
  let result = '';
  let at = 0;
  for (const [index, { index: start, text }] of places.entries()) {
    result += html.slice(at, start) + output[index];
    at = start + text.length;
  }
  return { html: result + html.slice(at), ...counts };
}
