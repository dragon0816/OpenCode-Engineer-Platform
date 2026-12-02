import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { randomBytes } from 'node:crypto';
import { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { startGateway, type GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { deliveryAttempt, deliveryProven, injectMerged, toolCallIds } from '../../apps/adapter/src/opencode/merged-messages.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { nonceMarker } from '../../apps/adapter/src/opencode/tool-transport.ts';
import { historyLimitDefaults, turnMarker, type TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { ProjectLocks } from '../../apps/adapter/src/runs/turn-routing.ts';
import { completion, toolCall } from '../e2e/synthetic-completion.ts';

async function until(check: () => unknown, timeout = 8_000) {
  for (const deadline = Date.now() + timeout; !check();) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the synthetic relay');
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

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

test('a model continuation waits for the turn to reclaim its suspended seat', { timeout: 8_000 }, async t => {
  const seats = new ModelSeat(1);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const other = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let calls = 0;
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic',
    trace: () => {}, fetch: async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: 'Synthetic reply' } }] });
    } });
  const marker = turnMarker('synthetic-resume');
  const first = seats.run(async seat => {
    seat.suspend();
    relay.setTurnBoundary({ marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      modelReady: async () => { resume.resolve(); await seat.resume(); } });
    started.resolve();
    await finish.promise;
  });
  await started.promise;
  const unrelated = seats.run(() => other.promise);
  const request = fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'synthetic', messages: [{ role: 'user', content: 'Synthetic request' + marker }] }) });
  t.after(async () => {
    other.resolve();
    finish.resolve();
    await Promise.allSettled([first, unrelated, request]);
    await relay.close();
  });
  await Promise.race([resume.promise, request]);
  assert.equal(calls, 0, 'the other turn still occupies the only seat');
  other.resolve();
  assert.equal((await request).status, 200);
  assert.equal(calls, 1);
  assert.equal(seats.taken, 1, 'the continuation reclaimed one seat');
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

test('a relay claims the exact revision before posting, and a dropped request returns it for the retry', async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'routing-disclosure-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  const sessionId = 'synthetic-disclosure';
  store.createSession({ id: sessionId, upstreamID: sessionId, agent: 'inspector', alias: 'synthetic', createdAt: 1 });
  const routed = store.routedMessages();
  const input = { id: 'synthetic-input', text: 'Original synthetic revision', attachments: [], workbook: false };
  routed.insert({ id: input.id, targetRun: 'active', sessionId, decision: 'merge', reason: 'default-steer', state: 'pending',
    decidedBy: 'auto', input, hash: 'synthetic', createdAt: 1, latencyMs: 0 });
  assert.equal(routed.revise(input.id, 'Edited before the relay', 1), true);
  const sent = Promise.withResolvers<string>();
  const release = Promise.withResolvers<void>();
  const bodies: string[] = [];
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic', web: true,
    trace: () => {}, fetch: async (_target, init) => {
      bodies.push(String(init?.body));
      if (bodies.length === 1) {
        sent.resolve(bodies[0]);
        await release.promise;
        throw new Error('Synthetic disconnect after upload');
      }
      return completion('synthetic', [{ role: 'assistant', content: 'Synthetic follow-up' }], 'stop');
    },
  });
  try {
    const marker = turnMarker('active');
    relay.setTurnBoundary({ id: 'active', marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      merges: () => routed.merges('active').map(({ id, input }) => ({ id, text: input.text })),
      claimMerges: ids => routed.claim(ids), returnMerges: ids => { routed.unclaim(ids); }, consumed: ids => { routed.consume(ids); } });
    const post = () => fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Current work' + marker }] }) });
    const pending = post();
    const disclosed = await sent.promise;
    assert.match(disclosed, /Edited before the relay/);
    assert.doesNotMatch(disclosed, /Original synthetic revision/);
    // While the request is in flight the revision it carries cannot change.
    assert.equal(routed.revise(input.id, 'Attempt to edit after delivery', routed.get(input.id)!.updatedAt), false);
    assert.equal(routed.revise(input.id, null, routed.get(input.id)!.updatedAt), false);
    assert.deepEqual(routed.pending('active'), []);
    release.resolve();
    assert.equal((await pending).status, 502);
    // No model output was forwarded, so the message is waiting again and the owner can still change it.
    assert.deepEqual([routed.get(input.id)?.state, routed.get(input.id)?.error], ['pending', undefined]);
    assert.deepEqual(routed.pending('active').map(({ id }) => id), [input.id]);
    assert.equal(routed.revise(input.id, 'Edited after the dropped request', routed.get(input.id)!.updatedAt), true);
    assert.equal((await post()).status, 200);
    assert.equal(bodies.length, 2);
    assert.match(bodies[1], /Edited after the dropped request/);
    assert.doesNotMatch(bodies[1], /Edited before the relay/);
    const delivered = routed.get(input.id)!;
    assert.deepEqual([delivered.state, delivered.error, typeof delivered.consumedAt], ['consumed', undefined, 'number']);
    // Once delivery is confirmed, edits and removals fail and no follow-up repeats the message.
    assert.equal(routed.revise(input.id, 'Edit after confirmed delivery', delivered.updatedAt), false);
    assert.equal(routed.revise(input.id, null, delivered.updatedAt), false);
    assert.deepEqual(routed.unclaim([input.id]), []);
    assert.deepEqual(routed.pending('active'), []);
    // A later step of the same turn repeats it in place and claims nothing new.
    assert.equal((await post()).status, 200);
    assert.match(bodies[2], /Edited after the dropped request/);
  } finally {
    release.resolve();
    await relay.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const sseHeaders = { 'content-type': 'text/event-stream' };
const transientFailures: [string, () => Response | Promise<Response>][] = [
  ['a 502', () => new Response('bad gateway', { status: 502 })],
  ['a 500', () => new Response('synthetic failure', { status: 500 })],
  ['a 504', () => new Response(null, { status: 504 })],
  ['a 408', () => new Response(null, { status: 408 })],
  ['a dropped connection', () => { throw new TypeError('fetch failed'); }],
  ['a stream that ends before its finish reason',
    () => new Response('data: {"choices":[{"index":0,"delta":{"content":"cut"}}]}\n\n', { headers: sseHeaders })],
  ['an answer that is not a stream', () => Response.json({ choices: [] })],
];
for (const [name, failure] of transientFailures) test(
  `a steer carried by a request that fails with ${name} is carried again by the retry`, { timeout: 10_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'routing-transient-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.createSession({ id: 'transient', upstreamID: 'transient', agent: 'inspector', alias: 'synthetic', createdAt: 1 });
  const routed = store.routedMessages();
  const input = { id: 'steer', text: 'STEER-TEXT', attachments: [], workbook: false };
  routed.insert({ id: input.id, targetRun: 'active', sessionId: 'transient', decision: 'merge', reason: 'default-steer', state: 'pending',
    decidedBy: 'auto', input, hash: 'synthetic', createdAt: 1, latencyMs: 0 });
  const bodies: string[] = [];
  const ended: string[][] = [];
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic', web: true,
    trace: () => {}, fetch: async (_target, init) => {
      bodies.push(String(init?.body));
      return bodies.length === 1 ? failure() : completion('synthetic', [{ role: 'assistant', content: 'Done.' }], 'stop');
    } });
  t.after(async () => { await relay.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const marker = turnMarker('active');
  relay.setTurnBoundary({ id: 'active', marker, limits: historyLimitDefaults, signal: new AbortController().signal,
    merges: () => routed.merges('active').map(({ id, input }) => ({ id, text: input.text })),
    claimMerges: ids => routed.claim(ids), returnMerges: ids => { routed.unclaim(ids); }, consumed: ids => { routed.consume(ids); },
    mergeAttemptEnded: ids => ended.push([...ids]) });
  const post = () => fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Current work' + marker }] }) });
  const first = await post();
  await first.body?.cancel();
  assert.notEqual(first.status, 200);
  assert.match(bodies[0], /STEER-TEXT/);
  // Nothing the model produced was forwarded: the message waits again, for this turn's retry or for the follow-up turn.
  assert.deepEqual([routed.get('steer')?.state, routed.get('steer')?.error, routed.get('steer')?.consumedAt], ['pending', undefined, undefined]);
  assert.deepEqual(routed.pending('active').map(({ id }) => id), ['steer']);
  assert.deepEqual(routed.merges('active').map(({ id }) => id), ['steer']);
  assert.deepEqual(ended, [['steer']]);
  const second = await post();
  await second.body?.cancel();
  assert.equal(second.status, 200);
  assert.match(bodies[1], /STEER-TEXT/);
  assert.deepEqual([routed.get('steer')?.state, routed.get('steer')?.error], ['consumed', undefined]);
  assert.equal(typeof routed.get('steer')?.consumedAt, 'number');
  assert.deepEqual(routed.pending('active'), []);
});

test('a steer whose request is stopped mid-stream goes back to the queue for the follow-up', { timeout: 10_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'routing-stopped-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.createSession({ id: 'stopped', upstreamID: 'stopped', agent: 'inspector', alias: 'synthetic', createdAt: 1 });
  const routed = store.routedMessages();
  const input = { id: 'steer', text: 'STEER-TEXT', attachments: [], workbook: false };
  routed.insert({ id: input.id, targetRun: 'active', sessionId: 'stopped', decision: 'merge', reason: 'default-steer', state: 'pending',
    decidedBy: 'auto', input, hash: 'synthetic', createdAt: 1, latencyMs: 0 });
  const reading = Promise.withResolvers<void>();
  const stop = new AbortController();
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic', web: true,
    trace: () => {}, fetch: async (_target, init) => {
      const signal = init?.signal;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('data: {"choices":[{"index":0,"delta":{"content":"Partial"}}]}\n\n'));
          signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        pull() { reading.resolve(); },
      }), { headers: sseHeaders });
    } });
  t.after(async () => { await relay.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const marker = turnMarker('active');
  relay.setTurnBoundary({ id: 'active', marker, limits: historyLimitDefaults, signal: stop.signal,
    merges: () => routed.merges('active').map(({ id, input }) => ({ id, text: input.text })),
    claimMerges: ids => routed.claim(ids), returnMerges: ids => { routed.unclaim(ids); }, consumed: ids => { routed.consume(ids); } });
  const pending = fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Current work' + marker }] }) });
  await reading.promise;
  assert.equal(routed.get('steer')?.error, 'routed-delivery-unconfirmed');
  stop.abort();
  await (await pending).body?.cancel();
  assert.deepEqual([routed.get('steer')?.state, routed.get('steer')?.error], ['pending', undefined]);
  assert.deepEqual(routed.pending('active').map(({ id }) => id), ['steer']);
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

test('stopping after an explicit overload refusal leaves the unread steer editable and pending', { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'review-overload-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  const sessionId = 'synthetic-overload';
  store.createSession({ id: sessionId, upstreamID: sessionId, agent: 'inspector', alias: 'synthetic', createdAt: 1 });
  const messages = store.routedMessages();
  const input = { id: 'steer', text: 'Synthetic steer', attachments: [], workbook: false };
  messages.insert({ ...input, input, sessionId, targetRun: 'active', decision: 'merge', reason: 'default-steer',
    state: 'pending', decidedBy: 'auto', hash: 'synthetic', createdAt: 1, latencyMs: 0 });
  const busy = Promise.withResolvers<void>();
  const stop = new AbortController();
  let requests = 0;
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic',
    trace: () => {}, fetch: async () => {
      requests++;
      return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    } });
  try {
    const marker = turnMarker('active');
    relay.setTurnBoundary({ id: 'active', marker, limits: historyLimitDefaults, signal: stop.signal,
      merges: () => messages.merges('active').map(({ id, input }) => ({ id, text: input.text })),
      claimMerges: ids => messages.claim(ids), consumed: ids => { messages.consume(ids); },
      returnMerges: ids => { messages.unclaim(ids); },
      modelBusy: waiting => { if (waiting) busy.resolve(); } });
    const pending = fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'First' + marker }] }) });
    await busy.promise;
    stop.abort();
    await pending;
    assert.equal(requests, 1);
    assert.equal(messages.get(input.id)?.error, undefined);
    assert.deepEqual(messages.pending('active').map(item => item.id), [input.id]);
    assert.equal(messages.revise(input.id, 'Known undelivered revision', messages.get(input.id)!.updatedAt), true);
  } finally {
    await relay.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an overload retry claims the revised steer and omits a steer removed during back-off', { timeout: 10_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'turn-routing-retry-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const sessionId = 'synthetic-retry';
  store.createSession({ id: sessionId, upstreamID: sessionId, agent: 'inspector', alias: 'synthetic', createdAt: 1 });
  const routed = store.routedMessages();
  for (const id of ['revise', 'remove']) {
    const input = { id, text: 'First ' + id, attachments: [], workbook: false };
    routed.insert({ ...input, input, sessionId, targetRun: 'retry', decision: 'merge', reason: 'default-steer',
      state: 'pending', decidedBy: 'auto', hash: 'synthetic', createdAt: 1, latencyMs: 0 });
  }
  const sent: string[] = [];
  const dirty = Promise.withResolvers<void>();
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic',
    trace: () => {}, fetch: async (_url, init) => {
      sent.push(String(init?.body));
      if (sent.length === 1) return new Response(null, { status: 503, headers: { 'Retry-After': '1' } });
      return completion('synthetic', [{ role: 'assistant', content: 'OK' }], 'stop');
    } });
  t.after(() => relay.close());
  const marker = turnMarker('retry');
  relay.setTurnBoundary({ id: 'retry', marker, limits: historyLimitDefaults, signal: new AbortController().signal,
    merges: () => routed.merges('retry').map(({ id, input }) => ({ id, text: input.text })),
    claimMerges: ids => routed.claim(ids), returnMerges: ids => { routed.unclaim(ids); },
    consumed: ids => { routed.consume(ids); }, modelBusy: waiting => { if (waiting) dirty.resolve(); } });
  const pending = fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'First' + marker }] }) });
  await dirty.promise;
  const revised = routed.revise('revise', 'Revised synthetic steer', routed.get('revise')!.updatedAt);
  const removed = routed.revise('remove', null, routed.get('remove')!.updatedAt);
  assert.equal((await pending).status, 200);
  assert.ok(revised && removed);
  assert.match(sent[0], /First revise.*First remove/s);
  assert.match(sent[1], /Revised synthetic steer/);
  assert.doesNotMatch(sent[1], /First revise|First remove/);
  assert.equal(routed.get('revise')?.state, 'consumed');
  assert.equal(routed.get('remove')?.state, 'removed');
});

test('a successful cooldown probe admits waiters gradually', { timeout: 10_000 }, async () => {
  const count = 12;
  const backoff = Promise.withResolvers<void>();
  const probe = Promise.withResolvers<void>();
  const queued = Promise.withResolvers<void>();
  const admitted = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let requests = 0;
  let waiters = 0;
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic',
    trace: () => {}, fetch: async () => {
      if (++requests === 1) return new Response(null, { status: 503 });
      if (requests === 2) await probe.promise;
      else {
        admitted.resolve();
        await finish.promise;
      }
      return completion('synthetic', [{ role: 'assistant', content: 'OK' }], 'stop');
    } });
  const post = (i: number) => {
    const marker = turnMarker(String(i));
    relay.setTurnBoundary({ id: String(i), marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      modelBusy: waiting => {
        if (!waiting) return;
        if (i === 0) backoff.resolve();
        if (++waiters === count) queued.resolve();
      } });
    return fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Turn ' + i + marker }] }) });
  };
  const pending = [post(0)];
  try {
    await backoff.promise;
    pending.push(...Array.from({ length: count - 1 }, (_, i) => post(i + 1)));
    await queued.promise;
    probe.resolve();
    await admitted.promise;
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(requests < count + 1, `All ${count} waiters were admitted on the first success`);
    finish.resolve();
    assert.deepEqual((await Promise.all(pending)).map(response => response.status), Array(count).fill(200));
    assert.equal(requests, count + 1);
  } finally {
    finish.resolve();
    probe.resolve();
    await Promise.allSettled(pending);
    await relay.close();
  }
});


for (const complete of [false, true]) test(
  `interrupted assistant text strips transport markers before checking ${complete ? 'whole values' : 'trailing prefixes'}`,
  { timeout: 10_000 }, async t => {
  const stop = new AbortController();
  const partial: string[] = [];
  const traces: GatewayTrace[] = [];
  const reading = Promise.withResolvers<void>();
  const chunks = [
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'Partial ' } }] },
    { choices: [{ index: 0, delta: { content: 'synthetic answer: synthetic-private-' } }] },
    { choices: [{ index: 0, delta: { content: 'credential-prefix' + nonceMarker('a'.repeat(64)) + (complete ? '-remaining' : '') } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'synthetic-call',
      function: { name: 'synthetic_tool', arguments: 'unfinished' } }] } }] },
  ];
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: 'synthetic-private-credential-prefix-remaining', alias: 'synthetic',
    trace: value => traces.push(value), fetch: async (_url, init) => {
      const signal = init?.signal;
      return new Response(new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(Buffer.from('data: ' + JSON.stringify(chunk) + '\n\n'));
          signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        pull() { reading.resolve(); },
      }), { headers: { 'content-type': 'text/event-stream' } });
    } });
  t.after(() => relay.close());
  const marker = turnMarker('partial');
  relay.setTurnBoundary({ id: 'partial', marker, limits: historyLimitDefaults, signal: stop.signal,
    interruptedText: (text: string) => partial.push(text) });
  const pending = fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'First' + marker }] }) });
  try {
    await reading.promise;
    await new Promise(resolve => setImmediate(resolve));
  } finally { stop.abort(); }
  const response = await pending;
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /synthetic_tool|unfinished/);
  assert.deepEqual(partial, [complete ? '[redacted]' : 'Partial synthetic answer: ']);
  assert.equal(traces.length, 1);
});

test('cooldown waits for a successful finished stream before expanding', { timeout: 10_000 }, async () => {
  const count = 12;
  let requests = 0;
  const held = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const probeHeaders = Promise.withResolvers<void>();
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic',
    trace: () => {}, fetch: async () => {
      if (++requests === 1) return new Response(null, { status: 503 });
      if (requests === 2) probeHeaders.resolve();
      return new Response(new ReadableStream({ async start(controller) {
        await held.promise;
        controller.enqueue(Buffer.from('data: {"choices":[{"index":0,"delta":{"content":"Synthetic answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
        controller.close();
      } }), { headers: { 'content-type': 'text/event-stream' } });
    } });
  const post = (index: number) => {
    const marker = turnMarker(String(index));
    relay.setTurnBoundary({ id: String(index), marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      modelBusy: value => { if (index === 0 && value) waiting.resolve(); } });
    return fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Turn ' + index + marker }] }) });
  };
  const pending = [post(0)];
  try {
    await waiting.promise;
    pending.push(...Array.from({ length: count - 1 }, (_, index) => post(index + 1)));
    await probeHeaders.promise;
    await new Promise(resolve => setTimeout(resolve, 175));
    assert.equal(requests, 2, 'only the original 503 and probe should be sent while the probe stream is unfinished');
  } finally {
    held.resolve();
    await Promise.allSettled(pending);
    await relay.close();
  }
});
test('cooldown rejects a completion with an invalid text payload', { timeout: 10_000 }, async () => {
  const count = 12;
  let requests = 0;
  const held = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const probeHeaders = Promise.withResolvers<void>();
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic',
    trace: () => {}, fetch: async () => {
      if (++requests === 1) return new Response(null, { status: 503 });
      if (requests === 2) probeHeaders.resolve();
      return new Response(new ReadableStream({ async start(controller) {
        await held.promise;
        controller.enqueue(Buffer.from('data: {"choices":[{"index":0,"delta":{"content":42},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
        controller.close();
      } }), { headers: { 'content-type': 'text/event-stream' } });
    } });
  const post = (index: number) => {
    const marker = turnMarker(String(index));
    relay.setTurnBoundary({ id: String(index), marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      modelBusy: value => { if (index === 0 && value) waiting.resolve(); } });
    return fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Turn ' + index + marker }] }) });
  };
  const pending = [post(0)];
  try {
    await waiting.promise;
    pending.push(...Array.from({ length: count - 1 }, (_, index) => post(index + 1)));
    await probeHeaders.promise;
    await new Promise(resolve => setTimeout(resolve, 175));
    assert.equal(requests, 2, 'only the original 503 and probe should be sent while the probe stream is unfinished');
  } finally {
    held.resolve();
    const statuses = await Promise.all(pending).then(responses => responses.map(response => response.status));
    await relay.close(); assert.deepEqual(statuses, Array(count).fill(502));
  }
});

test('under a cap of one, a helper turn keeps its place ahead of Gateway turns that arrived later', { timeout: 10_000 }, async () => {
  const seats = new ModelSeat(1);
  const locks = new ProjectLocks();
  const never = new AbortController().signal;
  const order: string[] = [];
  const gateway = (name: string) => seats.run(async () => {
    order.push(name);
    await new Promise(resolve => setTimeout(resolve, 40));
  }, never);
  const first = gateway('gateway-1');
  const helper = locks.runInSeat(seats, 'folder', 'helper', never, async () => {
    assert.equal(locks.holder('folder'), 'helper');
    assert.equal(seats.taken, 1);
    order.push('helper');
    await new Promise(resolve => setTimeout(resolve, 40));
  }).finally(() => locks.release('helper'));
  const later = ['gateway-2', 'gateway-3', 'gateway-4'].map(gateway);
  await Promise.all([first, helper, ...later]);
  assert.deepEqual(order, ['gateway-1', 'helper', 'gateway-2', 'gateway-3', 'gateway-4']);
});

test('a helper whose folder is busy gives its seat up, holds nothing while it waits, and returns to the front of the pool', { timeout: 10_000 }, async () => {
  const seats = new ModelSeat(1);
  const locks = new ProjectLocks();
  const never = new AbortController().signal;
  const order: string[] = [];
  const gates = new Map<string, PromiseWithResolvers<void>>();
  const started = new Map<string, PromiseWithResolvers<void>>();
  for (const name of ['gateway-1', 'gateway-2', 'gateway-3', 'helper']) {
    gates.set(name, Promise.withResolvers<void>());
    started.set(name, Promise.withResolvers<void>());
  }
  const work = (name: string) => async () => {
    order.push(name);
    started.get(name)!.resolve();
    await gates.get(name)!.promise;
  };
  const waits: string[] = [];
  const waitingFor = (kind: string) => new Promise<void>(resolve => {
    const check = () => waits.at(-1) === kind ? resolve() : setTimeout(check, 5);
    check();
  });
  // A terminal holds the project folder.
  await locks.acquire('folder', 'terminal', never);
  const first = seats.run(work('gateway-1'), never);
  const helper = locks.runInSeat(seats, 'folder', 'helper', never, work('helper'), {
    pool: queued => { if (queued) waits.push('pool'); }, project: queued => { if (queued) waits.push('project'); },
  }).finally(() => locks.release('helper'));
  const second = seats.run(work('gateway-2'), never);
  const third = seats.run(work('gateway-3'), never);
  await started.get('gateway-1')!.promise;
  gates.get('gateway-1')!.resolve();
  // The helper's turn in the pool comes, but the folder is busy: the next Gateway turn gets the seat.
  await started.get('gateway-2')!.promise;
  await waitingFor('project');
  assert.deepEqual(order, ['gateway-1', 'gateway-2']);
  assert.equal(seats.taken, 1);
  // The folder frees up while no seat is free. The helper does not sit on the folder: a Gateway tool can use it.
  locks.release('terminal');
  await waitingFor('pool');
  assert.equal(locks.holder('folder'), undefined);
  await locks.run('folder', 'gateway-2-tool', never, () => {});
  // The next free seat goes to the helper, ahead of the Gateway turn that never had one.
  gates.get('gateway-2')!.resolve();
  await started.get('helper')!.promise;
  assert.deepEqual(order, ['gateway-1', 'gateway-2', 'helper']);
  assert.equal(locks.holder('folder'), 'helper');
  gates.get('helper')!.resolve();
  gates.get('gateway-3')!.resolve();
  await Promise.all([first, helper, second, third]);
  assert.deepEqual(order, ['gateway-1', 'gateway-2', 'helper', 'gateway-3']);
});

test('a helper stopped while it waits for its folder leaves the pool and the folder untouched', { timeout: 10_000 }, async () => {
  const seats = new ModelSeat(1);
  const locks = new ProjectLocks();
  const stop = new AbortController();
  await locks.acquire('folder', 'terminal', new AbortController().signal);
  const waiting = Promise.withResolvers<void>();
  const helper = locks.runInSeat(seats, 'folder', 'helper', stop.signal, () => assert.fail('a stopped helper must not run'),
    { project: queued => { if (queued) waiting.resolve(); } });
  await waiting.promise;
  assert.equal(seats.taken, 0, 'a helper waiting for its folder occupies no seat');
  stop.abort();
  await assert.rejects(helper);
  assert.deepEqual([seats.taken, seats.waiting, locks.holder('folder')], [0, 0, 'terminal']);
});

/** A relay with one steered message waiting for the turn `active`, backed by a real routed-message store. */
async function steerRelay(t: { after: (cleanup: () => Promise<void> | void) => void }, upstream: typeof fetch) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'routing-delivery-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  const sessionId = 'synthetic-delivery';
  store.createSession({ id: sessionId, upstreamID: sessionId, agent: 'inspector', alias: 'synthetic', createdAt: 1 });
  const routed = store.routedMessages();
  const input = { id: 'synthetic-steer', text: 'Synthetic steer text', attachments: [], workbook: false };
  routed.insert({ id: input.id, targetRun: 'active', sessionId, decision: 'merge', reason: 'default-steer', state: 'pending',
    decidedBy: 'auto', input, hash: 'synthetic', createdAt: 1, latencyMs: 0 });
  const traces: GatewayTrace[] = [];
  const bodies: string[] = [];
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic', web: true,
    trace: value => traces.push(value), fetch: async (target, init) => { bodies.push(String(init?.body)); return upstream(target, init); } });
  t.after(async () => { await relay.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const marker = turnMarker('active');
  const calls: string[] = [];
  relay.setTurnBoundary({ id: 'active', marker, limits: historyLimitDefaults, signal: new AbortController().signal,
    merges: () => routed.merges('active').map(({ id, input }) => ({ id, text: input.text })),
    claimMerges: ids => { const claimed = routed.claim(ids); if (claimed.length) calls.push('claim'); return claimed; },
    forwarding: (ids, attempt) => { calls.push('forwarding'); routed.forwarding(ids, attempt); },
    returnMerges: ids => { calls.push('return'); routed.unclaim(ids); },
    unwritten: (ids, attempt) => { calls.push('unwritten'); routed.unwritten(ids, attempt); },
    consumed: ids => { calls.push('consumed'); routed.consume(ids); } });
  const post = (stream = true, history: object[] = [], headers: Record<string, string> = {}) => fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model: 'synthetic', stream, messages: [{ role: 'user', content: 'Current work' + marker }, ...history] }) });
  const record = () => routed.get(input.id)!;
  return { routed, input, post, record, calls, traces, bodies };
}

// Reviewer probe (round 6): OpenCode's connection closes just before the relay writes the completion. OpenCode received
// nothing, but the steered message was already marked as delivered and never reached the model's turn or its follow-up.
test('a steer whose completion could not be written because OpenCode closed the connection goes back to the queue', { timeout: 20_000 }, async t => {
  const relayed = await steerRelay(t, async () => completion('synthetic', [{ role: 'assistant', content: 'Synthetic answer' }], 'stop'));
  const { record, calls, post, bodies } = relayed;
  const writeHead = ServerResponse.prototype.writeHead;
  let untouched = false;
  // The connection is gone at the moment of the first write: no header and no byte of the completion leaves OEP.
  ServerResponse.prototype.writeHead = function (this: ServerResponse, ...args: Parameters<ServerResponse['writeHead']>) {
    const headers = args.find(value => value && typeof value === 'object') as Record<string, unknown> | undefined;
    if (headers?.['content-type'] === 'text/event-stream') {
      untouched = !this.headersSent;
      this.destroy();
      return this;
    }
    return writeHead.apply(this, args);
  } as ServerResponse['writeHead'];
  try { await assert.rejects(post()); }
  finally { ServerResponse.prototype.writeHead = writeHead; }
  assert.equal(untouched, true);
  await until(() => record().state === 'pending');
  assert.deepEqual([record().state, record().error, record().consumedAt, record().delivery], ['pending', undefined, undefined, undefined]);
  assert.deepEqual(calls, ['claim', 'forwarding', 'unwritten'], 'the claim returned once it was known that nothing was written');
  // The retry of the step claims the message again, carries it, and this time OpenCode receives the completion.
  const retry = await post();
  assert.equal(retry.status, 200);
  await retry.text();
  await until(() => record().consumedAt !== undefined);
  assert.equal(bodies.filter(body => body.includes('Synthetic steer text')).length, 2);
  assert.deepEqual(calls.slice(3), ['claim', 'forwarding', 'consumed']);
  assert.deepEqual([record().state, record().error], ['consumed', undefined]);
});

test('a steer whose completion was being written when the connection closed is neither retired nor sent as new', { timeout: 20_000 }, async t => {
  let answers = 0;
  const relayed = await steerRelay(t, async () => ++answers === 1
    ? completion('synthetic', toolCall(0, 'call-first', 'synthetic_tool', { path: 'notes' }), 'tool_calls')
    : completion('synthetic', [{ role: 'assistant', content: 'Synthetic final answer' }], 'stop'));
  const { record, calls, post, bodies, routed, input } = relayed;
  const end = ServerResponse.prototype.end;
  // The completion is handed to the connection and the connection closes at once: OpenCode may or may not have read it.
  ServerResponse.prototype.end = function (this: ServerResponse, ...args: unknown[]) {
    const result = (end as (...values: unknown[]) => ServerResponse).apply(this, args);
    if (typeof args[0] === 'string' && args[0].startsWith('data: ')) this.socket?.destroy();
    return result;
  } as ServerResponse['end'];
  try { await post().then(response => response.text()).catch(() => undefined); }
  finally { ServerResponse.prototype.end = end; }
  await until(() => calls.includes('forwarding') && record().delivery !== undefined);
  await new Promise(resolve => setTimeout(resolve, 100));
  // Still claimed: not delivered, not back in the queue, and it cannot be edited, removed or run as a follow-up.
  assert.deepEqual(calls, ['claim', 'forwarding']);
  assert.deepEqual([record().state, record().error, record().consumedAt], ['consumed', 'routed-delivery-unconfirmed', undefined]);
  assert.deepEqual(record().delivery?.map(({ calls }) => calls), [['call-first']], 'the record names what OpenCode would hold if it received the completion');
  assert.deepEqual(routed.pending('active'), []);
  assert.deepEqual(routed.unclaim([input.id]), [], 'a claim whose completion was being written is not returned blindly');
  assert.equal(routed.revise(input.id, 'Edit while delivery is unsettled', record().updatedAt), false);
  // OpenCode's next request of the turn: the message is carried again at the same place and claimed by nobody. Once a
  // completion verifiably arrives, the turn has seen the message and it is retired.
  const next = await post(true, [{ role: 'assistant', content: null, tool_calls: [{ id: 'call-first', type: 'function',
    function: { name: 'synthetic_tool', arguments: '{"path":"notes"}' } }] }, { role: 'tool', tool_call_id: 'call-first', content: 'Synthetic result' }]);
  assert.equal(next.status, 200);
  await next.text();
  await until(() => record().consumedAt !== undefined);
  assert.deepEqual(calls, ['claim', 'forwarding', 'forwarding', 'consumed'], 'the second attempt is recorded too');
  const sent = JSON.parse(bodies[1]).messages as { role: string; content: unknown }[];
  assert.deepEqual(sent.map(({ role }) => role), ['user', 'user', 'assistant', 'tool'], 'carried where it was first delivered');
  assert.match(String(sent[1].content), /Synthetic steer text/);
  assert.deepEqual([record().state, record().error], ['consumed', undefined]);
});

// Reviewer probe (round 6): a stream with only a usage frame and [DONE] answered 200 and consumed the steer.
test('a stream without any choice is a failed completion: the steer returns and the request counts as an error', { timeout: 20_000 }, async t => {
  const sse = (frames: object[]) => new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  let frames: object[] = [{ choices: [], usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 } }];
  const relayed = await steerRelay(t, async () => sse(frames));
  const { record, calls, post, traces } = relayed;
  for (const variant of [frames, [{ id: 'synthetic-metadata' }], [{ choices: [] }, { choices: null }]]) {
    frames = variant;
    const response = await post();
    assert.equal(response.status, 502);
    await response.text();
    assert.deepEqual([traces.at(-1)?.status, traces.at(-1)?.error, traces.at(-1)?.issue], [502, 'invalid-completion', 'incomplete']);
    assert.deepEqual([record().state, record().error, record().consumedAt], ['pending', undefined, undefined]);
  }
  assert.equal(calls.includes('consumed') || calls.includes('forwarding'), false);
  // A stream that carries a choice is a completion, with or without a usage frame after it.
  frames = [{ choices: [{ index: 0, delta: { role: 'assistant', content: 'Synthetic answer' } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }];
  const response = await post();
  assert.equal(response.status, 200);
  await response.text();
  await until(() => record().consumedAt !== undefined);
});

test('a cooldown does not widen after a stream without any choice', { timeout: 10_000 }, async t => {
  const usageOnly = () => new Response('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1 } }) +
    '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  let active = 0;
  let most = 0;
  let requests = 0;
  const release = Promise.withResolvers<void>();
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic', web: true,
    trace: () => {}, fetch: async () => {
      const request = ++requests;
      if (request === 1) return new Response('', { status: 429, headers: { 'retry-after': '0' } });
      // The probe after the refusal answers 200 with no choice. The two requests behind it must still go one at a time.
      if (request === 2) return usageOnly();
      most = Math.max(most, ++active);
      await release.promise;
      active--;
      return completion('synthetic', [{ role: 'assistant', content: 'Synthetic answer' }], 'stop');
    } });
  t.after(() => relay.close());
  const marker = turnMarker('cooling');
  relay.setTurnBoundary({ id: 'cooling', marker, limits: historyLimitDefaults, signal: new AbortController().signal });
  const post = () => fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Current work' + marker }] }) });
  // The first request is refused, retries after the back-off, and its retry is the usage-only answer.
  assert.equal((await post()).status, 502);
  const waiting = [post(), post()];
  await until(() => active === 1);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(most, 1, 'a usage-only answer did not admit a second request');
  release.resolve();
  for (const response of await Promise.all(waiting)) assert.equal(response.status, 200);
});

// Reviewer probe (round 7): the completion of a second request that carried the same steer was written to a connection
// that closed as well. Only the first attempt had a record, so the transcript, which held the second completion's tool
// call, was read as "not delivered" and the steer ran again as a follow-up.
test('every ambiguous write of a completion that carries a steer leaves its own record, and none returns the steer', { timeout: 20_000 }, async t => {
  let answers = 0;
  const relayed = await steerRelay(t, async () => completion('synthetic', toolCall(0, 'synthetic-call-' + ++answers, 'synthetic_tool', {}), 'tool_calls'));
  const { record, calls, post, bodies, routed, input } = relayed;
  const claimed = () => [record().state, record().error, record().consumedAt];
  const writeHead = ServerResponse.prototype.writeHead;
  // First attempt: only the headers leave OEP before the connection is destroyed. OpenCode has no completion.
  ServerResponse.prototype.writeHead = function (this: ServerResponse, ...args: Parameters<ServerResponse['writeHead']>) {
    const result = writeHead.apply(this, args);
    const headers = args.find(value => value && typeof value === 'object') as Record<string, unknown> | undefined;
    if (headers?.['content-type'] === 'text/event-stream') {
      this.flushHeaders();
      this.destroy();
    }
    return result;
  } as ServerResponse['writeHead'];
  try { await assert.rejects(post().then(response => response.text())); }
  finally { ServerResponse.prototype.writeHead = writeHead; }
  await until(() => record().delivery?.length === 1);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(claimed(), ['consumed', 'routed-delivery-unconfirmed', undefined]);
  // Second attempt: OpenCode receives the whole completion, but the connection closes behind it, so OEP cannot tell.
  const second = await post(true, [], { connection: 'close' });
  assert.ok((await second.text()).includes('synthetic-call-2'));
  await until(() => record().delivery?.length === 2);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.match(String(JSON.parse(bodies[1]).messages[1].content), /Synthetic steer text/, 'the second request carried the steer');
  assert.deepEqual(claimed(), ['consumed', 'routed-delivery-unconfirmed', undefined]);
  assert.deepEqual(record().delivery?.map(({ calls }) => calls), [['synthetic-call-1'], ['synthetic-call-2']]);
  assert.deepEqual(calls, ['claim', 'forwarding', 'forwarding']);
  // What OpenCode's transcript holds after this (the second tool call) proves the delivery.
  assert.equal(deliveryProven(new Set(['synthetic-call-2']), record().delivery!), true);
  // Third attempt: not one byte is written. That attempt did not happen, but the two before it may have arrived, so the
  // steer does not return to the queue.
  ServerResponse.prototype.writeHead = function (this: ServerResponse, ...args: Parameters<ServerResponse['writeHead']>) {
    const headers = args.find(value => value && typeof value === 'object') as Record<string, unknown> | undefined;
    if (headers?.['content-type'] === 'text/event-stream') { this.destroy(); return this; }
    return writeHead.apply(this, args);
  } as ServerResponse['writeHead'];
  try { await assert.rejects(post()); }
  finally { ServerResponse.prototype.writeHead = writeHead; }
  await until(() => calls.includes('unwritten'));
  assert.deepEqual(claimed(), ['consumed', 'routed-delivery-unconfirmed', undefined]);
  assert.deepEqual(record().delivery?.map(({ calls }) => calls), [['synthetic-call-1'], ['synthetic-call-2']]);
  assert.deepEqual(routed.pending('active'), []);
  assert.deepEqual(routed.unclaim([input.id]), []);
  assert.equal(routed.revise(input.id, 'Edit while delivery is unsettled', record().updatedAt), false);
});

test('a delivery is proven only by a tool call the completion introduced, never by text', () => {
  const frames = [{ choices: [{ index: 0, delta: { role: 'assistant', content: 'Synthetic ' } }] },
    { choices: [{ index: 0, delta: { content: 'answer', tool_calls: [{ index: 0, id: 'call-a', function: { name: 'tool', arguments: '{}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call-reused', function: { name: 'tool', arguments: '{}' } }] } }] },
    { choices: [{ index: 1, delta: { content: 'another choice', tool_calls: [{ index: 0, id: 'call-other' }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }];
  // An ID the conversation already held identifies nothing: a provider that reuses IDs would make an earlier call match.
  const known = toolCallIds([{ role: 'user', content: 'Question' }, { role: 'assistant', tool_calls: [{ id: 'call-reused' }] },
    { role: 'tool', tool_call_id: 'call-reused', content: 'Synthetic result' }, { role: 'tool', tool_call_id: 'call-result-only' }]);
  assert.deepEqual([...known].sort(), ['call-result-only', 'call-reused']);
  const attempt = deliveryAttempt('delivery-1', frames, known);
  assert.deepEqual(attempt, { id: 'delivery-1', calls: ['call-a'] });
  assert.deepEqual(deliveryAttempt('delivery-2', [{ choices: [{ index: 0, message: { content: ' Synthetic answer\n',
    tool_calls: [{ id: 'call-a' }, { id: 'call-reused' }] } }] }], known),
  { ...attempt, id: 'delivery-2' }, 'a whole completion and a streamed one leave the same record');
  assert.equal(deliveryProven(new Set(['call-earlier', 'call-a']), [attempt]), true);
  assert.equal(deliveryProven(new Set(['call-earlier', 'call-reused']), [attempt]), false);
  assert.equal(deliveryProven(new Set(), [attempt]), false);
  // Any attempt that carried the message proves it.
  assert.equal(deliveryProven(new Set(['call-b']), [attempt, { id: 'delivery-3', calls: ['call-b'] }]), true);
  // A completion with text only leaves nothing that identifies it, whatever OpenCode holds.
  const textOnly = deliveryAttempt('delivery-4', [{ choices: [{ index: 0, delta: { content: 'I will check' } }] }], new Set());
  assert.deepEqual(textOnly, { id: 'delivery-4', calls: [] });
  assert.equal(deliveryProven(new Set(['call-a']), [textOnly]), false);
  assert.equal(deliveryProven(new Set(), []), false);
});
