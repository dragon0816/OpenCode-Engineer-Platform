import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { connect as netConnect, isIP, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { reachableAddress, reachableHostname, resolveSystem } from '../../adapter/src/opencode/web-read.ts';
import { directIssue, directRoute, NetworkError, openTunnel, proxyHttpConnection, proxyNeedsAuth, proxyRefusal, type NetworkIssue,
  type ProxyRoute, type SystemNetwork } from '../../adapter/src/opencode/system-proxy.ts';
import { connect, connection, edgeExecutable, releaseProfile } from './edge-cdp.ts';

// OEP's dedicated persistent Edge (see docs/DECISIONS.md, 2026-11-28 "Dedicated persistent Edge implementation").
// - One OEP-owned profile under the data root keeps cookies and site consent between reads. It is separate from the
//   owner's personal Edge, the throwaway search profile and the company browser-operate profile.
// - Edge runs headless with a 1440×900 viewport, so no window, taskbar button or focus change ever reaches the owner.
//   For a CAPTCHA, a "verify you are human" check or a sign-in wall, the same profile is reopened as a visible window at
//   that page and handed to the owner. OEP never solves these checks itself.
// - Edge reaches the network only through a loopback proxy owned by this module. Model-initiated work (the 'public'
//   policy) may connect to public and intranet hosts, resolved by the operating system, but never to this computer's own
//   loopback addresses (owner directive of 2026-11-30, 1.0.23 gates). An owner-initiated read may also reach a host its
//   own tab requested, loopback included. After those checks a connection goes direct, or through the proxy that Windows
//   chooses for its URL (Internet Options, PAC/WPAD, Edge policy; see system-proxy.ts and DECISIONS 2026-12-02).
// - Access is serialized: up to two model reads may share the browser, while owner reads and hand-offs take it alone.
//   Edge closes with Browser.close so cookies flush, restarts after a crash, stops after an idle period and stops with OEP.

// 'allowlist' serves an approved Workflow's website steps: only its declared origins (scheme, host and port) are reachable,
// private and loopback hosts included when declared, and nothing else (design D6).
// 'open' serves Workflow website steps since the owner directive of 2026-11-30: any http or https host the steps open,
// intranet and private hosts included, resolved by the operating system. The browser holds it alone.
export type NetworkPolicy = 'public' | 'owner' | 'allowlist' | 'open';
export type Browser = ReturnType<typeof connection>;
export type HandoffKind = 'captcha' | 'sign-in';
export type HandoffMessage = { 'zh-TW': string; en: string };
export type Handoff = { kind: HandoffKind; url: string; since: number; message: HandoffMessage };
type Lookup = (host: string, signal: AbortSignal) => Promise<string[]>;
type Dial = (address: string, port: number) => Socket;
export type EdgeBlock = 'address' | 'scheme' | 'resource' | 'limit' | 'popup' | 'dialog' | 'download';

export type WebEdgeOptions = {
  /** The persistent profile folder. Created when missing. */
  profile: string;
  binary?: string;
  /** Stop Edge after this long without use. */
  idleMs?: number;
  /** DNS and socket for model-initiated (public) traffic. Tests replace the socket only. */
  lookup?: Lookup;
  dial?: Dial;
  /** Socket for owner-initiated traffic to any host, resolved by the operating system. */
  ownerDial?: (host: string, port: number) => Socket;
  /** Reports denied effects. It never receives page text. */
  blocked?: (kind: EdgeBlock, url: string) => void;
  /** The user's system proxy. Without it every connection goes direct. */
  network?: SystemNetwork;
  /** Hand-off notices for the owner, such as a toast in the GUI. */
  onHandoff?: (handoff: Handoff | undefined) => void;
  handoffTimeoutMs?: number;
  /** Tests keep the hand-off window headless. The owner always gets a visible window. */
  visibleHandoff?: boolean;
  /**
   * A page expression that decides when a hand-off is done, returning `{ kind, ready, url }` like `handoffProbe` (an
   * empty kind means the check is gone). A profile used for one site (the Teams profile) knows its own signed-in page;
   * the default probe would end a multi-step sign-in at its first page that has no password field.
   */
  handoffDoneProbe?: string;
  /** Bytes the loopback proxy passes per policy period. Default 32 MB; a web application such as Teams needs more. */
  byteLimit?: number;
  /** Lets the site's own service and shared workers run (the Teams profile). By default OEP closes them. */
  workers?: boolean;
  /**
   * Origin keys (`scheme://host:port`, see edgeOriginKey) that the 'public' policy also reaches, loopback included.
   * Only for a synthetic test page on this computer (the fake Teams page); production callers leave it empty, so a page
   * can never make Edge reach this computer's own services.
   */
  trustedOrigins?: readonly string[];
};

export class WebEdgeError extends Error {}

const loopback = [127, 0, 0, 1].join('.');
export const edgeViewport = { width: 1440, height: 900, screenWidth: 1920, screenHeight: 1080 };
const handoffPosition = { left: 60, top: 40 };
const launchMs = 20_000;
const proxyByteLimit = 32 * 1024 * 1024;
const sharedLimit = 2;
const defaultIdle = 5 * 60_000;
const defaultHandoffTimeout = 10 * 60_000;

export const handoffMessages: Record<HandoffKind, HandoffMessage> = {
  captcha: {
    'zh-TW': '這個網站要求人機驗證。OEP 已在螢幕上開啟專用的 Edge 視窗，請在那個視窗完成驗證。完成後 OEP 會繼續讀取；也可以在 OEP 按「繼續」。OEP 不會自動破解驗證。',
    en: 'This site asks for a human verification check. OEP has opened its dedicated Edge window on screen. Please finish the check in that window. OEP continues reading when you are done, or when you press Continue in OEP. OEP never solves these checks itself.',
  },
  'sign-in': {
    'zh-TW': '這個網站要求登入。OEP 已在螢幕上開啟專用的 Edge 視窗，請在那個視窗登入。完成後 OEP 會繼續讀取；也可以在 OEP 按「繼續」。登入只保存在 OEP 專用的 Edge 設定檔。',
    en: 'This site asks you to sign in. OEP has opened its dedicated Edge window on screen. Please sign in in that window. OEP continues reading when you are done, or when you press Continue in OEP. The sign-in is kept only in OEP’s dedicated Edge profile.',
  },
};

/** Runs in the page. Recognizes a CAPTCHA, a human check or a sign-in wall from the visible page only. */
export const handoffProbe = String.raw`(() => {
  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const title = document.title || '';
  const text = document.body ? document.body.innerText.slice(0, 4000) : '';
  const frames = [...document.querySelectorAll('iframe')].filter(visible).map(frame => frame.src || '');
  const captchaFrame = frames.some(src => /(?:google\.com|recaptcha\.net)\/recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs\.com|funcaptcha\.com|geetest\.com|captcha-delivery\.com/i.test(src));
  const widget = [...document.querySelectorAll('.g-recaptcha, .h-captcha, .cf-turnstile, #challenge-form, #challenge-stage, #px-captcha, [data-sitekey], [data-oep-captcha]')].some(visible);
  const words = /verify (?:that )?you are (?:a )?human|are you a robot|i.?m not a robot|unusual traffic|complete the security check|human verification|人機驗證|我不是機器人|驗證您是人類|安全性檢查/i;
  const captchaText = words.test(title) || text.length < 1500 && words.test(text);
  const password = [...document.querySelectorAll('input[type=password]')].some(visible);
  const signInWords = /sign[ -]?in|log[ -]?in|登入|登录|登錄/i;
  const signIn = password && (text.length < 2500 || signInWords.test(title));
  return { kind: captchaFrame || widget || captchaText ? 'captcha' : signIn ? 'sign-in' : '', ready: document.readyState };
})()`;

/**
 * A loopback HTTP proxy. Its policy changes with the work that currently holds the browser.
 * The policy is checked on the target host first. Only then does a connection go out: direct, or through the user's
 * system proxy (a CONNECT tunnel for https, an absolute-form request for http) when Windows chooses one for the URL.
 */
export function policyProxy(lookup: Lookup, dial: Dial, ownerDial: (host: string, port: number) => Socket,
  blocked: (url: string) => void, network?: SystemNetwork, byteLimit = proxyByteLimit, trusted: ReadonlySet<string> = new Set()) {
  type Mode = { policy: NetworkPolicy; pinned: Map<string, Promise<string>>; grants: Set<string>; bytes: number;
    signal: AbortController; origins?: ReadonlySet<string>; issues: Map<string, NetworkIssue> };
  let mode: Mode | undefined;
  const sockets = new Set<Socket>();
  const closeAll = () => { for (const socket of sockets) socket.destroy(); };
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => { /* The paired socket is closed below. */ });
    socket.on('data', (chunk: Buffer) => {
      if (!mode) return socket.destroy();
      mode.bytes += chunk.length;
      if (mode.bytes > byteLimit) closeAll();
    });
    socket.once('close', () => sockets.delete(socket));
    return socket;
  };
  const normal = (hostname: string) => hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  const note = (current: Mode | undefined, host: string, error: unknown) => {
    if (current && mode === current) current.issues.set(host, error instanceof NetworkError ? error.issue : directIssue(error));
  };
  // A proxy on this computer could reach its own loopback through a name, so it is given the checked address instead.
  const localProxy = (route: ProxyRoute) => route.kind === 'proxy' &&
    route.servers.some(server => isIP(server.host) ? !reachableAddress(server.host) : /^localhost$/i.test(server.host));
  type Target = { address: string; owner: boolean; route: ProxyRoute };
  async function routeOf(current: Mode, host: string, scheme: 'http' | 'https', port: number): Promise<ProxyRoute> {
    if (!network) return directRoute;
    const url = new URL(`${scheme}://${isIP(host) === 6 ? '[' + host + ']' : host}:${port}/`);
    return network.resolve(url, current.signal.signal).catch(() => directRoute);
  }
  /** The checked target, a network issue when the name does not resolve, or undefined when the policy refuses it. */
  async function target(hostname: string, scheme: 'http' | 'https', port: number): Promise<Target | NetworkIssue | undefined> {
    const current = mode;
    if (!current || current.bytes > byteLimit) return;
    const host = normal(hostname);
    // A Workflow's website step reaches exactly its declared origins, resolved by the operating system or the proxy.
    if (current.policy === 'allowlist') {
      const key = `${scheme}://${isIP(host) === 6 ? '[' + host + ']' : host}:${port}`;
      return current.origins?.has(key) ? { address: host, owner: true, route: await routeOf(current, host, scheme, port) } : undefined;
    }
    // A test page on this computer that the caller trusts by its exact origin (never set in production).
    if (current.policy === 'public' && trusted.size && trusted.has(`${scheme}://${isIP(host) === 6 ? '[' + host + ']' : host}:${port}`)) {
      return { address: host, owner: true, route: directRoute };
    }
    // An owner-initiated read may reach any host its own tab asked for.
    if (current.policy === 'owner' && current.grants.has(host) || current.policy === 'open') {
      return { address: host, owner: true, route: await routeOf(current, host, scheme, port) };
    }
    if (isIP(host)) return reachableAddress(host) ? { address: host, owner: false, route: await routeOf(current, host, scheme, port) } : undefined;
    if (!reachableHostname(host)) return;
    const route = await routeOf(current, host, scheme, port);
    if (mode !== current) return;
    let answer = current.pinned.get(host);
    if (!answer) {
      // The local answer: one checked address, 'refused' when any answer is this computer, or 'none'.
      // Through a proxy the local DNS may know nothing about public names, so it gets only a short wait.
      const signal = route.kind === 'proxy' ? AbortSignal.any([current.signal.signal, AbortSignal.timeout(2_000)]) : current.signal.signal;
      answer = lookup(host, signal).then(addresses => !addresses.length ? 'none' : addresses.every(reachableAddress) ?
        addresses.find(entry => isIP(entry) === 4) ?? addresses[0] : 'refused', () => 'none');
      current.pinned.set(host, answer);
    }
    const address = await answer;
    if (mode !== current || address === 'refused') return;
    if (route.kind === 'direct') return address === 'none' ? 'dns' : { address, owner: false, route };
    return { address: localProxy(route) && address !== 'none' ? address : host, owner: false, route };
  }
  async function connectUpstream(current: Mode, found: Target, port: number): Promise<Socket> {
    if (found.route.kind === 'proxy') return openTunnel(found.route.servers, found.address, port, network?.auth, current.signal.signal);
    const socket = found.owner ? ownerDial(found.address, port) : dial(found.address, port);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail(new NetworkError('unreachable')), 10_000);
      const fail = (error: unknown) => {
        clearTimeout(timer);
        socket.destroy();
        reject(new NetworkError(directIssue(error)));
      };
      socket.once('error', fail);
      socket.once('connect', () => { clearTimeout(timer); socket.off('error', fail); resolve(); });
    });
    return socket;
  }
  const server = createServer();
  server.on('connection', socket => { track(socket); });
  server.on('connect', async (request, client: Socket, head: Buffer) => {
    const current = mode;
    const authority = URL.parse('http://' + request.url);
    const port = Number(authority?.port || 443);
    const found = authority && !authority.username && !authority.password && authority.pathname === '/' && !authority.search ?
      await target(authority.hostname, 'https', port) : undefined;
    if (client.destroyed) return;
    if (!found || !current) {
      blocked(String(request.url).slice(0, 300));
      return client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    }
    const host = normal(authority!.hostname);
    let upstream: Socket;
    try {
      if (typeof found === 'string') throw new NetworkError(found);
      upstream = await connectUpstream(current, found, port);
    } catch (error) {
      note(current, host, error);
      return client.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    }
    if (client.destroyed || mode !== current) return upstream.destroy();
    track(upstream);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
    upstream.once('close', () => client.destroy());
    client.once('close', () => upstream.destroy());
  });
  server.on('request', async (request, response) => {
    const current = mode;
    const url = URL.parse(request.url ?? '');
    const port = Number(url?.port || 80);
    const found = url?.protocol === 'http:' && !url.username && !url.password ? await target(url.hostname, 'http', port) : undefined;
    if (!url || !found || !current) {
      blocked(String(request.url).slice(0, 300));
      return response.writeHead(403, { 'content-length': 0, connection: 'close' }).end();
    }
    const host = normal(url.hostname);
    const fail = (error: unknown) => {
      note(current, host, error);
      if (!response.headersSent) response.writeHead(502, { 'content-length': 0, connection: 'close' }).end();
      else response.destroy();
    };
    if (typeof found === 'string') return fail(new NetworkError(found));
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) =>
      !/^(?:proxy-.+|connection|keep-alive)$/i.test(name)));
    const bodyless = /^(?:GET|HEAD)$/.test(request.method ?? '') && !request.headers['content-length'] && !request.headers['transfer-encoding'];
    const proxied = found.route.kind === 'proxy';
    // Through a proxy the request line carries the absolute URL; a local proxy gets the checked address in it.
    const absolute = new URL(url.href);
    if (proxied && found.address !== host) absolute.hostname = found.address;
    const send = async (first: boolean) => {
      let socket: Socket;
      let authorization: string | undefined;
      let via: { host: string; port: number } | undefined;
      try {
        if (found.route.kind === 'proxy') {
          ({ socket, authorization, server: via } = await proxyHttpConnection(found.route.servers, absolute, network?.auth, current.signal.signal));
        } else socket = await connectUpstream(current, found, port);
      } catch (error) { return fail(error); }
      if (mode !== current) { socket.destroy(); return void response.destroy(); }
      track(socket);
      const upstream = httpRequest({ method: request.method, path: proxied ? absolute.href : url.pathname + url.search, setHost: false,
        headers: { ...headers, ...(authorization && { 'proxy-authorization': authorization }) }, createConnection: () => socket.resume() }, reply => {
        if (proxied && reply.statusCode === 407) {
          reply.resume();
          socket.destroy();
          // A proxy that wants credentials for plain HTTP gets an authenticated connection on the second try.
          if (first && bodyless && network?.auth && via) { proxyNeedsAuth(via); return void send(false); }
          return fail(new NetworkError('proxy-auth', 407));
        }
        const refusal = proxied ? proxyRefusal(reply) : undefined;
        if (refusal) note(current, host, refusal);
        const raw = reply.rawHeaders.flatMap((value, index, all) => index % 2 || /^(?:connection|keep-alive)$/i.test(value) ? [] :
          [value, all[index + 1]]);
        response.writeHead(reply.statusCode ?? 502, raw);
        reply.pipe(response);
      });
      upstream.once('error', error => fail(error));
      if (first && !bodyless) request.pipe(upstream);
      else upstream.end();
    };
    await send(true);
  });
  return {
    async listen() {
      server.listen(0, loopback);
      await once(server, 'listening');
      return (server.address() as AddressInfo).port;
    },
    get policy() { return mode?.policy; },
    /** Why the last connection to this host failed in the current policy period. */
    issue(hostname: string) { return mode?.issues.get(normal(hostname)); },
    /** Starts a new policy period. Connections from an earlier period are closed so none can be reused across policies. */
    begin(policy: NetworkPolicy, origins?: ReadonlySet<string>) {
      mode?.signal.abort();
      closeAll();
      mode = { policy, pinned: new Map(), grants: new Set(), bytes: 0, signal: new AbortController(), issues: new Map(),
        ...(policy === 'allowlist' && { origins: new Set(origins) }) };
    },
    end() {
      mode?.signal.abort();
      mode = undefined;
      closeAll();
    },
    grant(host: string) {
      if (mode?.policy === 'owner') mode.grants.add(normal(host));
    },
    async close() {
      this.end();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

type Proxy = ReturnType<typeof policyProxy>;
type Instance = { browser: Browser; socket: WebSocket; child: ChildProcess; proxy: Proxy; window: number; visible: boolean;
  dead: boolean; closed: Promise<void>;
  /** Tabs OEP opened itself, and tab creations still waiting for their target ID. */
  ours: Set<string>; creating: Set<Promise<unknown>> };

/** One tab of the persistent browser, attached with its own CDP session. */
export type EdgeTab = {
  targetId: string; sessionId: string;
  /**
   * A CDP command to this tab. With `signal` the call also ends (rejects with the signal's reason) when that signal aborts,
   * for example at an operation deadline; the browser's own fault signal applies either way.
   */
  send<T>(method: string, params?: object, signal?: AbortSignal): Promise<T>;
  listen<T>(method: string, handle: (params: T) => void): void;
  close(): Promise<void>;
};

export type EdgeLease = {
  browser: Browser; policy: NetworkPolicy; signal: AbortSignal;
  /** The declared origin keys (scheme://host:port) of an allowlist lease. */
  origins?: ReadonlySet<string>;
  /** Opens a new blank tab. Tabs opened through the lease close when the lease ends unless kept. */
  tab(keep?: boolean): Promise<EdgeTab>;
  /** Lets the proxy reach a host requested by an owner-initiated tab. */
  grant(host: string): void;
  /** Why the last connection to this host failed during this lease, when OEP knows. */
  networkIssue(host: string): NetworkIssue | undefined;
  /** Hands the page to the owner. The visible window opens as soon as the browser is free. */
  handOff(kind: HandoffKind, url: string): Handoff;
};

type Current = Handoff & { target: string; policy: NetworkPolicy; origins?: ReadonlySet<string>; timer: NodeJS.Timeout; watcher?: NodeJS.Timeout;
  opening: boolean; opened: ReturnType<typeof Promise.withResolvers<void>>; ending?: Promise<void> };

export class WebEdge {
  private readonly options: WebEdgeOptions;
  private instance?: Promise<Instance>;
  private live?: Instance;
  private holders = 0;
  private exclusive = false;
  private waiting: { policy: NetworkPolicy; ready: () => void }[] = [];
  private idle?: NodeJS.Timeout;
  private current?: Current;
  private watchers = new Set<(handoff: Handoff | undefined) => void>();
  private stopped = false;
  private profileInUse?: boolean;
  private kept = new Map<string, EdgeTab>();
  private readonly trusted: ReadonlySet<string>;

  constructor(options: WebEdgeOptions) {
    this.options = options;
    this.trusted = new Set(options.trustedOrigins ?? []);
  }

  available() {
    return Boolean(this.options.binary ?? edgeExecutable());
  }

  get running() { return Boolean(this.instance); }
  get controlConnected() { return Boolean(this.live && !this.live.dead); }
  get profileBusy() { return this.profileInUse; }

  /** True while the hand-off window is open for the owner. */
  get visible() { return Boolean(this.live?.visible && !this.live.dead); }

  handoff(): Handoff | undefined {
    if (!this.current) return;
    const { kind, url, since, message } = this.current;
    return { kind, url, since, message };
  }

  /** Resolves once the hand-off window has opened, or failed to open. */
  async handoffOpened() {
    await this.current?.opened.promise;
  }

  /** Waits until the current hand-off ends. Resolves at once when there is none. */
  async handoffDone(signal: AbortSignal) {
    if (!this.current) return;
    const done = Promise.withResolvers<void>();
    const watch = (handoff: Handoff | undefined) => { if (!handoff) done.resolve(); };
    const abort = () => done.reject(signal.reason);
    this.watchers.add(watch);
    signal.addEventListener('abort', abort, { once: true });
    try { await done.promise; }
    finally {
      this.watchers.delete(watch);
      signal.removeEventListener('abort', abort);
    }
  }

  /** The owner finished the check or pressed Continue. */
  async continueHandoff() {
    await this.endHandoff();
  }

  /** Acquires the browser for one piece of work, launching or relaunching Edge when needed. */
  async use<T>(policy: NetworkPolicy, signal: AbortSignal, work: (lease: EdgeLease) => Promise<T>, origins?: ReadonlySet<string>): Promise<T> {
    if ((policy === 'allowlist') !== Boolean(origins?.size)) throw new WebEdgeError('web-edge-unavailable');
    if (this.stopped) throw new WebEdgeError('web-edge-stopped');
    const binary = this.options.binary ?? edgeExecutable();
    if (!binary) throw new WebEdgeError('web-edge-unavailable');
    if (this.current) throw new WebEdgeError('web-edge-handoff-pending');
    await this.acquire(policy, signal);
    clearTimeout(this.idle);
    const tabs: EdgeTab[] = [];
    try {
      if (this.current) throw new WebEdgeError('web-edge-handoff-pending');
      const instance = await this.launch(binary, signal);
      // Shared model reads keep one policy period. An owner read always holds the browser alone.
      // Each Workflow website step starts its own period, so its origins never carry over to other work.
      if (instance.proxy.policy !== policy || policy === 'allowlist' || policy === 'open') instance.proxy.begin(policy, origins);
      const lease: EdgeLease = {
        browser: instance.browser, policy, signal, ...(origins && { origins }),
        tab: async keep => {
          const tab = await this.openTab(instance, signal);
          if (keep) this.kept.set(tab.targetId, tab);
          else tabs.push(tab);
          return tab;
        },
        grant: host => instance.proxy.grant(host),
        networkIssue: host => instance.proxy.issue(host),
        handOff: (kind, url) => this.requestHandoff(kind, url, policy, origins),
      };
      return await work(lease);
    } finally {
      for (const tab of tabs) await tab.close().catch(() => {});
      this.release();
    }
  }

  /** Closes a tab that was kept open between uses, for example an agent's browsing session. */
  async closeKept(targetId: string) {
    const tab = this.kept.get(targetId);
    this.kept.delete(targetId);
    await tab?.close().catch(() => {});
  }

  keptTab(targetId: string) { return this.kept.get(targetId); }

  /** Why the last connection to this host failed in the current policy period, when OEP knows. */
  networkIssue(host: string): NetworkIssue | undefined {
    return this.live?.proxy.issue(host);
  }

  /** Reports a denied effect to the configured observer. */
  report(kind: EdgeBlock, url: string) {
    this.options.blocked?.(kind, url);
  }

  /** The Edge window position and size, or undefined when Edge is not running. */
  async windowBounds() {
    const instance = this.live;
    if (!instance || instance.dead) return;
    const { bounds } = await instance.browser.command<{ bounds: { left: number; top: number; width: number; height: number } }>(
      'Browser.getWindowBounds', { windowId: instance.window }, undefined, AbortSignal.timeout(3_000));
    return bounds;
  }

  async close() {
    this.stopped = true;
    clearTimeout(this.idle);
    await this.endHandoff();
    await this.shutdown();
  }

  private fits(policy: NetworkPolicy) {
    return this.holders === 0 || policy === 'public' && !this.exclusive && this.holders < sharedLimit;
  }

  private acquire(policy: NetworkPolicy, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.waiting.length && this.fits(policy)) {
      this.take(policy);
      return Promise.resolve();
    }
    const turn = Promise.withResolvers<void>();
    const entry = { policy, ready: () => turn.resolve() };
    this.waiting.push(entry);
    const abort = () => {
      const index = this.waiting.indexOf(entry);
      if (index < 0) return;
      this.waiting.splice(index, 1);
      turn.reject(signal.reason);
      this.wake();
    };
    signal.addEventListener('abort', abort, { once: true });
    return turn.promise.finally(() => signal.removeEventListener('abort', abort));
  }

  private take(policy: NetworkPolicy) {
    this.holders++;
    // Owner reads and Workflow website steps hold the browser alone.
    if (policy !== 'public') this.exclusive = true;
  }

  /** Admits waiters in order. The holder is counted before the waiter resumes, so the limits always hold. */
  private wake() {
    while (this.waiting.length && this.fits(this.waiting[0].policy)) {
      const next = this.waiting.shift()!;
      this.take(next.policy);
      next.ready();
    }
  }

  private release() {
    this.holders--;
    if (!this.holders) {
      this.exclusive = false;
      // The hand-off window replaces the headless browser once nothing else uses it.
      if (this.current) void this.openHandoff();
      else this.live?.proxy.end();
      this.scheduleIdle();
    }
    this.wake();
  }

  private scheduleIdle() {
    clearTimeout(this.idle);
    if (this.stopped) return;
    this.idle = setTimeout(() => {
      if (this.holders || this.current || this.waiting.length) return this.scheduleIdle();
      void this.shutdown();
    }, this.options.idleMs ?? defaultIdle);
    this.idle.unref();
  }

  private launch(binary: string, signal: AbortSignal, visible = false): Promise<Instance> {
    if (this.instance) {
      return this.instance.then((instance): Promise<Instance> | Instance => {
        if (!instance.dead) return instance;
        if (this.live === instance) this.live = undefined;
        this.instance = undefined;
        return this.launch(binary, signal, visible);
      });
    }
    const started = this.start(binary, signal, visible);
    this.instance = started;
    started.then(instance => { if (this.instance === started) this.live = instance; },
      () => { if (this.instance === started) this.instance = undefined; });
    return started;
  }

  private async start(binary: string, signal: AbortSignal, visible: boolean): Promise<Instance> {
    const { profile } = this.options;
    mkdirSync(profile, { recursive: true });
    this.profileInUse = !await releaseProfile(profile, signal);
    if (this.profileInUse) throw new WebEdgeError('web-edge-profile-in-use');
    const proxy = policyProxy(this.options.lookup ?? resolveSystem,
      this.options.dial ?? ((address, port) => netConnect({ host: address, port })),
      this.options.ownerDial ?? ((host, port) => netConnect({ host, port })),
      url => this.options.blocked?.('address', url), this.options.network, this.options.byteLimit, this.trusted);
    const port = await proxy.listen();
    const headless = !visible || this.options.visibleHandoff === false;
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA',
      'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP'].map(name => [name, process.env[name]]));
    const child = spawn(binary, ['--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
      '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', '--disable-component-update',
      '--disable-sync', '--disable-quic', '--dns-prefetch-disable', '--auth-server-allowlist=', '--disable-breakpad',
      '--disable-crash-reporter', '--noerrdialogs', '--deny-permission-prompts', '--disable-notifications', '--mute-audio',
      '--disable-session-crashed-bubble', '--hide-crash-restore-bubble',
      // Present a regular Edge: no automation flag in navigator.webdriver.
      '--disable-blink-features=AutomationControlled',
      `--proxy-server=http://${loopback}:${port}`, '--proxy-bypass-list=<-loopback>',
      `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${loopback}`,
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-features=AcceptCHFrame,CriticalClientHint,Translate,MediaRouter',
      `--window-size=${edgeViewport.width},${edgeViewport.height}`,
      ...visible ? [`--window-position=${handoffPosition.left},${handoffPosition.top}`] : [],
      ...headless ? ['--headless=new'] : [],
      'about:blank'], { windowsHide: headless, stdio: 'ignore', env });
    const fault = new AbortController();
    child.once('error', () => fault.abort(new WebEdgeError('web-edge-unavailable')));
    child.once('exit', code => { if (code) fault.abort(new WebEdgeError('web-edge-unavailable')); });
    const setup = AbortSignal.any([signal, fault.signal, AbortSignal.timeout(launchMs)]);
    let socket: WebSocket | undefined;
    try {
      socket = await connect(profile, setup);
      const browser = connection(socket, fault.signal);
      const closed = Promise.withResolvers<void>();
      const instance: Instance = { browser, socket, child, proxy, window: 0, visible, dead: false, closed: closed.promise,
        ours: new Set(), creating: new Set() };
      socket.addEventListener('close', () => {
        instance.dead = true;
        closed.resolve();
        // A crash or an external close. Clean up so the next use starts a fresh browser.
        void this.lost(instance);
      }, { once: true });
      await browser.command('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true }, undefined, setup);
      browser.listen<{ url: string }>('', 'Browser.downloadWillBegin', event => this.options.blocked?.('download', event.url.slice(0, 300)));
      const { targetInfos } = await browser.command<{ targetInfos: { type: string; targetId: string; url: string }[] }>(
        'Target.getTargets', {}, undefined, setup);
      const anchor = targetInfos.find(target => target.type === 'page');
      if (!anchor) throw new WebEdgeError('web-edge-unavailable');
      // The first tab keeps the window open while read tabs come and go.
      instance.ours.add(anchor.targetId);
      browser.listen<{ targetInfo: { type: string; targetId: string; url: string; openerId?: string } }>('', 'Target.targetCreated',
        ({ targetInfo }) => this.newTarget(instance, targetInfo));
      await browser.command('Target.setDiscoverTargets', { discover: true }, undefined, setup);
      instance.window = (await browser.command<{ windowId: number }>('Browser.getWindowForTarget', { targetId: anchor.targetId },
        undefined, setup)).windowId;
      return instance;
    } catch (error) {
      try { socket?.close(); } catch { /* Edge may be gone already. */ }
      await stopChild(child);
      await proxy.close();
      signal.throwIfAborted();
      throw error instanceof WebEdgeError ? error : new WebEdgeError('web-edge-unavailable');
    }
  }

  private newTarget(instance: Instance, target: { type: string; targetId: string; url: string; openerId?: string }) {
    if (/^chrome(?:-extension)?:|^edge:/.test(target.url)) return;
    if (!['page', 'service_worker', 'shared_worker'].includes(target.type)) return;
    if (this.options.workers && target.type !== 'page') return;
    // A tab OEP is opening may announce itself before Target.createTarget answers. Decide once those answers are in.
    void Promise.allSettled([...instance.creating]).then(() => {
      if (instance.ours.has(target.targetId) || instance.dead) return;
      // In the hand-off window the owner may need a sign-in popup from the page they are completing.
      if (instance.visible && this.current && target.type === 'page' && target.openerId && instance.ours.has(target.openerId)) return;
      this.options.blocked?.(target.type === 'page' ? 'popup' : 'resource', target.url.slice(0, 300));
      void instance.browser.command('Target.closeTarget', { targetId: target.targetId }, undefined, AbortSignal.timeout(2_000)).catch(() => {});
    });
  }

  private async openTab(instance: Instance, signal: AbortSignal): Promise<EdgeTab> {
    const { browser } = instance;
    const creating = browser.command<{ targetId: string }>('Target.createTarget', { url: 'about:blank' }, undefined, signal)
      .then(({ targetId }) => { instance.ours.add(targetId); return targetId; });
    instance.creating.add(creating);
    let targetId: string;
    try { targetId = await creating; }
    finally { instance.creating.delete(creating); }
    const { sessionId } = await browser.command<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true },
      undefined, signal);
    let closed = false;
    return {
      targetId, sessionId,
      send: (method, params = {}, signal) => signal ? abortable(browser.command(method, params, sessionId), signal)
        : browser.command(method, params, sessionId),
      listen: (method, handle) => { browser.listen(sessionId, method, handle); },
      close: async () => {
        if (closed) return;
        closed = true;
        this.kept.delete(targetId);
        browser.forget(sessionId);
        if (!instance.dead) await browser.command('Target.closeTarget', { targetId }, undefined, AbortSignal.timeout(3_000)).catch(() => {});
        instance.ours.delete(targetId);
      },
    };
  }

  private requestHandoff(kind: HandoffKind, url: string, policy: NetworkPolicy, origins?: ReadonlySet<string>): Handoff {
    if (this.current) return this.handoff()!;
    const timer = setTimeout(() => void this.endHandoff(), this.options.handoffTimeoutMs ?? defaultHandoffTimeout);
    timer.unref();
    this.current = { kind, url: safeHandoffUrl(url), since: Date.now(), message: handoffMessages[kind], target: url, policy, ...(origins && { origins }), timer,
      opening: false, opened: Promise.withResolvers<void>() };
    const handoff = this.handoff()!;
    this.notify(handoff);
    return handoff;
  }

  /** Closes the headless browser so its cookies flush, then reopens the profile as a visible window at the page. */
  private async openHandoff() {
    const current = this.current;
    if (!current || current.opening || current.ending) return;
    current.opening = true;
    try {
      await this.shutdown();
      const binary = this.options.binary ?? edgeExecutable();
      if (current.ending || this.stopped || !binary) return;
      const instance = await this.launch(binary, AbortSignal.timeout(launchMs), true);
      if (current.ending) return;
      instance.proxy.begin(current.policy, current.origins);
      const setup = AbortSignal.timeout(5_000);
      const tab = await this.openTab(instance, setup);
      await this.guardHandoff(instance, tab, current.policy, setup, current.origins);
      await instance.browser.command('Page.navigate', { url: current.target }, tab.sessionId, setup);
      await instance.browser.command('Target.activateTarget', { targetId: tab.targetId }, undefined, AbortSignal.timeout(3_000))
        .catch(() => {});
      this.watch(current, instance, tab);
    } catch {
      // The window could not open. Ending the hand-off lets reading continue without it.
      if (this.current === current) void this.endHandoff();
    } finally { current.opened.resolve(); }
  }

  /** The owner's tab loads in full, but still only through the policy of the read that found the check. */
  private async guardHandoff(instance: Instance, tab: EdgeTab, policy: NetworkPolicy, signal: AbortSignal, origins?: ReadonlySet<string>) {
    tab.listen<{ requestId: string; request: { url: string; headers: Record<string, string> } }>('Fetch.requestPaused', event => {
      const target = URL.parse(event.request.url);
      const host = target?.hostname.replace(/^\[|\]$/g, '') ?? '';
      const deny = (kind: EdgeBlock) => {
        this.options.blocked?.(kind, event.request.url.slice(0, 300));
        void tab.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      };
      if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password) return deny('scheme');
      if (policy === 'owner') instance.proxy.grant(host);
      else if (policy === 'allowlist') { if (!origins?.has(edgeOriginKey(target))) return deny('address'); }
      else if (policy === 'open') { /* Workflow website steps may reach any http or https host. */ }
      else if (!this.trusted.has(edgeOriginKey(target)) && !(isIP(host) ? reachableAddress(host) : reachableHostname(host))) return deny('address');
      if (event.request.headers['Service-Worker'] || event.request.headers['service-worker']) return deny('resource');
      void tab.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
    });
    await instance.browser.command('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, tab.sessionId, signal);
  }

  private watch(current: Current, instance: Instance, tab: EdgeTab) {
    let clear = 0;
    let checking = false;
    current.watcher = setInterval(async () => {
      if (checking || this.current !== current || current.ending) return;
      checking = true;
      try {
        if (instance.dead) return void this.endHandoff();
        const { result } = await tab.send<{ result: { value?: { kind: string; ready: string; url: string } } }>('Runtime.evaluate',
          { expression: this.options.handoffDoneProbe ??
            handoffProbe.replace("ready: document.readyState }", "ready: document.readyState, url: location.href }"),
          returnByValue: true, timeout: 1_000 });
        const page = result.value;
        // The check is done once the page has stayed free of it for two probes.
        clear = page && !page.kind && page.ready === 'complete' && /^https?:/.test(page.url) ? clear + 1 : 0;
        if (clear >= 2) await this.endHandoff();
      } catch { clear = 0; }
      finally { checking = false; }
    }, 1_000);
    current.watcher.unref();
  }

  private async endHandoff() {
    const current = this.current;
    if (!current) return;
    return current.ending ??= Promise.resolve().then(async () => {
      clearTimeout(current.timer);
      if (current.opening) await current.opened.promise;
      clearInterval(current.watcher);
      try {
        // Keep the hand-off pending until Browser.close has flushed the profile.
        if (this.live?.visible) await this.shutdown();
      } finally {
        this.current = undefined;
        current.opened.resolve();
        this.notify(undefined);
        this.scheduleIdle();
        this.wake();
      }
    });
  }

  private notify(handoff: Handoff | undefined) {
    try { this.options.onHandoff?.(handoff); } catch { /* A notice must not break reading. */ }
    for (const watch of this.watchers) watch(handoff);
  }

  private async lost(instance: Instance) {
    if (this.live === instance) {
      this.live = undefined;
      this.instance = undefined;
      this.kept.clear();
      if (this.current && instance.visible) await this.endHandoff();
    }
    await stopChild(instance.child);
    await instance.proxy.close();
  }

  private async shutdown() {
    const pending = this.instance;
    this.instance = undefined;
    this.live = undefined;
    this.kept.clear();
    const instance = await pending?.catch(() => undefined);
    if (!instance) return;
    if (!instance.dead) {
      // Browser.close lets Edge flush cookies and consent to the profile.
      void instance.browser.command('Browser.close', {}, undefined, AbortSignal.timeout(5_000)).catch(() => {});
      await Promise.race([instance.closed, pause(5_000, undefined, { ref: false })]);
      try { instance.socket.close(); } catch { /* Already closed. */ }
    }
    await stopChild(instance.child);
    await instance.proxy.close();
  }
}

/** Waits briefly for Edge to exit after Browser.close, then ends its whole process tree. */
async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<boolean>(resolve => child.once('exit', () => resolve(true)));
  if (await Promise.race([exited, pause(3_000, false, { ref: false })])) return;
  if (child.pid && process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
  }
  child.kill();
}

/** Origin and path only, so a hand-off notice never carries query values. */
export function safeHandoffUrl(value: string) {
  const url = URL.parse(value);
  return url && /^https?:$/.test(url.protocol) ? url.origin + url.pathname : '';
}

/** The allowlist key of a URL: `scheme://host:port` with the default port written out. */
export function edgeOriginKey(url: URL) {
  return `${url.protocol}//${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`;
}

/** The promise, or the signal's reason as soon as the signal aborts (the command itself still settles in the background). */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}
