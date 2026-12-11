// Reads a Claude Code-style plugin (外掛) from a folder or a ZIP into memory, with the file-system safety limits of
// PROPOSAL_APPLICATIONS_AND_PLUGINS B.3, and writes OEP's read-only stored copy. Nothing here runs plugin code.
import { createHash } from 'node:crypto';
import { type BigIntStats, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, rmSync,
  writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { crc32 } from 'node:zlib';
import { unzipSync } from 'fflate';

export type PluginFiles = Map<string, Buffer>;
export type FileEntry = [path: string, sha256: string, bytes: number];

export const pluginLimits = {
  totalBytes: 64 * 1024 * 1024,
  files: 5000,
  markdownBytes: 1024 * 1024,
  archiveBytes: 64 * 1024 * 1024,
  pathLength: 1024,
  depth: 32,
};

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

function budget() {
  let files = 0;
  let total = 0;
  return (path: string, bytes: number) => {
    if (++files > pluginLimits.files) throw invalidPlugin(`The plugin has more than ${pluginLimits.files} files`);
    total += bytes;
    if (total > pluginLimits.totalBytes) throw invalidPlugin(`The plugin is larger than ${pluginLimits.totalBytes / 1024 / 1024} MiB`);
    if (/\.md$/i.test(path) && bytes > pluginLimits.markdownBytes) {
      throw invalidPlugin(`Markdown file is larger than ${pluginLimits.markdownBytes / 1024 / 1024} MiB: ${path}`);
    }
  };
}

const normalized = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;

/**
 * Reads one file that lstat saw as a plain file. Windows has no O_NOFOLLOW, so the open handle's identity (volume and file
 * ID) is compared with the lstat result: a file swapped for a symlink or junction in between opens another file and is
 * refused. A folder above it swapped in that window is caught by the folder check after its listing (readPluginFolder).
 */
function readPlainFile(path: string, name: string, maximum: number, seen: BigIntStats) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile()) throw invalidPlugin(`Unsupported file type: ${name}`);
    if (opened.ino !== seen.ino || opened.dev !== seen.dev) throw new AgentPluginError('source-unavailable', `File changed while it was read: ${name}`);
    if (opened.size > BigInt(maximum)) throw invalidPlugin(`The plugin is larger than ${pluginLimits.totalBytes / 1024 / 1024} MiB`);
    const data = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < data.length) {
      const read = readSync(fd, data, offset, data.length - offset, offset);
      if (!read) throw new AgentPluginError('source-unavailable', `File changed while it was read: ${name}`);
      offset += read;
    }
    return data;
  } finally { closeSync(fd); }
}

/**
 * Reads every file under a folder. Symlinks and junctions are refused wherever they point: the stored copy holds plain
 * files only, so nothing in it can lead outside the plugin root. A `.git` folder at the root is skipped.
 */
export function readPluginFolder(folder: string, options: { skipGit?: boolean } = {}): PluginFiles {
  const root = resolve(folder);
  let info;
  try { info = lstatSync(root); }
  catch { throw new AgentPluginError('source-unavailable', `Folder not found: ${folder}`); }
  if (info.isSymbolicLink()) throw invalidPlugin('The plugin folder itself is a symlink or junction. Choose the folder it points to.');
  if (!info.isDirectory()) throw new AgentPluginError('source-unavailable', `Not a folder: ${folder}`);
  const realRoot = realpathSync.native(root);
  const files: PluginFiles = new Map();
  const index = caseIndex();
  const count = budget();
  let total = 0;
  const visit = (prefix: string) => {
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
        visit(name);
        continue;
      }
      if (!stat.isFile()) throw invalidPlugin(`Unsupported file type: ${name}`);
      index(name);
      count(name, Number(stat.size));
      const data = readPlainFile(path, name, pluginLimits.totalBytes - total, stat);
      total += data.length;
      files.set(name, data);
    }
    // Checked again once the folder is read, so a folder swapped for a junction while its files were read is refused.
    checkFolder();
  };
  visit('');
  return files;
}

export type CentralRecord = { name: string; mode: number; crc: number };
const utf8Names = new TextDecoder();

/**
 * Lists ZIP entries with their Unix mode, to refuse symlink entries that the extractor would write as plain files. It reads
 * the archive exactly as fflate's unzipSync (0.8) does, so both see the same entries: the last end record within 65558
 * bytes of the end, the entry count at offset 8 (entries on this disk) and the directory offset at 16, and names decoded
 * the same way. An archive fflate would read through a ZIP64 record, or whose two entry counts differ, is refused.
 * The walk is bounded by the 16-bit entry count and the file size. Also used for Skill ZIPs and capability-file detection.
 */
export function centralDirectory(bytes: Uint8Array): CentralRecord[] {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.length < 22) throw invalidPlugin('The file is not a ZIP archive');
  let end = view.length - 22;
  while (view.readUInt32LE(end) !== 0x06054b50) {
    if (!end || view.length - end > 65558) throw invalidPlugin('The file is not a ZIP archive');
    end--;
  }
  const count = view.readUInt16LE(end + 8);
  const total = view.readUInt16LE(end + 10);
  const size = view.readUInt32LE(end + 12);
  const offset = view.readUInt32LE(end + 16);
  if ((end >= 20 && view.readUInt32LE(end - 20) === 0x07064b50) || count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw invalidPlugin('ZIP64 archives are not supported');
  }
  if (offset + size > end) throw invalidPlugin('The ZIP archive is damaged');
  const records: CentralRecord[] = [];
  let cursor = offset;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || view.readUInt32LE(cursor) !== 0x02014b50) throw invalidPlugin('The ZIP archive is damaged');
    const flags = view.readUInt16LE(cursor + 8);
    const nameLength = view.readUInt16LE(cursor + 28);
    const extra = view.readUInt16LE(cursor + 30);
    const comment = view.readUInt16LE(cursor + 32);
    const host = view.readUInt8(cursor + 5);
    const attributes = view.readUInt32LE(cursor + 38);
    const raw = view.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = flags & 0x800 ? utf8Names.decode(raw) : raw.toString('latin1');
    // Only Unix-made archives (host 3) carry a file mode in the high 16 bits.
    records.push({ name, mode: host === 3 ? attributes >>> 16 : 0, crc: view.readUInt32LE(cursor + 16) });
    cursor += 46 + nameLength + extra + comment;
  }
  for (const { name, mode } of records) {
    if ((mode & 0xf000) === 0xa000) throw invalidPlugin(`Symlinks and junctions are not supported in a plugin: ${name.replace(/\/$/, '')}`);
  }
  // Checked after the symlink scan so a crafted count still reports the symlink it hid.
  if (count !== total) throw invalidPlugin('The ZIP archive is damaged');
  return records;
}

/** Default component folders: an archive whose only top folder is one of these holds the plugin at its root. */
const componentFolders = new Set(['skills', 'commands', 'agents', 'hooks', 'output-styles', 'workflows', 'themes', 'monitors', 'bin']);
const ignoredZipEntry =(name: string) => name.startsWith('__MACOSX/') || /(?:^|\/)\.DS_Store$/.test(name);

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

/**
 * Reads a plugin ZIP (also `.plugin` from Claude's directory). The root is the folder that holds `.claude-plugin/`, else the
 * only top-level folder, else the archive root. Returns the files below the root and the folder name it suggests. A `.git`
 * folder at the root is skipped, as for a folder source.
 */
export function readPluginZip(bytes: Uint8Array, filename: string) {
  if (bytes.byteLength > pluginLimits.archiveBytes) throw invalidPlugin(`The ZIP file is larger than ${pluginLimits.archiveBytes / 1024 / 1024} MiB`);
  const records = centralDirectory(bytes);
  // The extractor keeps the last entry of a repeated name, so its checksum is the one that applies.
  const checksums = new Map(records.map(({ name, crc }) => [name, crc]));
  const listed = [...checksums.keys()].filter(name => !name.endsWith('/') && !ignoredZipEntry(name));
  // The root is chosen before extraction, without Git's own files, so the skipped .git folder is neither read nor counted.
  const root = archiveRoot(listed.filter(name => !name.split('/').slice(0, 2).includes('.git')));
  const gitFolder = (name: string) => name === root + '.git' || name.startsWith(root + '.git/');
  const count = budget();
  let declared = 0;
  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(bytes, { filter({ name, originalSize, size }) {
      if (name.endsWith('/') || ignoredZipEntry(name) || gitFolder(name)) return false;
      const problem = pathProblem(name);
      if (problem) throw invalidPlugin(problem);
      count(name, originalSize);
      declared += originalSize;
      if (originalSize > 1024 * 1024 && originalSize > Math.max(1, size) * 200) throw invalidPlugin(`Compression ratio is too high: ${name}`);
      return true;
    } });
  } catch (error) {
    if (error instanceof AgentPluginError) throw error;
    throw invalidPlugin('The ZIP archive could not be read');
  }
  const names = Object.keys(extracted);
  let actual = 0;
  for (const name of names) actual += extracted[name].byteLength;
  // A deflated entry declared smaller than its data is cut to the declared size without an error; its CRC-32 does not match.
  for (const name of names) if (crc32(extracted[name]) !== checksums.get(name)) throw invalidPlugin('The ZIP archive is damaged');
  if (actual !== declared || actual > pluginLimits.totalBytes) throw invalidPlugin('The ZIP archive is damaged');
  const index = caseIndex();
  for (const name of names) index(name);
  const files: PluginFiles = new Map();
  for (const name of names.sort()) {
    if (!name.startsWith(root)) continue;
    const { buffer, byteOffset, byteLength } = extracted[name];
    files.set(name.slice(root.length), Buffer.from(buffer, byteOffset, byteLength));
  }
  if (!files.size) throw invalidPlugin('The ZIP archive has no plugin files');
  const suggested = root ? root.slice(0, -1) : basename(filename).replace(/\.(?:zip|plugin)$/i, '');
  return { files, name: suggested };
}

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

/** One SHA-256 per file, sorted by path, and one digest for the whole set. */
export function digestFiles(files: PluginFiles) {
  const entries: FileEntry[] = [...files].map(([path, data]): FileEntry => [path, sha256(data), data.length])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { entries, digest: setDigest(entries) };
}

export const setDigest = (entries: readonly FileEntry[]) => sha256(entries.map(([path, hash]) => `${hash}  ${path}\n`).join(''));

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

/** Removes a folder that holds read-only files. Symlinks are removed, never followed. */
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
