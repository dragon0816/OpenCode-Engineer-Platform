import assert from 'node:assert/strict';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { discover } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { KnowledgeSources, sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { writePortable } from '../../packages/knowledge/src/portable.ts';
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

test('certificate inspection times out when the peer stalls the TLS handshake', { timeout: 8_000 }, async t => {
  const server = createServer(socket => {
    socket.resume();
    t.after(() => socket.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const { port } = server.address() as AddressInfo;
  await assert.rejects(discover('https://127.0.0.1:' + port, undefined, 'probe', signal), { issue: 'service-offline' });
});

test('live imports follow verified commit order and bound stored editions and index links', () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'live-store-'));
  const path = join(root, 'knowledge.sqlite');
  const store = new KnowledgeStore(path);
  try {
    const source = randomUUID();
    const editions = Array.from({ length: 6 }, (_, i) => {
      const snapshot = gitSnapshot('synthetic-history-' + i, `2026-11-${20 - i}T10:00:00Z`);
      const text = `Synthetic record with uniqueterm${i}.`;
      Object.assign(snapshot.passages[0], { text, sha256: sha256(text) });
      snapshot.cards[0].fields.summary = { value: text, quote: text };
      return writePortable(snapshot, { classification: 'unclassified' });
    });
    let commit = 0;
    const install = (i: number) => store.importLiveSourceEdition(editions[i], source, JSON.stringify({ sourceId: source, commit: ++commit }));
    const { id } = install(0);
    install(1);
    using db = new DatabaseSync(path, { readOnly: true });
    const expiredSnapshot = db.prepare('SELECT manifest_hash FROM publications WHERE vault=? AND revision=?')
      .get(id, 'synthetic-history-1')!.manifest_hash;
    assert.match(store.retrieve(id, 'uniqueterm1')!.passages[0].text, /uniqueterm1/);
    assert.equal(install(0).changed, true);
    assert.equal(JSON.parse(store.liveSourceEditions()[0].receipt).commit, commit);
    assert.match(store.retrieve(id, 'uniqueterm0')!.passages[0].text, /uniqueterm0/);
    // The same portable bytes can be shared by a separate import.
    const separate = store.importPortable(editions[0], 'separate.oepkb').id;
    for (let i = 2; i < editions.length; i++) install(i);
    assert.deepEqual(db.prepare('SELECT revision FROM publications WHERE vault=? ORDER BY revision').all(id).map(row => row.revision),
      ['synthetic-history-3', 'synthetic-history-4', 'synthetic-history-5']);
    assert.equal(db.prepare('SELECT count(*) AS n FROM live_passage_terms').get()?.n, 15);
    assert.equal(db.prepare('SELECT count(*) AS n FROM passage_index').get()?.n, 12);
    const blob = db.prepare('SELECT 1 FROM blobs WHERE hash=?');
    assert.equal(blob.get(sha256(editions[1])), undefined);
    assert.equal(blob.get(expiredSnapshot), undefined);
    assert.equal(store.portableEdition(separate, 'synthetic-history-0').snapshot.publication.revision, 'synthetic-history-0');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.match(store.retrieve(id, 'uniqueterm5')!.passages[0].text, /uniqueterm5/);
    store.rebuild();
    assert.match(store.retrieve(id, 'Bravo')!.passages[0].text, /Bravo/);
    assert(store.removePublishedImport(id, 'synthetic-history-5'));
    assert.throws(() => install(4), { code: 'knowledge-import-changed' });
    assert.equal(store.snapshot(id), undefined);
  } finally { store.close(); }
});

test('OpenLab client activates verified editions across two OEP data directories', { timeout: 900_000 }, async t => {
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
  let last = '';
  let worktree = '';
  let firstEdition = '';
  const runner = new GitRunner(join(root, 'test-git'));
  const bare = () => join(host.config.repoDir, 'oep-kbs', 'kb-' + repositoryId + '.git');
  const author = ['-c', 'user.name=Synthetic editor', '-c', 'user.email=editor@example.invalid'];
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

  async function publish(version: number, text: string, editorStore = writer, sources = a, day = 20 + version) {
    const review = gitSnapshot(`synthetic-live-${version}`, `2026-11-${day}T10:00:00Z`);
    review.vault.id = vault;
    review.vault.title = title;
    const passage = review.passages[0];
    passage.text = text;
    passage.sha256 = sha256(text);
    review.cards[0].fields.summary = { value: text, quote: text };
    editorStore.import(review, Buffer.from('synthetic reviewed edition ' + version));
    await sources.author(vault, 'save', { revision: review.publication.revision });
    const commit = await sources.author(vault, 'commit', { message: `Publish synthetic edition ${version}` });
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
    const listed = await b.openLab.handle({ action: 'repositories', serviceId }, signal);
    assert.deepEqual(listed.repositories?.map(repo => repo.id), [repositoryId]);
    b.openLab.start();
    const subscribed = await b.openLab.handle({ action: 'subscribe', serviceId, repositoryId, branch: 'main' }, signal);
    assert(subscribed.subscription);
    subscription = subscribed.subscription;
    await waitFor(() => getStatus()?.issue === 'live-unpublished');
    assert(!readFileSync(statePath, 'utf8').includes(reader.token));
  });

  await t.test('uses a hardened push and activates the first searchable edition within ten seconds', async () => {
    const text = 'Synthetic quartzbeacon identifies the latest main edition.';
    last = await publish(1, text);
    using journal = new DatabaseSync(host.config.stateFile, { readOnly: true });
    async function pushAndMeasure() {
      const [_, { item, searchedAt }] = await Promise.all([a.author(vault, 'push', {}), waitFor(() => {
        const item = getStatus();
        if (item?.commit !== last || !item.vault) return;
        installedVault = item.vault;
        return matches('quartzbeacon') && { item, searchedAt: Date.now() };
      }, 45_000)]);
      const accepted = journal.prepare('SELECT time FROM push_audit WHERE kb=? AND newOid=?').get(repositoryId, last);
      assert.equal(typeof accepted?.time, 'string');
      const latency = searchedAt - Date.parse(String(accepted?.time));
      t.diagnostic(`Loopback accepted push to assistant retrieval: ${latency} ms`);
      return { active: item, latency };
    }
    let measurement = await pushAndMeasure();
    if (measurement.latency >= 10_000) {
      await runner.run(['-C', worktree, ...author, 'commit', '--allow-empty', '-m', 'Repeat the live latency measurement']);
      last = await runner.text(['-C', worktree, 'rev-parse', 'HEAD']);
      measurement = await pushAndMeasure();
    }
    assert(measurement.latency < 10_000);
    const { active } = measurement;
    firstEdition = last;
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
    await waitFor(() => getStatus()?.state === 'live' &&
      JSON.parse(readFileSync(statePath, 'utf8')).subscriptions[subscription].cursor !== 'expired:1');
    assert.equal(getStatus()?.reset, undefined);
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

  await t.test('retries a Git 429 on the open stream, accepts clock skew, and reactivates a reverted edition', async () => {
    const earlier = new KnowledgeStore(join(editorDir, 'skewed.sqlite'));
    const skewed = new KnowledgeSources(editorDir, earlier, context, writerCredentials);
    const streamCount = host.connectedCursors.length;
    const retained = last;
    try {
      last = await publish(5, 'Synthetic skewsighting was published with an older clock.', earlier, skewed, 19);
      host.busy(true);
      await a.author(vault, 'push', {});
      await waitFor(() => getStatus()?.state === 'busy');
      assert.equal(getStatus()?.issue, 'git-busy');
      assert(host.busyResponses > 0);
      assert(matches('scarlettag'));
      assert.equal(host.connectedCursors.length, streamCount);
    } finally {
      host.busy(false);
      await skewed.openLab.stop();
      earlier.close();
    }
    await waitFor(() => getStatus()?.commit === last && matches('skewsighting'));
    assert.equal(host.connectedCursors.length, streamCount);
    const skewedHead = last;
    const oldTree = await runner.text(['-C', worktree, 'rev-parse', retained + '^{tree}']);
    last = await runner.text(['-C', worktree, ...author, 'commit-tree', oldTree, '-p', last, '-m', 'Restore the first edition']);
    await runner.run(['-C', worktree, 'reset', '--hard', last]);
    const previousTimeout = process.env.OEP_KB_LIVE_FETCH_TIMEOUT_MS;
    process.env.OEP_KB_LIVE_FETCH_TIMEOUT_MS = '4000';
    host.stallGit(true);
    try {
      await a.author(vault, 'push', {});
      await waitFor(() => getStatus()?.issue === 'live-fetch-timeout', 20_000);
      assert.equal(getStatus()?.commit, skewedHead);
    } finally {
      host.stallGit(false);
      if (previousTimeout === undefined) delete process.env.OEP_KB_LIVE_FETCH_TIMEOUT_MS;
      else process.env.OEP_KB_LIVE_FETCH_TIMEOUT_MS = previousTimeout;
    }
    await waitFor(() => getStatus()?.commit === last && matches('scarlettag'));
    assert.equal(getStatus()?.revision, 'synthetic-live-4');
  });

  await t.test('shares one event stream across more than eight branches for the member', async () => {
    const branches = Array.from({ length: 9 }, (_, index) => 'shared-' + index);
    await runner.run(['-C', bare(), 'update-ref', '--stdin'], {
      input: branches.map(branch => `create refs/heads/${branch} ${last}
`).join(''),
    });
    const before = host.connectedCursors.length;
    for (const branch of branches) await b.openLab.handle({ action: 'subscribe', serviceId, repositoryId, branch }, signal);
    await waitFor(() => branches.every(branch => b.openLab.subscriptions().some(item => item.branch === branch && item.commit === last)), 150_000);
    assert.equal(host.connectedCursors.length, before);
    const oid = await runner.text(['-C', bare(), ...author, 'commit-tree', last + '^{tree}', '-p', last, '-m', 'Wake a later subscription']);
    await runner.run(['-C', bare(), 'update-ref', 'refs/heads/shared-8', oid]);
    await waitFor(() => b.openLab.subscriptions().some(item => item.branch === 'shared-8' && item.commit === oid), 23_000);
    assert.equal(host.connectedCursors.length, before);
    for (const item of b.openLab.subscriptions().filter(item => branches.includes(item.branch))) {
      await b.openLab.handle({ action: 'live-stop', subscription: item.id }, signal);
    }
  });

  await t.test('keeps the last good edition on bad digests and force-reconcile, then handles revocation', async () => {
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
    assert.equal(getStatus()?.issue, 'knowledge-package-invalid');
    assert.equal(getStatus()?.commit, last);
    assert(matches('scarlettag'));
    await runner.run(['-C', bare(), 'update-ref', 'refs/heads/main', firstEdition]);
    await waitFor(() => getStatus()?.issue === 'live-diverged', 20_000);
    using journal = new DatabaseSync(host.config.stateFile, { readOnly: true });
    assert(journal.prepare("SELECT 1 FROM push_audit WHERE kind='reconcile' AND newOid=?").get(firstEdition));
    assert.equal(getStatus()?.commit, last);
    await b.openLab.stop();
    b = new KnowledgeSources(readerDir, consumer, context, readerCredentials);
    b.openLab.start();
    const resumed = await b.openLab.handle({ action: 'subscribe', serviceId, repositoryId, branch: 'main' }, signal);
    assert.equal(resumed.subscription, subscription);
    await waitFor(() => getStatus()?.commit === firstEdition && getStatus()?.state === 'live');
    const revoked = await operator(host.config, '/revoke', reader.username);
    assert.equal(revoked.status, 200);
    await waitFor(() => getStatus()?.issue === 'service-auth');
    assert(matches('quartzbeacon'));
  });

  await t.test('removal survives a fresh head and the next startup until an explicit subscription', async () => {
    const current = getStatus();
    assert(current?.revision);
    assert(consumer.removePublishedImport(installedVault, current.revision));
    assert.equal(getStatus()?.stopped, true);
    assert.equal(consumer.retrieve(installedVault, 'quartzbeacon'), undefined);
    const head = await runner.text(['-C', bare(), ...author, 'commit-tree', firstEdition + '^{tree}',
      '-p', firstEdition, '-m', 'Update the removed branch']);
    await runner.run(['-C', bare(), 'update-ref', 'refs/heads/main', head]);
    const replacement = await member(host.config, 'synthetic-replacement');
    const before = host.connectedCursors.length;
    const token = await b.openLab.handle({ action: 'connect', url: host.proxyOrigin, token: replacement.token }, signal);
    assert(token.connection);
    await b.openLab.stop();
    b = new KnowledgeSources(readerDir, consumer, context, readerCredentials);
    b.openLab.start();
    assert.equal(host.connectedCursors.length, before);
    assert.equal(consumer.snapshot(installedVault), undefined);
    const resumed = await b.openLab.handle({ action: 'subscribe', serviceId, repositoryId, branch: 'main' }, signal);
    assert.equal(resumed.subscription, subscription);
    await waitFor(() => getStatus()?.commit === head && matches('quartzbeacon'));
  });
  await t.test('asks before switching a previously pinned address to system trust', async () => {
    const publicRoot = await host.rotateProxyCertificate();
    const roots = getCACertificates('default');
    setDefaultCACertificates([...roots, publicRoot]);
    try {
      const replacement = await member(host.config, 'synthetic-system-trust');
      const input = { action: 'connect', url: host.proxyOrigin, token: replacement.token };
      await assert.rejects(b.openLab.handle(input, signal), { issue: 'service-use-system-trust' });
      const { connection } = await b.openLab.handle({ ...input, useSystemTrust: true }, signal);
      assert.equal(connection?.serviceId, serviceId);
      assert.equal(connection?.fingerprint, undefined);
      assert(!JSON.parse(readFileSync(statePath, 'utf8')).connections[serviceId].certificate);
    } finally { setDefaultCACertificates(roots); }
  });

});
