// Paths outside the bound project that a Gateway assistant (Main or a company agent) asks to read or write with OEP's own
// file tools (owner decision 2026-12-10). One consent card per path and kind; an allowed path holds for the rest of the
// conversation. The rules match the external helper's card (DECISIONS 2026-12-07): OEP's data folder, its install folder,
// secret-bearing names and device forms are never asked and never granted. Nothing here touches the file system before
// the owner allowed the path, so a network path is not contacted before consent.
import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isIPv6 } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { basename, dirname, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunRecord } from '../../../../packages/contracts/src/run.ts';
import { MiB } from './attachments.ts';
import { blockedExternalName, blockedExternalText } from './external-sources.ts';

export type PathAccess = 'read' | 'write';
export type OutsidePathRequest = NonNullable<RunRecord['pathRequest']>;
export type OutsidePathGrant = NonNullable<RunRecord['pathGrant']>;

/** How many folder entries one read lists; the result says when there are more. */
export const outsideFolderEntries = 500;
/** OEP's own source and program folder: the checkout in development, the install folder in a release. */
export const installRoot = win32.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));

type Interfaces = ReturnType<typeof networkInterfaces>;
/** This computer's own addresses, read from the network adapters (no DNS or network call); none when unreadable. */
function localInterfaces(): Interfaces {
  try { return networkInterfaces(); } catch { return {}; }
}

/**
 * Whether a UNC host names this computer: `localhost`, the computer name (also as the first label of a longer name,
 * which covers its domain name without a lookup), any loopback or unspecified IPv4 address in a spelling Windows accepts
 * (`127.1`, `0x7f.0.0.1`, `2130706433`), every IPv4 and IPv6 address of this computer's own network adapters (compared
 * as numbers, so `0xc0.0.2.8` is `192.0.2.8`), and IPv6 literal names. Such a path reaches OEP's own folders past the
 * drive-path exclusions, so it is refused rather than mapped back to a drive. `interfaces` is for tests.
 */
export function localUncHost(raw: string, interfaces: Interfaces = localInterfaces()) {
  const host = raw.toLowerCase().replace(/@.*$/, '').replace(/[. ]+$/, '');
  if (!host || host.endsWith('.ipv6-literal.net')) return true;
  const names = new Set(['localhost', hostname().toLowerCase(), (process.env.COMPUTERNAME ?? '').toLowerCase()].filter(Boolean));
  if (names.has(host) || names.has(host.split('.')[0])) return true;
  const addresses = Object.values(interfaces).flatMap(list => list ?? []);
  const value = ipv4Value(host);
  if (value !== undefined) {
    return Math.floor(value / 2 ** 24) === 127 || value === 0 ||
      addresses.some(({ family, address }) => family === 'IPv4' && ipv4Value(address) === value);
  }
  const value6 = ipv6Value(host);
  if (value6 === undefined) return false;
  // An IPv4-mapped address (`::ffff:127.0.0.1`) is that IPv4 address.
  if (value6 >> 32n === 0xffffn) return localUncHost(String(Number(value6 & 0xffffffffn)), interfaces);
  return (value6 <= 1n ||
    addresses.some(({ family, address }) => family === 'IPv6' && ipv6Value(address) === value6));
}

/** The 128-bit value of an IPv6 address (brackets and a `%zone` dropped), or undefined when it is not one. */
function ipv6Value(raw: string) {
  const host = raw.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!isIPv6(host)) return;
  const groups = (part: string) => part ? part.split(':').flatMap(group => {
    const v4 = group.includes('.') ? ipv4Value(group) : undefined;
    return v4 === undefined ? [parseInt(group, 16)] : [Math.floor(v4 / 65536), v4 % 65536];
  }) : [];
  const [head, tail] = host.split('::');
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const all = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  return all.length === 8 ? all.reduce((sum: bigint, group: number) => (sum << 16n) + BigInt(group), 0n) : undefined;
}

/** The 32-bit value of an IPv4 address in the forms `inet_aton` accepts (1 to 4 decimal, octal or hex parts). */
function ipv4Value(host: string) {
  const parts = host.split('.');
  if (parts.length > 4 || parts.some(part => !/^(?:0x[0-9a-f]*|\d+)$/i.test(part))) return;
  const numbers = parts.map(part => /^0x/i.test(part) ? parseInt(part.slice(2) || '0', 16) : /^0\d/.test(part) ? parseInt(part, 8) : Number(part));
  if (numbers.some(number => !Number.isFinite(number))) return;
  const last = numbers.pop()!;
  if (numbers.some(number => number > 255) || last >= 256 ** (4 - numbers.length)) return;
  return numbers.reduce((value, number, index) => value + number * 256 ** (3 - index), 0) + last;
}

/**
 * Administrative shares (`c$`, `ADMIN$`, `IPC$`) reach a whole drive or the system folder past any per-folder rule. A
 * trailing dot or space is dropped first, as Windows does (`c$.` is `c$`).
 */
const adminShare = (share: string) => /^(?:[a-z]\$|admin\$|ipc\$)$/i.test(share.replace(/[. ]+$/, ''));

/** The characters an 8.3 short name may hold (letters, digits, `! # $ % & ' ( ) - @ ^ _ \` { } ~` and non-ASCII). */
const shortChars = "[\\w!#$%&'()@^`{}~\\u0080-\\uffff-]";
const shortSpelling = new RegExp(`^${shortChars}{1,8}(?:\\.${shortChars}{1,3})?$`);

/**
 * How strictly a path part that may be an 8.3 short name is refused before consent. `strict` (the external helper's
 * card, whose grant is handed to the helper without a check of the real location at use): any part with `~<digit>`
 * whose name is ≤8 and extension ≤3 characters. `spelling` (the Gateway route, which checks the real location of every
 * use, so a short name resolves to its long name there and meets the exclusions): only a part that is a valid 8.3
 * spelling, which leaves names with a space or a character 8.3 names never hold (`my ~1.txt`, `a+b~1.txt`).
 */
export type ShortNameRule = 'strict' | 'spelling';

/**
 * A path part Windows may read as another name than the one shown: an 8.3 short name (`ENV~1`, `OEP-AD~1`) that can
 * stand for a secret-bearing or excluded long name, or a trailing dot or space that Windows drops (`.env.` is `.env`).
 */
function ambiguousPart(part: string, rule: ShortNameRule = 'strict') {
  if (part === '.' || part === '..') return false;
  if (/[. ]$/.test(part)) return true;
  if (!/~\d/.test(part)) return false;
  if (rule === 'spelling') return shortSpelling.test(part);
  const short = /^([^.]*)(?:\.([^.]*))?$/.exec(part);
  return short !== null && short[1].length <= 8 && (short[2] ?? '').length <= 3;
}

/**
 * One spelling for a requested Windows path, so that the checks against OEP's data folder and the readable paths hold:
 * `\\?\C:\x` and `\\.\C:\x` become `C:\x`, `\\?\UNC\server\share` becomes `\\server\share`. Refused (undefined): anything
 * that is not a drive or UNC path; a `:` after the drive or in a UNC path (an NTFS alternate data stream such as
 * `.env::$DATA`, which Windows opens as `.env`); a UNC path to this computer under any name, and administrative shares
 * (`c$`, `ADMIN$`, `IPC$`, also as `c$.` or `c$ `) on every host; a share name that is `.`, `..` or ends in a dot or
 * space; 8.3 short names (see `ShortNameRule`) and parts with a trailing dot or space. Shared by the external helper's
 * path card and the Gateway outside-path card, and checked again at use.
 */
export function plainWindowsPath(raw: string, shortNames: ShortNameRule = 'strict') {
  let path = raw.replaceAll('/', '\\');
  const device = /^\\\\[?.]\\(.*)$/.exec(path);
  if (device) path = /^unc\\/i.test(device[1]) ? '\\\\' + device[1].slice(4) : device[1];
  if (!/^(?:[a-z]:\\|\\\\[^\\?.])/i.test(path)) return;
  if (path.slice(2).includes(':')) return;
  const unc = path.startsWith('\\\\');
  const parts = path.slice(unc ? 2 : 3).split('\\').filter(Boolean);
  if (unc && (parts.length < 2 || localUncHost(parts[0]) || adminShare(parts[1]) || /^\.\.?$|[. ]$/.test(parts[1]))) return;
  if (parts.slice(unc ? 2 : 0).some(part => ambiguousPart(part, shortNames))) return;
  return win32.resolve(path);
}

/** One comparison key for a Windows path: NFC, lower case, no trailing separator (Windows names ignore case). */
export const pathKey = (value: string) => value.normalize('NFC').toLowerCase().replace(/[\\/]+$/, '');
const key = pathKey;
/** Whether two spellings name the same path for the grant, denial and waiting-card checks. */
export const samePath = (left: string, right: string) => key(left) === key(right);
/** Whether `path` is `parent` or lies under it (case-insensitive, either separator). */
export const insidePath = (path: string, parent: string) => key(path) === key(parent) || key(path).startsWith(key(parent) + '\\');

/**
 * The absolute path an assistant named, in one spelling, or undefined when it cannot be asked about: too long, control or
 * bidirectional formatting characters (the card could show another path than the one granted), or not a drive or UNC
 * path. A relative path is resolved against the project folder first, so `..` that leaves the project is an outside path.
 */
export function outsidePathTarget(raw: string, projectRoot?: string) {
  if (typeof raw !== 'string' || !raw || raw.length > 1024 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(raw)) return;
  const absolute = /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(raw);
  if (!absolute) {
    if (!projectRoot || /^[a-z]:/i.test(raw) || /^[\\/]/.test(raw)) return;
    return plainWindowsPath(win32.resolve(projectRoot, raw), 'spelling');
  }
  return plainWindowsPath(raw, 'spelling');
}

/** The project-relative spelling of a path inside the project, or undefined when it lies outside. */
export function projectRelative(path: string, projectRoot: string) {
  if (!insidePath(path, projectRoot)) return;
  const rest = win32.relative(projectRoot, path);
  return rest ? rest.split('\\').join('/') : undefined;
}

/**
 * Whether a path is never asked about and never granted: OEP's data folder, OEP's install folder, or a secret-bearing name
 * in any part of it. A folder above them (a drive, the user profile) may be asked; reads and writes of anything inside
 * the excluded folders stay refused there, at use.
 */
export function excludedOutsidePath(path: string, roots: readonly string[]) {
  return roots.some(root => insidePath(path, root)) || path.split('\\').some(part => blockedExternalName.test(part));
}

/**
 * Whether someone can answer a card for this turn: the owner's own desktop or Telegram turn. Scheduled and plugin-event
 * work (an agent task), delegated work and sub-agents keep refusing outside paths, because nobody is there to answer.
 */
export const outsidePathAskable = (turn: { origin: string; task: boolean; delegated: boolean }) =>
  !turn.task && !turn.delegated && (turn.origin === 'web' || turn.origin === 'channel');

/** A refusal before any card, in the order `outsidePathGate` checks them. */
export type OutsideGate = 'outside-path-unavailable' | 'project-folder-invalid' | 'outside-path-refused' | 'outside-path-project' |
  'project-write-unavailable';

/**
 * What a path outside the project gets before any card (second review 2026-12-10), or undefined when it may be asked.
 * The order keeps the answer from saying more than the caller may know:
 * 1. a turn nobody can answer (scheduled, delegated, sub-agent) gets `outside-path-unavailable` for every path;
 * 2. an assistant whose own project is a 機密專案 (or whose project changed) gets `project-folder-invalid` for every path;
 * 3. OEP's folders and secret-bearing names get `outside-path-refused`;
 * 4. the assistant's own project gets `project-write-unavailable` (write) or `outside-path-project` (read);
 * 5. a write into any other bound project gets `project-write-unavailable`, whatever its classification.
 * A read of another assistant's project is asked like any path, so its answer does not say whether a project, or a
 * 機密專案, is there; at use a 機密專案 is refused as `outside-path-refused` (`coveringGrant`'s `refused`). `folders` are
 * given as stated and resolved (`withRealRoots`).
 */
export function outsidePathGate(path: string, access: PathAccess, turn: { askable: boolean; callerConfidential: boolean },
  folders: { roots: readonly string[]; own: readonly string[]; bound: readonly string[] }): OutsideGate | undefined {
  if (!turn.askable) return 'outside-path-unavailable';
  if (turn.callerConfidential) return 'project-folder-invalid';
  if (excludedOutsidePath(path, folders.roots)) return 'outside-path-refused';
  if (folders.own.some(project => insidePath(path, project))) return access === 'write' ? 'project-write-unavailable' : 'outside-path-project';
  if (access === 'write' && folders.bound.some(project => insidePath(path, project))) return 'project-write-unavailable';
}

/** The paths this conversation holds, by kind: the union of every earlier answered card up to and including `turnId`. */
export function conversationPathGrants(turns: readonly Pick<RunRecord, 'id' | 'pathGrant'>[], turnId: string) {
  const index = turns.findIndex(({ id }) => id === turnId);
  return (index === -1 ? turns : turns.slice(0, index + 1)).flatMap(({ pathGrant }) => pathGrant ? [pathGrant] : []);
}

export class OutsidePathError extends Error {
  readonly code: 'outside-path-refused' | 'outside-path-missing' | 'outside-path-too-large' | 'outside-path-not-file' | 'outside-path-project';
  constructor(code: OutsidePathError['code']) {
    super(code);
    this.code = code;
  }
}

const realOrSelf = (path: string) => realpath(path).then(value => win32.resolve(value), () => path);

/**
 * The folders as given and as their real location (junctions and 8.3 names resolved), so a check holds for both
 * spellings. Only OEP's own folders and bound project folders are passed here, never a path an assistant named.
 */
export async function withRealRoots(roots: readonly string[]) {
  const real = await Promise.all(roots.map(realOrSelf));
  return [...new Set([...roots, ...real])];
}

/**
 * The real location of a granted path when the owner allows it, pinned on the grant: a folder that is, or later becomes,
 * a junction or link elsewhere does not move the grant with it. Undefined when the path cannot be resolved in time (it
 * does not exist yet and neither does its folder, or a network path is slow); the grant is then checked at use as before.
 */
export async function pinnedGrantLocation(path: string, timeoutMs = 5_000) {
  const stop = new AbortController();
  const timeout = delay(timeoutMs, undefined, { signal: stop.signal }).catch(() => undefined);
  try {
    return await Promise.race([realLocation(path, true).then(real => plainWindowsPath(real, 'spelling') && real, () => undefined), timeout]);
  } finally { stop.abort(); }
}

/** The real location of `path`, or of its parent folder plus its name when the path does not exist yet (a new file). */
async function realLocation(path: string, mayBeNew: boolean) {
  try { return win32.resolve(await realpath(path)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (!mayBeNew) throw new OutsidePathError('outside-path-missing');
    try { return win32.join(win32.resolve(await realpath(dirname(path))), basename(path)); }
    catch { throw new OutsidePathError('outside-path-missing'); }
  }
}

/**
 * The granted folder or file that covers `path` for `access`, checked again on the real location: a junction or link
 * inside a granted folder that points elsewhere is not covered by that grant, and a folder grant holds only inside the
 * real location pinned when it was allowed. The real location must still be a plain path (no stream, short name or
 * share to this computer), outside OEP's folders (`roots`, as given and resolved), outside the bound projects in
 * `projects` (`outside-path-project`: a project file is never read or written through this route, even under another
 * spelling) and outside the folders in `refused` (another assistant's 機密專案, answered like an OEP folder so that the
 * answer does not say a confidential project is there). The real location has long names only, so an 8.3 short name
 * that slipped past the check before consent meets the exclusions here under its long name.
 */
export async function coveringGrant(path: string, access: PathAccess, grants: readonly OutsidePathGrant[], roots: readonly string[],
  projects: readonly string[] = [], refused: readonly string[] = []) {
  if (plainWindowsPath(path, 'spelling') === undefined) throw new OutsidePathError('outside-path-refused');
  const candidates = grants.filter(grant => grant.access === access && insidePath(path, grant.path));
  if (!candidates.length) return;
  const real = await realLocation(path, access === 'write');
  if (plainWindowsPath(real, 'spelling') === undefined) throw new OutsidePathError('outside-path-refused');
  if (excludedOutsidePath(real, await withRealRoots(roots))) throw new OutsidePathError('outside-path-refused');
  if ((await withRealRoots(projects)).some(project => insidePath(real, project))) throw new OutsidePathError('outside-path-project');
  if ((await withRealRoots(refused)).some(folder => insidePath(real, folder))) throw new OutsidePathError('outside-path-refused');
  for (const grant of candidates) {
    const parent = grant.real ?? await realOrSelf(grant.path);
    if (insidePath(real, parent)) return { grant, real };
  }
}

/**
 * The real location of `path` just before it is read or written. Resolved directly: a path that cannot be resolved now
 * fails closed (`outside-path-refused`) instead of being taken as itself (second review 2026-12-10).
 */
export async function resolvedOrRefused(path: string) {
  try { return win32.resolve(await realpath(path)); }
  catch { throw new OutsidePathError('outside-path-refused'); }
}

/** The entry at `path` itself (a link is not followed), or undefined when nothing is there. */
const presentEntry = (path: string) => lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return undefined;
  throw error;
});

/**
 * Reads one granted file (up to 1 MiB) or lists one granted folder (secret-bearing names left out). `real` is opened
 * once and every check and the read use that handle, so the file cannot be swapped between check and read: it must be
 * the same entry that `real` names (same dev/ino, not a link), `real` must still resolve to itself, and a file with more
 * than one hard link is refused (a hard link inside a granted folder could be another name of an excluded file, such as
 * OEP data, a `.env` or a 機密專案 file), as writes already do. `refused` are folders listed like OEP's (another
 * assistant's 機密專案).
 */
export async function readOutsidePath(path: string, real: string, roots: readonly string[], refused: readonly string[] = []) {
  const handle = await open(real, 'r');
  try {
    const info = await handle.stat({ bigint: true });
    const now = await presentEntry(real);
    if (!now || now.isSymbolicLink() || now.ino !== info.ino || now.dev !== info.dev) throw new OutsidePathError('outside-path-not-file');
    const resolved = await resolvedOrRefused(real);
    if (!insidePath(resolved, real) || !insidePath(real, resolved)) throw new OutsidePathError('outside-path-refused');
    if (info.isDirectory()) return await listOutsideFolder(path, real, [...roots, ...refused]);
    if (!info.isFile() || info.nlink > 1n) throw new OutsidePathError('outside-path-not-file');
    if (info.size > BigInt(MiB)) throw new OutsidePathError('outside-path-too-large');
    const data = await handle.readFile();
    if (data.length > MiB) throw new OutsidePathError('outside-path-too-large');
    const sha256 = createHash('sha256').update(data).digest('hex');
    let text: string | undefined;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { /* Not UTF-8 text: returned as base64. */ }
    // Private keys and tokens are not handed to the model, as for project files.
    if (blockedExternalText.test(text ?? data.toString('latin1'))) throw new OutsidePathError('outside-path-refused');
    return { path, kind: 'file' as const, sha256, bytes: data.length, ...(text !== undefined ? { text } : { base64: data.toString('base64') }) };
  } finally { await handle.close(); }
}

/** Lists one granted folder: secret-bearing names and entries in an excluded folder left out, at most 500 names. */
async function listOutsideFolder(path: string, real: string, roots: readonly string[]) {
  const excluded = await withRealRoots(roots);
  const entries = await readdir(real, { withFileTypes: true });
  const kept = entries.filter(entry => !blockedExternalName.test(entry.name) && !excludedOutsidePath(win32.join(real, entry.name), excluded))
    .map(entry => entry.name + (entry.isDirectory() ? '/' : ''))
    .sort((left, right) => left.localeCompare(right));
  return { path, kind: 'folder' as const, entries: kept.slice(0, outsideFolderEntries),
    ...(kept.length > outsideFolderEntries && { more: kept.length - outsideFolderEntries }) };
}

/**
 * Writes UTF-8 text to one granted file: a new file in an existing folder, or a regular file that is replaced. The window
 * between the check and the write is kept small: a new file is created exclusively (`wx`, which fails on anything already
 * there, a link included); an existing file is opened without truncating, and only written after the opened file is
 * shown to be the same single-link regular file at `real` (no link, no hard link to another name) and `real` still
 * resolves to itself. Windows has no "do not follow" flag for folders on the way, so a folder swapped for a junction in
 * the instant between the last check and the open remains possible; a new file created there is left empty and refused.
 */
export async function writeOutsidePath(path: string, real: string, content: string) {
  const existing = await presentEntry(real);
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink > 1n)) throw new OutsidePathError('outside-path-not-file');
  const data = Buffer.from(content, 'utf8');
  const handle = await open(real, existing ? 'r+' : 'wx').catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? new OutsidePathError('outside-path-not-file') : error;
  });
  try {
    const opened = await handle.stat({ bigint: true });
    const now = await presentEntry(real);
    if (!now || !now.isFile() || now.isSymbolicLink() || opened.nlink > 1n || now.ino !== opened.ino || now.dev !== opened.dev ||
      existing && existing.ino !== opened.ino) throw new OutsidePathError('outside-path-not-file');
    const resolved = await resolvedOrRefused(real);
    if (!insidePath(resolved, real) || !insidePath(real, resolved)) throw new OutsidePathError('outside-path-refused');
    await handle.truncate(0);
    await handle.write(data, 0, data.length, 0);
  } finally { await handle.close(); }
  return { path, written: true as const, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'),
    ...(existing && { replaced: true as const }) };
}
