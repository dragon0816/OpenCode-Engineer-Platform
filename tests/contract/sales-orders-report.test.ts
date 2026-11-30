import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { parseBrowserScript } from '../../apps/adapter/src/runs/browser-operate.ts';
import { readWorkflow } from '../../apps/adapter/src/runs/capability-library.ts';
import { blankOwnerKey, buildSalesReport, eurCents, enrich, filterDates, flags, formatCents, mapOwner, parseDecimal, parseDocumentDate,
  parseNetValue, readMapping, reconcile, salesColumns, salesSettings, salesSheets, summarize, SalesReportError, widths,
  type SalesRow } from '../../apps/adapter/src/runs/sales-orders-report.ts';
import { checkWorkflow, targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { salesWorkbookTarget } from '../../apps/adapter/src/runs/workflow-sales-workbook.ts';

// Everything here is synthetic.
const projection = [
  'Sheet,Owners', 'Row 1,Pers.No.,Employee,Sales Name / Owner,Department,Sub-Dept.',
  'Row 2,1,A,Avery  Stone,Sales,North', 'Row 3,2,B,blake rivers,Sales,South', 'Row 4,3,C,Avery Stone,Sales,Duplicate',
  'Row 5,4,D,Casey Moreno,Sales,"West, Coast"', '', 'Sheet,Other', 'Row 1,ignored', '',
].join('\r\n');
const mapping = readMapping(projection);
const settings = salesSettings({ dateFrom: '2026-07-01', dateTo: '2027-06-30', mapping: 'C:\\mapping.xlsx', output: 'C:\\out',
  rates: { EUR: '1', USD: '0.92', TWD: 0.0285 } });
const row = (values: Partial<SalesRow>): SalesRow => ({ ...Object.fromEntries(salesColumns.map(column => [column, ''])),
  ID: '1', 'Document Date': '01.07.2026', 'Net Value': '100.00 EUR', Owner: 'Avery Stone', ...values } as SalesRow);
const code = (expected: string, detail?: string) => (error: unknown) =>
  error instanceof SalesReportError && error.code === expected && (detail === undefined || error.detail === detail);

test('a generated Sales OI report confines rows to the approved browser and workbook steps', () => {
  const origin = 'https://crm.example.test';
  const grant = randomUUID();
  const fixed = (value: unknown) => ({ source: 'fixed', value });
  const step = (step_index: number, ...path: string[]) => ({ source: 'step', step_index, path });
  const approved = step(0, 'approved');
  const definition = {
    metadata: { identity: 'synthetic/sop-sales@1.0.0' }, description: 'Generate a synthetic report.',
    parameters: [{ name: 'mapping', kind: 'upload', required: true, accept: ['.xlsx'] }],
    web: { origins: [origin] },
    steps: [
      { capability: targets.checkpoint, inputs: { prompt: fixed('Continue?'),
        fields: fixed([{ name: 'approved', kind: 'boolean', required: true }]) } },
      { capability: targets.web, inputs: { consent: approved, actions: fixed([{ do: 'open', url: origin },
        { do: 'click', target: { label: 'Go', kind: 'button' } },
        { do: 'read_table', table: 'table', key_column: 'ID', save_as: 'orders' }]) } },
      { capability: salesWorkbookTarget, inputs: { approved, browser: step(1), table: fixed('orders'), sample: fixed([row({})]),
        mapping: { source: 'run', path: ['mapping'] }, settings: fixed({}), grant: fixed(grant) } },
    ],
  };
  const check = (value: object) => checkWorkflow(readWorkflow(Buffer.from(JSON.stringify(value))));
  assert.deepEqual(check(definition).hostGrants, [{ id: grant, kind: 'folder', mode: 'read-write' }]);
  const rejected = (value: object, at: string) => assert.throws(() => check(value), (error: unknown) =>
    error instanceof HttpError && error.detail.code === 'workflow-definition-invalid' && error.detail.params?.at === at);
  rejected({ ...definition, outputs: { raw: step(1) } }, 'outputs');
  // The web list only informs the review since 2026-11-30: a site outside it is accepted and added to the review.
  assert.equal(check({ ...definition, web: { origins: ['https://other.example.test'] } }).web?.origins.length, 2);
  // An absolute output folder replaces the 1.0.21 folder permission.
  const folder = { ...definition, steps: [definition.steps[0], definition.steps[1],
    { ...definition.steps[2], inputs: { ...definition.steps[2].inputs, grant: undefined, folder: fixed('D:/Reports/Sales') } }] };
  assert.deepEqual(check(folder).hostGrants, []);
  const [checkpoint, browser, report] = definition.steps;
  rejected({ ...definition, steps: [{ ...checkpoint, inputs: { ...checkpoint.inputs,
    fields: fixed([{ name: 'approved', kind: 'boolean', required: true, default: true }]) } }, browser, report] }, 'sales-workbook');
  rejected({ ...definition, steps: [checkpoint, browser,
    { capability: targets.model, inputs: { prompt: fixed('Summarize the rows'), input: step(1) } }, report] }, 'sales-workbook');
});

test('owner mapping normalizes case and spaces, accepts reversed two-word names, and keeps the first entry', () => {
  assert.deepEqual(mapOwner(' AVERY   stone ', mapping), { subDept: 'North', method: 'exact' });
  assert.deepEqual(mapOwner('Rivers Blake', mapping), { subDept: 'South', method: 'reversed' });
  assert.deepEqual(mapOwner('Moreno Casey', mapping), { subDept: 'West, Coast', method: 'reversed' });
  assert.equal(mapOwner('Unknown Person', mapping), undefined);
  assert.equal(mapOwner('Stone', mapping), undefined);
  assert.equal(mapping.owners.get('avery stone'), 'North');
  assert.deepEqual(mapping.header, ['Pers.No.', 'Employee', 'Sales Name / Owner', 'Department', 'Sub-Dept.']);
  assert.equal(mapping.rows.length, 4);
  assert.throws(() => readMapping('Sheet,Owners\r\nRow 1,Name,Team\r\nRow 2,A,B\r\n'), code('sales-mapping-columns'));
  assert.throws(() => readMapping('Sheet,Owners\r\nRow 1,Sales Name / Owner,Sub-Dept.\r\nRow 2,A,[formula omitted]\r\n'),
    code('sales-mapping-formula'));
  assert.throws(() => readMapping('Sheet,Owners\r\nRow 1,Sales Name / Owner,Sub-Dept.\r\n'), code('sales-mapping-empty'));
});

test('Net Value parsing handles thousands and decimal separators', () => {
  const amount = (text: string) => parseNetValue(text)?.text;
  assert.equal(amount('1,234.56 EUR'), '1234.56');
  assert.equal(amount('1.234,56 EUR'), '1234.56');
  assert.equal(amount('1 234,56 EUR'), '1234.56');
  assert.equal(amount('12,345 TWD'), '12345');
  assert.equal(amount('1.234 EUR'), '1234');
  assert.equal(amount('1,234,567.8 USD'), '1234567.8');
  assert.equal(amount('2,5 EUR'), '2.5');
  assert.equal(amount('15.5 usd'), '15.5');
  assert.equal(amount('-50.25 EUR'), '-50.25');
  assert.equal(amount('980 USD'), '980');
  assert.equal(parseNetValue('980 USD')?.currency, 'USD');
  for (const bad of ['n/a', 'EUR 100', '1,23,4 EUR', '1.234.5 EUR', '12 EURO', '']) assert.equal(parseNetValue(bad), undefined, bad);
});

test('EUR conversion rounds each line half up to the cent and totals sum the rounded lines', () => {
  const cents = (amount: string, rate: string) => formatCents(eurCents(parseDecimal(amount)!, parseDecimal(rate)!));
  assert.equal(cents('1.00', '0.125'), '0.13');
  assert.equal(cents('-1.00', '0.125'), '-0.13');
  assert.equal(cents('1.00', '0.124'), '0.12');
  assert.equal(cents('12345', '0.0285'), '351.83');
  assert.equal(cents('100', '1'), '100.00');
  const lines = enrich([row({ ID: '1', 'Net Value': '1.00 USD' }), row({ ID: '2', 'Net Value': '1.00 USD' })], mapping,
    { ...settings, rates: new Map([['EUR', parseDecimal('1')!], ['USD', parseDecimal('0.125')!]]) });
  // 0.13 + 0.13, not round(0.25).
  assert.equal(formatCents(summarize(lines).grand), '0.26');
});

test('Document Date accepts three formats and becomes a month', () => {
  assert.equal(parseDocumentDate('1.7.2026'), '2026-07-01');
  assert.equal(parseDocumentDate('07/31/2026'), '2026-07-31');
  assert.equal(parseDocumentDate('2026-12-05'), '2026-12-05');
  for (const bad of ['31.02.2026', '13/01/2026', '2026/07/01', 'soon', '']) assert.equal(parseDocumentDate(bad), undefined, bad);
  assert.deepEqual(filterDates(settings), { from: '01.07.2026', to: '30.06.2027' });
});

test('rows to confirm are flagged instead of disappearing from the summary', () => {
  const lines = enrich([
    row({ ID: '1', Owner: '' }), row({ ID: '2', Owner: 'Riley Unknown' }), row({ ID: '3', 'Net Value': '5 JPY' }),
    row({ ID: '4', 'Document Date': 'soon' }), row({ ID: '5', 'Net Value': 'n/a' }), row({ ID: '6' }),
  ], mapping, settings);
  assert.deepEqual(lines.map(line => line.flags), [[flags.blankOwner], [flags.unmatchedOwner], [flags.unsupportedCurrency],
    [flags.badDate], [flags.badAmount], []]);
  assert.equal(lines[0].summaryOwner, blankOwnerKey);
  assert.equal(lines[2].cents, undefined);
  const summary = summarize(lines);
  assert.deepEqual(summary.owners.map(owner => owner.owner), [blankOwnerKey, 'Avery Stone', 'Riley Unknown']);
  assert.equal(formatCents(summary.grand), '300.00');
});

test('reconciliation recomputes every cell and fails on a one-cent difference', () => {
  const lines = enrich([row({ ID: '1' }), row({ ID: '2', Owner: 'Blake Rivers', 'Document Date': '2026-08-02', 'Net Value': '10.10 USD' })],
    mapping, settings);
  const summary = summarize(lines);
  reconcile(lines, summary);
  const tampered = { ...summary, owners: summary.owners.map((owner, index) => index ? owner :
    { ...owner, months: new Map([...owner.months].map(([month, cents]) => [month, cents + 1n])) }) };
  assert.throws(() => reconcile(lines, tampered), code('sales-report-reconcile'));
  assert.throws(() => reconcile(lines, { ...summary, grand: summary.grand - 1n }), code('sales-report-reconcile'));
});

test('the report has AEP sheet names and columns, an owner by month summary and evaluated checks', () => {
  const rows = [
    row({ ID: '1', Owner: 'avery stone', 'Net Value': '1,000.00 EUR' }),
    row({ ID: '2', Owner: 'Rivers Blake', 'Document Date': '8/15/2026', 'Net Value': '100 USD' }),
    row({ ID: '3', Owner: '', 'Document Date': '2026-08-01', 'Net Value': '12,345 TWD' }),
    row({ ID: '4', Owner: 'Riley Unknown', 'Net Value': '5 JPY' }),
    row({ ID: '5', Owner: 'Riley Unknown', 'Document Date': 'soon' }),
  ];
  const report = buildSalesReport(rows, mapping, settings);
  const sheets = report.sheets({ id: 'workbook_verified', passed: true, detail: 'synthetic', critical: true });
  assert.deepEqual(sheets.map(sheet => sheet.name), [...salesSheets]);
  assert.deepEqual(sheets.map(sheet => sheet.rows[0].length), [11, 5, 19, 4, 3, 12, 14, 3]);
  assert.deepEqual(sheets[3].rows, [
    ['Owner', '2026-07', '2026-08', 'Total EUR'],
    [blankOwnerKey, { decimal: '0.00' }, { decimal: '351.83' }, { decimal: '351.83' }],
    ['avery stone', { decimal: '1000.00' }, { decimal: '0.00' }, { decimal: '1000.00' }],
    ['Rivers Blake', { decimal: '0.00' }, { decimal: '92.00' }, { decimal: '92.00' }],
    ['Grand Total', { decimal: '1000.00' }, { decimal: '443.83' }, { decimal: '1443.83' }],
  ]);
  assert.deepEqual(sheets[4].rows, [['Owner', 'Rows', '待確認'], ['Riley Unknown', 2, flags.unmatchedOwner]]);
  assert.equal(sheets[5].rows.length, 2);
  assert.deepEqual(sheets[6].rows[1].slice(-3), ['JPY', true, flags.unsupportedCurrency]);
  const detail = sheets[2].rows[2];
  assert.deepEqual(detail.slice(11), ['South', 'reversed', { decimal: '100' }, 'USD', { decimal: '92.00' }, '2026-08', '', 'Rivers Blake']);
  assert.deepEqual(sheets[2].rows[5].slice(17), [`${flags.unmatchedOwner}; ${flags.badDate}`, 'Riley Unknown']);
  const checks = Object.fromEntries(sheets[7].rows.slice(1).map(([id, passed]) => [id, passed]));
  assert.equal(checks.owners_mapped, false);
  assert.equal(checks.document_dates_parsed, false);
  assert.equal(checks.summary_reconciles, true);
  assert.equal(checks.workbook_verified, true);
  assert.equal(Object.keys(checks).length, 14);
  assert.deepEqual({ ...report.counts }, { rows: 5, uniqueIds: 5, unmatchedOwners: 1, blankOwners: 1, unsupportedCurrency: 1,
    unparsableDates: 1, unparsableAmounts: 0, notSummarized: 2, owners: 3, months: 2 });
  assert.equal(report.grandTotal, '1443.83');
  assert.ok(sheets.every(sheet => sheet.widths!.every(width => width! >= 10 && width! <= 45)));
});

test('critical checks fail the report', () => {
  assert.throws(() => buildSalesReport([row({ ID: '1' }), row({ ID: '1' })], mapping, settings), code('sales-report-check-failed', 'unique_ids'));
  assert.throws(() => buildSalesReport([row({ 'Document Date': '30.06.2026' })], mapping, settings),
    code('sales-report-check-failed', 'document_dates_in_range'));
  assert.throws(() => buildSalesReport([], mapping, settings), code('sales-report-check-failed', 'rows_read'));
});

test('column widths follow the first 100 rows and 30 columns', () => {
  assert.deepEqual(widths([['ID', 'x'.repeat(60)], [{ decimal: '123456789012.00' }, null]]), [17, 45]);
  assert.equal(widths([Array.from({ length: 40 }, () => 'v')]).length, 30);
});

test('the documented synthetic profile is valid', () => {
  const example = JSON.parse(readFileSync(new URL('../../config/company-workflows.synthetic-sales-orders.json', import.meta.url), 'utf8'));
  const profile = example['sales-example'];
  assert.equal(parseBrowserScript(profile['sales.browser']).actions.at(-1)!.do, 'read_table');
  assert.equal(salesSettings(profile['sales.report']).rates.size, 3);
});

test('report settings are fixed values from the local profile', () => {
  const base = { dateFrom: '2026-07-01', dateTo: '2027-06-30', mapping: 'C:\\m.xlsx', output: 'C:\\o', rates: { EUR: '1' } };
  salesSettings(base);
  for (const bad of [{ dateFrom: '2026-7-1' }, { dateTo: '2026-06-30' }, { dateTo: '2028-07-01' }, { rates: { EUR: '1.1' } },
    { rates: { EUR: '1', usd: '1' } }, { rates: { EUR: '1', USD: '-1' } }, { mapping: '' }, { output: 3 }]) {
    assert.throws(() => salesSettings({ ...base, ...bad }), code('sales-profile-invalid'), JSON.stringify(bad));
  }
});
