import type { ServerResponse } from 'node:http';
import { WebReadError, webReadIssue, type webReader } from '../opencode/web-read.ts';

// The same loopback rule as the desktop shell's externalURL (apps/desktop/src/policy.ts): the default browser never
// gets a local address, so a page cannot hand OEP's own service, a pairing ticket or another local service to it.
const loopbackHost = /^(?:localhost|.*\.localhost|0\.0\.0\.0|127(?:\.\d{1,3}){3}|\[::1?\]|\[::ffff:127(?:\.\d{1,3}){3}\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|\[::ffff:0:0\]|\[::ffff:0(?:\.0){3}\])$/i;

export function browserURL(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && url.hostname &&
      !loopbackHost.test(url.hostname.replace(/\.$/, ''))) return url;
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
