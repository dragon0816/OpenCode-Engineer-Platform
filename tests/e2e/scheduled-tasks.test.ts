import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { browserTool, writeFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { WebEdge } from '../../apps/launcher/src/web-edge.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { inLocales, labelInLocale } from './gui-locales.ts';
import { completion, toolCall } from './synthetic-completion.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

test('runs both schedule types and a saved legacy schedule and shows bilingual history and a Workflow checkpoint', { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'scheduled-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const alias = 'synthetic-scheduler';
  const instruction = 'Write the synthetic report for this scheduled task.';
  const hour = 3_600_000;
  const anchor = (Math.floor(Date.now() / hour) - 3) * hour;
  let now = anchor;
  let wrote = 0;
  let turns = 0;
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
    if (!result) {
      turns++;
      return completion(request.model, toolCall(0, 'fixture-browse', browserTool, { action: 'open', url }), 'tool_calls');
    }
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
  const task = { name: 'Synthetic report', type: 'agent', assistantId: 'main', instruction,
    recurrence: { kind: 'interval', hours: 1, zone: 'UTC' } };
  const legacyId = randomUUID();
  const file = join(root, 'web.sqlite');
  new WebStore(file).close();
  {
    using legacy = new DatabaseSync(file);
    const { assistantId, recurrence } = task;
    const definition = { assistantId, instruction, recurrence, capabilities: { skills: ['removed-skill'], mcp: [], knowledge: [] }, approvedEffects: [] };
    legacy.prepare('INSERT INTO scheduled_agent_tasks VALUES (?,?,?,?,?,?,?)')
      .run(legacyId, 'Legacy synthetic report', JSON.stringify(definition), 'active', anchor + hour, anchor, 7);
  }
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
      const post = (action: string, data: object) => api.post(endpoint, { action, ...data });
      const { id } = await json(await post('save', task));
      const schedules = async () => (await json(await api.get('/api/jobs'))).agentTasks;
      const row = async (key: string) => (await schedules()).find((schedule: { id: string }) => schedule.id === key);
      const history = async (key: string, signal?: AbortSignal) => (await json(await api.get(endpoint + '/history/' + key, signal))).history;
      const waitForRun = (key: string, state: string) => until(async signal => {
        const entries = await history(key, signal);
        if (entries[0]?.state === 'failed') assert.fail(JSON.stringify(entries[0]));
        return entries.find((entry: { state: string }) => entry.state === state);
      }, 30_000);
      assert.equal((await row(id)).next, anchor + hour);
      assert.equal((await row(legacyId)).next, anchor + 2 * hour);
      assert.equal((await row(legacyId)).revision, 7);
      assert.deepEqual(await history(id), []);
      now = anchor + hour;
      const done = await waitForRun(id, 'succeeded');
      assert.equal(done.dueAt, now);
      assert.ok(done.sessionId);
      assert.deepEqual(browserSessions, [done.sessionId]);
      assert.equal(wrote, 1);
      assert.equal(typeof done.startedAt, 'number');
      assert.equal(typeof done.finishedAt, 'number');
      const chat = await json(await api.get(`/api/agents/${done.assistantId}/workspaces/${done.workspaceId}/sessions/${done.sessionId}/state`));
      assert.ok(chat.messages.some(({ role, text }: { role: string; text: string }) => role === 'user' && text === instruction));
      assert.ok(chat.messages.some(({ role, text }: { role: string; text: string }) => role === 'assistant' &&
        text === 'The synthetic report is ready.'));
      await json(await post('state', { id, state: 'paused' }));
      assert.equal((await row(id)).state, 'paused');
      assert.deepEqual(await history(legacyId), []);
      now = anchor + 2 * hour;
      const old = await waitForRun(legacyId, 'succeeded');
      assert.equal(old.dueAt, now);
      assert.deepEqual(browserSessions, [done.sessionId, old.sessionId]);
      assert.equal(wrote, 2);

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
      const due = new Date(now + 60_000).toISOString();
      const workflowName = 'Synthetic approved Workflow';
      const page = await chromium(join(root, 'web'));
      try {
        const toolbar = '#jobs-content > .knowledge-pager';
        const form = '#file-preview .feature-preview:not([hidden]) form';
        const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
        const fill = (selector: string, value: string) => page.evaluate(`(() => {
          const control = document.querySelector(${JSON.stringify(selector)});
          control.value = ${JSON.stringify(value)};
          control.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready("document.querySelector('#new-project')?.disabled === false && document.querySelector('#open-jobs')?.checkVisibility()");
        await click('#open-jobs');
        await page.ready(`document.querySelector('${toolbar} > button')`);
        await click(toolbar + ' > button:first-child');
        await page.ready(`document.querySelector('${form} [name=type]')`);
        await inLocales(page, async locale => {
          assert.deepEqual(await page.evaluate(`Array.from(document.querySelector('${form} [name=type]').options, item => item.text)`),
            ['執行工作流程', '交給智能體'].map(label => labelInLocale(label, locale)));
          await fill(form + ' [name=type]', 'agent');
          assert.ok(await page.evaluate(`document.querySelector('${form} [name=assistantId]')`));
          assert.equal(await page.evaluate(`document.querySelectorAll('${form} input[type=checkbox]:not([hidden] *)').length`), 0);
          await fill(form + ' [name=type]', 'workflow');
          assert.equal(await page.evaluate(`document.querySelector('${form} [name=assistantId]')`), null);
        });
        await fill(form + ' [name=workflow]', workflow);
        await page.ready(`document.querySelector('${form} [data-workflow-field=value]')`);
        await fill(form + ' [data-workflow-field=value]', 'Scheduled value');
        await fill(form + ' [name=name]', workflowName);
        await fill(form + ' [name=recurrence]', 'once');
        await fill(form + ' [name=zone]', 'UTC');
        await fill(form + ' input[type=date]', due.slice(0, 10));
        await fill(form + ' input[type=time]', due.slice(11, 16));
        await click(form + ' .plugin-actions button');
        await page.ready(`!document.querySelector('${form}')`);

        const scheduled = (await schedules()).find((entry: { name: string }) => entry.name === workflowName);
        assert.equal(scheduled.next, Date.parse(due));
        assert.deepEqual(scheduled.definition, { type: 'workflow', workflow, input: { value: 'Scheduled value' },
          recurrence: { kind: 'once', date: due.slice(0, 10), time: due.slice(11, 16), zone: 'UTC' } });
        assert.deepEqual(await history(scheduled.id), []);
        now += 60_000;

        const paused = await waitForRun(scheduled.id, 'awaiting_input');
        assert.equal(paused.dueAt, now);
        assert.equal(paused.startedAt, now);
        assert.equal(paused.sessionId, null);
        const attention = (await json(await api.get('/api/attention'))).items.filter((item: { subject: string }) => item.subject === workflowName);
        assert.deepEqual(attention.map(({ kind }: { kind: string }) => kind), ['scheduled-approval']);

        await click(toolbar + ' > button:nth-child(2)');
        const panel = '#file-preview .feature-preview:not([hidden])';
        await page.ready(`document.querySelector('${panel}').textContent.includes('${workflowName}')`);
        await inLocales(page, async locale => {
          const heading = labelInLocale('執行紀錄', locale);
          assert.equal(await page.evaluate(`document.querySelector('${panel} > h2').textContent`), heading);
        });
        const checkpointButton = labelInLocale('開啟工作流程檢查點', await page.evaluate('document.documentElement.lang'));
        await page.evaluate(`Array.from(document.querySelectorAll('${panel} button')).find(item => item.textContent === ${JSON.stringify(checkpointButton)}).click()`);
        await page.ready(`document.querySelector('${panel} [data-workflow-field=ok]')`);
        await fill(panel + ' [data-workflow-field=ok]', 'true');
        await click(panel + ' [data-workflow-action=resume]');
        const completed = await waitForRun(scheduled.id, 'succeeded');
        assert.equal(completed.workflowRunId, paused.workflowRunId);
        assert.equal(completed.sessionId, null);
        assert.equal(turns, 2);
        assert.equal(readFileSync(join(root, 'workflow-output', paused.workflowRunId, 'measurement.txt'), 'utf8'), 'Scheduled value');
        assert.equal((await row(scheduled.id)).next, undefined);
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
