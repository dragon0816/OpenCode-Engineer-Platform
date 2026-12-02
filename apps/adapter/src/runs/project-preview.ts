import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { isAttachmentImage, uploadType, validateAttachment } from './attachments.ts';

type PreviewLimits = { maxBytes: number; textBytes: number };
let limits: PreviewLimits | undefined;

export function previewLimits() {
  return limits ??= JSON.parse(readFileSync(atRepo('config/project-preview.json'), 'utf8')) as PreviewLimits;
}

type Metadata = { bytes: number; identity: string; header: string };

const additionalTypes = new Map([
  ['.svg', 'image/svg+xml'], ['.bmp', 'image/bmp'], ['.ico', 'image/vnd.microsoft.icon'], ['.avif', 'image/avif'],
  ['.doc', 'application/msword'], ['.xls', 'application/vnd.ms-excel'], ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.zip', 'application/zip'],
]);

function fileType(path: string) {
  const mime = additionalTypes.get(extname(path).toLowerCase());
  if (mime) return mime;
  try { return uploadType(path, 'application/octet-stream'); }
  catch { return 'application/octet-stream'; }
}

export function previewMedia(path: string, header: string) {
  const mime = fileType(path);
  if (mime !== 'application/pdf' && !mime.startsWith('image/')) return;
  const data = Buffer.from(header, 'hex');
  if (mime === 'application/pdf' || isAttachmentImage(mime)) {
    try { validateAttachment(data, mime); }
    catch { return; }
  }
  return { kind: mime === 'application/pdf' ? 'pdf' as const : 'image' as const, mime };
}

export async function withProjectPreview<T>(root: string, identity: string, path: string, env: NodeJS.ProcessEnv,
  signal: AbortSignal, action: (file: ProjectPreview) => Promise<T>) {
  signal.throwIfAborted();
  const worker = spawn(process.env.OEP_PYTHON || 'python',
    ['-I', '-B', atRepo('workers/files/windows_project.py'), 'preview', root, identity, path],
    { windowsHide: true, env, signal, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = new Promise<number | null>(resolve => worker.once('close', resolve));
  worker.on('error', () => { /* Close also fires on a spawn failure or abort. */ });
  worker.stdin.on('error', () => { /* The worker exit determines the result. */ });
  async function complete() {
    const code = await exited;
    signal.throwIfAborted();
    if (code !== 0) throw new HttpError(404, 'file-unreadable');
  }
  try {
    let line = '';
    // The worker writes only the header until the adapter sends its command on stdin.
    for await (const chunk of worker.stdout.iterator({ destroyOnReturn: false })) {
      line += chunk.toString('ascii');
      if (line.length > 512 || line.endsWith('\n')) break;
    }
    signal.throwIfAborted();
    if (!line.endsWith('\n') || line.length > 512) throw new HttpError(404, 'file-unreadable');
    const metadata = JSON.parse(line) as Metadata;
    return await action({
      ...metadata,
      read(start, length) {
        worker.stdin.end(JSON.stringify([start, length]));
        return worker.stdout;
      },
      async open() {
        worker.stdin.end('"open"');
        await complete();
      },
      complete,
    });
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    await exited;
  }
}

export type ProjectPreview = Metadata & {
  read(start: number, length: number): NodeJS.ReadableStream;
  open(): Promise<void>;
  complete(): Promise<void>;
};

export async function previewFile(path: string, file: ProjectPreview) {
  const { bytes, identity, header } = file;
  const { maxBytes, textBytes } = previewLimits();
  if (bytes > maxBytes) return { kind: 'large', bytes, limit: maxBytes } as const;
  const media = previewMedia(path, header);
  if (media) return { ...media, bytes, identity };
  const mime = fileType(path);
  const truncated = bytes > textBytes;
  const prefix = await buffer(file.read(0, Math.min(bytes, textBytes)));
  await file.complete();
  try {
    // On truncation the prefix may end in a partial UTF-8 character.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: truncated });
    if (!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return { kind: 'text', text, ...(truncated && { truncated }) } as const;
  } catch { /* Unsupported encodings are presented as binary. */ }
  return { kind: 'binary', bytes, mime } as const;
}
