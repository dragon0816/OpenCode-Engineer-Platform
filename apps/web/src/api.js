import { getLocale, hasMessage, joinText, LocalizedError, message, resolveText } from './i18n.js';
let csrf;
// Settles when the first bootstrap answers (or fails), so requests that need the pairing token wait for it.
const pairing = Promise.withResolvers();
const pairingWaitMs = 15_000;
let workbenchSettings;
let workbenchWrites = Promise.resolve();

export const sampleKnowledgeID = 'oep-synthetic-demo';

export function projectLabel(project) {
  const names = { default: message('api.primary-workspace'), secondary: message('api.separate-workspace') };
  return names[project.id] ?? project.title;
}

export class RequestError extends LocalizedError {
  constructor(status, text, detail) {
    super(text);
    this.status = status;
    this.detail = detail;
  }
}

export function serverText(detail, fallback) {
  const key = 'server.' + detail?.code;
  const params = detail?.params;
  const localized = params?.mainProject === 1 ? { ...params, project: message('agents.main') } : params;
  return hasMessage(key) ? message(key, localized) : errorText(detail?.text, fallback);
}

export function errorText(error, fallback = message('api.could-not-complete-the-operation-try-again')) {
  if (typeof error === 'function') return error;
  if (error instanceof LocalizedError) return error.localizedText;
  const text = typeof error === 'string' ? error : error?.message;
  return typeof text === 'string' && /\p{Script=Han}/u.test(text) ? () => getLocale() === 'zh-TW' ? text : resolveText(fallback) : fallback;
}

export async function request(path, { data, file, bytes, sha256, audio, signal, pluginToken, pluginFile, pluginMime, download, raw, keepalive, proposal } = {}) {
  const headers = {};
  let body;
  if (data !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(data);
  } else if (bytes) {
    headers['Content-Type'] = 'application/octet-stream';
    if (sha256 !== undefined) headers['X-OEP-SHA256'] = sha256;
    body = bytes;
  } else if (audio) {
    headers['Content-Type'] = audio.blob.type;
    headers['X-OEP-Voice-Model'] = audio.model;
    headers['X-OEP-Voice-Language'] = audio.language;
    headers['X-OEP-Voice-Duration-Ms'] = String(audio.durationMs);
    body = audio.blob;
  } else if (file) {
    headers['Content-Type'] = file.type || 'application/octet-stream';
    headers['X-OEP-Filename'] = encodeURIComponent(file.name);
    body = file.content;
  }
  if (pluginToken) headers['X-OEP-Plugin'] = pluginToken;
  if (pluginFile) headers['X-OEP-Filename'] = encodeURIComponent(pluginFile);
  if (pluginMime) headers['X-OEP-Source-Mime'] = pluginMime;
  if (proposal) headers['X-OEP-Chat-Proposal'] = proposal;
  const needsToken = body !== undefined || /^\/api\/(?:agents|python-envs)(?:\/|$)/.test(path) ||
      ['/api/settings/channels', '/api/settings/delegation-budgets', '/api/settings/model/gateway',
        '/api/settings/model/gateway/search', '/api/settings/model/search', '/api/web/browser-handoff', '/api/settings/host-grants', '/api/settings/outlook', '/api/settings/teams'].includes(path);
  // /api/pair runs before bootstrap and authenticates with its ticket, so it must never wait for the token.
  if (needsToken && csrf === undefined && path !== '/api/pair') await waitForPairing(signal);
  if (needsToken && csrf) headers['X-OEP-CSRF'] = csrf;
  let response;
  let result;
  try {
    response = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers, body, signal, keepalive });
    if (raw && response.ok) return response;
    if (download && response.ok) {
      const name = /filename\*=UTF-8''(.+)$/.exec(response.headers.get('Content-Disposition') ?? '')?.[1];
      return { name: name ? decodeURIComponent(name) : 'knowledge.oepkb', blob: await response.blob() };
    }
    result = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new LocalizedError(message('api.could-not-read-the-oep-response-make'), { cause: error });
  }
  if (!response.ok) {
    const text = result?.errorDetail
      ? serverText(result.errorDetail) : errorText(result?.error);
    throw new RequestError(response.status, result?.errorPath ? joinText([result.errorPath, text]) : text, result?.errorDetail);
  }
  return result;
}

// A request opened right after the page loads waits for the pairing token instead of going out without it and failing
// with pairing-expired. After the bound (or once bootstrap has failed) it is sent anyway and shows the existing error.
async function waitForPairing(signal) {
  signal?.throwIfAborted();
  const done = Promise.withResolvers();
  const timer = setTimeout(done.resolve, pairingWaitMs);
  const abort = () => done.reject(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  void pairing.promise.then(done.resolve);
  try { await done.promise; }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

/**
 * Uploads a file as the body of a POST and reports upload progress (fetch has none): `onProgress(sent, total)` while the
 * browser sends it, then `onProgress(total, total)` once it is sent and the server is working. Errors read like request().
 */
export async function uploadWithProgress(path, file, { pluginFile, onProgress } = {}) {
  // The upload sends the pairing token, so it waits for pairing like request() does.
  if (csrf === undefined) await waitForPairing();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    if (pluginFile) xhr.setRequestHeader('X-OEP-Filename', encodeURIComponent(pluginFile));
    if (csrf) xhr.setRequestHeader('X-OEP-CSRF', csrf);
    xhr.responseType = 'text';
    xhr.upload.addEventListener('progress', (event) => { if (event.lengthComputable) onProgress?.(event.loaded, event.total); });
    xhr.upload.addEventListener('load', () => onProgress?.(file.size, file.size));
    xhr.addEventListener('error', () => reject(new LocalizedError(message('api.could-not-read-the-oep-response-make'))));
    xhr.addEventListener('load', () => {
      let result;
      try { result = JSON.parse(xhr.responseText); }
      catch (error) { reject(new LocalizedError(message('api.could-not-read-the-oep-response-make'), { cause: error })); return; }
      if (xhr.status >= 200 && xhr.status < 300) { resolve(result); return; }
      const text = result?.errorDetail ? serverText(result.errorDetail) : errorText(result?.error);
      reject(new RequestError(xhr.status, result?.errorPath ? joinText([result.errorPath, text]) : text, result?.errorDetail));
    });
    xhr.send(file);
  });
}

export async function uploadAttachment(sessionPath, file) {
  const report = (code) => request(sessionPath + '/attachment-diagnostics', {
    data: { code }, signal: AbortSignal.timeout(2000),
  }).catch(() => undefined);
  if (!file.name.isWellFormed()) throw new LocalizedError(message('server.filename-invalid'));
  let content;
  try { content = await file.arrayBuffer(); }
  catch (error) {
    if (error instanceof DOMException && ['NotFoundError', 'NotReadableError', 'SecurityError'].includes(error.name)) {
      void report('upload-client-file-read');
      throw new LocalizedError(message('api.upload-file-unreadable'));
    }
    void report('upload-client-unexpected');
    throw new LocalizedError(message('server.unavailable'));
  }
  try {
    const result = await request(sessionPath + '/attachments', { file: { name: file.name, type: file.type, content } });
    if (typeof result?.id !== 'string') throw new LocalizedError(message('api.could-not-read-the-oep-response-make'));
    return result;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    if (error instanceof LocalizedError) {
      void report('upload-client-response');
      throw error;
    }
    void report('upload-client-unexpected');
    throw new LocalizedError(message('server.unavailable'));
  }
}

export async function connect() {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (location.hash) history.replaceState(null, '', '/');
  if (ticket) {
    try { await request('/api/pair', { data: { ticket } }); }
    catch (error) {
      if (!(error instanceof RequestError) || error.status !== 403) {
        // Pairing failed before bootstrap: release waiting requests at once instead of after the bound.
        pairing.resolve();
        throw error;
      }
    }
  }
  return loadBootstrap();
}

export function workbenchPreference(name, fallback) {
  return workbenchSettings?.[name] ?? fallback;
}

export function rememberWorkbenchPreference(name, value) {
  if (!workbenchSettings || workbenchSettings[name] === value) return;
  workbenchSettings[name] = value;
  workbenchWrites = workbenchWrites.then(() =>
    request('/api/settings/workbench', { data: { name, value }, keepalive: true })).catch(() => {});
}

export async function loadBootstrap() {
  try {
    const bootstrap = await request('/api/bootstrap');
    csrf = bootstrap.csrf;
    workbenchSettings ??= bootstrap.workbenchSettings ?? {};
    return bootstrap;
  } finally { pairing.resolve(); }
}
