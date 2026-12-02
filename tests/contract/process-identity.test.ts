import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { endRecordedProcess, processStartedAt, recordedProcess } from '../../apps/adapter/src/runs/process-identity.ts';

const sleeper = async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  await once(child, 'spawn');
  return { child, pid: child.pid!, startedAt: Date.now() };
};
const alive = (child: Awaited<ReturnType<typeof sleeper>>['child']) => child.exitCode === null && child.signalCode === null;

test('a recorded process is told from a later process with the same PID by its start time', { timeout: 60_000 }, async t => {
  const { child, pid, startedAt } = await sleeper();
  t.after(() => { child.kill(); });
  const actual = await processStartedAt(pid);
  assert.ok(actual !== undefined && Math.abs(actual - startedAt) < 10_000, 'the system reports when the process started');
  assert.equal(await recordedProcess({ pid, startedAt }), 'running');
  // Recorded an hour earlier: the helper that had this PID is gone and another process answers on it now.
  assert.equal(await recordedProcess({ pid, startedAt: startedAt - 3_600_000 }), 'gone');
  assert.equal(await recordedProcess({ pid }), 'unknown', 'a PID without a recorded start time cannot be identified');
  assert.equal(await recordedProcess({ pid, startedAt }, async () => { throw new Error('Synthetic: cannot ask'); }), 'unknown');

  // Only a process that is verifiably the recorded one is ended.
  assert.equal(await endRecordedProcess({ pid, startedAt: startedAt - 3_600_000 }), 'gone');
  assert.equal(await endRecordedProcess({ pid }), 'unknown');
  assert.equal(alive(child), true, 'an unidentified PID is never signalled');
  const exited = once(child, 'exit');
  assert.equal(await endRecordedProcess({ pid, startedAt }), 'gone');
  await exited;
  assert.equal(await processStartedAt(pid), undefined);
  assert.equal(await recordedProcess({ pid, startedAt }), 'gone');
  await assert.rejects(processStartedAt(0));
});
