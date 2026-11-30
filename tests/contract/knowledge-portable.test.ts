import assert from 'node:assert/strict';
import { test } from 'node:test';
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
    assert.equal(receiver.overview()[0].modelEnabled, false);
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
    assert.equal((await ask.ask({ vault: id, question }, new AbortController().signal)).state, 'abstain');
    assert.equal(calls, 0);
    assert.equal(receiver.setModelConsent(id, 'portable-1', true), true);
    const answer = await ask.ask({ vault: id, question }, new AbortController().signal);
    assert.equal(answer.state, 'verified');
    if (answer.state !== 'verified') assert.fail('Expected verified citation');
    assert.equal(answer.citations[0].quote, '±0.8 dB');
    assert.equal(answer.citations[0].sha256, evidence.sha256);
    assert.equal(receiver.importPortable(first, 'retry.oepkb').changed, false);
    assert.equal(receiver.overview()[0].modelEnabled, true);

    const newer = portableFixture('portable-2', '2026-11-21T12:00:00Z').snapshot;
    const next = writePortable(newer, options);
    assert.deepEqual(receiver.importPortable(next, 'new.oepkb'), { id, revision: 'portable-2', changed: true });
    assert.equal(receiver.overview()[0].modelEnabled, false);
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
