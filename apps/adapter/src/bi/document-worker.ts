import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { atRepo } from '../../../launcher/src/paths.ts';
import { ocrFrameLimit, ocrMethods } from './document-ocr.ts';
import type { DocumentOcr, OcrProvenance } from './document-ocr.ts';
import type { OcrLine } from './windows-ocr.ts';
import type { BiSchemaTemplate } from '../../../../packages/knowledge/src/bi/schema-template.ts';
import type { ConvertManifest } from './convert-bundle.ts';
import { blockedExternalText } from '../runs/external-sources.ts';

export type Segment = { locator: string; text: string; title?: string; anchor?: string; empty?: boolean; unit?: 'blank' | 'unsupported';
  ocr?: OcrProvenance; lines?: OcrLine[]; width?: number; height?: number; visuals?: string[] };
export type PageStatus = { locator: string; status: 'text-layer' | 'local' | 'model' | 'failed'; unit?: 'blank';
  ocr?: OcrProvenance; warning?: string };
export type Projection = { sha256: string; title: string; segments: Segment[]; pages?: PageStatus[]; htmlVersion?: string; removedBlocks?: number;
  images?: { asset: string; urls: string[]; chart: boolean; embedded?: { mime: string; base64: string } }[];
  assets?: Record<string, string>; imageSources?: { asset: string; urls: string[] }[]; bundle?: ConvertManifest; sourceMarkdown?: string;
  sourceSegments?: Segment[]; inventory?: string[] };
export type CustomConvert = { files: ReadonlyMap<string, Uint8Array>; projection: Buffer };
export const convertAssetMethod = 'bi.asset';
export const convertImageLimit = 8 * 1024 * 1024;
export const convertAssetBudget = 32 * 1024 * 1024;

/** Handles belong to one worker invocation. The result returns metadata and the worker streams image bytes separately. */
export function convertAssetReceiver() {
  const assets = new Map<number, { mime: string; base64: string }>();
  const handles = new Map<string, number>();
  let total = 0;
  return {
    accept(params: Record<string, unknown>) {
      const { mime, base64 } = params;
      if (typeof mime !== 'string' || !/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(mime) ||
          typeof base64 !== 'string' || base64.length > Math.ceil(convertImageLimit / 3) * 4) {
        throw new DocumentWorkerError('limit');
      }
      const bytes = Buffer.from(base64, 'base64');
      if (!bytes.length || bytes.length > convertImageLimit) throw new DocumentWorkerError('limit');
      const digest = mime + ':' + createHash('sha256').update(bytes).digest('hex');
      const existing = handles.get(digest);
      if (existing !== undefined) return { handle: existing };
      if (assets.size >= 100 || total + bytes.length > convertAssetBudget) throw new DocumentWorkerError('limit');
      total += bytes.length;
      const handle = assets.size + 1;
      assets.set(handle, { mime, base64 });
      handles.set(digest, handle);
      return { handle };
    },
    restore<T>(value: T) {
      const images = (value as { images?: { embedded?: unknown; handle?: number }[] } | null)?.images;
      if (Array.isArray(images)) for (const image of images) {
        if (image.handle === undefined) continue;
        const asset = assets.get(image.handle);
        if (!asset) throw new DocumentWorkerError('invalid');
        image.embedded = asset;
        delete image.handle;
      }
      return value;
    },
  };
}
export type Chunk = { id: string; text: string }[];
export type Plan = { prompt: string; chunks: Chunk[] };
export type SchemaStructure = { id: string; version: string; fields: string[]; domains?: unknown; template?: BiSchemaTemplate };
export type WorkerIssue = 'ocr' | 'pdf-unavailable' | 'pdf-encrypted' | 'pdf-invalid' | 'limit' | 'encoding' | 'empty' | 'invalid' |
  'script-failed' | 'script-output';
// 'pdf-invalid': a damaged file, or one that is not a PDF (Knowledge-Base Application 1.2.19 and later).
const workerIssues = new Set(['ocr', 'pdf-unavailable', 'pdf-encrypted', 'pdf-invalid', 'limit', 'encoding', 'empty', 'invalid']);
/** An owner conversion script's failure. Knowledge-Base Application 1.1.0 and later send it with a short detail. */
export const scriptIssues = new Set(['script-failed', 'script-output']);
export const scriptDetailLimit = 300;
export class DocumentWorkerError extends Error {
  readonly issue: WorkerIssue;
  readonly detail?: string;
  constructor(issue: WorkerIssue, detail?: string) { super(issue); this.issue = issue; this.detail = detail; }
}

/** Keeps an owner script's error readable while removing control characters, path prefixes and secret-like text. */
export function scriptDetail(value: unknown) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/(?:[A-Za-z]:)?(?:[\\/][^\\/\s'"<>|]+)+[\\/]/g, '').trim();
  return blockedExternalText.test(text) ? '' : text.slice(0, scriptDetailLimit);
}

export function documentResult<T>(value: unknown): T {
  const payload = value as { result?: T; error?: WorkerIssue; detail?: unknown } | null;
  if (payload?.result !== undefined) return payload.result;
  if (payload?.error && scriptIssues.has(payload.error)) throw new DocumentWorkerError(payload.error, scriptDetail(payload.detail));
  throw new DocumentWorkerError(payload?.error && workerIssues.has(payload.error) ? payload.error : 'invalid');
}

export async function documentWorker<T>(args: string[], input: Buffer, parent: AbortSignal, recognize?: DocumentOcr, custom?: CustomConvert) {
  if (custom) throw new DocumentWorkerError('invalid');
  const signal = AbortSignal.any([parent, AbortSignal.timeout(recognize ? 600_000 : 10_000)]);
  signal.throwIfAborted();
  const worker = spawn(process.env.OEP_PYTHON || 'python', ['-I', '-B', atRepo('workers/bi/worker.py'), ...args], {
    windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'],
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH },
  });
  const exited = new Promise<number | null>(resolve => worker.once('close', resolve));
  worker.on('error', () => { /* The exit code controls the result. */ });
  worker.stdin.on('error', () => { /* The exit code controls the result. */ });
  const send = (value: unknown) => worker.stdin.write(JSON.stringify(value) + '\n');
  send({ base64: input.toString('base64'), streamAssets: args[0] === 'convert-bundle' });
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let result: unknown;
  let sequence = 0;
  const assets = args[0] === 'convert-bundle' ? convertAssetReceiver() : undefined;
  try {
    for await (const piece of worker.stdout as AsyncIterable<Buffer>) {
      signal.throwIfAborted();
      buffer = Buffer.concat([buffer, piece]);
      let newline: number;
      while ((newline = buffer.indexOf(10)) !== -1) {
        if (result !== undefined || newline > ocrFrameLimit) throw new DocumentWorkerError('invalid');
        const frame = JSON.parse(buffer.subarray(0, newline).toString('utf8'));
        buffer = buffer.subarray(newline + 1);
        if (Object.hasOwn(frame, 'result') && newline <= 2 * 1024 * 1024) {
          result = frame.result;
          worker.stdin.end();
        } else if (frame.jsonrpc === '2.0' && frame.id === ++sequence && sequence <= 240) {
          if (assets && frame.method === convertAssetMethod) {
            try { send({ id: sequence, result: assets.accept(frame.params) }); }
            catch { send({ id: sequence, error: { message: 'asset-limit' } }); }
          } else if (recognize && ocrMethods.has(frame.method)) {
            send({ id: sequence, result: await recognize(frame.params, signal) });
          } else throw new DocumentWorkerError('invalid');
        } else throw new DocumentWorkerError('invalid');
      }
      if (buffer.length > ocrFrameLimit) throw new DocumentWorkerError('limit');
    }
    const code = await exited;
    signal.throwIfAborted();
    if (code !== 0 || buffer.length) throw new DocumentWorkerError('invalid');
    const output = documentResult<T>(result);
    return assets ? assets.restore(output) : output;
  } catch (error) {
    parent.throwIfAborted();
    throw error instanceof DocumentWorkerError ? error : new DocumentWorkerError(signal.aborted ? 'limit' : 'invalid');
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    await exited;
  }
}
