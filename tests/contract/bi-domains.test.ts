import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assignDomain, cardDomains, domainList, unclassified } from '../../packages/knowledge/src/bi/domains.ts';
import type { BiSchemaTemplate } from '../../packages/knowledge/src/bi/schema-template.ts';
import type { Card } from '../../packages/knowledge/src/snapshot.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';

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
  assert.deepEqual(cardDomains({ ...card, fields: { domain: ['Wireless', 'Robotics'] } }), domains.slice(0, 2));
  assert.deepEqual(cardDomains({ ...card, fields: { application_folder: 'applications/demo' } }),
    domainList('applications/demo'));
  assert.deepEqual(cardDomains({ ...card, fields: { domain: 'Wireless' }, domainAssignment: { ...domains[1], basis: 'owner' } }),
    [domains[1]]);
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
