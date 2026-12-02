import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { injectMerged } from '../../apps/adapter/src/opencode/merged-messages.ts';
import type { TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import type { RelatednessModel } from '../../apps/adapter/src/runs/turn-routing.ts';
import type { WebSession } from '../../apps/adapter/src/runs/web-store.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';

type Message = { id: string; type: 'user' | 'assistant'; text?: string; time: { created: number };
  content?: { type: 'text'; text: string }[] };
type Wire = { role: string; content?: unknown; tool_call_id?: string };

/**
 * A synthetic OpenCode with any number of sessions. Each turn makes two model steps; a turn whose first line has a
 * gate waits between them until the test opens it. Every step goes through the same merge injection as OEP's relay,
 * so the test sees what the model would see.
 */
function syntheticRuntime(alias: string) {
  const sessions = new Map<string, { profile: object; messages: Message[]; busy: boolean; interrupt?: () => void }>();
  const boundaries = new Set<TurnBoundary>();
  const anchors = new WeakMap<TurnBoundary, Map<string, string>>();
  const steps: { session: string; turn: string; user: string[] }[] = [];
  const prompts: { session: string; text: string }[] = [];
  const gates = new Map<string, PromiseWithResolvers<void>>();
  let created = 0;
  const step = (session: string, turn: string, wire: Wire[]) => {
    const current = wire.findLastIndex(message => message.role === 'user');
    const boundary = [...boundaries].find(entry => String(wire[current].content).includes(entry.marker.trim()));
    let body = wire;
    const merges = boundary?.merges?.() ?? [];
    if (boundary && merges.length) {
      const delivered = anchors.get(boundary) ?? new Map<string, string>();
      anchors.set(boundary, delivered);
      const result = injectMerged(wire, current, merges, delivered);
      body = result.messages;
      if (result.fresh.length) boundary.consumed?.(result.fresh);
    }
    steps.push({ session, turn, user: body.filter(message => message.role === 'user').map(message => String(message.content).split('\n\n[OEP')[0]) });
  };
  const runtime = {
    alias, aliases: [alias], redact: (text: string) => text,
    setTurnBoundary: (value?: TurnBoundary) => {
      if (!value) { boundaries.clear(); return; }
      boundaries.add(value);
      return () => { boundaries.delete(value); };
    },
    gatewayCursor: () => 0, gatewaySince: () => [{ status: 200, output: 'text' }],
    client: {
      session: {
        create: async (input: object) => {
          const id = 'synthetic-session-' + ++created;
          sessions.set(id, { profile: { ...input, id }, messages: [], busy: false });
          return { ...input, id };
        },
        prompt: async (input: { id: string; text: string; sessionID: string }) => {
          const session = sessions.get(input.sessionID)!;
          const first = input.text.split('\n')[0];
          prompts.push({ session: input.sessionID, text: first });
          session.messages.push({ id: input.id, type: 'user', text: input.text, time: { created: Date.now() } });
          session.busy = true;
          const stopped = Promise.withResolvers<void>();
          session.interrupt = () => stopped.resolve();
          void (async () => {
            const wire: Wire[] = [{ role: 'user', content: input.text }];
            step(input.sessionID, first, wire);
            const gate = gates.get(first);
            if (gate) await Promise.race([gate.promise, stopped.promise]);
            wire.push({ role: 'assistant', content: '' }, { role: 'tool', tool_call_id: 'call-' + input.id, content: 'Synthetic tool result' });
            step(input.sessionID, first, wire);
            session.messages.push({ id: 'reply-' + input.id, type: 'assistant', time: { created: Date.now() },
              content: [{ type: 'text', text: 'Synthetic reply' }] });
            session.busy = false;
          })();
          return { id: input.id, sessionID: input.sessionID };
        },
        get: async ({ sessionID }: { sessionID: string }, options?: { signal?: AbortSignal }) => {
          options?.signal?.throwIfAborted();
          const session = sessions.get(sessionID)!;
          return { ...session.profile, model: { id: alias, providerID: 'oep-relay' }, ...(!session.busy && { outcome: 'succeeded' }) };
        },
        update: async () => {},
        active: async (options?: { signal?: AbortSignal }) => (options?.signal?.throwIfAborted(), Object.fromEntries([...sessions].filter(([, session]) => session.busy).map(([id]) => [id, true]))),
        inbox: { list: async () => [], cancel: async () => {} },
        interrupt: async ({ sessionID }: { sessionID: string }) => { sessions.get(sessionID)?.interrupt?.(); },
      },
      permission: { list: async (_input: object, options?: { signal?: AbortSignal }) => { options?.signal?.throwIfAborted(); return []; } },
      message: {
        list: async ({ sessionID, order }: { sessionID: string; order?: string }) => {
          const messages = sessions.get(sessionID)?.messages ?? [];
          return { data: order === 'desc' ? messages.toReversed() : [...messages] };
        },
      },
    },
  };
  const gate = (text: string) => {
    const entry = Promise.withResolvers<void>();
    gates.set(text, entry);
    return () => entry.resolve();
  };
  return { runtime, prompts, steps, gate };
}

async function until<T>(check: () => T | undefined | false | Promise<T | undefined | false>, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  while (true) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for the synthetic turn');
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

async function harness(t: { after: (cleanup: () => Promise<void> | void) => void }, model?: RelatednessModel, budgetMs?: number) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-turn-routing-'));
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
  const store = new WebStore(join(root, 'web.sqlite'));
  const alias = 'synthetic-model-a';
  const synthetic = syntheticRuntime(alias);
  const created: WebSession[] = [];
  const audit = join(root, 'audit.jsonl');
  const chat = new ChatService(store, synthetic.runtime as unknown as Runtime, root, audit, () => {});
  chat.useRouting({ model, budgetMs });
  chat.onSessionCreated(session => created.push(session));
  t.after(async () => { await chat.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const turn = (text: string) => ({ id: randomUUID(), text, attachments: [], workbook: false });
  const running = (session: WebSession, text: string) => until(() =>
    synthetic.prompts.some(prompt => prompt.session === session.upstreamID && prompt.text === text));
  const routes = () => readFileSync(audit, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(entry => entry.event === 'turn-route');
  return { ...synthetic, store, chat, created, turn, running, routes };
}

test('a short continuation merges into the running turn without a model call and reaches the model at its next step', async (t) => {
  let checks = 0;
  const { chat, store, gate, steps, turn, running, routes } = await harness(t, async () => { checks++; return { content: '{"related":false}' }; });
  const session = await chat.create('inspector');
  const release = gate('Draft the synthetic report');
  const first = turn('Draft the synthetic report');
  await chat.submit(session, first);
  await running(session, 'Draft the synthetic report');
  const merged = turn('繼續');
  const result = await chat.submit(session, merged);
  assert.equal(result.state, 'routed');
  assert.ok('routed' in result);
  assert.deepEqual([result.routed.decision, result.routed.reason, result.routed.state], ['merge', 'short-continuation', 'pending']);
  assert.equal(checks, 0, 'a short continuation needs no model call');
  // The same message ID sent again (a retry) returns the same decision.
  assert.equal((await chat.submit(session, merged)).state, 'routed');
  release();
  await until(() => store.get(first.id).state === 'verified');
  const turnSteps = steps.filter(entry => entry.turn === 'Draft the synthetic report');
  assert.equal(turnSteps.length, 2);
  assert.ok(!turnSteps[0].user.some(text => text.includes('繼續')), 'the first step ran before the message arrived');
  assert.ok(turnSteps[1].user.some(text => text.includes('繼續')), 'the next step carries the merged message');
  const state = await chat.state(session);
  assert.equal(state.routed[0].state, 'consumed');
  assert.equal(store.turns(session.id).length, 1, 'a consumed merge starts no turn of its own');
  const [logged] = routes();
  assert.deepEqual([logged.decision, logged.reason, logged.modelCall], ['merge', 'short-continuation', false]);
  assert.equal(typeof logged.latencyMs, 'number');
  assert.ok(!JSON.stringify(routes()).includes('繼續'), 'the route log carries no message content');
});

test('a merged message is run as the follow-up turn when the running turn ends first', async (t) => {
  const { chat, store, prompts, gate, turn, running } = await harness(t);
  const session = await chat.create('inspector');
  const release = gate('Check the synthetic invoice');
  const first = turn('Check the synthetic invoice');
  await chat.submit(session, first);
  await running(session, 'Check the synthetic invoice');
  const merged = turn('好');
  assert.equal((await chat.submit(session, merged)).state, 'routed');
  // OEP withdraws the merge from the relay just before the final step (as if it arrived after the last request).
  store.routedMessages().update(merged.id, { targetRun: 'synthetic-elsewhere' });
  release();
  await until(() => store.get(first.id).state === 'verified');
  store.routedMessages().update(merged.id, { targetRun: first.id });
  // A turn end with a pending merge starts the follow-up in the same conversation.
  await (chat as unknown as { flushMerges: (session: WebSession, run: string) => Promise<void> }).flushMerges(session, first.id);
  const record = store.routedMessages().get(merged.id)!;
  assert.equal(record.state, 'follow-up');
  assert.ok(record.runId);
  await until(() => store.get(record.runId!).state === 'verified');
  assert.deepEqual(prompts.filter(prompt => prompt.session === session.upstreamID).map(prompt => prompt.text),
    ['Check the synthetic invoice', '好']);
});

test('an unrelated message forks into a new conversation of the same assistant and runs at the same time', async (t) => {
  const inputs: unknown[] = [];
  const { chat, store, gate, prompts, turn, running, created, routes } = await harness(t, async (_prompt, input) => {
    inputs.push(input);
    return { content: '{"related": false, "reason": "a different task"}' };
  });
  const session = await chat.create('inspector');
  const release = gate('Write the synthetic migration plan');
  const first = turn('Write the synthetic migration plan');
  await chat.submit(session, first);
  await running(session, 'Write the synthetic migration plan');
  const separate = turn('What is the capital of the synthetic country?');
  const result = await chat.submit(session, separate);
  assert.ok('routed' in result);
  assert.deepEqual([result.routed.decision, result.routed.reason, result.routed.state], ['fork', 'model-unrelated', 'forked']);
  assert.equal(result.routed.note, 'a different task');
  assert.equal(inputs.length, 1);
  assert.deepEqual(Object.keys(inputs[0] as object).sort(), ['message', 'progress', 'running']);
  assert.equal(created.length, 1, 'the new conversation is announced for the session list');
  const fork = created[0];
  assert.equal(result.routed.forkSession, fork.id);
  assert.equal(store.sessionOwner(fork)?.agentID, store.sessionOwner(session)?.agentID);
  assert.equal(fork.project, session.project);
  // The forked turn runs while the original turn is still waiting at its gate.
  await running(fork, 'What is the capital of the synthetic country?');
  await until(() => store.get(separate.id).state === 'verified');
  assert.equal(store.get(first.id).state, 'running');
  assert.equal(store.turn(fork.id, separate.id)?.run.state, 'verified');
  release();
  await until(() => store.get(first.id).state === 'verified');
  assert.equal(store.turns(session.id).length, 1);
  assert.equal(prompts.length, 2);
  assert.equal(routes()[0].modelCall, true);
});

test('a relatedness check that times out or cannot decide forks', async (t) => {
  const { chat, store, gate, turn, running, routes } = await harness(t, (_prompt, _input, signal) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ failure: 'unavailable' }), { once: true });
  }), 80);
  const session = await chat.create('inspector');
  const release = gate('Index the synthetic archive');
  const first = turn('Index the synthetic archive');
  await chat.submit(session, first);
  await running(session, 'Index the synthetic archive');
  const result = await chat.submit(session, turn('Translate this synthetic paragraph into French please'));
  assert.ok('routed' in result);
  assert.deepEqual([result.routed.decision, result.routed.reason], ['fork', 'check-timeout']);
  // The decision itself stays within the check's budget (the new conversation is opened after it).
  const [logged] = routes();
  assert.equal(logged.reason, 'check-timeout');
  assert.ok(logged.latencyMs < 1_000, String(logged.latencyMs));
  release();
  await until(() => store.get(first.id).state === 'verified');

  const uncertain = await harness(t, async () => ({ content: '{"related": null, "reason": "unclear"}' }));
  const other = await uncertain.chat.create('inspector');
  const hold = uncertain.gate('Compare the synthetic quotes');
  await uncertain.chat.submit(other, uncertain.turn('Compare the synthetic quotes'));
  await uncertain.running(other, 'Compare the synthetic quotes');
  const verdict = await uncertain.chat.submit(other, uncertain.turn('Maybe also the synthetic suppliers list from last week'));
  assert.ok('routed' in verdict);
  assert.deepEqual([verdict.routed.decision, verdict.routed.reason], ['fork', 'model-uncertain']);
  hold();
});

test('the owner moves a forked message into the running turn and a merged message into a new conversation', async (t) => {
  let related = false;
  const { chat, store, gate, steps, turn, running, created } = await harness(t, async () =>
    ({ content: JSON.stringify({ related, reason: 'synthetic' }) }));
  const session = await chat.create('inspector');
  const releaseFirst = gate('Prepare the synthetic budget');
  const first = turn('Prepare the synthetic budget');
  await chat.submit(session, first);
  await running(session, 'Prepare the synthetic budget');

  // 「改成併入」: the forked turn is stopped and the message reaches the running turn at its next step.
  const releaseFork = gate('Use the synthetic Q3 numbers instead');
  const forked = turn('Use the synthetic Q3 numbers instead');
  const routed = await chat.submit(session, forked);
  assert.ok('routed' in routed && routed.routed.decision === 'fork');
  const fork = created[0];
  await running(fork, 'Use the synthetic Q3 numbers instead');
  const moved = await chat.reroute(session, forked.id, 'merge');
  assert.deepEqual([moved.decision, moved.reason, moved.decidedBy, moved.state], ['merge', 'owner-merge', 'owner', 'pending']);
  assert.equal(store.turn(fork.id, forked.id)?.run.state, 'cancelled');
  assert.equal(store.sessions().some(({ id }) => id === fork.id), false, 'the conversation opened only for this message is hidden');
  releaseFork();
  await assert.rejects(chat.reroute(session, forked.id, 'merge'), { status: 409 });

  // 「改成另開」: a merged message the turn has not read yet leaves the turn and starts in a new conversation.
  related = true;
  const merged = turn('And show the synthetic totals per team');
  const result = await chat.submit(session, merged);
  assert.ok('routed' in result);
  assert.deepEqual([result.routed.decision, result.routed.reason], ['merge', 'model-related']);
  const separated = await chat.reroute(session, merged.id, 'fork');
  assert.deepEqual([separated.decision, separated.reason, separated.state], ['fork', 'owner-fork', 'forked']);
  assert.equal(created.length, 2);
  await running(created[1], 'And show the synthetic totals per team');

  releaseFirst();
  await until(() => store.get(first.id).state === 'verified');
  const last = steps.filter(entry => entry.turn === 'Prepare the synthetic budget').at(-1)!;
  assert.ok(last.user.some(text => text.includes('Use the synthetic Q3 numbers instead')), 'the moved message was merged');
  assert.ok(!last.user.some(text => text.includes('show the synthetic totals')), 'the message moved out is not merged');
  assert.equal(store.routedMessages().get(forked.id)?.state, 'consumed');
});

test('up to three turns run at the same time and the fourth waits as 「排隊中」', async (t) => {
  const { chat, store, gate, prompts, turn } = await harness(t);
  const conversations = await Promise.all([1, 2, 3, 4].map(() => chat.create('inspector')));
  const releases = [1, 2, 3, 4].map(index => gate('Synthetic long task ' + index));
  const turns = conversations.map((_, index) => turn('Synthetic long task ' + (index + 1)));
  for (const [index, session] of conversations.entries()) await chat.submit(session, turns[index]);
  await until(() => prompts.length === 3);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(prompts.length, 3, 'the fourth turn waits for a seat');
  const waiting = turns.findIndex(({ id }) => store.get(id).state === 'accepted');
  assert.ok(waiting >= 0);
  const state = await chat.state(conversations[waiting]);
  assert.equal(state.runs[0].state, 'accepted');
  assert.equal((state.runs[0] as { queued?: string }).queued, 'pool');
  const runningIndex = turns.findIndex((_, index) => index !== waiting);
  releases[runningIndex]();
  await until(() => prompts.length === 4);
  assert.equal(((await chat.state(conversations[waiting])).runs[0] as { queued?: string }).queued, undefined);
  for (const release of releases) release();
  await until(() => turns.every(({ id }) => store.get(id).state === 'verified'));
});

test('the turn concurrency setting changes how many turns run at once', async (t) => {
  const { store } = await harness(t);
  assert.equal(store.turnConcurrency(), 3);
  assert.equal(store.saveTurnConcurrency(5), 5);
  assert.equal(store.turnConcurrency(), 5);
  assert.throws(() => store.saveTurnConcurrency(0), { status: 400 });
  assert.throws(() => store.saveTurnConcurrency(9), { status: 400 });
  assert.equal(store.turnConcurrency(), 5);
});

test('the owner chooses 插入目前工作, 排在後面 or 另開對話, and edits or removes a waiting message before it is used', async (t) => {
  let checks = 0;
  const { chat, store, gate, steps, prompts, turn, running, created } = await harness(t, async () => { checks++; return { content: '{"related":true}' }; });
  const session = await chat.create('inspector');
  const release = gate('Draft the synthetic agenda');
  const first = turn('Draft the synthetic agenda');
  await chat.submit(session, first);
  await running(session, 'Draft the synthetic agenda');

  const queued = await chat.submit(session, { ...turn('Then email it to the synthetic team'), route: 'queue' });
  const removed = await chat.submit(session, { ...turn('Also translate it'), route: 'queue' });
  const queuedSecond = await chat.submit(session, { ...turn('Then archive the synthetic agenda'), route: 'queue' });
  const merged = await chat.submit(session, { ...turn('Use a table'), route: 'merge' });
  const forked = await chat.submit(session, { ...turn('Unrelated synthetic question'), route: 'fork' });
  assert.equal(checks, 0, 'an explicit choice needs no relatedness check');
  for (const [result, decision, reason] of [[queued, 'queue', 'owner-queue'], [merged, 'merge', 'owner-merge'], [forked, 'fork', 'owner-fork']] as const) {
    assert.ok('routed' in result);
    assert.deepEqual([result.routed.decision, result.routed.reason, result.routed.decidedBy], [decision, reason, 'owner']);
  }
  assert.ok('routed' in forked && forked.routed.forkSession === created[0].id);
  const origin = await chat.state(created[0]);
  assert.equal((origin as { forkedFrom?: { session: string } }).forkedFrom?.session, session.id, 'the forked conversation links back');

  // Waiting messages can be edited or removed; the edited text is what the model reads.
  assert.ok('routed' in merged && merged.routed.editable);
  assert.equal(chat.reviseRouted(session, merged.id, 'Use a table with owners').text, 'Use a table with owners');
  assert.equal(chat.reviseRouted(session, removed.id, null).state, 'removed');
  await assert.rejects(chat.reroute(session, removed.id, 'merge'), { status: 409 });
  release();
  await until(() => store.get(first.id).state === 'verified');
  const last = steps.filter(entry => entry.turn === 'Draft the synthetic agenda').at(-1)!;
  assert.ok(last.user.some(text => text.includes('Use a table with owners')));
  assert.ok(!last.user.some(text => text.includes('email it') || text.includes('translate')), 'queued and removed messages are not merged');
  const consumed = store.routedMessages().get(merged.id)!;
  assert.equal(consumed.state, 'consumed');
  assert.ok(consumed.consumedAt);
  assert.throws(() => chat.reviseRouted(session, merged.id, 'too late'), { status: 409 });
  await assert.rejects(chat.reroute(session, merged.id, 'queue'), { status: 409 });

  // The queued message runs as the next turn of the same conversation once the running turn ends.
  const followUp = await until(() => {
    const record = store.routedMessages().get(queued.id);
    return record?.state === 'follow-up' && record.runId ? record : undefined;
  });
  await until(() => store.get(followUp.runId!).state === 'verified');
  // Each queued message is its own turn, in the order sent.
  const second = await until(() => {
    const record = store.routedMessages().get(queuedSecond.id);
    return record?.state === 'follow-up' && record.runId ? record : undefined;
  });
  assert.notEqual(second.runId, followUp.runId);
  await until(() => store.get(second.runId!).state === 'verified');
  assert.deepEqual(prompts.filter(prompt => prompt.session === session.upstreamID).map(prompt => prompt.text),
    ['Draft the synthetic agenda', 'Then email it to the synthetic team', 'Then archive the synthetic agenda']);
});

test('a queued message moves into the running turn with one click', async (t) => {
  const { chat, store, gate, steps, turn, running } = await harness(t);
  const session = await chat.create('inspector');
  const release = gate('Summarise the synthetic minutes');
  const first = turn('Summarise the synthetic minutes');
  await chat.submit(session, first);
  await running(session, 'Summarise the synthetic minutes');
  const queued = await chat.submit(session, { ...turn('Keep it under 100 words'), route: 'queue' });
  const moved = await chat.reroute(session, queued.id, 'merge');
  assert.deepEqual([moved.decision, moved.state, moved.reason], ['merge', 'pending', 'owner-merge']);
  release();
  await until(() => store.get(first.id).state === 'verified');
  assert.ok(steps.filter(entry => entry.turn === 'Summarise the synthetic minutes').at(-1)!.user.some(text => text.includes('under 100 words')));
  assert.equal(store.turns(session.id).length, 1);
});
