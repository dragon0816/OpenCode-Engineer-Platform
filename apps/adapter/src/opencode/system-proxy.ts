import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect, isIP, type Socket } from 'node:net';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { isWindowsSecurityBlock, securityBlockReason } from '../../../../packages/contracts/src/windows-security-block.ts';
import { atRepo } from '../../../launcher/src/paths.ts';
import { releaseHelper } from '../runs/windows-release-helper.ts';

// Web access through the user's system proxy (see docs/DECISIONS.md, 2026-12-02 "Web access follows the Windows
// system proxy"). On company networks direct internet access is often blocked and every request must go through the
// proxy chosen by Internet Options (static, PAC script or WPAD). OEP keeps its own policy checks on the target host and
// only then asks the proxy for a tunnel. The proxy resolves the name, so a site that the local DNS cannot resolve still
// works through it.

export type ProxyServer = { host: string; port: number };
export type ProxyRoute = { kind: 'direct' } | { kind: 'proxy'; servers: ProxyServer[] };
export type ProxyResolver = (url: URL, signal: AbortSignal) => Promise<ProxyRoute>;
export type ProxyAuthScheme = 'Negotiate' | 'NTLM' | 'Basic';
/** One authentication exchange with a proxy. step() receives the proxy's challenge, empty on the first round. */
export type ProxyAuthSession = { step(challenge: string, signal: AbortSignal): Promise<string>; close(): void };
/** Produces proxy credentials. It returns undefined for a scheme it cannot answer. */
export type ProxyAuthenticator = { schemes: readonly ProxyAuthScheme[]; begin(scheme: ProxyAuthScheme, proxy: ProxyServer): ProxyAuthSession | undefined };
export type SystemNetwork = { resolve: ProxyResolver; auth?: ProxyAuthenticator };

/**
 * Why a connection failed, in words the owner and the model can act on.
 * - proxy-unreachable: a proxy is required but OEP could not connect to it.
 * - proxy-auth: the proxy asked for credentials that OEP could not provide, or refused them.
 * - proxy-blocked: the proxy refused the site (HTTP 403 or another refusal).
 * - proxy-upstream: the proxy could not reach the site (HTTP 502, 503 or 504).
 * - dns: the site name could not be resolved.
 * - unreachable: a direct connection to the site failed.
 */
export const networkIssues = ['proxy-unreachable', 'proxy-auth', 'proxy-blocked', 'proxy-upstream', 'dns', 'unreachable'] as const;
export type NetworkIssue = typeof networkIssues[number];
export class NetworkError extends Error {
  readonly issue: NetworkIssue;
  readonly status?: number;
  constructor(issue: NetworkIssue, status?: number) {
    super(issue);
    this.issue = issue;
    this.status = status;
  }
}

export const directRoute: ProxyRoute = Object.freeze({ kind: 'direct' });
const connectTimeout = 5_000;
const handshakeTimeout = 8_000;
const headLimit = 32 * 1024;

const loopbackName = (host: string) => /^(?:localhost|.*\.localhost)\.?$/i.test(host) ||
  isIP(host) === 4 && host.startsWith('127.') || host === '::1' || host === '0.0.0.0' || host === '::';

/** Parses a proxy list from Internet Options, a PAC answer or the Edge policy for one URL scheme. */
export function parseProxyList(list: string | null | undefined, scheme: 'http' | 'https'): ProxyServer[] | 'direct' {
  const entries = (list ?? '').split(/[;\s]+/).filter(Boolean);
  const tokens: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    // A PAC answer may read "PROXY host:port": keep the keyword with its address.
    const entry = entries[index];
    if (/^(?:PROXY|HTTPS?|SOCKS[45]?)$/i.test(entry) && entries[index + 1]) tokens.push(entry + ' ' + entries[++index]);
    else tokens.push(entry);
  }
  const scoped = tokens.filter(token => /^[a-z]+=/i.test(token));
  const chosen = scoped.length ? scoped.filter(token => token.toLowerCase().startsWith(scheme + '='))
    .map(token => token.slice(scheme.length + 1)) : tokens;
  if (!chosen.length) return 'direct';
  const servers: ProxyServer[] = [];
  for (const token of chosen) {
    if (/^DIRECT$/i.test(token)) { if (!servers.length) return 'direct'; break; }
    if (/^SOCKS/i.test(token)) continue;
    const address = token.replace(/^(?:PROXY|HTTPS?)\s+/i, '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    const match = /^(\[[0-9a-f:.]+\]|[^:\s]+)(?::(\d{1,5}))?$/i.exec(address);
    if (!match) continue;
    const port = Number(match[2] ?? 80);
    if (port > 0 && port < 65536) servers.push({ host: match[1].replace(/^\[|\]$/g, ''), port });
  }
  return servers.length ? servers : 'direct';
}

/** Matches a host against a WinINet or Edge bypass list ("<local>", "*.example.invalid", "10.*"). */
export function proxyBypassed(host: string, bypass: string | null | undefined) {
  const name = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (loopbackName(name)) return true;
  for (const raw of (bypass ?? '').split(/[;,\s]+/)) {
    const entry = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, '');
    if (!entry) continue;
    if (entry === '<local>') { if (!name.includes('.') && !isIP(name)) return true; continue; }
    if (entry === '<-loopback>') continue;
    const pattern = entry.replace(/:\d+$/, '').replace(/^\./, '*.');
    const expression = new RegExp('^' + pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    if (expression.test(name)) return true;
  }
  return false;
}

export type SystemProxyConfig = {
  autoDetect?: boolean; autoConfigUrl?: string | null; proxy?: string | null; bypass?: string | null;
  edge?: { mode?: string | null; pacUrl?: string | null; server?: string | null; bypass?: string | null; settings?: string | null };
};
export type ProxyPlan = { auto?: { pac?: string; detect: boolean }; fixed?: { proxy: string; bypass?: string } };

/** Turns the Windows and Edge settings into the steps Edge itself would follow. The Edge policy wins when set. */
export function proxyPlan(config: SystemProxyConfig): ProxyPlan {
  let edge = { mode: config.edge?.mode, pacUrl: config.edge?.pacUrl, server: config.edge?.server, bypass: config.edge?.bypass };
  try {
    const settings = config.edge?.settings ? JSON.parse(config.edge.settings) : undefined;
    if (settings && typeof settings === 'object') {
      edge = { mode: settings.ProxyMode ?? edge.mode, pacUrl: settings.ProxyPacUrl ?? edge.pacUrl,
        server: settings.ProxyServer ?? edge.server, bypass: settings.ProxyBypassList ?? edge.bypass };
    }
  } catch { /* A malformed policy falls back to the other settings, as in Edge. */ }
  if (edge.mode === 'direct') return {};
  if (edge.mode === 'auto_detect') return { auto: { detect: true } };
  if (edge.mode === 'pac_script' && edge.pacUrl) return { auto: { pac: edge.pacUrl, detect: false } };
  if (edge.mode === 'fixed_servers' && edge.server) return { fixed: { proxy: edge.server, ...(edge.bypass && { bypass: edge.bypass }) } };
  const plan: ProxyPlan = {};
  if (config.autoDetect || config.autoConfigUrl) plan.auto = { detect: Boolean(config.autoDetect), ...(config.autoConfigUrl && { pac: config.autoConfigUrl }) };
  if (config.proxy) plan.fixed = { proxy: config.proxy, ...(config.bypass && { bypass: config.bypass }) };
  return plan;
}

/** The route for one URL. autoAnswer is the PAC or WPAD answer, or undefined when that step failed or was not taken. */
export function routeFor(url: URL, plan: ProxyPlan, autoAnswer?: string): ProxyRoute {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const scheme = url.protocol === 'https:' ? 'https' : 'http';
  if (loopbackName(host)) return directRoute;
  if (plan.auto && autoAnswer !== undefined) {
    const servers = parseProxyList(autoAnswer, scheme);
    return servers === 'direct' ? directRoute : { kind: 'proxy', servers };
  }
  if (plan.fixed && !proxyBypassed(host, plan.fixed.bypass)) {
    const servers = parseProxyList(plan.fixed.proxy, scheme);
    return servers === 'direct' ? directRoute : { kind: 'proxy', servers };
  }
  return directRoute;
}

const configAge = 30_000;
const routeAge = 5 * 60_000;
const failedRouteAge = 30_000;
const resolveTimeout = 10_000;

type HelperReply = Record<string, unknown> & { id: number; error?: string };

function openWindowsHelper() {
  const packaged = releaseHelper('oep-system-proxy.exe');
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = packaged ? [] : ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
    '-File', atRepo('scripts/windows/system-proxy-helper.ps1')];
  return spawn(packaged?.path ?? powershell, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
}

/** The WinHTTP and SSPI helper. It starts once on demand and ends with OEP. */
class WindowsHelper {
  private child?: ChildProcessWithoutNullStreams;
  private ready?: Promise<void>;
  private next = 1;
  private pending = new Map<number, (reply: HelperReply) => void>();

  private readonly open: typeof openWindowsHelper;
  constructor(open: typeof openWindowsHelper) { this.open = open; }

  start() {
    if (this.ready) return this.ready;
    const child = this.open();
    this.child = child;
    const started = Promise.withResolvers<void>();
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        let reply: HelperReply;
        try { reply = JSON.parse(line); } catch { continue; }
        if (reply.ready === true) { started.resolve(); continue; }
        this.pending.get(reply.id)?.(reply);
        this.pending.delete(reply.id);
      }
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < 8192) stderr += chunk.slice(0, 8192 - stderr.length);
    });
    const stop = () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.ready = undefined;
      started.reject(new Error('system-proxy-helper'));
      for (const answer of this.pending.values()) answer({ id: 0, error: 'helper' });
      this.pending.clear();
    };
    child.stdin.once('error', stop);
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (isWindowsSecurityBlock(error.code, error.message)) console.error('OEP system proxy: ' + securityBlockReason);
      stop();
    });
    child.once('close', code => {
      if (code && isWindowsSecurityBlock(code, stderr)) console.error('OEP system proxy: ' + securityBlockReason);
      stop();
    });
    // OEP may exit while the helper idles; it ends when its input closes.
    child.unref();
    (child.stdin as unknown as Socket).unref?.();
    (child.stdout as unknown as Socket).unref?.();
    (child.stderr as unknown as Socket).unref?.();
    this.ready = started.promise;
    void this.ready.catch(() => {});
    return this.ready;
  }

  async call(op: string, fields: Record<string, unknown>, signal: AbortSignal): Promise<HelperReply> {
    await raceSignal(this.start(), signal);
    const child = this.child;
    if (!child) throw new Error('system-proxy-helper');
    const id = this.next++;
    const answer = Promise.withResolvers<HelperReply>();
    this.pending.set(id, answer.resolve);
    child.stdin.write(JSON.stringify({ id, op, ...fields }) + '\n');
    try { return await raceSignal(answer.promise, signal); }
    finally { this.pending.delete(id); }
  }

  close() {
    this.child?.stdin.end();
    this.child?.kill();
  }
}

async function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const abort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try { return await Promise.race([promise, aborted.promise]); }
  finally { signal.removeEventListener('abort', abort); }
}

/**
 * The system proxy as Windows reports it. Proxy answers are cached per origin. When Windows cannot answer in time the
 * connection goes direct, as it did before this module existed.
 */
export function windowsSystemNetwork(open = openWindowsHelper): SystemNetwork & { close(): void } {
  const helper = new WindowsHelper(open);
  let config: { at: number; plan: Promise<ProxyPlan> } | undefined;
  const routes = new Map<string, { until: number; route: Promise<ProxyRoute> }>();
  const planNow = (signal: AbortSignal) => {
    if (!config || Date.now() - config.at > configAge) {
      const plan = helper.call('config', {}, AbortSignal.any([signal, AbortSignal.timeout(resolveTimeout)]))
        .then(reply => proxyPlan(reply as SystemProxyConfig));
      config = { at: Date.now(), plan };
      plan.catch(() => { if (config?.plan === plan) config = undefined; });
    }
    return config.plan;
  };
  const resolve: ProxyResolver = async (url, signal) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (loopbackName(host)) return directRoute;
    const key = url.protocol + '//' + url.host;
    const cached = routes.get(key);
    if (cached && cached.until > Date.now()) return raceSignal(cached.route, signal);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(resolveTimeout)]);
    const route = (async () => {
      const plan = await planNow(bounded);
      let answer: string | undefined;
      if (plan.auto) {
        const reply = await helper.call('auto', { url: url.origin + '/', pac: plan.auto.pac ?? '', detect: plan.auto.detect }, bounded);
        if (typeof reply.list === 'string') answer = reply.list;
      }
      return routeFor(url, plan, answer);
    })();
    // Windows did not answer: keep the earlier behaviour (direct) and ask again soon.
    const settled = route.catch(() => {
      routes.set(key, { until: Date.now() + failedRouteAge, route: Promise.resolve(directRoute) });
      return directRoute;
    });
    routes.set(key, { until: Date.now() + routeAge, route: settled });
    return raceSignal(settled, signal);
  };
  let context = 0;
  const auth: ProxyAuthenticator = {
    schemes: ['Negotiate', 'NTLM'],
    begin(scheme, proxy) {
      if (scheme !== 'Negotiate' && scheme !== 'NTLM') return;
      const ctx = 'c' + ++context;
      return {
        async step(challenge, signal) {
          const reply = await helper.call('auth', { ctx, package: scheme, target: 'HTTP/' + proxy.host, challenge }, signal);
          if (typeof reply.token !== 'string' || reply.error) throw new NetworkError('proxy-auth', 407);
          return reply.token;
        },
        close() { void helper.call('free', { ctx }, AbortSignal.timeout(5_000)).catch(() => {}); },
      };
    },
  };
  return { resolve, auth, close: () => helper.close() };
}

type Head = { status: number; headers: Map<string, string[]>; rest: Buffer };

/** Reads one HTTP response head from the socket. Bytes after the head are returned in rest. */
function readHead(socket: Socket, signal: AbortSignal): Promise<Head> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const done = (error?: Error, head?: Head) => {
      socket.off('data', data); socket.off('error', failed); socket.off('close', closed);
      signal.removeEventListener('abort', aborted);
      socket.pause();
      if (error) reject(error); else resolve(head!);
    };
    const data = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) { if (buffer.length > headLimit) done(new NetworkError('proxy-blocked')); return; }
      const lines = buffer.subarray(0, end).toString('latin1').split('\r\n');
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0] ?? '');
      if (!status) return done(new NetworkError('proxy-blocked'));
      const headers = new Map<string, string[]>();
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        headers.set(name, [...headers.get(name) ?? [], line.slice(colon + 1).trim()]);
      }
      done(undefined, { status: Number(status[1]), headers, rest: buffer.subarray(end + 4) });
    };
    const failed = () => done(new NetworkError('proxy-unreachable'));
    const closed = () => done(new NetworkError('proxy-unreachable'));
    const aborted = () => done(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    socket.on('data', data); socket.once('error', failed); socket.once('close', closed);
    signal.addEventListener('abort', aborted, { once: true });
    socket.resume();
  });
}

/** Reads and discards a response body of a known length, or returns false when the connection cannot be reused. */
async function drain(socket: Socket, head: Head, signal: AbortSignal) {
  const close = (head.headers.get('proxy-connection') ?? head.headers.get('connection') ?? []).some(value => /close/i.test(value));
  const length = Number(head.headers.get('content-length')?.[0] ?? (close ? NaN : 0));
  if (close || !Number.isFinite(length) || length > headLimit || head.headers.has('transfer-encoding')) return false;
  let remaining = length - head.rest.length;
  if (remaining < 0) return false;
  while (remaining > 0) {
    const chunk = await new Promise<Buffer>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      socket.once('data', value => { signal.removeEventListener('abort', abort); socket.pause(); resolve(value); });
      socket.once('close', () => reject(new NetworkError('proxy-unreachable')));
      socket.resume();
    });
    remaining -= chunk.length;
  }
  return remaining === 0;
}

function dialProxy(server: ProxyServer, signal: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: server.host, port: server.port });
    const timer = setTimeout(() => fail(), connectTimeout);
    const abort = () => fail(signal.reason);
    const fail = (reason?: unknown) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      socket.destroy();
      reject(reason instanceof Error && signal.aborted ? reason : new NetworkError('proxy-unreachable'));
    };
    signal.addEventListener('abort', abort, { once: true });
    socket.once('error', () => fail());
    socket.once('connect', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      socket.removeAllListeners('error');
      resolve(socket);
    });
  });
}

/** Offered schemes from Proxy-Authenticate, with the token that follows each scheme name. */
function offers(head: Head) {
  const found = new Map<string, string>();
  for (const value of head.headers.get('proxy-authenticate') ?? []) {
    const match = /^\s*([A-Za-z]+)(?:\s+(.*))?$/.exec(value);
    if (match) found.set(match[1].toLowerCase(), (match[2] ?? '').trim());
  }
  return found;
}

function refused(head: Head): NetworkError {
  const squid = (head.headers.get('x-squid-error') ?? []).join(' ');
  if (/DNS/i.test(squid)) return new NetworkError('dns', head.status);
  if (head.status === 407) return new NetworkError('proxy-auth', 407);
  if ([502, 503, 504].includes(head.status)) return new NetworkError('proxy-upstream', head.status);
  return new NetworkError('proxy-blocked', head.status);
}

export type ProxyHandshake = { socket: Socket; head: Head; authorization?: string };

/**
 * Sends one request head to a proxy and answers its 407 challenges on the same connection, as NTLM requires.
 * accept() decides which final status keeps the connection.
 */
export async function proxyHandshake(server: ProxyServer, request: (authorization?: string) => string, accept: (status: number) => boolean,
  auth: ProxyAuthenticator | undefined, parent: AbortSignal): Promise<ProxyHandshake> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(handshakeTimeout)]);
  let socket = await dialProxy(server, signal);
  let session: ProxyAuthSession | undefined;
  let scheme: ProxyAuthScheme | undefined;
  let authorization: string | undefined;
  try {
    for (let round = 0; ; round++) {
      socket.write(request(authorization));
      let head: Head;
      try { head = await readHead(socket, signal); }
      catch (error) {
        // A proxy that closes the connection after a credential means it refused the credential.
        if (authorization && error instanceof NetworkError) throw new NetworkError('proxy-auth', 407);
        throw error;
      }
      if (head.status !== 407) {
        if (!accept(head.status)) throw refused(head);
        return { socket, head, ...(scheme === 'Basic' && authorization && { authorization }) };
      }
      const offered = offers(head);
      if (!session) {
        scheme = auth?.schemes.find(name => offered.has(name.toLowerCase()));
        session = scheme && auth?.begin(scheme, server);
        if (!session || !scheme) throw new NetworkError('proxy-auth', 407);
      }
      const challenge = offered.get(scheme!.toLowerCase()) ?? '';
      // A second 407 without a challenge means the proxy rejected the credentials.
      if (round > 0 && (!challenge || scheme === 'Basic') || round > 4) throw new NetworkError('proxy-auth', 407);
      let token: string;
      try { token = await session.step(challenge, signal); }
      catch (error) { if (signal.aborted) throw error; throw new NetworkError('proxy-auth', 407); }
      authorization = `${scheme} ${token}`;
      if (!await drain(socket, head, signal).catch(() => false)) {
        // NTLM cannot continue on a new connection, but Negotiate (Kerberos) and Basic can.
        socket.destroy();
        socket = await dialProxy(server, signal);
      }
    }
  } catch (error) {
    socket.destroy();
    if (signal.aborted && !parent.aborted && !(error instanceof NetworkError)) throw new NetworkError('proxy-unreachable');
    throw error;
  } finally { session?.close(); }
}

const authority = (host: string, port: number) => `${isIP(host) === 6 ? '[' + host + ']' : host}:${port}`;

/** Opens a CONNECT tunnel to host:port through the first proxy of the route that answers. The socket is paused: pipe it, wrap it in TLS or resume it. */
export async function openTunnel(servers: ProxyServer[], host: string, port: number, auth: ProxyAuthenticator | undefined,
  signal: AbortSignal): Promise<Socket> {
  let last: unknown = new NetworkError('proxy-unreachable');
  for (const server of servers) {
    try {
      const target = authority(host, port);
      const { socket, head } = await proxyHandshake(server, authorization =>
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authorization ? `Proxy-Authorization: ${authorization}\r\n` : ''}\r\n`,
      status => status >= 200 && status < 300, auth, signal);
      if (head.rest.length) socket.unshift(head.rest);
      return socket;
    } catch (error) {
      last = error;
      // Only an unreachable proxy moves on to the next one in the list.
      if (!(error instanceof NetworkError) || error.issue !== 'proxy-unreachable') throw error;
    }
  }
  throw last;
}

/** Proxies that asked for credentials once. Plain HTTP requests to them authenticate the connection first. */
const authenticating = new Set<string>();

/**
 * A connection to a proxy for one plain-HTTP request in absolute form. When the proxy is known to require
 * credentials, the connection is authenticated first with a HEAD request for the same URL. The socket may be paused:
 * resume it when the request takes it over.
 */
export async function proxyHttpConnection(servers: ProxyServer[], url: URL, auth: ProxyAuthenticator | undefined, signal: AbortSignal):
  Promise<{ socket: Socket; server: ProxyServer; authorization?: string }> {
  let last: unknown = new NetworkError('proxy-unreachable');
  for (const server of servers) {
    try {
      if (!authenticating.has(`${server.host}:${server.port}`)) return { socket: await dialProxy(server, signal), server };
      const { socket, head, authorization } = await proxyHandshake(server, value =>
        `HEAD ${url.href} HTTP/1.1\r\nHost: ${url.host}\r\nProxy-Connection: keep-alive\r\n${value ? `Proxy-Authorization: ${value}\r\n` : ''}\r\n`,
      () => true, auth, signal);
      if (head.rest.length) socket.unshift(head.rest);
      return { socket, server, ...(authorization && { authorization }) };
    } catch (error) {
      last = error;
      if (!(error instanceof NetworkError) || error.issue !== 'proxy-unreachable') throw error;
    }
  }
  throw last;
}

/** Remembers that a proxy asked for credentials on a plain HTTP request. */
export function proxyNeedsAuth(server: ProxyServer) {
  authenticating.add(`${server.host}:${server.port}`);
}

/** Classifies a socket error of a direct connection. */
export function directIssue(error: unknown): NetworkIssue {
  if (error instanceof NetworkError) return error.issue;
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? '';
  return ['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'ENODATA'].includes(code) ? 'dns' : 'unreachable';
}

/**
 * A static web read through a proxy: a CONNECT tunnel with end-to-end TLS for https, or an absolute-form request for
 * http. connectHost is the name or pinned address the proxy is asked to reach.
 */
export async function requestThroughProxy(url: URL, servers: ProxyServer[], connectHost: string, headers: OutgoingHttpHeaders,
  auth: ProxyAuthenticator | undefined, signal: AbortSignal): Promise<IncomingMessage> {
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol === 'https:') {
    const tunnel = await openTunnel(servers, connectHost, port, auth, signal);
    return new Promise((resolve, reject) => {
      // No agent: with createConnection the request uses this tunnel only (agent: false would make a new agent instead).
      const outgoing = httpsRequest(url, {
        signal, maxHeaderSize: 16 * 1024, headers: { ...headers, host: url.host }, port, defaultPort: 443,
        // The tunnel was paused after the proxy's answer; TLS takes it over in the same tick.
        createConnection: () => tlsConnect({ socket: tunnel.resume(), ...(!isIP(host) && { servername: host }), rejectUnauthorized: true,
          ALPNProtocols: ['http/1.1'] }),
      }, resolve);
      outgoing.once('error', error => { tunnel.destroy(); reject(error); });
      outgoing.end();
    });
  }
  const send = async (retry: boolean): Promise<IncomingMessage> => {
    const { socket, server, authorization } = await proxyHttpConnection(servers, url, auth, signal);
    const target = new URL(url.href);
    if (connectHost !== host) target.hostname = connectHost;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = httpRequest({ method: 'GET', path: target.href, setHost: false, signal, maxHeaderSize: 16 * 1024,
        headers: { ...headers, host: url.host, ...(authorization && { 'proxy-authorization': authorization }) },
        createConnection: () => socket.resume() }, resolve);
      outgoing.once('error', error => { socket.destroy(); reject(error); });
      outgoing.end();
    });
    if (response.statusCode !== 407) {
      const refusal = proxyRefusal(response);
      if (refusal) { response.destroy(); throw refusal; }
      return response;
    }
    response.destroy();
    if (!retry || !auth) throw new NetworkError('proxy-auth', 407);
    proxyNeedsAuth(server);
    return send(false);
  };
  return send(true);
}

/** A response that came from the proxy itself rather than the site: a Squid-style error page. */
export function proxyRefusal(response: IncomingMessage) {
  const squid = response.headers['x-squid-error'];
  if (!squid) return;
  const text = Array.isArray(squid) ? squid.join(' ') : squid;
  if (/DNS/i.test(text)) return new NetworkError('dns', response.statusCode);
  if ([502, 503, 504].includes(response.statusCode ?? 0)) return new NetworkError('proxy-upstream', response.statusCode);
  if (response.statusCode === 403) return new NetworkError('proxy-blocked', 403);
}
