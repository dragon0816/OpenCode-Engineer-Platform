import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ChatService, publicRun } from '../../apps/adapter/src/http/chat.ts';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import type { GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { progressGraceMs, turnLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import type { TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { Builder } from '../../apps/adapter/src/runs/builder/builder.ts';
import { BuildStore } from '../../apps/adapter/src/runs/builder/build-store.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { waitForExit } from '../../scripts/phase0/probe-http.ts';

const dataRoot = (name: string) => mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), name));

test('turn limits default to long work and upgrade the old defaults saved by earlier builds', () => {
  assert.equal(turnLimitDefaults.timeoutSeconds, 1800);
  assert.equal(turnLimitDefaults.toolCalls, 60);
  assert.equal(progressGraceMs(1_800_000), 60_000);
  assert.equal(progressGraceMs(5_000), 1_250);
  const root = dataRoot('oep-turn-limits-');
  try {
    const path = join(root, 'web.sqlite');
    new WebStore(path).close();
    // A 1.0.24 row: every field saved by the settings form, timeout and tool calls at their old defaults.
    const legacy = { recentMessages: 40, historyBytes: 262_144, toolCalls: 24, timeoutSeconds: 105 };
    using db = new DatabaseSync(path);
    db.prepare('INSERT INTO web_turn_limits VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings')
      .run(JSON.stringify(legacy));
    let store = new WebStore(path);
    try {
      assert.deepEqual(store.turnLimits(), { ...legacy, toolCalls: 60, timeoutSeconds: 1800 });
      // A value the owner chose in an earlier build is kept.
      db.prepare('UPDATE web_turn_limits SET settings=?').run(JSON.stringify({ ...legacy, timeoutSeconds: 150 }));
      assert.equal(store.turnLimits().timeoutSeconds, 150);
      // Once saved by this build, even the old default value stays as the owner set it.
      store.saveTurnLimits({ ...legacy, timeoutSeconds: 105 });
      store.close();
      store = new WebStore(path);
      assert.equal(store.turnLimits().timeoutSeconds, 105);
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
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

test('a slow model stream stays open while data arrives and counts as turn progress', async () => {
  const traces: GatewayTrace[] = [];
  let upstream: () => ReadableStream<Uint8Array> = () => slowStream(5_000, 60, 20);
  const relay = await startGateway({
    url: 'http://example.invalid/v1', key: randomBytes(24).toString('hex'), alias: 'synthetic-model', web: true,
    trace: trace => traces.push(trace), relayLimits: { idleMs: 400, requestMs: 10_000 },
    fetch: async () => new Response(upstream(), { headers: { 'content-type': 'text/event-stream' } }),
  });
  const marker = turnMarker('synthetic-progress');
  let progress = 0;
  relay.setTurnBoundary({ marker, limits: turnLimitDefaults, signal: new AbortController().signal, addTools: () => {},
    progress: () => { progress++; } } satisfies TurnBoundary);
  const post = () => fetch(`${relay.baseURL}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${relay.key}` },
    body: JSON.stringify({ model: 'synthetic-model', stream: true, messages: [{ role: 'user', content: 'Synthetic' + marker }] }),
  });
  try {
    // 5,000 frames over about 1.2 s: longer than the idle limit in total, never silent for that long.
    const started = Date.now();
    const response = await post();
    assert.equal(response.status, 200);
    assert.equal((await response.text()).match(/"content":"x"/g)?.length, 5_000);
    assert.ok(Date.now() - started > 400, 'the stream outlasted the idle limit');
    assert.ok(progress >= 10, `each chunk is progress (${progress})`);
    // A model that goes silent past the idle limit is stopped as a timeout.
    upstream = () => slowStream(10, 10, 2, 1_500);
    assert.equal((await post()).status, 502);
    assert.equal(traces.at(-1)?.error, 'timeout');
  } finally { await relay.close(); }
});

type Message = { id: string; type: 'user' | 'assistant'; text?: string; content?: { type: 'text'; text: string }[] };

// A fake OpenCode session and model: "PROGRESS" streams output for 8 s, "SILENT" never answers.
function slowModelRuntime(alias: string) {
  const messages: Message[] = [];
  let boundary: TurnBoundary | undefined;
  let busy = false;
  let stop = () => {};
  let profile: Record<string, unknown> = {};
  const reply = (id: string) => {
    messages.push({ id: 'reply-' + id, type: 'assistant', content: [{ type: 'text', text: 'Synthetic reply' }] });
    busy = false;
  };
  const runtime = {
    alias, aliases: [alias], setTurnBoundary: (value?: TurnBoundary) => { boundary = value; },
    gatewayCursor: () => 0, gatewaySince: () => [{ status: 200, output: 'text' }], redact: (text: string) => text,
    client: {
      session: {
        create: async (input: object) => (profile = { ...input, id: 'synthetic-session' }),
        prompt: async (input: { id: string; text: string; sessionID: string }) => {
          messages.push({ id: input.id, type: 'user', text: input.text });
          busy = true;
          if (input.text.startsWith('PROGRESS')) {
            const timer = setInterval(() => boundary?.progress?.(), 500);
            setTimeout(() => { clearInterval(timer); reply(input.id); }, 8_000);
          } else stop = () => { busy = false; };
          return { id: input.id, sessionID: input.sessionID };
        },
        // Like the real client, a request with an aborted signal fails at once.
        get: async (_input: unknown, options?: { signal?: AbortSignal }) => {
          options?.signal?.throwIfAborted();
          return { ...profile, model: { id: alias, providerID: 'oep-relay' }, ...(!busy && { outcome: 'succeeded' }) };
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

test('a fake slow model that keeps streaming finishes past the turn limit; a silent one stops and keeps its drafts', { timeout: 60_000 }, async () => {
  const root = dataRoot('oep-turn-progress-');
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.saveTurnLimits({ ...turnLimitDefaults, timeoutSeconds: 5 });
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
    const submit = async (text: string, during = () => {}) => {
      const input = { id: randomUUID(), text, attachments: [], workbook: false };
      finished.set(input.id, Promise.withResolvers());
      const started = Date.now();
      await chat.submit(session, input);
      await new Promise(resolve => setTimeout(resolve, 500));
      during();
      assert.equal(await waitForExit(finished.get(input.id)!.promise.then(() => true), 30_000), true);
      return { run: store.get(input.id), elapsed: Date.now() - started };
    };
    const progressing = await submit('PROGRESS synthetic Workflow build');
    assert.equal(progressing.run.state, 'verified');
    assert.ok(progressing.elapsed >= 8_000, 'the turn ran past its 5 s limit while output arrived');

    // Drafts of another conversation, and drafts not touched in this turn, are not offered.
    const earlier = builds.create('workflow', 'earlier-draft', owner);
    builds.write(earlier.id, owner, 'workflow.json', Buffer.from('{}'));
    let draft = earlier;
    const silent = await submit('SILENT synthetic Workflow build', () => {
      // What oep_build_write does during the turn.
      const other = builds.create('workflow', 'other-draft', { ...owner, session: randomUUID() });
      builds.write(other.id, owner, 'workflow.json', Buffer.from('{}'));
      draft = builds.create('workflow', 'sales-intake', owner);
      builds.write(draft.id, owner, 'workflow.json', Buffer.from('{"partial":true}'));
    });
    assert.equal(silent.run.state, 'cancelled');
    assert.ok(silent.elapsed < 5_000 + progressGraceMs(5_000) + 3_000, `a silent turn stops near its limit (${silent.elapsed} ms)`);
    const visible = publicRun(silent.run);
    assert.equal(visible.errorDetail?.code, 'turn-time-limit');
    assert.deepEqual(visible.partialBuilds, [{ build: draft.id, kind: 'workflow', name: 'sales-intake', state: 'draft', files: 1 }]);
    // The kept draft is still there to continue.
    assert.equal(builds.files(draft.id).get('workflow.json')?.toString(), '{"partial":true}');
  } finally { await chat.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
