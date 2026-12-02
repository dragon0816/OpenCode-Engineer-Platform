import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { historyLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { redactFields } from '../../scripts/phase0/probe-redaction.ts';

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
    'Ends with ' + relay.key.slice(0, 12),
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
  // Whole secrets are still replaced in complete text.
  for (const leaked of ['The key is ' + gatewayKey, 'Relay ' + relay.key + '.', 'Open ' + gatewayUrl]) {
    answer = leaked;
    stream = true;
    const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream, messages: [{ role: 'user', content: 'Question' + marker }] }) });
    assert.equal(await streamedText(response), '[redacted]');
  }
});

test('an interrupted partial withholds a trailing key prefix, and keeps text that only starts the gateway address', { timeout: 20_000 }, async t => {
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
    ['The key is ' + gatewayKey.slice(0, 3).toUpperCase(), 'The key is '],
    ['Relay ' + relay.key.slice(0, 20), 'Relay '],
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

test('prefix withholding applies only to cut-off text and only to the values named as keys', () => {
  const redact = redactFields(['a3f9c2d47b1e88aa', 'sk-test-00000000', 'http://127.0.0.1:4100', '127.0.0.1'],
    ['a3f9c2d47b1e88aa', 'sk-test-00000000']);
  for (const text of ['Here is the data', 'Total: 123', 'Saved as report.xls', 'Thanks', '完成，共 3', 'see docs', 'x = a3', 'path', 'is 1']) {
    assert.equal(redact(text), text);
  }
  for (const text of ['Saved under the path', 'The count is 1', 'http://127.0.0.']) assert.equal(redact.partial(text), text);
  assert.equal(redact.partial('x = a3'), 'x = ');
  assert.equal(redact.partial('token sk-test-00'), 'token ');
  assert.equal(redact.partial('token sk-test-00000000'), '[redacted]');
  assert.equal(redact('Open http://127.0.0.1:4100/v1'), '[redacted]');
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

test('a completion cut off by the provider withholds a trailing key prefix, streamed or whole', { timeout: 30_000 }, async t => {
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
    // Every reason that is not a completed message, and a choice that ends without any reason.
    for (const finish of ['length', 'content_filter', 'max_tokens', 'error', null]) {
      answer = () => cutAnswer(url + prefix, finish, stream);
      const body = await ask(stream);
      assert.equal(body.includes(prefix), false, `${finish} ${stream ? 'streamed' : 'whole'} forwards no key prefix`);
      assert.equal(read(body, stream), url);
    }
    // The key's own escaping in a URL is cut as well: a split percent escape and an escaped prefix are withheld.
    const escapedKey = 'sk-synthetic/' + gatewayKey.slice(13);
    relay.addMarker(escapedKey);
    for (const tail of [encodeURIComponent(escapedKey).slice(0, 15), encodeURIComponent(escapedKey).slice(0, 14), gatewayKey.slice(0, 1)]) {
      answer = () => cutAnswer(url + tail, 'length', stream);
      assert.equal(read(await ask(stream), stream), url, 'cut at ' + tail);
    }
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
    // Complete messages keep their last characters: `stop`, and text that ends where the model turned to a tool.
    for (const finish of ['stop', 'tool_calls', 'function_call']) {
      const complete = 'The variable name starts with sk-';
      answer = () => cutAnswer(complete, finish, stream, finish === 'tool_calls' ? '{"path":"notes"}' : undefined);
      assert.equal(read(await ask(stream), stream), complete, finish);
    }
  }
});
