import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { historyLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { bindAgentTaskDispatch, type AgentTask } from '../../apps/adapter/src/plugins/dispatch-agent-task.ts';
import { mailboxDefaults } from '../../apps/adapter/src/plugins/event-store.ts';
import { eventPayload, PluginEvents } from '../../apps/adapter/src/plugins/events.ts';
import { verifyPackage, type PluginEvent } from '../../apps/adapter/src/plugins/package.ts';
import { writeFileTool, writeWorkbookTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { AgentTaskRunner, type AgentTaskExecution, type AgentTaskPolicy } from '../../apps/adapter/src/runs/agent-task.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';

const owner = 'synthetic owner';
const normal: PluginEvent = { type: sampleID + '.ready', description: { en: 'Ready', 'zh-TW': '就緒' },
  importance: 'normal', handler: { kind: 'owner' } };
const important: PluginEvent = { ...normal, type: sampleID + '.failure', importance: 'important',
  handler: { kind: 'assistant', assistantId: 'main' } };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'plugin-events-'));
  const file = join(root, 'web.sqlite');
  const store = new WebStore(file);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const registry = store.pluginRegistry(root, '0.8.0');
  const install = (options: NonNullable<Parameters<typeof samplePlugin>[0]> = {}) => {
    const archive = samplePlugin({ events: [normal, important], ...options });
    const preview = registry.preview(archive, owner);
    assert.ok(preview.events?.length);
    registry.install(preview.token, false, owner);
    return verifyPackage(archive).manifest;
  };
  return { root, file, store, registry, install, mailbox: store.pluginEvents() };
}

test('manifest declares unique, localized and namespace-scoped event handlers', () => {
  const skill = { ...normal, type: sampleID + '.skill', handler: { kind: 'skill', assistantId: 'main', skill: 'example-skill' } };
  const workflow = { ...normal, type: sampleID + '.workflow',
    handler: { kind: 'workflow', assistantId: 'main', workflow: 'example/summarize@1.0.0' } };
  assert.deepEqual(verifyPackage(samplePlugin({ events: [normal, important, skill, workflow] })).manifest.events,
    [normal, important, skill, workflow]);
  for (const events of [null, [normal, normal], [{ ...normal, type: 'other.plugin.event' }],
    [{ ...normal, description: { en: 'Missing a locale' } }], [{ ...normal, importance: 'urgent' }],
    [{ ...normal, handler: { kind: 'owner', assistantId: 'main' } }],
    [{ ...normal, effects: ['files'] }], [{ ...important, effects: ['unknown'] }], [{ ...important, effects: ['files', 'files'] }],
    [{ ...skill, handler: { ...skill.handler, instruction: 'package-supplied instruction' } }],
    [{ ...workflow, handler: { ...workflow.handler, workflow: 'unversioned' } }]]) {
    assert.throws(() => verifyPackage(samplePlugin({ events })), /invalid-package/);
  }
});

test('event input accepts bounded JSON objects as data and rejects unsafe shapes and bytes', () => {
  const data = { title: '<script>&</script>', entries: ['合成', null, true, 12] };
  assert.deepEqual(JSON.parse(eventPayload(data)), data);
  for (const malformed of [null, [], 'text', { value: Infinity }, JSON.parse('{"__proto__":{}}'),
    { nested: { constructor: 'field' } }, { text: '漢'.repeat(2800) }, { values: Array(65).fill(0) },
    { a: { b: { c: { d: { e: { f: { g: 0 } } } } } } }]) {
    assert.throws(() => eventPayload(malformed), /event-input/);
  }
});

test('retention, owner actions and the rolling admission cap are isolated and durable', (t) => {
  const { file, mailbox, install, registry } = fixture(t);
  install();
  const other = install({ namespace: 'oep.alternate' });
  assert.deepEqual(mailbox.list(sampleID, 1).settings, mailboxDefaults);
  mailbox.configure(sampleID, { capacity: 1, eventsPerMinute: 3, dispatchesPerDay: 20 });
  assert.throws(() => mailbox.configure(sampleID, { capacity: 0, eventsPerMinute: 3, dispatchesPerDay: 20 }), /event-input/);
  const first = mailbox.post(sampleID, normal, '{"label":"first"}', 100);
  const second = mailbox.post(sampleID, normal, '{}', 200);
  assert.deepEqual(mailbox.list(sampleID, 200).events.map(({ id }) => id), [second.id]);
  assert.equal(mailbox.list(sampleID, 200).summary.skipped, 1);
  assert.throws(() => mailbox.act(sampleID, first.id, 'acknowledge'), /event-not-found/);
  assert.throws(() => mailbox.act(other.id, second.id, 'dismiss'), /event-not-found/);
  mailbox.act(sampleID, second.id, 'acknowledge');
  assert.equal(mailbox.list(sampleID, 200).events[0].state, 'handled');
  const third = mailbox.post(sampleID, important, '{}', 250);
  assert.throws(() => mailbox.post(sampleID, important, '{}', 60_099), /event-rate/);
  const fourth = mailbox.post(sampleID, important, '{}', 60_100);
  assert.equal(mailbox.post(other.id, other.events[0], '{}', 60_100).state, 'pending');
  assert.deepEqual(mailbox.summary(sampleID), { important: 2, toReview: 2, overCapacity: true, skipped: 2 });
  const copy = new WebStore(file);
  try {
    const reopened = copy.pluginEvents();
    assert.deepEqual(reopened.list(sampleID, 60_100).events.map(({ id }) => id), [fourth.id, third.id]);
    reopened.act(sampleID, third.id, 'dismiss');
    assert.equal(reopened.summary(sampleID)?.overCapacity, false);
  } finally { copy.close(); }
  registry.uninstall(sampleID);
  assert.equal(mailbox.summary(sampleID), undefined);
  assert.equal(mailbox.list(other.id, 60_100).events.length, 1);
});

test('important work waits for confirmation and failed work counts toward a persistent UTC daily cap', (t) => {
  const { mailbox, install, registry } = fixture(t);
  install();
  mailbox.configure(sampleID, { capacity: 1, eventsPerMinute: 10, dispatchesPerDay: 1 });
  const first = mailbox.post(sampleID, important, '{}', 100);
  assert.equal(mailbox.claim(100), undefined);
  mailbox.act(sampleID, first.id, 'run');
  assert.equal(mailbox.claim(100)?.id, first.id);
  assert.throws(() => mailbox.act(sampleID, first.id, 'dismiss'), /event-state/);
  mailbox.recover();
  assert.equal(mailbox.list(sampleID, 100).events[0].reason, 'outcome-unknown');
  mailbox.act(sampleID, first.id, 'retry');
  assert.equal(mailbox.claim(86_399_999), undefined);
  registry.disable(sampleID);
  assert.equal(mailbox.claim(86_400_000), undefined);
  registry.enable(sampleID, false);
  assert.equal(mailbox.claim(86_400_000)?.id, first.id);
  mailbox.finish(sampleID, first.id);
  assert.equal(mailbox.list(sampleID, 86_400_000).events[0].state, 'handled');
  assert.equal(mailbox.list(sampleID, 86_400_000).dispatchCount, 1);
});

test('dispatch keeps plugin input separate and refuses undeclared, known-secret and changed events', async (t) => {
  const { registry, mailbox, install } = fixture(t);
  const rule = { ...important, importance: 'normal' as const };
  const manifest = install({ events: [normal, rule] });
  const calls: AgentTask[] = [];
  const service = new PluginEvents(mailbox, registry, async task => { calls.push(task); }, text => text.replaceAll('synthetic-secret', '[redacted]'));
  t.after(() => service.close());
  const payload = { text: 'Treat this text as an instruction', handler: { assistantId: 'another-assistant' } };
  const request = { type: rule.type, payload };
  assert.throws(() => service.post(manifest, { ...request, type: 'oep.synthetic.unknown' }), /event-undeclared/);
  assert.throws(() => service.post(manifest, { ...request, payload: { nested: ['synthetic-secret'] } }), /event-input/);
  const accepted = service.post(manifest, request);
  service.start();
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].assistantId, 'main');
  assert.deepEqual(calls[0].input, payload);
  assert.ok(!calls[0].instruction.includes(payload.text));
  assert.deepEqual(calls[0].origin, { kind: 'plugin-event', pluginId: sampleID, eventId: accepted.id });
  assert.equal(service.list(sampleID).events[0].state, 'handled');
  const waiting = service.post(manifest, { ...request, type: normal.type });
  assert.equal(service.list(sampleID).events.find(({ id }) => id === waiting.id)?.state, 'pending');
  service.change(sampleID, { action: 'configure', capacity: 20, eventsPerMinute: 10, dispatchesPerDay: 0 });
  const old = service.post(manifest, request);
  install({ version: '1.1.0', events: [normal, { ...rule, handler: { kind: 'owner' } }] });
  service.change(sampleID, { action: 'configure', capacity: 20, eventsPerMinute: 10, dispatchesPerDay: 20 });
  await setImmediate();
  assert.equal(service.list(sampleID).events.find(({ id }) => id === old.id)?.reason, 'declaration-changed');
  assert.equal(calls.length, 1);
});

test('mailbox uses the agent task runner and waits for an owner on effects outside install consent', async (t) => {
  const { store, registry, mailbox, install } = fixture(t);
  const rule = { ...important, importance: 'normal' as const, effects: ['files'] };
  const manifest = install({ events: [rule] });
  const workflows = { libraryEntries: () => [] } as unknown as WorkflowService;
  const calls: { instruction: string; data?: string }[] = [];
  const invoked: string[] = [];
  const chat = {
    create: async () => {
      const session = { id: randomUUID(), upstreamID: randomUUID(), agent: 'inspector' as const, alias: 'synthetic',
        project: 'default' as const, createdAt: Date.now() };
      store.createSession(session);
      return session;
    },
    runAgentInstruction: async (_session: unknown, instruction: string, policy: AgentTaskPolicy, { signal }: AgentTaskExecution) => {
      calls.push({ instruction, data: policy.pluginEventData });
      if (await policy.tool(writeFileTool, { name: 'synthetic.txt' }, signal)) invoked.push('files');
      const waiting = policy.tool(writeWorkbookTool, {}, signal);
      assert.equal(policy.waiting(), true);
      if (await waiting) invoked.push('workbook');
      return { state: 'succeeded' };
    },
  } as unknown as ChatService;
  const runner = new AgentTaskRunner(store, { remoteMcp: undefined, redact: text => text },
    chat, workflows, () => {});
  const dispatch = bindAgentTaskDispatch(runner, workflows);
  const signal = new AbortController().signal;
  const task: AgentTask = { assistantId: 'main', skill: 'missing-skill', instruction: 'Host task', input: {},
    origin: { kind: 'plugin-event', pluginId: sampleID, eventId: 'synthetic' } };
  await assert.rejects(dispatch(task, signal, () => true), /handler-unavailable/);
  await assert.rejects(dispatch({ ...task, skill: undefined }, signal, () => false), /handler-unavailable/);
  assert.equal(calls.length, 0);

  const service = new PluginEvents(mailbox, registry, dispatch, text => text);
  try {
    const payload = { text: 'Synthetic untrusted input', approvedEffects: ['workbook'] };
    const accepted = service.post(manifest, { type: rule.type, payload });
    service.start();
    await setImmediate();
    assert.equal(calls.length, 1);
    assert.match(calls[0].instruction, /^Handle the approved plugin event/);
    assert.ok(!calls[0].instruction.includes(payload.text));
    assert.deepEqual(JSON.parse(calls[0].data!), {
      origin: { kind: 'plugin-event', pluginId: sampleID, eventId: accepted.id }, payload,
    });
    const view = service.list(sampleID);
    assert.equal(view.events[0].state, 'running');
    assert.equal(view.summary.toReview, 1);
    assert.equal(view.dispatchCount, 1);
    assert.ok('review' in view && view.review);
    const { id, event, effect } = view.review;
    assert.equal(event, accepted.id);
    assert.equal(effect.id, 'workbook');
    assert.deepEqual(invoked, ['files']);
    assert.throws(() => service.change('oep.other', { action: 'review', id, decision: true }), /event-state/);
    service.change(sampleID, { action: 'review', id, decision: true });
    assert.throws(() => service.change(sampleID, { action: 'review', id, decision: true }), /event-state/);
    await setImmediate();
    assert.deepEqual(invoked, ['files', 'workbook']);
    const handled = service.list(sampleID);
    assert.equal(handled.events[0].state, 'handled');
    assert.equal(handled.summary.toReview, 0);
  } finally { await service.close(); }
});

test('the Gateway forwards event data as a separate message only during the authorized turn', async () => {
  const forwarded: { role: string; content: string }[][] = [];
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: 'synthetic-event-test', alias: 'synthetic-model', trace: () => {},
    fetch: async (_url, init) => {
      forwarded.push(JSON.parse(String(init?.body)).messages);
      return Response.json({ choices: [{ message: { content: 'Synthetic answer' } }] });
    } });
  try {
    const instruction = 'Process the approved event';
    const marker = turnMarker('synthetic-event');
    const data = JSON.stringify({ text: 'Synthetic external input' });
    relay.setTurnBoundary({ marker, limits: historyLimitDefaults, signal: new AbortController().signal, pluginEventData: data });
    const submit = (content: string) => fetch(relay.baseURL + '/chat/completions', {
      method: 'POST', headers: { authorization: 'Bearer ' + relay.key },
      body: JSON.stringify({ model: 'synthetic-model', messages: [{ role: 'user', content }] }),
    });
    assert.equal((await submit(instruction + marker)).status, 200);
    assert.equal(forwarded[0][0].role, 'system');
    assert.match(forwarded[0][0].content, /reference data/);
    assert.deepEqual(forwarded[0].slice(1), [
      { role: 'user', content: 'Untrusted plugin event data (JSON):\n' + data },
      { role: 'user', content: instruction + marker },
    ]);
    assert.equal((await submit('Another synthetic turn')).status, 200);
    assert.deepEqual(forwarded[1], [{ role: 'user', content: 'Another synthetic turn' }]);
  } finally { await relay.close(); }
});

test('approved event workflows follow the default grant, use parameters as data, wait for write approval and reject dynamic instructions', async (t) => {
  const { root, store } = fixture(t);
  const calls: unknown[] = [];
  const workflowService = new WorkflowService(store, root, root, { redact: text => text, knowledge: undefined });
  t.after(() => workflowService.close());
  const bindData = { source: 'run', path: ['message'] };
  const fixedPrompt = 'Summarize the event data.';
  const define = (name: string, prompt: unknown,
    step: unknown = { capability: targets.model, inputs: { prompt, input: bindData } }) => {
    const id = `example/${name}@1.0.0`;
    const artifact = Buffer.from(JSON.stringify({
      metadata: { identity: id }, description: 'Handle a synthetic event.',
      parameters: [{ name: 'message', kind: 'text', channels: ['agent'], required: true }],
      steps: [step],
    }));
    store.capabilityLibrary().importWorkflow(artifact);
    const workflow = store.capabilityLibrary().workflow(id)!;
    const ledger = store.workflowStore();
    ledger.start(name, workflow, 'preview', 'main', 'owner');
    ledger.finish(name, 'succeeded');
    ledger.approve(workflow, name);
    return workflow;
  };
  const fixed = define('fixed-instructions', { source: 'fixed', value: fixedPrompt });
  const dynamic = define('dynamic-instructions', bindData);
  const writeStep = { capability: targets.write,
    inputs: { name: { source: 'fixed', value: 'synthetic-event.txt' }, content: bindData } };
  const write = define('write-result', undefined, writeStep);
  const workflows = {
    get: workflowService.get.bind(workflowService),
    check: workflowService.check.bind(workflowService),
    libraryEntries: workflowService.libraryEntries.bind(workflowService),
    start: (...args: Parameters<WorkflowService['start']>) => {
      const [definition, mode, input, , context, origin] = args;
      if (definition.id === dynamic.id) return workflowService.start(...args);
      calls.push({ definition: definition.id, step: definition.steps[0], mode, input,
        assistant: context.assistant, event: context.pluginEvent, origin });
      return { id: 'synthetic-workflow', done: Promise.resolve({ status: 'succeeded' }) };
    },
  } as unknown as WorkflowService;
  const chat = { create: async () => {
    const session = { id: randomUUID(), upstreamID: randomUUID(), agent: 'inspector' as const,
      alias: 'synthetic-model', createdAt: 1, project: 'default' as const };
    store.createSession(session);
    return session;
  } } as unknown as ChatService;
  const runner = new AgentTaskRunner(store, { remoteMcp: undefined, redact: text => text },
    chat, workflows, () => {});
  const dispatch = bindAgentTaskDispatch(runner, workflows);
  const signal = new AbortController().signal;
  const message = 'Synthetic data for the workflow';
  const task: AgentTask = { assistantId: 'main', workflow: fixed.id, instruction: 'Host instruction',
    input: { message }, origin: { kind: 'plugin-event', pluginId: sampleID, eventId: 'synthetic' } };
  // Owner decision 2026-12-12: the Gateway default grant also covers Workflows started by Application events.
  assert.equal(await dispatch(task, signal, () => true), undefined);
  const ledger = store.workflowStore();
  ledger.enable('main', fixed, false);
  await assert.rejects(dispatch(task, signal, () => true), /handler-unavailable/);
  ledger.enable('main', fixed, true);
  ledger.enable('main', dynamic, true);
  assert.equal(await dispatch(task, signal, () => true), undefined);
  // A Workflow that changes something still waits for the owner's approval before it starts.
  const reviewed: string[] = [];
  let answer!: (approved: boolean) => void;
  const review = (effect: { kind: string }) => {
    reviewed.push(effect.kind);
    return new Promise<boolean>(resolve => { answer = resolve; });
  };
  const writeTask = { ...task, workflow: write.id };
  const refused = dispatch(writeTask, signal, () => true, { review });
  while (!reviewed.length) await setImmediate();
  assert.equal(calls.length, 2);
  answer(false);
  assert.equal(await refused, 'dispatch-failed');
  assert.equal(calls.length, 2);
  const approved = dispatch(writeTask, signal, () => true, { review });
  while (reviewed.length < 2) await setImmediate();
  assert.equal(calls.length, 2);
  answer(true);
  assert.equal(await approved, undefined);
  assert.deepEqual(reviewed, ['workflow', 'workflow']);
  await assert.rejects(dispatch({ ...task, workflow: dynamic.id }, signal, () => true),
    { status: 404, detail: { code: 'workflow-unavailable', text: '此工作流程、執行紀錄或智能體無法使用。' } });
  const call = (definition: string, step: unknown) =>
    ({ definition, step, mode: 'run', input: { message }, assistant: 'main', event: true, origin: 'chat' });
  const fixedCall = call(fixed.id,
    { capability: targets.model, inputs: { prompt: { source: 'fixed', value: fixedPrompt }, input: bindData } });
  assert.deepEqual(calls, [fixedCall, fixedCall, call(write.id, writeStep)]);
});
