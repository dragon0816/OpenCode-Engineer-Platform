import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { editionFileLimit, editionFilePath, reconstructEdition } from '../../../../packages/knowledge/src/git/edition.ts';
import { portableLimit, readPortable } from '../../../../packages/knowledge/src/portable.ts';
import { sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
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
const groups = new Set(['cards', 'sources', 'evidence', 'relationships']);
const conflictName = /(?:conflict|conflicted copy|衝突| \(\d+\)(?=\.|$))/iu;
const incompleteName = /\.(?:tmp|partial|download|crdownload|placeholder)$/i;
const limit = portableLimit * 2;

function sortedEntries(path: string) {
  return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

function checkedNames(items: Dirent[], synced: boolean) {
  const folded = new Set<string>();
  for (const { name } of items) {
    const lower = name.toLowerCase();
    if (folded.has(lower) || synced && conflictName.test(name)) throw new SourceError('conflict-copy', name);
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

function pointer(root: string, synced: boolean) {
  const items = sortedEntries(root).filter(({ name }) => name !== '.oep-write');
  checkedNames(items, synced);
  if (!items.some(({ name }) => name === 'current.json')) return;
  const path = join(root, 'current.json');
  const bytes = securePaths([path], synced)(path).file(root, 'current.json', 256).data;
  const value = JSON.parse(bytes.toString('utf8')) as { generation?: string; digest?: string };
  if (typeof value?.generation !== 'string' || !generationId.test(value.generation) ||
      typeof value.digest !== 'string' || !/^[a-f0-9]{64}$/.test(value.digest)) throw new SourceError('incomplete');
  return { generation: value.generation, digest: value.digest, bytes };
}

function inventory(root: string, synced: boolean, checkout = false) {
  const entries = sortedEntries(root);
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
      if (item.name === '.oep-write' || checkout && item.name === '.git' && item.isDirectory()) continue;
      if (item.name !== 'manifest.json' && !editionFilePath.test(item.name) || !item.isFile()) {
        throw new SourceError(synced ? 'conflict-copy' : 'invalid-folder', item.name);
      }
      paths.push(item.name);
    }
    if (paths.length > editionFileLimit) throw new SourceError('invalid-folder');
  }
  return paths;
}

export function readFolder(root: string, synced = false, checkout = false) {
  securePaths([root], synced)(root).directory(root);
  const before = pointer(root, synced);
  if (before && synced) {
    const generations = join(root, '.oep-editions');
    securePaths([generations], synced)(generations).directory(generations);
    checkedNames(sortedEntries(generations), synced);
  }
  const path = before ? join(root, '.oep-editions', before.generation) : root;
  securePaths([path], synced)(path).directory(path);
  const names = inventory(path, synced, checkout);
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
      JSON.stringify(inventory(path, synced, checkout)) !== JSON.stringify(names) ||
      paths.some((file, index) => !sameFileMetadata(recheck(file).metadata(file), identities[index]))) throw new SourceError('changed');
  const result = decodeFolder(files);
  if (before && result.digest !== before.digest) throw new SourceError('incomplete');
  return result;
}

export function readPackage(path: string, synced = false) {
  const root = dirname(path);
  if (synced) {
    securePaths([root], true)(root).directory(root);
    checkedNames(sortedEntries(root), true);
  }
  const data = securePaths([path], synced)(path).file(root, basename(path), portableLimit, 'project-preview').data;
  const { snapshot } = readPortable(data);
  return { portable: data, snapshot, kbId: snapshot.vault.id, digest: sha256(data) };
}

export function observedFolder(root: string) {
  securePaths([root], false)(root).directory(root);
  const items = sortedEntries(root).filter(({ name }) => name !== '.oep-write' && name !== '.oep-editions');
  return items.length ? readFolder(root).digest : undefined;
}

export function stageFolder(root: string, files: ReadonlyMap<string, Buffer>, expected?: string) {
  securePaths([root], false)(root).directory(root);
  const { digest } = decodeFolder(files);
  const generations = join(root, '.oep-editions');
  if (!existsSync(generations)) mkdirSync(generations);
  securePaths([generations], false)(generations).directory(generations);
  const generation = randomUUID();
  const stage = join(generations, generation);
  mkdirSync(stage);
  writeEdition(stage, files);
  const lock = join(root, '.oep-write');
  try { mkdirSync(lock); } catch { throw new SourceError('changed'); }
  try {
    const current = observedFolder(root);
    if (current === digest) return digest;
    if (current !== expected) throw new SourceError('changed');
    const next = join(lock, 'current.json');
    writeFileSync(next, JSON.stringify({ generation, digest }), { flag: 'wx' });
    renameSync(next, join(root, 'current.json'));
    return digest;
  } finally {
    // The immutable edition remains staged if the pointer could not be replaced.
    if (existsSync(join(lock, 'current.json'))) unlinkSync(join(lock, 'current.json'));
    rmdirSync(lock);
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
