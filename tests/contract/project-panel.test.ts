import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from '../../scripts/phase0/probe-http.ts';
import { syntheticProjectGit } from '../fixtures/project-file-git.ts';
import { panelFixture, panelJSON } from '../fixtures/project-panel.ts';
import { syntheticMcpCertificate } from '../fixtures/mcp/tls.ts';

const windows = { skip: process.platform !== 'win32' };
const shPath = (path: string) => '"' + path.replaceAll('\\', '/') + '"';

test('project Git status, initialization, local and remote-tracking branch changes preserve dirty files', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  mkdirSync(root);
  const project = await fixture.project('Synthetic working project', root, { defaultBranch: 'main' });
  const git = (action: string, fields: object = {}, status = 200) => fixture.api.post(project.scope + '/project-git',
    { action, revision: project.revision, ...fields }).then(response => panelJSON(response, status));
  assert.deepEqual(await git('status'), { repository: false, nested: true });
  assert.equal((await git('push', {}, 409)).errorDetail.code, 'project-git-panel-not-repo');
  assert.equal((await git('init', { revision: project.revision + 1 }, 409)).errorDetail.code, 'project-folder-conflict');
  assert.equal((await git('init', {}, 409)).errorDetail.code, 'project-git-panel-nested');
  await git('init', { nested: true });
  assert.match(readFileSync(join(root, '.git/info/exclude'), 'utf8'), /^\/\.oep\/$/m);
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
  for (const name of ['-x', '..', 'two\nlines']) {
    assert.equal((await git('create', { name }, 400)).errorDetail.code, 'project-git-panel-branch-name');
  }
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
  const linked = join(fixture.scratch, 'linked');
  command('worktree', 'add', '--detach', linked);
  const worktree = await fixture.project('Synthetic linked worktree', linked);
  assert.equal((await panelJSON(await fixture.api.post(worktree.scope + '/project-git', { revision: worktree.revision, action: 'status' }), 409))
    .errorDetail.code, 'project-git-panel-worktree');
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
  assert.equal((await git('commit-push', { message: 'First synthetic commit', staging: (await git('status')).staging.digest })).committed, true);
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
  const rejected = await git('commit-push', { message: 'Local diverges', staging: (await git('status')).staging.digest });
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

test('the agent list returns the computer each project was opened on and the host state', windows, async t => {
  // Owner request 2026-12-11: the Projects list shows the computer name. Synthetic names only.
  const { scratch, api, project, data } = await panelFixture(t);
  const root = join(scratch, 'computer');
  mkdirSync(root);
  const alpha = await project('Synthetic alpha', root);
  const beta = await project('Synthetic beta', root);
  const folders = async () => Object.fromEntries((await panelJSON(await api.get('/api/agents'))).agents
    .filter((agent: { projectFolder: unknown }) => agent.projectFolder)
    .map((agent: { id: string; projectFolder: { computerName: string; hostAvailable: boolean } }) =>
      [agent.id, [agent.projectFolder.computerName, agent.projectFolder.hostAvailable]]));
  assert.deepEqual(await folders(), { [alpha.id]: [hostname(), true], [beta.id]: [hostname(), true] });
  {
    using db = new DatabaseSync(join(data, 'web.sqlite'));
    db.prepare("UPDATE assistant_project_computers SET computer_name='SYNTHETIC-PC-01' WHERE agent_id=?").run(alpha.id);
    db.prepare("UPDATE assistant_project_locations SET host_id='synthetic-retired-host' WHERE agent_id=?").run(beta.id);
  }
  assert.deepEqual(await folders(), { [alpha.id]: ['SYNTHETIC-PC-01', true], [beta.id]: [hostname(), false] });
  assert.equal((await panelJSON(await api.get(alpha.scope + '/project-host'))).computerName, 'SYNTHETIC-PC-01');
  assert.equal((await api.get(beta.scope + '/project-host')).status, 404);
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
  seed(parent, child, 'Legacy task without a binding revision', 'queued', undefined, true);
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

test('a review project stages only confirmed files and round-trips a trusted Git content filter', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  const peer = join(fixture.scratch, 'peer');
  mkdirSync(root);
  mkdirSync(peer);
  const repo = await fixture.project('Synthetic filtered review', root, { mode: 'review', defaultBranch: 'synthetic' });
  const git = (action: string, fields: object = {}, status = 200) => fixture.api.post(repo.scope + '/project-git',
    { action, revision: repo.revision, ...fields }).then(response => panelJSON(response, status));
  const config = join(fixture.scratch, 'trusted.cfg');
  const system = join(fixture.scratch, 'system.cfg');
  writeFileSync(system, '');
  const previous = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_SYSTEM = system;
  t.after(() => {
    if (previous.global === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = previous.global;
    if (previous.system === undefined) delete process.env.GIT_CONFIG_SYSTEM; else process.env.GIT_CONFIG_SYSTEM = previous.system;
  });
  const helper = join(fixture.scratch, 'filter.mjs');
  writeFileSync(helper, `import { text } from 'node:stream/consumers';
const data = await text(process.stdin);
process.stdout.write(process.argv[2] === 'clean' ? 'sealed:' + data : data.replace(/^sealed:/, ''));
`);
  const command = (operation: string) => `${shPath(process.execPath)} ${shPath(helper)} ${operation}`;
  const filter = (operation: string) => `filter.fixture.${operation}=${command(operation)}`;
  execFileSync('git', ['config', '--file', config, 'filter.fixture.clean', command('clean')]);
  execFileSync('git', ['config', '--file', config, 'filter.fixture.smudge', command('smudge')]);
  await git('init', { nested: true });
  const local = syntheticProjectGit(root);
  local('config', 'core.autocrlf', 'false');
  local('config', 'user.name', 'Synthetic');
  local('config', 'user.email', 'synthetic@example.invalid');
  const remote = join(fixture.scratch, 'origin.git');
  local('init', '--bare', remote);
  local('remote', 'add', 'origin', remote);
  const fetchHistory = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim();

  const file = join(root, 'example.dat');
  writeFileSync(join(root, '.gitattributes'), '*.dat filter=fixture\n');
  writeFileSync(file, 'first\n');
  mkdirSync(join(root, '.oep'));
  writeFileSync(join(root, '.oep/state.txt'), 'Synthetic private state\n');
  assert.equal(local('check-ignore', '.oep/state.txt'), '.oep/state.txt');
  // The pathspec still protects state if the exclude file is edited later.
  writeFileSync(join(root, '.git/info/exclude'), '');
  const confirmed = (await git('status')).staging;
  assert.deepEqual(confirmed.files, ['.gitattributes', 'example.dat']);
  writeFileSync(join(root, '.env'), 'SYNTHETIC_VALUE=example\n');
  assert.equal((await git('commit-push', { message: 'Stale selection', staging: confirmed.digest }, 409)).errorDetail.code,
    'project-git-panel-staging-changed');
  assert.equal(local('diff', '--cached', '--name-only'), '');
  assert.equal(fetchHistory('for-each-ref', '--format=%(refname)', 'refs/heads'), '');
  rmSync(join(root, '.env'));
  const commit = async (message: string, status = 200) => git('commit-push', { message, staging: (await git('status')).staging.digest }, status);
  // A repository setting for a trusted driver must never replace its owner-supplied command.
  local('config', 'filter.fixture.clean', 'oep-synthetic-missing-filter');
  assert.equal((await commit('First filtered commit')).committed, true);
  assert.equal(fetchHistory('show', 'refs/heads/synthetic:example.dat'), 'sealed:first');
  assert.equal(fetchHistory('ls-tree', '-r', '--name-only', 'refs/heads/synthetic'), '.gitattributes\nexample.dat');
  assert.equal((await commit('No actual changes', 409)).errorDetail.code, 'project-git-panel-nothing');
  local('add', '-f', '.oep/state.txt');
  assert.equal((await commit('Pre-staged OEP state', 409)).errorDetail.code, 'project-git-panel-state-staged');
  local('reset', '--', '.oep/state.txt');
  // An explicit regular branch switch materializes the worktree with the trusted smudge command.
  await git('create', { name: 'other', dirty: 'carry' });
  writeFileSync(file, 'second\n');
  await commit('Second filtered commit');
  await git('switch', { ref: 'refs/heads/synthetic', dirty: 'carry' });
  assert.equal(readFileSync(file, 'utf8'), 'first\n');

  const other = syntheticProjectGit(peer);
  other('remote', 'add', 'origin', remote);
  other('fetch', 'origin');
  other('-c', filter('smudge'), 'checkout', '-B', 'synthetic', 'origin/synthetic');
  writeFileSync(join(peer, 'example.dat'), 'from peer\n');
  other('-c', filter('clean'), 'commit', '-qam', 'Advance upstream');
  other('push', 'origin', 'synthetic');
  await git('pull');
  assert.equal(readFileSync(file, 'utf8'), 'from peer\n');
  assert.equal(fetchHistory('show', 'refs/heads/synthetic:example.dat'), 'sealed:from peer');

  local('config', 'filter.repo-only.clean', command('clean'));
  local('config', 'filter.repo-only.smudge', command('smudge'));
  writeFileSync(join(root, '.gitattributes'), '*.dat filter=repo-only\n');
  writeFileSync(file, 'must stay local\n');
  const before = fetchHistory('rev-parse', 'refs/heads/synthetic');
  assert.equal((await commit('Unsafe filter', 409)).errorDetail.code, 'project-git-panel-filter');
  assert.equal(local('diff', '--cached', '--name-only'), '');
  assert.equal(fetchHistory('rev-parse', 'refs/heads/synthetic'), before);
  local('checkout', '-b', 'unsafe');
  local('add', '.gitattributes', 'example.dat');
  local('commit', '-qm', 'Committed with the repository command in the terminal');
  local('-c', filter('smudge'), 'checkout', 'synthetic');
  assert.equal((await git('switch', { ref: 'refs/heads/unsafe', dirty: 'carry' }, 409)).errorDetail.code, 'project-git-panel-filter');
  assert.equal(local('branch', '--show-current'), 'synthetic');
});

test('Git cancellation stops its transport, drops disconnected queued writes, and keeps the scoped credential helper', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  mkdirSync(root);
  const local = syntheticProjectGit(root);
  const remote = join(fixture.scratch, 'origin.git');
  local('init', '--bare', remote);
  local('remote', 'add', 'origin', 'ssh://synthetic.invalid/fixture.git');
  local('config', 'ssh.variant', 'simple');
  local('config', 'core.symlinks', 'true');
  writeFileSync(join(root, 'note.txt'), 'fixture\n');
  local('add', '.');
  local('commit', '-qm', 'Initial synthetic commit');

  const config = join(fixture.scratch, 'trusted.cfg');
  const system = join(fixture.scratch, 'system.cfg');
  const started = join(fixture.scratch, 'started');
  const hold = join(fixture.scratch, 'hold');
  const credentialResult = join(fixture.scratch, 'credential-verified');
  const missing = join(fixture.scratch, 'missing');
  const wrapper = join(fixture.scratch, 'ssh.mjs');
  const credentials = join(fixture.scratch, 'credential.mjs');
  writeFileSync(system, '');
  writeFileSync(hold, 'Wait for cancellation');
  writeFileSync(credentials, `if (process.argv.at(-1) === 'get') process.stdout.write('username=fixture\\npassword=fixture-value\\n');\n`);
  execFileSync('git', ['config', '--file', config, 'credential.https://synthetic.invalid.helper',
    `!${shPath(process.execPath)} ${shPath(credentials)}`]);
  const keys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_SYSTEM = system;
  delete process.env.GIT_SSH;
  delete process.env.GIT_SSH_COMMAND;
  delete process.env.GIT_SSH_VARIANT;
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  });
  writeFileSync(wrapper, `import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(started)}, String(process.pid));
if (existsSync(${JSON.stringify(hold)})) await new Promise(resolve => setInterval(resolve, 2 ** 30));
if (existsSync(${JSON.stringify(missing)})) { console.error('Repository not found'); process.exit(1); }
const credential = execFileSync('git', ['credential', 'fill'], {
  input: 'protocol=https\\nhost=synthetic.invalid\\n\\n', encoding: 'utf8',
});
if (!credential.includes('username=fixture\\n')) process.exit(2);
writeFileSync(${JSON.stringify(credentialResult)}, 'verified');
const child = spawnSync('git', ['receive-pack', ${JSON.stringify(remote)}], { stdio: 'inherit' });
process.exit(child.status ?? 1);
`);
  local('config', 'core.sshCommand', `${shPath(process.execPath)} ${shPath(wrapper)}`);
  const repo = await fixture.project('Synthetic cancellable review', root, { mode: 'review' });
  const git = (action: string, fields: object = {}, signal?: AbortSignal) => fixture.api.post(repo.scope + '/project-git',
    { action, revision: repo.revision, ...fields }, signal);
  const operationId = randomUUID();
  const pushing = git('push', { operationId }, AbortSignal.timeout(30_000));
  // Attach a rejection handler while the fixture waits for the transport marker.
  void pushing.catch(() => {});
  const pid = await until(async () => existsSync(started) ? Number(readFileSync(started, 'utf8')) || undefined : undefined, 15_000);
  const { agents } = await panelJSON(await fixture.api.get('/api/agents'));
  const { revision } = agents.find(({ id }: { id: string }) => id === repo.id);
  const detach = () => fixture.api.post(repo.scope, { action: 'edit', revision, projectFolder: null });
  assert.equal((await panelJSON(await detach(), 409)).errorDetail.code, 'project-folder-busy');
  const queued = new AbortController();
  const create = git('create', { name: 'should-not-exist', operationId: randomUUID() }, queued.signal);
  const disconnected = assert.rejects(create);
  await delay(200);
  queued.abort();
  await disconnected;
  // A fresh panel has no operation ID in memory.
  assert.deepEqual(await panelJSON(await git('status')), { operationId });
  await panelJSON(await git('cancel'));
  assert.equal((await panelJSON(await pushing, 409)).errorDetail.code, 'project-git-panel-cancelled');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  rmSync(hold);
  process.env.GIT_SSH_COMMAND = `${shPath(process.execPath)} ${shPath(wrapper)}`;
  local('config', 'core.sshCommand', 'oep-synthetic-missing-ssh');
  await panelJSON(await git('push', {}, AbortSignal.timeout(20_000)));
  assert.ok(existsSync(credentialResult));
  writeFileSync(missing, 'Synthetic access denial');
  assert.equal((await panelJSON(await git('push'), 403)).errorDetail.code, 'project-git-panel-auth');
  assert.equal(local('branch', '--list', 'should-not-exist'), '');
  await panelJSON(await git('create', { name: 'lock-is-free' }));
  assert.equal(local('branch', '--show-current'), 'lock-is-free');
  await panelJSON(await detach());
});

test('Git follows an initial HTTPS redirect to a bare remote and uses the repository symlink setting', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  mkdirSync(root);
  const local = syntheticProjectGit(root);
  const remote = join(fixture.scratch, 'actual.git');
  local('init', '--bare', remote);
  execFileSync('git', ['--git-dir', remote, 'config', 'http.receivepack', 'true']);
  let redirects = 0;
  let authenticated = 0;
  const access = 'Basic ' + Buffer.from('fixture:fixture-value').toString('base64');
  const server = createServer(syntheticMcpCertificate(fixture.scratch), (request, response) => {
    const url = new URL(request.url!, 'https://127.0.0.1');
    if (url.pathname.startsWith('/slow.git/')) {
      response.writeHead(200, { 'Content-Type': 'application/x-git-receive-pack-advertisement' }).flushHeaders();
      return;
    }
    if (url.pathname.startsWith('/moved.git/')) {
      redirects++;
      response.writeHead(301, { Location: url.pathname.replace('/moved.git/', '/actual.git/') + url.search }).end();
      return;
    }
    if (request.headers.authorization !== access) {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="synthetic"' }).end();
      return;
    }
    authenticated++;
    const git = spawn('git', ['http-backend'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_PROJECT_ROOT: fixture.scratch, GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: url.pathname, REQUEST_METHOD: request.method, QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: request.headers['content-type'], CONTENT_LENGTH: request.headers['content-length'],
    } });
    git.on('error', () => response.writeHead(500).end());
    git.stdin.on('error', () => { /* A failed CGI request can stop reading the upload. */ });
    request.pipe(git.stdin);
    void buffer(git.stdout).then(output => {
      const end = output.indexOf('\r\n\r\n');
      if (end < 0) { if (!response.headersSent) response.writeHead(500).end(); return; }
      for (const line of output.subarray(0, end).toString().split('\r\n')) {
        const colon = line.indexOf(':');
        if (colon === -1) continue;
        const key = line.slice(0, colon);
        const value = line.slice(colon + 1).trim();
        if (key.toLowerCase() === 'status') response.statusCode = Number(value.split(' ')[0]);
        else response.setHeader(key, value);
      }
      response.end(output.subarray(end + 4));
    }, () => response.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = join(fixture.scratch, 'trusted.cfg');
  const system = join(fixture.scratch, 'system.cfg');
  writeFileSync(system, '');
  execFileSync('git', ['config', '--file', system, 'filter.lfs.process', 'git-lfs filter-process']);
  const helper = join(fixture.scratch, 'credentials.mjs');
  writeFileSync(helper, `if (process.argv.at(-1) === 'get') process.stdout.write('username=fixture\\npassword=fixture-value\\n');\n`);
  execFileSync('git', ['config', '--file', config, `credential.${origin}.helper`, `!${shPath(process.execPath)} ${shPath(helper)}`]);
  const previous = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_SYSTEM = system;
  t.after(() => {
    if (previous.global === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = previous.global;
    if (previous.system === undefined) delete process.env.GIT_CONFIG_SYSTEM; else process.env.GIT_CONFIG_SYSTEM = previous.system;
  });
  local('config', `credential.${origin}.helper`, '!false');
  local('config', 'http.sslVerify', 'false');
  local('remote', 'add', 'origin', origin + '/moved.git');
  writeFileSync(join(root, 'target.txt'), 'exact target\n');
  local('add', '.');
  local('commit', '-qm', 'Prepare the bare remote');
  const repo = await fixture.project('Synthetic HTTPS project', root, { mode: 'review' });
  const git = (action: string, fields: object = {}) => fixture.api.post(repo.scope + '/project-git',
    { action, revision: repo.revision, ...fields }, AbortSignal.timeout(20_000)).then(response => panelJSON(response));
  await git('push');
  assert.ok(redirects > 0);
  assert.ok(authenticated > 0);
  assert.equal(execFileSync('git', ['--git-dir', remote, 'show', 'refs/heads/synthetic:target.txt'], { encoding: 'utf8' }).trim(), 'exact target');

  await t.test('checkout follows the same symlink setting as Git in the terminal', async () => {
    const target = join(fixture.scratch, 'link-target');
    writeFileSync(target, 'target.txt');
    const blob = local('hash-object', '-w', target);
    local('config', 'core.symlinks', 'false');
    local('checkout', '-b', 'link');
    local('update-index', '--add', '--cacheinfo', `120000,${blob},link.txt`);
    local('commit', '-qm', 'Add a symbolic link');
    local('checkout', '--', 'link.txt');
    await git('push');
    await git('switch', { ref: 'refs/heads/synthetic' });
    local('config', 'core.symlinks', 'true');
    const terminal = join(fixture.scratch, 'terminal');
    local('clone', '-q', '--no-checkout', remote, terminal);
    const direct = spawnSync('git', ['-C', terminal, '-c', 'core.symlinks=true', 'switch', '--track', 'origin/link'], { encoding: 'utf8' });
    const response = await fixture.api.post(repo.scope + '/project-git', { action: 'switch', revision: repo.revision, ref: 'refs/heads/link' });
    if (direct.status === 0) {
      await panelJSON(response);
      const panelLink = join(root, 'link.txt');
      const directLink = join(terminal, 'link.txt');
      const native = lstatSync(directLink, { throwIfNoEntry: false });
      assert.equal(lstatSync(panelLink, { throwIfNoEntry: false })?.isSymbolicLink(), native?.isSymbolicLink());
      if (native?.isSymbolicLink()) assert.equal(readlinkSync(panelLink), 'target.txt');
    } else {
      assert.match(direct.stderr, /symlink/i);
      await panelJSON(response, 409);
    }
  });
  await t.test('an HTTPS transport that stops sending bytes releases the Git writer', async () => {
    local('remote', 'set-url', 'origin', origin + '/slow.git');
    const status = await fixture.api.post(repo.scope + '/project-git', { action: 'push', revision: repo.revision }, AbortSignal.timeout(145_000));
    assert.equal((await panelJSON(status, 502)).errorDetail.code, 'project-git-offline');
    local('remote', 'set-url', 'origin', origin + '/moved.git');
    await git('push');
  });
});

test('nested repositories stay out of panel commits and a failed commit preserves the real index', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  mkdirSync(root);
  const local = syntheticProjectGit(root);
  const remote = join(fixture.scratch, 'origin.git');
  local('init', '--bare', remote);
  local('remote', 'add', 'origin', remote);
  local('config', 'user.name', 'Synthetic');
  local('config', 'user.email', 'synthetic@example.invalid');
  writeFileSync(join(root, 'initial.txt'), 'first\n');
  local('add', '.');
  local('commit', '-qm', 'Initial');
  const nested = join(root, 'sub');
  mkdirSync(nested);
  const inner = syntheticProjectGit(nested);
  writeFileSync(join(nested, 'inner.txt'), 'nested checkout\n');
  inner('add', '.');
  inner('commit', '-qm', 'Nested history');
  writeFileSync(join(root, 'included.txt'), 'reviewed\n');
  assert.match(local('status', '--porcelain=v2', '--untracked-files=all'), /\? sub\//);
  const repo = await fixture.project('Synthetic nested project', root, { mode: 'review' });
  const git = (action: string, fields: object = {}, status = 200) => fixture.api.post(repo.scope + '/project-git',
    { action, revision: repo.revision, ...fields }).then(response => panelJSON(response, status));
  const pending = (await git('status')).staging;
  assert.deepEqual(pending.files, ['included.txt']);
  assert.equal((await git('commit-push', { message: 'Include file only', staging: pending.digest })).committed, true);
  assert.equal(execFileSync('git', ['--git-dir', remote, 'ls-tree', '--name-only', 'refs/heads/synthetic'], { encoding: 'utf8' }).trim(),
    'included.txt\ninitial.txt');
  assert.equal(local('diff', '--cached', '--name-only'), '');

  writeFileSync(join(root, 'pre-staged.txt'), 'keep this in index\n');
  local('add', 'pre-staged.txt');
  writeFileSync(join(root, 'candidate.txt'), 'stage only in the temporary index\n');
  const indexPath = join(root, '.git/index');
  const indexBefore = readFileSync(indexPath);
  const reviewed = (await git('status')).staging;
  assert.deepEqual(reviewed.files, ['candidate.txt', 'pre-staged.txt']);
  const lock = indexPath + '.lock';
  writeFileSync(lock, 'A concurrent command owns this');
  const locked = await git('commit-push', { message: 'Blocked', staging: reviewed.digest }, 409);
  assert.equal(locked.errorDetail.code, 'project-git-panel-index-lock');
  assert.equal(readFileSync(lock, 'utf8'), 'A concurrent command owns this');
  rmSync(lock);
  local('config', 'user.name', '');
  await git('commit-push', { message: 'Invalid author', staging: reviewed.digest }, 409);
  assert.deepEqual(readFileSync(indexPath), indexBefore);
  assert.equal(local('diff', '--cached', '--name-only'), 'pre-staged.txt');
  assert.equal(existsSync(lock), false);
  local('config', 'user.name', 'Synthetic');
  assert.equal((await git('commit-push', { message: 'Retry', staging: reviewed.digest })).committed, true);
  assert.equal(local('diff', '--cached', '--name-only'), '');

  for (const upstream of ['refs/heads/branch:other', 'refs/heads/branches/*', 'refs/heads/..']) {
    local('config', 'branch.synthetic.merge', upstream);
    assert.equal((await git('push', {}, 409)).errorDetail.code, 'project-git-panel-upstream-invalid');
  }
});

test('Git installs the reviewed index after a Windows reader releases it, or reports how to recover', windows, async t => {
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  mkdirSync(root);
  const local = syntheticProjectGit(root);
  const remote = join(fixture.scratch, 'origin.git');
  local('init', '--bare', remote);
  local('remote', 'add', 'origin', remote);
  local('config', 'user.name', 'Synthetic');
  local('config', 'user.email', 'synthetic@example.invalid');
  writeFileSync(join(root, 'initial.txt'), 'initial\n');
  local('add', 'initial.txt');
  local('commit', '-qm', 'Track fixture file');
  const repo = await fixture.project('Synthetic index sharing', root);
  const git = (action: string, fields: object = {}) => fixture.api.post(repo.scope + '/project-git',
    { action, revision: repo.revision, ...fields }).then(response => panelJSON(response));
  const index = join(root, '.git', 'index');

  for (const releaseDuringRetry of [true, false]) {
    await t.test(releaseDuringRetry ? 'transient sharing violation' : 'persistent sharing violation', async () => {
      const name = releaseDuringRetry ? 'retry' : 'recovery';
      const ready = join(fixture.scratch, name + '-ready');
      const release = join(fixture.scratch, name + '-release');
      const path = name + '.txt';
      const head = local('rev-parse', 'HEAD');
      writeFileSync(join(root, path), 'reviewed\n');
      const staging = (await git('status')).staging.digest;
      const reader = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
$index = [IO.File]::Open($env:OEP_FIXTURE_INDEX, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
try {
  [IO.File]::WriteAllText($env:OEP_FIXTURE_READY, 'ready')
  while (![IO.File]::Exists($env:OEP_FIXTURE_RELEASE)) { Start-Sleep -Milliseconds 20 }
} finally { $index.Dispose() }
`], { windowsHide: true, stdio: 'ignore', env: { ...process.env,
        OEP_FIXTURE_INDEX: index, OEP_FIXTURE_READY: ready, OEP_FIXTURE_RELEASE: release } });
      const exited = once(reader, 'exit');
      void exited.catch(() => {});
      let pending: ReturnType<typeof git> | undefined;
      try {
        await until(async () => existsSync(ready) || undefined);
        pending = git('commit-push', { message: name, staging });
        void pending.catch(() => {});
        await until(async () => local('rev-parse', 'HEAD') !== head || undefined);
        if (releaseDuringRetry) {
          await delay(300);
          const scratchIndex = readdirSync(fixture.data).find(entry => entry.startsWith('project-git-index-'));
          assert.ok(scratchIndex, 'index installation still waits on the reader');
          const { mtimeMs } = statSync(join(fixture.data, scratchIndex, 'index'));
          writeFileSync(release, 'release');
          assert.deepEqual(await pending, { committed: true });
          assert.ok(Math.abs(statSync(index).mtimeMs - mtimeMs) < 1, 'installed index keeps the reviewed index mtime');
          assert.equal(local('show', `refs/remotes/origin/synthetic:${path}`), 'reviewed');
          assert.equal(local('ls-remote', remote, 'refs/heads/synthetic'), `${local('rev-parse', 'HEAD')}\trefs/heads/synthetic`);
        } else {
          const result = await pending;
          assert.equal(result.committed, true);
          assert.equal(result.issue.code, 'project-git-panel-index-outdated');
          assert.doesNotMatch(local('ls-files'), /recovery\.txt/);
          writeFileSync(release, 'release');
          assert.deepEqual(await exited, [0, null]);
          local('reset');
          assert.equal(local('show', `HEAD:${path}`), 'reviewed');
        }
        assert.equal(existsSync(index + '.lock'), false);
        assert.equal(local('status', '--short'), '');
      } finally {
        writeFileSync(release, 'release');
        try { await until(async () => reader.exitCode !== null || reader.signalCode !== null || undefined, 5_000); }
        catch { reader.kill(); }
        await pending?.catch(() => {});
      }
    });
  }
});

test('Git LFS push runs only when the repository has LFS objects', windows, async t => {
  if (spawnSync('git', ['lfs', 'version'], { stdio: 'ignore' }).status !== 0) {
    t.skip('Git LFS is unavailable');
    return;
  }
  const fixture = await panelFixture(t);
  const root = join(fixture.scratch, 'working');
  mkdirSync(root);
  const local = syntheticProjectGit(root);
  const remote = join(fixture.scratch, 'origin.git');
  local('init', '--bare', remote);
  local('remote', 'add', 'origin', remote);
  local('config', 'user.name', 'Synthetic');
  local('config', 'user.email', 'synthetic@example.invalid');
  const config = join(fixture.scratch, 'trusted.cfg');
  const trace = join(fixture.scratch, 'trace.jsonl');
  writeFileSync(trace, '');
  execFileSync('git', ['config', '--file', config, 'trace2.eventTarget', trace]);
  execFileSync('git', ['config', '--file', config, 'filter.lfs.process', 'git-lfs filter-process']);
  const previous = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = config;
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = previous;
  });
  const pushes = () => readFileSync(trace, 'utf8').split('\n').filter(line => {
    if (!line) return false;
    const event = JSON.parse(line) as { event: string; argv?: string[] };
    return event.event === 'start' && event.argv?.some((arg, i, args) => arg === 'lfs' && args[i + 1] === 'push');
  }).length;
  writeFileSync(join(root, 'ordinary.txt'), 'no LFS objects\n');
  local('add', '.');
  local('commit', '-qm', 'Ordinary commit');
  const repo = await fixture.project('Synthetic LFS project', root);
  const git = (action: string, fields: object = {}) => fixture.api.post(repo.scope + '/project-git',
    { action, revision: repo.revision, ...fields }).then(response => panelJSON(response));
  await git('push');
  assert.ok(readFileSync(trace, 'utf8').includes('"event":"start"'));
  assert.equal(pushes(), 0);

  const payload = Buffer.from([0, 1, 2, 3, 4]);
  writeFileSync(join(root, '.gitattributes'), '*.dat filter=lfs diff=lfs merge=lfs -text\n');
  writeFileSync(join(root, 'example.dat'), payload);
  const { staging } = await git('status');
  assert.equal((await git('commit-push', { message: 'Add LFS object', staging: staging.digest })).committed, true);
  assert.equal(pushes(), 1);
  const oid = createHash('sha256').update(payload).digest('hex');
  const pointer = execFileSync('git', ['--git-dir', remote, 'show', 'refs/heads/synthetic:example.dat'], { encoding: 'utf8' });
  assert.ok(pointer.includes(`oid sha256:${oid}`));
  assert.deepEqual(readFileSync(join(remote, 'lfs/objects', oid.slice(0, 2), oid.slice(2, 4), oid)), payload);
});
