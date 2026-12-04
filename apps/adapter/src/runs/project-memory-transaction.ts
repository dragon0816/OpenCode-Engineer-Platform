import { execFile, spawn } from 'node:child_process';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { HttpError } from '../http/errors.ts';
import { atRepo } from '../../../launcher/src/paths.ts';
import { ModelSeat } from '../opencode/model-seat.ts';
import { memoryDiffPath, memoryJournalPath, memoryMetadataPath, projectMemoryLimits } from './project-memory-format.ts';
import { projectDocumentNames } from './project-document-paths.ts';

export type MemoryBinding = { path: string; identity: string; revision: number; access: string };
type FileResult = { data?: string | null; names?: string[]; found?: boolean; issue?: 'size' | 'conflict'; size?: number; version?: string; partial?: boolean };
const memoryWorkers = new ModelSeat(8);
const excludeWriter = new ModelSeat(1);
export const unavailable = () => new HttpError(409, 'project-memory-unavailable');

export async function memoryTransaction<T>(binding: MemoryBinding, action: (transaction: MemoryTransaction) => Promise<T>,
  signal = new AbortController().signal): Promise<T> {
  return memoryWorkers.run(async () => {
    const directory = await lstat(binding.path, { bigint: true }).catch(() => undefined);
    if (!directory?.isDirectory() || [directory.dev, directory.ino, directory.birthtimeNs].join(':') !== binding.identity) throw unavailable();
    const transaction = new MemoryTransaction(binding, AbortSignal.any([signal, AbortSignal.timeout(projectMemoryLimits.transactionTimeout)]));
    try { return await action(transaction); }
    finally { await transaction.close(); }
  }, signal);
}

export class MemoryTransaction {
  private readonly child;
  private readonly lines;
  private readonly closed;
  private installedRoot?: string;

  private readonly binding: MemoryBinding;
  private readonly signal: AbortSignal;

  constructor(binding: MemoryBinding, signal: AbortSignal) {
    this.binding = binding;
    this.signal = signal;
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'ProgramData', 'APPDATA']
      .flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
    this.child = spawn(process.env.OEP_PYTHON || 'python',
      ['-I', '-B', atRepo('workers/files/windows_project.py'), 'memory', binding.path, binding.identity], {
        env, signal, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      });
    this.child.on('error', () => {});
    this.child.stdin.on('error', () => {});
    const reader = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.lines = reader[Symbol.asyncIterator]();
    this.closed = new Promise<void>(resolve => this.child.once('close', () => { reader.close(); resolve(); }));
  }

  async file(path: string, request: object): Promise<FileResult> {
    this.signal.throwIfAborted();
    try {
      await new Promise<void>((resolve, reject) => {
        this.child.stdin.write(JSON.stringify([path, request]) + '\n', error => error ? reject(error) : resolve());
      });
      const { value, done } = await this.lines.next();
      if (done) throw unavailable();
      return JSON.parse(value) as FileResult;
    } catch { throw unavailable(); }
  }

  async close() {
    this.child.stdin.end();
    await this.closed;
  }

  async git(docsRoot: string, install: boolean) {
    if (this.installedRoot === docsRoot) return;
    await gitExclusion(this.binding, docsRoot, install, this.signal);
    if (install) this.installedRoot = docsRoot;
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

async function gitExclusion(binding: MemoryBinding, docsRoot: string, install: boolean, signal: AbortSignal) {
  try {
    const root = await gitRoot(binding.path);
    if (!root) return;
    const candidates = (process.env.PATH ?? '').split(delimiter).map(folder => folder.replace(/^"|"$/g, ''))
      .filter(isAbsolute).map(folder => join(folder, 'git.exe'));
    const git = (await Promise.all(candidates.map(async file => (await maybeStat(file))?.isFile() ? file : undefined))).find(Boolean);
    if (!git) throw unavailable();
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^git_/i.test(name)));
    const call = (args: string[], input?: string) => new Promise<string>((resolve, reject) => {
      const child = execFile(git, ['-C', root, '--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
        env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' }, windowsHide: true, encoding: 'utf8',
        signal, timeout: projectMemoryLimits.gitTimeout, maxBuffer: projectMemoryLimits.gitBytes,
      }, (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin?.on('error', () => {});
      child.stdin?.end(input);
    });
    const project = relative(root, binding.path).split(sep).filter(Boolean).join('/');
    const local = (path: string) => project ? project + '/' + path : path;
    const owned = local('.oep');
    const history = local(docsRoot + '/history');
    const state = [memoryDiffPath, memoryMetadataPath, memoryJournalPath].map(local);
    const protectedFiles = docsRoot === 'docs' ? state : [...state, ...projectDocumentNames.map(name => owned + '/' + name + '.md')];
    const files = (await call(['ls-files', '-z', '--', ...[...protectedFiles, history].map(path => ':(icase,literal)' + path)]))
      .toLowerCase().split('\0');
    const privatePaths = new Set(protectedFiles.map(path => path.toLowerCase()));
    const privateHistory = history.toLowerCase();
    if (files.some(file => privatePaths.has(file) || file === privateHistory || file.startsWith(privateHistory + '/'))) {
      throw new HttpError(409, 'project-memory-tracked');
    }
    if (!install) return;
    const target = resolve(root, (await call(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'])).trim());
    const info = dirname(target);
    if ((await realpath(dirname(info))).toLowerCase() !== dirname(info).toLowerCase()) throw unavailable();
    await mkdir(info).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if ((await realpath(info)).toLowerCase() !== info.toLowerCase()) throw unavailable();
    const escape = (path: string) => path.replace(/[\[\]*?\\ ]/g, '\\$&');
    const staging = [local(docsRoot + '/staging-'), ...(docsRoot === 'docs' ? [local('.oep/staging-')] : [])];
    const patterns = docsRoot === 'docs' ? ['/' + escape(owned) + '/*.json',
      '/' + escape(history) + '/', ...staging.map(path => '/' + escape(path) + '*.tmp')] : ['/' + escape(owned) + '/'];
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
    }, signal);
    const probes = [local('.oep/documents.json'), history + '/2000-01.md', ...staging.map(path => path + '0.tmp')];
    const ignored = new Set((await call(['check-ignore', '--no-index', '-z', '--stdin'], probes.join('\0') + '\0')).split('\0'));
    if (probes.some(path => !ignored.has(path))) throw unavailable();
  } catch (error) { if (error instanceof HttpError) throw error; throw unavailable(); }
}
