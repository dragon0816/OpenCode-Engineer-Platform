// Share Platform state files: this OEP process is their only writer, so after one load through the full Windows file
// check its copy is the state. Reads never read the disk again (polling the upload journal starts no file probe), every
// write and every new load still takes the full check, and bytes another process puts there are never used unchecked.
import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { ShareStorage, sharePlatformFolder } from '../../apps/adapter/src/share-platform/storage.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

type Journal = { uploads: { id: string }[] };
const windowsOnly = { skip: process.platform !== 'win32' && 'The full file check runs on Windows' };
const refused = (error: HttpError) => error.detail.code === 'share-storage';
const setup = (name: string) => {
  const root = mkdtempSync(join(requireTestDataDir(), name));
  const storage = new ShareStorage(root);
  storage.write('uploads.json', { uploads: [{ id: 'first' }] });
  return { root, storage, folder: join(root, sharePlatformFolder) };
};
/** With no Python every full check fails, so a read that succeeds proves it was answered without one. */
const withoutPython = (t: TestContext, root: string) => {
  const python = process.env.OEP_PYTHON;
  const restore = () => {
    if (python === undefined) delete process.env.OEP_PYTHON;
    else process.env.OEP_PYTHON = python;
  };
  t.after(restore);
  process.env.OEP_PYTHON = join(root, 'missing-python.exe');
  return restore;
};

test('reads answer from this process; writes and new loads take the full check', windowsOnly, (t) => {
  const { root, storage, folder } = setup('share-storage-');
  const restore = withoutPython(t, root);
  const read = storage.read<Journal>('uploads.json', 4096)!;
  assert.deepEqual(read, { uploads: [{ id: 'first' }] });
  read.uploads.push({ id: 'changed by the caller' });
  assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'first' }] }, 'Each read returns its own copy');
  assert.throws(() => storage.read('uploads.json', 8), refused, 'The size limit still applies');
  assert.equal(storage.read('items.json', 4096), undefined, 'A missing file is known missing after one look');

  assert.throws(() => storage.write('uploads.json', { uploads: [] }), refused, 'A write still checks the folder');
  assert.throws(() => storage.read('uploads.json', 4096), refused, 'After a failed write the file is loaded again, fully checked');
  assert.throws(() => new ShareStorage(root).read('uploads.json', 4096), refused, 'A new adapter loads each file fully checked');

  // Another process replaces the journal: this process keeps its own state; a new adapter's full load sees the file.
  restore();
  assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'first' }] });
  writeFileSync(join(folder, 'other.tmp'), JSON.stringify({ uploads: [{ id: 'other process' }] }));
  renameSync(join(folder, 'other.tmp'), join(folder, 'uploads.json'));
  assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'first' }] }, 'Bytes this process did not check are not used');
  const next = new ShareStorage(root);
  assert.deepEqual(next.read('uploads.json', 4096), { uploads: [{ id: 'other process' }] });
  const restoreAgain = withoutPython(t, root);
  assert.deepEqual(next.read('uploads.json', 4096), { uploads: [{ id: 'other process' }] }, 'A checked load is kept');
  restoreAgain();
  next.write('uploads.json', undefined);
  assert.equal(storage.read('uploads.json', 4096), undefined, 'Adapters of one folder share the state, so a late write stays in step');
});

test('a hard link made within one timestamp tick is never read unchecked', windowsOnly, (t) => {
  const { root, storage, folder } = setup('share-storage-link-');
  const link = join(root, 'outside.json');
  try { linkSync(join(folder, 'uploads.json'), link); }
  catch (error) { t.skip(`This computer cannot create a hard link here (${(error as Error).message})`); return; }
  // The same file, the same size, changed in place through the link: its times may not even move.
  writeFileSync(link, JSON.stringify({ uploads: [{ id: 'linked' }] }));
  assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'first' }] }, 'Reads use only checked state');
  assert.throws(() => new ShareStorage(root).read('uploads.json', 4096), refused, 'A full load refuses a file with two links');
  assert.throws(() => storage.read('uploads.json', 4096), refused, 'A refused load is not answered from memory afterwards');
  storage.write('uploads.json', { uploads: [{ id: 'rewritten' }] });
  assert.deepEqual(new ShareStorage(root).read('uploads.json', 4096), { uploads: [{ id: 'rewritten' }] },
    'A write places a new file with one link');
});

test('a parent folder replaced with a junction is never read unchecked', windowsOnly, (t) => {
  const { root, storage, folder } = setup('share-storage-junction-');
  const moved = join(root, 'moved');
  renameSync(folder, moved);
  try { symlinkSync(moved, folder, 'junction'); }
  catch (error) {
    renameSync(moved, folder);
    t.skip(`This computer cannot create a junction here (${(error as Error).message})`);
    return;
  }
  writeFileSync(join(moved, 'uploads.json'), JSON.stringify({ uploads: [{ id: 'junction' }] }));
  assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'first' }] }, 'Reads use only checked state');
  assert.throws(() => storage.write('uploads.json', { uploads: [] }), refused, 'A write refuses the junction');
  assert.throws(() => storage.read('uploads.json', 4096), refused, 'After the refused write the load refuses it too');
  assert.throws(() => new ShareStorage(root).read('uploads.json', 4096), refused, 'A new adapter refuses it');
});
