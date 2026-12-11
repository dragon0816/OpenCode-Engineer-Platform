// Contract v2 §4 and §5 (docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md): OEP's upload and download managers against
// the synthetic Marketplace, through the real pinned-TLS transport. Chunk retries and digests, resume after a restart,
// session renewal, Range resume and digest checks. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import type { CatalogItem } from '../../apps/adapter/src/share-platform/catalog.ts';
import type { ShareConnection } from '../../apps/adapter/src/share-platform/connection.ts';
import { ShareDownloads } from '../../apps/adapter/src/share-platform/downloads.ts';
import { readFeatures } from '../../apps/adapter/src/share-platform/features.ts';
import { ShareStorage } from '../../apps/adapter/src/share-platform/storage.ts';
import { ShareTransport, portalRoutes } from '../../apps/adapter/src/share-platform/transport.ts';
import type { ExchangeOptions } from '../../apps/adapter/src/share-platform/transport.ts';
import { ShareUploads } from '../../apps/adapter/src/share-platform/uploads.ts';
import type { ShareTiming } from '../../apps/adapter/src/share-platform/uploads.ts';
import { actor, startSyntheticMarketplace, syntheticAgentPlugin, team } from '../fixtures/marketplace/synthetic-marketplace.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const timing: ShareTiming = { retryDelays: [20, 20, 20], pollFast: 20, pollFastFor: 200, pollSlow: 40, verifyLimit: 20_000,
  autoResume: 100, chunkTimeout: 15_000, idle: 10_000 };
const draft = { namespace: 'synthetic', name: 'synthetic-search', version: '1.0.0', visibility: 'team' as const, team,
  declaration: { side_effects: 'Starts a bundled synthetic program.', data_scope: 'Search terms.' } };

async function until<T>(check: () => T | undefined, what: string, timeout = 30_000) {
  const stop = Date.now() + timeout;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (Date.now() > stop) throw new Error('Timed out waiting for ' + what);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('Marketplace package uploads and downloads follow contract v2', { timeout: 180_000 }, async (t) => {
  const root = mkdtempSync(join(requireTestDataDir(), 'share-transfers-'));
  const market = await startSyntheticMarketplace(root);
  t.after(() => market.close());
  const transport = new ShareTransport();
  const endpoint = { origin: market.portal.origin, fingerprint: market.portal.pin };
  // The member signs in once; OEP's connection renews an expired session with its agent login (§4.8, §8).
  const signIn = await transport.exchange(endpoint, { method: 'POST', path: portalRoutes.password, authorization: '', timeout: 10_000,
    headers: { 'Content-Type': 'application/json' }, body: Buffer.from(JSON.stringify({ account: actor, password: market.password })) });
  let session = JSON.parse(signIn.body.toString()).session as string;
  const renew = async () => {
    const reply = await transport.exchange(endpoint, { method: 'POST', path: portalRoutes.session, authorization: 'Login ' + market.agentLogin,
      timeout: 10_000, headers: { 'Content-Type': 'application/json' }, body: Buffer.from('{}') });
    session = JSON.parse(reply.body.toString()).session;
  };
  const connection = (folder: string) => ({
    storage: new ShareStorage(folder),
    status: () => ({ portal: { origin: market.portal.origin }, member: { actor } }),
    async memberExchange(options: Omit<ExchangeOptions, 'authorization'>) {
      const first = await transport.exchange(endpoint, { ...options, authorization: 'Bearer ' + session });
      if (first.status !== 401) return first;
      await renew();
      const second = await transport.exchange(endpoint, { ...options, authorization: 'Bearer ' + session });
      if (second.status === 401) throw new HttpError(401, 'share-sign-in-required');
      return second;
    },
  }) as unknown as ShareConnection;
  const features = () => readFeatures(market.state.features);

  await t.test('uploads in chunks with their digests, resends refused chunks and continues after a restart', async () => {
    const data = join(root, 'uploads');
    mkdirSync(data);
    const bytes = syntheticAgentPlugin('1.0.0');
    const source = join(root, 'synthetic-search-1.0.0.zip');
    writeFileSync(source, bytes);
    market.faults.chunk.set(0, 'server-error');
    market.faults.chunk.set(1, 'digest');
    market.faults.offlineAfterChunk = 2;
    market.expireSession();
    const renewals = market.log.renewals;
    const first = new ShareUploads(connection(data), features, timing);
    const started = first.start({ kind: 'agent_plugin', file: source, fileName: 'synthetic-search-1.0.0.zip',
      mediaType: 'application/vnd.oep.agent-plugin+zip', draft });
    assert.equal(started.state, 'uploading');
    assert.ok(existsSync(source), 'The chosen file is copied, not moved, unless the caller says so');
    const paused = await until(() => first.list().find(entry => entry.state === 'paused'), 'a network pause');
    assert.deepEqual([paused.pause, paused.problem?.code, paused.received], ['network', 'share-upload-network', 3]);
    first.close();
    market.faults.offline = false;
    // A new OEP process: the journal and the outbox copy are all it has; the server finds the session by digest.
    const second = new ShareUploads(connection(data), features, timing);
    second.restore();
    const done = await until(() => second.list().find(entry => entry.state === 'submitted'), 'the submission');
    second.close();
    assert.equal(done.receipt?.status, 'pending');
    assert.equal(done.sentBytes, bytes.length);
    const upload = [...market.state.uploads.values()].find(entry => entry.sha256 === sha256(bytes))!;
    const statuses = (index: number) => market.log.chunks.filter(chunk => chunk.upload === upload.upload_id && chunk.index === index)
      .map(chunk => chunk.status);
    assert.equal(market.log.renewals, renewals + 1, 'An expired session is renewed once (§4.8)');
    assert.deepEqual(statuses(0), [503, 200], 'A 5xx answer is retried');
    assert.deepEqual(statuses(1), [422, 200], 'chunk_digest_mismatch sends the same chunk again');
    assert.deepEqual(statuses(2), [200], 'A chunk stored before the restart is not sent again');
    assert.deepEqual(statuses(3), [200]);
    assert.equal(upload.state, 'submitted');
    const body = market.log.submitPackage.at(-1)!;
    assert.deepEqual(body.package, { upload_id: upload.upload_id, media_type: 'application/vnd.oep.agent-plugin+zip',
      sha256: sha256(bytes), size: bytes.length });
    assert.deepEqual(readdirSync(join(data, 'share-platform', 'outbox')), [], 'The outbox copy is deleted once submitted');
    market.approve(market.state.submissions.at(-1)!.submission_id);
  });

  await t.test('a package already submitted with the same digest counts as submitted; another digest is refused', async () => {
    const data = join(root, 'again');
    mkdirSync(data);
    const uploads = new ShareUploads(connection(data), features, timing);
    const same = join(root, 'same.zip');
    writeFileSync(same, market.state.submissions.at(-1)!.bytes);
    uploads.start({ kind: 'agent_plugin', file: same, fileName: 'same.zip', mediaType: 'application/vnd.oep.agent-plugin+zip', draft });
    const repeated = await until(() => uploads.list().find(entry => entry.state === 'submitted'), 'the repeated submission');
    assert.equal(repeated.alreadySubmitted, true);
    const other = join(root, 'other.zip');
    writeFileSync(other, syntheticAgentPlugin('1.0.0', 1024 * 1024));
    uploads.start({ kind: 'agent_plugin', file: other, fileName: 'other.zip', mediaType: 'application/vnd.oep.agent-plugin+zip', draft });
    const refused = await until(() => uploads.list().find(entry => entry.state === 'refused'), 'the refusal');
    uploads.close();
    assert.deepEqual(refused.problem, { code: 'share-upload-version-exists', params: { version: '1.0.0' } });
  });

  const published = market.state.submissions.find(entry => entry.status === 'approved')!;
  market.state.selections.set(published.identity.name, { asset: published.identity, kind: 'agent_plugin' });
  const item = { asset: published.identity, kind: 'agent_plugin', sha256: published.sha256, size: published.bytes.length } as CatalogItem;

  await t.test('downloads resume with Range after a cut and after a restart, then verify the catalog digest', async () => {
    const data = join(root, 'downloads');
    mkdirSync(data);
    const downloads = new ShareDownloads(connection(data), timing);
    market.faults.cutDownloadAfter = 700_000;
    let from = market.log.ranges.length;
    const file = await downloads.fetch(item, 512 * 1024 * 1024);
    assert.deepEqual(market.log.ranges.slice(from), [undefined, 'bytes=700000-']);
    assert.deepEqual(readFileSync(file), published.bytes);

    // No retries left: the part stays, and the next OEP process continues it.
    const once = new ShareDownloads(connection(data), { ...timing, retryDelays: [] });
    market.faults.cutDownloadAfter = 1_500_000;
    from = market.log.ranges.length;
    await assert.rejects(once.fetch(item, 512 * 1024 * 1024), (error: HttpError) => error.detail.code === 'share-download-network');
    const part = join(data, 'share-platform', 'downloads', item.sha256 + '.part');
    assert.equal(readFileSync(part).length, 1_500_000);
    const resumed = await new ShareDownloads(connection(data), timing).fetch(item, 512 * 1024 * 1024);
    assert.deepEqual(market.log.ranges.slice(from), [undefined, 'bytes=1500000-']);
    assert.deepEqual(readFileSync(resumed), published.bytes);
  });

  await t.test('a changed byte, a link for another digest or a too-small limit never yields a file', async () => {
    const data = join(root, 'refused');
    mkdirSync(data);
    const downloads = new ShareDownloads(connection(data), timing);
    const folder = join(data, 'share-platform', 'downloads');
    market.faults.tamperDownload = true;
    await assert.rejects(downloads.fetch(item, 512 * 1024 * 1024), (error: HttpError) => error.detail.code === 'share-hash-mismatch');
    assert.deepEqual(readdirSync(folder), [], 'A part that fails verification is deleted');
    market.faults.linkSha = 'e'.repeat(64);
    const gets = market.log.ranges.length;
    await assert.rejects(downloads.fetch(item, 512 * 1024 * 1024), (error: HttpError) => error.detail.code === 'share-hash-mismatch');
    assert.equal(market.log.ranges.length, gets, 'Nothing is downloaded for a link that names another package');
    market.faults.linkSha = undefined;
    await assert.rejects(downloads.fetch(item, 1024), (error: HttpError) => error.detail.code === 'share-upload-too-large');
  });

  await t.test('start-up removes parts older than 24 hours and verified files left by an earlier run', async () => {
    const data = join(root, 'cleanup');
    mkdirSync(data);
    const downloads = new ShareDownloads(connection(data), timing);
    const folder = new ShareStorage(data).folder('downloads');
    const old = join(folder, 'a'.repeat(64) + '.part');
    const fresh = join(folder, 'b'.repeat(64) + '.part');
    const verified = join(folder, 'c'.repeat(64) + '.1-1.verified');
    for (const file of [old, fresh, verified]) writeFileSync(file, 'synthetic');
    const dayAgo = (Date.now() - 25 * 3_600_000) / 1000;
    utimesSync(old, dayAgo, dayAgo);
    downloads.cleanup();
    assert.deepEqual(readdirSync(folder), ['b'.repeat(64) + '.part']);
  });
});
