import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { documentWorker } from '../../adapter/src/bi/document-worker.ts';
import { acceptLanguage } from '../../adapter/src/opencode/web-identity.ts';
import { httpPageURL, publicAddress, publicHostname, readableMarkdown, renderedTextThreshold, resolvePublic, resolveWebHost,
  WebReadError, webReadMaxBytes, webReadMaxText, webURL, type RenderedRead } from '../../adapter/src/opencode/web-read.ts';
import { edgeExecutable, withEdge } from './edge-cdp.ts';

// Security model (see docs/DECISIONS.md, 2026-11-27):
// - Each read starts a disposable headless Edge profile that is deleted afterwards, so no cookies, logins or storage
//   from the user's own browser are ever available, and nothing the site stores survives the read.
// - Edge reaches the network only through an in-process proxy on loopback. The proxy resolves every host itself,
//   pins its address, and requires public DNS answers for model reads. Edge's own resolver maps every name to NOTFOUND.
// - CDP Fetch intercepts every page request first. It denies non-HTTP(S) schemes, credentials in URLs, media and other
//   resource types the text does not need, and request floods. Only model reads also deny nonpublic names and addresses.
// - Downloads, popups, dialogs, file choosers, permission prompts and non-proxied WebRTC are denied, and each read has
//   a hard time budget. Page text is untrusted tool data and keeps the static reader's text limit.

type Lookup = (host: string, signal: AbortSignal) => Promise<string[]>;
type Dial = (address: string, port: number) => Socket;
export type RenderedBlock = 'address' | 'scheme' | 'resource' | 'limit' | 'popup' | 'dialog' | 'download';
type Options = {
  lookup?: Lookup; dial?: Dial; budget?: number;
  /** Reports each denied effect. Used by tests and diagnostics; it never receives page text. */
  blocked?: (kind: RenderedBlock, url: string) => void;
};
type Paused = {
  requestId: string; frameId: string; resourceType: string;
  request: { url: string; method: string; headers: Record<string, string> };
  responseStatusCode?: number; responseErrorReason?: string; responseHeaders?: { name: string; value: string }[];
};

const loopback = [127, 0, 0, 1].join('.');
const renderBudget = 15_000;
// Time kept at the end of the budget for text extraction.
const extractReserve = 1_500;
// A browser read needs at least this long to start Edge and load a page.
export const renderedMinimumBudget = 3_000;
const proxyByteLimit = 32 * 1024 * 1024;
const requestLimit = 400;
const documentLimit = 8;
const concurrency = 2;
// Images, media, fonts, beacons and similar requests add load but no readable text.
const allowedResources = new Set(['Document', 'Stylesheet', 'Script', 'XHR', 'Fetch', 'Preflight']);
const readableDocument = /^(?:text\/(?:html|plain)|application\/xhtml\+xml)$/;
const challengeTitle = /^(?:just a moment|attention required|access denied|please wait|one more step|security check|verify(?:ing)? (?:that )?you are (?:a )?human|are you a robot|請稍候|人機驗證)/i;
// Runs before page scripts. Removes peer-to-peer networking, which would bypass the proxy, and blocks new windows.
const prelude = String.raw`(() => {
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {
    try { Object.defineProperty(window, name, { value: undefined, configurable: false }); } catch {}
  }
  try { Object.defineProperty(window, 'open', { value: () => null, configurable: false }); } catch {}
})()`;
const snapshot = String.raw`(() => ({ title: document.title || '', url: location.href,
  length: document.body ? document.body.innerText.length : 0 }))()`;
const extract = String.raw`((limit) => {
  const html = document.documentElement ? document.documentElement.outerHTML : '';
  return { title: document.title || '', url: location.href, text: document.body ? document.body.innerText.slice(0, 200000) : '',
    html: html.length <= limit ? html : '' };
})`;

/** A loopback HTTP proxy that pins each host to one answer for this read. */
async function readProxy(signal: AbortSignal, lookup: Lookup, dial: Dial, blocked: (url: string) => void, local: boolean) {
  const pinned = new Map<string, Promise<string | undefined>>();
  const sockets = new Set<Socket>();
  let bytes = 0;
  const closeAll = () => { for (const socket of sockets) socket.destroy(); };
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => { /* The paired socket is closed below. */ });
    socket.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > proxyByteLimit) closeAll();
    });
    socket.once('close', () => sockets.delete(socket));
    return socket;
  };
  function address(hostname: string) {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
    if (isIP(host)) return Promise.resolve(local || publicAddress(host) ? host : undefined);
    if (!local && !publicHostname(host)) return Promise.resolve(undefined);
    let answer = pinned.get(host);
    if (!answer) {
      answer = lookup(host, signal).then(addresses => addresses.length && (local || addresses.every(publicAddress)) ?
        addresses.find(entry => isIP(entry) === 4) ?? addresses[0] : undefined, () => undefined);
      pinned.set(host, answer);
    }
    return answer;
  }
  const server = createServer();
  server.on('connection', track);
  server.on('connect', async (request, client: Socket, head: Buffer) => {
    const authority = URL.parse('http://' + request.url);
    const target = authority && !authority.username && !authority.password && authority.pathname === '/' && !authority.search ?
      await address(authority.hostname) : undefined;
    if (!target || client.destroyed || signal.aborted) {
      blocked(String(request.url).slice(0, 300));
      return client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    }
    const upstream = track(dial(target, Number(authority!.port || 443)));
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.once('close', () => client.destroy());
    client.once('close', () => upstream.destroy());
  });
  server.on('request', async (request, response) => {
    const url = URL.parse(request.url ?? '');
    const target = url?.protocol === 'http:' && !url.username && !url.password ? await address(url.hostname) : undefined;
    if (!url || !target || signal.aborted) {
      blocked(String(request.url).slice(0, 300));
      return response.writeHead(403, { 'content-length': 0, connection: 'close' }).end();
    }
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) =>
      !/^(?:proxy-.+|connection|keep-alive)$/i.test(name)));
    const upstream = httpRequest({ method: request.method, path: url.pathname + url.search, headers, setHost: false,
      createConnection: () => track(dial(target, Number(url.port || 80))) }, reply => {
      const raw = reply.rawHeaders.flatMap((value, index, all) => index % 2 || /^(?:connection|keep-alive)$/i.test(value) ? [] :
        [value, all[index + 1]]);
      response.writeHead(reply.statusCode ?? 502, raw);
      reply.pipe(response);
    });
    upstream.once('error', () => response.destroy());
    request.pipe(upstream);
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  return {
    port: (server.address() as import('node:net').AddressInfo).port,
    async close() {
      closeAll();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

export function renderedReader(options: Options = {}): RenderedRead & { available: () => boolean } {
  const dial = options.dial ?? ((address: string, port: number) => connect({ host: address, port }));
  const blocked = options.blocked ?? (() => {});
  let running = 0;
  const waiting: (() => void)[] = [];
  async function slot(signal: AbortSignal) {
    while (running >= concurrency) {
      const turn = Promise.withResolvers<void>();
      const abort = () => turn.reject(signal.reason);
      waiting.push(turn.resolve);
      signal.addEventListener('abort', abort, { once: true });
      try { await turn.promise; }
      finally {
        signal.removeEventListener('abort', abort);
        waiting.splice(waiting.indexOf(turn.resolve) >>> 0, 1);
      }
    }
    running++;
  }
  const read: RenderedRead = async (url, parent, authorize, limit, preview) => {
    const binary = edgeExecutable();
    if (!binary) throw new WebReadError('web-read-unavailable');
    const budget = Math.floor(Math.min(options.budget ?? renderBudget, limit ?? Infinity));
    if (budget < renderedMinimumBudget) throw new WebReadError('web-read-timeout');
    const signal = AbortSignal.any([parent, AbortSignal.timeout(budget)]);
    const started = performance.now();
    await slot(signal);
    try {
      authorize();
      const lookup = options.lookup ?? (preview ? resolveWebHost : resolvePublic);
      const proxy = await readProxy(signal, lookup, dial, address => blocked('address', address), Boolean(preview));
      try {
        const network = [`--proxy-server=http://${loopback}:${proxy.port}`, '--proxy-bypass-list=<-loopback>',
          `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${loopback}`, '--block-new-web-contents',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp',
          '--deny-permission-prompts', '--disable-notifications', '--mute-audio'];
        return await withEdge(binary, network, signal, browser =>
          renderPage(browser, url, signal, started + budget - extractReserve, authorize, blocked, preview));
      } finally { await proxy.close(); }
    } finally {
      running--;
      waiting[0]?.();
    }
  };
  return Object.assign(read, { available: () => Boolean(edgeExecutable()) });
}

type Browser = Parameters<Parameters<typeof withEdge>[3]>[0];

async function renderPage(browser: Browser, url: URL, signal: AbortSignal, deadline: number, authorize: () => void,
  blocked: (kind: RenderedBlock, url: string) => void, preview: Parameters<RenderedRead>[4]) {
  const maxText = preview?.maxText ?? webReadMaxText;
  const failed = Promise.withResolvers<never>();
  void failed.promise.catch(() => {});
  const abort = () => failed.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    await browser.command('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
    browser.on<{ url: string }>('', 'Browser.downloadWillBegin', event => blocked('download', event.url.slice(0, 300)));
    const { targetInfos } = await browser.command<{ targetInfos: { type: string; targetId: string; url: string }[] }>('Target.getTargets');
    const tab = targetInfos.find(target => target.type === 'page' && target.url === 'about:blank');
    if (!tab) throw new WebReadError('web-read-unavailable');
    browser.on<{ targetInfo: { type: string; targetId: string; url: string } }>('', 'Target.targetCreated', ({ targetInfo }) => {
      // Edge's own component pages are not part of the read. Any other new page or worker is closed at once.
      if (targetInfo.targetId === tab.targetId || /^chrome(?:-extension)?:/.test(targetInfo.url) ||
          !['page', 'service_worker', 'shared_worker'].includes(targetInfo.type)) return;
      blocked(targetInfo.type === 'page' ? 'popup' : 'resource', targetInfo.url.slice(0, 300));
      void browser.command('Target.closeTarget', { targetId: targetInfo.targetId }).catch(() => {});
    });
    await browser.command('Target.setDiscoverTargets', { discover: true });
    const { sessionId } = await browser.command<{ sessionId: string }>('Target.attachToTarget', { targetId: tab.targetId, flatten: true });
    const send = <T>(method: string, params = {}) => browser.command<T>(method, params, sessionId);
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Page.setInterceptFileChooserDialog', { enabled: true });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: prelude });
    // Sites refuse or degrade clients that announce headless mode. Present the regular Edge identity and the user's language.
    const { userAgent: headless } = await browser.command<{ userAgent: string }>('Browser.getVersion');
    await send('Network.setUserAgentOverride', { userAgent: headless.replace(/Headless(?=Edg|Chrome)/g, ''), acceptLanguage: acceptLanguage() });
    const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    const mainFrame = frameTree.frame.id;
    browser.on(sessionId, 'Page.javascriptDialogOpening', () => {
      blocked('dialog', '');
      void send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
    });
    browser.on<{ requestId: string }>(sessionId, 'Fetch.authRequired', ({ requestId }) => {
      void send('Fetch.continueWithAuth', { requestId, authChallengeResponse: { response: 'CancelAuth' } }).catch(failed.reject);
    });
    let requests = 0;
    let documents = 0;
    let status: number | undefined;
    let checked = 0;
    // Lifecycle events of each main-frame document. A script or challenge page can replace the first document.
    const loaders = new Map<string, Set<string>>();
    let loader = '';
    browser.on<{ frameId: string; loaderId: string; name: string }>(sessionId, 'Page.lifecycleEvent', event => {
      if (event.frameId !== mainFrame) return;
      if (event.name === 'init' && loader) loader = event.loaderId;
      if (!loaders.has(event.loaderId)) loaders.set(event.loaderId, new Set());
      loaders.get(event.loaderId)!.add(event.name);
    });
    async function handle(event: Paused) {
      const { requestId, request, resourceType, frameId, responseStatusCode, responseErrorReason, responseHeaders } = event;
      const deny = (kind: RenderedBlock) => {
        blocked(kind, request.url.slice(0, 300));
        return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      };
      if (responseStatusCode !== undefined || responseErrorReason) {
        // Only document responses pause here. Anything that would not render as a page would start a download.
        const header = (name: string) => responseHeaders?.find(entry => entry.name.toLowerCase() === name)?.value ?? '';
        const redirect = responseStatusCode !== undefined && responseStatusCode >= 300 && responseStatusCode < 400;
        const mime = header('content-type').split(';', 1)[0].trim().toLowerCase();
        if (!responseErrorReason && !redirect && (/^\s*attachment/i.test(header('content-disposition')) ||
            mime && !readableDocument.test(mime))) {
          // A 204 answer abandons the navigation, so the page stays as it is and no download or error page starts.
          blocked('download', request.url.slice(0, 300));
          return send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: [] });
        }
        if (frameId === mainFrame && !redirect) status = responseStatusCode;
        return send('Fetch.continueRequest', { requestId });
      }
      const target = URL.parse(request.url);
      const host = target?.hostname.replace(/^\[|\]$/g, '') ?? '';
      if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password) return deny('scheme');
      if (!preview && !(isIP(host) ? publicAddress(host) : publicHostname(host))) return deny('address');
      if (!allowedResources.has(resourceType) || request.headers['Service-Worker'] || request.headers['service-worker']) {
        return deny('resource');
      }
      const document = resourceType === 'Document' && frameId === mainFrame;
      if (++requests > requestLimit || document && ++documents > documentLimit) return deny('limit');
      // Authorize each page navigation, and keep checking the live turn while subresources load.
      if (document || performance.now() - checked > 250) {
        checked = performance.now();
        try { authorize(); }
        catch (error) {
          failed.reject(error);
          return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        }
      }
      return send('Fetch.continueRequest', { requestId });
    }
    browser.on<Paused>(sessionId, 'Fetch.requestPaused', event => { void handle(event).catch(() => {}); });
    await send('Page.setLifecycleEventsEnabled', { enabled: true });
    await send('Fetch.enable', { handleAuthRequests: true, patterns: [{ urlPattern: '*', requestStage: 'Request' },
      { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] });
    const navigation = await Promise.race([send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url: url.href }),
      failed.promise]);
    if (navigation.errorText || !navigation.loaderId) {
      throw new WebReadError(navigation.errorText === 'net::ERR_TIMED_OUT' ? 'web-read-timeout' : 'web-read-unavailable');
    }
    loader ||= navigation.loaderId;
    // Script-rendered pages fill in their data after the document has loaded, and analytics can keep the load event
    // waiting. Read once the document is parsed and its text has stopped changing, within the budget.
    let previous = -1;
    let stable = 0;
    while (performance.now() < deadline) {
      await Promise.race([delay(400, undefined, { signal }), failed.promise]);
      const events = loaders.get(loader) ?? new Set();
      if (!events.has('DOMContentLoaded')) continue;
      const { result } = await send<{ result: { value?: { title: string; length: number } } }>('Runtime.evaluate',
        { expression: snapshot, returnByValue: true, timeout: 1_000 });
      const length = result.value?.length ?? 0;
      stable = length === previous ? stable + 1 : 0;
      previous = length;
      const challenge = challengeTitle.test(result.value?.title ?? '');
      const settled = events.has('networkAlmostIdle') || events.has('load');
      if (!challenge && length >= renderedTextThreshold && stable >= (settled ? 1 : 4)) break;
      // A short page or a challenge that has stopped changing will not improve.
      if (settled && stable >= 6) break;
    }
    const { result, exceptionDetails } = await Promise.race([send<{
      result: { value?: { title: string; url: string; text: string; html: string } }; exceptionDetails?: unknown;
    }>('Runtime.evaluate', { expression: `(${extract})(${webReadMaxBytes})`, returnByValue: true, timeout: 1_500 }), failed.promise]);
    const page = result.value;
    if (exceptionDetails || !page || !/^https?:/.test(page.url)) throw new WebReadError('web-read-unavailable');
    if (status === undefined || status >= 400 || challengeTitle.test(page.title)) throw new WebReadError('web-read-unavailable');
    const text = page.text.replace(/[ \t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    let extracted = { title: page.title.trim().slice(0, 300), text: text.slice(0, maxText).toWellFormed(),
      truncated: text.length > maxText };
    // The visible text follows the page's own layout and hides what CSS hides, so it reads best for script-rendered data.
    // A page longer than the text limit is mostly navigation and boilerplate, which the static reader's extraction drops.
    if (extracted.truncated && page.html) {
      try {
        const markdown = await documentWorker<typeof extracted>(['web-read', 'html', 'utf-8', String(maxText)],
          Buffer.from(page.html, 'utf8'), signal);
        if (markdown.text.length >= renderedTextThreshold) {
          extracted = { ...markdown, text: readableMarkdown(markdown.text), title: markdown.title || extracted.title };
        }
      } catch {
        signal.throwIfAborted();
      }
    }
    if (!extracted.text) throw new WebReadError('web-read-empty');
    return { ...extracted, url: ((preview ? httpPageURL : webURL)(page.url) ?? url).href };
  } finally { signal.removeEventListener('abort', abort); }
}
