import assert from 'node:assert/strict';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { unzipSync } from 'fflate';
import { GitRunner, type GitCredential } from '../../apps/adapter/src/knowledge-git/git.ts';
import { SourceError } from '../../apps/adapter/src/knowledge-sources/folder.ts';
import { SourceGit } from '../../apps/adapter/src/knowledge-sources/git.ts';
import { discover, OpenLabClient } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { KnowledgeSources, sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import { State } from '../../apps/kb-server/src/state.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { writePortable } from '../../packages/knowledge/src/portable.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
import { operator } from '../fixtures/knowledge/kb-server.ts';
import { hostedKnowledge, liveMetadataService, member, memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const title = 'Synthetic live knowledge base';
const signal = new AbortController().signal;
const context = { secret: () => false, domains: () => [] };
const build = () => ({}) as ReturnType<Parameters<KnowledgeSources['create']>[1]>;
const realTimeout = globalThis.setTimeout;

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

test('live import prunes hundreds of expired blobs with 50,000 unrelated passages', t => {
  const store = new KnowledgeStore(join(mkdtempSync(join(requireTestDataDir(), 'live-gc-')), 'knowledge.sqlite'));
  t.after(() => store.close());
  const unrelated = gitSnapshot();
  unrelated.passages = Array.from({ length: 50_000 }, (_, i) => ({ ...unrelated.passages[0], id: `unrelated-${i}`,
    locator: `unrelated.txt#L${i + 1}` }));
  store.import(unrelated, Buffer.from('Synthetic unrelated evidence'));
  const source = randomUUID();
  const editions = Array.from({ length: 4 }, (_, edition) => {
    const snapshot = gitSnapshot(`gc-${edition}`);
    snapshot.passages = Array.from({ length: 600 }, (_, i) => {
      const text = `Synthetic evidence ${edition} ${i}`;
      return { ...snapshot.passages[0], id: `evidence-${i}`, locator: `evidence.txt#L${i + 1}`, text, sha256: sha256(text) };
    });
    return writePortable(snapshot, { classification: 'unclassified' });
  });
  for (const bytes of editions.slice(0, 3)) store.importLiveSourceEdition(bytes, source, JSON.stringify({ sourceId: source }));
  const start = performance.now();
  store.importLiveSourceEdition(editions[3], source, JSON.stringify({ sourceId: source }));
  const elapsed = Math.round(performance.now() - start);
  t.diagnostic(`Live import with unrelated data and GC: ${elapsed} ms`);
  assert(elapsed < 2500, `Live import blocked for ${elapsed} ms`);
});

test('live GC preserves workflow attachments that share an expired passage hash', t => {
  const path = join(mkdtempSync(join(requireTestDataDir(), 'live-workflow-')), 'knowledge.sqlite');
  const store = new KnowledgeStore(path);
  t.after(() => store.close());
  const vault = { id: 'synthetic-workflow', title: 'Synthetic notes', type: 'meeting-note' };
  const id = sha256('synthetic-note');
  const attachment = Buffer.from('Synthetic attachment fixture');
  store.upsertWorkflowCard({ vault, id, operation: 'synthetic-create', fields: {}, confidence: {}, provenance: {},
    raw: { text: 'Synthetic note', metadata: {}, photos: [{ bytes: attachment, mime: 'image/png', ocr: null }] } }, () => {});
  const source = randomUUID();
  for (let i = 0; i < 4; i++) {
    const snapshot = gitSnapshot(`attachment-${i}`);
    if (i === 0) Object.assign(snapshot.passages[0], { text: attachment.toString(), sha256: sha256(attachment) });
    store.importLiveSourceEdition(writePortable(snapshot, { classification: 'unclassified' }), source, JSON.stringify({ sourceId: source }));
  }
  assert.deepEqual(Buffer.from(unzipSync(store.workflowCardSource(vault.id, id)!)['photo-1.png']), attachment);
});

test('30 live subscriptions share KB metadata and honor the member quota and Retry-After', { timeout: 40_000 }, async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'live-quota-'));
  const names = Array.from({ length: 30 }, (_, i) => `branch-${i}`);
  const host = await liveMetadataService(join(root, 'service'), new Map(names.map(name => [name, 'a'.repeat(40)])));
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const sources = new KnowledgeSources(root, store, context, memoryCredentials());
  t.after(async () => { await sources.openLab.stop(); await host.close(); store.close(); });
  t.mock.method(SourceGit.prototype, 'follow', async () => undefined);
  const metadataStarts: number[] = [];
  for (const method of ['get', 'branches'] as const) {
    const read: (this: OpenLabClient, id: string, signal: AbortSignal) => Promise<unknown> = OpenLabClient.prototype[method];
    t.mock.method(OpenLabClient.prototype, method, function (this: OpenLabClient, id: string, signal: AbortSignal) {
      metadataStarts.push(Date.now());
      return read.call(this, id, signal);
    });
  }
  await sources.openLab.handle({ action: 'connect', url: host.origin, token: host.token, fingerprint: host.fingerprint }, signal);
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() });
  const branchReads = () => host.requests.filter(row => row.path.endsWith('/branches'));
  const subscriptionInput = { action: 'subscribe', serviceId: host.serviceId, repositoryId: host.repositoryId };
  async function advance(ms: number, until = () => false, step = 250) {
    for (let elapsed = 0; elapsed < ms && !until(); elapsed += step) {
      t.mock.timers.tick(Math.min(step, ms - elapsed));
      await new Promise<void>(resolve => realTimeout(resolve, 5));
    }
  }

  sources.openLab.start();
  const results = Promise.allSettled(names.map(branch => sources.openLab.handle({ ...subscriptionInput, branch }, signal)));
  const allLive = () => sources.openLab.subscriptions().filter(item => item.state === 'live').length === names.length;
  await advance(60_000, allLive);
  assert((await results).every(result => result.status === 'fulfilled'));
  assert(allLive());
  assert(branchReads().length <= 2);
  assert(metadataStarts[1] - metadataStarts[0] >= 1250);

  const previousReads = branchReads().length;
  await advance(245_000, undefined, 1000);
  assert.equal(branchReads().length - previousReads, 2);
  assert.equal(host.requests.filter(row => row.path.endsWith(host.repositoryId)).length, 1);
  assert.equal(host.requests.filter(row => row.status === 429).length, 0);
  assert(allLive());

  host.rateLimitNextBranchRead();
  host.push(names[0], 'b'.repeat(40));
  const firstBusy = () => sources.openLab.subscriptions().some(item => item.branch === names[0] && item.issue === 'service-busy');
  await advance(15_000, firstBusy);
  assert(firstBusy());
  const limited = branchReads().at(-1)!;
  assert.equal(limited.status, 429);
  const recorded = host.requests.length;
  host.push(names[1], 'b'.repeat(40));
  const beforeRetry = limited.at + 59_000 - Date.now();
  assert(beforeRetry > 0);
  await advance(beforeRetry, undefined, 1000);
  assert.equal(host.requests.length, recorded);
  assert(firstBusy());
  await advance(20_000, allLive);
  assert(allLive(), JSON.stringify({ after429: Date.now() - limited.at, requests: host.requests.slice(recorded),
    remaining: sources.openLab.subscriptions().filter(item => item.state !== 'live').map(({ branch, state, issue }) => ({ branch, state, issue })) }));
  assert(host.requests[recorded].at >= limited.at + 60_000);
  t.diagnostic(`${host.requests.length} authenticated metadata requests, including one injected 429, over ${Math.round((Date.now() - host.requests[0].at) / 1000)} simulated seconds`);
});

test('subscription rechecks a cached branch list when a new branch is missing', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'live-branch-'));
  const head = 'a'.repeat(40);
  const branches = new Map([['main', head]]);
  const host = await liveMetadataService(join(root, 'service'), branches);
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const sources = new KnowledgeSources(root, store, context, memoryCredentials());
  t.after(async () => { await sources.openLab.stop(); await host.close(); store.close(); });
  await sources.openLab.handle({ action: 'connect', url: host.origin, token: host.token, fingerprint: host.fingerprint }, signal);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const input = { action: 'subscribe', serviceId: host.serviceId, repositoryId: host.repositoryId };
  await sources.openLab.handle({ ...input, branch: 'main' }, signal);
  branches.set('new-branch', head);
  const result = await sources.openLab.handle({ ...input, branch: 'new-branch' }, signal);
  assert(result.subscription);
  assert.equal(host.requests.filter(row => row.path.endsWith('/branches')).length, 2);
});

test('resubscribing anchors ancestry at the chosen head even when its import fails', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'live-restart-'));
  const original = 'a'.repeat(40);
  const rewind = 'b'.repeat(40);
  const later = 'c'.repeat(40);
  const host = await liveMetadataService(join(root, 'service'), new Map([['main', original]]));
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const credentials = memoryCredentials();
  let sources = new KnowledgeSources(root, store, context, credentials);
  t.after(async () => { await sources.openLab.stop(); await host.close(); store.close(); });
  const snapshot = gitSnapshot('synthetic-original');
  const portable = writePortable(snapshot, { classification: 'unclassified' });
  let laterBase: string | undefined;
  t.mock.method(SourceGit.prototype, 'follow', async (_remote: string, _branch: string, previous: string | undefined, head: string) => {
    if (head === later) laterBase = previous;
    if (previous) throw new SourceError('live-diverged');
    if (head === rewind) throw new SourceError('invalid-folder');
    return { snapshot, portable };
  });
  await sources.openLab.handle({ action: 'connect', url: host.origin, token: host.token, fingerprint: host.fingerprint }, signal);
  const subscribe = () => sources.openLab.handle({ action: 'subscribe', serviceId: host.serviceId, repositoryId: host.repositoryId, branch: 'main' }, signal);
  const current = () => sources.openLab.subscriptions()[0];
  sources.openLab.start();
  await subscribe();
  await waitFor(() => current()?.commit === original);
  host.push('main', rewind);
  await waitFor(() => current()?.issue === 'live-diverged');
  await subscribe();
  await waitFor(() => current()?.issue === 'knowledge-package-invalid');
  assert.equal(current()?.commit, original);
  await sources.openLab.stop();
  host.push('main', later);
  sources = new KnowledgeSources(root, store, context, credentials);
  sources.openLab.start();
  await waitFor(() => current()?.issue === 'live-diverged' || current()?.commit === later);
  assert.equal(laterBase, rewind);
  assert.equal(current()?.issue, 'live-diverged');
  assert.equal(current()?.commit, original);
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
  let measuredCommit = '';
  const phases: { event?: number; fetch?: number; imported?: number; searchable?: number } = {};
  const events = OpenLabClient.prototype.events;
  t.mock.method(OpenLabClient.prototype, 'events', async function* (this: OpenLabClient, ...args: Parameters<typeof events>) {
    for await (const event of events.apply(this, args)) {
      if (measuredCommit && event.kind === 'push' && event.target.kb === repositoryId && event.target.branch === 'main') phases.event ??= Date.now();
      yield event;
    }
  });
  const git = SourceGit.prototype as unknown as {
    fetch(remote: string, branch: string, credential?: GitCredential, timeoutMs?: number): Promise<string>;
  };
  const fetchHead = git.fetch;
  t.mock.method(git, 'fetch', async function (this: typeof git, ...args: Parameters<typeof fetchHead>) {
    const commit = await fetchHead.apply(this, args);
    if (measuredCommit && measuredCommit === commit) phases.fetch ??= Date.now();
    return commit;
  });
  const importEdition = consumer.importLiveSourceEdition.bind(consumer);
  t.mock.method(consumer, 'importLiveSourceEdition', (...args: Parameters<typeof importEdition>) => {
    const result = importEdition(...args);
    if (measuredCommit && measuredCommit === JSON.parse(args[2]).commit) phases.imported ??= Date.now();
    return result;
  });

  async function signIn(sources: KnowledgeSources, url: string, token: string) {
    const result = await sources.openLab.handle({ action: 'connect', url, token }, signal).catch(sourceFailure);
    assert.deepEqual(result, { issue: 'service-trust', fingerprint: host.fingerprint, origin: new URL(url).origin });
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

  await t.test('uses a hardened push and activates the first searchable edition within ten seconds', async t => {
    const text = 'Synthetic quartzbeacon identifies the latest main edition.';
    last = await publish(1, text);
    measuredCommit = last;
    using journal = new DatabaseSync(host.config.stateFile, { readOnly: true });
    const accepted = journal.prepare("SELECT time FROM push_audit WHERE kb=? AND branch='main' AND newOid=? AND kind='push'");
    let active: ReturnType<typeof getStatus>;
    let acceptedAt = NaN;
    const pushStarted = Date.now();
    async function findSearchable() {
      // The acceptance journal starts the latency budget after the server's receive hook.
      const row = await waitFor(() => accepted.get(repositoryId, last), 180_000);
      acceptedAt = Date.parse(String(row.time));
      return waitFor(() => {
        const item = getStatus();
        if (item?.commit !== last || !item.vault) return;
        installedVault = item.vault;
        if (!matches('quartzbeacon')) return;
        phases.searchable = Date.now();
        return item;
      }, 45_000);
    }
    try {
      const [, item] = await Promise.all([a.author(vault, 'push', {}), findSearchable()]);
      active = item;
    } finally {
      const elapsed = (start?: number, end?: number) => start !== undefined && Number.isFinite(start) && end !== undefined ? `${end - start} ms` : 'unobserved';
      t.diagnostic(`Accepted → event ${elapsed(acceptedAt, phases.event)}, event → fetch ${elapsed(phases.event, phases.fetch)}, ` +
        `fetch → import ${elapsed(phases.fetch, phases.imported)}, import → searchable ${elapsed(phases.imported, phases.searchable)}, ` +
        `total ${elapsed(acceptedAt, phases.searchable)} (pre-acceptance ${elapsed(pushStarted, acceptedAt)})`);
      measuredCommit = '';
    }
    firstEdition = last;
    assert(phases.event && phases.fetch && phases.imported && phases.searchable);
    assert(acceptedAt <= phases.event && phases.event <= phases.fetch && phases.fetch <= phases.imported && phases.imported <= phases.searchable);
    assert(phases.searchable - acceptedAt < 10_000);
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

  await t.test('keeps the last good edition on bad digests and force-reconcile, then handles revocation', async t => {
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
    using journal = new DatabaseSync(host.config.stateFile, { readOnly: true });
    const reconciled = journal.prepare("SELECT 1 FROM push_audit WHERE kb=? AND branch='main' AND kind='reconcile' AND newOid=?");
    const reconcile = t.mock.method(State.prototype, 'reconcile', () => {});
    try {
      await runner.run(['-C', bare(), 'update-ref', 'refs/heads/main', firstEdition]);
      b.openLab.pause();
      b.openLab.start();
      await waitFor(() => getStatus()?.issue === 'live-diverged', 20_000);
      assert.equal(reconciled.get(repositoryId, firstEdition), undefined);
    } finally { reconcile.mock.restore(); }
    await waitFor(() => reconciled.get(repositoryId, firstEdition), 20_000);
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
      const certificate = new X509Certificate(publicRoot);
      const offer = { issue: 'service-use-system-trust', issuer: certificate.issuer, fingerprint: certificate.fingerprint256,
        origin: new URL(host.proxyOrigin).origin };
      assert.deepEqual(await b.openLab.handle(input, signal).catch(sourceFailure), offer);
      assert.deepEqual(await b.openLab.handle({ ...input, useSystemTrust: true, fingerprint: 'unverified' }, signal).catch(sourceFailure), offer);
      const { connection } = await b.openLab.handle({ ...input, useSystemTrust: true, fingerprint: offer.fingerprint }, signal);
      assert.equal(connection?.serviceId, serviceId);
      assert.equal(connection?.fingerprint, undefined);
      assert(!JSON.parse(readFileSync(statePath, 'utf8')).connections[serviceId].certificate);
    } finally { setDefaultCACertificates(roots); }
  });

});
