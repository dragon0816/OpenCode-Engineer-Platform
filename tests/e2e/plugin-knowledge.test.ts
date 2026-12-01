import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { knowledgeEditionActivated, verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const vault = 'synthetic-dashboard';
const title = 'Synthetic dashboard';
const worker = sampleID + '.worker';
const activation = { type: knowledgeEditionActivated, description: { en: 'Edition active', 'zh-TW': '版本已啟用' },
  importance: 'normal', handler: { kind: 'owner' } };
const workerSource = readFileSync(new URL('../fixtures/plugins/dashboard-worker.py', import.meta.url));
const dashboardPlugin = (options: Parameters<typeof samplePlugin>[0]) => samplePlugin({ range: '>=1.0.37 <2.0.0', ...options });
const editionId = (base: string, revision: string) => sha256(base + '\0' + revision);

async function fixture(t: TestContext, options?: Parameters<typeof startAdapter>[9], redact = (text: string) => text) {
  const root = dataDirectory();
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  let close: (() => Promise<void>) | undefined;
  t.after(async () => { try { await close?.(); } finally { store.close(); } });
  const runtime = { root, version: '1.0.37', alias: 'synthetic', aliases: ['synthetic'], builtInAliases: ['synthetic'],
    aliasHealth: () => [], redact, knowledge: { reviewStore: store },
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { ...options, version: '1.0.37' });
  // The adapter detaches its edition observer before closing the knowledge store.
  close = app.close;
  const api = await webAPI(app.pairURL());
  const json = async (response: Response, expected = 200) => {
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  };
  const install = async (archive: Buffer) => {
    const preview = await json(await api.bytes('/api/plugins/preview', 'synthetic.oepplugin', Uint8Array.from(archive)));
    await json(await api.post('/api/plugins/install', { token: preview.token }));
    const { manifest: { id }, digest } = verifyPackage(archive);
    const page = await json(await api.get('/api/plugins/' + id + '/pages/' + id + '.page/' + digest));
    return { preview, call: async (method: string, params = {}, status = 200) =>
      json(await api.post('/api/plugins/' + id + '/runtime', { method, params }, undefined, { 'X-OEP-Plugin': page.token }), status),
      mailbox: async () => json(await api.get('/api/plugins/' + id + '/mailbox')) };
  };
  const review = async (action: string, id: string) => json(await api.post('/api/knowledge/reviews', { action, id, edit: 0 }));
  const publish = async (action = 'use-locally', id = 'synthetic-review', base = vault, evidence = 'The synthetic field is amber.') => {
    const schema = store.installReviewSchema(base, 'synthetic.schema', '1', ['setting']).sha256;
    store.stage(id, { vault: { id: base, kind: 'bi', title }, schema,
      sources: [{ id: 'source', ref: 'synthetic-source.md', original: evidence, markdown: evidence }],
      cards: [1, 2].map(number => ({ id: 'card-' + number, key: 'card-' + number, type: 'record', title: 'Record ' + number,
        version: '1', fields: { setting: evidence } })), relationships: [],
      evidence: [1, 2].map(number => ({ cardId: 'card-' + number, field: 'setting', sourceId: 'source', start: 0, end: evidence.length })) });
    await review('approve', id);
    return review(action, id);
  };
  return { api, install, publish, review, store, json };
}

test('enqueues metadata only when local, offline and published editions become active', async t => {
  const host = await fixture(t);
  const subscriber = await host.install(dashboardPlugin({ events: [activation] }));
  const noSubscription = await host.install(dashboardPlugin({ namespace: 'oep.synthetic-other' }));
  const local = await host.publish();
  const { events: [first] } = await subscriber.mailbox();
  assert.equal(first.event.type, knowledgeEditionActivated);
  assert.deepEqual(first.payload, { knowledgeBaseId: vault, name: title, type: 'bi', editionId: editionId(vault, local.revision),
    kind: 'local', createdAt: host.store.snapshot(vault)!.publication.publishedAt, cardCount: 2 });
  await host.review('use-locally', 'synthetic-review');
  const file = Buffer.from(await (await host.api.post('/api/knowledge/reviews/export', { id: 'synthetic-review' })).arrayBuffer());
  const install = () => host.api.bytes('/api/capabilities/knowledge/portable', 'synthetic-edition.oepkb', Uint8Array.from(file));
  const [imported] = await host.json(await install());
  await host.json(await install());
  const afterImport = await subscriber.mailbox();
  assert.equal(afterImport.events.length, 2);
  assert.deepEqual(afterImport.events[0].payload, { ...first.payload, knowledgeBaseId: imported.id,
    editionId: editionId(imported.id, local.revision), kind: 'imported' });
  assert.equal((await noSubscription.call('knowledge.editions.list', {}, 403)).errorDetail.code, 'plugin-runtime-forbidden');
  assert.equal((await host.api.get('/api/plugins/oep.synthetic-other/mailbox')).status, 404);
  await host.review('publish', 'synthetic-review');
  const afterPublish = await subscriber.mailbox();
  assert.equal(afterPublish.events.length, 3);
  assert.deepEqual(afterPublish.events[0].payload, { ...first.payload, kind: 'published' });
  const wikiSchema = host.store.installReviewSchema('synthetic-wiki', 'synthetic.article', '1', ['body']).sha256;
  const article = 'Synthetic article text.';
  host.store.stage('synthetic-wiki-review', { vault: { id: 'synthetic-wiki', kind: 'wiki', title: 'Synthetic article' }, schema: wikiSchema,
    cards: [], relationships: [], sources: [{ id: 'article', ref: 'article.md', original: article, markdown: article }],
    evidence: [{ sourceId: 'article', start: 0, end: article.length }] });
  await host.review('approve', 'synthetic-wiki-review');
  await host.review('use-locally', 'synthetic-wiki-review');
  const { events: [wiki] } = await subscriber.mailbox();
  assert.equal(wiki.payload.type, 'rag');
  assert.equal(wiki.payload.cardCount, 0);
});

test('lists scoped active editions and pages their cards through the paired page RPC', async t => {
  const host = await fixture(t, undefined, text => text.includes('synthetic-redaction-marker') ? '[redacted]' : text);
  const plugin = await host.install(dashboardPlugin({ permissions: { operations: ['knowledge.read'], knowledgeBases: ['synthetic-dash*'] } }));
  const noPermission = await host.install(dashboardPlugin({ namespace: 'oep.synthetic-other' }));
  const active = await host.publish();
  const hidden = await host.publish('publish', 'synthetic-other-review', 'synthetic-other');
  const params = { editionId: editionId(vault, active.revision), limit: 1 };
  const { editions } = await plugin.call('knowledge.editions.list');
  assert.deepEqual(editions.map(({ knowledgeBaseId }: { knowledgeBaseId: string }) => knowledgeBaseId), [vault]);
  assert.equal(editions[0].kind, 'local');
  await noPermission.call('knowledge.cards.list', params, 403);
  await plugin.call('knowledge.cards.list', { editionId: editionId('synthetic-other', hidden.revision) }, 403);
  await plugin.call('knowledge.cards.list', { ...params, limit: 501 }, 400);
  const first = await plugin.call('knowledge.cards.list', params);
  assert.equal(typeof first.nextCursor, 'string');
  assert.deepEqual(first.cards[0], { id: 'card-1', key: 'card-1', type: 'record', title: 'Record 1', version: '1',
    schema: { id: 'synthetic.schema', version: '1' }, fields: { setting: 'The synthetic field is amber.' },
    citations: host.store.snapshot(vault)!.passages.filter(passage => passage.cardId === 'card-1')
      .map(({ id, sourceId, locator, sha256 }) => ({ id, sourceId, locator, sha256 })),
    sources: host.store.snapshot(vault)!.sources, reviewStatus: 'approved', dates: { editionCreatedAt: editions[0].createdAt } });
  const second = await plugin.call('knowledge.cards.list', { ...params, cursor: first.nextCursor });
  assert.equal(second.nextCursor, null);
  assert.equal(second.cards[0].id, 'card-2');
  await host.review('rollback', 'synthetic-review');
  assert.deepEqual(await plugin.call('knowledge.editions.list'), { editions: [] });
  await plugin.call('knowledge.cards.list', params, 403);
  const redacted = await host.publish('publish', 'synthetic-redaction-review', vault, 'Contains synthetic-redaction-marker.');
  const readRedacted = await plugin.call('knowledge.cards.list', { ...params, editionId: editionId(vault, redacted.revision) });
  assert.deepEqual(readRedacted.cards[0].fields, { setting: '[redacted]' });
  await plugin.call('knowledge.cards.list', { editionId: editionId(vault, redacted.revision), cursor: first.nextCursor }, 400);
});

test('allows a declared page to edit only its own non-secret settings JSON', async t => {
  const host = await fixture(t);
  const plugin = await host.install(dashboardPlugin({ runtime: true, settings: true }));
  const other = await host.install(dashboardPlugin({ namespace: 'oep.synthetic-other', runtime: true }));
  assert.deepEqual(await plugin.call('settings.read'), { settings: {} });
  await other.call('settings.read', {}, 403);
  await other.call('settings.write', { settings: {} }, 403);
  const settings = { project: 'synthetic', deployment: { enabled: true }, credentialName: 'synthetic-deploy' };
  assert.deepEqual(await plugin.call('settings.write', { settings }), { settings });
  await plugin.call('settings.write', { settings: [] }, 400);
  await plugin.call('settings.write', { settings: { token: 'synthetic-unlisted' } }, 400);
  assert.deepEqual(await plugin.call('settings.read'), { settings });
  const { base64 } = await plugin.call('data.read', { path: 'settings.json' });
  assert.deepEqual(JSON.parse(Buffer.from(base64, 'base64').toString()), settings);
});

test('injects only declared credentials into workers and brokers only declared HTTPS hosts', { timeout: 150_000 }, async t => {
  const secret = randomUUID();
  const read: string[][] = [];
  const pins: string[] = [];
  const sent: { url: string; authorized: boolean; body?: string }[] = [];
  type Network = NonNullable<NonNullable<Parameters<typeof startAdapter>[9]>['pluginNetwork']>;
  const network: Network = {
    pin: async (host, allowLocal) => {
      assert.equal(allowLocal, false);
      pins.push(host);
      return '192.0.2.10';
    },
    request: ((url: URL, options: { headers: Record<string, string> }, listener: (response: unknown) => void) => Object.assign(new EventEmitter(), {
      end(body?: Buffer) {
        const redirect = url.pathname === '/redirect';
        sent.push({ url: url.href, authorized: options.headers.authorization === 'Bearer ' + secret, body: body?.toString() });
        listener(Object.assign(Readable.from([Buffer.from('synthetic receipt')]), { statusCode: redirect ? 302 : 201,
          headers: redirect ? { location: 'https://undeclared.example.invalid/' } : { 'content-type': 'text/plain' } }));
      },
    })) as unknown as Network['request'],
  };
  const host = await fixture(t, { pluginNetwork: network, pluginCredentials: names => {
    read.push(names);
    return { 'synthetic-deploy': secret, 'synthetic-other': 'synthetic-unlisted' };
  } });
  const plugin = await host.install(dashboardPlugin({ workerSource, runtime: true,
    permissions: { operations: ['knowledge.read', 'credentials.use'], credentialNames: ['synthetic-deploy'],
      outboundHosts: ['deploy.example.invalid'] }, events: [{ ...activation, handler: { kind: 'worker', worker } }] }));
  const noPermission = await host.install(dashboardPlugin({ namespace: 'oep.synthetic-other', workerSource }));
  assert.equal(JSON.stringify(plugin.preview).includes(secret), false);
  await plugin.call('network.request', { url: 'https://deploy.example.invalid/update' }, 403);
  await plugin.call('credentials.read', { name: 'synthetic-deploy' }, 403);
  assert.deepEqual(read, []);
  await host.publish();
  const event = await until(async () => (await plugin.mailbox()).events.find((row: { state: string }) =>
    row.state === 'handled' || row.state === 'failed'), 45_000);
  assert.equal(event.state, 'handled', JSON.stringify({ event, read, pins, sent }));
  const pending = host.store.reviews().find(({ status }) => status === 'pending');
  assert.ok(pending);
  assert.ok(String(pending.draft).includes('knowledge-edition:' + event.payload.editionId));
  assert.deepEqual(read, [['synthetic-deploy']]);
  assert.deepEqual(sent, [
    { url: 'https://deploy.example.invalid/redirect', authorized: false, body: undefined },
    { url: 'https://deploy.example.invalid/update', authorized: true, body: 'synthetic dashboard bytes' },
  ]);
  const run = async (view: typeof plugin, id: string, input = {}) => {
    const started = await view.call('jobs.start', { worker: id, input });
    return until(async () => {
      const result = await view.call('jobs.status', { id: started.id });
      return result.state === 'starting' || result.state === 'running' ? undefined : result;
    }, 45_000);
  };
  const update = await run(plugin, worker);
  assert.equal(update.state, 'succeeded', JSON.stringify(update));
  assert.deepEqual(update.result, { card: 'card-1', nextCursor: (await plugin.call('knowledge.cards.list', {
    editionId: (await plugin.call('knowledge.editions.list')).editions[0].editionId, limit: 1,
  })).nextCursor, echo: '[redacted]', wrapped: '[redacted]' });
  const noCredential = await run(noPermission, 'oep.synthetic-other.worker', { checkEnvironment: true });
  assert.equal(noCredential.state, 'succeeded', JSON.stringify(noCredential));
  assert.deepEqual(noCredential.result, { credentials: [] });
  assert.deepEqual(read, [['synthetic-deploy'], ['synthetic-deploy']]);
  assert.deepEqual(pins, Array(4).fill('deploy.example.invalid'));
  const file = Buffer.from(await (await host.api.post('/api/knowledge/reviews/export', { id: 'synthetic-review' })).arrayBuffer());
  await host.json(await host.api.bytes('/api/capabilities/knowledge/portable', 'synthetic-offline.oepkb', Uint8Array.from(file)));
  const imported = await until(async () => (await plugin.mailbox()).events.find((row: { state: string; payload: { kind: string } }) =>
    row.payload.kind === 'imported' && ['handled', 'failed'].includes(row.state)), 45_000);
  assert.equal(imported.state, 'handled', JSON.stringify(imported));
  assert.deepEqual(pins, Array(6).fill('deploy.example.invalid'));
});
