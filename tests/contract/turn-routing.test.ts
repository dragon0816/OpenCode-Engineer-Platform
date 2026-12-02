import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { startGateway, type GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { injectMerged } from '../../apps/adapter/src/opencode/merged-messages.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { nonceMarker } from '../../apps/adapter/src/opencode/tool-transport.ts';
import { historyLimitDefaults, turnMarker, type TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { ProjectLocks } from '../../apps/adapter/src/runs/turn-routing.ts';
import { completion } from '../e2e/synthetic-completion.ts';

test('the model seats run up to their number of tasks at once and queue the rest in order', async () => {
  const seats = new ModelSeat(3);
  const releases: (() => void)[] = [];
  const started: number[] = [];
  const queued: boolean[] = [];
  const work = (index: number) => seats.run(async () => {
    started.push(index);
    await new Promise<void>(resolve => releases.push(resolve));
  }, undefined, waiting => queued.push(waiting));
  const tasks = [1, 2, 3, 4, 5].map(work);
  await Promise.resolve();
  assert.deepEqual(started, [1, 2, 3]);
  assert.deepEqual([seats.taken, seats.waiting], [3, 2]);
  assert.deepEqual(queued, [true, true]);
  releases[0]();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(started, [1, 2, 3, 4]);
  // An indeterminate turn stays recorded and does not use a configured seat.
  seats.hold('in-doubt');
  releases[1]();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(started, [1, 2, 3, 4, 5]);
  seats.release('in-doubt');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(started, [1, 2, 3, 4, 5]);
  // Adding seats starts waiting work at once; a waiting task can be cancelled.
  seats.setCapacity(1);
  const stop = new AbortController();
  const cancelled = seats.run(async () => { started.push(99); }, stop.signal);
  stop.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  for (const release of releases) release();
  await Promise.all(tasks);
  assert.equal(seats.taken, 0);
  assert.equal(new ModelSeat(0).size, 0);
  assert.equal(new ModelSeat(99).size, 99);
});

test('one turn at a time changes a project folder; others wait in order and read-only work never waits', async () => {
  const locks = new ProjectLocks();
  const signal = new AbortController().signal;
  await locks.acquire('project:a', 'turn-1', signal);
  await locks.acquire('project:a', 'turn-1', signal);
  await locks.acquire('project:b', 'turn-9', signal);
  const order: string[] = [];
  const waits: boolean[] = [];
  const second = locks.acquire('project:a', 'turn-2', signal, waiting => waits.push(waiting)).then(() => order.push('turn-2'));
  const third = locks.acquire('project:a', 'turn-3', signal).then(() => order.push('turn-3'));
  const stop = new AbortController();
  const abandoned = locks.acquire('project:a', 'turn-4', stop.signal);
  stop.abort();
  await assert.rejects(abandoned, { name: 'AbortError' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(order, []);
  assert.deepEqual(waits, [true]);
  locks.release('turn-1');
  await second;
  assert.equal(locks.holder('project:a'), 'turn-2');
  locks.release('turn-2');
  await third;
  assert.deepEqual(order, ['turn-2', 'turn-3']);
  assert.deepEqual(waits, [true, false]);
  locks.release('turn-3');
  assert.equal(locks.holder('project:a'), undefined);
  assert.equal(locks.holder('project:b'), 'turn-9');
});

test('merged messages are delivered once and repeated at the same place in later requests', () => {
  const anchors = new Map<string, string>();
  const turn = { role: 'user', content: 'Draft the synthetic report' };
  const first = injectMerged([turn], 0, [{ id: 'm1', text: '繼續' }], anchors);
  assert.deepEqual(first.fresh, ['m1']);
  assert.equal(first.messages.length, 2);
  const later = [turn, { role: 'assistant', content: '' }, { role: 'tool', tool_call_id: 'call-1', content: 'result' }];
  const second = injectMerged(later, 0, [{ id: 'm1', text: '繼續' }, { id: 'm2', text: 'Use Q3', attachments: ['file-1'] }], anchors);
  assert.deepEqual(second.fresh, ['m2']);
  assert.deepEqual(second.messages.map(({ role }) => role), ['user', 'user', 'assistant', 'tool', 'user']);
  assert.match(String(second.messages[1].content), /繼續/);
  assert.match(String(second.messages[4].content), /Use Q3[\s\S]*file-1/);
  const third = injectMerged([...later, { role: 'assistant', content: '' }, { role: 'tool', tool_call_id: 'call-2', content: 'r' }], 0,
    [{ id: 'm1', text: '繼續' }, { id: 'm2', text: 'Use Q3' }], anchors);
  assert.deepEqual(third.fresh, []);
  assert.deepEqual(third.messages.map(({ role }) => role), ['user', 'user', 'assistant', 'tool', 'user', 'assistant', 'tool']);
});

test('the relay keeps concurrent turns apart, records each call with its turn and adds merged messages', async () => {
  const traces: GatewayTrace[] = [];
  const upstream: { model: string; messages: { role: string; content: unknown }[] }[] = [];
  const relay = await startGateway({
    url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic-model', web: true, scoped: true,
    trace: trace => traces.push(trace),
    fetch: async (_target, init) => {
      upstream.push(JSON.parse(String(init?.body)));
      return completion('synthetic-model', [{ role: 'assistant', content: 'Synthetic reply' }], 'stop');
    },
  });
  const boundary = (id: string, merges: { id: string; text: string }[] = [], consumed: string[] = []) => {
    const nonce = randomBytes(16).toString('hex');
    const value: TurnBoundary = { id, marker: turnMarker(id), limits: historyLimitDefaults, signal: new AbortController().signal,
      merges: () => merges, consumed: ids => consumed.push(...ids),
      scope: { nonce, model: 'synthetic-model', permissions: [], live: () => true } };
    return { value, text: (words: string) => words + value.marker + nonceMarker(nonce) };
  };
  const post = (content: string) => fetch(`${relay.baseURL}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${relay.key}` },
    body: JSON.stringify({ model: 'synthetic-model', stream: true, messages: [{ role: 'user', content }] }),
  });
  try {
    const consumed: string[] = [];
    const first = boundary('run-first', [{ id: 'merged-1', text: 'Also add a title' }], consumed);
    const second = boundary('run-second');
    const endFirst = relay.setTurnBoundary(first.value)!;
    const endSecond = relay.setTurnBoundary(second.value)!;
    assert.equal((await post(first.text('Draft the synthetic report'))).status, 200);
    assert.equal((await post(second.text('Translate the synthetic note'))).status, 200);
    assert.deepEqual(traces.map(({ turn }) => turn), ['run-first', 'run-second']);
    assert.deepEqual(consumed, ['merged-1']);
    assert.ok(upstream[0].messages.some(({ content }) => String(content).includes('Also add a title')));
    assert.ok(!upstream[1].messages.some(({ content }) => String(content).includes('Also add a title')));
    // Ending one turn leaves the other running.
    endFirst();
    assert.equal((await post(first.text('Draft the synthetic report'))).status, 409);
    assert.equal(traces.at(-1)?.turn, null);
    assert.equal((await post(second.text('Translate the synthetic note'))).status, 200);
    endSecond();
    assert.equal((await post(second.text('Translate the synthetic note'))).status, 409);
  } finally { await relay.close(); }
});

test('a relay claims the exact revision before posting and never replays an ambiguous disclosure', async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'routing-disclosure-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  const sessionId = 'synthetic-disclosure';
  store.createSession({ id: sessionId, upstreamID: sessionId, agent: 'inspector', alias: 'synthetic', createdAt: 1 });
  const routed = store.routedMessages();
  const input = { id: 'synthetic-input', text: 'Original synthetic revision', attachments: [], workbook: false };
  routed.insert({ id: input.id, targetRun: 'active', sessionId, decision: 'merge', reason: 'default-steer', state: 'pending',
    decidedBy: 'auto', input, hash: 'synthetic', createdAt: 1, latencyMs: 0 });
  assert.equal(routed.revise(input.id, 'Edited before the relay'), true);
  const sent = Promise.withResolvers<string>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic', web: true,
    trace: () => {}, fetch: async (_target, init) => {
      if (++calls === 1) {
        sent.resolve(String(init?.body));
        await release.promise;
        throw new Error('Synthetic disconnect after upload');
      }
      assert.doesNotMatch(String(init?.body), /Edited before the relay/);
      return completion('synthetic', [{ role: 'assistant', content: 'Synthetic follow-up' }], 'stop');
    },
  });
  try {
    const marker = turnMarker('active');
    relay.setTurnBoundary({ id: 'active', marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      merges: () => routed.merges('active').map(({ id, input }) => ({ id, text: input.text })),
      claimMerges: ids => routed.claim(ids), consumed: ids => { routed.consume(ids); } });
    const post = () => fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Current work' + marker }] }) });
    const pending = post();
    const disclosed = await sent.promise;
    assert.match(disclosed, /Edited before the relay/);
    assert.doesNotMatch(disclosed, /Original synthetic revision/);
    assert.equal(routed.revise(input.id, 'Attempt to edit after delivery'), false);
    assert.equal(routed.revise(input.id, null), false);
    assert.deepEqual(routed.pending('active'), []);
    release.resolve();
    assert.equal((await pending).status, 502);
    assert.equal(routed.get(input.id)?.error, 'routed-delivery-unconfirmed');
    assert.equal((await post()).status, 200);
    assert.equal(calls, 2);
  } finally {
    release.resolve();
    await relay.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('429 retries the same request after Retry-After, a 503 backs off, and another alias keeps running', async () => {
  const queued = Promise.withResolvers<void>();
  const calls: { model: string; payload: string; at: number }[] = [];
  const notifications: string[] = [];
  let busyCalls = 0;
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'busy',
    aliases: ['busy', 'free'], web: true, trace: () => {}, fetch: async (_target, init) => {
      const payload = String(init?.body);
      const { model } = JSON.parse(payload);
      calls.push({ model, payload, at: Date.now() });
      if (model === 'busy') {
        if (++busyCalls === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
        if (busyCalls === 2) return new Response(null, { status: 503 });
      }
      return completion(model, [{ role: 'assistant', content: 'Synthetic model ready' }], 'stop');
    },
  });
  const post = (id: string, model: string) => {
    const marker = turnMarker(id);
    relay.setTurnBoundary({ id, marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      modelBusy: waiting => {
        notifications.push(id + ':' + waiting);
        if (id === 'first' && waiting) queued.resolve();
      } });
    return fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: id + marker }] }) });
  };
  try {
    const first = post('first', 'busy');
    await queued.promise;
    const second = post('second', 'busy');
    assert.equal((await post('other-model', 'free')).status, 200);
    assert.equal(busyCalls, 1);
    assert.deepEqual((await Promise.all([first, second])).map(response => response.status), [200, 200]);
    const busy = calls.filter(call => call.model === 'busy');
    assert.ok(busy[1].at - busy[0].at >= 990);
    assert.ok(busy[2].at - busy[1].at >= 950);
    assert.equal(busy.length, 4);
    assert.ok(busy.slice(1).some(call => call.payload === busy[0].payload));
    assert.ok(notifications.includes('first:false') && notifications.includes('second:true') && notifications.includes('second:false'));
  } finally { await relay.close(); }
});
