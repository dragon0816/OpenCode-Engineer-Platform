import type { BiWorkingDeletion } from '../../../../packages/knowledge/src/store.ts';
import { canonical, sha256, type Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';

export type WorkingDeletion = Omit<BiWorkingDeletion, 'name'>;
export const candidateDeletionKey = (run: string, candidate: string) => run + ':' + candidate;
export const cardFingerprint = (card: Snapshot['cards'][number]) => sha256(canonical(card));

export function removeWorkingItems(snapshot: Snapshot, deletions: WorkingDeletion[]) {
  if (!deletions.some(({ kind }) => kind === 'card' || kind === 'source')) return snapshot;
  const cardsById = new Map(snapshot.cards.map(card => [card.id, card]));
  const removedCards = new Set(deletions.filter(item => {
    if (item.kind !== 'card') return false;
    const card = cardsById.get(item.id);
    return card && (!item.fingerprint || item.fingerprint === cardFingerprint(card));
  }).map(item => item.id));
  const removedSources = new Set(deletions.filter(item => item.kind === 'source').map(item => item.id));
  const passages = snapshot.passages.filter(({ cardId, sourceId }) => !removedSources.has(sourceId) && (!cardId || !removedCards.has(cardId)));
  const cards = snapshot.cards.filter(card => !removedCards.has(card.id));
  const sourcesWithRemovedCards = new Set(snapshot.passages.filter(({ cardId }) => cardId && removedCards.has(cardId)).map(({ sourceId }) => sourceId));
  const used = new Set(passages.map(({ sourceId }) => sourceId));
  const sources = snapshot.sources.filter(({ id }) => !removedSources.has(id) && (!sourcesWithRemovedCards.has(id) || used.has(id)));
  if (snapshot.cards.length === cards.length && snapshot.sources.length === sources.length && snapshot.passages.length === passages.length) return snapshot;
  const ids = new Set(passages.map(({ id }) => id));
  const removedPassages = new Set(snapshot.passages.filter(({ id }) => !ids.has(id)).map(({ id }) => id));
  const clean = cards.map(card => {
    if (!card.fieldProvenance) return card;
    const fieldProvenance = Object.fromEntries(Object.entries(card.fieldProvenance).flatMap(([field, value]) => {
      if (!Array.isArray(value)) return typeof value === 'string' && removedPassages.has(value) ? [] : [[field, value]];
      const keep = value.filter(id => typeof id !== 'string' || !removedPassages.has(id));
      return keep.length ? [[field, keep]] : [];
    }));
    return { ...card, fieldProvenance };
  });
  const relationships = snapshot.relationships.filter(({ from, to }) => !removedCards.has(from) && !removedCards.has(to));
  const { repository, ...local } = snapshot;
  return { ...local, sources, cards: clean, passages, relationships,
    ...(repository?.tag === 'working-copy' && { repository: { ...repository,
      evidence: repository.evidence?.filter(row => !removedCards.has(String(row.card_id))).flatMap(row => {
        if (!Array.isArray(row.passageIds)) return [row];
        const passageIds = row.passageIds.filter(id => typeof id === 'string' && ids.has(id));
        return passageIds.length ? [{ ...row, passageIds }] : [];
      }) } }) };
}
