// Generic Git repositories of an Application (docs/design/KNOWLEDGE_PIPELINE_APP.md §3, §6.2 `repo.*`).
// One repository per id under <data>/plugin-data/<app>/repos/<id>/, with core's record repos/<id>.oep.json next to it.
// Core runs Git through the isolated GitRunner; the Application never sees the folder. Nothing here names an app.
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync,
  rmSync, unlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reservedDevice } from '../agent-plugins/files.ts';
import { GitError, GitRunner, findGit } from '../knowledge-git/git.ts';
import { checkDirectory } from '../runs/workspace.ts';
import { PluginError, requirePlugin } from './zip.ts';

export const repositoryIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Windows device names, one set for every Application path (kbapp/card.py RESERVED_IDS mirrors it). */
const reservedName = reservedDevice;
/** Names Git reads as its own metadata or as instructions for the working tree. `.gitignore` stays allowed. */
const gitName = /^(?:\.git|\.gitmodules|\.gitattributes|git~\d+)$/i;
export const repositoryReadLimit = 128 * 1024;
const recordFormat = 'oep.repo/1';
const messageLimit = 64 * 1024;
const removeListLimit = 1024 * 1024;
const branch = 'main';

export type RepositoryRecord = { format: typeof recordFormat; id: string; title: string; about: string; created: string;
  updated: string; remote?: Record<string, unknown>;
  /** The `Kind: import` commit this OEP made with repo.apply; only it can be undone (clones and pulls never set it). */
  undoable?: string };
/** HEAD as the page sees it: `undoable` is true only for an import commit this OEP made and that is still HEAD (§3.3). */
export type RepositoryHead = { id: string; time: string; kind: string | null; undoable: boolean };
export type RepositoryView = Omit<RepositoryRecord, 'format' | 'undoable' | 'remote'> &
  { remote: Record<string, unknown> | null; head: RepositoryHead | null };
export type Identity = { name: string; email: string };

function line(value: unknown, max: number, empty = false) {
  requirePlugin(typeof value === 'string' && value.length <= max && (empty || value.trim()) &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value), 'runtime-input');
  return value.trim();
}

export function repositoryId(value: unknown) {
  requirePlugin(typeof value === 'string' && value.length >= 1 && value.length <= 64 && repositoryIdPattern.test(value) &&
    !reservedName.test(value), 'runtime-input');
  return value;
}

/**
 * A path inside a repository, as `/`-separated parts. Refuses empty, `.` and `..` parts, Windows-invalid names, reserved
 * device names, trailing dots or spaces, and every Git metadata name (`.git`, its 8.3 alias, `.gitmodules`,
 * `.gitattributes`) at any depth.
 */
export function repositoryPath(value: unknown, folder = false) {
  requirePlugin(typeof value === 'string' && value.length >= 1 && value.length <= 1024 && value.isWellFormed(), 'runtime-input');
  const text = folder && value.endsWith('/') ? value.slice(0, -1) : value;
  const parts = text.split('/');
  requirePlugin(parts.length <= 32 && parts.every(part => part && part.length <= 255 && part !== '.' && part !== '..' &&
    !/[\x00-\x1f\x7f‪-‮⁦-⁩<>:"\\|?*]|[ .]$/.test(part) && !reservedName.test(part)), 'runtime-input');
  requirePlugin(!parts.some(part => gitName.test(part)), 'runtime-forbidden');
  return parts;
}

/** Refuses a path whose existing parts below `root` include a link, junction or other reparse point. */
function plainPath(root: string, parts: readonly string[]) {
  let at = root;
  for (const part of parts) {
    at = join(at, part);
    let info;
    // A part that does not exist ends the check (nothing below it can be a link); any other failure is not hidden.
    try { info = lstatSync(at); } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code))) return at;
      throw error;
    }
    requirePlugin(!info.isSymbolicLink(), 'runtime-forbidden');
  }
  return at;
}

/** Files under a folder without following links or junctions: the plain files, and the links it skipped. */
export function walkPlain(root: string, signal?: AbortSignal) {
  const files: string[] = [];
  const skipped: string[] = [];
  const visit = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      signal?.throwIfAborted();
      const name = prefix + entry.name;
      const info = lstatSync(join(folder, entry.name));
      if (info.isSymbolicLink()) skipped.push(name);
      else if (info.isDirectory()) visit(join(folder, entry.name), name + '/');
      else if (info.isFile()) files.push(name);
      else skipped.push(name);
    }
  };
  visit(root, '');
  return { files, skipped };
}

function gitFailure(error: unknown): never {
  if (error instanceof PluginError) throw error;
  if (error instanceof GitError && error.reason === 'git-missing') throw new PluginError('git-missing');
  if (error instanceof GitError && error.reason === 'cancelled') throw new PluginError('cancelled');
  throw new PluginError('repo-failed');
}

export class AppRepositories {
  private readonly root: string;
  private readonly git: GitRunner;
  private readonly locks = new Map<string, Promise<unknown>>();
  /** Called after a repository is deleted, so the grant rows of that repository go with it (§6.4). */
  onDeleted?: (plugin: string, id: string) => void;

  constructor(root: string, options: { executable?: string | null } = {}) {
    this.root = root;
    const executable = options.executable === null ? undefined : options.executable ?? findGit();
    // An empty executable makes the runner report Git as missing (GitRunner.available).
    this.git = new GitRunner(join(root, 'app-repositories'), { executable: executable ?? '' });
  }

  get gitFound() { return this.git.available; }

  /** <data>/plugin-data/<plugin>/repos, created on demand and checked to be a plain folder. */
  folder(plugin: string) {
    let at = this.root;
    for (const part of ['plugin-data', plugin, 'repos']) {
      at = join(at, part);
      if (!existsSync(at)) mkdirSync(at);
      checkDirectory(at);
    }
    return at;
  }

  private recordPath(plugin: string, id: string) { return join(this.folder(plugin), id + '.oep.json'); }

  record(plugin: string, id: string): RepositoryRecord | undefined {
    const path = this.recordPath(plugin, repositoryId(id));
    if (!existsSync(path)) return;
    requirePlugin(!lstatSync(path).isSymbolicLink() && lstatSync(path).isFile(), 'runtime-forbidden');
    const value = JSON.parse(readFileSync(path, 'utf8')) as RepositoryRecord;
    requirePlugin(value?.format === recordFormat && value.id === id, 'repo-failed');
    return value;
  }

  writeRecord(plugin: string, record: RepositoryRecord) {
    const path = this.recordPath(plugin, record.id);
    const temporary = path + '.' + randomUUID() + '.tmp';
    writeFileSync(temporary, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, path);
  }

  /** The working folder of an existing repository, checked to be plain and to hold a plain `.git` folder. */
  directory(plugin: string, id: string) {
    repositoryId(id);
    requirePlugin(this.record(plugin, id), 'runtime-forbidden');
    const path = join(this.folder(plugin), id);
    requirePlugin(existsSync(path), 'runtime-forbidden');
    checkDirectory(path);
    const meta = lstatSync(join(path, '.git'), { throwIfNoEntry: false });
    requirePlugin(meta && meta.isDirectory() && !meta.isSymbolicLink(), 'repo-failed');
    return path;
  }

  /** Runs one change of a repository at a time; reads do not wait. */
  serialize<T>(plugin: string, id: string, work: () => Promise<T>) {
    const key = plugin + '\0' + id;
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    const settled = next.catch(() => undefined);
    this.locks.set(key, settled);
    void settled.then(() => { if (this.locks.get(key) === settled) this.locks.delete(key); });
    return next;
  }

  /** Git with the repository's own metadata folder and working tree named explicitly (no discovery upwards). */
  run(directory: string, args: readonly string[], options: { input?: string; signal?: AbortSignal } = {}) {
    requirePlugin(this.gitFound, 'git-missing');
    return this.git.run(['--work-tree', directory, '-c', 'core.quotePath=false', '-c', 'commit.gpgSign=false',
      '-c', 'core.untrackedCache=false', ...args], { gitDir: join(directory, '.git'), ...options });
  }

  async text(directory: string, args: readonly string[], options?: { input?: string; signal?: AbortSignal }) {
    return (await this.run(directory, args, options)).toString('utf8').trim();
  }

  async head(directory: string) {
    try { return await this.text(directory, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']) || null; }
    catch (error) {
      if (error instanceof GitError && error.reason !== 'git-missing' && error.reason !== 'cancelled') return null;
      return gitFailure(error);
    }
  }

  /** Tracked or untracked changes outside `.index/`, as `git status` lists them. */
  async changes(directory: string) {
    const output = await this.run(directory, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.',
      ':(exclude).index']).catch(gitFailure);
    return output.toString('utf8').split('\0').filter(Boolean);
  }

  private async expect(directory: string, expectedHead: unknown) {
    requirePlugin(expectedHead === null || typeof expectedHead === 'string' && /^[a-f\d]{40,64}$/.test(expectedHead), 'runtime-input');
    requirePlugin((await this.head(directory)) === expectedHead, 'repo-changed');
  }

  private async clean(directory: string) {
    requirePlugin((await this.changes(directory)).length === 0, 'repo-dirty');
  }

  /** The commit's id, committer time and `Kind` trailer. */
  private async commitInfo(directory: string, commit: string) {
    const [id, time, kind] = (await this.text(directory, ['log', '-1',
      '--format=%H%x00%cI%x00%(trailers:key=Kind,valueonly,separator=%x2C)', commit])).split('\0');
    return { id, time, kind: kind || null };
  }

  async view(plugin: string, record: RepositoryRecord): Promise<RepositoryView> {
    const { format: _, undoable, remote, ...rest } = record;
    let head: RepositoryHead | null = null;
    if (this.gitFound) {
      try {
        const directory = this.directory(plugin, record.id);
        const id = await this.head(directory);
        if (id) {
          const info = await this.commitInfo(directory, id);
          head = { ...info, undoable: info.kind === 'import' && undoable === id };
        }
      } catch { head = null; }
    }
    return { ...rest, remote: remote ?? null, head };
  }

  /** The repository records of one Application, sorted by id; unreadable records are left out. */
  records(plugin: string) {
    return readdirSync(this.folder(plugin)).filter(name => name.endsWith('.oep.json')).sort().flatMap(name => {
      const id = name.slice(0, -'.oep.json'.length);
      try { return repositoryIdPattern.test(id) ? [this.record(plugin, id)!] : []; } catch { return []; }
    });
  }

  async list(plugin: string) {
    const records = this.records(plugin);
    return { git: this.gitFound ? 'found' as const : 'missing' as const,
      repos: await Promise.all(records.map(record => this.view(plugin, record))) };
  }

  async create(plugin: string, params: Record<string, unknown>) {
    const id = repositoryId(params.id);
    const title = line(params.title, 200);
    const about = params.about === undefined ? '' : line(params.about, 500, true);
    requirePlugin(this.gitFound, 'git-missing');
    return this.serialize(plugin, id, async () => {
      const folder = this.folder(plugin);
      const path = join(folder, id);
      requirePlugin(!existsSync(path) && !existsSync(this.recordPath(plugin, id)), 'repo-exists');
      mkdirSync(path);
      try {
        await this.git.run(['init', '-q', '-b', branch, path]).catch(gitFailure);
        const now = new Date().toISOString();
        const record: RepositoryRecord = { format: recordFormat, id, title, about, created: now, updated: now };
        this.writeRecord(plugin, record);
        return this.view(plugin, record);
      } catch (error) {
        rmSync(path, { recursive: true, force: true });
        throw error;
      }
    });
  }

  update(plugin: string, params: Record<string, unknown>) {
    const id = repositoryId(params.id);
    return this.serialize(plugin, id, async () => {
      const record = this.record(plugin, id);
      requirePlugin(record, 'runtime-forbidden');
      const next = { ...record, ...(params.title !== undefined && { title: line(params.title, 200) }),
        ...(params.about !== undefined && { about: line(params.about, 500, true) }), updated: new Date().toISOString() };
      this.writeRecord(plugin, next);
      return this.view(plugin, next);
    });
  }

  delete(plugin: string, params: Record<string, unknown>) {
    const id = repositoryId(params.id);
    return this.serialize(plugin, id, async () => {
      requirePlugin(this.record(plugin, id), 'runtime-forbidden');
      const path = join(this.folder(plugin), id);
      if (existsSync(path)) {
        checkDirectory(path);
        rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
      unlinkSync(this.recordPath(plugin, id));
      this.onDeleted?.(plugin, id);
      return { deleted: id };
    });
  }

  /** The full path of one plain file of the repository, for the preview endpoint; `.git/` and links are refused. */
  file(plugin: string, id: string, path: string) {
    const target = plainPath(this.directory(plugin, id), repositoryPath(path));
    const info = lstatSync(target, { throwIfNoEntry: false });
    requirePlugin(info?.isFile(), 'file-not-found');
    return target;
  }

  /** One byte range of a file of the repository; `.git/` and links are refused. */
  read(plugin: string, id: string, params: Record<string, unknown>) {
    const parts = repositoryPath(params.path);
    const offset = params.offset ?? 0;
    const length = params.length ?? repositoryReadLimit;
    requirePlugin(typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 &&
      typeof length === 'number' && Number.isSafeInteger(length) && length >= 1 && length <= repositoryReadLimit, 'runtime-input');
    const path = plainPath(this.directory(plugin, id), parts);
    const info = lstatSync(path, { throwIfNoEntry: false });
    requirePlugin(info && info.isFile(), 'file-not-found');
    const fd = openSync(path, 'r');
    try {
      const opened = fstatSync(fd);
      requirePlugin(opened.isFile() && opened.ino === info.ino, 'runtime-forbidden');
      const bytes = Buffer.alloc(Math.max(0, Math.min(length, opened.size - offset)));
      let at = 0;
      while (at < bytes.length) {
        const count = readSync(fd, bytes, at, bytes.length - at, offset + at);
        if (!count) break;
        at += count;
      }
      const end = offset + at;
      return { path: parts.join('/'), offset, size: opened.size, base64: bytes.subarray(0, at).toString('base64'),
        ...(end < opened.size && { next: end }) };
    } finally { closeSync(fd); }
  }

  /**
   * Moves a job's `out/repo/` tree and the removals listed in `out/repo.remove` into the repository (§6.2 `repo.apply`).
   * With a message, commits the tracked paths and returns the new commit id; a failed commit restores the working tree
   * to HEAD. Without one, only `.index/` may change. Refused on `repo-dirty` or `repo-changed`.
   */
  apply(plugin: string, id: string, output: string, params: Record<string, unknown>, identity: Identity, signal?: AbortSignal) {
    repositoryId(id);
    const message = params.message === undefined ? undefined : params.message;
    requirePlugin(message === undefined || typeof message === 'string' && message.trim() && message.length <= messageLimit &&
      !message.includes('\0'), 'runtime-input');
    return this.serialize(plugin, id, async () => {
      const directory = this.directory(plugin, id);
      await this.expect(directory, params.expectedHead);
      await this.clean(directory);
      const source = join(output, 'repo');
      let files: string[] = [];
      if (existsSync(source)) {
        requirePlugin(!lstatSync(source).isSymbolicLink() && lstatSync(source).isDirectory(), 'runtime-forbidden');
        const walked = walkPlain(source, signal);
        requirePlugin(!walked.skipped.length, 'runtime-forbidden');
        files = walked.files;
      }
      const removeFile = join(output, 'repo.remove');
      let removals: string[] = [];
      if (existsSync(removeFile)) {
        const info = lstatSync(removeFile);
        requirePlugin(info.isFile() && !info.isSymbolicLink() && info.size <= removeListLimit, 'runtime-input');
        removals = readFileSync(removeFile, 'utf8').split(/\r?\n/).map(entry => entry.trim()).filter(Boolean);
      }
      const writes = files.map(name => ({ name, parts: repositoryPath(name) }));
      const removes = removals.map(name => ({ name, parts: repositoryPath(name, true) }));
      if (!message) {
        requirePlugin([...writes, ...removes].every(({ parts }) => parts.length > 1 && parts[0] === '.index'), 'runtime-forbidden');
      }
      requirePlugin(writes.length || removes.length || message, 'runtime-input');
      const before = await this.head(directory);
      try {
        for (const { parts } of removes) {
          signal?.throwIfAborted();
          const target = plainPath(directory, parts);
          const info = lstatSync(target, { throwIfNoEntry: false });
          if (!info) continue;
          requirePlugin(!info.isSymbolicLink(), 'runtime-forbidden');
          if (info.isDirectory()) requirePlugin(!walkPlain(target, signal).skipped.length, 'runtime-forbidden');
          rmSync(target, { recursive: true, force: true });
        }
        for (const { name, parts } of writes) {
          signal?.throwIfAborted();
          let folder = directory;
          for (const part of parts.slice(0, -1)) {
            folder = join(folder, part);
            const info = lstatSync(folder, { throwIfNoEntry: false });
            if (!info) mkdirSync(folder);
            else requirePlugin(info.isDirectory() && !info.isSymbolicLink(), 'runtime-forbidden');
          }
          const target = join(folder, parts.at(-1)!);
          const existing = lstatSync(target, { throwIfNoEntry: false });
          requirePlugin(!existing || existing.isFile() && !existing.isSymbolicLink(), 'runtime-forbidden');
          const temporary = join(folder, '.oep-' + randomUUID() + '.tmp');
          copyFileSync(join(source, ...name.split('/')), temporary);
          renameSync(temporary, target);
        }
        // Moved: once applied, the job's out/repo/ and its removal list are gone, so a later apply starts empty.
        const consume = <T>(result: T) => {
          rmSync(source, { recursive: true, force: true });
          rmSync(removeFile, { force: true });
          return result;
        };
        if (!message) return consume({ head: before });
        // `.index/` is derived data and never committed, with or without the Application's .gitignore.
        await this.run(directory, ['add', '-A', '--', '.'], { signal });
        await this.run(directory, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.index'], { signal });
        const staged = await this.run(directory, ['diff', '--cached', '--name-only', '-z'], { signal });
        if (!staged.length) return consume({ head: before, committed: false });
        await this.run(directory, ['-c', 'user.name=' + identity.name, '-c', 'user.email=' + identity.email,
          'commit', '-q', '--no-verify', '-F', '-'], { input: message, signal });
        const head = await this.head(directory);
        requirePlugin(head && head !== before, 'repo-failed');
        // Remember an import commit made here, so undo stays available for it alone (§3.3).
        const record = this.record(plugin, id);
        if (record) {
          const { undoable: _, ...rest } = record;
          const kind = (await this.commitInfo(directory, head)).kind;
          this.writeRecord(plugin, { ...rest, ...(kind === 'import' && { undoable: head }) });
        }
        return consume({ head, committed: true });
      } catch (error) {
        if (message) await this.restore(directory, before);
        return gitFailure(error);
      }
    });
  }

  /** Puts the working tree back to `head` (or to empty before the first commit), keeping `.index/`. */
  private async restore(directory: string, head: string | null) {
    try {
      if (head) await this.run(directory, ['reset', '-q', '--hard', head]);
      else await this.run(directory, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.']);
      await this.run(directory, ['clean', '-f', '-d', '-q', '-e', '.index', '--', '.']);
    } catch { /* The failure that led here is reported; a dirty tree is refused on the next change. */ }
  }

  /** Undo (§3.3): reverts HEAD, only when HEAD's `Kind` trailer is `import`; `git revert --abort` on failure. */
  revert(plugin: string, params: Record<string, unknown>, identity: Identity) {
    const id = repositoryId(params.id);
    return this.serialize(plugin, id, async () => {
      const directory = this.directory(plugin, id);
      await this.expect(directory, params.expectedHead);
      await this.clean(directory);
      const head = params.expectedHead as string | null;
      requirePlugin(head, 'repo-undo-unavailable');
      const kind = await this.text(directory, ['log', '-1', '--format=%(trailers:key=Kind,valueonly,separator=%x2C)', head])
        .catch(gitFailure);
      requirePlugin(kind === 'import' && this.record(plugin, id)?.undoable === head, 'repo-undo-unavailable');
      const subject = await this.text(directory, ['log', '-1', '--format=%s', head]).catch(gitFailure);
      try {
        await this.run(directory, ['revert', '--no-commit', head]);
        await this.run(directory, ['-c', 'user.name=' + identity.name, '-c', 'user.email=' + identity.email,
          'commit', '-q', '--no-verify', '-F', '-'],
        { input: `Revert "${subject}"\n\nThis reverts commit ${head}.\n\nRun: ${randomUUID()}\nKind: undo\n` });
      } catch (error) {
        await this.run(directory, ['revert', '--abort']).catch(() => undefined);
        await this.restore(directory, head);
        return gitFailure(error);
      }
      return { head: await this.head(directory) };
    });
  }

  /** Discards manual edits of tracked and untracked files, keeping `.index/` (§3.3). */
  discard(plugin: string, params: Record<string, unknown>) {
    const id = repositoryId(params.id);
    return this.serialize(plugin, id, async () => {
      const directory = this.directory(plugin, id);
      const head = await this.head(directory);
      await this.restore(directory, head);
      requirePlugin((await this.changes(directory)).length === 0, 'repo-failed');
      return { head };
    });
  }

  /** Copies named paths of a repository (files or folders) into `target`, skipping links; returns what it skipped. */
  stage(plugin: string, id: string, paths: readonly string[], target: string, signal?: AbortSignal) {
    const directory = this.directory(plugin, id);
    const skipped: string[] = [];
    for (const entry of paths) {
      const parts = repositoryPath(entry, true);
      const from = plainPath(directory, parts);
      const info = lstatSync(from, { throwIfNoEntry: false });
      if (!info) continue;
      requirePlugin(!info.isSymbolicLink(), 'runtime-forbidden');
      const files = info.isDirectory() ? walkPlain(from, signal) : { files: [''], skipped: [] };
      skipped.push(...files.skipped.map(name => parts.join('/') + '/' + name));
      for (const name of files.files) {
        signal?.throwIfAborted();
        const relative = name ? [...parts, ...name.split('/')] : parts;
        if (relative.some(part => gitName.test(part))) continue;
        const to = join(target, ...relative);
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(name ? join(from, ...name.split('/')) : from, to);
      }
    }
    return skipped;
  }
}
