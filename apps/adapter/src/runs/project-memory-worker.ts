import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { atRepo, oepPython } from '../../../launcher/src/paths.ts';
import { projectMemoryLimits } from './project-memory-format.ts';

export type MemoryFileResult = { data?: string | null; names?: string[]; found?: boolean; issue?: 'size' | 'conflict' | 'unavailable';
  size?: number; version?: string; partial?: boolean; editable?: boolean };

function startFileWorker() {
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'ProgramData', 'APPDATA']
    .flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
  const child = spawn(oepPython(), ['-I', '-B', atRepo('workers/files/windows_project.py'), 'memory'], {
    env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.once('close', () => reader.close());
  return { child, lines: reader[Symbol.asyncIterator]() };
}

let fileWorker: ReturnType<typeof startFileWorker> | undefined;

async function cancellable<T>(cancellation: Int32Array, action: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const pending = Atomics.waitAsync(cancellation, 0, 0);
  if (!pending.async) throw new Error('Project document operation cancelled');
  void pending.value.then(() => { if (Atomics.load(cancellation, 0)) controller.abort(); });
  try { return await action(controller.signal); }
  finally { Atomics.notify(cancellation, 0); }
}

export function projectMemoryFile(root: string, identity: string, path: string, request: object, cancellation: Int32Array) {
  return cancellable(cancellation, async signal => {
    if (fileWorker && (fileWorker.child.exitCode !== null || fileWorker.child.killed)) {
      fileWorker.child.kill();
      fileWorker = undefined;
    }
    const worker = fileWorker ??= startFileWorker();
    const abort = () => worker.child.kill();
    signal.addEventListener('abort', abort, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        worker.child.stdin.write(JSON.stringify([root, identity, path, request]) + '\n', error => error ? reject(error) : resolve());
      });
      const { value, done } = await worker.lines.next();
      if (done) throw new Error('Project document worker exited');
      return JSON.parse(value) as MemoryFileResult;
    } catch (error) {
      worker.child.kill();
      fileWorker = undefined;
      throw error;
    } finally { signal.removeEventListener('abort', abort); }
  });
}

export function projectMemoryGit(git: string, root: string, args: string[], input: string | undefined, cancellation: Int32Array) {
  return cancellable(cancellation, signal => new Promise<string | null>((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^git_/i.test(name)));
    const deadline = AbortSignal.timeout(projectMemoryLimits.gitTimeout);
    const child = execFile(git, ['-C', root, '--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' }, windowsHide: true, encoding: 'utf8',
      signal: AbortSignal.any([signal, deadline]), maxBuffer: projectMemoryLimits.gitBytes,
    }, (error, stdout) => {
      if (error?.code === 'ABORT_ERR' && deadline.aborted && !signal.aborted) resolve(null);
      else if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  }));
}
