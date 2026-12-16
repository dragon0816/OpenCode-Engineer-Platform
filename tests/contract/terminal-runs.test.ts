// A folder command may outlast one tool call (owner decision 2026-12-16): the call answers running with the output so
// far, and the same call again re-attaches to the same run. Commands still running when the turn ends are stopped.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { TerminalRuns, terminalRunKey, terminalRunningNote } from '../../apps/adapter/src/runs/terminal-runs.ts';

test('a command that outlasts its tool call answers running with the output so far, and the same call re-attaches', async () => {
  const runs = new TerminalRuns();
  let started = 0;
  let finish!: (value: unknown) => void;
  const start = (_signal: AbortSignal, onOutput: (stream: 'stdout' | 'stderr', text: string) => void) => {
    started++;
    onOutput('stdout', 'added 12 packages');
    return new Promise(resolve => { finish = resolve; });
  };
  const key = terminalRunKey({ program: 'npm', args: ['install'], subfolder: 'web', timeoutSeconds: 300 });
  const first = await runs.call(key, start, 20, new AbortController().signal) as Record<string, unknown>;
  assert.equal(first.status, 'running');
  assert.equal(first.stdout, 'added 12 packages');
  assert.equal(first.note, terminalRunningNote);
  assert.equal(runs.has(key), true);
  const again = runs.call(key, start, 5_000, new AbortController().signal);
  finish({ exitCode: 0, stdout: 'done' });
  assert.deepEqual(await again, { exitCode: 0, stdout: 'done' });
  assert.equal(started, 1);
  // Reported once: the next identical call starts the command again.
  assert.equal(runs.has(key), false);
  // A command still running when the turn ends is stopped.
  let stopped = false;
  void runs.call('other', signal => new Promise(resolve => signal.addEventListener('abort', () => { stopped = true; resolve(undefined); })),
    10, new AbortController().signal);
  await new Promise(resolve => setTimeout(resolve, 30));
  runs.close();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(stopped, true);
  // A failure is thrown to the call that reports it.
  const failing = new TerminalRuns();
  await assert.rejects(failing.call('x', () => { throw new HttpError(404, 'terminal-program-not-found'); }, 1000, new AbortController().signal),
    (error: unknown) => error instanceof HttpError && error.detail.code === 'terminal-program-not-found');
});
