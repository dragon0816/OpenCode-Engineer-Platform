// Streamed Marketplace package downloads (docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md §5.2-§5.4; design step O5).
// A package is written to `<OEP data>/share-platform/downloads/<sha256>.part` while it is hashed. An interrupted download
// continues with `Range` from the part's length and `If-Range` bound to the catalog digest, after the part is hashed again.
// Only a file whose size and SHA-256 equal the catalog entry leaves this module; anything else is deleted and reported as
// share-hash-mismatch, so nothing unverified reaches a preview or a consent dialog.
import { createHash } from 'node:crypto';
import { closeSync, ftruncateSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { assetKey, identity, record } from './catalog.ts';
import type { CatalogItem } from './catalog.ts';
import type { ShareConnection } from './connection.ts';
import { downloadRoute, invalidReply, portalRoutes } from './transport.ts';
import type { ShareTiming } from './uploads.ts';
import { contractTiming } from './uploads.ts';

const downloadId = /^dl-[a-f0-9]{32}$/;
const partLifetime = 24 * 3_600_000;
const hashMismatch = () => new HttpError(409, 'share-hash-mismatch');
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export type DownloadProgress = { asset: string; size: number; received: number; state: 'downloading' | 'retrying' | 'verifying' };

/** The bytes of the file already written, hashed again before a resume (§5.4). */
function hashPart(file: string) {
  const hash = createHash('sha256');
  let length = 0;
  let fd: number;
  try { fd = openSync(file, 'r'); } catch { return { hash, length }; }
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (let read; (read = readSync(fd, buffer, 0, buffer.length, length)) > 0; length += read) hash.update(buffer.subarray(0, read));
  } finally { closeSync(fd); }
  return { hash, length };
}

export class ShareDownloads {
  private readonly connection: ShareConnection;
  private readonly timing: ShareTiming;
  private readonly progress = new Map<string, DownloadProgress>();

  constructor(connection: ShareConnection, timing: ShareTiming = contractTiming) {
    this.connection = connection;
    this.timing = timing;
  }

  /** Parts older than 24 hours are deleted at start-up (§5.4). Verified files from an earlier run are deleted too. */
  cleanup(now = Date.now()) {
    try {
      const folder = this.connection.storage.folder('downloads');
      for (const name of readdirSync(folder)) {
        const file = join(folder, name);
        try { if (!name.endsWith('.part') || now - statSync(file).mtimeMs > partLifetime) rmSync(file, { force: true }); }
        catch { /* Gone already. */ }
      }
    } catch { /* No folder yet. */ }
  }

  /** Downloads in progress, for the page's progress bar. */
  list() { return [...this.progress.values()]; }

  /** A new download link for the exact catalog item; the entitlement and selection are checked again (§5.2). */
  private async link(item: CatalogItem) {
    const reply = await this.connection.memberExchange({ method: 'POST', path: portalRoutes.downloadLink, timeout: 30_000,
      headers: { 'Content-Type': 'application/json' }, body: Buffer.from(JSON.stringify({ asset: item.asset })) });
    if (reply.status === 404 || reply.status === 409 || reply.status === 413) throw new HttpError(reply.status, 'share-platform-refused');
    if (reply.status >= 500) throw new HttpError(503, 'share-offline');
    if (reply.status !== 200) throw new HttpError(502, 'share-platform-refused');
    let download: Record<string, unknown>;
    try { download = record(record(JSON.parse(reply.body.toString('utf8'))).download); }
    catch { throw invalidReply(); }
    if (typeof download.download_id !== 'string' || !downloadId.test(download.download_id) ||
        assetKey(identity(download.asset)) !== assetKey(item.asset) || download.kind !== item.kind) throw invalidReply();
    // The link must name the package the catalog listed and the person chose.
    if (download.sha256 !== item.sha256 || item.size !== undefined && download.size !== item.size ||
        typeof download.size !== 'number' || !Number.isSafeInteger(download.size) || download.size < 1) throw hashMismatch();
    return { id: download.download_id, size: download.size };
  }

  /**
   * The verified package of `item` as a file, which the caller deletes after its preview. Network failures are retried
   * with the §4.8 back-off, each time with a new link and `Range` from what is already on disk.
   */
  async fetch(item: CatalogItem, limit: number) {
    const folder = this.connection.storage.folder('downloads');
    const part = join(folder, item.sha256 + '.part');
    const key = assetKey(item.asset);
    const state: DownloadProgress = { asset: key, size: item.size ?? 0, received: 0, state: 'downloading' };
    this.progress.set(key, state);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const done = await this.attempt(item, part, limit, state);
          if (done) break;
        } catch (error) {
          const retryable = !(error instanceof HttpError) || error.status >= 500 && error.detail.code !== 'share-invalid-reply';
          const delay = this.timing.retryDelays[attempt];
          if (!retryable || delay === undefined) {
            if (error instanceof HttpError && error.detail.code === 'share-hash-mismatch') rmSync(part, { force: true });
            throw retryable ? new HttpError(503, 'share-download-network') : error;
          }
          state.state = 'retrying';
          await sleep(delay);
          state.state = 'downloading';
        }
      }
      state.state = 'verifying';
      const { hash, length } = hashPart(part);
      if (length !== state.size || hash.digest('hex') !== item.sha256) {
        rmSync(part, { force: true });
        throw hashMismatch();
      }
      const file = join(folder, item.sha256 + '.' + process.pid + '-' + Date.now() + '.verified');
      renameSync(part, file);
      return file;
    } finally { this.progress.delete(key); }
  }

  /** One `GET`: true once the part holds every byte. */
  private async attempt(item: CatalogItem, part: string, limit: number, state: DownloadProgress) {
    const link = await this.link(item);
    if (link.size > limit) throw new HttpError(413, 'share-upload-too-large', { limit: String(limit) });
    state.size = link.size;
    const existing = hashPart(part);
    if (existing.length > link.size) { rmSync(part, { force: true }); return false; }
    if (existing.length === link.size) return true;
    let fd = openSync(part, existing.length ? 'r+' : 'w');
    let position = existing.length;
    let hash = existing.hash;
    state.received = position;
    let started = false;
    try {
      const reply = await this.connection.memberExchange({ method: 'GET', path: downloadRoute(link.id), timeout: 0, idle: this.timing.idle,
        headers: { ...(position && { Range: `bytes=${position}-`, 'If-Range': `"sha256:${item.sha256}"` }) },
        onData: (chunk, headers, status) => {
          if (!started) {
            started = true;
            // The package must be the catalog's: the ETag and digest header name it (§5.3).
            const etag = headers.etag;
            const named = headers['x-oep-package-sha256'];
            if (etag !== undefined && etag !== `"sha256:${item.sha256}"` || named !== undefined && named !== item.sha256) throw hashMismatch();
            if (status === 200 && position) {
              // The server sent the whole package: start the part again.
              ftruncateSync(fd, 0);
              position = 0;
              hash = createHash('sha256');
            } else if (status === 206) {
              const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(headers['content-range'] ?? ''));
              if (!range || Number(range[1]) !== position || Number(range[3]) !== link.size) throw invalidReply();
            }
          }
          if (position + chunk.length > link.size) throw hashMismatch();
          for (let offset = 0; offset < chunk.length;) offset += writeSync(fd, chunk, offset, chunk.length - offset, position + offset);
          position += chunk.length;
          hash.update(chunk);
          state.received = position;
        } });
      if (reply.status === 416) {
        // The part is as long as the package or longer: start again from 0 unless it is complete (§9).
        if (position !== link.size) { closeSync(fd); fd = -1; rmSync(part, { force: true }); }
        return position === link.size;
      }
      if (reply.status === 404) throw new HttpError(503, 'share-offline');
      if (reply.status === 409) throw new HttpError(409, 'share-platform-refused');
      if (reply.status >= 500) throw new HttpError(503, 'share-offline');
      if (reply.status !== 200 && reply.status !== 206) throw new HttpError(502, 'share-platform-refused');
      if (position !== link.size) throw new HttpError(503, 'share-offline');
      return true;
    } finally { if (fd >= 0) closeSync(fd); }
  }
}
