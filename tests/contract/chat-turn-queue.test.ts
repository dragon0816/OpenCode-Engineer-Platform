import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';

type Message = { id: string; type: 'user' | 'assistant'; text?: string; finish?: 'stop' | 'tool-calls'; content?: { type: 'text'; text: string }[] };

// A synthetic OpenCode session whose first turn stays active until the test releases it, like a turn that is still
// finishing its post-reply bookkeeping when the owner sends the next message.
function syntheticRuntime(alias: string, first = 'normal') {
  const messages: Message[] = [];
  const prompts: string[] = [];
  const release = Promise.withResolvers<void>();
  const modelSeat = new ModelSeat();
  const delayed = first === 'late-settlement';
  let settled = !delayed;
  let busy = false;
  let missedOutcome = false;
  let profile: Record<string, unknown> = {};
  const runtime = {
    alias, aliases: [alias], modelSeat, setTurnBoundary: () => undefined,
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
            if (prompts.length !== 1 || first !== 'outcome-read-failed' && !delayed) {
              const partial = prompts.length === 1 && first === 'partial-before-error';
              messages.push({ id: 'reply-' + input.id, type: 'assistant', finish: partial ? 'tool-calls' : 'stop',
                content: [{ type: 'text', text: partial ? 'Synthetic partial answer' : 'Synthetic reply' }] });
            }
            busy = false;
          });
          return { id: input.id, sessionID: input.sessionID };
        },
        get: async () => {
          if (!busy && prompts.length === 1 && (first === 'outcome-read-failed' || delayed) && !missedOutcome) {
            missedOutcome = true;
            throw new Error('Synthetic outcome read failed');
          }
          return { ...profile, model: { id: alias, providerID: 'oep-relay' },
            ...(!busy && settled && { outcome: prompts.length === 1 && first !== 'normal' ? 'failed' : 'succeeded' }) };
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
  const settle = () => {
    settled = true;
    messages.push({ id: 'late-reply', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Synthetic late final answer' }] });
  };
  return { runtime, prompts, release: () => release.resolve(), settle };
}

for (const [behavior, expected] of [
  ['outcome-read-failed', 'failed'], ['final-before-error', 'verified'], ['partial-before-error', 'failed'], ['late-settlement', 'verified'],
] as const) {
  test(`a queued message advances after ${behavior}`, { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-turn-reconcile-'));
    for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
    const store = new WebStore(join(root, 'web.sqlite'));
    const { runtime, prompts, release, settle } = syntheticRuntime('synthetic-model-a', behavior);
    const chat = new ChatService(store, runtime as unknown as Runtime, root, join(root, 'audit.jsonl'), () => {});
    try {
      const session = await chat.create('inspector');
      const first = { id: randomUUID(), text: 'First question', attachments: [], workbook: false };
      const next = { id: randomUUID(), text: 'Next question', attachments: [], workbook: false, route: 'queue' as const };
      await chat.submit(session, first);
      await until(async () => prompts.length || undefined, 10_000);
      assert.equal((await chat.submit(session, next)).state, 'routed');
      release();
      if (behavior === 'late-settlement') {
        await until(async () => store.workItems.byRun('web', first.id)?.state === 'indeterminate' || undefined, 15_000);
        assert.equal(runtime.modelSeat.taken, 1);
        await chat.state(session);
        assert.equal(runtime.modelSeat.taken, 1);
        assert.equal(store.routedMessages().get(next.id)?.state, 'pending');
        assert.deepEqual(prompts, [first.text]);
        settle();
      }
      await until(async () => store.turns(session.id).find(run => run.id !== first.id && run.state === 'verified'), 15_000);
      assert.equal(runtime.modelSeat.taken, 0);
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
