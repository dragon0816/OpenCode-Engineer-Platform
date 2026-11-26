import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { aborted } from 'node:util';
import type { SearchEngine } from '../../adapter/src/opencode/search-engines.ts';
import { publicAddress, resolvePublic, webReadMaxBytes } from '../../adapter/src/opencode/web-read.ts';
import { searchResults, type SearchArgs } from '../../adapter/src/opencode/web-tools.ts';
import { edgeExecutable, withEdge } from './edge-cdp.ts';

const engines = {
  bing: { url: 'https://www.bing.com/search', result: '#b_results > li.b_algo',
    link: 'h2 a[href]', snippet: '.b_caption p, .b_lineclamp2, .b_lineclamp3', date: '.news_dt', empty: '.b_no' },
  duckduckgo: { url: 'https://html.duckduckgo.com/html/', result: '#links .result',
    link: '.result__a[href]', snippet: '.result__snippet', date: '.result__timestamp', empty: '.result--no-result' },
  google: { url: 'https://www.google.com/search', result: '#search .MjjYud, #search .g',
    link: 'a[href]:has(h3)', snippet: '.VwiC3b, [data-sncf]', date: '.MUxGbd.wuQ4Ob', empty: '#topstuff .card-section' },
} as const;
const interval = 5_000;
const queueLimit = 15_000;

type ResultRow = { title: string; url: string; snippet: string; date: string };
type Request = {
  requestId: string; frameId: string; resourceType: string;
  request: { url: string; method: string; headers: Record<string, string> };
  responseStatusCode?: number; responseErrorReason?: string; responseHeaders?: { name: string; value: string }[];
};

const extract = String.raw`(selectors) => {
  const compact = (value, limit) => (value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
  const rows = Array.from(document.querySelectorAll(selectors.result)).slice(0, 80).flatMap(result => {
    if (result.matches('.result--ad') || result.closest('#tads, #bottomads')) return [];
    const anchor = result.querySelector(selectors.link);
    if (!anchor) return [];
    const time = result.querySelector('time[datetime]');
    const date = time?.getAttribute('datetime') || result.querySelector(selectors.date)?.textContent;
    const title = compact((anchor.querySelector('h3') || anchor).textContent, 300);
    return title ? [{ title, url: anchor.href.slice(0, 8192),
      snippet: compact(result.querySelector(selectors.snippet)?.textContent, 1200), date: compact(date, 64) }] : [];
  });
  return { rows, empty: Boolean(document.querySelector(selectors.empty)) };
}`;

function sourceURL(value: string, engine: SearchEngine) {
  const url = URL.parse(value);
  if (!url) return '';
  if (engine === 'duckduckgo' && /^(?:html\.)?duckduckgo\.com$/.test(url.hostname) && url.pathname === '/l/') {
    return url.searchParams.get('uddg') ?? '';
  }
  if (url.origin !== new URL(engines[engine].url).origin) return value;
  if (engine === 'google' && url.pathname === '/url') return url.searchParams.get('q') ?? url.searchParams.get('url') ?? '';
  if (engine === 'bing' && url.pathname === '/ck/a') {
    const encoded = url.searchParams.get('u');
    if (encoded?.startsWith('a1')) return Buffer.from(encoded.slice(2), 'base64url').toString('utf8');
  }
  return '';
}

function publishedDate(date: string, now: number) {
  const relative = /^(\d{1,3})\s+(minute|hour|day|week|month|year)s?\s+ago$/i.exec(date);
  if (relative) {
    const units: Record<string, number> = { minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };
    return new Date(now - Number(relative[1]) * units[relative[2].toLowerCase()] * 1000).toISOString();
  }
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) && /\b\d{4}\b/.test(date) ? new Date(timestamp).toISOString() : null;
}

async function resultsPage(binary: string, url: URL, network: string[], engine: SearchEngine, signal: AbortSignal, authorize: () => void) {
  return withEdge(binary, network, signal, async browser => {
    const { targetInfos } = await browser.command<{ targetInfos: { type: string; targetId: string; url: string }[] }>('Target.getTargets');
    const tab = targetInfos.find(target => target.type === 'page' && target.url === 'about:blank');
    if (!tab) throw new Error('Edge search tab unavailable');
    const { sessionId } = await browser.command<{ sessionId: string }>('Target.attachToTarget', { targetId: tab.targetId, flatten: true });
    const send = <T>(method: string, params = {}) => browser.command<T>(method, params, sessionId);
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Emulation.setScriptExecutionDisabled', { value: true });
    const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    const frameId = frameTree.frame.id;
    const loaded = Promise.withResolvers<void>();
    const failed = Promise.withResolvers<never>();
    const abort = () => failed.reject(signal.reason);
    const ready = Promise.race([loaded.promise, failed.promise]);
    // Navigation commands can settle after an intercepted response rejects.
    void ready.catch(() => {});
    signal.addEventListener('abort', abort, { once: true });
    let sent = false;
    async function handle(event: Request) {
      const { requestId, request, responseHeaders, responseStatusCode } = event;
      const deny = () => send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      if (event.frameId !== frameId || event.resourceType !== 'Document' ||
          request.url !== url.href || request.method !== 'GET') return deny();
      if (event.responseErrorReason) return deny();
      if (responseStatusCode === undefined) {
        if (sent) return deny();
        authorize();
        sent = true;
        const headers = Object.entries(request.headers).filter(([name]) => !/^(?:cookie|(?:proxy-)?authorization|referer)$/i.test(name))
          .map(([name, value]) => ({ name, value }));
        return send('Fetch.continueRequest', { requestId, headers });
      }
      const mime = responseHeaders?.find(header => header.name.toLowerCase() === 'content-type')?.value;
      if (responseStatusCode !== 200 || !mime || !/^text\/html(?:\s*;|$)/i.test(mime)) {
        failed.reject(new BrowserSearchBlocked());
        return deny();
      }
      const { stream } = await send<{ stream: string }>('Fetch.takeResponseBodyAsStream', { requestId });
      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const { data, base64Encoded, eof } = await send<{ data: string; base64Encoded?: boolean; eof: boolean }>(
            'IO.read', { handle: stream, size: 64 * 1024 });
          const chunk = Buffer.from(data, base64Encoded ? 'base64' : 'utf8');
          bytes += chunk.length;
          if (bytes > webReadMaxBytes) throw new Error('Edge results size limit exceeded');
          chunks.push(chunk);
          if (eof) break;
        }
      } finally { await send('IO.close', { handle: stream }); }
      // Drop response headers that can navigate, set cookies, preload, or start downloads.
      await send('Fetch.fulfillRequest', { requestId, responseCode: 200, body: Buffer.concat(chunks, bytes).toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: mime }, { name: 'Cache-Control', value: 'no-store' },
          { name: 'Content-Security-Policy', value: "default-src 'none'; base-uri 'none'; form-action 'none'; sandbox" }] });
    }
    browser.on<Request>(sessionId, 'Fetch.requestPaused', event => { void handle(event).catch(failed.reject); });
    browser.on<{ requestId: string }>(sessionId, 'Fetch.authRequired', ({ requestId }) => {
      failed.reject(new BrowserSearchBlocked());
      void send('Fetch.continueWithAuth', { requestId, authChallengeResponse: { response: 'CancelAuth' } }).catch(failed.reject);
    });
    browser.on(sessionId, 'Page.domContentEventFired', () => loaded.resolve());
    try {
      await send('Fetch.enable', { patterns: [{ urlPattern: '*' }, { urlPattern: '*', requestStage: 'Response' }],
        handleAuthRequests: true });
      const navigation = await Promise.race([send<{ errorText?: string }>('Page.navigate', { url: url.href }), failed.promise]);
      if (navigation.errorText) throw new Error('Edge search navigation failed', { cause: navigation.errorText });
      await ready;
      const { result, exceptionDetails } = await send<{ result: { value: { rows: ResultRow[]; empty: boolean } }; exceptionDetails?: unknown }>(
        'Runtime.evaluate', { expression: `(${extract})(${JSON.stringify(engines[engine])})`, returnByValue: true });
      if (exceptionDetails || !Array.isArray(result.value?.rows)) throw new Error('Edge results unavailable');
      if (!result.value.rows.length && !result.value.empty) throw new BrowserSearchBlocked();
      return result.value.rows;
    } finally { signal.removeEventListener('abort', abort); }
  });
}

export function browserSearch(redact: (value: string) => string, fixture?: URL) {
  const loopback = [127, 0, 0, 1].join('.');
  if (fixture && (!process.env.NODE_TEST_CONTEXT || fixture.protocol !== 'http:' || fixture.hostname !== loopback ||
      !fixture.port || fixture.username || fixture.password || fixture.search || fixture.hash)) throw new Error('Invalid search fixture');
  let next = 0;
  let active: Promise<void> | undefined;
  let queued = false;
  return {
    available: () => Boolean(edgeExecutable()),
    async search(engine: SearchEngine, args: SearchArgs, parent: AbortSignal, authorize: () => void) {
      parent.throwIfAborted();
      if (queued) throw new BrowserSearchRateLimit();
      if (active || performance.now() < next) {
        queued = true;
        const wait = AbortSignal.any([parent, AbortSignal.timeout(queueLimit)]);
        try {
          if (active) await Promise.race([active, aborted(wait, active)]);
          wait.throwIfAborted();
          await delay(Math.max(0, Math.ceil(next - performance.now())), undefined, { signal: wait });
        } catch (error) {
          parent.throwIfAborted();
          if (wait.aborted) throw new BrowserSearchRateLimit();
          throw error;
        } finally { queued = false; }
      }
      const binary = edgeExecutable();
      if (!binary) throw new BrowserSearchEdgeMissing();
      parent.throwIfAborted();
      const job = Promise.withResolvers<void>();
      active = job.promise;
      next = performance.now() + interval;
      const signal = AbortSignal.any([parent, AbortSignal.timeout(15_000)]);
      try {
        const url = new URL(fixture ?? engines[engine].url);
        url.searchParams.set('q', args.query.trim() + (args.domains?.length === 1 ? ' site:' + args.domains[0] : ''));
        if (engine === 'google' && args.recency) {
          url.searchParams.set('tbs', 'qdr:' + { day: 'd', week: 'w', month: 'm', year: 'y' }[args.recency]);
        }
        const network = fixture ? ['--no-proxy-server', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${loopback}`] : [];
        if (!fixture) {
          const addresses = await resolvePublic(url.hostname, signal);
          if (!addresses.length || addresses.some(address => !publicAddress(address))) throw new Error('Search engine must be public');
          const address = addresses.find(address => isIP(address) === 4) ?? addresses[0];
          network.push(`--host-resolver-rules=MAP ${url.hostname} ${isIP(address) === 6 ? '[' + address + ']' : address}`);
        }
        const now = Date.now();
        const rows = await resultsPage(binary, url, network, engine, signal, () => {
          authorize();
          next = performance.now() + interval;
        });
        return searchResults(rows.map(row => ({ ...row, url: sourceURL(row.url, engine), date: publishedDate(row.date, now) })),
          args, redact, now, true);
      } finally {
        active = undefined;
        job.resolve();
      }
    },
  };
}

export class BrowserSearchRateLimit extends Error {}
export class BrowserSearchEdgeMissing extends Error {}
export class BrowserSearchBlocked extends Error {
  constructor() { super('Edge search navigation failed or returned an unrecognized results page'); }
}
