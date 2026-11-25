import type { ServerResponse } from 'node:http';
import { readApprovedPage } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { documentWorker, type Projection } from '../bi/document-worker.ts';

export function browserURL(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch { /* Only absolute HTTP(S) links are supported. */ }
}

export async function readExternalPreview(url: URL, origins: ReadonlySet<string>, signal: AbortSignal, fetchPage = readApprovedPage) {
  if (!origins.has(url.origin)) return {};
  try {
    const page = await fetchPage(url.href, origins, signal);
    const html = page.type === 'text/html' || page.type === 'application/xhtml+xml';
    const { title, segments } = await documentWorker<Projection>(['convert', html ? 'html' : 'text', page.charset], page.bytes, signal);
    return { source: page.url, title, markdown: segments.map(({ text }) => text).join('\n\n').slice(0, 48_000).toWellFormed() };
  } catch { return {}; }
}

export function sendDocumentPreview(response: ServerResponse, data: Uint8Array, pdf: boolean) {
  response.writeHead(200, { 'Content-Type': pdf ? 'application/pdf' : 'text/plain; charset=utf-8',
    'Content-Length': data.byteLength, ...(pdf && { 'Content-Disposition': 'attachment' }) }).end(data);
}
