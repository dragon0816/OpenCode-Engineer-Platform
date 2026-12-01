import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { helperFolderFiles, walkProjectFolder } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';

test('an external helper gets the project folder without tool folders, output, secrets or oversized files', () => {
  mkdirSync(join(process.cwd(), '.phase0/tmp'), { recursive: true });
  const root = canonicalWorkspaceDirectory(mkdtempSync(join(process.cwd(), '.phase0/tmp', 'helper-folder-')));
  try {
    const put = (path: string, content: string | Buffer) => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), content);
    };
    put('README.md', '# Synthetic project');
    put('src/main.py', 'print("synthetic")');
    put('src/deep/notes.txt', 'Synthetic notes');
    put('node_modules/dep/index.js', 'module.exports = 1');
    put('.git/config', '[core]');
    put('__pycache__/main.pyc', 'x');
    put('output/report.txt', 'OEP output');
    put('.env', 'TOKEN=synthetic');
    put('config/secrets.json', '{}');
    put('keys/server.pem', 'synthetic');
    put('src/leak.txt', 'token sk-ant-' + 'a'.repeat(30));
    put('data/large.bin', Buffer.alloc(600 * 1024));
    const { files, skipped } = walkProjectFolder(root, 1024 * 1024, () => {});
    assert.deepEqual(files.map(([name]) => name), ['README.md', 'src/deep/notes.txt', 'src/main.py']);
    assert.equal(files[2][1].toString(), 'print("synthetic")');
    // The token-like text and the file over the per-file limit are counted, not sent.
    assert.equal(skipped, 2);
    // The byte budget stops reading further files.
    assert.deepEqual(walkProjectFolder(root, 30, () => {}).files.map(([name]) => name), ['README.md']);
    assert.ok(helperFolderFiles >= 100);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
