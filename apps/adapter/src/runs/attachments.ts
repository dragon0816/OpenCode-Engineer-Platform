import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { SessionPromptInput } from '@opencode/client';
import type { FileIdentity } from '../../../../packages/contracts/src/run.ts';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import type { Attachment, WebStore } from './web-store.ts';
import { checkDirectory, openWorkspaceFile, scopedPath, WorkspacePathError } from './workspace.ts';
import { createWorkspaceOutput, writeWorkspaceFile } from './workspace-write.ts';

export const MiB = 1024 * 1024;
export const maxUpload = 20 * MiB;
const quota = 200 * MiB;
export const maxProjection = MiB;
export const officeFileLimit = 500 * MiB;
export type OfficeFormat = 'xlsx' | 'docx' | 'pptx';
export type OfficeFile = { fd: number; size: number };
export class OfficeProjectionError extends Error {
  readonly issue: 'office-invalid' | 'office-limit' | 'office-timeout';

  constructor(issue: OfficeProjectionError['issue']) {
    super(issue);
    this.issue = issue;
  }
}
const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const slidesType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const officeTypes = new Map<string, { format: OfficeFormat; description: string }>([
  [workbookType, { format: 'xlsx', description: 'sheet/row CSV' }],
  [wordType, { format: 'docx', description: 'Word text and image descriptions' }],
  [slidesType, { format: 'pptx', description: 'PowerPoint slide text' }],
]);
export const proposalPackageType = 'application/x-oep-install-package';
const proposalExtensions = new Set(['.zip', '.oepapp', '.oepplugin', '.oepkb']);
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const jpeg = Buffer.from('ffd8ff', 'hex');
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const isAttachmentImage = (mime: string) => imageTypes.has(mime);
const media = (mime: string) => isAttachmentImage(mime) || mime === 'application/pdf';
const files = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.pdf', 'application/pdf'],
  ['.xlsx', workbookType], ['.docx', wordType], ['.pptx', slidesType],
]);
const textExtensions = new Set([
  '.txt', '.md', '.csv', '.htm', '.json', '.jsonc', '.yaml', '.yml', '.xml', '.log', '.ini', '.cfg', '.conf', '.toml', '.tsv',
  '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.c', '.h', '.cpp', '.hpp', '.cs', '.java', '.go', '.rs', '.ps1',
  '.sh', '.bat', '.sql', '.html', '.css', '.scpi', '.m',
]);
const textApplicationTypes = new Set([
  'application/json', 'application/jsonc', 'application/javascript', 'application/x-javascript', 'application/typescript',
  'application/xml', 'application/yaml', 'application/x-yaml', 'application/toml', 'application/sql',
  'application/x-python', 'application/x-powershell', 'application/x-sh', 'application/x-shellscript', 'application/x-bat',
]);
export const uploadExtensions = [...files.keys(), ...textExtensions, ...proposalExtensions];

export const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const sourceName = (id: string) => `attachments/${id}.source`;
const projectionName = (id: string) => `attachments/${id}.csv`;
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function openStoredAttachment(workspace: string, name: string, maximum: number, identity: FileIdentity) {
  // On Windows, updating the last-access time can also advance the change time.
  // Still pin the file and its contents, and check for metadata changes during the read.
  const expected = process.platform === 'win32' ? { ...identity, changed: undefined } : identity;
  return openWorkspaceFile(workspace, name, maximum, expected);
}

export function uploadName(encoded: string) {
  let name: string;
  try { name = decodeURIComponent(encoded); }
  catch { throw new HttpError(400, 'filename-invalid'); }
  if (!name || name !== name.trim() || name.length > 150 || name.includes('..') ||
      /[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new HttpError(400, 'filename-invalid');
  return name;
}

export function uploadType(name: string, declared: string) {
  const extension = extname(name).toLowerCase();
  const input = declared.split(';')[0].trim().toLowerCase();
  const generic = input === 'application/octet-stream';
  if (proposalExtensions.has(extension) && (generic || input === 'application/zip' ||
      input === 'application/x-zip-compressed' || input === proposalPackageType)) return proposalPackageType;
  // File pickers can report these extensions using their Windows media or executable associations.
  const ambiguous = extension === '.ts' && input === 'video/mp2t' || extension === '.bat' && input === 'application/x-msdownload';
  if (textExtensions.has(extension) && (generic || input.startsWith('text/') || textApplicationTypes.has(input) || ambiguous)) return 'text/plain';
  const mime = files.get(extension);
  if (mime && (generic || input === mime)) return mime;
  throw new HttpError(415, 'attachment-type');
}

function decodeText(bytes: Buffer) {
  try {
    const value = textDecoder.decode(bytes);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new Error('Invalid text');
    return value;
  } catch { throw new HttpError(422, 'attachment-text-encoding'); }
}

function startsWith(data: Buffer, signature: Buffer | string) {
  const expected = Buffer.from(signature);
  return data.subarray(0, expected.length).equals(expected);
}

export function convertWorkbook(data: Buffer): Promise<Buffer> {
  return convertOfficeAttachment(data, 'xlsx');
}

function convertOfficeAttachment(data: Buffer, format: OfficeFormat): Promise<Buffer> {
  return projectOfficeText(data, format).catch((error: unknown) => {
    if (format === 'docx') throw new HttpError(422, 'word-conversion-unavailable');
    if (format === 'pptx') throw new HttpError(422, 'slides-conversion-unavailable');
    throw new HttpError(422, error instanceof OfficeProjectionError && error.issue === 'office-timeout'
      ? 'excel-conversion-limit' : 'excel-conversion-unavailable');
  });
}

/** Projects an Office Open XML file to bounded UTF-8 text without opening Office: CSV rows, Word paragraphs or slides. */
export function projectOfficeText(data: Buffer | OfficeFile, format: OfficeFormat, timeout = 10_000, signal?: AbortSignal,
  biVisuals = false): Promise<Buffer> {
  const buffered = Buffer.isBuffer(data);
  const deadline = AbortSignal.timeout(timeout);
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline;
  return new Promise((resolve, reject) => {
    stop.throwIfAborted();
    const worker = spawn(process.env.OEP_PYTHON || 'python',
      ['-I', '-B', atRepo('workers/office/xlsx_to_text.py'), ...format === 'docx' ? ['--word'] : format === 'pptx' ? ['--pptx'] : [],
        ...buffered ? [] : ['--file-stdin'], ...biVisuals ? ['--bi-visuals'] : []], {
      windowsHide: true, signal: stop, stdio: [buffered ? 'pipe' : data.fd, 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH },
    });
    const parts: Buffer[] = [];
    let size = 0;
    worker.stdout!.on('data', (part: Buffer) => {
      size += part.length;
      if (size > maxProjection) worker.kill();
      else parts.push(part);
    });
    worker.on('error', () => { /* The close event also fires after a spawn failure or abort. */ });
    worker.once('close', code => {
      if (deadline.aborted) reject(new OfficeProjectionError('office-timeout'));
      else if (size > maxProjection || code === 2) reject(new OfficeProjectionError('office-limit'));
      else if (code !== 0 || stop.aborted) reject(new OfficeProjectionError('office-invalid'));
      else resolve(Buffer.concat(parts, size));
    });
    worker.stdin?.on('error', () => { /* The worker exit controls the result. */ });
    if (buffered) worker.stdin?.end(data);
  });
}

export function validateAttachment(data: Buffer, mime: string) {
  if (mime === 'text/plain' || mime === 'text/html') decodeText(data);
  else if (mime === 'image/png' && (!startsWith(data, png) || data.subarray(12, 16).toString() !== 'IHDR') ||
    mime === 'image/jpeg' && !startsWith(data, jpeg) ||
    mime === 'image/gif' && !(startsWith(data, 'GIF87a') || startsWith(data, 'GIF89a')) ||
    mime === 'image/webp' && !(startsWith(data, 'RIFF') && data.subarray(8, 12).toString() === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(data.subarray(12, 16).toString())) ||
    mime === 'application/pdf' && !startsWith(data, '%PDF-') ||
    officeTypes.has(mime) && !startsWith(data, Buffer.from('504b0304', 'hex')) ||
    mime === proposalPackageType && !startsWith(data, Buffer.from('504b0304', 'hex')) && !startsWith(data, 'OEPKB/1\n')) {
    throw new HttpError(415, 'attachment-type-mismatch');
  }
}

export function publicAttachment(record: Attachment) {
  return { id: record.id, name: record.name, mime: record.mime, bytes: record.original.bytes,
    createdAt: Number(BigInt(record.original.created) / 1_000_000n), sha256: record.original.sha256, converted: Boolean(record.projection), projectionSha256: record.projection?.sha256 };
}

function restoreEmptyDirectory(parent: string, name: string) {
  const path = scopedPath(parent, name);
  if (process.platform === 'win32') {
    // Create relative to the verified parent handle, so a swapped parent cannot redirect the write.
    try { createWorkspaceOutput(parent, name); }
    catch (error) {
      if (!(error instanceof WorkspacePathError) || !lstatSync(path, { throwIfNoEntry: false })) throw error;
    }
  } else {
    checkDirectory(parent);
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
}

function attachmentDirectory(workspace: string) {
  const folder = scopedPath(workspace, 'attachments');
  if (!lstatSync(folder, { throwIfNoEntry: false })) {
    // File-only backups omit empty directories even when the session record survives.
    if (!lstatSync(workspace, { throwIfNoEntry: false })) restoreEmptyDirectory(dirname(workspace), basename(workspace));
    restoreEmptyDirectory(workspace, 'attachments');
  }
  checkDirectory(folder);
  return folder;
}

/** The step of an owner upload that failed, kept for the upload diagnostics (never the path itself). */
export type UploadStage = 'folder' | 'write' | 'verify' | 'record';
const uploadStages = new WeakMap<object, UploadStage>();

function markUploadStage(error: unknown, stage: UploadStage) {
  if (typeof error === 'object' && error !== null && !uploadStages.has(error)) uploadStages.set(error, stage);
}

export function uploadStage(error: unknown) {
  return typeof error === 'object' && error !== null ? uploadStages.get(error) : undefined;
}

function stagedStep<T>(stage: UploadStage, step: () => T) {
  try { return step(); }
  catch (error) {
    markUploadStage(error, stage);
    throw error;
  }
}

export class AttachmentService {
  private pending = 0;
  private readonly store: WebStore;

  constructor(store: WebStore) { this.store = store; }

  importVerified(sessionID: string, workspace: string, record: Pick<Attachment, 'name' | 'mime'>, data: Buffer, projection?: Buffer) {
    const id = randomUUID();
    const root = scopedPath(workspace, 'attachments');
    const folder = { root, inode: String(checkDirectory(root).ino) };
    const original = writeWorkspaceFile(folder, `${id}.source`, data, maxUpload, 'copy');
    const converted = projection && writeWorkspaceFile(folder, `${id}.csv`, projection, maxProjection, 'copy');
    this.store.saveAttachment(sessionID, { id, ...record, original, projection: converted });
    return id;
  }

  async upload(sessionID: string, workspace: string, name: string, mime: string, bytes: number, body: () => Promise<Buffer>,
    ownerUpload = true, authorize?: () => void) {
    if (this.pending >= 3) throw new HttpError(429, 'upload-busy');
    if (this.store.attachmentBytes(sessionID) + bytes > quota) throw new HttpError(413, 'session-storage-full');
    this.pending++;
    try {
      const data = await body();
      validateAttachment(data, mime);
      const office = officeTypes.get(mime);
      const projection = office && await convertOfficeAttachment(data, office.format);
      authorize?.();
      if (this.store.attachmentBytes(sessionID) + data.length + (projection?.length ?? 0) > quota) {
        throw new HttpError(413, 'session-storage-full');
      }
      const id = randomUUID();
      const paths: string[] = [];
      const folder = stagedStep('folder', () => attachmentDirectory(workspace));
      let stage: UploadStage = 'write';
      const save = (name: string, bytes: Buffer) => {
        stage = 'write';
        const path = scopedPath(workspace, name);
        const temporary = scopedPath(workspace, `attachments/staging-${randomUUID()}.tmp`);
        const fd = openSync(temporary, 'wx', 0o600);
        paths.push(temporary);
        try { writeFileSync(fd, bytes); }
        finally { closeSync(fd); }
        renameSync(temporary, path);
        paths[paths.length - 1] = path;
        stage = 'verify';
        return openWorkspaceFile(workspace, name, maxUpload).identity;
      };
      try {
        const original = save(sourceName(id), data);
        const converted = projection ? save(projectionName(id), projection) : undefined;
        const record = { id, name, mime, original, projection: converted };
        stage = 'record';
        this.store.saveAttachment(sessionID, record, ownerUpload);
        return publicAttachment(record);
      } catch (error) {
        markUploadStage(error, stage);
        try {
          checkDirectory(folder);
          for (const path of paths) unlinkSync(path);
        } catch { /* Startup removes unreferenced files. */ }
        throw error;
      }
    } finally { this.pending--; }
  }

  /**
   * An attachment of the conversation by its ID, or the latest one with that file name. Attachment IDs stay valid for the
   * whole conversation, so a later turn (for example a builder trial) can use a file the owner attached earlier.
   */
  find(sessionID: string, reference: string) {
    if (uuid.test(reference)) return this.store.attachment(sessionID, reference);
    const name = reference.trim().toLowerCase();
    return this.store.attachments(sessionID).findLast(item => item.name.toLowerCase() === name);
  }

  /** The conversation's attachments for the model: ID, file name and type, newest last. */
  listing(sessionID: string, except: readonly string[] = [], limit = 30) {
    return this.store.attachments(sessionID).filter(item => !except.includes(item.id)).slice(-limit)
      .map(({ id, name, mime }) => `${id} · ${JSON.stringify(name)} · ${mime}`);
  }

  read(sessionID: string, workspace: string, id: string, preview: boolean) {
    const record = this.store.attachment(sessionID, id);
    if (!record) throw new HttpError(404, 'session-attachment-not-found');
    const projection = preview && record.projection;
    const identity = projection || record.original;
    try {
      const { data } = openStoredAttachment(workspace, projection ? projectionName(id) : sourceName(id),
        preview && !media(record.mime) && !/\.html?$/i.test(record.name) ? maxProjection : maxUpload, identity);
      return { data, name: record.name, sha256: identity.sha256, mime: projection ? 'text/plain' : record.mime };
    } catch { throw new HttpError(409, 'attachment-preview-unavailable'); }
  }

  remove(sessionID: string, workspace: string, id: string) {
    if (!this.store.deleteAttachment(sessionID, id)) throw new HttpError(404, 'session-attachment-not-found');
    try { this.clean(sessionID, workspace); }
    catch { /* Startup retries cleanup of unreferenced files. */ }
  }

  clean(sessionID: string, workspace: string) {
    const folder = join(workspace, 'attachments');
    checkDirectory(folder);
    for (const name of readdirSync(folder)) {
      const [id, extension] = name.split('.');
      if (/^staging-[a-f\d-]+\.tmp$/.test(name) ||
          uuid.test(id) && name === `${id}.${extension}` && ['source', 'csv'].includes(extension) &&
          !this.store.attachment(sessionID, id)) unlinkSync(scopedPath(workspace, `attachments/${name}`));
    }
  }

  prompt(sessionID: string, workspace: string, references: string[]) {
    const parts: NonNullable<SessionPromptInput['files']>[number][] = [];
    const text: string[] = [];
    for (const { record, data, projection, decoded } of this.verifiedSelection(sessionID, workspace, references, true)) {
      if (record.mime === proposalPackageType) {
        text.push(`Install package ${JSON.stringify(record.name)} (owner review only). Attachment ID: ${record.id}.`);
        continue;
      }
      if (decoded === undefined) parts.push({ uri: `data:${record.mime};base64,${data.toString('base64')}`, name: record.name });
      else text.push(`Attachment ${JSON.stringify(record.name)} (${officeTypes.get(record.mime)?.description ??
        (projection ? 'sheet/row CSV' : 'UTF-8 text')}):\n${decoded}`);
    }
    return { files: parts, text: text.join('\n\n') };
  }

  *verifiedSelection(sessionID: string, workspace: string, references: readonly string[], allowPackages = false) {
    let mediaBytes = 0;
    let textBytes = 0;
    for (const id of references) {
      const record = this.store.attachment(sessionID, id);
      if (!record) throw new HttpError(404, 'session-attachment-not-found');
      if (record.mime === proposalPackageType && !allowPackages) throw new HttpError(415, 'attachment-type');
      try {
        const { data } = openStoredAttachment(workspace, sourceName(id), maxUpload, record.original);
        let projection: Buffer | undefined;
        let decoded: string | undefined;
        if (media(record.mime)) {
          mediaBytes += data.length;
          if (mediaBytes > 40 * MiB) throw new HttpError(413, 'message-media-limit');
        } else if (record.mime !== proposalPackageType) {
          projection = record.projection && openStoredAttachment(workspace, projectionName(id), maxProjection, record.projection).data;
          const bytes = projection ?? data;
          textBytes += bytes.length;
          if (textBytes > maxProjection) throw new HttpError(413, 'message-text-limit');
          decoded = decodeText(bytes);
        }
        yield { record, data, projection, decoded };
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(409, 'attachment-changed');
      }
    }
  }
}
