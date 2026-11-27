import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

type Cell = string | number | boolean;
type Sheet = { name: string; rows: Cell[][] };
const ns = 'http://schemas.openxmlformats.org';
const spreadsheet = `${ns}/spreadsheetml/2006/main`;
const rel = `${ns}/officeDocument/2006/relationships`;
const rels = `${ns}/package/2006/relationships`;
const declaration = '<?xml version="1.0" encoding="UTF-8"?>';

function escapeXml(text: string) {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text)) throw new Error('Invalid XML text');
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function isCell(value: unknown): value is Cell {
  return typeof value === 'string' && value.length <= 512 || typeof value === 'number' && Number.isFinite(value) ||
    typeof value === 'boolean';
}

function checkSheets(value: unknown): asserts value is Sheet[] {
  if (!Array.isArray(value) || !value.length || value.length > 4) throw new Error('Invalid workbook sheets');
  const names = new Set<string>();
  for (const sheet of value) {
    if (!sheet || typeof sheet.name !== 'string' || !sheet.name || sheet.name.length > 31 ||
        /[\\/*?:\[\]]/.test(sheet.name) || names.has(sheet.name.toLowerCase()) ||
        !Array.isArray(sheet.rows) || !sheet.rows.length || sheet.rows.length > 20 ||
        !sheet.rows.every((row: unknown) => Array.isArray(row) && row.length > 0 && row.length <= 12 && row.every(isCell))) {
      throw new Error('Invalid workbook sheet');
    }
    names.add(sheet.name.toLowerCase());
  }
}

const workbookEntryTime = new Date(2000, 0, 1);

export function workbook(value: unknown) {
  checkSheets(value);
  return encodeWorkbook(value);
}

export function reportWorkbook(sheet: Sheet) {
  if (sheet.rows.length > 101 || sheet.rows.some(row => row.length > 12 || row.some(cell => typeof cell === 'string' && cell.length > 32_767))) {
    throw new Error('Invalid report workbook');
  }
  return encodeWorkbook([sheet]);
}

// Report sheets for fixed company Workflows. A decimal cell keeps an exact numeric text such as "12.30".
export type ReportCell = string | number | boolean | null | { decimal: string };
export type ReportSheet = { name: string; rows: ReportCell[][]; widths?: (number | null)[] };
export const reportLimits = { sheets: 16, rows: 20_000, columns: 64, text: 32_767 } as const;

function columnName(index: number) {
  let name = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + (value - 1) % 26) + name;
  }
  return name;
}

function checkReportSheets(value: ReportSheet[]) {
  if (!Array.isArray(value) || !value.length || value.length > reportLimits.sheets) throw new Error('Invalid report sheets');
  const names = new Set<string>();
  for (const sheet of value) {
    if (!sheet || typeof sheet.name !== 'string' || !sheet.name.trim() || sheet.name.length > 31 ||
        /[\\/*?:[\]]/.test(sheet.name) || names.has(sheet.name.toLowerCase()) || !Array.isArray(sheet.rows) ||
        sheet.rows.length > reportLimits.rows || sheet.widths !== undefined && (!Array.isArray(sheet.widths) ||
          sheet.widths.length > reportLimits.columns ||
          sheet.widths.some(width => width !== null && !(Number.isFinite(width) && width > 0 && width <= 255))) ||
        !sheet.rows.every(row => Array.isArray(row) && row.length <= reportLimits.columns && row.every(cell =>
          cell === null || typeof cell === 'boolean' || typeof cell === 'number' && Number.isFinite(cell) ||
          typeof cell === 'string' && cell.length <= reportLimits.text ||
          typeof cell === 'object' && /^-?\d{1,15}(?:\.\d{1,12})?$/.test(cell.decimal)))) {
      throw new Error('Invalid report sheet');
    }
    names.add(sheet.name.toLowerCase());
  }
}

/** Writes sheets whose first row is a styled header: bold, light yellow fill and centred text. */
export function styledWorkbook(value: ReportSheet[]) {
  checkReportSheets(value);
  const entries: Record<string, Uint8Array> = {};
  const add = (name: string, xml: string) => { entries[name] = strToU8(declaration + xml); };
  const format = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const part = (index: number) => `worksheets/sheet${index + 1}.xml`;
  const link = (id: number, kind: string, target: string) => `<Relationship Id="rId${id}" Type="${rel}/${kind}" Target="${target}"/>`;
  const sheets = value.map(({ name }, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`);
  const overrides = value.map((_, index) => `<Override PartName="/xl/${part(index)}" ContentType="${format}worksheet+xml"/>`);
  add('[Content_Types].xml', `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${format}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${format}styles+xml"/>${overrides.join('')}</Types>`);
  add('_rels/.rels', `<Relationships xmlns="${rels}">${link(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`);
  add('xl/workbook.xml', `<workbook xmlns="${spreadsheet}" xmlns:r="${rel}"><sheets>${sheets.join('')}</sheets></workbook>`);
  add('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${rels}">${value.map((_, index) =>
    link(index + 1, 'worksheet', part(index))).join('')}${link(value.length + 1, 'styles', 'styles.xml')}</Relationships>`);
  add('xl/styles.xml', `<styleSheet xmlns="${spreadsheet}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  value.forEach(({ rows, widths }, index) => {
    const columns = (widths ?? []).flatMap((width, column) => width === null ? [] :
      [`<col min="${column + 1}" max="${column + 1}" width="${width}" customWidth="1"/>`]);
    const data = rows.map((row, rowIndex) => {
      const style = rowIndex === 0 ? ' s="1"' : '';
      const cells = row.map((cell, column) => {
        const ref = `${columnName(column)}${rowIndex + 1}`;
        if (cell === null) return '';
        if (typeof cell === 'string') return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
        if (typeof cell === 'boolean') return `<c r="${ref}"${style} t="b"><v>${Number(cell)}</v></c>`;
        return `<c r="${ref}"${style}><v>${typeof cell === 'number' ? cell : cell.decimal}</v></c>`;
      }).join('');
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    }).join('');
    add(`xl/${part(index)}`, `<worksheet xmlns="${spreadsheet}">${columns.length ? `<cols>${columns.join('')}</cols>` : ''}<sheetData>${data}</sheetData></worksheet>`);
  });
  return zipSync(entries, { mtime: workbookEntryTime });
}

/** Reads back sheet names and first-row text from a workbook written by styledWorkbook. */
export function inspectStyledWorkbook(bytes: Uint8Array) {
  const files = unzipSync(bytes);
  const text = (name: string) => {
    const entry = files[name];
    if (!entry) throw new Error('Invalid report workbook');
    return strFromU8(entry);
  };
  const decode = (value: string) => value.replaceAll('&quot;', '"').replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&');
  const names = [...text('xl/workbook.xml').matchAll(/<sheet name="([^"]*)" sheetId="\d+" r:id="rId\d+"\/>/g)].map(match => decode(match[1]));
  return names.map((name, index) => {
    const xml = text(`xl/worksheets/sheet${index + 1}.xml`);
    const first = /<row r="1">(.*?)<\/row>/s.exec(xml)?.[1] ?? '';
    const header = [...first.matchAll(/<t xml:space="preserve">([^<]*)<\/t>/g)].map(match => decode(match[1]));
    return { name, header, rows: (xml.match(/<row r="\d+">/g) ?? []).length };
  });
}

function encodeWorkbook(value: Sheet[]) {
  const entries: Record<string, Uint8Array> = {};
  const add = (name: string, xml: string) => { entries[name] = strToU8(declaration + xml); };
  const sheetXML = value.map(({ name }, index) =>
    `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('');
  const part = (index: number) => `worksheets/sheet${index + 1}.xml`;
  const link = (id: number, kind: string, target: string) => `<Relationship Id="rId${id}" Type="${rel}/${kind}" Target="${target}"/>`;
  const links = value.map((_, index) => link(index + 1, 'worksheet', part(index))).join('');
  const format = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const overrides = value.map((_, index) => `<Override PartName="/xl/${part(index)}" ContentType="${format}worksheet+xml"/>`).join('');
  add('[Content_Types].xml', `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${format}sheet.main+xml"/>${overrides}</Types>`);
  add('_rels/.rels', `<Relationships xmlns="${rels}">${link(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`);
  add('xl/workbook.xml', `<workbook xmlns="${spreadsheet}" xmlns:r="${rel}"><sheets>${sheetXML}</sheets></workbook>`);
  add('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${rels}">${links}</Relationships>`);
  value.forEach(({ rows }, index) => {
    const data = rows.map((row, rowIndex) => {
      const cells = row.map((cell, column) => {
        const ref = `${String.fromCharCode(65 + column)}${rowIndex + 1}`;
        if (typeof cell === 'string') return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
        if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${Number(cell)}</v></c>`;
        return `<c r="${ref}"><v>${cell}</v></c>`;
      }).join('');
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    }).join('');
    add(`xl/${part(index)}`, `<worksheet xmlns="${spreadsheet}"><sheetData>${data}</sheetData></worksheet>`);
  });
  // A fixed entry time keeps the same workbook data byte-identical across runs.
  return zipSync(entries, { mtime: workbookEntryTime });
}
