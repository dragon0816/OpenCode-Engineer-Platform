// SOP plan-then-build (docs/design/PROPOSAL_SOP_PLAN_THEN_BUILD.md) with the pinned OpenCode and a synthetic model:
// - conversation A: turn 1 sends a synthetic SOP and mapping; the model plans and the SOP leaves the fiscal year and the TWD
//   rate open, so they are listed as missing with the model's question. Turn 2: the owner answers by reply and the plan is
//   revised. Turn 3: the owner sends 「照這個計畫建置」 and OEP assembles, checks and trials the draft with the mapping; the
//   chat shows the plan cards (the first superseded) and a passing result card that offers Run.
// - conversation B: the owner says to build directly; the model plans and assembles in the same turn without waiting.
// - conversation C (field report on 1.0.38): a plain request ("build the Sales OI Workflow from this SOP, fiscal year …,
//   output folder …"). The model claims build_directly and assembles in the same turn; OEP answers "waiting", builds nothing
//   and the card keeps its button. 「照這個計畫建置」 in the next message builds it, with zh-TW template labels.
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
import { salesSopDocx, salesSopMapping } from '../fixtures/workflows/sales-sop.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const alias = 'synthetic-plan-builder';
const crm = 'https://crm.synthetic.example';

/** The JSON object of a broker tool result as the model receives it (plain, as a JSON string, or wrapped by OpenCode). */
function toolJson(text: string): Record<string, unknown> {
  let value: unknown = text;
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth++) {
    try { value = JSON.parse(value); }
    catch { const raw = value as string; value = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); }
  }
  assert.ok(value && typeof value === 'object', 'tool result is JSON');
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
const steps = [
  { text: 'Ask the owner to confirm before the CRM search', capability: targets.checkpoint, template_step: 0 },
  { text: 'Open the CRM order list, filter by document date and read every page', capability: targets.web, template_step: 1 },
  { text: 'Map each owner to a department and write the Owner x month EUR workbook', capability: salesWorkbookTarget, template_step: 2 },
];
const operations = [{ op: 'set_step_input', step: 1, input: 'actions', value: { source: 'fixed', value: sopActions } },
  { op: 'set', path: ['web', 'origins'], value: [crm] }];

type Tool = { id: string; name: string; status: string; output: string; buildPlan?: { build: string; revision: number; current: boolean;
  assembled: boolean; buildDirectly: boolean; questions: string[]; parameters: { name: string; value?: unknown; missing: boolean; source?: string }[];
  steps: { text: string; capability: string; templateStep?: number }[]; workflowSteps?: string[] };
  buildResult?: { result: string; stage: string; workflow?: { id: string } } };

test('An SOP becomes a plan with its open questions, the owner edits it by reply, and 「照這個計畫建置」 assembles and trials ' +
  'the draft in one conversation; "build directly" plans and assembles without waiting', { timeout: 500_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'builder-plan-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const sent: string[] = [];
  let modelFailure: unknown;
  let mapping = '';
  let sop = '';
  let build = '';
  let direct = '';
  let plain = '';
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
        return completion(model, toolCall(0, `plan-${sent.length}`, name, args), 'tool_calls');
      };
      const done = (text: string) => completion(model, [{ role: 'assistant', content: text }], 'stop');
      if (prompt.includes('PLAN-A-1')) {
        assert.ok(prompt.includes(`Session attachment IDs in submission order: ${sop}, ${mapping}`), 'turn 1 names both attachments');
        if (!results.length) {
          return call('oep_build_plan', { name: 'sales-oi-sop', title: 'Sales OI by owner and month', template: 'sales-orders', steps,
            parameters: [{ name: 'usd', value: 0.92, source: 'sop' }], questions: ['Which fiscal year should the report cover?'], operations });
        }
        const planned = toolJson(results[0]);
        build = String(planned.build);
        assert.deepEqual(planned.missing, ['date_from', 'date_to', 'crm_from', 'crm_to', 'twd'], JSON.stringify(planned));
        return done('Plan ready. Which fiscal year should the report cover, and what TWD rate should I use?');
      }
      if (prompt.includes('PLAN-A-2')) {
        if (!results.length) {
          return call('oep_build_plan', { build, title: 'Sales OI FY2026', template: 'sales-orders', steps, parameters: [
            { name: 'usd', value: 0.92, source: 'sop' }, { name: 'twd', value: 0.029, source: 'owner' },
            { name: 'date_from', value: '2026-07-01', source: 'owner' }, { name: 'date_to', value: '2027-06-30', source: 'owner' }] });
        }
        assert.deepEqual(toolJson(results[0]).missing, []);
        return done('The plan is updated.');
      }
      if (prompt.includes('PLAIN-1')) {
        switch (results.length) {
          case 0: return call('oep_build_plan', { name: 'sales-oi-plain', title: 'Sales OI plain', template: 'sales-orders', steps,
            build_directly: true, operations, folder: 'C:/Reports', parameters: [{ name: 'date_from', value: '2026-07-01', source: 'owner' },
              { name: 'date_to', value: '2027-06-30', source: 'owner' }, { name: 'usd', value: 0.92, source: 'owner' },
              { name: 'twd', value: 0.029, source: 'owner' }] });
          case 1: {
            const planned = toolJson(results[0]);
            plain = String(planned.build);
            assert.match(String(planned.next), /do not call oep_build_assemble in this turn.*never claim they did/, JSON.stringify(planned));
            return call('oep_build_assemble', { build: plain });
          }
          default: {
            const waiting = toolJson(results[1]);
            assert.deepEqual([waiting.stage, waiting.result], ['plan', 'waiting'], JSON.stringify(waiting));
            assert.match(String(waiting.next), /^Not built: this plan was made in this turn/);
            return done('Here is the plan. Press 「照這個計畫建置」 when it looks right.');
          }
        }
      }
      if (prompt.includes('PLAIN-2')) {
        if (!results.length) return call('oep_build_assemble', { build: plain });
        const assembled = toolJson(results[0]);
        assert.deepEqual([assembled.stage, assembled.result], ['done', 'pass'], JSON.stringify(assembled));
        return done('Built from the plan.');
      }
      if (prompt.includes('照這個計畫建置')) {
        if (!results.length) return call('oep_build_assemble', { build });
        const assembled = toolJson(results[0]);
        assert.deepEqual([assembled.stage, assembled.result], ['done', 'pass'], JSON.stringify(assembled));
        return done('The draft passed the trial. Press Run to run it.');
      }
      if (prompt.includes('DIRECT-1')) {
        switch (results.length) {
          case 0: return call('oep_build_plan', { name: 'sales-oi-direct', title: 'Sales OI direct', template: 'sales-orders', steps,
            build_directly: true, operations, parameters: [{ name: 'date_from', value: '2026-07-01', source: 'owner' },
              { name: 'date_to', value: '2027-06-30', source: 'owner' }, { name: 'usd', value: 0.92, source: 'owner' },
              { name: 'twd', value: 0.029, source: 'owner' }] });
          case 1: {
            const planned = toolJson(results[0]);
            direct = String(planned.build);
            assert.match(String(planned.next), /^The owner asked to build directly: call oep_build_assemble/);
            return call('oep_build_assemble', { build: direct });
          }
          default: {
            const assembled = toolJson(results[1]);
            assert.deepEqual([assembled.stage, assembled.result], ['done', 'pass'], JSON.stringify(assembled));
            return done('Built and trialed directly.');
          }
        }
      }
      return done('Noted.');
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
      type State = { runs: { id: string; state: string }[]; messages: { role: string; tools?: Tool[] }[] };
      const conversation = async () => {
        const { id: session } = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
        await waitForFixtureBroker(runtime.client, join(runtime.root, 'model-work', session));
        return '/api/sessions/' + session;
      };
      const turn = async (route: string, text: string, attachments: string[] = []) => {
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
      const tools = (state: State) => state.messages.flatMap(message => message.tools ?? []);

      // Conversation A.
      const first = await conversation();
      ({ id: sop } = await json(await api.bytes(first + '/attachments', 'sales-sop.docx', Uint8Array.from(salesSopDocx())), 201));
      ({ id: mapping } = await json(await api.bytes(first + '/attachments', 'owner-map.xlsx', Uint8Array.from(salesSopMapping())), 201));
      const planned = await turn(first, 'PLAN-A-1 Build a Workflow from the attached SOP; the mapping is attached.', [sop, mapping]);
      const card = tools(planned).find(tool => tool.buildPlan)!.buildPlan!;
      assert.deepEqual([card.revision, card.current, card.assembled, card.buildDirectly], [1, true, false, false]);
      assert.deepEqual(card.questions, ['Which fiscal year should the report cover?']);
      assert.deepEqual(card.steps.map(step => [step.capability, step.templateStep]),
        [[targets.checkpoint, 0], [targets.web, 1], [salesWorkbookTarget, 2]]);
      assert.deepEqual(card.workflowSteps, [targets.checkpoint, targets.web, salesWorkbookTarget], 'the Workflow steps of the run log');
      assert.deepEqual(card.parameters.filter(item => item.missing).map(item => item.name), ['date_from', 'date_to', 'crm_from', 'crm_to', 'twd']);
      // Template labels follow the conversation's language (zh-TW for this assistant).
      assert.deepEqual(card.parameters.find(item => item.name === 'mapping'), { name: 'mapping', label: '負責人與部門對照表（.xlsx）',
        value: 'owner-map.xlsx', source: 'attachment', missing: false });
      assert.equal(new BuildStore(root).files(build).size, 0, 'nothing is built before the owner says so');

      const edited = await turn(first, 'PLAN-A-2 Use fiscal year 2026-07-01 to 2027-06-30 and TWD 0.029.');
      const plans = tools(edited).flatMap(tool => tool.buildPlan ? [tool.buildPlan] : []);
      assert.deepEqual(plans.map(plan => [plan.revision, plan.current]), [[1, false], [2, true]], 'the first card is superseded');

      const built = await turn(first, '照這個計畫建置');
      const result = tools(built).find(tool => tool.buildResult)!.buildResult!;
      assert.deepEqual([result.stage, result.result], ['done', 'pass']);
      const record = new BuildStore(root).get(build);
      assert.equal(result.workflow?.id, record.workflowId, 'the passing card offers Run for the draft');
      assert.equal(record.state, 'trialed');
      assert.deepEqual(record.trials.map(trial => [trial.case, trial.result]), [['plan revision 2', 'pass']]);
      assert.equal(tools(built).findLast(tool => tool.buildPlan)!.buildPlan!.assembled, true);
      const draft = JSON.parse(Buffer.from(new BuildStore(root).files(build).get('workflow.json')!).toString('utf8')) as
        { metadata: { title: string }; web: { origins: string[] }; parameters: { name: string; default?: unknown }[];
          steps: { inputs: { actions?: { value: { do: string }[] }; session?: { value: { profile: string } } } }[] };
      assert.equal(draft.metadata.title, 'Sales OI FY2026');
      assert.deepEqual(draft.web.origins, [crm]);
      assert.deepEqual(draft.steps[1].inputs.actions!.value.map(action => action.do), sopActions.map(action => action.do));
      assert.equal(draft.steps[1].inputs.session!.value.profile, 'signed-in');
      assert.equal(draft.parameters.find(item => item.name === 'date_from')?.default, '2026-07-01');
      assert.deepEqual(sent, ['oep_build_plan', 'oep_build_plan', 'oep_build_assemble']);

      // Conversation B: build directly.
      const second = await conversation();
      const { id: directMapping } = await json(await api.bytes(second + '/attachments', 'owner-map.xlsx', Uint8Array.from(salesSopMapping())), 201);
      const directState = await turn(second, 'DIRECT-1 Build it directly from my SOP, no need to confirm the plan.', [directMapping]);
      const directPlan = tools(directState).find(tool => tool.buildPlan)!.buildPlan!;
      assert.equal(directPlan.buildDirectly, true);
      assert.equal(directPlan.assembled, true);
      assert.equal(tools(directState).find(tool => tool.buildResult)!.buildResult!.result, 'pass');
      assert.deepEqual(sent.slice(3), ['oep_build_plan', 'oep_build_assemble'], 'one turn, no wait for the owner');
      assert.equal(new BuildStore(root).get(direct).state, 'trialed');

      // Conversation C: a plain request is planned and waits, although the model claims "build directly".
      const third = await conversation();
      const { id: plainMapping } = await json(await api.bytes(third + '/attachments', 'owner-map.xlsx', Uint8Array.from(salesSopMapping())), 201);
      const plainState = await turn(third, 'PLAIN-1 Build the Sales OI Workflow from this SOP, fiscal year 2026, output folder C:/Reports.',
        [plainMapping]);
      const plainPlan = tools(plainState).find(tool => tool.buildPlan)!.buildPlan!;
      assert.deepEqual([plainPlan.buildDirectly, plainPlan.assembled, plainPlan.current], [false, false, true], 'the card keeps its button');
      assert.equal(tools(plainState).some(tool => tool.buildResult), false, 'no result card while the plan waits');
      assert.equal(new BuildStore(root).files(plain).size, 0, 'nothing is built before the owner says so');
      const confirmed = await turn(third, 'PLAIN-2 照這個計畫建置');
      assert.equal(tools(confirmed).find(tool => tool.buildResult)!.buildResult!.result, 'pass');
      const plainDraft = JSON.parse(Buffer.from(new BuildStore(root).files(plain).get('workflow.json')!).toString('utf8')) as
        { description: string; steps: { inputs: { prompt?: { value: string }; fields?: { value: { label: string }[] } } }[] };
      assert.equal(plainDraft.steps[0].inputs.prompt!.value, '要搜尋所選期間的 CRM 銷售訂單，並寫出新的 Excel 活頁簿嗎？');
      assert.equal(plainDraft.steps[0].inputs.fields!.value[0].label, '搜尋 CRM 並寫出活頁簿');
      assert.match(plainDraft.description, /^依會計年度搜尋 CRM 銷售訂單/);
      assert.deepEqual(sent.slice(5), ['oep_build_plan', 'oep_build_assemble', 'oep_build_assemble']);
      const calls = runtime.gatewaySince(0);
      assert.deepEqual(calls.filter(item => item.error), [], 'No model request failed at the relay');
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
