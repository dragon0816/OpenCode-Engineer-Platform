import type { ServerResponse } from 'node:http';
import { WebReadError, webReadIssue, type webReader } from '../opencode/web-read.ts';

export function browserURL(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch { /* Only absolute HTTP(S) links are supported. */ }
}

export async function readExternalPreview(url: string, signal: AbortSignal, read: ReturnType<typeof webReader>) {
  try {
    const { url: source, title, text } = await read(url, signal, () => signal.throwIfAborted(), { ownerInitiated: true });
    return { source, title, markdown: text };
  } catch (error) {
    signal.throwIfAborted();
    // In the owner panel this error means the input or redirect is not a supported web URL.
    if (error instanceof WebReadError && error.message === 'web-read-public-url-required') return { issue: 'unsupported' };
    return { issue: webReadIssue(error) };
  }
}

export function sendDocumentPreview(response: ServerResponse, data: Uint8Array, pdf: boolean) {
  response.writeHead(200, { 'Content-Type': pdf ? 'application/pdf' : 'text/plain; charset=utf-8',
    'Content-Length': data.byteLength, ...(pdf && { 'Content-Disposition': 'attachment' }) }).end(data);
}
