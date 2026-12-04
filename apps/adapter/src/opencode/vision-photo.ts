import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';

type Photo = { bytes: Buffer; mime: string };
type FallbackReason = 'timeout' | 'error' | 'oversize' | 'unsupported';
export const visionPhotoBudgetMs = 25_000;

/** Windows prepares a bounded JPEG for the model. Original uploads remain available to local OCR and the source archive. */
export async function prepareVisionPhoto(photo: Photo, signal: AbortSignal, timeout: number): Promise<Photo> {
  signal.throwIfAborted();
  const fallback = (reason: FallbackReason) => {
    console.warn(`vision-photo-fallback ${reason}`);
    return photo;
  };
  const { SystemRoot, WINDIR } = process.env;
  if (process.platform !== 'win32' || !SystemRoot || !['image/png', 'image/jpeg'].includes(photo.mime)) {
    return fallback('unsupported');
  }
  if (timeout <= 0) return fallback('timeout');
  return new Promise((resolve, reject) => {
    const child = execFile(join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', atRepo('scripts/windows/vision-photo.ps1'),
    ], { env: { SystemRoot, WINDIR }, signal, timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer', windowsHide: true },
    (error, bytes) => {
      if (signal.aborted) return reject(signal.reason);
      if (error) {
        if (error.code === 3 || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve(fallback('oversize'));
        return resolve(fallback(error.killed && error.signal ? 'timeout' : 'error'));
      }
      if (!bytes.length) return resolve(photo);
      if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return resolve({ bytes, mime: 'image/jpeg' });
      resolve(fallback('error'));
    });
    child.stdin?.on('error', () => { /* The child exit determines whether encoding worked. */ });
    child.stdin?.end(photo.bytes);
  });
}
