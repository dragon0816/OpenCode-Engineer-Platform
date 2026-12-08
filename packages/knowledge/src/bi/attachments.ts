// HTML attachments on Knowledge-Base cards and Dashboards (docs/design/PROPOSAL_KB_SOURCES_OWNER_REQUESTS.md §D,
// DECISIONS 2026-12-08). Attachments are display-only: they are never part of a published snapshot, never indexed and never
// cited. They travel next to an edition as a separate companion bundle, so older OEP readers, which refuse any unknown
// `.oepkb` entry or Git tree path, keep reading the edition unchanged.
import { canonical, digestPattern, identifier, sha256 } from '../snapshot.ts';
import { domainId } from './domains.ts';

export const attachmentFileLimit = 2 * 1024 * 1024;
export const attachmentEditionLimit = 16 * 1024 * 1024;
export const attachmentBundleFormat = 'oep-kb-attachments/1';
export const attachmentBranchPrefix = 'oep-attachments/';
export const attachmentBranch = (branch: string) => attachmentBranchPrefix + branch;
export const isAttachmentBranch = (branch: string) => branch.startsWith(attachmentBranchPrefix);
export const attachmentFilePath = /^(?:manifest\.json|files\/[a-f0-9]{64}\.html)$/;
/** The manifest lists names and digests only; 1 MiB holds several thousand entries. */
export const attachmentManifestLimit = 1024 * 1024;
const attachmentEntryLimit = 10_000;
/**
 * Limits for reading a companion bundle tree before any blob is read: the published limits plus the manifest. They are
 * far below the edition tree cap, so an oversized branch is refused from its listing.
 */
export const attachmentTreeRules = {
  accept: (path: string) => attachmentFilePath.test(path),
  fileLimit: (path: string) => path === 'manifest.json' ? attachmentManifestLimit : attachmentFileLimit,
  totalLimit: attachmentEditionLimit + attachmentManifestLimit,
  entryLimit: attachmentEntryLimit + 1,
};

export type AttachmentIssue = 'attachment-invalid' | 'attachment-too-large' | 'attachment-edition-limit' | 'attachment-bundle-invalid';
export class AttachmentError extends Error {
  readonly issue: AttachmentIssue;
  constructor(issue: AttachmentIssue) {
    super(issue);
    this.issue = issue;
  }
}

/** `card:<card id>` for a card, `dashboard:` for the whole knowledge base, `dashboard:<domain id>` for one domain. */
export function attachmentTarget(value: unknown) {
  if (typeof value !== 'string' || value.length > 200) throw new AttachmentError('attachment-invalid');
  if (value.startsWith('card:') && identifier.test(value.slice(5))) return value;
  if (value === 'dashboard:' || value.startsWith('dashboard:') && domainId.test(value.slice(10))) return value;
  throw new AttachmentError('attachment-invalid');
}

export function attachmentName(value: unknown) {
  const name = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '').trim().slice(0, 200).toWellFormed() : '';
  if (!name) throw new AttachmentError('attachment-invalid');
  return name;
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

/** UTF-8 HTML text of an attachment, within the per-file limit. */
export function attachmentText(bytes: Uint8Array) {
  if (bytes.length > attachmentFileLimit) throw new AttachmentError('attachment-too-large');
  let text: string;
  try { text = decoder.decode(bytes); } catch { throw new AttachmentError('attachment-invalid'); }
  if (!text.trim() || text.includes('\0')) throw new AttachmentError('attachment-invalid');
  return text;
}

export type AttachmentItem = { target: string; name: string; bytes: Buffer };
export type AttachmentBinding = { repositoryId: string; revision: string; payloadSha256: string };
type ManifestEntry = { target: string; name: string; sha256: string; bytes: number };
type Manifest = AttachmentBinding & { format: typeof attachmentBundleFormat; attachments: ManifestEntry[] };

const fileBytes = (value: unknown) => Buffer.from(canonical(value) + '\n');
const bad = (): never => { throw new AttachmentError('attachment-bundle-invalid'); };

export function checkEditionTotal(items: readonly { bytes: number | Buffer }[]) {
  const unique = new Map<number | string, number>();
  for (const [index, item] of items.entries()) {
    const size = typeof item.bytes === 'number' ? item.bytes : item.bytes.length;
    unique.set(typeof item.bytes === 'number' ? index : sha256(item.bytes), size);
  }
  if ([...unique.values()].reduce((total, size) => total + size, 0) > attachmentEditionLimit) {
    throw new AttachmentError('attachment-edition-limit');
  }
}

/** The companion bundle files: `manifest.json` bound to one edition, and one `files/<sha256>.html` per distinct file. */
export function projectAttachments(binding: AttachmentBinding, items: readonly AttachmentItem[]) {
  if (!identifier.test(binding.repositoryId) || !identifier.test(binding.revision) || !digestPattern.test(binding.payloadSha256)) bad();
  const files = new Map<string, Buffer>();
  const entries: ManifestEntry[] = [];
  const targets = new Set<string>();
  for (const item of items) {
    const target = attachmentTarget(item.target);
    if (targets.has(target)) bad();
    targets.add(target);
    attachmentText(item.bytes);
    const digest = sha256(item.bytes);
    files.set(`files/${digest}.html`, item.bytes);
    entries.push({ target, name: attachmentName(item.name), sha256: digest, bytes: item.bytes.length });
  }
  checkEditionTotal([...files.values()].map(bytes => ({ bytes })));
  entries.sort((a, b) => (a.target < b.target ? -1 : Number(a.target > b.target)));
  const manifest: Manifest = { format: attachmentBundleFormat, repositoryId: binding.repositoryId, revision: binding.revision,
    payloadSha256: binding.payloadSha256, attachments: entries };
  const bytes = fileBytes(manifest);
  if (entries.length > attachmentEntryLimit || bytes.length > attachmentManifestLimit) throw new AttachmentError('attachment-edition-limit');
  files.set('manifest.json', bytes);
  return files;
}

function parse(data: Buffer) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) bad();
    const value: unknown = JSON.parse(text.slice(0, -1));
    if (canonical(value) + '\n' !== text) bad();
    return value;
  } catch { return bad(); }
}

/**
 * Verifies a companion bundle read from Git: exact file coverage, digests, limits, targets, and that it belongs to the
 * edition the caller just verified. A bundle for another edition (for example one pushed before its edition) returns
 * undefined, so the caller keeps what it had.
 */
export function readAttachmentBundle(files: ReadonlyMap<string, Buffer>, expected: AttachmentBinding) {
  const bundle = verifyBundle(files, expected);
  return bundle?.items;
}

/**
 * Verifies a companion bundle of any edition of one repository, for publishing: the publisher merges its own changes over
 * the attachments already on the remote, even when they were published with an earlier edition.
 */
export function readAnyAttachmentBundle(files: ReadonlyMap<string, Buffer>, repositoryId: string) {
  const bundle = verifyBundle(files);
  if (bundle!.binding.repositoryId !== repositoryId) bad();
  return bundle!;
}

function verifyBundle(files: ReadonlyMap<string, Buffer>, expected?: AttachmentBinding) {
  const raw = files.get('manifest.json');
  if (!raw || raw.length > attachmentManifestLimit) bad();
  const value = parse(raw!);
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad();
  const { format, repositoryId, revision, payloadSha256, attachments, ...extra } = value as Record<string, unknown>;
  if (format !== attachmentBundleFormat || Object.keys(extra).length || typeof repositoryId !== 'string' ||
      typeof revision !== 'string' || typeof payloadSha256 !== 'string' || !Array.isArray(attachments) ||
      attachments.length > attachmentEntryLimit) bad();
  const binding = { repositoryId, revision, payloadSha256 } as AttachmentBinding;
  if (expected && (repositoryId !== expected.repositoryId || revision !== expected.revision || payloadSha256 !== expected.payloadSha256)) return;
  if (!identifier.test(binding.repositoryId) || !identifier.test(binding.revision) || !digestPattern.test(binding.payloadSha256)) bad();
  const used = new Set<string>(['manifest.json']);
  const targets = new Set<string>();
  const items: AttachmentItem[] = [];
  let previous = '';
  for (const entry of attachments as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) bad();
    const { target, name, sha256: digest, bytes, ...rest } = entry as Record<string, unknown>;
    if (Object.keys(rest).length || typeof digest !== 'string' || !digestPattern.test(digest) || typeof bytes !== 'number') bad();
    const checked = attachmentTarget(target);
    if (checked <= previous || targets.has(checked) || attachmentName(name) !== name) bad();
    previous = checked;
    targets.add(checked);
    const path = `files/${digest}.html`;
    const data = files.get(path);
    if (!data || data.length !== bytes || sha256(data) !== digest) bad();
    attachmentText(data!);
    used.add(path);
    items.push({ target: checked, name: name as string, bytes: data! });
  }
  if (used.size !== files.size || [...files.keys()].some(path => !attachmentFilePath.test(path))) bad();
  checkEditionTotal([...new Map(items.map(item => [sha256(item.bytes), item])).values()]);
  return { binding, items };
}
