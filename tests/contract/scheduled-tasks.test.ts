import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { writeFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { AgentTaskRunner, authorizeAgentTaskEffect } from '../../apps/adapter/src/runs/agent-task.ts';
import type { AgentTaskEffect, AgentTaskRequest, AgentTaskPolicy, AgentTaskExecution } from '../../apps/adapter/src/runs/agent-task.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { migrateScheduledTasks } from '../../apps/adapter/src/runs/scheduled-task-store.ts';
import { nextOccurrence, occurrences, recurrence } from '../../apps/adapter/src/runs/scheduled-recurrence.ts';
import { ScheduledTasks } from '../../apps/adapter/src/runs/scheduled-tasks.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';

const at = Date.parse;
const between = (value: unknown, start: string, end: string) =>
  [...occurrences(recurrence(value), at(start), at(start), at(end))].map(({ at }) => new Date(at).toISOString());

test('daily and selected weekdays use local time in DST-free and fractional-offset zones', () => {
  assert.deepEqual(between({ kind: 'daily', time: '09:00', zone: 'Asia/Taipei', start: '2026-11-28', end: '2026-11-29' },
    '2026-11-27T00:00Z', '2026-11-30T00:00Z'), ['2026-11-28T01:00:00.000Z', '2026-11-29T01:00:00.000Z']);
  assert.deepEqual(between({ kind: 'weekly', time: '09:00', zone: 'Asia/Kathmandu', days: [1, 5, 1] },
    '2026-11-27T00:00Z', '2026-12-04T04:00Z'), ['2026-11-27T03:15:00.000Z', '2026-11-30T03:15:00.000Z', '2026-12-04T03:15:00.000Z']);
});

test('a repeated wall time runs once and a missing wall time shifts forward', () => {
  const daily = { kind: 'daily', time: '02:30', zone: 'America/New_York' };
  assert.deepEqual(between(daily, '2026-03-07T00:00Z', '2026-03-10T00:00Z'),
    ['2026-03-07T07:30:00.000Z', '2026-03-08T07:30:00.000Z', '2026-03-09T06:30:00.000Z']);
  assert.deepEqual(between({ ...daily, time: '01:30' }, '2026-11-01T00:00Z', '2026-11-02T00:00Z'), ['2026-11-01T05:30:00.000Z']);
});

test('days 29 through 31 use the last day of shorter months and preserve the requested day elsewhere', () => {
  for (const day of [29, 30, 31]) {
    const rule = { kind: 'monthly', day, time: '23:50', zone: 'UTC' };
    assert.deepEqual(between(rule, '2027-02-01T00:00Z', '2027-05-01T00:00Z'),
      ['2027-02-28T23:50:00.000Z', `2027-03-${day}T23:50:00.000Z`, `2027-04-${Math.min(day, 30)}T23:50:00.000Z`]);
    assert.deepEqual(between(rule, '2028-02-01T00:00Z', '2028-03-01T00:00Z'), ['2028-02-29T23:50:00.000Z']);
  }
});

test('once-only, interval anchoring across DST and invalid date rules', () => {
  const once = recurrence({ kind: 'once', zone: 'America/New_York', date: '2026-11-01', time: '01:30' });
  const start = at('2026-10-01T00:00Z');
  const occurrence = nextOccurrence(once, start, start);
  assert.equal(occurrence?.at, at('2026-11-01T05:30Z'));
  assert.equal(nextOccurrence(once, start, occurrence!.at), undefined);
  assert.deepEqual(between({ kind: 'interval', hours: 4, zone: 'America/New_York', start: '2026-03-08', end: '2026-03-08' },
    '2026-03-08T00:00Z', '2026-03-09T12:00Z'),
  [5, 9, 13, 17, 21, 25].map(hour => new Date(at('2026-03-08T00:00Z') + hour * 3_600_000).toISOString()));
  assert.deepEqual(between({ kind: 'interval', hours: 2, zone: 'UTC' }, '2026-11-27T00:00Z', '2026-11-27T05:00Z'),
    ['2026-11-27T02:00:00.000Z', '2026-11-27T04:00:00.000Z']);
  assert.throws(() => recurrence({ kind: 'once', zone: 'UTC', date: '2026-02-29', time: '10:00' }));
  assert.throws(() => recurrence({ kind: 'weekly', zone: 'UTC', time: '10:00', days: [] }));
  assert.throws(() => recurrence({ kind: 'interval', zone: 'Unrecognized/Zone', hours: 1 }));
});

test('plugin effects can use a stored approval or a live invocation review', async () => {
  const effect = { id: 'files', kind: 'files' } satisfies AgentTaskEffect;
  const signal = new AbortController().signal;
  let current = true;
  const isCurrent = () => current;
  const approvals = Promise.withResolvers<boolean>();
  assert.equal(await authorizeAgentTaskEffect(effect, ['files'], isCurrent, signal, async () => assert.fail('Already approved')), true);
  assert.equal(await authorizeAgentTaskEffect(effect, [], isCurrent, signal), false);
  let asked = false;
  const blocked = authorizeAgentTaskEffect(effect, [], isCurrent, signal, async item => {
    assert.deepEqual(item, effect);
    asked = true;
    return approvals.promise;
  });
  assert.equal(asked, true);
  current = false;
  approvals.resolve(true);
  assert.equal(await blocked, false);
  assert.equal(await authorizeAgentTaskEffect(effect, ['files'], isCurrent, signal), false);
  assert.equal(await authorizeAgentTaskEffect(effect, [], () => true, signal, async () => true), true);
  assert.equal(await authorizeAgentTaskEffect(effect, [], () => true, signal), false);
  await assert.rejects(authorizeAgentTaskEffect(effect, ['files'], () => true, AbortSignal.abort()));
});

test('runAgentTask accepts a verified plugin origin and executes the scoped instruction in an OEP conversation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-task-contract-'));
  const store = new WebStore(join(dir, 'web.sqlite'));
  try {
    const workspace = store.defaultWorkspace('main')!;
    const session = { id: 'synthetic-session', upstreamID: 'synthetic-upstream', agent: 'inspector', alias: 'synthetic',
      project: 'default', createdAt: 1 } as const;
    const chat = {
      async create(_agent: string, _project: string, _alias: unknown, _channel: unknown,
        owner: { agentId: string; workspaceID: string }, _stop: AbortSignal, policy: AgentTaskPolicy) {
        assert.deepEqual(owner, { agentId: 'main', workspaceID: workspace });
        assert.deepEqual(policy.capabilities, { skills: [], mcp: [], knowledge: [] });
        // ChatService.create stores the conversation; the runner then marks it unattended.
        if (!store.sessions(false, session.id).length) store.createSession({ ...session, knowledgeDisabled: 0 }, undefined, owner);
        return session;
      },
      async runAgentInstruction(selected: typeof session, text: string, policy: AgentTaskPolicy, lease: AgentTaskExecution) {
        assert.equal(selected, session);
        assert.equal(text, 'Summarize the synthetic event.');
        assert.equal(await policy.tool(writeFileTool, { name: 'draft.txt' }, lease.signal), false);
        lease.start();
        return { state: 'succeeded' };
      },
    } as unknown as ChatService;
    let attached = false;
    let started = false;
    const workflows = { libraryEntries: () => [] } as unknown as WorkflowService;
    const runner = new AgentTaskRunner(store, { redact: value => value, remoteMcp: undefined }, chat, workflows,
      actual => { assert.equal(actual, session); attached = true; });
    const request = { assistantId: 'main', capabilities: { skills: [], mcp: [], knowledge: [] },
      instruction: 'Summarize the synthetic event.', origin: { kind: 'plugin', id: 'fixture-event' }, approvedEffects: [] } satisfies AgentTaskRequest;
    const result = await runner.runAgentTask(request, { id: 'fixture-run', signal: new AbortController().signal,
      start: () => { started = true; } });
    assert.deepEqual(result, { sessionId: session.id, state: 'succeeded' });
    assert.equal(attached && started, true);
    await assert.rejects(runner.runAgentTask({ ...request, capabilities: { ...request.capabilities, knowledge: ['ungranted'] } }),
      { detail: { code: 'scheduled-task-access-changed', text: '智能體、能力或工作流程已無法使用。請檢查這個排程的設定。' } });
  } finally { store.close(); rmSync(dir, { recursive: true }); }
});

// Review 2026-12-11: a scheduled instruction run and an instruction plugin event run unattended, and the plugin event
// carries untrusted event data. Both conversations are marked when they are created, so their terminal cards offer no
// 「執行」 and the server refuses a card run there; neither shows a Workflow task input.
test('scheduled instruction and instruction plugin-event conversations are marked unattended when they are created', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-task-unattended-'));
  const store = new WebStore(join(dir, 'web.sqlite'));
  try {
    const workspace = store.defaultWorkspace('main')!;
    const created: string[] = [];
    const markedBeforeShown: boolean[] = [];
    const chat = {
      async create(_agent: string, _project: string, _alias: unknown, _channel: unknown, owner: { agentId: string; workspaceID: string }) {
        const session = { id: randomUUID(), upstreamID: 'synthetic-upstream-' + created.length, agent: 'inspector', alias: 'synthetic',
          project: 'default', createdAt: 1, knowledgeDisabled: 0 } as const;
        store.createSession(session, undefined, owner);
        assert.equal(store.unattendedConversation(session.id), false);
        created.push(session.id);
        return session;
      },
      async runAgentInstruction(_session: unknown, _text: string, _policy: unknown, lease: AgentTaskExecution) {
        lease.start();
        return { state: 'succeeded' };
      },
    } as unknown as ChatService;
    const workflows = { libraryEntries: () => [] } as unknown as WorkflowService;
    const runner = new AgentTaskRunner(store, { redact: value => value, remoteMcp: undefined }, chat, workflows,
      session => { markedBeforeShown.push(store.unattendedConversation(session.id)); });
    const lease = () => ({ id: randomUUID(), signal: new AbortController().signal, start: () => {} });
    await runner.runScheduledInstruction('main', 'Summarize the synthetic schedule.', lease());
    const event = await runner.runAgentTask({ assistantId: 'main', capabilities: { skills: [], mcp: [], knowledge: [] },
      instruction: 'Summarize the synthetic event.', input: { subject: 'Synthetic untrusted event' },
      origin: { kind: 'plugin', id: 'fixture-event' }, approvedEffects: [] }, lease());
    assert.equal(created.length, 2);
    assert.equal(event.sessionId, created[1]);
    assert.deepEqual(markedBeforeShown, [true, true]);
    for (const id of created) {
      assert.equal(store.unattendedConversation(id), true, id);
      assert.equal(store.agentTaskConversation(id), undefined, id);
    }
    // A Workflow task keeps its input for the conversation view on top of the same marker.
    store.beginAgentTaskConversation(created[1], 'plugin:fixture-event', 'synthetic-workflow', { synthetic: true });
    assert.deepEqual(store.agentTaskConversation(created[1]), { workflow: 'synthetic-workflow', input: { synthetic: true }, run: null });
    // The owner's own conversation stays attended.
    const own = randomUUID();
    store.createSession({ id: own, upstreamID: 'synthetic-own', agent: 'inspector', alias: 'synthetic', project: 'default', createdAt: 1,
      knowledgeDisabled: 0 }, undefined, { agentId: 'main', workspaceID: workspace });
    assert.equal(store.unattendedConversation(own), false);
  } finally { store.close(); rmSync(dir, { recursive: true }); }
});

test('migration copies the legacy BI definitions and history without changing their source database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-scheduled-migration-'));
  try {
    const path = join(dir, 'telegram.sqlite');
    using source = new DatabaseSync(path);
    source.exec(`CREATE TABLE bi_schedules(id,zone,time,state,since,payload);
      CREATE TABLE bi_occurrences(schedule,wall,zone,utc,job,state);
      INSERT INTO bi_schedules VALUES ('synthetic','UTC','09:00','paused',100,'{"kind":"bi"}');
      INSERT INTO bi_occurrences VALUES ('synthetic','2026-11-27T09:00','UTC',100,'old-run','awaiting_review');`);
    using destination = new DatabaseSync(':memory:');
    migrateScheduledTasks(destination, join(dir, 'web.sqlite'));
    migrateScheduledTasks(destination, join(dir, 'web.sqlite'));
    const schedules = 'SELECT id,zone,time,state,since,payload FROM ';
    const runs = 'SELECT schedule,wall,zone,utc,job,state FROM ';
    assert.deepEqual(destination.prepare(schedules + 'scheduled_bi_legacy').all(), source.prepare(schedules + 'bi_schedules').all());
    assert.deepEqual(destination.prepare(runs + 'scheduled_bi_legacy_occurrences').all(), source.prepare(runs + 'bi_occurrences').all());
  } finally { rmSync(dir, { recursive: true }); }
});

test('plugin task options list knowledge bases by title and keep their IDs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-task-knowledge-'));
  const store = new WebStore(join(dir, 'web.sqlite'));
  try {
    const workspace = store.defaultWorkspace('main')!;
    store.executionKnowledgeReads = (agent, selected) => {
      assert.deepEqual([agent, selected], ['main', workspace]);
      return ['bi-work-synthetic', 'untitled-synthetic'];
    };
    const knowledge = { overview: () => [{ id: 'bi-work-synthetic', title: 'Synthetic Market Intel' }, { id: 'untitled-synthetic', title: '' }] };
    const runner = new AgentTaskRunner(store, { redact: (value: string) => value.replace('Synthetic ', ''), remoteMcp: undefined,
      knowledge } as unknown as ConstructorParameters<typeof AgentTaskRunner>[1], {} as ChatService,
    { libraryEntries: () => [] } as unknown as WorkflowService, () => {});
    // The title is redacted like every other label; a base without a title falls back to its ID.
    assert.deepEqual(runner.options('main').knowledge, [
      { id: 'bi-work-synthetic', name: 'Market Intel' }, { id: 'untitled-synthetic', name: 'untitled-synthetic' }]);
    store.saveKnowledgeSettings('', false);
    assert.deepEqual(runner.options('main').knowledge, []);
  } finally { store.close(); rmSync(dir, { recursive: true }); }
});

test('Workflow schedules list installed Workflows and save parameters without an assistant', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-workflow-schedule-'));
  const store = new WebStore(join(dir, 'web.sqlite'));
  try {
    const clock = () => at('2026-12-01T10:00:00Z');
    const values = { count: 2, enabled: true };
    const workflow = 'synthetic/report@1.0.0';
    const workflows = {
      libraryEntries: () => [{ id: workflow, title: 'Synthetic report', state: 'installed' }, { id: 'synthetic/draft@1.0.0', state: 'draft' }],
      validateScheduledInputs: (id: string, input: unknown) => { assert.equal(id, workflow); assert.deepEqual(input, values); },
    } as unknown as WorkflowService;
    const runner = { assistants: () => [] } as unknown as AgentTaskRunner;
    const scheduled = new ScheduledTasks(store, new Dispatcher(store.workItems, clock), runner, {} as ChatService,
      workflows, () => 'synthetic-model', text => text, clock);
    assert.deepEqual(scheduled.options(), { assistants: [], workflows: [{ id: workflow, name: 'Synthetic report' }] });
    const rule = { kind: 'once', zone: 'UTC', date: '2026-12-01', time: '10:15' };
    const { id } = scheduled.save({ name: 'Synthetic schedule', type: 'workflow', workflow, input: values, recurrence: rule });
    const [task] = scheduled.status();
    assert.equal(task.id, id);
    assert.equal(task.type, 'workflow');
    assert.deepEqual(task.definition, { type: 'workflow', workflow, input: values, recurrence: rule });
    assert.equal(task.next, at('2026-12-01T10:15:00Z'));
    assert.throws(() => scheduled.save({ name: 'Bad schedule', type: 'agent', instruction: 'Check a report.', recurrence: rule }),
      { detail: { code: 'scheduled-task-invalid', text: '請檢查工作、執行時間和日期。若只執行一次，請選擇未來的時間。' } });
  } finally { store.close(); rmSync(dir, { recursive: true }); }
});

test('old stored schedule definitions preserve timing and take the current execution shape', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-legacy-schedule-'));
  const file = join(dir, 'web.sqlite');
  const store = new WebStore(file);
  try {
    const recurrence = { zone: 'UTC', kind: 'interval', hours: 2 };
    const shared = { assistantId: 'main', recurrence, approvedEffects: [], capabilities: { skills: ['obsolete'], mcp: [], knowledge: [] } };
    const workflow = 'synthetic/legacy@1.0.0';
    const input = { enabled: false };
    const workflowId = randomUUID();
    const legacyAssistantId = 'synthetic-assistant';
    {
      using db = new DatabaseSync(file);
      const insert = db.prepare('INSERT INTO scheduled_agent_tasks VALUES (?,?,?,?,?,?,?)');
      insert.run('agent', 'Legacy assistant', JSON.stringify({ ...shared, instruction: 'Check a report.' }), 'active', 10, 20, 7);
      insert.run(workflowId, 'Legacy Workflow', JSON.stringify({ ...shared, assistantId: legacyAssistantId, workflow, input }), 'paused', 15, 25, 2);
    }
    const schedules = store.scheduledTasks();
    assert.deepEqual(schedules.get('agent'), { id: 'agent', name: 'Legacy assistant', state: 'active', anchor: 10, nextCheck: 20, revision: 7,
      definition: { type: 'agent', assistantId: 'main', instruction: 'Check a report.', recurrence } });
    const definition = { type: 'workflow', workflow, input, recurrence, legacyAssistantId };
    assert.deepEqual(schedules.get(workflowId), { id: workflowId, name: 'Legacy Workflow', state: 'paused', anchor: 15, nextCheck: 25, revision: 2,
      definition });
    const clock = () => at('2026-12-01T10:00:00Z');
    const workflows = { validateScheduledInputs: () => {} } as unknown as WorkflowService;
    const scheduled = new ScheduledTasks(store, new Dispatcher(store.workItems, clock), {} as AgentTaskRunner,
      {} as ChatService, workflows, () => 'synthetic-model', text => text, clock);
    scheduled.save({ id: workflowId, revision: 2, name: 'Renamed Workflow', type: 'workflow', workflow, input, recurrence });
    assert.deepEqual(schedules.get(workflowId), { id: workflowId, name: 'Renamed Workflow', state: 'paused', anchor: 15, nextCheck: 25, revision: 2,
      definition });
  } finally { store.close(); rmSync(dir, { recursive: true }); }
});

test('both locales name the schedule actions and the combined run history', async () => {
  const expected = { en: ['Run a Workflow', 'Assign to an assistant', 'Run history'], 'zh-TW': ['執行工作流程', '交給智能體', '執行紀錄'] };
  for (const locale of ['en', 'zh-TW']) {
    const { default: text } = await import(`../../apps/web/src/i18n/${locale}.js`) as { default: Record<string, string> };
    assert.deepEqual([text['scheduledTasks.run-workflow'], text['scheduledTasks.assign-agent'], text['jobs.run-history']],
      expected[locale as keyof typeof expected]);
  }
});

test('an archived project pauses its schedules without changing them and resumes after restore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-archived-schedule-'));
  const file = join(dir, 'web.sqlite');
  const store = new WebStore(file);
  try {
    const assistant = 'synthetic-archived-project';
    store.createAgent(store.agentCreation(assistant, { name: 'Synthetic archived project' }, () => {}));
    const recurrence = { kind: 'interval', hours: 1, zone: 'UTC' };
    {
      using db = new DatabaseSync(file);
      db.prepare('INSERT INTO scheduled_agent_tasks VALUES (?,?,?,?,?,?,?)').run('hourly', 'Synthetic hourly check',
        JSON.stringify({ type: 'agent', assistantId: assistant, instruction: 'Check the synthetic report.', recurrence }), 'active',
        at('2026-12-01T09:00:00Z'), at('2026-12-01T09:00:00Z'), 1);
    }
    let now = at('2026-12-01T10:00:30Z');
    const scheduled = new ScheduledTasks(store, new Dispatcher(store.workItems, () => now), {} as AgentTaskRunner, {} as ChatService,
      {} as WorkflowService, () => 'synthetic-model', text => text, () => now);
    const queued = () => {
      using db = new DatabaseSync(file);
      return Number(db.prepare("SELECT COUNT(*) AS count FROM agent_work_items WHERE source='schedule'").get()?.count);
    };
    const before = store.scheduledTasks().get('hourly')!;
    store.updateAgent(assistant, 1, null, 'available');
    scheduled.tick();
    assert.equal(queued(), 0);
    const paused = store.scheduledTasks().get('hourly')!;
    assert.deepEqual({ ...paused, nextCheck: before.nextCheck }, before, 'archiving leaves the schedule itself unchanged');
    assert.equal(paused.nextCheck, at('2026-12-01T10:01:00Z'));
    store.restoreAgent(assistant, 2);
    scheduled.tick();
    assert.equal(queued(), 0, 'the occurrence missed while archived does not fire');
    now = at('2026-12-01T11:00:30Z');
    scheduled.tick();
    assert.equal(queued(), 1);
  } finally { store.close(); rmSync(dir, { recursive: true }); }
});
