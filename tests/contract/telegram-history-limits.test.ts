import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { historyLimitDefaults, type TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { dataDirectory } from '../e2e/test-data.ts';

// Telegram turns use the owner's 「最近訊息則數」 and history size from the desktop settings (2026-12-10). The setting is
// saved in the central Web store; a Telegram turn runs in the channel store, which never has it saved, so it used to
// get the defaults whatever the owner chose.

/** A synthetic OpenCode that answers every prompt at once; `boundaries` keeps what each turn gave the relay. */
function syntheticRuntime(alias: string) {
  type Message = { id: string; type: 'user' | 'assistant'; text?: string; finish?: 'stop'; content?: { type: 'text'; text: string }[] };
  const messages: Message[] = [];
  const boundaries: TurnBoundary[] = [];
  let profile: Record<string, unknown> = {};
  const runtime = {
    alias, aliases: [alias], modelSeat: new ModelSeat(),
    setTurnBoundary: (value?: TurnBoundary) => { if (value) boundaries.push(value); return () => {}; },
    gatewayCursor: () => 0, gatewaySince: () => [{ request: 1, status: 200, output: 'text' }], redact: (text: string) => text,
    client: {
      session: {
        create: async (input: object) => (profile = { ...input, id: 'synthetic-session-' + randomUUID() }),
        prompt: async (input: { id: string; text: string; sessionID: string }) => {
          messages.push({ id: input.id, type: 'user', text: input.text },
            { id: 'reply-' + input.id, type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Synthetic reply' }] });
          return { id: input.id, sessionID: input.sessionID };
        },
        get: async () => ({ ...profile, model: { id: alias, providerID: 'oep-relay' }, outcome: 'succeeded' }),
        update: async () => {}, active: async () => ({}), inbox: { list: async () => [] }, interrupt: async () => {},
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
  return { runtime, boundaries };
}

test('a Telegram turn uses the history limits saved in the desktop settings', { timeout: 30_000 }, async () => {
  const root = dataDirectory();
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder), { recursive: true });
  const central = new WebStore(join(root, 'web.sqlite'));
  const telegram = new WebStore(join(root, 'telegram-chat.sqlite'));
  const synthetic = syntheticRuntime('synthetic');
  const chat = new ChatService(telegram, synthetic.runtime as unknown as Runtime, root, join(root, 'telegram-turns.jsonl'), () => {}, central);
  try {
    const chosen = { recentMessages: 12, historyBytes: 65_536 };
    assert.notDeepEqual(chosen, historyLimitDefaults);
    central.saveHistoryLimits(chosen);
    // The channel store never has the setting.
    assert.deepEqual(telegram.historyLimits(), historyLimitDefaults);
    const owner = { agentId: 'main', accountId: 'synthetic-account', bindingRevision: 1, conversationKey: 'synthetic:1' };
    const session = await chat.create('inspector', undefined, undefined, owner);
    const turn = async () => {
      const input = { id: randomUUID(), text: 'Synthetic Telegram question', attachments: [], workbook: false };
      await chat.submit(session, input, undefined, owner, { id: 'synthetic-work-' + input.id, start: () => {}, signal: new AbortController().signal });
      return input.id;
    };
    const first = await turn();
    assert.equal(synthetic.boundaries.length, 1);
    assert.deepEqual(synthetic.boundaries[0].limits, chosen);
    // The turn's context manifest records the limits it used.
    assert.deepEqual(telegram.get(first).contextManifest?.limits, chosen);
    // A later change in Settings applies to the next Telegram turn.
    const changed = { recentMessages: 4, historyBytes: 8_192 };
    central.saveHistoryLimits(changed);
    await turn();
    assert.deepEqual(synthetic.boundaries[1].limits, changed);
  } finally {
    await chat.close();
    telegram.close();
    central.close();
  }
});
