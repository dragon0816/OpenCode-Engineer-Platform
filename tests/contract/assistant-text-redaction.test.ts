import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { historyLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { nonceMarker } from '../../apps/adapter/src/opencode/tool-transport.ts';
import { keyPrefixFloor, redactFields } from '../../scripts/phase0/probe-redaction.ts';

// A local gateway address, as OEP's built-in gateway uses, and synthetic keys only.
const gatewayUrl = 'http://127.0.0.1:4100/v1';
const gatewayKey = 'sk-synthetic-' + randomBytes(12).toString('hex');
const frame = (value: object) => 'data: ' + JSON.stringify(value) + '\n\n';
const streamed = (content: string) => new Response(
  frame({ choices: [{ index: 0, delta: { role: 'assistant', content } }] }) +
  frame({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n',
  { status: 200, headers: { 'content-type': 'text/event-stream' } });
const whole = (content: string) => Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] });
const streamedText = async (response: Response) => [...(await response.text()).matchAll(/^data: (\{.*\})$/gm)]
  .map(match => JSON.parse(match[1]).choices?.[0]?.delta?.content ?? '').join('');

test('a complete answer keeps its last characters when they start the gateway address or a key', { timeout: 20_000 }, async t => {
  let answer = '';
  let stream = true;
  const relay = await startGateway({ url: gatewayUrl, key: gatewayKey, alias: 'synthetic', web: true, trace: () => {},
    fetch: async () => stream ? streamed(answer) : whole(answer) });
  t.after(() => relay.close());
  const marker = turnMarker('complete');
  relay.setTurnBoundary({ id: 'complete', marker, limits: historyLimitDefaults, signal: new AbortController().signal });
  const answers = [
    'Save it under the project path',        // "h" starts the gateway URL
    'The retry count is 1',                   // "1" starts the gateway host
    'See http://127.0.0.',                    // a longer prefix of the URL
    'Run it with bash',
    'Thanks',                                 // "s" starts the gateway key
    'The variable name starts with sk-',
    'Ends with ' + relay.key.slice(0, 1),     // the relay's own key
    'Ends with ' + relay.key.slice(0, 7),     // fewer characters than count as part of a key
    'Progress: 50%',                          // an unfinished escape with no key in front of it
    '完成，共 1',
  ];
  for (stream of [true, false]) for (answer of answers) {
    const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream, messages: [{ role: 'user', content: 'Question' + marker }] }) });
    assert.equal(response.status, 200);
    const forwarded = stream ? await streamedText(response) : (await response.json()).choices[0].message.content;
    assert.equal(forwarded, answer, stream ? 'streamed' : 'not streamed');
    assert.equal(relay.redact(answer), answer, 'the transcript shows the same text');
  }
  // Whole secrets are still replaced in complete text, and an end that is eight or more characters of a key is withheld.
  for (const [leaked, expected] of [['The key is ' + gatewayKey, '[redacted]'], ['Relay ' + relay.key + '.', '[redacted]'],
    ['Open ' + gatewayUrl, '[redacted]'], ['Ends with ' + relay.key.slice(0, 12), 'Ends with '],
    ['The key is ' + gatewayKey.slice(0, -2), 'The key is ']]) {
    answer = leaked;
    for (stream of [true, false]) {
      const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
        headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'synthetic', stream, messages: [{ role: 'user', content: 'Question' + marker }] }) });
      assert.equal(stream ? await streamedText(response) : (await response.json()).choices[0].message.content, expected, leaked);
      assert.equal(relay.redact(leaked), expected);
    }
  }
});

test('an interrupted partial withholds a trailing key prefix, and keeps text that only starts a key or the gateway address', { timeout: 20_000 }, async t => {
  let content = '';
  const reading = { current: Promise.withResolvers<void>() };
  const relay = await startGateway({ url: gatewayUrl, key: gatewayKey, alias: 'synthetic', web: true, trace: () => {},
    fetch: async (_url, init) => {
      const signal = init?.signal;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from(frame({ choices: [{ index: 0, delta: { role: 'assistant', content } }] })));
          signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        pull() { reading.current.resolve(); },
      }), { headers: { 'content-type': 'text/event-stream' } });
    } });
  t.after(() => relay.close());
  const cases: [string, string][] = [
    ['Partial answer ending with a path', 'Partial answer ending with a path'],
    ['The retry count is 1', 'The retry count is 1'],
    ['See http://127.0.0.', 'See http://127.0.0.'],
    ['The key is ' + gatewayKey.slice(0, 16), 'The key is '],
    ['The key is ' + gatewayKey.slice(0, 10).toUpperCase(), 'The key is '],
    ['Relay ' + relay.key.slice(0, 20), 'Relay '],
    // A stopped answer mostly ends in the middle of a word. Its last letters stay, also when a key starts with them.
    ['Thanks', 'Thanks'],
    ['The key is ' + gatewayKey.slice(0, 3).toUpperCase(), 'The key is ' + gatewayKey.slice(0, 3).toUpperCase()],
    ['Ends with ' + relay.key.slice(0, 1), 'Ends with ' + relay.key.slice(0, 1)],
    ['The key is ' + gatewayKey + ' and more', '[redacted]'],
  ];
  for (const [index, [sent, expected]] of cases.entries()) {
    content = sent;
    reading.current = Promise.withResolvers<void>();
    const stop = new AbortController();
    const partial: string[] = [];
    const id = 'partial-' + index;
    const marker = turnMarker(id);
    const end = relay.setTurnBoundary({ id, marker, limits: historyLimitDefaults, signal: stop.signal,
      interruptedText: (text: string) => partial.push(text) });
    const pending = fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: true, messages: [{ role: 'user', content: 'Question' + marker }] }) });
    try {
      await reading.current.promise;
      await new Promise(resolve => setImmediate(resolve));
    } finally { stop.abort(); }
    await (await pending).body?.cancel();
    end?.();
    assert.deepEqual(partial, expected ? [expected] : [], sent);
  }
});

test('prefix withholding needs a meaningful length and applies only to the values named as keys', () => {
  const redact = redactFields(['a3f9c2d47b1e88aa', 'sk-test-00000000', 'http://127.0.0.1:4100', '127.0.0.1'],
    ['a3f9c2d47b1e88aa', 'sk-test-00000000']);
  for (const text of ['Here is the data', 'Total: 123', 'Saved as report.xls', 'Thanks', '完成，共 3', 'see docs', 'x = a3', 'path', 'is 1',
    'Saved under the path', 'The count is 1', 'http://127.0.0.', 'token sk-test', 'x = a3f9c2d']) {
    assert.equal(redact(text), text);
    assert.equal(redact.text(text), text);
  }
  assert.equal(redact.text('x = a3f9c2d4'), 'x = ');
  assert.equal(redact.text('token sk-test-00'), 'token ');
  assert.equal(redact.text('token SK-TEST-0000000'), 'token ');
  assert.equal(redact.text('token sk-test-00000000'), '[redacted]');
  assert.equal(redact('Open http://127.0.0.1:4100/v1'), '[redacted]');
  // Identifiers and other fixed values use the plain form, which never cuts.
  assert.equal(redact('token sk-test-00'), 'token sk-test-00');
  // Cleaning text twice withholds nothing more.
  assert.equal(redact.text(redact.text('x = a3f9c2d4')), 'x = ');
  // Of a key shorter than sixteen characters half counts, and never fewer than four characters.
  assert.deepEqual(['sk-1234', 'abcdefghijkl', 'x'.repeat(16), 'x'.repeat(64), 'abc'].map(keyPrefixFloor), [4, 6, 8, 8, 4]);
  const short = redactFields(['sk-1234']);
  assert.equal(short.text('The key is sk-1'), 'The key is ');
  assert.equal(short.text('The key is sk-123'), 'The key is ');
  assert.equal(short.text('The name starts with sk-'), 'The name starts with sk-');
  assert.equal(short.text('The key is sk-1234'), '[redacted]');
  // A key of four characters or fewer has no prefix that counts: it is only replaced whole.
  const tiny = redactFields(['abcd']);
  for (const text of ['cab', 'the abc', 'a']) assert.equal(tiny.text(text), text);
  assert.equal(tiny.text('the abcd'), '[redacted]');
});

// Reviewer probe (round 6): a completion the provider cut at its output limit is cut-off text, but it was forwarded as
// complete text, so the start of a key at the cut reached OpenCode. Streamed and whole completions both did this.
const cutAnswer = (content: string, finish: string | null, stream: boolean, toolArguments?: string) => {
  const calls = toolArguments === undefined ? undefined
    : [{ index: 0, id: 'call-synthetic', type: 'function', function: { name: 'synthetic_tool', arguments: toolArguments } }];
  if (!stream) return Response.json({ choices: [{ index: 0, ...(finish && { finish_reason: finish }),
    message: { role: 'assistant', content, ...(calls && { tool_calls: calls }) } }] });
  return new Response(
    frame({ choices: [{ index: 0, delta: { role: 'assistant', content, ...(calls && { tool_calls: calls }) } }] }) +
    (finish ? frame({ choices: [{ index: 0, delta: {}, finish_reason: finish }] }) : '') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } });
};

test('a completion withholds a trailing key prefix whatever its finish reason, streamed or whole', { timeout: 30_000 }, async t => {
  let answer: () => Response = () => whole('');
  const relay = await startGateway({ url: gatewayUrl, key: gatewayKey, alias: 'synthetic', web: true, trace: () => {}, fetch: async () => answer() });
  t.after(() => relay.close());
  const marker = turnMarker('cut');
  relay.setTurnBoundary({ id: 'cut', marker, limits: historyLimitDefaults, signal: new AbortController().signal });
  const ask = async (stream: boolean) => {
    const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream, messages: [{ role: 'user', content: 'Question' + marker }] }) });
    assert.equal(response.status, 200);
    return response.text();
  };
  const read = (body: string, stream: boolean) => stream
    ? [...body.matchAll(/^data: (\{.*\})$/gm)].map(match => JSON.parse(match[1]).choices?.[0]?.delta?.content ?? '').join('')
    : JSON.parse(body).choices[0].message.content;
  const prefix = gatewayKey.slice(0, -2);
  const url = 'See https://another.example/?api_key=';
  for (const stream of [true, false]) {
    // Every reason: a cut, a completed message, a turn to a tool, and a choice that ends without any reason.
    for (const finish of ['length', 'content_filter', 'max_tokens', 'error', null, 'stop', 'tool_calls', 'function_call']) {
      answer = () => cutAnswer(url + prefix, finish, stream, finish === 'tool_calls' ? '{"path":"notes"}' : undefined);
      const body = await ask(stream);
      assert.equal(body.includes(prefix), false, `${finish} ${stream ? 'streamed' : 'whole'} forwards no key prefix`);
      assert.equal(read(body, stream), url);
    }
    // The key's own escaping in a URL is cut as well: a split percent escape and an escaped prefix are withheld.
    const escapedKey = 'sk-synthetic/' + gatewayKey.slice(13);
    relay.addMarker(escapedKey);
    for (const tail of [encodeURIComponent(escapedKey).slice(0, 15), encodeURIComponent(escapedKey).slice(0, 14)]) {
      answer = () => cutAnswer(url + tail, 'length', stream);
      assert.equal(read(await ask(stream), stream), url, 'cut at ' + tail);
    }
    // One character of a key is ordinary text, also where the provider cut the answer.
    answer = () => cutAnswer(url + gatewayKey.slice(0, 1), 'length', stream);
    assert.equal(read(await ask(stream), stream), url + gatewayKey.slice(0, 1));
    // Arguments cut in the middle of a key are not valid JSON any more; they are cleaned as the text they are.
    answer = () => cutAnswer('', 'length', stream, '{"url":"https://another.example/?api_key=' + prefix);
    const cutCall = await ask(stream);
    assert.equal(cutCall.includes(prefix), false, 'cut tool arguments forward no key prefix');
    assert.ok(cutCall.includes('another.example'));
    // A whole key inside a URL is replaced whatever the finish reason, plain or percent-encoded, in text and arguments.
    for (const finish of ['stop', 'length']) {
      for (const leaked of [url + gatewayKey + '&page=2', 'https://another.example/' + gatewayKey + '/files',
        'https://user:' + gatewayKey + '@another.example/', url + encodeURIComponent(escapedKey) + '&page=2']) {
        answer = () => cutAnswer(leaked, finish, stream);
        const body = await ask(stream);
        assert.equal(body.includes(gatewayKey) || body.includes(encodeURIComponent(escapedKey)), false, 'whole key in ' + finish);
        assert.equal(read(body, stream), '[redacted]');
        answer = () => cutAnswer('', finish === 'stop' ? 'tool_calls' : finish, stream, JSON.stringify({ url: leaked }));
        const call = await ask(stream);
        assert.equal(call.includes(gatewayKey) || call.includes(encodeURIComponent(escapedKey)), false, 'whole key in arguments');
      }
    }
    // Messages keep their last characters when those are only the first few of a key.
    for (const finish of ['stop', 'tool_calls', 'function_call', 'length']) {
      const complete = 'The variable name starts with sk-';
      answer = () => cutAnswer(complete, finish, stream, finish === 'tool_calls' ? '{"path":"notes"}' : undefined);
      assert.equal(read(await ask(stream), stream), complete, finish);
    }
  }
});

// Reviewer probes (round 7). Text that ended in a key minus its last two characters was forwarded when the completion
// went on to a tool call: `tool_calls` and `function_call` counted as complete and skipped the prefix rule.
const nearCompleteKey = 'synthetic-review-prefix-1234567890ABCDEF0123456789';
const nearComplete = nearCompleteKey.slice(0, -2);
const sse = (...frames: object[]) => new Response(frames.map(frame).join('') + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });
const choice = (payload: object, reason?: string) => ({ index: 0, ...payload, ...(reason !== undefined && { finish_reason: reason }) });
const syntheticCall = (args: string) => ({ index: 0, id: 'synthetic-call', type: 'function', function: { name: 'synthetic_tool', arguments: args } });

async function probeRelay(t: { after: (cleanup: () => Promise<void>) => void }, upstream: () => Response, scoped = false) {
  const relay = await startGateway({ url: 'https://example.invalid/v1', key: nearCompleteKey, alias: 'synthetic', web: true,
    managed: scoped, scoped, trace: () => {}, fetch: async () => upstream() });
  t.after(() => relay.close());
  const marker = turnMarker('synthetic-turn');
  const nonce = 'synthetic-policy-nonce';
  relay.setTurnBoundary({ id: 'synthetic-turn', marker, limits: historyLimitDefaults, signal: new AbortController().signal,
    ...(scoped && { scope: { nonce, model: 'synthetic', permissions: [{ action: 'synthetic_tool', resource: '*', effect: 'allow' }],
      live: () => true } }) } as Parameters<typeof relay.setTurnBoundary>[0]);
  return async (stream: boolean) => {
    const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream, messages: [{ role: 'user', content: 'Question' + marker + (scoped ? nonceMarker(nonce) : '') }],
        ...(scoped && { tools: [{ type: 'function', function: { name: 'synthetic_tool', parameters: { type: 'object' } } }] }) }) });
    assert.equal(response.status, 200);
    return response.text();
  };
}
/** The assistant text and the tool-call arguments of a relayed completion, streamed or whole. */
function relayed(body: string, stream: boolean) {
  type Payload = { content?: string; tool_calls?: { function?: { arguments?: string } }[]; function_call?: { arguments?: string } };
  const payloads: Payload[] = stream
    ? [...body.matchAll(/^data: (\{.*\})$/gm)].flatMap(match => JSON.parse(match[1]).choices?.[0]?.delta ?? [])
    : [JSON.parse(body).choices[0].message];
  return { text: payloads.map(payload => payload.content ?? '').join(''),
    args: payloads.map(payload => (payload.tool_calls?.[0]?.function?.arguments ?? '') + (payload.function_call?.arguments ?? '')).join('') };
}

test('text that ends in a near-complete key is withheld before a tool call, for every finish reason, streamed or whole', { timeout: 30_000 }, async t => {
  let stream = true;
  let reason: string | undefined;
  const content = 'See https://test.invalid/?api_key=' + nearComplete;
  const fn = { name: 'synthetic_tool', arguments: '{}' };
  const send = await probeRelay(t, () => {
    const tool = reason === 'tool_calls' ? { tool_calls: [syntheticCall('{}')] } : reason === 'function_call' ? { function_call: fn } : {};
    return stream ? sse({ choices: [choice({ delta: { role: 'assistant', content } })] },
      { choices: [choice({ delta: tool })] }, { choices: [choice({ delta: {} }, reason)] }) :
      Response.json({ choices: [choice({ message: { role: 'assistant', content, ...tool } }, reason)] });
  });
  for (stream of [true, false]) {
    for (reason of ['tool_calls', 'function_call', 'stop', 'length', 'content_filter', 'unknown', undefined]) {
      const body = await send(stream);
      assert.equal(body.includes(nearComplete), false, `${stream ? 'SSE' : 'JSON'} ${reason}`);
      assert.equal(relayed(body, stream).text, 'See https://test.invalid/?api_key=', `${stream ? 'SSE' : 'JSON'} ${reason}`);
      if (reason === 'tool_calls') assert.ok(body.includes('synthetic-call'), 'the tool call itself is forwarded');
    }
  }
});

test('the scoped relay withholds a near-complete key in front of an authorized tool call', { timeout: 30_000 }, async t => {
  const send = await probeRelay(t, () => sse(
    { choices: [choice({ delta: { role: 'assistant', content: 'See https://test.invalid/?api_key=' + nearComplete } })] },
    { choices: [choice({ delta: { tool_calls: [syntheticCall('{}')] } })] },
    { choices: [choice({ delta: {} }, 'tool_calls')] }), true);
  const output = await send(true);
  assert.ok(output.includes('synthetic-call'));
  assert.equal(output.includes(nearComplete), false);
  assert.equal(relayed(output, true).text, 'See https://test.invalid/?api_key=');
});

test('tool-call arguments withhold a near-complete key in a value, and ordinary endings stay, streamed or whole', { timeout: 30_000 }, async t => {
  let stream = true;
  let content = '';
  let args = '';
  let split = false;
  const send = await probeRelay(t, () => {
    if (!stream) return Response.json({ choices: [choice({ message: { role: 'assistant', content, tool_calls: [syntheticCall(args)] } }, 'tool_calls')] });
    // The arguments arrive in two pieces, cut inside the key, as providers stream them.
    const cut = split ? args.indexOf(nearComplete) + 20 : args.length;
    return sse({ choices: [choice({ delta: { role: 'assistant', content, tool_calls: [syntheticCall(args.slice(0, cut))] } })] },
      { choices: [choice({ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(cut) } }] } })] },
      { choices: [choice({ delta: {} }, 'tool_calls')] });
  });
  for (stream of [true, false]) {
    // A value that ends in the key minus two characters: valid JSON stays valid, and only that value loses its end.
    content = '';
    args = JSON.stringify({ url: 'https://test.invalid/?api_key=' + nearComplete, path: 'notes' });
    for (split of [true, false]) {
      const body = await send(stream);
      assert.equal(body.includes(nearComplete), false, stream ? 'SSE' : 'JSON');
      assert.deepEqual(JSON.parse(relayed(body, stream).args), { url: 'https://test.invalid/?api_key=', path: 'notes' });
    }
    // Arguments that are not JSON are cleaned as the text they are.
    args = '{"url":"https://test.invalid/?api_key=' + nearComplete;
    const garbled = await send(stream);
    assert.equal(garbled.includes(nearComplete), false);
    assert.equal(relayed(garbled, stream).args, '{"url":"https://test.invalid/?api_key=');
    // Ordinary text in front of a tool call and ordinary argument values keep every character. "s" starts the key.
    for (content of ['Let me check the files', 'Thanks', 'Step 1', 'Reading the path', 'It starts with ' + nearCompleteKey.slice(0, 7)]) {
      args = JSON.stringify({ path: 'notes', query: 'files', id: nearCompleteKey.slice(0, 7) });
      const body = await send(stream);
      assert.deepEqual(relayed(body, stream), { text: content, args });
    }
  }
});
