import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { atRepo, repo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';
import { maxUpload, uploadType, uuid } from './attachments.ts';
import type { Classification } from './delegation-ledger.ts';
import { gitCheckout, gitReferenceFolder, gitReferenceName, type GitReference } from './git-references.ts';
import type { LocalReference, ReferenceIdentity, ReferenceLedger } from './reference-ledger.ts';
import { pickLocalReference } from './reference-picker.ts';
import type { PickerKind, ReferencePicker } from './reference-picker.ts';
import { canonicalWorkspaceDirectory } from './workspace.ts';
import { officePreviewKind } from './office-preview.ts';
import { previewLimits } from './project-preview.ts';

const rangeLimit = 16 * 1024;
const batchLimit = 10;
const relativeName = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096 &&
  !/[\\:\x00-\x1f]/.test(value) && value.split('/').every((part) => part && part !== '.' && part !== '..');
const integer = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

export type ReferenceReadArgs = { reference: string; path?: string; offset?: number; length?: number; page?: number;
  list?: boolean; after?: string };

export function referenceReadArgs(args: Record<string, unknown>): args is Record<string, unknown> & ReferenceReadArgs {
  if (typeof args.reference !== 'string' || !uuid.test(args.reference) ||
      args.path !== undefined && !relativeName(args.path)) return false;
  if (args.list === true) return Object.keys(args).every((key) => ['reference', 'path', 'list', 'after'].includes(key)) &&
    (args.after === undefined || typeof args.after === 'string' && args.after.length <= 255 && !/[\\/\x00-\x1f]/.test(args.after));
  return Object.keys(args).every((key) => ['reference', 'path', 'offset', 'length', 'page'].includes(key)) &&
    (args.offset === undefined || integer(args.offset, 0, Number.MAX_SAFE_INTEGER)) &&
    (args.length === undefined || integer(args.length, 1, rangeLimit)) &&
    (args.page === undefined || integer(args.page, 1, Number.MAX_SAFE_INTEGER));
}

export const referenceReadSchema = {
  reference: { type: 'string' }, path: { type: 'string', maxLength: 4096 },
  offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: rangeLimit },
  page: { type: 'integer', minimum: 1 }, list: { type: 'boolean' }, after: { type: 'string', maxLength: 255 },
};

function referenceType(name: string) {
  const ext = extname(name).toLowerCase();
  if (ext === '.json' || ext === '.jsonc') return 'application/json';
  if (ext === '.csv') return 'text/csv';
  try { return uploadType(name, 'application/octet-stream'); }
  catch { return 'application/octet-stream'; }
}

const identityHash = (identity: ReferenceIdentity) =>
  identity.sha256 ?? createHash('sha256').update(JSON.stringify(identity)).digest('hex');
const filetimeToMs = (time: string) => Number((BigInt(time) - 116444736000000000n) / 10_000n);
const failure = (code: WebMessageCode, status = 422) => new HttpError(status, code);
const workerErrors = new Set<WebMessageCode>([
  'reference-unavailable', 'reference-changed', 'reference-format', 'reference-range', 'reference-extraction',
]);

function workerFailure(code: WebMessageCode) {
  return workerErrors.has(code) ? failure(code, code === 'reference-changed' ? 409 : 422) : failure('reference-unavailable');
}

function protectedRoots(root: string) {
  const user = process.env.USERPROFILE;
  const local = process.env.LOCALAPPDATA;
  const installed = /^\d+\.\d+\.\d+$/.test(basename(repo)) && existsSync(join(repo, 'config/release.manifest.json'));
  return [root, installed ? dirname(repo) : repo, process.env.OEP_DATA_DIR, process.env.SystemRoot, process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.APPDATA,
    ...(local ? ['OEP', 'Programs/OEP', 'Programs/OEP-Python', 'Microsoft', 'Google/Chrome', 'Mozilla', 'Packages']
      .map((path) => join(local, path)) : []),
    ...(user ? ['.t3', '.opencode', '.password-store', 'AppData/LocalLow'].map((path) => join(user, path)) : []),
  ].filter((path): path is string => Boolean(path)).map((path) => resolve(path));
}

function absolutePath(value: string) {
  if (!/^[a-z]:[\\/].+/i.test(value) || value.length > 4096 || !value.isWellFormed()) throw failure('reference-unavailable');
  return value.replaceAll('/', '\\').replace(/\\$/, '');
}

type ReferenceResult = { text?: string; base64?: string; chunkSha256?: string; entries?: { name: string; kind: string }[]; next: number | string | null };
type Inspection = { identity: ReferenceIdentity; directory: boolean };
type WorkerReply = { error: WebMessageCode } | Inspection | { result: ReferenceResult | { error: WebMessageCode }; member: ReferenceIdentity };
type ExternalSelection = { files: { path: string; data: string; identity: ReferenceIdentity }[] } |
  { error: 'reference-changed' | 'reference-unavailable' | 'external-input-limit' };
export type ReferenceSelectionFilter = { suffixes: string[]; station?: string };

function covers(parent: LocalReference, path: string) {
  const tail = relative(parent.path, path);
  return tail === '' || parent.directory && !isAbsolute(tail) && tail !== '..' && !tail.startsWith('..' + sep);
}

function within(parent: string, path: string) {
  const tail = relative(parent, path);
  return tail === '' || !isAbsolute(tail) && tail !== '..' && !tail.startsWith('..' + sep);
}

export class LocalReferences {
  private readonly ledger: ReferenceLedger;
  private readonly protected: string[];
  private readonly gitRoot: string;
  private readonly picker: ReferencePicker;
  private picking = false;

  constructor(ledger: ReferenceLedger, root: string, picker: ReferencePicker = pickLocalReference) {
    this.ledger = ledger;
    const canonical = canonicalWorkspaceDirectory(root);
    this.protected = protectedRoots(canonical);
    this.gitRoot = join(canonical, gitReferenceFolder);
    this.picker = picker;
  }

  private worker(path: string, input: Record<string, unknown>, signal?: AbortSignal, maxBuffer = 160 * 1024): Promise<WorkerReply> {
    if (process.platform !== 'win32') throw failure('reference-unavailable');
    return new Promise((resolve, reject) => {
      const worker = execFile(process.env.OEP_PYTHON || 'python',
        ['-I', '-B', atRepo('workers/files/windows_reference.py')], {
          windowsHide: true, timeout: 12_000, maxBuffer, signal,
          env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH },
        }, (error, output) => {
          if (!error) {
            try { resolve(JSON.parse(output) as WorkerReply); return; }
            catch { /* Never report raw worker output or paths. */ }
          }
          reject(failure('reference-unavailable'));
        });
      worker.stdin?.on('error', () => { /* Child process completion determines the result. */ });
      worker.stdin?.end(JSON.stringify({ path, protected: this.protected, ...input }));
    });
  }

  private protection(path: string, git?: GitReference) {
    if (!git) return this.protected;
    if (gitCheckout(this.gitRoot, git, basename(path)) !== path) throw failure('reference-unavailable');
    // The checked folder is the worker's root. Its relative members never expand outside it.
    return this.protected.filter(root => !within(root, this.gitRoot));
  }

  private async inspect(path: string, directory?: boolean, signal?: AbortSignal, git?: GitReference) {
    const reply = await this.worker(path, { action: 'inspect', directory, protected: this.protection(path, git) }, signal);
    if (!('identity' in reply)) throw failure('reference-unavailable');
    return reply;
  }

  async choose<T>(kind: PickerKind, locale: 'en' | 'zh-TW', signal: AbortSignal, use: (paths: string[]) => Promise<T>) {
    if (this.picking) throw failure('reference-picker-busy', 409);
    this.picking = true;
    try {
      return await use(await this.picker(kind, locale, signal));
    } finally { this.picking = false; }
  }

  pick(session: string, kind: PickerKind, locale: 'en' | 'zh-TW', signal: AbortSignal, current: () => boolean) {
    return this.choose(kind, locale, signal, async (paths) =>
      paths.length ? this.attach(session, paths, current, signal, kind === 'folder') : []);
  }

  async inspectSelection(paths: string[], signal?: AbortSignal, directory?: boolean) {
    if (paths.length < 1 || paths.length > batchLimit) throw failure('reference-count', 400);
    const unique = new Map(paths.map((value) => {
      const path = absolutePath(value);
      return [path.toLowerCase(), path];
    }));
    const records: LocalReference[] = [];
    for (const path of unique.values()) {
      const inspected = await this.inspect(path, directory, signal);
      records.push({ id: randomUUID(), revision: randomUUID(), path, name: basename(path), ...inspected,
        mime: inspected.directory ? 'inode/directory' : referenceType(path), hash: identityHash(inspected.identity),
        classification: 'unclassified', createdAt: Date.now() });
    }
    return records;
  }

  saveSelection(session: string, records: LocalReference[], current: () => boolean, signal?: AbortSignal) {
    if (!current() || signal?.aborted) throw failure('session-not-found', 404);
    if (records.length) this.ledger.add(session, records);
  }

  async attach(session: string, paths: string[], current: () => boolean, signal?: AbortSignal, directory?: boolean) {
    const records = await this.inspectSelection(paths, signal, directory);
    this.saveSelection(session, records, current, signal);
    return records;
  }

  async attachGit(session: string, path: string, git: GitReference, classification: Classification, current: () => boolean, signal: AbortSignal) {
    const inspected = await this.inspect(path, true, signal, git);
    const file = { id: randomUUID(), revision: randomUUID(), path, name: gitReferenceName(git), ...inspected, git,
      mime: 'inode/directory', hash: identityHash(inspected.identity), classification, createdAt: Date.now() };
    this.saveSelection(session, [file], current, signal);
    return file;
  }

  workflowSource(kind: PickerKind, locale: 'en' | 'zh-TW', signal: AbortSignal) {
    return this.choose(kind, locale, signal, async ([selected]) => {
      if (!selected) return;
      const path = absolutePath(selected);
      const inspected = await this.inspect(path, kind === 'folder', signal);
      signal.throwIfAborted();
      return { id: randomUUID(), revision: randomUUID(), path, name: basename(path), ...inspected,
        mime: inspected.directory ? 'inode/directory' : referenceType(path), hash: identityHash(inspected.identity),
        classification: 'unclassified', createdAt: Date.now() } satisfies LocalReference;
    });
  }

  get(session: string, id: string) { return this.ledger.get(session, id); }

  async isCurrentFolder(session: string, file: LocalReference, signal: AbortSignal) {
    if (!file.directory || this.get(session, file.id)?.revision !== file.revision) return false;
    const { identity } = await this.inspect(file.path, true, signal, file.git);
    return JSON.stringify(identity) === JSON.stringify(file.identity);
  }

  list(session: string, includeRevoked = false) { return this.ledger.list(session, includeRevoked); }

  /** Whether a path lies in or contains a location labelled confidential. The label is shown, never enforced. */
  confidential(path: string, selection?: LocalReference) {
    return this.ledger.protectedLocations().some((file) => covers(file, path) ||
      selection && (covers(selection, file.path) || Boolean(selection.git && file.git?.url === selection.git.url)));
  }

  // The helper release callback is synchronous. Use the same pinned Windows reader at admission and release.
  externalSelection(file: LocalReference, maxBytes: number, maxFileBytes: number, maxFiles: number,
    filter?: ReferenceSelectionFilter): ExternalSelection {
    const unavailable = { error: 'reference-unavailable' } as const;
    if (process.platform !== 'win32') return unavailable;
    const result = spawnSync(process.env.OEP_PYTHON || 'python',
      ['-I', '-B', atRepo('workers/files/windows_reference.py')], {
        input: JSON.stringify({ path: file.path, protected: this.protection(file.path, file.git), action: 'external', expected: file.identity,
        directory: file.directory, maxBytes, maxFileBytes, maxFiles, filter }),
        encoding: 'utf8', windowsHide: true, timeout: 12_000, maxBuffer: Math.ceil(maxBytes / 3) * 4 + 2 * 1024 * 1024,
        env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH },
      });
    if (result.status !== 0) return unavailable;
    let selection: ExternalSelection;
    try { selection = JSON.parse(result.stdout) as ExternalSelection; }
    catch { return unavailable; }
    if ('files' in selection && file.directory && selection.files.some(({ path, identity }) => {
      const approved = this.ledger.member(file.id, path.toLowerCase());
      return approved && JSON.stringify(approved) !== JSON.stringify(identity);
    })) return { error: 'reference-changed' };
    return selection;
  }

  async reconfirm(session: string, file: LocalReference, current: () => boolean) {
    const { identity } = await this.inspect(file.path, file.directory, undefined, file.git);
    if (!current()) throw failure('session-not-found', 404);
    const updated = { ...file, revision: randomUUID(), identity, hash: identityHash(identity),
      classification: file.classification === 'public' ? 'unclassified' as const : file.classification };
    if (!this.ledger.replace(session, file, updated, 'reconfirm')) throw failure('reference-changed', 409);
    return updated;
  }

  classify(session: string, file: LocalReference, classification: Classification) {
    const updated = { ...file, revision: randomUUID(), classification };
    if (!this.ledger.replace(session, file, updated, 'classify')) throw failure('reference-changed', 409);
    return updated;
  }

  remove(session: string, file: LocalReference) {
    if (!this.ledger.revoke(session, file)) throw failure('reference-changed', 409);
  }

  async openExplorer(session: string, file: LocalReference) {
    const { identity } = await this.inspect(file.path, file.directory, undefined, file.git);
    const windows = process.env.SystemRoot;
    if (!windows || JSON.stringify(identity) !== JSON.stringify(file.identity) ||
        !this.ledger.recordAccess(session, file, 'open')) throw failure('reference-changed', 409);
    // Explorer parses /select from the raw Windows command line. The pinned path cannot contain a quote.
    const location = '"' + file.path + '"';
    const child = spawn(join(windows, 'explorer.exe'), [file.directory ? location : '/select,' + location],
      { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', env: { SystemRoot: windows, WINDIR: windows } });
    await new Promise<void>((resolve, reject) => {
      child.once('error', () => reject(failure('reference-unavailable', 503)));
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  }

  async read(session: string, file: LocalReference, args: ReferenceReadArgs, signal?: AbortSignal) {
    if (this.get(session, file.id)?.revision !== file.revision) throw failure('reference-changed', 409);
    if ((!file.directory && (args.path || args.list)) || (file.directory && !args.list && !args.path)) throw failure('reference-format');
    const memberKey = args.path?.toLowerCase();
    const type = args.path ? referenceType(args.path) : file.mime;
    const mode = type === 'application/pdf' ? 'pdf' : type.endsWith('spreadsheetml.sheet') ? 'xlsx' :
      type === 'text/csv' ? 'csv' : type === 'application/json' ? 'json' : type.startsWith('text/') ? 'text' : 'unsupported';
    const result = await this.worker(file.path, { action: args.list ? 'list' : 'read', expected: file.identity,
      protected: this.protection(file.path, file.git),
      directory: file.directory, child: args.path, member: memberKey && this.ledger.member(file.id, memberKey),
      cursor: args.after ?? '', mode, offset: args.offset ?? 0, length: args.length ?? rangeLimit, page: args.page ?? 1 }, signal);
    if ('error' in result) throw workerFailure(result.error);
    if (!('result' in result)) throw failure('reference-unavailable');
    if ('error' in result.result) throw workerFailure(result.result.error);
    signal?.throwIfAborted();
    const hash = identityHash(result.member);
    const member = memberKey ? { key: memberKey, identity: result.member, hash } : undefined;
    if (!this.ledger.recordAccess(session, file, args.list ? 'list' : 'read', member, result.result.chunkSha256)) {
      throw failure('reference-changed', 409);
    }
    return { reference: file.id, name: args.path ?? file.name, identityHash: hash, ...result.result };
  }

  async readSelectedFile(file: LocalReference, signal: AbortSignal, limit = maxUpload) {
    if (file.directory) throw failure('reference-format');
    if (!file.identity.size || file.identity.size > limit) throw failure('reference-range');
    const reply = await this.worker(file.path, { action: 'document', expected: file.identity, directory: false }, signal,
      Math.ceil(file.identity.size / 3) * 4 + 4096);
    if ('error' in reply) throw workerFailure(reply.error);
    if (!('result' in reply)) throw failure('reference-unavailable');
    const { result } = reply;
    if ('error' in result) throw workerFailure(result.error);
    signal.throwIfAborted();
    if (!result.base64 || !result.chunkSha256) throw failure('reference-unavailable');
    const bytes = Buffer.from(result.base64, 'base64');
    if (bytes.length !== file.identity.size) throw failure('reference-changed', 409);
    return { bytes, hash: result.chunkSha256 };
  }

  async readDocument(session: string, file: LocalReference, signal: AbortSignal) {
    if (!/\.(?:pdf|html?)$/i.test(file.name)) throw failure('reference-format');
    const { bytes, hash } = await this.readSelectedFile(file, signal);
    if (!this.ledger.recordAccess(session, file, 'read', undefined, hash)) throw failure('reference-changed', 409);
    return bytes;
  }

  /** A selected Office file for the slide and page view, up to the project preview limit. */
  async readOffice(session: string, file: LocalReference, signal: AbortSignal) {
    if (!officePreviewKind(file.name)) throw failure('reference-format');
    const { bytes, hash } = await this.readSelectedFile(file, signal, previewLimits().maxBytes);
    if (!this.ledger.recordAccess(session, file, 'read', undefined, hash)) throw failure('reference-changed', 409);
    return bytes;
  }
}

export function publicReference(file: LocalReference, workspaceClassification?: Classification, confidential = false) {
  return { id: file.id, revision: file.revision, kind: 'reference', folder: file.directory, name: file.name, location: file.path, mime: file.mime,
    bytes: file.identity.size ?? 0, modifiedAt: file.identity.modified ? filetimeToMs(file.identity.modified) : null,
    createdAt: file.createdAt, hash: file.hash, ownClassification: file.classification, ...(file.git && { git: file.git }),
    classification: confidential || workspaceClassification === 'confidential' ? 'confidential' : file.classification };
}
