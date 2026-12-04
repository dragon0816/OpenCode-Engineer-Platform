import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { cleanHelperHelpDirectories, createHelperHelpDirectory } from '../../apps/adapter/src/help/helper-directories.ts';

test('startup removes stale help folders and leaves active, unrelated and linked paths alone', t => {
  const root = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), 'cleanup-help-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = join(root, 'helper-help-ABC123');
  const active = createHelperHelpDirectory(root);
  const unrelated = join(root, 'helper-help-not-a-staging-folder');
  const outside = join(root, 'unrelated');
  const link = join(root, 'helper-help-jct123');
  for (const path of [old, unrelated, outside]) mkdirSync(path);
  writeFileSync(join(outside, 'keep.txt'), 'synthetic');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(outside, link, kind);
  symlinkSync(outside, join(old, 'projects'), kind);

  cleanHelperHelpDirectories(root);

  assert.ok(!existsSync(old));
  for (const path of [active, unrelated, link, join(outside, 'keep.txt')]) assert.ok(existsSync(path));
});
