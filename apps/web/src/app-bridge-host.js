// The host side of the Application page bridge 1.0 (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2.3, §2.5).
// Free of DOM access so the contract tests run it under plain Node with a MessageChannel. app-frame.js wires it to the
// sandboxed frame and to the workbench.

export const bridgeVersion = '1.0.0';
export const bridgeLimits = Object.freeze({ json: 256 * 1024, bytes: 16 * 1024 * 1024, inFlight: 64, subscriptions: 32, depth: 24 });
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
const methodPattern = /^[a-z]+\.[a-z]+(?:\.[a-z]+)?$/i;
// Runtime methods the frame may never reach through the bridge: the host calls them itself (the Git token from OEP's
// own secret entry) or they belong to workers.
const reserved = new Set(['bi.gitcredential', 'network.request', 'event.post', 'progress.emit', 'models.complete',
  'reviews.propose', 'drafts.create', 'sources.read', 'models.generate', 'documents.ocr', 'bi.ocr', 'repo.read', 'repo.apply']);

// Per-method rate limits (§6.2 "Bridge abuse"): at most `count` calls in any `windowMs`, per frame. models.complete is
// reserved (above), so a page cannot call it at all yet. secrets.request also runs one dialog at a time (exclusive).
export const bridgeRates = Object.freeze({
  'jobs.start': Object.freeze({ count: 20, windowMs: 60_000 }),
  'ui.download': Object.freeze({ count: 10, windowMs: 60_000 }),
  'secrets.request': Object.freeze({ count: 6, windowMs: 60_000 }),
  'secrets.clear': Object.freeze({ count: 6, windowMs: 60_000 }),
});
/** The quiet time after a host secret dialog closes before a page may open the next one. */
export const secretCooldownMs = 2_000;

export class BridgeError extends Error {
  constructor(code, message = code, detail) {
    super(message);
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

/** The bridge MAJOR a version string belongs to, or NaN. */
export const bridgeMajor = version => Number(/^(\d+)\.\d+\.\d+$/.exec(String(version))?.[1] ?? NaN);

/**
 * Copies an untrusted message value into fresh null-prototype objects (§2.3 Parsing). Refuses prototype keys, functions,
 * symbols and anything but JSON values and ArrayBuffers, and counts the JSON size and the bytes.
 */
export function cleanValue(value, budget = { json: 0, bytes: 0 }, depth = 0) {
  if (depth > bridgeLimits.depth) throw new BridgeError('bridge-invalid', 'The message is nested too deeply.');
  if (value === null || typeof value === 'boolean') { budget.json += 5; return value; }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new BridgeError('bridge-invalid', 'Numbers must be finite.');
    budget.json += 24;
    return value;
  }
  if (typeof value === 'string') { budget.json += value.length + 2; return check(budget, value); }
  if (value instanceof ArrayBuffer) {
    budget.bytes += value.byteLength;
    if (budget.bytes > bridgeLimits.bytes) throw new BridgeError('bridge-too-large', 'The message carries too many bytes.');
    return value;
  }
  if (Array.isArray(value)) {
    budget.json += 2;
    const copy = [];
    for (const item of value) copy.push(cleanValue(item, budget, depth + 1));
    return check(budget, copy);
  }
  if (typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const copy = Object.create(null);
    for (const key of Object.keys(value)) {
      if (forbiddenKeys.has(key)) throw new BridgeError('bridge-invalid', 'The message uses a reserved key.');
      budget.json += key.length + 4;
      copy[key] = cleanValue(value[key], budget, depth + 1);
    }
    return check(budget, copy);
  }
  throw new BridgeError('bridge-invalid', 'The message may hold only JSON values and ArrayBuffers.');
}

function check(budget, value) {
  if (budget.json > bridgeLimits.json) throw new BridgeError('bridge-too-large', 'The message is larger than 256 KiB.');
  return value;
}

/** A text a method needs: non-blank, at most `limit` characters, no control characters. Else bridge-invalid. */
export function requiredText(value, limit, what = 'This value') {
  if (typeof value === 'string' && value.trim() && value.length <= limit && !/[\p{Cc}]/u.test(value)) return value;
  throw new BridgeError('bridge-invalid', what + ' must be a short text.');
}

/**
 * Runs one host dialog at a time for a frame (secrets.request, secrets.clear): a second call while one is open, or within
 * `cooldownMs` after it closed, is refused with bridge-busy instead of replacing the dialog the person is looking at.
 */
export function exclusive(cooldownMs = secretCooldownMs, clock = Date.now) {
  let busy = false;
  let until = 0;
  return async run => {
    if (busy || clock() < until) throw new BridgeError('bridge-busy', 'OEP is already asking about this. Try again in a moment.');
    busy = true;
    try { return await run(); }
    finally {
      busy = false;
      until = clock() + cooldownMs;
    }
  };
}

// Knowledge Server actions a page may ask for, each with the only fields it may send. Certificate trust
// (fingerprint, useSystemTrust) and operator tokens never come from the frame: the host adds them after the person
// confirmed in OEP's own dialog (serviceCall).
const serviceFields = Object.freeze({
  connection: [], connect: ['url'], repositories: ['serviceId'], branches: ['serviceId', 'repositoryId'],
  'create-branch': ['serviceId', 'repositoryId', 'branch', 'from'],
});
const certificateIssues = new Set(['service-trust', 'service-pin-changed', 'service-use-system-trust']);
// repo.service of the Knowledge pipeline design §3.5: only the address comes from the page, as for sources.service.
export const repoServiceFields = Object.freeze({ status: [], connect: ['url'], disconnect: [] });

/**
 * sources.service for a builder page. `send(data)` posts to the Knowledge Server broker; `confirm(offer)` shows OEP's
 * own trust dialog with the server origin, fingerprint and issuer the adapter reported, and resolves true only when
 * the person trusts it there. Only then is the connect sent again with that fingerprint.
 */
export async function serviceCall(params, { send, confirm, fields = serviceFields }) {
  const action = typeof params.action === 'string' && Object.hasOwn(fields, params.action) ? params.action : undefined;
  if (!action) throw new BridgeError('bridge-forbidden', 'Unknown Knowledge Server action.');
  const data = { action };
  for (const key of fields[action]) {
    if (params[key] === undefined) continue;
    if (typeof params[key] !== 'string') throw new BridgeError('bridge-invalid', key + ' must be a text.');
    data[key] = params[key];
  }
  const result = await send(data);
  if (action !== 'connect' || !result || !certificateIssues.has(result.issue) || typeof result.fingerprint !== 'string' ||
    typeof result.origin !== 'string') return result;
  const offer = { issue: result.issue, origin: result.origin, fingerprint: result.fingerprint,
    ...(typeof result.previous === 'string' && { previous: result.previous }),
    ...(typeof result.issuer === 'string' && { issuer: result.issuer }) };
  if (!await confirm(offer)) return { ...result, declined: true };
  return send({ ...data, fingerprint: offer.fingerprint, useSystemTrust: offer.issue === 'service-use-system-trust' });
}

/** A plain JSON copy of a null-prototype value, for the runtime request body. */
export function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object' && !(value instanceof ArrayBuffer)) {
    return Object.fromEntries(Object.keys(value).map(key => [key, plain(value[key])]));
  }
  return value;
}

/** Checks a request from the frame: `{ id, method, params }`. Returns the cleaned request. */
export function parseRequest(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new BridgeError('bridge-invalid', 'A request is an object.');
  // A request with a usable id is always answered, even when the rest is refused, so the page never waits forever.
  const known = Number.isSafeInteger(data.id) && data.id >= 1 ? data.id : undefined;
  let message;
  try { message = cleanValue(data); }
  catch (error) { throw known === undefined ? error : Object.assign(error, { id: known }); }
  const keys = Object.keys(message);
  if (keys.some(key => !['id', 'method', 'params'].includes(key))) {
    throw Object.assign(new BridgeError('bridge-invalid', 'Unknown request field.'), known === undefined ? {} : { id: known });
  }
  const { id, method } = message;
  if (!Number.isSafeInteger(id) || id < 1) throw new BridgeError('bridge-invalid', 'A request needs a positive integer id.');
  if (typeof method !== 'string' || method.length > 64 || !methodPattern.test(method)) {
    throw Object.assign(new BridgeError('bridge-invalid', 'A request needs a method name.'), { id });
  }
  const params = message.params ?? Object.create(null);
  if (!params || typeof params !== 'object' || Array.isArray(params) || params instanceof ArrayBuffer) {
    throw Object.assign(new BridgeError('bridge-invalid', 'params must be an object.'), { id });
  }
  return { id, method, params };
}

/**
 * Serves one frame's port. `handlers` are the host methods (name → async (params, context) => result); every other
 * method that is not reserved is forwarded to the Application runtime with `forward(method, params)`, where the
 * manifest permissions are checked. `allowed(method)` lets the host refuse a host method the page grant does not
 * carry (for example builder-only methods). Returns { emit, close, closed }.
 */
export function serveBridge(port, { handlers, forward, allowed = () => true, onError = () => {}, rates = bridgeRates, clock = Date.now }) {
  const inFlight = new Set();
  const recent = new Map();
  const rateCheck = method => {
    const rule = Object.hasOwn(rates, method) ? rates[method] : undefined;
    if (!rule) return;
    const now = clock();
    const calls = (recent.get(method) ?? []).filter(time => now - time < rule.windowMs);
    if (calls.length >= rule.count) throw new BridgeError('bridge-busy', 'Too many ' + method + ' calls. Try again in a moment.');
    calls.push(now);
    recent.set(method, calls);
  };
  const subscriptions = new Map();
  let closed = false;
  const post = (message, transfer = []) => {
    if (closed) return;
    try { port.postMessage(message, transfer); } catch (error) { onError(error); }
  };
  const failure = error => {
    if (error instanceof BridgeError) return { code: error.code, message: error.message, ...(error.detail && { detail: error.detail }) };
    const detail = error?.detail && typeof error.detail === 'object' ? { code: String(error.detail.code ?? ''),
      ...(error.detail.params && { params: plain(error.detail.params) }) } : undefined;
    return { code: detail?.code || 'bridge-failed', message: typeof error?.message === 'string' ? error.message : 'The request failed.',
      ...(detail && { detail }) };
  };
  const transferables = value => {
    const found = [];
    const visit = item => {
      if (item instanceof ArrayBuffer) found.push(item);
      else if (Array.isArray(item)) item.forEach(visit);
      else if (item && typeof item === 'object') Object.values(item).forEach(visit);
    };
    visit(value);
    return [...new Set(found)];
  };
  const context = {
    subscribe(key, stop) {
      if (subscriptions.size >= bridgeLimits.subscriptions && !subscriptions.has(key)) throw new BridgeError('bridge-busy', 'Too many subscriptions.');
      subscriptions.get(key)?.();
      subscriptions.set(key, stop);
    },
    unsubscribe(key) {
      subscriptions.get(key)?.();
      subscriptions.delete(key);
    },
  };
  async function handle(data) {
    let request;
    try { request = parseRequest(data); }
    catch (error) {
      if (error.id !== undefined) post({ id: error.id, error: failure(error) });
      else onError(error);
      return;
    }
    const { id, method, params } = request;
    if (inFlight.has(id)) return post({ id, error: failure(new BridgeError('bridge-invalid', 'The request id is in use.')) });
    if (inFlight.size >= bridgeLimits.inFlight) return post({ id, error: failure(new BridgeError('bridge-busy', 'Too many calls in flight.')) });
    inFlight.add(id);
    try {
      let result;
      if (Object.hasOwn(handlers, method)) {
        if (!allowed(method)) throw new BridgeError('bridge-forbidden', 'This page may not use ' + method + '.');
        rateCheck(method);
        result = await handlers[method](params, context);
      } else if (reserved.has(method) || !forward) {
        throw new BridgeError(reserved.has(method) ? 'bridge-forbidden' : 'bridge-unknown-method', 'Unknown or reserved method ' + method + '.');
      } else {
        rateCheck(method);
        result = await forward(method, plain(params));
      }
      result = result === undefined ? null : result;
      post({ id, result }, transferables(result));
    } catch (error) {
      post({ id, error: failure(error) });
    } finally { inFlight.delete(id); }
  }
  const listener = event => { if (!closed) void handle(event.data); };
  port.addEventListener('message', listener);
  port.start?.();
  return {
    emit(event, data) { post({ event, data: data ?? null }, transferables(data)); },
    close() {
      if (closed) return;
      post({ event: 'oep.bridge.closed', data: null });
      closed = true;
      for (const stop of subscriptions.values()) stop();
      subscriptions.clear();
      port.removeEventListener('message', listener);
      port.close();
    },
    get closed() { return closed; },
    get pending() { return inFlight.size; },
  };
}

/** The method names a page can call, for host.info().methods (feature detection, §2.5). */
export function bridgeMethods(handlers, runtimeMethods) {
  return [...new Set([...Object.keys(handlers), ...runtimeMethods])].filter(name => !reserved.has(name)).sort();
}
