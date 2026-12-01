import { portableLocator, sensitiveKnowledgeKey, sensitiveKnowledgeText } from '../../../../packages/knowledge/src/portable.ts';
import { canonical, digestPattern, identifier, sha256, type Card, type SnapshotPassage } from '../../../../packages/knowledge/src/snapshot.ts';
import { sourceUploadLimit } from '../../../../packages/knowledge/src/ingest.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { requirePlugin } from './zip.ts';

export type EditionActivation = {
  knowledgeBaseId: string; name: string; type: 'bi' | 'rag'; editionId: string;
  kind: 'published' | 'local' | 'imported'; createdAt: string; cardCount: number;
};

const pageBytes = 4 * 1024 * 1024;
const maxCardBytes = 16 * 1024 * 1024;
const sensitiveParameter = /^(?:token|key|signature|sig|x-amz-.+|x-goog-.+)$/i;
const knowledgeId = (value: unknown): value is string => typeof value === 'string' && identifier.test(value);
const allowed = (vault: string, patterns?: string[]) => !patterns || patterns.some(pattern =>
  pattern.endsWith('*') ? vault.startsWith(pattern.slice(0, -1)) : vault === pattern);
const editionKey = (vault: string, revision: string) => sha256(vault + '\0' + revision);

function indexEdition(snapshot: NonNullable<ReturnType<KnowledgeStore['snapshot']>>) {
  const sources = new Map(snapshot.sources.map(source => [source.id, source]));
  const passages = new Map<string, SnapshotPassage[]>();
  for (const passage of snapshot.passages) {
    if (passage.cardId === undefined) continue;
    const list = passages.get(passage.cardId);
    if (list) list.push(passage);
    else passages.set(passage.cardId, [passage]);
  }
  return { snapshot, passages, sources, cards: new Map(snapshot.cards.map(card => [card.id, card])) };
}

export class PluginKnowledge {
  private cached?: ReturnType<typeof indexEdition> & { hash: string };
  private readonly store: KnowledgeStore;
  private readonly isLocal: (vault: string, revision: string) => boolean;
  private readonly redact: (value: string) => string;

  constructor(store: KnowledgeStore, isLocal: PluginKnowledge['isLocal'], redact: PluginKnowledge['redact']) {
    this.store = store;
    this.isLocal = isLocal;
    this.redact = redact;
  }

  private secret(value: string) {
    if (this.redact(value) !== value || sensitiveKnowledgeText(value)) return true;
    if (!/^https?:\/\//i.test(value)) return false;
    const url = URL.parse(value);
    return Boolean(url && (url.username || url.password || [...url.searchParams.keys()].some(key =>
      sensitiveKnowledgeKey.test(key) || sensitiveParameter.test(key))));
  }

  private safe<T>(value: T): T {
    if (typeof value === 'string') return (this.secret(value) ? '[redacted]' : value) as T;
    if (Array.isArray(value)) return value.map(item => this.safe(item)) as T;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !this.secret(key)).map(([key, item]) => [
        key, item != null && item !== '' && (sensitiveKnowledgeKey.test(key) || /^token$/i.test(key)) ? '[redacted]' : this.safe(item),
      ])) as T;
    return value;
  }

  private metadata(vault: string, revision: string, snapshot: NonNullable<ReturnType<KnowledgeStore['snapshot']>>): EditionActivation | undefined {
    if (this.secret(vault) || this.secret(revision)) return;
    return {
      knowledgeBaseId: vault, editionId: editionKey(vault, revision), name: this.safe(snapshot.vault.title),
      type: snapshot.vault.kind === 'bi' ? 'bi' : 'rag',
      kind: this.isLocal(vault, revision) ? 'local' : this.store.isOfflineEdition(vault, revision) ? 'imported' : 'published',
      createdAt: snapshot.publication.publishedAt, cardCount: snapshot.cards.length,
    };
  }

  activation(vault: string, edition: string) {
    const [binding] = this.store.activeEditionBindings(vault);
    if (!binding || binding.revision !== edition) return;
    const snapshot = this.store.snapshot(vault, edition);
    return snapshot && this.metadata(vault, edition, snapshot);
  }

  list(params: Record<string, unknown>, patterns?: string[]) {
    requirePlugin(!Object.keys(params).length, 'runtime-input');
    const editions = this.store.activeEditionBindings().flatMap(({ vault, revision }) => {
      if (!allowed(vault, patterns)) return [];
      const snapshot = this.store.snapshot(vault, revision);
      const metadata = snapshot && this.metadata(vault, revision, snapshot);
      return metadata ? [metadata] : [];
    });
    return { editions };
  }

  private edition(editionId: unknown, patterns?: string[]) {
    requirePlugin(typeof editionId === 'string' && digestPattern.test(editionId), 'runtime-input');
    const binding = this.store.activeEditionBindings().find(({ vault, revision }) =>
      allowed(vault, patterns) && editionKey(vault, revision) === editionId);
    requirePlugin(binding && !this.secret(binding.vault) && !this.secret(binding.revision), 'runtime-forbidden');
    if (this.cached?.hash !== binding.hash) {
      const snapshot = this.store.snapshot(binding.vault, binding.revision);
      requirePlugin(snapshot, 'runtime-forbidden');
      this.cached = { hash: binding.hash, ...indexEdition(snapshot) };
    }
    return this.cached;
  }

  cards(params: Record<string, unknown>, patterns?: string[]) {
    const { editionId, cursor, limit = 50, ...extra } = params;
    requirePlugin(!Object.keys(extra).length && typeof limit === 'number' && Number.isInteger(limit) &&
      limit >= 1 && limit <= 500, 'runtime-input');
    const edition = this.edition(editionId, patterns);
    let offset = 0;
    if (cursor !== undefined) {
      requirePlugin(typeof cursor === 'string' && cursor.length <= 72 && cursor.startsWith(editionId + '.') &&
        /^[1-9]\d{0,5}$/.test(cursor.slice(65)), 'runtime-input');
      offset = Number(cursor.slice(65));
    }
    const { snapshot } = edition;
    const cards = [];
    let bytes = 0;
    for (const card of snapshot.cards.slice(offset, offset + limit)) {
      const projected = this.project(card, edition);
      const size = Buffer.byteLength(JSON.stringify(projected));
      if (cards.length && bytes + size > pageBytes) break;
      requirePlugin(size <= maxCardBytes, 'runtime-input');
      cards.push(projected);
      bytes += size;
    }
    const next = offset + cards.length;
    return { cards, nextCursor: next < snapshot.cards.length ? editionId + '.' + next : null };
  }

  evidence(editionId: unknown, cardIds: unknown, patterns?: string[]) {
    requirePlugin(Array.isArray(cardIds) && cardIds.length >= 1 && cardIds.length <= 48 &&
      cardIds.every(knowledgeId) && new Set(cardIds).size === cardIds.length, 'runtime-input');
    const edition = this.edition(editionId, patterns);
    const { snapshot } = edition;
    const lines = [canonical({ editionId, knowledgeBaseId: snapshot.vault.id, revision: snapshot.publication.revision })];
    let size = Buffer.byteLength(lines[0]);
    for (const id of cardIds) {
      const card = edition.cards.get(id);
      requirePlugin(card && !this.secret(id), 'runtime-forbidden');
      const line = canonical(this.project(card, edition));
      size += Buffer.byteLength(line) + 1;
      requirePlugin(size <= sourceUploadLimit, 'runtime-input');
      lines.push(line);
    }
    return { ref: 'knowledge-edition:' + editionId, bytes: Buffer.from(lines.join('\n')) };
  }

  private project(card: Card, { snapshot, passages, sources }: ReturnType<typeof indexEdition>) {
    const { id, type, key, title, version, fields, fieldStates } = card;
    const { id: schemaId, version: schemaVersion } = snapshot.schema;
    const citations = (passages.get(id) ?? []).map(({ id, sourceId, locator, sha256 }) =>
      ({ id, sourceId, locator: portableLocator(locator), sha256 }));
    const references = [...new Set(citations.map(({ sourceId }) => sourceId))].map(sourceId => {
      const { ref, version, sha256 } = sources.get(sourceId)!;
      return { id: sourceId, ref: portableLocator(ref), version, ...(sha256 && { sha256 }) };
    });
    const dates = Object.fromEntries(['createdAt', 'updatedAt', 'reviewedAt', 'date'].flatMap(name => {
      const value = fields[name];
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.+)?$/.test(value) && Number.isFinite(Date.parse(value)) ?
        [[name, value]] : [];
    }));
    return this.safe({ id, type, key, title, version, schema: { id: schemaId, version: schemaVersion }, fields,
      ...(fieldStates && { fieldStates }), citations, sources: references,
      reviewStatus: /^review-[a-f\d]{64}$/.test(snapshot.publication.revision) ? 'approved' : 'published',
      dates: { ...dates, editionCreatedAt: snapshot.publication.publishedAt } });
  }
}
