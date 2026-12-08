/**
 * OEP Knowledge Server contract shared by the server and the OEP client.
 *
 * Members sign in with their Marketplace account. OEP asks the Marketplace for a single-use identity ticket bound to
 * the KB origin it is connecting to (the audience) and sends only that ticket to `POST /v1/auth/marketplace`. The
 * Marketplace session never leaves OEP. The KB server redeems the ticket with the Marketplace for its own configured
 * origin, maps the Marketplace actor to a KB member and returns a short-lived KB token for the API and Git.
 */

/** Default HTTPS port of the OEP Knowledge Server LAN listener. */
export const knowledgeServerPort = 3180;
export const marketplaceAuthPath = '/v1/auth/marketplace';
/** Lifetime of a KB token issued for a Marketplace sign-in. A disabled Marketplace account loses access within it. */
export const marketplaceTokenHours = 2;
/** Marketplace member API routes for identity tickets. */
export const marketplaceTicketRoutes = { issue: '/v1/member/tickets/identity', redeem: '/v1/member/tickets/identity/redeem' } as const;
/**
 * An identity ticket as the Marketplace issues it: `identity-<16 hex>:<URL-safe secret>`, single use, 60 seconds. The KB
 * server refuses anything else itself, so a malformed ticket never counts against its address at the Marketplace, which
 * locks an address out after 50 failed redeems in 15 minutes.
 */
export const marketplaceTicket = /^identity-[0-9a-f]{16}:[A-Za-z0-9_-]{16,256}$/;
/** Lifetime of a Marketplace identity ticket, in seconds. */
export const marketplaceTicketSeconds = 60;

const memberName = /^[a-z][a-z0-9-]{1,38}$/;
const memberTokenPattern = /^[a-f0-9]{40}$/;
/** A Marketplace actor (`Symbol` in the Marketplace contract), bounded for storage. */
export const marketplaceActor = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/;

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

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1']);

/** One part of an IPv4 address as browsers read it: decimal, octal with a leading `0`, or hexadecimal with `0x`. */
function ipv4Number(label: string) {
  if (label.startsWith('0x')) {
    const digits = label.slice(2);
    if (!/^[0-9a-f]*$/.test(digits)) return undefined;
    return digits ? parseInt(digits, 16) : 0;
  }
  if (!/^[0-9]+$/.test(label)) return undefined;
  if (label.length > 1 && label.startsWith('0')) return /^[0-7]+$/.test(label) ? parseInt(label, 8) : undefined;
  return parseInt(label, 10);
}

/** Dotted-quad form of an IPv4 address in any shorthand a browser accepts (`127.1`, `0x7f.1`, `2130706433`). */
function ipv4(host: string) {
  const labels = host.split('.');
  if (labels.length > 4) return undefined;
  const numbers = labels.map(ipv4Number);
  if (numbers.some(number => number === undefined)) return undefined;
  const parts = numbers as number[];
  const last = parts[parts.length - 1];
  if (parts.slice(0, -1).some(number => number > 255) || last >= 256 ** (5 - parts.length)) return undefined;
  let value = last;
  parts.slice(0, -1).forEach((number, index) => { value += number * 256 ** (3 - index); });
  return [24, 16, 8, 0].map(shift => Math.floor(value / 2 ** shift) % 256).join('.');
}

/** The canonical host and whether it is IPv6 (shown in brackets), or undefined. */
function audienceHost(raw: string): [string, boolean] | undefined {
  if (raw.startsWith('[')) {
    const inner = raw.endsWith(']') ? raw.slice(1, -1) : '';
    if (!inner || /[%[\]]/.test(inner) || !/^[0-9A-Fa-f:.]+$/.test(inner) || !inner.includes(':')) return undefined;
    try { return [new URL('https://[' + inner + ']').hostname.slice(1, -1), true]; } catch { return undefined; }
  }
  let host = raw.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1); // one trailing dot names the same host
  if (!host || host.length > 253) return undefined;
  const last = host.slice(host.lastIndexOf('.') + 1);
  if (/^[0-9]+$/.test(last) || /^0x[0-9a-f]*$/.test(last)) {
    const address = ipv4(host);
    return address ? [address, false] : undefined;
  }
  for (const label of host.split('.')) {
    if (!/^[a-z0-9-]{1,63}$/.test(label) || label.startsWith('-') || label.endsWith('-')) return undefined;
  }
  return [host, false];
}

/**
 * The audience of an identity ticket for a KB origin, as the Marketplace's `identity_audience` computes it:
 * `https://host[:port]` (plain `http` only for `127.0.0.1`, `localhost` and `::1`), scheme and host lowercase, one
 * trailing dot of the host dropped, IPv4 shorthand as a dotted quad, IPv6 compressed in brackets, the default port
 * dropped, at most one trailing `/` and no credentials, path, query, fragment or zone. Undefined for anything else.
 * OEP (the origin it asks a ticket for) and the KB server (its configured origin) both use this, so they cannot drift.
 * IPv6 is canonicalized by the WHATWG URL parser; an IPv4-mapped address is written `::ffff:102:304` here and may be
 * written differently by the Marketplace, which only refuses such an audience and never matches the wrong one.
 */
export function marketplaceAudience(origin: unknown) {
  if (typeof origin !== 'string' || !origin.length || origin.length > 255 || /[^\x21-\x7e]/.test(origin)) return undefined;
  const separator = origin.indexOf('://');
  if (separator < 0) return undefined;
  const scheme = origin.slice(0, separator).toLowerCase();
  const rest = origin.slice(separator + 3);
  const netloc = rest.endsWith('/') ? rest.slice(0, -1) : rest;
  if (!netloc || /[/?#@\\]/.test(netloc)) return undefined;
  let rawHost: string;
  let portText: string | undefined;
  if (netloc.startsWith('[')) {
    const close = netloc.indexOf(']');
    if (close < 0) return undefined;
    rawHost = netloc.slice(0, close + 1);
    const tail = netloc.slice(close + 1);
    if (tail && !tail.startsWith(':')) return undefined;
    portText = tail ? tail.slice(1) : undefined;
  } else {
    const colon = netloc.indexOf(':');
    rawHost = colon < 0 ? netloc : netloc.slice(0, colon);
    portText = colon < 0 ? undefined : netloc.slice(colon + 1);
  }
  let port: number | undefined;
  if (portText !== undefined) {
    if (!/^[0-9]{1,5}$/.test(portText)) return undefined;
    port = Number(portText);
    if (port < 1 || port > 65535) return undefined;
  }
  const parsed = audienceHost(rawHost);
  if (!parsed) return undefined;
  const [host, ipv6] = parsed;
  const fallback = scheme === 'https' ? 443 : scheme === 'http' && loopbackHosts.has(host) ? 80 : undefined;
  if (!fallback) return undefined;
  const shown = ipv6 ? '[' + host + ']' : host;
  return scheme + '://' + shown + (port !== undefined && port !== fallback ? ':' + port : '');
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
