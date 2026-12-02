import { objectForSource, type WorkflowCardRaw } from './workflow-source.ts';
import { canonical, sha256, snapshotFormat, type Card, type Snapshot, type Source } from './snapshot.ts';

export const workflowCardPublisher = 'oep-workflow';
export const workflowCardVault = /^[a-z][a-z0-9-]{0,63}$/;
export const workflowCardId = /^[a-f0-9]{64}$/;
export const workflowCardRevision = (operation: string) => 'workflow-' + sha256(operation);
export const workflowSourceRef = (vault: string, id: string) => `/api/knowledge/workflow-source/${vault}/${id}`;

export type WorkflowCardWrite = {
  vault: { id: string; title: string; type: string };
  id: string;
  operation: string;
  title?: string;
  fields: Record<string, string | null>;
  confidence: Record<string, number | null>;
  provenance: Record<string, unknown>;
  raw?: WorkflowCardRaw;
};

export function workflowCardEdition(input: WorkflowCardWrite, base: Snapshot | undefined, previousTime: number, now: number) {
  const { id, vault, operation, raw } = input;
  if (!workflowCardVault.test(vault.id) || !workflowCardId.test(id) ||
      base && (base.publication.publisher !== workflowCardPublisher || base.schema.id !== vault.type)) {
    throw new Error('Workflow knowledge destination is unavailable');
  }
  const prior = base?.cards.find(card => card.id === id);
  const priorSource = base?.sources.find(source => source.id === id);
  if (raw ? prior || priorSource : !prior || !priorSource) throw new Error('Workflow knowledge source is unavailable');
  const revision = workflowCardRevision(operation);
  const rawData = raw && objectForSource(raw);
  const source: Source = priorSource ?? { id, ref: workflowSourceRef(vault.id, id), version: revision, sha256: rawData!.hash };
  const card: Card = { id, type: vault.type, key: id, title: input.title ?? prior?.title ?? vault.title, version: revision,
    fields: { ...prior?.fields, ...input.fields, 'Source note': source.ref },
    fieldStates: { ...prior?.fieldStates, ...Object.fromEntries(Object.entries(input.confidence)
      .map(([name, confidence]) => [name, { confidence }])) },
    fieldProvenance: { ...prior?.fieldProvenance, ...input.provenance } };
  const document = { fields: Object.keys(card.fields) };
  const date = new Date(Math.max(previousTime + 1, now)).toISOString();
  const recordPassages = Object.entries(card.fields).filter(([name, value]) => name !== 'Source note' && typeof value === 'string' && value.trim())
    .map(([name, value]) => ({ locator: 'field:' + name, text: `${name}: ${value}` }));
  const transcripts = raw ? Array.from(raw.text.matchAll(/[\s\S]{1,3000}/gu), ([text], index) =>
    ({ locator: `transcript:${index + 1}`, text })).filter(({ text }) => text.trim()) :
    (base?.passages ?? []).filter(passage => passage.cardId === id && passage.locator.startsWith('transcript:'));
  const passages = [...recordPassages, ...transcripts].map(({ locator, text }) =>
    ({ id: sha256(id + '\0' + locator), sourceId: id, cardId: id, locator, text, sha256: sha256(text) }));
  const snapshot: Snapshot = { format: snapshotFormat, status: 'published', vault: { id: vault.id, title: vault.title, kind: 'bi' },
    publication: { revision, publisher: workflowCardPublisher, publishedAt: date,
      ...(base && { parent: base.publication.revision }) },
    schema: { id: vault.type, version: '1', document, sha256: sha256(canonical(document)) },
    sources: priorSource ? base!.sources : [...(base?.sources ?? []), source],
    cards: [...(base?.cards ?? []).filter(item => item.id !== id), card], relationships: base?.relationships ?? [],
    passages: [...(base?.passages ?? []).filter(item => item.cardId !== id), ...passages] };
  return { snapshot, revision, card, rawData };
}
