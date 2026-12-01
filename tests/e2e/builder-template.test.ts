// Live acceptance A4 on 1.0.34 with the pinned OpenCode and a synthetic model, over three turns of one conversation:
// - turn 1: the model's oep_build_write is cut off at its output limit twice; the second answer says exactly what to do. The
//   model then creates the draft with oep_build_from_template and adapts it with oep_build_patch until the check passes.
// - turn 2: an ordinary reply.
// - turn 3: turn 1 has left the history window (as after a long first turn), yet the mapping attached in turn 1 is still
//   listed with its ID and drives the trial, by ID and by file name.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { BuildStore } from '../../apps/adapter/src/runs/builder/build-store.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { salesWorkbookTarget } from '../../apps/adapter/src/runs/workflow-sales-workbook.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { sse } from '../../scripts/phase0/probe-http.ts';
import { salesSopMapping } from '../fixtures/workflows/sales-sop.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const alias = 'synthetic-template-builder';
const crm = 'https://crm.synthetic.example';
const mappingName = 'owner-map.xlsx';
const cutBytes = 3000;
const guidance = `your call was cut at ${cutBytes} bytes; use oep_build_from_template or append parts ≤ 8 KB`;

/** A tool call cut off at the model's output limit (finish_reason length). */
function truncatedCall(model: string, id: string, name: string, args: string) {
  const frame = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: 'chatcmpl-cut', object: 'chat.completion.chunk',
    created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  return new Response(frame({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }] }, null) +
    frame({}, 'length') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

/** The JSON object of a broker tool result as the model receives it (plain, or as a JSON string). */
function toolJson(text: string): Record<string, unknown> {
  let value: unknown = text;
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth++) {
    try { value = JSON.parse(value); }
    catch { const raw = value as string; value = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); }
  }
  assert.ok(value && typeof value === 'object', 'tool result is JSON');
  // OpenCode wraps a failed tool's result as {error: {type, message: "<the broker's JSON>"}}.
  const inner = (value as { error?: { message?: unknown } }).error?.message;
  return typeof inner === 'string' && inner.trim().startsWith('{') ? toolJson(inner) : value as Record<string, unknown>;
}

const sopActions = [
  { do: 'open', url: crm + '/sales/orders' },
  { do: 'click', target: { label: 'Filters', kind: 'button' } },
  { do: 'fill', target: { label: 'Document Date From', kind: 'field' }, value: '{crm_from}' },
  { do: 'fill', target: { label: 'Document Date To', kind: 'field' }, value: '{crm_to}' },
  { do: 'click_wait_network', target: { label: 'Search', kind: 'button' } },
  { do: 'read_table', table: '#orders-body', header_table: '#orders-header', key_column: 'ID', max_pages: 200, max_rows: 10000,
    save_as: 'sales_orders_all_pages', pagination: { current: { css: 'input.page-current' }, total: { css: '.page-total' },
      next: { label: 'Next page', kind: 'button' } } },
];

test('Main builds a Sales OI draft from the template with patches, is told exactly what to do after a repeated cut-off, ' +
  'and trials it in a later turn with a file attached in the first', { timeout: 400_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'builder-template-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const folder = join(root, 'sales-output');
  const sent: string[] = [];
  let modelFailure: unknown;
  let attachment = '';
  const synthetic: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    const body = String(init?.body);
    if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    try {
      const { model, messages } = JSON.parse(body) as WireRequest;
      const lastUser = messages.findLastIndex(message => message.role === 'user');
      const prompt = JSON.stringify(messages[lastUser].content);
      const results = messages.slice(lastUser + 1).filter(message => message.role === 'tool').map(message => String(message.content));
      const call = (name: string, args: object) => {
        sent.push(name);
        return completion(model, toolCall(0, `template-${sent.length}`, name, args), 'tool_calls');
      };
      const done = (text: string) => completion(model, [{ role: 'assistant', content: text }], 'stop');
      if (prompt.includes('TURN-1')) {
        assert.ok(prompt.includes('Session attachment IDs in submission order: ' + attachment), 'turn 1 names its attachment');
        const big = JSON.stringify({ kind: 'workflow', name: 'sales-oi', path: 'workflow.json', content: 'x'.repeat(20_000) });
        switch (results.length) {
          case 0:
          case 1:
            sent.push('oep_build_write');
            return truncatedCall(model, `cut-${results.length}`, 'oep_build_write', big.slice(0, cutBytes));
          case 2:
            assert.match(String(toolJson(results[0]).message), new RegExp(`cut off at the model output limit after ${cutBytes} bytes`));
            assert.equal(toolJson(results[1]).message, `OEP did not run oep_build_write: ${guidance}`);
            return call('oep_build_from_template', { kind: 'sales-orders', name: 'sales-oi', folder,
              parameters: { date_from: '2026-07-01', date_to: '2027-06-30', usd: 0.92, twd: 0.029 } });
          case 3: {
            const created = toolJson(results[2]);
            assert.deepEqual((created.outline as { steps: { capability: string }[] }).steps.map(step => step.capability),
              [targets.checkpoint, targets.web, salesWorkbookTarget]);
            return call('oep_build_patch', { build: created.build, operations: [
              { op: 'set_step_input', step: 1, input: 'actions', value: { source: 'fixed', value: sopActions } },
              { op: 'set', path: ['web', 'origins'], value: [crm] },
            ] });
          }
          case 4: return call('oep_build_check', { build: toolJson(results[3]).build });
          default: return done('The Sales OI draft passes the check.');
        }
      }
      if (prompt.includes('TURN-2')) return done('Noted.');
      // Turn 3: turn 1 left the history window, but its attachment is still listed for this conversation.
      assert.ok(!messages.some(message => JSON.stringify(message.content).includes('TURN-1')), 'turn 1 is outside the history window');
      assert.ok(prompt.includes('Attachments from earlier messages of this conversation'), 'earlier attachments are listed');
      assert.ok(prompt.includes(`${attachment} · \\"${mappingName}\\"`), 'the listing names the ID and the file name');
      switch (results.length) {
        case 0: return call('oep_build_status', {});
        case 1: {
          const build = ((toolJson(results[0]).builds as { build: string }[])[0]).build;
          return call('oep_build_trial', { build, case: '第一則訊息的對照表', uploads: { mapping: attachment } });
        }
        case 2: return call('oep_build_trial', { build: toolJson(results[1]).build, case: 'by file name', uploads: { mapping: mappingName } });
        case 3: return call('oep_build_trial', { build: toolJson(results[1]).build, case: 'unknown file', uploads: { mapping: 'other.xlsx' } });
        default: return done('Both trials passed.');
      }
    } catch (error) {
      modelFailure ??= error;
      throw error;
    }
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), isolatedJob: true, fetch: synthetic }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {});
    try {
      const api = await webAPI(app.pairURL());
      const json = async (response: Response, status = 200) => {
        const value = await response.json();
        assert.equal(response.status, status, JSON.stringify(value));
        return value;
      };
      // Only the current message goes to the model, like a first turn of many tool calls pushing earlier messages out.
      await json(await api.post('/api/settings/limits', { recentMessages: 0, historyBytes: 262_144 }));
      const { id: session } = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
      await waitForFixtureBroker(runtime.client, join(runtime.root, 'model-work', session));
      const route = '/api/sessions/' + session;
      ({ id: attachment } = await json(await api.bytes(route + '/attachments', mappingName, Uint8Array.from(salesSopMapping())), 201));
      type State = { runs: { id: string; state: string }[]; messages: { tools?: { name: string; output: string }[] }[] };
      const turn = async (text: string, attachments: string[] = []) => {
        const events = new AbortController();
        let state: State | undefined;
        try {
          const stream = await api.get(route + '/events', events.signal);
          const id = randomUUID();
          await json(await api.post(route + '/turns', { id, text, attachments, workbook: false }), 202);
          const deadline = AbortSignal.any([events.signal, AbortSignal.timeout(150_000)]);
          for await (const frame of sse(stream.body!, deadline)) {
            if (JSON.parse(frame).kind !== 'refresh') continue;
            state = await json(await api.get(route + '/state', deadline));
            const run = state!.runs.at(-1);
            if (run?.id === id && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) break;
          }
        } finally { events.abort(); }
        if (modelFailure) throw modelFailure;
        assert.equal(state!.runs.at(-1)?.state, 'verified');
        return state!;
      };
      const cursor = runtime.gatewayCursor();
      await turn(`TURN-1 Build the Sales OI Workflow from the SOP with the attached mapping. Output folder: ${folder}`, [attachment]);
      assert.deepEqual(sent, ['oep_build_write', 'oep_build_write', 'oep_build_from_template', 'oep_build_patch', 'oep_build_check']);
      const calls = runtime.gatewaySince(cursor);
      assert.equal(calls.filter(call => call.issue === 'tool-arguments-rejected').length, 2);
      assert.deepEqual(calls.filter(call => call.error), [], 'No model request failed at the relay');
      await turn('TURN-2 Thanks.');
      const final = await turn('TURN-3 Trial the draft with my mapping.');
      const outputs = final.messages.flatMap(message => message.tools ?? []).map(tool => tool.output);
      const trials = outputs.slice(-3).map(toolJson);
      assert.deepEqual(trials.slice(0, 2).map(trial => [trial.case, trial.result]),
        [['第一則訊息的對照表', 'pass'], ['by file name', 'pass']], JSON.stringify(trials));
      assert.equal(trials[2].error, 'build-attachment-missing');
      assert.match(String(trials[2].message), new RegExp(`Attachments of this conversation: ${attachment} · "${mappingName}"`));

      // The draft is the template with the SOP's actions and the signed-in session.
      const build = String(trials[0].build);
      const draft = JSON.parse(Buffer.from(new BuildStore(root).files(build).get('workflow.json')!).toString('utf8')) as
        { web: { origins: string[] }; steps: { inputs: { actions?: { value: { do: string }[] }; session?: { value: { profile: string } } } }[] };
      assert.deepEqual(draft.web.origins, [crm]);
      assert.deepEqual(draft.steps[1].inputs.actions!.value.map(action => action.do), sopActions.map(action => action.do));
      assert.equal(draft.steps[1].inputs.session!.value.profile, 'signed-in');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
