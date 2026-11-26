import type { ServerResponse } from 'node:http';
import { approvedLink, ApprovedLinkError, readApprovedPage } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { documentWorker, DocumentWorkerError, type Projection } from '../bi/document-worker.ts';

export function browserURL(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch { /* Only absolute HTTP(S) links are supported. */ }
}

export async function readExternalPreview(url: URL, origins: ReadonlySet<string>, signal: AbortSignal, fetchPage = readApprovedPage) {
  let page;
  try {
    const source = approvedLink(url.href, origins);
    page = await fetchPage(source.href, origins, signal);
  } catch (error) {
    signal.throwIfAborted();
    return { issue: error instanceof ApprovedLinkError ? error.issue : 'upstream' };
  }
  try {
    const limit = 48_000;
    let title: string;
    let markdown: string;
    if (page.type === 'text/html' || page.type === 'application/xhtml+xml') {
      const excerpt = await documentWorker<{ title: string; text: string }>(
        ['web-read', 'html', page.charset, String(limit)], page.bytes, signal);
      title = excerpt.title;
      markdown = excerpt.text.replace(/!\[((?:\\.|[^\\\]])*)\]\(bi-asset:image:\d+\)/g, '$1');
    } else {
      const projection = await documentWorker<Projection>(['convert', 'text', page.charset], page.bytes, signal);
      title = projection.title;
      markdown = projection.segments.map(({ text }) => text).join('\n\n');
    }
    return markdown.trim() ? { source: page.url, title, markdown: markdown.slice(0, limit).toWellFormed() } : { issue: 'empty' };
  } catch (error) {
    signal.throwIfAborted();
    const issue = error instanceof DocumentWorkerError ? error.issue : undefined;
    return { issue: issue === 'empty' || issue === 'limit' ? issue : issue === 'encoding' ? 'format' : 'extraction' };
  }
}

export function sendDocumentPreview(response: ServerResponse, data: Uint8Array, pdf: boolean) {
  response.writeHead(200, { 'Content-Type': pdf ? 'application/pdf' : 'text/plain; charset=utf-8',
    'Content-Length': data.byteLength, ...(pdf && { 'Content-Disposition': 'attachment' }) }).end(data);
}
