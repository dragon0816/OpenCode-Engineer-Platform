import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assignDomain, cardDomains, domainList, unclassified } from '../../packages/knowledge/src/bi/domains.ts';
import type { BiSchemaTemplate } from '../../packages/knowledge/src/bi/schema-template.ts';
import { canonical, type Card } from '../../packages/knowledge/src/snapshot.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { checkProposal } from '../../apps/adapter/src/bi/document-validation.ts';
import { removeWorkingItems } from '../../apps/adapter/src/bi/working-deletions.ts';
import { portableFixture } from '../fixtures/knowledge/portable.ts';

const domains = domainList(['Wireless', 'Robotics', { id: 'bench', label: '校準測試' }]);

test('BI auto assignment uses only verified quotes, with a reason for each outcome', () => {
  assert.deepEqual(assignDomain(domains, undefined, ['A Wireless measurement is present.']), { ...domains[0], basis: 'evidence' });
  assert.deepEqual(assignDomain(domains, undefined, ['完成校準測試並記錄。']), { ...domains[2], basis: 'evidence' });
  assert.deepEqual(assignDomain(domains, undefined, ['microWireless equipment']), { ...unclassified, basis: 'unclassified' });
  assert.deepEqual(assignDomain(domains, undefined, ['Wireless', 'Robotics']),
    { ...unclassified, basis: 'ambiguous', matches: ['Wireless', 'Robotics'] });
  assert.deepEqual(assignDomain(domains, domains[1], ['Wireless']), { ...domains[1], basis: 'hint' });
});

test('BI domain reads preserve AEP multi-domain values and unclassified legacy cards', () => {
  const card: Card = { id: 'test', type: 'record', key: 'test', title: 'Synthetic card', version: '1', fields: {} };
  assert.deepEqual(cardDomains(card), [unclassified]);
  assert.deepEqual(domainList([{ ...domains[0], classification: 'confidential' },
    { ...domains[0], classification: 'unclassified' }]), [{ ...domains[0], classification: 'unclassified' }]);
  assert.deepEqual(cardDomains({ ...card, fields: { domain: ['Wireless', 'Robotics'] } }), domains.slice(0, 2));
  assert.deepEqual(cardDomains({ ...card, fields: { application_folder: 'applications/demo' } }),
    domainList('applications/demo'));
  assert.deepEqual(cardDomains({ ...card, fields: { domain: 'Wireless' }, domainAssignment: { ...domains[1], basis: 'owner' } }),
    [domains[1]]);
});

test('BI facts match written values, syntheses link a passage, and assessments validate without a quote', () => {
  const text = 'Flight trial on 民國115年10月13日. The cost is 1兆1,586億元.';
  const verify = (kind: string, value: string, quote = text, basis?: 'inference' | 'assessment') => checkProposal(
    { value, quote, segment: 0 }, [{ text, locator: '#trial' }], { kind, class: 'sourced', basis });
  assert.equal(verify('date', '2026-10-13').evidence?.locator, '#trial');
  assert.equal(verify('int', '11586').evidence?.value, '11586');
  assert.equal(verify('float', '1.58').issue, 'unsupported-value');
  assert.equal(verify('str', 'This program is in evaluation.').issue, 'unsupported-value');
  assert.equal(verify('str', 'This program is in evaluation.', text, 'inference').evidence?.basis, 'inference');
  assert.equal(verify('str', 'This program is in evaluation.', 'Invented quote.', 'inference').issue, 'invalid-quote');
  assert.equal(verify('str', 'This program is in evaluation.', '', 'inference').issue, 'missing-inference-evidence');
  assert.deepEqual(verify('date', '2027-01-03', '', 'assessment'), { assessment: true });
  assert.deepEqual(verify('date', '2027-01-03', 'Invented quote.', 'assessment'), { assessment: true });
  assert.equal(verify('date', '2027-02-30', '', 'assessment').issue, 'invalid-value');
});

test('a BI review keeps its evidence and schema after the knowledge base adopts another template', () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'bi-template-review-'));
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  try {
    const template: BiSchemaTemplate = { file: 'schemas/synthetic@1.0.0.json', reference: 'synthetic@1.0.0',
      version: '1.0.0', cardType: 'Reading', label: 'Reading', rules: { reading: 'Reading, str', note: 'Note, str' },
      required: ['reading'] };
    const vault = { id: 'synthetic-template', title: 'Synthetic template', kind: 'bi' as const };
    const useReading = () => store.installReviewSchema(vault.id, 'synthetic/Reading', '1.0.0-reading', ['reading', 'note'], ['Bench'], template);
    const schema = useReading();
    const text = 'Reading: 12 mm';
    const card: Card = { id: 'card', type: 'Reading', title: 'Synthetic reading', key: 'synthetic', version: '1', fields: { reading: '12 mm' } };
    const stage = (id: string) => store.stage(id, { vault, schema: schema.sha256, cards: [card], relationships: [],
      sources: [{ id: 'source', ref: 'synthetic.txt', original: text, markdown: text }],
      evidence: [{ sourceId: 'source', cardId: card.id, field: 'reading', start: 0, end: text.length }] });
    const useAssessment = () => store.installReviewSchema(vault.id, 'synthetic/Assessment', '1.0.0-assessment', ['summary'], ['Bench'],
      { ...template, cardType: 'Assessment', label: 'Assessment', rules: { summary: 'Summary, str' }, required: ['summary'] });
    stage('draft');
    const next = useAssessment();
    assert.equal(store.compareReview('draft', true).candidate.cards[0].type, 'Reading');
    store.decideReview('draft', 0, 'approved');
    store.publishReview('draft');
    assert.equal(store.snapshot(vault.id)?.schema.sha256, schema.sha256);
    assert.equal(store.snapshot(vault.id)?.passages[0].text, text);
    assert.equal(store.reviewBase(vault.id).schema.sha256, next.sha256);

    useReading();
    stage('outdated-pending');
    stage('outdated-approved');
    store.decideReview('outdated-approved', 0, 'approved');
    store.installReviewSchema(vault.id, schema.id, '2.0.0-reading', ['reading', 'note'], ['Bench'],
      { ...template, version: '2.0.0', required: ['reading', 'note'] });
    useAssessment();
    assert.equal(store.compareReview('outdated-pending').candidate.passages[0].text, text);
    assert.throws(() => store.decideReview('outdated-pending', 0, 'approved'), /stale/);
    assert.throws(() => store.publishReview('outdated-approved'), /stale/);
  } finally { store.close(); }
});

test('a question naming a model finds the rows of its cards in a BI knowledge base without a repository', () => {
  // TP401555 field test of KB 1.2.17: a table row's passage is only the row; the model is in its card's name. 問答 about
  // the model found nothing, as a card was matched by its name only in knowledge bases kept in a repository.
  const store = new KnowledgeStore(':memory:');
  try {
    const template: BiSchemaTemplate = { file: 'schemas/synthetic@1.0.0.json', reference: 'synthetic@1.0.0',
      version: '1.0.0', cardType: 'Reading', label: 'Reading', rules: { reading: 'Reading, str' }, required: ['reading'] };
    const vault = { id: 'synthetic-rows', title: 'Synthetic rows', kind: 'bi' as const };
    const schema = store.installReviewSchema(vault.id, 'synthetic/Reading', '1.0.0-reading', ['reading'], ['Bench'], template);
    const rows = [['SYN-OX900', '18 months'], ['SYN-OX700', '24 months']].map(([model, value]) => ({ model, value,
      text: `| Calibration interval | ${value} |` }));
    const cards: Card[] = rows.map(({ model, value }) => ({ id: model, type: 'Reading', key: model.toLowerCase(),
      title: `${model} specifications › Calibration interval`, version: '1', fields: { reading: value } }));
    store.stage('rows', { vault, schema: schema.sha256, cards, relationships: [],
      sources: rows.map(({ model, text }) => ({ id: model, ref: model.toLowerCase() + '-spec.md', original: text, markdown: text })),
      evidence: rows.map(({ model, text }) => ({ sourceId: model, cardId: model, field: 'reading', start: 0, end: text.length })) });
    store.decideReview('rows', 0, 'approved');
    store.publishReview('rows');
    assert.equal(store.snapshot(vault.id)?.repository, undefined);
    for (const question of ['What is the calibration interval of SYN-OX900?', 'SYN-OX900 的校正週期是多久？']) {
      const { passages } = store.retrieve(vault.id, question)!;
      assert.deepEqual(passages.map(({ text, card }) => [text, card?.title]),
        [['| Calibration interval | 18 months |', 'SYN-OX900 specifications › Calibration interval']], question);
    }
  } finally { store.close(); }
});

test('BI working-copy deletion invalidates pending reviews and preserves the published revision', () => {
  const store = new KnowledgeStore(':memory:');
  try {
    const { snapshot } = portableFixture();
    const { vault } = snapshot;
    const parent = snapshot.publication.revision;
    const provenance = { origin: 'owner' } as const;
    store.import(snapshot, Buffer.from(canonical(snapshot)));
    store.stageBiWorkingSnapshot('before-delete', { vault, parent, repositorySnapshot: snapshot, allowModel: false }, provenance);
    store.decideReview('before-delete', 0, 'approved');
    const card = snapshot.cards.find(card => snapshot.passages.some(passage => passage.cardId === card.id))!;
    const revision = store.deleteBiWorking(vault.id, 0, [{ kind: 'card', id: card.id, name: card.title }], true);
    assert.ok(revision > 0);
    assert.throws(() => store.deleteBiWorking(vault.id, 0, [{ kind: 'card', id: card.id, name: card.title }], true), /changed/);
    assert.throws(() => store.publishReview('before-delete'), /working copy changed/);
    assert.deepEqual(store.snapshot(vault.id, parent), snapshot);
    const working = removeWorkingItems(snapshot, store.biWorkingDeletions(vault.id).items);
    assert.deepEqual(working.cards.map(({ id }) => id), snapshot.cards.filter(({ id }) => id !== card.id).map(({ id }) => id));
    assert.ok(working.passages.every(({ cardId }) => cardId !== card.id));
    store.stageBiWorkingSnapshot('after-delete', { vault, parent, repositorySnapshot: working, allowModel: false }, provenance);
    store.decideReview('after-delete', 0, 'approved');
    const { revision: next } = store.publishReview('after-delete');
    assert.deepEqual(store.snapshot(vault.id, next)?.cards, working.cards);
    assert.deepEqual(store.snapshot(vault.id, parent), snapshot);
  } finally { store.close(); }
});
