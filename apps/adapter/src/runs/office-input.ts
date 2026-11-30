import { extname } from 'node:path';
import { objectRecord } from '../opencode/tool-transport.ts';
import { uuid } from './attachments.ts';
import type { HostGrantNeed } from './host-grants.ts';
import { scopedPath } from './workspace.ts';

export const officeTargets = {
  excelRead: 'office/excel-read@1',
  excelWrite: 'office/excel-write@1',
  word: 'office/word-fill@1',
  outlook: 'office/outlook-draft@1',
} as const;
export type OfficeTarget = typeof officeTargets[keyof typeof officeTargets];
export const isOfficeTarget = (value: string): value is OfficeTarget => Object.values(officeTargets).some(target => target === value);
/** Office operations that change something: an original workbook or a new Outlook draft. They run without a confirmation. */
export const officeChanges = (target: string) => target === officeTargets.excelWrite || target === officeTargets.outlook;
export const officeSkill = 'oep-office-automation';
export const officeFileLimit = 20 * 1024 * 1024;
const MAX_CELLS = 1000;
const MAX_PAYLOAD = 80_000;
const id = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const text = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length <= length && value.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]/.test(value);
const singleLine = (value: unknown, length: number): value is string => text(value, length) && !/[\r\n\t]/.test(value);
const email = (value: unknown): value is string => singleLine(value, 254) && /^[a-z\d.!#$%&'*+/=?^_{}|~-]+@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(value);

function file(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try { scopedPath('root', value, 'project-preview'); return true; }
  catch { return false; }
}

/**
 * Any local file the owner or agent names: an absolute drive or network path (owner directive 2026-11-30, no folder
 * permission step). Alternate data streams, wildcards and control characters are refused because they are not file names.
 */
export function localFile(value: unknown): value is string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > 2048 ||
      !/^(?:[a-z]:[\\/]|\\\\[^\\/?.][^\\/]*[\\/][^\\/]+[\\/])/i.test(value)) return false;
  const tail = value.slice(2);
  const name = value.split(/[\\/]/).at(-1) ?? '';
  return !/[\x00-\x1f\x7f<>:"|?*]/.test(tail) && Boolean(name) && !/[ .]$/.test(name) && !value.split(/[\\/]/).includes('..');
}

/** A request path: relative to a legacy granted folder when a grant ID is given, otherwise an absolute local path. */
const requestPath = (value: unknown, grant: unknown) => grant === undefined ? localFile(value) : file(value);

function rectangle(value: unknown) {
  const match = typeof value === 'string' && /^([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/.exec(value);
  if (!match) return;
  const column = (name: string) => Array.from(name).reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
  const left = column(match[1]), right = column(match[3] ?? match[1]);
  const top = Number(match[2]), bottom = Number(match[4] ?? match[2]);
  const width = right - left + 1, height = bottom - top + 1;
  if (right <= 16384 && bottom <= 1048576 && width >= 1 && height >= 1 && width * height <= MAX_CELLS) return { width, height };
}

type Cell = string | number | boolean | null;
const cell = (value: unknown): value is Cell => value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ||
  text(value, 4096);
type ExcelRequest = { path: string; sheet: string; range: string; recalculate?: boolean; values?: Cell[][] };
type WordRequest = { path: string; fields?: Record<string, string>; output?: string };
type OutlookRequest = { recipients: string[]; subject: string; body: string; attachments?: { grant?: string; path: string }[] };
/** `grant` is a legacy 1.0.21 folder or Outlook permission ID; without it, paths are absolute local paths. */
export type OfficeCall =
  { target: typeof officeTargets.excelRead | typeof officeTargets.excelWrite; grant?: string; request: ExcelRequest } |
  { target: typeof officeTargets.word; grant?: string; request: WordRequest } |
  { target: typeof officeTargets.outlook; grant?: string; attachmentGrants: string[]; request: OutlookRequest };

export function officeCall(target: OfficeTarget, args: Record<string, unknown>): OfficeCall | undefined {
  const { grant, attachmentGrants = [] } = args;
  const request = objectRecord(args.request);
  if (grant !== undefined && !id(grant) || !request || Buffer.byteLength(JSON.stringify(request)) > MAX_PAYLOAD) return;
  const granted = grant === undefined ? {} : { grant };
  if (target === officeTargets.outlook) {
    if (!only(request, ['recipients', 'subject', 'body', 'attachments']) || !Array.isArray(attachmentGrants) ||
        attachmentGrants.length > 10 || !attachmentGrants.every(id) || new Set(attachmentGrants).size !== attachmentGrants.length ||
        !Array.isArray(request.recipients) || request.recipients.length < 1 || request.recipients.length > 20 ||
        !request.recipients.every(email) || !singleLine(request.subject, 200) || !request.subject.trim() || !text(request.body, 16_000) ||
        request.attachments !== undefined && (!Array.isArray(request.attachments) || request.attachments.length > 10 ||
          !request.attachments.every(value => {
            const item = objectRecord(value);
            return item && only(item, ['grant', 'path']) && (item.grant === undefined ? localFile(item.path) :
              id(item.grant) && attachmentGrants.includes(item.grant) && file(item.path));
          }))) return;
    return { target, ...granted, attachmentGrants, request: request as OutlookRequest };
  }
  if (!requestPath(request.path, grant)) return;
  const extension = extname(request.path as string).toLowerCase();
  if (target === officeTargets.word) {
    const fields = objectRecord(request.fields);
    if (extension !== '.docx' || !only(request, ['path', 'fields', 'output']) ||
        request.fields !== undefined && (!fields || !Object.keys(fields).length || Object.keys(fields).length > 64 ||
          Object.entries(fields).some(([key, value]) => !/^[a-z][a-z\d_-]{0,63}$/i.test(key) || !text(value, 4096))) ||
        (request.fields === undefined) !== (request.output === undefined) ||
        request.output !== undefined && (!file(request.output) || !/^[a-z\d][a-z\d._-]{0,89}\.docx$/.test(request.output))) return;
    return { target, ...granted, request: request as WordRequest };
  }
  const range = rectangle(request.range);
  const writing = target === officeTargets.excelWrite;
  if (!['.xlsx', '.xls'].includes(extension) || !range || !singleLine(request.sheet, 31) ||
      !request.sheet.trim() || /[\\/:*?\[\]]/.test(request.sheet) ||
      !only(request, ['path', 'sheet', 'range', 'recalculate', ...writing ? ['values'] : []]) ||
      request.recalculate !== undefined && typeof request.recalculate !== 'boolean' ||
      writing && (!Array.isArray(request.values) || request.values.length !== range.height ||
        !request.values.every(row => Array.isArray(row) && row.length === range.width && row.every(cell)))) return;
  return { target, ...granted, request: request as ExcelRequest };
}

/** The legacy 1.0.21 permissions a call names, if any. A call with absolute paths names none. */
export function officeGrantNeeds(target: OfficeTarget, grant: unknown, attachmentGrants: unknown = []): HostGrantNeed[] | undefined {
  if (grant !== undefined && !id(grant)) return;
  if (target !== officeTargets.outlook) {
    return grant === undefined ? [] : [{ id: grant, kind: 'folder', mode: target === officeTargets.excelWrite ? 'read-write' : 'read' }];
  }
  if (!Array.isArray(attachmentGrants) || attachmentGrants.length > 10 || !attachmentGrants.every(id) ||
      new Set(attachmentGrants).size !== attachmentGrants.length || grant !== undefined && attachmentGrants.includes(grant)) return;
  return [...grant === undefined ? [] : [{ id: grant, kind: 'outlook', mode: 'drafts-only' } as const],
    ...attachmentGrants.map(id => ({ id, kind: 'folder', mode: 'read' } as const))];
}
