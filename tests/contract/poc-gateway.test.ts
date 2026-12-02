import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import type { GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { bufferedCompletion, CompletionFormatError, redactFields } from '../../scripts/phase0/probe-redaction.ts';
import { nonceMarker, safeModelText } from '../../apps/adapter/src/opencode/tool-transport.ts';

test('text redaction withholds a case-insensitive or escaped credential prefix of eight characters or more', () => {
  const redact = redactFields(['sample-value-complete']);
  assert.equal(redact.text('Output: SAMPLE-VAL'), 'Output: ');
  // "sample-v" percent-encoded, ending inside the next escape.
  assert.equal(redact.text('Output: %73%61%6d%70%6c%65%2d%76%6'), 'Output: ');
  // Fewer than eight characters of the key are ordinary text, and so is an unfinished escape behind them.
  for (const text of ['Output: sample-', 'Output: %73%61%6', 'Progress: 50%', 'Saved to C:' + '\\', 's']) {
    assert.equal(redact.text(text), text);
  }
  assert.equal(redact.text(String.raw`Output: \u0073ample-valu`), 'Output: ');
  assert.equal(redact.text('Output: sample-value-complete'), '[redacted]');
  assert.equal(redact.text('Output: safe answer.'), 'Output: safe answer.');
  // The plain form is for identifiers and never cuts.
  assert.equal(redact('Output: SAMPLE-VAL'), 'Output: SAMPLE-VAL');
});

test('Relay restricts path, credential, model and redirects, and reports all upstream failures', async () => {
  const traces: GatewayTrace[] = [];
  let calls = 0;
  let nextStatus = 200;
  const key = randomBytes(24).toString('hex');
  const relay = await startGateway({
    url: 'http://example.invalid/v1', key, alias: 'synthetic-model', trace: (trace) => traces.push(trace),
    fetch: async (input, init) => {
      calls++;
      assert.equal(String(input), 'http://example.invalid/v1/chat/completions');
      assert.equal(init?.redirect, 'manual');
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${key}`);
      if (nextStatus === 200) return Response.json({ choices: [{ message: { content: key } }] });
      return new Response(key, { status: nextStatus, headers: { location: 'http://redirect.invalid/' } });
    },
  });
  async function post(model = 'synthetic-model', path = 'chat/completions', token = relay.key) {
    return fetch(`${relay.baseURL}/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Synthetic only' }] }),
    });
  }
  try {
    assert.equal((await post('other-model')).status, 400);
    assert.equal((await post(undefined, 'models')).status, 404);
    assert.equal((await post(undefined, undefined, 'denied')).status, 401);
    assert.equal(calls, 0);
    const success = await post();
    assert.equal(success.status, 200);
    assert.match(await success.text(), /\[redacted\]/);
    for (const status of [302, 400, 401, 403, 429, 500, 503]) {
      nextStatus = status;
      const response = await post();
      assert.equal(response.status, status === 302 ? 502 : status);
      assert.ok(!(await response.text()).includes(key));
      assert.equal(traces.at(-1)?.upstreamStatus, status);
    }
    assert.equal(calls, 8);
    assert.equal(traces.length, 11);
  } finally { await relay.close(); }
});

test('An empty upstream completion stays HTTP 200 and records usage without content', async () => {
  const trace = Promise.withResolvers<GatewayTrace>();
  const body = [
    { choices: [{ index: 0, delta: { role: 'assistant', content: '', reasoning_content: 'Internal reasoning' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37 } },
  ].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
  const relay = await startGateway({
    url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic-model', trace: trace.resolve,
    fetch: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  });
  try {
    const response = await fetch(`${relay.baseURL}/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${relay.key}` },
      body: JSON.stringify({ model: 'synthetic-model', stream: true, messages: [{ role: 'user', content: 'Synthetic only' }] }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /\[DONE\]/);
    const result = await trace.promise;
    assert.equal(result.upstreamStatus, 200);
    assert.equal(result.output, 'empty');
    assert.equal(result.finishReason, 'stop');
    assert.equal(result.error, undefined);
    assert.deepEqual(result.tokens, { prompt: 30, completion: 7, total: 37 });
  } finally { await relay.close(); }
});

test('Buffered redaction protects raw and escaped markers at every SSE frame boundary', async () => {
  const marker = randomBytes(10).toString('hex');
  const redact = redactFields([marker]);
  const escaped = Array.from(marker, (character) => '%25' + character.charCodeAt(0).toString(16)).join('');
  for (const representation of [marker, escaped]) {
    for (let split = 0; split <= representation.length; split++) {
      const parts = ['合成 ' + representation.slice(0, split), representation.slice(split) + ' 文字'];
      const frames = parts.map((content) => ({ choices: [{ index: 0, delta: { content } }] }));
      const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
      const result = await bufferedCompletion(new Response(body), redact) as typeof frames;
      assert.equal(result.map((frame) => frame.choices[0].delta.content).join(''), '[redacted]');
    }
  }
});

const sseBody = (frames: unknown[], done = true) =>
  frames.map(frame => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : '');
const argumentsOf = (frames: Record<string, unknown>[]) => {
  const calls = new Map<number, { id?: string; name?: string; args: string }>();
  for (const frame of frames) for (const choice of frame.choices as { delta?: { tool_calls?: { index: number; id?: string;
    function: { name?: string; arguments?: string } }[] } }[]) {
    for (const chunk of choice.delta?.tool_calls ?? []) {
      const call = calls.get(chunk.index) ?? { args: '' };
      if (chunk.id) call.id = chunk.id;
      if (chunk.function.name) call.name = chunk.function.name;
      call.args += chunk.function.arguments ?? '';
      calls.set(chunk.index, call);
    }
  }
  return [...calls.values()];
};
const relayStream = async (body: string, run: (response: Response) => Promise<void>) => {
  const trace = Promise.withResolvers<GatewayTrace>();
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic-model',
    trace: trace.resolve, fetch: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }) });
  try {
    await run(await fetch(`${relay.baseURL}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${relay.key}` },
      body: JSON.stringify({ model: 'synthetic-model', stream: true, messages: [{ role: 'user', content: 'Synthetic only' }] }) }));
    return await trace.promise;
  } finally { await relay.close(); }
};

// Live acceptance A4 (1.0.32): writing a real Workflow file streamed thousands of small frames. With the envelope of every
// frame the raw stream passed the earlier 2 MB cap and the relay answered 502 invalid-completion, so the model fell back
// to a placeholder draft.
test('A large tool call streamed in tiny frames passes the relay, merged into few frames', async () => {
  const content = JSON.stringify({ kind: 'workflow', steps: Array.from({ length: 400 }, (_, index) => ({ capability: 'oep/value@1.0.0',
    inputs: { value: { source: 'fixed', value: `synthetic step ${index} ${'x'.repeat(40)}` } } })) });
  const args = JSON.stringify({ build: '0d6c1c8e-6a52-4d6e-9f39-9a1b6e1d2c3f', path: 'workflow.json', content });
  const envelope = { id: 'chatcmpl-' + 'a'.repeat(28), object: 'chat.completion.chunk', created: 1, model: 'synthetic-model',
    system_fingerprint: 'fp_synthetic', obfuscation: 'b'.repeat(40) };
  const pieces = args.match(/[\s\S]{1,3}/g)!;
  const frames = [
    { ...envelope, choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call-big', type: 'function',
      function: { name: 'oep_build_write', arguments: '' } }] }, finish_reason: null }] },
    ...pieces.map(piece => ({ ...envelope, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: piece } }] },
      finish_reason: null }] })),
    { ...envelope, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    { ...envelope, choices: [], usage: { prompt_tokens: 1, completion_tokens: pieces.length, total_tokens: pieces.length + 1 } },
  ];
  const body = sseBody(frames);
  assert.ok(Buffer.byteLength(body) > 4 * 1024 * 1024, 'The synthetic stream is larger than the old 2 MB cap');
  const result = await bufferedCompletion(new Response(body), value => value);
  assert.ok(result.length <= 4, `merged into ${result.length} frames`);
  assert.deepEqual(argumentsOf(result), [{ id: 'call-big', name: 'oep_build_write', args }]);
  const recorded = await relayStream(body, async response => {
    assert.equal(response.status, 200);
    const relayed = (await response.text()).split('\n\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    assert.deepEqual(argumentsOf(relayed), [{ id: 'call-big', name: 'oep_build_write', args }]);
  });
  assert.equal(recorded.error, undefined);
  assert.equal(recorded.output, 'tool');
  assert.equal(recorded.finishReason, 'tool_calls');
});

test('Gateway stream variations are accepted: no choices, no index, no [DONE], repeated tool identity, nulls and parallel calls', async () => {
  const frames = [
    { id: 'meta', object: 'chat.completion.chunk', created: 1, model: 'synthetic-model' },
    '',
    { choices: [{ delta: { role: 'assistant', content: 'Checking ', function_call: null, tool_calls: null }, finish_reason: null }] },
    { choices: [{ delta: { content: 'two tools.' } }] },
    // Every chunk repeats id, type and name; the second call has no index at all and starts with a new id.
    { choices: [{ index: 0, delta: { tool_calls: [{ id: 'call-a', type: 'function', function: { name: 'oep_status', arguments: '' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: 'call-a', type: 'function', function: { name: 'oep_status', arguments: '{}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: 'call-b', type: 'function',
      function: { name: 'oep_capability_format', arguments: '{"kind":' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ id: null, type: null, function: { name: null, arguments: '"workflow"}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: null },
  ];
  const body = ': keep-alive\n\n' + sseBody(frames, false);
  const result = await bufferedCompletion(new Response(body), value => value);
  assert.deepEqual(argumentsOf(result), [{ id: 'call-a', name: 'oep_status', args: '{}' },
    { id: 'call-b', name: 'oep_capability_format', args: '{"kind":"workflow"}' }]);
  const text = result.flatMap(frame => (frame.choices as { delta?: { content?: string } }[]).map(choice => choice.delta?.content ?? '')).join('');
  assert.equal(text, 'Checking two tools.');
  // Continuation chunks carry no identity, as the relay's call check and OpenCode expect.
  for (const frame of result) for (const choice of frame.choices as { delta?: { tool_calls?: Record<string, unknown>[] } }[]) {
    for (const chunk of choice.delta?.tool_calls ?? []) {
      if (!chunk.id) assert.deepEqual(Object.keys(chunk).sort(), ['function', 'index'], JSON.stringify(chunk));
    }
  }
  const recorded = await relayStream(body, async response => {
    assert.equal(response.status, 200);
    await response.body?.cancel();
  });
  assert.deepEqual([recorded.error, recorded.output, recorded.finishReason], [undefined, 'tool', 'tool_calls']);
  // Arguments that are not JSON stay text, so the scoped relay can answer the call with the reason.
  const garbled = await bufferedCompletion(new Response(sseBody([{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-c',
    type: 'function', function: { name: 'oep_status', arguments: '{"cut' } }] }, finish_reason: 'length' }] }])), value => value);
  assert.deepEqual(argumentsOf(garbled), [{ id: 'call-c', name: 'oep_status', args: '{"cut' }]);
  // Real failures still fail, with a fixed reason code in the trace.
  const failures = [[sseBody([{ error: { message: 'upstream failed' } }]), 'error-frame'],
    [sseBody([{ choices: [{ index: 0, delta: { content: 'cut' } }] }], false), 'incomplete'], ['data: {not json\n\n', 'invalid-json']] as const;
  for (const [failing, issue] of failures) {
    await assert.rejects(bufferedCompletion(new Response(failing), value => value), (error: CompletionFormatError) => error.issue === issue);
    const trace = await relayStream(failing, async response => {
      assert.equal(response.status, 502);
      await response.body?.cancel();
    });
    assert.deepEqual([trace.error, trace.issue], ['invalid-completion', issue]);
  }
});
test('the model-text sanitizer handles transport markers, full values, and withheld suffixes in order', () => {
  const marker = nonceMarker('b'.repeat(64));
  const redact = redactFields(['SAMPLE-VALUE-XYZ']).text;
  const safe = (value: string) => safeModelText(value, redact);
  for (const [value, expected] of [
    ['Synthetic output: SAMPLE-VAL' + marker, 'Synthetic output: '],
    ['Synthetic output: SAMPLE-' + marker + 'VALUE-XYZ', '[redacted]'],
    ['Synthetic output.' + marker, 'Synthetic output.'],
  ]) {
    assert.equal(safe(value), expected);
    assert.equal(safe(expected), expected);
  }
});
