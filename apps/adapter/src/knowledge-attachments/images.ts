// Localizes the external images of an attached HTML file when it is attached, so viewing never contacts another host
// (owner decision Q8, DECISIONS 2026-12-08). Each image becomes a `data:` image inside the stored file. An image that
// cannot be fetched safely stays as a placeholder (its alt text), and the attach itself still succeeds.
//
// The page is not parsed into a DOM here: the stored file is sanitized again by the web renderer, whose CSP allows only
// `data:` images. A reference this scan misses can therefore only stay unloaded, never reach the network at view time.
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { specialIpv4 } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { AttachmentError, attachmentFileLimit } from '../../../../packages/knowledge/src/bi/attachments.ts';

export type ImageTransport = {
  /** IPv4 addresses for a host name. The caller refuses the whole answer when any address is special-use. */
  lookup(host: string, signal: AbortSignal): Promise<string[]>;
  request: typeof httpsRequest;
};

export const imageLimit = 1024 * 1024;
export const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
const maxRedirects = 3;
const maxImages = 64;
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

/**
 * Only absolute HTTPS URLs with a host name are fetched. File and UNC paths (`\\host\share`, `file:`), other schemes,
 * credentials in the URL, explicit ports and IP literals are refused before any lookup.
 */
export function imageURL(value: string, base?: URL) {
  const raw = value.trim();
  if (!raw || raw.length > 2048 || /^(?:\\\\|\/\/|[a-z]:[\\/])/i.test(raw) || raw.includes('\\')) throw new ImageRefused('scheme');
  let url: URL;
  try { url = base ? new URL(raw, base) : new URL(raw); } catch { throw new ImageRefused('scheme'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !host || isIP(host)) {
    throw new ImageRefused(url.protocol === 'https:' && isIP(host) ? 'address' : 'scheme');
  }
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
    const signal = AbortSignal.any([stop, AbortSignal.timeout(hopTimeout)]);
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

const imageTag = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const attribute = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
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

function parseTag(tag: string) {
  const attributes: [string, string | undefined][] = [];
  const body = tag.slice(4, tag.endsWith('/>') ? -2 : -1);
  for (const match of body.matchAll(attribute)) {
    const value = match[2] ?? match[3] ?? match[4];
    attributes.push([match[1].toLowerCase(), value === undefined ? undefined : decodeEntities(value)]);
  }
  return attributes;
}

function candidate(attributes: [string, string | undefined][]) {
  const value = (name: string) => attributes.find(([key]) => key === name)?.[1]?.trim();
  const srcset = (value('srcset') ?? value('data-srcset'))?.split(',')[0]?.trim().split(/\s+/, 1)[0];
  return value('data-src') || value('data-original') || value('data-lazy-src') || value('src') || srcset || '';
}

function rebuild(attributes: [string, string | undefined][], src: string | undefined, fallback: string) {
  const kept = attributes.filter(([name]) => !sourceAttributes.has(name) && !name.startsWith('on'));
  if (!src && !kept.some(([name, value]) => name === 'alt' && value?.trim())) {
    const index = kept.findIndex(([name]) => name === 'alt');
    if (index >= 0) kept.splice(index, 1);
    kept.push(['alt', fallback]);
  }
  const parts = kept.map(([name, value]) => value === undefined ? name : `${name}="${escapeAttribute(value)}"`);
  if (src) parts.push(`src="${src}"`);
  return '<img' + (parts.length ? ' ' + parts.join(' ') : '') + '>';
}

function placeholderText(reference: string) {
  try {
    const url = new URL(reference);
    return '[' + (decodeURIComponent(url.pathname.split('/').pop() || '') || url.hostname) + ']';
  } catch { return '[image]'; }
}

export type LocalizedHTML = { html: string; localized: number; failed: number; kept: number };

/**
 * Rewrites every `<img>` to a stored `data:` image or a placeholder. Existing raster `data:` images are kept. Images that
 * would push the file over the 2 MiB attachment limit become placeholders; only a page over 2 MiB without its images fails.
 */
export async function localizeImages(html: string, signal: AbortSignal, transport: ImageTransport = defaultImageTransport,
  stored?: (reference: string) => { type: string; bytes: Buffer } | undefined, base?: URL): Promise<LocalizedHTML> {
  const tags = [...html.matchAll(imageTag)].map(match => ({ index: match.index, text: match[0], attributes: parseTag(match[0]) }));
  const references = [...new Set(tags.map(({ attributes }) => candidate(attributes)).filter(value => value && !rasterData.test(value)))];
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(totalTimeout)]);
  const fetched = new Map<string, { type: string; bytes: Buffer } | undefined>();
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
  // Every image first becomes its placeholder (or stays, for a valid inline image): the smallest the page can be. Images are
  // then stored in page order while the exact size of each rewritten tag still fits, so the estimate never undercounts and
  // an image that does not fit becomes a placeholder instead of failing the attach.
  const counts = { localized: 0, failed: 0, kept: 0 };
  const plain = tags.map(({ attributes }) => {
    const reference = candidate(attributes);
    const inline = rasterData.exec(reference);
    const keep = Boolean(inline && imageType(inline[1].toLowerCase(), Buffer.from(inline[2], 'base64')));
    if (keep) counts.kept++;
    return { reference, keep, text: rebuild(attributes, keep ? reference : undefined, placeholderText(reference)) };
  });
  let size = Buffer.byteLength(html) + tags.reduce((total, { text }, index) => total + Buffer.byteLength(plain[index].text) - Buffer.byteLength(text), 0);
  if (size > attachmentFileLimit) throw new AttachmentError('attachment-too-large');
  const output = plain.map(({ text }) => text);
  for (const [index, { attributes }] of tags.entries()) {
    const { reference, keep } = plain[index];
    if (keep) continue;
    const image = reference ? fetched.get(reference) : undefined;
    const stored = image && rebuild(attributes, `data:${image.type};base64,${image.bytes.toString('base64')}`, placeholderText(reference));
    const extra = stored ? Buffer.byteLength(stored) - Buffer.byteLength(output[index]) : 0;
    if (stored && size + extra <= attachmentFileLimit) {
      output[index] = stored;
      size += extra;
      counts.localized++;
    } else counts.failed++;
  }
  let result = '';
  let at = 0;
  for (const [index, { index: start, text }] of tags.entries()) {
    result += html.slice(at, start) + output[index];
    at = start + text.length;
  }
  return { html: result + html.slice(at), ...counts };
}
