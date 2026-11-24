import { canonical, sha256, validateSnapshot, type Snapshot } from './snapshot.ts';

export type CardDecision = 'accepted' | 'rejected' | 'pending';

function evidenceByCard(snapshot: Snapshot | null | undefined) {
  const result = new Map<string, string[]>();
  if (!snapshot) return result;
  const sources = new Map(snapshot.sources.map(source => [source.id, source]));
  for (const passage of snapshot.passages) {
    if (!passage.cardId) continue;
    if (!result.has(passage.cardId)) result.set(passage.cardId, []);
    result.get(passage.cardId)!.push(canonical([passage, sources.get(passage.sourceId)]));
  }
  return result;
}

export function reviewCardIds(previous: Snapshot | null | undefined, candidate: Snapshot) {
  const before = new Map(previous?.cards.map(card => [card.id, card]));
  const previousEvidence = evidenceByCard(previous);
  const candidateEvidence = previous && evidenceByCard(candidate);
  const changed = new Set(candidate.cards.filter(card => {
    const old = before.get(card.id);
    before.delete(card.id);
    return !old || canonical(card) !== canonical(old) ||
      JSON.stringify(candidateEvidence?.get(card.id)) !== JSON.stringify(previousEvidence.get(card.id));
  }).map(card => card.id));
  for (const id of before.keys()) changed.add(id);
  return changed;
}

function uniqueId(used: { has(id: string): boolean }, prefix: string, original: string) {
  const stem = prefix + '-' + sha256(original);
  let id = stem;
  let suffix = 1;
  while (used.has(id)) id = stem + '-' + suffix++;
  return id;
}

export function selectReviewedCards(previous: Snapshot | undefined, candidate: Snapshot, accepted: Set<string>) {
  const changes = reviewCardIds(previous, candidate);
  if (!accepted.size || [...accepted].some(id => !changes.has(id))) throw new Error('Accept a current card change first');
  if (accepted.size === changes.size) return candidate;

  const useCandidate = (id: string) => !changes.has(id) || accepted.has(id);
  const incoming = candidate.passages.filter(item => item.cardId && useCandidate(item.cardId));
  const retained = previous?.passages.filter(item => !item.cardId || !useCandidate(item.cardId)) ?? [];
  const sourceMap = new Map<string, Snapshot['sources'][number]>();
  const keepSources = (snapshot: Snapshot | undefined, passages: Snapshot['passages']) => {
    const used = new Set(passages.map(item => item.sourceId));
    const remapped = new Map<string, string>();
    for (const source of snapshot?.sources ?? []) {
      if (!used.has(source.id)) continue;
      let id = source.id;
      const sameId = sourceMap.get(id);
      if (sameId && canonical(sameId) !== canonical(source)) {
        id = uniqueId(sourceMap, 'retained-source', source.id);
        remapped.set(source.id, id);
      }
      sourceMap.set(id, { ...source, id });
    }
    return remapped;
  };
  keepSources(candidate, incoming);
  const retainedSourceIds = keepSources(previous, retained);
  const passageIds = new Set(incoming.map(item => item.id));
  const retainedPassageIds = new Map<string, string>();
  const passages = incoming.concat(retained.map(item => {
    const id = passageIds.has(item.id) ? uniqueId(passageIds, 'retained-passage', item.id) : item.id;
    passageIds.add(id);
    if (id !== item.id) retainedPassageIds.set(item.id, id);
    return { ...item, id, sourceId: retainedSourceIds.get(item.sourceId) ?? item.sourceId };
  }));
  const cards = candidate.cards.filter(card => useCandidate(card.id)).concat(
    previous?.cards.filter(card => !useCandidate(card.id)).map(card => {
      if (!card.fieldProvenance || !retainedPassageIds.size) return card;
      const remap = (value: unknown) => typeof value === 'string' ? retainedPassageIds.get(value) ?? value : value;
      const fieldProvenance = Object.fromEntries(Object.entries(card.fieldProvenance).map(([field, value]) =>
        [field, Array.isArray(value) ? value.map(remap) : remap(value)]));
      return { ...card, fieldProvenance };
    }) ?? []);
  const ids = new Set(cards.map(card => card.id));
  if (!cards.length || !passages.length) throw new Error('Cards and evidence are required');

  const edgeKey = ({ from, to, kind }: Snapshot['relationships'][number]) => JSON.stringify([from, to, kind]);
  const canUse = ({ from, to }: Snapshot['relationships'][number]) => useCandidate(from) && useCandidate(to);
  const present = ({ from, to }: Snapshot['relationships'][number]) => ids.has(from) && ids.has(to);
  const relationships = new Map(candidate.relationships.filter(edge => canUse(edge) && present(edge)).map(edge => [edgeKey(edge), edge]));
  for (const edge of previous?.relationships ?? []) {
    if (!canUse(edge) && present(edge)) relationships.set(edgeKey(edge), edge);
  }

  // A selected subset is a local publication. The repository tag and audit
  // metadata describe the full commit and must not be attributed to the subset.
  const { repository: _repository, ...local } = candidate;
  return validateSnapshot({ ...local, cards, passages, sources: [...sourceMap.values()], relationships: [...relationships.values()] });
}
