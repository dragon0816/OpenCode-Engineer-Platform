import { X509Certificate } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { Agent, request } from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity, connect, getCACertificates } from 'node:tls';
import type { TLSSocket } from 'node:tls';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';

export type Endpoint = { origin: string; fingerprint?: string; awaitingPin?: boolean };
const certificateError = () => new HttpError(502, 'share-certificate-untrusted');
export const invalidReply = () => new HttpError(502, 'share-invalid-reply');
const offline = () => new HttpError(503, 'share-offline');
const responseLimit = 2 * 1024 * 1024;
const refusalLimit = 4096;
const sha256 = /^[a-f0-9]{64}$/;
let systemCAs: string[] | undefined;

const signInRefusals: Readonly<Record<string, WebMessageCode>> = {
  authentication_failed: 'share-sign-in-required',
  actor_unknown: 'share-sign-in-required',
  actor_disabled: 'share-sign-in-account-disabled',
  actor_not_admitted: 'share-sign-in-account-disabled',
  password_not_set: 'share-sign-in-password-not-set',
  session_expired: 'share-sign-in-code-expired',
  invitation_expired: 'share-sign-in-invitation-expired',
  invitation_used: 'share-sign-in-invitation-unavailable',
  invitation_revoked: 'share-sign-in-invitation-unavailable',
  invalid_request: 'share-invalid-input',
};

const enrollmentRefusals: Readonly<Record<string, WebMessageCode>> = {
  bridge_disabled: 'share-enroll-device-disabled',
  bridge_locked: 'share-enroll-device-disabled',
  device_disabled: 'share-enroll-device-disabled',
  device_locked: 'share-enroll-device-disabled',
  actor_disabled: 'share-enroll-account-denied',
  actor_not_admitted: 'share-enroll-account-denied',
  bridge_enrollment_denied: 'share-enroll-account-denied',
  bridge_conflict: 'share-enroll-conflict',
  bridge_registration_conflict: 'share-enroll-conflict',
  bridge_token_expired: 'share-enroll-token-expired',
  token_expired: 'share-enroll-token-expired',
};

function refusalCode(bytes: Buffer, codes: Readonly<Record<string, WebMessageCode>>) {
  try {
    const { code } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) ?? {};
    if (typeof code === 'string' && Object.hasOwn(codes, code)) return codes[code];
  } catch { /* Use the HTTP status if the error body is unreadable. */ }
}

export function endpointOrigin(input: unknown, field?: 'portal' | 'bridge') {
  const invalidOrigin = () => new HttpError(400, 'share-invalid-url', field && { field });
  if (typeof input !== 'string' || input.length > 1024 || !/^https:\/\/[^/?#\\@\s]+\/?$/i.test(input)) {
    throw invalidOrigin();
  }
  try { return new URL(input).origin; }
  catch { throw invalidOrigin(); }
}

export function certificateFingerprint(input: unknown) {
  const value = typeof input === 'string' ? input.trim().replaceAll(':', '').toLowerCase() : '';
  if (!sha256.test(value)) throw new HttpError(400, 'share-invalid-fingerprint');
  return value;
}

const hostname = (origin: URL) => origin.hostname.replace(/^\[|\]$/g, '');
const fingerprint = (cert: X509Certificate) => certificateFingerprint(cert.fingerprint256);

function checkPin(cert: X509Certificate | undefined, host: string, pin: string) {
  if (!cert) throw certificateError();
  if (fingerprint(cert) !== pin) throw new HttpError(502, 'share-certificate-changed');
  const now = Date.now();
  if (cert.validFromDate.getTime() > now || cert.validToDate.getTime() <= now ||
    cert.keyUsage && !cert.keyUsage.some((oid) => oid === '1.3.6.1.5.5.7.3.1' || oid === '2.5.29.37.0') ||
    (isIP(host) ? !cert.checkIP(host) : !cert.checkHost(host, { subject: 'never' }))) throw certificateError();
}

function openTLS(origin: URL, trust: string | 'inspect' | undefined, signal: AbortSignal, ca?: string) {
  const host = hostname(origin);
  return new Promise<{ socket: TLSSocket; cert?: X509Certificate }>((resolve, reject) => {
    const socket = connect({
      host, port: Number(origin.port || 443), servername: isIP(host) ? undefined : host,
      ca: ca ?? (systemCAs ??= [...new Set([...getCACertificates('default'), ...getCACertificates('system')])]),
      minVersion: 'TLSv1.2', rejectUnauthorized: !trust,
      checkServerIdentity: (_name, cert) => checkServerIdentity(host, cert),
    });
    const cancel = () => socket.destroy(offline());
    const cleanup = () => signal.removeEventListener('abort', cancel);
    signal.addEventListener('abort', cancel, { once: true });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      cleanup();
      reject(error instanceof HttpError ? error : socket.authorizationError ||
        /CERT|SELF_SIGNED|ISSUER|LEAF_SIGNATURE/.test(error.code ?? '') ? certificateError() : offline());
    });
    socket.once('secureConnect', () => {
      cleanup();
      try {
        const cert = trust ? socket.getPeerX509Certificate() : undefined;
        if (trust && trust !== 'inspect') checkPin(cert, host, trust);
        if (signal.aborted) throw offline();
        resolve({ socket, cert });
      } catch (error) { socket.destroy(); reject(error); }
    });
    if (signal.aborted) cancel();
  });
}

export const portalRoutes = {
  landing: '/', health: '/v1/member/health',
  password: '/v1/member/sign-in/password', session: '/v1/member/session', me: '/v1/member/me',
  issue: '/v1/member/logins/issue-agent', revokeLogin: '/v1/member/logins/revoke',
  identityTicket: '/v1/member/tickets/identity',
  enroll: '/v1/member/bridges/enroll', catalog: '/v1/member/catalog', manifest: '/v1/member/assets/manifest',
  select: '/v1/member/select', replace: '/v1/member/replace', revokeAsset: '/v1/member/revoke',
  nextVersion: '/v1/member/assets/next-version', submit: '/v1/member/assets/submit',
  submissions: '/v1/member/assets/submissions', withdraw: '/v1/member/assets/submissions/withdraw',
  datasetPublish: '/v1/member/bi-datasets/publish', datasetStatus: '/v1/member/bi-datasets/status',
  datasetDownload: '/v1/member/bi-datasets/download',
  // Plugin and MCP items, docs/design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md.
  features: '/v1/member/marketplace/features', download: '/v1/member/assets/download',
  submitPackage: '/v1/member/assets/submit-package',
  // Package uploads and streamed downloads, docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md §4-§6.
  uploads: '/v1/member/uploads', uploadStatus: '/v1/member/uploads/status', uploadComplete: '/v1/member/uploads/complete',
  uploadAbort: '/v1/member/uploads/abort', downloadLink: '/v1/member/assets/download-link', deprecate: '/v1/member/assets/deprecate',
} as const;
/** `PUT` of one upload chunk (contract v2 §4.3). */
export const chunkRoute = (upload: string, index: number) => `/v1/member/uploads/${upload}/chunks/${index}`;
/** `GET` of a package's bytes (contract v2 §5.3). */
export const downloadRoute = (download: string) => `/v1/member/assets/downloads/${download}`;

/** A raw reply of the package routes: the status, the headers and either the JSON body or nothing (streamed bytes). */
export type Exchange = { status: number; headers: IncomingHttpHeaders; body: Buffer };
export type ExchangeOptions = {
  method: 'GET' | 'POST' | 'PUT'; path: string; authorization: string; body?: Buffer; headers?: Record<string, string>;
  /** Whole-request limit; 0 for none. */ timeout: number;
  /** Time allowed without bytes in either direction (contract v2 §4.7: 60 s). */ idle?: number;
  /** Called with each body chunk of a 200 or 206 reply instead of keeping the body (streamed downloads). */
  onData?: (chunk: Buffer, headers: IncomingHttpHeaders, status: number) => void;
  signal?: AbortSignal;
};

export const bridgeRoutes = { health: '/v1/health', probe: '/v1/probe', sync: '/v1/sync' } as const;
type Route = typeof portalRoutes[keyof typeof portalRoutes] | typeof bridgeRoutes[keyof typeof bridgeRoutes];

export class ShareTransport {
  private readonly ca?: string;
  private readonly timeout: number;

  constructor(ca?: string, timeout = 8000) {
    this.ca = ca;
    this.timeout = timeout;
  }

  async certificate(endpoint: Endpoint, pin?: string) {
    const { socket, cert } = await openTLS(new URL(endpoint.origin), pin ?? 'inspect', AbortSignal.timeout(this.timeout), this.ca);
    try {
      if (!cert) throw certificateError();
      return { fingerprint: fingerprint(cert), expiresAt: cert.validToDate.toISOString() };
    } finally { socket.destroy(); }
  }

  async request(endpoint: Endpoint, route: Route, body?: object, authorization?: string,
    limit = responseLimit, readRefusal = false) {
    if (endpoint.awaitingPin) throw certificateError();
    const origin = new URL(endpoint.origin);
    const signal = AbortSignal.timeout(this.timeout);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const { socket } = await openTLS(origin, endpoint.fingerprint, signal, this.ca);
    // Hand the verified TLS connection to HTTP. The request cannot start a second connection.
    const agent = new Agent({ keepAlive: false });
    agent.createConnection = () => socket;
    try {
      return await new Promise<{ status: number; bytes: Buffer }>((resolve, reject) => {
        const headers: Record<string, string | number> = { Accept: 'application/json', Connection: 'close' };
        if (authorization) headers.Authorization = authorization;
        if (payload !== undefined) {
          headers['Content-Type'] = 'application/json';
          headers['Content-Length'] = Buffer.byteLength(payload);
        }
        const outgoing = request(new URL(route, origin), { method: payload === undefined ? 'GET' : 'POST', agent, headers, signal }, (response) => {
          const status = response.statusCode ?? 0;
          const success = status >= 200 && status < 300;
          const refusal = readRefusal && status >= 400 && status < 500;
          if (limit === 0 || (!success && !refusal)) {
            resolve({ status, bytes: Buffer.alloc(0) });
            response.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let received = 0;
          response.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (received > (refusal ? refusalLimit : limit)) {
              if (refusal) resolve({ status, bytes: Buffer.alloc(0) });
              else reject(invalidReply());
              response.destroy();
            } else chunks.push(chunk);
          });
          response.once('end', () => resolve({ status, bytes: Buffer.concat(chunks, received) }));
          response.once('error', () => reject(offline()));
          response.once('close', () => reject(offline()));
        });
        outgoing.once('error', () => reject(offline()));
        outgoing.end(payload);
      });
    } finally {
      agent.destroy();
      socket.destroy();
    }
  }

  /**
   * One request of the package routes (contract v2 §4-§5): JSON or raw bytes out, a JSON body or streamed bytes back, and
   * every status returned to the caller, which reads the `{code}` of a refusal itself. Over the pinned TLS connection only.
   */
  async exchange(endpoint: Endpoint, options: ExchangeOptions) {
    if (endpoint.awaitingPin) throw certificateError();
    const origin = new URL(endpoint.origin);
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const timers: NodeJS.Timeout[] = [];
    if (options.timeout) timers.push(setTimeout(abort, options.timeout));
    let idle: NodeJS.Timeout | undefined;
    const touch = () => {
      if (!options.idle) return;
      clearTimeout(idle);
      idle = setTimeout(abort, options.idle);
    };
    touch();
    let socket: TLSSocket | undefined;
    const agent = new Agent({ keepAlive: false });
    try {
      ({ socket } = await openTLS(origin, endpoint.fingerprint, controller.signal, this.ca));
      const connected = socket;
      agent.createConnection = () => connected;
      return await new Promise<Exchange>((resolve, reject) => {
        const headers: Record<string, string | number> = { Accept: 'application/json', Connection: 'close',
          Authorization: options.authorization, ...options.headers };
        if (options.body) headers['Content-Length'] = options.body.length;
        const outgoing = request(new URL(options.path, origin), { method: options.method, agent, headers, signal: controller.signal },
          (response) => {
            touch();
            const status = response.statusCode ?? 0;
            const streamed = Boolean(options.onData) && (status === 200 || status === 206);
            const limit = status >= 200 && status < 300 ? responseLimit : refusalLimit;
            const chunks: Buffer[] = [];
            let received = 0;
            response.on('data', (chunk: Buffer) => {
              touch();
              if (streamed) {
                try { options.onData!(chunk, response.headers, status); }
                catch (error) { reject(error); response.destroy(); }
                return;
              }
              received += chunk.length;
              if (received > limit) {
                if (status >= 400) { resolve({ status, headers: response.headers, body: Buffer.alloc(0) }); response.destroy(); }
                else { reject(invalidReply()); response.destroy(); }
              } else chunks.push(chunk);
            });
            response.once('end', () => resolve({ status, headers: response.headers, body: Buffer.concat(chunks) }));
            response.once('error', () => reject(offline()));
            response.once('close', () => reject(offline()));
          });
        outgoing.once('error', () => reject(offline()));
        if (options.body) {
          // Write in slices so the idle timer sees progress on a slow link.
          const body = options.body;
          let offset = 0;
          const next = () => {
            while (offset < body.length) {
              const slice = body.subarray(offset, offset + 64 * 1024);
              offset += slice.length;
              touch();
              if (!outgoing.write(slice)) { outgoing.once('drain', next); return; }
            }
            outgoing.end();
          };
          next();
        } else outgoing.end();
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw offline();
    } finally {
      for (const timer of timers) clearTimeout(timer);
      clearTimeout(idle);
      options.signal?.removeEventListener('abort', abort);
      agent.destroy();
      socket?.destroy();
    }
  }

  async json(endpoint: Endpoint, route: Route, body?: object, authorization?: string, limit = responseLimit, readSignInRefusal = false) {
    const deviceRequest = route === portalRoutes.enroll || route === bridgeRoutes.probe || route === bridgeRoutes.sync;
    const { status, bytes } = await this.request(endpoint, route, body, authorization, limit, readSignInRefusal || deviceRequest);
    if (status >= 400 && status < 500) {
      const codes = deviceRequest ? enrollmentRefusals : readSignInRefusal ? signInRefusals : undefined;
      const code = codes && refusalCode(bytes, codes);
      if (code) throw new HttpError(status, code);
      if (deviceRequest && status === 423) throw new HttpError(423, 'share-enroll-device-disabled');
      if (deviceRequest && status === 410) throw new HttpError(410, 'share-enroll-token-expired');
      if (route === portalRoutes.enroll && status === 403) throw new HttpError(403, 'share-enroll-account-denied');
      if (route === portalRoutes.enroll && status === 409) throw new HttpError(409, 'share-enroll-conflict');
    }
    if (status === 401) throw new HttpError(401, 'share-sign-in-required');
    if (status === 403) throw new HttpError(403, 'share-denied');
    // An identity ticket the Marketplace cannot issue right now is an outage, not a missing feature: only 404 and 405
    // say the route does not exist.
    if (route === portalRoutes.identityTicket && status >= 500) throw offline();
    if (route === portalRoutes.identityTicket && status === 405) throw new HttpError(405, 'share-platform-refused');
    if (status === 404 || status === 409 || status === 413) throw new HttpError(status, 'share-platform-refused');
    if ((route === portalRoutes.datasetPublish || route === portalRoutes.submitPackage || route === portalRoutes.submit) &&
        (status === 400 || status === 422)) throw new HttpError(422, 'share-platform-refused');
    if (status < 200 || status >= 300) throw new HttpError(502, 'share-platform-refused');
    try {
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidReply();
      return value as Record<string, unknown>;
    } catch { throw invalidReply(); }
  }
}
