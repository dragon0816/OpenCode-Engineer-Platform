// The website allowlist a generated Workflow declares (design D6). Each entry is an exact origin: scheme, host and port.
// Only these origins are reachable while the Workflow runs, including private and loopback addresses, which are reachable
// only when declared. The owner sees the list in the install review and approves it with the Workflow.

export type WebOrigin = { origin: string; key: string; scheme: 'http' | 'https'; host: string; port: number };

const maxOrigins = 16;
const defaultPort = { 'http:': 80, 'https:': 443 } as const;

/** The proxy and request key for a URL: `scheme://host:port` with the port always written out. */
export function originKey(value: string) {
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return undefined;
  return `${url.protocol}//${url.hostname.toLowerCase()}:${url.port || defaultPort[url.protocol]}`;
}

/** Parses one declared origin. No path, query, credentials or wildcard; file:// and other schemes are refused. */
export function parseWebOrigin(value: unknown): WebOrigin | undefined {
  if (typeof value !== 'string' || value.length > 300 || !value.isWellFormed() || /[\s*\p{Cc}]/u.test(value)) return;
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password ||
      url.search || url.hash || !/^https?:\/\/[^/?#]+\/?$/i.test(value)) return;
  const port = Number(url.port || defaultPort[url.protocol]);
  const key = `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
  return { origin: url.origin, key, scheme: url.protocol === 'https:' ? 'https' : 'http', host: url.hostname.toLowerCase(), port };
}

/** The `web` declaration of a Workflow definition: `{ "origins": ["https://intranet.example:443", ...] }`. */
export function parseWebOrigins(value: unknown): WebOrigin[] | undefined {
  const declaration = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  if (!declaration || !Object.keys(declaration).every(key => key === 'origins') || !Array.isArray(declaration.origins) ||
      !declaration.origins.length || declaration.origins.length > maxOrigins) return;
  const origins = declaration.origins.map(parseWebOrigin);
  if (origins.some(origin => !origin)) return;
  const parsed = origins as WebOrigin[];
  if (new Set(parsed.map(origin => origin.key)).size !== parsed.length) return;
  return parsed;
}
