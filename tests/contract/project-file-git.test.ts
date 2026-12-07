import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, type watch } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { diffSide, parseProjectPorcelain, projectDiffBytes, projectGitBase, ProjectGitCache, projectGitStatus,
  rollUpGitChanges, type GitMark } from '../../apps/adapter/src/runs/project-file-git.ts';
import { ProjectFileWatch, relevantProjectEvent } from '../../apps/adapter/src/runs/project-file-watch.ts';
import { syntheticProjectGit } from '../fixtures/project-file-git.ts';

test('porcelain keeps paths with spaces and Unicode and consumes the extra rename path', () => {
  const basic = 'N... 100644 100644 100644 HASH HASH ';
  const marks = parseProjectPorcelain([
    '1 A. ' + basic + 'added.txt', '1 .M ' + basic + '量測 notes.txt', '1 .D ' + basic + 'old.txt',
    '2 R. ' + basic + 'R100 nested/新檔.txt', 'nested/old file.txt', '? new/未追蹤.txt', '! ignored.txt',
    '1 AD ' + basic + 'not-in-head.txt', 'u UU N... 100644 100644 100644 100644 HASH HASH HASH conflict.txt',
  ].join('\0') + '\0');
  assert.deepEqual([...marks], [
    ['added.txt', 'A'], ['量測 notes.txt', 'M'], ['old.txt', 'D'], ['nested/old file.txt', 'D'],
    ['nested/新檔.txt', 'A'], ['new/未追蹤.txt', 'U'], ['conflict.txt', 'M'],
  ]);
});

test('folder roll-up retains deleted paths and can hide changes confined to cache folders', () => {
  const entries = rollUpGitChanges(new Map<string, GitMark>([
    ['gone/sub/old.txt', 'D'], ['mixed/gone.txt', 'D'], ['mixed/new.txt', 'U'], ['demo/node_modules/fixture.txt', 'U'],
  ]));
  assert.deepEqual([...entries.get('')!.values()], [
    { path: 'gone', kind: 'directory', gitMark: 'folder', removed: true, visibleChange: true },
    { path: 'mixed', kind: 'directory', gitMark: 'folder', visibleChange: true },
    { path: 'demo', kind: 'directory', gitMark: 'folder' },
  ]);
  assert.deepEqual(entries.get('gone/sub')?.get('gone/sub/old.txt'),
    { path: 'gone/sub/old.txt', kind: 'file', gitMark: 'D', removed: true, visibleChange: true });
});

test('Git marks the working tree against HEAD, respects ignore rules and reads the original blob', async t => {
  mkdirSync(resolve('.phase0/tmp'), { recursive: true });
  const root = mkdtempSync(resolve('.phase0/tmp/project-git-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const signal = AbortSignal.timeout(20_000);
  assert.equal(await projectGitStatus(root, signal), undefined);
  writeFileSync(join(root, '.git'), 'gitdir: ../outside-metadata\n');
  assert.equal(await projectGitStatus(root, signal), undefined);
  rmSync(join(root, '.git'));
  const git = syntheticProjectGit(root);
  assert.equal(await projectGitStatus(root, signal, 'oep-synthetic-missing-git-program'), undefined);
  writeFileSync(join(root, '量測 notes.txt'), 'before\n');
  writeFileSync(join(root, 'gone.txt'), 'gone\n');
  writeFileSync(join(root, 'restored.txt'), 'original\n');
  writeFileSync(join(root, 'rename.txt'), 'rename\n');
  writeFileSync(join(root, 'picture.bin'), Buffer.from([0, 255]));
  writeFileSync(join(root, 'large.txt'), Buffer.alloc(projectDiffBytes + 1, 65));
  writeFileSync(join(root, '.gitignore'), '*.ignored\n');
  writeFileSync(join(root, '.gitattributes'), '"量測 notes.txt" filter=synthetic\n');
  assert.match(git('check-attr', 'filter', '--', '量測 notes.txt'), /filter: synthetic$/);
  git('add', '.');
  assert.equal((await projectGitStatus(root, signal))?.files.get('picture.bin'), 'A');
  git('commit', '-qm', 'Commit synthetic fixtures');
  writeFileSync(join(root, 'restored.txt'), 'staged\n');
  git('add', 'restored.txt');
  writeFileSync(join(root, 'restored.txt'), 'original\n');
  writeFileSync(join(root, '量測 notes.txt'), 'after!\n');
  rmSync(join(root, 'gone.txt'));
  renameSync(join(root, 'rename.txt'), join(root, '新名稱.txt'));
  git('add', '-A', 'rename.txt', '新名稱.txt');
  writeFileSync(join(root, 'staged.txt'), 'added\n');
  git('add', 'staged.txt');
  writeFileSync(join(root, 'untracked.txt'), 'untracked\n');
  writeFileSync(join(root, 'hidden.ignored'), 'ignored\n');
  git('config', 'filter.synthetic.process', 'oep-synthetic-missing-filter-program');
  git('config', 'filter.synthetic.required', 'true');
  const beforeIndex = readFileSync(join(root, '.git/index'));
  const status = await projectGitStatus(root, signal);
  assert.deepEqual(Object.fromEntries(status!.files), {
    'gone.txt': 'D', 'rename.txt': 'D', 'staged.txt': 'A', '新名稱.txt': 'A', '量測 notes.txt': 'M', 'untracked.txt': 'U',
  });
  assert.deepEqual(await projectGitBase(root, status?.head, '量測 notes.txt', signal), { kind: 'text', text: 'before\n' });
  assert.deepEqual(await projectGitBase(root, status?.head, 'picture.bin', signal), { kind: 'binary' });
  assert.deepEqual(await projectGitBase(root, status?.head, 'large.txt', signal), { kind: 'large' });
  assert.deepEqual(readFileSync(join(root, '.git/index')), beforeIndex);
  assert.deepEqual(diffSide(Buffer.from([0, 255])), { kind: 'binary' });
  assert.deepEqual(diffSide(Buffer.from('合成')), { kind: 'text', text: '合成' });
});

test('Git status disables required filter drivers whose names contain equals signs', async t => {
  mkdirSync(resolve('.phase0/tmp'), { recursive: true });
  const root = mkdtempSync(resolve('.phase0/tmp/project-git-override-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = syntheticProjectGit(root);
  writeFileSync(join(root, '.gitattributes'), 'sample.txt filter=synthetic=fixture\n');
  writeFileSync(join(root, 'sample.txt'), 'original\n');
  git('add', '.');
  git('commit', '-qm', 'Commit fixture');
  for (const action of ['clean', 'smudge', 'process']) {
    git('config', 'filter.synthetic=fixture.' + action, 'oep-synthetic-nonexistent-filter');
  }
  git('config', 'filter.synthetic=fixture.required', 'true');
  writeFileSync(join(root, 'sample.txt'), 'modified\n');
  assert.equal((await projectGitStatus(root, AbortSignal.timeout(20_000)))?.files.get('sample.txt'), 'M');
});

test('cache shares scans and waits for the rate limit after a mutation', async () => {
  let reads = 0;
  const cache = new ProjectGitCache(async () => {
    reads++;
    return undefined;
  }, 45);
  try {
    await Promise.all([cache.get(), cache.get()]);
    await cache.get();
    assert.equal(reads, 1);
    cache.invalidate();
    const work = cache.get();
    assert.equal(reads, 1);
    await Promise.all([work, cache.get()]);
    assert.equal(reads, 2);
  } finally { cache.close(); }
});

test('a new watcher refreshes Git status immediately after a gap in coverage', { timeout: 5000 }, async t => {
  let reads = 0;
  const cache = new ProjectGitCache(async () => { reads++; return undefined; }, 60_000);
  t.after(() => cache.close());
  await cache.get();
  cache.resumeWatching();
  await cache.get();
  assert.equal(reads, 2);
  cache.invalidate();
  const waiting = cache.get();
  assert.equal(reads, 2);
  cache.resumeWatching();
  await Promise.all([cache.get(), waiting]);
  assert.equal(reads, 3);
});

test('the recursive watcher debounces writes, ignores cache churn and closes after its last listener', async () => {
  const emitted = new EventEmitter();
  let closes = 0;
  let invalidations = 0;
  let empty = 0;
  let notice = 0;
  const makeWatch = ((_root: string, options: { recursive: boolean }, callback: (...args: unknown[]) => void) => {
    assert.equal(options.recursive, true);
    emitted.on('fs-event', callback);
    return Object.assign(emitted, { close: () => { closes++; emitted.removeAllListeners('fs-event'); } });
  }) as typeof watch;
  const watcher = new ProjectFileWatch('synthetic', () => invalidations++, () => empty++, { quietMs: 25, makeWatch });
  const listener = () => ({ hideNoise: true, changed: () => notice++, failed: () => assert.fail('Unexpected watcher failure') });
  const removeFirst = watcher.add(listener());
  const removeSecond = watcher.add(listener());
  for (const name of ['one.txt', 'nested\\two.txt', 'node_modules\\cache', '.git\\objects\\tmp',
    '__pycache__/module.pyc', '.pytest_cache/temp']) emitted.emit('fs-event', 'change', name);
  assert.equal(notice, 0);
  await delay(60);
  assert.equal(invalidations, 1);
  assert.equal(notice, 2);
  assert.equal(relevantProjectEvent('.git\\index', true), true);
  assert.equal(relevantProjectEvent('.git\\refs\\heads\\main', true), true);
  assert.equal(relevantProjectEvent(null, true), true);
  removeFirst();
  assert.equal(closes, 0);
  emitted.emit('fs-event', 'rename', 'different.txt');
  removeSecond();
  await delay(60);
  assert.equal(closes, 1);
  assert.equal(empty, 1);
  assert.equal(invalidations, 1);
});

test('watcher failure closes each stream and a replacement can batch a continuous event storm', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let onEvent: (event: string, path: string) => void;
  const emitted = new EventEmitter();
  let closed = 0;
  let released = 0;
  let failures = 0;
  let hidden = 0;
  let visible = 0;
  const makeWatch = ((_root: string, _options: object, callback: typeof onEvent) => {
    onEvent = callback;
    return Object.assign(emitted, { close: () => closed++ });
  }) as unknown as typeof watch;
  const open = () => new ProjectFileWatch('synthetic', () => {}, () => released++, { makeWatch });
  const filtered = { hideNoise: true, changed: () => hidden++, failed: () => failures++ };
  const unfiltered = { hideNoise: false, changed: () => visible++, failed: () => failures++ };
  const old = open();
  old.add(filtered);
  old.add(unfiltered);
  onEvent!('change', 'one.txt');
  emitted.emit('error', new Error('Synthetic watch lost'));
  assert.deepEqual([closed, released, failures, hidden, visible], [1, 1, 2, 0, 0]);

  const replacement = open();
  const closeFiltered = replacement.add(filtered);
  const closeUnfiltered = replacement.add(unfiltered);
  for (let i = 0; i < 25; i++) {
    for (const folder of ['.venv', 'venv', 'dist', 'build', '__pycache__']) onEvent!('change', folder + '/output');
    if (i < 24) t.mock.timers.tick(100);
  }
  assert.deepEqual([hidden, visible], [0, 0]);
  t.mock.timers.tick(100);
  assert.deepEqual([hidden, visible], [0, 1]);
  onEvent!('change', 'one.txt');
  t.mock.timers.tick(350);
  assert.deepEqual([hidden, visible], [1, 2]);
  closeFiltered();
  closeUnfiltered();
  assert.deepEqual([closed, released, failures], [2, 2, 2]);
});
