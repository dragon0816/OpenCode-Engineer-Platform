// Git knowledge-base publishing over real local bare repositories (no network, synthetic data only).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseAnnotation, releaseRef, signedTag, type ReleaseAnnotation } from '../../packages/knowledge/src/git/edition.ts';
import { generateSigner } from '../../packages/knowledge/src/git/sshsig.ts';
import { readPortable } from '../../packages/knowledge/src/portable.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { knowledgeGitManagement } from '../../apps/adapter/src/http/knowledge-git.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { GitError, GitRunner, redact, remoteLocation } from '../../apps/adapter/src/knowledge-git/git.ts';
import { KnowledgeGitError, KnowledgePublisher, type Secrets } from '../../apps/adapter/src/knowledge-git/publisher.ts';
import { KnowledgeSubscriber, offlineLeaseMs } from '../../apps/adapter/src/knowledge-git/subscriber.ts';
import { readTree } from '../../apps/adapter/src/knowledge-git/tree.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { gitAsOf, gitSnapshot } from '../fixtures/knowledge/git.ts';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const vault = 'synthetic-git-kb';
const portable = { domains: () => [], secret: () => false };
const question = 'Synthetic tuner drifts warm-up';
const tagger = 'OEP Publisher <publisher@oep.invalid>';
// A synthetic URL with user info, built at runtime so no credential-shaped literal is stored.
const withUserInfo = Object.assign(new URL('https://git.example.test/kb.git'), { username: 'synthetic', password: 'synthetic' }).href;

function memorySecrets(): Secrets & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return { values, read: (ref) => values.get(ref), write: (ref, value) => { if (value) values.set(ref, value); else values.delete(ref); } };
}

async function setup() {
  mkdirSync(join(repo, '.phase0', 'tmp'), { recursive: true });
  const base = mkdtempSync(join(repo, '.phase0', 'tmp', 'kb-git-'));
  const git = new GitRunner(join(base, 'git-state'));
  assert.ok(git.available, 'Git is required for the publishing tests');
  const remote = join(base, 'remote.git');
  await git.run(['init', '--bare', '--quiet', '--template=', remote]);
  let now = Date.parse('2026-11-21T10:00:00.000Z');
  const clock = () => now;
  const publisherWeb = new WebStore(join(base, 'publisher-web.sqlite'));
  const readerWeb = new WebStore(join(base, 'reader-web.sqlite'));
  const publisherKnowledge = new KnowledgeStore(join(base, 'publisher-knowledge.sqlite'));
  const readerKnowledge = new KnowledgeStore(join(base, 'reader-knowledge.sqlite'));
  const publisherSecrets = memorySecrets();
  const readerSecrets = memorySecrets();
  const publisher = new KnowledgePublisher(git, join(base, 'publisher'), publisherWeb.knowledgeGit(), publisherKnowledge, publisherSecrets,
    portable, () => new Date(clock()));
  const subscriber = new KnowledgeSubscriber(git, join(base, 'reader'), readerWeb.knowledgeGit(), readerKnowledge, readerSecrets, clock);
  const release = async (revision: string, extra = '') => {
    publisherKnowledge.import(gitSnapshot(revision, new Date(now).toISOString(), extra), Buffer.from(revision + extra));
    const edition = await publisher.prepare(vault);
    assert.equal(edition?.state, 'committed');
    now += 60_000;
    return publisher.publish(vault, revision);
  };
  const privateKey = () => {
    const signer = publisherWeb.knowledgeGit().signer()!;
    return (publisherSecrets.read(signer.credentialRef) as { privateKey: string }).privateKey;
  };
  const remoteRef = async (ref: string) => {
    try { return await git.text(['rev-parse', '--verify', ref], { gitDir: remote }); } catch { return undefined; }
  };
  const close = () => {
    publisherKnowledge.close();
    readerKnowledge.close();
    publisherWeb.close();
    readerWeb.close();
    rmSync(base, { recursive: true, force: true });
  };
  return { base, git, remote, publisher, subscriber, publisherKnowledge, readerKnowledge, publisherWeb, readerWeb, publisherSecrets,
    release, privateKey, remoteRef, close, advance: (ms: number) => { now += ms; } };
}

type Context = Awaited<ReturnType<typeof setup>>;

/** Writes an arbitrary commit into the remote, as a compromised server or attacker could. */
async function forgeCommit(context: Context, files: Map<string, Buffer>, parent: string | null) {
  const ref = 'refs/forged/' + sha256(String(Math.random())).slice(0, 12);
  const message = Buffer.from('forged\n');
  const chunks: Buffer[] = [Buffer.from(`reset ${ref}\ncommit ${ref}\ncommitter ${tagger} 1795000000 +0000\ndata ${message.length}\n`), message,
    Buffer.from(`\n${parent ? `from ${parent}\n` : ''}deleteall\n`)];
  for (const [path, data] of files) chunks.push(Buffer.from(`M 100644 inline ${path}\ndata ${data.length}\n`), data, Buffer.from('\n'));
  chunks.push(Buffer.from('done\n'));
  await context.git.run(['fast-import', '--quiet', '--done', '--force'], { gitDir: context.remote, input: Buffer.concat(chunks) });
  return context.git.text(['rev-parse', ref], { gitDir: context.remote });
}

async function forgeTag(context: Context, commit: string, annotation: ReleaseAnnotation, privateKey: string) {
  const tag = await context.git.text(['mktag'], { gitDir: context.remote, input: signedTag(commit, annotation, privateKey) });
  await context.git.run(['update-ref', releaseRef(annotation.sequence), tag], { gitDir: context.remote });
  await context.git.run(['update-ref', 'refs/heads/published', commit], { gitDir: context.remote });
}

async function resetRemote(context: Context, head: string, sequence: number) {
  await context.git.run(['update-ref', 'refs/heads/published', head], { gitDir: context.remote });
  const tags = await context.git.text(['for-each-ref', '--format=%(refname)', 'refs/tags/oep-release/'], { gitDir: context.remote });
  for (const ref of tags.split('\n').filter(Boolean)) {
    if (Number(ref.split('/').at(-1)) > sequence) await context.git.run(['update-ref', '-d', ref], { gitDir: context.remote });
  }
}

test('remote locations and Git diagnostics never carry credentials', () => {
  assert.equal(remoteLocation('https://git.example.test/kb.git'), 'https://git.example.test/kb.git');
  assert.equal(remoteLocation(withUserInfo), undefined);
  assert.equal(remoteLocation('https://git.example.test/kb.git?token=abc'), undefined);
  assert.equal(remoteLocation('ext::sh -c touch% /tmp/x'), undefined);
  assert.equal(remoteLocation('ssh://git.example.test/kb.git'), undefined);
  assert.equal(remoteLocation('--upload-pack=evil'), undefined);
  assert.equal(remoteLocation('relative/path.git'), undefined);
  assert.equal(redact('fatal: Authorization: Basic c3ludGhldGljOnRva2Vu failed for synthetic-token-123', ['synthetic-token-123']),
    'fatal: Authorization: Basic [redacted] failed for [redacted]');
});

test('an owner can regenerate a restored publishing key and subscribers must verify the new fingerprint', async () => {
  const context = await setup();
  try {
    const { base, git, remote, publisherWeb, publisherKnowledge, subscriber, readerKnowledge } = context;
    const original = knowledgeGitManagement(base, publisherWeb, publisherKnowledge, portable, { git, secrets: memorySecrets() });
    publisherKnowledge.import(gitSnapshot('git-1'), Buffer.from('git-1'));
    const { signer: oldKey } = original.publisher.configure(vault, { remoteUrl: remote });
    await original.publisher.prepare(vault);
    assert.deepEqual(await original.publisher.publish(vault, 'git-1'), { outcome: 'published', sequence: 1 });
    const prior = await subscriber.subscribe({ url: remote, publicKey: oldKey!.publicKey, fingerprint: oldKey!.fingerprint });
    assert.equal(prior.state, 'current');

    const secrets = memorySecrets();
    const restored = knowledgeGitManagement(base, publisherWeb, publisherKnowledge, portable, { git, secrets });
    publisherKnowledge.import(gitSnapshot('git-2', '2026-11-22T00:00:00Z'), Buffer.from('git-2'));
    const introduction = { description: 'Synthetic publication overview', useCases: ['Compare fixtures'],
      developer: 'Synthetic author', rating: null };
    assert.equal(publisherKnowledge.setIntroduction(vault, 'git-2', introduction), true);
    await restored.publisher.prepare(vault);
    await assert.rejects(restored.publisher.publish(vault, 'git-2'), { code: 'knowledge-git-signing-key' });
    await assert.rejects(restored.handle('/regenerate-key', 'POST', async () => ({})), { status: 400 });
    assert.deepEqual(restored.publisher.signer(), oldKey);
    const rotated = await restored.handle('/regenerate-key', 'POST', async () => ({ confirm: true }));
    const newKey = restored.publisher.signer();
    assert.deepEqual(rotated, newKey);
    assert.notEqual(newKey.fingerprint, oldKey!.fingerprint);
    assert.equal(secrets.values.size, 1);
    assert.deepEqual(await restored.publisher.publish(vault, 'git-2'), { outcome: 'published', sequence: 2 });

    await subscriber.check(prior.id);
    assert.equal(subscriber.view(prior.id).state, 'blocked');
    await assert.rejects(subscriber.subscribe({ url: remote, publicKey: newKey.publicKey, fingerprint: oldKey!.fingerprint }),
      { code: 'knowledge-git-invalid-key' });
    const verified = await subscriber.subscribe({ url: remote, ...newKey });
    assert.equal(verified.state, 'current');
    assert.equal(verified.fingerprint, newKey.fingerprint);
    assert.equal(verified.revision, 'git-2');
    assert.deepEqual(readerKnowledge.overview().find(({ id }) => id === verified.vault)?.introduction, introduction);
  } finally { context.close(); }
});

test('publishes signed editions to a bare repository and subscribers verify and activate each edition for the model', async () => {
  const context = await setup();
  try {
    const { publisher, subscriber, readerKnowledge, git, remote } = context;
    context.publisherKnowledge.import(gitSnapshot('git-1'), Buffer.from('git-1'));
    const configured = publisher.configure(vault, { remoteUrl: remote, windowDays: 90, dateFields: { event: 'event_date' } });
    assert.equal(configured.settings?.windowDays, 90);
    assert.match(configured.signer!.fingerprint, /^SHA256:/);
    const committed = await publisher.prepare(vault);
    assert.equal(committed?.state, 'committed', 'an approved local edition is committed automatically');
    assert.equal(await context.remoteRef('refs/heads/published'), undefined, 'committing never pushes');
    assert.deepEqual(await publisher.publish(vault, 'git-1'), { outcome: 'published', sequence: 1 });
    const head = await context.remoteRef('refs/heads/published');
    assert.equal(head, committed?.commit);
    // Only the deterministic projection is distributed.
    const files = await readTree(git, remote, head!);
    assert.ok([...files.keys()].every(path => /^(?:[a-z]+\.json|(?:cards|evidence|sources|relationships)\/[a-f0-9]{64}\.json)$/.test(path)));
    assert.equal(Buffer.concat([...files.values()]).includes('synthetic-owner/raw'), false);
    // Native Git accepts the OEP SSH signature, and rejects it for another key.
    const allowed = join(context.base, 'allowed-signers');
    writeFileSync(allowed, `oep namespaces="git" ${configured.signer!.publicKey}\n`);
    const verify = (file: string) => git.run(['-c', 'gpg.format=ssh', '-c', `gpg.ssh.allowedSignersFile=${file.replaceAll('\\', '/')}`,
      'verify-tag', 'oep-release/1'], { gitDir: remote });
    await verify(allowed);
    const foreign = join(context.base, 'foreign-signers');
    writeFileSync(foreign, `oep namespaces="git" ${generateSigner().publicKey}\n`);
    await assert.rejects(verify(foreign), GitError);

    await assert.rejects(subscriber.subscribe({ url: remote, publicKey: configured.signer!.publicKey, fingerprint: 'SHA256:wrong' }),
      (error: unknown) => error instanceof KnowledgeGitError && error.code === 'knowledge-git-invalid-key');
    const subscribed = await subscriber.subscribe({ url: remote, publicKey: configured.signer!.publicKey, fingerprint: configured.signer!.fingerprint });
    assert.equal(subscribed.state, 'current');
    assert.equal(subscribed.sequence, 1);
    assert.equal(subscribed.revision, 'git-1');
    assert.equal(subscribed.publishedAt, '2026-11-21T10:00:00.000Z', 'the signed publish time is shown');
    assert.equal(subscribed.modelEnabled, true, 'the first verified edition is ready for the model');
    assert.equal(subscribed.windowDays, 90);
    const local = subscribed.vault!;
    assert.match(local, /^oepkb\//);
    assert.deepEqual(readerKnowledge.retrieve(local, question, gitAsOf)!.passages.map(({ id }) => id).sort(),
      ['passage-edge', 'passage-recent', 'passage-undated']);
    assert.equal(readerKnowledge.snapshot(local)?.cards.length, 5, 'browsing keeps undated and older cards');
    assert.equal(readPortable(readerKnowledge.exportPortable(local, 'git-1', {})).snapshot.cards.length, 5, 'offline export still works');

    context.advance(60_000);
    assert.deepEqual(await context.release('git-2', ' Second edition.'), { outcome: 'published', sequence: 2 });
    const second = await subscriber.check(subscribed.id) as typeof subscribed;
    assert.equal(second.sequence, 2);
    assert.equal(second.revision, 'git-2');
    assert.equal(second.modelEnabled, true, 'the new verified edition is ready for the model');
    assert.equal((await subscriber.check(subscribed.id) as typeof subscribed).sequence, 2, 'an unchanged head is idempotent');

    assert.deepEqual(await context.release('git-3', ' Third edition.'), { outcome: 'published', sequence: 3 });
    assert.equal((await subscriber.check(subscribed.id) as typeof subscribed).modelEnabled, true);
    assert.deepEqual(await context.release('git-4', ' Fourth edition.'), { outcome: 'published', sequence: 4 });
    const followed = await subscriber.check(subscribed.id) as typeof subscribed;
    assert.equal(followed.sequence, 4);
    assert.equal(followed.modelEnabled, true);

    // A subscriber that skipped releases verifies the whole chain.
    const late = new KnowledgeStore(join(context.base, 'late-knowledge.sqlite'));
    const lateWeb = new WebStore(join(context.base, 'late-web.sqlite'));
    try {
      const lateReader = new KnowledgeSubscriber(git, join(context.base, 'late'), lateWeb.knowledgeGit(), late, memorySecrets());
      assert.equal((await lateReader.subscribe({ url: remote, publicKey: configured.signer!.publicKey })).sequence, 4);
    } finally { late.close(); lateWeb.close(); }

    await subscriber.unsubscribe(subscribed.id);
    assert.equal(readerKnowledge.snapshot(local), undefined);
    assert.deepEqual(subscriber.list(), []);
  } finally { context.close(); }
});

test('rejects tampered, unsigned, wrong-key, rolled-back and replayed releases and keeps the verified edition', async () => {
  const context = await setup();
  try {
    const { publisher, subscriber, readerKnowledge, git, remote } = context;
    context.publisherKnowledge.import(gitSnapshot('git-1'), Buffer.from('git-1'));
    const { signer } = publisher.configure(vault, { remoteUrl: remote, dateFields: { event: 'event_date' } });
    await publisher.prepare(vault);
    await publisher.publish(vault, 'git-1');
    const first = (await context.remoteRef('refs/heads/published'))!;
    const subscription = await subscriber.subscribe({ url: remote, publicKey: signer!.publicKey });
    const local = subscription.vault!;
    const files = await readTree(git, remote, first);
    const card = [...files.keys()].find(path => path.startsWith('cards/') && files.get(path)!.includes('0.4 dB'))!;
    const tampered = new Map(files).set(card, Buffer.from(files.get(card)!.toString('utf8').replace('0.4 dB', '0.1 dB')));
    const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8'));
    const annotation = (sequence: number, previousHead: string | null, signingKey = signer!.fingerprint) => releaseAnnotation({
      repositoryId: manifest.repositoryId, epoch: 1, sequence, previousHead, revision: manifest.revision,
      manifestSha256: sha256(files.get('manifest.json')!), payloadSha256: manifest.payloadSha256, signingKey, signedAt: '2026-11-22T00:00:00.000Z' });
    const expectBlocked = async (code: string, label: string) => {
      const view = await subscriber.check(subscription.id) as typeof subscription;
      assert.equal(view.state, 'blocked', label);
      assert.equal(view.error, code, label);
      assert.equal(readerKnowledge.snapshot(local)?.publication.revision, view.revision ?? 'git-1', label);
      assert.ok(readerKnowledge.retrieve(local, question, gitAsOf)?.passages.length, `${label}: the previous edition stays readable`);
    };

    // Tampered file under a valid publisher signature: the per-file digest check fails.
    const forged = await forgeCommit(context, tampered, first);
    await forgeTag(context, forged, annotation(2, first), context.privateKey());
    await expectBlocked('knowledge-git-invalid', 'tampered file');
    await resetRemote(context, first, 1);

    // Unsigned (lightweight) release tag.
    await git.run(['update-ref', releaseRef(2), forged], { gitDir: remote });
    await git.run(['update-ref', 'refs/heads/published', forged], { gitDir: remote });
    await expectBlocked('knowledge-git-signature', 'unsigned tag');
    await resetRemote(context, first, 1);

    // Tag signed by a different key.
    const attacker = generateSigner();
    await forgeTag(context, forged, annotation(2, first, attacker.fingerprint), attacker.privateKey);
    await expectBlocked('knowledge-git-signature', 'wrong key');
    await resetRemote(context, first, 1);

    // The legitimate next release is accepted after the failed attempts.
    assert.deepEqual(await context.release('git-2', ' Second edition.'), { outcome: 'published', sequence: 2 });
    const second = (await context.remoteRef('refs/heads/published'))!;
    assert.equal((await subscriber.check(subscription.id) as typeof subscription).state, 'current');
    assert.equal(readerKnowledge.snapshot(local)?.publication.revision, 'git-2');

    // Rollback: the server serves the older, validly signed release again.
    await git.run(['update-ref', 'refs/heads/published', first], { gitDir: remote });
    await expectBlocked('knowledge-git-rollback', 'rollback');
    assert.equal(readerKnowledge.snapshot(local)?.publication.revision, 'git-2');
    await resetRemote(context, second, 2);

    // Replay: a different commit signed for an already verified sequence.
    const fork = await forgeCommit(context, files, first);
    const forkTag = await git.text(['mktag'], { gitDir: remote, input: signedTag(fork, annotation(2, first), context.privateKey()) });
    await git.run(['update-ref', releaseRef(2), forkTag], { gitDir: remote });
    await git.run(['update-ref', 'refs/heads/published', fork], { gitDir: remote });
    await expectBlocked('knowledge-git-rollback', 'replay');
    assert.equal(readerKnowledge.snapshot(local)?.publication.revision, 'git-2');
  } finally { context.close(); }
});

test('reads stop after seven days offline and resume after a fresh verification', async () => {
  const context = await setup();
  try {
    const { publisher, subscriber, readerKnowledge, remote } = context;
    context.publisherKnowledge.import(gitSnapshot('git-1'), Buffer.from('git-1'));
    const { signer } = publisher.configure(vault, { remoteUrl: remote, dateFields: { event: 'event_date' } });
    await publisher.prepare(vault);
    await publisher.publish(vault, 'git-1');
    const subscription = await subscriber.subscribe({ url: remote, publicKey: signer!.publicKey });
    const local = subscription.vault!;
    assert.equal(subscription.leaseExpiresAt, subscription.verifiedAt! + offlineLeaseMs);
    const moved = remote + '.offline';
    renameSync(remote, moved);
    context.advance(6 * 24 * 60 * 60 * 1000);
    const offline = await subscriber.check(subscription.id) as typeof subscription;
    assert.equal(offline.state, 'offline');
    assert.equal(offline.offline, true);
    assert.equal(offline.verifiedAt, subscription.verifiedAt, 'a failed check does not extend the lease');
    assert.ok(offline.checkedAt! > subscription.checkedAt!);
    assert.ok(readerKnowledge.retrieve(local, question, gitAsOf)?.passages.length, 'readable within the seven-day lease');
    context.advance(1 * 24 * 60 * 60 * 1000 + 1);
    const expired = await subscriber.check(subscription.id) as typeof subscription;
    assert.equal(expired.state, 'expired');
    assert.equal(readerKnowledge.retrieve(local, question, gitAsOf), undefined, 'reads stop after the lease expires');
    assert.equal(readerKnowledge.snapshot(local), undefined);
    renameSync(moved, remote);
    const resumed = await subscriber.check(subscription.id) as typeof subscription;
    assert.equal(resumed.state, 'current');
    assert.ok(readerKnowledge.retrieve(local, question, gitAsOf)?.passages.length);
  } finally { context.close(); }
});

test('confidential knowledge bases publish like others and concurrent publishers cause a conflict', async () => {
  const context = await setup();
  try {
    const { publisher, publisherKnowledge, remote, git } = context;
    publisherKnowledge.import(gitSnapshot('git-1'), Buffer.from('git-1'));
    publisher.configure(vault, { remoteUrl: remote, dateFields: { event: 'event_date' } });
    await publisher.prepare(vault);
    await publisher.publish(vault, 'git-1');
    const head = await context.remoteRef('refs/heads/published');
    publisherKnowledge.import(gitSnapshot('git-2', '2026-11-22T00:00:00Z', ' Second.'), Buffer.from('git-2'));
    assert.equal((await publisher.prepare(vault))?.state, 'committed');
    assert.equal(publisherKnowledge.classifyVault(vault, 'git-2', 'confidential'), 'saved');
    // A confidential label no longer keeps an edition off Git (DECISIONS 2026-11-30, 1.0.23 gates; replaces D6).
    await publisher.publish(vault, 'git-2');
    assert.notEqual(await context.remoteRef('refs/heads/published'), head);
    assert.ok(await context.remoteRef(releaseRef(2)));
    assert.doesNotThrow(() => publisher.configure(vault, { remoteUrl: remote, dateFields: { event: 'event_date' } }));

    // Someone else advanced the remote: the queued edition is held as a conflict instead of overwriting.
    const otherKnowledge = new KnowledgeStore(join(context.base, 'other-knowledge.sqlite'));
    const otherWeb = new WebStore(join(context.base, 'other-web.sqlite'));
    try {
      const files = await readTree(git, remote, head!);
      const commit = await forgeCommit(context, files, head!);
      await git.run(['update-ref', 'refs/heads/published', commit], { gitDir: remote });
      otherKnowledge.import(gitSnapshot('git-x'), Buffer.from('git-x'));
      const otherPublisher = new KnowledgePublisher(git, join(context.base, 'other-publisher'), otherWeb.knowledgeGit(), otherKnowledge,
        memorySecrets(), portable);
      otherPublisher.configure(vault, { remoteUrl: remote });
      await otherPublisher.prepare(vault);
      const outcome = await otherPublisher.publish(vault, 'git-x');
      assert.deepEqual(outcome, { outcome: 'conflict', error: 'remote-changed' });
      assert.equal(await context.remoteRef('refs/heads/published'), commit);
    } finally { otherKnowledge.close(); otherWeb.close(); }
  } finally { context.close(); }
});

test('the HTTP handler maps invalid input and missing subscriptions to safe errors', async () => {
  const context = await setup();
  try {
    const secrets = memorySecrets();
    const management = knowledgeGitManagement(context.base, context.readerWeb, context.readerKnowledge, portable, { secrets, git: context.git });
    const status = await management.handle('', 'GET', async () => ({})) as { available: boolean; subscriptions: unknown[] };
    assert.equal(status.available, true);
    assert.deepEqual(status.subscriptions, []);
    await assert.rejects(management.handle('/subscribe', 'POST', async () => ({ url: withUserInfo, publicKey: 'x' })),
      (error: unknown) => error instanceof HttpError && error.status === 400 && error.detail.code === 'knowledge-git-invalid-remote');
    await assert.rejects(management.handle('/check', 'POST', async () => ({ id: 'a'.repeat(32) })),
      (error: unknown) => error instanceof HttpError && error.status === 404);
    await assert.rejects(management.handle('/publisher', 'POST', async () => ({ vault: 'oepkb/abc' })),
      (error: unknown) => error instanceof HttpError && error.detail.code === 'knowledge-git-not-eligible');
    assert.equal(canonical(await management.handle('/publisher', 'POST', async () => ({ vault: 'missing' })).catch(error => error.detail.code)),
      canonical('knowledge-git-not-eligible'));
    await management.stop();
  } finally { context.close(); }
});

test('upgrade freezes a verified Git subscription and makes no Git calls from polling or manual requests', async t => {
  const context = await setup();
  try {
    context.publisherKnowledge.import(gitSnapshot('git-1', '2026-11-21T10:00:00.000Z'), Buffer.from('git-1'));
    context.publisher.configure(vault, { remoteUrl: context.remote, dateFields: { event: 'event_date' } });
    assert.equal((await context.release('git-1')).outcome, 'published');
    const installed = await context.subscriber.subscribe({ url: context.remote, publicKey: context.publisher.signer().publicKey });
    assert.equal(installed.active, true);
    assert.equal((await context.release('git-2')).outcome, 'published');
    context.advance(offlineLeaseMs * 2);
    const run = t.mock.method(context.git, 'run', () => { throw new Error('Frozen subscriptions must never call Git'); });
    const management = knowledgeGitManagement(context.base, context.readerWeb, context.readerKnowledge, portable,
      { git: context.git, freezeSubscriptions: true, clock: () => Date.parse('2026-12-30T00:00:00Z') });
    management.start(0);
    try {
      const frozen = management.subscriber.view(installed.id);
      assert.equal(frozen.frozen, true);
      assert.equal(frozen.leaseExpiresAt, null);
      assert.equal(frozen.revision, 'git-1');
      assert.equal(frozen.windowDays, installed.windowDays);
      assert.ok(frozen.vault);
      assert.equal(context.readerKnowledge.snapshot(frozen.vault)?.publication.revision, 'git-1');
      await management.subscriber.checkAll();
      const frozenRequest = (error: unknown) => error instanceof HttpError && error.status === 409 &&
        error.detail.code === 'knowledge-git-subscriptions-frozen';
      await assert.rejects(management.handle('/check', 'POST', async () => ({ id: installed.id })), frozenRequest);
      await assert.rejects(management.handle('/subscribe', 'POST', async () => ({ url: context.remote,
        publicKey: generateSigner().publicKey })), frozenRequest);
      assert.equal(run.mock.callCount(), 0);
      assert.equal(management.subscriber.list().length, 1);
      assert.equal(management.subscriber.view(installed.id).active, true);
      assert.equal(context.readerKnowledge.snapshot(frozen.vault)?.publication.revision, 'git-1');
    } finally { await management.stop(); }
  } finally { context.close(); }
});
