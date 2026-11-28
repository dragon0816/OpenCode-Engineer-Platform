// Synthetic knowledge base for Git publishing tests. No real company content.
import { canonical, sha256, snapshotFormat, type Snapshot } from '../../../packages/knowledge/src/snapshot.ts';

export const gitAsOf = new Date('2026-11-27T08:00:00.000Z');
export const gitPolicy = { version: 1 as const, windowDays: 90, dateFields: { event: 'event_date' } };

const cards: [string, string | undefined, string][] = [
  ['recent', '2026-11-20', 'Synthetic tuner Alpha drifts 0.4 dB after warm-up.'],
  ['edge', '2026-08-30', 'Synthetic tuner Bravo drifts 0.7 dB after warm-up.'],
  ['old', '2026-08-29', 'Synthetic tuner Charlie drifts 0.9 dB after warm-up.'],
  ['undated', undefined, 'Synthetic tuner Delta drifts 1.1 dB after warm-up.'],
  ['future', '2026-12-01', 'Synthetic tuner Echo drifts 1.3 dB after warm-up.'],
];

export function gitSnapshot(revision = 'git-1', publishedAt = '2026-11-21T10:00:00Z', extra = ''): Snapshot {
  const document = { fields: ['event_date', 'summary'] };
  const snapshot: Snapshot = {
    format: snapshotFormat, status: 'published', vault: { id: 'synthetic-git-kb', kind: 'bi', title: 'Synthetic Git knowledge' },
    publication: { revision, publishedAt, publisher: 'synthetic-owner' },
    schema: { id: 'synthetic-git', version: '1', document, sha256: sha256(canonical(document)) },
    sources: [], cards: [], relationships: [], passages: [],
  };
  for (const [name, date, text] of cards) {
    const body = text + extra;
    snapshot.sources.push({ id: `source-${name}`, ref: `C:/synthetic-owner/raw/${name}.md`, version: '1' });
    snapshot.cards.push({ id: `card-${name}`, type: 'event', key: name, title: `Tuner ${name}`, version: revision,
      fields: { ...(date && { event_date: { value: date, quote: date } }), summary: { value: body, quote: body } } });
    snapshot.passages.push({ id: `passage-${name}`, sourceId: `source-${name}`, cardId: `card-${name}`, locator: `${name}.md#L1`,
      text: body, sha256: sha256(body) });
  }
  snapshot.relationships.push({ from: 'card-recent', to: 'card-old', kind: 'supersedes' });
  return snapshot;
}
