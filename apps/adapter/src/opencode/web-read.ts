import { Resolver } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { documentWorker } from '../bi/document-worker.ts';

export const webReadMaxBytes = 2 * 1024 * 1024;
export const webReadMaxText = 12_000;
const maxRedirects = 4;
const privateAddresses = new BlockList();
// Special-use IPv4 ranges, with the network prefix length followed by the four octets.
for (const [prefix, ...octets] of [
  [8, 0, 0, 0, 0], [8, 10, 0, 0, 0], [10, 100, 64, 0, 0], [8, 127, 0, 0, 0],
  [16, 169, 254, 0, 0], [12, 172, 16, 0, 0], [24, 192, 0, 0, 0], [24, 192, 0, 2, 0],
  [24, 192, 88, 99, 0], [16, 192, 168, 0, 0], [15, 198, 18, 0, 0], [24, 198, 51, 100, 0],
  [24, 203, 0, 113, 0], [3, 224, 0, 0, 0],
] as const) privateAddresses.addSubnet(octets.join('.'), prefix);
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  privateAddresses.addSubnet(address, prefix, 'ipv6');
}

export function publicAddress(address: string) {
  const family = isIP(address);
  return family === 4 ? !privateAddresses.check(address) :
    family === 6 && globalIPv6.check(address, 'ipv6') && !privateAddresses.check(address, 'ipv6');
}

const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
export function publicHostname(host: string) {
  const name = host.replace(/\.$/, '');
  const labels = name.split('.');
  return name.length <= 253 && labels.length >= 2 && labels.every(label => domainLabel.test(label)) &&
    !/(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|onion|test|invalid|example|alt|arpa)$/i.test(name);
}

export function webURL(value: string) {
  if (!value || value.length > 2048 || /[\x00-\x20\x7f\\]/.test(value) || !/^https?:\/\//i.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.href.length > 2048) return;
  for (const name of url.searchParams.keys()) {
    if (/^(?:access[-_]?token|api[-_]?key|authorization|cookie|credential|key|password|secret|signature|sig|token|x-amz-.+|x-goog-.+)$/i.test(name)) return;
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!(isIP(host) ? publicAddress(host) : publicHostname(host))) return;
  url.hash = '';
  return url;
}

export class WebReadError extends Error {}

type Lookup = (host: string, signal: AbortSignal) => Promise<string[]>;
type Request = (url: URL, address: string, signal: AbortSignal) => Promise<import('node:http').IncomingMessage>;

export async function resolvePublic(host: string, signal: AbortSignal) {
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const qualified = host.endsWith('.') ? host : host + '.';
    const answers = await Promise.all([resolver.resolve4(qualified), resolver.resolve6(qualified)].map(async lookup => {
      try { return await lookup; }
      catch (error) {
        if (['ENOTFOUND', 'ENODATA'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
        throw error;
      }
    }));
    return answers.flat();
  } finally {
    signal.removeEventListener('abort', cancel);
    resolver.cancel();
  }
}

export const requestPinned: Request = async (url, address, signal) => new Promise((resolve, reject) => {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  // Keep the original Host and TLS identity, but connect only to the checked DNS answer.
  // A fresh socket also prevents connection reuse and ignores environment HTTP proxies.
  const outgoing = request(url, {
    agent: false, family: isIP(address), rejectUnauthorized: true, signal, maxHeaderSize: 16 * 1024,
    lookup: (_host, _options, callback) => callback(null, address, isIP(address)),
    headers: { accept: 'text/html, text/plain, application/pdf, application/json, text/*', 'accept-encoding': 'identity' },
  }, resolve);
  outgoing.once('error', reject);
  outgoing.end();
});

const redirects = new Set([301, 302, 303, 307, 308]);

export function webReader(lookup = resolvePublic as Lookup, request = requestPinned) {
  return async (value: string, parent: AbortSignal, authorize: () => void) => {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(15_000)]);
    let target = webURL(value);
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (!target) throw new WebReadError('web-read-public-url-required');
      authorize();
      const host = target.hostname.replace(/^\[|\]$/g, '');
      const addresses = isIP(host) ? [host] : await lookup(host, signal);
      if (!addresses.length || addresses.some(address => !publicAddress(address))) {
        throw new WebReadError('web-read-public-url-required');
      }
      signal.throwIfAborted();
      authorize();
      // Avoid a second DNS lookup in the HTTP client (DNS rebinding).
      const response = await request(target, addresses[0], signal);
      try {
        const status = response.statusCode ?? 0;
        if (redirects.has(status)) {
          if (hop === maxRedirects) throw new WebReadError('web-read-redirect-limit');
          const location = response.headers.location;
          const redirect = location && URL.parse(location, target);
          target = redirect && !/[\x00-\x20\x7f\\]/.test(location) ? webURL(redirect.href) : undefined;
          continue;
        }
        if (status !== 200) throw new WebReadError('web-read-unavailable');
        const header = response.headers['content-type'] ?? '';
        const mime = header.split(';', 1)[0].trim().toLowerCase();
        if (!/^(?:text\/[a-z0-9.+-]+|application\/(?:pdf|(?:[a-z0-9.+-]+\+)?json|xhtml\+xml))$/.test(mime) ||
            !['identity', undefined].includes(response.headers['content-encoding']?.toLowerCase())) {
          throw new WebReadError('web-read-content-type');
        }
        let bytes = 0;
        if (Number(response.headers['content-length']) > webReadMaxBytes) throw new WebReadError('web-read-size-limit');
        const chunks: Buffer[] = [];
        for await (const chunk of response as AsyncIterable<Buffer>) {
          bytes += chunk.length;
          if (bytes > webReadMaxBytes) throw new WebReadError('web-read-size-limit');
          chunks.push(chunk);
        }
        const fetchedAt = new Date().toISOString();
        const charset = /;\s*charset\s*=\s*["']?([a-z0-9_-]{1,40})/i.exec(header)?.[1] ?? '';
        const data = Buffer.concat(chunks, bytes);
        const format = mime === 'text/html' || mime === 'application/xhtml+xml' ? 'html' : mime === 'application/pdf' ? 'pdf' : 'text';
        let extracted: { title: string; text: string; truncated: boolean };
        if (format === 'text') {
          let decoder: TextDecoder;
          try { decoder = new TextDecoder(charset || 'utf-8'); }
          catch { decoder = new TextDecoder(); }
          const body = decoder.decode(data).trim();
          extracted = { title: '', text: body.slice(0, webReadMaxText).toWellFormed(), truncated: body.length > webReadMaxText };
        } else {
          extracted = await documentWorker(['web-read', format, charset, String(webReadMaxText)], data, signal);
        }
        if (!extracted.text) throw new WebReadError('web-read-empty');
        signal.throwIfAborted();
        authorize();
        return { ...extracted, title: extracted.title || target.hostname, url: target.href, fetchedAt,
          ...(extracted.truncated && { notice: 'The readable extract was truncated.' }) };
      } finally { response.destroy(); }
    }
    throw new WebReadError('web-read-redirect-limit');
  };
}
