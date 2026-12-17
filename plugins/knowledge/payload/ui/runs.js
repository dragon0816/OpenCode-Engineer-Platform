// A run (design §1 terms): one press of 開始, 匯入, 更換 Skill or 取得更新, ending in at most one commit. The page does
// not know the steps; the worker does (design §2.4, §6.3). The page starts the first job and follows each result:
//
//   job result { next: { input, stage?, picks?, outputs?, helpers? } }  → run the helper tasks, then the next job
//   job result { summary: { … } }                                          → the run is over
//
// helpers: [{ label, prompt, inputs: [{ repo: 'skill/SKILL.md' } | { output: '<handle>' | '$self', path? }] }]
// '$self' names the output of the job that returned the task (its handle exists only after that job ended). Every
// helper task runs with the processor the person chose (helpers.run, design §6.2); its output handle joins the outputs
// the next job gets. next.outputs, when given, lists the earlier outputs the next job still needs; otherwise every
// output of the run so far is staged again.
import { CoreError } from './core.js';

export async function run(core, { kb, input, picks = [], processor, stage }, { onStep = () => {}, signal } = {}) {
  let outputs = [];
  let spec = { input: { ...input, processor }, picks, repo: { id: kb, stage: stage ?? [] } };
  let jobs = 0;
  for (;;) {
    signal?.throwIfAborted();
    jobs++;
    onStep({ phase: 'job', jobs });
    const { result, output } = await core.job(spec, {
      signal,
      onProgress: progress => onStep({ phase: 'job', jobs, ...progress }),
    });
    if (result?.summary) return result.summary;
    const next = result?.next;
    if (!next || typeof next !== 'object') throw new CoreError('run-invalid', 'The worker returned neither a next step nor a summary.');
    outputs = Array.isArray(next.outputs) ? [...next.outputs] : outputs;
    if (output) outputs.push(output);
    const tasks = Array.isArray(next.helpers) ? next.helpers : [];
    for (const [index, task] of tasks.entries()) {
      signal?.throwIfAborted();
      if (processor === 'gateway') throw new CoreError('run-invalid', 'The worker asked for a helper on a Gateway run.');
      onStep({ phase: 'helper', index: index + 1, total: tasks.length, label: String(task.label ?? '') });
      const inputs = (task.inputs ?? []).map(item => item?.output === '$self' ? { ...item, output } : item);
      const done = await core.call('helpers.run', { helper: processor, prompt: String(task.prompt ?? ''), inputs });
      if (done?.output) outputs.push(done.output);
    }
    spec = { input: next.input ?? {}, picks: next.picks ? picks : [], outputs, repo: { id: kb, stage: next.stage ?? [] } };
  }
}
