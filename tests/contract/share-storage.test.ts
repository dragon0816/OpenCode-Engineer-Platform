// Share Platform state files: an unchanged file is answered from what this process last wrote or read, so polling the
// upload journal does not start the Windows file check each time; a file another process replaced gets the full check.
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { ShareStorage, sharePlatformFolder } from '../../apps/adapter/src/share-platform/storage.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

test('an unchanged state file is not checked again; a replaced one is', { skip: process.platform !== 'win32' && 'Windows file check' },
  (t) => {
    const root = mkdtempSync(join(requireTestDataDir(), 'share-storage-'));
    const storage = new ShareStorage(root);
    storage.write('uploads.json', { uploads: [{ id: 'first' }] });
    const python = process.env.OEP_PYTHON;
    t.after(() => {
      if (python === undefined) delete process.env.OEP_PYTHON;
      else process.env.OEP_PYTHON = python;
    });
    // With no Python every full check fails, so a successful read proves it was answered without one.
    process.env.OEP_PYTHON = join(root, 'missing-python.exe');
    const read = storage.read<{ uploads: { id: string }[] }>('uploads.json', 4096)!;
    assert.deepEqual(read, { uploads: [{ id: 'first' }] });
    read.uploads.push({ id: 'changed by the caller' });
    assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'first' }] }, 'Each read returns its own copy');
    assert.throws(() => storage.read('uploads.json', 8), (error: HttpError) => error.detail.code === 'share-storage',
      'The size limit still applies');

    // Another OEP process writes the journal: the next read goes through the full check again.
    const folder = join(root, sharePlatformFolder);
    writeFileSync(join(folder, 'other.tmp'), JSON.stringify({ uploads: [{ id: 'other process' }] }));
    renameSync(join(folder, 'other.tmp'), join(folder, 'uploads.json'));
    assert.throws(() => storage.read('uploads.json', 4096), (error: HttpError) => error.detail.code === 'share-storage');
    if (python === undefined) delete process.env.OEP_PYTHON;
    else process.env.OEP_PYTHON = python;
    assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'other process' }] });
    process.env.OEP_PYTHON = join(root, 'missing-python.exe');
    assert.deepEqual(storage.read('uploads.json', 4096), { uploads: [{ id: 'other process' }] }, 'A checked read is kept too');
  });
