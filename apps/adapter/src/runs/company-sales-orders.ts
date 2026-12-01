// Runs the two fixed steps of engineering/sap-sales-orders-report. All company values come from the owner's
// local company-workflows.json profile: the browser script under "sales.browser" and the report under "sales.report".
import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { edgeExecutable } from '../../../launcher/src/edge-cdp.ts';
import { HttpError } from '../http/errors.ts';
import { convertWorkbook } from './attachments.ts';
import { BrowserOperateError, operateBrowser, parseBrowserScript, type ActionProgress, type BrowserAction, type BrowserScript,
  type TableRow } from './browser-operate.ts';
import { browserFailureDetail, detailParams, type BrowserFailureDetail, type WebSession } from './browser-actions.ts';
import { webStepFailure } from './workflow-web.ts';
import { companyProfile, readCompanyProfile, record } from './company-connectors.ts';
import { buildSalesReport, filterDates, readMapping, renderSalesWorkbook, salesColumns, salesSettings, SalesReportError, summaryTable,
  type SalesRow } from './sales-orders-report.ts';
import { canonicalWorkspaceDirectory, checkDirectory, openWorkspaceFile } from './workspace.ts';
import { writeWorkspaceFile } from './workspace-write.ts';

type RecordValue = Record<string, unknown>;
const tableName = 'sales_orders_all_pages';
const mappingLimit = 20 * 1024 * 1024;
const reportLimit = 20 * 1024 * 1024;
const previewSummaryLimit = 16 * 1024;

export const browserFailure = (code: string, action?: number, detail?: BrowserFailureDetail) =>
  new HttpError(422, 'sales-orders-browser', { reason: code, ...(action !== undefined && { action }), ...detailParams(detail) });
export const reportFailure = (code: string, check?: string) =>
  new HttpError(422, code === 'sales-report-reconcile' ? 'sales-orders-reconcile' : 'sales-orders-report',
    { reason: code, ...(check && { check }) });

function profileName(value: unknown) {
  if (typeof value !== 'string' || !companyProfile.test(value)) throw reportFailure('sales-profile-invalid');
  return value;
}

const digest = (rows: unknown) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');

function stamp(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export type SalesOrdersOptions = { edge?: () => string | undefined; browserArguments?: string[]; now?: () => Date;
  convert?: (data: Buffer) => Promise<Buffer> };

export class SalesOrdersService {
  private readonly root: string;
  private readonly options: SalesOrdersOptions;
  // Rows read from the CRM stay in memory for the current run only. They are never written to the run record.
  private readonly reads = new Map<string, { profile: string; rows: SalesRow[]; sha256: string }>();

  constructor(dataRoot: string, options: SalesOrdersOptions = {}) {
    this.root = dataRoot;
    this.options = options;
  }

  private settings(profile: string) {
    let configured: RecordValue;
    try { configured = readCompanyProfile(this.root, profile); }
    catch { throw reportFailure('sales-profile-missing'); }
    let report;
    try { report = salesSettings(record(configured['sales.report'])); }
    catch (error) { throw reportFailure(error instanceof SalesReportError ? error.code : 'sales-profile-invalid'); }
    let script;
    try { script = parseBrowserScript(configured['sales.browser']); }
    catch { throw browserFailure('browser_script_invalid'); }
    return { report, script };
  }

  /** Step 1: read the CRM sales orders table with the owner's browser script. */
  async read(request: RecordValue, runId: string, signal: AbortSignal, progress?: ActionProgress) {
    const profile = profileName(request.profile);
    const { report, script } = this.settings(profile);
    const binary = (this.options.edge ?? edgeExecutable)();
    if (!binary) throw browserFailure('browser_unavailable');
    let result;
    try {
      result = await operateBrowser({ binary, profile: this.profile(), script,
        values: filterDates(report), signal, extraArguments: this.options.browserArguments, progress });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof BrowserOperateError) {
        throw browserFailure(error.code, error.action,
          browserFailureDetail(script.actions, error.action, script.actionTimeoutMs, error.field, error.page));
      }
      throw browserFailure('browser_action_failed');
    }
    const table: TableRow[] | undefined = result.tables[tableName];
    if (!table) throw browserFailure('browser_table_missing');
    const missing = salesColumns.filter(column => table.some(row => !Object.hasOwn(row, column)));
    if (missing.length) throw reportFailure('sales-columns-missing');
    const rows = table.map(row => Object.fromEntries(salesColumns.map(column => [column, row[column]])) as SalesRow);
    const sha256 = digest(rows);
    this.reads.set(runId, { profile, rows, sha256 });
    return { profile, rows: rows.length, pages: result.pages[tableName], sha256, finalUrl: result.finalUrl };
  }

  /** The Edge profile that keeps the company sign-in. The hand-built Workflow and signed-in Workflow steps share it. */
  private profile() {
    return join(this.root, 'browser-operate', 'profile');
  }

  /**
   * A generated Workflow's browser step with `session` set: it runs like the hand-built Workflow's CRM read, in the same
   * signed-in Edge profile, with Windows sign-in answered for the step's sites and the identity sites, the window shown or
   * hidden as the session says, and the session's wait per action. Any http or https site may still be opened.
   */
  async operate(actions: BrowserAction[], session: WebSession, origins: readonly string[], values: Record<string, string>,
    signal: AbortSignal, progress?: ActionProgress) {
    const binary = (this.options.edge ?? edgeExecutable)();
    const timeoutMs = session.actionTimeoutSeconds * 1000;
    if (!binary) throw webStepFailure(new BrowserOperateError('browser_unavailable'), actions, timeoutMs);
    const identityOrigins = new Set(session.identityOrigins);
    const script: BrowserScript = { allowedOrigins: new Set(origins.filter(origin => !identityOrigins.has(origin))), identityOrigins,
      anyOrigin: true, headless: session.headless, actionTimeoutMs: timeoutMs, actions };
    try {
      return await operateBrowser({ binary, profile: this.profile(), script, values, signal, extraArguments: this.options.browserArguments,
        progress });
    } catch (error) {
      signal.throwIfAborted();
      throw webStepFailure(error, actions, timeoutMs);
    }
  }

  /** Step 2: build the report. A preview only summarizes; a run writes a new workbook in the configured folder. */
  async report(read: RecordValue, preview: boolean, runId: string, signal: AbortSignal) {
    const held = this.reads.get(runId);
    if (!held || read.sha256 !== held.sha256 || read.profile !== held.profile || read.rows !== held.rows.length) {
      throw reportFailure('sales-read-unavailable');
    }
    const { report: settings } = this.settings(held.profile);
    if (!isAbsolute(settings.mapping) || !/\.xlsx$/i.test(settings.mapping) || !isAbsolute(settings.output)) {
      throw reportFailure('sales-profile-invalid');
    }
    let projection: string;
    try {
      const folder = canonicalWorkspaceDirectory(join(settings.mapping, '..'));
      const { data } = openWorkspaceFile(folder, settings.mapping.slice(settings.mapping.search(/[^\\/]+$/)), mappingLimit);
      projection = (await (this.options.convert ?? convertWorkbook)(data)).toString('utf8');
    } catch { throw reportFailure('sales-mapping-unavailable'); }
    signal.throwIfAborted();
    let built, workbook;
    try {
      built = buildSalesReport(held.rows, readMapping(projection), settings);
      workbook = renderSalesWorkbook(built);
    }
    catch (error) {
      if (error instanceof SalesReportError) throw reportFailure(error.code, error.detail);
      throw error;
    }
    const { bytes, checks } = workbook;
    const result = { rows: built.counts.rows, counts: built.counts, grandTotal: built.grandTotal, currency: 'EUR',
      dateFrom: settings.from, dateTo: settings.to, checks };
    if (preview) {
      const table = summaryTable(built.summary);
      const fits = Buffer.byteLength(JSON.stringify(table)) <= previewSummaryLimit;
      return { ...result, written: false, ...(fits ? { summary: table } : { summaryOmitted: true }) };
    }
    signal.throwIfAborted();
    const name = `sap_sales_orders_report_${stamp((this.options.now ?? (() => new Date()))())}.xlsx`;
    let identity;
    try {
      const output = canonicalWorkspaceDirectory(settings.output);
      // The writer never replaces an existing file, so every run creates a new workbook.
      identity = writeWorkspaceFile({ root: output, inode: String(checkDirectory(output).ino) }, name, bytes, reportLimit, 'external-copy');
      const written = openWorkspaceFile(output, name, reportLimit);
      if (written.identity.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('Report changed after writing');
    } catch { throw reportFailure('sales-output-unavailable'); }
    return { ...result, written: true, file: name, bytes: bytes.length, sha256: identity.sha256 };
  }

  release(runId: string) {
    this.reads.delete(runId);
  }
}
