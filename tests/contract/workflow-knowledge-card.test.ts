import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { type WorkflowCardWrite } from '../../packages/knowledge/src/workflow-cards.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { workflowNoteResult } from '../../apps/adapter/src/runs/workflow-note.ts';
import { salesFieldAliases, salesNoteFields } from '../../apps/adapter/src/runs/sales-notes-workflow.ts';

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

test('Sales notes fill every ABCDT field and the meeting date from a mixed-language transcript', () => {
  const text = [
    '應用：EV inverter 的產線測試', 'Budget: 約 NT$48 萬，等採購確認', '競品：Juniper Bench 的 demo unit',
    'Decision maker: 製程主管 Lily 簽核', 'Timeline：目標 Q4 pilot（待確認）', '會議日期：2026-11-26', 'Contact: 〔?〕',
  ].join('\n');
  const result = workflowNoteResult(JSON.stringify({ text, fields: {
    Budget: { value: '約 NT$48 萬，等採購確認', evidence: 'Budget: 約 NT$48 萬，等採購確認', confidence: 0.91 },
    Timeline: { value: '目標 Q4 pilot（待確認）', evidence: 'Timeline：目標 Q4 pilot（待確認）', confidence: 0.94 },
    競品: { value: 'Juniper Bench 的 demo unit', evidence: '競品：Juniper Bench 的 demo unit', confidence: 0.92 },
    Decision: { value: 'Lily signs off', evidence: 'Process lead Lily signs off.', confidence: 0.9 },
    Contact: { value: '〔?〕', evidence: 'Contact: 〔?〕', confidence: 0.3 },
  } }), salesNoteFields, '', '/synthetic-note', salesFieldAliases);
  assert.deepEqual(result.fields, { Application: 'EV inverter 的產線測試', Budget: '約 NT$48 萬，等採購確認',
    Competitor: 'Juniper Bench 的 demo unit', Decision: '製程主管 Lily 簽核', Time: '目標 Q4 pilot（待確認）',
    'Customer/company': null, Contact: null, Date: '2026-11-26' });
  assert.equal(result.confidence.Time, 0.94);
  assert.equal(result.confidence.Application, null);
  assert.deepEqual(result.provenance.Date, { source: '/synthetic-note', basis: 'transcript', evidence: '會議日期：2026-11-26' });
  assert.equal(result.text, text);
  assert.match(result.text, /Contact: 〔\?〕/);
});
