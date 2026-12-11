// Reads a Claude Code-style plugin (外掛) from a folder or a ZIP, with the file-system safety limits of
// PROPOSAL_APPLICATIONS_AND_PLUGINS B.3, and writes OEP's read-only stored copy. Nothing here runs plugin code.
//
// A plugin may be up to 512 MiB (DECISIONS 2026-12-10: an MCP server with its data files). Installs therefore stream: a
// source is read in chunks of at most 1 MiB, each chunk is hashed and written to a staging folder at once, and only the
// files the parser reads (Markdown and small JSON) stay in memory. The long operations are generators (Work) that yield
// after every chunk, so the adapter can keep serving requests while it installs. readPluginFolder and readPluginZip still
// return every file in memory, for small plugins and the tests; they share the checks with the streaming readers.
import { createHash } from 'node:crypto';
import { type BigIntStats, chmodSync, closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
  readSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { constants as zlib, crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { Inflate } from 'fflate';

export type PluginFiles = Map<string, Buffer>;
export type FileEntry = [path: string, sha256: string, bytes: number];

const mebibyte = 1024 * 1024;

export const pluginLimits = {
  totalBytes: 512 * mebibyte,
  files: 5000,
  markdownBytes: mebibyte,
  // Every Markdown file is held in memory while the plugin is parsed and while a helper view is built.
  markdownTotalBytes: 64 * mebibyte,
  archiveBytes: 512 * mebibyte,
  pathLength: 1024,
  depth: 32,
};

export const mib = (bytes: number) => `${bytes / mebibyte} MiB`;

/** Reads, writes and hashes go in chunks of this size. */
export const chunkBytes = mebibyte;
/**
 * Files larger than this are hashed in the background at start-up, and between full checks they are compared by their
 * file-system signature (size, times, file ID) instead of their contents. Smaller files are always hashed.
 */
export const largeFileBytes = mebibyte;
/**
 * Compressed input per streaming inflate step. Deflate expands at most about 1032 times, so a crafted entry yields at most
 * ~66 MiB in one step before the declared-size check stops it; ordinary data yields a few hundred KiB.
 */
const inflateStep = 64 * 1024;
/** Entries up to this size are inflated in one native call, its output capped at the declared size. */
const nativeInflateBytes = 4 * mebibyte;
/** JSON files up to 1 MiB stay in memory for the parser, up to this total; other files are read from disk when needed. */
const jsonMemoryBytes = 16 * mebibyte;
/** The largest file the parser or a helper view reads into memory on demand. */
const readLimit = 16 * mebibyte;
/** The largest central directory (the ZIP's file list) read into memory: about 16 000 entries with long names. */
const centralLimit = 16 * mebibyte;

export type AgentPluginFailure = 'invalid' | 'not-found' | 'preview-expired' | 'source-unavailable' | 'git-missing' |
  'rollback-unavailable' | 'integrity-failed' | 'zip-required' | 'busy' | 'wrong-plugin' | 'unchanged';

/** An install or lifecycle failure. `reason` is the validator-style English text shown with the localized message. */
export class AgentPluginError extends Error {
  readonly code: AgentPluginFailure;
  readonly reason?: string;
  constructor(code: AgentPluginFailure, reason?: string) {
    super(reason ? `${code}: ${reason}` : code);
    this.code = code;
    this.reason = reason;
  }
}

export const invalidPlugin = (reason: string) => new AgentPluginError('invalid', reason);
const damaged = () => invalidPlugin('The ZIP archive is damaged');
const unreadable = () => invalidPlugin('The ZIP archive could not be read');

/** A Windows device name (CON, NUL, COM1, LPT1 …), alone or with an extension: Windows opens the device, not a file. */
export const reservedDevice = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i;

/** Returns why a relative path in a plugin cannot be stored on Windows or would leave the plugin root, or undefined. */
export function pathProblem(path: string) {
  if (!path.isWellFormed() || path.length > pluginLimits.pathLength) return `Path is too long or not valid text: ${path}`;
  const parts = path.split('/');
  if (parts.length > pluginLimits.depth) return `Path is nested too deeply: ${path}`;
  for (const part of parts) {
    if (part === '..') return `Path contains ".." which could be a path traversal attempt: ${path}`;
    if (!part || part === '.' || part.length > 255 || /[\u0000-\u001f\u007f<>:"\\|?*]/.test(part) || /[ .]$/.test(part) ||
      reservedDevice.test(part)) return `Path cannot be stored on Windows: ${path}`;
  }
}

/** Refuses two paths that differ only in letter case, or a file that is also a folder. */
function caseIndex() {
  const seen = new Map<string, { path: string; file: boolean }>();
  return (path: string) => {
    const parts = path.split('/');
    for (let length = 1; length <= parts.length; length++) {
      const prefix = parts.slice(0, length).join('/');
      const key = prefix.toLowerCase();
      const file = length === parts.length;
      const known = seen.get(key);
      if (known && (known.path !== prefix || known.file || file)) {
        throw invalidPlugin(`Duplicate path: ${known.path} and ${prefix} differ only in letter case or are both a file and a folder`);
      }
      seen.set(key, { path: prefix, file });
    }
  };
}

export const tooLarge = () => invalidPlugin(`The plugin is larger than ${mib(pluginLimits.totalBytes)}`);

function budget() {
  let files = 0;
  let total = 0;
  let markdown = 0;
  return (path: string, bytes: number) => {
    if (++files > pluginLimits.files) throw invalidPlugin(`The plugin has more than ${pluginLimits.files} files`);
    total += bytes;
    if (total > pluginLimits.totalBytes) throw tooLarge();
    if (/\.md$/i.test(path)) {
      if (bytes > pluginLimits.markdownBytes) throw invalidPlugin(`Markdown file is larger than ${mib(pluginLimits.markdownBytes)}: ${path}`);
      markdown += bytes;
      if (markdown > pluginLimits.markdownTotalBytes) {
        throw invalidPlugin(`The plugin's Markdown files are larger than ${mib(pluginLimits.markdownTotalBytes)} in total`);
      }
    }
  };
}

const normalized = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;

// Long operations --------------------------------------------------------------------------------------------------------

/** A long file operation in steps: it yields after each chunk, so a caller can keep the event loop responsive. */
export type Work<T> = Generator<void, T, void>;

/** Runs a Work to the end in one go (blocking). */
export function finish<T>(work: Work<T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/**
 * Runs a Work and lets the event loop run about every 20 ms, so other requests are served during a 512 MiB install. A
 * failed or cancelled Work is closed, which runs its clean-up.
 */
export async function finishAsync<T>(work: Work<T>, signal?: AbortSignal): Promise<T> {
  let done = false;
  try {
    let slice = Date.now();
    for (;;) {
      const step = work.next();
      if (step.done) {
        done = true;
        return step.value;
      }
      if (Date.now() - slice >= 20) {
        await new Promise(resolve => setImmediate(resolve));
        if (signal?.aborted) throw new AgentPluginError('source-unavailable', 'The operation was cancelled');
        slice = Date.now();
      }
    }
  } finally {
    if (!done) {
      try { work.return(undefined as T); } catch { /* The original error is reported. */ }
    }
  }
}

// Files read on demand ---------------------------------------------------------------------------------------------------

/** A plugin file left on disk (data, programs): read only when something needs its contents, never kept in memory. */
export class StoredFile {
  readonly file: string;
  readonly length: number;
  constructor(file: string, length: number) {
    this.file = file;
    this.length = length;
  }
  read() {
    if (this.length > readLimit) throw invalidPlugin(`File is too large to read as text: ${basename(this.file)}`);
    return readFileSync(this.file);
  }
  toString(encoding: BufferEncoding = 'utf8') { return this.read().toString(encoding); }
}

/** The files of a plugin as the parser and the helper views see them: small text in memory, the rest on disk. */
export type PluginFileSet = Map<string, Buffer | StoredFile>;
export const fileBytes = (data: Buffer | StoredFile) => data instanceof StoredFile ? data.read() : data;

/** Which files a file set keeps in memory: every Markdown file (64 MiB at most in all) and JSON up to 1 MiB, 16 MiB in all. */
export function memoryChoice() {
  let json = 0;
  return (path: string, bytes: number) => {
    if (/\.md$/i.test(path)) return true;
    if (!/\.json$/i.test(path) || bytes > mebibyte || json + bytes > jsonMemoryBytes) return false;
    json += bytes;
    return true;
  };
}

// Folders ----------------------------------------------------------------------------------------------------------------

type FolderFile = { name: string; fd: number; size: number; stat: BigIntStats };

/**
 * Opens one file that lstat saw as a plain file. Windows has no O_NOFOLLOW, so the open handle's identity (volume and file
 * ID) is compared with the lstat result: a file swapped for a symlink or junction in between opens another file and is
 * refused. A folder above it swapped in that window is caught by the folder check after its listing (walkPluginFolder).
 */
function openPlainFile(path: string, name: string, maximum: number, seen: BigIntStats) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile()) throw invalidPlugin(`Unsupported file type: ${name}`);
    if (opened.ino !== seen.ino || opened.dev !== seen.dev) throw new AgentPluginError('source-unavailable', `File changed while it was read: ${name}`);
    if (opened.size > BigInt(maximum)) throw tooLarge();
    return { fd, size: Number(opened.size) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Reads `size` bytes of an open file in chunks; `each` gets a reused buffer, so it must copy what it keeps. */
function* streamFile(fd: number, size: number, name: string, each: (chunk: Buffer) => void): Work<void> {
  const buffer = Buffer.allocUnsafe(Math.max(1, Math.min(chunkBytes, size)));
  let offset = 0;
  while (offset < size) {
    const read = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (!read) throw new AgentPluginError('source-unavailable', `File changed while it was read: ${name}`);
    each(buffer.subarray(0, read));
    offset += read;
    yield;
  }
}

/**
 * Visits every file under a folder in name order. Symlinks and junctions are refused wherever they point: the stored copy
 * holds plain files only, so nothing in it can lead outside the plugin root. A `.git` folder at the root is skipped.
 */
function* walkPluginFolder(folder: string, options: { skipGit?: boolean }, visit: (file: FolderFile) => Work<void>): Work<void> {
  const root = resolve(folder);
  let info;
  try { info = lstatSync(root); }
  catch { throw new AgentPluginError('source-unavailable', `Folder not found: ${folder}`); }
  if (info.isSymbolicLink()) throw invalidPlugin('The plugin folder itself is a symlink or junction. Choose the folder it points to.');
  if (!info.isDirectory()) throw new AgentPluginError('source-unavailable', `Not a folder: ${folder}`);
  const realRoot = realpathSync.native(root);
  const index = caseIndex();
  const count = budget();
  let total = 0;
  function* visitFolder(prefix: string): Work<void> {
    const directory = prefix ? join(root, ...prefix.split('/')) : root;
    const expected = prefix ? join(realRoot, ...prefix.split('/')) : realRoot;
    const checkFolder = () => {
      if (normalized(realpathSync.native(directory)) !== normalized(expected)) {
        throw invalidPlugin(`Symlink or junction leaves the plugin folder: ${prefix}`);
      }
    };
    checkFolder();
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      if (!prefix && entry.name === '.git' && options.skipGit !== false) continue;
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const problem = pathProblem(name);
      if (problem) throw invalidPlugin(problem);
      const path = join(directory, entry.name);
      const stat = lstatSync(path, { bigint: true });
      if (stat.isSymbolicLink()) throw invalidPlugin(`Symlinks and junctions are not supported in a plugin: ${name}`);
      if (stat.isDirectory()) {
        yield* visitFolder(name);
        continue;
      }
      if (!stat.isFile()) throw invalidPlugin(`Unsupported file type: ${name}`);
      index(name);
      count(name, Number(stat.size));
      const { fd, size } = openPlainFile(path, name, pluginLimits.totalBytes - total, stat);
      try { yield* visit({ name, fd, size, stat }); }
      finally { closeSync(fd); }
      total += size;
    }
    // Checked again once the folder is read, so a folder swapped for a junction while its files were read is refused.
    checkFolder();
  }
  yield* visitFolder('');
}

/** Reads every file under a folder into memory (small plugins and tests; installs use stageFolder). */
export function readPluginFolder(folder: string, options: { skipGit?: boolean } = {}): PluginFiles {
  const files: PluginFiles = new Map();
  finish(walkPluginFolder(folder, options, function* ({ name, fd, size }) {
    const data = Buffer.alloc(size);
    let offset = 0;
    yield* streamFile(fd, size, name, chunk => { offset += chunk.copy(data, offset); });
    files.set(name, data);
  }));
  return files;
}

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

/** One SHA-256 per file, sorted by path, and one digest for the whole set. */
export function digestFiles(files: PluginFiles) {
  const entries: FileEntry[] = [...files].map(([path, data]): FileEntry => [path, sha256(data), data.length]);
  return { entries: sortEntries(entries), digest: setDigest(entries) };
}

const sortEntries = (entries: FileEntry[]) => entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
export const setDigest = (entries: readonly FileEntry[]) =>
  sha256(sortEntries([...entries]).map(([path, hash]) => `${hash}  ${path}\n`).join(''));

/** What a file's metadata says about its contents; a write changes the size or the modification and change times. */
export const fileSignature = (stat: BigIntStats) => `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}:${stat.dev}`;

export type HashedFile = { name: string; sha256?: string; size: number; signature: string; file: string };

/**
 * Hashes every file under a folder without copying it. `skip` names files whose contents are not read now (their
 * `sha256` is left out); the caller compares or hashes them later. Also returns the file set the parser reads.
 */
export function* hashFolder(folder: string, options: { skipGit?: boolean; keepText?: boolean;
  skip?: (name: string, size: number, signature: string) => boolean } = {}): Work<{ files: HashedFile[]; set: PluginFileSet }> {
  const files: HashedFile[] = [];
  const set: PluginFileSet = new Map();
  const keep = options.keepText === false ? () => false : memoryChoice();
  const root = resolve(folder);
  yield* walkPluginFolder(folder, options, function* ({ name, fd, size, stat }) {
    const signature = fileSignature(stat);
    const file = join(root, ...name.split('/'));
    if (options.skip?.(name, size, signature)) {
      files.push({ name, size, signature, file });
      set.set(name, new StoredFile(file, size));
      return;
    }
    const hash = createHash('sha256');
    const data = keep(name, size) ? Buffer.alloc(size) : undefined;
    let offset = 0;
    yield* streamFile(fd, size, name, chunk => {
      hash.update(chunk);
      if (data) offset += chunk.copy(data, offset);
    });
    files.push({ name, sha256: hash.digest('hex'), size, signature, file });
    set.set(name, data ?? new StoredFile(file, size));
  });
  return { files, set };
}

/** Hashes one file of a stored copy, streamed, with the same symlink and handle checks as a folder walk. */
export function* hashFile(file: string, name: string): Work<{ sha256: string; size: number; signature: string }> {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile()) throw invalidPlugin(`Unsupported file type: ${name}`);
  const { fd, size } = openPlainFile(file, name, pluginLimits.totalBytes, stat);
  try {
    const hash = createHash('sha256');
    yield* streamFile(fd, size, name, chunk => { hash.update(chunk); });
    return { sha256: hash.digest('hex'), size, signature: fileSignature(stat) };
  } finally { closeSync(fd); }
}

/** The folder an export puts the files in, so 從 ZIP 安裝 finds the root and keeps the name of a plugin without a manifest. */
export const exportPrefix = (name: string) => componentFolders.has(name.toLowerCase()) ? '' : name + '/';

/** The digest of a folder's files, streamed. */
export function* digestFolder(folder: string, options: { skipGit?: boolean } = {}): Work<{ entries: FileEntry[]; digest: string; set: PluginFileSet }> {
  const { files, set } = yield* hashFolder(folder, options);
  const entries = sortEntries(files.map(({ name, sha256: hash, size }): FileEntry => [name, hash!, size]));
  return { entries, digest: setDigest(entries), set };
}

// Staged copies ----------------------------------------------------------------------------------------------------------

export type StagedPlugin = { root: string; entries: FileEntry[]; digest: string; files: PluginFileSet; signatures: Map<string, string> };

type FileWriter = { write(chunk: Uint8Array): void; close(): void; abort(): void };

/** Writes a plugin's files below `target` as they are read, hashing each one, and marks each one read-only. */
class StagedCopy {
  readonly target: string;
  readonly entries: FileEntry[] = [];
  readonly files: PluginFileSet = new Map();
  readonly signatures = new Map<string, string>();
  private readonly keep = memoryChoice();
  constructor(target: string) {
    this.target = resolve(target);
    mkdirSync(this.target, { recursive: true });
  }

  open(name: string, size: number): FileWriter {
    const file = join(this.target, ...name.split('/'));
    const location = relative(this.target, file);
    if (!location || location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) throw invalidPlugin(`Path leaves the plugin folder: ${name}`);
    mkdirSync(dirname(file), { recursive: true });
    const fd = openSync(file, 'wx');
    const hash = createHash('sha256');
    const data = this.keep(name, size) ? Buffer.alloc(size) : undefined;
    let written = 0;
    let open = true;
    return {
      write: (chunk) => {
        if (written + chunk.length > size) throw damaged();
        hash.update(chunk);
        if (data) data.set(chunk, written);
        for (let offset = 0; offset < chunk.length;) offset += writeSync(fd, chunk, offset, chunk.length - offset);
        written += chunk.length;
      },
      close: () => {
        open = false;
        closeSync(fd);
        if (written !== size) throw damaged();
        chmodSync(file, 0o444);
        this.signatures.set(name, fileSignature(lstatSync(file, { bigint: true })));
        this.entries.push([name, hash.digest('hex'), written]);
        this.files.set(name, data ?? new StoredFile(file, written));
      },
      abort: () => {
        if (!open) return;
        open = false;
        try { closeSync(fd); } catch { /* The staging folder is removed by the caller. */ }
      },
    };
  }

  result(): StagedPlugin {
    const entries = sortEntries(this.entries);
    return { root: this.target, entries, digest: setDigest(entries), files: this.files, signatures: this.signatures };
  }
}

/** Copies a plugin folder into `target` (a new staging folder), hashing as it goes. */
export function* stageFolder(folder: string, target: string, options: { skipGit?: boolean } = {}): Work<StagedPlugin> {
  const copy = new StagedCopy(target);
  yield* walkPluginFolder(folder, options, function* ({ name, fd, size }) {
    const writer = copy.open(name, size);
    try {
      yield* streamFile(fd, size, name, chunk => writer.write(chunk));
      writer.close();
    } finally { writer.abort(); }
  });
  return copy.result();
}

// ZIP archives -----------------------------------------------------------------------------------------------------------

/** Random access to a ZIP archive: a buffer (tests, small uploads) or an open file (uploads written to disk). */
export type ZipSource = { size: number; read(position: number, length: number): Buffer };

export function bufferSource(bytes: Uint8Array): ZipSource {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { size: view.length, read: (position, length) => view.subarray(position, position + length) };
}

export function fileSource(fd: number): ZipSource {
  const size = fstatSync(fd).size;
  return {
    size,
    read(position, length) {
      const buffer = Buffer.allocUnsafe(length);
      for (let offset = 0; offset < length;) {
        const read = readSync(fd, buffer, offset, length - offset, position + offset);
        if (!read) throw damaged();
        offset += read;
      }
      return buffer;
    },
  };
}

export type CentralRecord = { name: string; mode: number; crc: number; flags: number; method: number; compressed: number; size: number; offset: number };
const utf8Names = new TextDecoder();

/**
 * Lists ZIP entries with their Unix mode, to refuse symlink entries that would otherwise be written as plain files. The
 * archive is read as fflate's unzipSync (0.8) reads it, so an archive other tools list differently is refused rather
 * than read another way: the last end record within 65558 bytes of the end, the entry count at offset 8 (entries on this
 * disk) and the directory offset at 16, names decoded the same way. ZIP64 archives and entries, and archives whose two
 * entry counts differ, are refused. Also used for Skill ZIPs and capability-file detection.
 */
export function centralDirectory(source: ZipSource): CentralRecord[] {
  if (source.size < 22) throw invalidPlugin('The file is not a ZIP archive');
  const start = Math.max(0, source.size - 22 - 65558 - 20);
  const tail = source.read(start, source.size - start);
  let end = tail.length - 22;
  while (tail.readUInt32LE(end) !== 0x06054b50) {
    if (!(start + end) || source.size - (start + end) > 65558 || !end) throw invalidPlugin('The file is not a ZIP archive');
    end--;
  }
  const count = tail.readUInt16LE(end + 8);
  const total = tail.readUInt16LE(end + 10);
  const size = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if ((end >= 20 && tail.readUInt32LE(end - 20) === 0x07064b50) || count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw invalidPlugin('ZIP64 archives are not supported');
  }
  if (offset + size > start + end) throw damaged();
  if (size > centralLimit) throw invalidPlugin(`The ZIP archive's file list is larger than ${mib(centralLimit)}`);
  const central = source.read(offset, size);
  const records: CentralRecord[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== 0x02014b50) throw damaged();
    const flags = central.readUInt16LE(cursor + 8);
    const nameLength = central.readUInt16LE(cursor + 28);
    const extra = central.readUInt16LE(cursor + 30);
    const comment = central.readUInt16LE(cursor + 32);
    if (cursor + 46 + nameLength + extra + comment > central.length) throw damaged();
    const host = central.readUInt8(cursor + 5);
    const attributes = central.readUInt32LE(cursor + 38);
    const raw = central.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = flags & 0x800 ? utf8Names.decode(raw) : raw.toString('latin1');
    const record = { name, flags, method: central.readUInt16LE(cursor + 10), crc: central.readUInt32LE(cursor + 16),
      compressed: central.readUInt32LE(cursor + 20), size: central.readUInt32LE(cursor + 24), offset: central.readUInt32LE(cursor + 42),
      // Unix-made (host 3) and macOS-made (host 19, OS X Darwin) archives carry a POSIX file mode in the high 16 bits.
      mode: host === 3 || host === 19 ? attributes >>> 16 : 0 };
    if (record.compressed === 0xffffffff || record.size === 0xffffffff || record.offset === 0xffffffff) throw invalidPlugin('ZIP64 archives are not supported');
    records.push(record);
    cursor += 46 + nameLength + extra + comment;
  }
  for (const { name, mode } of records) {
    if ((mode & 0xf000) === 0xa000) throw invalidPlugin(`Symlinks and junctions are not supported in a plugin: ${name.replace(/\/$/, '')}`);
  }
  // Checked after the symlink scan so a crafted count still reports the symlink it hid.
  if (count !== total) throw damaged();
  return records;
}

/** Default component folders: an archive whose only top folder is one of these holds the plugin at its root. */
const componentFolders = new Set(['skills', 'commands', 'agents', 'hooks', 'output-styles', 'workflows', 'themes', 'monitors', 'bin']);
const ignoredZipEntry = (name: string) => name.startsWith('__MACOSX/') || /(?:^|\/)\.DS_Store$/.test(name);

/** The plugin root inside an archive: the folder that holds `.claude-plugin/`, else the only top-level folder, else the root. */
function archiveRoot(names: readonly string[]) {
  const lower = names.map(name => name.toLowerCase());
  if (lower.includes('.claude-plugin/plugin.json')) return '';
  const manifests = names.filter((_, index) => /^(?:[^/]+\/)?\.claude-plugin\/plugin\.json$/.test(lower[index]));
  if (manifests.length === 1) return manifests[0].split('/')[0] + '/';
  const tops = new Set(names.map(name => name.split('/')[0]));
  if (tops.size === 1 && names.every(name => name.includes('/')) && !componentFolders.has([...tops][0])) return [...tops][0] + '/';
  return '';
}

const discard: FileWriter = { write() {}, close() {}, abort() {} };

/**
 * Decompresses one entry in steps. The output may never exceed the size the directory declares (a ZIP bomb stops at the
 * first step past it), must reach it exactly, and must match the entry's CRC-32.
 */
function* extractEntry(source: ZipSource, record: CentralRecord, writer: FileWriter): Work<void> {
  if (record.offset + 30 > source.size) throw damaged();
  const header = source.read(record.offset, 30);
  if (header.readUInt32LE(0) !== 0x04034b50) throw damaged();
  let at = record.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  const end = at + record.compressed;
  if (end > source.size) throw damaged();
  let produced = 0;
  let crc = 0;
  const emit = (chunk: Uint8Array) => {
    produced += chunk.length;
    if (produced > record.size) throw damaged();
    crc = crc32(chunk, crc);
    writer.write(chunk);
  };
  // Small entries: one native call (about four times faster than the streaming inflater), never more than the declared size.
  if (record.method === 8 && record.size <= nativeInflateBytes && record.compressed <= record.size + 64 * 1024) {
    let output: Buffer;
    try { output = inflateRawSync(source.read(at, record.compressed), { maxOutputLength: Math.max(1, record.size) }); }
    catch { throw unreadable(); }
    emit(output);
    yield;
    if (produced !== record.size || crc !== record.crc) throw damaged();
    return;
  }
  const inflater = record.method === 8 ? new Inflate(chunk => emit(chunk)) : undefined;
  const step = inflater ? inflateStep : chunkBytes;
  try {
    do {
      const length = Math.min(step, end - at);
      const chunk = source.read(at, length);
      at += length;
      if (inflater) inflater.push(chunk, at >= end);
      else emit(chunk);
      yield;
    } while (at < end);
  } catch (error) {
    if (error instanceof AgentPluginError) throw error;
    throw unreadable();
  }
  if (produced !== record.size || crc !== record.crc) throw damaged();
}

/**
 * Reads a plugin ZIP (also `.plugin` from Claude's directory) entry by entry into `sink`. The root is the folder that holds
 * `.claude-plugin/`, else the only top-level folder, else the archive root; entries outside it are checked and dropped.
 * A `.git` folder at the root is skipped, as for a folder source. Returns the folder name the archive suggests.
 */
function* extractZip(source: ZipSource, filename: string, sink: (name: string, size: number) => FileWriter): Work<string> {
  if (source.size > pluginLimits.archiveBytes) throw invalidPlugin(`The ZIP file is larger than ${mib(pluginLimits.archiveBytes)}`);
  const records = centralDirectory(source);
  // A repeated name: the last entry applies, as with fflate's extractor; the earlier ones are still checked.
  const last = new Map(records.map(({ name }, index) => [name, index]));
  const listed = [...last.keys()].filter(name => !name.endsWith('/') && !ignoredZipEntry(name));
  // The root is chosen before extraction, without Git's own files, so the skipped .git folder is neither read nor counted.
  const root = archiveRoot(listed.filter(name => !name.split('/').slice(0, 2).includes('.git')));
  const gitFolder = (name: string) => name === root + '.git' || name.startsWith(root + '.git/');
  const count = budget();
  const chosen: number[] = [];
  records.forEach((record, index) => {
    const { name } = record;
    if (name.endsWith('/') || ignoredZipEntry(name) || gitFolder(name)) return;
    const problem = pathProblem(name);
    if (problem) throw invalidPlugin(problem);
    count(name, record.size);
    if (record.size > mebibyte && record.size > Math.max(1, record.compressed) * 200) throw invalidPlugin(`Compression ratio is too high: ${name}`);
    // Stored or deflated only; an encrypted entry would extract as noise.
    if ((record.method !== 0 && record.method !== 8) || record.flags & 1) throw unreadable();
    chosen.push(index);
  });
  // Before anything is written: two names that differ only in case would be one file on NTFS.
  const index = caseIndex();
  for (const name of new Set(chosen.map(at => records[at].name))) index(name);
  let kept = 0;
  for (const at of chosen) {
    const record = records[at];
    const wanted = last.get(record.name) === at && record.name.startsWith(root);
    const writer = wanted ? sink(record.name.slice(root.length), record.size) : discard;
    try {
      yield* extractEntry(source, record, writer);
      writer.close();
    } finally { writer.abort(); }
    if (wanted) kept++;
  }
  if (!kept) throw invalidPlugin('The ZIP archive has no plugin files');
  return root ? root.slice(0, -1) : basename(filename).replace(/\.(?:zip|plugin)$/i, '');
}

/** Reads a plugin ZIP into memory (small plugins and tests; installs use stageZip). Returns its files and suggested name. */
export function readPluginZip(bytes: Uint8Array, filename: string) {
  const extracted = new Map<string, Buffer>();
  const name = finish(extractZip(bufferSource(bytes), filename, (path, size) => {
    const data = Buffer.alloc(size);
    let offset = 0;
    return { write: (chunk) => { data.set(chunk, offset); offset += chunk.length; }, close: () => { extracted.set(path, data); }, abort() {} };
  }));
  const files: PluginFiles = new Map([...extracted].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return { files, name };
}

/** Extracts a plugin ZIP into `target` (a new staging folder), hashing each file as it is written. */
export function* stageZip(source: ZipSource, filename: string, target: string): Work<StagedPlugin & { name: string }> {
  const copy = new StagedCopy(target);
  const name = yield* extractZip(source, filename, (path, size) => copy.open(path, size));
  return { ...copy.result(), name };
}

// Export -----------------------------------------------------------------------------------------------------------------

const dosDate = (1 << 5) | 1; // 1980-01-01, the earliest DOS date: every export carries the same time.

/** Where the ZIP writer puts its bytes: a file for a plugin export, memory for a small capability package. */
type ZipSink = { position: number; write(data: Uint8Array): void; truncate(position: number): void; patch(position: number, data: Uint8Array): void };
/** Streams one entry's bytes to `each` (the last call has `last` set), checks it against its record and returns its CRC-32. */
type ZipReader = (path: string, recorded: string, bytes: number, each: (chunk: Buffer, last: boolean) => void) => Work<number>;

function fileSink(out: number): ZipSink {
  const sink: ZipSink = {
    position: 0,
    write(data) {
      for (let offset = 0; offset < data.length;) offset += writeSync(out, data, offset, data.length - offset, sink.position + offset);
      sink.position += data.length;
    },
    truncate(position) { ftruncateSync(out, position); sink.position = position; },
    patch(position, data) { writeSync(out, data, 0, data.length, position); },
  };
  return sink;
}

function memorySink() {
  let buffer = Buffer.alloc(64 * 1024);
  const sink: ZipSink & { bytes(): Buffer } = {
    position: 0,
    write(data) {
      if (sink.position + data.length > buffer.length) {
        const grown = Buffer.alloc(Math.max(buffer.length * 2, sink.position + data.length));
        buffer.copy(grown, 0, 0, sink.position);
        buffer = grown;
      }
      buffer.set(data, sink.position);
      sink.position += data.length;
    },
    truncate(position) { sink.position = position; },
    patch(position, data) { buffer.set(data, position); },
    bytes: () => Buffer.from(buffer.subarray(0, sink.position)),
  };
  return sink;
}

/**
 * The reproducible ZIP layout of every OEP export (MARKETPLACE_PACKAGES_V2_CONTRACT.md §2.1): entries sorted by path under
 * `prefix`, one fixed date, UTF-8 names, no extra fields, comments, directory entries or ZIP64, and each file deflated in
 * independent 1 MiB segments (node:zlib, level 6, or 1 above 1 MiB) or stored when deflating does not help or would look
 * like a ZIP bomb to the reader's ratio check.
 */
function* writeZip(entries: readonly FileEntry[], prefix: string, sink: ZipSink, readFile: ZipReader): Work<void> {
  const central: Buffer[] = [];
  for (const [path, recorded, bytes] of sortEntries([...entries])) {
    const name = Buffer.from(prefix + path, 'utf8');
    const offset = sink.position;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt16LE(name.length, 26);
    sink.write(header);
    sink.write(name);
    const dataStart = sink.position;
    let method = 8;
    // Level 6 for text-sized files; level 1 for data files, about 2.5 times faster for nearly the same size.
    const level = bytes > mebibyte ? 1 : 6;
    const crc = yield* readFile(path, recorded, bytes, (chunk, last) =>
      sink.write(deflateRawSync(chunk, { level, finishFlush: last ? zlib.Z_FINISH : zlib.Z_SYNC_FLUSH })));
    let compressed = sink.position - dataStart;
    if (compressed >= bytes || (bytes > mebibyte && bytes > Math.max(1, compressed) * 200)) {
      method = 0;
      sink.truncate(dataStart);
      yield* readFile(path, recorded, bytes, chunk => sink.write(chunk));
      compressed = bytes;
    }
    const fields = Buffer.alloc(16);
    fields.writeUInt16LE(method, 0);
    fields.writeUInt32LE(crc, 4);
    fields.writeUInt32LE(compressed, 8);
    fields.writeUInt32LE(bytes, 12);
    sink.patch(offset + 8, fields.subarray(0, 2));
    sink.patch(offset + 14, fields.subarray(4, 16));
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt16LE(dosDate, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(compressed, 20);
    record.writeUInt32LE(bytes, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
  }
  const start = sink.position;
  for (const part of central) sink.write(part);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(sink.position - start, 12);
  end.writeUInt32LE(start, 16);
  sink.write(end);
}

/**
 * Writes the stored copy at `root` as a ZIP at `target` that 從 ZIP 安裝 reads back to the same files and digest. Only the
 * files listed in `entries` (the plugin's own files, as recorded at install) go in, each checked against its recorded
 * SHA-256 while it is read, in the reproducible layout of writeZip.
 */
export function* writePluginZip(root: string, entries: readonly FileEntry[], prefix: string, target: string): Work<void> {
  const out = openSync(target, 'wx');
  try {
    yield* writeZip(entries, prefix, fileSink(out), function* (path, recorded, bytes, each): Work<number> {
      const file = join(root, ...path.split('/'));
      const changed = () => new AgentPluginError('integrity-failed', `The stored copy changed: ${path}`);
      // A stored file that is missing, replaced, of another type or too large is a changed stored copy, not a server error.
      let opened: { fd: number; size: number };
      try {
        const stat = lstatSync(file, { bigint: true });
        if (!stat.isFile()) throw changed();
        opened = openPlainFile(file, path, pluginLimits.totalBytes, stat);
      } catch { throw changed(); }
      const { fd, size } = opened;
      try {
        if (size !== bytes) throw changed();
        const hash = createHash('sha256');
        let crc = 0;
        let read = 0;
        try {
          yield* streamFile(fd, size, path, chunk => {
            hash.update(chunk);
            crc = crc32(chunk, crc);
            read += chunk.length;
            each(chunk, read === size);
          });
        } catch (error) {
          // Shortened while it was read. Errors writing the export (a full disk) stay what they are.
          if (error instanceof AgentPluginError && error.code === 'source-unavailable') throw changed();
          throw error;
        }
        if (!size) each(Buffer.alloc(0), true);
        if (hash.digest('hex') !== recorded) throw changed();
        return crc;
      } finally { closeSync(fd); }
    });
  } finally { closeSync(out); }
}

/**
 * The same reproducible ZIP for files already in memory (a Skill package, at most 16 MiB): `prefix` + each path, in the
 * layout of writePluginZip, so every ZIP OEP exports comes from one writer.
 */
export function zipFiles(files: ReadonlyMap<string, Uint8Array>, prefix: string): Buffer {
  const sink = memorySink();
  const entries = [...files].map(([path, data]): FileEntry => [path, sha256(data), data.length]);
  finish(writeZip(entries, prefix, sink, function* (path, _recorded, bytes, each): Work<number> {
    const data = Buffer.from(files.get(path)!);
    let crc = 0;
    for (let offset = 0; offset < bytes || offset === 0; offset += chunkBytes) {
      const chunk = data.subarray(offset, Math.min(bytes, offset + chunkBytes));
      crc = crc32(chunk, crc);
      each(chunk, offset + chunkBytes >= bytes);
      yield;
      if (!bytes) break;
    }
    return crc;
  }));
  return sink.bytes();
}

// Stored copies ----------------------------------------------------------------------------------------------------------

/** Writes the files below `target` and marks each one read-only. */
export function writeReadOnlyCopy(files: PluginFiles, target: string) {
  mkdirSync(target, { recursive: true });
  for (const [path, data] of files) {
    const file = join(target, ...path.split('/'));
    const location = relative(target, file);
    if (!location || location.startsWith('..' + sep) || location === '..') throw invalidPlugin(`Path leaves the plugin folder: ${path}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data, { flag: 'wx' });
    chmodSync(file, 0o444);
  }
}

/** Marks a stored copy read-only again, after the owner trusted files that were changed in place. */
export function markReadOnly(target: string) {
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) chmodSync(path, 0o444);
    }
  };
  visit(target);
}

/** Removes a folder that holds read-only files. Symlinks are removed, never followed. Nothing is read. */
export function removeTree(target: string) {
  let info;
  try { info = lstatSync(target); }
  catch { return; }
  if (info.isDirectory() && !info.isSymbolicLink()) {
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory() && !entry.isSymbolicLink()) visit(path);
        else if (entry.isFile()) {
          try { chmodSync(path, 0o666); } catch { /* rmSync reports a file that stays locked. */ }
        }
      }
    };
    visit(target);
  }
  rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
