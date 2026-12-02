import { connect as netConnect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { aborted } from 'node:util';
import type { SearchEngine } from '../../adapter/src/opencode/search-engines.ts';
import { networkIssues, type SystemNetwork } from '../../adapter/src/opencode/system-proxy.ts';
import { resolveSystem, webReadMaxBytes, webURL } from '../../adapter/src/opencode/web-read.ts';
import { acceptLanguage } from '../../adapter/src/opencode/web-identity.ts';
import { searchResults, type SearchArgs } from '../../adapter/src/opencode/web-tools.ts';
import { edgeExecutable, withEdge } from './edge-cdp.ts';
import { policyProxy } from './web-edge.ts';

const engines = {
  bing: { url: 'https://www.bing.com/search',
    result: '#b_results > li.b_algo, #b_results > li.b_ans, #b_context .b_ans',
    link: 'h2 a[href]', answerLink: 'h2 a[href], h3 a[href], .b_attribution a[href], a.wtr_source[href], .news-card a.title[href]',
    snippet: '.b_caption p, .b_lineclamp2, .b_lineclamp3', date: '.news_dt', empty: '.b_no',
    consent: '#bnp_container, form[action*="/consent"]', challenge: '#b_captcha, #b_captcha_container' },
  duckduckgo: { url: 'https://html.duckduckgo.com/html/', result: '#links .result',
    link: '.result__a[href]', snippet: '.result__snippet', date: '.result__timestamp', empty: '.result--no-result',
    consent: 'form[action*="/consent"]', challenge: '#challenge-form, .anomaly-modal' },
  google: { url: 'https://www.google.com/search', result: '#search .MjjYud, #search .g',
    link: 'a[href]:has(h3)', snippet: '.VwiC3b, [data-sncf]', date: '.MUxGbd.wuQ4Ob', empty: '#topstuff .card-section',
    consent: 'form[action^="https://consent.google.com/"], #consent-bump',
    challenge: '#captcha-form, form[action^="/sorry/"], #recaptcha' },
} as const;
const interval = 5_000;
const queueLimit = 15_000;
// One query, including a fallback engine, fails within this budget (DECISIONS 2026-12-02).
const searchBudget = 10_000;
// With a fallback engine the first engine leaves the rest of the budget for the second one.
const firstAttemptBudget = 6_500;
const minimumAttempt = 3_000;

// engine-http: the engine answered with an HTTP error. The proxy and DNS reasons come from OEP's network proxy.
export const browserSearchReasons = ['consent', 'challenge', 'redirect-blocked', 'layout', 'timeout', 'network', 'engine-blocked',
  'engine-http', 'no-results', 'proxy-unreachable', 'proxy-auth', 'proxy-blocked', 'proxy-upstream', 'dns'] as const;
export type BrowserSearchReason = typeof browserSearchReasons[number];
export type SearchFallback = { from: SearchEngine; to: SearchEngine; reason: BrowserSearchReason };
type ResultRow = { title: string; url: string; snippet: string; date: string };
type PageResults = {
  rows: ResultRow[]; empty: boolean; consent: boolean; challenge: boolean; refresh: boolean; scriptRequired: boolean;
};
type Request = {
  requestId: string; frameId: string; resourceType: string;
  request: { url: string; method: string; headers: Record<string, string> };
  responseStatusCode?: number; responseErrorReason?: string; responseHeaders?: { name: string; value: string }[];
};

const extract = String.raw`(selectors) => {
  const compact = (value, limit) => (value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
  const has = selector => Boolean(document.querySelector(selector));
  const rows = [];
  for (const result of Array.from(document.querySelectorAll(selectors.result)).slice(0, 80)) {
    if (result.matches('.result--ad, .b_ad') || result.closest('#tads, #bottomads')) continue;
    const answer = result.matches('.b_ans');
    const anchors = Array.from(result.querySelectorAll(answer ? selectors.answerLink : selectors.link)).slice(0, answer ? 10 : 1);
    for (const anchor of anchors) {
      const title = compact((anchor.querySelector('h3') || anchor).textContent, 300);
      if (!title) continue;
      const card = anchor.closest('.news-card') || result;
      const time = card.querySelector('time[datetime]');
      const date = time?.getAttribute('datetime') || card.querySelector(selectors.date)?.textContent;
      rows.push({ title, url: anchor.href.slice(0, 8192),
        snippet: compact(card.querySelector(selectors.snippet)?.textContent, 1200), date: compact(date, 64) });
      if (rows.length >= 80) break;
    }
    if (rows.length >= 80) break;
  }
  const title = document.title.trim();
  const refresh = document.querySelector('meta[http-equiv="refresh" i]');
  const scriptRequired = /url\s*=\s*['"]?(?:https:\/\/www\.google\.com)?\/httpservice\/retry\/enablejs\b/i.test(
    refresh?.getAttribute('content') || '');
  return { rows, empty: has(selectors.empty), refresh: Boolean(refresh), scriptRequired,
    consent: has(selectors.consent) || /^(before you continue to (?:google|bing)|avant d.accéder à google|繼續使用 Google 前)/i.test(title),
    challenge: has(selectors.challenge) || /^(unusual traffic|verify (?:that )?you are human|just a moment|人機驗證)/i.test(title) };
}`;

function redirectReason(url: URL, location: string | undefined, engine: SearchEngine): BrowserSearchReason {
  const destination = location && URL.parse(location, url);
  if (destination) {
    const { hostname, pathname } = destination;
    const sameHost = hostname === url.hostname;
    if (engine === 'google') {
      if (hostname === 'consent.google.com') return 'consent';
      if (hostname === 'sorry.google.com' || sameHost && /^\/sorry(?:\/|$)/.test(pathname)) return 'challenge';
      if (sameHost && pathname === '/httpservice/retry/enablejs') return 'layout';
    }
    if (engine === 'bing' && (hostname === 'consent.bing.com' || sameHost && /^\/consent(?:\/|$)/i.test(pathname))) return 'consent';
  }
  return 'redirect-blocked';
}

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

/** What Edge reported for the last results-page navigation: the HTTP status and the network error, if any. */
type Trace = { status?: number; errorText?: string };

async function resultsPage(binary: string, url: URL, network: string[], engine: SearchEngine, signal: AbortSignal, authorize: () => void,
  trace: Trace = {}) {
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
    // Engines degrade results for clients that announce headless mode. Present the regular Edge identity
    // and the user's own language, the same values a visible Edge window would send.
    const { userAgent: headless } = await browser.command<{ userAgent: string }>('Browser.getVersion');
    const userAgent = headless.replace(/Headless(?=Edg|Chrome)/g, '');
    await send('Network.setUserAgentOverride', { userAgent, acceptLanguage: acceptLanguage() });
    const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    const frameId = frameTree.frame.id;
    const failed = Promise.withResolvers<never>();
    const abort = () => failed.reject(signal.reason);
    void failed.promise.catch(() => {});
    signal.addEventListener('abort', abort, { once: true });
    let current: { url: URL; priming: boolean; sent: boolean; status?: number; loader?: string;
      loaded: PromiseWithResolvers<void> } | undefined;
    const completed = new Set<string>();
    async function handle(event: Request) {
      const { requestId, request, responseHeaders, responseStatusCode } = event;
      const deny = () => send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      const page = current;
      if (!page || event.frameId !== frameId || event.resourceType !== 'Document' ||
          request.url !== page.url.href || request.method !== 'GET') return deny();
      if (event.responseErrorReason) {
        trace.errorText = event.responseErrorReason;
        failed.reject(new BrowserSearchError(event.responseErrorReason === 'TimedOut' ? 'timeout' : 'network'));
        return deny();
      }
      if (responseStatusCode === undefined) {
        if (page.sent) return deny();
        signal.throwIfAborted();
        authorize();
        page.sent = true;
        // Chromium attaches matching cookies from the disposable profile after interception.
        // The network stack adds the headless identity after interception unless the header list names one.
        const headers = Object.entries(request.headers)
          .filter(([name]) => !/^(?:cookie|(?:proxy-)?authorization|referer|user-agent)$/i.test(name))
          .map(([name, value]) => ({ name, value })).concat({ name: 'User-Agent', value: userAgent });
        return send('Fetch.continueRequest', { requestId, headers });
      }
      const header = (name: string) => responseHeaders?.find(entry => entry.name.toLowerCase() === name)?.value;
      const mime = header('content-type');
      const status = page.status = trace.status = responseStatusCode;
      if (status >= 300 && status < 400) {
        failed.reject(new BrowserSearchError(redirectReason(page.url, header('location'), engine)));
        return deny();
      }
      const blocked = [401, 403, 407, 429].includes(status);
      const duckduckgo202 = engine === 'duckduckgo' && status === 202;
      if (!(status === 200 || status === 202 || blocked || status === 503) || !mime || !/^text\/html(?:\s*;|$)/i.test(mime)) {
        failed.reject(new BrowserSearchError(blocked || duckduckgo202 ? 'engine-blocked' : status >= 400 ? 'engine-http' : 'layout'));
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
          if (bytes > webReadMaxBytes) throw new BrowserSearchError('layout');
          chunks.push(chunk);
          if (eof) break;
        }
      } finally { await send('IO.close', { handle: stream }); }
      // Edge handles network cookies in its own profile. Keep only safe headers in the rendered response.
      await send('Fetch.fulfillRequest', { requestId, responseCode: 200, body: Buffer.concat(chunks, bytes).toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: mime }, { name: 'Cache-Control', value: 'no-store' },
          { name: 'Content-Security-Policy', value: "default-src 'none'; base-uri 'none'; form-action 'none'; sandbox" }] });
    }
    browser.on<Request>(sessionId, 'Fetch.requestPaused', event => { void handle(event).catch(failed.reject); });
    browser.on<{ requestId: string }>(sessionId, 'Fetch.authRequired', ({ requestId }) => {
      failed.reject(new BrowserSearchError('engine-blocked'));
      void send('Fetch.continueWithAuth', { requestId, authChallengeResponse: { response: 'CancelAuth' } }).catch(failed.reject);
    });
    browser.on<{ frameId: string; loaderId: string; name: string }>(sessionId, 'Page.lifecycleEvent', event => {
      if (event.frameId !== frameId || event.name !== 'DOMContentLoaded') return;
      completed.add(event.loaderId);
      if (event.loaderId === current?.loader) current.loaded.resolve();
    });
    async function navigate(target: URL, priming = false) {
      const page: NonNullable<typeof current> = { url: target, priming, sent: false, loaded: Promise.withResolvers<void>() };
      current = page;
      const navigation = await Promise.race([
        send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url: target.href }), failed.promise,
      ]);
      if (navigation.errorText || !navigation.loaderId) {
        trace.errorText = navigation.errorText || 'no-loader';
        throw new BrowserSearchError(navigation.errorText === 'net::ERR_TIMED_OUT' ? 'timeout' : 'network');
      }
      page.loader = navigation.loaderId;
      if (completed.has(page.loader)) page.loaded.resolve();
      await Promise.race([page.loaded.promise, failed.promise]);
      const { result, exceptionDetails } = await send<{ result: { value: PageResults }; exceptionDetails?: unknown }>(
        'Runtime.evaluate', { expression: `(${extract})(${JSON.stringify(engines[engine])})`, returnByValue: true });
      if (exceptionDetails || !Array.isArray(result.value?.rows)) throw new BrowserSearchError('layout');
      const { rows, empty, consent, challenge, refresh, scriptRequired } = result.value;
      const { status } = page;
      if (challenge) throw new BrowserSearchError('challenge');
      if (status !== 200 || (priming ? consent || refresh : !rows.length && !empty)) {
        if (consent) throw new BrowserSearchError('consent');
        if (engine === 'google' && scriptRequired) throw new BrowserSearchError('layout');
        if (refresh) throw new BrowserSearchError('redirect-blocked');
        if (engine === 'duckduckgo' && status === 202 && !rows.length) throw new BrowserSearchError('engine-blocked');
        throw new BrowserSearchError(status === 200 || status === 202 ? 'layout' : status === 503 ? 'engine-http' : 'engine-blocked');
      }
      return { rows, empty };
    }
    try {
      await send('Page.setLifecycleEventsEnabled', { enabled: true });
      await send('Fetch.enable', { patterns: [{ urlPattern: '*' }, { urlPattern: '*', requestStage: 'Response' }],
        handleAuthRequests: true });
      if (engine === 'bing') {
        await navigate(new URL('/', url), true);
        const { cookies } = await send<{ cookies: unknown[] }>('Network.getCookies', { urls: [url.href] });
        if (!cookies.length) throw new BrowserSearchError('engine-blocked');
      }
      return await navigate(url);
    } finally { signal.removeEventListener('abort', abort); }
  });
}

/** Failures that every engine would meet in the same way, so no fallback engine is tried. */
const systemicReasons: readonly BrowserSearchReason[] = ['proxy-unreachable', 'proxy-auth'];
/** Answers that suggest the engine is throttling or refusing this computer or network. */
const troubleReasons: readonly BrowserSearchReason[] = ['no-results', 'layout', 'engine-blocked', 'challenge', 'consent', 'engine-http',
  'timeout', 'redirect-blocked'];
// After this many troubled answers in a row an engine moves behind the fallback engine for a while, so a throttled
// engine (such as Bing answering every query from a company address with an empty page) stops costing each search time.
const demoteAfter = 2;
const demotion = 6 * 60 * 60_000;

/** One engine attempt, for the service log. It never carries the query. */
export type SearchAttempt = { engine: SearchEngine; outcome: 'ok' | BrowserSearchReason; results: number; status?: number;
  errorText?: string; durationMs: number; fallback: boolean; demoted: boolean };
/** Reasons that a network issue seen by OEP's proxy explains better. */
const vagueReasons: readonly BrowserSearchReason[] = ['network', 'timeout', 'engine-http', 'engine-blocked'];

export type BrowserSearchOptions = {
  /** The user's system proxy. Searches go through OEP's network proxy, which chains to it. */
  network?: SystemNetwork;
  /** Tests only: the DNS used by OEP's network proxy for a fixture name. */
  lookup?: (host: string, signal: AbortSignal) => Promise<string[]>;
  /** Receives one record per engine attempt, so failures can be attributed. */
  onAttempt?: (attempt: SearchAttempt) => void;
};

export function browserSearch(redact: (value: string) => string, fixture?: URL | Partial<Record<SearchEngine, URL>>,
  options: BrowserSearchOptions = {}) {
  const loopback = [127, 0, 0, 1].join('.');
  // A fixture is a loopback test page, or with a test network a name under .invalid that only the test proxy serves.
  const fixtureHost = (url: URL) => url.hostname === loopback || Boolean(options.network) && url.hostname.endsWith('.invalid');
  if (fixture && (!process.env.NODE_TEST_CONTEXT || (fixture instanceof URL ? [fixture] : Object.values(fixture)).some(url =>
    url.protocol !== 'http:' || !fixtureHost(url) || !url.port || url.username || url.password || url.search || url.hash))) {
    throw new Error('Invalid search fixture');
  }
  if (!fixture && options.lookup) throw new Error('Invalid search fixture');
  // Each engine keeps its own five-second interval, so a fallback engine does not wait for the first one.
  const next = new Map<SearchEngine, number>();
  const ready = (engine: SearchEngine) => next.get(engine) ?? 0;
  const latest = new Map<SearchEngine, SearchAttempt['outcome']>();
  const trouble = new Map<SearchEngine, { count: number; reason: BrowserSearchReason; until: number }>();
  const demoted = (engine: SearchEngine) => (trouble.get(engine)?.until ?? 0) > Date.now();
  // A result clears an engine's record; a proxy or DNS failure says nothing about the engine and leaves it as it is.
  const record = (engine: SearchEngine, reason?: BrowserSearchReason) => {
    if (!reason) return trouble.delete(engine);
    if (!troubleReasons.includes(reason)) return;
    const count = (trouble.get(engine)?.count ?? 0) + 1;
    trouble.set(engine, { count, reason, until: count >= demoteAfter ? Date.now() + demotion : 0 });
  };
  let active: Promise<void> | undefined;
  // Up to two searches may wait behind the running one, as many as one turn may run at once.
  let queued = 0;
  async function searchWithFallback(requested: SearchEngine, args: SearchArgs, parent: AbortSignal, authorize: () => void,
    alternate?: SearchEngine, fixedOrderBudget?: number) {
    parent.throwIfAborted();
    const queuedAt = performance.now();
    // A demoted engine goes second while the fallback engine is healthy.
    const swap = Boolean(fixedOrderBudget === undefined && alternate && alternate !== requested && demoted(requested) && !demoted(alternate));
    const engine = swap ? alternate! : requested;
    alternate = swap ? requested : alternate;
    if (queued >= 2) throw new BrowserSearchRateLimit();
    if (active || performance.now() < ready(engine)) {
      queued++;
      const wait = AbortSignal.any([parent, AbortSignal.timeout(queueLimit)]);
      try {
        while (active || performance.now() < ready(engine)) {
          if (active) await Promise.race([active, aborted(wait, active)]);
          else await delay(Math.ceil(ready(engine) - performance.now()), undefined, { signal: wait });
          wait.throwIfAborted();
        }
      } catch (error) {
        parent.throwIfAborted();
        if (wait.aborted) throw new BrowserSearchRateLimit();
        throw error;
      } finally { queued--; }
    }
    const binary = edgeExecutable();
    if (!binary) throw new BrowserSearchEdgeMissing();
    parent.throwIfAborted();
    const job = Promise.withResolvers<void>();
    active = job.promise;
    next.set(engine, performance.now() + interval);
    const started = performance.now();
    const remaining = () => fixedOrderBudget === undefined ? searchBudget - (performance.now() - started) :
      fixedOrderBudget - (performance.now() - queuedAt);
    let denied: { error: unknown } | undefined;
    const attempt = async (current: SearchEngine, budget: number, last: boolean, searchFallback?: SearchFallback) => {
      const signal = AbortSignal.any([parent, AbortSignal.timeout(Math.max(0, Math.floor(budget)))]);
      let chain: ReturnType<typeof policyProxy> | undefined;
      let host = '';
      const trace: Trace = {};
      const began = performance.now();
      const report = (outcome: SearchAttempt['outcome'], results = 0) => {
        latest.set(current, outcome);
        try {
          options.onAttempt?.({ engine: current, outcome, results, ...trace, durationMs: Math.round(performance.now() - began),
            fallback: Boolean(searchFallback), demoted: demoted(current) });
        } catch { /* A log failure must not change the search. */ }
      };
      try {
        if (searchFallback) await delay(Math.max(0, Math.ceil(ready(current) - performance.now())), undefined, { signal });
        const local = fixture instanceof URL ? fixture : fixture?.[current];
        if (fixture && !local) throw new BrowserSearchError('network');
        const url = new URL(local ?? engines[current].url);
        host = url.hostname;
        url.searchParams.set('q', args.query.trim() + (args.domains?.length === 1 ? ' site:' + args.domains[0] : ''));
        if (current === 'google' && args.recency) {
          url.searchParams.set('tbs', 'qdr:' + { day: 'd', week: 'w', month: 'm', year: 'y' }[args.recency]);
        }
        let network: string[];
        if (local?.hostname === loopback) network = ['--no-proxy-server', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${loopback}`];
        else {
          // Edge reaches the engine only through OEP's network proxy: names are resolved by the operating system, this
          // computer's own addresses stay out of reach, and the user's system proxy is used when Windows chooses one.
          const dial = (address: string, port: number) => netConnect({ host: address, port });
          const resolve = options.lookup ?? resolveSystem;
          // Only the engine's own name is reachable. Any other name, such as Edge's background requests, is refused
          // as if it were this computer.
          const engineOnly = (name: string, lookupSignal: AbortSignal) => name === host ? resolve(name, lookupSignal) : Promise.resolve([loopback]);
          chain = policyProxy(engineOnly, dial, dial, () => {}, options.network);
          const port = await chain.listen();
          chain.begin('public');
          network = [`--proxy-server=http://${loopback}:${port}`, '--proxy-bypass-list=<-loopback>',
            `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${loopback}`];
        }
        const now = Date.now();
        const { rows, empty } = await resultsPage(binary, url, network, current, signal, () => {
          try { authorize(); }
          catch (error) { denied = { error }; throw error; }
          next.set(current, performance.now() + interval);
        }, trace);
        const sources = rows.map(row => ({ ...row, url: sourceURL(row.url, current), date: publishedDate(row.date, now) }))
          .filter(row => webURL(row.url));
        if (!sources.length && !empty) throw new BrowserSearchError('layout');
        const results = searchResults(sources, args, redact, now, true);
        // An empty results page may be a throttled engine: the fallback engine gets the query before OEP reports none.
        if (!results.length && !last) throw new BrowserSearchError('no-results');
        record(current, results.length ? undefined : 'no-results');
        report('ok', results.length);
        return { results, searchEngine: current, searchFallback };
      } catch (error) {
        if (denied) throw denied.error;
        if (parent.aborted) {
          report('timeout');
          if (parent.reason?.name === 'TimeoutError') throw new BrowserSearchError('timeout', searchFallback);
          parent.throwIfAborted();
        }
        let reason: BrowserSearchReason = signal.aborted ? 'timeout' : error instanceof BrowserSearchError ? error.reason : 'network';
        // OEP's proxy knows why the connection failed: the system proxy, its credentials, a refusal or DNS.
        const issue = chain?.issue(host);
        if (issue && issue !== 'unreachable' && vagueReasons.includes(reason)) reason = issue;
        record(current, reason);
        report(reason);
        throw new BrowserSearchError(reason, searchFallback);
      } finally { await chain?.close(); }
    };
    try {
      // Both attempts share the query budget and hold the same queue slot.
      const second = alternate && alternate !== engine ? alternate : undefined;
      const reserve = fixedOrderBudget === undefined ? minimumAttempt : Math.min(minimumAttempt, remaining() / 2);
      try {
        const result = await attempt(engine, second ? Math.min(firstAttemptBudget, remaining() - reserve) : remaining(), !second);
        // The requested engine was skipped because it kept failing: say so, as for any other fallback.
        const skipped = swap && trouble.get(requested);
        return skipped ? { ...result, searchFallback: { from: requested, to: engine, reason: skipped.reason } } : result;
      }
      catch (error) {
        if (denied || !second || !(error instanceof BrowserSearchError) || systemicReasons.includes(error.reason) ||
            remaining() < (fixedOrderBudget === undefined ? minimumAttempt : Math.max(0, reserve - 250))) {
          if (error instanceof BrowserSearchError && error.reason === 'no-results') {
            return { results: [] as ReturnType<typeof searchResults>, searchEngine: engine, searchFallback: undefined };
          }
          throw error;
        }
        return await attempt(second, remaining(), true, { from: engine, to: second, reason: error.reason });
      }
    } finally {
      active = undefined;
      job.resolve();
    }
  }
  return {
    available: () => Boolean(edgeExecutable()),
    status(engine: SearchEngine) {
      const outcome = latest.get(engine);
      return outcome && outcome !== 'ok' && outcome !== 'no-results' ? 'failing' : 'available';
    },
    searchWithFallback,
    async search(engine: SearchEngine, args: SearchArgs, signal: AbortSignal, authorize: () => void) {
      return (await searchWithFallback(engine, args, signal, authorize)).results;
    },
  };
}

/** True for a reason that comes from the network path rather than the engine. */
export const networkSearchReason = (reason: string) => (networkIssues as readonly string[]).includes(reason);

export class BrowserSearchRateLimit extends Error {}
export class BrowserSearchEdgeMissing extends Error {}
export class BrowserSearchError extends Error {
  readonly reason: BrowserSearchReason;
  readonly fallback?: SearchFallback;

  constructor(reason: BrowserSearchReason, fallback?: SearchFallback) {
    super(reason);
    this.reason = reason;
    this.fallback = fallback;
  }
}
