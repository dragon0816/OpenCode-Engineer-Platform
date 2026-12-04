import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { ModelSeat } from '../opencode/model-seat.ts';
import { memoryDiffPath, memoryJournalPath, memoryMetadataPath, projectMemoryLimits } from './project-memory-format.ts';
import { docsHistoryRoot, projectDocumentNames } from './project-document-paths.ts';
import { workspaceTask } from './workspace-task.ts';

export type MemoryBinding = { path: string; identity: string; revision: number; access: string };
const memoryWorkers = new ModelSeat(8);
const excludeWriter = new ModelSeat(1);
export const unavailable = () => new HttpError(409, 'project-memory-unavailable');

export async function memoryTransaction<T>(binding: MemoryBinding, action: (transaction: MemoryTransaction) => Promise<T>,
  signal = new AbortController().signal, hasDocsHistory = false): Promise<T> {
  return memoryWorkers.run(async () => {
    const directory = await lstat(binding.path, { bigint: true }).catch(() => undefined);
    if (!directory?.isDirectory() || [directory.dev, directory.ino, directory.birthtimeNs].join(':') !== binding.identity) throw unavailable();
    return action(new MemoryTransaction(binding, AbortSignal.any([signal, AbortSignal.timeout(projectMemoryLimits.transactionTimeout)]), hasDocsHistory));
  }, signal);
}

export class MemoryTransaction {
  private installedRoot?: string;
  private gitDeferred = false;

  private readonly binding: MemoryBinding;
  private readonly signal: AbortSignal;
  private readonly hasDocsHistory: boolean;

  constructor(binding: MemoryBinding, signal: AbortSignal, hasDocsHistory: boolean) {
    this.binding = binding;
    this.signal = signal;
    this.hasDocsHistory = hasDocsHistory;
  }

  async file(path: string, request: object) {
    try {
      const result = await workspaceTask('projectMemoryFile', [this.binding.path, this.binding.identity, path, request], this.signal);
      if (result.issue === 'unavailable') throw unavailable();
      return result;
    } catch { throw unavailable(); }
  }

  async git(docsRoot: string, install: boolean) {
    if (this.installedRoot === docsRoot || this.gitDeferred) return;
    const maintained = await gitExclusion(this.binding, docsRoot, this.hasDocsHistory || docsRoot === 'docs', install, this.signal);
    if (!maintained) this.gitDeferred = true;
    else if (install) this.installedRoot = docsRoot;
  }
}

async function maybeStat(path: string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

async function gitRoot(path: string) {
  for (let current = path;; current = dirname(current)) {
    if (await maybeStat(join(current, '.git'))) return current;
    if (dirname(current) === current) return;
  }
}

async function gitExclusion(binding: MemoryBinding, docsRoot: string, hasDocsHistory: boolean, install: boolean, signal: AbortSignal) {
  const timedOut = new Error('Project document Git exclusion timed out');
  const deadline = AbortSignal.timeout(projectMemoryLimits.gitTimeout);
  const active = AbortSignal.any([signal, deadline]);
  try {
    const root = await gitRoot(binding.path);
    if (!root) return true;
    const candidates = (process.env.PATH ?? '').split(delimiter).map(folder => folder.replace(/^"|"$/g, ''))
      .filter(isAbsolute).map(folder => join(folder, 'git.exe'));
    const git = (await Promise.all(candidates.map(async file => (await maybeStat(file))?.isFile() ? file : undefined))).find(Boolean);
    if (!git) throw unavailable();
    const call = async (args: string[], input?: string) => {
      const stdout = await workspaceTask('projectMemoryGit', [git, root, args, input], active);
      if (stdout === null) throw timedOut;
      return stdout;
    };
    const project = relative(root, binding.path).split(sep).filter(Boolean).join('/');
    const local = (path: string) => project ? project + '/' + path : path;
    const owned = local('.oep');
    const ownedHistory = local('.oep/history');
    const histories = hasDocsHistory ? [ownedHistory, local(docsHistoryRoot)] : [ownedHistory];
    const state = [memoryDiffPath, memoryMetadataPath, memoryJournalPath].map(local);
    const protectedFiles = docsRoot === 'docs' ? state : [...state, ...projectDocumentNames.map(name => owned + '/' + name + '.md')];
    const files = (await call(['ls-files', '-z', '--', ...[...protectedFiles, ...histories].map(path => ':(icase,literal)' + path)]))
      .toLowerCase().split('\0');
    const privatePaths = new Set(protectedFiles.map(path => path.toLowerCase()));
    const privateHistory = histories.map(path => path.toLowerCase());
    if (files.some(file => privatePaths.has(file) || privateHistory.some(path => file === path || file.startsWith(path + '/')))) {
      throw new HttpError(409, 'project-memory-tracked');
    }
    if (!install) return true;
    const target = resolve(root, (await call(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'])).trim());
    const info = dirname(target);
    if ((await realpath(dirname(info))).toLowerCase() !== dirname(info).toLowerCase()) throw unavailable();
    await mkdir(info).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if ((await realpath(info)).toLowerCase() !== info.toLowerCase()) throw unavailable();
    const escape = (path: string) => path.replace(/[\[\]*?\\ ]/g, '\\$&');
    const staging = [local(docsRoot + '/staging-'), ...(docsRoot === 'docs' ? [local('.oep/staging-')] : [])];
    const patterns = [...(hasDocsHistory ? ['/' + escape(local(docsHistoryRoot)) + '/'] : []),
      ...(docsRoot === 'docs' ? ['/' + escape(owned) + '/*.json', '/' + escape(ownedHistory) + '/',
        ...staging.map(path => '/' + escape(path) + '*.tmp')] : ['/' + escape(owned) + '/'])];
    await excludeWriter.run(async () => {
      const prior = await maybeStat(target);
      if (prior && (!prior.isFile() || prior.nlink !== 1 || prior.size > projectMemoryLimits.gitBytes)) throw unavailable();
      const handle = await open(target, prior ? 'r+' : 'wx+');
      try {
        const pinned = await handle.stat();
        if (!pinned.isFile() || pinned.nlink !== 1 || pinned.size > projectMemoryLimits.gitBytes || prior && pinned.ino !== prior.ino) throw unavailable();
        const bytes = await handle.readFile();
        const existing = bytes.toString('latin1');
        const encoded = (lines: string[]) => Buffer.from(lines.join('\n') + '\n').toString('latin1');
        const marker = '# OEP project documents ' + Buffer.from(owned).toString('hex');
        let kept = existing;
        const start = kept.indexOf('\n' + marker + '\n');
        const stop = start < 0 ? -1 : kept.indexOf('\n' + marker + ' end\n', start);
        if (stop >= 0) kept = kept.slice(0, start) + kept.slice(stop + marker.length + 6);
        // Replace only exact blocks emitted by the previous installer.
        for (const legacyRoot of ['docs', '.oep']) {
          const legacy = encoded([
            ...projectDocumentNames.map(name => '/' + escape(local(legacyRoot + '/' + name + '.md'))),
            ...[memoryDiffPath, memoryMetadataPath, memoryJournalPath].map(path => '/' + escape(local(path))),
            '/' + escape(local(legacyRoot + '/history')) + '/',
            ...new Set(['.oep', legacyRoot].map(path => '/' + escape(local(path + '/staging-')) + '*.tmp')),
          ]);
          const offset = kept.indexOf('\n' + legacy);
          if (offset >= 0) kept = kept.slice(0, offset) + kept.slice(offset + legacy.length + 1);
        }
        const next = Buffer.from(kept + '\n' + encoded([marker, ...patterns, marker + ' end']), 'latin1');
        if (next.equals(bytes)) return;
        if (next.length > projectMemoryLimits.gitBytes || (await handle.stat()).mtimeMs !== pinned.mtimeMs) throw unavailable();
        let offset = 0;
        while (offset < next.length) {
          const result = await handle.write(next, offset, next.length - offset, offset);
          if (!result.bytesWritten) throw unavailable();
          offset += result.bytesWritten;
        }
        await handle.truncate(next.length);
      } finally { await handle.close(); }
    }, active);
    const probes = [local('.oep/documents.json'), ...histories.map(path => path + '/2000-01.md'), ...staging.map(path => path + '0.tmp')];
    const ignored = new Set((await call(['check-ignore', '--no-index', '-z', '--stdin'], probes.join('\0') + '\0')).split('\0'));
    if (probes.some(path => !ignored.has(path))) throw unavailable();
    return true;
  } catch (error) {
    if (!signal.aborted && (error === timedOut || deadline.aborted)) return false;
    if (error instanceof HttpError) throw error;
    throw unavailable();
  }
}
