import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { syntheticProjectGit } from '../fixtures/project-file-git.ts';
import { panelFixture, panelJSON } from '../fixtures/project-panel.ts';

const windows = { skip: process.platform !== 'win32' };

test('project Git status, initialization, local and remote-tracking branch changes preserve dirty files', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  mkdirSync(root);
  const project = await fixture.project('Synthetic working project', root, { defaultBranch: 'main' });
  const git = (action: string, fields: object = {}, status = 200) => fixture.api.post(project.scope + '/project-git',
    { action, revision: project.revision, ...fields }).then(response => panelJSON(response, status));
  assert.deepEqual(await git('status'), { repository: false });
  assert.equal((await git('push', {}, 409)).errorDetail.code, 'project-git-panel-not-repo');
  assert.equal((await git('init', { revision: project.revision + 1 }, 409)).errorDetail.code, 'project-folder-conflict');
  await git('init');
  assert.equal((await git('status')).branch, 'main');
  assert.equal((await git('init', {}, 409)).errorDetail.code, 'project-git-panel-initialized');
  const command = syntheticProjectGit(root);
  command('symbolic-ref', 'HEAD', 'refs/heads/main');
  command('config', 'core.autocrlf', 'false');
  const note = join(root, 'note.txt');
  writeFileSync(note, 'base\n');
  command('add', '.');
  command('commit', '-qm', 'Initial synthetic commit');
  assert.equal((await git('push', {}, 409)).errorDetail.code, 'project-git-panel-no-remote');
  await git('create', { name: 'compatible' });
  assert.equal(command('branch', '--show-current'), 'compatible');
  await git('create', { name: 'conflict' });
  writeFileSync(note, 'other branch\n');
  command('commit', '-qam', 'Independent edit');
  await git('switch', { ref: 'refs/heads/main' });
  writeFileSync(note, 'working edit\nsecond line\n');
  writeFileSync(join(root, 'untracked.txt'), 'keep me');
  const { branch, dirty, localBranches, working, comparison } = await git('status');
  assert.equal(branch, 'main');
  assert.equal(dirty, true);
  assert.deepEqual(localBranches.map(({ name }: { name: string }) => name), ['compatible', 'conflict', 'main']);
  assert.deepEqual(working, { added: 3, removed: 1 });
  assert.deepEqual(comparison, { ref: 'main', added: 3, removed: 1 });
  assert.deepEqual(await git('diff', { base: 'head', path: 'note.txt' }),
    { kind: 'diff', before: 'base\n', after: 'working edit\nsecond line\n' });
  assert.equal((await git('switch', { ref: 'refs/heads/compatible' }, 409)).errorDetail.code, 'project-git-panel-dirty');
  await git('switch', { ref: 'refs/heads/compatible', dirty: 'carry' });
  assert.equal(readFileSync(note, 'utf8'), 'working edit\nsecond line\n');
  assert.equal((await git('switch', { ref: 'refs/heads/conflict', dirty: 'carry' }, 409)).errorDetail.code, 'project-git-panel-blocked');
  assert.equal(command('branch', '--show-current'), 'compatible');
  assert.equal((await git('switch', { ref: 'refs/heads/conflict', dirty: 'stash' })).stashed, true);
  assert.equal(command('branch', '--show-current'), 'conflict');
  assert.equal(command('show', 'stash@{0}:note.txt'), 'working edit\nsecond line');
  assert.equal(command('show', 'stash@{0}^3:untracked.txt'), 'keep me');
  assert.equal(command('status', '--porcelain'), '');

  const remote = join(fixture.scratch, 'origin.git');
  command('init', '--bare', remote);
  command('remote', 'add', 'origin', remote);
  command('push', 'origin', 'main:refs/heads/remote-only');
  command('fetch', 'origin');
  assert.deepEqual((await git('status')).remoteBranches, [{ ref: 'refs/remotes/origin/remote-only', name: 'remote-only', remote: 'origin' }]);
  await git('switch', { ref: 'refs/remotes/origin/remote-only' });
  assert.equal(command('branch', '--show-current'), 'remote-only');
  assert.equal(command('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/remote-only');
  writeFileSync(join(root, 'large.txt'), 'synthetic line\n'.repeat(70_000));
  assert.deepEqual((await git('status')).working, { added: 70_000, removed: 0 });
  assert.deepEqual(await git('diff', { base: 'head', path: 'large.txt' }), { kind: 'large' });
});

test('project Git commits and pushes to an upstream and only fast-forwards on pull', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  const peer = join(fixture.scratch, 'peer');
  mkdirSync(root);
  mkdirSync(peer);
  const command = syntheticProjectGit(root);
  const other = syntheticProjectGit(peer);
  const remote = join(fixture.scratch, 'origin.git');
  command('init', '--bare', remote);
  command('remote', 'add', 'origin', remote);
  command('config', 'user.name', 'Synthetic');
  command('config', 'user.email', 'synthetic@example.invalid');
  command('config', 'core.autocrlf', 'false');
  const note = join(root, 'note.txt');
  writeFileSync(note, 'second\n');
  const project = await fixture.project('Synthetic pushing project', root, { mode: 'direct', confirmDirect: true });
  const git = (action: string, fields: object = {}, status = 200) => fixture.api.post(project.scope + '/project-git',
    { action, revision: project.revision, ...fields }).then(response => panelJSON(response, status));
  assert.equal((await git('pull', {}, 409)).errorDetail.code, 'project-git-panel-no-upstream');
  assert.equal((await git('commit-push', { message: 'First synthetic commit' })).committed, true);
  assert.equal(command('log', '-1', '--format=%s'), 'First synthetic commit');
  assert.equal(command('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/synthetic');
  assert.equal((await git('status')).ahead, 0);
  assert.equal((await git('status')).behind, 0);

  other('remote', 'add', 'origin', remote);
  other('fetch', 'origin');
  other('checkout', '-B', 'synthetic', 'origin/synthetic');
  writeFileSync(join(peer, 'remote-advance.txt'), 'third\n');
  other('add', '.');
  other('commit', '-qm', 'Peer advance');
  other('push', 'origin', 'synthetic');
  await git('pull');
  assert.equal(readFileSync(join(root, 'remote-advance.txt'), 'utf8'), 'third\n');
  writeFileSync(note, 'fourth\n');
  command('commit', '-qam', 'Local advance');
  assert.equal((await git('status')).ahead, 1);
  await git('push');

  other('pull', '--ff-only');
  writeFileSync(join(peer, 'remote-advance.txt'), 'peer divergence\n');
  other('commit', '-qam', 'Peer diverges');
  other('push', 'origin', 'synthetic');
  writeFileSync(note, 'local divergence\n');
  const rejected = await git('commit-push', { message: 'Local diverges' });
  assert.equal(rejected.committed, true);
  assert.equal(rejected.issue.code, 'project-git-panel-rejected');
  assert.equal(command('log', '-1', '--format=%s'), 'Local diverges');
  assert.equal((await git('push', {}, 409)).errorDetail.code, 'project-git-panel-rejected');
  assert.equal((await git('pull', {}, 409)).errorDetail.code, 'project-git-panel-diverged');
  const divergent = await git('status');
  assert.equal(divergent.ahead, 1);
  assert.equal(divergent.behind, 1);
  assert.equal(command('log', '-1', '--format=%s'), 'Local diverges');
  assert.equal(readFileSync(note, 'utf8'), 'local divergence\n');
});

test('the host and project lineage endpoints verify pairing and scope, and lineage sends live updates', windows, async t => {
  const { scratch, api, project, seed } = await panelFixture(t);
  const root = join(scratch, 'working');
  const other = join(scratch, 'other');
  mkdirSync(root);
  mkdirSync(other);
  const parent = await project('Synthetic parent', root);
  const child = await project('Synthetic child', root);
  const unrelated = await project('Synthetic unrelated', other);
  assert.deepEqual(await panelJSON(await api.get(parent.scope + '/project-host')), {
    id: 'local', kind: 'local', computerName: hostname(), label: 'This computer', canOpenFolder: true,
  });
  const stale = await api.post(parent.scope + '/project-host/open', { revision: parent.revision + 1 });
  assert.equal((await panelJSON(stale, 409)).errorDetail.code, 'project-folder-conflict');
  assert.equal((await fetch(api.origin + parent.scope + '/project-host')).status, 401);
  assert.equal((await fetch(api.origin + parent.scope + '/project-lineage')).status, 401);
  assert.equal((await api.get('/api/agents/main/project-host')).status, 404);
  assert.equal((await panelJSON(await api.post(child.scope + '/project-git', { revision: child.revision, action: 'init' }), 403))
    .errorDetail.code, 'project-git-panel-read-only');
  const finished = seed(parent, child, 'Synthetic finished task', 'succeeded', 'codex_cli');
  const running = seed(parent, child, 'synthetic-redaction-marker task', 'running');
  const queued = seed(parent, child, 'Synthetic queued task', 'queued');
  const outside = seed(unrelated, unrelated, 'Another project task', 'queued');
  const getLineage = (scope: string) => api.get(scope + '/project-lineage').then(response => panelJSON(response));
  for (const { scope } of [parent, child]) {
    const { runs } = await getLineage(scope);
    assert.deepEqual(new Set(runs.map(({ id }: { id: string }) => id)), new Set([finished, running, queued]));
    const finishedRun = runs.find(({ id }: { id: string }) => id === finished);
    assert.equal(finishedRun.provider, 'codex_cli');
    assert.equal(finishedRun.title, 'Synthetic finished task');
    assert.equal(finishedRun.status, 'succeeded');
    assert.ok(finishedRun.finishedAt >= finishedRun.startedAt);
    const activeRun = runs.find(({ id }: { id: string }) => id === running);
    assert.equal(activeRun.title, '[redacted] task');
    assert.equal(activeRun.status, 'running');
    assert.ok(activeRun.startedAt >= activeRun.createdAt);
  }
  assert.equal((await getLineage(unrelated.scope)).runs[0].id, outside);
  const stream = await api.get(parent.scope + '/project-lineage/events', AbortSignal.timeout(15_000));
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body!.getReader();
  try {
    assert.match(Buffer.from((await reader.read()).value!).toString(), /data: \{\}/);
    await panelJSON(await api.post(`/api/delegations/${queued}/cancel`, {}));
    assert.match(Buffer.from((await reader.read()).value!).toString(), /data: \{\}/);
    assert.equal((await getLineage(parent.scope)).runs.find(({ id }: { id: string }) => id === queued).status, 'cancelled');
  } finally { await reader.cancel(); }
});
