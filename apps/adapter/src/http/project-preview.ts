import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { previewLimits, previewMedia, type ProjectPreview } from '../runs/project-preview.ts';
import { HttpError } from './errors.ts';

const signature = (owner: string, agent: string, payload: string) =>
  createHmac('sha256', owner).update('project-preview:' + agent + ':' + payload).digest();

export function projectPreviewURL(owner: string, agent: string, revision: number, path: string, identity: string) {
  const payload = Buffer.from(JSON.stringify([revision, path, identity])).toString('base64url');
  return `/api/agents/${agent}/project-files/content/${payload}.${signature(owner, agent, payload).toString('hex')}`;
}

export function projectPreviewTarget(owner: string, agent: string, payload: string, token: string) {
  // Native iframe/image requests cannot set the CSRF header. The POST that created this URL did.
  if (!timingSafeEqual(signature(owner, agent, payload), Buffer.from(token, 'hex'))) throw new HttpError(403, 'pairing-expired');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as [revision: number, path: string, identity: string];
}

function byteRange(value: string, size: number) {
  // Multiple ranges are optional. Serve the whole representation if a client asks for them.
  if (!/^bytes=/i.test(value) || value.includes(',')) return;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || !size || !match[1] && !match[2]) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

export async function streamProjectPreview(response: ServerResponse, file: ProjectPreview, path: string, identity: string,
  rangeHeader: string, signal: AbortSignal) {
  if (file.identity !== identity) throw new HttpError(409, 'project-folder-conflict');
  const media = previewMedia(path, file.header);
  if (file.bytes > previewLimits().maxBytes || !media) throw new HttpError(404, 'file-unreadable');
  const range = byteRange(rangeHeader, file.bytes);
  response.setHeader('Accept-Ranges', 'bytes');
  if (range === null) {
    response.writeHead(416, { 'Content-Range': `bytes */${file.bytes}` }).end();
    return;
  }
  const name = encodeURIComponent(posix.basename(path)).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
  const length = range ? range.end - range.start + 1 : file.bytes;
  // Permit the workbench frame while retaining the adapter's no-store and nosniff headers.
  response.writeHead(range ? 206 : 200, {
    'Content-Type': media.mime,
    'Content-Length': length,
    'Content-Disposition': `inline; filename*=UTF-8''${name}`,
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'none'; script-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    ...(range && { 'Content-Range': `bytes ${range.start}-${range.end}/${file.bytes}` }),
  });
  await pipeline(file.read(range?.start ?? 0, length), response, { signal });
  await file.complete();
}
