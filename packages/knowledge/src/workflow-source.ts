import { zipSync } from 'fflate';
import { canonical, digestPattern, sha256 } from './snapshot.ts';

export type WorkflowCardRaw = { text: string; metadata: Record<string, unknown>;
  photos: { bytes: Buffer; mime: 'image/png' | 'image/jpeg'; ocr: string | null; caption?: string }[] };

export function objectForSource({ text, metadata, photos }: WorkflowCardRaw) {
  const attachments = photos.map(({ bytes, mime, ocr, caption }, index) => ({ bytes,
    name: `photo-${index + 1}.${mime === 'image/png' ? 'png' : 'jpg'}`, mime, ocr, sha256: sha256(bytes),
    ...(caption !== undefined && { caption }) }));
  const manifest = Buffer.from(canonical({ text, metadata, photos: attachments.map(({ bytes: _bytes, ...entry }) => entry) }));
  return { manifest, hash: sha256(manifest), attachments };
}

export function workflowSourceArchive(manifest: Buffer, read: (hash: string) => Buffer) {
  const { photos } = JSON.parse(manifest.toString('utf8')) as { photos: { name: string; sha256: string }[] };
  if (!Array.isArray(photos) || photos.length > 10 || photos.some((photo, index) =>
    !photo || !digestPattern.test(photo.sha256) || !['png', 'jpg'].some(extension => photo.name === `photo-${index + 1}.${extension}`))) {
    throw new Error('Invalid Workflow source manifest');
  }
  return Buffer.from(zipSync({ 'note.json': manifest,
    ...Object.fromEntries(photos.map(({ name, sha256: hash }) => [name, read(hash)])) }, { level: 0, mtime: new Date(2000, 0, 1) }));
}
