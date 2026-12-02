import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { convertWorkbook } from '../../apps/adapter/src/runs/attachments.ts';
import { salesSheets } from '../../apps/adapter/src/runs/sales-orders-report.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { salesWorkbookTarget } from '../../apps/adapter/src/runs/workflow-sales-workbook.ts';
import { inspectStyledWorkbook } from '../../apps/adapter/src/runs/workbook.ts';
import { edgeExecutable } from '../../apps/launcher/src/edge-cdp.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { WebEdge } from '../../apps/launcher/src/web-edge.ts';
import { fakeCrmScript, startFakeCrm } from '../fixtures/workflows/fake-crm.ts';
import { fiscalYear, mappingHeaders, orderFixtures, salesSopDocx, salesSopMapping, screenshotLabels, sopOrders, sopSteps } from '../fixtures/workflows/sales-sop.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { putBrowserFile } from './capabilities-browser.ts';
import { chromium } from './chromium.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const fixed = (value: unknown) => ({ source: 'fixed', value });
const run = (...path: string[]) => ({ source: 'run', path });
const step = (step_index: number, ...path: string[]) => ({ source: 'step', step_index, path });
const period = 'Fiscal year 2026-07-01 through 2027-06-30';
const alias = 'synthetic-sales-sop';
const workflowRoute = '/api/capabilities/workflows/';
const titles = ['oep_capability_catalog', 'oep_capability_format', 'oep_build_write', 'oep_build_write',
  'oep_build_check', 'oep_build_trial', 'oep_build_submit'];

test('Chromium drafts a Sales OI Workflow from a Word SOP and mapping, then previews, approves and writes the eight-sheet report',
  { skip: !edgeExecutable() && 'Microsoft Edge is unavailable', timeout: 300_000 }, async t => {
    const root = mkdtempSync(join(dataDirectory(), 'sop-'));
    const profile = join(root, 'profile');
    mkdirSync(profile);
    const sop = join(root, 'sales-sop.docx'), mapping = join(root, 'owner-map.xlsx');
    const mappingBytes = salesSopMapping();
    writeFileSync(sop, salesSopDocx());
    writeFileSync(mapping, mappingBytes);
    const output = guardedFixtureDirectory('oep-sop-');
    t.after(() => rmSync(output, { recursive: true, force: true }));
    const site = await startFakeCrm(sopOrders, { rowsPerPage: 3, allOrdersChoice: true, previewOrders: sopOrders.slice(0, 1) });
    const edge = new WebEdge({ profile: join(root, 'edge'), visibleHandoff: false });
    const seen: string[] = [];
    let workflowId: string | undefined, modelFailure: unknown;
    const synthetic: typeof fetch = async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      const body = String(init?.body);
      if (body.includes('Reply with exactly OEP-READY.')) {
        return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      }
      try {
        const { model, messages, tools } = JSON.parse(body) as WireRequest;
        for (const name of titles) assert.ok(tools?.some(item => item.function?.name === name), name);
        const lastUser = messages.findLastIndex(message => message.role === 'user');
        const prompt = String(messages[lastUser].content);
        const results = messages.slice(lastUser + 1).filter(message => message.role === 'tool').map(message => String(message.content));
        const next = results.length;
        assert.ok(prompt.includes(period));
        for (const line of sopSteps) assert.ok(prompt.includes(line), line);
        for (const label of screenshotLabels) assert.ok(prompt.includes('[Image: ' + label + ']'), label);
        assert.ok(prompt.includes(mappingHeaders.join(',')));
        const match = /Session attachment IDs in submission order: ([\da-f-]{36}), ([\da-f-]{36})/.exec(prompt);
        assert.ok(match, 'The agent receives both attachment IDs');
        const rates = /USD → EUR: ([\d.]+)\. TWD → EUR: ([\d.]+)\./.exec(prompt);
        assert.ok(rates);
        const supplements = /Fiscal year ([\d-]+) through ([\d-]+)/.exec(prompt)!;
        const folder = /Output folder: (.+?)\. End of folder\./.exec(prompt)?.[1];
        assert.equal(folder, output);
        const settings = { date_from: supplements[1], date_to: supplements[2], usd: rates[1], twd: rates[2] };
        const resultText = results.join('\n');
        if (next >= 1) assert.ok(resultText.includes(salesWorkbookTarget), 'The catalog offers the report capability');
        const build = /"build":"([\da-f-]{36})"/.exec(resultText)?.[1];
        workflowId = /"workflowId":"(oep\/[^"]+)"/.exec(resultText)?.[1];
        const actions = fakeCrmScript(site.crm, site.sso).actions.map(action =>
          'value' in action ? { ...action, value: action.value?.replaceAll('{from}', '{date_from}').replaceAll('{to}', '{date_to}') } : action);
        actions.splice(6, 0, { do: 'click', target: { label: 'All', kind: 'button' } });
        const table = 'sales_orders_all_pages';
        const consent = step(0, 'proceed');
        const definition = {
          kind: 'workflow', metadata: { identity: workflowId, title: 'Synthetic Sales OI' },
          description: 'Read the Sales Order list for a fiscal year and write a reconciled EUR workbook.',
          parameters: [
            { name: 'mapping', label: 'Owner mapping', kind: 'upload', required: true, accept: ['.xlsx'] },
            ...Object.entries(settings).map(([name, value]) => ({ name, label: name, kind: name.startsWith('date_') ? 'date' : 'text',
              default: value, required: true })),
          ],
          web: { origins: [site.crm, site.sso] },
          steps: [
            { capability: targets.checkpoint, inputs: { prompt: fixed('Approve the CRM date search and new Excel workbook'),
              fields: fixed([{ name: 'proceed', label: 'Continue', kind: 'boolean', required: true }]) } },
            { capability: targets.web, inputs: { actions: fixed([{ do: 'open', url: site.crm + '/sample' },
              { do: 'read_table', table: '#sample', key_column: 'ID', save_as: 'sample' }]) } },
            { capability: targets.web, inputs: { actions: fixed(actions), values: run(), consent } },
            { capability: salesWorkbookTarget, inputs: { browser: step(2), table: fixed(table), sample: step(1, 'tables', 'sample'),
              mapping: run('mapping'), settings: run(), approved: consent, folder: fixed(folder) } },
          ],
        };
        const args = [
          {},
          { kind: 'workflow' },
          { kind: 'workflow', name: 'sales-oi', path: 'workflow.json', content: '{}' },
          { build, path: 'workflow.json', content: JSON.stringify(definition) },
          { build },
          { build, case: 'Read-only synthetic CRM rows', parameters: settings, uploads: { mapping: match[2] }, expect: '150.01' },
          { build, summary: 'Builds the eight-sheet EUR workbook from the filtered orders and owner mapping.',
            notCovered: ['Real CRM selectors and SSO'] },
        ];
        if (next >= 5) assert.match(results[4], /"result":"pass"/);
        if (next >= 6) assert.match(results[5], /"result":"pass"/);
        if (next < titles.length) {
          seen.push(titles[next]);
          return completion(model, toolCall(0, 'sales-' + next, titles[next], args[next]), 'tool_calls');
        }
        assert.match(results.at(-1)!, /review_required/);
        return completion(model, [{ role: 'assistant', content: 'Submitted the synthetic Sales OI Workflow for review.' }], 'stop');
      } catch (error) {
        modelFailure = error;
        throw error;
      }
    };

    try {
      const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), isolatedJob: true,
        webEdge: edge, fetch: synthetic }, profile);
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
          const page = await chromium(join(root, 'chromium'));
          try {
            const ready = (selector: string) => page.ready('Boolean(document.querySelector(' + JSON.stringify(selector) + '))');
            const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
            const action = (name: string) => '[data-workflow-action=' + name + ']';
            const field = (name: string) => '[data-workflow-field=' + name + ']';
            const [cookie, ...value] = api.cookie.split('=');
            await page.command('Network.setCookie', { name: cookie, value: value.join('='), url: api.origin + '/', httpOnly: true });
            await page.command('Page.navigate', { url: api.origin + '/' });
            const conversation = '[data-session="' + session + '"]';
            await ready(conversation);
            await click(conversation);
            for (const file of [sop, mapping]) {
              await putBrowserFile(page, '#file-input', file);
              await page.ready('Array.from(document.querySelectorAll("#attachments [data-attachment]")).some(item => ' +
                'item.textContent.includes(' + JSON.stringify(file === sop ? 'sales-sop.docx' : 'owner-map.xlsx') + ') && item.querySelector("input").checked)');
            }
            await page.evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(
              'Build a reusable Sales OI Workflow from both attachments. ' + period + '. Use the rates in the SOP. ' +
              'For this synthetic trial use ' + site.crm + ' and its sign-in ' + site.sso + '. Output folder: ' + output + '. End of folder.')};
              document.querySelector('#send').click()`);
            const proposal = '[data-proposal-open]';
            await page.ready('document.querySelector("[data-proposal-open]") || document.querySelector("#progress").textContent === "這次處理未完成"', 130_000);
            if (modelFailure) throw modelFailure;
            assert.deepEqual(seen, titles);
            await ready(proposal);
            const inspect = () => api.post(workflowRoute + 'inspect', { id: workflowId }).then(response => json(response));
            const draft = await inspect();
            assert.equal(draft.approved, false);
            // The assistant's passing trial counts, and its mapping attachment is the run form's default file.
            assert.match(draft.latestPreview, /^[\da-f-]{36}$/);
            assert.deepEqual(draft.trialFiles, [{ parameter: 'mapping', name: 'owner-map.xlsx' }]);
            assert.deepEqual(draft.proof.trials[0].inputs.at(-1), { name: 'mapping',
              sha256: createHash('sha256').update(mappingBytes).digest('hex') });
            assert.equal(draft.proof.trials[0].result, 'pass');
            assert.equal(site.counts.previews, 1);
            assert.equal(site.counts.api, 0, 'Agent trial cannot submit the CRM search');
            assert.deepEqual(readdirSync(output), [], 'Agent trial cannot create a workbook');
            const point = await page.evaluate<{ x: number; y: number }>(`(() => {
              const button = document.querySelector('${proposal}');
              button.scrollIntoView({ block: 'center' });
              const box = button.getBoundingClientRect();
              return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            })()`);
            for (const type of ['mousePressed', 'mouseReleased']) {
              await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
            }
            await ready('[data-builder-proof]');
            // No 「預覽試跑」 needed and no second upload (owner decision 2026-12-02): Approve is available, Run is the main
            // action, and the mapping field starts with the conversation attachment the trial used.
            await ready(action('approve') + ':not(:disabled)');
            await ready(action('run') + '.button-primary:not(:disabled)');
            await ready('[data-workflow-trial-file=mapping]');
            assert.match(await page.evaluate<string>("document.querySelector('[data-workflow-trial-file=mapping]').textContent"), /owner-map\.xlsx/);
            const answer = async (approved: boolean) => {
              await page.ready("document.querySelector('[data-workflow-result=awaiting-input]') && " +
                "document.querySelector('[data-workflow-action=resume]')");
              assert.equal(await page.evaluate(`document.querySelector('${field('proceed')}').value`), '');
              await page.evaluate(`document.querySelector('${field('proceed')}').value = '${approved}'`);
              await click(action('resume'));
            };
            const finished = async () => {
              await page.ready('Boolean(document.querySelector("[data-workflow-result=succeeded], [data-workflow-result=failed]"))', 60_000);
              assert.equal(await page.evaluate("document.querySelector('[data-workflow-result]').dataset.workflowResult"), 'succeeded',
                await page.evaluate<string>("document.querySelector('[data-workflow-result]').innerText"));
              // Outputs are no longer wrapped as {classification, data} since labels became informational (2026-11-30).
              return JSON.parse(await page.evaluate<string>("document.querySelector('[data-workflow-output]').textContent"));
            };
            // An optional owner preview with the trial's file.
            await click(action('preview'));
            await answer(true);
            const preview = await finished();
            assert.deepEqual([preview.written, preview.previewSample, preview.grandTotal], [false, true, '150.01']);
            assert.equal(site.counts.previews, 2);
            assert.equal(site.counts.api, 0, 'Owner preview cannot submit the CRM search');
            assert.deepEqual(readdirSync(output), [], 'Owner preview cannot create a workbook');
            // The owner's Run on the draft installs it as part of the run; the Workflow's own checkpoint still asks.
            await ready(action('run') + ':not(:disabled)');
            await click(action('run'));
            await answer(false);
            assert.deepEqual(await finished(), { written: false });
            assert.equal((await inspect()).approved, true);
            await ready(action('approve') + '[hidden]');
            assert.equal(site.counts.api, 0, 'Declining the checkpoint cannot submit the search');
            assert.deepEqual(readdirSync(output), [], 'Declining the checkpoint cannot create a workbook');
            await ready('[data-workflow-trial-file=mapping]');
            await ready(action('run') + ':not(:disabled)');
            await click(action('run'));
            await answer(true);
            const report = await finished();
            assert.deepEqual([report.written, report.previewSample, report.counts.rows, report.checks.summary_reconciles],
              [true, false, 7, true]);
            assert.equal(site.counts.previews, 2, 'The installed run never touches the sample route');
            assert.deepEqual(site.queries, Array.from({ length: 3 }, () => ({ from: fiscalYear.date_from, to: fiscalYear.date_to })));
            assert.deepEqual(readdirSync(output), [report.name]);
            const bytes = readFileSync(join(output, report.name));
            assert.equal(createHash('sha256').update(bytes).digest('hex'), report.sha256);
            await verifyWorkbook(bytes);
          } finally { await page.close(); }
        } finally { await app.close(); }
      } finally { await runtime.stop(); }
    } finally {
      await edge.close();
      await site.close();
    }
  });

async function verifyWorkbook(bytes: Buffer) {
  assert.deepEqual(inspectStyledWorkbook(bytes).map(sheet => sheet.name), [...salesSheets]);
  const csv = (await convertWorkbook(bytes)).toString('utf8');
  const sheets = Object.fromEntries(csv.trimEnd().split('\r\n\r\n').map(part => {
    const [name, ...rows] = part.split('\r\n');
    return [name.slice('Sheet,'.length), rows.map(row => row.slice(row.indexOf(',') + 1))];
  }));
  const [header, ...values] = sheets['Monthly Owner Summary'].map(row => row.split(','));
  const rates: Record<string, number> = { EUR: 10_000, USD: 9250, TWD: 285 };
  const included = orderFixtures.filter(order =>
    order.date >= fiscalYear.date_from && order.date <= fiscalYear.date_to && Object.hasOwn(rates, order.currency));
  const months = [...new Set(included.map(order => order.date.slice(0, 7)))].sort();
  const owners = [...new Set(included.map(order => order.owner))].sort();
  assert.deepEqual(header, ['Owner', ...months, 'Total EUR']);
  const sum = (owner: string, month: string) => included.filter(order =>
    (!owner || order.owner === owner) && order.date.startsWith(month)).reduce((total, order) => {
    const converted = Math.floor((Math.abs(order.minor) * rates[order.currency] + 5000) / 10_000);
    return total + Math.sign(order.minor) * converted;
  }, 0);
  const expected = [...owners, ''].map(owner => [owner || 'Grand Total', ...[...months, ''].map(month => sum(owner, month))]);
  assert.deepEqual(values.map(([owner, ...cells]) => [owner, ...cells.map(value => Math.round(Number(value) * 100))]), expected);
  assert.deepEqual(sheets['Unmatched Owners'], ['Owner,Rows,待確認', 'Riley Unmapped,1,待確認 - Unmatched Owner']);
  assert.equal(sheets['Unsupported Currency 待確認'].length, 2);
  assert.match(sheets['Unsupported Currency 待確認'][1], /^6,.*JPY,TRUE,待確認 - Unsupported Currency$/);
  assert.match(csv, /Row 2,1,.*North,exact,/);
}
