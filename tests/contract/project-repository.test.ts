import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { findGit } from '../../apps/adapter/src/knowledge-git/git.ts';
import { GitReferences, parseGitReference } from '../../apps/adapter/src/runs/git-references.ts';
import { localProjectHost, projectHost, projectHostChoices, projectHosts } from '../../apps/adapter/src/runs/project-host.ts';
import { cloneFailure, displayRemote, ProjectGit, ProjectRepositories, projectCredentialRef, projectRepoUrl,
  type Secrets } from '../../apps/adapter/src/runs/project-repository.ts';
import { attachmentGitFixture } from '../fixtures/attachment-git.ts';

// Builds a remote URL with user info at run time, like the custom MCP fixtures, so no credential-shaped literal is stored.
function withUserInfo(href: string, username: string, password = '') {
  const url = new URL(href);
  url.username = username;
  url.password = password;
  return url.href;
}

const code = (expected: string) => (issue: unknown) => issue instanceof HttpError && issue.detail.code === expected;
const token = 'synthetic-token-7f3a9c';

test('read-only Git attachment keeps each fetched revision and removes only the managed cache', { skip: !findGit() }, async (t) => {
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'attachment-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const fixture = attachmentGitFixture(join(root, 'fixture'));
  const source = parseGitReference({ url: fixture.url });
  const data = join(root, 'nested data path', 'synthetic workbench');
  mkdirSync(data, { recursive: true });
  const cache = new GitReferences(data, fixture.git);
  const signal = AbortSignal.timeout(30_000);
  const first = await cache.attach(source, undefined, signal, async folder => folder);
  fixture.update('Synthetic second version\n');
  const second = await cache.attach(source, undefined, signal, async folder => folder);
  assert.deepEqual(fixture.operations, ['clone', 'fetch']);
  assert.deepEqual(readdirSync(first), ['README.md']);
  assert.notEqual(first, second);
  assert.equal(readFileSync(join(first, 'README.md'), 'utf8').trim(), 'Synthetic first version');
  assert.equal(readFileSync(join(second, 'README.md'), 'utf8').trim(), 'Synthetic second version');
  assert.equal(cache.remove(source, () => true), true);
  assert.equal(existsSync(dirname(first)), false);
  assert.equal(existsSync(fixture.remote), true);

  const restricted = new GitReferences(data, { output(args, credential, signal, cwd) {
    if (args.includes('ls-tree')) return Promise.resolve(Buffer.from('100644 blob ' + 'a'.repeat(40) + ' 52428801\tlarge.bin\0'));
    return fixture.git.output(args, credential, signal, cwd);
  } });
  await assert.rejects(restricted.attach(source, undefined, signal, async () => assert.fail('oversized Git tree was saved')),
    code('attachment-git-size'));
  assert.equal(restricted.cached(source), false);
});

function scratch(t: { after: (fn: () => void) => void }) {
  const base = resolve('.phase0/tmp');
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'oep-project-repository-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

function memorySecrets() {
  const values = new Map<string, unknown>();
  const secrets: Secrets = {
    read: ref => values.get(ref),
    write: (ref, value) => { if (value) values.set(ref, value); else values.delete(ref); },
  };
  return { values, secrets };
}

test('project repository URLs accept HTTPS and SSH only', () => {
  for (const url of ['https://example.invalid/team/repo.git', 'ssh://git@example.invalid:2222/team/repo.git',
    'git@example.invalid:team/repo.git', 'example.invalid:team/repo.git']) {
    assert.ok(projectRepoUrl(url), url);
  }
  for (const url of ['file:///C:/synthetic/repo.git', 'FILE://server/share/repo', 'ext::sh -c id', 'fd::17', 'git://example.invalid/repo.git',
    'http://example.invalid/repo.git', withUserInfo('https://example.invalid/repo.git', 'synthetic', 'fixture'),
    withUserInfo('https://example.invalid/repo.git', 'synthetic'),
    'https://example.invalid/repo.git?x=1', 'https://example.invalid/', 'ssh://-oProxyCommand=calc/repo', 'ssh://example.invalid/-repo',
    '-oProxyCommand=calc:repo', 'git@-host:repo', 'C:\\synthetic\\repo', 'C:/synthetic/repo', '\\\\server\\share\\repo', '/srv/repo.git',
    'https://example.invalid/repo .git', 'https://example.invalid/repo\n.git', '', 42, null]) {
    assert.equal(projectRepoUrl(url), undefined, String(url));
  }
  assert.equal(displayRemote(withUserInfo('https://example.invalid/team/repo.git', 'synthetic', 'fixture')),
    'https://example.invalid/team/repo.git');
  assert.equal(displayRemote('git@example.invalid:team/repo.git'), 'git@example.invalid:team/repo.git');
  assert.equal(displayRemote('C:/synthetic/repo'), null);
  assert.match(projectCredentialRef('agent-synthetic'), /^[a-f0-9]{32}$/);
});

test('the project host interface has one local host that runs the orchestrator', async () => {
  assert.deepEqual(projectHosts(), [localProjectHost]);
  assert.equal(projectHost('local'), localProjectHost);
  assert.equal(projectHost('synthetic-remote'), undefined);
  assert.equal(await localProjectHost.reachable(), true);
  assert.deepEqual(projectHostChoices(), [{ id: 'local', label: 'This computer', kind: 'local', orchestratorHere: true }]);
});

test('Git arguments end option parsing and keep credentials in the child environment', (t) => {
  const git = new ProjectGit(join(scratch(t), 'state'), { executable: process.execPath });
  const base = git.baseArgs();
  for (const setting of ['protocol.allow=never', 'protocol.https.allow=always', 'protocol.ssh.allow=always', 'credential.helper=',
    'core.askPass=', 'core.fsmonitor=false', 'http.followRedirects=false', 'submodule.recurse=false']) assert.ok(base.includes(setting), setting);
  assert.ok(!base.some(value => /protocol\.(?:file|ext)\./.test(value)));
  const args = git.cloneArgs('https://example.invalid/team/repo.git', 'C:\\Synthetic\\Project', 'main');
  assert.deepEqual(args.slice(-3), ['--', 'https://example.invalid/team/repo.git', 'C:\\Synthetic\\Project']);
  assert.ok(args.indexOf('--branch') < args.indexOf('--'));
  const env = git.environment({ username: 'synthetic', token });
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.GIT_ALLOW_PROTOCOL, 'https:ssh');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GIT_CONFIG_KEY_0, 'http.extraHeader');
  assert.ok(![...base, ...args].some(value => value.includes(token)));
  assert.equal(git.environment().GIT_CONFIG_VALUE_0, undefined);
});

test('Git errors map to plain-language messages', () => {
  const cases: [string, string][] = [
    ['fatal: Authentication failed for https://example.invalid/', 'project-git-auth'],
    ['git@example.invalid: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'project-git-auth'],
    ['fatal: unable to access: Could not resolve host: example.invalid', 'project-git-offline'],
    ['remote: Repository not found.\nfatal: repository not found', 'project-git-not-found'],
    ['warning: Could not find remote branch synthetic\nfatal: Remote branch synthetic not found in upstream origin', 'project-git-branch-not-found'],
    ['Host key verification failed.\nfatal: Could not read from remote repository.', 'project-git-host-key'],
    ['fatal: something unexpected', 'project-git-failed'],
  ];
  for (const [stderr, expected] of cases) assert.equal(cloneFailure(stderr).detail.code, expected, stderr);
  assert.equal(cloneFailure('', true).detail.code, 'project-git-missing');
});

test('clone requires an empty folder, stores the credential in protected storage and rolls back', async (t) => {
  const root = scratch(t);
  const folder = join(root, 'project');
  mkdirSync(folder);
  const calls: { args: readonly string[]; credential?: object }[] = [];
  let fail = false;
  const git = new ProjectGit(join(root, 'state'), { executable: process.execPath });
  git.run = async (args, credential) => {
    calls.push({ args, credential });
    if (fail) {
      writeFileSync(join(folder, 'partial'), 'synthetic');
      throw cloneFailure('fatal: Authentication failed');
    }
    mkdirSync(join(folder, '.git'));
    writeFileSync(join(folder, 'README.md'), 'synthetic');
  };
  const { values, secrets } = memorySecrets();
  const repositories = new ProjectRepositories(git, secrets);
  const credential = { username: 'synthetic', token };
  const request = { url: 'https://example.invalid/team/repo.git', credential };

  writeFileSync(join(folder, 'existing.txt'), 'synthetic');
  await assert.rejects(() => repositories.clone('agent-a', folder, request, null), code('project-git-folder-not-empty'));
  assert.equal(calls.length, 0);
  rmSync(join(folder, 'existing.txt'));
  await assert.rejects(() => repositories.clone('agent-a', folder, { url: 'git@example.invalid:team/repo.git', credential }, null),
    code('project-git-credential-invalid'));

  const { record, rollback } = await repositories.clone('agent-a', folder, request, 'main');
  assert.deepEqual(record, { url: request.url, origin: 'clone', credentialRef: projectCredentialRef('agent-a') });
  assert.deepEqual(values.get(projectCredentialRef('agent-a')), credential);
  assert.deepEqual(calls[0].credential, credential);
  assert.ok(!calls[0].args.some(value => value.includes(token)));
  rollback();
  assert.deepEqual(readdirSync(folder), []);
  assert.equal(values.size, 0);

  fail = true;
  await assert.rejects(() => repositories.clone('agent-a', folder, request, null), code('project-git-auth'));
  assert.deepEqual(readdirSync(folder), []);
  assert.equal(values.size, 0);
  repositories.release('agent-a', false);
  assert.equal(values.size, 0);
});

const gitExecutable = findGit();

test('real Git refuses local and command transports and redacts credentials', { skip: !gitExecutable }, async (t) => {
  const root = scratch(t);
  const bare = join(root, 'source.git');
  assert.equal(spawnSync(gitExecutable!, ['init', '--bare', '--quiet', bare], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'none') } }).status, 0);
  const git = new ProjectGit(join(root, 'state'), { timeoutMs: 30_000 });
  for (const [index, url] of ['file:///' + bare.replaceAll('\\', '/'), 'ext::git-upload-pack ' + bare].entries()) {
    const target = join(root, 'blocked-' + index);
    await assert.rejects(() => git.run(git.cloneArgs(url, target, null)), (error: HttpError & { diagnostic?: string }) =>
      error instanceof HttpError && /transport '(?:file|ext)' not allowed/.test(String(error.diagnostic)));
    assert.equal(existsSync(join(target, '.git', 'config')), false);
  }
  // Port 9 on loopback refuses the connection without leaving this computer.
  const offline = join(root, 'offline');
  await assert.rejects(() => git.run(git.cloneArgs('https://127.0.0.1:9/team/repo.git', offline, null),
    { username: 'synthetic', token }), (error: HttpError & { diagnostic?: string }) =>
    error.detail.code === 'project-git-offline' && !String(error.diagnostic).includes(token));
});


test('existing checkouts record their remote without running Git inside them', { skip: !gitExecutable }, (t) => {
  const root = scratch(t);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'none') };
  const checkout = join(root, 'checkout');
  assert.equal(spawnSync(gitExecutable!, ['init', '--quiet', checkout], { windowsHide: true, env }).status, 0);
  const git = new ProjectGit(join(root, 'state'));
  assert.equal(git.checkoutRemote(checkout), null);
  for (const [name, url] of [['upstream', 'git@example.invalid:team/upstream.git'],
    ['origin', withUserInfo('https://example.invalid/team/repo.git', 'synthetic', 'fixture')]]) {
    assert.equal(spawnSync(gitExecutable!, ['-C', checkout, 'remote', 'add', name, url], { windowsHide: true, env }).status, 0);
  }
  assert.equal(git.checkoutRemote(checkout), 'https://example.invalid/team/repo.git');
  // A linked checkout points at its Git directory with a `.git` file.
  const linked = join(root, 'linked');
  mkdirSync(linked);
  writeFileSync(join(linked, '.git'), `gitdir: ${join(checkout, '.git')}\n`);
  assert.equal(git.checkoutRemote(linked), 'https://example.invalid/team/repo.git');
  const plain = join(root, 'plain');
  mkdirSync(plain);
  assert.equal(git.checkoutRemote(plain), null);
});
