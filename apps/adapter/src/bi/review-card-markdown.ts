import { reviewSchema } from '../../../../packages/knowledge/src/ingest.ts';
import { canonical, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { cardDomains } from '../../../../packages/knowledge/src/bi/domains.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import type { Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';
import { parseCardMarkdown, verifyCardMarkdown } from './card-markdown.ts';
import type { CardQuote } from './card-markdown.ts';
import type { Segment } from './document-worker.ts';

type Edit = ReturnType<KnowledgeStore['reviewCardEdit']>;

function evidenceFields(card: Edit['card']) {
  const fields = new Map<string, string>();
  for (const [field, raw] of Object.entries(card.fieldProvenance ?? {})) {
    for (const id of Array.isArray(raw) ? raw : [raw]) {
      if (typeof id === 'string') fields.set(id, field);
    }
  }
  return fields;
}

const domainOf = ({ card, snapshot }: Edit) => card.domainAssignment?.id ??
  cardDomains(card, snapshot.schema.document.domain)[0]?.id ?? 'unclassified';

export function reviewCardDocument(store: KnowledgeStore, context: Edit) {
  const { draft, original, snapshot, card, editable } = context;
  const sources = new Map<string, Segment & { ref: string }>();
  const quotes: Omit<CardQuote, 'line'>[] = [];
  const addSource = (id: string, locator: string, ref: string, text: string) => sources.set(id, { locator, ref, text });
  if ('repositorySnapshot' in draft) {
    const byId = new Map(snapshot.sources.map(source => [source.id, source]));
    const originalFields = 'repositorySnapshot' in original ? original.repositorySnapshot.passages : [];
    const originalIds = new Map(originalFields.map(passage => [passage.id, passage]));
    const fields = evidenceFields(card);
    for (const passage of snapshot.passages) {
      if (passage.cardId !== card.id) continue;
      const { sourceId, locator, text } = passage;
      const source = byId.get(sourceId)!;
      let fullText: string | undefined;
      if (source.sha256) {
        try { fullText = store.reviewSource(source.sha256); } catch { /* Imported commit includes only the published excerpts. */ }
      }
      const old = originalIds.get(passage.id) ?? originalFields.find(item => item.cardId === card.id &&
        item.sourceId === sourceId && item.locator === locator && item.text.includes(text));
      const id = fullText === undefined ? `passage:${old?.id ?? passage.id}` : `source:${sourceId}:${locator}`;
      addSource(id, locator, source.ref, fullText ?? old?.text ?? text);
      const field = fields.get(passage.id);
      if (field) quotes.push({ field, source: id, locator, quote: text, start: sources.get(id)!.text.indexOf(text) });
    }
  } else {
    for (const source of draft.sources) {
      addSource(source.id, source.locator ?? `source:${source.id}`, source.ref,
        'markdown' in source ? source.markdown : store.reviewSource(source.sha256));
    }
    for (const { sourceId, field, start, end, cardId } of draft.evidence) {
      if (cardId !== card.id || !field) continue;
      const segment = sources.get(sourceId)!;
      quotes.push({ field, source: sourceId, locator: segment.locator, quote: segment.text.slice(start, end), start });
    }
  }
  return { editable, sources, document: { type: card.type, title: card.title, domain: domainOf(context),
    fields: card.fields, body: card.markdownBody ?? '', quotes } };
}

export function editReviewCard(context: Edit, sources: ReturnType<typeof reviewCardDocument>['sources'], input: unknown,
  domain: (id: string) => Snapshot['cards'][number]['domainAssignment'], schema: Snapshot['schema']) {
  const parsed = parseCardMarkdown(input);
  if ('errors' in parsed) return parsed;
  const { card: edited } = parsed;
  const { card, draft, snapshot } = context;
  const reviewSchemaForCard = Array.isArray(schema.document.fields) ? schema :
    reviewSchema('imported-card', '1', Object.keys(card.fields));
  const { errors, verified } = verifyCardMarkdown(edited, reviewSchemaForCard, card.type, card.title, sources,
    snapshot.publication.revision);
  const assigned = domain(edited.domain);
  if (!assigned) errors.push({ line: edited.domainLine, code: 'parse' });
  if (errors.length) return { errors };
  const fields = Object.fromEntries(Object.entries(edited.fields));
  const next = { ...card, fields, title: edited.title };
  if (edited.body.trim()) next.markdownBody = edited.body;
  else delete next.markdownBody;
  if (assigned!.id !== domainOf(context)) {
    draft.domainOverrides = { ...draft.domainOverrides, [card.id]: assigned! };
  }
  if ('repositorySnapshot' in draft) {
    const candidate = draft.repositorySnapshot;
    const originals = new Map(candidate.passages.filter(passage => passage.cardId === card.id).map(passage =>
      [`passage:${passage.id}`, passage]));
    const fields = evidenceFields(card);
    const citationIds = new Map<string, string[]>();
    const used = new Set<string>();
    const replacement = verified.map(({ anchor, evidence }, index) => {
      const prefix = 'source:';
      const sourceId = anchor.source.startsWith(prefix) ?
        candidate.sources.find(({ id }) => `${prefix}${id}:${anchor.locator}` === anchor.source)?.id :
        (originals.get(anchor.source) ?? candidate.passages.find(passage => passage.cardId === card.id &&
          passage.locator === anchor.locator && sources.get(anchor.source)!.text.includes(passage.text)))?.sourceId;
      if (!sourceId) throw new Error('Unknown review passage');
      const prior = candidate.passages.find(passage => passage.cardId === card.id && passage.sourceId === sourceId &&
        passage.locator === anchor.locator && passage.text === evidence.quote && fields.get(passage.id) === anchor.field && !used.has(passage.id));
      const id = prior?.id ?? 'card-edit-' + sha256(canonical([card.id, index, sourceId, anchor.field, anchor.locator, evidence.start, evidence.quote]));
      used.add(id);
      const ids = citationIds.get(anchor.field) ?? [];
      ids.push(id);
      citationIds.set(anchor.field, ids);
      return { id, sourceId, cardId: card.id, locator: anchor.locator, text: evidence.quote, sha256: sha256(evidence.quote) };
    });
    next.fieldProvenance = Object.fromEntries(citationIds);
    candidate.cards[candidate.cards.findIndex(item => item.id === card.id)] = next;
    candidate.passages = candidate.passages.filter(passage => passage.cardId !== card.id).concat(replacement);
    if (candidate.repository?.tag !== 'working-copy') delete candidate.repository;
  } else {
    const cards = 'parent' in draft ? [draft.addCards, draft.updateCards] : [draft.cards];
    const items = cards.find(group => group.some(item => item.id === card.id));
    if (!items) throw new Error('This review does not replace the card fields');
    const index = items.findIndex(item => item.id === card.id);
    const { fieldProvenance: _derived, domainAssignment: _assignment, ...changes } = next;
    items[index] = { ...items[index], ...changes };
    if (!next.markdownBody) delete items[index].markdownBody;
    const rows = verified.map(({ anchor, evidence }) => ({ sourceId: anchor.source, cardId: card.id,
      field: anchor.field, start: evidence.start, end: evidence.start + evidence.quote.length }));
    draft.evidence = draft.evidence.flatMap(entry => entry.cardId !== card.id ? [entry] : rows.splice(0, 1)).concat(rows);
  }
  return { draft, snapshot: context.preview() };
}
