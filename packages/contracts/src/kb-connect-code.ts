/**
 * OEP Knowledge Server connect code.
 *
 * The server operator generates one code per member with `kb-server member connect-code <name>` and sends it
 * privately. The code carries everything a client needs to connect: the HTTPS origin, the service ID, the SHA-256
 * fingerprint of the server's TLS certificate and the member token. Because the code travels out of band, the client
 * pins the certificate named in the code instead of asking the user to compare a fingerprint.
 *
 * Format: `oepkb1.` followed by unpadded base64url of the UTF-8 JSON object
 * `{"v":1,"origin":"https://host:port","serviceId":"<uuid>","fingerprint":"AA:BB:…","member":"<name>","token":"<40 hex>"}`.
 */

export const connectCodePrefix = 'oepkb1.';
export const connectCodeVersion = 1;
/** Default HTTPS port of the OEP Knowledge Server LAN listener. */
export const knowledgeServerPort = 3180;
const maxCodeLength = 4096;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const memberName = /^[a-z][a-z0-9-]{1,38}$/;
const memberTokenPattern = /^[a-f0-9]{40}$/;

export type ConnectCode = { v: 1; origin: string; serviceId: string; fingerprint: string; member: string; token: string };
/** Which part of a connect code failed validation. The reason never includes the code or its token. */
export type ConnectCodeProblem = 'format' | 'version' | 'origin' | 'service' | 'fingerprint' | 'member' | 'token';

export class ConnectCodeError extends Error {
  readonly problem: ConnectCodeProblem;
  constructor(problem: ConnectCodeProblem) {
    super('Invalid OEP knowledge connect code (' + problem + ').');
    this.problem = problem;
  }
}

/** Accepts `AA:BB:…`, lowercase or colon-free SHA-256 hex and returns Node's `fingerprint256` form, or undefined. */
export function normalizeFingerprint(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const hex = value.trim().replace(/:/g, '').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return undefined;
  if (value.includes(':') && !/^(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(value.trim())) return undefined;
  return hex.match(/../g)!.join(':');
}

/** A credential-free `https:` origin with no path, query or fragment. */
export function httpsOrigin(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f\\]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        url.href !== url.origin + '/') return undefined;
    return url.origin;
  } catch { return undefined; }
}

/**
 * Normalizes what a person types as the Knowledge Server address. A bare host or IP, or an `https://` URL without a
 * port, uses port 3180. An explicit port, including `:443`, is kept. Returns undefined for anything else, including
 * `http:`.
 */
export function knowledgeServerOrigin(value: unknown) {
  if (typeof value !== 'string') return undefined;
  let text = value.trim().replace(/\/+$/, '');
  if (!text || text.length > 2048 || /[\x00-\x1f\x7f\\]/.test(text)) return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (scheme && scheme[1].toLowerCase() !== 'https') return undefined;
  let host = scheme ? text.slice(scheme[0].length) : text;
  // A bare IPv6 address has several colons and no brackets.
  if ((host.match(/:/g) ?? []).length > 1 && !host.startsWith('[')) host = '[' + host + ']';
  let url: URL;
  try { url = new URL('https://' + host); } catch { return undefined; }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) return undefined;
  if (!url.port && !/:443$/.test(host)) url.port = String(knowledgeServerPort);
  return httpsOrigin(url.origin);
}

function base64url(text: string) {
  return Buffer.from(text, 'utf8').toString('base64url');
}

export function encodeConnectCode(value: Omit<ConnectCode, 'v'>) {
  const origin = httpsOrigin(value.origin);
  const fingerprint = normalizeFingerprint(value.fingerprint);
  if (!origin) throw new ConnectCodeError('origin');
  if (!uuid.test(value.serviceId)) throw new ConnectCodeError('service');
  if (!fingerprint) throw new ConnectCodeError('fingerprint');
  if (!memberName.test(value.member)) throw new ConnectCodeError('member');
  if (!memberTokenPattern.test(value.token)) throw new ConnectCodeError('token');
  const code: ConnectCode = { v: connectCodeVersion, origin, serviceId: value.serviceId, fingerprint, member: value.member, token: value.token };
  return connectCodePrefix + base64url(JSON.stringify(code));
}

export function decodeConnectCode(input: unknown): ConnectCode {
  // Pasting from chat can add spaces, line breaks or surrounding quotes.
  const text = typeof input === 'string' ? input.replace(/\s+/g, '').replace(/^["'「『]+|["'」』]+$/g, '') : '';
  if (!text || text.length > maxCodeLength) throw new ConnectCodeError('format');
  const prefix = /^oepkb(\d+)\./i.exec(text);
  if (!prefix) throw new ConnectCodeError('format');
  if (prefix[1] !== String(connectCodeVersion)) throw new ConnectCodeError('version');
  const body = text.slice(prefix[0].length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) throw new ConnectCodeError('format');
  let value: unknown;
  try { value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
  catch { throw new ConnectCodeError('format'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConnectCodeError('format');
  const { v, origin, serviceId, fingerprint, member, token } = value as Record<string, unknown>;
  if (v !== connectCodeVersion) throw new ConnectCodeError('version');
  const checkedOrigin = httpsOrigin(origin);
  if (!checkedOrigin) throw new ConnectCodeError('origin');
  if (typeof serviceId !== 'string' || !uuid.test(serviceId)) throw new ConnectCodeError('service');
  const checkedFingerprint = normalizeFingerprint(fingerprint);
  if (!checkedFingerprint) throw new ConnectCodeError('fingerprint');
  if (typeof member !== 'string' || !memberName.test(member)) throw new ConnectCodeError('member');
  if (typeof token !== 'string' || !memberTokenPattern.test(token)) throw new ConnectCodeError('token');
  return { v: connectCodeVersion, origin: checkedOrigin, serviceId, fingerprint: checkedFingerprint, member, token };
}
