import { appendFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { maxUpload, uploadName, uploadStage, uploadType, type UploadStage } from '../runs/attachments.ts';
import { WorkspaceFileChanged, WorkspacePathError, WorkspaceProbeError } from '../runs/workspace.ts';
import type { ChatService } from './chat.ts';
import type { LocalReference } from '../runs/reference-ledger.ts';
import type { WebSession } from '../runs/web-store.ts';
import { header } from './auth.ts';
import { HttpError } from './errors.ts';

const clientUploadCodes = ['upload-client-file-read', 'upload-client-response', 'upload-client-unexpected'] as const;
type ClientUploadCode = typeof clientUploadCodes[number];
type ServerUploadCode = 'upload-storage-unavailable' | 'upload-storage-full' | 'upload-busy' | 'upload-incomplete';

const errnoIssues = ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EBUSY', 'EROFS', 'EIO', 'ENOSPC', 'EDQUOT', 'ECONNRESET'] as const;
const sqliteIssues: Record<number, string> = { 5: 'sqlite-busy', 6: 'sqlite-locked', 8: 'sqlite-readonly', 10: 'sqlite-ioerr',
  13: 'sqlite-full', 14: 'sqlite-cantopen' };
/** Fixed classes of a failed upload for the audit log and Doctor. They never carry a path, a file name or error text. */
export const uploadIssues = ['probe-timeout', 'probe-python-missing', 'probe-acl-denied', 'unsafe-path', 'changed',
  ...errnoIssues.map(code => code.toLowerCase()), ...Object.values(sqliteIssues), 'other'] as const;
export const uploadStages: readonly UploadStage[] = ['folder', 'write', 'verify', 'record'];
export const uploadScopes = ['main', 'assistant'] as const;
export type UploadDiagnosis = { code: ServerUploadCode | 'upload-unexpected'; issue: string; stage?: UploadStage;
  scope?: typeof uploadScopes[number] };

function auditUpload(path: string, entry: { code: ClientUploadCode } | UploadDiagnosis) {
  const line = JSON.stringify({ event: 'attachment-upload-failed', ...entry, at: new Date().toISOString() });
  try { appendFileSync(path, line + '\n', { mode: 0o600 }); }
  catch { console.error(line); }
}

export function reportClientUpload(path: string, input: Record<string, unknown>) {
  const code = clientUploadCodes.find((code) => code === input.code);
  if (!code || Object.keys(input).length !== 1) throw new HttpError(400, 'invalid-json');
  auditUpload(path, { code });
}

function systemCodes(error: unknown) {
  const { code, errcode } = error instanceof Error ? error as NodeJS.ErrnoException & { errcode?: number } : {};
  // Extended SQLite result codes retain the primary result in the low byte.
  return { code, sqlite: code === 'ERR_SQLITE_ERROR' && errcode !== undefined ? errcode & 0xff : 0 };
}

function uploadSystemError(error: unknown): { status: number; code: ServerUploadCode } | undefined {
  const { code, sqlite } = systemCodes(error);
  if (code === 'ECONNRESET') return { status: 400, code: 'upload-incomplete' };
  if (sqlite === 5 || sqlite === 6) return { status: 429, code: 'upload-busy' };
  if (code === 'ENOSPC' || code === 'EDQUOT' || sqlite === 13) return { status: 507, code: 'upload-storage-full' };
  if (error instanceof WorkspacePathError || ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EBUSY', 'EROFS', 'EIO'].includes(code ?? '') ||
      [8, 10, 14].includes(sqlite)) return { status: 503, code: 'upload-storage-unavailable' };
}

/** The fixed class of an upload failure, so a hidden storage error can be told apart in the log and Doctor. */
export function uploadIssue(error: unknown): typeof uploadIssues[number] {
  if (error instanceof WorkspaceProbeError) return `probe-${error.kind}`;
  if (error instanceof WorkspaceFileChanged) return 'changed';
  if (error instanceof WorkspacePathError) return 'unsafe-path';
  const { code, sqlite } = systemCodes(error);
  const errno = errnoIssues.find(value => value === code);
  if (errno) return errno.toLowerCase() as typeof uploadIssues[number];
  return (sqliteIssues[sqlite] ?? 'other') as typeof uploadIssues[number];
}

export function uploadFailure(error: unknown, audit: string, context?: { scope?: UploadDiagnosis['scope'];
  report?: (diagnosis: UploadDiagnosis) => void }) {
  if (error instanceof HttpError) return error;
  const known = uploadSystemError(error);
  const diagnosis: UploadDiagnosis = { code: known?.code ?? 'upload-unexpected', issue: uploadIssue(error),
    ...(uploadStage(error) && { stage: uploadStage(error) }), ...(context?.scope && { scope: context.scope }) };
  auditUpload(audit, diagnosis);
  console.error(`OEP attachment upload failed: ${diagnosis.code} ${diagnosis.issue} at ${diagnosis.stage ?? 'request'} ` +
    `(${diagnosis.scope ?? 'unknown'} conversation)`);
  context?.report?.(diagnosis);
  return known ? new HttpError(known.status, known.code) : error;
}

export function upload(request: IncomingMessage, chat: ChatService, session: WebSession) {
  const rawLength = header(request, 'content-length');
  if (!/^\d{1,12}$/.test(rawLength) || header(request, 'transfer-encoding')) throw new HttpError(411, 'upload-length-required');
  const length = Number(rawLength);
  if (length > maxUpload) throw new HttpError(413, 'upload-too-large', { size: maxUpload / (1024 * 1024) });
  if (!length) throw new HttpError(400, 'upload-empty');
  if (header(request, 'content-encoding')) throw new HttpError(415, 'upload-encoding');
  const name = uploadName(header(request, 'x-oep-filename'));
  const mime = uploadType(name, header(request, 'content-type'));
  return chat.attachments.upload(session.id, chat.workspace(session), name, mime, length, async () => {
    const buffer = Buffer.alloc(length);
    let received = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      if (received + chunk.length > length) throw new HttpError(413, 'upload-length-mismatch');
      chunk.copy(buffer, received);
      received += chunk.length;
    }
    if (received !== length) throw new HttpError(400, 'upload-incomplete');
    return buffer;
  });
}

export async function attachLocalFiles(chat: ChatService, session: WebSession, paths: string[],
  access: { signal: AbortSignal; live: () => boolean; confidential: (file: LocalReference) => boolean; audit: string;
    diagnostics?: Parameters<typeof uploadFailure>[2] },
  directory?: boolean) {
  const references = chat.references!;
  const uploads: Awaited<ReturnType<typeof chat.attachments.upload>>[] = [];
  const local: LocalReference[] = [];
  const failures: { name: string; detail: HttpError['detail'] }[] = [];
  if (!paths.length) return { uploads, local, failures };
  const files = await references.inspectSelection(paths, access.signal, directory);
  const copies = files.flatMap((file) => {
    const size = file.identity.size ?? 0;
    if (!file.directory && size <= maxUpload && !access.confidential(file)) {
      try {
        const mime = uploadType(file.name, 'application/octet-stream');
        return [{ file, size, mime }];
      } catch (error) {
        if (!(error instanceof HttpError) || error.detail.code !== 'attachment-type') throw error;
      }
    }
    local.push(file);
    return [];
  });
  references.saveSelection(session.id, local, access.live, access.signal);
  for (const { file, size, mime } of copies) {
    if (!access.live() || access.signal.aborted) break;
    try {
      const name = uploadName(encodeURIComponent(file.name));
      if (!size) throw new HttpError(400, 'upload-empty');
      const authorize = () => {
        if (!access.live() || access.signal.aborted) throw new HttpError(404, 'session-not-found');
        if (access.confidential(file)) throw new HttpError(409, 'external-confidential');
      };
      authorize();
      uploads.push(await chat.attachments.upload(session.id, chat.workspace(session), name, mime, size,
        async () => (await references.readSelectedFile(file, access.signal)).bytes, true, authorize));
    } catch (error) {
      const failure = uploadFailure(error, access.audit, access.diagnostics);
      failures.push({ name: file.name, detail: (failure instanceof HttpError ? failure : new HttpError(500, 'unavailable')).detail });
    }
  }
  return { uploads, local, failures };
}

export function download(response: ServerResponse, chat: ChatService, session: WebSession, id: string) {
  const output = chat.download(session, id);
  sendDownload(response, output);
}

export function sendDownload(response: ServerResponse, output: { name: string; data: Buffer; sha256: string }, mime = 'application/octet-stream') {
  response.writeHead(200, {
    'Content-Type': mime,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(output.name).replace(/[!'()*]/g, (character) => '%' + character.charCodeAt(0).toString(16))}`,
    'Content-Length': output.data.length,
    'X-OEP-SHA256': output.sha256,
  }).end(output.data);
}
