import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { type WorkflowCardWrite } from '../../packages/knowledge/src/workflow-cards.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { workflowNoteResult } from '../../apps/adapter/src/runs/workflow-note.ts';

test('Workflow knowledge writes atomically and replays both creation and correction without reactivating an old edition', () => {
  const store = new KnowledgeStore(':memory:');
  try {
    const operation = 'synthetic-telegram-photo';
    const id = sha256(operation);
    const vault = { id: 'synthetic-meeting-notes', title: 'Synthetic meeting notes', type: 'meeting-note' };
    const create: WorkflowCardWrite = { vault, id, operation, fields: { Budget: '100 TWD', Time: null },
      confidence: { Budget: 0.9, Time: null }, provenance: {}, raw: { text: 'Budget: 100 TWD', photos: [], metadata: {} } };
    assert.throws(() => store.upsertWorkflowCard(create, () => { throw new Error('Synthetic local edition write failure'); }), /Synthetic/);
    assert.equal(store.snapshot(vault.id), undefined);
    assert.equal(store.workflowCardReceipt(vault.id, operation), undefined);
    const local: string[] = [];
    const mark = (_vault: string, revision: string) => local.push(revision);
    const first = store.upsertWorkflowCard(create, mark);
    const correction: WorkflowCardWrite = { vault, id, operation: 'synthetic-reply', fields: { Budget: '120 TWD' },
      confidence: { Budget: 1 }, provenance: { Budget: { basis: 'telegram-correction' } } };
    const revised = store.upsertWorkflowCard(correction, mark);
    assert.deepEqual(store.upsertWorkflowCard(create, mark), first);
    assert.deepEqual(store.upsertWorkflowCard(correction, mark), revised);
    assert.deepEqual(local, [first.version, revised.version]);
    const current = store.snapshot(vault.id)!;
    assert.equal(current.publication.revision, revised.version);
    assert.equal(current.cards[0].fields.Budget, '120 TWD');
    assert.equal(current.cards[0].fields.Time, null);
    assert.equal(JSON.parse(Buffer.from(unzipSync(store.workflowCardSource(vault.id, id)!)['note.json']).toString()).text, 'Budget: 100 TWD');
  } finally { store.close(); }
});

test('Workflow notes keep literal supported values and leave unsupported or unclear fields empty', () => {
  const analysis = workflowNoteResult(JSON.stringify({ text: 'Pilot in October. Budget: 〔?〕 TWD.', fields: {
    Time: { value: 'October', evidence: 'Pilot in October.', confidence: 0.93 },
    Budget: { value: 'TWD', evidence: 'Budget: 〔?〕 TWD.', confidence: 0.4 },
    Competitor: { value: 'Invented Co.', evidence: 'Invented Co.', confidence: 1 },
    Date: { value: '2026-03-17', evidence: 'Date: 2026-03-17', confidence: 0.98 },
  } }), ['Time', 'Budget', 'Competitor', 'Date', 'Contact'], 'Date: 2026-03-17', '/synthetic-note');
  assert.deepEqual(analysis.fields, { Time: 'October', Budget: null, Competitor: null, Date: '2026-03-17', Contact: null });
  assert.deepEqual(analysis.confidence, { Time: 0.93, Budget: null, Competitor: null, Date: 0.98, Contact: null });
  assert.deepEqual(analysis.provenance.Date, { source: '/synthetic-note', basis: 'caption', evidence: 'Date: 2026-03-17' });
  assert.match(analysis.text, /〔\?〕/);
});
