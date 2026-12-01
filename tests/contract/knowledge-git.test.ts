import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventDate, GitEditionError, projectEdition, reconstructEdition, releaseAnnotation, signedTag, verifyTag, windowEligible,
  windowRange } from '../../packages/knowledge/src/git/edition.ts';
import { fingerprint, generateSigner, signSsh, verifySsh } from '../../packages/knowledge/src/git/sshsig.ts';
import { readPortable, writePortable } from '../../packages/knowledge/src/portable.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { gitAsOf, gitPolicy, gitSnapshot } from '../fixtures/knowledge/git.ts';

const preparedAt = '2026-11-21T10:00:00.000Z';
const identity = { repositoryId: 'oep-kb-synthetic', epoch: 1, previousRevision: null, policy: gitPolicy };

function exported(revision = 'git-1', extra = '') {
  const store = new KnowledgeStore(':memory:');
  try {
    const snapshot = gitSnapshot(revision, preparedAt, extra);
    store.import(snapshot, Buffer.from(canonical(snapshot)));
    return store.exportPortable(snapshot.vault.id, revision, { exportedAt: preparedAt });
  } finally { store.close(); }
}

test('SSH signatures verify only with the pinned Ed25519 key, namespace and exact message', () => {
  const signer = generateSigner();
  const other = generateSigner();
  const message = Buffer.from('synthetic release\n');
  const armored = signSsh(signer.privateKey, message);
  assert.match(signer.publicKey, /^ssh-ed25519 [A-Za-z0-9+/]{68}$/);
  assert.match(signer.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.equal(fingerprint(signer.publicKey), signer.fingerprint);
  assert.equal(verifySsh(armored, message, signer.publicKey), true);
  assert.equal(verifySsh(armored, message, other.publicKey), false);
  assert.equal(verifySsh(armored, Buffer.from('synthetic release!\n'), signer.publicKey), false);
  assert.equal(verifySsh(armored, message, signer.publicKey, 'file'), false);
  assert.equal(verifySsh(armored.replace(/A/, 'B'), message, signer.publicKey), false);
  assert.equal(verifySsh('not a signature', message, signer.publicKey), false);
});

test('event dates are strict and the query window is an inclusive UTC range', () => {
  const card = (value: unknown, type = 'event') => ({ id: 'c', type, key: 'c', title: 'c', version: '1', fields: { event_date: value } });
  assert.equal(eventDate(card('2026-11-20'), gitPolicy), '2026-11-20');
  assert.equal(eventDate(card({ value: '2028-02-29', quote: 'x' }), gitPolicy), '2028-02-29');
  assert.equal(eventDate(card('2026-02-29'), gitPolicy), undefined);
  assert.equal(eventDate(card('2026-13-01'), gitPolicy), undefined);
  assert.equal(eventDate(card('2026-11-20T23:30:00-02:00'), gitPolicy), '2026-11-21');
  assert.equal(eventDate(card('2026-11-20T10:00:00'), gitPolicy), undefined);
  assert.equal(eventDate(card('20 November 2026'), gitPolicy), undefined);
  assert.equal(eventDate(card(20261120), gitPolicy), undefined);
  assert.equal(eventDate(card('2026-11-20', 'other'), gitPolicy), undefined);
  assert.deepEqual(windowRange(90, gitAsOf), { start: '2026-08-30', end: '2026-11-27' });
  assert.deepEqual([...windowEligible(gitSnapshot(), gitPolicy, gitAsOf)].sort(), ['card-edge', 'card-recent', 'card-undated']);
  assert.deepEqual([...windowEligible(gitSnapshot(), { ...gitPolicy, windowDays: 30 }, gitAsOf)], ['card-recent', 'card-undated']);
  const withoutMapping = { ...gitPolicy, dateFields: {} };
  assert.equal(windowEligible(gitSnapshot(), withoutMapping, gitAsOf).size, 5);
  assert.equal(windowEligible(gitSnapshot(), withoutMapping, new Date('2027-03-01T00:00:00Z')).size, 0);
  const invalid = gitSnapshot();
  invalid.cards.find(({ id }) => id === 'card-undated')!.fields.event_date = 'invalid';
  assert.equal(windowEligible(invalid, gitPolicy, gitAsOf).has('card-undated'), false);
});

test('the Git projection is deterministic, shareable only, and re-packages as the same offline edition', () => {
  const portable = exported();
  const first = projectEdition(portable, identity);
  const second = projectEdition(portable, identity);
  assert.deepEqual([...first.files.keys()], [...second.files.keys()]);
  for (const [path, data] of first.files) assert.deepEqual(second.files.get(path), data, path);
  const paths = [...first.files.keys()];
  assert.equal(paths.filter(path => path.startsWith('cards/')).length, 5);
  assert.equal(paths.filter(path => path.startsWith('evidence/')).length, 5);
  assert.equal(paths.filter(path => path.startsWith('relationships/')).length, 1);
  assert.ok(paths.every(path => /^(?:[a-z]+\.json|[a-z]+\/[a-f0-9]{64}\.json)$/.test(path)));
  for (const data of first.files.values()) {
    assert.equal(data.at(-1), 0x0a);
    assert.equal(data.indexOf(0x0a), data.length - 1);
  }
  const everything = Buffer.concat([...first.files.values()]).toString('utf8');
  assert.equal(everything.includes('synthetic-owner/raw'), false, 'local source paths are scrubbed');
  assert.equal(everything.includes('C:/'), false);
  const rebuilt = reconstructEdition(first.files, first.manifestSha256);
  assert.deepEqual(rebuilt.portable, first.portable);
  assert.equal(rebuilt.manifest.policy.windowDays, 90);
  // Every Git edition remains importable as a normal offline package.
  const receiver = new KnowledgeStore(':memory:');
  try {
    const { id } = receiver.importPortable(rebuilt.portable, 'from-git.oepkb');
    assert.equal(receiver.snapshot(id)?.cards.length, 5);
  } finally { receiver.close(); }
  assert.equal(readPortable(first.portable).editionHash, first.manifest.payloadSha256);
});

test('reconstruction rejects tampered, extra, missing and renamed files', () => {
  const { files, manifestSha256 } = projectEdition(exported(), identity);
  const card = [...files.keys()].find(path => path.startsWith('cards/') && files.get(path)!.includes('0.4 dB'))!;
  const variants: [string, Map<string, Buffer>][] = [];
  const tampered = new Map(files);
  tampered.set(card, Buffer.from(files.get(card)!.toString('utf8').replace('0.4 dB', '0.1 dB')));
  variants.push(['tampered', tampered]);
  const extra = new Map(files);
  extra.set('cards/' + 'f'.repeat(64) + '.json', Buffer.from('{}\n'));
  variants.push(['extra', extra]);
  const missing = new Map(files);
  missing.delete(card);
  variants.push(['missing', missing]);
  const renamed = new Map(files);
  renamed.delete(card);
  renamed.set('cards/' + '0'.repeat(64) + '.json', files.get(card)!);
  variants.push(['renamed', renamed]);
  const crlf = new Map(files);
  crlf.set(card, Buffer.from(files.get(card)!.toString('utf8').replace(/\n$/, '\r\n')));
  variants.push(['line ending', crlf]);
  for (const [name, variant] of variants) {
    assert.throws(() => reconstructEdition(variant, manifestSha256), (error: unknown) =>
      error instanceof GitEditionError && error.code === 'knowledge-git-invalid', name);
  }
  const manifest = Buffer.from(files.get('manifest.json')!.toString('utf8').replace('"windowDays":90', '"windowDays":365'));
  const relabelled = new Map(files).set('manifest.json', manifest);
  assert.throws(() => reconstructEdition(relabelled, manifestSha256), /manifest digest/);
  // The policy lives in the manifest, whose digest is bound by the signed release tag.
  assert.equal(reconstructEdition(relabelled, sha256(manifest)).manifest.policy.windowDays, 365);
});

test('confidential editions are projected into Git with their label', () => {
  // The label no longer blocks Git (DECISIONS 2026-11-30, 1.0.23 gates; replaces D6); it stays in the manifest.
  const snapshot = gitSnapshot();
  const portable = writePortable(snapshot, { classification: 'confidential', exportedAt: preparedAt });
  assert.equal(projectEdition(portable, identity).manifest.vaultClassification, 'confidential');
  const domains = writePortable(snapshot, { classification: 'unclassified', exportedAt: preparedAt,
    domains: [{ id: 'secret-domain', label: 'Secret domain', classification: 'confidential' }] });
  assert.equal(projectEdition(domains, identity).manifest.classification, 'confidential');
});

test('release tags bind the commit, sequence and key, and reject unsigned or foreign tags', () => {
  const signer = generateSigner();
  const commit = 'a'.repeat(40);
  const annotation = releaseAnnotation({ repositoryId: 'oep-kb-synthetic', epoch: 1, sequence: 1, previousHead: null, revision: 'git-1',
    manifestSha256: 'b'.repeat(64), payloadSha256: 'c'.repeat(64), signingKey: signer.fingerprint, signedAt: '2026-11-21T10:00:00.000Z' });
  const raw = Buffer.from(signedTag(commit, annotation, signer.privateKey));
  assert.deepEqual(verifyTag(raw, signer.publicKey), { commit, annotation });
  assert.throws(() => verifyTag(raw, generateSigner().publicKey), /knowledge-git-signature/);
  const unsigned = raw.toString('utf8').slice(0, raw.toString('utf8').indexOf('-----BEGIN'));
  assert.throws(() => verifyTag(Buffer.from(unsigned), signer.publicKey), /knowledge-git-signature/);
  const retargeted = raw.toString('utf8').replace(commit, 'd'.repeat(40));
  assert.throws(() => verifyTag(Buffer.from(retargeted), signer.publicKey), /knowledge-git-signature/);
  const resequenced = raw.toString('utf8').replace('tag oep-release/1', 'tag oep-release/7');
  assert.throws(() => verifyTag(Buffer.from(resequenced), signer.publicKey), /knowledge-git-signature/);
});

test('Git editions activate by sequence, reject rollback and replay, remain available to the model and keep the query window', () => {
  const store = new KnowledgeStore(':memory:');
  try {
    const first = reconstructEdition(...(() => { const p = projectEdition(exported('git-1'), identity); return [p.files, p.manifestSha256] as const; })());
    const second = reconstructEdition(...(() => {
      const p = projectEdition(exported('git-2', ' Revised.'), { ...identity, previousRevision: 'git-1' });
      return [p.files, p.manifestSha256] as const;
    })());
    const receipt = (sequence: number, commit: string) => ({ subscription: 's1', sequence, commit, tag: 'f'.repeat(40),
      manifestSha256: 'e'.repeat(64), publishedAt: '2026-11-21T10:00:00.000Z', policy: gitPolicy });
    const one = store.importGitEdition(first.portable, 'repo#1', receipt(1, '1'.repeat(40)));
    assert.equal(store.snapshot(one.id)?.publication.revision, 'git-1');
    assert.equal(store.overview()[0].modelEnabled, true, 'the first verified edition is ready for the model');
    const found = store.retrieve(one.id, 'Synthetic tuner drifts warm-up', gitAsOf)!;
    assert.deepEqual(found.passages.map(({ id }) => id).sort(), ['passage-edge', 'passage-recent', 'passage-undated']);
    const bi = store.assistantSnapshot(one.id, 'git-1', gitAsOf)!;
    assert.deepEqual(bi.cards.map(({ id }) => id).sort(), ['card-edge', 'card-recent', 'card-undated']);
    assert.deepEqual(bi.relationships, [], 'relationships to cards outside the window are hidden');
    assert.equal(store.snapshot(one.id)?.cards.length, 5, 'owner browsing keeps the full edition');
    // Replaying the same verified release is idempotent.
    assert.equal(store.importGitEdition(first.portable, 'repo#1', receipt(1, '1'.repeat(40))).changed, false);
    // A different commit for a known sequence is rejected.
    assert.throws(() => store.importGitEdition(first.portable, 'repo#1', receipt(1, '9'.repeat(40))), /knowledge-import-changed/);
    const two = store.importGitEdition(second.portable, 'repo#2', receipt(2, '2'.repeat(40)));
    assert.equal(two.changed, true);
    assert.equal(store.snapshot(one.id)?.publication.revision, 'git-2');
    assert.equal(store.overview()[0].modelEnabled, true, 'the next verified edition is ready for the model');
    // An older edition can never be activated again.
    assert.throws(() => store.importGitEdition(first.portable, 'repo#1', receipt(1, '1'.repeat(40))), /knowledge-import-changed/);
    assert.equal(store.snapshot(one.id)?.publication.revision, 'git-2');
    const followed = reconstructEdition(...(() => {
      const p = projectEdition(exported('git-3', ' Third.'), { ...identity, previousRevision: 'git-2' });
      return [p.files, p.manifestSha256] as const;
    })());
    store.importGitEdition(followed.portable, 'repo#3', receipt(3, '3'.repeat(40)));
    assert.equal(store.overview()[0].modelEnabled, true);
    assert.deepEqual(store.gitEditions('s1').map(({ sequence, active }) => [sequence, active]), [[3, true], [2, false], [1, false]]);
    assert.equal(store.suspendGitVault(one.id), true);
    assert.equal(store.retrieve(one.id, 'Synthetic tuner', gitAsOf), undefined);
    assert.equal(store.importGitEdition(followed.portable, 'repo#3', receipt(3, '3'.repeat(40))).changed, true, 'a fresh check reactivates');
  } finally { store.close(); }
});
