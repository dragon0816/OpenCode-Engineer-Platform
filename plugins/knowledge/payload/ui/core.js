// The page's only way to OEP: the bridge calls of design §6.2 and the app's own worker jobs. Page jobs run one at a
// time (OEP runs one normal job per Application), and a run is a chain of jobs and helper runs (runs.js).

export const WORKER = 'oep.knowledge.worker';

export class CoreError extends Error {
  constructor(code, message = code, params = {}) {
    super(message);
    this.name = 'CoreError';
    this.code = code;
    this.params = params;
  }
}

/**
 * The design's bare code for a core code. Runtime failures reach the page as `plugin-<code>` (`plugin-repo-dirty`,
 * design §6.2.1), the same prefix the host gives every Application; the page words the bare names.
 */
export const bareCode = code => String(code).replace(/^plugin-/, '');

/** A bridge failure as { code, params }: runtime codes arrive in error.detail ({ code, params }) or as error.code. */
export function asCoreError(error) {
  if (error instanceof CoreError) return error;
  const detail = error?.detail && typeof error.detail === 'object' ? error.detail : {};
  const code = bareCode(detail.code || error?.code || 'failed');
  const params = detail.params && typeof detail.params === 'object' ? detail.params : {};
  return new CoreError(code, typeof error?.message === 'string' ? error.message : code, params);
}

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'timed-out']);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createCore(oep) {
  const watching = new Map();
  oep.on('job.update', update => watching.get(update?.id)?.(update));
  oep.on('job.error', data => watching.get(data?.id)?.({ id: data.id, state: 'failed', error: 'job-stream-failed' }));
  let queue = Promise.resolve();

  async function call(method, params = {}) {
    try { return await oep.call(method, params); }
    catch (error) { throw asCoreError(error); }
  }

  /** Starts one worker job and waits for it. Resolves { result, output }; output is the handle of its out/files/. */
  async function startAndWait(spec, { onProgress, signal } = {}) {
    let job;
    // Another Application's job can hold OEP's slots for a moment; the page waits for one instead of failing.
    for (;;) {
      signal?.throwIfAborted();
      try {
        job = await oep.call('jobs.start', { worker: WORKER, ...spec });
        break;
      } catch (error) {
        const failure = asCoreError(error);
        if (failure.code !== 'runtime-busy' && failure.code !== 'bridge-busy') throw failure;
        onProgress?.({ waiting: true });
        await pause(1500);
      }
    }
    const done = Promise.withResolvers();
    const settle = update => {
      if (update.percent !== undefined) onProgress?.({ percent: update.percent });
      if (!terminal.has(update.state)) return;
      watching.delete(job.id);
      // A worker cannot fail a job with a code, so it answers { error, params, reason } (app A): a job error too.
      const result = update.result ?? {};
      if (update.state === 'succeeded' && typeof result.error === 'string') {
        done.reject(new CoreError(bareCode(result.error), String(result.reason?.en ?? result.message ?? result.error),
          result.params && typeof result.params === 'object' ? result.params : {}));
      } else if (update.state === 'succeeded') done.resolve({ result, output: update.output ?? null });
      else if (update.state === 'failed') done.reject(new CoreError(bareCode(update.error || 'failed')));
      else done.reject(new CoreError(update.state === 'cancelled' ? 'cancelled' : 'timed-out'));
    };
    watching.set(job.id, settle);
    const abort = () => { void oep.call('jobs.cancel', { id: job.id }).catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      settle(job);
      if (!terminal.has(job.state)) await call('jobs.watch', { id: job.id });
      return await done.promise;
    } finally {
      signal?.removeEventListener('abort', abort);
      watching.delete(job.id);
      void oep.call('jobs.unwatch', { id: job.id }).catch(() => {});
    }
  }

  /** One worker job, queued behind the page's other jobs. */
  function job(spec, options) {
    const next = queue.then(() => startAndWait(spec, options));
    queue = next.catch(() => {});
    return next;
  }

  return { call, job, oep };
}
