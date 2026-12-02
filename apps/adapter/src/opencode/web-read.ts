import { lookup as systemLookup, Resolver } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { promisify } from 'node:util';
import { brotliDecompress, gunzip, inflate, inflateRaw, type ZlibOptions } from 'node:zlib';
import { documentWorker, DocumentWorkerError } from '../bi/document-worker.ts';
import { directRoute, NetworkError, requestThroughProxy, type SystemNetwork } from './system-proxy.ts';
import { acceptLanguage, edgeUserAgent } from './web-identity.ts';

export const webReadMaxBytes = 2 * 1024 * 1024;
export const webReadMaxText = 12_000;
export const previewReadMaxText = 48_000;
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

// This computer's own addresses: loopback and unspecified, also as IPv4-mapped IPv6.
const localAddresses = new BlockList();
localAddresses.addSubnet('127.0.0.0', 8);
localAddresses.addSubnet('0.0.0.0', 8);
localAddresses.addAddress('::1', 'ipv6');
localAddresses.addAddress('::', 'ipv6');
localAddresses.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
localAddresses.addSubnet('::ffff:0.0.0.0', 104, 'ipv6');

/**
 * Model-initiated web access (web read, rendered read, agent browser, web test) reaches public and intranet hosts since
 * the owner directive of 2026-11-30 (DECISIONS, 1.0.23 gates). Only this computer's own addresses stay out of reach, so
 * a page or a model cannot call OEP, the LLM Gateway or other local services.
 */
export function reachableAddress(address: string) {
  const family = isIP(address);
  return family === 4 ? !localAddresses.check(address) : family === 6 && !localAddresses.check(address, 'ipv6');
}

/** Any well-formed host name, intranet single-label names included, except localhost. */
export function reachableHostname(host: string) {
  const name = host.replace(/\.$/, '').toLowerCase();
  return name.length > 0 && name.length <= 253 && name.split('.').every(label => domainLabel.test(label)) &&
    !/(?:^|\.)localhost$/.test(name);
}

/** Public internet hosts only: still used for search engine domains and result pages. */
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
  if (!(isIP(host) ? reachableAddress(host) : reachableHostname(host))) return;
  url.hash = '';
  return url;
}

/**
 * A page the owner opened from a link (the link reader panel). Any HTTP(S) host is accepted, including intranet names
 * and private addresses (DECISIONS 2026-11-27, link reader panel). Only non-web schemes and embedded credentials are refused.
 */
export function ownerWebURL(value: string) {
  if (!value || value.length > 4096 || /[\x00-\x20\x7f\\]/.test(value) || !/^https?:\/\//i.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || !url.hostname) return;
  url.hash = '';
  return url;
}

/** The HTML extraction marks images as attachments. A web extract keeps only their alternative text. */
export function readableMarkdown(text: string) {
  return text.replace(/!\[([^\]\n]{0,300})\]\(bi-asset:[a-z]+:\d+\)/g, (_match, alt: string) => alt === 'SVG' ? '' : alt)
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A CAPTCHA, human check or sign-in wall handed to the owner in OEP's dedicated Edge window. */
export type ReadHandoff = { kind: 'captcha' | 'sign-in'; url: string; message: { 'zh-TW': string; en: string } };

export class WebReadError extends Error {
  /** Set when a rendered read of this URL may succeed where the static read failed. */
  readonly render?: URL;
  readonly handoff?: ReadHandoff;
  constructor(code: string, render?: URL, handoff?: ReadHandoff) {
    super(code);
    this.render = render;
    this.handoff = handoff;
  }
}

/** A short reason a page could not be read, so the model can try another source. */
export type WebReadIssue = 'blocked' | 'timeout' | 'empty' | 'unsupported' | 'unavailable' | 'handoff' | 'script' |
  'proxy-unreachable' | 'proxy-auth' | 'proxy-blocked' | 'proxy-upstream' | 'dns';
/** Network issues that a browser read would meet in the same way, so it is not tried. */
export const networkReadErrors = ['web-read-proxy-unreachable', 'web-read-proxy-auth', 'web-read-proxy-blocked',
  'web-read-proxy-upstream', 'web-read-dns'];
const issues: Record<string, WebReadIssue> = {
  'web-read-proxy-unreachable': 'proxy-unreachable', 'web-read-proxy-auth': 'proxy-auth', 'web-read-proxy-blocked': 'proxy-blocked',
  'web-read-proxy-upstream': 'proxy-upstream', 'web-read-dns': 'dns', 'web-read-script-required': 'script',
  'web-read-timeout': 'timeout', 'web-read-empty': 'empty', 'web-read-unavailable': 'blocked',
  'web-read-public-url-required': 'blocked', 'web-read-redirect-limit': 'blocked', 'web-read-content-type': 'unsupported',
  'web-read-size-limit': 'unsupported', 'web-read-encoding': 'unsupported',
  'web-read-handoff': 'handoff', 'web-read-handoff-pending': 'handoff',
};
export function webReadIssue(error: unknown): WebReadIssue {
  if ((error as Error | undefined)?.name === 'TimeoutError') return 'timeout';
  return error instanceof WebReadError && issues[error.message] || 'unavailable';
}

type Lookup = (host: string, signal: AbortSignal) => Promise<string[]>;
type Request = (url: URL, address: string, signal: AbortSignal) => Promise<import('node:http').IncomingMessage>;
type Extract = { title: string; text: string; truncated: boolean };
export type WebPage = Extract & { url: string; fetchedAt: string; notice?: string; rendered?: true };
export type RenderedReadOptions = {
  /** The owner opened this page from a link. Any host is allowed; see ownerWebURL. */
  ownerInitiated?: boolean;
  /** Hand a CAPTCHA, human check or sign-in wall to the owner. Defaults to true. */
  handoff?: boolean;
};
/** Reads a page in OEP's browser within an optional time limit. It must call authorize before every network effect. */
export type RenderedRead = (url: URL, signal: AbortSignal, authorize: () => void, limit?: number,
  options?: RenderedReadOptions) => Promise<Extract & { url: string }>;
export type ReadOptions = RenderedReadOptions & {
  /** Called before each browser read, which is a separate audited web-read effect. */
  rendering?: (url: string) => void;
  /** The caller's total time for this read. The static read and the browser read share it. */
  budget?: number;
};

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

/** Many sites refuse clients without a browser identity. Present the same regular Edge identity as browser search. */
export const readHeaders = () => ({
  accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,application/pdf;q=0.8,application/json;q=0.7,text/*;q=0.6,*/*;q=0.1',
  'accept-encoding': 'gzip, deflate, br', 'accept-language': acceptLanguage(true), 'user-agent': edgeUserAgent(),
});

export const requestPinned: Request = async (url, address, signal) => new Promise((resolve, reject) => {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  // Keep the original Host and TLS identity, but connect only to the checked DNS answer.
  // A fresh socket also prevents connection reuse and ignores environment HTTP proxies.
  const outgoing = request(url, {
    agent: false, family: isIP(address), rejectUnauthorized: true, signal, maxHeaderSize: 16 * 1024,
    lookup: (_host, _options, callback) => callback(null, address, isIP(address)),
    headers: readHeaders(),
  }, resolve);
  outgoing.once('error', reject);
  outgoing.end();
});

const redirects = new Set([301, 302, 303, 307, 308]);
// Sites answer these when they refuse plain HTTP clients or want a browser check first.
const renderStatuses = new Set([202, 401, 403, 429, 503]);
const challengeHeaders = ['cf-mitigated', 'x-amzn-waf-action'];
const challengeText = /enable javascript|javascript (?:is )?(?:required|disabled)|captcha|are you a (?:robot|human)|verify (?:that )?you are (?:a )?human|checking your browser|just a moment|access denied|請稍候|人機驗證/i;
/** An HTML page with less readable text than this is usually a script-rendered shell. */
export const renderedTextThreshold = 400;
const staticBudget = 15_000;
// With a browser fallback, the static read leaves time for the browser inside the caller's budget.
const staticBudgetBeforeRender = 8_000;
type Decoder = (data: Buffer, options: ZlibOptions, callback: (error: Error | null, result: Buffer) => void) => void;
const decoders: Record<string, Decoder> = { gzip: gunzip, 'x-gzip': gunzip, br: brotliDecompress,
  // Servers send either zlib-wrapped or raw deflate data under the same header.
  deflate: (data, options, callback) =>
    (data.length > 1 && (data[0] & 0x0f) === 8 && ((data[0] << 8) | data[1]) % 31 === 0 ? inflate : inflateRaw)(data, options, callback) };

async function decode(data: Buffer, encoding: string) {
  if (encoding === 'identity') return data;
  try {
    return await promisify(decoders[encoding])(data, { maxOutputLength: webReadMaxBytes });
  } catch (error) {
    // Decompressed bytes count toward the same limit as plain bytes.
    throw new WebReadError((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'web-read-size-limit' : 'web-read-encoding');
  }
}

const dropped = (error: unknown) => ['ECONNRESET', 'EPIPE', 'EPROTO', 'ERR_STREAM_PREMATURE_CLOSE']
  .includes((error as NodeJS.ErrnoException).code ?? '') || /socket hang up/i.test((error as Error)?.message ?? '');

/** Resolves a name the owner asked for with the operating system, so intranet names and the hosts file work. */
export async function resolveSystem(host: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const cancel = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const answers = await Promise.race([systemLookup(host, { all: true, order: 'ipv4first' }), aborted.promise]);
    return answers.map(({ address }) => address);
  } finally { signal.removeEventListener('abort', cancel); }
}

const scriptNotice = 'This page builds its content with JavaScript, and OEP’s browser could not render it, so only its static text is shown.';
/** How long a read waits for the local DNS when a proxy will resolve the name anyway. */
const proxiedLookupBudget = 2_000;
export const dnsFailure = (error: unknown) =>
  ['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'ENODATA'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');

// Model reads resolve names with the operating system too, so intranet names and the hosts file work.
// With a system proxy (network), a read goes through the proxy that Windows chooses for its URL.
export function webReader(lookup = resolveSystem as Lookup, request = requestPinned, render?: RenderedRead,
  ownerLookup = resolveSystem as Lookup, network?: SystemNetwork) {
  return async (value: string, parent: AbortSignal, authorize: () => void, options: ReadOptions = {}): Promise<WebPage> => {
    const started = performance.now();
    const owner = options.ownerInitiated === true;
    const parse = owner ? ownerWebURL : webURL;
    const maxText = owner ? previewReadMaxText : webReadMaxText;
    const budget = options.budget ?? Infinity;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(Math.floor(Math.min(budget,
      render ? Math.min(staticBudgetBeforeRender, budget * 0.6) : staticBudget)))]);
    let target = parse(value);
    let fallback: WebPage | undefined;
    let failure: WebReadError;
    try {
      const page = await readStatic();
      if (!page.renderable || !render) return page.result;
      fallback = page.result;
    } catch (error) {
      parent.throwIfAborted();
      const timedOut = signal.aborted;
      // Some sites stall or reset clients that do not look like a browser. A browser read may still succeed.
      // An intranet page the owner opened may use a company certificate that only Edge trusts.
      const ownerRetry = owner && !(error instanceof WebReadError && ['web-read-content-type', 'web-read-size-limit',
        'web-read-encoding', ...networkReadErrors].includes(error.message));
      if (!render || !target || !(ownerRetry || (error instanceof WebReadError ? error.render : timedOut || dropped(error)))) {
        throw timedOut ? new WebReadError('web-read-timeout') : error;
      }
      failure = error instanceof WebReadError ? error : new WebReadError(timedOut ? 'web-read-timeout' : 'web-read-unavailable');
    }
    let denied: { error: unknown } | undefined;
    const guarded = () => {
      try { authorize(); }
      catch (error) { denied = { error }; throw error; }
    };
    try {
      const url = new URL(fallback?.url ?? target!.href);
      guarded();
      // Each browser read is its own audited web-read effect.
      options.rendering?.(url.href);
      // Leave a little time for the caller to collect the result before its own deadline.
      const page = await render(url, parent, guarded, Number.isFinite(budget) ? budget - (performance.now() - started) - 300 : undefined,
        { ownerInitiated: owner, handoff: options.handoff });
      guarded();
      if (fallback && page.text.length <= fallback.text.length) return fallback;
      return { ...page, title: page.title || url.hostname, fetchedAt: new Date().toISOString(), rendered: true,
        ...(page.truncated && { notice: 'The readable extract was truncated.' }) };
    } catch (error) {
      parent.throwIfAborted();
      if (denied) throw denied.error;
      // The owner must finish a check before this page can be read; the static shell would only show the check.
      if (webReadIssue(error) === 'handoff') throw error;
      // A script-built page whose browser read failed: keep the static text, and say why it may be incomplete.
      if (fallback) return { ...fallback, notice: [scriptNotice, fallback.notice].filter(Boolean).join(' ') };
      // An HTML page without static text needs a browser. This is not a network failure.
      if (failure!.message === 'web-read-empty' && failure!.render) throw new WebReadError('web-read-script-required');
      if ((error as Error)?.name === 'TimeoutError') throw new WebReadError('web-read-timeout');
      throw error instanceof WebReadError && error.message !== 'web-read-unavailable' ? error : failure!;
    }

    async function readStatic(): Promise<{ result: WebPage; renderable: boolean }> {
      for (let hop = 0; hop <= maxRedirects; hop++) {
        if (!target) throw new WebReadError('web-read-public-url-required');
        authorize();
        const host = target.hostname.replace(/^\[|\]$/g, '');
        const route = network ? await network.resolve(target, signal).catch(() => { signal.throwIfAborted(); return directRoute; }) :
          directRoute;
        const resolve = owner ? ownerLookup : lookup;
        let addresses: string[];
        if (isIP(host)) addresses = [host];
        else if (route.kind === 'proxy') {
          // The proxy resolves the name. A local answer, when there is one, must still pass the address check.
          addresses = await resolve(host, AbortSignal.any([signal, AbortSignal.timeout(proxiedLookupBudget)])).catch(() => []);
          signal.throwIfAborted();
        } else {
          addresses = await resolve(host, signal).catch(error => {
            signal.throwIfAborted();
            throw dnsFailure(error) ? new WebReadError('web-read-dns') : error;
          });
          if (!addresses.length) throw new WebReadError(owner ? 'web-read-unavailable' : 'web-read-public-url-required');
        }
        if (!owner && addresses.some(address => !reachableAddress(address))) throw new WebReadError('web-read-public-url-required');
        signal.throwIfAborted();
        authorize();
        let response: import('node:http').IncomingMessage;
        if (route.kind === 'proxy') {
          // A proxy on this computer could reach its own loopback through a name; give it the checked address instead.
          const local = route.servers.some(server => (isIP(server.host) ? !reachableAddress(server.host) : /^localhost$/i.test(server.host)));
          const connectHost = local && addresses.length ? addresses[0] : host;
          response = await requestThroughProxy(target, route.servers, connectHost, readHeaders(), network!.auth, signal)
            .catch(error => { throw error instanceof NetworkError ? new WebReadError('web-read-' + error.issue) : error; });
        } else {
          // Avoid a second DNS lookup in the HTTP client (DNS rebinding).
          response = await request(target, addresses[0], signal);
        }
        try {
          const status = response.statusCode ?? 0;
          if (redirects.has(status)) {
            if (hop === maxRedirects) throw new WebReadError('web-read-redirect-limit');
            const location = response.headers.location;
            const redirect = location && URL.parse(location, target);
            target = redirect && !/[\x00-\x20\x7f\\]/.test(location) ? parse(redirect.href) : undefined;
            continue;
          }
          const challenge = challengeHeaders.some(name => response.headers[name]);
          if (status !== 200 || challenge) {
            throw new WebReadError('web-read-unavailable', renderStatuses.has(status) || challenge ? target : undefined);
          }
          const header = response.headers['content-type'] ?? '';
          const mime = header.split(';', 1)[0].trim().toLowerCase();
          const encoding = (response.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
          if (!/^(?:text\/[a-z0-9.+-]+|application\/(?:pdf|(?:[a-z0-9.+-]+\+)?json|xhtml\+xml))$/.test(mime) ||
              !(encoding === 'identity' || Object.hasOwn(decoders, encoding))) {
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
          const data = await decode(Buffer.concat(chunks, bytes), encoding);
          const format = mime === 'text/html' || mime === 'application/xhtml+xml' ? 'html' : mime === 'application/pdf' ? 'pdf' : 'text';
          let extracted: Extract;
          if (format === 'text') {
            let decoder: TextDecoder;
            try { decoder = new TextDecoder(charset || 'utf-8'); }
            catch { decoder = new TextDecoder(); }
            const body = decoder.decode(data).trim();
            extracted = { title: '', text: body.slice(0, maxText).toWellFormed(), truncated: body.length > maxText };
          } else {
            try { extracted = await documentWorker(['web-read', format, charset, String(maxText)], data, signal); }
            catch (error) {
              signal.throwIfAborted();
              if (!(error instanceof DocumentWorkerError)) throw error;
              if (error.issue === 'empty') throw new WebReadError('web-read-empty', format === 'html' ? target : undefined);
              throw new WebReadError(error.issue === 'limit' ? 'web-read-size-limit' : 'web-read-encoding');
            }
            if (format === 'html') extracted = { ...extracted, text: readableMarkdown(extracted.text), title: readableMarkdown(extracted.title) };
          }
          if (!extracted.text) throw new WebReadError('web-read-empty', format === 'html' ? target : undefined);
          const short = extracted.text.length < renderedTextThreshold;
          // A script-rendered page or a browser check gives plain HTTP clients an almost empty shell.
          const renderable = format === 'html' && (short || challengeText.test(extracted.title)) ||
            format === 'text' && short && challengeText.test(extracted.text);
          signal.throwIfAborted();
          authorize();
          return { renderable, result: { ...extracted, title: extracted.title || target.hostname, url: target.href, fetchedAt,
            ...(extracted.truncated && { notice: 'The readable extract was truncated.' }) } };
        } finally { response.destroy(); }
      }
      throw new WebReadError('web-read-redirect-limit');
    }
  };
}
