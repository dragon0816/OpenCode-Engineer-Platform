import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { repositoryPath } from './repositories.ts';
import { PluginError, requirePlugin } from './zip.ts';

/**
 * Files an Application hands to core calls by reference (design KNOWLEDGE_PIPELINE_APP §6.2): paths in one of its own
 * repositories and output handles. Neither ever carries page bytes.
 */

/**
 * The name a file is staged under for a helper: the helper copy takes no name segment that starts with a dot, so a
 * leading dot becomes `dot-` (`repo/.index/text/<sha>.txt` is staged as `repo/dot-index/text/<sha>.txt`).
 */
export const helperInputName = (path: string) => path.split('/').map(part => part.startsWith('.') ? 'dot-' + part.slice(1) : part).join('/');

/** Reads `path` (a file or a folder, walked without following reparse points) below `root`. Refuses links. */
export function readTree(root: string, path: string, into: { path: string; bytes: Buffer }[], prefix = '') {
  const base = resolve(root);
  const target = join(base, ...path.split('/'));
  const location = relative(base, target);
  requirePlugin(location && !location.startsWith('..' + sep) && location !== '..', 'runtime-input');
  // Every folder between the root and the target is a plain folder.
  let current = base;
  for (const part of path.split('/')) {
    current = join(current, part);
    let stat;
    try { stat = lstatSync(current); }
    catch { throw new PluginError('runtime-input'); }
    requirePlugin(!stat.isSymbolicLink(), 'runtime-forbidden');
  }
  const realBase = realpathSync.native(base);
  const walk = (full: string, name: string) => {
    const stat = lstatSync(full);
    // No link, junction or other redirection anywhere: the real path is the path below the real root.
    requirePlugin(!stat.isSymbolicLink() &&
      realpathSync.native(full).toLowerCase() === join(realBase, relative(base, full)).toLowerCase(), 'runtime-forbidden');
    if (stat.isDirectory()) {
      for (const entry of readdirSync(full).sort()) {
        requirePlugin(entry.toLowerCase() !== '.git', 'runtime-forbidden');
        walk(join(full, entry), name + '/' + entry);
      }
    } else {
      requirePlugin(stat.isFile() && stat.nlink === 1, 'runtime-forbidden');
      into.push({ path: prefix + name, bytes: readFileSync(full) });
    }
  };
  walk(target, path);
  return into;
}

/**
 * Writes a helper's files (relative `/` paths, checked with the repository path rules: spaces and any language are
 * fine; `.`/`..`, Windows-invalid and reserved names and Git metadata names are refused) into a new plain folder.
 * Names that differ only in case would overwrite each other on Windows, so a later one gets `-2`, `-3`… before its
 * extension. Returns the paths as written. A refused path throws `runtime-input` or `runtime-forbidden`.
 */
export function writeTree(folder: string, files: readonly { path: string; bytes: Buffer }[]) {
  mkdirSync(folder, { recursive: true });
  const taken = new Map<string, 'file' | 'folder'>();
  const written: { path: string; bytes: Buffer }[] = [];
  for (const { path, bytes } of files) {
    const parts = repositoryPath(path);
    for (let depth = 1; depth < parts.length; depth++) {
      const key = parts.slice(0, depth).join('/').toLowerCase();
      requirePlugin(taken.get(key) !== 'file', 'runtime-input');
      taken.set(key, 'folder');
    }
    const name = parts[parts.length - 1];
    const dot = name.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let final = name;
    for (let count = 2; taken.has([...parts.slice(0, -1), final].join('/').toLowerCase()); count++) final = `${stem}-${count}${extension}`;
    const target = [...parts.slice(0, -1), final];
    repositoryPath(target.join('/'));
    taken.set(target.join('/').toLowerCase(), 'file');
    mkdirSync(join(folder, ...target.slice(0, -1)), { recursive: true });
    writeFileSync(join(folder, ...target), bytes, { flag: 'wx' });
    written.push({ path: target.join('/'), bytes });
  }
  return written;
}
