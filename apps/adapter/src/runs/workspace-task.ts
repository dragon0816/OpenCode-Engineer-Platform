import { Worker } from 'node:worker_threads';
import { HttpError } from '../http/errors.ts';
import { DelegationError } from './delegation-ledger.ts';
import type { WorkspaceTask, WorkspaceTaskReply } from './workspace-task-worker.ts';

let active = 0;
export class UnverifiedWorkspaceCleanup extends Error {}

export async function workspaceTask<K extends keyof WorkspaceTask>(operation: K,
  args: WorkspaceTask[K]['args'], signal: AbortSignal): Promise<WorkspaceTask[K]['result']> {
  signal.throwIfAborted();
  if (active >= 8 && operation !== 'discardCopy') throw new HttpError(409, 'project-folder-conflict');
  // Let the worker finish the current bounded Windows call and verify cleanup or rollback before returning.
  const cancellation = new Int32Array(new SharedArrayBuffer(4));
  const cancel = () => Atomics.store(cancellation, 0, 1);
  const worker = new Worker(new URL('./workspace-task-worker.ts', import.meta.url), {
    workerData: { operation, args, cancellation }, execArgv: [],
  });
  active++;
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const reply = await new Promise<WorkspaceTaskReply>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Workspace worker exited without a result')));
    });
    if ('result' in reply) return reply.result as WorkspaceTask[K]['result'];
    if ('unverifiedCleanup' in reply) throw new UnverifiedWorkspaceCleanup();
    signal.throwIfAborted();
    if ('status' in reply) throw new HttpError(reply.status, reply.code, reply.params);
    if ('code' in reply) throw new DelegationError(reply.code, reply.item);
    throw new Error('Workspace operation failed');
  } finally {
    signal.removeEventListener('abort', cancel);
    try { await worker.terminate(); }
    finally { active--; }
  }
}
