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
