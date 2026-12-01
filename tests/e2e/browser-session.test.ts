// Live A4 on 1.0.34: the Sales OI Workflow drafted from the template failed at its CRM browser step on every owner run with no
// detail, while the hand-built Workflow (A5) read the same CRM. The drafted step ran in another Edge (no saved sign-in, no
// Windows sign-in, hidden) under the 90 s standard budget, and a whole CRM table was larger than the 96 KB data budget.
// These runs use the synthetic CRM with its single sign-on redirect, the real Edge and the run service.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Builder, workflowFile } from '../../apps/adapter/src/runs/builder/builder.ts';
import { BuildStore } from '../../apps/adapter/src/runs/builder/build-store.ts';
import { installedSalesScript } from '../../apps/adapter/src/runs/builder/sales-template.ts';
import { ChatProposals } from '../../apps/adapter/src/runs/chat-proposals.ts';
import { SalesOrdersService } from '../../apps/adapter/src/runs/company-sales-orders.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { targets, workflowValueLimit } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import type { WorkflowRun } from '../../apps/adapter/src/runs/workflow-store.ts';
import { styledWorkbook } from '../../apps/adapter/src/runs/workbook.ts';
import { edgeExecutable } from '../../apps/launcher/src/edge-cdp.ts';
import { fakeCrmScript, fakeOrders, startFakeCrm } from '../fixtures/workflows/fake-crm.ts';
import { dataDirectory } from './test-data.ts';

const owner = { agent: 'main', project: 'default', session: 'session-browser' };
const fixed = (value: unknown) => ({ source: 'fixed', value });
const mapping = () => styledWorkbook([{ name: 'Owners', rows: [['Pers.No.', 'Employee', 'Sales Name / Owner', 'Sub-Dept.'],
  ['1', 'A', 'Avery Stone', 'North'], ['2', 'B', 'Blake Rivers', 'South'], ['3', 'C', 'Casey Moreno', 'West'], ['4', 'D', 'Drew Lin', 'East']] }]);

async function fixture(t: TestContext, orders: number) {
  const root = mkdtempSync(join(dataDirectory(), 'browser-session-'));
  const site = await startFakeCrm(fakeOrders(orders), { rowsPerPage: 100 });
  // The hand-built Workflow's script in the local company profile; the template copies its actions and sign-in settings.
  writeFileSync(join(root, 'company-workflows.json'), JSON.stringify({ 'sales-test': {
    'sales.browser': { ...fakeCrmScript(site.crm, site.sso), actionTimeoutSeconds: 20 },
    'sales.report': { dateFrom: '2026-07-01', dateTo: '2027-06-30', rates: { EUR: '1', USD: '0.92', TWD: '0.0285' } },
  } }));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.capabilityLibrary().seed();
  const workflows = new WorkflowService(store, root, root, { redact: text => text, knowledge: undefined }, undefined, undefined,
    new SalesOrdersService(root));
  const builds = new BuildStore(root);
  const proposals = new ChatProposals(async () => assert.fail('not prepared'), () => {}, () => {}, () => 0);
  const builder = new Builder({ store: builds, library: () => store.capabilityLibrary(), workflowStore: () => store.workflowStore(),
    workflows, proposals, environment: () => 'unused', workflowsEnabled: () => true, redact: text => text,
    salesScript: () => installedSalesScript(root) });
  const context = { owner, model: 'synthetic', signal: AbortSignal.timeout(600_000), current: () => {} };
  t.after(async () => {
    await workflows.close();
    store.close();
    await site.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  });
  /** A draft from the template, changed by patches, checked, then run by the owner with the checkpoint answered yes. */
  let drafts = 0;
  const run = async (operations: Record<string, unknown>[] = [], budget?: Record<string, number>) => {
    const created = builder.fromTemplate(context, { kind: 'sales-orders', name: `sales-session-${++drafts}` });
    if (operations.length) builder.patch(context, { build: created.build, operations: operations as never });
    const checked = builder.check(context, created.build);
    assert.equal(checked.result, 'pass', JSON.stringify(checked.findings));
    const saved = store.capabilityLibrary().saveWorkflowDraft(builds.files(created.build).get(workflowFile)!);
    const workflow = workflows.get(saved.id);
    const upload = workflows.uploads.add('owner-map.xlsx', mapping());
    const started = workflows.start(workflow, 'run', { mapping: upload.id }, budget,
      { assistant: 'main', model: 'synthetic', hostOwner: true, approveOnRun: true }, 'owner');
    const paused = await started.done;
    assert.equal(paused.status, 'awaiting-input', JSON.stringify(paused));
    return await workflows.resume(paused.id, paused.checkpoint!.id, { proceed: true }, () => true).done;
  };
  return { root, site, run };
}

const failedStep = (run: WorkflowRun) => run.log.findLast(entry => entry.state === 'failed');

test('a Sales OI Workflow drafted from the template reads the CRM like the hand-built Workflow, with its budget',
  { skip: !edgeExecutable() && 'Microsoft Edge is unavailable', timeout: 600_000 }, async t => {
    const orders = 500;
    const { root, site, run } = await fixture(t, orders);
    const finished = await run();
    assert.equal(finished.status, 'succeeded', JSON.stringify({ error: finished.error, log: finished.log }));
    const outputs = finished.outputs as { report: { written: boolean; counts: { rows: number } } };
    assert.equal(outputs.report.written, true);
    assert.equal(outputs.report.counts.rows, orders, 'every page of the CRM table reached the workbook');
    // The table is larger than the standard 96 KB data budget that stopped the drafted run before.
    assert.ok(JSON.stringify(fakeOrders(orders).map(order => order.cells)).length > workflowValueLimit);
    // It signed in through the identity site in the hand-built Workflow's profile, which keeps the sign-in.
    assert.equal(site.counts.sso, 1);
    assert.ok(existsSync(join(root, 'browser-operate', 'profile')));
    assert.deepEqual(finished.log.filter(entry => entry.state !== 'running').map(entry => [entry.target, entry.state]),
      [[targets.checkpoint, 'succeeded'], [targets.web, 'succeeded'], ['office/sales-orders-workbook@1.0.0', 'succeeded']]);
  });

test('a failed browser action names its action, target, page and wait; a run out of time names the time budget',
  { skip: !edgeExecutable() && 'Microsoft Edge is unavailable', timeout: 600_000 }, async t => {
    const { site, run } = await fixture(t, 5);
    const session = { profile: 'signed-in', identity_origins: [site.sso], headless: true, action_timeout_seconds: 5 };
    const actions = [{ do: 'open', url: site.crm + '/app' }, { do: 'wait_for', target: { css: '#no-such-panel' } },
      { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'sales_orders_all_pages' },
      { do: 'fill', target: { label: 'From', kind: 'field' }, value: '{crm_from}' }];
    const failed = await run([{ op: 'set_step_input', step: 1, input: 'actions', value: fixed(actions) },
      { op: 'set_step_input', step: 1, input: 'session', value: fixed(session) }]);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'workflow-web-blocked');
    const entry = failedStep(failed)!;
    assert.deepEqual([entry.target, entry.reason, entry.action], [targets.web, 'browser_wait_timeout', 1]);
    assert.deepEqual(entry.detail, { do: 'wait_for', target: 'css #no-such-panel', page: site.crm + '/app', timeoutSeconds: 5 });

    // A run budget lower than one action's wait ends during that action; the run names the budget, its limit and the action.
    const slow = [{ do: 'open', url: site.crm + '/app' }, { do: 'wait_for', target: { label: 'Never shown', kind: 'button' } },
      { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'sales_orders_all_pages' },
      { do: 'fill', target: { label: 'From', kind: 'field' }, value: '{crm_from}' }];
    const timed = await run([{ op: 'set_step_input', step: 1, input: 'actions', value: fixed(slow) },
      { op: 'set_step_input', step: 1, input: 'session', value: fixed({ ...session, action_timeout_seconds: 120 }) }], { timeoutMs: 40_000 });
    assert.equal(timed.status, 'timed-out');
    assert.equal(timed.error, 'workflow-budget-time');
    const ended = failedStep(timed)!;
    assert.ok(ended, JSON.stringify(timed));
    assert.deepEqual([ended.target, ended.reason, ended.action], [targets.web, 'workflow-budget-time', 1]);
    // After the checkpoint the run continues with the rest of its time budget, which the entry names in seconds.
    assert.ok(Number.isInteger(ended.limit) && ended.limit! > 0 && ended.limit! <= 40, String(ended.limit));
    assert.deepEqual(ended.detail, { do: 'wait_for', target: 'button "Never shown"', timeoutSeconds: 120 });
  });
