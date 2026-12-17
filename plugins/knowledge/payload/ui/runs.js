// A run (design §1 terms): one press of 開始, 匯入, 更換 Skill or 取得更新, ending in at most one commit. The page does
// not know the steps; the worker does (design §2.4, §6.3). The page starts the first job and follows each result:
//
//   job result { next: { input, stage?, picks?, outputs?, helpers?, helperPrompt? } }  → run the helper tasks, then the next job
//   job result { summary: { … } }                                          → the run is over
//
// helpers: [{ label, prompt?, inputs: [{ repo: 'skill/SKILL.md' } | { output: '<handle>' | '$self', path? }] }]
// (mapped to core's { repo: { id, paths }, outputs: [{ handle, paths }] } by helperInputs); a task without its own
// prompt uses next.helperPrompt, the one prompt every task of a step shares.
// '$self' names the output of the job that returned the task (its handle exists only after that job ended). Every
// helper task runs with the processor the person chose (helpers.run, design §6.2); its output handle joins the outputs
// the next job gets. next.outputs, when given, lists the earlier outputs the next job still needs; otherwise every
// output of the run so far is staged again.
import { CoreError } from './core.js';

/**
 * A task's inputs in core's helpers.run shape (design §6.2, core B): `{ repo?: { id, paths }, outputs?: [handle |
 * { handle, paths }] }`. Only the named files of an output are staged, so one helper run gets one part of a rendition
 * and stays under the helper input limit.
 */
export function helperInputs(kb, items, self) {
  const paths = [];
  const outputs = new Map();
  for (const item of items) {
    if (typeof item?.repo === 'string') paths.push(item.repo);
    else if (item?.output) {
      const handle = item.output === '$self' ? self : String(item.output);
      if (!handle) throw new CoreError('run-invalid', 'A helper task named the output of a job that has none.');
      if (!outputs.has(handle)) outputs.set(handle, []);
      if (item.path) outputs.get(handle)?.push(String(item.path));
      else outputs.set(handle, null);
    }
  }
  const inputs = {};
  if (paths.length) inputs.repo = { id: kb, paths };
  if (outputs.size) inputs.outputs = [...outputs].map(([handle, named]) => named?.length ? { handle, paths: named } : handle);
  return inputs;
}

export async function run(core, { kb, input, picks = [], processor, stage }, { onStep = () => {}, signal } = {}) {
  let outputs = [];
  let spec = { input: { ...input, processor }, picks, repo: { id: kb, stage: stage ?? [] } };
  let jobs = 0;
  for (;;) {
    signal?.throwIfAborted();
    jobs++;
    const step = spec.input?.step ?? 'start';
    onStep({ phase: 'job', jobs, step });
    const { result, output } = await core.job(spec, {
      signal,
      onProgress: progress => onStep({ phase: 'job', jobs, step, ...progress }),
    });
    if (result?.summary) return result.summary;
    const next = result?.next;
    if (!next || typeof next !== 'object') throw new CoreError('run-invalid', 'The worker returned neither a next step nor a summary.');
    // What the finished step did ({ files, converted, … } or { processed, cards }), for the stage row.
    onStep({ phase: 'next', step, counts: next.counts && typeof next.counts === 'object' ? next.counts : {} });
    outputs = Array.isArray(next.outputs) ? [...next.outputs] : outputs;
    if (output) outputs.push(output);
    const tasks = Array.isArray(next.helpers) ? next.helpers : [];
    for (const [index, task] of tasks.entries()) {
      signal?.throwIfAborted();
      if (processor === 'gateway') throw new CoreError('run-invalid', 'The worker asked for a helper on a Gateway run.');
      onStep({ phase: 'helper', index: index + 1, total: tasks.length, label: String(task.label ?? '') });
      const inputs = helperInputs(kb, task.inputs ?? [], output);
      const prompt = String(task.prompt ?? next.helperPrompt ?? '');
      const done = await core.call('helpers.run', { helper: processor, prompt, inputs });
      if (done?.output) outputs.push(done.output);
    }
    spec = { input: next.input ?? {}, picks: next.picks ? picks : [], outputs, repo: { id: kb, stage: next.stage ?? [] } };
  }
}
