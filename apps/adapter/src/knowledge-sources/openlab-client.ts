import { createHash, X509Certificate } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { checkServerIdentity, connect, TLSSocket, type PeerCertificate } from 'node:tls';
import { knowledgeServerOrigin, marketplaceAuthPath, marketplaceGrant, normalizeFingerprint } from '../../../../packages/contracts/src/kb-server.ts';
import { SourceError } from './folder.ts';
import { gitBranch, gitBranchName } from './git.ts';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const oid = /^[a-f0-9]{40}$/;
const maxMetadata = 4 * 1024 * 1024;
const metadataTimeout = 30_000;
const metadataSpacing = 1250;
type Cached<T> = { until: number; value: Promise<T> };
export const memberToken = (value: unknown): value is string => typeof value === 'string' && oid.test(value);

export function repositoryId(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new SourceError('service-repository');
  return value;
}

/** Accepts a bare host or IP (default port 3180), `host:port`, or a full `https://` origin. */
export function serviceOrigin(value: unknown) {
  const origin = knowledgeServerOrigin(value);
  if (!origin) throw new SourceError('service-url');
  return origin;
}

const cloneUrl = (origin: string, id: string) => origin + '/git/' + repositoryId(id) + '.git';
const hostname = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

export class CertificateOffer extends SourceError {
  readonly fingerprint: string;
  readonly issuer?: string;
  /** `service-pin-changed` offers the new leaf of a server this OEP already trusted, for an explicit re-trust. */
  constructor(fingerprint: string, issuer?: string, issue?: 'service-pin-changed') {
    super(issue ?? (issuer === undefined ? 'service-trust' : 'service-use-system-trust'));
    this.fingerprint = fingerprint;
    this.issuer = issuer;
  }
}

export class ServiceBusy extends SourceError {
  readonly retryAt: number;
  constructor(retryAt: number) { super('service-busy'); this.retryAt = retryAt; }
}

// A server, proxy or skewed clock must not lock the client out for longer than this.
const maxRetryAfterMs = 10 * 60_000;

export function retryTime(header: string | undefined, now = Date.now()) {
  if (!header) return 0;
  const time = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
  return Number.isFinite(time) && time > now ? Math.min(time, now + maxRetryAfterMs) : 0;
}

/** The unauthenticated probe only obtains the proposed leaf. Identity and dates still have to match the URL. */
async function inspectCertificate(origin: string, signal: AbortSignal) {
  const url = new URL(origin);
  const host = hostname(url);
  signal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  signal.throwIfAborted();
  return new Promise<X509Certificate>((resolve, reject) => {
    const socket = connect({ host, port: Number(url.port || 443), ...(isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    const abort = () => socket.destroy(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', abort));
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      try {
        const peer = socket.getPeerCertificate();
        const cert = new X509Certificate(peer.raw);
        if (cert.ca || cert.issuer !== cert.subject || !cert.verify(cert.publicKey) || checkServerIdentity(host, peer) ||
            !(cert.validFromDate.getTime() <= Date.now() && Date.now() <= cert.validToDate.getTime())) throw new SourceError('service-certificate');
        resolve(cert);
      } catch { reject(new SourceError('service-certificate')); }
      finally { socket.destroy(); }
    });
  });
}

export type LeafPin = { fingerprint: string; publicKey: string };
export const leafPin = (cert: X509Certificate): LeafPin => ({ fingerprint: cert.fingerprint256,
  publicKey: 'sha256//' + createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64') });

export async function discover(origin: string, known: string | undefined, fingerprint: unknown, signal: AbortSignal,
  useSystemTrust = false): Promise<{ info: ServiceInfo; cert: string | undefined; pin?: LeafPin }> {
  // A confirmed fingerprint may arrive in any case or without colons.
  if (typeof fingerprint === 'string') fingerprint = normalizeFingerprint(fingerprint) ?? fingerprint;
  const infoSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const info = (certificate?: string, peer?: (cert: X509Certificate) => void) =>
    new OpenLabClient(origin, '', certificate).info(infoSignal, peer);
  const systemInfo = async () => {
    let peer: X509Certificate | undefined;
    const result = await info(undefined, cert => { peer = cert; });
    if (!peer) throw new SourceError('service-certificate');
    return { result, peer };
  };
  if (useSystemTrust) {
    const { result, peer } = await systemInfo();
    if (fingerprint !== peer.fingerprint256) throw new CertificateOffer(peer.fingerprint256, peer.issuer);
    // Later requests on this sign-in must reach the same leaf, not any certificate the system trusts.
    return { info: result, cert: undefined, pin: leafPin(peer) };
  }
  try {
    if (fingerprint === undefined) return { info: await info(known), cert: known };
  } catch (error) {
    if (!(error instanceof SourceError) || !['service-certificate', 'service-pin-changed'].includes(error.issue)) throw error;
    if (known) {
      // Probe with default trust before proposing a new self-signed pin. No credentials are sent.
      const trusted = await systemInfo().catch(untrusted => {
        if (!(untrusted instanceof SourceError) || untrusted.issue !== 'service-certificate') throw untrusted;
      });
      if (trusted) throw new CertificateOffer(trusted.peer.fingerprint256, trusted.peer.issuer);
    }
  }
  const offered = await inspectCertificate(origin, signal).catch(error => { signal.throwIfAborted();
    if (error instanceof SourceError) throw error;
    throw new SourceError('service-offline');
  });
  if (fingerprint !== offered.fingerprint256) throw new CertificateOffer(offered.fingerprint256);
  const cert = offered.toString();
  return { info: await info(cert), cert };
}

/** The leaf a server currently presents, without trusting it. No credentials are sent. */
export async function currentFingerprint(origin: string, signal: AbortSignal) {
  const cert = await inspectCertificate(origin, signal).catch(error => { signal.throwIfAborted();
    if (error instanceof SourceError) throw error;
    throw new SourceError('service-offline');
  });
  return cert.fingerprint256;
}

export type ServiceInfo ={ serviceId: string; version: string; giteaVersion: string; events: boolean; serviceEvents: boolean; maxPushBytes: number };
export type Repository = { id: string; kbId: string; name: string; kind: 'bi' | 'document'; defaultBranch: string; remote: string };
export type Branch = { name: string; oid: string };
type EventTarget = { kb: string; branch: string };
export type LiveEvent = { kind: 'ready' | 'reset'; cursor: string } |
  { kind: 'push' | 'reconcile'; cursor: string; target: EventTarget };

function record(value: unknown, issue = 'service-protocol') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SourceError(issue);
  return value as Record<string, unknown>;
}

function httpIssue(code: number) {
  if (code === 401 || code === 403) return 'service-auth';
  if (code === 413) return 'service-too-large';
  if (code === 404) return 'service-repository';
  if (code === 409) return 'service-conflict';
  if (code === 501) return 'live-unavailable';
  if (code >= 500) return 'service-offline';
  return 'service-protocol';
}

function requestFailure(error: NodeJS.ErrnoException, signal: AbortSignal, pinned = false): never {
  signal.throwIfAborted();
  // A leaf other than the pinned one answered. Only an explicit re-trust of the new certificate can move on.
  if (error.code === 'ERR_TLS_PIN_CHANGED') throw new SourceError('service-pin-changed');
  if (error.code?.startsWith('ERR_TLS_') || /CERT|SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER)/.test(error.code ?? '')) {
    throw new SourceError(pinned ? 'service-pin-changed' : 'service-certificate');
  }
  throw new SourceError('service-offline');
}

function exchangeIssue(code: number) {
  if (code === 401) return 'service-marketplace-session';
  if (code === 403) return 'service-marketplace-account';
  if (code === 421) return 'service-marketplace-address';
  if (code === 404 || code === 501) return 'service-marketplace-unconfigured';
  if (code === 502) return 'service-marketplace-offline';
  return httpIssue(code);
}

export class OpenLabClient {
  readonly origin: string;
  readonly #token: string;
  readonly #cert?: X509Certificate;
  readonly #pin?: string;
  readonly #repositories = new Map<string, Cached<Repository>>();
  readonly #branches = new Map<string, Cached<Branch[]>>();
  #nextMetadata = 0;
  #retryAt = 0;

  /** `pin` is a SHA-256 fingerprint that a system-trusted leaf must also match before any request is written. */
  constructor(origin: string, token: string, certificate?: string, pin?: string) {
    this.origin = origin;
    this.#token = token;
    if (certificate) this.#cert = new X509Certificate(certificate);
    this.#pin = pin;
  }

  private async open(path: string, signal: AbortSignal, options: { body?: object; key?: string; cursor?: string; stream?: boolean;
    authorization?: string; issue?: (code: number) => string } = {}) {
    signal.throwIfAborted();
    if (this.#retryAt > Date.now()) throw new ServiceBusy(this.#retryAt);
    const url = new URL(this.origin + path);
    const bytes = options.body && Buffer.from(JSON.stringify(options.body));
    const cert = this.#cert;
    const pin = this.#pin;
    const check = (host: string, peer: PeerCertificate) => {
      if (cert && !cert.raw.equals(peer.raw) || pin && peer.fingerprint256 !== pin) {
        return Object.assign(new Error('Pinned certificate changed'), { code: 'ERR_TLS_PIN_CHANGED' });
      }
      return checkServerIdentity(host, peer);
    };
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(url, { agent: false, method: bytes ? 'POST' : 'GET', signal, minVersion: 'TLSv1.2',
        ...(cert && { ca: cert.toString() }), ...((cert || pin) && { checkServerIdentity: check }),
        headers: { Accept: options.stream ? 'text/event-stream' : 'application/json',
          ...(options.authorization ? { Authorization: options.authorization } : this.#token && { Authorization: 'Bearer ' + this.#token }),
          ...(bytes && { 'Content-Type': 'application/json', 'Content-Length': bytes.length }),
          ...(options.key && { 'Idempotency-Key': options.key }), ...(options.cursor && { 'Last-Event-ID': options.cursor }) },
      }, resolve);
      if (options.stream) req.setTimeout(65_000, () => req.destroy());
      req.once('error', reject);
      req.end(bytes);
    }).catch(error => requestFailure(error, signal, Boolean(cert)));
    const status = response.statusCode ?? 502;
    if (status < 200 || status >= 300) {
      response.destroy();
      if (status === 429) {
        this.#retryAt = Math.max(this.#retryAt, retryTime(response.headers['retry-after']));
        throw new ServiceBusy(this.#retryAt);
      }
      throw new SourceError((options.issue ?? httpIssue)(status));
    }
    return response;
  }

  private async json(path: string, signal: AbortSignal, body?: object, key?: string, peer?: (cert: X509Certificate) => void,
    options: { authorization?: string; issue?: (code: number) => string } = {}) {
    const response = await this.open(path, signal, { body, key, ...options });
    const certificate = peer && response.socket instanceof TLSSocket && response.socket.getPeerX509Certificate();
    if (certificate) peer?.(certificate);
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const data of response) {
        total += data.length;
        if (total > maxMetadata) throw new SourceError('service-protocol');
        chunks.push(data);
      }
    } catch (error) {
      if (error instanceof SourceError) throw error;
      requestFailure(error as NodeJS.ErrnoException, signal, Boolean(this.#cert));
    }
    try { return record(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
    catch { throw new SourceError('service-protocol'); }
  }

  async info(signal: AbortSignal, peer?: (cert: X509Certificate) => void): Promise<ServiceInfo> {
    const { serviceId, version, giteaVersion, features } = await this.json('/v1/info', signal, undefined, undefined, peer);
    const { git, branches, events, serviceEvents, maxPushBytes } = record(features);
    if (typeof serviceId !== 'string' || !uuid.test(serviceId) || typeof version !== 'string' || !/^0\.1\.\d+$/.test(version) ||
        typeof giteaVersion !== 'string' || git !== true || branches !== true || typeof events !== 'boolean' ||
        typeof maxPushBytes !== 'number' || !Number.isSafeInteger(maxPushBytes) || maxPushBytes <= 0) throw new SourceError('service-protocol');
    return { serviceId, version, giteaVersion, events, serviceEvents: serviceEvents === true, maxPushBytes };
  }

  /**
   * Exchanges a single-use Marketplace identity ticket for a KB token. The ticket is bound to `audience`, the origin
   * OEP connected to; no Marketplace session or other credential is sent. The ticket goes only to this server, after
   * the same certificate checks as every other request, and is never kept.
   */
  async exchangeMarketplace(ticket: string, audience: string, signal: AbortSignal) {
    const grant = marketplaceGrant(await this.json(marketplaceAuthPath, signal, { ticket, audience }, undefined, undefined,
      { issue: exchangeIssue }));
    if (!grant) throw new SourceError('service-protocol');
    return grant;
  }

  async member(signal: AbortSignal) {
    const { username } = await this.json('/v1/me', signal);
    if (typeof username !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(username)) throw new SourceError('service-protocol');
    return username;
  }

  private repository(value: unknown): Repository {
    const { id, repositoryId: other, kbId, name, kind, defaultBranch, cloneUrl: advertised } = record(value);
    const key = repositoryId(id);
    const remote = cloneUrl(this.origin, key);
    if (other !== key || advertised !== remote || typeof name !== 'string' || !name.trim() || name.length > 120 ||
        kind !== 'bi' && kind !== 'document') throw new SourceError('service-protocol');
    return { id: key, kbId: repositoryId(kbId), name, kind, defaultBranch: gitBranch(defaultBranch), remote };
  }

  async repositories(signal: AbortSignal) {
    const { kbs } = await this.json('/v1/kbs', signal);
    if (!Array.isArray(kbs)) throw new SourceError('service-protocol');
    return kbs.map(value => this.repository(value));
  }

  async get(id: string, signal: AbortSignal) {
    return this.repository(await this.json('/v1/kbs/' + repositoryId(id), signal));
  }

  private cached<T>(cache: Map<string, Cached<T>>, id: string, ttl: number, read: (signal: AbortSignal) => Promise<T>) {
    const current = cache.get(id);
    const now = Date.now();
    if (current && current.until > now) return current.value;
    if (this.#retryAt > now) return Promise.reject(new ServiceBusy(this.#retryAt));
    // Only live metadata uses this queue. Leave headroom in the member's 60/min quota for user actions and SSE.
    const slot = Math.max(now, this.#nextMetadata);
    this.#nextMetadata = slot + metadataSpacing;
    const entry: Cached<T> = { until: Infinity, value: (async () => {
      if (slot > now) await new Promise<void>(resolve => setTimeout(resolve, slot - now).unref());
      const deadline = AbortSignal.timeout(metadataTimeout);
      try { return await read(deadline); }
      catch (error) { throw deadline.aborted ? new SourceError('service-offline') : error; }
    })() };
    cache.set(id, entry);
    void entry.value.then(() => { entry.until = Date.now() + ttl; }, () => {
      if (cache.get(id) === entry) cache.delete(id);
    });
    return entry.value;
  }

  liveRepository(id: string) {
    return this.cached(this.#repositories, id, 300_000, signal => this.get(id, signal));
  }

  liveBranches(id: string, branch?: string): Promise<Branch[]> {
    const previous = this.#branches.get(id);
    const pending = this.cached(this.#branches, id, 2000, signal => this.branches(id, signal));
    if (!branch || pending !== previous?.value) return pending;
    return pending.then(branches => {
      if (branches.some(entry => entry.name === branch)) return branches;
      // A branch can be created before its event is delivered. Share one fresh read for a cached miss.
      if (this.#branches.get(id) === previous) this.invalidateBranches(id);
      return this.liveBranches(id);
    });
  }

  invalidateBranches(id?: string) {
    if (id) this.#branches.delete(id);
    else this.#branches.clear();
  }

  async initialize(name: string, key: string, signal: AbortSignal) {
    return this.repository(await this.json('/v1/kbs', signal, { name, kind: 'bi' }, key));
  }

  private branch(value: unknown): Branch {
    const { name, oid: head } = record(value);
    if (typeof head !== 'string' || !oid.test(head)) throw new SourceError('service-protocol');
    // Listings include companion attachment branches; callers pick editions with gitBranch().
    return { name: gitBranchName(name), oid: head };
  }

  async branches(id: string, signal: AbortSignal) {
    const { branches } = await this.json('/v1/kbs/' + repositoryId(id) + '/branches', signal);
    if (!Array.isArray(branches)) throw new SourceError('service-protocol');
    return branches.map(value => this.branch(value));
  }

  async createBranch(id: string, name: string, from: string, signal: AbortSignal) {
    const branch = this.branch(await this.json('/v1/kbs/' + repositoryId(id) + '/branches', signal,
      { name: gitBranch(name), from: gitBranch(from) }));
    this.invalidateBranches(id);
    return branch;
  }

  async *events(target: EventTarget | undefined, cursor: string | undefined, signal: AbortSignal): AsyncIterable<LiveEvent> {
    const query = new URLSearchParams(target ? { kb: repositoryId(target.kb), branch: gitBranch(target.branch) } : { scope: 'service' });
    const response = await this.open('/v1/events?' + query.toString(), signal, { stream: true, cursor });
    if (!/^text\/event-stream(?:;|$)/i.test(response.headers['content-type'] ?? '')) {
      response.destroy();
      throw new SourceError('service-protocol');
    }
    const decoder = new StringDecoder();
    let buffer = '';
    let kind = '';
    let next = '';
    let data = '';
    try {
      for await (const chunk of response) {
        buffer += decoder.write(chunk);
        let end: number;
        while ((end = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, end).replace(/\r$/, '');
          buffer = buffer.slice(end + 1);
          if (!line) {
            if (/^[a-zA-Z0-9._:-]{1,180}$/.test(next) && (kind === 'ready' || kind === 'reset' || kind === 'push' || kind === 'reconcile')) {
              let event;
              try { event = record(JSON.parse(data)); } catch { throw new SourceError('service-protocol'); }
              if (target && (event.kb !== target.kb || event.branch !== target.branch)) throw new SourceError('service-protocol');
              if (kind === 'ready' || kind === 'reset') yield { kind, cursor: next };
              else yield { kind, cursor: next, target: { kb: repositoryId(event.kb), branch: gitBranchName(event.branch) } };
            }
            kind = next = data = '';
          } else if (line.startsWith('id:')) next = line.slice(3).trim();
          else if (line.startsWith('event:')) kind = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).replace(/^ /, '') + '\n';
          if (data.length > 8192) throw new SourceError('service-protocol');
        }
        if (buffer.length > 8192) throw new SourceError('service-protocol');
      }
    } catch (error) {
      if (error instanceof SourceError) throw error;
      requestFailure(error as NodeJS.ErrnoException, signal);
    } finally { response.destroy(); }
  }
}
