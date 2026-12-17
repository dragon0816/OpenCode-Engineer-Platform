// The knowledge service for Application repositories (design KNOWLEDGE_PIPELINE_APP §3.5, §6.2 `repo.service`,
// `repo.serviceList`, `repo.clone`, `repo.remote`) against a local test KB server: the pinned Gitea, a TLS proxy hop and a
// synthetic Marketplace on loopback. Synthetic data only, in temporary folders.
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { certificate } from '../../apps/kb-server/src/certificate.ts';
import { loadConfig } from '../../apps/kb-server/src/config.ts';
import { marketplaceMemberName } from '../../apps/kb-server/src/marketplace.ts';
import { downloadGitea } from '../../apps/kb-server/src/pin.ts';
import { ServiceConnection } from '../../apps/adapter/src/knowledge-service/connection.ts';
import { ServiceRepositories } from '../../apps/adapter/src/knowledge-service/repos.ts';
import { OpenLabClient } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import { JobOutputs } from '../../apps/adapter/src/plugins/job-staging.ts';
import { AppRepositories } from '../../apps/adapter/src/plugins/repositories.ts';
import { PluginRuntime } from '../../apps/adapter/src/plugins/runtime.ts';
import { PluginError } from '../../apps/adapter/src/plugins/zip.ts';
import { syntheticMarketplace } from '../fixtures/knowledge/marketplace.ts';
import { hostedKnowledge, member, memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const actor = 'Synthetic_Curator';
const first = 'example.knowledge';
const second = 'example.second';
const signal = () => AbortSignal.timeout(120_000);
type Result = Record<string, unknown>;
const refused = (code: string, params?: Record<string, unknown>) => (error: unknown) => {
  assert.ok(error instanceof PluginError, String(error));
  assert.equal(error.code, code, JSON.stringify(error.params));
  if (params) assert.deepEqual(error.params, params);
  return true;
};

async function setup(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-service-repos-'));
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  await downloadGitea(binary);
  const marketTls = await certificate(loadConfig({ OEP_KB_ROOT: join(root, 'marketplace-tls'), OEP_KB_GITEA: binary }));
  const market = await syntheticMarketplace(marketTls);
  t.after(() => market.close());
  market.account(actor, 'synthetic-password');
  const host = await hostedKnowledge(root, { OEP_KB_MARKETPLACE_ORIGIN: market.origin,
    OEP_KB_MARKETPLACE_FINGERPRINT: new X509Certificate(marketTls.cert).fingerprint256 });
  t.after(() => host.close());
  const data = join(root, 'oep');
  mkdirSync(data);
  const credentials = memoryCredentials();
  const connection = new ServiceConnection(join(data, 'knowledge-service'), credentials, sourceFailure);
  connection.useMarketplace(async audience => ({ ticket: market.ticket(actor, audience), actor }));
  t.after(() => connection.close());
  const repositories = new AppRepositories(data);
  const service = new ServiceRepositories(connection, repositories, join(data, 'knowledge-service'), sourceFailure);
  const registry = { current: () => true, onDeactivate: undefined } as unknown as ConstructorParameters<typeof PluginRuntime>[0];
  const runtime = new PluginRuntime(registry, data, undefined, () => { throw new Error('unused'); }, undefined, undefined, undefined,
    { repositories, outputs: new JobOutputs(data), service });
  const grant = (id: string) => ({ id, generation: 'g', owner: 'o', page: id + '.page', sources: new Map(), stop: new AbortController(),
    plugin: { manifest: { name: { en: 'Synthetic' }, permissions: { operations: [], dataScope: 'plugin-workspace' }, components: {} } } });
  const pages: Record<string, ReturnType<typeof grant>> = { [first]: grant(first), [second]: grant(second) };
  const call = (plugin: string, method: string, params: Result = {}, job?: unknown) =>
    (runtime.call as (grant: unknown, method: string, params: Result, job?: unknown) => Promise<Result>)(pages[plugin], method, params, job);
  const directory = (plugin: string, id: string) => repositories.directory(plugin, id);
  const commit = async (plugin: string, id: string, files: Record<string, string>, message = 'Import synthetic data') => {
    const at = directory(plugin, id);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(at, ...path.split('/').slice(0, -1)), { recursive: true });
      writeFileSync(join(at, ...path.split('/')), text);
    }
    await repositories.run(at, ['add', '-A']);
    await repositories.run(at, ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@oep.invalid', 'commit', '-q', '-m', message]);
    return repositories.head(at);
  };
  const kb = (id: string, title: string, about = '') => JSON.stringify({ format: 'oep.kb/1', id, title, about,
    created: '2026-12-17T00:00:00Z', skillRaw: [] }, null, 2) + '\n';
  return { root, data, host, market, credentials, connection, repositories, runtime, call, directory, commit, kb };
}

test('kind "repo" KBs are created empty and listed only on request, so legacy listings are unchanged', { timeout: 600_000 }, async t => {
  const { host } = await setup(t);
  const operatorMember = await member(host.config, 'synthetic-legacy');
  const client = new OpenLabClient(host.proxyOrigin, operatorMember.token, host.certificate.toString());
  const legacy = await client.initialize('Synthetic legacy KB', 'synthetic-legacy-key', signal());
  const repo = await client.createRepoKind('Synthetic repo KB', 'synthetic-repo-key', signal());
  assert.equal(repo.kind, 'repo');
  // An empty repository with an empty ref baseline; the legacy kind keeps its initial manifest commit.
  assert.deepEqual(await client.branches(repo.id, signal()), []);
  assert.deepEqual((await client.branches(legacy.id, signal())).map(({ name }) => name), ['main']);
  // The default listing keeps its kinds (a legacy client refuses any other kind); `?kind=repo` lists only repo KBs.
  assert.deepEqual((await client.repositories(signal())).map(({ id }) => id), [legacy.id]);
  assert.deepEqual((await client.repoKinds(signal())).map(({ id }) => id), [repo.id]);
  // The same key asks for the same KB; another kind with that key is a different request.
  assert.equal((await client.createRepoKind('Synthetic repo KB', 'synthetic-repo-key', signal())).id, repo.id);
  // Legacy kinds and bad kinds are unchanged.
  await assert.rejects(client.getRepoKind(legacy.id, signal()), { issue: 'service-protocol' });
  await assert.rejects(client.get(repo.id, signal()), { issue: 'service-protocol' });
});

test('repo.service, create, clone, push, fast-forward pull, refusals and metadata sync against a local KB server', { timeout: 900_000 }, async t => {
  const { data, host, credentials, call, directory, commit, kb, repositories } = await setup(t);

  // Not connected: status is empty and every service call names the missing connection.
  assert.deepEqual(await call(first, 'repo.service', { action: 'status' }), { connection: null });
  await assert.rejects(call(first, 'repo.serviceList'), refused('service-signed-out', { issue: 'service-connect' }));
  await assert.rejects(call(first, 'repo.service', { action: 'reconnect' }), refused('runtime-input'));
  await assert.rejects(call(first, 'repo.service', { action: 'connect', url: host.proxyOrigin, token: 'a'.repeat(40) }),
    refused('runtime-input'), 'operator tokens are not taken from a page');

  // A Marketplace sign-in to a new address trusts and pins its certificate on first use.
  const signedIn = await call(first, 'repo.service', { action: 'connect', url: host.proxyOrigin }) as { connection: Result };
  assert.equal(signedIn.connection.origin, host.proxyOrigin);
  assert.equal(signedIn.connection.username, marketplaceMemberName(actor));
  assert.equal(signedIn.connection.fingerprint, host.fingerprint);
  assert.equal(signedIn.connection.trustedNow, true);
  assert.deepEqual(Object.keys(signedIn.connection).filter(key => /certificate|pin|token/i.test(key)), []);
  assert.equal((await call(second, 'repo.service', { action: 'status' }) as { connection: Result }).connection.username,
    marketplaceMemberName(actor), 'one connection per OEP');
  const [token] = [...credentials.map.values()];

  // Create on the service: the local root commit pushes as a fast-forward into the empty repo KB.
  await call(first, 'repo.create', { id: 'alpha-kb', title: 'Alpha' });
  await assert.rejects(call(first, 'repo.remote', { id: 'alpha-kb', action: 'create', expectedHead: null }), refused('runtime-input'),
    'nothing to push before the first commit');
  const root = await commit(first, 'alpha-kb', { 'kb.json': kb('alpha-kb', 'Alpha'), '.gitignore': '.index/\n',
    'cards/synthetic-card.md': '# Synthetic card\n' });
  await assert.rejects(call(first, 'repo.remote', { id: 'alpha-kb', action: 'create', expectedHead: 'f'.repeat(40) }), refused('repo-changed'));
  const created = await call(first, 'repo.remote', { id: 'alpha-kb', action: 'create', expectedHead: root });
  const remote = created.remote as { repositoryId: string; kbId: string };
  assert.equal(created.pushed, true);
  assert.equal((repositories.record(first, 'alpha-kb')!.remote as Result).repositoryId, remote.repositoryId);
  await assert.rejects(call(first, 'repo.remote', { id: 'alpha-kb', action: 'create', expectedHead: root }), refused('repo-exists'));
  assert.deepEqual((await call(first, 'repo.serviceList')).repositories,
    [{ repositoryId: remote.repositoryId, kbId: remote.kbId, name: 'Alpha', local: 'alpha-kb' }]);

  // Clone: the id comes from kb.json; the same id here is refused and leaves nothing behind.
  await assert.rejects(call(first, 'repo.clone', { repositoryId: remote.repositoryId }), refused('repo-exists'));
  assert.deepEqual(readdirSync(join(data, 'plugin-data', first, 'repos')).filter(name => name.startsWith('.clone-')), []);
  await assert.rejects(call(first, 'repo.clone', { repositoryId: 'not-a-uuid' }), refused('runtime-input'));
  const cloned = await call(second, 'repo.clone', { repositoryId: remote.repositoryId });
  assert.equal(cloned.id, 'alpha-kb');
  assert.equal(cloned.title, 'Alpha');
  assert.equal((cloned.head as { id: string }).id, root);
  assert.equal((await call(second, 'repo.serviceList') as { repositories: Result[] }).repositories[0].local, 'alpha-kb');

  // Push from the clone, then a fast-forward pull that also copies title and about into core's record.
  const next = await commit(second, 'alpha-kb', { 'kb.json': kb('alpha-kb', 'Alpha renamed', 'Synthetic about'),
    'cards/second.md': '# Second\n' });
  assert.deepEqual(await call(second, 'repo.remote', { id: 'alpha-kb', action: 'push', expectedHead: next }), { head: next, pushed: true });
  assert.deepEqual(await call(first, 'repo.remote', { id: 'alpha-kb', action: 'pull', expectedHead: root }), { head: next, updated: true });
  assert.deepEqual([repositories.record(first, 'alpha-kb')!.title, repositories.record(first, 'alpha-kb')!.about],
    ['Alpha renamed', 'Synthetic about']);
  assert.deepEqual(await call(first, 'repo.remote', { id: 'alpha-kb', action: 'pull', expectedHead: next }), { head: next, updated: false });

  // Manual edits refuse a pull; diverged histories refuse both a pull and a push, with the service's reason.
  writeFileSync(join(directory(first, 'alpha-kb'), 'cards', 'second.md'), 'edited by hand\n');
  await assert.rejects(call(first, 'repo.remote', { id: 'alpha-kb', action: 'pull', expectedHead: next }), refused('repo-dirty'));
  await call(first, 'repo.discard', { id: 'alpha-kb' });
  const local = await commit(first, 'alpha-kb', { 'cards/local.md': '# Local\n' }, 'Local change');
  const other = await commit(second, 'alpha-kb', { 'cards/other.md': '# Other\n' }, 'Other change');
  await call(second, 'repo.remote', { id: 'alpha-kb', action: 'push', expectedHead: other });
  await assert.rejects(call(first, 'repo.remote', { id: 'alpha-kb', action: 'push', expectedHead: local }),
    refused('service-refused', { reason: 'non-fast-forward' }));
  await assert.rejects(call(first, 'repo.remote', { id: 'alpha-kb', action: 'pull', expectedHead: local }), refused('repo-diverged'));
  assert.equal(await repositories.head(directory(first, 'alpha-kb')), local, 'a refused pull leaves HEAD');

  // The service's secret scan and its request size limit come back as refusals with their reason.
  const secret = await commit(second, 'alpha-kb', { 'cards/key.md': ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ') + '\nsynthetic\n' });
  await assert.rejects(call(second, 'repo.remote', { id: 'alpha-kb', action: 'push', expectedHead: secret }),
    refused('service-refused', { reason: 'secret' }));
  host.rejectPush(true);
  await assert.rejects(call(second, 'repo.remote', { id: 'alpha-kb', action: 'push', expectedHead: secret }),
    refused('service-refused', { reason: 'too-large', limit: 95_000_000 }));
  host.rejectPush(false);

  // A KB nobody pushed to yet, and one whose kb.json is not oep.kb/1, cannot be cloned; no folder or record is left.
  const operatorMember = await member(host.config, 'synthetic-direct');
  const direct = new OpenLabClient(host.proxyOrigin, operatorMember.token, host.certificate.toString());
  const empty = await direct.createRepoKind('Synthetic empty', 'synthetic-empty', signal());
  await call(first, 'repo.create', { id: 'broken-kb', title: 'Broken' });
  const broken = await commit(first, 'broken-kb', { 'kb.json': JSON.stringify({ format: 'something-else', id: 'broken-kb' }) });
  const brokenRemote = (await call(first, 'repo.remote', { id: 'broken-kb', action: 'create', expectedHead: broken })).remote as Result;
  for (const repositoryId of [brokenRemote.repositoryId, empty.id]) {
    await assert.rejects(call(second, 'repo.clone', { repositoryId }), refused('repo-invalid'), String(repositoryId));
  }
  assert.deepEqual(readdirSync(join(data, 'plugin-data', second, 'repos')).sort(), ['alpha-kb', 'alpha-kb.oep.json']);

  // No credential is written anywhere a page or a worker could reach: not in records, Git config or the working trees.
  const reachable: string[] = [];
  const walk = (path: string) => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full);
      else reachable.push(full);
    }
  };
  walk(join(data, 'plugin-data'));
  for (const file of reachable) assert.ok(!readFileSync(file).includes(token), file);
  // The service calls are page calls: a worker job cannot reach them.
  for (const method of ['repo.service', 'repo.serviceList', 'repo.clone', 'repo.remote']) {
    await assert.rejects(call(first, method, { action: 'status' }, { signal: new AbortController().signal }), refused('runtime-forbidden'), method);
  }

  // Sign-out deletes the stored token and keeps the trusted certificate.
  assert.deepEqual(await call(first, 'repo.service', { action: 'disconnect' }), { connection: null });
  assert.equal(credentials.map.size, 0);
  await assert.rejects(call(first, 'repo.remote', { id: 'alpha-kb', action: 'pull', expectedHead: local }),
    refused('service-signed-out', { issue: 'service-connect' }));
  assert.equal((await call(first, 'repo.service', { action: 'connect', url: host.proxyOrigin }) as { connection: Result }).connection.trustedNow,
    undefined, 'the certificate trusted before stays trusted');
  assert.ok(existsSync(join(data, 'knowledge-service', 'openlab.json')));
});

test('a changed certificate is offered for an explicit trust and nothing is sent before it', { timeout: 600_000 }, async t => {
  const { host, call } = await setup(t);
  await call(first, 'repo.service', { action: 'connect', url: host.proxyOrigin });
  const renewed = await host.rotateProxyCertificate();
  const fingerprint = new X509Certificate(renewed).fingerprint256;
  await assert.rejects(call(first, 'repo.serviceList'), (error: unknown) => error instanceof PluginError &&
    error.code === 'service-unavailable' && ['service-pin-changed', 'service-certificate'].includes(String(error.params?.issue)));
  const offer = await call(first, 'repo.service', { action: 'connect', url: host.proxyOrigin });
  assert.deepEqual([offer.connection, offer.issue, offer.fingerprint, offer.previous, offer.origin],
    [null, 'service-pin-changed', fingerprint, host.fingerprint, host.proxyOrigin]);
  // The host sends the fingerprint only after OEP's own dialog (app-frame.js `repo.service`).
  const trusted = await call(first, 'repo.service', { action: 'connect', url: host.proxyOrigin, fingerprint }) as { connection: Result };
  assert.equal(trusted.connection.fingerprint, fingerprint);
  assert.deepEqual((await call(first, 'repo.serviceList')).repositories, []);
});
