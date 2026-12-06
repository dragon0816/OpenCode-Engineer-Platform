import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retryTime } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { waitForMetadata } from '../../apps/adapter/src/knowledge-sources/openlab.ts';

test('Retry-After waits as asked but never locks the live client out for more than ten minutes', () => {
  const now = Date.parse('2026-12-06T00:00:00Z');
  assert.equal(retryTime('60', now), now + 60_000);
  assert.equal(retryTime('Sun, 06 Dec 2026 00:05:00 GMT', now), now + 5 * 60_000);
  for (const huge of ['99999999999', 'Wed, 21 Oct 2099 07:28:00 GMT']) assert.equal(retryTime(huge, now), now + 10 * 60_000, huge);
  for (const ignored of [undefined, '', '-5', '1.5', ' 60', 'soon', 'Sat, 05 Dec 2026 23:00:00 GMT', '0']) {
    assert.equal(retryTime(ignored, now), 0, String(ignored));
  }
});

test('a subscription stops waiting for a shared metadata read as soon as it is cancelled', async () => {
  let finish!: (value: string) => void;
  const shared = new Promise<string>(resolve => { finish = resolve; });
  const controller = new AbortController();
  const waiting = waitForMetadata(shared, controller.signal);
  const started = Date.now();
  setTimeout(() => controller.abort(new Error('stopped')), 20);
  const timer = setTimeout(() => finish('late'), 2_000);
  await assert.rejects(waiting, /stopped/);
  assert.ok(Date.now() - started < 1_000, 'the cancelled caller returned before the shared read finished');
  clearTimeout(timer);
  finish('done');
  // The shared read itself is not cancelled for other subscriptions.
  assert.equal(await shared, 'done');
  assert.equal(await waitForMetadata(Promise.resolve('ok'), new AbortController().signal), 'ok');
});
