import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { atRepo, oepPython } from '../../../launcher/src/paths.ts';
import { projectMemoryLimits } from './project-memory-format.ts';
import { projectWorkerEnv, type Grant } from './project-folder-acl.ts';

export type MemoryFileResult = { data?: string | null; names?: string[]; found?: boolean; issue?: 'size' | 'conflict' | 'unavailable';
  size?: number; version?: string; partial?: boolean; editable?: boolean };

type FileWorkerMode = 'memory' | 'navigation';

type NavigationRequest = { operation: 'attributes' | 'expand'; path: string } |
  { operation: 'verify'; path: string; identity: string; grant: Grant } |
  { operation: 'explore'; path: string; identity: string; grant: Grant; relative: string };
type NavigationResult = { path: string } | { verified: true } | { issue: 'path' | 'acl' | 'entry' | 'request'; reason?: string } |
  { kind: 'directory'; truncated: boolean; entries: { name: string; kind: 'directory' | 'file'; version?: string }[] };

function startFileWorker(mode: FileWorkerMode) {
  const child = spawn(oepPython(), ['-I', '-B', atRepo('workers/files/windows_project.py'), mode], {
    env: projectWorkerEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.once('close', () => reader.close());
  return { child, lines: reader[Symbol.asyncIterator]() };
}

const fileWorkers = new Map<FileWorkerMode, ReturnType<typeof startFileWorker>>();

async function cancellable<T>(cancellation: Int32Array, action: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const pending = Atomics.waitAsync(cancellation, 0, 0);
  if (!pending.async) throw new Error('Project document operation cancelled');
  void pending.value.then(() => { if (Atomics.load(cancellation, 0)) controller.abort(); });
  try { return await action(controller.signal); }
  finally { Atomics.notify(cancellation, 0); }
}

// Each workspace thread processes one request at a time. A partial reply after cancellation
// can never be used for a later request, since cancelling retires the child.
function fileRequest<T>(mode: FileWorkerMode, request: object, cancellation: Int32Array) {
  return cancellable(cancellation, async signal => {
    const previous = fileWorkers.get(mode);
    const worker = previous && previous.child.exitCode === null && previous.child.signalCode === null && !previous.child.killed
      ? previous : startFileWorker(mode);
    fileWorkers.set(mode, worker);
    const abort = () => worker.child.kill();
    signal.addEventListener('abort', abort, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        worker.child.stdin.write(JSON.stringify(request) + '\n', error => error ? reject(error) : resolve());
      });
      const { value, done } = await worker.lines.next();
      signal.throwIfAborted();
      if (done) throw new Error('Workspace file worker exited');
      return JSON.parse(value) as T;
    } catch (error) {
      worker.child.kill();
      fileWorkers.delete(mode);
      throw error;
    } finally { signal.removeEventListener('abort', abort); }
  });
}

export function projectMemoryFile(root: string, identity: string, path: string, request: object, cancellation: Int32Array) {
  return fileRequest<MemoryFileResult>('memory', [root, identity, path, request], cancellation);
}

export function projectNavigationFile(request: NavigationRequest, cancellation: Int32Array) {
  return fileRequest<NavigationResult>('navigation', request, cancellation);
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
