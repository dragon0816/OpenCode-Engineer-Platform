import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';

type Photo = { bytes: Buffer; mime: string };

/** Windows prepares a bounded JPEG for the model. Original uploads remain available to local OCR and the source archive. */
export async function prepareVisionPhoto(photo: Photo, signal: AbortSignal): Promise<Photo> {
  signal.throwIfAborted();
  const { SystemRoot, WINDIR } = process.env;
  if (process.platform !== 'win32' || !SystemRoot) return photo;
  return new Promise((resolve, reject) => {
    const child = execFile(join(SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', atRepo('scripts/windows/vision-photo.ps1'),
    ], { env: { SystemRoot, WINDIR }, signal, timeout: 8_000, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer', windowsHide: true },
    (error, bytes) => {
      if (signal.aborted) return reject(signal.reason);
      if (!error && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return resolve({ bytes, mime: 'image/jpeg' });
      resolve(photo);
    });
    child.stdin?.on('error', () => { /* The child exit determines whether encoding worked. */ });
    child.stdin?.end(photo.bytes);
  });
}
