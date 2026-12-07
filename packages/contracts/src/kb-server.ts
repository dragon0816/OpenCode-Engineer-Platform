/**
 * OEP Knowledge Server contract shared by the server and the OEP client.
 *
 * Members sign in with their Marketplace account. OEP sends a fresh Marketplace session bearer to
 * `POST /v1/auth/marketplace`. The KB server checks it once against the Marketplace's `/v1/member/me`, never stores
 * or logs it, maps the Marketplace actor to a KB member and returns a short-lived KB token for the API and Git.
 */

/** Default HTTPS port of the OEP Knowledge Server LAN listener. */
export const knowledgeServerPort = 3180;
export const marketplaceAuthPath = '/v1/auth/marketplace';
/** Lifetime of a KB token issued for a Marketplace sign-in. A disabled Marketplace account loses access within it. */
export const marketplaceTokenHours = 12;

const memberName = /^[a-z][a-z0-9-]{1,38}$/;
const memberTokenPattern = /^[a-f0-9]{40}$/;
/** A Marketplace actor (`Symbol` in the Marketplace contract), bounded for storage. */
export const marketplaceActor = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/;
/** A Marketplace session bearer `<session-id>:<secret>`. */
export const marketplaceSession = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}:[a-zA-Z0-9_-]{1,256}$/;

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
  const text = value.trim().replace(/\/+$/, '');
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

export type MarketplaceGrant = { actor: string; username: string; token: string; expiresAt: string };

/** Validates the reply of `POST /v1/auth/marketplace`. Returns undefined for anything malformed. */
export function marketplaceGrant(value: unknown): MarketplaceGrant | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { actor, username, token, expiresAt } = value as Record<string, unknown>;
  if (typeof actor !== 'string' || !marketplaceActor.test(actor) || typeof username !== 'string' || !memberName.test(username) ||
      typeof token !== 'string' || !memberTokenPattern.test(token) || typeof expiresAt !== 'string' ||
      expiresAt.length > 48 || !Number.isFinite(Date.parse(expiresAt))) return undefined;
  return { actor, username, token, expiresAt: new Date(expiresAt).toISOString() };
}
