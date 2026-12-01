// Deterministic Git projection of a published knowledge edition (docs/design/KB_GIT_PUBLISHING.md §2).
// One record per file, canonical JSON plus a single LF, and a manifest that binds every byte.
// The projection is built from the offline `.oepkb` edition, so it carries only shareable derived
// content (no originals, drafts, review notes, settings or local paths) and every Git edition can be
// re-packaged byte-for-byte as an `.oepkb` file.
import { assemblePortable, PortableError, portableFormat, readPortable, type Classification } from '../portable.ts';
import { canonical, digestPattern, identifier, sha256, type Snapshot } from '../snapshot.ts';
import { fingerprint, signSsh, verifySsh } from './sshsig.ts';

export const gitEditionFormat = 'oep-kb-git/1';
export const releasePurpose = 'oep-kb-git/release';
export const releaseRef = (sequence: number) => `refs/tags/oep-release/${sequence}`;
export const publishedRef = 'refs/heads/published';
export const editionFileLimit = 200_000;
export const defaultWindowDays = 90;
export const editionFilePath = /^(?:(?:publication|schema|domains|benchmarks|introduction|review)\.json|(?:cards|evidence|sources|relationships)\/[a-f0-9]{64}\.json)$/;
const timePattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const tagger = 'OEP Publisher <publisher@oep.invalid>';
const armorBegin = '-----BEGIN SSH SIGNATURE-----';

export type WindowPolicy = { version: 1; windowDays: number; dateFields: Record<string, string> };
type Entry = { path: string; bytes: number; sha256: string };
export type GitManifest = {
  format: typeof gitEditionFormat; repositoryId: string; epoch: number; vault: Snapshot['vault'];
  revision: string; previousRevision: string | null; preparedAt: string; classification: Classification;
  vaultClassification: Classification; pluginVersion: string | null; schemaSha256: string; payloadSha256: string;
  portable: { bytes: number; sha256: string }; policy: WindowPolicy; entries: Entry[];
};
export type ReleaseAnnotation = {
  purpose: typeof releasePurpose; repositoryId: string; epoch: number; sequence: number; previousHead: string | null;
  release: string; revision: string; manifestSha256: string; payloadSha256: string; event: 'publish';
  signingKey: string; signedAt: string;
};

export class GitEditionError extends Error {
  readonly code: 'knowledge-git-invalid' | 'knowledge-git-signature';
  constructor(code: GitEditionError['code'], detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

function bad(detail: string): never { throw new GitEditionError('knowledge-git-invalid', detail); }
const fileBytes = (value: unknown) => Buffer.from(canonical(value) + '\n');
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const edgeKey = (edge: Snapshot['relationships'][number]) => canonical([edge.from, edge.kind, edge.to]);
const record = (value: unknown, where: string) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad(where);
  return value as Record<string, unknown>;
};

export function windowPolicy(value: unknown): WindowPolicy {
  const input = record(value, 'policy');
  const { version, windowDays, dateFields, ...extra } = input;
  if (version !== 1 || Object.keys(extra).length || typeof windowDays !== 'number' || !Number.isInteger(windowDays) ||
      windowDays < 1 || windowDays > 365) bad('policy');
  const fields = record(dateFields, 'policy.dateFields');
  const entries = Object.entries(fields);
  if (entries.length > 100 || entries.some(([type, field]) => !type || type.length > 100 || typeof field !== 'string' ||
      !field || field.length > 100)) bad('policy.dateFields');
  return { version: 1, windowDays, dateFields: Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : Number(a > b)))) as Record<string, string> };
}

/** Strict UTC calendar date of a card's mapped event field, or undefined when missing or invalid. */
export function eventDate(card: Snapshot['cards'][number], policy: WindowPolicy) {
  const field = Object.hasOwn(policy.dateFields, card.type) ? policy.dateFields[card.type] : undefined;
  if (!field || !Object.hasOwn(card.fields, field)) return;
  const raw = card.fields[field];
  const value = typeof raw === 'string' ? raw : raw && typeof raw === 'object' && !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).value === 'string' ? (raw as Record<string, string>).value : undefined;
  if (!value) return;
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value);
  if (day) {
    const [year, month, date] = day.slice(1).map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, date));
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === date ? value : undefined;
  }
  const stamp = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?(?:Z|[+-](\d\d):(\d\d))$/i.exec(value);
  if (!stamp) return;
  const [year, month, date, hour, minute, second] = stamp.slice(1, 7).map(Number);
  const check = new Date(Date.UTC(year, month - 1, date));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date || hour > 23 || minute > 59 || second > 59 ||
      Number(stamp[7] ?? 0) > 23 || Number(stamp[8] ?? 0) > 59) return;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : undefined;
}

/** Inclusive UTC window `[asOf - (days - 1), asOf]`. */
export function windowRange(days: number, asOf = new Date()) {
  const end = asOf.toISOString().slice(0, 10);
  const start = new Date(Date.parse(end + 'T00:00:00.000Z') - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return { start, end };
}

/** An undated card uses its edition date. A supplied event date must be valid and in the window. */
export function windowEligible(snapshot: Pick<Snapshot, 'cards' | 'publication'>, policy: WindowPolicy, asOf = new Date()) {
  const { start, end } = windowRange(policy.windowDays, asOf);
  const editionDate = new Date(snapshot.publication.publishedAt).toISOString().slice(0, 10);
  return new Set(snapshot.cards.flatMap(card => {
    const field = Object.hasOwn(policy.dateFields, card.type) ? policy.dateFields[card.type] : undefined;
    const date = field && Object.hasOwn(card.fields, field) ? eventDate(card, policy) : editionDate;
    return date && date >= start && date <= end ? [card.id] : [];
  }));
}

/** Restricts a snapshot to the window for assistant use, keeping only references inside the window. */
export function windowSnapshot(snapshot: Snapshot, policy: WindowPolicy, asOf = new Date()): Snapshot {
  const eligible = windowEligible(snapshot, policy, asOf);
  return { ...snapshot, cards: snapshot.cards.filter(({ id }) => eligible.has(id)),
    relationships: snapshot.relationships.filter(({ from, to }) => eligible.has(from) && eligible.has(to)),
    passages: snapshot.passages.filter(({ cardId }) => cardId !== undefined && eligible.has(cardId)) };
}

function sortedSnapshot(snapshot: Snapshot): Snapshot {
  return { ...snapshot, sources: [...snapshot.sources].sort(byId), cards: [...snapshot.cards].sort(byId),
    passages: [...snapshot.passages].sort(byId),
    relationships: [...snapshot.relationships].sort((a, b) => { const x = edgeKey(a); const y = edgeKey(b); return x < y ? -1 : Number(x > y); }) };
}

function portableBytes(snapshot: Snapshot, benchmarks: unknown, domains: unknown, introduction: unknown, meta: {
  exportedAt: string; pluginVersion: string | null; classification: Classification; vaultClassification: Classification;
}) {
  const names = ['publication.json', 'benchmarks.json', 'domains.json'];
  const values = [snapshot, benchmarks, domains];
  if (introduction !== undefined) {
    names.push('introduction.json');
    values.push(introduction);
  }
  const parts = values.map(value => Buffer.from(canonical(value)));
  const manifest = { format: portableFormat, exportedAt: meta.exportedAt, revision: snapshot.publication.revision,
    pluginVersion: meta.pluginVersion, classification: meta.classification, vaultClassification: meta.vaultClassification,
    entries: parts.map((data, index) => ({ name: names[index], bytes: data.length, sha256: sha256(data) })) };
  return assemblePortable(Buffer.from(canonical(manifest)), parts);
}

/**
 * Projects a slim `.oepkb` edition (no originals) into Git files. Confidential editions are refused (D6).
 * `preparedAt` must equal the edition's `exportedAt` so the projection re-packages byte-for-byte.
 */
export function projectEdition(portable: Buffer, options: {
  repositoryId: string; epoch: number; previousRevision: string | null; policy: WindowPolicy; review?: string | null;
}) {
  let edition;
  try { edition = readPortable(portable); }
  catch (error) {
    if (error instanceof PortableError) throw error;
    return bad('portable edition');
  }
  // A confidential label travels with the edition but no longer blocks Git publishing or subscribing (owner directive,
  // DECISIONS 2026-11-30; replaces D6).
  const { manifest: source, snapshot: original, benchmarks, domains, originals, introduction, benchmarkScore } = edition;
  if (originals.size) bad('originals are not distributed through Git');
  if (!identifier.test(options.repositoryId) || !Number.isSafeInteger(options.epoch) || options.epoch < 1) bad('repository identity');
  const policy = windowPolicy(options.policy);
  const snapshot = sortedSnapshot(original);
  const overview = introduction || benchmarkScore !== undefined
    ? { ...(introduction && { introduction }), ...(benchmarkScore !== undefined && { benchmarkScore }) }
    : undefined;
  const packaged = portableBytes(snapshot, benchmarks, domains, overview, source);
  const payloadSha256 = readPortable(packaged).editionHash;
  const { sources, cards, passages, relationships, schema, ...publication } = snapshot;
  const files = new Map<string, Buffer>([
    ['publication.json', fileBytes(publication)],
    ['schema.json', fileBytes(schema)],
    ['domains.json', fileBytes(domains)],
    ['benchmarks.json', fileBytes(benchmarks)],
    ['review.json', fileBytes({ format: 'oep-kb-git-review/1', revision: snapshot.publication.revision, payloadSha256,
      preparedAt: source.exportedAt, review: options.review ?? null, evidence: 'passage-digests-verified' })],
  ]);
  if (overview) files.set('introduction.json', fileBytes(overview));
  for (const card of cards) files.set(`cards/${sha256(card.id)}.json`, fileBytes(card));
  for (const passage of passages) files.set(`evidence/${sha256(passage.id)}.json`, fileBytes(passage));
  for (const item of sources) files.set(`sources/${sha256(item.id)}.json`, fileBytes(item));
  for (const edge of relationships) files.set(`relationships/${sha256(edgeKey(edge))}.json`, fileBytes(edge));
  if (files.size + 1 > editionFileLimit) bad('too many files');
  const manifest: GitManifest = {
    format: gitEditionFormat, repositoryId: options.repositoryId, epoch: options.epoch, vault: snapshot.vault,
    revision: snapshot.publication.revision, previousRevision: options.previousRevision, preparedAt: source.exportedAt,
    classification: source.classification, vaultClassification: source.vaultClassification, pluginVersion: source.pluginVersion,
    schemaSha256: schema.sha256, payloadSha256, portable: { bytes: packaged.length, sha256: sha256(packaged) }, policy,
    entries: [...files].map(([path, data]) => ({ path, bytes: data.length, sha256: sha256(data) }))
      .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path))),
  };
  const manifestBytes = fileBytes(manifest);
  files.set('manifest.json', manifestBytes);
  return { files, manifest, manifestSha256: sha256(manifestBytes), portable: packaged };
}

function parseFile(data: Buffer, where: string) {
  let value: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) bad(where);
    value = JSON.parse(text.slice(0, -1));
    if (canonical(value) + '\n' !== text) bad(where);
  } catch (error) {
    if (error instanceof GitEditionError) throw error;
    bad(where);
  }
  return value;
}

function checkManifest(value: unknown): GitManifest {
  const input = record(value, 'manifest');
  const keys = ['format', 'repositoryId', 'epoch', 'vault', 'revision', 'previousRevision', 'preparedAt', 'classification',
    'vaultClassification', 'pluginVersion', 'schemaSha256', 'payloadSha256', 'portable', 'policy', 'entries'];
  const labels = ['unclassified', 'public', 'confidential'];
  if (Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key)) ||
      input.format !== gitEditionFormat || typeof input.repositoryId !== 'string' || !identifier.test(input.repositoryId) ||
      typeof input.epoch !== 'number' || !Number.isSafeInteger(input.epoch) || input.epoch < 1 ||
      typeof input.revision !== 'string' || !identifier.test(input.revision) ||
      input.previousRevision !== null && (typeof input.previousRevision !== 'string' || !identifier.test(input.previousRevision)) ||
      typeof input.preparedAt !== 'string' || !timePattern.test(input.preparedAt) ||
      !labels.includes(String(input.classification)) || !labels.includes(String(input.vaultClassification)) ||
      typeof input.schemaSha256 !== 'string' || !digestPattern.test(input.schemaSha256) ||
      typeof input.payloadSha256 !== 'string' || !digestPattern.test(input.payloadSha256) ||
      !Array.isArray(input.entries) || input.entries.length > editionFileLimit) bad('manifest fields');
  const portable = record(input.portable, 'manifest.portable');
  if (Object.keys(portable).length !== 2 || typeof portable.bytes !== 'number' || !Number.isSafeInteger(portable.bytes) ||
      typeof portable.sha256 !== 'string' || !digestPattern.test(portable.sha256)) bad('manifest.portable');
  windowPolicy(input.policy);
  if (canonical(input.policy) !== canonical(windowPolicy(input.policy))) bad('manifest.policy');
  let previous = '';
  for (const item of input.entries as unknown[]) {
    const entry = record(item, 'manifest entry');
    if (Object.keys(entry).length !== 3 || typeof entry.path !== 'string' || !editionFilePath.test(entry.path) ||
        entry.path <= previous || typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 2 ||
        typeof entry.sha256 !== 'string' || !digestPattern.test(entry.sha256)) bad('manifest entry');
    previous = entry.path;
  }
  return input as GitManifest;
}

/**
 * Rebuilds and verifies an edition from the exact files of a commit tree. Checks the manifest digest,
 * exact file coverage, canonical bytes, per-file digests, file naming, then reconstructs the `.oepkb`
 * edition and validates cards, evidence hashes and references through the shared portable reader.
 */
export function reconstructEdition(files: ReadonlyMap<string, Buffer>, manifestSha256: string) {
  const manifestBytes = files.get('manifest.json');
  if (!manifestBytes || sha256(manifestBytes) !== manifestSha256) bad('manifest digest');
  const manifest = checkManifest(parseFile(manifestBytes, 'manifest.json'));
  if (files.size !== manifest.entries.length + 1) bad('file coverage');
  const values = new Map<string, unknown>();
  for (const entry of manifest.entries) {
    const data = files.get(entry.path);
    if (!data || data.length !== entry.bytes || sha256(data) !== entry.sha256) bad(`entry ${entry.path}`);
    values.set(entry.path, parseFile(data, entry.path));
  }
  const group = <T>(prefix: string, name: (value: T) => string) => [...values].flatMap(([path, value]) => {
    if (!path.startsWith(prefix + '/')) return [];
    const item = record(value, path) as T;
    let key: string;
    try { key = name(item); } catch { return bad(path); }
    if (path !== `${prefix}/${sha256(key)}.json`) bad(path);
    return [item];
  });
  const textKey = (value: { id?: unknown }) => {
    if (typeof value.id !== 'string') throw new Error('id');
    return value.id;
  };
  for (const required of ['publication.json', 'schema.json', 'domains.json', 'benchmarks.json', 'review.json']) {
    if (!values.has(required)) bad(required);
  }
  const publication = record(values.get('publication.json'), 'publication.json');
  if (['sources', 'cards', 'passages', 'relationships', 'schema'].some(key => Object.hasOwn(publication, key))) bad('publication.json');
  const snapshot = sortedSnapshot({ ...publication, schema: values.get('schema.json'),
    sources: group<Snapshot['sources'][number]>('sources', textKey),
    cards: group<Snapshot['cards'][number]>('cards', textKey),
    passages: group<Snapshot['passages'][number]>('evidence', textKey),
    relationships: group<Snapshot['relationships'][number]>('relationships', edge => edgeKey(edge)) } as Snapshot);
  const review = record(values.get('review.json'), 'review.json');
  if (review.format !== 'oep-kb-git-review/1' || review.revision !== manifest.revision || review.payloadSha256 !== manifest.payloadSha256 ||
      review.preparedAt !== manifest.preparedAt) bad('review.json');
  let portable: Buffer;
  let edition;
  try {
    portable = portableBytes(snapshot, values.get('benchmarks.json'), values.get('domains.json'), values.get('introduction.json'), {
      exportedAt: manifest.preparedAt, pluginVersion: manifest.pluginVersion, classification: manifest.classification,
      vaultClassification: manifest.vaultClassification });
    edition = readPortable(portable);
  } catch { return bad('edition contents'); }
  if (portable.length !== manifest.portable.bytes || sha256(portable) !== manifest.portable.sha256 ||
      edition.editionHash !== manifest.payloadSha256 || edition.snapshot.publication.revision !== manifest.revision ||
      edition.snapshot.schema.sha256 !== manifest.schemaSha256 || canonical(edition.snapshot.vault) !== canonical(manifest.vault)) {
    bad('edition digests');
  }
  return { manifest, portable, snapshot: edition.snapshot };
}

export function releaseAnnotation(value: Omit<ReleaseAnnotation, 'purpose' | 'release' | 'event'>): ReleaseAnnotation {
  return { purpose: releasePurpose, ...value, release: `oep-release/${value.sequence}`, event: 'publish' };
}

/** Builds a signed annotated tag object accepted by `git mktag` and `git verify-tag` (gpg.format=ssh). */
export function signedTag(commit: string, annotation: ReleaseAnnotation, privateKey: string) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit)) bad('commit');
  const seconds = Math.floor(Date.parse(annotation.signedAt) / 1000);
  const payload = `object ${commit}\ntype commit\ntag ${annotation.release}\ntagger ${tagger} ${seconds} +0000\n\n${canonical(annotation)}\n`;
  return payload + signSsh(privateKey, Buffer.from(payload));
}

function checkAnnotation(value: unknown): ReleaseAnnotation {
  const input = record(value, 'annotation');
  const keys = ['purpose', 'repositoryId', 'epoch', 'sequence', 'previousHead', 'release', 'revision', 'manifestSha256',
    'payloadSha256', 'event', 'signingKey', 'signedAt'];
  if (Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key)) ||
      input.purpose !== releasePurpose || input.event !== 'publish' ||
      typeof input.repositoryId !== 'string' || !identifier.test(input.repositoryId) ||
      typeof input.epoch !== 'number' || !Number.isSafeInteger(input.epoch) || input.epoch < 1 ||
      typeof input.sequence !== 'number' || !Number.isSafeInteger(input.sequence) || input.sequence < 1 ||
      input.release !== `oep-release/${input.sequence}` ||
      input.previousHead !== null && (typeof input.previousHead !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(input.previousHead)) ||
      (input.sequence === 1) !== (input.previousHead === null) ||
      typeof input.revision !== 'string' || !identifier.test(input.revision) ||
      typeof input.manifestSha256 !== 'string' || !digestPattern.test(input.manifestSha256) ||
      typeof input.payloadSha256 !== 'string' || !digestPattern.test(input.payloadSha256) ||
      typeof input.signingKey !== 'string' || typeof input.signedAt !== 'string' || !timePattern.test(input.signedAt)) bad('annotation');
  return input as ReleaseAnnotation;
}

/** Parses a raw tag object and verifies its SSH signature with the pinned publisher key. */
export function verifyTag(raw: Buffer, pinnedPublicKey: string) {
  const text = raw.toString('utf8');
  if (!Buffer.from(text).equals(raw)) bad('tag encoding');
  const split = text.indexOf('\n\n');
  const start = text.lastIndexOf('\n' + armorBegin);
  if (split < 0 || start < split) throw new GitEditionError('knowledge-git-signature', 'unsigned tag');
  const payload = text.slice(0, start + 1);
  const signature = text.slice(start + 1);
  const header = /^object ([a-f0-9]{40}(?:[a-f0-9]{24})?)\ntype commit\ntag (oep-release\/[1-9]\d{0,15})\ntagger OEP Publisher <publisher@oep\.invalid> (\d{1,12}) \+0000$/
    .exec(text.slice(0, split));
  if (!header) bad('tag header');
  if (!verifySsh(signature, Buffer.from(payload), pinnedPublicKey)) throw new GitEditionError('knowledge-git-signature', 'signature');
  const body = payload.slice(split + 2);
  if (!body.endsWith('\n') || body.indexOf('\n') !== body.length - 1) bad('annotation');
  let value: unknown;
  try { value = JSON.parse(body.slice(0, -1)); } catch { return bad('annotation'); }
  if (canonical(value) + '\n' !== body) bad('annotation');
  const annotation = checkAnnotation(value);
  if (annotation.release !== header[2] || annotation.signingKey !== fingerprint(pinnedPublicKey) ||
      Math.floor(Date.parse(annotation.signedAt) / 1000) !== Number(header[3])) bad('annotation binding');
  return { commit: header[1], annotation };
}
