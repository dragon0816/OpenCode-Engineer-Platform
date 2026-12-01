// Live acceptance A4 (1.0.32) end to end with the pinned OpenCode and a synthetic model: Main builds a Sales OI Workflow
// from a synthetic SOP. The run reproduces what failed on the company PC and checks that each failure now comes back to
// the model as a readable tool result, so the same turn reaches a draft that passes the check and reads the CRM:
// - a builder call whose arguments fail the tool's validation (it ended the turn with "OEP did not run the requested tool");
// - a call cut off at the model's output limit;
// - a placeholder draft (fixed sample rows, no CRM steps) that failed the check with only "invalid at sales-workbook";
// - a large Workflow file streamed in tiny frames, over the earlier 2 MB relay cap (502 invalid-completion), written in parts.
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
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const alias = 'synthetic-sop-builder';
const crm = 'https://crm.synthetic.example';
const sop = [
  'Synthetic SOP: monthly sales orders by owner.',
  `1. Open ${crm}/sales/orders in the browser and sign in if asked.`,
  '2. Click the button "Filters".',
  '3. Type the fiscal year start in the field "Document Date From" and the end in "Document Date To" (DD.MM.YYYY).',
  '4. Click the button "Search" and wait for the list.',
  '5. Read every page of the table #orders-body (header #orders-header, key column ID); the button "Next page" goes on.',
  '6. Map each Owner to a department with the mapping workbook and sum Net Value in EUR per Owner and month.',
].join('\n');
const supplements = 'Fiscal year 2026-07-01 to 2027-06-30. USD 0.92 and TWD 0.029 per EUR.';

/** A streamed tool call cut into pieces of `size` characters, each in a frame with a verbose envelope like a gateway's. */
function tinyFrames(model: string, id: string, name: string, args: string, size = 1) {
  const envelope = { id: 'chatcmpl-' + 'c'.repeat(28), object: 'chat.completion.chunk', created: 1, model, system_fingerprint: 'fp_synthetic',
    obfuscation: 'o'.repeat(48) };
  const frame = (delta: object, finish: string | null = null) =>
    `data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const pieces = args.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!;
  const body = frame({ role: 'assistant', content: null, tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }] }) +
    pieces.map(piece => frame({ tool_calls: [{ index: 0, function: { arguments: piece } }] })).join('') + frame({}, 'tool_calls') +
    'data: [DONE]\n\n';
  return { response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }), bytes: Buffer.byteLength(body) };
}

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
  return value as Record<string, unknown>;
}

/** The fake model's reading of the SOP: the browser actions it names, in order. */
function sopActions(text: string) {
  const url = /Open (https:\/\/\S+) in the browser/.exec(text)![1];
  const button = (label: string) => ({ label, kind: 'button' });
  const [from, to] = [...text.matchAll(/field "([^"]+)"|in "([^"]+)"/g)].map(match => match[1] ?? match[2]);
  const table = /table (#\S+) \(header (#\S+), key column (\w+)\)/.exec(text)!;
  return [
    { do: 'open', url },
    { do: 'click', target: button(/button "([^"]+)"/.exec(text)![1]) },
    { do: 'fill', target: { label: from, kind: 'field' }, value: '{crm_from}' },
    { do: 'fill', target: { label: to, kind: 'field' }, value: '{crm_to}' },
    { do: 'click_wait_network', target: button('Search') },
    { do: 'read_table', table: table[1], header_table: table[2], key_column: table[3], max_pages: 200, max_rows: 10000,
      save_as: 'sales_orders_all_pages', pagination: { current: { css: 'input.page-current' }, total: { css: '.page-total' },
        next: button(/button "(Next page)"/.exec(text)![1]) } },
  ];
}

test('Main builds a Sales OI Workflow from a synthetic SOP: unusable calls are answered, and the draft passes the check with CRM read steps',
  { timeout: 300_000 }, async () => {
    const root = mkdtempSync(join(dataDirectory(), 'builder-sop-'));
    const profile = join(root, 'profile');
    mkdirSync(profile);
    const folder = join(root, 'sales-output');
    const sent: string[] = [];
    let streamed = 0;
    let modelFailure: unknown;
    const synthetic: typeof fetch = async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      const body = String(init?.body);
      if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      try {
        const { model, messages } = JSON.parse(body) as WireRequest;
        const lastUser = messages.findLastIndex(message => message.role === 'user');
        const prompt = JSON.stringify(messages[lastUser].content);
        assert.ok(prompt.includes('Document Date From'), 'The SOP reaches the model');
        const results = messages.slice(lastUser + 1).filter(message => message.role === 'tool').map(message => String(message.content));
        const all = results.join('\n').replaceAll('\\"', '"');
        const build = /"build":"([\da-f-]{36})"/.exec(all)?.[1];
        const workflowId = /"workflowId":"(oep\/[^"]+)"/.exec(all)?.[1];
        const call = (name: string, args: object) => {
          sent.push(name);
          return completion(model, toolCall(0, `sop-${results.length}`, name, args), 'tool_calls');
        };
        switch (results.length) {
          case 0: return call('oep_capability_catalog', {});
          case 1:
            assert.match(all, /"kind":"sales-orders"/, 'The catalog offers the Sales OI template');
            return call('oep_capability_format', { kind: 'sales-orders' });
          case 2:
            assert.match(all, /oep\/browser-operate@1\.1\.0[\s\S]*read_table[\s\S]*office\/sales-orders-workbook@1\.0\.0/);
            // An invalid name (upper case and a space): the tool's own validation refuses it.
            return call('oep_build_write', { kind: 'workflow', name: 'Sales OI', path: 'workflow.json', content: '{}' });
          case 3: return call('oep_build_write', { kind: 'workflow', name: 'sales-oi', path: 'workflow.json', content: '{}' });
          case 4:
            sent.push('oep_build_write');
            // Cut off mid-JSON at the output limit (finish_reason length).
            return truncatedCall(model, 'sop-4', 'oep_build_write', JSON.stringify({ build, path: 'workflow.json', content: '{"kind":"workflow"}' }).slice(0, 70));
          case 5: {
            // The A4 placeholder: one fixed sample row and no CRM browser steps.
            const placeholder = { kind: 'workflow', metadata: { identity: workflowId, title: 'Sales workbook test' }, description: 'Test.',
              parameters: [{ name: 'mapping', label: 'Mapping', kind: 'upload', required: true, accept: ['.xlsx'] }],
              steps: [
                { capability: targets.checkpoint, inputs: { prompt: { source: 'fixed', value: 'Continue?' },
                  fields: { source: 'fixed', value: [{ name: 'proceed', label: 'Continue', kind: 'boolean', required: true }] } } },
                { capability: salesWorkbookTarget, inputs: { mapping: { source: 'run', path: ['mapping'] }, settings: { source: 'run', path: [] },
                  browser: { source: 'fixed', value: {} }, table: { source: 'fixed', value: 'rows' }, sample: { source: 'fixed', value: [{ ID: '1' }] },
                  approved: { source: 'step', step_index: 0, path: ['proceed'] } } },
              ] };
            return call('oep_build_write', { build, path: 'workflow.json', content: JSON.stringify(placeholder) });
          }
          case 6: return call('oep_build_check', { build });
          case 7:
          case 8: {
            // Adapt the template to the SOP and write it in two parts, each streamed one character per frame.
            const template = toolJson(results[1]).template as { steps: { inputs: Record<string, unknown> }[]; parameters: { name: string }[] } &
              Record<string, unknown>;
            template.metadata = { identity: workflowId, title: 'Sales orders by owner and month (EUR)' };
            template.web = { origins: [crm] };
            template.steps[1].inputs.actions = { source: 'fixed', value: sopActions(prompt.replaceAll('\\n', '\n').replaceAll('\\"', '"')) };
            template.steps[2].inputs.folder = { source: 'fixed', value: folder };
            const defaults: Record<string, unknown> = { date_from: '2026-07-01', date_to: '2027-06-30', crm_from: '01.07.2026', crm_to: '30.06.2027',
              usd: 0.92, twd: 0.029 };
            template.parameters = template.parameters.map(field => Object.hasOwn(defaults, field.name) ? { ...field, default: defaults[field.name] } : field);
            const text = JSON.stringify(template, null, 2);
            // Most of the file in the first part (streamed over 2 MB), the rest appended.
            const half = text.length - 200;
            const args = results.length === 7 ? { build, path: 'workflow.json', content: text.slice(0, half) }
              : { build, path: 'workflow.json', content: text.slice(half), append: true };
            sent.push('oep_build_write');
            const big = tinyFrames(model, `sop-${results.length}`, 'oep_build_write', JSON.stringify(args));
            streamed = Math.max(streamed, big.bytes);
            return big.response;
          }
          case 9: return call('oep_build_check', { build });
          default:
            return completion(model, [{ role: 'assistant', content: 'The Sales OI draft passes the check. Trial it with your mapping next.' }], 'stop');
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
        const { id: session } = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
        await waitForFixtureBroker(runtime.client, join(runtime.root, 'model-work', session));
        const route = '/api/sessions/' + session;
        const cursor = runtime.gatewayCursor();
        const events = new AbortController();
        let state: { runs: { id: string; state: string }[]; messages: { tools?: { name: string; output: string }[] }[] } | undefined;
        try {
          const stream = await api.get(route + '/events', events.signal);
          const turn = randomUUID();
          await json(await api.post(route + '/turns', { id: turn, text: `Build a reusable Workflow from this SOP.\n${sop}\n${supplements} ` +
            `Output folder: ${folder}`, attachments: [], workbook: false }), 202);
          const deadline = AbortSignal.any([events.signal, AbortSignal.timeout(200_000)]);
          for await (const frame of sse(stream.body!, deadline)) {
            if (JSON.parse(frame).kind !== 'refresh') continue;
            state = await json(await api.get(route + '/state', deadline));
            const run = state!.runs.at(-1);
            if (run?.id === turn && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) break;
          }
        } finally { events.abort(); }
        if (modelFailure) throw modelFailure;
        const tools = state!.messages.flatMap(message => message.tools ?? []);
        assert.equal(state!.runs.at(-1)?.state, 'verified', JSON.stringify(tools.map(tool => tool.output.slice(0, 300))));
        assert.deepEqual(sent, ['oep_capability_catalog', 'oep_capability_format', ...Array(4).fill('oep_build_write'), 'oep_build_check',
          'oep_build_write', 'oep_build_write', 'oep_build_check']);
        const outputs = tools.map(tool => tool.output);
        assert.equal(outputs.length, 10, JSON.stringify(tools.map(tool => tool.name)));
        // The refused write and the cut-off write came back as tool results with the reason; the turn went on.
        assert.match(outputs[2], /OEP did not run oep_build_write\. The arguments do not fit this tool\. name must be lowercase kebab-case/);
        assert.match(outputs[4], /cut off at the model output limit[\s\S]*append: true/);
        // The placeholder failed with the exact rule, and the full draft passed.
        assert.match(outputs[6], /"result":"fail"[\s\S]*sales-workbook: The graph has 2 steps; it must have 3 or 4/);
        assert.match(outputs[9], /"result":"pass"/);
        assert.ok(streamed > 2 * 1024 * 1024, `the largest write streamed ${streamed} bytes, over the earlier 2 MB relay cap`);
        const calls = runtime.gatewaySince(cursor);
        assert.deepEqual(calls.filter(call => call.error), [], 'No model request failed at the relay');
        assert.equal(calls.filter(call => call.issue === 'tool-arguments-rejected').length, 2);

        const build = /"build":"([\da-f-]{36})"/.exec(outputs[9])![1];
        const draft = JSON.parse(Buffer.from(new BuildStore(root).files(build).get('workflow.json')!).toString('utf8')) as
          { steps: { capability: string; inputs: { actions?: { value: { do: string }[] }; folder?: { value: string } } }[] };
        assert.deepEqual(draft.steps.map(step => step.capability), [targets.checkpoint, targets.web, salesWorkbookTarget]);
        assert.deepEqual(draft.steps[1].inputs.actions!.value.map(action => action.do),
          ['open', 'click', 'fill', 'fill', 'click_wait_network', 'read_table']);
        assert.equal(draft.steps[2].inputs.folder?.value, folder);
      } finally { await app.close(); }
    } finally { await runtime.stop(); }
  });
