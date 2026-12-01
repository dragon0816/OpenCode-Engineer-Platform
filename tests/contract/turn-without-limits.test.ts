import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ChatService, publicRun } from '../../apps/adapter/src/http/chat.ts';
import { relayIdleMs, startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import type { GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { historyLimitDefaults, parseHistoryLimits, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import type { TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { Builder } from '../../apps/adapter/src/runs/builder/builder.ts';
import { BuildStore } from '../../apps/adapter/src/runs/builder/build-store.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';

const dataRoot = (name: string) => mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), name));

test('saved turn time and tool call limits are dropped silently; history limits are kept', () => {
  const root = dataRoot('oep-history-limits-');
  try {
    const path = join(root, 'web.sqlite');
    new WebStore(path).close();
    using db = new DatabaseSync(path);
    const save = (row: object) => db.prepare('INSERT INTO web_turn_limits VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings')
      .run(JSON.stringify(row));
    let store = new WebStore(path);
    try {
      assert.deepEqual(store.historyLimits(), historyLimitDefaults);
      // Rows saved by 1.0.24 (no format) and by 1.0.25 (format 2) carry the removed limits.
      save({ recentMessages: 30, historyBytes: 100_000, toolCalls: 24, timeoutSeconds: 105 });
      assert.deepEqual(store.historyLimits(), { recentMessages: 30, historyBytes: 100_000 });
      save({ recentMessages: 12, historyBytes: 2_000, toolCalls: 200, timeoutSeconds: 7200, format: 2 });
      assert.deepEqual(store.historyLimits(), { recentMessages: 12, historyBytes: 2_000 });
      // An unreadable value falls back to its default; the other value is kept.
      save({ recentMessages: 'many', historyBytes: 4_096 });
      assert.deepEqual(store.historyLimits(), { recentMessages: 40, historyBytes: 4_096 });
      store.saveHistoryLimits({ recentMessages: 8, historyBytes: 8_192 });
      assert.deepEqual(JSON.parse(String(db.prepare('SELECT settings FROM web_turn_limits').get()?.settings)),
        { recentMessages: 8, historyBytes: 8_192 });
      store.close();
      store = new WebStore(path);
      assert.deepEqual(store.historyLimits(), { recentMessages: 8, historyBytes: 8_192 });
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
  // A page from an older version still sends the removed fields; they are ignored.
  assert.deepEqual(parseHistoryLimits({ recentMessages: 4, historyBytes: 10, toolCalls: 1, timeoutSeconds: 5 }),
    { recentMessages: 4, historyBytes: 10 });
  assert.equal(parseHistoryLimits({ recentMessages: 4 }), undefined);
  assert.equal(parseHistoryLimits({ recentMessages: 1.5, historyBytes: 10 }), undefined);
  assert.equal(parseHistoryLimits({ recentMessages: 4, historyBytes: 10, unknown: 1 }), undefined);
});

function slowStream(frames: number, gapMs: number, batches: number, stall = 0) {
  const encoder = new TextEncoder();
  const frame = (content: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const perBatch = Math.ceil(frames / batches);
      for (let sent = 0; sent < frames; sent += perBatch) {
        controller.enqueue(encoder.encode(Array.from({ length: Math.min(perBatch, frames - sent) }, () => frame('x')).join('')));
        await new Promise(resolve => setTimeout(resolve, sent === 0 && stall ? stall : gapMs));
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
      controller.close();
    },
  });
}

test('the relay only stops a model request that sends no bytes, never at a total time', async () => {
  assert.equal(relayIdleMs, 600_000, 'a dead connection is assumed only after 10 minutes without bytes');
  const traces: GatewayTrace[] = [];
  let upstream: () => ReadableStream<Uint8Array> = () => slowStream(5_000, 60, 20);
  const relay = await startGateway({
    url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic-model', web: true,
    trace: trace => traces.push(trace), relayLimits: { idleMs: 400 },
    fetch: async () => new Response(upstream(), { headers: { 'content-type': 'text/event-stream' } }),
  });
  const marker = turnMarker('synthetic-idle');
  relay.setTurnBoundary({ marker, limits: historyLimitDefaults, signal: new AbortController().signal } satisfies TurnBoundary);
  const post = () => fetch(`${relay.baseURL}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${relay.key}` },
    body: JSON.stringify({ model: 'synthetic-model', stream: true, messages: [{ role: 'user', content: 'Synthetic' + marker }] }),
  });
  const timeout = AbortSignal.timeout;
  const timers: number[] = [];
  AbortSignal.timeout = (ms: number) => { timers.push(ms); return timeout.call(AbortSignal, ms); };
  try {
    // 5,000 frames over about 1.2 s: longer than the idle limit in total, never silent for that long.
    const started = Date.now();
    const response = await post();
    assert.equal(response.status, 200);
    // The relay merges consecutive text pieces into fewer frames; every piece arrives.
    const relayed = (await response.text()).split('\n\n').filter(line => line.startsWith('data: {'))
      .map(line => (JSON.parse(line.slice(6)) as { choices: { delta?: { content?: string } }[] }).choices[0]?.delta?.content ?? '').join('');
    assert.equal(relayed, 'x'.repeat(5_000));
    assert.ok(Date.now() - started > 400, 'the stream outlasted the idle limit');
    assert.deepEqual(timers, [], 'no total request deadline is armed');
    // A model that goes silent past the idle limit is treated as a dead connection.
    upstream = () => slowStream(10, 10, 2, 1_500);
    assert.equal((await post()).status, 502);
    assert.equal(traces.at(-1)?.error, 'timeout');
  } finally {
    AbortSignal.timeout = timeout;
    await relay.close();
  }
});

type Part = { type: 'text'; text: string };
type Message = { id: string; type: 'user' | 'assistant'; text?: string; content?: Part[] };

// A fake OpenCode session and model. "LONG" works silently for 7 s (no output, no tool progress) and then answers;
// "STOP" writes a partial answer and keeps working until it is interrupted; "FAIL" fails after 1 s.
function slowModelRuntime(alias: string) {
  const messages: Message[] = [];
  const boundaries: TurnBoundary[] = [];
  let busy = false;
  let outcome = 'succeeded';
  let stop = () => {};
  let profile: Record<string, unknown> = {};
  const finish = (result: string) => {
    outcome = result;
    busy = false;
  };
  const runtime = {
    alias, aliases: [alias], boundaries, setTurnBoundary: (value?: TurnBoundary) => { if (value) boundaries.push(value); },
    gatewayCursor: () => 0, gatewaySince: () => [{ status: 200, output: 'text' }], redact: (text: string) => text,
    client: {
      session: {
        create: async (input: object) => (profile = { ...input, id: 'synthetic-session' }),
        prompt: async (input: { id: string; text: string; sessionID: string }) => {
          messages.push({ id: input.id, type: 'user', text: input.text });
          busy = true;
          if (input.text.startsWith('LONG')) {
            setTimeout(() => {
              messages.push({ id: 'reply-' + input.id, type: 'assistant', content: [{ type: 'text', text: 'Synthetic long answer' }] });
              finish('succeeded');
            }, 7_000);
          } else if (input.text.startsWith('FAIL')) setTimeout(() => finish('failed'), 1_000);
          else {
            messages.push({ id: 'partial-' + input.id, type: 'assistant', content: [{ type: 'text', text: 'Synthetic partial answer' }] });
            stop = () => finish('cancelled');
          }
          return { id: input.id, sessionID: input.sessionID };
        },
        // Like the real client, a request with an aborted signal fails at once.
        get: async (_input: unknown, options?: { signal?: AbortSignal }) => {
          options?.signal?.throwIfAborted();
          return { ...profile, model: { id: alias, providerID: 'oep-relay' }, ...(!busy && { outcome }) };
        },
        update: async () => {}, active: async () => busy ? { 'synthetic-session': true } : {},
        inbox: { list: async () => [], cancel: async () => {} }, interrupt: async () => stop(),
      },
      permission: { list: async (_input: unknown, options?: { signal?: AbortSignal }) => { options?.signal?.throwIfAborted(); return []; } },
      message: {
        list: async ({ type, order }: { type?: string; order?: string }) => {
          const selected = messages.filter(message => !type || message.type === type);
          return { data: order === 'desc' ? selected.toReversed() : selected };
        },
      },
    },
  };
  return runtime;
}

test('a long fake-model turn runs past the old limits; Stop ends a turn and keeps its partial answer and drafts', { timeout: 60_000 }, async () => {
  const root = dataRoot('oep-turn-without-limits-');
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
  const store = new WebStore(join(root, 'web.sqlite'));
  // A row saved by 1.0.25 with the smallest limits it allowed: 5 s and no tool calls. Neither applies any more.
  const db = new DatabaseSync(join(root, 'web.sqlite'));
  db.prepare('INSERT INTO web_turn_limits VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings')
    .run(JSON.stringify({ ...historyLimitDefaults, toolCalls: 0, timeoutSeconds: 5, format: 2 }));
  db.close();
  const runtime = slowModelRuntime('synthetic-model-a');
  const finished = new Map<string, PromiseWithResolvers<void>>();
  const chat = new ChatService(store, runtime as unknown as Runtime, root, join(root, 'audit.jsonl'), (id) => {
    for (const run of store.turns(id)) if (!['accepted', 'running'].includes(run.state)) finished.get(run.id)?.resolve();
  });
  const builds = new BuildStore(root);
  chat.useBuilder({ builder: new Builder({ store: builds } as unknown as ConstructorParameters<typeof Builder>[0]) } as
    unknown as Parameters<ChatService['useBuilder']>[0]);
  try {
    const session = await chat.create('inspector');
    const owner = { agent: 'main', project: session.project, session: session.id };
    const begin = async (text: string) => {
      const input = { id: randomUUID(), text, attachments: [], workbook: false };
      finished.set(input.id, Promise.withResolvers());
      await chat.submit(session, input);
      await new Promise(resolve => setTimeout(resolve, 500));
      return input.id;
    };
    const done = async (id: string) => {
      assert.equal(await waitForExit(finished.get(id)!.promise.then(() => true), 30_000), true);
      return store.get(id);
    };

    const started = Date.now();
    const long = await done(await begin('LONG synthetic Workflow build'));
    assert.equal(long.state, 'verified');
    assert.ok(Date.now() - started >= 7_000, 'the silent turn ran past the saved 5 s limit and its grace period');
    const boundary = runtime.boundaries.at(-1)!;
    assert.equal(boundary.addTools, undefined, 'tool calls of an owner turn are not counted');
    assert.equal('progress' in boundary, false);

    // Drafts of another conversation, and drafts not touched in this turn, are not offered.
    const earlier = builds.create('workflow', 'earlier-draft', owner);
    builds.write(earlier.id, owner, 'workflow.json', Buffer.from('{}'));
    const stopping = await begin('STOP synthetic Workflow build');
    // What oep_build_write does during the turn.
    const other = builds.create('workflow', 'other-draft', { ...owner, session: randomUUID() });
    builds.write(other.id, owner, 'workflow.json', Buffer.from('{}'));
    const draft = builds.create('workflow', 'sales-intake', owner);
    builds.write(draft.id, owner, 'workflow.json', Buffer.from('{"partial":true}'));
    assert.equal(await until(async () => store.get(stopping).state === 'running' || undefined, 10_000), true);
    await new Promise(resolve => setTimeout(resolve, 1_000));
    assert.equal(store.get(stopping).state, 'running', 'the turn keeps working until the owner stops it');
    const stopped = await chat.cancel(session, stopping);
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.errorDetail, undefined, 'a turn the owner stopped shows no limit message');
    assert.deepEqual(stopped.partialBuilds, [{ build: draft.id, kind: 'workflow', name: 'sales-intake', state: 'draft', files: 1 }]);
    assert.equal(builds.files(draft.id).get('workflow.json')?.toString(), '{"partial":true}');
    const transcript = (await chat.state(session, true)).messages ?? [];
    assert.ok(transcript.some(message => message.role === 'assistant' && message.text === 'Synthetic partial answer'),
      'the partial answer stays in the conversation');

    // A failed turn offers its drafts to continue as well.
    const failing = await begin('FAIL synthetic Workflow build');
    builds.write(draft.id, owner, 'workflow.json', Buffer.from('{"partial":2}'));
    const failed = publicRun(await done(failing));
    assert.equal(failed.state, 'failed');
    assert.deepEqual(failed.partialBuilds?.map(({ build }) => build), [draft.id]);
  } finally { await chat.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
