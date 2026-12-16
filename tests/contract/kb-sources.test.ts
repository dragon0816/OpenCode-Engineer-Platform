import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { packBiPlugin, packKbSourcesPlugin } from '../../scripts/plugins/bi.mjs';
import { KnowledgeSources, publishMessage, sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import { readFolder, retainedFolderGenerations, SourceError, writeEdition } from '../../apps/adapter/src/knowledge-sources/folder.ts';
import { BiWorkspaces } from '../../apps/adapter/src/bi/workspaces.ts';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { processCreated } from '../../apps/adapter/src/runs/process-identity.ts';
import { projectEdition } from '../../packages/knowledge/src/git/edition.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { writePortable } from '../../packages/knowledge/src/portable.ts';
import { sha256, type Snapshot } from '../../packages/knowledge/src/snapshot.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
import { memoryCredentials } from '../fixtures/knowledge/openlab.ts';

const portable = { domains: () => [], secret: () => false };
function fixture(context: TestContext) {
  const parent = resolve('.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'kb-'));
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  context.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store, sources: new KnowledgeSources(root, store, portable) };
}

function seed(store: KnowledgeStore, vault: string, revision: string, day: number) {
  const snapshot = gitSnapshot(revision, new Date(Date.UTC(2026, 10, day)).toISOString());
  snapshot.vault.id = vault;
  store.import(snapshot, Buffer.from(vault + revision));
  return snapshot;
}

// Only the builder-specific callback is stubbed here. The Chromium test uses DocumentExtraction.
function builder(id: string, snapshot?: Snapshot) {
  return { id, title: snapshot?.vault.title ?? 'Synthetic', version: 0, allowModel: false, conflicts: 0,
    offset: 0, choice: 'synthetic', cards: [] };
}

async function bind(sources: KnowledgeSources, input: Record<string, unknown>) {
  const result = await sources.create(input, builder);
  assert.ok(result.binding);
  return result.binding;
}

const expectIssue = (issue: string) => (error: unknown) => sourceFailure(error).issue === issue;

test('both official packages install with separate identities and byte-identical Python payloads but the plan', async context => {
  const { root } = fixture(context);
  // The release packages, each with the builder page it builds for itself (scripts/plugins/bi.mjs).
  const bi = await packBiPlugin();
  const kb = await packKbSourcesPlugin();
  usingWebStore(root, (web) => {
    const registry = web.pluginRegistry(root, '1.0.60');
    for (const [path, bytes] of bi.payload) {
      // The builder page differs on purpose (one source kind or several); everything else is shared byte for byte,
      // except the extraction plan: Knowledge-Base sends each Markdown table row on its own (owner decision
      // 2026-12-16), BI Knowledge stays frozen at 1.9.8 (tests/contract/kb-table-rows.test.ts).
      if (path === 'payload/extract.py') assert.ok(kb.payload.has(path) && !bytes.equals(kb.payload.get(path)!), path);
      else if (!path.endsWith('.json') && !path.startsWith('payload/ui/')) assert.deepEqual(kb.payload.get(path), bytes, path);
    }
    for (const [artifact, id] of [[bi, 'oep.bi-knowledge'], [kb, 'oep.kb-sources']] as const) {
      const owner = 'synthetic-owner';
      const preview = registry.preview(artifact.bytes, owner);
      registry.install(preview.token, false, owner);
      assert.equal(registry.list().find(plugin => plugin.id === id)?.status, 'enabled');
    }
    assert.deepEqual(registry.list().map(plugin => plugin.id).sort(), ['oep.bi-knowledge', 'oep.kb-sources']);
  });
  const legacy = new BiWorkspaces(root);
  const multi = new BiWorkspaces(root, 'oep.kb-sources');
  try {
    const { schema } = gitSnapshot();
    const legacyWorkspace = legacy.create('Same synthetic title', schema, false);
    const multiWorkspace = multi.create('Same synthetic title', schema, false);
    assert.equal(legacy.get(multiWorkspace.id), undefined);
    assert.equal(multi.get(legacyWorkspace.id), undefined);
    assert.notEqual(legacy.root, multi.root);
  } finally {
    multi.close();
    legacy.close();
  }
});

function usingWebStore(root: string, use: (web: WebStore) => void) {
  const web = new WebStore(join(root, 'web.sqlite'));
  try { use(web); } finally { web.close(); }
}

test('local folder generations and synced folder snapshots import explicitly and keep prior evidence on failure', async context => {
  const { root, store, sources } = fixture(context);
  const path = join(root, 'folder');
  mkdirSync(path);
  const author = await bind(sources, { kind: 'local', path });
  const first = seed(store, author.vault, 'edition-1', 20);
  await sources.author(author.vault, 'save', { revision: 'edition-1' });
  const local = await sources.import({ kind: 'local', path });
  const synced = await sources.import({ kind: 'sharepoint', path, library: 'Synthetic library' });
  assert.notEqual(local.id, synced.id);
  assert.notEqual(local.provenance.sourceId, synced.provenance.sourceId);
  assert.equal(local.provenance.kbId, author.kbId);
  assert.equal(synced.provenance.kbId, author.kbId);
  assert.equal((await sources.import({ vault: local.id })).provenance.importedAt, local.provenance.importedAt);
  assert.deepEqual(store.snapshot(synced.id)?.passages, first.passages.slice().sort((a, b) => a.id.localeCompare(b.id)));
  seed(store, author.vault, 'edition-2', 21);
  await sources.author(author.vault, 'save', { revision: 'edition-2' });
  const pointer = JSON.parse(readFileSync(join(path, 'current.json'), 'utf8')) as { generation: string };
  const generation = join(path, '.oep-editions', pointer.generation);
  writeFileSync(join(generation, 'manifest (conflicted copy).json'), '{}');
  await assert.rejects(sources.import({ vault: synced.id }), expectIssue('conflict-copy'));
  rmSync(join(generation, 'manifest (conflicted copy).json'));
  writeFileSync(join(generation, 'manifest-SYNTHETICPC.json'), '{}');
  await assert.rejects(sources.import({ vault: synced.id }), error =>
    error instanceof SourceError && error.issue === 'conflict-copy' && error.file === 'manifest-SYNTHETICPC.json');
  rmSync(join(generation, 'manifest-SYNTHETICPC.json'));
  writeFileSync(join(generation, 'schema.json.placeholder'), '');
  await assert.rejects(sources.import({ vault: synced.id }), expectIssue('incomplete'));
  rmSync(join(generation, 'schema.json.placeholder'));
  const schema = join(generation, 'schema.json');
  const bytes = readFileSync(schema);
  writeFileSync(schema, bytes.subarray(0, 20));
  await assert.rejects(sources.import({ vault: synced.id }), expectIssue('invalid-folder'));
  assert.equal(store.snapshot(synced.id)?.publication.revision, 'edition-1');
  writeFileSync(schema, bytes);
  assert.equal((await sources.import({ vault: synced.id })).revision, 'edition-2');
  assert.equal(store.snapshot(local.id)?.publication.revision, 'edition-1');
  assert.equal((await sources.import({ vault: local.id })).revision, 'edition-2');
  const receipt = sources.imports().find(({ vault }) => vault === synced.id);
  assert.equal(receipt?.kind === 'sharepoint' && receipt.library, 'Synthetic library');
  const moved = join(root, 'moved');
  renameSync(path, moved);
  const movedImport = await sources.import({ vault: synced.id, path: moved });
  assert.equal(movedImport.id, synced.id);
  assert.equal(movedImport.provenance.sourceId, synced.provenance.sourceId);
  assert.equal(sources.imports().find(({ vault }) => vault === synced.id)?.sourceId, synced.provenance.sourceId);
});

test('folder imports use the working tree and never pass a checkout configuration to Git', async context => {
  const { root, sources } = fixture(context);
  const path = join(root, 'working');
  mkdirSync(join(path, '.git', 'objects'), { recursive: true });
  writeFileSync(join(path, '.git', 'config'), '[remote "origin"]\n\tuploadpack = inert-uploadpack-fixture\n' +
    '[filter "example"]\n\tprocess = inert-filter-fixture\n[include]\n\tpath = inert-config-fixture\n');
  const snapshot = gitSnapshot('working-edition');
  const { files } = projectEdition(writePortable(snapshot, { classification: 'unclassified' }), {
    repositoryId: snapshot.vault.id, epoch: 1, previousRevision: null, policy: { version: 1, windowDays: 90, dateFields: {} },
  });
  writeEdition(path, files);
  const marker = join(root, 'git-invoked');
  const run = context.mock.method(GitRunner.prototype, 'run', () => {
    writeFileSync(marker, 'Git was invoked');
    throw new Error('Folder imports do not require Git');
  });
  for (const kind of ['local', 'sharepoint']) {
    const installed = await sources.import({ kind, path, library: 'Synthetic library' });
    assert.equal(installed.revision, 'working-edition');
    assert.equal(installed.provenance.commit, undefined);
  }
  assert.equal(run.mock.callCount(), 0);
  assert.equal(existsSync(marker), false);
});

test('synced package imports ignore neighboring files and identify conflicts of the selected package', async context => {
  const { root, sources } = fixture(context);
  const path = join(root, 'report.oepkb');
  const bytes = writePortable(gitSnapshot(), { classification: 'unclassified' });
  writeFileSync(path, bytes);
  writeFileSync(join(root, 'Quarterly report (1).docx'), 'synthetic');
  writeFileSync(join(root, '~$x.docx'), 'synthetic');
  writeFileSync(join(root, 'Another package-TESTPC.oepkb'), bytes);
  for (const name of ['report-final.oepkb', 'report-v2.oepkb', 'report-old.oepkb', 'report-ABCD123456789012.oepkb']) {
    writeFileSync(join(root, name), bytes);
  }
  const installed = await sources.import({ kind: 'sharepoint', path, library: 'Synthetic library' });
  for (const copy of ['report (1).oepkb', 'report-A.oepkb', 'report-DESKTOP-1234567.oepkb']) {
    const conflict = join(root, copy);
    writeFileSync(conflict, bytes);
    await assert.rejects(sources.import({ vault: installed.id }), error =>
      error instanceof SourceError && error.issue === 'conflict-copy' && error.file === copy);
    rmSync(conflict);
  }
});

test('saving a plain folder edition checks the observed digest before creating generations', async context => {
  const { root, store, sources } = fixture(context);
  const path = join(root, 'plain');
  mkdirSync(path);
  const original = gitSnapshot('plain-edition');
  const project = (snapshot: Snapshot) => projectEdition(writePortable(snapshot, { classification: 'unclassified' }), {
    repositoryId: original.vault.id, epoch: 1, previousRevision: null, policy: { version: 1, windowDays: 90, dateFields: {} },
  }).files;
  const originalFiles = project(original);
  writeEdition(path, originalFiles);
  const { vault } = await bind(sources, { kind: 'local', path });
  seed(store, vault, 'updated-edition', 20);

  const manifest = join(path, 'manifest.json');
  const files = project(gitSnapshot('external-edition'));
  for (const [name, bytes] of files) writeFileSync(join(path, name), bytes);
  assert.equal(readFolder(path).snapshot.publication.revision, 'external-edition');
  const externalManifest = readFileSync(manifest);
  await assert.rejects(sources.author(vault, 'save', { revision: 'updated-edition' }), expectIssue('changed'));
  assert.equal(existsSync(join(path, '.oep-editions')), false);
  assert.deepEqual(readFileSync(manifest), externalManifest);

  for (const [name, bytes] of originalFiles) writeFileSync(join(path, name), bytes);
  mkdirSync(join(path, '.oep-editions'));
  assert.equal(readFolder(path).snapshot.publication.revision, 'plain-edition');
  await sources.author(vault, 'save', { revision: 'updated-edition' });
  assert.equal(readFolder(path).snapshot.publication.revision, 'updated-edition');
});

test('folder saves respect live owners, recover dead locks, and retain only recent distinct generations', async context => {
  const { root, store, sources } = fixture(context);
  const path = join(root, 'retention');
  mkdirSync(path);
  const { vault } = await bind(sources, { kind: 'local', path });
  seed(store, vault, 'edition-1', 1);
  const lock = join(path, '.oep-write');
  mkdirSync(lock);
  const owner = (pid: number, token: string, host = hostname(), timestamp = Date.now()) => join(lock,
    `owner-${pid}-${timestamp}-${randomUUID()}-${Buffer.from(token).toString('hex')}-${Buffer.from(host.toLowerCase()).toString('hex')}`);
  const live = owner(process.pid, (await processCreated(process.pid))!);
  writeFileSync(live, '');
  await assert.rejects(sources.author(vault, 'save', { revision: 'edition-1' }), expectIssue('changed'));
  assert.ok(existsSync(live));
  const child = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  assert.equal(child.status, 0);
  const foreign = 'fixture-' + randomUUID();
  const foreignOwner = owner(child.pid, '1', foreign);
  renameSync(live, foreignOwner);
  await assert.rejects(sources.author(vault, 'save', { revision: 'edition-1' }), expectIssue('changed'));
  assert.ok(existsSync(foreignOwner));
  renameSync(foreignOwner, owner(child.pid, '1'));
  writeFileSync(join(lock, 'current.json'), '{}');
  await sources.author(vault, 'save', { revision: 'edition-1' });
  assert.equal(existsSync(lock), false);
  const editions = join(path, '.oep-editions');
  const first = readdirSync(editions);
  mkdirSync(lock);
  writeFileSync(owner(process.pid, (await processCreated(process.pid))!, foreign, Date.now() - 25 * 60 * 60 * 1000), '');
  await sources.author(vault, 'save', { revision: 'edition-1' });
  assert.equal(existsSync(lock), false);
  assert.deepEqual(readdirSync(editions), first);
  for (let index = 2; index <= retainedFolderGenerations + 2; index++) {
    const revision = `edition-${index}`;
    seed(store, vault, revision, index);
    await sources.author(vault, 'save', { revision });
  }
  assert.equal(readdirSync(editions).length, retainedFolderGenerations);
  assert.ok(!readdirSync(editions).includes(first[0]));
  assert.equal((await sources.import({ kind: 'local', path })).revision, `edition-${retainedFolderGenerations + 2}`);
});

test('1.0.49 portable imports and introductions survive reopening with source bindings', async context => {
  const { root, store, sources } = fixture(context);
  const path = join(root, 'edition.oepkb');
  const bytes = writePortable(gitSnapshot(), { classification: 'unclassified' });
  const legacy = store.importPortable(bytes, 'edition.oepkb');
  const introduction = { description: 'Synthetic override', useCases: [], developer: '', rating: null };
  store.setIntroduction(legacy.id, legacy.revision, introduction);
  writeFileSync(path, bytes);
  const installed = await sources.import({ kind: 'local', path });
  assert.notEqual(installed.id, legacy.id);
  const reopened = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  try {
    assert.equal(reopened.snapshot(legacy.id)?.publication.revision, 'git-1');
    assert.deepEqual(reopened.overview().find(({ id }) => id === legacy.id)?.introduction, introduction);
    const restarted = new KnowledgeSources(root, reopened, portable);
    const result = await restarted.import({ vault: installed.id });
    assert.equal(result.provenance.digest, sha256(bytes));
    assert.equal(result.provenance.importedAt, installed.provenance.importedAt);
  } finally { reopened.close(); }
});

test('Git authoring initializes, clones, branches, fast-forwards and preserves dirty and diverged trees', async context => {
  const { root, store, sources } = fixture(context);
  const git = new GitRunner(join(root, 'git'));
  const remote = join(root, 'remote.git');
  await git.run(['init', '--bare', '--template=', '--initial-branch=main', remote]);
  const first = await bind(sources, { kind: 'git', mode: 'init', remote });
  seed(store, first.vault, 'edition-1', 20);
  await sources.author(first.vault, 'save', { revision: 'edition-1' });
  const commit = (await sources.author(first.vault, 'commit', { message: 'Publish synthetic edition' }))?.git?.commit;
  await sources.author(first.vault, 'push', {});
  const second = await bind(sources, { kind: 'git', mode: 'clone', remote });
  assert.equal(second.kbId, first.kbId);
  assert.notEqual(second.sourceId, first.sourceId);
  assert.equal((await sources.author(second.vault, 'status', {}))?.git?.commit, commit);
  assert.ok((await sources.author(second.vault, 'branch', { branch: 'review', create: true }))?.git?.branches.includes('review'));
  await sources.author(second.vault, 'branch', { branch: 'main' });
  seed(store, first.vault, 'edition-2', 21);
  await sources.author(first.vault, 'save', { revision: 'edition-2' });
  await assert.rejects(sources.author(first.vault, 'pull', {}), expectIssue('git-dirty'));
  await assert.rejects(sources.author(first.vault, 'branch', { branch: 'review', create: true }), expectIssue('git-dirty'));
  await sources.author(first.vault, 'commit', { message: 'Advance synthetic edition' });
  await sources.author(first.vault, 'push', {});
  const update = await sources.author(second.vault, 'pull', {});
  assert.notEqual(update?.git?.commit, commit);
  const installed = await sources.import({ kind: 'git', remote });
  assert.equal(installed.provenance.commit, update?.git?.commit);
  assert.equal(installed.provenance.branch, 'main');
  const checkout = join(root, 'plugin-data', 'oep.kb-sources', 'sources', 'c', second.sourceId.slice(0, 16));
  const fromCheckout = await sources.import({ kind: 'local', path: checkout });
  assert.equal(fromCheckout.revision, installed.revision);
  assert.equal(fromCheckout.provenance.commit, undefined);
  assert.notEqual(fromCheckout.id, installed.id);
  for (const [author, revision] of [[first, 'edition-3'], [second, 'edition-4']] as const) {
    seed(store, author.vault, revision, revision === 'edition-3' ? 22 : 23);
    await sources.author(author.vault, 'save', { revision });
    await sources.author(author.vault, 'commit', { message: 'Commit ' + revision });
  }
  await sources.author(first.vault, 'push', {});
  await assert.rejects(sources.author(second.vault, 'pull', {}), expectIssue('git-diverged'));
  await assert.rejects(sources.author(second.vault, 'push', {}), expectIssue('git-diverged'));
  const before = (await sources.author(second.vault, 'status', {}))?.git?.commit;
  assert.equal((await sources.author(second.vault, 'merge', {}))?.git?.merging, true);
  assert.equal((await sources.author(second.vault, 'abort', {}))?.git?.commit, before);
  assert.equal(store.snapshot(installed.id)?.publication.revision, 'edition-2');
  assert.equal((await sources.import({ vault: installed.id })).revision, 'edition-3');
});

// Owner decision 2026-12-14: 發布 of a knowledge base on an OEP knowledge service also saves, commits and pushes it. The
// service is a local bare repository here; only the two Knowledge Server calls (open the repository, get push access)
// are replaced, so the save, commit and push are the real code paths of the three buttons.
test('publishing to a knowledge service saves, commits and pushes, stops safely and resumes where it stopped', async context => {
  const { root, store, sources } = fixture(context);
  const git = new GitRunner(join(root, 'git'));
  const remote = join(root, 'service.git');
  await git.run(['init', '--bare', '--template=', '--initial-branch=main', remote]);
  const head = async () => (await git.text(['ls-remote', remote, 'refs/heads/main'], { localTransport: true })).split('\t')[0];
  // A plain Git source fills the repository first, as the service's first edition.
  const other = await bind(sources, { kind: 'git', mode: 'init', remote });
  seed(store, other.vault, 'edition-1', 20);
  await sources.author(other.vault, 'save', { revision: 'edition-1' });
  await sources.author(other.vault, 'commit', { message: 'Publish synthetic edition 1' });
  await sources.author(other.vault, 'push', {});
  const repo = { id: randomUUID(), name: 'Synthetic service KB', kind: 'bi', kbId: other.kbId, remote, defaultBranch: 'main' };
  const openLab = sources.openLab as unknown as Record<string, unknown>;
  openLab.authorSource = async () => ({ source: { kind: 'service', serviceId: 'synthetic-service', repositoryId: repo.id, name: repo.name,
    repositoryKind: 'bi' }, repo, credential: undefined, branch: 'main' });
  let access: () => Promise<unknown> = async () => ({ repo, credential: undefined });
  let accessCalls = 0;
  openLab.authorAccess = async () => { accessCalls++; return access(); };
  const service = await bind(sources, { kind: 'service', serviceId: 'synthetic-service', mode: 'clone', repositoryId: repo.id, branch: 'main' });
  const worktree = join(root, 'plugin-data', 'oep.kb-sources', 'sources', 'c', service.sourceId.slice(0, 16));
  const local = (...args: string[]) => git.text(['-C', worktree, ...args]);
  const publish = (revision: string, version?: number) => sources.author(service.vault, 'push-edition', { revision, version });
  const failure = (issue: string, publishStep: string) => (error: unknown) => {
    const result = sourceFailure(error);
    assert.equal(result.issue, issue, JSON.stringify(result));
    assert.equal(result.publishStep, publishStep, JSON.stringify(result));
    return true;
  };

  // 發布 v2: saved, committed with an automatic message, pushed to the service's current branch.
  seed(store, service.vault, 'edition-2', 21);
  const pushed = await publish('edition-2', 2);
  assert.deepEqual(pushed?.published, { branch: 'main', commit: pushed?.git?.commit, committed: true });
  assert.equal(await head(), pushed?.git?.commit);
  assert.equal(await local('log', '-1', '--format=%s'), 'Publish v2 of Synthetic service KB');
  assert.equal(pushed?.git?.dirty, false);
  // 1.0.63 field check: `git status` in the working copy said 「ahead 1」 after a successful push, because the push goes
  // by address and left origin/main behind. The remote-tracking branch now follows the confirmed push.
  const tracking = async () => (await local('status', '--porcelain=v2', '--branch')).split(/\r?\n/).filter(line => /^# branch\.(upstream|ab) /.test(line));
  assert.deepEqual(await tracking(), ['# branch.upstream origin/main', '# branch.ab +0 -0']);
  assert.equal(await local('rev-parse', 'refs/remotes/origin/main'), pushed?.git?.commit);

  // Signed out (or offline) at the push: the edition stays committed here, and 重試推送 pushes it without a second commit.
  seed(store, service.vault, 'edition-3', 22);
  access = async () => { throw new SourceError('service-auth'); };
  let committed = '';
  await assert.rejects(publish('edition-3', 3), (error: unknown) => {
    failure('service-auth', 'push')(error);
    committed = String(sourceFailure(error).committed);
    return true;
  });
  assert.equal(await head(), pushed?.git?.commit);
  assert.equal(await local('rev-parse', 'HEAD'), committed);
  access = async () => ({ repo, credential: undefined });
  const resumed = await publish('edition-3', 3);
  assert.deepEqual(resumed?.published, { branch: 'main', commit: committed, committed: false });
  assert.equal(await head(), committed);
  assert.deepEqual(await tracking(), ['# branch.upstream origin/main', '# branch.ab +0 -0']);
  assert.equal(await local('rev-list', '--count', 'HEAD'), '3');
  // Pressing it again changes nothing: the branch is already at the commit.
  assert.equal((await publish('edition-3', 3))?.published?.commit, committed);

  // The service branch moved ahead: nothing is forced, the local commit is kept and 拉取 → 推送 is the way on.
  await sources.author(other.vault, 'pull', {});
  seed(store, other.vault, 'edition-4', 23);
  await sources.author(other.vault, 'save', { revision: 'edition-4' });
  await sources.author(other.vault, 'commit', { message: 'Publish synthetic edition 4' });
  await sources.author(other.vault, 'push', {});
  const theirs = await head();
  seed(store, service.vault, 'edition-5', 24);
  await assert.rejects(publish('edition-5', 5), failure('git-diverged', 'push'));
  assert.equal(await head(), theirs);
  const ours = await local('rev-parse', 'HEAD');
  assert.notEqual(ours, committed);
  assert.equal(await local('log', '-1', '--format=%s'), 'Publish v5 of Synthetic service KB');

  // Other uncommitted changes: stop before committing and leave them as they are.
  writeFileSync(join(worktree, 'notes.txt'), 'Synthetic local note\n');
  seed(store, service.vault, 'edition-6', 25);
  await assert.rejects(publish('edition-6', 6), failure('git-dirty', 'save'));
  assert.equal(await local('rev-parse', 'HEAD'), ours);
  assert.equal(readFileSync(join(worktree, 'notes.txt'), 'utf8'), 'Synthetic local note\n');
  assert.equal(await local('status', '--porcelain'), '?? notes.txt');
  rmSync(join(worktree, 'notes.txt'));

  // A merge in progress, then a HEAD that is not on a branch: stop before saving.
  assert.equal((await sources.author(service.vault, 'merge', {}))?.git?.merging, true);
  await assert.rejects(publish('edition-6', 6), failure('git-merging', 'check'));
  await sources.author(service.vault, 'abort', {});
  await local('checkout', '--quiet', '--detach');
  // Review follow-up: the status still loads on a detached HEAD, so 建置來源 stays usable to switch back to a branch.
  const detached = await sources.author(service.vault, 'status', {});
  assert.equal(detached?.git?.detached, true);
  assert.equal(detached?.git?.branch, undefined);
  assert.deepEqual(detached?.git?.branches, ['main']);
  assert.equal(detached?.git?.commit, ours);
  await assert.rejects(publish('edition-6', 6), failure('git-detached', 'check'));
  for (const action of ['pull', 'push', 'merge']) await assert.rejects(sources.author(service.vault, action, {}), expectIssue('git-detached'));
  // Re-check follow-up: nothing can be committed off a branch either.
  await assert.rejects(sources.author(service.vault, 'commit', { message: 'Detached work' }), expectIssue('git-detached'));
  const back = await sources.author(service.vault, 'branch', { branch: 'main' });
  assert.equal(back?.git?.branch, 'main');
  assert.equal(back?.git?.detached, false);
  assert.equal(await local('rev-parse', 'HEAD'), ours);
  assert.equal(await head(), theirs);

  // Plain Git and folder sources never push on publish.
  const before = accessCalls;
  seed(store, other.vault, 'edition-7', 26);
  const otherHead = (await sources.author(other.vault, 'status', {}))?.git?.commit;
  await assert.rejects(sources.author(other.vault, 'push-edition', { revision: 'edition-7', version: 7 }), expectIssue('invalid-input'));
  assert.equal((await sources.author(other.vault, 'status', {}))?.git?.commit, otherHead);
  assert.equal((await sources.author(other.vault, 'status', {}))?.git?.dirty, false);
  const folder = join(root, 'folder');
  mkdirSync(folder);
  const plain = await bind(sources, { kind: 'local', path: folder });
  seed(store, plain.vault, 'edition-8', 27);
  await assert.rejects(sources.author(plain.vault, 'push-edition', { revision: 'edition-8' }), expectIssue('invalid-input'));
  assert.deepEqual(readdirSync(folder), []);
  assert.equal(await head(), theirs);
  assert.equal(accessCalls, before);
});

test('the automatic publish commit message names the edition and the knowledge base only', () => {
  assert.equal(publishMessage(4, 'Synthetic KB', 'rev-abcdef0123456789'), 'Publish v4 of Synthetic KB');
  assert.equal(publishMessage(undefined, 'Synthetic KB', 'rev-abcdef0123456789'), 'Publish rev-abcdef01 of Synthetic KB');
  assert.equal(publishMessage(0, ' Synthetic\nKB ', 'edition-1'), 'Publish edition-1 of Synthetic KB');
  assert.equal(publishMessage(2, '', 'edition-1'), 'Publish v2');
});

test('Git push scans intermediate commits even when the credential file was removed at the tip', async context => {
  const { root, store, sources } = fixture(context);
  const git = new GitRunner(join(root, 'git'));
  const remote = join(root, 'remote.git');
  await git.run(['init', '--bare', '--template=', '--initial-branch=main', remote]);
  const author = await bind(sources, { kind: 'git', mode: 'init', remote });
  seed(store, author.vault, 'edition-1', 20);
  await sources.author(author.vault, 'save', { revision: 'edition-1' });
  await sources.author(author.vault, 'commit', { message: 'Commit canonical synthetic files' });
  const worktree = join(root, 'plugin-data', 'oep.kb-sources', 'sources', 'c', author.sourceId.slice(0, 16));
  const run = (...args: string[]) => git.run(['-C', worktree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args]);
  writeFileSync(join(worktree, 'synthetic.txt'), ['ghp', 'x'.repeat(40)].join('_'));
  await run('add', 'synthetic.txt');
  await run('commit', '-m', 'Add synthetic fixture');
  await run('rm', 'synthetic.txt');
  await run('commit', '-m', 'Remove synthetic fixture');
  await assert.rejects(sources.author(author.vault, 'push', {}), expectIssue('git-secret'));
  assert.equal(await git.text(['ls-remote', remote], { localTransport: true }), '');
});

test('a Git token stored for a builder page can be removed from the credential store, never touching the real one', context => {
  const parent = resolve('.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'kb-'));
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  context.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  // In-memory store only: this test must not reach Windows Credential Manager.
  const credentials = memoryCredentials();
  const sources = new KnowledgeSources(root, store, portable, credentials);
  const target = { remote: 'https://git.example.invalid/synthetic/knowledge.git', username: 'synthetic-user' };
  assert.equal(sources.gitCredential('status', target), false);
  assert.equal(sources.gitCredential('store', { ...target, token: 'synthetic-token-value' }), true);
  assert.equal(sources.gitCredential('status', target), true);
  assert.equal(credentials.map.size, 1);
  assert.equal(sources.gitCredential('clear', target), false);
  assert.equal(sources.gitCredential('status', target), false);
  assert.equal(credentials.map.size, 0);
  // A store without delete cannot pretend it removed the token.
  const readOnly = new KnowledgeSources(root, store, portable, { read: () => 'x', write: () => {} });
  assert.throws(() => readOnly.gitCredential('clear', target), (error: unknown) => error instanceof SourceError && error.issue === 'git-credentials');
});
