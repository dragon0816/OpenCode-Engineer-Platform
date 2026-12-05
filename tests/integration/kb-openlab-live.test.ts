import assert from 'node:assert/strict';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { KnowledgeSources, sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
import { operator } from '../fixtures/knowledge/kb-server.ts';
import { hostedKnowledge, member, memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const title = 'Synthetic live knowledge base';
const signal = new AbortController().signal;
const context = { secret: () => false, domains: () => [] };
const build = () => ({}) as ReturnType<Parameters<KnowledgeSources['create']>[1]>;

async function waitFor<T>(fn: () => T | undefined | false, ms = 15_000) {
  const end = Date.now() + ms;
  do {
    const result = fn();
    if (result) return result;
    await delay(50);
  } while (Date.now() < end);
  assert.fail('Timed out waiting for live knowledge');
}

test('OpenLab client activates verified editions across two OEP data directories', { timeout: 300_000 }, async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'live-'));
  const host = await hostedKnowledge(root);
  t.after(() => host.close());
  const editor = await member(host.config, 'synthetic-editor');
  const reader = await member(host.config, 'synthetic-reader');
  const editorDir = join(root, 'a');
  const readerDir = join(root, 'b');
  mkdirSync(editorDir);
  mkdirSync(readerDir);
  const writer = new KnowledgeStore(join(editorDir, 'knowledge.sqlite'));
  const consumer = new KnowledgeStore(join(readerDir, 'knowledge.sqlite'));
  const writerCredentials = memoryCredentials();
  const readerCredentials = memoryCredentials();
  const a = new KnowledgeSources(editorDir, writer, context, writerCredentials);
  let b = new KnowledgeSources(readerDir, consumer, context, readerCredentials);
  t.after(async () => { await a.openLab.stop(); await b.openLab.stop(); writer.close(); consumer.close(); });
  let serviceId = '';
  let kbId = '';
  let vault = '';
  let repositoryId = '';
  let subscription = '';
  let installedVault = '';
  let first = '';
  let last = '';
  let worktree = '';
  const statePath = join(readerDir, 'plugin-data', 'oep.kb-sources', 'sources', 'openlab.json');
  const getStatus = () => b.openLab.subscriptions().find(item => item.id === subscription);
  const matches = (text: string) => consumer.retrieve(installedVault, text)?.passages.some(passage => passage.text.includes(text));

  async function signIn(sources: KnowledgeSources, url: string, token: string) {
    const result = await sources.openLab.handle({ action: 'connect', url, token }, signal).catch(sourceFailure);
    assert.deepEqual(result, { issue: 'service-trust', fingerprint: host.fingerprint });
    await assert.rejects(sources.openLab.handle({ action: 'connect', url, token, fingerprint: 'unverified' }, signal), { issue: 'service-trust' });
    const connected = await sources.openLab.handle({ action: 'connect', url, token, fingerprint: host.fingerprint }, signal);
    assert(connected.connection);
    return connected.connection;
  }

  async function publish(version: number, text: string) {
    const review = gitSnapshot(`synthetic-live-${version}`, `2026-11-${20 + version}T10:00:00Z`);
    review.vault.id = vault;
    review.vault.title = title;
    const passage = review.passages[0];
    passage.text = text;
    passage.sha256 = sha256(text);
    review.cards[0].fields.summary = { value: text, quote: text };
    writer.import(review, Buffer.from('synthetic reviewed edition ' + version));
    await a.author(vault, 'save', { revision: review.publication.revision });
    const commit = await a.author(vault, 'commit', { message: `Publish synthetic edition ${version}` });
    assert(commit?.git?.commit);
    return commit.git.commit;
  }

  await t.test('pins the exact leaf, connects both members, provisions and clones a bootstrap repository', async () => {
    const identity = await signIn(a, host.config.lanOrigin, editor.token);
    assert.equal(identity.username, editor.username);
    assert.equal(identity.fingerprint, host.fingerprint);
    const consumerIdentity = await signIn(b, host.proxyOrigin, reader.token);
    serviceId = identity.serviceId;
    assert.equal(consumerIdentity.serviceId, serviceId);
    assert.equal(writerCredentials.map.size, 1);
    assert.equal(readerCredentials.map.size, 1);
    const requestId = randomUUID();
    const created = await a.create({ kind: 'service', serviceId, mode: 'init', requestId }, build, signal, title);
    assert(created.binding?.kind === 'service');
    ({ repositoryId, vault, kbId } = created.binding);
    const status = await a.author(vault, 'status', {});
    assert(status?.git?.commit);
    worktree = status.git.worktree;
    first = status.git.commit;
    const listed = await b.openLab.handle({ action: 'repositories', serviceId }, signal);
    assert.deepEqual(listed.repositories?.map(repo => repo.id), [repositoryId]);
    const subscribed = await b.openLab.handle({ action: 'subscribe', serviceId, repositoryId, branch: 'main' }, signal);
    assert(subscribed.subscription);
    subscription = subscribed.subscription;
    await waitFor(() => getStatus()?.issue === 'live-unpublished');
    assert(!readFileSync(statePath, 'utf8').includes(reader.token));
  });

  await t.test('uses a hardened push and activates the first searchable edition within ten seconds', async () => {
    const text = 'Synthetic quartzbeacon identifies the latest main edition.';
    last = await publish(1, text);
    const pushing = a.author(vault, 'push', {});
    const activated = waitFor(() => {
      const item = getStatus();
      if (item?.commit !== last || !item.vault) return;
      installedVault = item.vault;
      return matches('quartzbeacon') && { item, searchedAt: Date.now() };
    }, 45_000);
    const [, { item: active, searchedAt }] = await Promise.all([pushing, activated]);
    using journal = new DatabaseSync(host.config.stateFile, { readOnly: true });
    const accepted = journal.prepare('SELECT time FROM push_audit WHERE kb=? AND newOid=?').get(repositoryId, last);
    assert.equal(typeof accepted?.time, 'string');
    const latency = searchedAt - Date.parse(String(accepted?.time));
    t.diagnostic(`Loopback accepted push to assistant retrieval: ${latency} ms`);
    assert(latency < 10_000);
    assert.equal(active.state, 'live');
    assert.equal(consumer.assistantSnapshot(installedVault, active.revision!)?.publication.revision, 'synthetic-live-1');
    const clone = await b.create({ kind: 'service', serviceId, repositoryId, branch: 'main', mode: 'clone' }, build, signal);
    assert.equal(clone.binding?.kbId, kbId);
    assert.equal((await b.author(clone.binding!.vault, 'status', {}))?.git?.commit, last);
  });

  await t.test('isolates branches, resumes with its durable cursor, and updates only changed index terms', async () => {
    await a.openLab.handle({ action: 'create-branch', serviceId, repositoryId, branch: 'pilot/side', from: 'main' }, signal);
    await a.author(vault, 'branch', { branch: 'pilot/side', create: true });
    await publish(2, 'Synthetic lilacsignal belongs to the side branch.');
    await a.author(vault, 'push', {});
    assert.equal(getStatus()?.commit, last);
    assert(!matches('lilacsignal'));
    host.disconnect();
    await waitFor(() => getStatus()?.state === 'offline');
    await a.author(vault, 'branch', { branch: 'main' });
    last = await publish(3, 'Synthetic willowmarker identifies the recovered main edition.');
    await a.author(vault, 'push', {});
    await b.openLab.stop();
    b = new KnowledgeSources(readerDir, consumer, context, readerCredentials);
    host.reconnect();
    b.openLab.start();
    await waitFor(() => getStatus()?.commit === last && matches('willowmarker'));
    assert(host.connectedCursors.some(cursor => cursor !== undefined));
    assert(!matches('quartzbeacon'));
    assert(!matches('lilacsignal'));
    assert(matches('Bravo'));
    using db = new DatabaseSync(join(readerDir, 'knowledge.sqlite'), { readOnly: true });
    assert.equal(db.prepare('SELECT count(*) AS n FROM live_passage_terms').get()?.n, 10);
    assert.equal(db.prepare('SELECT count(*) AS n FROM passage_index').get()?.n, 6);
    consumer.rebuild();
    assert(matches('willowmarker'));
    assert(matches('Bravo'));
  });

  await t.test('reports an expired cursor and a tunnel 413, then pulls the accepted commit', async () => {
    await b.openLab.stop();
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    state.subscriptions[subscription].cursor = 'expired:1';
    writeFileSync(statePath, JSON.stringify(state));
    b = new KnowledgeSources(readerDir, consumer, context, readerCredentials);
    b.openLab.start();
    await waitFor(() => getStatus()?.reset && getStatus()?.state === 'live');
    assert.notEqual(JSON.parse(readFileSync(statePath, 'utf8')).subscriptions[subscription].cursor, 'expired:1');
    const clone = await b.create({ kind: 'service', serviceId, repositoryId, branch: 'main', mode: 'clone' }, build, signal);
    const follower = clone.binding!.vault;
    for (const [source, store] of [[vault, writer], [follower, consumer]] as const) {
      const review = gitSnapshot('synthetic-live-4', '2026-11-24T10:00:00Z', ' Synthetic scarlettag.');
      review.vault.id = source;
      review.vault.title = title;
      store.import(review, Buffer.from('synthetic reviewed edition 4'));
    }
    await b.author(follower, 'save', { revision: 'synthetic-live-4' });
    const commit = await b.author(follower, 'commit', { message: 'Publish synthetic tunnel edition' });
    last = commit?.git?.commit ?? '';
    assert(last);
    host.rejectPush(true);
    try { await assert.rejects(b.author(follower, 'push', {}), { reason: 'too-large' }); }
    finally { host.rejectPush(false); }
    await b.author(follower, 'push', {});
    assert.equal((await a.author(vault, 'pull', {}))?.git?.commit, last);
    await waitFor(() => getStatus()?.commit === last && matches('scarlettag'));
  });

  await t.test('keeps the last good edition on bad digests and force-reconcile, then handles revocation', async () => {
    const runner = new GitRunner(join(root, 'test-git'));
    const bare = join(host.config.repoDir, 'oep-kbs', 'kb-' + repositoryId + '.git');
    const file = join(worktree, 'evidence', readdirSync(join(worktree, 'evidence'))[0]);
    const evidence = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...evidence, text: 'Synthetic invalid evidence.' }) + '\n');
    await runner.run(['-C', worktree, 'add', '--all']);
    await runner.run(['-C', worktree, '-c', 'user.name=Synthetic editor', '-c', 'user.email=editor@example.invalid', 'commit', '-m', 'Break an edition digest']);
    const pemPath = join(root, 'test-leaf.pem');
    writeFileSync(pemPath, host.certificate);
    const cert = new X509Certificate(host.certificate);
    const publicKey = 'sha256//' + createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
    await runner.run(['-C', worktree, 'push', host.config.lanOrigin + '/git/' + repositoryId + '.git', 'HEAD:refs/heads/main'],
      { credential: { ...editor, tls: { certificate: pemPath, publicKey } } });
    await waitFor(() => getStatus()?.state === 'error');
    assert.equal(getStatus()?.commit, last);
    assert(matches('scarlettag'));
    await runner.run(['-C', bare, 'update-ref', 'refs/heads/main', first]);
    await waitFor(() => getStatus()?.issue === 'live-diverged', 20_000);
    using journal = new DatabaseSync(host.config.stateFile, { readOnly: true });
    assert(journal.prepare("SELECT 1 FROM push_audit WHERE kind='reconcile' AND newOid=?").get(first));
    assert.equal(getStatus()?.commit, last);
    const revoked = await operator(host.config, '/revoke', reader.username);
    assert.equal(revoked.status, 200);
    await waitFor(() => getStatus()?.issue === 'service-auth');
    assert(matches('scarlettag'));
  });
});
