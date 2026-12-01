import { detect } from '../../../scripts/phase0/secret-scan.mjs';
import { benchmarkQuestions, type BenchmarkQuestion } from './benchmark.ts';
import { cardDomains, domainId, domainList, type Domain } from './bi/domains.ts';
import { knowledgeIntroduction, validKnowledgeRating, type KnowledgeIntroduction } from './introduction.ts';
import { canonical, digestPattern, invalid, record, rows, sha256, string, validateSnapshot, type Snapshot } from './snapshot.ts';

export const portableLimit = 64 * 1024 * 1024;
const manifestLimit = 1024 * 1024;
export const portableFormat = 'oepkb/1';
const magic = Buffer.from('OEPKB/1\n');
const headerSize = magic.length + 4 + 32;
const names = ['publication.json', 'benchmarks.json', 'domains.json'] as const;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const originalName = /^original\/([a-f0-9]{64})$/;
export type Classification = 'unclassified' | 'public' | 'confidential';
export type BiBenchmark = { name: string; domain?: string; threshold: number; evidenceChecks: boolean;
  questions: { question: string; expect: string | null; must?: string[]; mustNot?: string[]; check?: 'coverage' }[] };
export type Edition = { pluginVersion?: string; domains?: Domain[]; biBenchmarks?: BiBenchmark[]; benchmarkScore?: number };
type BenchmarkSet = { name: string; questions: BenchmarkQuestion[] };
type Entry = { name: string; bytes: number; sha256: string };
type Manifest = { format: typeof portableFormat; exportedAt: string; revision: string; pluginVersion: string | null;
  classification: Classification; vaultClassification: Classification; entries: Entry[] };

export class PortableError extends Error {
  readonly code: 'knowledge-package-invalid' | 'knowledge-package-sensitive' | 'knowledge-import-changed';

  constructor(code: PortableError['code']) {
    super(code);
    this.code = code;
  }
}

const localPath = /^(?:[a-z]:[\\/]|\\\\|\/(?!\/)|file:)/i;
export function portableLocator(value: string) {
  if (!localPath.test(value)) return value;
  const normalized = value.replaceAll('\\', '/');
  const [path, anchor] = normalized.split(/(?=#)/, 2);
  return (path.split('/').filter(Boolean).at(-1) || 'source') + (anchor ?? '');
}

export const sensitiveKnowledgeKey = /^(?:password|passphrase|secret|client[_-]?secret|api[_-]?key|authorization|credential[s]?|(?:access|refresh|session|bot)[_-]?token)$/i;

export function sensitiveKnowledgeText(value: string) {
  return /\bbearer\s+(?!\[redacted\])[a-z0-9._~+/=-]+|\bbasic\s+[a-z0-9+/]{12,}={0,2}|\b(?:password|api[_ -]?key|secret[_ -]?value|(?:access|refresh|bot)[_ -]?token)\s*[:=]\s*["']?(?!\[redacted\])\S+/i.test(value) ||
    detect(value).some(rule => rule !== 'internal hostname' && rule !== 'private IPv4' && rule !== 'IPv6 unique local address');
}

function safeValue(value: unknown, secret?: (value: string) => boolean): void {
  if (typeof value === 'string') {
    if (sensitiveKnowledgeText(value) || secret?.(value)) throw new PortableError('knowledge-package-sensitive');
  } else if (Array.isArray(value)) value.forEach(item => safeValue(item, secret));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (item != null && item !== '' && sensitiveKnowledgeKey.test(key)) {
        throw new PortableError('knowledge-package-sensitive');
      }
      safeValue(key, secret);
      safeValue(item, secret);
    }
  }
}

const label = (value: unknown): value is Classification => value === 'public' || value === 'confidential' || value === 'unclassified';
const pluginVersion = (value: unknown): value is string => typeof value === 'string' && value.length <= 100 &&
  /^\d+\.\d+\.\d+(?:[-+][a-z\d.+-]+)?$/i.test(value);

function timestamp(value: unknown) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
}

function parsed(bytes: Uint8Array, where: string) {
  const text = decoder.decode(bytes);
  const value: unknown = JSON.parse(text);
  if (canonical(value) !== text) invalid(where);
  return value;
}

function checkDomains(value: unknown): Domain[] {
  const list = rows(value, 'domains');
  const normalized = domainList(list);
  if (canonical(list) !== canonical(normalized)) invalid('domains');
  return normalized;
}

function checkBiBenchmarks(value: unknown): BiBenchmark[] {
  const sets = rows(value, 'BI benchmark sets');
  for (const item of sets) {
    const set = record(item, 'BI benchmark');
    string(set.name, 'BI benchmark name', 80);
    if (set.domain !== undefined && (typeof set.domain !== 'string' || !domainId.test(set.domain))) invalid('BI benchmark domain');
    if (typeof set.threshold !== 'number' || !Number.isInteger(set.threshold) || set.threshold < 1 || set.threshold > 100 ||
        typeof set.evidenceChecks !== 'boolean' || !Array.isArray(set.questions) || set.questions.length > 24 ||
        Object.keys(set).some(key => !['name', 'domain', 'threshold', 'evidenceChecks', 'questions'].includes(key))) invalid('BI benchmark settings');
    for (const item of set.questions) {
      const question = record(item, 'BI benchmark question');
      string(question.question, 'BI benchmark question', 500);
      if (question.expect !== null) string(question.expect, 'BI benchmark quote', 300);
      if (question.check !== undefined && question.check !== 'coverage' ||
          Object.keys(question).some(key => !['question', 'expect', 'must', 'mustNot', 'check'].includes(key))) invalid('BI benchmark question');
      for (const list of [question.must, question.mustNot]) {
        if (list === undefined) continue;
        if (!Array.isArray(list) || list.length > 24) invalid('BI benchmark terms');
        for (const term of list) string(term, 'BI benchmark term', 300);
      }
    }
  }
  return sets as BiBenchmark[];
}

export function validateEdition(value: unknown) {
  const { pluginVersion: producer, domains, biBenchmarks, benchmarkScore, ...extra } = record(value, 'BI edition');
  if (Object.keys(extra).length || producer !== undefined && !pluginVersion(producer)) invalid('BI provenance');
  if (domains !== undefined) checkDomains(domains);
  if (biBenchmarks !== undefined) checkBiBenchmarks(biBenchmarks);
  if (benchmarkScore !== undefined && !validKnowledgeRating(benchmarkScore)) invalid('BI benchmark score');
}

function checkBenchmarks(value: unknown, snapshot: Snapshot) {
  const input = record(value, 'benchmarks');
  const core = rows(input.core, 'core benchmarks');
  const bi = checkBiBenchmarks(input.bi);
  if (Object.keys(input).length !== 2 || core.length > 1000) invalid('benchmarks');
  const seen = new Set<string>();
  const passages = new Set(snapshot.passages.map(({ id }) => id));
  for (const item of core) {
    const { name, questions, ...extra } = record(item, 'benchmark set');
    const id = string(name, 'benchmark set', 512);
    const normalized = benchmarkQuestions(questions);
    if (seen.has(id) || Object.keys(extra).length || !normalized || canonical(questions) !== canonical(normalized) ||
        normalized.some(q => q.evidence.some(id => !passages.has(id)))) invalid('benchmark set');
    seen.add(id);
  }
  return { core: core as BenchmarkSet[], bi };
}

function projected(snapshot: Snapshot): Snapshot {
  const { format, status, vault, publication, schema, cards, relationships, passages, biDashboard } = snapshot;
  const { revision, publisher, publishedAt, parent } = publication;
  const cited = new Set(passages.map(({ sourceId }) => sourceId));
  return {
    format, status, vault: { id: vault.id, title: vault.title, kind: vault.kind },
    publication: { revision, publisher, publishedAt, ...(parent && { parent }) },
    schema: { id: schema.id, version: schema.version, document: schema.document, sha256: schema.sha256 },
    cards: cards.map(({ id, type, key, title, version, fields, fieldStates, fieldProvenance, domainAssignment, markdownBody }) => ({
      id, type, key, title, version, fields, ...(fieldStates && { fieldStates }), ...(fieldProvenance && { fieldProvenance }),
      ...(markdownBody && { markdownBody }),
      ...(domainAssignment && { domainAssignment: {
        id: domainAssignment.id, label: domainAssignment.label, basis: domainAssignment.basis,
        ...(domainAssignment.classification && { classification: domainAssignment.classification }),
        ...(domainAssignment.matches && { matches: domainAssignment.matches }),
        ...(domainAssignment.evidence && { evidence: domainAssignment.evidence.map(({ domain, term, quote, locator: at }) =>
          ({ domain, term, quote, ...(at && { locator: portableLocator(at) }) })) }) } }),
    })),
    sources: snapshot.sources.filter(({ id }) => cited.has(id)).map(({ id, ref, version, sha256 }) =>
      ({ id, ref: portableLocator(ref), version, ...(sha256 && { sha256 }) })),
    relationships: relationships.map(({ from, to, kind, provenance }) => ({ from, to, kind, ...(provenance && { provenance }) })),
    passages: passages.map(({ id, sourceId, cardId, locator: at, text, sha256 }) =>
      ({ id, sourceId, ...(cardId && { cardId }), locator: portableLocator(at), text, sha256 })),
    ...(biDashboard && { biDashboard }),
  };
}

export function editionDomains(snapshot: Snapshot, extra: Domain[] = []) {
  return domainList([...snapshot.cards.flatMap(card => cardDomains(card, snapshot.schema.document.domain)),
    ...domainList(snapshot.schema.document.domains), ...domainList(snapshot.schema.document.domain),
    ...snapshot.biEdition?.domains ?? [], ...extra]);
}

export function packageClassification(vault: Classification, domains: readonly Domain[]): Classification {
  return vault === 'confidential' || domains.some(domain => domain.classification === 'confidential') ? 'confidential' : vault;
}

function frame(manifest: Buffer, entries: readonly Buffer[]) {
  const length = entries.reduce((total, bytes) => total + bytes.length, manifest.length + headerSize);
  if (length > portableLimit || !manifest.length || manifest.length > manifestLimit) invalid('archive size');
  const header = Buffer.alloc(headerSize);
  magic.copy(header);
  header.writeUInt32BE(manifest.length, magic.length);
  header.write(sha256(manifest), magic.length + 4, 'hex');
  return Buffer.concat([header, manifest, ...entries], length);
}

export function writePortable(snapshot: Snapshot, options: {
  classification: Classification; domains?: Domain[]; benchmarks?: BenchmarkSet[];
  biBenchmarks?: BiBenchmark[]; pluginVersion?: string; originals?: ReadonlyMap<string, Buffer>; exportedAt?: string;
  introduction?: KnowledgeIntroduction; benchmarkScore?: number;
  secret?: (value: string) => boolean;
}) {
  const domains = editionDomains(snapshot, options.domains);
  // The label travels in the manifest but no longer blocks an export (owner directive, DECISIONS 2026-11-30). Possible
  // credentials still do (knowledge-package-sensitive).
  const classification = packageClassification(options.classification, domains);
  const clean = validateSnapshot(projected(snapshot));
  const included = new Set(clean.passages.map(({ id }) => id));
  const benchmarks = checkBenchmarks({
    core: (options.benchmarks ?? []).map(({ name, questions }) =>
      ({ name, questions: questions.filter(q => q.evidence.every(id => included.has(id))) })),
    bi: options.biBenchmarks ?? snapshot.biEdition?.biBenchmarks ?? [],
  }, clean);
  const version = snapshot.biEdition?.pluginVersion ?? options.pluginVersion ?? null;
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  if (!timestamp(exportedAt) || version !== null && !pluginVersion(version)) invalid('export provenance');
  const values = [clean, benchmarks, domains];
  values.forEach(value => safeValue(value, options.secret));
  const parts: { name: string; data: Buffer }[] = names.map((name, index) => ({ name, data: Buffer.from(canonical(values[index])) }));
  const benchmarkScore = options.benchmarkScore ?? snapshot.biEdition?.benchmarkScore;
  if (options.introduction || benchmarkScore !== undefined) {
    if (benchmarkScore !== undefined && !validKnowledgeRating(benchmarkScore)) invalid('BI benchmark score');
    const intro = { ...(options.introduction && { introduction: knowledgeIntroduction(options.introduction) }),
      ...(benchmarkScore !== undefined && { benchmarkScore }) };
    safeValue(intro, options.secret);
    parts.push({ name: 'introduction.json', data: Buffer.from(canonical(intro)) });
  }
  for (const [hash, data] of [...options.originals ?? []].sort(([a], [b]) => a.localeCompare(b))) {
    if (!clean.sources.some(source => source.sha256 === hash) || sha256(data) !== hash) invalid('original checksum');
    safeValue(decoder.decode(data), options.secret);
    parts.push({ name: 'original/' + hash, data });
  }
  const manifest: Manifest = { format: portableFormat, exportedAt,
    revision: clean.publication.revision, pluginVersion: version, classification, vaultClassification: options.classification,
    entries: parts.map(({ name, data }) => ({ name, bytes: data.length, sha256: sha256(data) })) };
  return frame(Buffer.from(canonical(manifest)), parts.map(({ data }) => data));
}

export function portableFrame(bytes: Buffer) {
  if (bytes.length <= headerSize || bytes.length > portableLimit || !bytes.subarray(0, magic.length).equals(magic)) invalid('archive header');
  const size = bytes.readUInt32BE(magic.length);
  if (!size || size > manifestLimit || headerSize + size > bytes.length) invalid('manifest length');
  const raw = bytes.subarray(headerSize, headerSize + size);
  if (sha256(raw) !== bytes.subarray(magic.length + 4, headerSize).toString('hex')) invalid('manifest checksum');
  const input = record(parsed(raw, 'manifest'), 'manifest');
  if (input.format !== portableFormat || !timestamp(input.exportedAt) || !label(input.classification) || !label(input.vaultClassification) ||
      input.pluginVersion !== null && !pluginVersion(input.pluginVersion) || Object.keys(input).length !== 7) invalid('manifest version or provenance');
  string(input.revision, 'manifest revision');
  const listed = rows(input.entries, 'manifest entries');
  if (listed.length < names.length) invalid('archive entries');
  const entries = new Map<string, Buffer>();
  let offset = headerSize + size;
  for (const [index, item] of listed.entries()) {
    const { name, bytes: length, sha256: hash, ...extra } = record(item, 'manifest entry');
    if (typeof name !== 'string' || (index < names.length ? name !== names[index] :
        !(index === names.length && name === 'introduction.json') && !originalName.test(name)) ||
        entries.has(name) || Object.keys(extra).length || typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 ||
        length > bytes.length - offset || typeof hash !== 'string' || !digestPattern.test(hash)) invalid('entry metadata');
    const contents = bytes.subarray(offset, offset + length);
    if (sha256(contents) !== hash) invalid('entry checksum');
    entries.set(name, contents);
    offset += length;
  }
  if (offset !== bytes.length) invalid('trailing bytes');
  return { manifest: input as Manifest, raw, entries };
}

// Used by the AEP dataset adapter after it verifies the stamped artifact and content digest.
export const assemblePortable = frame;

export function readPortable(bytes: Buffer) {
  const { manifest, entries } = portableFrame(bytes);
  const snapshot = validateSnapshot(parsed(entries.get(names[0])!, 'publication'));
  if (snapshot.publication.revision !== manifest.revision || canonical(snapshot) !== canonical(projected(snapshot))) invalid('publication metadata');
  const benchmarks = checkBenchmarks(parsed(entries.get(names[1])!, 'benchmarks'), snapshot);
  const domains = checkDomains(parsed(entries.get(names[2])!, 'domains'));
  const intro = entries.get('introduction.json');
  const { introduction: rawIntroduction, benchmarkScore, ...extra } = intro ? record(parsed(intro, 'introduction'), 'introduction') : {};
  if (Object.keys(extra).length || benchmarkScore !== undefined && !validKnowledgeRating(benchmarkScore)) invalid('introduction');
  const introduction = rawIntroduction === undefined ? undefined : knowledgeIntroduction(rawIntroduction);
  safeValue(introduction);
  if (canonical(domains) !== canonical(editionDomains(snapshot, domains)) ||
      manifest.classification !== packageClassification(manifest.vaultClassification, domains)) invalid('classification');
  const originals = new Map<string, Buffer>();
  for (const [name, contents] of entries) {
    const hash = originalName.exec(name)?.[1];
    if (!hash) continue;
    if (!snapshot.sources.some(source => source.sha256 === hash) || sha256(contents) !== hash) invalid('original checksum');
    decoder.decode(contents);
    originals.set(hash, contents);
  }
  const editionHash = sha256(canonical({ snapshot, benchmarks, domains, pluginVersion: manifest.pluginVersion }));
  return { manifest, snapshot, benchmarks, domains, originals, editionHash, introduction, benchmarkScore: benchmarkScore as number | undefined };
}
