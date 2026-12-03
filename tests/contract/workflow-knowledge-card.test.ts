import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { type WorkflowCardWrite } from '../../packages/knowledge/src/workflow-cards.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { workflowNoteResult } from '../../apps/adapter/src/runs/workflow-note.ts';
import { salesFieldAliases, salesNoteFields, salesTranscriptLabels } from '../../apps/adapter/src/runs/sales-notes-workflow.ts';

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
  const analysis = workflowNoteResult(JSON.stringify({ text: 'Pilot in October.\nBudget: 〔?〕 TWD.', fields: {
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
    '應用：EV inverter 的產線測試', 'Budget: 約 NT$48 萬，等採購確認', '競爭對手：Juniper Bench 的 demo unit',
    '決策者：製程主管 Lily 簽核', 'Time：目標 Q4 pilot（待確認）', '會議日期：2026-11-26', 'Contact: 〔?〕',
  ].join('\n');
  const result = workflowNoteResult(JSON.stringify({ text, fields: {
    Budget: { value: '約 NT$48 萬，等採購確認', evidence: 'Budget: 約 NT$48 萬，等採購確認', confidence: 0.91 },
    Time: { value: '目標 Q4 pilot（待確認）', evidence: 'Time：目標 Q4 pilot（待確認）', confidence: 0.94 },
    競爭對手: { value: 'Juniper Bench 的 demo unit', evidence: '競爭對手：Juniper Bench 的 demo unit', confidence: 0.92 },
    Decision: { value: 'Lily signs off', evidence: 'Process lead Lily signs off.', confidence: 0.9 },
    Contact: { value: '〔?〕', evidence: 'Contact: 〔?〕', confidence: 0.3 },
  } }), salesNoteFields, '', '/synthetic-note', salesTranscriptLabels);
  assert.deepEqual(result.fields, { Application: 'EV inverter 的產線測試', Budget: '約 NT$48 萬，等採購確認',
    Competitor: 'Juniper Bench 的 demo unit', Decision: '製程主管 Lily 簽核', Time: '目標 Q4 pilot（待確認）',
    'Customer/company': null, Contact: null, Date: '2026-11-26' });
  assert.equal(result.confidence.Time, 0.94);
  assert.equal(result.confidence.Application, null);
  assert.deepEqual(result.provenance.Date, { source: '/synthetic-note', basis: 'transcript', evidence: '會議日期：2026-11-26' });
  assert.equal(result.text, text);
  assert.match(result.text, /Contact: 〔\?〕/);
});

const analyzeSalesNote = (text: string, fields?: Record<string, unknown>, names = salesNoteFields) =>
  workflowNoteResult(JSON.stringify({ text, fields }), names, '', '/synthetic-note', salesTranscriptLabels);

test('Sales cards cannot turn uncertain digits or crossed-out text into definite values', () => {
  const text = ['預算：3〔?〕0 萬', 'Budget: 約 NT$ 30 萬', '競爭對手：~~Juniper Bench~~ 〔?〕',
    '會議日期：2026-1〔?〕-03', 'Time：十二月試產'].join('\n');
  const result = workflowNoteResult(JSON.stringify({ text, fields: {
    Budget: { value: '約 NT$ 30 萬', evidence: 'Budget: 約 NT$ 30 萬', confidence: 1 },
    Competitor: { value: 'Juniper Bench', evidence: 'Juniper Bench', confidence: 1 },
    Date: { value: '2026-11-03', evidence: 'Date: 2026-11-03', confidence: 1 },
  } }), salesNoteFields, 'Date: 2026-11-03', '/synthetic-note', salesTranscriptLabels);
  assert.equal(result.text, text);
  assert.deepEqual(Object.values(result.fields), [null, null, null, null, '十二月試產', null, null, null]);
  assert.deepEqual(Object.keys(result.provenance), ['Time']);
});

test('Sales model quotes must preserve the written amount and its immediate source context', () => {
  for (const [text, value, evidence] of [
    ['They wrote 3?0 萬 for hardware.', '0 萬', '0 萬'],
    ['They wrote 300 萬〔?〕 for hardware.', '300 萬', '300 萬'],
    ['They wrote 130 萬 for hardware.', '30 萬', '30 萬'],
    ['They wrote 30,000 for hardware.', '30', '30'],
    ['They wrote ３００ 萬 for hardware.', '300 萬', '３００ 萬'],
    ['They wrote 300 萬 for hardware.', '約 NT$ 300 萬', '300 萬'],
  ]) {
    assert.equal(analyzeSalesNote(text, { Budget: { value, evidence, confidence: 1 } }).fields.Budget, null, text);
  }
  const text = 'Budget: 300 萬（待確認）';
  assert.equal(analyzeSalesNote(text, { Budget: { value: '300 萬', evidence: text, confidence: 1 } }).fields.Budget,
    '300 萬（待確認）');
});

test('Sales evidence accepts wrapped text, repeated spaces and ordinary question marks', () => {
  const wrap = 'The approved pilot\nstarts in October. Next step?';
  const time = { value: 'starts in October', evidence: 'The approved pilot starts in October. Next step?', confidence: 1 };
  assert.equal(analyzeSalesNote(wrap, { Time: time }).fields.Time, time.value);
  assert.equal(analyzeSalesNote(wrap, { Time: { ...time, value: 'starts  in October' } }).fields.Time, 'starts  in October');

  const budget = { value: '300 萬', evidence: 'They wrote 300 萬. Next step?', confidence: 1 };
  assert.equal(analyzeSalesNote('They wrote 300  萬. Next step?', { Budget: budget }).fields.Budget, '300 萬');
  const withUrl = 'They wrote 300 萬. https://example.com/cases/123?preview=1';
  assert.equal(analyzeSalesNote(withUrl, { Budget: { ...budget, evidence: withUrl } }).fields.Budget, '300 萬');
  assert.equal(analyzeSalesNote('預算：300 萬，下一步？').fields.Budget, '300 萬，下一步？');
  assert.equal(analyzeSalesNote('會議日期：2026-03-17\n時間：Q4?').fields.Date, '2026-03-17');
  assert.equal(analyzeSalesNote('時間：2026-03-1〔?〕\n會議日期：2026-03-17').fields.Date, null);
});

test('Sales notes leave placeholder values empty and preserve explicit budget status', () => {
  const text = ['Budget: 未提及', 'Competitor: N/A', 'Decision: —', 'Time: null', 'Contact: 無', 'Application: 〔?〕'].join('\n');
  const analysis = analyzeSalesNote(text);
  assert.ok(Object.values(analysis.fields).every(value => value === null));
  assert.deepEqual(analysis.provenance, {});
  assert.equal(analysis.text, text);
  for (const value of [' NULL. ', '（None）', '「n/A」', 'NA', '-', '—', '–', '未提及', '無', '没有', '沒有', '不明', '未知',
    '待補', '待定', 'TBD', 'Unknown', 'Not   Mentioned', '〔?〕']) {
    const evidence = `Budget: ${value}`;
    assert.equal(analyzeSalesNote(evidence).fields.Budget, null, value);
    assert.equal(analyzeSalesNote(evidence, { Budget: { value, evidence, confidence: 1 } }).fields.Budget, null, value);
  }
  assert.equal(analyzeSalesNote('Budget: 待定，採購下週回覆').fields.Budget, '待定，採購下週回覆');
  assert.equal(analyzeSalesNote('Budget: 未提及\nBudget: 480,000 TWD').fields.Budget, '480,000 TWD');
});

test('Sales notes distinguish meeting headers, speaker names and URLs from sales fields', () => {
  const text = ['時間：2026/11/26 14:00', '客戶：我們預算還沒定', 'Company: https://customer.example.invalid/'].join('\n');
  const analysis = analyzeSalesNote(text);
  assert.equal(analysis.fields.Time, null);
  assert.equal(analysis.fields.Date, '2026/11/26 14:00');
  assert.equal(analysis.fields['Customer/company'], null);
  assert.equal(analyzeSalesNote(text, undefined, ['Time']).fields.Time, null);
  assert.equal(analyzeSalesNote('日期：2026-11-26\n會議時間：14:00\n專案時程：十二月試產').fields.Date, '2026-11-26');
  assert.equal(analyzeSalesNote('時間：Q4-Q1 試產').fields.Date, null);
  assert.equal(analyzeSalesNote('專案時程：十二月試產').fields.Time, '十二月試產');
  const url = 'https://customer.example.invalid/';
  const evidence = `Customer/company: ${url}`;
  assert.equal(analyzeSalesNote(evidence, { 'Customer/company': { value: url, evidence, confidence: 1 } }).fields['Customer/company'], null);
  assert.equal(analyzeSalesNote(`客戶／公司：「${url}」`).fields['Customer/company'], null);
  assert.equal(analyzeSalesNote('客戶／公司：Sable Fern Optics').fields['Customer/company'], 'Sable Fern Optics');
  assert.equal(salesFieldAliases.get('客戶'), 'Customer/company');
  assert.equal(salesFieldAliases.get('company'), 'Customer/company');
  assert.equal(salesFieldAliases.get('時間'), 'Time');
});
