import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { knowledgeLocalFile, LocalKnowledgeEditions } from '../../apps/adapter/src/knowledge-local.ts';
import { KnowledgeAsk } from '../../packages/knowledge/src/ask.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { assemblePortable, portableFrame, readPortable, writePortable } from '../../packages/knowledge/src/portable.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { portableFixture } from '../fixtures/knowledge/portable.ts';

const date = '2026-11-25T00:00:00.000Z';
const options = { classification: 'unclassified', exportedAt: date } as const;
const question = 'SYN-48B 零點校正容差是多少？';

test('portable knowledge retains checked evidence and optional originals and keeps consent and history in core', async () => {
  const { snapshot, original, sourceHash } = portableFixture();
  const exporter = new KnowledgeStore(':memory:');
  const receiver = new KnowledgeStore(':memory:');
  try {
    exporter.import(snapshot, Buffer.from(canonical(snapshot)));
    exporter.uploadReviewSource(sourceHash, original);
    const evidence = snapshot.passages.find(({ text }) => text.includes('±0.8 dB'))!;
    exporter.saveBenchmark(snapshot.vault.id, 'Synthetic calibration', [
      { id: 'calibration', query: question, class: 'answerable', answer: '±0.8 dB', evidence: [evidence.id] },
    ]);
    const vault = snapshot.vault.id;
    const first = exporter.exportPortable(vault, snapshot.publication.revision, {});
    const slim = readPortable(first);
    assert.equal(slim.manifest.pluginVersion, '1.5.0');
    assert.equal(slim.manifest.revision, 'portable-1');
    assert.equal(slim.originals.size, 0);
    assert.equal(first.includes('Synthetic annotations omitted'), false);
    assert.equal(first.includes('synthetic-owner/drafts'), false);
    assert.equal(slim.snapshot.sources.find(({ sha256 }) => sha256 === sourceHash)?.ref, 'calibration.md');
    assert.equal(slim.benchmarks.core[0].questions[0].evidence[0], evidence.id);
    assert.equal(slim.benchmarks.bi[0].name, 'Verification');
    assert.equal(slim.domains.some(({ id }) => id === 'calibration'), true);
    const download = exporter.exportPortable(vault, 'portable-1', { includeOriginals: true });
    const archive = readPortable(download);
    assert.deepEqual(archive.originals.get(sourceHash), original);
    assert.equal(archive.editionHash, slim.editionHash);
    const { id } = receiver.importPortable(download, 'edition.oepkb');
    assert.notEqual(id, vault);
    assert.equal(receiver.overview()[0].modelEnabled, true);
    assert.throws(() => receiver.installReviewSchema(id, 'sample', '1', ['value']), /read-only/);
    assert.throws(() => receiver.saveBenchmark(id, 'Synthetic calibration', null), /read-only/);
    assert.equal(receiver.benchmarkSets(id)?.[0].questions[0].id, 'calibration');
    assert.equal(readPortable(receiver.exportPortable(id, 'portable-1', { includeOriginals: true })).originals.size, 1);
    let calls = 0;
    const ask = new KnowledgeAsk(receiver, async (_question, passages) => {
      calls++;
      assert.ok(passages.some(({ id }) => id === evidence.id));
      return { content: JSON.stringify({ state: 'answer', citations: [{ passageID: evidence.id, quote: '±0.8 dB' }] }) };
    });
    const answer = await ask.ask({ vault: id, question }, new AbortController().signal);
    assert.equal(answer.state, 'verified');
    assert.equal(calls, 1);
    if (answer.state !== 'verified') assert.fail('Expected verified citation');
    assert.equal(answer.citations[0].quote, '±0.8 dB');
    assert.equal(answer.citations[0].sha256, evidence.sha256);
    assert.equal(receiver.importPortable(first, 'retry.oepkb').changed, false);
    assert.equal(receiver.overview()[0].modelEnabled, true);

    const newer = portableFixture('portable-2', '2026-11-21T12:00:00Z').snapshot;
    const next = writePortable(newer, options);
    assert.deepEqual(receiver.importPortable(next, 'new.oepkb'), { id, revision: 'portable-2', changed: true });
    assert.equal(receiver.overview()[0].modelEnabled, true);
    assert.ok(receiver.snapshot(id, 'portable-1'));
    assert.equal(receiver.importPortable(first, 'old.oepkb').changed, false);
    assert.throws(() => receiver.importPortable(writePortable({ ...newer, cards: newer.cards.map((card, index) =>
      index ? card : { ...card, title: 'Changed immutable edition' }) }, options), 'conflict.oepkb'), /knowledge-import-changed/);
    assert.equal(receiver.removePublishedImport(id, 'portable-2'), true);
    assert.equal(receiver.snapshot(id), undefined);
    assert.ok(receiver.snapshot(id, 'portable-2'));
    assert.equal(receiver.importPortable(next, 'republished.oepkb').changed, true);
  } finally {
    receiver.close();
    exporter.close();
  }
});

test('rejects changed cards, excerpts, manifest, incompatible versions and credential material', () => {
  const { snapshot } = portableFixture();
  const bytes = writePortable(snapshot, options);
  const { manifest, entries } = portableFrame(bytes);
  const publication = entries.get('publication.json')!;
  for (const [input, find] of [[publication, '"title":"'], [publication, '±0.8 dB'],
    [bytes, '"exportedAt":"']] as const) {
    const index = input.indexOf(find);
    assert.ok(index >= 0, find);
    const corrupt = Buffer.from(bytes);
    corrupt[input.byteOffset - bytes.byteOffset + index + Buffer.byteLength(find) - 1] ^= 1;
    assert.throws(() => readPortable(corrupt), /checksum/);
  }
  assert.throws(() => readPortable(assemblePortable(Buffer.from(canonical({ ...manifest, format: 'oepkb/2' })), [...entries.values()])),
    /manifest version/);
  assert.throws(() => readPortable(Buffer.concat([bytes, Buffer.from('unexpected')])), /trailing bytes/);
  const sensitive = { ...snapshot, cards: snapshot.cards.map(card => ({ ...card, fields: { ...card.fields, password: 'fixture-value' } })) };
  assert.throws(() => writePortable(sensitive, options), /knowledge-package-sensitive/);
  assert.equal(sha256(bytes).length, 64);
});

test('a confidential domain exports without a second confirmation and its imported vault label can be changed', () => {
  // The label travels with the package but no longer blocks an export (DECISIONS 2026-11-30, 1.0.23 gates).
  const { snapshot } = portableFixture();
  const domain = { id: 'calibration', label: 'Calibration', classification: 'confidential' } as const;
  const bytes = writePortable(snapshot, { ...options, domains: [domain] });
  const { manifest, domains } = readPortable(bytes);
  assert.equal(manifest.classification, 'confidential');
  assert.equal(manifest.vaultClassification, 'unclassified');
  assert.deepEqual(domains.find(({ id }) => id === domain.id), domain);
  const store = new KnowledgeStore(':memory:');
  try {
    const classified = { ...snapshot, biEdition: { ...snapshot.biEdition, domains: [domain] } };
    store.import(classified, Buffer.from(canonical(classified)));
    assert.equal(store.vaultClassification(snapshot.vault.id)?.label, 'confidential');
    assert.ok(store.exportPortable(snapshot.vault.id, snapshot.publication.revision, {}).length);
    const { id, revision } = store.importPortable(bytes, 'classified.oepkb');
    assert.equal(store.vaultClassification(id)?.label, 'confidential');
    assert.equal(store.classifyVault(id, revision, 'public'), 'saved');
    store.importPortable(bytes, 'classified.oepkb');
    assert.equal(store.vaultClassification(id)?.label, 'public');
    assert.ok(store.exportPortable(id, revision, {}).length);
  } finally { store.close(); }
});

test('an approved review exports offline without publishing, and the later local edition is the same edition', (context) => {
  const store = new KnowledgeStore(':memory:');
  context.after(() => store.close());
  const vault = { id: 'synthetic-offline', kind: 'bi' as const, title: 'Synthetic offline notes' };
  const schema = store.installReviewSchema(vault.id, vault.id, '1', ['setting']).sha256;
  const quote = 'SYN-OFF-2 setting Amber';
  store.stage('offline-1', { vault, schema, sources: [{ id: 's', ref: 'offline.md', original: quote, markdown: quote }],
    cards: [{ id: 'c', key: 'c', type: 'record', title: 'SYN-OFF-2', version: '1', fields: { setting: quote } }],
    relationships: [], evidence: [{ sourceId: 's', cardId: 'c', field: 'setting', start: 0, end: quote.length }] });
  // Only an approved review leaves the builder.
  assert.throws(() => store.exportReviewPortable('offline-1', { publishedAt: date }), /approval/);
  store.decideReview('offline-1', 0, 'approved');
  const exported = store.exportReviewPortable('offline-1', { publishedAt: date });
  assert.equal(exported.published, false);
  assert.equal(store.snapshot(vault.id), undefined);
  const file = readPortable(exported.data);
  assert.equal(file.snapshot.publication.publishedAt, date);
  assert.equal(file.manifest.revision, 'review-' + sha256('offline-1'));
  // Using it locally later with the pinned time produces the exported edition.
  assert.equal(store.publishReview('offline-1', undefined, date).revision, file.manifest.revision);
  const later = store.exportReviewPortable('offline-1', { publishedAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(later.published, true);
  assert.equal(readPortable(later.data).editionHash, file.editionHash);

  // The local-edition record survives a restart and fails closed when the file is unreadable.
  mkdirSync('.phase0/tmp', { recursive: true });
  const root = mkdtempSync(join('.phase0', 'tmp', 'kb-local-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const editions = new LocalKnowledgeEditions(root);
  assert.equal(editions.isLocal(vault.id, 'r1'), false);
  editions.markLocal(vault.id, 'r1');
  editions.recordExport('offline-1', date);
  editions.recordExport('offline-1', '2026-12-01T00:00:00.000Z');
  const reopened = new LocalKnowledgeEditions(root);
  assert.equal(reopened.isLocal(vault.id, 'r1'), true);
  assert.equal(reopened.exportedAt('offline-1'), date);
  reopened.clearLocal(vault.id, 'r1');
  assert.equal(reopened.isLocal(vault.id, 'r1'), false);
  writeFileSync(join(root, knowledgeLocalFile), '{');
  assert.throws(() => reopened.isLocal(vault.id, 'r1'));
});
