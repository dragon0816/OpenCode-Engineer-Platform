import { gzipSync, gunzipSync } from 'node:zlib';
import { assemblePortable, portableFrame, readPortable, portableLimit } from '../../../../packages/knowledge/src/portable.ts';
import { canonical, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { assetKey, identity, record, array, type CatalogItem, type Identity } from './catalog.ts';
import { HttpError } from '../http/errors.ts';

export const datasetLimit = 20 * 1024 * 1024;
const format = 'aep-bi-dataset-snapshot/1';
const schemaId = 'oep/portable-knowledge';
const version = '1.0.0';
const formatName = 'oep-kb';
const cardTypes = {
  manifest: 'Manifest',
  'publication.json': 'Publication',
  'benchmarks.json': 'Benchmarks',
  'domains.json': 'Domains',
} as const;
type Section = keyof typeof cardTypes;
const fields = [{ name: 'text', label: 'UTF-8 text', kind: 'str', class: 'sourced' }];
const schemaDocument = { schema_id: schemaId, title: 'OEP portable knowledge', version,
  types: Object.values(cardTypes).map(name => ({ name, label: name, naming: ['text'], fields })) };

// AEP's BI catalog hashes its schema using sorted keys, one-space indent and a trailing newline.
const sortedSchema = JSON.stringify(JSON.parse(canonical(schemaDocument)), null, 1) + '\n';
const schema = { document: schemaDocument, source: 'installed', ref: schemaId + '@' + version,
  id: schemaId, version, sha256: sha256(sortedSchema) };
const unsupported = () => new HttpError(422, 'share-format-unsupported');
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export const portableDatasetItem = ({ asset, kind }: Pick<CatalogItem, 'asset' | 'kind'>) =>
  kind === 'bi_dataset' && /^oep-kb-[a-f0-9]{40}$/.test(asset.name);

function makeBody(bytes: Buffer) {
  const { manifest, raw, entries } = portableFrame(bytes);
  if (manifest.classification === 'confidential' || entries.size !== 3) throw unsupported();
  const cards = [];
  const counts: Record<string, number> = {};
  const pieces = new Map([['manifest', raw], ...entries]);
  for (const [section, data] of pieces) {
    const type = cardTypes[section as Section];
    if (!type) throw unsupported();
    const text = decoder.decode(data);
    let index = 0;
    for (let start = 0; start < text.length; index++) {
      let end = Math.min(start + 8_000, text.length);
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const id = type.toLowerCase() + '-' + index;
      const at = manifest.exportedAt;
      const fields = { text: { value: text.slice(start, end), kind: 'source', ref: section, by: 'oep', at } };
      cards.push({ id, entity_type: type, canonical_key: id, name: type + ' ' + (index + 1),
        version: 1, synthetic: false, created: at, updated: at, created_by_import: null, fields, history: [] });
      start = end;
    }
    counts[type] = index;
  }
  return { format, classification: 'INTERNAL', dataset: formatName, schema, cards, imports: [],
    meta: { source_last_updated: manifest.exportedAt, stats: {
      cards: cards.length, cards_by_type: counts, fields: cards.length, history: 0, imports: 0,
    } } };
}

export function datasetArtifact(bytes: Buffer, namespace: string) {
  const edition = readPortable(bytes);
  const body = makeBody(bytes);
  const digest = sha256(canonical(body));
  const artifact = gzipSync(canonical({ ...body, digest, publication: null }));
  if (artifact.length > datasetLimit) throw unsupported();
  const asset = { namespace, name: 'oep-kb-' + edition.editionHash.slice(0, 40), version };
  return { asset, digest, artifact, edition };
}

export function portableFromDataset(artifact: Buffer, expected: Identity) {
  try {
    if (artifact.length > datasetLimit) throw unsupported();
    const json = decoder.decode(gunzipSync(artifact, { maxOutputLength: portableLimit * 3 }));
    const { publication, digest, ...body } = record(JSON.parse(json));
    if (canonical({ ...body, digest, publication }) !== json || sha256(canonical(body)) !== digest ||
        canonical(body.schema) !== canonical(schema) || body.format !== format ||
        body.dataset !== formatName || body.classification !== 'INTERNAL') throw unsupported();
    const stamp = record(publication);
    if (assetKey(identity(stamp)) !== assetKey(expected) || typeof stamp.published_by !== 'string' ||
        typeof stamp.published_at !== 'string' || !Number.isFinite(Date.parse(stamp.published_at))) throw unsupported();
    const pieces = new Map<string, string[]>();
    for (const row of array(body.cards, 50_000)) {
      const { fields } = record(row);
      const { ref, value } = record(record(fields).text);
      if (typeof ref !== 'string' || !Object.hasOwn(cardTypes, ref) || typeof value !== 'string' ||
          !value.length || value.length > 8_000 || !value.isWellFormed()) throw unsupported();
      const parts = pieces.get(ref) ?? [];
      parts.push(value);
      pieces.set(ref, parts);
    }
    const sections = Object.keys(cardTypes).map(name => Buffer.from((pieces.get(name) ?? []).join('')));
    const portable = assemblePortable(sections[0], sections.slice(1));
    const edition = readPortable(portable);
    if (expected.name !== 'oep-kb-' + edition.editionHash.slice(0, 40) || canonical(makeBody(portable)) !== canonical(body)) throw unsupported();
    return portable;
  } catch { throw unsupported(); }
}
