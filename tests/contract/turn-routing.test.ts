import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { startGateway, type GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { injectMerged } from '../../apps/adapter/src/opencode/merged-messages.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { nonceMarker } from '../../apps/adapter/src/opencode/tool-transport.ts';
import { historyLimitDefaults, turnMarker, type TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { asksQuestion, isShortContinuation, parseVerdict, ProjectLocks, quickRoute, relatednessAlias, routeMessage }
  from '../../apps/adapter/src/runs/turn-routing.ts';
import { completion } from '../e2e/synthetic-completion.ts';

const message = (text: string, attachments: string[] = [], replyTo?: string) => ({ text, attachments, replyTo });

test('short continuations, answers, files and quotes of the running turn are related without a model call', () => {
  for (const text of ['好', '好的。', '繼續', '继续', 'ok', 'OK!', 'go on', '可以', '對', '嗯嗯', 'yes', 'continue…']) {
    assert.equal(isShortContinuation(text), true, text);
  }
  for (const text of ['好的，另外幫我查一下天氣', 'ok but use the other file', 'okay so what about tomorrow', '']) {
    assert.equal(isShortContinuation(text), false, text);
  }
  assert.equal(asksQuestion('要用 A 還是 B？'), true);
  assert.equal(asksQuestion('Which format do you want?'), true);
  assert.equal(asksQuestion('Done.'), false);
  assert.equal(quickRoute(message('繼續'), {}), 'short-continuation');
  assert.equal(quickRoute(message('請看這份', ['file-1']), {}), 'attachments');
  assert.equal(quickRoute(message('改成這樣', [], 'assistant-1'), { messageIds: ['assistant-1'] }), 'reply-to-running');
  assert.equal(quickRoute(message('用 B'), { progress: '要用 A 還是 B？' }), 'answers-question');
  assert.equal(quickRoute(message('Write a poem about the synthetic sea'), { progress: 'Working on the table.' }), undefined);
});

test('the relatedness check uses one model call and forks when it is late, fails or is unsure', async () => {
  const running = { request: 'Draft the synthetic report', progress: 'Reading the data.' };
  const calls: unknown[] = [];
  const answer = (content?: string, failure?: string) => async (_prompt: string, input: unknown) => {
    calls.push(input);
    return { content, failure };
  };
  const related = await routeMessage(message('Use the Q3 sheet instead'), running, answer('{"related": true, "reason": "same report"}'));
  assert.deepEqual([related.decision, related.reason, related.note, related.modelCall], ['merge', 'model-related', 'same report', true]);
  assert.deepEqual(calls[0], { running: 'Draft the synthetic report', progress: 'Reading the data.', message: 'Use the Q3 sheet instead' });
  assert.equal((await routeMessage(message('Book a flight'), running, answer('```json\n{"related": false}\n```'))).reason, 'model-unrelated');
  assert.equal((await routeMessage(message('Book a flight'), running, answer('{"related": null}'))).reason, 'model-uncertain');
  assert.equal((await routeMessage(message('Book a flight'), running, answer('not json'))).reason, 'model-uncertain');
  assert.equal((await routeMessage(message('Book a flight'), running, answer(undefined, 'unavailable'))).reason, 'check-failed');
  assert.equal((await routeMessage(message('Book a flight'), running, async () => { throw new Error('synthetic'); })).reason, 'check-failed');
  assert.equal((await routeMessage(message('Book a flight'), running, undefined)).reason, 'check-unavailable');
  const late = await routeMessage(message('Book a flight'), running, () => new Promise(() => {}), 50);
  assert.deepEqual([late.decision, late.reason], ['fork', 'check-timeout']);
  assert.ok(late.latencyMs < 1_000);
  const quick = await routeMessage(message('ok'), running, () => { throw new Error('not called'); });
  assert.deepEqual([quick.decision, quick.reason, quick.modelCall], ['merge', 'short-continuation', false]);
  assert.deepEqual(parseVerdict('{"related": true, "reason": "' + 'x'.repeat(300) + '"}').reason?.length, 120);
  assert.equal(relatednessAlias(['gpt-main', 'gpt-4o-mini'], 'gpt-main'), 'gpt-4o-mini');
  assert.equal(relatednessAlias(['claude-sonnet', 'claude-haiku-4'], 'claude-sonnet'), 'claude-haiku-4');
  assert.equal(relatednessAlias(['synthetic-main'], 'synthetic-main'), 'synthetic-main');
});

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
  // A hold keeps a seat after its work ends, until it is released.
  seats.hold('in-doubt');
  releases[1]();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(started, [1, 2, 3, 4]);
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
  assert.equal(new ModelSeat(0).size, 1);
  assert.equal(new ModelSeat(99).size, 8);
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
