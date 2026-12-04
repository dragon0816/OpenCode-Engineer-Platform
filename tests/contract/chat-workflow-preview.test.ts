import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { workflowPreviewTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { webAPI } from '../e2e/web-api.ts';
import { projectSessionTransport } from '../fixtures/project-session-runtime.ts';

test('revised Workflow offers a typed chat preview and keeps its success or reason for failure in the conversation', async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'chat-preview-'));
  const alias = 'synthetic-preview-model';
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  let build = '';
  let workflowId = '';
  const model = projectSessionTransport({ root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    toolTickets, redact: (text: string) => text,
    endpoint: { prewarm: async () => {}, request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime, join(root, 'transcript.json'), async (text, tools, invoke, guidance) => {
    if (text.includes('幫我試跑')) {
      assert.ok(tools.includes(workflowPreviewTool));
      assert.match(guidance, /edit and submit the inline form/);
      const offer = await invoke(workflowPreviewTool, { id: workflowId, parameters: { value: 'BIRCH-2', unknown: true } });
      assert.equal((offer as { kind: string }).kind, 'workflow_form');
      return '請按試跑。';
    }
    if (text.includes('Explain the preview')) {
      assert.match(text, /Recent owner Workflow test runs/);
      assert.match(text, /BIRCH-2/);
      assert.match(text, /workflow-check-failed/);
      return 'The revised Workflow produced BIRCH-2 when the input was filled.';
    }
    const revise = text.includes('Revise');
    if (!revise) {
      const draft = await invoke('oep_build_write', { kind: 'workflow', name: 'test-record', path: 'workflow.json', content: '{}' });
      ({ build, workflowId } = draft as { build: string; workflowId: string });
    }
    const definition = {
      kind: 'workflow', metadata: { identity: workflowId, title: 'Synthetic record' }, description: 'Record a synthetic inspection value.',
      parameters: [{ name: 'value', label: 'Value', kind: 'text', default: '' }],
      steps: [{ capability: targets.value, inputs: { value: { source: 'run', path: ['value'] } } },
        { capability: targets.write, inputs: { name: { source: 'fixed', value: revise ? 'revision.txt' : 'original.txt' },
          content: { source: 'fixed', value: 'Synthetic text' } } }],
      outputs: { value: { source: 'step', step_index: 0 } },
      checks: [{ check_id: 'value-provided', step_index: 0, kind: 'data_nonempty' }],
    };
    await invoke('oep_build_write', { build, path: 'workflow.json', content: JSON.stringify(definition) });
    assert.equal((await invoke('oep_build_check', { build }) as { result: string }).result, 'pass');
    const parameters = { value: revise ? 'BIRCH-2' : 'ALDER-1' };
    assert.equal((await invoke('oep_build_trial', { build, case: 'provided value', parameters }) as { result: string }).result, 'pass');
    return 'The draft passed its trial.';
  });

  const app = await startAdapter(root, model, () => {}, true);
  try {
    const api = await webAPI(app.pairURL());
    const json = async (response: Response, status = 200) => {
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    };
    const { id } = await json(await api.post('/api/sessions', {}), 201);
    const route = '/api/sessions/' + id;
    const read = () => api.get(route + '/state').then(response => json(response));
    const send = async (text: string) => {
      const turn = randomUUID();
      await json(await api.post(route + '/turns', { id: turn, text, attachments: [], workbook: false }), 202);
      return until(async () => {
        const state = await read();
        const run = state.runs.find((item: { id: string }) => item.id === turn);
        if (run?.state === 'failed') assert.fail(JSON.stringify(run));
        if (run?.state === 'verified') return state;
      }, 30_000);
    };
    const buildOffers = (state: Awaited<ReturnType<typeof read>>) => state.messages.flatMap((item: { tools?: { buildResult?: unknown }[] }) =>
      (item.tools ?? []).map(tool => tool.buildResult).filter(Boolean));
    const before = buildOffers(await send('Build a Workflow. Value ALDER-1.'));
    assert.deepEqual(before.at(-1).workflow.prefill, { value: 'ALDER-1' });
    const after = buildOffers(await send('Revise the Workflow. Value BIRCH-2.'));
    assert.equal(after.length, 1, 'the superseded build has no test action');
    const { id: workflow, mode, digest, prefill } = after[0].workflow;
    assert.equal(mode, 'preview');
    assert.notEqual(digest, before.at(-1).workflow.digest);
    assert.deepEqual(prefill, { value: 'BIRCH-2' });

    const requested = await send('幫我試跑這個 workflow');
    const offer = requested.messages.flatMap((item: { tools?: { name: string }[] }) => item.tools ?? [])
      .find((tool: { name: string }) => tool.name === workflowPreviewTool);
    assert.equal(offer.workflow.mode, 'preview');
    assert.deepEqual(offer.workflow.prefill, prefill);

    const start = (parameters: object, version = digest) =>
      api.post(route + '/workflow-preview', { action: 'start', id: workflow, digest: version, parameters });
    assert.equal((await json(await start(prefill, before.at(-1).workflow.digest), 409)).errorDetail.code, 'workflow-preview-changed');
    const getResult = (state: Awaited<ReturnType<typeof read>>, id: string) => state.messages.find((item: { id: string }) => item.id === id)?.workflowPreview;
    const wait = (id: string) => until(async () => {
      const result = getResult(await read(), id);
      return result && result.status !== 'running' ? result : undefined;
    }, 20_000);
    const success = (await json(await start(prefill), 202)).id;
    const result = await wait(success);
    assert.equal(result.status, 'succeeded');
    assert.equal(result.mode, 'preview');
    assert.deepEqual(result.outputs, prefill);
    assert.deepEqual(result.steps.map((step: { state: string }) => step.state), ['succeeded', 'planned']);
    assert.equal(existsSync(join(root, 'workflow-output', success, 'revision.txt')), false);
    assert.equal((await api.get(`${route}/workflow-preview/${success}/revision.txt`)).status, 404, 'a planned write is not an output file');
    assert.equal(result.canApprove, true);
    const { id: other } = await json(await api.post('/api/sessions', {}), 201);
    assert.equal((await api.post(`/api/sessions/${other}/workflow-preview`, { action: 'approve', run: success })).status, 404);
    const approved = await json(await api.post(route + '/workflow-preview', { action: 'approve', run: success }));
    assert.equal(approved.approved, true);

    const failure = (await json(await start({}), 202)).id;
    const failed = await wait(failure);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.issue.code, 'workflow-check-failed');
    assert.match(failed.issue.text, /輸出未通過檢查/);
    assert.equal(failed.canApprove, false);
    const transcript = await send('Explain the preview');
    assert.deepEqual(getResult(transcript, failure), failed);
    assert.deepEqual(getResult(transcript, success), { ...result, canApprove: false });
    assert.equal((await json(await api.get(`/api/sessions/${other}/state`))).messages.some((item: { workflowPreview?: unknown }) =>
      item.workflowPreview), false);

    const checkpointWorkflow = 'synthetic/preview-input@1.0.0';
    const fixed = (value: unknown) => ({ source: 'fixed', value });
    const checkpointDefinition = { kind: 'workflow', metadata: { identity: checkpointWorkflow }, description: 'Request a sample value.',
      steps: [{ capability: targets.checkpoint, inputs: { prompt: fixed('Sample input'),
        fields: fixed([{ name: 'count', label: 'Sample count', kind: 'integer', required: true }]) } }] };
    const checkpointDraft = await json(await api.bytes('/api/capabilities/workflows/draft', 'sample.json',
      new TextEncoder().encode(JSON.stringify(checkpointDefinition))));
    const paused = (await json(await api.post(route + '/workflow-preview', { action: 'start', id: checkpointWorkflow,
      digest: checkpointDraft.digest, parameters: {} }), 202)).id;
    const waiting = await wait(paused);
    assert.equal(waiting.status, 'awaiting-input');
    assert.equal(waiting.checkpoint.fields[0].kind, 'integer');
    await json(await api.post(route + '/workflow-preview', { action: 'resume', run: paused, prompt: waiting.checkpoint.id,
      parameters: { count: 3 } }), 202);
    const resumed = await wait(paused);
    assert.equal(resumed.status, 'succeeded');
    assert.deepEqual(resumed.outputs, { count: 3 });
  } finally {
    try { await app.close(); await broker.close(); toolTickets.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});
