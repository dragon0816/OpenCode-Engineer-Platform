import { editionFileLimit, editionFilePath, GitEditionError } from '../../../../packages/knowledge/src/git/edition.ts';
import { portableLimit } from '../../../../packages/knowledge/src/portable.ts';
import type { GitRunner } from './git.ts';

const objectId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const treeBytesLimit = portableLimit * 2;

export const isObjectId = (value: unknown): value is string => typeof value === 'string' && objectId.test(value);

/** Path and size rules for a tree that is not an edition, such as a companion attachment bundle. */
export type TreeRules = { accept(path: string): boolean; fileLimit?(path: string): number; totalLimit?: number; entryLimit?: number };

/**
 * Reads the exact regular blobs of a commit tree. Only known file paths, regular non-executable
 * files and bounded sizes are accepted; symlinks, submodules and unexpected entries fail closed.
 */
export async function readTree(git: GitRunner, gitDir: string, commit: string, signal?: AbortSignal, managed = false,
  rules?: TreeRules) {
  if (!isObjectId(commit)) throw new GitEditionError('knowledge-git-invalid', 'commit');
  const listing = (await git.run(['ls-tree', '-r', '-l', '-z', '--full-tree', commit], { gitDir, signal })).toString('utf8');
  const entries: { path: string; oid: string; size: number }[] = [];
  let total = 0;
  for (const item of listing.split('\0')) {
    if (!item) continue;
    const match = /^(\d{6}) (\w+) ([a-f0-9]{40}(?:[a-f0-9]{24})?) +(\d+|-)\t(.+)$/s.exec(item);
    // An edition tree accepts only edition paths. A companion attachment bundle passes its own rules.
    const known = (path: string) => rules ? rules.accept(path) :
      path === 'manifest.json' || editionFilePath.test(path) || managed && path === 'schemas/default.json';
    if (!match || match[1] !== '100644' || match[2] !== 'blob' || !known(match[5])) {
      throw new GitEditionError('knowledge-git-invalid', 'tree entry');
    }
    const size = Number(match[4]);
    total += size;
    // Sizes come from the listing, so an oversized tree is refused before any blob is read into memory.
    if (!Number.isSafeInteger(size) || entries.length >= (rules?.entryLimit ?? editionFileLimit) || total > (rules?.totalLimit ?? treeBytesLimit) ||
        rules?.fileLimit && size > rules.fileLimit(match[5])) {
      throw new GitEditionError('knowledge-git-invalid', 'tree size');
    }
    entries.push({ path: match[5], oid: match[3], size });
  }
  const files = new Map<string, Buffer>();
  if (!entries.length) return files;
  const output = await git.run(['cat-file', '--batch'], { gitDir, signal, input: entries.map(({ oid }) => oid).join('\n') + '\n' });
  let offset = 0;
  for (const entry of entries) {
    const end = output.indexOf(0x0a, offset);
    const header = end < 0 ? '' : output.subarray(offset, end).toString('latin1');
    if (header !== `${entry.oid} blob ${entry.size}`) throw new GitEditionError('knowledge-git-invalid', 'blob');
    const data = output.subarray(end + 1, end + 1 + entry.size);
    if (data.length !== entry.size || output[end + 1 + entry.size] !== 0x0a) throw new GitEditionError('knowledge-git-invalid', 'blob');
    files.set(entry.path, Buffer.from(data));
    offset = end + 2 + entry.size;
  }
  if (offset !== output.length) throw new GitEditionError('knowledge-git-invalid', 'blob');
  return files;
}

/** Parents of a commit, used to require a single linear predecessor per release. */
export async function commitParents(git: GitRunner, gitDir: string, commit: string) {
  const line = await git.text(['rev-list', '--parents', '-n', '1', commit], { gitDir });
  const [self, ...parents] = line.split(' ');
  if (self !== commit || !parents.every(isObjectId)) throw new GitEditionError('knowledge-git-invalid', 'commit');
  return parents;
}
