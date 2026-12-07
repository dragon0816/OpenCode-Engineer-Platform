import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ProjectFileWorkerPool, withWorkerCancellation } from '../../apps/adapter/src/runs/project-file-worker.ts';

const syntheticWorker = `
  const { createInterface } = require('node:readline');
  let served = 0;
  createInterface({ input: process.stdin }).on('line', line => {
    const { id, request } = JSON.parse(line);
    served++;
    if (request.operation === 'crash' || (request.operation === 'crash-warm' && served > 1)) process.exit(0);
    if (request.operation === 'hold') return;
    const result = { value: request.value, pid: process.pid, id };
    process.stdout.write(JSON.stringify({ id: request.operation === 'wrong-id' ? id - 1 : id, result }) + '\\n');
  });`;

function fixture(t: TestContext, timeout?: number) {
  const children: ReturnType<typeof launch>[] = [];
  function launch() {
    return spawn(process.execPath, ['-e', syntheticWorker], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  }
  const pool = new ProjectFileWorkerPool(() => {
    const child = launch();
    children.push(child);
    return child;
  }, timeout);
  t.after(() => pool.close());
  const passive = new AbortController().signal;
  const read = (operation = 'echo', value = 'synthetic', signal = passive) =>
    pool.request<{ value: string; pid: number; id: number }>('navigation', { operation, value }, signal, true);
  return { children, pool, read, passive };
}

test('cancelling a pooled request kills the child and the next request starts fresh', async t => {
  const { read, children } = fixture(t);
  const first = await read();
  const closed = once(children[0], 'close');
  const cancellation = new Int32Array(new SharedArrayBuffer(4));
  const waiting = withWorkerCancellation(cancellation, signal => read('hold', 'cancelled', signal));
  Atomics.store(cancellation, 0, 1);
  Atomics.notify(cancellation, 0);
  await assert.rejects(waiting, { name: 'AbortError' });
  await closed;
  const second = await read('echo', 'fresh');
  assert.notEqual(second.pid, first.pid);
  assert.equal(second.value, 'fresh');
});

test('a hung probe times out with the caller still active and retires the child', async t => {
  const { read, children, passive } = fixture(t, 1500);
  await read();
  const closed = once(children[0], 'close');
  await assert.rejects(read('hold'), { code: 'ETIMEDOUT' });
  await closed;
  assert.equal(passive.aborted, false);
  assert.equal((await read('echo', 'fresh')).value, 'fresh');
  assert.equal(children.length, 2);
});

test('a reused child that exits without a reply gets one replacement for a read', async t => {
  const { read, children, pool, passive } = fixture(t);
  const first = await read();
  const second = await read('crash-warm', 'recovered');
  assert.notEqual(second.pid, first.pid);
  assert.equal(second.value, 'recovered');
  assert.equal(children.length, 2);
  await assert.rejects(read('crash'), /worker exited/i);
  assert.equal(children.length, 3);

  const write = (operation: string) => pool.request('memory', { operation }, passive, false);
  await write('echo');
  await assert.rejects(write('crash-warm'), /worker exited/i);
  assert.equal(children.length, 4, 'an interrupted mutation is not replayed');
});

test('a reply for another sequence fails the request and retires the child', async t => {
  const { read, children } = fixture(t);
  const first = await read();
  assert.equal(first.id, 1);
  await assert.rejects(read('wrong-id'), /invalid workspace file worker reply/i);
  assert.equal(children.length, 1);
  const next = await read('echo', 'matched');
  assert.equal(next.id, 3);
  assert.equal(next.value, 'matched');
  assert.equal(children.length, 2);
});

test('the pool preserves a missing executable error from the child launch', async t => {
  const executable = join(process.env.OEP_DATA_DIR!, 'synthetic-missing-python.exe');
  const pool = new ProjectFileWorkerPool(() => spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'] }));
  t.after(() => pool.close());
  await assert.rejects(pool.request('navigation', {}, new AbortController().signal, true), { code: 'ENOENT' });
});
