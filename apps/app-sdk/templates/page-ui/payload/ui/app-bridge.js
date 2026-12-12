// @oep/app-bridge 1.0.0: the page side of the OEP Application bridge (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2.3).
// An Application bundles this file with its page under ui/. The page runs in a sandboxed frame with an opaque origin and
// no network; everything it needs from OEP goes through `oep.call(method, params)` on a MessagePort the host hands over
// once, after the frame's first load.
//
//   import { connect } from './app-bridge.js';
//   const oep = await connect();            // host.info(): versions, locale, theme, permissions, methods
//   oep.on('locale.changed', ({ locale }) => render());
//   const { values } = await oep.call('viewer.list');
//   await oep.ready();                      // tells OEP the page is up (hides the fallback text)

export const clientVersion = '1.0.0';
const major = version => Number(/^(\d+)\.\d+\.\d+$/.exec(String(version))?.[1] ?? NaN);
/** Whether this client can talk to a host bridge version: the same MAJOR (§2.5 Versioning). */
export const bridgeCompatible = hostVersion => major(hostVersion) === major(clientVersion);
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
// Keys the workbench owns while the frame has focus (§2.4 Keyboard). F6 moves between the frame and the workbench.
const forwardedKeys = new Set(['F6', 'Escape']);

export class BridgeError extends Error {
  constructor(code, message = code, detail) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

/** A copy of a host result in ordinary objects; refuses prototype keys instead of assigning them. */
export function cleanResult(value, depth = 0) {
  if (depth > 64) throw new BridgeError('bridge-invalid', 'The host result is nested too deeply.');
  if (value === null || typeof value !== 'object' || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) return value.map(item => cleanResult(item, depth + 1));
  const copy = {};
  for (const key of Object.keys(value)) {
    if (forbidden.has(key)) throw new BridgeError('bridge-invalid', 'The host result uses a reserved key.');
    copy[key] = cleanResult(value[key], depth + 1);
  }
  return copy;
}

let handshake;
// The host posts the port once, right after the first load. Listen at import time so it is never missed.
if (typeof window !== 'undefined' && window.parent !== window) {
  const arrived = Promise.withResolvers();
  handshake = arrived.promise;
  const listener = event => {
    const data = event.data;
    if (event.source !== window.parent || !data || data.type !== 'oep.bridge' || !(event.ports?.[0] ?? data.port)) return;
    window.removeEventListener('message', listener);
    arrived.resolve({ version: data.version, port: event.ports?.[0] ?? data.port });
  };
  window.addEventListener('message', listener);
}

/** Applies host.theme: the scheme and the workbench tokens as CSS custom properties on :root (§2.4). */
export function applyTheme(theme, root = globalThis.document?.documentElement) {
  if (!root || !theme) return;
  if (theme.scheme === 'light' || theme.scheme === 'dark') root.dataset.theme = theme.scheme;
  if (typeof theme.density === 'string') root.dataset.density = theme.density;
  for (const [name, value] of Object.entries(theme.tokens ?? {})) {
    if (/^--[a-z\d-]+$/i.test(name) && typeof value === 'string' && value.length <= 400) root.style.setProperty(name, value);
  }
}

/**
 * Wraps a MessagePort in the bridge protocol. `connect()` uses it with the host's port; tests and the SDK preview can
 * pass any port.
 */
export function bridgeOverPort(port, { version = clientVersion } = {}) {
  let next = 0;
  let closed = false;
  const pending = new Map();
  const listeners = new Map();
  const fail = error => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  const receive = event => {
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    if (typeof message.event === 'string') {
      if (message.event === 'oep.bridge.closed') {
        closed = true;
        fail(new BridgeError('bridge-closed', 'OEP closed this page.'));
      }
      let data;
      try { data = cleanResult(message.data); } catch { return; }
      for (const handler of listeners.get(message.event) ?? []) {
        try { handler(data); } catch (error) { setTimeout(() => { throw error; }); }
      }
      return;
    }
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) {
      const { code, message: text, detail } = message.error;
      call.reject(new BridgeError(String(code ?? 'bridge-failed'), String(text ?? code), detail));
    } else {
      try { call.resolve(cleanResult(message.result)); } catch (error) { call.reject(error); }
    }
  };
  port.addEventListener('message', receive);
  port.start?.();
  const bridge = {
    version,
    host: undefined,
    /** Calls a host method. Pass ArrayBuffers in params to send bytes; they are transferred, not copied. */
    call(method, params = {}, { signal, transfer } = {}) {
      if (closed) return Promise.reject(new BridgeError('bridge-closed', 'OEP closed this page.'));
      signal?.throwIfAborted();
      const id = ++next;
      const { promise, resolve, reject } = Promise.withResolvers();
      pending.set(id, { resolve, reject });
      const body = jsonParams(params) ?? {};
      const buffers = transfer ?? collectBuffers(body);
      try { port.postMessage({ id, method, params: body }, buffers); }
      catch (error) {
        pending.delete(id);
        return Promise.reject(new BridgeError('bridge-invalid', error?.message ?? 'The request could not be sent.'));
      }
      if (signal) {
        const abort = () => {
          if (!pending.delete(id)) return;
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', abort, { once: true });
        void promise.finally(() => signal.removeEventListener('abort', abort)).catch(() => {});
      }
      return promise;
    },
    /** Listens to a host event (job.update, host.theme, locale.changed, nav.closed, …). Returns a function that stops. */
    on(event, handler) {
      const set = listeners.get(event) ?? new Set();
      set.add(handler);
      listeners.set(event, set);
      return () => set.delete(handler);
    },
    /** Tells the host the page is shown. */
    ready() { return bridge.call('ui.ready', { bridge: version }); },
    get closed() { return closed; },
    close() {
      closed = true;
      port.removeEventListener('message', receive);
      port.close();
      fail(new BridgeError('bridge-closed', 'The page closed the bridge.'));
    },
  };
  return bridge;
}

/**
 * Request params as JSON would send them: object members that are undefined are left out and undefined array items
 * become null, so a page can pass the objects it builds (`{ title: undefined }`) as it would to fetch(). ArrayBuffers
 * stay as they are.
 */
export function jsonParams(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object' || value instanceof ArrayBuffer) return value;
  if (Array.isArray(value)) return value.map(item => item === undefined ? null : jsonParams(item));
  const copy = {};
  for (const key of Object.keys(value)) if (value[key] !== undefined) copy[key] = jsonParams(value[key]);
  return copy;
}

function collectBuffers(value, found = new Set()) {
  if (value instanceof ArrayBuffer) found.add(value);
  else if (Array.isArray(value)) for (const item of value) collectBuffers(item, found);
  else if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) for (const item of Object.values(value)) collectBuffers(item, found);
  return [...found];
}

/**
 * Waits for OEP's handshake, checks the bridge MAJOR, reads host.info and keeps the page's theme and language in step
 * with the workbench. Rejects with BridgeError('version-mismatch') when this page needs another bridge MAJOR.
 */
export async function connect({ timeout = 20_000, keyboard = true } = {}) {
  if (!handshake) throw new BridgeError('bridge-unavailable', 'This page runs only inside OEP (or the SDK preview).');
  const timer = Promise.withResolvers();
  const stop = setTimeout(() => timer.reject(new BridgeError('bridge-timeout', 'OEP did not connect to this page.')), timeout);
  let arrived;
  try { arrived = await Promise.race([handshake, timer.promise]); } finally { clearTimeout(stop); }
  const bridge = bridgeOverPort(arrived.port);
  if (!bridgeCompatible(arrived.version)) {
    // Say so to the host, so OEP shows its fallback and the update message instead of a blank frame.
    arrived.port.postMessage({ id: 1, method: 'ui.ready', params: { bridge: clientVersion, error: 'version-mismatch' } });
    throw new BridgeError('version-mismatch', `This page needs OEP page bridge ${major(clientVersion)}.x; OEP offers ${arrived.version}.`);
  }
  const host = await bridge.call('host.info');
  bridge.host = host;
  const root = document.documentElement;
  root.lang = host.locale;
  applyTheme(host.theme, root);
  bridge.on('host.theme', theme => { host.theme = theme; applyTheme(theme, root); });
  bridge.on('locale.changed', ({ locale }) => { host.locale = locale; root.lang = locale; });
  if (keyboard) forwardKeyboard(bridge);
  return bridge;
}

const focusable = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), ' +
  'textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** Forwards the workbench's keys (F6, Escape outside a dialog) and hands focus back when Tab leaves the page (§2.4). */
export function forwardKeyboard(bridge, root = document) {
  root.addEventListener('keydown', event => {
    if (event.defaultPrevented || bridge.closed) return;
    if (forwardedKeys.has(event.key) && !(event.key === 'Escape' && event.target?.closest?.('dialog[open], [data-oep-keep-escape]'))) {
      void bridge.call('ui.key', { key: event.key, shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey }).catch(() => {});
      if (event.key === 'F6') event.preventDefault();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...root.querySelectorAll(focusable)].filter(item => item.getClientRects().length && !item.closest('[hidden], [inert]'));
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (edge && event.target === edge) {
      event.preventDefault();
      void bridge.call('ui.focusExit', { direction: event.shiftKey ? 'backward' : 'forward' }).catch(() => {});
    }
  });
}
