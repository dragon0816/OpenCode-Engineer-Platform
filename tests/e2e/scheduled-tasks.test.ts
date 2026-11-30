import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { browserTool, writeFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { WebEdge } from '../../apps/launcher/src/web-edge.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall } from './synthetic-completion.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

test('runs a scheduled assistant in a linked conversation with the browser and gates an unapproved file write', { timeout: 90_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'scheduled-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const alias = 'synthetic-scheduler';
  const instruction = 'Write the synthetic report for this scheduled task.';
  const hour = 3_600_000;
  const anchor = (Math.floor(Date.now() / hour) - 3) * hour;
  let now = anchor;
  let wrote = 0;
  const url = 'https://example.org/synthetic-schedule';
  const browserSessions: string[] = [];
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    if (String(target).endsWith('/model/info')) return Response.json({ data: [{ model_name: alias }] });
    assert.equal(init?.method, 'POST');
    const payload = String(init.body);
    if (payload.includes('Reply with exactly OEP-READY.')) {
      return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    }
    const request = JSON.parse(payload) as WireRequest;
    assert.ok(request.messages.some(({ role, content }) => role === 'user' && String(content).includes(instruction)));
    const results = request.messages.filter(({ role }) => role === 'tool');
    const result = results.at(-1);
    assert.ok(request.tools?.some(tool => tool.function?.name === browserTool));
    if (!result) return completion(request.model, toolCall(0, 'fixture-browse', browserTool, { action: 'open', url }), 'tool_calls');
    if (results.length === 1) assert.match(JSON.stringify(result.content), /Synthetic scheduled page/);
    if (results.length > 1) {
      assert.match(JSON.stringify(result.content), /synthetic-report\.txt/);
      wrote++;
      return completion(request.model, [{ content: 'The synthetic report is ready.' }], 'stop');
    }
    assert.ok(request.tools?.some(tool => tool.function?.name === writeFileTool));
    return completion(request.model, toolCall(0, 'fixture-write', writeFileTool, {
      name: 'synthetic-report.txt', content: 'Synthetic scheduled result.',
    }), 'tool_calls');
  };
  const webEdge = new WebEdge({ profile: join(root, 'edge') });
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', key: randomUUID(), alias,
    fetch: synthetic, isolatedJob: true, webEdge }, profile);
  try {
    assert.ok(runtime.agentBrowser);
    runtime.agentBrowser.act = async (session, call, signal, authorize) => {
      signal.throwIfAborted();
      authorize();
      assert.deepEqual(call, { action: 'open', url });
      browserSessions.push(session);
      return { title: 'Synthetic scheduled page', url, excerpt: 'Synthetic evidence.' };
    };
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { agentScheduleClock: () => now });
    try {
      const api = await webAPI(app.pairURL());
      const endpoint = '/api/jobs/agent-tasks';
      const json = async (response: Response, expected = 200) => {
        const body = await response.json();
        assert.equal(response.status, expected, JSON.stringify(body));
        return body;
      };
      const task = { name: 'Synthetic report', assistantId: 'main', instruction, capabilities: { skills: ['agent-browser'], mcp: [], knowledge: [] },
        recurrence: { kind: 'interval', hours: 1, zone: 'UTC' } };
      const post = (action: string, data: object) => api.post(endpoint, { action, ...data });
      const plan = await json(await post('preview', task));
      assert.equal(plan.required, true);
      assert.ok(plan.effects.some(({ id }: { id: string }) => id === 'files'));
      // Saving approves every listed action (DECISIONS 2026-11-30, 1.0.23 gates); an explicit empty list still asks the
      // owner during the run, which the next steps use.
      assert.equal((await json(await post('save', { ...task, approvedEffects: ['unknown-effect'] }), 422)).errorDetail.code, 'scheduled-task-invalid');
      const { id } = await json(await post('save', { ...task, approvedEffects: [] }));
      const { agentTasks: [row] } = await json(await api.get('/api/jobs'));
      assert.equal(row.id, id);
      assert.equal(row.next, anchor + hour);
      const edit = { ...task, id, revision: row.revision };
      assert.equal((await json(await post('preview', { ...edit, name: 'Renamed synthetic report' }))).required, false);
      assert.equal((await json(await post('preview', { ...edit, instruction: 'A changed synthetic task.' }))).required, true);

      now = anchor + hour;
      const history = async (signal?: AbortSignal) => (await json(await api.get(endpoint + '/history/' + id, signal))).history;
      const pending = await until(async signal => (await history(signal)).find((run: { review?: unknown }) => run.review), 30_000);
      assert.equal(pending.state, 'awaiting_approval');
      assert.equal(pending.review.effect.kind, 'files');
      assert.equal(wrote, 0);
      assert.ok(pending.sessionId);
      assert.deepEqual(browserSessions, [pending.sessionId]);

      now = anchor + 2 * hour;
      const skipped = await until(async signal => (await history(signal)).find((run: { state: string }) => run.state === 'missed'), 10_000);
      assert.equal(skipped.reason.code, 'scheduled-run-occupied');
      await json(await post('review', { id: pending.review.id, decision: true }));
      const done = await until(async signal => (await history(signal)).find((run: { state: string }) => run.state === 'succeeded'), 30_000);
      assert.equal(done.id, pending.id);
      assert.equal(done.sessionId, pending.sessionId);
      assert.equal(wrote, 1);
      assert.equal(typeof done.startedAt, 'number');
      assert.equal(typeof done.finishedAt, 'number');
      const chat = await json(await api.get(`/api/agents/${done.assistantId}/workspaces/${done.workspaceId}/sessions/${done.sessionId}/state`));
      assert.ok(chat.messages.some(({ role, text }: { role: string; text: string }) => role === 'user' && text === instruction));
      assert.ok(chat.messages.some(({ role, text }: { role: string; text: string }) => role === 'assistant' &&
        text === 'The synthetic report is ready.'));
      await json(await post('state', { id, state: 'paused' }));
      assert.equal((await json(await api.get('/api/jobs'))).agentTasks[0].state, 'paused');
      await json(await post('state', { id, state: 'active' }));
      assert.equal((await json(await api.get('/api/jobs'))).agentTasks[0].state, 'active');

      const workflow = 'synthetic/scheduled-report@1.0.0';
      const fixed = (value: unknown) => ({ source: 'fixed', value });
      const definition = { metadata: { identity: workflow }, description: 'Record a synthetic value after review.',
        parameters: [{ name: 'value', kind: 'text', label: 'Value', required: true }],
        steps: [
          { capability: targets.checkpoint, inputs: { prompt: fixed('Check the value'),
            fields: fixed([{ name: 'ok', kind: 'boolean', label: 'Record value', required: true }]) } },
          { capability: targets.write, when: { source: 'step', step_index: 0, path: ['ok'] },
            inputs: { name: fixed('measurement.txt'), content: { source: 'run', path: ['value'] } } },
        ],
        outputs: { value: { source: 'run', path: ['value'] } },
      };
      const workflowPath = '/api/capabilities/workflows/';
      await json(await api.bytes(workflowPath + 'draft', 'workflow.json', new TextEncoder().encode(JSON.stringify(definition))));
      const runWorkflow = async (operation: string, args: object = {}) => json(await api.post(workflowPath + operation, { id: workflow, ...args }));
      const workflowState = async (run: string, expected: string) => until(async () => {
        const job = await runWorkflow('status', { run });
        if (job.status === 'failed') assert.fail(JSON.stringify(job));
        return job.status === expected ? job : undefined;
      }, 15_000);
      const trial = await runWorkflow('preview', { parameters: { value: 'Trial value' } });
      const checkpoint = await workflowState(trial.id, 'awaiting-input');
      await runWorkflow('resume', { run: trial.id, prompt: checkpoint.checkpoint.id, parameters: { ok: true } });
      await workflowState(trial.id, 'succeeded');
      await runWorkflow('approve', { preview: trial.id });
      await runWorkflow('enable', { assistant: 'main', enabled: true });
      const due = new Date(now + 60_000).toISOString();
      const workflowTask = { name: 'Synthetic approved Workflow', assistantId: 'main', capabilities: task.capabilities, workflow,
        input: { value: 'Scheduled value' }, recurrence: { kind: 'once', zone: 'UTC', date: due.slice(0, 10), time: due.slice(11, 16) } };
      const workflowPlan = await json(await post('preview', workflowTask));
      assert.equal(workflowPlan.effects.length, 1);
      assert.equal(workflowPlan.effects[0].kind, 'workflow');
      const { id: workflowTaskId } = await json(await post('save', { ...workflowTask, token: workflowPlan.token,
        approvedEffects: [workflowPlan.effects[0].id] }));
      now += 60_000;
      const awaitWorkflow = (state: string) => until(async signal => {
        const { history: entries } = await json(await api.get(endpoint + '/history/' + workflowTaskId, signal));
        if (entries[0]?.state === 'failed') assert.fail(JSON.stringify(entries[0]));
        return entries.find((entry: { state: string }) => entry.state === state);
      }, 15_000);
      const paused = await awaitWorkflow('awaiting_input');
      const scheduledCheckpoint = await workflowState(paused.workflowRunId, 'awaiting-input');
      await runWorkflow('resume', { run: paused.workflowRunId, prompt: scheduledCheckpoint.checkpoint.id,
        parameters: { ok: true }, fromChat: true });
      const completed = await awaitWorkflow('succeeded');
      assert.equal(readFileSync(join(root, 'workflow-output', paused.workflowRunId, 'measurement.txt'), 'utf8'), 'Scheduled value');
      const workflowChat = await json(await api.get(`/api/agents/main/workspaces/${completed.workspaceId}/sessions/${completed.sessionId}/state`));
      assert.match(workflowChat.messages.find(({ role }: { role: string }) => role === 'assistant').text, /Scheduled value/);
      assert.equal(workflowChat.messages.find(({ role }: { role: string }) => role === 'assistant').tools[0].workflow.run,
        paused.workflowRunId);
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
