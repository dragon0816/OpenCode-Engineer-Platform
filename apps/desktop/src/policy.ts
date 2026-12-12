// Window, link and permission rules for the OEP desktop shell. Kept free of Electron
// imports so the rules can be tested under plain Node.

export type NavigationDecision = 'allow' | 'external' | 'deny';

function parse(url: string) {
  try { return new URL(url); }
  catch { return undefined; }
}

// The service listens on a random loopback port. Only that exact origin is trusted.
export function serviceOrigin(pairURL: string) {
  const url = parse(pairURL);
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
    throw new Error('The OEP service must listen on a loopback HTTP origin');
  }
  return url.origin;
}

export function sameOrigin(url: string, origin: string | undefined) {
  return Boolean(origin) && parse(url)?.origin === origin;
}

const loopbackHost = /^(?:localhost|.*\.localhost|0\.0\.0\.0|127(?:\.\d{1,3}){3}|\[::1?\]|\[::ffff:127(?:\.\d{1,3}){3}\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|\[::ffff:0:0\]|\[::ffff:0(?:\.0){3}\])$/i;

// Links the default browser may open: plain web addresses, without embedded credentials,
// and never a local address, so a pairing ticket or local service cannot be forwarded.
export function externalURL(url: string) {
  const parsed = parse(url);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return;
  if (!parsed.hostname || loopbackHost.test(parsed.hostname.replace(/\.$/, ''))) return;
  return parsed.href;
}

export function navigationDecision(url: string, origin: string | undefined): NavigationDecision {
  if (sameOrigin(url, origin)) return 'allow';
  return externalURL(url) ? 'external' : 'deny';
}

// The UI route of an Application page grant: /api/applications/<id>/ui/<grant>/ (docs/design/APPLICATION_SELF_CONTAINED_UI.md).
const applicationUi = /^\/api\/applications\/[a-z][a-z\d.-]{0,127}\/ui\/[a-f\d-]{36}\//i;

/** The UI-route prefix of a URL on the OEP origin, or undefined when the URL is not a page frame of an Application. */
export function applicationUiPrefix(url: string | undefined, origin: string | undefined) {
  const parsed = url ? parse(url) : undefined;
  if (!parsed || !sameOrigin(parsed.href, origin)) return;
  return applicationUi.exec(parsed.pathname)?.[0];
}

/**
 * Sub-frame navigation (§2.2 navigation lock): OEP-origin pages and about:blank/srcdoc as before, except that an
 * Application's page frame may only move within its own UI route, and nothing else may be loaded into a UI route.
 */
export function frameNavigationAllowed(url: string, frameUrl: string | undefined, origin: string | undefined) {
  const current = applicationUiPrefix(frameUrl, origin);
  if (current) return Boolean(parse(url)?.pathname.startsWith(current)) && sameOrigin(url, origin);
  return sameOrigin(url, origin) || /^about:(?:blank|srcdoc)$/.test(url);
}

export type PermissionRequest = {
  permission: string;
  origin: string | undefined;
  requestingUrl: string;
  isMainFrame: boolean;
  mediaTypes?: readonly string[];
};

// Microphone capture is granted only to the OEP page itself, for audio only. Clipboard
// writes back the existing copy buttons. Every other permission is denied.
export function permissionAllowed({ permission, origin, requestingUrl, isMainFrame, mediaTypes }: PermissionRequest) {
  if (!sameOrigin(requestingUrl, origin)) return false;
  if (permission === 'clipboard-sanitized-write') return true;
  if (permission !== 'media' || !isMainFrame) return false;
  return Boolean(mediaTypes?.length) && mediaTypes!.every((type) => type === 'audio');
}

// Electron reports the requesting origin as a URL with a trailing slash.
export function permissionCheckAllowed(permission: string, requestingOrigin: string, origin: string | undefined, mediaType?: string) {
  if (!sameOrigin(requestingOrigin, origin)) return false;
  if (permission === 'clipboard-sanitized-write') return true;
  return permission === 'media' && mediaType === 'audio';
}

// Downloads come only from the authenticated OEP page or from data it created locally.
export function downloadAllowed(url: string, origin: string | undefined) {
  // A blob: URL carries the origin of the page that created it.
  return sameOrigin(url, origin) || parse(url)?.protocol === 'data:';
}

export interface KeyInput { type: string; key: string; code?: string; control: boolean; meta: boolean; alt: boolean }

// Ctrl with + or =, -, 0 on the main keys or the number pad, whether or not Shift is held. The menu's
// zoom accelerators alone miss Ctrl+= (the unshifted plus key) and the number pad on Windows.
export function zoomShortcut(input: KeyInput): 'in' | 'out' | 'reset' | undefined {
  if (input.type !== 'keyDown' || input.alt || !(input.control || input.meta)) return undefined;
  if (['+', '=', 'Add'].includes(input.key) || input.code === 'NumpadAdd' || input.code === 'Equal') return 'in';
  if (['-', '_', 'Subtract'].includes(input.key) || input.code === 'NumpadSubtract' || input.code === 'Minus') return 'out';
  if (input.key === '0' || input.code === 'Numpad0' || input.code === 'Digit0') return 'reset';
  return undefined;
}
