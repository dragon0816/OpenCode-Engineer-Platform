import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import type { GitCredential } from '../knowledge-git/git.ts';
import { ProjectGit, projectRepoUrl } from './project-repository.ts';
import { checkDirectory, scopedPath } from './workspace.ts';

export type GitReference = { url: string; branch: string | null };
export const gitReferenceFolder = 'attachment-git';
const maxTreeBytes = 50 * 1024 * 1024;
const maxCacheBytes = 160 * 1024 * 1024;
const maxFiles = 10_000;
const revisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sizeLimit = () => new HttpError(413, 'attachment-git-size');

export const gitReferenceKey = ({ url, branch }: GitReference) =>
  createHash('sha256').update(JSON.stringify([url, branch])).digest('hex').slice(0, 32);

export function parseGitReference(input: Record<string, unknown>): GitReference {
  const { url, branch } = input;
  const parsed = typeof url === 'string' && /^(?:https|ssh):\/\//i.test(url.trim()) && projectRepoUrl(url);
  if (!parsed || Object.keys(input).some(key => key !== 'url' && key !== 'branch')) throw new HttpError(400, 'project-git-url-invalid');
  try {
    const location = new URL(parsed);
    const user = decodeURIComponent(location.username);
    const path = decodeURIComponent(location.pathname);
    if (!/^[a-z\d._~+-]*$/i.test(user) || user.startsWith('-') || /[\x00-\x1f\x7f\\]/.test(path) ||
        path.split('/').some(part => part.startsWith('-'))) throw new Error();
  } catch { throw new HttpError(400, 'project-git-url-invalid'); }
  if (branch !== undefined && branch !== null && typeof branch !== 'string') throw new HttpError(400, 'attachment-git-branch');
  const selected = branch?.trim() || null;
  if (selected && (!selected.isWellFormed() || selected.length > 240 || selected === '@' || selected.startsWith('-') ||
      selected.includes('..') || selected.includes('@{') || /[\s\x00-\x1f\x7f~^:?*\[\\]/.test(selected) || selected.endsWith('.') ||
      selected.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock')))) {
    throw new HttpError(400, 'attachment-git-branch');
  }
  return { url: parsed, branch: selected };
}

export function gitCheckout(root: string, source: GitReference, revision: string) {
  if (!revisionPattern.test(revision)) throw new HttpError(422, 'reference-unavailable');
  return scopedPath(root, `${gitReferenceKey(source)}/${revision}`);
}

export function gitReferenceName({ url }: GitReference) {
  return basename(new URL(url).pathname.replace(/\/$/, '')).replace(/\.git$/i, '') || 'Git';
}

function checkTree(output: Buffer) {
  let count = 0;
  let bytes = 0;
  for (const row of output.toString('utf8').split('\0').filter(Boolean)) {
    const [metadata] = row.split('\t', 1);
    const size = Number(/^[0-7]{6} blob [a-f0-9]+ +([0-9]+)$/.exec(metadata)?.[1]);
    if (Number.isFinite(size)) bytes += size;
    if (++count > maxFiles || bytes > maxTreeBytes) throw sizeLimit();
  }
}

function checkCache(path: string) {
  let bytes = 0;
  let count = 0;
  const directories = [path];
  for (const folder of directories) {
    const entries = readdirSync(folder, { withFileTypes: true });
    for (const { name: entry } of entries) {
      const location = join(folder, entry);
      const stat = lstatSync(location, { throwIfNoEntry: false });
      if (!stat) continue;
      if (stat.isDirectory()) directories.push(location);
      else bytes += stat.size;
      if (++count > maxFiles * 4 || bytes > maxCacheBytes) throw sizeLimit();
    }
  }
}

export class GitReferences {
  private readonly busy = new Set<string>();
  private readonly root: string;
  private readonly git: Pick<ProjectGit, 'output'>;

  constructor(root: string, git: Pick<ProjectGit, 'output'>) {
    this.root = join(root, gitReferenceFolder);
    this.git = git;
  }

  cached(source: GitReference) {
    return Boolean(lstatSync(scopedPath(this.root, gitReferenceKey(source)), { throwIfNoEntry: false }));
  }

  async attach<T>(source: GitReference, credential: GitCredential | undefined, signal: AbortSignal,
    save: (path: string, signal: AbortSignal) => Promise<T>) {
    const key = gitReferenceKey(source);
    if (this.busy.size >= 2 || this.busy.has(key)) throw new HttpError(409, 'attachment-git-busy');
    this.busy.add(key);
    const limits = new AbortController();
    const timeout = AbortSignal.timeout(60_000);
    const operation = AbortSignal.any([signal, limits.signal, timeout]);
    const folder = scopedPath(this.root, key);
    const remote = scopedPath(folder, 'remote.git');
    let temporary: string | undefined;
    let timer: NodeJS.Timeout | undefined;
    let resetRemote = false;
    const run = (args: string[], auth?: GitCredential) => this.git.output(['-c', 'gc.auto=0', ...args], auth, operation, folder);
    try {
      mkdirSync(this.root, { recursive: true });
      checkDirectory(this.root);
      if (!lstatSync(folder, { throwIfNoEntry: false }) && readdirSync(this.root).length >= 20) throw sizeLimit();
      mkdirSync(folder, { recursive: true });
      checkDirectory(folder);
      const fetch = Boolean(lstatSync(remote, { throwIfNoEntry: false }));
      if (fetch) checkDirectory(remote);
      resetRemote = !fetch;
      timer = setInterval(() => {
        try { checkCache(folder); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') limits.abort(error); }
      }, 200);
      const branch = source.branch;
      if (fetch) await run(['-C', 'remote.git', 'fetch', '--depth=1', '--no-tags', '--no-auto-maintenance', '--', source.url,
        branch ? `refs/heads/${branch}` : 'HEAD'], credential);
      else await run(['clone', '--bare', '--depth=1', '--single-branch', '--no-tags', '--no-recurse-submodules',
        ...(branch ? ['--branch', branch] : []), '--', source.url, 'remote.git'], credential);
      const gitDir = ['--git-dir=remote.git'];
      const ref = fetch ? 'FETCH_HEAD' : branch ? `refs/heads/${branch}` : 'HEAD';
      const revision = (await run([...gitDir, 'rev-parse', '--verify', `${ref}^{commit}`])).toString().trim();
      const checkout = gitCheckout(this.root, source, revision);
      if (!lstatSync(checkout, { throwIfNoEntry: false })) {
        checkTree(await run([...gitDir, 'ls-tree', '--full-tree', '-r', '-l', '-z', revision]));
        temporary = checkout;
        mkdirSync(checkout);
        await run([...gitDir, '--work-tree=' + revision, 'checkout', revision, '--', ':/']);
      }
      checkCache(folder);
      operation.throwIfAborted();
      const result = await save(checkout, operation);
      temporary = undefined;
      resetRemote = false;
      return result;
    } catch (error) {
      if (temporary) rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
      if (resetRemote || limits.signal.aborted || error instanceof HttpError && error.detail.code === 'attachment-git-size') {
        rmSync(remote, { recursive: true, force: true, maxRetries: 3 });
      }
      if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() && !readdirSync(folder).length) rmdirSync(folder);
      if (limits.signal.aborted) throw limits.signal.reason;
      if (timeout.aborted) throw new HttpError(408, 'attachment-git-time');
      if (error instanceof HttpError && error.detail.code !== 'project-git-failed') throw error;
      throw new HttpError(502, 'attachment-git-failed');
    } finally {
      clearInterval(timer);
      this.busy.delete(key);
    }
  }

  remove<T>(source: GitReference, revoke: () => T) {
    const key = gitReferenceKey(source);
    if (this.busy.has(key)) throw new HttpError(409, 'attachment-git-busy');
    const folder = scopedPath(this.root, key);
    if (!lstatSync(folder, { throwIfNoEntry: false })) return revoke();
    checkDirectory(folder);
    const removed = scopedPath(this.root, `removed-${randomUUID()}`);
    renameSync(folder, removed);
    let result: T;
    try { result = revoke(); }
    catch (error) { renameSync(removed, folder); throw error; }
    rmSync(removed, { recursive: true, force: true, maxRetries: 3 });
    return result;
  }
}
