import { setTimeout as delay } from 'node:timers/promises';
import { isIP } from 'node:net';
import { documentWorker } from '../../adapter/src/bi/document-worker.ts';
import { acceptLanguage } from '../../adapter/src/opencode/web-identity.ts';
import { ownerWebURL, previewReadMaxText, reachableAddress, reachableHostname, readableMarkdown, renderedTextThreshold, WebReadError,
  webReadMaxBytes, webReadMaxText, webURL, type RenderedRead, type RenderedReadOptions } from '../../adapter/src/opencode/web-read.ts';
import { edgeViewport, handoffProbe, WebEdge, WebEdgeError, type EdgeBlock, type EdgeLease, type EdgeTab, type HandoffKind,
  type WebEdgeOptions } from './web-edge.ts';

// Security model (see docs/DECISIONS.md, 2026-11-27 and 2026-11-28):
// - Pages render in OEP's dedicated persistent Edge profile (web-edge.ts), never the owner's own browser profile.
//   Cookies and site consent stay between reads; each read uses its own tab, closed afterwards.
// - Model-initiated reads reach only checked public addresses: CDP Fetch denies non-public names and IP literals, and the
//   browser's loopback proxy resolves every host itself, requires all DNS answers to be public and connects to the checked
//   address. Owner-initiated reads (the link reader panel) may reach any HTTP(S) host their own tab requests.
// - Downloads, popups, dialogs, file choosers, permission prompts and non-proxied WebRTC are denied, and each read has a
//   hard time budget. A CAPTCHA, human check or sign-in wall is handed to the owner in the Edge window; OEP never solves it.
// - Page text is untrusted tool data and keeps the static reader's text limit.

export type RenderedBlock = EdgeBlock;
type Options = Pick<WebEdgeOptions, 'lookup' | 'dial' | 'ownerDial' | 'visibleHandoff' | 'onHandoff' | 'network'> & {
  /** The shared persistent browser. A reader without one owns a browser on the given profile. */
  edge?: WebEdge;
  profile?: string;
  budget?: number;
  /** Reports each denied effect. Used by tests and diagnostics; it never receives page text. */
  blocked?: (kind: RenderedBlock, url: string) => void;
};

type Paused = {
  requestId: string; frameId: string; resourceType: string;
  request: { url: string; method: string; headers: Record<string, string> };
  responseStatusCode?: number; responseErrorReason?: string; responseHeaders?: { name: string; value: string }[];
};

const renderBudget = 15_000;
// Time kept at the end of the budget for text extraction.
const extractReserve = 1_500;
// A browser read needs at least this long to start Edge and load a page.
export const renderedMinimumBudget = 3_000;
const requestLimit = 400;
const documentLimit = 8;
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


export function renderedReader(options: Options = {}): RenderedRead & { available: () => boolean; edge: WebEdge; close: () => Promise<void> } {
  const owned = !options.edge;
  if (owned && !options.profile) throw new Error('A browser profile is required');
  const edge = options.edge ?? new WebEdge({ profile: options.profile!, visibleHandoff: options.visibleHandoff,
    lookup: options.lookup, dial: options.dial, ownerDial: options.ownerDial, blocked: options.blocked, onHandoff: options.onHandoff,
    network: options.network });
  const blocked = options.blocked ?? ((kind: RenderedBlock, url: string) => edge.report(kind, url));
  const read = async (url: URL, parent: AbortSignal, authorize: () => void, limit?: number, readOptions: RenderedReadOptions = {}) => {
    if (!edge.available()) throw new WebReadError('web-read-unavailable');
    const budget = Math.floor(Math.min(options.budget ?? renderBudget, limit ?? Infinity));
    if (budget < renderedMinimumBudget) throw new WebReadError('web-read-timeout');
    const signal = AbortSignal.any([parent, AbortSignal.timeout(budget)]);
    const started = performance.now();
    authorize();
    try {
      return await edge.use(readOptions.ownerInitiated ? 'owner' : 'public', signal, lease =>
        renderPage(lease, url, signal, started + budget - extractReserve, authorize, blocked, readOptions));
    } catch (error) {
      if (!(error instanceof WebEdgeError)) throw error;
      parent.throwIfAborted();
      throw error.message === 'web-edge-handoff-pending' ? new WebReadError('web-read-handoff-pending') : new WebReadError('web-read-unavailable');
    }
  };
  return Object.assign(read, { available: () => edge.available(), edge, close: () => owned ? edge.close() : Promise.resolve() });
}

/** A proxy, DNS or connection failure the browser's proxy saw for this host, as a read error the model can act on. */
function networkFailure(lease: EdgeLease, url: URL) {
  const issue = lease.networkIssue(url.hostname);
  return issue && issue !== 'unreachable' ? new WebReadError('web-read-' + issue) : undefined;
}

type TabState = { mode: 'read' | 'handoff' };

/** Prepares a tab for reading: request checks, denied effects and the regular Edge identity. */
export async function guardTab(lease: EdgeLease, tab: EdgeTab, state: TabState, authorize: () => void,
  blocked: (kind: RenderedBlock, url: string) => void, failed: (error: unknown) => void, limits = true) {
  const send = tab.send;
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  // A desktop viewport of 1440×900 on a 1920×1080 screen, the same in every tab.
  await send('Emulation.setDeviceMetricsOverride', { width: edgeViewport.width, height: edgeViewport.height, deviceScaleFactor: 1,
    mobile: false, screenWidth: edgeViewport.screenWidth, screenHeight: edgeViewport.screenHeight });
  const { identifier } = await send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source: prelude });
  // Sites refuse or degrade clients that announce headless mode. Present the regular Edge identity and the user's language.
  const { userAgent } = await lease.browser.command<{ userAgent: string }>('Browser.getVersion');
  await send('Network.setUserAgentOverride', { userAgent: userAgent.replace(/Headless(?=Edg|Chrome)/g, ''), acceptLanguage: acceptLanguage() });
  const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
  const mainFrame = frameTree.frame.id;
  tab.listen('Page.javascriptDialogOpening', () => {
    // During a hand-off the owner answers dialogs in the window.
    if (state.mode === 'handoff') return;
    blocked('dialog', '');
    void send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
  });
  tab.listen<{ requestId: string }>('Fetch.authRequired', ({ requestId }) => {
    void send('Fetch.continueWithAuth', { requestId, authChallengeResponse: { response: 'CancelAuth' } }).catch(failed);
  });
  const counters = { requests: 0, documents: 0, checked: 0, status: undefined as number | undefined };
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
      if (frameId === mainFrame && !redirect) counters.status = responseStatusCode;
      return send('Fetch.continueRequest', { requestId });
    }
    const target = URL.parse(request.url);
    const host = target?.hostname.replace(/^\[|\]$/g, '') ?? '';
    if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password) return deny('scheme');
    if (lease.policy === 'owner') lease.grant(host);
    else if (!(isIP(host) ? reachableAddress(host) : reachableHostname(host))) return deny('address');
    if (request.headers['Service-Worker'] || request.headers['service-worker']) return deny('resource');
    // The owner sees the page during a hand-off, so it loads in full. Requests still pass the address checks above.
    if (state.mode === 'handoff') return send('Fetch.continueRequest', { requestId });
    if (limits && !allowedResources.has(resourceType)) return deny('resource');
    const document = resourceType === 'Document' && frameId === mainFrame;
    if (limits && (++counters.requests > requestLimit || document && ++counters.documents > documentLimit)) return deny('limit');
    // Authorize each page navigation, and keep checking the live turn while subresources load.
    if (document || performance.now() - counters.checked > 250) {
      counters.checked = performance.now();
      try { authorize(); }
      catch (error) {
        failed(error);
        return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      }
    }
    return send('Fetch.continueRequest', { requestId });
  }
  tab.listen<Paused>('Fetch.requestPaused', event => { void handle(event).catch(() => {}); });
  await send('Page.setLifecycleEventsEnabled', { enabled: true });
  await send('Fetch.enable', { handleAuthRequests: true, patterns: [{ urlPattern: '*', requestStage: 'Request' },
    { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] });
  return { mainFrame, counters, prelude: identifier };
}

async function renderPage(lease: EdgeLease, url: URL, signal: AbortSignal, deadline: number, authorize: () => void,
  blocked: (kind: RenderedBlock, url: string) => void, options: RenderedReadOptions) {
  const maxText = options.ownerInitiated ? previewReadMaxText : webReadMaxText;
  const failed = Promise.withResolvers<never>();
  void failed.promise.catch(() => {});
  const abort = () => failed.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const tab = await lease.tab();
    const send = tab.send;
    const state: TabState = { mode: 'read' };
    const guard = await guardTab(lease, tab, state, authorize, blocked, failed.reject);
    // Lifecycle events of each main-frame document. A script or challenge page can replace the first document.
    const loaders = new Map<string, Set<string>>();
    let loader = '';
    tab.listen<{ frameId: string; loaderId: string; name: string }>('Page.lifecycleEvent', event => {
      if (event.frameId !== guard.mainFrame) return;
      if (event.name === 'init' && loader) loader = event.loaderId;
      if (!loaders.has(event.loaderId)) loaders.set(event.loaderId, new Set());
      loaders.get(event.loaderId)!.add(event.name);
    });
    const navigation = await Promise.race([send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url: url.href }),
      failed.promise]);
    if (navigation.errorText || !navigation.loaderId) {
      throw networkFailure(lease, url) ??
        new WebReadError(navigation.errorText === 'net::ERR_TIMED_OUT' ? 'web-read-timeout' : 'web-read-unavailable');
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
    const [{ result, exceptionDetails }, probe] = await Promise.race([Promise.all([send<{
      result: { value?: { title: string; url: string; text: string; html: string } }; exceptionDetails?: unknown;
    }>('Runtime.evaluate', { expression: `(${extract})(${webReadMaxBytes})`, returnByValue: true, timeout: 1_500 }),
    send<{ result: { value?: { kind: string } } }>('Runtime.evaluate', { expression: handoffProbe, returnByValue: true, timeout: 1_000 })]),
    failed.promise]);
    const page = result.value;
    if (exceptionDetails || !page || !/^https?:/.test(page.url)) throw new WebReadError('web-read-unavailable');
    // A CAPTCHA, a human check or a sign-in wall goes to the owner. OEP never tries to pass it.
    const kind = (probe.result.value?.kind || (challengeTitle.test(page.title) ? 'captcha' : '')) as HandoffKind | '';
    if (kind) {
      if (options.handoff === false) throw new WebReadError('web-read-unavailable');
      const handoff = lease.handOff(kind, page.url);
      throw new WebReadError('web-read-handoff', undefined, { kind: handoff.kind, url: handoff.url, message: handoff.message });
    }
    const status = guard.counters.status;
    if (status === undefined || status >= 400) throw networkFailure(lease, url) ?? new WebReadError('web-read-unavailable');
    const text = page.text.replace(/[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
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
    const final = (options.ownerInitiated ? ownerWebURL : webURL)(page.url);
    return { ...extracted, url: (final ?? url).href };
  } finally { signal.removeEventListener('abort', abort); }
}
