import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';

type Message = { id: string; type: 'user' | 'assistant'; text?: string; finish?: 'stop' | 'tool-calls'; content?: { type: 'text'; text: string }[] };

// A synthetic OpenCode session whose first turn stays active until the test releases it, like a turn that is still
// finishing its post-reply bookkeeping when the owner sends the next message.
function syntheticRuntime(alias: string, first = 'normal') {
  const messages: Message[] = [];
  const prompts: string[] = [];
  const release = Promise.withResolvers<void>();
  let busy = false;
  let missedOutcome = false;
  let profile: Record<string, unknown> = {};
  const runtime = {
    alias, aliases: [alias], setTurnBoundary: () => undefined,
    gatewayCursor: () => 0, gatewaySince: () => prompts.length !== 1 || first === 'normal' ? [{ status: 200, output: 'text' }]
      : first === 'partial-before-error' ? [{ status: 200, output: 'tool' }]
      : [{ status: 409 }, ...(first === 'final-before-error' ? [{ status: 200, output: 'text' }] : [])], redact: (text: string) => text,
    client: {
      session: {
        create: async (input: object) => (profile = { ...input, id: 'synthetic-session' }),
        prompt: async (input: { id: string; text: string; sessionID: string }) => {
          prompts.push(input.text.split('\n')[0]);
          messages.push({ id: input.id, type: 'user', text: input.text });
          busy = true;
          void (prompts.length === 1 ? release.promise : Promise.resolve()).then(() => {
            if (prompts.length !== 1 || first !== 'outcome-read-failed') {
              const partial = prompts.length === 1 && first === 'partial-before-error';
              messages.push({ id: 'reply-' + input.id, type: 'assistant', finish: partial ? 'tool-calls' : 'stop',
                content: [{ type: 'text', text: partial ? 'Synthetic partial answer' : 'Synthetic reply' }] });
            }
            busy = false;
          });
          return { id: input.id, sessionID: input.sessionID };
        },
        get: async () => {
          if (!busy && prompts.length === 1 && first === 'outcome-read-failed' && !missedOutcome) {
            missedOutcome = true;
            throw new Error('Synthetic outcome read failed');
          }
          return { ...profile, model: { id: alias, providerID: 'oep-relay' },
            ...(!busy && { outcome: prompts.length === 1 && first !== 'normal' ? 'failed' : 'succeeded' }) };
        },
        update: async () => {}, active: async () => busy ? { 'synthetic-session': true } : {}, inbox: { list: async () => [] },
        interrupt: async () => {},
      },
      permission: { list: async () => [] },
      message: {
        list: async ({ type, order }: { type?: string; order?: string }) => {
          const selected = messages.filter(message => !type || message.type === type);
          return { data: order === 'desc' ? selected.toReversed() : selected };
        },
      },
    },
  };
  return { runtime, prompts, release: () => release.resolve() };
}

test('a message sent while the previous turn finishes waits behind it instead of failing with turn-pending', async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-turn-queue-'));
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
  const store = new WebStore(join(root, 'web.sqlite'));
  const alias = 'synthetic-model-a';
  const { runtime, prompts, release } = syntheticRuntime(alias);
  const settled = new Set<string>();
  const both = Promise.withResolvers<void>();
  const chat = new ChatService(store, runtime as unknown as Runtime, root, join(root, 'audit.jsonl'), (id) => {
    for (const run of store.turns(id)) if (run.state === 'verified') settled.add(run.id);
    if (settled.size === 2) both.resolve();
  });
  try {
    const session = await chat.create('inspector');
    const turn = (text: string) => ({ id: randomUUID(), text, attachments: [], workbook: false });
    const first = turn('FIRST synthetic question');
    const second = turn('SECOND synthetic question');
    await chat.submit(session, first);
    const started = AbortSignal.timeout(5_000);
    while (!prompts.length) {
      started.throwIfAborted();
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(store.get(first.id).state, 'running');
    // The second message is accepted and queued; it does not reach OpenCode before the first turn ends.
    assert.equal((await chat.submit(session, second)).state, 'accepted');
    // Only one message waits at a time.
    await assert.rejects(chat.submit(session, turn('THIRD synthetic question')), { status: 409, message: /此會話仍在處理/ });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(prompts, ['FIRST synthetic question']);
    release();
    assert.equal(await waitForExit(both.promise.then(() => true), 10_000), true);
    assert.deepEqual(prompts, ['FIRST synthetic question', 'SECOND synthetic question']);
    assert.deepEqual([store.get(first.id).state, store.get(second.id).state], ['verified', 'verified']);
  } finally { await chat.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

for (const [behavior, expected] of [
  ['outcome-read-failed', 'failed'], ['final-before-error', 'verified'], ['partial-before-error', 'failed'],
] as const) {
  test(`a queued message advances after ${behavior}`, { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-turn-reconcile-'));
    for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
    const store = new WebStore(join(root, 'web.sqlite'));
    const { runtime, prompts, release } = syntheticRuntime('synthetic-model-a', behavior);
    const chat = new ChatService(store, runtime as unknown as Runtime, root, join(root, 'audit.jsonl'), () => {});
    try {
      const session = await chat.create('inspector');
      const first = { id: randomUUID(), text: 'First question', attachments: [], workbook: false };
      const next = { id: randomUUID(), text: 'Next question', attachments: [], workbook: false };
      await chat.submit(session, first);
      await until(async () => prompts.length || undefined, 10_000);
      assert.equal((await chat.submit(session, next)).state, 'accepted');
      release();
      await until(async () => store.get(next.id).state === 'verified' || undefined, 12_000);
      assert.deepEqual(prompts, [first.text, next.text]);
      assert.equal(store.get(first.id).state, expected);
      assert.equal(store.get(first.id).errors.length, expected === 'verified' ? 0 : 1);
      if (behavior === 'partial-before-error') {
        const snapshot = await chat.state(session);
        assert.equal(snapshot.runs.find(run => run.id === first.id)?.errorDetail?.code, 'turn-reply-incomplete');
        assert.ok(snapshot.messages?.some(message => message.runId === first.id && message.text === 'Synthetic partial answer'));
      }
    } finally { release(); await chat.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
  });
}
