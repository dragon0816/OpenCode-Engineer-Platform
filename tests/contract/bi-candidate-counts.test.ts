import assert from 'node:assert/strict';
import { test } from 'node:test';

const { candidateCardCounts } = await import(new URL('../../apps/web/src/bi-candidate-counts.js', import.meta.url).href) as
  { candidateCardCounts: (candidates: { id: string; state: string }[]) => { accepted: number; held: number; both: number } };

// Ingest said 「1 張可送審、1 張需處理」 while review showed one card (field report on 1.0.62).
test('the ingest summary counts cards, not candidates, and names a card counted as both', () => {
  assert.deepEqual(candidateCardCounts([{ id: 'syn-alpha', state: 'pass' }, { id: 'syn-alpha', state: 'needs-attention' }]),
    { accepted: 1, held: 0, both: 1 });
  assert.deepEqual(candidateCardCounts([{ id: 'syn-alpha', state: 'pass' }, { id: 'syn-alpha', state: 'pass' },
    { id: 'syn-beta', state: 'needs-attention' }, { id: 'syn-gamma', state: 'awaiting-review' }]), { accepted: 2, held: 1, both: 0 });
  assert.deepEqual(candidateCardCounts([]), { accepted: 0, held: 0, both: 0 });
});
