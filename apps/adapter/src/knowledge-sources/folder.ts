import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { editionFileLimit, editionFilePath, reconstructEdition } from '../../../../packages/knowledge/src/git/edition.ts';
import { portableLimit, readPortable } from '../../../../packages/knowledge/src/portable.ts';
import { sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { processCreated, recordedProcess } from '../runs/process-identity.ts';
import { batchWorkspaceChecks, sameFileMetadata, WorkspacePathError, type OpenFile } from '../runs/workspace.ts';

export class SourceError extends Error {
  readonly issue: string;
  readonly file?: string;

  constructor(issue: string, file?: string) {
    super(issue);
    this.issue = issue;
    this.file = file;
  }
}

const generationId = /^[a-f0-9-]{36}$/;
export const retainedFolderGenerations = 3;
const lockOwner = /^owner-(\d+)-(\d+)-[a-f0-9-]{36}-([a-f0-9]+)(?:-([a-f0-9]+))?$/;
const lockHost = Buffer.from(hostname().toLowerCase()).toString('hex');
const foreignLockStaleMs = 24 * 60 * 60 * 1000;
let ownProcessStart: Promise<string | undefined> | undefined;
const groups = new Set(['cards', 'sources', 'evidence', 'relationships']);
const conflictName = /(?:conflict|conflicted copy|衝突| \(\d+\)(?=\.|$))/iu;
const incompleteName = /\.(?:tmp|partial|download|crdownload|placeholder)$/i;
const limit = portableLimit * 2;

function sortedEntries(path: string) {
  return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

function isConflictCopy(name: string, original: string) {
  const extension = extname(original);
  if (extname(name).toLowerCase() !== extension.toLowerCase()) return false;
  const stem = basename(original, extension);
  if (!name.toLowerCase().startsWith(stem.toLowerCase())) return false;
  const suffix = basename(name, extname(name)).slice(stem.length);
  return /^(?:[ _-]+|\()/.test(suffix) && conflictName.test(suffix) ||
    /^-[A-Z0-9-]{1,15}$/.test(suffix);
}

function checkedNames(items: Dirent[], synced: boolean, canonical: readonly string[] = []) {
  const folded = new Set<string>();
  for (const { name } of items) {
    const lower = name.toLowerCase();
    if (folded.has(lower) || synced && (conflictName.test(name) || canonical.some(original => isConflictCopy(name, original)))) {
      throw new SourceError('conflict-copy', name);
    }
    if (synced && (incompleteName.test(name) || name.startsWith('~$'))) throw new SourceError('incomplete', name);
    folded.add(lower);
  }
}

export function decodeFolder(files: ReadonlyMap<string, Buffer>) {
  const manifest = files.get('manifest.json');
  if (!manifest) throw new SourceError('incomplete');
  const digest = sha256(manifest);
  const result = reconstructEdition(files, digest);
  return { ...result, digest, kbId: result.manifest.repositoryId };
}

function securePaths(paths: string[], synced: boolean) {
  const checks = new Map<string, ReturnType<typeof batchWorkspaceChecks>>();
  // Keep each batch under the existing Windows probe's input cap.
  for (let index = 0; index < paths.length; index += 128) {
    const group = paths.slice(index, index + 128);
    const check = batchWorkspaceChecks(group, undefined, synced);
    for (const path of group) {
      try { check.path(path); }
      catch (error) {
        if (synced && error instanceof WorkspacePathError) throw new SourceError('placeholder', basename(path));
        throw error;
      }
      checks.set(path, check);
    }
  }
  return (path: string) => checks.get(path)!;
}

function workingTreeEntries(root: string) {
  return sortedEntries(root).filter(({ name }) => !['.git', '.oep-write', '.oep-editions'].includes(name) &&
    !(name.startsWith('.oep-write-') && generationId.test(name.slice('.oep-write-'.length))));
}

function pointer(root: string, synced: boolean) {
  const items = workingTreeEntries(root);
  checkedNames(items, synced, ['current.json', '.oep-editions']);
  if (!items.some(({ name }) => name === 'current.json')) return;
  const path = join(root, 'current.json');
  const bytes = securePaths([path], synced)(path).file(root, 'current.json', 256).data;
  const value = JSON.parse(bytes.toString('utf8')) as { generation?: string; digest?: string };
  if (typeof value?.generation !== 'string' || !generationId.test(value.generation) ||
      typeof value.digest !== 'string' || !/^[a-f0-9]{64}$/.test(value.digest)) throw new SourceError('incomplete');
  return { generation: value.generation, digest: value.digest, bytes };
}

function inventory(root: string, synced: boolean, workingTree: boolean) {
  const entries = workingTree ? workingTreeEntries(root) : sortedEntries(root);
  checkedNames(entries, synced);
  const paths: string[] = [];
  const dirs = entries.filter(({ name }) => groups.has(name));
  const directories = dirs.map(({ name }) => join(root, name));
  const verify = securePaths(directories, synced);
  for (const item of entries) {
    if (groups.has(item.name)) {
      verify(join(root, item.name)).directory(join(root, item.name));
      const records = sortedEntries(join(root, item.name));
      checkedNames(records, synced);
      for (const record of records) {
        const name = item.name + '/' + record.name;
        if (!editionFilePath.test(name) || !record.isFile()) throw new SourceError(synced ? 'conflict-copy' : 'invalid-folder', name);
        paths.push(name);
      }
    } else {
      if (item.name !== 'manifest.json' && !editionFilePath.test(item.name) || !item.isFile()) {
        throw new SourceError(synced ? 'conflict-copy' : 'invalid-folder', item.name);
      }
      paths.push(item.name);
    }
    if (paths.length > editionFileLimit) throw new SourceError('invalid-folder');
  }
  return paths;
}

export function readFolder(root: string, synced = false) {
  securePaths([root], synced)(root).directory(root);
  const before = pointer(root, synced);
  if (before && synced) {
    const generations = join(root, '.oep-editions');
    securePaths([generations], synced)(generations).directory(generations);
    checkedNames(sortedEntries(generations), synced, [before.generation]);
  }
  const path = before ? join(root, '.oep-editions', before.generation) : root;
  securePaths([path], synced)(path).directory(path);
  const names = inventory(path, synced, !before);
  const paths = names.map(name => join(path, name));
  const verify = securePaths(paths, synced);
  const files = new Map<string, Buffer>();
  const identities: OpenFile['identity'][] = [];
  let size = 0;
  for (const name of names) {
    const check = verify(join(path, name));
    const entry = check.file(path, name, limit - size);
    files.set(name, entry.data);
    identities.push(entry.identity);
    size += entry.data.length;
  }
  const after = pointer(root, synced);
  const recheck = securePaths(paths, synced);
  if (before?.generation !== after?.generation || before?.digest !== after?.digest ||
      JSON.stringify(inventory(path, synced, !before)) !== JSON.stringify(names) ||
      paths.some((file, index) => !sameFileMetadata(recheck(file).metadata(file), identities[index]))) throw new SourceError('changed');
  const result = decodeFolder(files);
  if (before && result.digest !== before.digest) throw new SourceError('incomplete');
  return result;
}

export function readPackage(path: string, synced = false) {
  const root = dirname(path);
  if (synced) {
    securePaths([root], true)(root).directory(root);
    const selected = basename(path);
    const entries = sortedEntries(root);
    const aliases = entries.filter(({ name }) => name.toLowerCase() === selected.toLowerCase());
    const conflict = aliases.length > 1 ? aliases.find(({ name }) => name !== selected) : entries.find(({ name }) => isConflictCopy(name, selected));
    if (conflict) throw new SourceError('conflict-copy', conflict.name);
  }
  const data = securePaths([path], synced)(path).file(root, basename(path), portableLimit, 'project-preview').data;
  const { snapshot } = readPortable(data);
  return { portable: data, snapshot, kbId: snapshot.vault.id, digest: sha256(data) };
}

export function observedFolder(root: string) {
  securePaths([root], false)(root).directory(root);
  const items = workingTreeEntries(root);
  return items.length ? readFolder(root).digest : undefined;
}

async function acquireLock(root: string) {
  const created = await (ownProcessStart ??= processCreated(process.pid).catch(error => {
    ownProcessStart = undefined;
    throw error;
  }));
  if (!created) throw new SourceError('changed');
  const id = randomUUID();
  const owner = `owner-${process.pid}-${Date.now()}-${id}-${Buffer.from(created).toString('hex')}-${lockHost}`;
  const lock = join(root, '.oep-write');
  const prepared = join(root, '.oep-write-' + id);
  mkdirSync(prepared);
  try {
    writeFileSync(join(prepared, owner), '', { flag: 'wx' });
    try { renameSync(prepared, lock); }
    catch (error) {
      if (!existsSync(lock)) throw error;
      const info = securePaths([lock], false)(lock).directory(lock);
      const entries = sortedEntries(lock);
      const owners = entries.filter(({ name }) => lockOwner.test(name));
      if (owners.length > 1) throw new SourceError('changed');
      const [previous] = owners;
      if (previous) {
        const [, pid, timestamp, token, host] = lockOwner.exec(previous.name)!;
        if (!previous.isFile()) throw new SourceError('changed');
        const stale = host === lockHost ?
          await recordedProcess({ pid: Number(pid), created: Buffer.from(token, 'hex').toString() }) === 'gone' :
          Date.now() - Number(timestamp) >= foreignLockStaleMs;
        if (!stale) throw new SourceError('changed');
        // Claim the previous owner's exact entry. A competing recovery cannot match the replacement name.
        try { renameSync(join(lock, previous.name), join(lock, owner)); }
        catch { throw new SourceError('changed'); }
      } else {
        // Older locks may have no owner. Give them the same grace period as a lock on another host.
        if (entries.some(entry => entry.name !== 'current.json' || !entry.isFile()) || Date.now() - Number(info.mtimeMs) < foreignLockStaleMs) {
          throw new SourceError('changed');
        }
        try { rmSync(join(lock, 'current.json'), { force: true }); rmdirSync(lock); renameSync(prepared, lock); }
        catch { throw new SourceError('changed'); }
      }
    }
    return { lock, owner };
  } finally { rmSync(prepared, { recursive: true, force: true }); }
}

function pruneGenerations(generations: string, current: string) {
  const directories = sortedEntries(generations).filter(entry => entry.name !== current && entry.isDirectory());
  const old = directories.filter(({ name }) => generationId.test(name))
    .map(({ name }) => ({ name, created: lstatSync(join(generations, name), { throwIfNoEntry: false })?.birthtimeMs ?? 0 }))
    .sort((a, b) => b.created - a.created || b.name.localeCompare(a.name, 'en'));
  const abandoned = directories.filter(({ name }) => name.startsWith('pending-') && generationId.test(name.slice(8)));
  for (const { name } of [...old.slice(retainedFolderGenerations - 1), ...abandoned]) {
    const path = join(generations, name);
    try {
      securePaths([path], false)(path).directory(path);
      rmSync(path, { recursive: true, force: true });
    }
    catch { /* A sync client may have the old edition open. Retry pruning on a later save. */ }
  }
}

export async function stageFolder(root: string, files: ReadonlyMap<string, Buffer>, expected?: string) {
  securePaths([root], false)(root).directory(root);
  const { digest } = decodeFolder(files);
  const generations = join(root, '.oep-editions');
  const { lock, owner } = await acquireLock(root);
  const next = join(lock, 'current.json');
  try {
    const current = observedFolder(root);
    if (current === digest) {
      const previous = pointer(root, false);
      if (previous) {
        securePaths([generations], false)(generations).directory(generations);
        pruneGenerations(generations, previous.generation);
      }
      return digest;
    }
    if (current !== expected) throw new SourceError('changed');
    mkdirSync(generations, { recursive: true });
    securePaths([generations], false)(generations).directory(generations);
    const generation = randomUUID();
    const stage = join(generations, 'pending-' + generation);
    const edition = join(generations, generation);
    mkdirSync(stage);
    let staged = stage;
    try {
      writeEdition(stage, files);
      renameSync(stage, edition);
      staged = edition;
      rmSync(next, { force: true });
      writeFileSync(next, JSON.stringify({ generation, digest }), { flag: 'wx' });
      renameSync(next, join(root, 'current.json'));
    } catch (error) {
      rmSync(staged, { recursive: true, force: true });
      throw error;
    }
    pruneGenerations(generations, generation);
    return digest;
  } finally {
    rmSync(next, { force: true });
    rmSync(join(lock, owner));
    try { rmdirSync(lock); } catch { /* Preserve any files a sync client put in the lock directory. */ }
  }
}

export function writeEdition(root: string, files: ReadonlyMap<string, Buffer>) {
  for (const [name, data] of files) {
    if (name !== 'manifest.json' && !editionFilePath.test(name)) throw new SourceError('invalid-folder');
    const path = join(root, name);
    if (dirname(path) !== root && !existsSync(dirname(path))) mkdirSync(dirname(path));
    writeFileSync(path, data, { flag: 'wx' });
  }
}
