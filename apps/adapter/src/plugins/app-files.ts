import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { checkDirectory } from '../runs/workspace.ts';
import { PluginError, requirePlugin } from './zip.ts';

/**
 * Files an Application hands to core calls by reference (design KNOWLEDGE_PIPELINE_APP §6.2): paths in one of its own
 * repositories and output handles. Neither ever carries page bytes.
 */

const segment = /^[A-Za-z0-9_][A-Za-z0-9._-]*$|^\.[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const reservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export const repoIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const outputHandlePattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;

/** A relative path inside a repository or an output: plain segments, never `.git`, `.`/`..`, Windows device names. */
export function appRelativePath(value: unknown, maximum = 512) {
  requirePlugin(typeof value === 'string' && value.length > 0 && value.length <= maximum, 'runtime-input');
  const parts = value.replace(/\/$/, '').split('/');
  requirePlugin(parts.length <= 32 && parts.every(part => segment.test(part) && part.length <= 255 && !/[. ]$/.test(part) &&
    !reservedName.test(part) && part.toLowerCase() !== '.git'), 'runtime-input');
  return parts.join('/');
}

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
 * Output handles: a folder of files core keeps for an Application between its jobs and helper runs, outside the app's
 * data folder. Handles are scoped to the Application that made them.
 */
export class OutputStore {
  private readonly root: string;
  constructor(root: string) { this.root = root; }

  private folder(plugin: string) {
    const runtime = join(this.root, 'plugins', 'runtime');
    mkdirSync(join(runtime, plugin, 'outputs'), { recursive: true });
    checkDirectory(join(runtime, plugin, 'outputs'));
    return join(runtime, plugin, 'outputs');
  }

  save(plugin: string, files: readonly { path: string; bytes: Buffer }[]) {
    const handle = randomUUID();
    const folder = join(this.folder(plugin), handle);
    mkdirSync(folder);
    for (const { path, bytes } of files) {
      const name = appRelativePath(path);
      const parts = name.split('/');
      mkdirSync(join(folder, ...parts.slice(0, -1)), { recursive: true });
      writeFileSync(join(folder, ...parts), bytes, { flag: 'wx' });
    }
    return handle;
  }

  read(plugin: string, handle: unknown) {
    requirePlugin(typeof handle === 'string' && outputHandlePattern.test(handle), 'runtime-input');
    const outputs = this.folder(plugin);
    requirePlugin(existsSync(join(outputs, handle)), 'runtime-forbidden');
    const files: { path: string; bytes: Buffer }[] = [];
    for (const entry of readdirSync(join(outputs, handle)).sort()) readTree(join(outputs, handle), entry, files);
    return files;
  }
}
