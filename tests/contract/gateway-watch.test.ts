import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gatewayWatchSchedule } from '../../apps/adapter/src/llm-gateway/watch.ts';

test('starting and connecting share a bounded fast polling window, renewed by an explicit wake', () => {
  let now = 0;
  const schedule = gatewayWatchSchedule(() => now);
  const probes: number[] = [];
  for (; now <= 250_000; now += 2_000) {
    if (schedule.due()) {
      probes.push(now);
      schedule.settled(now >= 90_000 ? 'stopped' : probes.length % 2 ? 'starting' : 'connecting');
    }
  }
  assert.deepEqual(probes.slice(0, 5), [0, 2_000, 6_000, 14_000, 22_000]);
  assert.equal(probes.find(probe => probe >= 90_000), 94_000);
  assert.equal(probes.at(-1), 214_000, 'unavailable Gateway returns to two-minute polling');
  schedule.wake();
  assert.equal(schedule.due(), true);
  schedule.settled('connecting');
  now += 2_000;
  assert.equal(schedule.due(), true);
});
