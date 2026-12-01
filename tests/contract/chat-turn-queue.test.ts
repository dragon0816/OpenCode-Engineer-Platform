import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { waitForExit } from '../../scripts/phase0/probe-http.ts';

type Message = { id: string; type: 'user' | 'assistant'; text?: string; content?: { type: 'text'; text: string }[] };

// A synthetic OpenCode session whose first turn stays active until the test releases it, like a turn that is still
// finishing its post-reply bookkeeping when the owner sends the next message.
function syntheticRuntime(alias: string) {
  const messages: Message[] = [];
  const prompts: string[] = [];
  const release = Promise.withResolvers<void>();
  let busy = false;
  let profile: Record<string, unknown> = {};
  const runtime = {
    alias, aliases: [alias], setTurnBoundary: () => undefined,
    gatewayCursor: () => 0, gatewaySince: () => [{ status: 200, output: 'text' }], redact: (text: string) => text,
    client: {
      session: {
        create: async (input: object) => (profile = { ...input, id: 'synthetic-session' }),
        prompt: async (input: { id: string; text: string; sessionID: string }) => {
          prompts.push(input.text.split('\n')[0]);
          messages.push({ id: input.id, type: 'user', text: input.text });
          busy = true;
          void (prompts.length === 1 ? release.promise : Promise.resolve()).then(() => {
            messages.push({ id: 'reply-' + input.id, type: 'assistant', content: [{ type: 'text', text: 'Synthetic reply' }] });
            busy = false;
          });
          return { id: input.id, sessionID: input.sessionID };
        },
        get: async () => ({ ...profile, model: { id: alias, providerID: 'oep-relay' }, ...(!busy && { outcome: 'succeeded' }) }),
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
