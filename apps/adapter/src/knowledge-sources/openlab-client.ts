import { X509Certificate } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { checkServerIdentity, connect, type PeerCertificate } from 'node:tls';
import { SourceError } from './folder.ts';
import { gitBranch } from './git.ts';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const oid = /^[a-f0-9]{40}$/;
const maxMetadata = 4 * 1024 * 1024;
export const memberToken = (value: unknown): value is string => typeof value === 'string' && oid.test(value);

export function repositoryId(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new SourceError('service-repository');
  return value;
}

export function serviceOrigin(value: unknown) {
  try {
    if (typeof value === 'string' && value.length <= 2048 && /^https:\/\//i.test(value.trim()) && !/[\x00-\x20\x7f\\]/.test(value.trim())) {
      const url = new URL(value.trim());
      if (url.protocol === 'https:' && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash) return url.origin;
    }
  } catch { /* Invalid input. */ }
  throw new SourceError('service-url');
}

const cloneUrl = (origin: string, id: string) => origin + '/git/' + repositoryId(id) + '.git';
const hostname = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

export class CertificateOffer extends SourceError {
  readonly fingerprint: string;
  constructor(fingerprint: string) { super('service-trust'); this.fingerprint = fingerprint; }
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

export async function discover(origin: string, known: string | undefined, fingerprint: unknown, signal: AbortSignal, useSystemTrust = false) {
  const infoSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const info = (certificate?: string) => new OpenLabClient(origin, '', certificate).info(infoSignal);
  if (useSystemTrust) return { info: await info(), cert: undefined };
  try {
    if (fingerprint === undefined) return { info: await info(known), cert: known };
  } catch (error) {
    if (!(error instanceof SourceError) || error.issue !== 'service-certificate') throw error;
    if (known) {
      // Probe with default trust before proposing a new self-signed pin. No credentials are sent.
      const trusted = await info().catch(untrusted => {
        if (!(untrusted instanceof SourceError) || untrusted.issue !== 'service-certificate') throw untrusted;
      });
      if (trusted) throw new SourceError('service-use-system-trust');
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

export type ServiceInfo = { serviceId: string; version: string; giteaVersion: string; events: boolean; serviceEvents: boolean; maxPushBytes: number };
export type Repository = { id: string; kbId: string; name: string; kind: 'bi' | 'document'; defaultBranch: string; remote: string };
type Branch = { name: string; oid: string };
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
  if (code === 429) return 'service-busy';
  if (code >= 500) return 'service-offline';
  return 'service-protocol';
}

function requestFailure(error: NodeJS.ErrnoException, signal: AbortSignal): never {
  signal.throwIfAborted();
  if (error.code?.startsWith('ERR_TLS_') || /CERT|SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER)/.test(error.code ?? '')) {
    throw new SourceError('service-certificate');
  }
  throw new SourceError('service-offline');
}

export class OpenLabClient {
  readonly origin: string;
  readonly #token: string;
  readonly #cert?: X509Certificate;

  constructor(origin: string, token: string, certificate?: string) {
    this.origin = origin;
    this.#token = token;
    if (certificate) this.#cert = new X509Certificate(certificate);
  }

  private async open(path: string, signal: AbortSignal, options: { body?: object; key?: string; cursor?: string; stream?: boolean } = {}) {
    const url = new URL(this.origin + path);
    const bytes = options.body && Buffer.from(JSON.stringify(options.body));
    const cert = this.#cert;
    const check = (host: string, peer: PeerCertificate) => {
      if (cert && !cert.raw.equals(peer.raw)) return Object.assign(new Error('Pinned certificate changed'), { code: 'ERR_TLS_PIN_CHANGED' });
      return checkServerIdentity(host, peer);
    };
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(url, { agent: false, method: bytes ? 'POST' : 'GET', signal, minVersion: 'TLSv1.2',
        ...(cert && { ca: cert.toString(), checkServerIdentity: check }),
        headers: { Accept: options.stream ? 'text/event-stream' : 'application/json',
          ...(this.#token && { Authorization: 'Bearer ' + this.#token }),
          ...(bytes && { 'Content-Type': 'application/json', 'Content-Length': bytes.length }),
          ...(options.key && { 'Idempotency-Key': options.key }), ...(options.cursor && { 'Last-Event-ID': options.cursor }) },
      }, resolve);
      if (options.stream) req.setTimeout(65_000, () => req.destroy());
      req.once('error', reject);
      req.end(bytes);
    }).catch(error => requestFailure(error, signal));
    const status = response.statusCode ?? 502;
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new SourceError(httpIssue(status));
    }
    return response;
  }

  private async json(path: string, signal: AbortSignal, body?: object, key?: string) {
    const response = await this.open(path, signal, { body, key });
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
      requestFailure(error as NodeJS.ErrnoException, signal);
    }
    try { return record(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
    catch { throw new SourceError('service-protocol'); }
  }

  async info(signal: AbortSignal): Promise<ServiceInfo> {
    const { serviceId, version, giteaVersion, features } = await this.json('/v1/info', signal);
    const { git, branches, events, serviceEvents, maxPushBytes } = record(features);
    if (typeof serviceId !== 'string' || !uuid.test(serviceId) || typeof version !== 'string' || !/^0\.1\.\d+$/.test(version) ||
        typeof giteaVersion !== 'string' || git !== true || branches !== true || typeof events !== 'boolean' ||
        typeof maxPushBytes !== 'number' || !Number.isSafeInteger(maxPushBytes) || maxPushBytes <= 0) throw new SourceError('service-protocol');
    return { serviceId, version, giteaVersion, events, serviceEvents: serviceEvents === true, maxPushBytes };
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

  async initialize(name: string, key: string, signal: AbortSignal) {
    return this.repository(await this.json('/v1/kbs', signal, { name, kind: 'bi' }, key));
  }

  private branch(value: unknown): Branch {
    const { name, oid: head } = record(value);
    if (typeof head !== 'string' || !oid.test(head)) throw new SourceError('service-protocol');
    return { name: gitBranch(name), oid: head };
  }

  async branches(id: string, signal: AbortSignal) {
    const { branches } = await this.json('/v1/kbs/' + repositoryId(id) + '/branches', signal);
    if (!Array.isArray(branches)) throw new SourceError('service-protocol');
    return branches.map(value => this.branch(value));
  }

  async createBranch(id: string, name: string, from: string, signal: AbortSignal) {
    return this.branch(await this.json('/v1/kbs/' + repositoryId(id) + '/branches', signal,
      { name: gitBranch(name), from: gitBranch(from) }));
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
              else yield { kind, cursor: next, target: { kb: repositoryId(event.kb), branch: gitBranch(event.branch) } };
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
