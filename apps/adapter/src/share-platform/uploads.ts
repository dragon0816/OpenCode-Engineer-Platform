// Resumable Marketplace package uploads (docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md §4, §6.1; design step O3).
// A package is copied into the Share Platform outbox and sent in chunks, each with its own SHA-256, after the whole-file
// SHA-256 was declared. The journal (uploads.json) keeps what is needed to continue after a lost connection or an OEP
// restart: the server finds the session again by kind, size and digest. After the last chunk the Marketplace checks the
// file in the background; OEP polls its result and then submits the package for review with what the person confirmed.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';
import { identity, record } from './catalog.ts';
import type { Identity } from './catalog.ts';
import type { ShareConnection } from './connection.ts';
import type { Features } from './features.ts';
import { chunkRoute, invalidReply, portalRoutes } from './transport.ts';
import type { Exchange } from './transport.ts';

export type UploadKind = 'agent_plugin' | 'application' | 'skill_package';
type Change = 'patch' | 'minor' | 'major';
/** What the person confirmed in the publish dialog; sent with `assets/submit-package` once the file is checked. */
export type UploadDraft = {
  namespace: string; name: string; version?: string; change?: Change; visibility: 'private' | 'team'; team?: string;
  note?: string; declaration?: { side_effects: string; data_scope: string };
};
type ReviewState = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type Submission = { id: string; kind: string; asset: Identity; status: ReviewState; submittedAt: string;
  size?: number; contentDigest?: string; reason?: string };
export type UploadState = 'uploading' | 'paused' | 'verifying' | 'submitting' | 'submitted' | 'rejected' | 'refused' |
  'unknown' | 'cancelled';
type Problem = { code: WebMessageCode; params?: Record<string, string> };
type Entry = {
  id: string; binding: string; kind: UploadKind; mediaType: string; size: number; sha256: string; fileName: string;
  draft: UploadDraft; state: UploadState; pause?: 'network' | 'sign-in' | 'person' | 'storage'; uploadId?: string;
  chunkBytes?: number; chunkCount?: number; received: number; verifying?: { phase: string; doneBytes: number };
  contentDigest?: string; inspection?: Record<string, unknown>; problem?: Problem; rejection?: { code: string; detail?: unknown };
  receipt?: Submission; alreadySubmitted?: boolean; baseline?: string[]; createdAt: string; updatedAt: string;
};
type Journal = { uploads: Entry[] };

/** Contract v2 §4.8 timing; tests shorten it. */
export type ShareTiming = { retryDelays: number[]; pollFast: number; pollFastFor: number; pollSlow: number; verifyLimit: number;
  autoResume: number; chunkTimeout: number; idle: number };
export const contractTiming: ShareTiming = { retryDelays: [1, 2, 4, 8, 16, 30, 30, 30].map(seconds => seconds * 1000),
  pollFast: 2000, pollFastFor: 30_000, pollSlow: 5000, verifyLimit: 30 * 60_000, autoResume: 30_000, chunkTimeout: 120_000,
  idle: 60_000 };

const journalLimit = 512 * 1024;
const finalStates: readonly UploadState[] = ['submitted', 'rejected', 'refused', 'cancelled'];
const uploadId = /^up-[a-f0-9]{32}$/;
const symbol = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/;
const submissionKinds: readonly string[] = ['skill', 'workflow', 'bi_dataset', 'plugin', 'application', 'mcp', 'agent_plugin',
  'skill_package'];
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
  signal.addEventListener('abort', done, { once: true });
});

/** A submission row or reply (`AssetSubmission`, contract v2 §6.1, §6.3) for the signed-in member. */
export function readSubmission(value: unknown, actor: string): Submission {
  const reply = record(value);
  const { submission_id: id, kind, status, submitted_at: submittedAt } = reply;
  if (typeof id !== 'string' || !symbol.test(id) || reply.submitter !== actor ||
      typeof kind !== 'string' || !submissionKinds.includes(kind) ||
      status !== 'pending' && status !== 'approved' && status !== 'rejected' && status !== 'withdrawn' ||
      typeof submittedAt !== 'string' || !Number.isFinite(Date.parse(submittedAt))) throw invalidReply();
  const size = typeof reply.size === 'number' && Number.isSafeInteger(reply.size) && reply.size > 0 ? reply.size : undefined;
  const contentDigest = typeof reply.content_digest === 'string' && /^[a-f0-9]{64}$/.test(reply.content_digest) ? reply.content_digest : undefined;
  const reason = typeof reply.reason === 'string' && reply.reason.trim() ? [...reply.reason.trim()].slice(0, 2000).join('') : undefined;
  return { id, kind, status, asset: identity(reply.identity), submittedAt: new Date(submittedAt).toISOString(),
    ...(size && { size }), ...(contentDigest && { contentDigest }), ...(reason && { reason }) };
}

/** Thrown inside the worker to stop with a state the person sees; anything else is retried as a network problem. */
class Stop extends Error {
  readonly state: UploadState;
  readonly problem?: Problem;
  readonly pause?: Entry['pause'];
  constructor(state: UploadState, problem?: Problem, pause?: Entry['pause']) {
    super(state);
    this.state = state;
    this.problem = problem;
    this.pause = pause;
  }
}
const refused = (code: WebMessageCode, params?: Record<string, string>) => new Stop('refused', { code, params });
const paused = (pause: NonNullable<Entry['pause']>, code: WebMessageCode) => new Stop('paused', { code }, pause);
/** Starts the session again: the server returns the existing one for the same digest (contract v2 §4.2). */
class Restart extends Error {}

function codeOf(reply: Exchange) {
  try {
    const value = JSON.parse(reply.body.toString('utf8')) as { code?: unknown; detail?: unknown };
    const detail = value.detail && typeof value.detail === 'object' && !Array.isArray(value.detail) ? value.detail as Record<string, unknown> : {};
    return { code: typeof value.code === 'string' ? value.code : '', detail };
  } catch { return { code: '', detail: {} as Record<string, unknown> }; }
}

function json(reply: Exchange) {
  try {
    const value: unknown = JSON.parse(reply.body.toString('utf8'));
    return record(value);
  } catch { throw invalidReply(); }
}

const detailText = (detail: Record<string, unknown>, key: string) =>
  typeof detail[key] === 'string' ? [...String(detail[key])].slice(0, 300).join('') : typeof detail[key] === 'number' ? String(detail[key]) : '';

/** The plain-language refusal for a Marketplace check (contract v2 §7.3) or submission code (§6.1, §9). */
export function checkProblem(code: string, detail: Record<string, unknown>, version?: string): Problem {
  const path = detailText(detail, 'path');
  switch (code) {
    case 'package_digest_mismatch': return { code: 'share-upload-rejected-digest' };
    case 'archive_invalid': case 'archive_unsafe': case 'archive_too_large':
      return { code: 'share-upload-rejected-archive', params: { path: path || detailText(detail, 'reason') } };
    case 'manifest_invalid': return { code: 'share-upload-rejected-manifest', params: { reason: detailText(detail, 'reason') } };
    case 'media_type_mismatch': case 'media_type_unsupported': return { code: 'share-upload-unsupported' };
    case 'forbidden_path': return { code: 'share-upload-rejected-forbidden', params: { path } };
    case 'secret_detected': return { code: 'share-upload-rejected-secret', params: { path } };
    case 'malware_detected': return { code: 'share-upload-rejected-malware' };
    case 'package_invalid': return detail.reason === 'identity_mismatch' ? { code: 'share-upload-identity-mismatch' }
      : { code: 'share-upload-rejected-manifest', params: { reason: detailText(detail, 'reason') } };
    case 'version_exists': return { code: 'share-upload-version-exists', params: { version: version ?? '' } };
    case 'version_not_newer': return { code: 'share-upload-version-not-newer' };
    case 'kind_mismatch': return { code: 'share-upload-kind-mismatch' };
    case 'kind_not_allowed': return { code: 'share-upload-kind-not-allowed' };
    case 'publisher_not_authorized': return { code: 'share-upload-publisher' };
    case 'package_too_large': case 'artifact_too_large':
      return { code: 'share-upload-too-large', params: { limit: detailText(detail, 'limit') } };
    case 'upload_limit': return { code: 'share-upload-limit' };
    case 'storage_unavailable': return { code: 'share-upload-storage' };
    default: return { code: 'share-platform-refused' };
  }
}

const sha256File = (file: string) => {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read));
  } finally { closeSync(fd); }
  return hash.digest('hex');
};

export type StartUpload = { kind: UploadKind; file: string; move?: boolean; fileName: string; mediaType: string;
  draft: UploadDraft; contentDigest?: string };

export class ShareUploads {
  private readonly connection: ShareConnection;
  private readonly features: () => Features;
  private readonly timing: ShareTiming;
  private readonly running = new Map<string, AbortController>();
  private worker?: Promise<void>;
  private wake?: () => void;
  private resumeTimer?: NodeJS.Timeout;
  private closed = false;
  /** Called after every journal change, so a page can refresh what it shows. */
  onChange?: () => void;

  constructor(connection: ShareConnection, features: () => Features, timing: ShareTiming = contractTiming) {
    this.connection = connection;
    this.features = features;
    this.timing = timing;
  }

  private journal(): Journal {
    return this.connection.storage.read<Journal>('uploads.json', journalLimit) ?? { uploads: [] };
  }

  private update(id: string, change: Partial<Entry> | ((entry: Entry) => Partial<Entry>)) {
    const journal = this.journal();
    const entry = journal.uploads.find(item => item.id === id);
    if (!entry) return;
    Object.assign(entry, typeof change === 'function' ? change(entry) : change, { updatedAt: new Date().toISOString() });
    // Settled entries older than 30 days leave the journal; their outbox file is already gone.
    const cutoff = Date.now() - 30 * 86_400_000;
    journal.uploads = journal.uploads.filter(item => !finalStates.includes(item.state) || Date.parse(item.updatedAt) > cutoff);
    if (Buffer.byteLength(JSON.stringify(journal)) > journalLimit) throw new HttpError(409, 'share-journal-full');
    this.connection.storage.write('uploads.json', journal);
    this.onChange?.();
    return entry;
  }

  private outboxFile(entry: Pick<Entry, 'id'>) { return join(this.connection.storage.folder('outbox'), entry.id + '.pkg'); }

  private account() {
    const { portal, member } = this.connection.status();
    if (!portal || !member || member.needsSignIn) throw new HttpError(401, 'share-sign-in-required');
    return createHash('sha256').update(JSON.stringify([portal.origin, member.actor])).digest('hex');
  }

  /** The person's uploads on this Marketplace account, newest first, without local paths. */
  list() {
    let binding: string;
    try { binding = this.account(); } catch { return []; }
    return this.journal().uploads.filter(entry => entry.binding === binding).reverse().map(entry => ({
      id: entry.id, kind: entry.kind, asset: { namespace: entry.draft.namespace, name: entry.draft.name,
        ...(entry.draft.version && { version: entry.draft.version }) }, fileName: entry.fileName, size: entry.size,
      sha256: entry.sha256, state: entry.state, ...(entry.pause && { pause: entry.pause }),
      sentBytes: Math.min(entry.size, entry.received * (entry.chunkBytes ?? 0)), chunks: entry.chunkCount ?? 0,
      received: entry.received, ...(entry.verifying && { verifying: entry.verifying }),
      ...(entry.contentDigest && { contentDigest: entry.contentDigest }), ...(entry.inspection && { inspection: entry.inspection }),
      ...(entry.problem && { problem: entry.problem }), ...(entry.rejection && { rejection: entry.rejection.code }),
      ...(entry.receipt && { receipt: entry.receipt }), ...(entry.alreadySubmitted && { alreadySubmitted: true }),
      review: entry.kind === 'skill_package' ? undefined : 'administrator', updatedAt: entry.updatedAt,
    }));
  }

  /**
   * Starts uploading a package the person confirmed. The file is copied (or moved) into the outbox first, so the upload
   * survives a restart. The same package already on its way for this account continues instead of starting twice.
   */
  start(input: StartUpload) {
    const binding = this.account();
    const features = this.features();
    if (!features.uploads) throw new HttpError(422, 'share-item-unsupported');
    const size = statSync(input.file).size;
    const limit = Math.min(features.uploads.maxBytes, features.limits?.[input.kind]?.maxBytes ?? features.uploads.maxBytes);
    if (size > limit) throw new HttpError(413, 'share-upload-too-large', { limit: String(limit) });
    if (size < 1) throw new HttpError(400, 'share-invalid-input');
    const digest = sha256File(input.file);
    const existing = this.journal().uploads.find(entry => entry.binding === binding && entry.kind === input.kind &&
      entry.sha256 === digest && !finalStates.includes(entry.state) && entry.state !== 'unknown');
    if (existing) {
      if (input.move) rmSync(input.file, { force: true });
      this.resume(existing.id);
      return this.list().find(entry => entry.id === existing.id)!;
    }
    const id = randomUUID();
    const target = this.outboxFile({ id });
    if (input.move) {
      try { renameSync(input.file, target); }
      catch { copyFileSync(input.file, target); rmSync(input.file, { force: true }); }
    } else copyFileSync(input.file, target);
    if (sha256File(target) !== digest) { rmSync(target, { force: true }); throw new HttpError(409, 'share-upload-source-changed'); }
    const now = new Date().toISOString();
    const entry: Entry = { id, binding, kind: input.kind, mediaType: input.mediaType, size, sha256: digest,
      fileName: input.fileName.replace(/[\\/:\p{Cc}]/gu, '-').slice(0, 255) || 'package', draft: input.draft, state: 'uploading',
      received: 0, ...(input.contentDigest && { contentDigest: input.contentDigest }), createdAt: now, updatedAt: now };
    const journal = this.journal();
    journal.uploads.push(entry);
    if (Buffer.byteLength(JSON.stringify(journal)) > journalLimit) { rmSync(target, { force: true }); throw new HttpError(409, 'share-journal-full'); }
    this.connection.storage.write('uploads.json', journal);
    this.kick();
    return this.list().find(item => item.id === id)!;
  }

  private find(id: unknown) {
    const binding = this.account();
    const entry = typeof id === 'string' ? this.journal().uploads.find(item => item.id === id && item.binding === binding) : undefined;
    if (!entry) throw new HttpError(404, 'share-upload-missing');
    return entry;
  }

  /** 繼續: a paused or unknown upload continues; before sending, the server says which chunks it has (§4.8). */
  resume(id: unknown) {
    const entry = this.find(id);
    if (entry.state === 'paused') this.update(entry.id, { state: 'uploading', pause: undefined, problem: undefined });
    else if (entry.state === 'unknown') this.update(entry.id, { state: 'submitting', problem: undefined });
    this.kick();
    return this.list();
  }

  pause(id: unknown) {
    const entry = this.find(id);
    // A network pause the person pauses too stays paused until they press 繼續.
    if (entry.state === 'uploading' || entry.state === 'paused' && entry.pause !== 'person') {
      this.running.get(entry.id)?.abort();
      this.update(entry.id, { state: 'paused', pause: 'person', problem: undefined });
    }
    return this.list();
  }

  /** 取消上傳: stops, tells the Marketplace to drop its temporary data, and deletes the outbox copy. */
  async cancel(id: unknown) {
    const entry = this.find(id);
    if (finalStates.includes(entry.state) || entry.state === 'submitting') throw new HttpError(409, 'share-upload-state');
    this.running.get(entry.id)?.abort();
    this.update(entry.id, { state: 'cancelled', pause: undefined });
    rmSync(this.outboxFile(entry), { force: true });
    if (entry.uploadId) {
      await this.connection.memberExchange({ method: 'POST', path: portalRoutes.uploadAbort, timeout: 30_000,
        headers: { 'Content-Type': 'application/json' }, body: Buffer.from(JSON.stringify({ upload_id: entry.uploadId })) })
        .catch(() => undefined);
    }
    return this.list();
  }

  /** After a restart: uploads that were on their way continue, and one interrupted submission is checked (§9). */
  restore() {
    for (const entry of this.journal().uploads) {
      if (entry.state === 'submitting') this.update(entry.id, { state: 'unknown', problem: { code: 'share-upload-unknown' } });
    }
    // Outbox files no entry needs are left from a cancelled or finished upload.
    try {
      const keep = new Set(this.journal().uploads.filter(entry => !finalStates.includes(entry.state)).map(entry => entry.id + '.pkg'));
      const folder = this.connection.storage.folder('outbox');
      for (const name of readdirSync(folder)) if (!keep.has(name)) rmSync(join(folder, name), { force: true });
    } catch { /* The next start cleans up again. */ }
    this.kick();
    this.resumeTimer = setInterval(() => this.autoResume(), this.timing.autoResume);
    this.resumeTimer.unref();
  }

  close() {
    this.closed = true;
    clearInterval(this.resumeTimer);
    for (const controller of this.running.values()) controller.abort();
    this.wake?.();
  }

  /** Network pauses continue on their own once the Marketplace answers again (§4.8). */
  private async autoResume() {
    let binding: string;
    try { binding = this.account(); } catch { return; }
    const uploads = this.journal().uploads.filter(entry => entry.binding === binding);
    // Work another OEP process left on its way (for example while this one started) is picked up here.
    if (!this.worker && uploads.some(entry => entry.state === 'uploading' || entry.state === 'verifying' || entry.state === 'submitting')) {
      this.kick();
    }
    const waiting = uploads.filter(entry => entry.state === 'paused' && (entry.pause === 'network' || entry.pause === 'storage'));
    if (!waiting.length || this.running.size) return;
    try {
      const reply = await this.connection.memberExchange({ method: 'POST', path: portalRoutes.features, timeout: 15_000,
        headers: { 'Content-Type': 'application/json' }, body: Buffer.from('{}') });
      if (reply.status >= 500 || this.closed) return;
    } catch { return; }
    // The person may have paused or cancelled meanwhile: only network and storage pauses continue.
    for (const entry of this.journal().uploads) {
      if (waiting.some(item => item.id === entry.id) && entry.state === 'paused' && (entry.pause === 'network' || entry.pause === 'storage')) {
        this.update(entry.id, { state: 'uploading', pause: undefined, problem: undefined });
      }
    }
    this.kick();
  }

  private kick() {
    if (this.closed) return;
    this.wake?.();
    this.worker ??= this.loop().finally(() => { this.worker = undefined; });
  }

  /** One upload at a time, one chunk in flight (§4.8). */
  private async loop() {
    while (!this.closed) {
      let binding: string;
      try { binding = this.account(); } catch { return; }
      const next = this.journal().uploads.find(entry => entry.binding === binding &&
        (entry.state === 'uploading' || entry.state === 'verifying' || entry.state === 'submitting'));
      if (!next) return;
      const controller = new AbortController();
      this.running.set(next.id, controller);
      try { await this.process(next.id, controller.signal); }
      finally { this.running.delete(next.id); }
    }
  }

  private current(id: string) {
    const entry = this.journal().uploads.find(item => item.id === id);
    if (!entry) throw new Stop('cancelled');
    return entry;
  }

  private async process(id: string, signal: AbortSignal) {
    try {
      for (let restarts = 0; ; restarts++) {
        try {
          let entry = this.current(id);
          if (entry.state === 'uploading') {
            await this.send(entry, signal);
            entry = this.update(id, { state: 'verifying', verifying: { phase: 'assemble', doneBytes: 0 } })!;
          }
          if (entry.state === 'verifying') {
            await this.verify(entry, signal);
            entry = this.update(id, { state: 'submitting' })!;
          }
          if (entry.state === 'submitting') await this.submit(entry, signal);
          return;
        } catch (error) {
          if (!(error instanceof Restart) || restarts >= 3) throw error;
          this.update(id, { uploadId: undefined, received: 0, state: 'uploading' });
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof Restart) error = refused('share-platform-refused');
      if (error instanceof Stop) {
        if (error.state === 'cancelled') return;
        this.update(id, { state: error.state, pause: error.pause, problem: error.problem });
        if (finalStates.includes(error.state) && error.state !== 'submitted') rmSync(this.outboxFile({ id }), { force: true });
        return;
      }
      if (error instanceof HttpError && error.detail.code === 'share-sign-in-required') {
        this.update(id, { state: 'paused', pause: 'sign-in', problem: { code: 'share-upload-sign-in' } });
        return;
      }
      this.update(id, { state: 'paused', pause: 'network', problem: { code: 'share-upload-network' } });
    }
  }

  /** Repeats `call` on network errors, timeouts, 5xx and the given retryable replies, with the §4.8 back-off. */
  private async retry<T>(signal: AbortSignal, call: () => Promise<T | 'retry'>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw new Stop('cancelled');
      let result: T | 'retry';
      try { result = await call(); }
      catch (error) {
        if (error instanceof Stop || error instanceof Restart) throw error;
        if (error instanceof HttpError && error.detail.code === 'share-sign-in-required') throw error;
        if (error instanceof HttpError && error.status < 500 && error.detail.code !== 'share-offline') throw error;
        result = 'retry';
      }
      if (result !== 'retry') return result;
      const delay = this.timing.retryDelays[attempt];
      if (delay === undefined) throw paused('network', 'share-upload-network');
      await sleep(delay, signal);
    }
  }

  private post(route: string, body: object, signal: AbortSignal) {
    return this.connection.memberExchange({ method: 'POST', path: route, timeout: this.timing.chunkTimeout, idle: this.timing.idle,
      headers: { 'Content-Type': 'application/json' }, body: Buffer.from(JSON.stringify(body)), signal });
  }

  /** The upload object of contract v2 §4.2 for this entry, checked against what OEP declared. */
  private readUpload(entry: Entry, value: unknown) {
    const upload = record(record(value).upload);
    const chunkBytes = upload.chunk_bytes;
    if (typeof upload.upload_id !== 'string' || !uploadId.test(upload.upload_id) || upload.sha256 !== entry.sha256 ||
        upload.size !== entry.size || upload.kind !== entry.kind || typeof chunkBytes !== 'number' || !Number.isSafeInteger(chunkBytes) ||
        chunkBytes < 1024 * 1024 || chunkBytes > 32 * 1024 * 1024 || upload.chunk_count !== Math.ceil(entry.size / chunkBytes) ||
        typeof upload.state !== 'string') throw invalidReply();
    const received = Array.isArray(upload.received) ? upload.received.filter((index): index is number =>
      Number.isSafeInteger(index) && (index as number) >= 0 && (index as number) < (upload.chunk_count as number)) : [];
    return { id: upload.upload_id, state: upload.state, chunkBytes, chunkCount: upload.chunk_count as number, received: new Set(received),
      progress: upload.progress, error: upload.error, contentDigest: upload.content_digest, inspection: upload.inspection };
  }

  /** Creates the session, or finds it again by kind, size and digest (§4.2). */
  private async open(entry: Entry, signal: AbortSignal) {
    return this.retry(signal, async () => {
      const reply = await this.post(portalRoutes.uploads, { kind: entry.kind, media_type: entry.mediaType, size: entry.size,
        sha256: entry.sha256, file_name: entry.fileName }, signal);
      if (reply.status === 200 || reply.status === 201) return this.readUpload(entry, json(reply));
      if (reply.status >= 500 && reply.status !== 507) return 'retry';
      const { code, detail } = codeOf(reply);
      if (reply.status === 507) throw paused('storage', 'share-upload-storage');
      throw new Stop('refused', checkProblem(code, detail));
    });
  }

  private async status(entry: Entry, signal: AbortSignal) {
    return this.retry(signal, async () => {
      const reply = await this.post(portalRoutes.uploadStatus, { upload_id: entry.uploadId }, signal);
      if (reply.status === 200) return this.readUpload(entry, json(reply));
      if (reply.status === 404) throw new Restart();
      if (reply.status >= 500) return 'retry';
      throw refused('share-platform-refused');
    });
  }

  private readChunk(entry: Entry, index: number, chunkBytes: number) {
    const start = index * chunkBytes;
    const length = Math.min(chunkBytes, entry.size - start);
    const buffer = Buffer.alloc(length);
    let fd: number;
    try { fd = openSync(this.outboxFile(entry), 'r'); }
    catch { throw refused('share-upload-source-changed'); }
    try {
      for (let read = 0; read < length;) {
        const count = readSync(fd, buffer, read, length - read, start + read);
        if (!count) throw refused('share-upload-source-changed');
        read += count;
      }
    } finally { closeSync(fd); }
    return buffer;
  }

  /** Sends every chunk the server does not have yet, one at a time, each with its SHA-256 (§4.3). */
  private async send(entry: Entry, signal: AbortSignal) {
    let upload = entry.uploadId ? await this.status(entry, signal) : await this.open(entry, signal);
    entry = this.update(entry.id, { uploadId: upload.id, chunkBytes: upload.chunkBytes, chunkCount: upload.chunkCount,
      received: upload.received.size })!;
    if (upload.state === 'verifying' || upload.state === 'ready' || upload.state === 'rejected') return;
    if (upload.state !== 'open') throw new Restart();
    for (let index = 0; index < upload.chunkCount; index++) {
      if (upload.received.has(index)) continue;
      const chunk = this.readChunk(entry, index, upload.chunkBytes);
      const digest = createHash('sha256').update(chunk).digest('hex');
      await this.retry(signal, async () => {
        const reply = await this.connection.memberExchange({ method: 'PUT', path: chunkRoute(upload.id, index), body: chunk,
          timeout: this.timing.chunkTimeout, idle: this.timing.idle, signal,
          headers: { 'Content-Type': 'application/octet-stream', 'X-OEP-Chunk-SHA256': digest } });
        if (reply.status === 200) return true;
        const { code, detail } = codeOf(reply);
        // A damaged chunk is discarded by the server; send it again (§4.8).
        if (reply.status >= 500 && reply.status !== 507 || reply.status === 422 && code === 'chunk_digest_mismatch') return 'retry';
        if (reply.status === 507) throw paused('storage', 'share-upload-storage');
        if (reply.status === 404 || reply.status === 416 || code === 'chunk_conflict') throw new Restart();
        if (reply.status === 409 && code === 'upload_state') return true;
        throw new Stop('refused', checkProblem(code, detail));
      });
      upload.received.add(index);
      entry = this.update(entry.id, { received: upload.received.size })!;
    }
    // The server is the judge of what it stored: complete, then fill any gap it names.
    for (let attempt = 0; attempt < 3; attempt++) {
      const reply = await this.retry(signal, async () => {
        const answer = await this.post(portalRoutes.uploadComplete, { upload_id: upload.id }, signal);
        return answer.status >= 500 ? 'retry' as const : answer;
      });
      if (reply.status === 200 || reply.status === 202) return;
      if (reply.status === 404) throw new Restart();
      const { code } = codeOf(reply);
      if (reply.status !== 409 || code !== 'upload_incomplete') throw refused('share-platform-refused');
      upload = await this.status(entry, signal);
      for (const index of Array.from({ length: upload.chunkCount }, (_, i) => i)) {
        if (upload.received.has(index)) continue;
        const chunk = this.readChunk(entry, index, upload.chunkBytes);
        const digest = createHash('sha256').update(chunk).digest('hex');
        await this.retry(signal, async () => {
          const answer = await this.connection.memberExchange({ method: 'PUT', path: chunkRoute(upload.id, index), body: chunk,
            timeout: this.timing.chunkTimeout, idle: this.timing.idle, signal,
            headers: { 'Content-Type': 'application/octet-stream', 'X-OEP-Chunk-SHA256': digest } });
          return answer.status === 200 ? true : answer.status >= 500 || answer.status === 422 ? 'retry' : (() => { throw new Restart(); })();
        });
      }
    }
    throw refused('share-platform-refused');
  }

  /** Polls the asynchronous check: every 2 s for 30 s, then every 5 s, for at most 30 minutes (§4.8). */
  private async verify(entry: Entry, signal: AbortSignal) {
    const started = Date.now();
    for (;;) {
      const upload = await this.status(entry, signal);
      if (upload.state === 'ready') {
        const contentDigest = typeof upload.contentDigest === 'string' && /^[a-f0-9]{64}$/.test(upload.contentDigest)
          ? upload.contentDigest : entry.contentDigest;
        const inspection = upload.inspection && typeof upload.inspection === 'object' && !Array.isArray(upload.inspection)
          ? inspectionView(upload.inspection as Record<string, unknown>) : undefined;
        this.update(entry.id, { verifying: undefined, contentDigest, ...(inspection && { inspection }) });
        return;
      }
      if (upload.state === 'rejected') {
        const error = upload.error && typeof upload.error === 'object' ? upload.error as Record<string, unknown> : {};
        const code = typeof error.code === 'string' ? error.code : '';
        const detail = error.detail && typeof error.detail === 'object' && !Array.isArray(error.detail) ? error.detail as Record<string, unknown> : {};
        this.update(entry.id, { rejection: { code, detail }, verifying: undefined });
        throw new Stop('rejected', checkProblem(code, detail));
      }
      if (upload.state === 'open') throw new Restart();
      if (upload.state !== 'verifying') throw refused('share-platform-refused');
      const progress = upload.progress && typeof upload.progress === 'object' ? upload.progress as Record<string, unknown> : {};
      const phase = ['assemble', 'inspect', 'scan'].includes(progress.phase as string) ? progress.phase as string : 'assemble';
      const doneBytes = Number.isSafeInteger(progress.done_bytes) ? progress.done_bytes as number : 0;
      entry = this.update(entry.id, { verifying: { phase, doneBytes } })!;
      const elapsed = Date.now() - started;
      if (elapsed > this.timing.verifyLimit) throw paused('network', 'share-upload-verify-slow');
      await sleep(elapsed < this.timing.pollFastFor ? this.timing.pollFast : this.timing.pollSlow, signal);
      if (signal.aborted) throw new Stop('cancelled');
    }
  }

  private actor() {
    const actor = this.connection.status().member?.actor;
    if (!actor) throw new HttpError(401, 'share-sign-in-required');
    return actor;
  }

  private async submissions(signal: AbortSignal) {
    const actor = this.actor();
    return this.retry(signal, async () => {
      const reply = await this.post(portalRoutes.submissions, {}, signal);
      if (reply.status >= 500) return 'retry';
      if (reply.status !== 200) throw refused('share-platform-refused');
      const list = record(json(reply)).submissions;
      if (!Array.isArray(list) || list.length > 5000) throw invalidReply();
      return list.map(item => readSubmission(item, actor));
    });
  }

  /** `assets/submit-package` with the checked upload (§6.1). A lost reply is resolved through `assets/submissions`. */
  private async submit(entry: Entry, signal: AbortSignal) {
    const family = (item: Submission) => item.kind === entry.kind && item.asset.namespace === entry.draft.namespace &&
      item.asset.name === entry.draft.name;
    if (entry.problem?.code === 'share-upload-unknown' || entry.baseline) {
      // A previous attempt may have reached the Marketplace: look for it before sending again.
      const found = (await this.submissions(signal)).find(item => family(item) && !(entry.baseline ?? []).includes(item.id) &&
        (!entry.draft.version || item.asset.version === entry.draft.version));
      if (found) {
        this.update(entry.id, { state: 'submitted', receipt: found, problem: undefined });
        rmSync(this.outboxFile(entry), { force: true });
        throw new Stop('submitted');
      }
    }
    const baseline = (await this.submissions(signal)).filter(family).map(({ id }) => id);
    entry = this.update(entry.id, { baseline, problem: undefined })!;
    const { draft } = entry;
    const payload = { kind: entry.kind, namespace: draft.namespace, name: draft.name,
      ...(draft.version ? { version: draft.version } : { change: draft.change }), visibility: draft.visibility,
      ...(draft.visibility === 'team' && draft.team && { team: draft.team }), ...(draft.note && { note: draft.note }),
      ...(draft.declaration && { declaration: draft.declaration }),
      package: { upload_id: entry.uploadId, media_type: entry.mediaType, sha256: entry.sha256, size: entry.size } };
    let reply: Exchange;
    try { reply = await this.post(portalRoutes.submitPackage, payload, signal); }
    catch (error) {
      if (error instanceof HttpError && error.detail.code === 'share-sign-in-required') throw error;
      throw new Stop('unknown', { code: 'share-upload-unknown' });
    }
    if (reply.status >= 500) throw new Stop('unknown', { code: 'share-upload-unknown' });
    const { code, detail } = codeOf(reply);
    if (reply.status === 409 && code === 'version_exists' && detail.sha256 === entry.sha256) {
      // The same package was already submitted (for example from another PC): nothing to send again.
      this.update(entry.id, { state: 'submitted', alreadySubmitted: true, problem: undefined });
      rmSync(this.outboxFile(entry), { force: true });
      throw new Stop('submitted');
    }
    if (reply.status === 409 && (code === 'upload_state' || code === 'upload_mismatch')) throw new Restart();
    if (reply.status !== 200 && reply.status !== 201) throw new Stop('refused', checkProblem(code, detail, draft.version));
    const value = record(json(reply)).submission;
    const receipt = readSubmission(value, this.actor());
    const hash = record(value).sha256;
    if (receipt.kind !== entry.kind || receipt.asset.namespace !== draft.namespace || receipt.asset.name !== draft.name ||
        receipt.status !== 'pending' || hash !== entry.sha256 || draft.version && receipt.asset.version !== draft.version) {
      throw new Stop('unknown', { code: 'share-upload-unknown' });
    }
    this.update(entry.id, { state: 'submitted', receipt, problem: undefined });
    rmSync(this.outboxFile(entry), { force: true });
  }
}

/** The parts of the inspection report (§7.2) OEP shows the submitter: summary, checks, warnings and executables. */
/**
 * What the person sees of the Marketplace's check. `uploads/status` carries the §7.2 `summary` as `inspection` (§4.4);
 * a full `oep.inspection/v1` report is read through its `summary` and `checks`.
 */
function inspectionView(report: Record<string, unknown>) {
  const view: Record<string, unknown> = {};
  const summary = report.format === 'oep.inspection/v1' ? report.summary : report;
  if (summary && typeof summary === 'object' && !Array.isArray(summary)) {
    view.summary = Object.fromEntries(Object.entries(summary).filter(([, value]) =>
      typeof value === 'number' && Number.isSafeInteger(value) || typeof value === 'string' && value.length <= 32));
  }
  const checks = report.checks;
  if (checks && typeof checks === 'object' && !Array.isArray(checks)) {
    view.checks = Object.fromEntries(Object.entries(checks).filter(([key, value]) =>
      /^[a-z_]{1,32}$/.test(key) && typeof value === 'string' && /^[a-z_]{1,32}$/.test(value)));
  }
  if (Array.isArray(report.warnings)) {
    view.warnings = report.warnings.slice(0, 50).flatMap(item => item && typeof item === 'object' &&
      typeof (item as Record<string, unknown>).code === 'string' ? [{ code: String((item as Record<string, unknown>).code).slice(0, 64),
        ...(typeof (item as Record<string, unknown>).path === 'string' && { path: String((item as Record<string, unknown>).path).slice(0, 1024) }) }] : []);
  }
  if (Array.isArray(report.files)) {
    view.executables = report.files.slice(0, 5000).flatMap(item => {
      const file = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return typeof file.executable === 'string' && typeof file.path === 'string' ? [{ path: file.path.slice(0, 1024),
        type: file.executable.slice(0, 16), size: typeof file.size === 'number' ? file.size : 0 }] : [];
    }).slice(0, 100);
  }
  return view;
}
