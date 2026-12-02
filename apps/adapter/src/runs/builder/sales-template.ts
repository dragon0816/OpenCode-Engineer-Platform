// The Sales OI template the capability builder adapts when an SOP asks for the Owner x month EUR workbook. It is the
// generated form of the hand-built sales-orders Workflow (company-sales-orders.ts): a checkpoint, the CRM browser step that
// searches and reads every page of the orders, and the eight-sheet workbook step. When the owner's local company profile
// holds the hand-built Workflow's browser script, the template uses those actions and sites, so the builder starts from
// selectors that already work against the owner's CRM.
import { objectRecord } from '../../opencode/tool-transport.ts';
import { parseBrowserScript } from '../browser-actions.ts';
import { salesColumns } from '../sales-orders-report.ts';
import { targets } from '../workflow-definition.ts';
import { salesWorkbookFolder, salesWorkbookTarget } from '../workflow-sales-workbook.ts';
import { openWorkspaceFile } from '../workspace.ts';

export type InstalledSalesScript = { profile: string; actions: unknown[]; origins: string[];
  /** The hand-built script's sign-in settings, so the drafted CRM step signs in the same way. */
  identityOrigins?: string[]; headless?: boolean; actionTimeoutSeconds?: number;
  defaults: { date_from?: string; date_to?: string; usd?: number; twd?: number } };

/** Values the builder may set when it creates a draft from the template (oep_build_from_template). */
export type SalesTemplateValues = { date_from?: string; date_to?: string; crm_from?: string; crm_to?: string; usd?: number; twd?: number };
export type TemplateLocale = 'zh-TW' | 'en';

/**
 * The template's own words (title, description, parameter labels, the checkpoint question and its answer) in the
 * conversation's language (field report on 1.0.38: English checkpoint text in a zh-TW UI). Only labels change: the steps,
 * bindings and the workbook stay the same in every language.
 */
export const salesTemplateText = {
  en: {
    title: 'Sales orders by owner and month (EUR)',
    description: 'Searches the CRM sales orders for the fiscal year, maps each owner to a department with the uploaded mapping ' +
      'workbook, and writes the Owner x month EUR workbook (eight sheets with checks). The owner confirms before the CRM search.',
    date_from: 'Fiscal year start', date_to: 'Fiscal year end',
    crm_from: 'Start date as typed in the CRM filter (DD.MM.YYYY)', crm_to: 'End date as typed in the CRM filter (DD.MM.YYYY)',
    usd: 'USD to EUR rate', twd: 'TWD to EUR rate', mapping: 'Owner to department mapping (.xlsx)',
    prompt: 'Search the CRM sales orders for the selected period and write a new Excel workbook?',
    proceed: 'Search the CRM and write the workbook',
  },
  'zh-TW': {
    title: '依負責人與月份統計的銷售訂單（EUR）',
    description: '依會計年度搜尋 CRM 銷售訂單，用上傳的對照表把每位負責人對應到部門，寫出「負責人 × 月份」EUR 活頁簿' +
      '（八個工作表，含檢查）。搜尋 CRM 前會先請你確認。',
    date_from: '會計年度開始日', date_to: '會計年度結束日',
    crm_from: 'CRM 篩選欄位輸入的開始日期（DD.MM.YYYY）', crm_to: 'CRM 篩選欄位輸入的結束日期（DD.MM.YYYY）',
    usd: 'USD 兌 EUR 匯率', twd: 'TWD 兌 EUR 匯率', mapping: '負責人與部門對照表（.xlsx）',
    prompt: '要搜尋所選期間的 CRM 銷售訂單，並寫出新的 Excel 活頁簿嗎？',
    proceed: '搜尋 CRM 並寫出活頁簿',
  },
} as const satisfies Record<TemplateLocale, Record<string, string>>;

const fixed = (value: unknown) => ({ source: 'fixed', value });
const isoDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) ? value : undefined;
const rate = (value: unknown) => {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
};

/**
 * The browser script of the hand-built sales-orders Workflow in the owner's local company profile
 * (`company-workflows.json`, key `sales.browser`), or undefined when there is none.
 */
export function installedSalesScript(root: string): InstalledSalesScript | undefined {
  let profiles: Record<string, unknown> | undefined;
  try { profiles = objectRecord(JSON.parse(openWorkspaceFile(root, 'company-workflows.json', 64 * 1024).data.toString('utf8'))); }
  catch { return undefined; }
  for (const [profile, value] of Object.entries(profiles ?? {})) {
    const settings = objectRecord(value);
    const browser = objectRecord(settings?.['sales.browser']);
    if (!browser) continue;
    try {
      const script = parseBrowserScript(browser);
      const report = objectRecord(settings?.['sales.report']);
      const rates = objectRecord(report?.rates);
      return { profile, actions: browser.actions as unknown[], origins: [...script.allowedOrigins, ...script.identityOrigins],
        identityOrigins: [...script.identityOrigins], headless: script.headless, actionTimeoutSeconds: script.actionTimeoutMs / 1000,
        defaults: { date_from: isoDate(report?.dateFrom), date_to: isoDate(report?.dateTo), usd: rate(rates?.USD), twd: rate(rates?.TWD) } };
    } catch { /* Try the next profile. */ }
  }
}

const syntheticActions = [
  { do: 'open', url: 'https://crm.example.com/sales/orders' },
  { do: 'wait_for', target: { css: 'main' }, value: '(?s).*Sales Orders.*' },
  { do: 'click', target: { label: 'Filters', kind: 'button' } },
  { do: 'fill', target: { label: 'Document Date From', kind: 'field' }, value: '{crm_from}' },
  { do: 'fill', target: { label: 'Document Date To', kind: 'field' }, value: '{crm_to}' },
  { do: 'click_wait_network', target: { label: 'Search', kind: 'button' } },
  { do: 'read_table', table: 'table.orders-body', header_table: 'table.orders-header', key_column: 'ID', max_pages: 200, max_rows: 10000,
    save_as: 'sales_orders_all_pages',
    pagination: { current: { css: 'input.page-current' }, total: { css: '.page-total' }, next: { label: 'Next page', kind: 'button' } } },
];

const syntheticRows = [
  ['SO-1001', 'ERP-9001', 'Synthetic order A', 'Example Account', 'Sample Contact', '2026-07-15', 'Standard Order', '0', '1,200.00 EUR', 'Avery Stone', 'Office A'],
  ['SO-1002', 'ERP-9002', 'Synthetic order B', 'Example Account', 'Sample Contact', '2026-08-03', 'Standard Order', '5', '980.10 USD', 'Blake Rivers', 'Office B'],
].map(row => Object.fromEntries(salesColumns.map((column, index) => [column, row[index]])));

/**
 * A complete Sales OI Workflow definition that passes the builder check once `identity` is the build's workflowId.
 * `folder` is the owner's absolute output folder; without it the run delivers the workbook as a download. `values` replace
 * the fiscal-year and rate defaults. `locale` picks the language of the template's labels and checkpoint (English by default).
 */
export function salesOrdersTemplate(installed?: InstalledSalesScript, identity = '<workflowId from oep_build_write>', folder?: string,
  values: SalesTemplateValues = {}, title?: string, locale: TemplateLocale = 'en') {
  const words = salesTemplateText[locale] ?? salesTemplateText.en;
  const actions = installed
    ? installed.actions.map(item => {
      const action = objectRecord(item);
      return action && typeof action.value === 'string'
        ? { ...action, value: action.value.replaceAll('{from}', '{crm_from}').replaceAll('{to}', '{crm_to}') } : item;
    })
    : syntheticActions;
  const table = actions.map(objectRecord).findLast(action => action?.do === 'read_table')?.save_as as string;
  const defaults = { ...installed?.defaults, ...values };
  const consent = { source: 'step', step_index: 0, path: ['proceed'] };
  const crmDate = (iso?: string) => iso && `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
  const parameter = (name: string, label: string, kind: string, value?: unknown) =>
    ({ name, label, kind, required: true, ...(value !== undefined && { default: value }) });
  const output = salesWorkbookFolder(folder);
  return {
    kind: 'workflow',
    metadata: { identity, title: title ?? words.title },
    description: words.description,
    parameters: [
      parameter('date_from', words.date_from, 'date', defaults.date_from),
      parameter('date_to', words.date_to, 'date', defaults.date_to),
      parameter('crm_from', words.crm_from, 'text', values.crm_from ?? crmDate(defaults.date_from)),
      parameter('crm_to', words.crm_to, 'text', values.crm_to ?? crmDate(defaults.date_to)),
      parameter('usd', words.usd, 'number', defaults.usd),
      parameter('twd', words.twd, 'number', defaults.twd),
      { name: 'mapping', label: words.mapping, kind: 'upload', required: true, accept: ['.xlsx'] },
    ],
    web: { origins: installed?.origins ?? ['https://crm.example.com'] },
    steps: [
      { capability: targets.checkpoint, inputs: {
        prompt: fixed(words.prompt),
        fields: fixed([{ name: 'proceed', label: words.proceed, kind: 'boolean', required: true }]) } },
      // The CRM step signs in like the hand-built Workflow: its signed-in Edge profile, Windows sign-in for the CRM and
      // identity sites, and its window and wait settings. Without a hand-built script the window is shown so the owner
      // can sign in, and each action waits up to 60 s.
      { capability: targets.web, inputs: { actions: fixed(actions), values: { source: 'run', path: [] }, consent,
        session: fixed({ profile: 'signed-in', identity_origins: installed?.identityOrigins ?? [], headless: installed?.headless ?? false,
          action_timeout_seconds: installed?.actionTimeoutSeconds ?? 60 }) } },
      { capability: salesWorkbookTarget, inputs: {
        mapping: { source: 'run', path: ['mapping'] }, settings: { source: 'run', path: [] },
        browser: { source: 'step', step_index: 1, path: [] }, table: fixed(table), sample: fixed(syntheticRows), approved: consent,
        ...(output && { folder: fixed(output) }) } },
    ],
    outputs: { report: { source: 'step', step_index: 2, path: [] } },
  };
}

export const salesOrdersGuide = `Sales OI from an SOP: adapt this template instead of writing a Workflow from scratch.
Plan first: oep_build_plan {"name":"<kebab-case>","template":"sales-orders","title":"...","steps":[...],"parameters":[...],
"questions":[...],"operations":[...]}, then oep_build_assemble {"build":"<id>"} (template, values, operations, check and a trial
with the attached mapping in one call). Without a plan, create the draft with oep_build_from_template {"kind":"sales-orders","name":"<kebab-case>","parameters":{...},"folder":"..."}
(OEP writes the whole file), then change it with small oep_build_patch operations. Never resend the whole file.

- Keep the graph: step 0 the checkpoint, step 1 the CRM browser step (consent = the checkpoint answer), step 2
  ${salesWorkbookTarget} last. The workbook reads the CRM rows from the browser step result (\`browser\`) and the
  \`read_table\` result named by \`table\`. \`sample\` holds synthetic rows that only previews use; it is never the data source.
- Browser actions: follow the SOP's steps in order (open the order list, open the filters, fill the date range, search, read
  every page with read_table and pagination). Use the labels and selectors the SOP names. Keep the step's \`session\`: it signs
  in to the CRM like the hand-built sales-orders Workflow (same browser profile and sign-in settings). The CRM search is planned in a
  preview and runs only in an owner run after the checkpoint. \`{name}\` placeholders take run parameters (values: all run
  parameters); \`crm_from\` and \`crm_to\` are the dates as the CRM filter expects them.
- Parameters: set the owner's fiscal year (date_from, date_to, crm_from, crm_to) and the USD and TWD rates as defaults.
  \`mapping\` stays a required .xlsx upload. Read these columns per row: ${salesColumns.join(', ')}.
- Output: add \`"folder": {"source":"fixed","value":"<absolute output folder>"}\` to the workbook step when the owner gave a
  folder; without it the run delivers the workbook as a download.
- After oep_build_from_template, run oep_build_check and fix every finding with oep_build_patch until the result is pass.
  Trial it with oep_build_trial and uploads: {"mapping": "<attachment ID or file name from this conversation>"}.`;
