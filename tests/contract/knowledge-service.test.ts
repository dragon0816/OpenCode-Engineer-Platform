// Core's neutral knowledge-service connection and the refusals of repo.remote that need no live server (design
// KNOWLEDGE_PIPELINE_APP §3.5). The full flow against a local KB server is tests/integration/knowledge-service-repos.test.ts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { GitError, GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { ServiceConnection, serviceKey, stateFile } from '../../apps/adapter/src/knowledge-service/connection.ts';
import { ServiceRepositories } from '../../apps/adapter/src/knowledge-service/repos.ts';
import { OpenLab } from '../../apps/adapter/src/knowledge-sources/openlab.ts';
import { ServiceFailure } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import { AppRepositories } from '../../apps/adapter/src/plugins/repositories.ts';
import { PluginError } from '../../apps/adapter/src/plugins/zip.ts';
import type { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const serviceId = randomUUID();
const saved = { serviceId, version: '0.1.0', giteaVersion: 'synthetic', events: true, serviceEvents: true, maxPushBytes: 1000,
  origin: 'https://192.0.2.10:3180', username: 'mp-synthetic-member', auth: 'marketplace', actor: 'Synthetic.Member' };
const subscription = { id: 'synthetic-subscription', kind: 'service', serviceId, repositoryId: randomUUID(), name: 'Synthetic',
  repositoryKind: 'document', kbId: randomUUID(), branch: 'main', authRequired: true };
const refused = (code: string, params?: Record<string, unknown>) => (error: unknown) =>
  error instanceof PluginError && error.code === code && (!params || JSON.stringify(error.params) === JSON.stringify(params));

test('the neutral connection adopts the legacy app\'s saved connection once and the legacy app reads it through it', () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-service-'));
  const legacy = join(root, 'plugin-data', 'oep.kb-sources', 'sources');
  mkdirSync(legacy, { recursive: true });
  const legacyFile = join(legacy, stateFile);
  const before = JSON.stringify({ current: serviceId, connections: { [serviceId]: saved }, subscriptions: { [subscription.id]: subscription } });
  writeFileSync(legacyFile, before);
  const credentials = memoryCredentials();
  const neutral = join(root, 'knowledge-service');
  const connection = new ServiceConnection(neutral, credentials, sourceFailure, legacyFile);
  assert.equal(connection.current()?.username, saved.username);
  assert.equal(readFileSync(legacyFile, 'utf8'), before, 'the old file stays as it was');
  // The legacy app's live subscriptions are read from the shared state.
  const openLab = new OpenLab(legacy, {} as KnowledgeStore, credentials, () => { throw new Error('unused'); }, sourceFailure, connection);
  assert.deepEqual(Object.keys(connection.state.subscriptions as object), [subscription.id]);
  return openLab.handle({ action: 'connection' }, AbortSignal.timeout(10_000)).then(({ connection: shown }) => {
    assert.equal(shown?.username, saved.username, 'the legacy app sees the shared connection');
    finish();
  });
  function finish() {
  // Adopted once: a later start does not copy the old file over the shared state.
  connection.persist({ ...connection.state, current: undefined });
  writeFileSync(legacyFile, before.replace(saved.username, 'mp-other-member'));
  const again = new ServiceConnection(neutral, credentials, sourceFailure, legacyFile);
  assert.equal(again.current(), undefined);
  // Sign-out keeps the address and certificate and deletes only the stored token.
  const signedIn = new ServiceConnection(join(root, 'signed-in'), credentials, sourceFailure);
  signedIn.persist({ current: serviceId, connections: { [serviceId]: saved as never }, subscriptions: {} });
  credentials.write(serviceKey(saved), 'a'.repeat(40));
  signedIn.disconnect();
  assert.equal(signedIn.current(), undefined);
  assert.equal(signedIn.state.connections[serviceId].origin, saved.origin);
  assert.equal(credentials.map.size, 0);
  // An unreadable state is reported, not replaced silently.
  const broken = join(root, 'broken');
  mkdirSync(broken);
  writeFileSync(join(broken, stateFile), '{"connections": []}');
  assert.throws(() => new ServiceConnection(broken, credentials, sourceFailure).current(), { issue: 'service-state' });
  }
});

test('repo.remote reports an older server as service-outdated and refusals with their reason, recording nothing', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-service-remote-'));
  const repositories = new AppRepositories(root);
  const plugin = 'example.knowledge';
  await repositories.create(plugin, { id: 'alpha-kb', title: 'Alpha' });
  const directory = repositories.directory(plugin, 'alpha-kb');
  writeFileSync(join(directory, 'kb.json'), '{}\n');
  await repositories.run(directory, ['add', '-A']);
  await repositories.run(directory, ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@oep.invalid', 'commit', '-q', '-m', 'Root']);
  const head = await repositories.head(directory);
  let create: () => Promise<never> = async () => { throw new ServiceFailure('service-request', 'https://192.0.2.10:3180', 'request', { status: 400 }); };
  const access = { connection: { serviceId }, credential: { username: 'synthetic', token: 'b'.repeat(40) },
    client: { createRepoKind: () => create() } };
  const fake = {
    withAccess: (_id: unknown, _signal: AbortSignal, work: (value: unknown) => Promise<unknown>) => work(access),
    checkService: async () => ({}),
  } as unknown as ServiceConnection;
  const service = new ServiceRepositories(fake, repositories, join(root, 'knowledge-service'), sourceFailure);
  const remote = () => service.remote(plugin, { id: 'alpha-kb', action: 'create', expectedHead: head }, AbortSignal.timeout(30_000));
  await assert.rejects(remote(), refused('service-refused', { reason: 'service-outdated' }));
  assert.equal(repositories.record(plugin, 'alpha-kb')!.remote, undefined);
  // Service failures keep their issue: a needed sign-in is service-signed-out, an unreachable service
  // service-unreachable, anything else service-unavailable; a Git refusal keeps its reason.
  for (const [issue, code] of [['service-offline', 'service-unreachable'], ['service-timeout', 'service-unreachable'],
    ['service-auth', 'service-signed-out'], ['service-connect', 'service-signed-out'], ['service-request', 'service-unavailable']]) {
    create = async () => { throw new ServiceFailure(issue, 'https://192.0.2.10:3180'); };
    await assert.rejects(remote(), refused(code, { issue }), issue);
  }
  create = async () => { throw new GitError('offline'); };
  await assert.rejects(remote(), refused('service-unreachable', { issue: 'git-offline' }));
  create = async () => { throw new GitError('auth'); };
  await assert.rejects(remote(), refused('service-signed-out', { issue: 'git-auth' }));
  for (const [diagnostic, reason] of [['remote: OEP rejected this push because a credential pattern was detected.', 'secret'],
    [' ! [rejected]        main -> main (fetch first)', 'non-fast-forward'], ['remote: refused for another reason', 'refused']]) {
    create = async () => { throw Object.assign(new GitError('rejected'), { diagnostic }); };
    await assert.rejects(remote(), refused('service-refused', { reason }), reason);
  }
  create = async () => { throw new GitError('too-large'); };
  await assert.rejects(remote(), refused('service-refused', { reason: 'too-large', limit: 95_000_000 }));
  // Input checks come before any service call.
  for (const params of [{ id: 'alpha-kb', action: 'merge', expectedHead: head }, { id: 'alpha-kb', action: 'push', expectedHead: 'HEAD' },
    { id: 'alpha-kb', action: 'push', expectedHead: head, force: true }, { id: '../x', action: 'push', expectedHead: head }]) {
    await assert.rejects(service.remote(plugin, params, AbortSignal.timeout(30_000)), refused('runtime-input'), JSON.stringify(params));
  }
  await assert.rejects(service.remote(plugin, { id: 'alpha-kb', action: 'push', expectedHead: head }, AbortSignal.timeout(30_000)),
    refused('runtime-input'), 'push needs a recorded remote');
  await assert.rejects(service.remote(plugin, { id: 'missing-kb', action: 'push', expectedHead: head }, AbortSignal.timeout(30_000)),
    refused('runtime-forbidden'));
});

test('repo.clone passes the service remote after -- so it can never be read as a Git option', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-service-clone-'));
  const repositories = new AppRepositories(root);
  const access = { connection: { serviceId }, credential: { username: 'synthetic', token: 'b'.repeat(40) },
    client: { getRepoKind: async () => ({ id: 'synthetic-kb', remote: '--upload-pack=synthetic' }) } };
  const fake = {
    withAccess: (_id: unknown, _signal: AbortSignal, work: (value: unknown) => Promise<unknown>) => work(access),
    checkService: async () => ({}),
  } as unknown as ServiceConnection;
  const service = new ServiceRepositories(fake, repositories, join(root, 'knowledge-service'), sourceFailure);
  const calls: string[][] = [];
  const run = GitRunner.prototype.run;
  GitRunner.prototype.run = function (args: readonly string[]) {
    calls.push([...args]);
    return Promise.reject(new GitError('not-found'));
  } as typeof run;
  try {
    await assert.rejects(service.clone('example.knowledge', { repositoryId: randomUUID() }, AbortSignal.timeout(30_000)),
      refused('repo-invalid'));
  } finally { GitRunner.prototype.run = run; }
  const clone = calls.find(args => args[0] === 'clone')!;
  assert.ok(clone, JSON.stringify(calls));
  assert.equal(clone[clone.indexOf('--upload-pack=synthetic') - 1], '--');
});

test('repo.remote passes the service remote after -- to remote add, set-url, push and fetch', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-service-dashdash-'));
  const repositories = new AppRepositories(root);
  const plugin = 'example.knowledge';
  await repositories.create(plugin, { id: 'alpha-kb', title: 'Alpha' });
  const directory = repositories.directory(plugin, 'alpha-kb');
  writeFileSync(join(directory, 'kb.json'), '{}\n');
  await repositories.run(directory, ['add', '-A']);
  await repositories.run(directory, ['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@oep.invalid', 'commit', '-q', '-m', 'Root']);
  const head = await repositories.head(directory);
  const hostile = '--upload-pack=synthetic';
  const kbId = randomUUID();
  const repo = { id: 'synthetic-kb', kbId, remote: hostile };
  const access = { connection: { serviceId }, credential: { username: 'synthetic', token: 'b'.repeat(40) },
    client: { createRepoKind: async () => repo, getRepoKind: async () => repo } };
  const fake = {
    withAccess: (_id: unknown, _signal: AbortSignal, work: (value: unknown) => Promise<unknown>) => work(access),
    checkService: async () => ({}),
  } as unknown as ServiceConnection;
  const service = new ServiceRepositories(fake, repositories, join(root, 'knowledge-service'), sourceFailure);
  const calls: string[][] = [];
  const run = GitRunner.prototype.run;
  // remote add fails (as for an existing origin) so set-url runs too; push succeeds; fetch stops the pull.
  GitRunner.prototype.run = function (this: GitRunner, args: readonly string[], ...rest: unknown[]) {
    const command = args.find(arg => ['remote', 'push', 'fetch'].includes(arg));
    if (!command) return (run as (...values: unknown[]) => Promise<Buffer>).call(this, args, ...rest);
    calls.push([...args]);
    if (command === 'remote' && args.includes('add')) return Promise.reject(new GitError('failed'));
    if (command === 'fetch') return Promise.reject(new GitError('offline'));
    return Promise.resolve(Buffer.alloc(0));
  } as typeof run;
  try {
    await service.remote(plugin, { id: 'alpha-kb', action: 'create', expectedHead: head }, AbortSignal.timeout(30_000));
    await assert.rejects(service.remote(plugin, { id: 'alpha-kb', action: 'pull', expectedHead: head }, AbortSignal.timeout(30_000)),
      refused('service-unreachable', { issue: 'git-offline' }));
  } finally { GitRunner.prototype.run = run; }
  const named = (...words: string[]) => calls.find(args => words.every(word => args.includes(word)));
  for (const [args, before] of [[named('remote', 'add'), 'origin'], [named('remote', 'set-url'), 'origin'], [named('push'), hostile],
    [named('fetch'), hostile]] as const) {
    assert.ok(args, JSON.stringify(calls));
    assert.equal(args[args.indexOf(before) - 1], '--', JSON.stringify(args));
    assert.ok(args.indexOf('--') < args.indexOf(hostile), JSON.stringify(args));
  }
});
