// The bytes of a stored raw file, for the page's own preview of PDF, images and HTML (1.0.5). The page cannot read
// repository files itself (connect-src 'none'), so the worker job `raw-bytes` answers one range per job through
// repo.read (128 KiB, inside the worker frame). OEP starts at most 20 jobs a minute for a page, so:
// - ranges are kept per SHA-256 (the stored file never changes under the same hash), and drawing the screen again
//   starts no job;
// - a file up to AUTO_BYTES loads by itself when it is previewed; a larger one waits for 載入預覽;
// - a load that is stopped (another file chosen) keeps its ranges and goes on from there next time.
import { app } from './state.js';

export const RANGE_BYTES = 131072;
export const AUTO_BYTES = 1024 * 1024;
const KEEP = 6; // finished files kept in memory, newest first

const entries = new Map();

export const rangesFor = size => Math.max(1, Math.ceil(Number(size || 0) / RANGE_BYTES));

function decode(text) {
  const binary = atob(String(text ?? ''));
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index);
  return out;
}

/** The finished bytes of a raw file, or null when they are not loaded (yet). */
export function loadedBytes(sha256) {
  return entries.get(sha256)?.bytes ?? null;
}

/** How far a load got: { received, size, waiting } (size null before the first range; waiting while OEP's job limit holds it). */
export function loadState(sha256) {
  const entry = entries.get(sha256);
  return entry ? { received: entry.received, size: entry.size, waiting: Boolean(entry.waiting) } : { received: 0, size: null, waiting: false };
}

/** Moves a finished file to the newest place and forgets the oldest finished files beyond KEEP. */
function keep(sha256) {
  const entry = entries.get(sha256);
  entries.delete(sha256);
  entries.set(sha256, entry);
  const done = [...entries].filter(([, item]) => item.bytes);
  while (done.length > KEEP) entries.delete(done.shift()[0]);
}

/**
 * Loads the bytes of `item` ({ sha256, path }) of knowledge base `kb`; resolves a Uint8Array. `onProgress(received,
 * size)` follows each range. An aborted `signal` stops after the range in flight; the ranges so far are kept.
 */
export async function loadBytes(kb, item, { signal, onProgress } = {}) {
  let entry = entries.get(item.sha256);
  if (!entry) {
    entry = { parts: [], received: 0, size: null, next: 0, bytes: null, loading: null };
    entries.set(item.sha256, entry);
  }
  if (entry.bytes) return entry.bytes;
  // Another view is loading the same file: wait for its range in flight, then go on from where it is.
  while (entry.loading) await entry.loading.catch(() => {});
  // Review S5: the other load may have finished the file (or this one was stopped meanwhile); never start over on
  // top of finished bytes.
  signal?.throwIfAborted();
  if (entry.bytes) return entry.bytes;
  let finish;
  entry.loading = new Promise((resolve, reject) => { finish = { resolve, reject }; });
  try {
    while (entry.next !== null) {
      signal?.throwIfAborted();
      // At OEP's limit of jobs a minute the page waits for the next one (core.js); the pane says so meanwhile.
      const { result } = await app.core.job({ input: { op: 'raw-bytes', path: item.path, offset: entry.next }, repo: { id: kb, stage: [] } },
        { signal, onProgress: step => { if (step.waiting && !entry.waiting) { entry.waiting = true; onProgress?.(entry.received, entry.size); } } });
      entry.waiting = false;
      const data = decode(result.base64);
      if (Number(result.offset) !== entry.received) throw Object.assign(new Error('range'), { code: 'raw-missing' });
      entry.parts.push(data);
      entry.received += data.length;
      entry.size = Number(result.size ?? entry.received);
      entry.next = Number.isFinite(Number(result.next)) && result.next !== null && data.length ? Number(result.next) : null;
      onProgress?.(entry.received, entry.size);
    }
    const bytes = new Uint8Array(entry.received);
    let at = 0;
    for (const part of entry.parts) { bytes.set(part, at); at += part.length; }
    entry.bytes = bytes;
    entry.parts = [];
    keep(item.sha256);
    finish.resolve();
    return bytes;
  } catch (error) {
    entry.waiting = false;
    finish.resolve();
    throw error;
  } finally {
    entry.loading = null;
  }
}

/** Forgets every kept range (tests; a knowledge base that was deleted keeps nothing worth showing). */
export function forgetBytes() {
  entries.clear();
}
