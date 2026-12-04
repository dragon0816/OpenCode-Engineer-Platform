// A conversation whose recorded context use nears the model limit must keep answering. OpenCode's automatic compaction
// would send its own summary request, which carries no OEP turn nonce; the scoped relay refuses it (409) and every
// later turn in that conversation failed (1.0.21 regression on long Main conversations). A synthetic model reports
// near-limit usage on the first turn; the second turn must still reach the model as an ordinary OEP turn.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { statusTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const alias = 'synthetic-long';
// The OEP relay model declares a 32,000-token context. A first turn that used nearly all of it puts the conversation
// past any automatic compaction threshold for the next turn.
const usage = { prompt_tokens: 31_000, completion_tokens: 40, total_tokens: 31_040 };

function stream(model: string, text: string) {
  const frame = (value: object) => `data: ${JSON.stringify({ id: 'chatcmpl-oep-long', object: 'chat.completion.chunk', created: 1, model, ...value })}\n\n`;
  return new Response(frame({ choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }) +
    frame({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + frame({ choices: [], usage }) + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });
}

test('a conversation near the context limit keeps answering without an unscoped compaction request', {
  timeout: 300_000, skip: process.platform !== 'win32',
}, async () => {
  const root = join(dataDirectory(), 'long-conversation');
  mkdirSync(root, { recursive: true });
  const prompts: string[] = [];
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    const body = String(init?.body);
    if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    const { model, messages } = JSON.parse(body) as WireRequest;
    const last = JSON.stringify(messages.findLast(message => message.role === 'user')?.content ?? '');
    const turn = /LONG-TURN-(\d)/.exec(last)?.[1];
    prompts.push(turn ?? 'other');
    return stream(model, `Synthetic answer ${turn ?? 'other'}`);
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const created = await api.post('/api/sessions', { agent: 'inspector' });
      assert.equal(created.status, 201);
      const { id } = await created.json() as { id: string };
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', id));
      const route = '/api/sessions/' + id;
      const send = async (turn: number) => {
        const cursor = runtime.gatewaySince(0).length;
        assert.equal((await api.post(route + '/turns', { id: randomUUID(), text: `LONG-TURN-${turn}`, attachments: [], workbook: false })).status, 202);
        const run = await until(async () => {
          const { runs } = await (await api.get(route + '/state')).json() as { runs: { state: string; error?: string }[] };
          const last = runs.at(-1);
          return runs.length === turn && last && ['failed', 'indeterminate', 'verified', 'cancelled'].includes(last.state) ? last : undefined;
        }, 150_000);
        return { run, calls: runtime.gatewaySince(0).slice(cursor) };
      };
      const first = await send(1);
      assert.equal(first.run.state, 'verified');
      const second = await send(2);
      assert.deepEqual(second.calls.map(call => call.status).filter(status => status !== 200), [],
        'every relay request of the second turn is an admitted OEP turn request');
      assert.equal(second.run.state, 'verified', second.run.error);
      assert.deepEqual(prompts, ['1', '2'], 'the model only saw the two OEP turns, never a summary request');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});

test('a multi-tool turn keeps its relay scope across OpenCode output continuation', {
  timeout: 180_000, skip: process.platform !== 'win32',
}, async () => {
  const root = join(dataDirectory(), 'relay-tool-loop');
  mkdirSync(root, { recursive: true });
  const alias = 'synthetic-relay-loop';
  const requests: WireRequest[] = [];
  const firstCall = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const mergedText = 'Include the second synthetic constraint.';
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    const text = String(init?.body);
    if (text.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' } }] });
    const body = JSON.parse(text) as WireRequest;
    requests.push(body);
    if (requests.length === 1) {
      firstCall.resolve();
      await releaseFirst.promise;
    }
    if (requests.length <= 4) return completion(body.model, toolCall(0, `call_loop_${requests.length}`, statusTool, {}), 'tool_calls');
    if (requests.length === 5) return completion(body.model, [{ role: 'assistant', content: 'Synthetic opening.' }], 'length');
    return completion(body.model, [{ role: 'assistant', content: 'Synthetic final answer.' }], 'stop');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
    join(root, 'profile'));
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const created = await api.post('/api/sessions', { agent: 'inspector' });
      assert.equal(created.status, 201);
      const { id } = await created.json() as { id: string };
      await waitForFixtureBroker(runtime.client, join(root, 'model-work', id));
      const route = '/api/sessions/' + id;
      const turn = randomUUID();
      const cursor = runtime.gatewayCursor();
      assert.equal((await api.post(route + '/turns', { id: turn, text: 'Synthetic tool-loop question about OEP status', attachments: [], workbook: false })).status, 202);
      await firstCall.promise;
      const merge = await api.post(route + '/turns', { id: randomUUID(), text: mergedText, attachments: [], workbook: false, route: 'merge' });
      assert.equal(merge.status, 202);
      assert.equal((await merge.json()).routed.state, 'pending');
      releaseFirst.resolve();
      const result = await until(async () => {
        const snapshot = await (await api.get(route + '/state')).json() as {
          runs: { id: string; state: string }[]; messages: { text: string; runId?: string }[];
        };
        const run = snapshot.runs.find(run => run.id === turn);
        if (run && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) return { run, messages: snapshot.messages };
      }, 65_000);
      const trace = runtime.gatewaySince(cursor);
      assert.deepEqual(trace.map(call => call.status), [200, 200, 200, 200, 200, 200]);
      assert.equal(result.run.state, 'verified');
      assert.match(JSON.stringify(requests[5].messages.at(-1)?.content), /last response hit the output token limit/);
      for (const { messages } of requests.slice(1)) {
        const mergeAt = messages.findIndex(message => JSON.stringify(message.content)?.includes(mergedText));
        assert.ok(mergeAt > 0);
        assert.equal(messages[mergeAt].role, 'user');
        assert.equal(messages[mergeAt - 1].role, 'tool');
        assert.equal(messages.filter(message => JSON.stringify(message.content)?.includes(mergedText)).length, 1);
      }
      assert.doesNotMatch(JSON.stringify(requests), /OEP policy_nonce/);
      assert.ok(result.messages.some(message => message.runId === turn && message.text === 'Synthetic final answer.'));
    } finally { releaseFirst.resolve(); await app.close(); }
  } finally { assert.equal((await runtime.stop()).orphans, 0); }
});
