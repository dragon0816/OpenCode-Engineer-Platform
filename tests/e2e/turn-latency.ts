// Turn latency benchmark with a synthetic model of fixed latency (no real model, no network).
// Measures, from outside OEP, how long a turn takes and how much of it is spent outside the model:
// - plain: one model call that answers "OK";
// - tool3: three model calls (two tool calls, then the answer).
// Each scenario runs at 0 s and 1.5 s model latency. The first request of the plain turn is also split by part
// (system, tools, history, this turn) with estimated tokens, so prompt size changes can be compared.
// Usage: node --import ./tests/require-test-data.mjs --disable-warning=ExperimentalWarning tests/e2e/turn-latency.ts [--runs N] [--out file]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { promptParts } from '../../apps/adapter/src/opencode/prompt-size.ts';
import { docsTool } from '../../apps/adapter/src/opencode/product-tools.ts';
import { statusTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const argument = (name: string) => { const index = process.argv.indexOf(name); return index > 0 ? process.argv[index + 1] : undefined; };
const runs = Number(argument('--runs') ?? 3);
const alias = 'synthetic-latency';
const root = join(dataDirectory(), 'turn-latency');
mkdirSync(root, { recursive: true });

let latency = 0;
let calls: { arrived: number; answered: number; body: WireRequest }[] = [];
const synthetic: typeof fetch = async (target, init) => {
  if (String(target).endsWith('/models') || init?.method === 'GET') return Response.json({ object: 'list', data: [{ id: alias }] });
  const text = String(init?.body);
  if (text.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
  const arrived = performance.now();
  const body = JSON.parse(text) as WireRequest;
  const record = { arrived, answered: arrived, body };
  calls.push(record);
  if (latency) await delay(latency);
  record.answered = performance.now();
  const last = JSON.stringify(body.messages.findLast(message => message.role === 'user')?.content ?? '');
  const ownToolResults = body.messages.slice(body.messages.findLastIndex(message => message.role === 'user')).filter(message => message.role === 'tool').length;
  if (last.includes('TOOL-TURN') && ownToolResults === 0) return completion(body.model, toolCall(0, 'call_status_' + randomUUID().slice(0, 8), statusTool, {}), 'tool_calls');
  if (last.includes('TOOL-TURN') && ownToolResults === 1) return completion(body.model,
    toolCall(0, 'call_docs_' + randomUUID().slice(0, 8), docsTool, { query: 'gateway' }), 'tool_calls');
  return completion(body.model, [{ role: 'assistant', content: 'OK' }], 'stop');
};

const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)] ?? 0; };
const round = (value: number) => Math.round(value);

const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
  join(root, 'profile'));
const report: Record<string, unknown> = {};
try {
  const app = await startAdapter(root, runtime, () => {});
  try {
    const api = await webAPI(app.pairURL());
    using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const runState = ledger.prepare('SELECT state FROM runs WHERE id=?');
    const runRecord = ledger.prepare('SELECT record FROM runs WHERE id=?');
    const turn = async (route: string, text: string, watchReply = false) => {
      calls = [];
      const id = randomUUID();
      const started = performance.now();
      const response = await api.post(route + '/turns', { id, text, attachments: [], workbook: false });
      assert.equal(response.status, 202);
      // When the reply first shows in the conversation state, measured against the end of the turn.
      let replyVisible: number | undefined;
      const watching = watchReply && (async () => {
        while (replyVisible === undefined) {
          const { messages = [] } = await (await api.get(route + '/state')).json() as { messages?: { role: string; runId?: string; text: string }[] };
          if (messages.some(message => message.role === 'assistant' && message.runId === id && message.text.includes('OK'))) replyVisible = performance.now();
          else await delay(20);
        }
      })();
      let state = '';
      for (;;) {
        state = String(runState.get(id)?.state);
        if (['verified', 'failed', 'cancelled', 'indeterminate'].includes(state)) break;
        await delay(5);
      }
      const ended = performance.now();
      assert.equal(state, 'verified');
      if (watching) await watching;
      const timing = JSON.parse(String(runRecord.get(id)?.record ?? '{}')).timing;
      if (process.env.VERBOSE) console.log(JSON.stringify({ phases: timing?.phases, queueMs: timing?.queueMs, tools: timing?.tools }));
      const model = calls.reduce((sum, call) => sum + (call.answered - call.arrived), 0);
      return { totalMs: ended - started, modelMs: model, calls: calls.length, beforeFirstMs: (calls[0]?.arrived ?? ended) - started,
        afterLastMs: ended - (calls.at(-1)?.answered ?? started), first: calls[0]?.body, id,
        replyAfterModelMs: replyVisible === undefined ? undefined : replyVisible - (calls.at(-1)?.answered ?? started),
        replyBeforeTurnEndMs: replyVisible === undefined ? undefined : ended - replyVisible };
    };
    for (const scenario of (process.env.SCENARIOS?.split(',') ?? ['plain', 'tool3']) as ('plain' | 'tool3')[]) {
      for (const ms of (process.env.LATENCIES?.split(',').map(Number) ?? [0, 1500])) {
        latency = 0;
        const created = await api.post('/api/sessions', {});
        assert.equal(created.status, 201);
        const { id } = await created.json() as { id: string };
        await waitForFixtureBroker(runtime.client, join(root, 'model-work', id));
        const route = '/api/sessions/' + id;
        await turn(route, scenario === 'plain' ? 'OK' : 'TOOL-TURN OEP status warm-up');
        latency = ms;
        const samples: Awaited<ReturnType<typeof turn>>[] = [];
        for (let index = 0; index < runs; index++) {
          samples.push(await turn(route, scenario === 'plain' ? 'OK' : 'TOOL-TURN OEP status ' + index, scenario === 'plain' && ms > 0));
        }
        const expectedCalls = scenario === 'plain' ? 1 : 3;
        for (const sample of samples) assert.equal(sample.calls, expectedCalls, `${scenario} made ${sample.calls} model calls`);
        const key = `${scenario}@${ms}ms`;
        report[key] = {
          totalMs: round(median(samples.map(sample => sample.totalMs))),
          modelMs: round(median(samples.map(sample => sample.modelMs))),
          overheadMs: round(median(samples.map(sample => sample.totalMs - sample.modelMs))),
          beforeFirstModelMs: round(median(samples.map(sample => sample.beforeFirstMs))),
          afterLastModelMs: round(median(samples.map(sample => sample.afterLastMs))),
          samples: samples.map(sample => round(sample.totalMs)),
          ...(samples[0].replyAfterModelMs !== undefined && {
            replyVisibleAfterModelMs: round(median(samples.map(sample => sample.replyAfterModelMs!))),
            replyVisibleBeforeTurnEndMs: round(median(samples.map(sample => sample.replyBeforeTurnEndMs!))),
          }),
        };
        if (scenario === 'plain' && ms === 0) {
          const first = samples[0].first!;
          report.promptOK = promptParts(first as Parameters<typeof promptParts>[0]);
          if (process.env.DUMP_PROMPT) writeFileSync(process.env.DUMP_PROMPT, JSON.stringify(first, null, 1));
          const timing = (await (await api.get(route + '/state')).json() as { runs: { id: string; timing?: unknown }[] }).runs
            .find(run => run.id === samples[0].id)?.timing;
          if (timing) report.timingOK = timing;
        }
        console.log(JSON.stringify({ [key]: report[key] }));
      }
    }
  } finally { await app.close(); }
} finally {
  const stopped = await runtime.stop();
  assert.equal(stopped.orphans, 0);
}
console.log(JSON.stringify(report, null, 2));
const out = argument('--out');
if (out) writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
