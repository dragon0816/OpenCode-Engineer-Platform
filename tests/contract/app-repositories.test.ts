// Generic Application repositories (docs/design/KNOWLEDGE_PIPELINE_APP.md §3.3, §6.2 `repo.*`). Synthetic data only, in a
// temporary OEP_DATA_DIR folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { findGit } from '../../apps/adapter/src/knowledge-git/git.ts';
import { AppRepositories, repositoryPath } from '../../apps/adapter/src/plugins/repositories.ts';
import { PluginError } from '../../apps/adapter/src/plugins/zip.ts';
import { dataDirectory } from '../e2e/test-data.ts';

const app = 'oep.synthetic-repo';
const identity = { name: 'Synthetic App', email: app + '@oep.invalid' };
const git = findGit();
const code = (expected: string) => (error: unknown) => error instanceof PluginError && error.code === expected;

/** A job output folder with `repo/` files and an optional `repo.remove` list. */
function output(root: string, files: Record<string, string>, remove?: string[]) {
  const folder = join(root, 'out-' + Math.random().toString(16).slice(2));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) {
    const path = join(folder, 'repo', ...name.split('/'));
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  }
  if (remove) writeFileSync(join(folder, 'repo.remove'), remove.join('\n'));
  return folder;
}

const gitText = (folder: string, ...args: string[]) =>
  execFileSync(git!, ['-C', folder, ...args], { encoding: 'utf8' }).trim();

test('repository paths refuse escapes, device names and Git metadata at any depth', () => {
  for (const bad of ['../x', 'a/../b', '/abs', 'a//b', 'C:/x', 'a\\b', 'con', 'cards/nul.md', 'cards/con .md', 'com0.md', 'lpt¹', 'CONOUT$', 'x.', 'x ', '']) {
    assert.throws(() => repositoryPath(bad), code('runtime-input'), bad);
  }
  for (const git of ['.git', '.git/config', 'cards/.git/HEAD', '.GIT/x', 'GIT~1/x', '.gitmodules', 'a/.gitattributes']) {
    assert.throws(() => repositoryPath(git), code('runtime-forbidden'), git);
  }
  assert.deepEqual(repositoryPath('.gitignore'), ['.gitignore']);
  assert.deepEqual(repositoryPath('.index/text/a.txt'), ['.index', 'text', 'a.txt']);
});

test('Git missing is reported by repo.list and refuses changes', async () => {
  const repos = new AppRepositories(dataDirectory(), { executable: null });
  assert.deepEqual(await repos.list(app), { git: 'missing', repos: [] });
  await assert.rejects(repos.create(app, { id: 'kb', title: 'Synthetic' }), code('git-missing'));
});

test('create, apply with commit, read, dirty and HEAD checks, undo, discard and delete', { skip: !git }, async () => {
  const root = dataDirectory();
  const repos = new AppRepositories(root);
  const deleted: string[] = [];
  repos.onDeleted = (plugin, id) => deleted.push(plugin + '/' + id);
  const created = await repos.create(app, { id: 'example-kb', title: 'Example', about: 'Synthetic specs' });
  assert.equal(created.head, null);
  await assert.rejects(repos.create(app, { id: 'example-kb', title: 'Again' }), code('repo-exists'));
  await assert.rejects(repos.create(app, { id: 'Bad_Id', title: 'x' }), code('runtime-input'));
  const folder = join(root, 'plugin-data', app, 'repos', 'example-kb');
  assert.ok(existsSync(join(folder, '.git')));
  assert.equal(JSON.parse(readFileSync(join(root, 'plugin-data', app, 'repos', 'example-kb.oep.json'), 'utf8')).title, 'Example');

  // A message-less apply may only write under .index/.
  await assert.rejects(repos.apply(app, 'example-kb', output(root, { 'cards/a.md': 'A' }), { expectedHead: null }, identity),
    code('runtime-forbidden'));
  // .git/ is refused.
  await assert.rejects(repos.apply(app, 'example-kb', output(root, { '.git/hooks/post-commit': 'x' }),
    { expectedHead: null, message: 'x' }, identity), code('runtime-forbidden'));
  await assert.rejects(repos.apply(app, 'example-kb', output(root, {}, ['.git']),
    { expectedHead: null, message: 'x' }, identity), code('runtime-forbidden'));

  const first = await repos.apply(app, 'example-kb', output(root, { '.gitignore': '.index/\n', 'kb.json': '{}',
    'cards/a.md': 'card A' }), { expectedHead: null, message: 'Import 1\n\nRun: r1\nKind: import\n' }, identity);
  assert.match(String(first.head), /^[a-f\d]{40}$/);
  assert.equal(gitText(folder, 'log', '-1', '--format=%an <%ae>'), 'Synthetic App <' + app + '@oep.invalid>');
  // A stale expectedHead is refused.
  await assert.rejects(repos.apply(app, 'example-kb', output(root, { 'cards/b.md': 'B' }),
    { expectedHead: null, message: 'x' }, identity), code('repo-changed'));
  // An index write does not commit and does not count as a manual edit.
  const index = await repos.apply(app, 'example-kb', output(root, { '.index/index.sqlite': 'idx' }), { expectedHead: first.head }, identity);
  assert.equal(index.head, first.head);
  assert.equal(repos.read(app, 'example-kb', { path: '.index/index.sqlite' }).base64, Buffer.from('idx').toString('base64'));

  // Byte ranges and paging.
  const page = repos.read(app, 'example-kb', { path: 'cards/a.md', offset: 2, length: 3 });
  assert.deepEqual({ ...page, base64: Buffer.from(page.base64, 'base64').toString() },
    { path: 'cards/a.md', offset: 2, size: 6, base64: 'rd ', next: 5 });
  assert.throws(() => repos.read(app, 'example-kb', { path: '.git/config' }), code('runtime-forbidden'));
  assert.throws(() => repos.read(app, 'example-kb', { path: '../example-kb.oep.json' }), code('runtime-input'));
  // A missing part ends the link check; any other failure to inspect a part is not taken as "missing".
  assert.throws(() => repos.read(app, 'example-kb', { path: 'cards/missing/x.md' }), code('file-not-found'));
  assert.throws(() => repos.read(app, 'example-kb', { path: 'cards/a.md/x.md' }), code('file-not-found'));
  const realLstat = fs.lstatSync;
  const writable = fs as unknown as { lstatSync: typeof fs.lstatSync };
  writable.lstatSync = ((path: string, options?: unknown) => {
    if (options === undefined && String(path).endsWith(sep + 'cards')) throw Object.assign(new Error('synthetic EACCES'), { code: 'EACCES' });
    return realLstat(path, options as never);
  }) as typeof fs.lstatSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => repos.read(app, 'example-kb', { path: 'cards/a.md' }), { code: 'EACCES' });
  } finally {
    writable.lstatSync = realLstat;
    syncBuiltinESMExports();
  }

  // A manual edit refuses the next change until it is discarded.
  writeFileSync(join(folder, 'cards', 'a.md'), 'edited by hand');
  await assert.rejects(repos.apply(app, 'example-kb', output(root, { 'cards/b.md': 'B' }),
    { expectedHead: first.head, message: 'x' }, identity), code('repo-dirty'));
  await assert.rejects(repos.revert(app, { id: 'example-kb', expectedHead: first.head }, identity), code('repo-dirty'));
  await repos.discard(app, { id: 'example-kb' });
  assert.equal(readFileSync(join(folder, 'cards', 'a.md'), 'utf8'), 'card A');
  assert.ok(existsSync(join(folder, '.index', 'index.sqlite')), 'discard keeps .index/');

  const second = await repos.apply(app, 'example-kb', output(root, { 'cards/b.md': 'card B' }, ['cards/a.md']),
    { expectedHead: first.head, message: 'Import 2\n\nRun: r2\nKind: import\n' }, identity);
  assert.ok(!existsSync(join(folder, 'cards', 'a.md')));
  // repo.list reports HEAD with its kind and whether undo is available (§3.3).
  const head = (await repos.list(app)).repos[0].head!;
  assert.deepEqual({ ...head, time: typeof head.time }, { id: second.head, time: 'string', kind: 'import', undoable: true });
  const undone = await repos.revert(app, { id: 'example-kb', expectedHead: second.head }, identity);
  assert.ok(existsSync(join(folder, 'cards', 'a.md')) && !existsSync(join(folder, 'cards', 'b.md')));
  assert.equal(gitText(folder, 'log', '-1', '--format=%(trailers:key=Kind,valueonly)'), 'undo');
  // Undo is only for an import HEAD: never twice in a row.
  await assert.rejects(repos.revert(app, { id: 'example-kb', expectedHead: undone.head }, identity), code('repo-undo-unavailable'));
  assert.deepEqual((await repos.list(app)).repos[0].head?.undoable, false);
  const skill = await repos.apply(app, 'example-kb', output(root, { 'skill/SKILL.md': 's' }),
    { expectedHead: undone.head, message: 'Change Skill\n\nKind: skill\n' }, identity);
  await assert.rejects(repos.revert(app, { id: 'example-kb', expectedHead: skill.head }, identity), code('repo-undo-unavailable'));

  // An apply with nothing to commit keeps HEAD.
  assert.deepEqual(await repos.apply(app, 'example-kb', output(root, { 'skill/SKILL.md': 's' }),
    { expectedHead: skill.head, message: 'Same' }, identity), { head: skill.head, committed: false });

  const listed = await repos.list(app);
  assert.equal(listed.git, 'found');
  assert.deepEqual(listed.repos.map(({ id, title, about, remote, head }) => ({ id, title, about, remote, head: head?.id, kind: head?.kind })),
    [{ id: 'example-kb', title: 'Example', about: 'Synthetic specs', remote: null, head: skill.head, kind: 'skill' }]);
  // An import commit this OEP did not make with repo.apply (a clone or pull brings one) is never undoable.
  gitText(folder, '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@oep.invalid', 'commit', '-q', '--allow-empty',
    '-m', 'Import elsewhere', '-m', 'Kind: import');
  const foreign = (await repos.list(app)).repos[0].head!;
  assert.deepEqual([foreign.kind, foreign.undoable], ['import', false]);
  await assert.rejects(repos.revert(app, { id: 'example-kb', expectedHead: foreign.id }, identity), code('repo-undo-unavailable'));
  assert.equal((await repos.update(app, { id: 'example-kb', title: 'Renamed' })).title, 'Renamed');
  await repos.delete(app, { id: 'example-kb' });
  assert.ok(!existsSync(folder));
  assert.deepEqual(deleted, [app + '/example-kb']);
  assert.deepEqual((await repos.list(app)).repos, []);
});

test('a failed commit restores the working tree to HEAD', { skip: !git }, async () => {
  const root = dataDirectory();
  const repos = new AppRepositories(root);
  await repos.create(app, { id: 'kb', title: 'K' });
  const first = await repos.apply(app, 'kb', output(root, { 'a.md': 'A' }), { expectedHead: null, message: 'one' }, identity);
  const folder = join(root, 'plugin-data', app, 'repos', 'kb');
  // An identity Git refuses makes the commit fail after the files were placed.
  await assert.rejects(repos.apply(app, 'kb', output(root, { 'b.md': 'B' }, ['a.md']), { expectedHead: first.head, message: 'two' },
    { name: '', email: '' }), code('repo-failed'));
  assert.ok(existsSync(join(folder, 'a.md')) && !existsSync(join(folder, 'b.md')));
  assert.deepEqual(await repos.changes(folder), []);
});

test('links and junctions are refused inside the repository and in job output', { skip: !git || process.platform !== 'win32' }, async () => {
  const root = dataDirectory();
  const repos = new AppRepositories(root);
  await repos.create(app, { id: 'kb', title: 'K' });
  const first = await repos.apply(app, 'kb', output(root, { '.gitignore': '.index/\n', 'a.md': 'A' }),
    { expectedHead: null, message: 'one' }, identity);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.txt'), 'outside the repository');
  const folder = join(root, 'plugin-data', app, 'repos', 'kb');
  mkdirSync(join(folder, '.index'));
  symlinkSync(outside, join(folder, '.index', 'linked'), 'junction');
  assert.throws(() => repos.read(app, 'kb', { path: '.index/linked/secret.txt' }), code('runtime-forbidden'));
  await assert.rejects(repos.apply(app, 'kb', output(root, { '.index/linked/x': 'x' }), { expectedHead: first.head }, identity),
    code('runtime-forbidden'));
  assert.ok(!existsSync(join(outside, 'x')));
  // A junction in the job's output tree refuses the whole apply.
  const out = output(root, { 'b.md': 'B' });
  symlinkSync(outside, join(out, 'repo', 'escape'), 'junction');
  await assert.rejects(repos.apply(app, 'kb', out, { expectedHead: first.head, message: 'two' }, identity), code('runtime-forbidden'));
  // Staging skips links and lists them.
  const target = join(root, 'stage');
  mkdirSync(target);
  assert.deepEqual(repos.stage(app, 'kb', ['.index/', 'a.md'], target), ['.index/linked']);
  assert.ok(existsSync(join(target, 'a.md')) && !existsSync(join(target, '.index', 'linked')));
});

test('changes of one repository run one at a time', { skip: !git }, async () => {
  const root = dataDirectory();
  const repos = new AppRepositories(root);
  await repos.create(app, { id: 'kb', title: 'K' });
  const results = await Promise.allSettled([
    repos.apply(app, 'kb', output(root, { 'a.md': 'A' }), { expectedHead: null, message: 'first' }, identity),
    repos.apply(app, 'kb', output(root, { 'b.md': 'B' }), { expectedHead: null, message: 'racing' }, identity),
  ]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.ok(code('repo-changed')((results[1] as PromiseRejectedResult).reason));
});

test('a repository whose first run failed can be deleted: no commit, leftover files', { skip: !git }, async () => {
  const root = dataDirectory();
  const repos = new AppRepositories(root);
  await repos.create(app, { id: 'half', title: 'Half' });
  writeFileSync(join(root, 'plugin-data', app, 'repos', 'half', 'left.md'), 'leftover');
  assert.deepEqual(await repos.delete(app, { id: 'half' }), { deleted: 'half' });
  assert.deepEqual((await repos.list(app)).repos, []);
});
