import { Worker } from 'node:worker_threads';
import { ModelSeat } from '../opencode/model-seat.ts';
import { HttpError } from '../http/errors.ts';
import { DelegationError } from './delegation-ledger.ts';
import type { WorkspaceRequest, WorkspaceTask, WorkspaceTaskReply } from './workspace-task-worker.ts';

const workspaceWorkers = new ModelSeat(8);
const idle: Worker[] = [];
const reuse = new Set<keyof WorkspaceTask>(['helperProject', 'stageHelperTurn', 'collectHelperTurn', 'projectMemoryFile', 'projectMemoryGit',
  'prepareSession', 'checkProjectPreview', 'exploreProjectFolder']);
export class UnverifiedWorkspaceCleanup extends Error {}

export function workspaceTask<K extends keyof WorkspaceTask>(operation: K,
  args: WorkspaceTask[K]['args'], signal: AbortSignal): Promise<WorkspaceTask[K]['result']> {
  const run = () => executeWorkspaceTask(operation, args, signal);
  // Bound worker threads without rejecting a turn when many independent conversations start together.
  return operation === 'discardCopy' ? run() : workspaceWorkers.run(run, signal);
}

async function executeWorkspaceTask<K extends keyof WorkspaceTask>(operation: K,
  args: WorkspaceTask[K]['args'], signal: AbortSignal): Promise<WorkspaceTask[K]['result']> {
  signal.throwIfAborted();
  // Let the worker finish the current bounded Windows call and verify cleanup or rollback before returning.
  const cancellation = new Int32Array(new SharedArrayBuffer(4));
  const cancel = () => {
    Atomics.store(cancellation, 0, 1);
    Atomics.notify(cancellation, 0);
  };
  const request: WorkspaceRequest = { operation, args, cancellation };
  const reusable = reuse.has(operation);
  let worker = reusable ? idle.pop() : undefined;
  if (!worker) {
    const created = new Worker(new URL('./workspace-task-worker.ts', import.meta.url), {
      workerData: reusable ? undefined : request, execArgv: [],
    });
    if (reusable) {
      const remove = () => {
        const index = idle.indexOf(created);
        if (index !== -1) idle.splice(index, 1);
      };
      created.once('error', remove).once('exit', remove);
    }
    worker = created;
  }
  const activeWorker = worker;
  signal.addEventListener('abort', cancel, { once: true });
  let received = false;
  try {
    activeWorker.ref();
    const reply = await new Promise<WorkspaceTaskReply>((resolve, reject) => {
      const cleanup = () => {
        activeWorker.off('message', message).off('error', failed).off('exit', exited);
      };
      const message = (reply: WorkspaceTaskReply) => { cleanup(); resolve(reply); };
      const failed = (error: Error) => { cleanup(); reject(error); };
      const exited = () => failed(new Error('Workspace worker exited without a result'));
      activeWorker.once('message', message).once('error', failed).once('exit', exited);
      if (reusable) activeWorker.postMessage(request);
    });
    received = true;
    if ('result' in reply) return reply.result as WorkspaceTask[K]['result'];
    if ('unverifiedCleanup' in reply) throw new UnverifiedWorkspaceCleanup();
    signal.throwIfAborted();
    if ('status' in reply) throw new HttpError(reply.status, reply.code, reply.params);
    if ('code' in reply) throw new DelegationError(reply.code, reply.item);
    throw new Error('Workspace operation failed');
  } finally {
    signal.removeEventListener('abort', cancel);
    if (received && reusable && idle.length < 2) {
      idle.push(activeWorker);
      activeWorker.unref();
    } else await activeWorker.terminate();
  }
}
