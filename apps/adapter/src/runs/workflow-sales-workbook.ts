import { extname } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { convertWorkbook, uuid } from './attachments.ts';
import { buildSalesReport, readMapping, renderSalesWorkbook, salesColumns, salesPeriodAndRates, SalesReportError,
  type SalesRow } from './sales-orders-report.ts';
import type { WorkflowUploads } from './workflow-uploads.ts';

export const salesWorkbookTarget = 'office/sales-orders-workbook@1.0.0';
export const salesWorkbookGrant = (value: unknown) => typeof value === 'string' && uuid.test(value)
  ? { id: value, kind: 'folder' as const, mode: 'read-write' as const } : undefined;
/** An absolute local output folder for the report (no folder permission since 2026-11-30). */
export const salesWorkbookFolder = (value: unknown) => typeof value === 'string' && value.length <= 2048 &&
  /^[a-z]:[\\/]/i.test(value) && !/[\x00-\x1f<>:"|?*]/.test(value.slice(2)) ? value : undefined;

export function salesWorkbookInputs(inputs: Record<string, unknown>) {
  return typeof inputs.mapping === 'string' && uuid.test(inputs.mapping) &&
    typeof inputs.approved === 'boolean' && typeof inputs.table === 'string' && /^[a-z][a-z\d_]{0,63}$/.test(inputs.table) &&
    !!objectRecord(inputs.browser) && !!objectRecord(inputs.settings) && Array.isArray(inputs.sample) &&
    (inputs.grant === undefined || !!salesWorkbookGrant(inputs.grant)) &&
    (inputs.folder === undefined || !!salesWorkbookFolder(inputs.folder)) && (inputs.grant === undefined || inputs.folder === undefined);
}

export async function workflowSalesWorkbook(inputs: Record<string, unknown>, uploads: WorkflowUploads, preview: boolean) {
  const browser = objectRecord(inputs.browser)!;
  const tables = objectRecord(browser.tables);
  const previewSample = preview && browser.submitted === false;
  const rows = previewSample ? inputs.sample : tables?.[String(inputs.table)];
  const settings = objectRecord(inputs.settings)!;
  try {
    if (!Array.isArray(rows) || rows.some(row =>
      !objectRecord(row) || salesColumns.some(column => !Object.hasOwn(row, column) || typeof row[column] !== 'string'))) {
      throw new SalesReportError('sales-columns-missing');
    }
    const workbook = uploads.get(inputs.mapping);
    if (extname(workbook.name).toLowerCase() !== '.xlsx') throw new HttpError(422, 'workflow-upload-invalid');
    const sales = salesPeriodAndRates(settings.date_from, settings.date_to, { EUR: '1', USD: settings.usd, TWD: settings.twd });
    const projection = await convertWorkbook(workbook.bytes).catch(() => {
      throw new SalesReportError('sales-mapping-unavailable');
    });
    const built = buildSalesReport(rows as SalesRow[], readMapping(projection.toString('utf8')), sales);
    const { bytes, checks } = renderSalesWorkbook(built);
    const receipt = { written: false, previewSample, counts: built.counts, grandTotal: built.grandTotal,
      currency: 'EUR', checks, classification: 'confidential' };
    return { bytes, receipt };
  } catch (error) {
    if (error instanceof SalesReportError) {
      throw new HttpError(422, error.code === 'sales-report-reconcile' ? 'sales-orders-reconcile' : 'sales-orders-report',
        { reason: error.code, ...(error.detail && { check: error.detail }) });
    }
    throw error;
  }
}
