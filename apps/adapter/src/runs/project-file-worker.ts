import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';
import { atRepo, oepPython } from '../../../launcher/src/paths.ts';
import { projectWorkerEnv, type Grant } from './project-folder-acl.ts';

type Mode = 'memory' | 'navigation';
type Child = ChildProcessByStdio<Writable, Readable, null>;
type NavigationRequest = { operation: 'attributes' | 'expand'; path: string } |
  { operation: 'verify'; path: string; identity: string; grant: Grant } |
  { operation: 'explore'; path: string; identity: string; grant: Grant; relative: string };
type NavigationResult = { path: string } | { verified: true } | { issue: 'path' | 'acl' | 'entry' | 'request'; reason?: string } |
  { kind: 'directory'; truncated: boolean; entries: { name: string; kind: 'directory' | 'file'; version?: string }[] };

const start = (mode: Mode) => spawn(oepPython(), ['-I', '-B', atRepo('workers/files/windows_project.py'), mode], {
  env: projectWorkerEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
});

function connect(child: Child) {
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const started = once(child, 'spawn');
  void started.catch(() => {}); // The first request handles launch errors, including a missing Python executable.
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.once('close', () => reader.close());
  return { child, started, lines: reader[Symbol.asyncIterator]() };
}

class WorkerExited extends Error {}
const disconnected = new Set(['EPIPE', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END']);

// Each workspace thread issues requests serially. Retiring a child isolates any partial reply from the next request.
export class ProjectFileWorkerPool {
  private readonly workers = new Map<Mode, ReturnType<typeof connect>>();
  private readonly launch: (mode: Mode) => Child;
  private readonly timeout: number;
  private sequence = 0;

  constructor(launch: (mode: Mode) => Child = start, timeout = 10_000) {
    this.launch = launch;
    this.timeout = timeout;
  }

  async request<T extends object>(mode: Mode, request: object, caller: AbortSignal, retryRead: boolean): Promise<T> {
    const deadline = AbortSignal.timeout(this.timeout);
    const active = AbortSignal.any([caller, deadline]);
    active.throwIfAborted();
    const previous = this.workers.get(mode);
    if (previous && (previous.child.exitCode !== null || previous.child.signalCode !== null || previous.child.killed)) {
      this.retire(mode, previous);
    }
    const reused = this.workers.get(mode);
    try {
      return await this.exchange<T>(mode, request, active, reused);
    } catch (error) {
      // Even a failed write to a pipe can have delivered part of the request. Only replay reads after disconnection.
      if (reused && retryRead && !active.aborted && (error instanceof WorkerExited ||
          disconnected.has((error as NodeJS.ErrnoException).code ?? ''))) {
        try { return await this.exchange<T>(mode, request, active); }
        catch (retryError) { error = retryError; }
      }
      if (deadline.aborted && active.reason === deadline.reason) {
        throw Object.assign(new Error('Workspace file worker timed out'), { code: 'ETIMEDOUT' });
      }
      throw error;
    }
  }

  private async exchange<T extends object>(mode: Mode, request: object, signal: AbortSignal,
    worker = connect(this.launch(mode))): Promise<T> {
    this.workers.set(mode, worker);
    const id = ++this.sequence;
    let abort: () => void;
    try {
      return await new Promise<T>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        void this.readReply<T>(worker, id, request, signal).then(resolve, reject);
      });
    } catch (error) {
      this.retire(mode, worker);
      throw error;
    } finally { signal.removeEventListener('abort', abort!); }
  }

  private async readReply<T extends object>(worker: ReturnType<typeof connect>, id: number, request: object, signal: AbortSignal) {
    signal.throwIfAborted();
    await worker.started;
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      worker.child.stdin.write(JSON.stringify({ id, request }) + '\n', error => error ? reject(error) : resolve());
    });
    const { value, done } = await worker.lines.next();
    signal.throwIfAborted();
    if (done) {
      const error = new WorkerExited('Workspace file worker exited');
      if (worker.child.exitCode === 9009) throw Object.assign(error, { code: 'ENOENT' });
      throw error;
    }
    let reply: { id?: number; result?: T } | null;
    try { reply = JSON.parse(value); }
    catch { throw new Error('Invalid workspace file worker reply'); }
    if (reply?.id !== id || !reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result)) {
      throw new Error('Invalid workspace file worker reply');
    }
    return reply.result;
  }

  private retire(mode: Mode, worker: ReturnType<typeof connect>) {
    if (this.workers.get(mode) === worker) this.workers.delete(mode);
    worker.child.kill();
  }

  close() {
    for (const [mode, worker] of this.workers) this.retire(mode, worker);
  }
}

export const fileWorkerPool = new ProjectFileWorkerPool();

export async function withWorkerCancellation<T>(cancellation: Int32Array, action: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const pending = Atomics.waitAsync(cancellation, 0, 0);
  if (!pending.async) throw new Error('Workspace operation cancelled');
  void pending.value.then(() => { if (Atomics.load(cancellation, 0)) controller.abort(); });
  try { return await action(controller.signal); }
  finally { Atomics.notify(cancellation, 0); }
}

export function projectNavigationFile(request: NavigationRequest, cancellation: Int32Array) {
  return withWorkerCancellation(cancellation, signal => fileWorkerPool.request<NavigationResult>('navigation', request, signal, true));
}
