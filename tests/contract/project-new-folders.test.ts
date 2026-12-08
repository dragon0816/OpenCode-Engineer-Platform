import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { projectWorker } from '../../apps/adapter/src/runs/project-folder-acl.ts';
import { inspectWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';

// 1.0.54 acceptance: a Claude Code helper created seven files under a new `plugins/<name>/` folder and the turn failed
// with project-folder-conflict, because the missing parent of a new file was treated as a changed folder.

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const conflictCode = (issue: unknown) => issue instanceof HttpError &&
  ['project-folder-conflict', 'project-file-conflict'].includes(issue.detail.code);

async function project(t: { after: (fn: () => void) => void }, mode: 'review' | 'direct') {
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'oep-new-folders-'));
  const data = join(root, 'data');
  const folder = join(root, 'Synthetic project');
  mkdirSync(data);
  mkdirSync(folder);
  if (mode === 'direct') assert.equal(spawnSync('git', ['init', '--quiet', folder], { windowsHide: true }).status, 0);
  const store = new WebStore(join(data, 'web.sqlite'));
  const settings = store.assistantProjects!;
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const agent = 'synthetic-writer';
  store.createAgent(store.agentCreation(agent, { name: agent }, () => {}));
  const revision = store.agents().find(({ id }) => id === agent)!.revision;
  await settings.configure(agent, { path: folder, mode, classification: 'unclassified', confirm: true,
    ...(mode === 'direct' && { confirmDirect: true }) },
  seal => store.updateAgent(agent, revision, {}, 'available', false, seal));
  const stage = (files: { path: string; before?: string; after: string | null }[]) => settings.stage(agent, randomUUID(), 'helper', 'local',
    files.map(({ path, before, after }) => ({ path, before: before === undefined ? null : hash(before), after: after === null ? null : Buffer.from(after) })));
  const at = (path: string) => join(folder, ...path.split('/'));
  return { settings, agent, folder, stage, at };
}

test('a helper change creates a new file three folders deep in folders that did not exist', {
  skip: process.platform !== 'win32',
}, async t => {
  for (const mode of ['review', 'direct'] as const) {
    const { settings, agent, stage, at } = await project(t, mode);
    const staged = await stage([
      { path: 'plugins/live-hello/src/main.py', after: 'print("synthetic")\n' },
      { path: 'plugins/live-hello/oep-plugin.json', after: '{"id":"synthetic.hello"}\n' },
    ]);
    const change = mode === 'review' ? await settings.apply(agent, staged!.id, 'apply') : staged!;
    assert.equal(change.state, 'applied', mode);
    assert.equal(readFileSync(at('plugins/live-hello/src/main.py'), 'utf8'), 'print("synthetic")\n');
    assert.equal(readFileSync(at('plugins/live-hello/oep-plugin.json'), 'utf8'), '{"id":"synthetic.hello"}\n');
    // Undo removes the files and the folders the change created, while they are empty.
    assert.equal((await settings.apply(agent, change.id, 'revert')).state, 'reverted', mode);
    assert.equal(existsSync(at('plugins')), false, mode);
  }
});

test('a helper change mixes new folders with existing ones and keeps what the owner already had', {
  skip: process.platform !== 'win32',
}, async t => {
  const { settings, agent, stage, at } = await project(t, 'review');
  mkdirSync(at('plugins/existing'), { recursive: true });
  writeFileSync(at('plugins/README.md'), 'owner notes\n');
  const staged = await stage([
    { path: 'plugins/README.md', before: 'owner notes\n', after: 'owner notes\nhello plugin\n' },
    { path: 'plugins/existing/new.txt', after: 'into an existing folder\n' },
    { path: 'plugins/hello/a.txt', after: 'a\n' },
    { path: 'plugins/hello/deep/er/b.txt', after: 'b\n' },
    { path: 'tools/c.txt', after: 'c\n' },
  ]);
  assert.equal((await settings.apply(agent, staged!.id, 'apply')).state, 'applied');
  assert.equal(readFileSync(at('plugins/README.md'), 'utf8'), 'owner notes\nhello plugin\n');
  assert.equal(readFileSync(at('plugins/hello/deep/er/b.txt'), 'utf8'), 'b\n');
  assert.equal(readFileSync(at('tools/c.txt'), 'utf8'), 'c\n');
  // The owner adds a file to a created folder: undo keeps that folder and the owner's file.
  writeFileSync(at('plugins/hello/owner.txt'), 'owner\n');
  assert.equal((await settings.apply(agent, staged!.id, 'revert')).state, 'reverted');
  assert.equal(readFileSync(at('plugins/README.md'), 'utf8'), 'owner notes\n');
  assert.equal(existsSync(at('plugins/existing')), true);
  assert.equal(existsSync(at('plugins/existing/new.txt')), false);
  assert.equal(readFileSync(at('plugins/hello/owner.txt'), 'utf8'), 'owner\n');
  assert.equal(existsSync(at('plugins/hello/deep')), false);
  assert.equal(existsSync(at('tools')), false);
});

test('a folder someone else creates between the helper turn and apply is still a conflict', {
  skip: process.platform !== 'win32',
}, async t => {
  const { settings, agent, stage, at } = await project(t, 'review');
  const staged = await stage([{ path: 'plugins/late/x.txt', after: 'helper\n' }]);
  // Another program creates one of the folders the change expected to create.
  mkdirSync(at('plugins/late'), { recursive: true });
  await assert.rejects(() => settings.apply(agent, staged!.id, 'apply'), conflictCode);
  assert.equal(existsSync(at('plugins/late/x.txt')), false);
  assert.equal(settings.detail(agent, staged!.id).state, 'pending');

  // A created folder that was replaced by a file is a conflict as well.
  const other = await stage([{ path: 'other/y.txt', after: 'helper\n' }]);
  writeFileSync(at('other'), 'not a folder');
  await assert.rejects(() => settings.apply(agent, other!.id, 'apply'), conflictCode);
  assert.equal(settings.detail(agent, other!.id).state, 'pending');

  // The direct check of the existing parent still applies: a parent that is a file cannot hold a new file.
  writeFileSync(at('plain'), 'file');
  await assert.rejects(() => stage([{ path: 'plain/z.txt', after: 'helper\n' }]), conflictCode);
});

test('the write worker never reuses a folder it was told to create, and cleans up after a failed create', {
  skip: process.platform !== 'win32',
}, t => {
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'oep-new-folders-worker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { path, info: { dev, ino, birthtimeNs } } = inspectWorkspaceDirectory(root);
  const identity = [dev, ino, birthtimeNs].join(':');
  const write = (name: string, request: object) => projectWorker('write', [path, identity, name], JSON.stringify(request));
  const text = 'synthetic' + String.fromCharCode(10);
  const content = Buffer.from(text).toString('base64');

  // The folder appears after the adapter checked it and before the worker runs.
  mkdirSync(join(root, 'raced'));
  assert.throws(() => write('raced/x.txt', { before: null, after: content, folders: 1 }));
  assert.equal(existsSync(join(root, 'raced/x.txt')), false);

  // Both folders are created, then publishing the file fails (the name is longer than the worker allows): the folders
  // created for it are removed again.
  assert.throws(() => write('fresh/inner/' + 'x'.repeat(130) + '.txt', { before: null, after: content, folders: 2 }));
  assert.equal(existsSync(join(root, 'fresh')), false);

  // A count the request cannot mean is refused.
  for (const folders of [-1, 3, 1.5, '1']) {
    assert.throws(() => write('a/b/c.txt', { before: null, after: content, folders }), String(folders));
  }
  assert.throws(() => write('a/b.txt', { before: hash('x'), after: content, folders: 1 }));
  assert.equal(existsSync(join(root, 'a')), false);

  write('made/deep/x.txt', { before: null, after: content, folders: 2 });
  assert.equal(readFileSync(join(root, 'made/deep/x.txt'), 'utf8'), text);
  write('made/deep/x.txt', { before: hash(text), after: null, folders: 2 });
  assert.equal(existsSync(join(root, 'made')), false);
});
