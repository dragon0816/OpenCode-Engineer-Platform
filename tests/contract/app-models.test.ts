import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GenerateError, generateCompletion, startAppModels, type GenerateResult } from '../../apps/adapter/src/opencode/app-models.ts';
import { startGateway, upstreamFailure } from '../../apps/adapter/src/opencode/gateway.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { PluginRuntime } from '../../apps/adapter/src/plugins/runtime.ts';
import { PluginError } from '../../apps/adapter/src/plugins/zip.ts';

const alias = 'synthetic-generate';
const upstreamSecret = 'synthetic-upstream-detail-' + randomUUID();
const completion = (content: string, finish = 'stop') => Response.json({ id: 'c1', object: 'chat.completion', model: alias,
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }] });

test('upstream failures classify a context-length refusal apart from other refusals, from the body only', async () => {
  const bodies = [
    '{"error":{"message":"This model\'s maximum context length is 8192 tokens.","code":"context_length_exceeded"}}',
    '{"error":{"message":"prompt is too long: 250000 tokens > 200000 maximum"}}',
    '{"error":{"message":"litellm.ContextWindowExceededError: context window exceeded"}}',
    '{"error":{"message":"The input token count (1200000) exceeds the maximum number of tokens allowed (1048576)."}}',
  ];
  for (const body of bodies) {
    assert.deepEqual(await upstreamFailure(new Response(body, { status: 400 })), { invalidModel: false, contextTooLong: true }, body);
  }
  assert.equal((await upstreamFailure(new Response(bodies[0], { status: 413 }))).contextTooLong, true);
  assert.deepEqual(await upstreamFailure(new Response('{"error":{"message":"Bad request"}}', { status: 400 })),
    { invalidModel: false, contextTooLong: false });
  // A rate limit or a server error is never a context refusal, whatever its text says.
  assert.equal((await upstreamFailure(new Response(bodies[0], { status: 429 }))).contextTooLong, false);
  assert.equal((await upstreamFailure(new Response(bodies[0], { status: 500 }))).contextTooLong, false);
  assert.deepEqual(await upstreamFailure(new Response('{"error":{"message":"Invalid model name passed in model=x"}}', { status: 400 })),
    { invalidModel: true, contextTooLong: false });
});

async function relayWith(reply: (body: Record<string, unknown>) => Response) {
  const seen: Record<string, unknown>[] = [];
  const traces: { issue?: string; status: number }[] = [];
  const relay = await startGateway({ url: 'https://synthetic-gateway.invalid', key: randomUUID(), alias, web: true,
    trace: value => traces.push(value), fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      seen.push(body);
      return reply(body);
    } });
  return { relay, seen, traces };
}

test('models.generate sends no max_tokens, returns finish, and classifies context-too-long without upstream text', async () => {
  let next: () => Response = () => completion('first');
  const { relay, seen, traces } = await relayWith(() => next());
  try {
    const signal = new AbortController().signal;
    assert.deepEqual(await generateCompletion(relay, alias, 'system text', 'user text', signal), { content: 'first', finish: 'stop' });
    assert.equal(seen.length, 1);
    assert.equal(Object.hasOwn(seen[0], 'max_tokens'), false, 'the model\'s own output limit applies');
    assert.equal(Object.hasOwn(seen[0], 'max_completion_tokens'), false);
    assert.deepEqual(seen[0].messages, [{ role: 'system', content: 'system text' }, { role: 'user', content: 'user text' }]);

    next = () => completion('cut off', 'length');
    assert.deepEqual(await generateCompletion(relay, alias, 's', 'u', signal), { content: 'cut off', finish: 'length' });

    // The relay keeps a fixed message and adds only the code: the upstream text never reaches the caller.
    next = () => new Response(`{"error":{"message":"maximum context length exceeded ${upstreamSecret}"}}`, { status: 400 });
    const raw = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: `Bearer ${relay.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: alias, stream: false, messages: [{ role: 'user', content: 'x' }] }) });
    const text = await raw.text();
    assert.equal(raw.status, 400);
    assert.deepEqual(JSON.parse(text), { error: { message: 'OEP relay status 400', code: 'context-too-long' } });
    assert.ok(!text.includes(upstreamSecret));
    assert.equal(traces.at(-1)?.issue, 'context-too-long');
    await assert.rejects(generateCompletion(relay, alias, 's', 'u', signal),
      (error: unknown) => error instanceof GenerateError && error.code === 'context-too-long');

    // Any other refusal is model-unavailable, and the relay's error body stays as before.
    next = () => new Response('{"error":{"message":"Bad request"}}', { status: 400 });
    const plain = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: `Bearer ${relay.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: alias, stream: false, messages: [{ role: 'user', content: 'x' }] }) });
    assert.deepEqual(await plain.json(), { error: { message: 'OEP relay status 400' } });
    await assert.rejects(generateCompletion(relay, alias, 's', 'u', signal),
      (error: unknown) => error instanceof GenerateError && error.code === 'model-unavailable');
    next = () => new Response('busy', { status: 503 });
    await assert.rejects(generateCompletion(relay, alias, 's', 'u', signal),
      (error: unknown) => error instanceof GenerateError && error.code === 'model-unavailable');
    next = () => Response.json({ choices: [{ message: { content: null }, finish_reason: 'stop' }] });
    await assert.rejects(generateCompletion(relay, alias, 's', 'u', signal),
      (error: unknown) => error instanceof GenerateError && error.code === 'model-unavailable');
  } finally { await relay.close(); }
});

test('models.generate has no own timeout or count: only the caller signal ends it', async () => {
  const release = Promise.withResolvers<void>();
  const { relay } = await relayWith(() => completion('ok'));
  const slow = await startGateway({ url: 'https://synthetic-gateway.invalid', key: randomUUID(), alias, web: true, trace: () => {},
    fetch: async (_input, init) => {
      await new Promise<void>((resolve, reject) => {
        release.promise.then(resolve);
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
      return completion('late');
    } });
  try {
    const signal = new AbortController().signal;
    // Many calls in one job: no per-job count as models.complete has (8).
    for (let index = 0; index < 12; index++) assert.equal((await generateCompletion(relay, alias, 's', 'u ' + index, signal)).content, 'ok');
    const job = new AbortController();
    const pending = generateCompletion(slow, alias, 's', 'u', job.signal);
    job.abort('cancelled');
    await assert.rejects(pending, (reason: unknown) => reason === 'cancelled');
    release.resolve();
  } finally { await Promise.all([relay.close(), slow.close()]); }
});

test('the launcher relay for Applications uses the default alias and writes its own trace', async () => {
  const audit = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-app-models-'));
  const seen: string[] = [];
  const models = await startAppModels(audit, { url: 'https://synthetic-gateway.invalid', key: randomUUID(), alias, aliases: [alias, 'other'],
    fetch: async (_input, init) => {
      seen.push((JSON.parse(String(init?.body)) as { model: string }).model);
      return completion('done');
    } }, () => 'other', new ModelSeat(2));
  try {
    assert.deepEqual(await models.generate('s', 'u', new AbortController().signal), { content: 'done', finish: 'stop' });
    assert.deepEqual(seen, ['other']);
    assert.match(readFileSync(join(audit, 'app-models-gateway.jsonl'), 'utf8'), /"status":200/);
  } finally {
    await models.close();
    rmSync(audit, { recursive: true, force: true });
  }
});

type Call = (grant: unknown, method: string, params: Record<string, unknown>, job?: unknown) => Promise<unknown>;

function runtimeWith(generate?: (system: string, user: string, signal: AbortSignal) => Promise<GenerateResult>, knowledge?: unknown) {
  const registry = { current: () => true, onDeactivate: undefined } as unknown as ConstructorParameters<typeof PluginRuntime>[0];
  const runtime = new PluginRuntime(registry, tmpdir(), knowledge as never, () => { throw new Error('unused'); },
    undefined, undefined, undefined, { generate });
  const grant = (modelBroker?: string) => ({ id: 'example.generate', generation: 'g', owner: 'o', page: 'p', sources: new Map(),
    plugin: { manifest: { permissions: { operations: [], ...(modelBroker && { modelBroker }) }, components: {} } } });
  const job = () => ({ signal: new AbortController().signal, sources: new Map(), models: 0, writes: 0, drafts: 0 });
  return { call: runtime.call.bind(runtime) as Call, grant, job };
}

test('the runtime gives models.generate to worker jobs with modelBroker only, and maps failures to fixed codes', async () => {
  const calls: { system: string; user: string }[] = [];
  let fail: Error | undefined;
  const { call, grant, job } = runtimeWith(async (system, user) => {
    calls.push({ system, user });
    if (fail) throw fail;
    return { content: 'answer', finish: 'length' };
  });
  const allowed = grant('approved-gateway');
  const work = job();
  const refused = (code: string) => (error: unknown) => error instanceof PluginError && error.code === code;
  // A page (no job) cannot reach it, and a worker without the Gateway permission cannot either.
  await assert.rejects(call(allowed, 'models.generate', { system: 's', user: 'u' }), refused('runtime-forbidden'));
  await assert.rejects(call(grant(), 'models.generate', { system: 's', user: 'u' }, work), refused('runtime-forbidden'));
  await assert.rejects(runtimeWith().call(allowed, 'models.generate', { system: 's', user: 'u' }, work), refused('runtime-forbidden'));
  await assert.rejects(call(allowed, 'models.generate', { system: 's' }, work), refused('runtime-input'));
  await assert.rejects(call(allowed, 'models.generate', { system: 's', user: 'u', max_tokens: 5 }, work), refused('runtime-input'));
  // No call count and no prompt cap of its own: 20 calls with a 100,000-character prompt all run.
  const long = 'x'.repeat(100_000);
  for (let index = 0; index < 20; index++) {
    assert.deepEqual(await call(allowed, 'models.generate', { system: 's', user: long }, work), { content: 'answer', finish: 'length' });
  }
  assert.equal(calls.length, 20);
  fail = new GenerateError('context-too-long');
  await assert.rejects(call(allowed, 'models.generate', { system: 's', user: 'u' }, work), refused('context-too-long'));
  fail = new Error('anything else ' + upstreamSecret);
  await assert.rejects(call(allowed, 'models.generate', { system: 's', user: 'u' }, work), refused('model-unavailable'));
});

test('the frozen apps keep models.complete with its caps unchanged', async () => {
  const prompts: number[] = [];
  const knowledge = { propose: async (prompt: string) => { prompts.push(prompt.length); return { content: 'legacy' }; } };
  const { call, grant, job } = runtimeWith(undefined, knowledge);
  const allowed = grant('approved-gateway');
  const work = job();
  const refused = (code: string) => (error: unknown) => error instanceof PluginError && error.code === code;
  await assert.rejects(call(allowed, 'models.complete', { prompt: 'x'.repeat(4_001) }, work), refused('runtime-input'));
  await assert.rejects(call(allowed, 'models.complete', { prompt: 'p', input: 'x'.repeat(24_001) }, work), refused('runtime-input'));
  const fresh = job();
  for (let index = 0; index < 8; index++) assert.deepEqual(await call(allowed, 'models.complete', { prompt: 'p' }, fresh), { content: 'legacy' });
  await assert.rejects(call(allowed, 'models.complete', { prompt: 'p' }, fresh), refused('runtime-forbidden'));
});
