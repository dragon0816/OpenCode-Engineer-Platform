import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { googleEmbed } from '../../../web/src/google-embed.js';
import { publicAddress, requestPinned, resolvePublic } from '../opencode/web-read.ts';
import type { OfficePreviews, OfficeRendering } from '../runs/office-preview.ts';
import { HttpError } from './errors.ts';

const signature = (owner: string, sha256: string, name: string) =>
  createHmac('sha256', owner).update('office-preview:' + sha256 + '/' + name).digest('hex');

/** A cached rendering file, readable only with the pairing that requested the rendering. */
export function officePreviewURL(owner: string, sha256: string, name: string) {
  return `/api/office-previews/${sha256}/${name}.${signature(owner, sha256, name)}`;
}

export const officePreviewRoute = /^\/api\/office-previews\/([a-f\d]{64})\/([\w.-]{1,40})\.([a-f\d]{64})$/;

/** The rendering for the workbench: cached files become signed same-origin URLs. */
export function officeView(owner: string, result: OfficeRendering) {
  if (result.kind === 'pdf') return { kind: 'pdf', office: result.office, url: officePreviewURL(owner, result.sha256, 'document.pdf') };
  if (result.kind === 'layout') {
    const { media, ...deck } = result.layout;
    return { kind: 'layout', office: result.office, reason: result.reason,
      layout: { ...deck, media: media.map(name => officePreviewURL(owner, result.sha256, name)) } };
  }
  if (result.kind === 'sheets') {
    return { kind: 'sheets', office: result.office, workbook: { ...result.workbook,
      sheets: result.workbook.sheets.map(({ file, ...sheet }) => ({ ...sheet, ...file && { url: officePreviewURL(owner, result.sha256, file) } })) } };
  }
  return result;
}

export async function sendOfficePreviewFile(response: ServerResponse, previews: OfficePreviews, owner: string,
  match: RegExpExecArray, signal: AbortSignal) {
  const [, sha256, name, token] = match;
  if (!timingSafeEqual(Buffer.from(signature(owner, sha256, name), 'hex'), Buffer.from(token, 'hex'))) {
    throw new HttpError(403, 'pairing-expired');
  }
  const file = previews.file(sha256, name);
  response.writeHead(200, {
    'Content-Type': file.mime, 'Content-Length': file.bytes, 'Content-Disposition': 'inline',
    'Content-Security-Policy': "default-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'",
  });
  await pipeline(file.stream, response, { signal });
}

export type GoogleSharing = 'public' | 'private' | 'unknown';
export type GoogleProbe = (embed: URL, signal: AbortSignal) => Promise<GoogleSharing>;

/**
 * Asks Google, without any cookie or account, whether the embed page is visible to anyone with the link. The address is
 * always OEP's own mapping to docs.google.com or drive.google.com, and the connection goes only to a public address
 * from DNS (the same loopback and private-address block as every other fetch OEP makes for a link).
 */
export const googleSharingProbe = (lookup = resolvePublic, request = requestPinned): GoogleProbe => async (embed, signal) => {
  try {
    const addresses = (await lookup(embed.hostname, signal)).filter(publicAddress);
    if (!addresses.length) return 'unknown';
    const reply: IncomingMessage = await request(embed, addresses[0], signal);
    reply.resume();
    const status = reply.statusCode ?? 0;
    const location = String(reply.headers.location ?? '');
    if (status === 200) return 'public';
    if (status >= 300 && status < 400) {
      const target = URL.parse(location, embed);
      return target && (target.hostname === 'accounts.google.com' || /ServiceLogin|signin/i.test(target.pathname)) ? 'private' : 'unknown';
    }
    return status === 401 || status === 403 || status === 404 ? 'private' : 'unknown';
  } catch { return 'unknown'; }
};
export const probeGoogleSharing = googleSharingProbe();

export async function googlePreview(input: unknown, probe: GoogleProbe, signal: AbortSignal) {
  const embed = typeof input === 'string' ? googleEmbed(input) : undefined;
  if (!embed) throw new HttpError(400, 'google-link-unsupported');
  const sharing = await probe(new URL(embed.embed), AbortSignal.any([signal, AbortSignal.timeout(8_000)]));
  return { ...embed, sharing };
}
