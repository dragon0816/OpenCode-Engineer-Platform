import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { contextBlock, contextManifest, requestContext } from '../../apps/adapter/src/opencode/context-manifest.ts';
import { startGateway, type GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { nonceMarker } from '../../apps/adapter/src/opencode/tool-transport.ts';
import { historyLimitDefaults, markerIndex, turnMarker, type TurnBoundary, windowHistory } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { publicRun } from '../../apps/adapter/src/http/chat.ts';
import { completion } from '../e2e/synthetic-completion.ts';

// Context manifest (owner decision 2026-12-10): counts of what each model call received, never content.

type Message = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string };
const owner = (text: string, run?: string): Message => ({ role: 'user', content: run ? text + turnMarker(run) : text });
const answer = (text: string): Message => ({ role: 'assistant', content: text });
/** One tool call: the assistant's call and its result, two messages. */
const toolPair = (index: number): Message[] => [
  { role: 'assistant', content: '', tool_calls: [{ id: `call-${index}`, type: 'function', function: { name: 'oep_file_read', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: `call-${index}`, content: `Synthetic tool output ${index}` },
];

function window(messages: Message[], run: string, limits = historyLimitDefaults) {
  const marker = turnMarker(run);
  const result = windowHistory(messages, marker, limits)!;
  return { result, context: requestContext(result, markerIndex(result.messages, marker), 0) };
}

test('the window counts kept and left-out turns when everything fits', () => {
  const runs = [randomUUID(), randomUUID(), randomUUID()];
  const messages = [
    { role: 'system', content: 'Synthetic system prompt' },
    owner('First synthetic question', runs[0]), answer('First synthetic answer'),
    owner('Second synthetic question', runs[1]), ...toolPair(1), answer('Second synthetic answer'),
    owner('Current synthetic question', runs[2]),
  ];
  const { result, context } = window(messages, runs[2]);
  assert.equal(result.droppedTurns, 0);
  assert.equal(result.droppedMessages, 0);
  assert.equal(result.cap, undefined);
  assert.deepEqual(context, { history: 6, turns: 2, firstTurn: 1, lastTurn: 2, currentTurn: 3, firstRun: runs[0], lastRun: runs[1],
    droppedTurns: 0, droppedMessages: 0, toolMessages: 2, merged: 0, helperTurns: 0, helperChars: 0 });
});

test('a previous turn with 20 tool calls leaves no earlier turn in the default window, and the manifest says so', () => {
  const runs = [randomUUID(), randomUUID(), randomUUID()];
  const busy = Array.from({ length: 20 }, (_, index) => toolPair(index)).flat();
  const messages = [
    owner('Older synthetic question', runs[0]), answer('Older synthetic answer'),
    owner('Busy synthetic question', runs[1]), ...busy, answer('Busy synthetic answer'),
    owner('Current synthetic question', runs[2]),
  ];
  const { result, context } = window(messages, runs[2]);
  // The busy turn is 42 messages, more than the 40 the window allows: it and everything before it are left out.
  assert.equal(result.cap, 'messages');
  assert.equal(context.history, 0);
  assert.equal(context.turns, 0);
  assert.equal(context.firstTurn, undefined);
  assert.equal(context.currentTurn, 3);
  assert.equal(context.droppedTurns, 2);
  assert.equal(context.droppedMessages, 44);
  assert.equal(context.toolMessages, 0);
  // With a larger setting the busy turn is kept, and its tool messages are counted.
  const roomy = window(messages, runs[2], { ...historyLimitDefaults, recentMessages: 43 }).context;
  assert.deepEqual([roomy.turns, roomy.history, roomy.toolMessages, roomy.droppedTurns, roomy.firstTurn, roomy.lastTurn],
    [1, 42, 40, 1, 2, 2]);
});

test('an oversized earlier file stops the window at the byte limit', () => {
  const runs = [randomUUID(), randomUUID(), randomUUID()];
  const messages = [
    owner('Read the synthetic file', runs[0]), answer('Synthetic file read'),
    owner('Recent synthetic question', runs[1]), ...toolPair(1).slice(0, 1),
    { role: 'tool', tool_call_id: 'call-1', content: 'x'.repeat(historyLimitDefaults.historyBytes) },
    answer('Synthetic large answer'),
    owner('Short synthetic follow-up', randomUUID()), answer('Short synthetic reply'),
    owner('Current synthetic question', runs[2]),
  ];
  const { context } = window(messages, runs[2]);
  assert.equal(context.cap, 'bytes');
  assert.equal(context.turns, 1);
  assert.equal(context.droppedTurns, 2);
  assert.equal(context.droppedMessages, 6);
  assert.equal(context.firstTurn, 3);
});

test('the relay records merged and helper messages per call, and the manifest holds no content', async () => {
  const secrets = {
    older: 'Synthetic older question about the budget forecast',
    reply: 'Synthetic answer mentioning C:\\Users\\synthetic-person\\Documents\\forecast.xlsx',
    current: 'Synthetic current question: switch to the Q3 draft',
    merged: 'Synthetic merged message: also check report-final-v2.docx',
    helperOwner: 'Synthetic helper question about D:\\Projects\\synthetic-secret-plan',
    helperReply: 'Synthetic helper reply with /home/synthetic-user/plan.md',
    standing: 'Synthetic standing guidance for the assistant named Synthetic Analyst',
    memory: 'Synthetic project memory: HANDOFF says rename synthetic-module.ts',
    results: 'Synthetic delegation result: Codex finished the synthetic-branch',
  };
  const traces: GatewayTrace[] = [];
  const upstream: { messages: Message[] }[] = [];
  const relay = await startGateway({
    url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic-model', web: true, scoped: true,
    trace: trace => traces.push(trace),
    fetch: async (_target, init) => {
      upstream.push(JSON.parse(String(init?.body)));
      return completion('synthetic-model', [{ role: 'assistant', content: 'Synthetic reply' }], 'stop');
    },
  });
  const earlier = randomUUID();
  const run = randomUUID();
  const nonce = randomBytes(16).toString('hex');
  const helperRun = randomUUID();
  const boundary: TurnBoundary = { id: run, marker: turnMarker(run), limits: historyLimitDefaults, signal: new AbortController().signal,
    merges: () => [{ id: 'merged-1', text: secrets.merged }], consumed: () => {},
    helperTurns: () => [{ runId: helperRun, before: [run], messages: [
      { role: 'user', content: '[Owner to Codex] ' + secrets.helperOwner }, { role: 'assistant', content: '[Codex] ' + secrets.helperReply }] }],
    scope: { nonce, model: 'synthetic-model', permissions: [], live: () => true } };
  const end = relay.setTurnBoundary(boundary)!;
  try {
    const response = await fetch(`${relay.baseURL}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${relay.key}` },
      body: JSON.stringify({ model: 'synthetic-model', stream: true, messages: [
        { role: 'system', content: 'Synthetic system prompt' },
        owner(secrets.older, earlier), answer(secrets.reply),
        { role: 'user', content: secrets.current + boundary.marker + nonceMarker(nonce) },
      ] }),
    });
    assert.equal(response.status, 200);
    await response.text();
  } finally {
    end();
    await relay.close();
  }
  // The model did receive the content…
  const sent = JSON.stringify(upstream[0]);
  for (const text of [secrets.merged, secrets.helperOwner, secrets.current]) assert.ok(sent.includes(JSON.stringify(text).slice(1, -1)));
  // …and the trace counts it.
  const context = traces[0].context!;
  assert.deepEqual(context, { history: 2, turns: 1, firstTurn: 1, lastTurn: 1, currentTurn: 2, firstRun: earlier, lastRun: earlier,
    droppedTurns: 0, droppedMessages: 0, toolMessages: 0, merged: 1, helperTurns: 1,
    helperChars: ('[Owner to Codex] ' + secrets.helperOwner + '[Codex] ' + secrets.helperReply).length });
  const manifest = contextManifest(randomUUID(), run, historyLimitDefaults, {
    standing: contextBlock(secrets.standing),
    delegationResults: { count: 1, ...contextBlock(secrets.results) },
    delegationList: { count: 0, ...contextBlock('') },
    projectMemory: { injected: true, ...contextBlock(secrets.memory) },
    attachments: { listed: 2, current: 0 },
  }, traces);
  assert.equal(manifest.calls[0].merged, 1);
  assert.ok(manifest.calls[0].prompt && manifest.calls[0].prompt.total > 0);
  assert.equal(manifest.blocks.projectMemory.chars, secrets.memory.length);
  // The no-content guarantee: none of the texts, file names, paths or path pieces appear in the manifest or on the page.
  const json = JSON.stringify(manifest);
  const page = JSON.stringify(publicRun({ id: run, state: 'verified', createdAt: 1, workspace: 'C:\\synthetic-workspace', mode: 'web-chat',
    retries: 0, errors: [], contextManifest: manifest } as Parameters<typeof publicRun>[0]).contextManifest);
  for (const output of [json, page]) {
    for (const text of Object.values(secrets)) assert.ok(!output.includes(text), text);
    for (const piece of ['synthetic-person', 'forecast', '.xlsx', '.docx', 'report-final', 'synthetic-secret-plan', '/home/', 'plan.md',
      'C:\\\\', 'D:\\\\', 'Synthetic', 'synthetic-module', 'synthetic-branch', 'Q3']) assert.ok(!output.includes(piece), piece);
  }
});
