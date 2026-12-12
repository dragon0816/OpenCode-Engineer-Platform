// The builder page's link to OEP inside its Application frame (docs/design/APPLICATION_SELF_CONTAINED_UI.md §4.1). The
// builder modules are the workbench's own (apps/web/src/bi-*.js, knowledge-sources.js); the build replaces the few
// workbench services they import with the bridge calls below, so one source serves the legacy builder and the frame.
import { BridgeError } from '../../../apps/app-sdk/lib/app-bridge.js';
import { RequestError, serverText } from './shims/api.js';

let bridge;

export function setBridge(value) { bridge = value; }
export const host = () => bridge;

/** Bridge errors read like the workbench's request errors, so the builder's errorText() shows the same messages. */
export function hostError(error) {
  if (!(error instanceof BridgeError)) return error;
  // The server's own text is kept for errors it sends without a catalogue code (errorText shows Chinese text as is).
  const detail = { ...(error.detail?.code ? error.detail : { code: error.code }), text: error.message };
  return new RequestError(0, serverText(detail), detail);
}

export async function call(method, params = {}, options) {
  if (!bridge) throw new BridgeError('bridge-closed', 'OEP is not connected.');
  try { return await bridge.call(method, params, options); }
  catch (error) { throw hostError(error); }
}

/** The runtime client the builder gets as `api` (plugins.js pageAPI in the workbench). */
export function pageApi() {
  return {
    call: (method, params, stop) => call(method, params, { signal: stop }),
    async source(file, withMime = false) {
      const bytes = await file.arrayBuffer();
      return call('sources.add', { name: file.name, bytes, ...(withMime && file.type && { mime: file.type }) }, { transfer: [bytes] });
    },
    panel: id => call('panels.get', { id }),
    async pdf(id, stop) {
      const { bytes, type } = await call('bi.originalpdf', { id }, { signal: stop });
      return new Response(bytes, { headers: { 'Content-Type': type } });
    },
  };
}

/** The page's unsent form (title, URL, schema, consent) survives a reload of the frame through session.* (§2.4). */
export async function sessionDraft(key) {
  let initial = {};
  try { initial = (await call('session.get', { key }))?.value ?? {}; } catch { /* Start empty. */ }
  let timer;
  const draft = { ...initial };
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void call('session.set', { key, value: { ...draft } }).catch(() => {}), 300);
  };
  return new Proxy(draft, {
    set(target, name, value) { target[name] = value; save(); return true; },
    deleteProperty(target, name) { delete target[name]; save(); return true; },
  });
}
