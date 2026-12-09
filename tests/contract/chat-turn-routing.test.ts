import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { brokerMcpName, readFileTool, writeFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { ChatService, opencodeBusyNoticeMs, type DelegatedTurnLease } from '../../apps/adapter/src/http/chat.ts';
import { SubagentStop } from '../../apps/adapter/src/runs/subagents.ts';
import { injectMerged } from '../../apps/adapter/src/opencode/merged-messages.ts';
import type { TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import type { WebSession } from '../../apps/adapter/src/runs/web-store.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { processCreated } from '../../apps/adapter/src/runs/process-identity.ts';
import { ProjectWriterJobs } from '../../apps/adapter/src/runs/project-writer-jobs.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { PeerOwnershipTimeout } from '../../scripts/phase0/probe-listeners.ts';
import { redactFields } from '../../scripts/phase0/probe-redaction.ts';

type Message = { id: string; type: 'user' | 'assistant'; text?: string; time: { created: number };
  content?: ({ type: 'text'; text: string } | { type: 'tool'; id: string; name: string; state: { status: 'completed'; content: [] };
    time: { created: number; completed: number } })[] };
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
  const prompts: { session: string; text: string; files?: unknown[] }[] = [];
  const gates = new Map<string, PromiseWithResolvers<void>>();
  let creation: { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;
  let created = 0;
  const step = (session: string, turn: string, wire: Wire[]) => {
    const current = wire.findLastIndex(message => message.role === 'user');
    const boundary = [...boundaries].find(entry => String(wire[current].content).includes(entry.marker.trim()));
    let body = wire;
    const candidates = boundary?.merges?.() ?? [];
    const fresh = candidates.filter(({ id }) => !anchors.get(boundary!)?.has(id)).map(({ id }) => id);
    const claimed = new Set(boundary?.claimMerges?.(fresh) ?? fresh);
    const merges = candidates.filter(({ id }) => anchors.get(boundary!)?.has(id) || claimed.has(id));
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
    alias, aliases: [alias], modelSeat: new ModelSeat(), redact: (text: string) => text,
    setTurnBoundary: (value?: TurnBoundary) => {
      if (!value) { boundaries.clear(); return; }
      boundaries.add(value);
      return () => { boundaries.delete(value); };
    },
    partialReply: (sessionId: string, turnId: string, text: string) => {
      sessions.get(sessionId)!.messages.push({ id: 'partial-' + turnId, type: 'assistant', time: { created: Date.now() },
        content: [{ type: 'text', text }] });
    },
    /** OpenCode recorded a tool call of the model, as it does for every tool call of a completion it received. */
    toolReply: (sessionId: string, callId: string) => {
      sessions.get(sessionId)!.messages.push({ id: 'tool-' + callId, type: 'assistant', time: { created: Date.now() },
        content: [{ type: 'tool', id: callId, name: 'synthetic_tool', state: { status: 'completed', content: [] },
          time: { created: Date.now(), completed: Date.now() } }] });
    },
    interruptStream: (turnId: string, text: string) => {
      const boundary = [...boundaries].find(entry => entry.id === turnId)!;
      boundary.signal.addEventListener('abort', () => boundary.interruptedText?.(text), { once: true });
    },
    /** The relay's view of a running turn, for tests that play a model request by hand. */
    boundary: (turnId: string) => [...boundaries].find(entry => entry.id === turnId)!,
    gatewayCursor: () => 0, gatewaySince: () => [{ status: 200, output: 'text' }],
    client: {
      mcp: { list: async ({ location }: { location: { directory: string } }) =>
        ({ data: [{ name: brokerMcpName, status: { status: 'connected' } }], location }) },
      session: {
        create: async (input: object) => {
          const paused = creation;
          creation = undefined;
          paused?.entered.resolve();
          await paused?.release.promise;
          const id = 'synthetic-session-' + ++created;
          sessions.set(id, { profile: { ...input, id }, messages: [], busy: false });
          return { ...input, id };
        },
        prompt: async (input: { id: string; text: string; sessionID: string; files?: unknown[] }) => {
          const session = sessions.get(input.sessionID)!;
          const first = input.text.split('\n')[0];
          prompts.push({ session: input.sessionID, text: first, files: input.files });
          session.messages.push({ id: input.id, type: 'user', text: input.text, time: { created: Date.now() } });
          session.busy = true;
          const stopped = Promise.withResolvers<void>();
          session.interrupt = () => {
            session.busy = false;
            stopped.resolve();
          };
          void (async () => {
            const wire: Wire[] = [{ role: 'user', content: input.text }];
            step(input.sessionID, first, wire);
            const gate = gates.get(first);
            if (gate && await Promise.race([gate.promise.then(() => true), stopped.promise.then(() => false)]) === false) return;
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
          return { ...session.profile, ...(!session.busy && { outcome: 'succeeded' }) };
        },
        switchModel: async ({ sessionID, model }: { sessionID: string; model: { id: string; providerID: string } }) => {
          const session = sessions.get(sessionID)!;
          session.profile = { ...session.profile, model };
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
  const gateCreation = () => {
    creation = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    return creation;
  };
  return { runtime, prompts, steps, gate, gateCreation };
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

async function harness(t: { after: (cleanup: () => Promise<void> | void) => void }) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-turn-routing-'));
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
  let store = new WebStore(join(root, 'web.sqlite'));
  const alias = 'synthetic-model-a';
  const synthetic = syntheticRuntime(alias);
  const created: WebSession[] = [];
  const audit = join(root, 'audit.jsonl');
  let chat = new ChatService(store, synthetic.runtime as unknown as Runtime, root, audit, () => {});
  chat.onSessionCreated(session => created.push(session));
  t.after(async () => { await chat.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const restart = async () => {
    await chat.close();
    store.close();
    store = new WebStore(join(root, 'web.sqlite'));
    chat = new ChatService(store, synthetic.runtime as unknown as Runtime, root, audit, () => {});
    chat.onSessionCreated(session => created.push(session));
    return { chat, store };
  };
  const turn = (text: string) => ({ id: randomUUID(), text, attachments: [], workbook: false });
  const running = (session: WebSession, text: string) => until(() =>
    synthetic.prompts.some(prompt => prompt.session === session.upstreamID && prompt.text === text));
  const routes = () => readFileSync(audit, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(entry => entry.event === 'turn-route');
  return { ...synthetic, store, chat, created, turn, running, routes, restart, root };
}

test('default steer sends even an unrelated message at the next model step without a classifier', async (t) => {
  const { chat, store, gate, steps, turn, running, routes } = await harness(t);
  const session = await chat.create('inspector');
  const release = gate('Draft the synthetic report');
  const first = turn('Draft the synthetic report');
  await chat.submit(session, first);
  await running(session, 'Draft the synthetic report');
  const merged = turn('An unrelated synthetic question');
  const result = await chat.submit(session, merged);
  assert.equal(result.state, 'routed');
  assert.ok('routed' in result);
  assert.deepEqual([result.routed.decision, result.routed.reason, result.routed.state], ['merge', 'default-steer', 'pending']);
  // The same message ID sent again (a retry) returns the same decision.
  assert.equal((await chat.submit(session, merged)).state, 'routed');
  release();
  await until(() => store.get(first.id).state === 'verified');
  const turnSteps = steps.filter(entry => entry.turn === 'Draft the synthetic report');
  assert.equal(turnSteps.length, 2);
  assert.ok(!turnSteps[0].user.some(text => text.includes(merged.text)), 'the first step ran before the message arrived');
  assert.ok(turnSteps[1].user.some(text => text.includes(merged.text)), 'the next step carries the merged message');
  const state = await chat.state(session);
  assert.equal(state.routed[0].state, 'consumed');
  assert.equal(store.turns(session.id).length, 1, 'a consumed merge starts no turn of its own');
  const [logged] = routes();
  assert.deepEqual([logged.decision, logged.reason, logged.modelCall], ['merge', 'default-steer', false]);
  assert.equal(typeof logged.latencyMs, 'number');
  assert.ok(!JSON.stringify(routes()).includes(merged.text), 'the route log carries no message content');
});

test('a message sent again with the same ID is the same turn, and another message under that ID is refused', async (t) => {
  // The browser sends a message again when its first send got no readable answer (turn-submit.js): this is what makes
  // that safe.
  const { chat, store, turn, steps } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('A synthetic message that is sent twice');
  const accepted = await chat.submit(session, first);
  assert.equal(accepted.id, first.id);
  // Sent again while the turn runs, and again after it ended: the same turn both times.
  assert.equal((await chat.submit(session, { ...first })).id, first.id);
  await until(() => store.get(first.id).state === 'verified');
  const again = await chat.submit(session, { ...first });
  assert.deepEqual([again.id, again.state], [first.id, 'verified']);
  assert.equal(store.turns(session.id).length, 1);
  assert.equal(steps.filter(entry => entry.turn === first.text).length, 2, 'the model saw the message in one turn only');
  const refused = (code: string) => (error: unknown) => (error as { detail?: { code?: string } }).detail?.code === code;
  await assert.rejects(chat.submit(session, { ...first, text: 'Another synthetic message' }), refused('message-id-in-use'));
  // Review of 9a90d4f: a copy that arrives while the conversation's model is being changed was told "model changing"
  // although OEP already had the message. A message OEP has is answered with what it has; a new one still waits.
  const switching = (chat as unknown as { switching: Set<string> }).switching;
  switching.add(session.id);
  try {
    const during = await chat.submit(session, { ...first });
    assert.deepEqual([during.id, during.state], [first.id, 'verified']);
    await assert.rejects(chat.submit(session, turn('A new synthetic message')), refused('model-changing'));
  } finally { switching.delete(session.id); }
  // The same ID in another conversation is not that conversation's message.
  const other = await chat.create('inspector');
  await assert.rejects(chat.submit(other, { ...first }), refused('message-id-unavailable'));
  assert.equal(store.turns(other.id).length, 0);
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

test('an explicit fork runs in parallel in a new conversation of the same assistant', async (t) => {
  const { chat, store, gate, prompts, turn, running, created, routes } = await harness(t);
  const session = await chat.create('inspector');
  const release = gate('Write the synthetic migration plan');
  const first = turn('Write the synthetic migration plan');
  await chat.submit(session, first);
  await running(session, 'Write the synthetic migration plan');
  const separate = turn('What is the capital of the synthetic country?');
  const result = await chat.submit(session, { ...separate, route: 'fork' });
  assert.ok('routed' in result);
  assert.deepEqual([result.routed.decision, result.routed.reason, result.routed.state], ['fork', 'owner-fork', 'forked']);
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
  assert.equal(routes()[0].modelCall, false);
});

test('a started fork can be copied to a draft only and preserves the earlier run', async (t) => {
  const { chat, store, gate, steps, turn, running, created, runtime } = await harness(t);
  const session = await chat.create('inspector');
  const releaseFirst = gate('Prepare the synthetic budget');
  const first = turn('Prepare the synthetic budget');
  await chat.submit(session, first);
  await running(session, 'Prepare the synthetic budget');

  // The fork is already running when the owner corrects it.
  const releaseFork = gate('Use the synthetic Q3 numbers instead');
  const forked = turn('Use the synthetic Q3 numbers instead');
  const routed = await chat.submit(session, { ...forked, route: 'fork' });
  assert.ok('routed' in routed && routed.routed.decision === 'fork');
  const fork = created[0];
  await running(fork, 'Use the synthetic Q3 numbers instead');
  runtime.partialReply(fork.upstreamID, store.get(forked.id).submissionID!, 'Synthetic partial fork output');
  await assert.rejects(chat.reroute(session, forked.id, 'merge'), (error: { detail?: { code: string } }) => error.detail?.code === 'routed-message-used');
  const copy = chat.copyRouted(session, forked.id);
  assert.equal(copy.draft.text, forked.text);
  assert.equal(store.routedMessages().forSession(session.id).length, 1);
  assert.equal(store.turn(fork.id, forked.id)?.run.state, 'running');
  assert.equal(store.sessions().some(({ id }) => id === fork.id), true);
  assert.equal(store.routedMessages().get(forked.id)?.state, 'forked');
  assert.ok((await chat.state(fork)).messages?.some(message => message.text === 'Synthetic partial fork output'));
  releaseFork();
  await until(() => store.get(forked.id).state === 'verified');

  // 「改成另開」: a merged message the turn has not read yet leaves the turn and starts in a new conversation.
  const merged = turn('And show the synthetic totals per team');
  const result = await chat.submit(session, merged);
  assert.ok('routed' in result);
  assert.deepEqual([result.routed.decision, result.routed.reason], ['merge', 'default-steer']);
  const separated = await chat.reroute(session, merged.id, 'fork');
  assert.deepEqual([separated.decision, separated.reason, separated.state], ['fork', 'owner-fork', 'forked']);
  assert.equal(created.length, 2);
  await running(created[1], 'And show the synthetic totals per team');

  releaseFirst();
  await until(() => store.get(first.id).state === 'verified');
  const last = steps.filter(entry => entry.turn === 'Prepare the synthetic budget').at(-1)!;
  assert.ok(!last.user.some(text => text.includes(forked.text)), 'copying alone did not send the fork back');
  assert.ok(!last.user.some(text => text.includes('show the synthetic totals')), 'the message moved out is not merged');
  const explicit = turn(copy.draft.text);
  await chat.submit(session, explicit);
  await running(session, forked.text);
});

test('an owner-set cap of three queues the fourth conversation', async (t) => {
  const { chat, store, gate, prompts, turn, runtime } = await harness(t);
  runtime.modelSeat.setCapacity(store.saveTurnConcurrency(3));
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
  assert.equal(store.turnConcurrency(), 0);
  assert.equal(store.saveTurnConcurrency(5), 5);
  assert.equal(store.turnConcurrency(), 5);
  assert.equal(store.saveTurnConcurrency(''), 0);
  assert.equal(store.saveTurnConcurrency(99), 99);
  assert.equal(store.turnConcurrency(), 99);
});

test('the owner chooses 插入目前工作, 排在後面 or 另開對話, and edits or removes a waiting message before it is used', async (t) => {
  const { chat, store, gate, steps, prompts, turn, running, created } = await harness(t);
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
  for (const [result, decision, reason] of [[queued, 'queue', 'owner-queue'], [merged, 'merge', 'owner-merge'], [forked, 'fork', 'owner-fork']] as const) {
    assert.ok('routed' in result);
    assert.deepEqual([result.routed.decision, result.routed.reason, result.routed.decidedBy], [decision, reason, 'owner']);
  }
  assert.ok('routed' in forked && forked.routed.forkSession === created[0].id);
  const origin = await chat.state(created[0]);
  assert.equal((origin as { forkedFrom?: { session: string } }).forkedFrom?.session, session.id, 'the forked conversation links back');

  // Waiting messages can be edited or removed; the edited text is what the model reads.
  assert.ok('routed' in merged && merged.routed.editable);
  assert.equal(chat.reviseRouted(session, merged.id, 'Use a table with owners', merged.routed.revision!).text, 'Use a table with owners');
  assert.ok('routed' in removed);
  assert.equal(chat.reviseRouted(session, removed.id, null, removed.routed.revision!).state, 'removed');
  await assert.rejects(chat.reroute(session, removed.id, 'merge'), { status: 409 });
  release();
  await until(() => store.get(first.id).state === 'verified');
  const last = steps.filter(entry => entry.turn === 'Draft the synthetic agenda').at(-1)!;
  assert.ok(last.user.some(text => text.includes('Use a table with owners')));
  assert.ok(!last.user.some(text => text.includes('email it') || text.includes('translate')), 'queued and removed messages are not merged');
  const consumed = store.routedMessages().get(merged.id)!;
  assert.equal(consumed.state, 'consumed');
  assert.ok(consumed.consumedAt);
  assert.throws(() => chat.reviseRouted(session, merged.id, 'too late', consumed.updatedAt), { status: 409 });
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

test('switching a Gateway conversation to a helper waits for its queued messages', async t => {
  const { chat, store, gate, running, turn, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Synthetic Gateway turn');
  const release = gate(first.text);
  t.after(release);
  await chat.submit(session, first);
  await running(session, first.text);
  const queued = { ...turn('Synthetic Gateway follow-up'), route: 'queue' as const };
  await chat.submit(session, queued);
  const helper = { provider: 'codex_cli', model: null } as const;
  await assert.rejects(chat.switchModel(session, session.alias, helper),
    (error: { detail?: { code: string } }) => error.detail?.code === 'model-change-queued');
  assert.equal(store.routedMessages().get(queued.id)?.state, 'pending');
  assert.equal(session.modelSelection, undefined);
  release();
  await running(session, queued.text);
  await until(() => store.turns(session.id).length === 2 && store.turns(session.id).at(-1)?.state === 'verified');
  assert.deepEqual(prompts.map(({ text }) => text), [first.text, queued.text]);
  assert.deepEqual((await chat.switchModel(session, session.alias, helper)).modelSelection, helper);
});

test('a rejected archive preserves queued messages and resumes draining', { timeout: 10_000 }, async t => {
  const { chat, store, gate, running, turn, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const original = turn('Synthetic running chat during archive');
  t.after(gate(original.text));
  await chat.submit(session, original);
  await running(session, original.text);
  const queued = { ...turn('Synthetic queued for a project that stays active'), route: 'queue' as const };
  await chat.submit(session, queued);
  await assert.rejects(chat.withStoppedAgentWork('main', async () => {
    assert.equal(store.routedMessages().get(queued.id)?.state, 'pending');
    throw new Error('Synthetic revision changed before archive commit');
  }), /revision changed/);
  await until(() => store.routedMessages().get(queued.id)?.state === 'follow-up');
  await running(session, queued.text);
  assert.deepEqual(prompts.map(({ text }) => text), [original.text, queued.text]);
});

test('a Gateway tool waiting for a project surrenders its seat without holding the folder during reacquisition', { timeout: 45_000 }, async t => {
  const { chat, store, gate, running, runtime, turn, prompts } = await harness(t);
  const folder = 'synthetic-project-folder';
  const projects = store.assistantProjects!;
  Object.assign(projects, { get: () => ({ identity: folder, revision: 1 }), requireBinding: () => {} });
  type Tool = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  const tools = new Map<string, Tool>();
  Object.assign(runtime, { toolTickets: {
    begin: ({ runID }: { runID: string }, _signal: AbortSignal, _live: unknown, invoke: Tool) => {
      tools.set(runID, invoke);
      return { close: () => {} };
    },
  } });
  runtime.modelSeat.setCapacity(1);
  const original = turn('Synthetic Gateway project turn');
  const unrelated = turn('Synthetic independent turn with its own seat');
  const finishOriginal = gate(original.text);
  const finishUnrelated = gate(unrelated.text);
  const controller = new AbortController();
  const { signal } = controller;
  const first = await chat.create('inspector');
  const second = await chat.create('inspector');
  await projects.writers.acquire(folder, 'first-writer', signal);
  try {
    await chat.submit(first, original);
    await running(first, original.text);
    const tool = tools.get(original.id)!(writeFileTool, { name: 'synthetic.txt', content: 'Synthetic output' }, signal);
    void tool.catch(() => {});
    await until(async () => (await chat.state(first)).runs.find(run => run.id === original.id)?.queued === 'project');
    await chat.submit(second, unrelated);
    await until(() => prompts.some(({ text }) => text === unrelated.text), 15_000);
    projects.writers.release('first-writer');
    await until(async () => (await chat.state(first)).runs.find(run => run.id === original.id)?.queued === 'pool');
    assert.equal(projects.writers.holder(folder), undefined);
    await projects.writers.run(folder, 'another-writer', signal, () => {
      assert.equal(runtime.modelSeat.taken, 1, 'the unrelated turn still owns the only seat');
    });
    finishUnrelated();
    await tool;
    finishOriginal();
    await until(() => store.get(original.id).state === 'verified');
  } finally {
    projects.writers.release('first-writer');
    controller.abort();
    finishOriginal();
    finishUnrelated();
  }
});

test('an interrupt retries a Stop request that never reached OpenCode', { timeout: 10_000 }, async t => {
  const { chat, store, runtime, gate, running, turn, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const original = turn('Synthetic interrupted task with a dropped request');
  t.after(gate(original.text));
  const interrupt = runtime.client.session.interrupt;
  let attempts = 0;
  runtime.client.session.interrupt = async input => {
    if (++attempts === 1) throw new Error('Synthetic Stop request dropped before receipt');
    await interrupt(input);
  };
  await chat.submit(session, original);
  await running(session, original.text);
  const replacement = { ...turn('Synthetic replacement after dropped request'), route: 'interrupt' as const };
  await chat.submit(session, replacement);
  await until(() => store.get(original.id).state === 'indeterminate');
  await until(() => store.routedMessages().get(replacement.id)?.state === 'follow-up', 4000);
  await running(session, replacement.text);
  assert.equal(attempts, 2);
  assert.deepEqual(prompts.map(({ text }) => text), [original.text, replacement.text]);
});

test('the owner’s Stop is sent again when its connection’s peer check ran out of time, and the turn ends as stopped', { timeout: 20_000 }, async t => {
  const { chat, store, runtime, gate, running, turn } = await harness(t);
  const session = await chat.create('inspector');
  const input = turn('Synthetic task stopped on a busy computer');
  t.after(gate(input.text));
  // The checked connection raises this before it writes any request byte: OpenCode never received the request.
  const missedPeer = () => Object.assign(new Error('transport'), { name: 'ClientError', reason: 'Transport', cause: new PeerOwnershipTimeout() });
  const { interrupt, active } = runtime.client.session;
  const inbox = runtime.client.session.inbox.list;
  let stops = 0, reads = 0, inboxReads = 0;
  runtime.client.session.interrupt = async request => {
    if (++stops === 1) throw missedPeer();
    await interrupt(request);
  };
  await chat.submit(session, input);
  await running(session, input.text);
  // The reads that confirm the stop each need a connection of their own; one of each misses its check once.
  runtime.client.session.active = async options => {
    if (++reads === 1) throw missedPeer();
    return active(options);
  };
  runtime.client.session.inbox.list = async () => {
    if (++inboxReads === 1) throw missedPeer();
    return inbox();
  };
  assert.equal((await chat.cancel(session, input.id)).state, 'cancelled');
  assert.equal(store.get(input.id).state, 'cancelled');
  assert.equal(stops, 2, 'the Stop that was never sent goes out once more');
  assert.ok(reads >= 2 && inboxReads >= 2);
});

test('correcting a fork during session creation revokes its admission before the original turn consumes it', async t => {
  const { chat, store, turn, running, gate, gateCreation, prompts, steps } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Prepare the synthetic summary');
  const finish = gate(first.text);
  await chat.submit(session, first);
  await running(session, first.text);
  const message = { ...turn('One synthetic detail'), route: 'fork' as const };
  const creation = gateCreation();
  const submit = chat.submit(session, message);
  try {
    await creation.entered.promise;
    assert.equal((await chat.reroute(session, message.id, 'merge')).state, 'pending');
    finish();
    await until(() => store.routedMessages().get(message.id)?.state === 'consumed');
  } finally { creation.release.resolve(); }
  await submit;
  await until(() => store.get(first.id).state === 'verified');
  assert.equal(store.sessions().length, 1);
  assert.deepEqual(prompts.map(({ text }) => text), [first.text]);
  assert.equal(steps.filter(({ user }) => user.some(text => text.includes(message.text))).length, 1);
});

for (const { workbook, durable } of [{ workbook: false, durable: false }, { workbook: true, durable: false }, { workbook: true, durable: true }]) {
  test(`a recovered Gateway ${workbook ? 'workbook' : 'chat'} run with ${durable ? 'a' : 'no'} durable submission runs its interrupt replacement once`, { timeout: 15000 }, async t => {
    const { store, chat, turn, restart, prompts, runtime } = await harness(t);
    const session = await chat.create('inspector');
    const first = { ...turn('not sent before crash'), workbook };
    const now = Date.now();
    store.saveTurn(session.id, { id: first.id, mode: workbook ? 'web-workbook' : 'web-chat', state: 'accepted', createdAt: now, workspace: chat.workspace(session),
      alias: session.alias, sessionID: session.upstreamID, submissionID: 'synthetic-absent', retries: 0, errors: [] }, 'hash', undefined, {
      agentId: 'main', source: 'direct', sourceKey: 'web:' + first.id, effectClass: 'verified_read', run: { store: 'web', id: first.id },
      payload: { kind: 'web-turn', serialKey: 'web:' + session.id, sessionId: session.id, input: first },
    });
    const work = store.workItems.claim(() => true)!;
    assert.ok(store.workItems.markStarted(work));
    store.change(first.id, 'running');
    const next = { ...turn('replace the lost request'), route: 'interrupt' as const };
    assert.equal((await chat.submit(session, next)).state, 'routed');
    assert.equal(store.routedMessages().get(next.id)?.input.interruptedSubmission, 'synthetic-absent');
    if (durable) {
      await runtime.client.session.prompt({ sessionID: session.upstreamID, id: 'synthetic-absent', text: first.text });
      assert.deepEqual(await runtime.client.session.active(), {});
    }
    const reopened = await restart();
    const outcome = durable ? 'cancelled' : 'failed';
    await until(() => reopened.store.get(first.id).state === outcome, 4000);
    await until(() => reopened.store.routedMessages().get(next.id)?.state === 'follow-up');
    await until(() => prompts.some(prompt => prompt.text === next.text));
    assert.equal(reopened.store.workItems.get(work.id)?.state, outcome);
    assert.deepEqual(prompts.map(prompt => prompt.text), durable ? [first.text, next.text] : [next.text]);
    assert.equal((await reopened.chat.submit(session, next)).state, 'routed');
    assert.equal(reopened.store.turns(session.id).length, 2);
  });
}

test('startup drains terminal-run pending messages and recovers a pre-admission follow-up and fork', async t => {
  const { chat, store, restart, turn, running, prompts, runtime } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Finish synthetic work before the crash');
  await chat.submit(session, first);
  await running(session, first.text);
  await until(() => store.get(first.id).state === 'verified');
  // Persist the values visible in SQLite after terminal status committed and before the drain began.
  const add = (text: string, state: 'pending' | 'follow-up' | 'forked') => {
    const input = turn(text);
    store.routedMessages().insert({ id: input.id, sessionId: session.id, targetRun: first.id,
      decision: state === 'forked' ? 'fork' : 'queue', reason: 'owner-queue', decidedBy: 'owner',
      state, hash: input.id, input, ...(state === 'follow-up' && { runId: randomUUID() }),
      latencyMs: 0, createdAt: Date.now() });
    return input.id;
  };
  const firstQueued = add('Synthetic pending after terminal', 'pending');
  const secondQueued = add('Synthetic interrupted admission', 'follow-up');
  const forked = add('Synthetic interrupted fork', 'forked');
  const nextModel = 'synthetic-follow-up-model';
  runtime.aliases.push(nextModel);
  const revision = store.agents().find(({ id }) => id === 'main')!.revision;
  store.updateAgent('main', revision, { modelSource: 'claude_code' }, 'available');
  store.updateAgent('main', revision + 1, { modelSource: 'gateway', defaultModel: nextModel }, 'available');

  const resumed = await restart();
  await until(() => resumed.store.turns(session.id).filter(({ state }) => state === 'verified').length === 3);
  await until(() => {
    const item = resumed.store.routedMessages().get(forked);
    return item?.runId && resumed.store.get(item.runId).state === 'verified';
  });
  assert.deepEqual(prompts.filter(entry => entry.session === session.upstreamID).map(({ text }) => text),
    [first.text, 'Synthetic pending after terminal', 'Synthetic interrupted admission']);
  const a = resumed.store.routedMessages().get(firstQueued)!;
  const b = resumed.store.routedMessages().get(secondQueued)!;
  assert.equal(b.targetRun, a.runId);
  assert.equal(resumed.store.get(a.runId!).alias, nextModel, 'queued follow-up uses the new Gateway model');
  assert.equal(resumed.store.get(b.runId!).alias, nextModel);
  assert.equal(resumed.store.workItems.byRun('web', b.runId!)?.payload.sessionId, session.id);
});

test('queued Telegram turns in an existing conversation use the assistant’s saved Gateway model', async t => {
  const { root, store, runtime, turn } = await harness(t);
  const telegram = new WebStore(join(root, 'telegram-chat.sqlite'));
  const chat = new ChatService(telegram, runtime as unknown as Runtime, root, join(root, 'telegram-audit.jsonl'), () => {}, store);
  const channel = { agentId: 'main', accountId: 'synthetic-account', bindingRevision: 1, conversationKey: 'synthetic:1' };
  try {
    const revision = store.agents().find(({ id }) => id === 'main')!.revision;
    store.updateAgent('main', revision, { modelSource: 'claude_code' }, 'available');
    const session = await chat.create('inspector', undefined, undefined, channel);
    assert.equal(session.alias, runtime.alias);
    const model = 'synthetic-telegram-model';
    runtime.aliases.push(model);
    store.updateAgent('main', revision + 1, { modelSource: 'gateway', defaultModel: model }, 'available');
    const input = turn('Synthetic queued Telegram message');
    await chat.submit(session, input, undefined, channel);
    await until(() => telegram.get(input.id).state === 'verified');
    assert.equal(telegram.get(input.id).alias, model);
    assert.equal(telegram.sessions(false, session.id)[0].alias, model);
  } finally {
    await chat.close();
    telegram.close();
  }
});

test('a Gateway merge with a workbook, native attachment or quote queues the full input', async t => {
  const { chat, store, running, turn, gate, prompts } = await harness(t);
  const session = await chat.create('workbook');
  const first = turn('Work on the synthetic workbook');
  const finish = gate(first.text);
  await chat.submit(session, first);
  await running(session, first.text);
  const uploads = (chat as unknown as { attachments: AttachmentService; workspace(session: WebSession): string });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8DYAAAAASUVORK5CYII=', 'base64');
  const id = uploads.attachments.importVerified(session.id, uploads.workspace(session), { name: 'fixture.png', mime: 'image/png' }, png) as string;
  const reply = { id: store.get(first.id).submissionID!, text: first.text };
  const image = { ...turn('Work from this synthetic image'), route: 'merge' as const, attachments: [id], replyTo: reply.id };
  const response = await chat.submit(session, image, reply);
  assert.ok('routed' in response);
  assert.equal(response.routed.decision, 'queue');
  assert.equal(response.routed.reason, 'input-needs-follow-up');
  assert.deepEqual(response.routed.draft?.attachments, [id]);
  const workbook = { ...turn('Create a synthetic workbook'), workbook: true, route: 'merge' as const };
  const workbookRoute = await chat.submit(session, workbook);
  assert.ok('routed' in workbookRoute && workbookRoute.routed.decision === 'queue');
  finish();
  const item = await until(() => {
    const current = store.routedMessages().get(image.id);
    return current?.runId ? current : undefined;
  });
  assert.deepEqual({ ...store.reply(item.runId!) }, reply);
  assert.deepEqual((store.workItems.byRun('web', item.runId!)?.payload.input as typeof image).attachments, [id]);
  await running(session, image.text);
  assert.equal(prompts.find(prompt => prompt.text === image.text)?.files?.length, 1, 'OpenCode receives the native image');
  const workbookRun = await until(() => store.routedMessages().get(workbook.id)?.runId);
  assert.equal(store.get(workbookRun).mode, 'web-workbook');
  assert.equal((store.workItems.byRun('web', workbookRun)?.payload.input as typeof workbook).workbook, true);
});

test('the owner can always stop a recovered helper that has no Job, and a reused PID is not taken for the helper', { timeout: 60_000 }, async t => {
  const { chat, store, restart, turn, running, runtime, prompts } = await harness(t);
  runtime.modelSeat.setCapacity(1);
  // Four helper turns that were running when OEP stopped. None has a Job identity.
  const kinds = ['recorded', 'reused', 'no-start-time', 'no-process'] as const;
  const sessions = await Promise.all(kinds.map(() => chat.create('inspector')));
  const commands = kinds.map(() => spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { windowsHide: true, stdio: 'ignore' }));
  await Promise.all(commands.map(child => once(child, 'spawn')));
  const created = await Promise.all(commands.map(async child => (await processCreated(child.pid!))!));
  const alive = (child: typeof commands[number]) => child.exitCode === null && child.signalCode === null;
  t.after(async () => {
    await Promise.all(commands.filter(alive).map(async child => {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }));
  });
  const helperJobs = {
    recorded: { pid: commands[0].pid!, created: created[0], projectIdentity: 'synthetic-folder' },
    // The helper was created one second before the process that answers on this PID now (reviewer probe, round 6: a
    // two-second tolerance used to take that newer process for the helper).
    reused: { pid: commands[1].pid!, created: process.platform === 'win32' ? String(BigInt(created[1]) - 10_000_000n) : 'synthetic earlier creation',
      projectIdentity: 'synthetic-folder' },
    'no-start-time': { pid: commands[2].pid! },
    'no-process': undefined,
  };
  const ids = sessions.map((session, index) => {
    const input = turn('Synthetic helper waiting for recovery');
    store.saveTurn(session.id, { id: input.id, mode: 'external-chat', state: 'accepted', workspace: '', createdAt: Date.now(),
      sessionID: session.upstreamID, retries: 0, errors: [], external: { provider: 'codex_cli', text: input.text,
        digest: 'synthetic', includesSources: false, helperJob: helperJobs[kinds[index]] } }, input.id, undefined,
    { agentId: 'main', source: 'direct', sourceKey: 'web:' + input.id, effectClass: 'verified_read',
      run: { store: 'web', id: input.id }, payload: { kind: 'web-turn', sessionId: session.id, serialKey: 'web:' + session.id, input } });
    const lease = store.workItems.claim(item => item.runId === input.id)!;
    assert.ok(store.workItems.markStarted(lease));
    store.change(input.id, 'running');
    return input.id;
  });
  // A message the owner queued behind the first helper turn.
  const queued = turn('Synthetic message queued behind the helper');
  store.routedMessages().insert({ id: queued.id, sessionId: sessions[0].id, targetRun: ids[0], decision: 'queue', reason: 'owner-queue',
    decidedBy: 'owner', state: 'pending', hash: 'synthetic', input: queued, createdAt: Date.now(), latencyMs: 0 });
  const resumed = await restart();
  // The turn with the reused PID may already have closed by itself under load.
  await until(() => ids.every((id, index) => resumed.store.workItems.byRun('web', id)?.state === 'indeterminate' ||
    index === 1 && resumed.store.get(id).state === 'cancelled'));
  const writers = resumed.store.assistantProjects!.writers;
  // Both recorded helpers of this folder own it again, in whichever order their conversations were restored.
  assert.ok(ids.slice(0, 2).some(id => id === writers.holder('synthetic-folder')));
  let admitted = false;
  const next = writers.run('synthetic-folder', 'new-writer', AbortSignal.timeout(30_000), () => { admitted = true; });
  // Unverified helper turns do not hold the pool: another conversation runs meanwhile.
  const independent = await resumed.chat.create('inspector');
  const input = turn('Synthetic independent conversation');
  await resumed.chat.submit(independent, input);
  await running(independent, input.text);
  await until(() => resumed.store.get(input.id).state === 'verified');

  // A PID that now belongs to a later process is not the helper: the turn closes by itself and that process is left alone.
  await until(() => resumed.store.get(ids[1]).state === 'cancelled', 20_000);
  assert.equal(alive(commands[1]), true);
  assert.equal(admitted, false, 'the first helper still owns the folder');

  // Stop closes the turn and the queued message runs. On Windows it also ends the helper it identified, through the
  // handle it identified it with. Elsewhere a process cannot be held between the check and the signal, so it is left
  // alone and keeps its folder until it is gone.
  const ended = once(commands[0], 'exit');
  assert.equal((await resumed.chat.cancel(sessions[0], ids[0])).state, 'cancelled');
  if (process.platform !== 'win32') {
    await running(sessions[0], queued.text);
    assert.equal(alive(commands[0]), true);
    assert.equal(admitted, false, 'a helper that is verifiably still running keeps its folder');
    commands[0].kill();
  }
  await ended;
  await next;
  assert.equal(admitted, true);
  await running(sessions[0], queued.text);
  assert.ok(prompts.some(prompt => prompt.session === sessions[0].upstreamID && prompt.text === queued.text));

  // Without a recorded creation time the PID cannot be identified, so nothing is signalled; the turn still closes.
  assert.equal((await resumed.chat.cancel(sessions[2], ids[2])).state, 'cancelled');
  assert.equal(alive(commands[2]), true);
  // A turn with no recorded process at all closes too.
  assert.equal((await resumed.chat.cancel(sessions[3], ids[3])).state, 'cancelled');
  for (const id of ids) {
    assert.equal(resumed.store.workItems.byRun('web', id)?.state, 'cancelled');
    assert.equal(resumed.store.get(id).external?.issue, undefined);
  }
  await until(() => runtime.modelSeat.taken === 0);
});

test('ten running conversations enter the unlimited pool without waiting', async t => {
  const { chat, store, prompts, turn, gate } = await harness(t);
  const sessions = [];
  for (let index = 0; index < 10; index++) sessions.push(await chat.create('inspector'));
  const inputs = sessions.map((_, index) => turn('Synthetic concurrent work ' + index));
  const release = inputs.map(input => gate(input.text));
  try {
    await Promise.all(sessions.map((session, index) => chat.submit(session, inputs[index])));
    await until(() => prompts.length === 10, 20_000);
    assert.ok(inputs.every(input => store.get(input.id).state === 'running'));
    assert.ok((await Promise.all(sessions.map(session => chat.state(session)))).every(state => !state.runs[0].queued));
  } finally { for (const finish of release) finish(); }
  await until(() => inputs.every(input => store.get(input.id).state === 'verified'), 20_000);
});

test('the saved queue default and explicit reordering survive admission and preserve queue order', async t => {
  const { chat, store, gate, turn, running, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const original = turn('Synthetic original task');
  const finish = gate(original.text);
  await chat.submit(session, original);
  await running(session, original.text);
  store.saveBusyInputMode('queue');
  const first = turn('Synthetic first queued task');
  const second = turn('Synthetic second queued task');
  const firstResult = await chat.submit(session, first);
  assert.ok('routed' in firstResult && firstResult.routed.reason === 'default-queue');
  await chat.submit(session, second);
  const revision = store.routedMessages().get(second.id)!.updatedAt;
  chat.moveRouted(session, second.id, -1, revision);
  assert.throws(() => chat.moveRouted(session, second.id, 1, revision), { status: 409 });
  assert.deepEqual(store.routedMessages().pending(original.id).map(({ id }) => id), [second.id, first.id]);
  finish();
  await running(session, first.text);
  assert.deepEqual(prompts.map(({ text }) => text), [original.text, second.text, first.text]);
});

test('interrupt acknowledges the replacement, keeps partial output and runs that message before the queue', async t => {
  const { chat, store, gate, turn, running, prompts, runtime } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Synthetic task to interrupt');
  const finish = gate(first.text);
  try {
    await chat.submit(session, first);
    await running(session, first.text);
    const queued = { ...turn('Synthetic ordinary queue entry'), route: 'queue' as const };
    await chat.submit(session, queued);
    runtime.interruptStream(first.id, 'Synthetic partial output');
    const interrupt = { ...turn('Synthetic replacement task'), route: 'interrupt' as const };
    const result = await chat.submit(session, interrupt);
    assert.ok('routed' in result && result.routed.reason === 'owner-interrupt');
    await running(session, queued.text);
    assert.equal(store.get(first.id).state, 'cancelled');
    assert.equal(store.get(first.id).partialReply, 'Synthetic partial output');
    assert.deepEqual(prompts.map(({ text }) => text), [first.text, interrupt.text, queued.text]);
    assert.ok((await chat.state(session)).messages?.some(item => item.text === 'Synthetic partial output'));
  } finally { finish(); }
});

test('an explicitly selected local reference is read in its follow-up, outside the old turn', { skip: process.platform !== 'win32' }, async t => {
  const { chat, store, running, turn, gate, runtime } = await harness(t);
  type Tool = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  const tools = new Map<string, Tool>();
  Object.assign(runtime, { toolTickets: {
    begin: ({ runID }: { runID: string }, _signal: AbortSignal, _live: unknown, invoke: Tool) => {
      tools.set(runID, invoke);
      return { close: () => {} };
    },
  } });
  const local = guardedFixtureDirectory('oep-routing-reference-');
  t.after(() => rmSync(local, { recursive: true, force: true }));
  const path = join(local, 'synthetic.txt');
  writeFileSync(path, 'Synthetic selected local data');
  const session = await chat.create('inspector');
  const [reference] = await chat.references!.attach(session.id, [path], () => true);
  const original = turn('Synthetic task without a reference');
  const finishOriginal = gate(original.text);
  const followUp = turn('Read the new synthetic reference');
  const finishFollowUp = gate(followUp.text);
  try {
    await chat.submit(session, original);
    await running(session, original.text);
    const result = await chat.submit(session, { ...followUp, route: 'merge', attachments: [reference.id] });
    assert.ok('routed' in result);
    assert.deepEqual([result.routed.decision, result.routed.reason], ['queue', 'input-needs-follow-up']);
    const read = (run: string) => tools.get(run)!(readFileTool, { reference: reference.id }, AbortSignal.timeout(5_000));
    assert.equal((await read(original.id) as { error: string }).error, 'reference-not-found');
    finishOriginal();
    await running(session, followUp.text);
    const admitted = store.routedMessages().get(followUp.id)?.runId;
    assert.ok(admitted);
    assert.match(JSON.stringify(await read(admitted)), /Synthetic selected local data/);
  } finally {
    finishOriginal();
    finishFollowUp();
  }
});

test('an interrupt receipt lost after OpenCode stopped settles without owner action', { timeout: 10_000 }, async t => {
  const { store, chat, turn, runtime, gate, running, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const original = turn('Synthetic task stopped before receipt');
  t.after(gate(original.text));
  const nativeInterrupt = runtime.client.session.interrupt;
  runtime.client.session.interrupt = async input => {
    await nativeInterrupt(input);
    throw new Error('Synthetic lost interrupt receipt');
  };
  await chat.submit(session, original);
  await running(session, original.text);
  const replacement = { ...turn('Synthetic replacement after lost receipt'), route: 'interrupt' as const };
  await chat.submit(session, replacement);
  await until(() => store.get(original.id).state === 'indeterminate');
  assert.deepEqual(await runtime.client.session.active(), {});
  await until(() => prompts.length === 2, 4000);
  assert.deepEqual({ original: store.get(original.id).state, replacement: store.routedMessages().get(replacement.id)?.state,
    submissions: prompts.length }, { original: 'cancelled', replacement: 'follow-up', submissions: 2 });
});

test('a queued message remains visible if its follow-up fails before submission', { timeout: 10_000 }, async t => {
  const { store, chat, turn, runtime, gate, running, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const original = turn('Synthetic first turn');
  const finish = gate(original.text);
  t.after(finish);
  await chat.submit(session, original);
  await running(session, original.text);
  const next = { ...turn('Synthetic queued text should stay visible'), route: 'queue' as const };
  await chat.submit(session, next);
  const get = runtime.client.session.get;
  runtime.client.session.get = async (...args) => {
    if (store.get(original.id).state === 'verified') throw new Error('Synthetic preparation failure before prompt');
    return get(...args);
  };
  finish();
  const followUp = await until(() => store.routedMessages().get(next.id)?.runId);
  await until(() => store.get(followUp).state === 'failed');
  const view = await chat.state(session);
  assert.equal(prompts.length, 1);
  assert.equal(view.messages?.some(message => message.runId === followUp && message.role === 'user'), false);
  const visible = view.routed.find(item => item.id === next.id)!;
  assert.equal(visible.state, 'failed');
  assert.equal(visible.restoreToDraft, true);
  assert.equal(chat.copyRouted(session, next.id).draft.text, next.text);
  assert.equal(prompts.length, 1, 'restoring the input does not resubmit it');
});

test('a pending edit needs a revision at the service boundary', async t => {
  const { chat, turn, running, gate } = await harness(t);
  const session = await chat.create('inspector');
  const original = turn('Synthetic active turn for edit');
  t.after(gate(original.text));
  await chat.submit(session, original);
  await running(session, original.text);
  const queued = { ...turn('Synthetic queued draft'), route: 'queue' as const };
  const response = await chat.submit(session, queued);
  assert.ok('routed' in response);
  const revision = response.routed.revision!;
  chat.reviseRouted(session, queued.id, 'First tab edit', revision);
  assert.throws(() => Reflect.apply(chat.reviseRouted, chat, [session, queued.id, 'Second edit with no revision']), { status: 409 });
  assert.throws(() => Reflect.apply(chat.reviseRouted, chat, [session, queued.id, null]), { status: 409 });
  assert.throws(() => chat.reviseRouted(session, queued.id, null, revision), { status: 409 });
});

test('a complete reply and a saved partial reply are shown whole when their last letter starts a key', async t => {
  const { chat, store, gate, turn, running, runtime } = await harness(t);
  // "Synthetic reply" ends in "y" and "Synthetic partial output" in "t"; both letters start a synthetic key.
  const redact = redactFields(['yttrium-synthetic-key', 'tantalum-synthetic-key']).text;
  Object.assign(runtime, { redact });
  const session = await chat.create('inspector');
  const first = turn('Synthetic task with a complete reply');
  await chat.submit(session, first);
  await until(() => store.get(first.id).state === 'verified');
  assert.ok((await chat.state(session)).messages?.some(item => item.role === 'assistant' && item.text === 'Synthetic reply'));
  const second = turn('Synthetic task to stop');
  const finish = gate(second.text);
  try {
    await chat.submit(session, second);
    await running(session, second.text);
    // One letter of a key is ordinary text, in the cut-off text the relay saves and again where it is shown.
    runtime.interruptStream(second.id, 'Synthetic partial output');
    assert.equal((await chat.cancel(session, second.id)).state, 'cancelled');
    assert.equal(store.get(second.id).partialReply, 'Synthetic partial output');
    assert.ok((await chat.state(session)).messages?.some(item => item.text === 'Synthetic partial output'));
  } finally { finish(); }
});

test('a Gateway turn after a helper turn gives the relay that exchange for its history', async t => {
  const { chat, store, gate, turn, running, runtime } = await harness(t);
  const session = await chat.create('inspector');
  // A helper turn of the same conversation, as the chat service records it once the helper answered.
  const helper = randomUUID();
  store.saveTurn(session.id, { id: helper, state: 'accepted', createdAt: Date.now(), workspace: 'synthetic', mode: 'external-chat',
    retries: 0, errors: [], external: { provider: 'codex_cli', text: 'Synthetic helper question', digest: 'synthetic', includesSources: false } },
  'synthetic-' + helper);
  store.change(helper, 'running');
  store.change(helper, 'verified', { finishedAt: Date.now(), external: { ...store.get(helper).external!, reply: 'Synthetic helper answer' } });
  const next = turn('Synthetic Gateway question');
  const finish = gate(next.text);
  try {
    await chat.submit(session, next);
    await running(session, next.text);
    const exchanges = runtime.boundary(next.id).helperTurns?.() ?? [];
    assert.deepEqual(exchanges.map(({ runId, before, messages }) => ({ runId, before, messages })), [{ runId: helper,
      before: [next.id], messages: [{ role: 'user', content: '[Owner to Codex]\nSynthetic helper question' },
        { role: 'assistant', content: '[Codex]\nSynthetic helper answer' }] }]);
  } finally { finish(); }
  await until(() => store.get(next.id).state === 'verified');
});

test('a steer returned by a request that outlives its stopped turn still runs as the follow-up', async t => {
  const { chat, store, gate, turn, running, prompts, runtime } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Synthetic task whose request is stopped');
  const finish = gate(first.text);
  try {
    await chat.submit(session, first);
    await running(session, first.text);
    const steer = turn('Synthetic steer carried by the stopped request');
    await chat.submit(session, steer);
    // The relay's model request claims the steer, then the owner stops the turn before any completion is forwarded.
    const boundary = runtime.boundary(first.id);
    assert.deepEqual(boundary.claimMerges?.([steer.id]), [steer.id]);
    assert.equal((await chat.state(session)).routed.find(item => item.id === steer.id)?.inDelivery, true);
    assert.equal((await chat.cancel(session, first.id)).state, 'cancelled');
    assert.equal(prompts.length, 1, 'a claim still in flight is not started as a second copy');
    // The request ends after the turn: it returns its claim, and the message must not stay behind.
    boundary.returnMerges?.([steer.id]);
    boundary.mergeAttemptEnded?.([steer.id]);
    await running(session, steer.text);
    assert.deepEqual(prompts.map(({ text }) => text), [first.text, steer.text]);
    assert.equal(store.routedMessages().get(steer.id)?.state, 'follow-up');
  } finally { finish(); }
});

test('a claim left unconfirmed by a restart returns to the queue and runs once', async t => {
  const { chat, store, turn, prompts, restart } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Synthetic task before the restart');
  await chat.submit(session, first);
  await until(() => store.get(first.id).state === 'verified');
  // OEP stopped while a model request carried this steer: claimed, and never confirmed.
  const input = turn('Synthetic steer in flight at the restart');
  store.routedMessages().insert({ id: input.id, sessionId: session.id, targetRun: first.id, decision: 'merge', reason: 'default-steer',
    decidedBy: 'auto', state: 'consumed', error: 'routed-delivery-unconfirmed', hash: 'synthetic', input, createdAt: Date.now(), latencyMs: 0 });
  const resumed = await restart();
  await until(() => prompts.some(({ text }) => text === input.text));
  assert.deepEqual(prompts.map(({ text }) => text), [first.text, input.text]);
  const record = resumed.store.routedMessages().get(input.id)!;
  assert.deepEqual([record.state, record.error], ['follow-up', undefined]);
});

test('a claim no request is carrying can be copied to the draft and is not lost when the turn ends', async t => {
  const { chat, store, gate, turn, running, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Synthetic task with a stranded claim');
  const finish = gate(first.text);
  try {
    await chat.submit(session, first);
    await running(session, first.text);
    const steer = turn('Synthetic stranded steer');
    await chat.submit(session, steer);
    // Should not happen: a claim with no request behind it. The owner must still have a way to get the text back.
    assert.deepEqual(store.routedMessages().claim([steer.id]), [steer.id]);
    const view = (await chat.state(session)).routed.find(item => item.id === steer.id)!;
    assert.deepEqual([view.error, view.copyOnly, view.editable], ['routed-delivery-unconfirmed', true, false]);
    assert.equal(chat.copyRouted(session, steer.id).draft.text, steer.text);
    assert.throws(() => chat.reviseRouted(session, steer.id, null, view.revision ?? 0), { status: 409 });
    finish();
    await running(session, steer.text);
    assert.deepEqual(prompts.map(({ text }) => text), [first.text, steer.text]);
  } finally { finish(); }
});

// Round 6, finding 2: Stop closes the turn; a writer that is still alive keeps the folder, named with a stop action.
test('Stop closes a helper turn whose Job survives, and the folder stays with that Job until it is gone', { timeout: 30_000 }, async t => {
  const { chat, store, restart, turn, running, prompts, root } = await harness(t);
  const session = await chat.create('inspector');
  const jobId = randomUUID();
  const folder = 'synthetic-job-folder';
  const input = turn('Synthetic helper whose Job survives Stop');
  store.saveTurn(session.id, { id: input.id, mode: 'external-chat', state: 'accepted', workspace: '', createdAt: Date.now(),
    sessionID: session.upstreamID, retries: 0, errors: [], external: { provider: 'codex_cli', text: input.text,
      digest: 'synthetic', includesSources: false, helperJob: { id: jobId, projectIdentity: folder } } }, input.id, undefined,
  { agentId: 'main', source: 'direct', sourceKey: 'web:' + input.id, effectClass: 'verified_read',
    run: { store: 'web', id: input.id }, payload: { kind: 'web-turn', sessionId: session.id, serialKey: 'web:' + session.id, input } });
  assert.ok(store.workItems.markStarted(store.workItems.claim(item => item.runId === input.id)!));
  store.change(input.id, 'running');
  const queued = turn('Synthetic message queued behind the surviving helper');
  store.routedMessages().insert({ id: queued.id, sessionId: session.id, targetRun: input.id, decision: 'queue', reason: 'owner-queue',
    decidedBy: 'owner', state: 'pending', hash: 'synthetic', input: queued, createdAt: Date.now(), latencyMs: 0 });
  // The helper's writer Job was journaled and its wrapper consumed the launch permit before OEP stopped.
  const journal = join(root, 'project-writer-jobs');
  mkdirSync(journal, { recursive: true });
  writeFileSync(join(journal, jobId + '.json'),
    JSON.stringify({ id: jobId, folder, owner: input.id, kind: 'helper', project: 'synthetic-project', session: session.id }));
  writeFileSync(join(journal, jobId + '.launch'), '4242 133800000000000000');
  const resumed = await restart();
  const folders = resumed.store.assistantProjects!;
  // Windows keeps reporting live processes in the Job, also after Stop asked it to end them.
  folders.writerJobs.close();
  let members = 2;
  const stops: boolean[] = [];
  const jobs = new ProjectWriterJobs(root, folders.writers, async (_id, stop) => { stops.push(stop); return members; });
  Object.assign(folders, { writerJobs: jobs });
  t.after(() => jobs.close());
  await until(() => resumed.store.workItems.byRun('web', input.id)?.state === 'indeterminate');
  assert.equal(folders.writers.holder(folder), 'writer:' + jobId);

  assert.equal((await resumed.chat.cancel(session, input.id)).state, 'cancelled', 'Stop closes the turn');
  assert.ok(stops.includes(true), 'Stop asked Windows to end the Job');
  assert.equal(resumed.store.workItems.byRun('web', input.id)?.state, 'cancelled');
  assert.equal(resumed.store.get(input.id).external?.issue, undefined);
  await running(session, queued.text);
  assert.ok(prompts.some(prompt => prompt.session === session.upstreamID && prompt.text === queued.text), 'the queued message runs');
  // The writer is alive: its folder is not released, and a waiting writer is told who holds it.
  assert.equal(jobs.has(jobId), true);
  assert.equal(folders.writers.tryAcquire(folder, 'synthetic-next-writer'), false);
  assert.deepEqual(jobs.blocker(folders.writers.holder(folder)!),
    { kind: 'helper', project: 'synthetic-project', jobId, session: session.id });
  assert.equal(await jobs.stop(jobId, 'synthetic-project'), false, 'stopping it again is refused while it lives');
  members = 0;
  assert.equal(await jobs.stop(jobId, 'synthetic-project'), true);
  assert.equal(folders.writers.tryAcquire(folder, 'synthetic-next-writer'), true);
});

// The relay began to write a completion that carried a steer and lost the connection, or OEP stopped during the write.
// Such a steer is retired only on proof and is never sent again by OEP itself (round 7).
/** A verified first turn, and steers of it that were claimed and have the given attempts on record. */
async function unsettledSteers(t: Parameters<typeof harness>[0], attempts: Record<string, string[][]>, extra: object = {}) {
  const { chat, store, turn, prompts, restart, runtime } = await harness(t);
  const session = await chat.create('inspector');
  const first = turn('Original synthetic turn');
  await chat.submit(session, first);
  await until(() => store.get(first.id).state === 'verified');
  const routed = store.routedMessages();
  const inputs = Object.fromEntries(Object.entries(attempts).map(([name, records]) => {
    const input = turn('Synthetic steer ' + name);
    routed.insert({ id: input.id, sessionId: session.id, targetRun: first.id, decision: 'merge', reason: 'default-steer',
      decidedBy: 'auto', state: 'pending', hash: 'synthetic', input, createdAt: Date.now(), latencyMs: 0 });
    assert.deepEqual(routed.claim([input.id]), [input.id]);
    for (const calls of records) assert.deepEqual(routed.forwarding([input.id], { id: randomUUID(), calls, ...extra }), [input.id]);
    return [name, input];
  }));
  return { chat, session, first, inputs, prompts, restart, runtime };
}
const unconfirmed = ['consumed', 'routed-delivery-unconfirmed', undefined];

test('after the turn, a steer whose completion was being written retires only on its own tool call and is never sent again', async t => {
  const { session, first, inputs, prompts, restart, runtime } = await unsettledSteers(t, {
    'held-call': [['call-held', 'call-never-started']],
    'held-second': [['synthetic-call-1'], ['synthetic-call-2']],
    lost: [['call-lost']],
    'text-only': [[]],
  });
  // OpenCode's transcript of the turn: the final text "Synthetic reply" and two tool calls.
  runtime.toolReply(session.upstreamID, 'call-held');
  runtime.toolReply(session.upstreamID, 'synthetic-call-2');
  // The restart finds the claims with their records. It returns none of them.
  const resumed = await restart();
  const record = (name: string) => resumed.store.routedMessages().get(inputs[name].id)!;
  await until(() => record('held-call').consumedAt !== undefined && record('held-second').consumedAt !== undefined);
  await new Promise(resolve => setTimeout(resolve, 200));
  // Held by OpenCode under a tool call one of the attempts introduced: delivered. The second attempt counts as the first.
  for (const name of ['held-call', 'held-second']) assert.deepEqual([record(name).state, record(name).error], ['consumed', undefined]);
  // Not found is not proof of anything: the steer is neither run again nor retired.
  for (const name of ['lost', 'text-only']) {
    assert.deepEqual([record(name).state, record(name).error, record(name).consumedAt], unconfirmed, name);
    const view = (await resumed.chat.state(session)).routed.find(item => item.id === inputs[name].id)!;
    assert.deepEqual([view.error, view.copyOnly, view.editable, view.inDelivery], ['routed-delivery-unconfirmed', true, false, undefined]);
    assert.equal(resumed.chat.copyRouted(session, inputs[name].id).draft.text, inputs[name].text);
    assert.throws(() => resumed.chat.reviseRouted(session, inputs[name].id, null, record(name).updatedAt), { status: 409 });
  }
  assert.deepEqual(prompts.map(({ text }) => text), [first.text], 'no steer ran as a follow-up');
  // Another start changes nothing.
  const again = await restart();
  await new Promise(resolve => setTimeout(resolve, 200));
  for (const name of ['lost', 'text-only']) {
    const later = again.store.routedMessages().get(inputs[name].id)!;
    assert.deepEqual([later.state, later.error, later.consumedAt], unconfirmed);
  }
  assert.deepEqual(prompts.map(({ text }) => text), [first.text]);
});

// Reviewer probe (round 7): the lost completion's text was the same as a reply OpenCode already held ("Synthetic
// reply"), so its digest matched and the steer was retired although it never arrived.
test('a reply with the same text as a lost completion does not retire its steer', async t => {
  // The record as round 6 wrote it, with the digest of the completion's text. Text is no evidence any more.
  const { session, first, inputs, prompts, restart } = await unsettledSteers(t, { steer: [[]] },
    { text: createHash('sha256').update('Synthetic reply').digest('hex') });
  const reopened = await restart();
  await new Promise(resolve => setTimeout(resolve, 300));
  const record = reopened.store.routedMessages().get(inputs.steer.id)!;
  assert.deepEqual([record.state, record.error, record.consumedAt], unconfirmed);
  assert.deepEqual(prompts.map(({ text }) => text), [first.text]);
  const view = (await reopened.chat.state(session)).routed.find(item => item.id === inputs.steer.id)!;
  assert.deepEqual([view.copyOnly, view.editable], [true, false]);
});

// Reviewer probe (round 7): only the first of two attempts was on record. OpenCode held the second attempt's tool call
// and had run it, and the steer was sent again as a follow-up. A steer with an attempt on record now never is, also in
// that older state. With both attempts on record it is retired (see the test above).
test('a steer with an attempt on record is not sent again when the transcript holds another completion', async t => {
  const { session, first, inputs, prompts, restart, runtime } = await unsettledSteers(t, { steer: [['synthetic-call-1']] });
  runtime.toolReply(session.upstreamID, 'synthetic-call-2');
  const reopened = await restart();
  await new Promise(resolve => setTimeout(resolve, 300));
  const record = reopened.store.routedMessages().get(inputs.steer.id)!;
  assert.deepEqual([record.state, record.error, record.consumedAt], unconfirmed);
  assert.deepEqual(prompts.map(({ text }) => text), [first.text]);
});

test('a tool call of a later turn does not prove the delivery of an earlier turn’s steer', async t => {
  const { chat, session, first, inputs, prompts, restart, runtime } = await unsettledSteers(t, { steer: [['call-reused-later']] });
  const later = { id: randomUUID(), text: 'Later synthetic turn', attachments: [], workbook: false };
  await chat.submit(session, later);
  await until(() => prompts.some(({ text }) => text === later.text));
  // The later turn's completion has a tool call under the same ID (a provider that reuses IDs).
  runtime.toolReply(session.upstreamID, 'call-reused-later');
  const reopened = await restart();
  await new Promise(resolve => setTimeout(resolve, 300));
  const record = reopened.store.routedMessages().get(inputs.steer.id)!;
  assert.deepEqual([record.state, record.error, record.consumedAt], unconfirmed);
  assert.deepEqual(prompts.map(({ text }) => text), [first.text, later.text]);
});

test('a steer whose completion was being written stays claimed while the transcript cannot be read', async t => {
  const { session, first, inputs, prompts, restart, runtime } = await unsettledSteers(t, { steer: [['call-arrived']] });
  runtime.toolReply(session.upstreamID, 'call-arrived');
  const list = runtime.client.message.list;
  let reads = 0;
  runtime.client.message.list = async () => { reads++; throw new Error('Synthetic: the transcript cannot be read'); };
  const resumed = await restart();
  await until(() => reads > 0);
  await new Promise(resolve => setTimeout(resolve, 200));
  // Unreadable proves nothing: the message stays claimed and is not sent again.
  const record = resumed.store.routedMessages().get(inputs.steer.id)!;
  assert.deepEqual([record.state, record.error, record.consumedAt], unconfirmed);
  assert.deepEqual(prompts.map(({ text }) => text), [first.text]);
  // The next start reads the transcript and finds the completion's tool call: delivered.
  runtime.client.message.list = list;
  const again = await restart();
  await until(() => again.store.routedMessages().get(inputs.steer.id)!.consumedAt !== undefined);
  assert.deepEqual(prompts.map(({ text }) => text), [first.text]);
});


/**
 * Field report on 1.0.41 (P5). Every call to OpenCode failed for about 25 seconds. The submission never arrived, the
 * turn became "cannot confirm", and after OpenCode answered again (idle, without that message) the turn was checked
 * for more than 70 minutes: absence only counted after a restart, and Stop returned early because a watcher existed.
 */
function unreachableOpenCode(runtime: ReturnType<typeof syntheticRuntime>['runtime']) {
  const state = { down: false, reads: 0, failRead: 0 };
  const fail = () => { throw new Error('Synthetic OpenCode outage'); };
  const { session, permission, message } = runtime.client;
  const guard = <A extends unknown[], R>(call: (...args: A) => R) => (...args: A) => state.down ? fail() : call(...args);
  const get = session.get;
  session.get = async (...args) => {
    if (state.down) return fail();
    // One read per observation of the turn. The test can fail a chosen one.
    if (++state.reads === state.failRead) return fail();
    return get(...args);
  };
  session.active = guard(session.active);
  session.interrupt = guard(session.interrupt);
  session.inbox.list = guard(session.inbox.list);
  permission.list = guard(permission.list);
  message.list = guard(message.list);
  // The submission is lost with the outage: OpenCode never records it.
  const prompt = session.prompt;
  session.prompt = async () => { state.down = true; return fail(); };
  return Object.assign(state, { recover: () => { session.prompt = prompt; state.down = false; } });
}

/**
 * Field report on 1.0.54: colleagues often saw a red "cannot reach OpenCode" error on a Gateway turn that recovered by
 * itself. Owner decision 2026-12-09: the turn says that OpenCode is busy only after a minute without an answer, as a
 * status rather than an error, and the checks decide exactly what they decided before.
 */
test('the busy notice appears only after a minute without an answer from OpenCode, is not an error and decides nothing', { timeout: 90_000 }, async t => {
  const { chat, store, runtime, turn } = await harness(t);
  let now = 1_000_000;
  chat.clock = () => now;
  const session = await chat.create('inspector');
  const outage = unreachableOpenCode(runtime);
  // Every check of the unconfirmed turn reads the OpenCode session once.
  let checks = 0;
  const get = runtime.client.session.get;
  runtime.client.session.get = async (...args) => { checks++; return get(...args); };
  const checked = async (count: number) => { const from = checks; await until(() => checks >= from + count, 15_000); };
  const busy = turn('Synthetic message sent while OpenCode was busy');
  await chat.submit(session, busy);
  await until(() => store.get(busy.id).state === 'indeterminate', 20_000);
  const view = async () => (await chat.state(session)).runs.find(run => run.id === busy.id)!;
  // The usual checking state of an unconfirmed turn. The busy notice never replaces it.
  const checking = await view();
  assert.equal(checking.errorDetail?.code, 'turn-submission-unconfirmed');
  const calm = async () => {
    const run = await view();
    assert.equal(run.state, 'indeterminate', 'nothing is decided while OpenCode does not answer');
    assert.equal(run.noticeDetail, undefined);
    assert.deepEqual([run.error, run.errorDetail], [checking.error, checking.errorDetail]);
  };

  // Several failed checks within the minute show only the usual checking state: no notice and no error.
  await checked(4);
  await calm();
  now += opencodeBusyNoticeMs - 1_000;
  await checked(2);
  await calm();

  // A minute without an answer: the turn says that OpenCode is busy. A status, never an error, and still undecided.
  now += 1_000;
  const shown = await until(async () => { const run = await view(); return run.noticeDetail && run; }, 10_000);
  assert.equal(shown.noticeDetail?.code, 'turn-opencode-busy');
  assert.match(shown.noticeDetail?.text ?? '', /OpenCode 忙碌中/);
  assert.equal(shown.state, 'indeterminate');
  assert.deepEqual([shown.error, shown.errorDetail], [checking.error, checking.errorDetail]);
  assert.equal(store.get(busy.id).state, 'indeterminate');

  // OpenCode answers while still working on the turn: the notice clears and nothing is decided.
  const active = runtime.client.session.active;
  runtime.client.session.active = async () => ({ [session.upstreamID]: true });
  outage.recover();
  await until(async () => (await view()).noticeDetail === undefined, 10_000);
  await checked(2);
  await calm();

  // A new run of unanswered checks needs a whole minute again; the earlier minute does not count.
  outage.down = true;
  await checked(3);
  await calm();
  now += opencodeBusyNoticeMs;
  await until(async () => (await view()).noticeDetail?.code === 'turn-opencode-busy', 10_000);

  // Stop always ends the turn, with the notice showing or not.
  runtime.client.session.active = active;
  assert.equal((await chat.cancel(session, busy.id)).state, 'cancelled');
  const stopped = await view();
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.noticeDetail, undefined);
});

test('a submission lost while OpenCode was unreachable ends as not sent once OpenCode answers idle, without a restart', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn, prompts } = await harness(t);
  // The busy notice needs a minute without an answer. The clock runs a minute ahead once a check of the unconfirmed
  // turn has failed.
  let ahead = 0;
  chat.clock = () => Date.now() + ahead;
  const session = await chat.create('inspector');
  const outage = unreachableOpenCode(runtime);
  let checks = 0;
  const get = runtime.client.session.get;
  runtime.client.session.get = async (...args) => { checks++; return get(...args); };
  const lost = turn('Synthetic message lost in the outage');
  await chat.submit(session, lost);
  await until(() => store.get(lost.id).state === 'indeterminate', 20_000);
  const queued = { ...turn('Synthetic message queued behind the lost one'), route: 'queue' as const };
  assert.equal((await chat.submit(session, queued)).state, 'routed');
  const work = store.workItems.byRun('web', lost.id)!;
  await until(() => store.workItems.get(work.id)?.state === 'indeterminate', 5_000);
  assert.equal(runtime.modelSeat.taken, 1);
  // While OpenCode does not answer, nothing is decided and the turn says so.
  const checked = checks;
  await until(() => checks > checked, 10_000);
  ahead = opencodeBusyNoticeMs;
  const unreachable = await until(async () => (await chat.state(session)).runs.find(run => run.id === lost.id)?.noticeDetail?.code === 'turn-opencode-busy' &&
    chat.state(session), 15_000);
  assert.equal(unreachable.runs.find(run => run.id === lost.id)?.state, 'indeterminate');
  assert.equal(store.routedMessages().get(queued.id)?.state, 'pending');

  // OpenCode answers again: idle, and the submission is in neither its inbox nor its transcript. The second
  // observation fails once more, so the count of observations in a row starts again.
  outage.reads = 0;
  outage.failRead = 2;
  outage.recover();
  await until(() => store.get(lost.id).state === 'failed', 20_000);
  // One good read, the failed one, three good reads in a row and the dispatcher's own read before it records the outcome.
  assert.ok(outage.reads >= 6, 'a failed read is not taken for absence: ' + outage.reads);
  const closed = store.get(lost.id);
  assert.equal(closed.unsubmitted, true);
  assert.deepEqual(closed.errors, ['turn-not-sent']);
  assert.equal(store.workItems.get(work.id)?.state, 'failed');
  assert.equal(store.workItems.get(work.id)?.reasonCode, 'runtime-submission-absent');
  // The message queued behind it runs, with no restart, and afterwards no seat is taken.
  await until(() => prompts.some(prompt => prompt.text === queued.text), 10_000);
  await until(() => store.turns(session.id).some(run => run.id !== lost.id && run.state === 'verified'), 15_000);
  assert.equal(runtime.modelSeat.taken, 0);
  assert.equal(prompts.some(prompt => prompt.text === lost.text), false, 'the lost message is never sent again by OEP');
  // The owner sees the message as not sent and can take it back into the composer.
  const view = await chat.state(session);
  const run = view.runs.find(entry => entry.id === lost.id)!;
  assert.equal(run.unsent, true);
  assert.equal(run.errorDetail?.code, 'turn-not-sent');
  const shown = view.messages?.find(message => message.runId === lost.id);
  assert.deepEqual({ role: shown?.role, text: shown?.text, unsent: shown?.unsent }, { role: 'user', text: lost.text, unsent: true });
  const restore = randomUUID();
  assert.equal((await chat.unsentDraft(session, lost.id, restore)).draft.text, lost.text);
  // F7: the message is restored once. The same request, sent again because its answer was lost, gets its answer; any
  // other request is refused, and the page is told that the message was restored.
  assert.equal((await chat.unsentDraft(session, lost.id, restore)).draft.text, lost.text);
  await assert.rejects(chat.unsentDraft(session, lost.id, randomUUID()), /turn-already-restored|已經還原/);
  const restored = await chat.state(session);
  assert.equal(restored.runs.find(entry => entry.id === lost.id)?.restored, true);
  assert.equal(restored.messages?.find(message => message.runId === lost.id)?.restored, true);
  const sent = store.turns(session.id).find(entry => entry.id !== lost.id)!;
  await assert.rejects(chat.unsentDraft(session, sent.id, randomUUID()), /turn-already-sent|已送出/);
  // While OpenCode cannot be read the state has no transcript, and the page keeps the one it shows. The not-sent
  // message alone must not be offered as the transcript.
  outage.down = true;
  assert.equal((await chat.state(session)).messages, undefined);
  outage.down = false;
});

test('the owner’s Stop closes a turn that is being checked while OpenCode cannot be reached, and frees its seat', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn } = await harness(t);
  const session = await chat.create('inspector');
  const outage = unreachableOpenCode(runtime);
  const lost = turn('Synthetic message that cannot be confirmed');
  await chat.submit(session, lost);
  await until(() => store.get(lost.id).state === 'indeterminate', 20_000);
  const work = store.workItems.byRun('web', lost.id)!;
  await until(() => store.workItems.get(work.id)?.state === 'indeterminate', 5_000);
  const queued = { ...turn('Synthetic message queued behind the stopped one'), route: 'queue' as const };
  await chat.submit(session, queued);
  // The outcome watcher is running. Stop used to return at once because of it and changed nothing.
  await new Promise(resolve => setTimeout(resolve, 1_500));
  assert.equal(store.get(lost.id).state, 'indeterminate');
  const started = Date.now();
  const stopped = await chat.cancel(session, lost.id);
  assert.ok(Date.now() - started < 8_000, 'Stop answers within a few seconds');
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.errorDetail?.code, 'turn-stopped-unconfirmed');
  assert.equal(store.workItems.get(work.id)?.state, 'cancelled');
  assert.equal(store.workItems.get(work.id)?.reasonCode, 'owner-resolved');
  // The conversation is free again: the queued message becomes the next turn.
  await until(() => store.routedMessages().get(queued.id)?.state === 'follow-up', 10_000);
  // A second Stop of the closed turn changes nothing.
  assert.equal((await chat.cancel(session, lost.id)).state, 'cancelled');
  outage.recover();
});

test('the owner’s Stop of a turn being checked is confirmed when OpenCode answers idle', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const outage = unreachableOpenCode(runtime);
  const lost = turn('Synthetic message stopped after the outage');
  await chat.submit(session, lost);
  await until(() => store.get(lost.id).state === 'indeterminate', 20_000);
  const work = store.workItems.byRun('web', lost.id)!;
  await until(() => store.workItems.get(work.id)?.state === 'indeterminate', 5_000);
  outage.recover();
  const stopped = await chat.cancel(session, lost.id);
  assert.equal(stopped.state, 'cancelled');
  assert.equal(runtime.modelSeat.taken, 0);
  // F3: OpenCode answered at Stop, idle and without the message, so it is known at once that the message was not sent.
  // It used to disappear: the turn closed as stopped, and only a failed turn offered its message back.
  assert.equal(stopped.errorDetail?.code, 'turn-stopped-not-sent');
  assert.equal(stopped.unsent, true);
  assert.equal(store.get(lost.id).unsubmitted, true);
  const view = await chat.state(session);
  const shown = view.messages?.find(message => message.runId === lost.id);
  assert.deepEqual({ role: shown?.role, text: shown?.text, unsent: shown?.unsent }, { role: 'user', text: lost.text, unsent: true });
  assert.equal((await chat.unsentDraft(session, lost.id, randomUUID())).draft.text, lost.text);
  assert.equal(prompts.some(prompt => prompt.text === lost.text), false, 'the stopped message is never sent again by OEP');
});

// F3, the field flow: outage, stuck turn, Stop. OpenCode cannot be read at Stop, so nothing is known about the message
// yet. The turn closes at once, and the message is offered back as soon as OpenCode can be read and does not hold it.
test('a turn stopped while OpenCode could not be reached offers its message back once OpenCode can be read', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn, prompts, restart } = await harness(t);
  const session = await chat.create('inspector');
  const outage = unreachableOpenCode(runtime);
  const lost = turn('Synthetic message stopped during the outage');
  await chat.submit(session, lost);
  await until(() => store.get(lost.id).state === 'indeterminate', 20_000);
  const work = store.workItems.byRun('web', lost.id)!;
  await until(() => store.workItems.get(work.id)?.state === 'indeterminate', 5_000);
  const stopped = await chat.cancel(session, lost.id);
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.errorDetail?.code, 'turn-stopped-unconfirmed');
  assert.equal(stopped.unsent, undefined, 'nothing is claimed about the message while OpenCode cannot be read');
  await new Promise(resolve => setTimeout(resolve, 2_500));
  assert.equal(store.get(lost.id).unsubmitted, undefined, 'an unreadable OpenCode decides nothing');
  // The check goes on after a restart of OEP.
  const again = await restart();
  outage.recover();
  await until(() => again.store.get(lost.id).unsubmitted === true, 20_000);
  const closed = again.store.get(lost.id);
  assert.equal(closed.state, 'cancelled');
  assert.deepEqual(closed.errors, ['turn-stopped-not-sent']);
  const view = await again.chat.state(session);
  assert.equal(view.runs.find(run => run.id === lost.id)?.unsent, true);
  const shown = view.messages?.find(message => message.runId === lost.id);
  assert.deepEqual({ role: shown?.role, text: shown?.text, unsent: shown?.unsent }, { role: 'user', text: lost.text, unsent: true });
  assert.equal((await again.chat.unsentDraft(session, lost.id, randomUUID())).draft.text, lost.text);
  assert.equal(prompts.some(prompt => prompt.text === lost.text), false, 'the stopped message is never sent again by OEP');
});

/** OpenCode received the message and runs it, but OEP got no answer and then cannot reach OpenCode at all. */
function answerLost(runtime: ReturnType<typeof syntheticRuntime>['runtime']) {
  const { session } = runtime.client;
  const prompt = session.prompt;
  const outage = unreachableOpenCode(runtime);
  const unreachable = session.prompt;
  session.prompt = async input => {
    // OpenCode records the message and starts the turn. From here on nothing reaches it until the test recovers it.
    await prompt(input);
    session.prompt = unreachable;
    return unreachable(input);
  };
  return outage;
}

test('a stopped turn whose message did reach OpenCode is not offered back, and the stop is settled in the background', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn, gate } = await harness(t);
  const session = await chat.create('inspector');
  const received = turn('Synthetic message that arrived before the outage');
  gate(received.text);
  const outage = answerLost(runtime);
  await chat.submit(session, received);
  await until(() => store.get(received.id).state === 'indeterminate', 20_000);
  const work = store.workItems.byRun('web', received.id)!;
  await until(() => store.workItems.get(work.id)?.state === 'indeterminate', 5_000);
  assert.equal((await chat.cancel(session, received.id)).errorDetail?.code, 'turn-stopped-unconfirmed');
  outage.recover();
  // OpenCode is asked to stop until it is idle, and the closed turn then no longer says that OEP keeps asking.
  await until(() => store.get(received.id).errors.length === 0, 20_000);
  const closed = store.get(received.id);
  assert.equal(closed.state, 'cancelled');
  assert.equal(closed.unsubmitted, undefined);
  const view = await chat.state(session);
  assert.equal(view.runs.find(run => run.id === received.id)?.unsent, undefined);
  assert.equal(view.messages?.find(message => message.id === closed.submissionID)?.unsent, undefined);
  await assert.rejects(chat.unsentDraft(session, received.id, randomUUID()), /turn-already-sent|已送出/);
});

// F7: OEP concluded that a message had not arrived, and it arrives after all. Restoring it would let the owner send it twice.
test('a message that arrived after it was marked as not sent is not restored to the draft', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn } = await harness(t);
  const session = await chat.create('inspector');
  const outage = unreachableOpenCode(runtime);
  const lost = turn('Synthetic message that arrives late');
  await chat.submit(session, lost);
  await until(() => store.get(lost.id).state === 'indeterminate', 20_000);
  outage.recover();
  await until(() => store.get(lost.id).state === 'failed', 20_000);
  assert.equal(store.get(lost.id).unsubmitted, true);
  const { list } = runtime.client.message;
  const late = { id: store.get(lost.id).submissionID!, type: 'user' as const, text: lost.text, time: { created: Date.now() } };
  runtime.client.message.list = async input => {
    const page = await list(input);
    return { data: input.order === 'desc' ? [late, ...page.data] : [...page.data, late] };
  };
  await assert.rejects(chat.unsentDraft(session, lost.id, randomUUID()), /turn-already-sent|已送出/);
  const closed = store.get(lost.id);
  assert.equal(closed.unsubmitted, undefined);
  assert.equal(closed.restored, undefined);
  assert.deepEqual(closed.errors, ['turn-received-late']);
  const view = await chat.state(session);
  assert.equal(view.runs.find(run => run.id === lost.id)?.unsent, undefined);
  assert.equal(view.messages?.filter(message => message.id === late.id).length, 1);
  assert.equal(view.messages?.find(message => message.id === late.id)?.unsent, undefined);
});

// F8: the late Stop of a closed turn interrupts the whole OpenCode session, and the request takes time to arrive. A turn
// that started meanwhile was stopped by it.
test('the late Stop of a closed turn never interrupts a turn that started meanwhile', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn, gate, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const old = turn('Synthetic turn that OpenCode still runs');
  gate(old.text);
  const outage = answerLost(runtime);
  await chat.submit(session, old);
  await until(() => store.get(old.id).state === 'indeterminate', 20_000);
  const work = store.workItems.byRun('web', old.id)!;
  await until(() => store.workItems.get(work.id)?.state === 'indeterminate', 5_000);
  assert.equal((await chat.cancel(session, old.id)).errorDetail?.code, 'turn-stopped-unconfirmed');
  // OpenCode answers again and still runs the old turn. The interrupt OEP sends for it is slow to arrive.
  const { interrupt } = runtime.client.session;
  const arriving = Promise.withResolvers<void>();
  const order: string[] = [];
  runtime.client.session.interrupt = async input => {
    order.push('interrupt sent');
    await arriving.promise;
    await interrupt(input);
    order.push('interrupt arrived');
  };
  outage.recover();
  await until(() => order.length === 1, 15_000);
  // The owner sends the next message while that request is on its way.
  const next = turn('Synthetic turn started during the late Stop');
  const open = gate(next.text);
  await chat.submit(session, next);
  await new Promise(resolve => setTimeout(resolve, 1_000));
  assert.equal(prompts.some(prompt => prompt.text === next.text), false, 'the new message is held until the interrupt is over');
  arriving.resolve();
  await until(() => prompts.some(prompt => prompt.text === next.text), 10_000);
  assert.deepEqual(order, ['interrupt sent', 'interrupt arrived']);
  // The new turn runs to its end, and no further interrupt is sent while it is open.
  await new Promise(resolve => setTimeout(resolve, 2_500));
  open();
  await until(() => store.get(next.id).state === 'verified', 15_000);
  assert.deepEqual(order, ['interrupt sent', 'interrupt arrived']);
});

// Review of the F8 fix: several stopped turns of one conversation can each have a late Stop on its way. A new turn
// waits for all of them, and the owner's Stop of that new turn is not held up by them.
test('a new turn waits for every late Stop of its conversation, and its own Stop ends the wait', { timeout: 30_000 }, async t => {
  const { chat } = await harness(t);
  const late = (chat as unknown as { lateInterrupts: Map<string, Set<Promise<void>>> }).lateInterrupts;
  const over = (sessionID: string, signal: AbortSignal) =>
    (chat as unknown as { lateInterruptsOver(id: string, signal: AbortSignal): Promise<void> }).lateInterruptsOver(sessionID, signal);
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  late.set('ses-synthetic', new Set([first.promise, second.promise]));
  let done = false;
  const waiting = over('ses-synthetic', new AbortController().signal).then(() => { done = true; });
  second.resolve();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(done, false, 'one late Stop is still on its way');
  first.resolve();
  await waiting;
  const stuck = Promise.withResolvers<void>();
  late.set('ses-synthetic', new Set([stuck.promise]));
  const stop = new AbortController();
  const stopped = over('ses-synthetic', stop.signal);
  stop.abort();
  await stopped;
  stuck.resolve();
});

/**
 * Field report on 1.0.42 (P5). OEP's own OpenCode process was suspended for 40 s and for 75 s during a long turn. A
 * suspended process still accepts connections and answers nothing, so a request to it never completes by itself. The
 * owner's Stop closed the turn only about 3 s after OpenCode resumed (38.4 s and 77.1 s after the press): the stop of a
 * running turn waited for OpenCode's confirmation without a bound. While OpenCode hangs, a call here ends only when its
 * caller gives it up through its signal. When OpenCode resumes, the calls still waiting are answered.
 */
function hangingOpenCode(runtime: ReturnType<typeof syntheticRuntime>['runtime'], hangAtPrompt = false) {
  const state = { hung: false, unbounded: [] as string[] };
  const waiting = new Set<() => void>();
  const guard = <A extends unknown[], R>(name: string, call: (...args: A) => R) => (...args: A): R | Promise<Awaited<R>> => {
    if (hangAtPrompt && name === 'session.prompt') state.hung = true;
    if (!state.hung) return call(...args);
    const options = args.findLast((arg): arg is { signal?: AbortSignal } => typeof arg === 'object' && arg !== null && 'signal' in arg);
    const signal = options?.signal;
    // A call without a signal could never be given up: it would wait for as long as OpenCode hangs.
    if (!signal) state.unbounded.push(name);
    return new Promise<Awaited<R>>((resolve, reject) => {
      const resume = () => { signal?.removeEventListener('abort', abort); resolve(call(...args) as Awaited<R>); };
      const abort = () => { waiting.delete(resume); reject(signal!.reason); };
      if (signal?.aborted) { reject(signal.reason); return; }
      waiting.add(resume);
      signal?.addEventListener('abort', abort, { once: true });
    });
  };
  const { session, permission, message, mcp } = runtime.client;
  session.get = guard('session.get', session.get) as typeof session.get;
  session.active = guard('session.active', session.active) as typeof session.active;
  session.interrupt = guard('session.interrupt', session.interrupt) as typeof session.interrupt;
  session.prompt = guard('session.prompt', session.prompt) as typeof session.prompt;
  session.update = guard('session.update', session.update) as typeof session.update;
  session.inbox.list = guard('session.inbox.list', session.inbox.list) as typeof session.inbox.list;
  session.inbox.cancel = guard('session.inbox.cancel', session.inbox.cancel) as typeof session.inbox.cancel;
  permission.list = guard('permission.list', permission.list) as typeof permission.list;
  message.list = guard('message.list', message.list) as typeof message.list;
  mcp.list = guard('mcp.list', mcp.list) as typeof mcp.list;
  return Object.assign(state, { resume: () => {
    state.hung = false;
    hangAtPrompt = false;
    for (const answer of [...waiting]) { waiting.delete(answer); answer(); }
  } });
}

test('the owner’s Stop closes a running turn and frees its seat within the bound while OpenCode accepts requests and never answers', { timeout: 90_000 }, async t => {
  const { chat, store, runtime, turn, gate, running, prompts } = await harness(t);
  const session = await chat.create('inspector');
  const frozen = hangingOpenCode(runtime);
  t.after(() => frozen.resume());
  const long = turn('Synthetic long turn during which OpenCode hangs');
  gate(long.text);
  await chat.submit(session, long);
  await running(session, long.text);
  await until(() => store.get(long.id).state === 'running');
  const queued = { ...turn('Synthetic message queued behind the hung turn'), route: 'queue' as const };
  assert.equal((await chat.submit(session, queued)).state, 'routed');
  const work = store.workItems.byRun('web', long.id)!;
  assert.equal(runtime.modelSeat.taken, 1);
  // OpenCode stops answering. The turn's own observation of the session is now waiting on it.
  frozen.hung = true;
  await new Promise(resolve => setTimeout(resolve, 1_500));
  assert.equal(store.get(long.id).state, 'running');
  try {
    const started = Date.now();
    const stopped = await chat.cancel(session, long.id);
    const took = Date.now() - started;
    assert.ok(took < 5_500, 'Stop closes the turn within about five seconds: ' + took + ' ms');
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.errorDetail?.code, 'turn-stopped-unconfirmed');
    assert.equal(store.get(long.id).state, 'cancelled');
    // Main is free with OpenCode still hanging: the work is over, and its seat went to the message queued behind it.
    await until(() => store.workItems.get(work.id)?.state === 'cancelled', 1_000);
    assert.ok(Date.now() - started < 6_000, 'the work ends with the turn');
    // The message queued behind it becomes the next turn at once.
    await until(() => store.routedMessages().get(queued.id)?.state === 'follow-up', 5_000);
    // A second Stop of the closed turn changes nothing.
    assert.equal((await chat.cancel(session, long.id)).state, 'cancelled');
    assert.deepEqual(frozen.unbounded, [], 'every call on the Stop path can be given up');
  } finally { frozen.resume(); }
  // OpenCode answers again. The follow-up runs to its end: the late Stop of the closed turn does not interrupt it, and
  // the closed turn then no longer says that OEP keeps asking.
  await until(() => prompts.some(prompt => prompt.text === queued.text), 20_000);
  await until(() => store.turns(session.id).some(run => run.id !== long.id && run.state === 'verified'), 20_000);
  await until(() => store.get(long.id).errors.length === 0, 20_000);
  assert.equal(store.get(long.id).unsubmitted, undefined, 'the message did reach OpenCode');
  assert.equal(runtime.modelSeat.taken, 0);
});

test('the owner’s Stop during a submission that OpenCode never answers closes the turn within the bound and keeps the message', { timeout: 90_000 }, async t => {
  const { chat, store, runtime, turn, prompts } = await harness(t);
  const session = await chat.create('inspector');
  // OpenCode hangs from the moment the message is submitted: the submission is never recorded.
  const frozen = hangingOpenCode(runtime, true);
  t.after(() => frozen.resume());
  const lost = turn('Synthetic message submitted to a hung OpenCode');
  await chat.submit(session, lost);
  await until(() => frozen.hung, 10_000);
  await new Promise(resolve => setTimeout(resolve, 500));
  try {
    const started = Date.now();
    const stopped = await chat.cancel(session, lost.id);
    const took = Date.now() - started;
    assert.ok(took < 5_500, 'Stop closes the turn within about five seconds: ' + took + ' ms');
    assert.equal(stopped.state, 'cancelled');
    assert.equal(stopped.errorDetail?.code, 'turn-stopped-unconfirmed');
    assert.equal(runtime.modelSeat.taken, 0);
  } finally { frozen.resume(); }
  // The request was given up and OpenCode never recorded it. Once OpenCode can be read, the closed turn says that the
  // message was not sent and offers it back; OEP never sends it again by itself.
  await until(() => store.get(lost.id).unsubmitted === true, 30_000);
  assert.deepEqual(store.get(lost.id).errors, ['turn-stopped-not-sent']);
  assert.equal((await chat.unsentDraft(session, lost.id, randomUUID())).draft.text, lost.text);
  assert.equal(prompts.some(prompt => prompt.text === lost.text), false);
});

// Review of the 1.0.42 field fixes. When the submission in flight used up the Stop's four seconds, no stop request was
// sent at all, and the late Stop asked only two seconds later. By then the message queued behind the turn had started,
// so nothing more was asked of the session: the stopped turn ran on in OpenCode with the next message waiting behind it.
test('a Stop whose time the submission used up interrupts the old turn once, before the queued message is submitted', { timeout: 60_000 }, async t => {
  const { chat, store, runtime, turn, gate } = await harness(t);
  const session = await chat.create('inspector');
  const opencode = runtime.client.session;
  const order: string[] = [];
  const slow = turn('Synthetic message whose submission is answered late');
  gate(slow.text);
  // OpenCode is alive but slow: it records the message and starts the turn, and its answer takes longer than Stop waits.
  const prompt = opencode.prompt;
  opencode.prompt = async (input: Parameters<typeof prompt>[0], options?: { signal?: AbortSignal }) => {
    const first = input.text.split('\n')[0];
    order.push('prompt ' + first);
    const answer = await prompt(input);
    if (first === slow.text) await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 9_000);
      options?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal!.reason); }, { once: true });
    });
    return answer;
  };
  const interrupt = opencode.interrupt;
  opencode.interrupt = async (input: Parameters<typeof interrupt>[0], options?: { signal?: AbortSignal }) => {
    // As with the real transport, a request that was given up before it started is not sent.
    options?.signal?.throwIfAborted();
    order.push('interrupt');
    await interrupt(input);
  };
  await chat.submit(session, slow);
  await until(() => order.length === 1);
  await until(() => store.get(slow.id).state === 'running');
  const queued = { ...turn('Synthetic message queued behind the slow submission'), route: 'queue' as const };
  const finish = gate(queued.text);
  assert.equal((await chat.submit(session, queued)).state, 'routed');
  const started = Date.now();
  const stopped = await chat.cancel(session, slow.id);
  assert.ok(Date.now() - started < 5_500, 'Stop closes the turn within about five seconds: ' + (Date.now() - started) + ' ms');
  assert.equal(stopped.errorDetail?.code, 'turn-stopped-unconfirmed');
  // The old turn is asked to stop exactly once, and the queued message is submitted only after that.
  await until(() => order.includes('prompt ' + queued.text), 15_000);
  assert.deepEqual(order, ['prompt ' + slow.text, 'interrupt', 'prompt ' + queued.text]);
  // The new turn runs in OpenCode, through the next checks of the late Stop, and to its end: it is never interrupted.
  await new Promise(resolve => setTimeout(resolve, 2_500));
  assert.deepEqual(await opencode.active(), { [session.upstreamID]: true });
  finish();
  await until(() => store.turns(session.id).some(run => run.id !== slow.id && run.state === 'verified'), 20_000);
  await until(() => store.get(slow.id).errors.length === 0, 20_000);
  assert.equal(order.filter(entry => entry === 'interrupt').length, 1);
});

test('a sub-agent turn runs only on Gateway: off Gateway it is refused before anything is saved', async t => {
  const { chat, store, turn } = await harness(t);
  const workspaceID = store.defaultWorkspace('main')!;
  const revision = store.agents().find(({ id }) => id === 'main')!.revision;
  // The agent's default is an external helper; a sub-agent's conversation without a Gateway choice would run on it.
  store.updateAgent('main', revision, { modelSource: 'claude_code' }, 'available');
  const owner = { agentId: 'main', workspaceID, origin: 'delegation' as const };
  const lease = (): DelegatedTurnLease => ({ id: 'subagent:' + randomUUID(), start: () => {}, signal: AbortSignal.timeout(10_000), delegation: {
    id: randomUUID(), toolCap: 4, beforeTool: () => {}, beforeRequest: () => {}, result: () => {},
    subagent: { name: 'synthetic-notes:reviewer', description: 'Reviews a synthetic note.',
      narrow: candidate => ({ ...candidate, instructions: 'Review the synthetic note.' }) } } });
  const helper = await chat.create('inspector', 'default', undefined, undefined, owner);
  assert.equal(store.conversationModel(helper, 'main').provider, 'claude_code');
  const refused = turn('Synthetic sub-agent task off Gateway');
  await assert.rejects(chat.submit(helper, refused, undefined, undefined, lease()),
    error => error instanceof SubagentStop && error.code === 'subagent-gateway-only');
  assert.equal(store.turns(helper.id).length, 0, 'Nothing is saved for a refused sub-agent turn');
  // The runner creates the child with the parent's Gateway model, so the same agent's sub-agent conversation is on Gateway.
  const gateway = await chat.create('inspector', 'default', undefined, undefined, owner, undefined, undefined, undefined,
    { provider: 'gateway', model: helper.alias });
  assert.equal(store.conversationModel(gateway, 'main').provider, 'gateway');
  assert.equal(store.sessions(false, gateway.id)[0]?.modelSelection?.provider, 'gateway', 'The choice is saved with the conversation');
});
