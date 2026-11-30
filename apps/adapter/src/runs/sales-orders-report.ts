// Typed port of the transform in dragon0816/agentic-engineering-platform's
// engineering/sap-sales-orders-report@1.0.9 Workflow, used with the rights holder's permission.
// The rules, sheet names and columns follow the accepted AEP run. Differences are deliberate:
// checks are evaluated, rows that cannot be summarized are flagged, and no raw export is persisted.
import { inspectStyledWorkbook, styledWorkbook, type ReportCell, type ReportSheet } from './workbook.ts';

export const salesColumns = ['ID', 'ERP Order ID', 'Description', 'Account', 'Primary Contact', 'Document Date',
  'Document Type', 'Discount (%)', 'Net Value', 'Owner', 'Sales Office'] as const;
export const salesSheets = ['Sales Orders - C4C Copy', 'Sales Name Dept Mapping', 'Enriched Detail', 'Monthly Owner Summary',
  'Unmatched Owners', 'Blank Owner 待確認', 'Unsupported Currency 待確認', 'Checks'] as const;
export const enrichedColumns = [...salesColumns, 'Sub-Dept', 'Mapping Method', 'Net Value Amount', 'Currency', 'EUR Net Value',
  'Document Month', '待確認', 'Summary Owner'] as const;
export const blankOwnerKey = '(blank Owner - 待確認)';
export const roundingPolicy = 'line_eur_rounded_to_cent_then_summarized';
export const flags = {
  blankOwner: '待確認 - blank Owner',
  unmatchedOwner: '待確認 - Unmatched Owner',
  unsupportedCurrency: '待確認 - Unsupported Currency',
  badDate: '待確認 - Unparsable Document Date',
  badAmount: '待確認 - Unparsable Net Value',
} as const;
const ownerHeaders = ['sales name / owner', 'sales name/owner'];
const subDeptHeaders = ['sub-dept.', 'sub-dept', 'sub dept', 'sub department'];

export class SalesReportError extends Error {
  readonly code: string;
  readonly detail?: string;
  constructor(code: string, detail?: string) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

/** An exact decimal: units / 10^scale. */
export type Decimal = { units: bigint; scale: number };
export type SalesRow = Record<(typeof salesColumns)[number], string>;
export type Mapping = { header: string[]; rows: string[][]; owners: Map<string, string> };
export type SalesSettings = { from: string; to: string; rates: Map<string, Decimal> };

export function parseDecimal(text: string): Decimal | undefined {
  const match = /^([+-]?)(\d{1,15})(?:\.(\d{1,12}))?$/.exec(text);
  if (!match) return;
  const fraction = match[3] ?? '';
  const units = BigInt(match[2] + fraction);
  return { units: match[1] === '-' ? -units : units, scale: fraction.length };
}

export function formatCents(cents: bigint) {
  const sign = cents < 0n ? '-' : '';
  const value = cents < 0n ? -cents : cents;
  return `${sign}${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

/** Multiplies and rounds to the cent, with ties away from zero like Python's ROUND_HALF_UP. */
export function eurCents(amount: Decimal, rate: Decimal) {
  const product = amount.units * rate.units;
  const scale = amount.scale + rate.scale;
  if (scale <= 2) return product * 10n ** BigInt(2 - scale);
  const divisor = 10n ** BigInt(scale - 2);
  const magnitude = product < 0n ? -product : product;
  const rounded = (magnitude + divisor / 2n) / divisor;
  return product < 0n ? -rounded : rounded;
}

export const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Parses "amount CUR". A separator followed by exactly three digits is a thousands separator when it is the
 * only separator kind; with both kinds present, the last one is the decimal separator.
 */
export function parseNetValue(text: string): { amount: Decimal; text: string; currency: string } | undefined {
  const match = /^([+-]?[\d.,'  ]*\d)\s*([A-Za-z]{3})$/.exec(text.trim().replace(/\s+/g, ' '));
  if (!match) return;
  const currency = match[2].toUpperCase();
  let digits = match[1].replace(/[  ']/g, '');
  const sign = /^[+-]/.test(digits) ? digits[0] : '';
  digits = digits.replace(/^[+-]/, '');
  const comma = digits.lastIndexOf(',');
  const dot = digits.lastIndexOf('.');
  let integer = digits;
  let fraction = '';
  const grouped = (value: string, separator: string) =>
    new RegExp(`^\\d{1,3}(?:\\${separator}\\d{3})+$`).test(value);
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? ',' : '.';
    const thousands = decimal === ',' ? '.' : ',';
    const at = digits.lastIndexOf(decimal);
    integer = digits.slice(0, at);
    fraction = digits.slice(at + 1);
    if (integer.includes(decimal) || !(grouped(integer, thousands) || /^\d+$/.test(integer))) return;
    integer = integer.replaceAll(thousands, '');
  } else if (comma >= 0 || dot >= 0) {
    const separator = comma >= 0 ? ',' : '.';
    const parts = digits.split(separator);
    if (parts.length > 2 || parts.at(-1)!.length === 3) {
      if (!grouped(digits, separator)) return;
      integer = digits.replaceAll(separator, '');
    } else {
      [integer, fraction] = parts;
    }
  }
  if (!/^\d+$/.test(integer) || !/^\d*$/.test(fraction)) return;
  const normalized = sign.replace('+', '') + integer.replace(/^0+(?=\d)/, '') + (fraction ? '.' + fraction : '');
  const amount = parseDecimal(normalized);
  return amount && { amount, text: normalized, currency };
}

function realDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Accepts dd.mm.yyyy, mm/dd/yyyy and yyyy-mm-dd and returns yyyy-mm-dd. */
export function parseDocumentDate(text: string) {
  const value = text.trim();
  const european = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  const american = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const parts: [number, number, number] | undefined = european ? [Number(european[3]), Number(european[2]), Number(european[1])] :
    american ? [Number(american[3]), Number(american[1]), Number(american[2])] :
      iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : undefined;
  if (!parts || !realDate(...parts)) return;
  const [year, month, day] = parts;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function csvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\r' && text[index + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; index++; }
    else cell += char;
  }
  if (quoted) throw new SalesReportError('sales-mapping-invalid');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Reads the first worksheet of the projected mapping workbook. The first mapping entry wins on duplicates. */
export function readMapping(projection: string): Mapping {
  const lines = csvRows(projection);
  if (lines[0]?.[0] !== 'Sheet') throw new SalesReportError('sales-mapping-invalid');
  const rows: string[][] = [];
  for (const line of lines.slice(1)) {
    if (!line.length || line.length === 1 && line[0] === '' || line[0] === 'Sheet') break;
    if (!/^Row \d+$/.test(line[0])) throw new SalesReportError('sales-mapping-invalid');
    rows.push(line.slice(1));
  }
  const [header = [], ...body] = rows;
  const find = (names: string[]) => header.findIndex(cell => names.includes(normalizeName(cell)));
  const ownerColumn = find(ownerHeaders);
  const subDeptColumn = find(subDeptHeaders);
  if (ownerColumn < 0 || subDeptColumn < 0) throw new SalesReportError('sales-mapping-columns');
  const owners = new Map<string, string>();
  for (const row of body) {
    const owner = normalizeName(row[ownerColumn] ?? '');
    if ([row[ownerColumn], row[subDeptColumn]].includes('[formula omitted]')) throw new SalesReportError('sales-mapping-formula');
    if (owner && !owners.has(owner)) owners.set(owner, (row[subDeptColumn] ?? '').trim());
  }
  if (!owners.size) throw new SalesReportError('sales-mapping-empty');
  return { header, rows: body.map(row => header.map((_, index) => row[index] ?? '')), owners };
}

export function mapOwner(owner: string, mapping: Mapping) {
  const key = normalizeName(owner);
  if (!key) return;
  const exact = mapping.owners.get(key);
  if (exact !== undefined) return { subDept: exact, method: 'exact' };
  const words = key.split(' ');
  if (words.length === 2) {
    const reversed = mapping.owners.get(`${words[1]} ${words[0]}`);
    if (reversed !== undefined) return { subDept: reversed, method: 'reversed' };
  }
}

type Line = { row: SalesRow; owner: string; subDept: string | null; method: string; amount?: string; currency: string;
  cents?: bigint; month?: string; date?: string; flags: string[]; summaryOwner: string };
export type SalesCheck = { id: string; passed: boolean; detail: string; critical: boolean };
type Summary = { months: string[]; owners: { owner: string; months: Map<string, bigint>; total: bigint }[];
  totals: Map<string, bigint>; grand: bigint };

export function enrich(rows: SalesRow[], mapping: Mapping, settings: SalesSettings): Line[] {
  return rows.map(row => {
    const owner = row.Owner.trim();
    const mapped = owner ? mapOwner(owner, mapping) : undefined;
    const value = parseNetValue(row['Net Value']);
    const rate = value && settings.rates.get(value.currency);
    const date = parseDocumentDate(row['Document Date']);
    const lineFlags: string[] = [];
    if (!owner) lineFlags.push(flags.blankOwner);
    else if (!mapped) lineFlags.push(flags.unmatchedOwner);
    if (!value) lineFlags.push(flags.badAmount);
    else if (!rate) lineFlags.push(flags.unsupportedCurrency);
    if (!date) lineFlags.push(flags.badDate);
    return { row, owner, subDept: mapped?.subDept ?? null, method: mapped?.method ?? '', amount: value?.text,
      currency: value?.currency ?? '', cents: value && rate ? eurCents(value.amount, rate) : undefined,
      date, month: date?.slice(0, 7), flags: lineFlags, summaryOwner: owner || blankOwnerKey };
  });
}

const included = (line: Line): line is Line & { cents: bigint; month: string } => line.cents !== undefined && line.month !== undefined;
const byOwner = (left: string, right: string) => {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a < b ? -1 : a > b ? 1 : left < right ? -1 : left > right ? 1 : 0;
};

export function summarize(lines: Line[]): Summary {
  const groups = new Map<string, Map<string, bigint>>();
  for (const line of lines.filter(included)) {
    const months = groups.get(line.summaryOwner) ?? new Map<string, bigint>();
    months.set(line.month, (months.get(line.month) ?? 0n) + line.cents);
    groups.set(line.summaryOwner, months);
  }
  const months = [...new Set([...groups.values()].flatMap(group => [...group.keys()]))].sort();
  const owners = [...groups.keys()].sort(byOwner).map(owner => {
    const values = groups.get(owner)!;
    return { owner, months: values, total: [...values.values()].reduce((sum, cents) => sum + cents, 0n) };
  });
  const totals = new Map(months.map(month => [month, owners.reduce((sum, owner) => sum + (owner.months.get(month) ?? 0n), 0n)]));
  return { months, owners, totals, grand: owners.reduce((sum, owner) => sum + owner.total, 0n) };
}

/** Recomputes every summary cell from the detail lines. Any difference of one cent fails the report. */
export function reconcile(lines: Line[], summary: Summary) {
  const detail = lines.filter(included);
  const expected = (owner?: string, month?: string) => detail.filter(line =>
    (owner === undefined || line.summaryOwner === owner) && (month === undefined || line.month === month))
    .reduce((sum, line) => sum + line.cents, 0n);
  const mismatches: string[] = [];
  for (const { owner, months, total } of summary.owners) {
    for (const month of summary.months) if ((months.get(month) ?? 0n) !== expected(owner, month)) mismatches.push(`${owner}:${month}`);
    if (total !== expected(owner) || total !== [...months.values()].reduce((sum, cents) => sum + cents, 0n)) mismatches.push(`${owner}:total`);
  }
  for (const month of summary.months) if (summary.totals.get(month) !== expected(undefined, month)) mismatches.push(`total:${month}`);
  if (summary.grand !== expected() || new Set(detail.map(line => line.summaryOwner)).size !== summary.owners.length) mismatches.push('grand');
  if (mismatches.length) throw new SalesReportError('sales-report-reconcile');
}

const cents = (value: bigint) => ({ decimal: formatCents(value) });
const copy = (row: SalesRow) => salesColumns.map(column => row[column]);

/** Column widths from the first 100 rows of the first 30 columns, between 10 and 45 characters. */
export function widths(rows: ReportCell[][]) {
  const result: (number | null)[] = [];
  for (const row of rows.slice(0, 100)) {
    row.slice(0, 30).forEach((cell, column) => {
      const text = cell === null ? '' : typeof cell === 'object' ? cell.decimal : String(cell);
      result[column] = Math.max(result[column] ?? 0, text.length);
    });
  }
  return Array.from(result, length => Math.min(45, Math.max(10, (length ?? 0) + 2)));
}

function numeric(text: string): ReportCell {
  return /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,12})?$/.test(text) ? { decimal: text } : text;
}

export function buildSalesReport(rows: SalesRow[], mapping: Mapping, settings: SalesSettings) {
  const ids = rows.map(row => row.ID.trim());
  const lines = enrich(rows, mapping, settings);
  const summary = summarize(lines);
  let reconciled = true;
  try { reconcile(lines, summary); }
  catch { reconciled = false; }
  const unmatched = new Map<string, number>();
  for (const line of lines) if (line.flags.includes(flags.unmatchedOwner)) unmatched.set(line.owner, (unmatched.get(line.owner) ?? 0) + 1);
  const blank = lines.filter(line => !line.owner);
  const unsupported = lines.filter(line => line.flags.includes(flags.unsupportedCurrency));
  const excluded = lines.filter(line => !included(line));
  const outside = lines.filter(line => line.date !== undefined && (line.date < settings.from || line.date > settings.to));
  const badDates = lines.filter(line => line.flags.includes(flags.badDate));
  const badAmounts = lines.filter(line => line.flags.includes(flags.badAmount));
  const roundingOk = lines.every(line => {
    if (line.cents === undefined) return true;
    const value = parseNetValue(line.row['Net Value'])!;
    const rate = settings.rates.get(value.currency)!;
    const exact = value.amount.units * rate.units * 100n;
    const scaled = line.cents * 10n ** BigInt(value.amount.scale + rate.scale);
    const half = 10n ** BigInt(value.amount.scale + rate.scale) / 2n;
    const difference = exact - scaled;
    return (difference < 0n ? -difference : difference) <= half;
  });
  const check = (id: string, passed: boolean, detail: string, critical = true): SalesCheck => ({ id, passed, detail, critical });
  const checks: SalesCheck[] = [
    check('rows_read', rows.length > 0, `${rows.length} rows read from the CRM table`),
    check('unique_ids', ids.every(Boolean) && new Set(ids).size === ids.length, `${new Set(ids).size} unique IDs`),
    check('document_dates_in_range', outside.length === 0, `${outside.length} rows outside ${settings.from} to ${settings.to}`),
    check('mapping_loaded', mapping.owners.size > 0, `${mapping.owners.size} mapped owners`),
    check('owners_mapped', unmatched.size === 0, `${unmatched.size} unmatched owners`, false),
    check('blank_owners_flagged', blank.every(line => line.flags.includes(flags.blankOwner)), `${blank.length} blank-owner rows`),
    check('unsupported_currency_flagged', unsupported.every(line => line.cents === undefined),
      `${unsupported.length} rows with an unsupported currency`),
    check('net_values_parsed', badAmounts.length === 0, `${badAmounts.length} unparsable Net Value rows`, false),
    check('document_dates_parsed', badDates.length === 0, `${badDates.length} unparsable Document Date rows`, false),
    check('excluded_rows_flagged', excluded.every(line => line.flags.length > 0), `${excluded.length} rows not in the summary`),
    check('line_rounding', roundingOk, roundingPolicy),
    check('summary_reconciles', reconciled, `grand total ${formatCents(summary.grand)} EUR against the detail lines`),
    check('summary_owner_totals', summary.owners.every(owner => owner.total === [...owner.months.values()].reduce((sum, c) => sum + c, 0n)),
      `${summary.owners.length} owners by ${summary.months.length} months`),
  ];
  const failed = checks.find(item => item.critical && !item.passed);
  if (failed) throw new SalesReportError(failed.id === 'summary_reconciles' ? 'sales-report-reconcile' : 'sales-report-check-failed', failed.id);
  const sheet = (name: string, sheetRows: ReportCell[][]): ReportSheet => ({ name, rows: sheetRows, widths: widths(sheetRows) });
  const sheets = (workbookCheck: SalesCheck) => [
    sheet(salesSheets[0], [[...salesColumns], ...rows.map(copy)]),
    sheet(salesSheets[1], [mapping.header, ...mapping.rows.map(row => row.map(numeric))]),
    sheet(salesSheets[2], [[...enrichedColumns], ...lines.map(line => [...copy(line.row), line.subDept, line.method,
      line.amount === undefined ? null : { decimal: line.amount }, line.currency || null,
      line.cents === undefined ? null : cents(line.cents), line.month ?? null, line.flags.join('; '), line.summaryOwner])]),
    sheet(salesSheets[3], [['Owner', ...summary.months, 'Total EUR'],
      ...summary.owners.map(owner => [owner.owner, ...summary.months.map(month => cents(owner.months.get(month) ?? 0n)), cents(owner.total)]),
      ['Grand Total', ...summary.months.map(month => cents(summary.totals.get(month)!)), cents(summary.grand)]]),
    sheet(salesSheets[4], [['Owner', 'Rows', '待確認'], ...[...unmatched].sort(([a], [b]) => byOwner(a, b))
      .map(([owner, count]) => [owner, count, flags.unmatchedOwner])]),
    sheet(salesSheets[5], [[...salesColumns, '待確認'], ...blank.map(line => [...copy(line.row), flags.blankOwner])]),
    sheet(salesSheets[6], [[...salesColumns, 'Currency', 'Unsupported Currency', '待確認'],
      ...unsupported.map(line => [...copy(line.row), line.currency, true, flags.unsupportedCurrency])]),
    sheet(salesSheets[7], [['check_id', 'passed', 'detail'], ...[...checks, workbookCheck].map(item => [item.id, item.passed, item.detail])]),
  ];
  return {
    sheets, checks, summary,
    counts: { rows: rows.length, uniqueIds: new Set(ids).size, unmatchedOwners: unmatched.size, blankOwners: blank.length,
      unsupportedCurrency: unsupported.length, unparsableDates: badDates.length, unparsableAmounts: badAmounts.length,
      notSummarized: excluded.length, owners: summary.owners.length, months: summary.months.length },
    grandTotal: formatCents(summary.grand),
  };
}

export function summaryTable(summary: Summary) {
  return { months: summary.months, rows: summary.owners.map(owner => ({ owner: owner.owner,
    months: Object.fromEntries(summary.months.map(month => [month, formatCents(owner.months.get(month) ?? 0n)])),
    total: formatCents(owner.total) })), grandTotal: formatCents(summary.grand) };
}

export function renderSalesWorkbook(built: ReturnType<typeof buildSalesReport>) {
  const verified = { id: 'workbook_verified', passed: true, detail: '8 sheets with the expected names and header rows', critical: true };
  const sheets = built.sheets(verified);
  const bytes = Buffer.from(styledWorkbook(sheets));
  const reopened = inspectStyledWorkbook(bytes);
  if (reopened.length !== sheets.length || reopened.some((sheet, index) => sheet.name !== sheets[index].name ||
      sheet.rows !== sheets[index].rows.length ||
      JSON.stringify(sheet.header) !== JSON.stringify(sheets[index].rows[0].filter(cell => typeof cell === 'string')))) {
    throw new SalesReportError('sales-report-check-failed', 'workbook_verified');
  }
  const checks = Object.fromEntries([...built.checks, verified].map(check => [check.id, check.passed]));
  return { bytes, checks };
}

function settingsText(item: unknown, max = 2048) {
  if (typeof item !== 'string' || !item.isWellFormed() || !item.trim() || item.length > max || item.includes('\0')) {
    throw new SalesReportError('sales-profile-invalid');
  }
  return item;
}

export function salesPeriodAndRates(dateFrom: unknown, dateTo: unknown, rates: unknown): SalesSettings {
  const from = parseDocumentDate(settingsText(dateFrom, 10));
  const to = parseDocumentDate(settingsText(dateTo, 10));
  const days = from && to ? (Date.parse(to) - Date.parse(from)) / 86_400_000 : -1;
  if (!from || !to || from !== dateFrom || to !== dateTo || days < 0 || days > 400) {
    throw new SalesReportError('sales-profile-invalid');
  }
  if (!rates || typeof rates !== 'object' || Array.isArray(rates) || Object.keys(rates).length > 32) {
    throw new SalesReportError('sales-profile-invalid');
  }
  const parsed = new Map(Object.entries(rates).map(([currency, rate]) => {
    const decimal = /^[A-Z]{3}$/.test(currency) ? parseDecimal(typeof rate === 'number' ? String(rate) : settingsText(rate, 32)) : undefined;
    if (!decimal || decimal.units <= 0n) throw new SalesReportError('sales-profile-invalid');
    return [currency, decimal];
  }));
  if (parsed.get('EUR')?.units !== 10n ** BigInt(parsed.get('EUR')?.scale ?? 0)) throw new SalesReportError('sales-profile-invalid');
  return { from, to, rates: parsed };
}

/** Validates the fixed report settings from the owner's local profile. */
export function salesSettings(value: Record<string, unknown>): SalesSettings & { mapping: string; output: string } {
  return { ...salesPeriodAndRates(value.dateFrom, value.dateTo, value.rates),
    mapping: settingsText(value.mapping), output: settingsText(value.output) };
}

/** The browser date filter values, dd.mm.yyyy like the CRM's date pickers. */
export function filterDates(settings: SalesSettings) {
  const format = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;
  return { from: format(settings.from), to: format(settings.to) };
}
