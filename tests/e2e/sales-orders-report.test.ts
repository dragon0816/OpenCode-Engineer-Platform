import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { convertWorkbook } from '../../apps/adapter/src/runs/attachments.ts';
import { companyIds, companyTargets } from '../../apps/adapter/src/runs/company-workflows.ts';
import { salesSheets } from '../../apps/adapter/src/runs/sales-orders-report.ts';
import { inspectStyledWorkbook, styledWorkbook } from '../../apps/adapter/src/runs/workbook.ts';
import { edgeExecutable } from '../../apps/launcher/src/edge-cdp.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { fakeCrmScript, fakeOrders, startFakeCrm } from '../fixtures/workflows/fake-crm.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const alias = 'synthetic-sales';
const runtime = (root: string) => ({
  root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
  redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) },
}) as unknown as Runtime;
const base = '/api/capabilities/workflows/';
type API = Awaited<ReturnType<typeof webAPI>>;
const post = async (api: API, action: string, data: Record<string, unknown> = {}, status = 200) => {
  const response = await api.post(base + action, data);
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
};
const finished = (api: API, run: string) => until(async () => {
  const value = await post(api, 'status', { run });
  return value.status === 'running' ? undefined : value;
}, 180_000);

test('the sales orders report Workflow reads the synthetic CRM and writes the eight-sheet workbook',
  { skip: !edgeExecutable() && 'Microsoft Edge is unavailable', timeout: 600_000 }, async context => {
    const root = mkdtempSync(join(dataDirectory(), 'sales-orders-'));
    const company = join(root, 'company-files');
    const output = join(company, 'output');
    mkdirSync(output, { recursive: true });
    const mapping = join(company, 'owner-map.xlsx');
    writeFileSync(mapping, styledWorkbook([{ name: 'Owners', rows: [['Pers.No.', 'Employee', 'Sales Name / Owner', 'Sub-Dept.'],
      ['1', 'A', 'Avery Stone', 'North'], ['2', 'B', 'Blake Rivers', 'South'], ['3', 'C', 'casey  moreno', 'West'], ['4', 'D', 'Drew Lin', 'East']] }]));
    if (process.platform === 'win32') writeFileSync(mapping + ':sec.endpointdlp', 'Synthetic tag');
    const site = await startFakeCrm(fakeOrders());
    const report = { dateFrom: '2026-07-01', dateTo: '2027-06-30', rates: { EUR: '1', USD: '0.92', TWD: '0.0285' }, mapping, output };
    const profile = (browser: object, settings: object = report) => writeFileSync(join(root, 'company-workflows.json'),
      JSON.stringify({ 'sales-test': { 'sales.browser': browser, 'sales.report': settings } }));
    profile(fakeCrmScript(site.crm, site.sso));
    const app = await startAdapter(root, runtime(root), () => {}, false);
    try {
      const api = await webAPI(app.pairURL());
      await post(api, 'import-aep-company');
      const id = companyIds.salesOrders;
      const inspected = await post(api, 'inspect', { id });
      assert.equal(inspected.builtIn, true);
      assert.deepEqual(inspected.missingSettings, ['profile']);
      assert.deepEqual(inspected.catalog.filter((item: { target: string }) => item.target === companyTargets.browse)
        .map((item: { effect: string }) => item.effect), ['external']);
      await post(api, 'settings', { id, values: { profile: 'sales-test' } });
      // Since 1.0.26 the owner's Run installs and runs without a prior preview (no-gates decision); that path is
      // covered by the capabilities test, so this test goes straight to the preview.

      let previewId = '';
      await context.test('preview reads and summarizes without writing a workbook', async () => {
        const preview = await finished(api, (await post(api, 'preview', { id, parameters: {} })).id);
        assert.equal(preview.status, 'succeeded', JSON.stringify(preview));
        assert.deepEqual(preview.log.map((entry: { state: string }) => entry.state), ['running', 'succeeded', 'running', 'planned']);
        assert.equal(preview.outputs.written, false);
        assert.equal(preview.outputs.rows, 27);
        assert.equal(preview.outputs.counts.blankOwners, 1);
        assert.equal(preview.outputs.counts.unmatchedOwners, 1);
        assert.equal(preview.outputs.counts.unsupportedCurrency, 1);
        assert.equal(preview.outputs.counts.unparsableDates, 1);
        assert.equal(preview.outputs.counts.unparsableAmounts, 1);
        assert.equal(preview.outputs.checks.summary_reconciles, true);
        assert.equal(preview.outputs.checks.owners_mapped, false);
        assert.equal(preview.outputs.summary.grandTotal, preview.outputs.grandTotal);
        assert.deepEqual(readdirSync(output), []);
        // Raw CRM rows never reach the run record.
        assert.doesNotMatch(JSON.stringify(preview), /Synthetic order|Example Account|ERP Order/);
        previewId = preview.id;
      });

      await context.test('an installed run writes a new eight-sheet workbook in the profile folder', async () => {
        await post(api, 'approve', { id, preview: previewId });
        const run = await finished(api, (await post(api, 'run', { id, parameters: {} })).id);
        assert.equal(run.status, 'succeeded', JSON.stringify(run));
        assert.equal(run.outputs.written, true);
        assert.match(run.outputs.file, /^sap_sales_orders_report_\d{8}-\d{6}\.xlsx$/);
        assert.deepEqual(readdirSync(output), [run.outputs.file]);
        const bytes = readFileSync(join(output, run.outputs.file));
        const sheets = inspectStyledWorkbook(bytes);
        assert.deepEqual(sheets.map(sheet => sheet.name), [...salesSheets]);
        assert.deepEqual(sheets.map(sheet => sheet.rows), [28, 5, 28, 9, 2, 2, 2, 15]);
        assert.deepEqual(sheets[3].header, ['Owner', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', 'Total EUR']);
        const csv = (await convertWorkbook(bytes)).toString('utf8');
        assert.match(csv, /Row 2,\(blank Owner - 待確認\),/);
        assert.match(csv, /Row 9,Grand Total,/);
        assert.match(csv, /Row 2,Riley Unknown,1,待確認 - Unmatched Owner/);
        assert.match(csv, /,Rivers Blake,Office 1,South,reversed,/);
        assert.match(csv, /,"5,000 JPY",.*,JPY,TRUE,待確認 - Unsupported Currency/);
        assert.match(csv, /Row \d+,summary_reconciles,TRUE,/);
        assert.match(csv, /Row \d+,workbook_verified,TRUE,/);
      });

      await context.test('a mismatched profile fails with a reason code and writes nothing', async () => {
        const before = readdirSync(output).length;
        profile(fakeCrmScript(site.crm, site.sso), { ...report, mapping: join(company, 'missing.xlsx') });
        const run = await finished(api, (await post(api, 'run', { id, parameters: {} })).id);
        assert.equal(run.status, 'failed');
        assert.equal(run.error, 'sales-orders-report');
        assert.equal(run.log.at(-1).reason, 'sales-mapping-unavailable');
        assert.equal(readdirSync(output).length, before);
        profile({ ...fakeCrmScript(site.crm, site.sso), allowedOrigins: [site.other] }, report);
        const blocked = await finished(api, (await post(api, 'run', { id, parameters: {} })).id);
        assert.equal(blocked.error, 'sales-orders-browser');
        assert.deepEqual([blocked.log.at(-1).reason, blocked.log.at(-1).action], ['browser_origin_not_allowed', 0]);
        assert.equal(readdirSync(output).length, before);
      });
    } finally {
      await app.close();
      await site.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
    }
  });
