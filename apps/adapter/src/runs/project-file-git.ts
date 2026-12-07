import { execFile, spawnSync } from 'node:child_process';
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { scopedPath } from './workspace.ts';
import { ModelSeat } from '../opencode/model-seat.ts';

export type GitMark = 'A' | 'M' | 'D' | 'U';
export const projectNoise = new Set(['__pycache__', '.pytest_cache', 'node_modules', '.git']);
export const explorerNoise = new Set([...projectNoise, '.venv', 'venv', 'dist', 'build']);
export const projectDiffBytes = 512 * 1024;
export const projectPathKey = (path: string) => path.normalize('NFC').toLowerCase();
const gitInterval = 750;
const maxGitOutput = 2 * 1024 * 1024;
const maxChangedPaths = 12_000;
const gitScans = new ModelSeat(2);
const run = promisify(execFile);
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

export function parseProjectPorcelain(output: string, includeIndex = false) {
  const files = new Map<string, GitMark>();
  const records = output.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.startsWith('? ')) files.set(record.slice(2), 'U');
    else {
      const entry = /^(1|2|u) ([.MADRCUT]{2}) (?:\S+ ){6}([\s\S]+)$/.exec(record);
      if (!entry) continue;
      const [, kind, xy, tail] = entry;
      if (kind === 'u') {
        const path = tail.replace(/^(?:\S+ ){2}/, '');
        if (path !== tail) files.set(path, 'M');
      } else if (kind === '2') {
        const original = records[++i];
        const path = tail.slice(tail.indexOf(' ') + 1);
        if (original && xy.includes('R')) files.set(original, 'D');
        if (path !== tail) files.set(path, xy[1] === 'D' ? 'D' : 'A');
      } else if (xy[0] === 'A') {
        if (xy[1] !== 'D' || includeIndex) files.set(tail, 'A');
      } else files.set(tail, xy.includes('D') ? 'D' : 'M');
    }
  }
  return files;
}

type GitEntry = { path: string; kind: 'file' | 'directory'; gitMark: GitMark | 'folder'; removed?: true; visibleChange?: true };
type GitSnapshot = {
  head?: string;
  files: Map<string, GitMark>;
  directories: Map<string, Map<string, GitEntry>>;
};

export function rollUpGitChanges(files: Map<string, GitMark>) {
  const directories: GitSnapshot['directories'] = new Map();
  function add(parent: string, entry: GitEntry) {
    const key = projectPathKey(parent);
    const children = directories.get(key) ?? new Map();
    directories.set(key, children);
    const path = projectPathKey(entry.path);
    const old = children.get(path);
    if (entry.kind === 'directory' && old?.kind === 'directory') {
      if (!entry.removed) delete old.removed;
      if (entry.visibleChange) old.visibleChange = true;
    } else children.set(path, entry);
  }
  for (const [path, gitMark] of files) {
    const parts = path.split('/');
    const visibleChange = !parts.some(part => explorerNoise.has(part.toLowerCase()));
    for (let i = 0; i < parts.length; i++) {
      const file = i === parts.length - 1;
      add(parts.slice(0, i).join('/'), { path: parts.slice(0, i + 1).join('/'),
        kind: file ? 'file' : 'directory', gitMark: file ? gitMark : 'folder',
        ...(gitMark === 'D' && { removed: true }), ...(visibleChange && { visibleChange: true }) });
    }
  }
  return directories;
}

export function gitMetadata(root: string) {
  const path = join(root, '.git');
  try {
    if (!lstatSync(path).isDirectory() || projectPathKey(realpathSync.native(path)) !== projectPathKey(path)) return;
    // Git can use these to redirect object lookups outside the bound folder.
    if (['commondir', 'objects/info/alternates', 'objects/info/http-alternates'].some(name =>
      lstatSync(join(path, name), { throwIfNoEntry: false }))) return;
    for (const name of ['objects', 'refs', 'HEAD', 'config', 'index']) {
      const child = join(path, name);
      if (lstatSync(child, { throwIfNoEntry: false }) &&
          projectPathKey(realpathSync.native(child)) !== projectPathKey(child)) return;
    }
    return path;
  } catch { return undefined; }
}

export function gitOnPath(program: string) {
  const executable = process.platform === 'win32' ? program + '.exe' : program;
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const folder = entry.replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(folder)) continue;
    try {
      const path = realpathSync.native(join(folder, executable));
      if (!lstatSync(path).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch { /* Continue through PATH. */ }
  }
}

export function gitCommand(root: string, metadata: string, executable: string, signal: AbortSignal,
  options?: { owner: true; protocols: string; overrides: [string, string][]; sshCommand?: string; indexFile?: string }) {
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'SSH_AUTH_SOCK',
    ...options ? ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT'] : [],
  ].map(key => [key, process.env[key]]));
  if (options?.sshCommand) env.GIT_SSH_COMMAND = options.sshCommand;
  if (options?.indexFile) env.GIT_INDEX_FILE = options.indexFile;
  return (args: string[], maxBuffer = maxGitOutput, filters: [string, string][] = [], input?: Buffer) => {
    const config = [['core.fsmonitor', 'false'], ['core.untrackedCache', 'false'], ...options?.overrides ?? [], ...filters];
    // Git splits -c at the first "=". Its indexed environment can represent that character in a subsection name.
    const overrides = Object.fromEntries(config.flatMap(([key, value], i) =>
      [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]]));
    // Owner commands use fixed pathspecs. Stash needs Git's internal pathspec matching to clear its saved files.
    const argv = ['--no-pager', '--no-optional-locks', '--no-replace-objects', ...(!options ? ['--literal-pathspecs'] : []),
      '--git-dir=' + metadata, '--work-tree=' + root, ...args];
    const processOptions = {
      cwd: options ? root : undefined,
      env: { ...env, ...overrides, GIT_CONFIG_COUNT: String(config.length), LC_ALL: 'C',
        GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: options?.protocols ?? '' },
      windowsHide: true, encoding: 'buffer' as const, maxBuffer,
    };
    if (!options) return run(executable, argv, { ...processOptions, timeout: 3500, signal }).then(({ stdout }) => stdout);
    signal.throwIfAborted();
    return new Promise<Buffer>((resolve, reject) => {
      const child = execFile(executable, argv, processOptions, (error, stdout, stderr) => {
        signal.removeEventListener('abort', cancel);
        if (signal.aborted) reject(signal.reason);
        else if (error) reject(Object.assign(error, { stdout, stderr }));
        else resolve(stdout);
      });
      const cancel = () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
        if (process.platform === 'win32' && process.env.SystemRoot) {
          spawnSync(join(process.env.SystemRoot, 'System32/taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)],
            { windowsHide: true, stdio: 'ignore', timeout: 5000 });
          child.kill();
        } else child.kill();
      };
      signal.addEventListener('abort', cancel, { once: true });
      child.stdin?.on('error', () => { /* Git can stop reading on an error. */ });
      child.stdin?.end(input);
    });
  };
}

export async function projectGitFilters(git: ReturnType<typeof gitCommand>) {
  const configured = await git(['config', '-z', '--name-only', '--get-regexp', '^filter\\.'], 8192)
    .catch(error => { if (error.code !== 1) throw error; return Buffer.alloc(0); });
  const drivers = new Set<string>();
  for (const key of new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(configured).split('\0').filter(Boolean)) {
    const driver = /^(filter\.[^\x00-\x1f\x7f]+)\.[a-z][a-z0-9-]*$/.exec(key)?.[1];
    if (!driver) throw new Error('Invalid Git filter name');
    drivers.add(driver);
  }
  return [...drivers].flatMap<[string, string]>(driver => [
    [driver + '.clean', ''], [driver + '.smudge', ''], [driver + '.process', ''], [driver + '.required', 'false'],
  ]);
}

export async function projectGitStatus(root: string, signal: AbortSignal, executable = 'git'): Promise<GitSnapshot | undefined> {
  const metadata = gitMetadata(root);
  const command = metadata && gitOnPath(executable);
  if (!metadata || !command) return;
  const git = gitCommand(root, metadata, command, signal);
  try {
    // Status can normalize a working file via a custom clean or process filter. Suppress those commands.
    const filters = await projectGitFilters(git);
    const [status, candidate] = await Promise.all([
      git(['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all'], maxGitOutput, filters),
      git(['rev-parse', '--verify', '-q', 'HEAD'], 1024).catch(error => {
        if (error.code !== 1) throw error;
        return Buffer.alloc(0);
      }),
    ]);
    const files = parseProjectPorcelain(status.toString('utf8'));
    const head = candidate.toString('ascii').trim();
    if (head && !oid.test(head)) return;
    if (head) {
      // Porcelain compares HEAD to the index and the index to disk. A staged edit reverted on disk
      // is only clean when the direct comparison to HEAD says so.
      const names = await git(['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv',
        '--ignore-submodules=all', head, '--'], maxGitOutput, filters);
      const previous = new Map(files);
      files.clear();
      const fields = names.toString('utf8').split('\0');
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const [status, path] = fields.slice(i, i + 2);
        if (path) files.set(path, status === 'D' && previous.get(path) === 'U' ? 'M' :
          status === 'A' || status === 'D' ? status : 'M');
      }
      for (const [path, mark] of previous) if (mark === 'U' && !files.has(path)) files.set(path, mark);
    }
    if (files.size > maxChangedPaths) return;
    for (const path of files.keys()) {
      try {
        if (path.includes('\ufffd') || path.split('/').some(part => part.toLowerCase() === '.git')) throw new Error();
        scopedPath(root, path, 'project-preview');
      } catch { files.delete(path); }
    }
    return { head: head || undefined, files, directories: rollUpGitChanges(files) };
  } catch { return undefined; }
}

export type DiffSide = { kind: 'text'; text: string } | { kind: 'binary' | 'encoding' | 'large' | 'unavailable' };
export function diffSide(bytes: Buffer): DiffSide {
  if (bytes.length > projectDiffBytes) return { kind: 'large' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0xff && bytes[1] === 0xfe) return { kind: 'encoding' };
  if (bytes.some(byte => byte < 0x09 || byte === 0x0b || byte === 0x0c || byte >= 0x0e && byte <= 0x1f || byte === 0x7f)) {
    return { kind: 'binary' };
  }
  try {
    return { kind: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch { return { kind: 'encoding' }; }
}

export async function projectGitBase(root: string, head: string | undefined, path: string, signal: AbortSignal): Promise<DiffSide> {
  if (!head) return { kind: 'text', text: '' };
  const metadata = gitMetadata(root);
  const command = metadata && gitOnPath('git');
  if (!metadata || !command) return { kind: 'unavailable' };
  const git = gitCommand(root, metadata, command, signal);
  try {
    const entries = await git(['ls-tree', '--full-tree', '-z', head, '--', path], 4096);
    if (!entries.length) return { kind: 'text', text: '' };
    const entry = /^(100644|100755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(entries.toString('utf8'));
    if (!entry || !oid.test(entry[2]) || entry[3] !== path) return { kind: 'binary' };
    return diffSide(await git(['cat-file', 'blob', entry[2]], projectDiffBytes));
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'large' : 'unavailable' };
  }
}

export class ProjectGitCache {
  private dirty = true;
  private watchGap = false;
  private expires = 0;
  private result?: GitSnapshot;
  private pending?: Promise<GitSnapshot | undefined>;
  private cooldown?: AbortController;
  private readonly closed = new AbortController();
  private readonly scan: (signal: AbortSignal) => Promise<GitSnapshot | undefined>;
  private readonly interval: number;

  constructor(scan: (signal: AbortSignal) => Promise<GitSnapshot | undefined>, interval = gitInterval) {
    this.scan = scan;
    this.interval = interval;
  }

  invalidate() { this.dirty = true; }

  // A new subscription may have missed changes. Refresh without the scan cooldown.
  resumeWatching() {
    this.invalidate();
    this.watchGap = true;
    this.cooldown?.abort();
  }

  async get(retry = true): Promise<GitSnapshot | undefined> {
    if (!this.pending && !this.dirty && Date.now() < this.expires) return this.result;
    this.pending ??= this.update();
    const result = await this.pending;
    return this.dirty && retry && !this.closed.signal.aborted ? this.get(false) : result;
  }

  private async update() {
    try {
      const signal = this.closed.signal;
      if (!this.watchGap) await this.waitForCooldown(signal);
      this.watchGap = false;
      this.dirty = false;
      this.result = await gitScans.run(() => this.scan(signal), signal);
      return this.result;
    } catch { return undefined; }
    finally {
      this.expires = Date.now() + this.interval;
      this.pending = undefined;
    }
  }

  private async waitForCooldown(signal: AbortSignal) {
    const cooldown = this.cooldown = new AbortController();
    try {
      await delay(Math.max(0, this.expires - Date.now()), undefined, { signal: AbortSignal.any([signal, cooldown.signal]) });
    } catch (error) {
      signal.throwIfAborted();
      if (!cooldown.signal.aborted) throw error;
    } finally { this.cooldown = undefined; }
  }

  close() { this.closed.abort(); }
}
