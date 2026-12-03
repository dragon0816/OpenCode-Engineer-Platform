import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { projectReadFailure, readSelectedProjectFiles } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { openWorkspaceFile, WorkspaceFileChanged, WorkspacePathError } from '../../apps/adapter/src/runs/workspace.ts';

const code = (expected: string) => (issue: unknown) => issue instanceof HttpError && issue.detail.code === expected;
function scratch(t: { after(run: () => void): void }) {
  mkdirSync(resolve('.phase0/tmp'), { recursive: true });
  const root = mkdtempSync(join(resolve('.phase0/tmp'), 'pfr-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return root;
}

// Field report on 1.0.43: one "project-folder-invalid" during repeated writes in a project with two terminals open.
// A read of a file that another program rewrites at that moment is refused by the pinned read, and so is a read of a
// file that is not there. Both reached the assistant as an invalid project folder.
test('a project file that another program rewrites is read again, and a missing or busy file says so', async t => {
  const root = scratch(t);
  writeFileSync(join(root, 'notes.txt'), 'synthetic');
  const waits: number[] = [];
  const wait = (ms: number) => { waits.push(ms); };
  const check = () => {};

  assert.deepEqual(readSelectedProjectFiles(root, ['notes.txt'], check).map(([name, data]) => [name, data.toString()]), [['notes.txt', 'synthetic']]);

  // The file changed during the first two reads: the third one is returned.
  let reads = 0;
  const twice = () => { if (++reads <= 2) throw new WorkspaceFileChanged(); return { data: Buffer.from('third') }; };
  assert.equal(readSelectedProjectFiles(root, ['notes.txt'], check, twice, wait)[0][1].toString(), 'third');
  assert.deepEqual([reads, waits.length], [3, 2]);

  // It never holds still: the assistant is told that the file is busy, not that the folder is invalid.
  reads = 0;
  const always = (): never => { reads++; throw new WorkspaceFileChanged(); };
  assert.throws(() => readSelectedProjectFiles(root, ['notes.txt'], check, always, wait), code('project-file-busy'));
  assert.equal(reads, 4);
  // A file another program holds open is busy as well.
  const held = (): never => { throw Object.assign(new Error('synthetic'), { code: 'EBUSY' }); };
  assert.throws(() => readSelectedProjectFiles(root, ['notes.txt'], check, held, wait), code('project-file-busy'));

  // Review of the 1.0.43 terminal fixes: "access denied" on a file that stays the same is a denial. It is not tried
  // again and not called busy.
  for (const errno of ['EPERM', 'EACCES']) {
    reads = 0;
    waits.length = 0;
    const denied = (): never => { reads++; throw Object.assign(new Error('synthetic'), { code: errno }); };
    assert.throws(() => readSelectedProjectFiles(root, ['notes.txt'], check, denied, wait), code('project-file-denied'), errno);
    assert.deepEqual([reads, waits.length], [1, 0], errno);
  }
  // Windows gives the same answer for a file that is being replaced at that moment. That one changed, so it is read
  // again, and it is busy if it never holds still.
  reads = 0;
  const replaced = (): never => {
    writeFileSync(join(root, 'notes.txt'), 'version ' + (++reads) + ' '.repeat(reads));
    throw Object.assign(new Error('synthetic'), { code: 'EPERM' });
  };
  assert.throws(() => readSelectedProjectFiles(root, ['notes.txt'], check, replaced, wait), code('project-file-busy'));
  assert.equal(reads, 4);
  writeFileSync(join(root, 'notes.txt'), 'synthetic');

  // A file that is not there is not found. It is looked for twice, because replacing a file removes it for a moment.
  waits.length = 0;
  assert.throws(() => readSelectedProjectFiles(root, ['absent.txt'], check, undefined, wait), code('file-not-found'));
  assert.equal(waits.length, 1);
  // A path that is unsafe for another reason is refused as before, without another attempt.
  reads = 0;
  const unsafe = (): never => { reads++; throw new WorkspacePathError(); };
  assert.throws(() => readSelectedProjectFiles(root, ['notes.txt'], check, unsafe, wait), WorkspacePathError);
  assert.equal(reads, 1);
  assert.throws(() => readSelectedProjectFiles(root, ['../outside.txt'], check, undefined, wait), code('project-folder-invalid'));

  // What the assistant is told, and the log line: the code and the kind of error, no path and no message.
  const lines: string[] = [];
  const log = (line: string) => { lines.push(line); };
  assert.deepEqual(projectReadFailure(new HttpError(409, 'project-file-busy'), log), { isError: true, error: 'project-file-busy' });
  assert.deepEqual(projectReadFailure(new HttpError(404, 'file-not-found'), log), { isError: true, error: 'file-not-found' });
  assert.deepEqual(projectReadFailure(new Error('C:\\synthetic\\path'), log), { isError: true, error: 'project-folder-invalid' });
  assert.deepEqual(lines, ['OEP project file read failed: project-file-busy (HttpError)',
    'OEP project file read failed: file-not-found (HttpError)', 'OEP project file read failed: project-folder-invalid (Error)']);
});

test('reads next to a program that rewrites the file all succeed, and the pinned read names a change as a change', {
  skip: process.platform !== 'win32', timeout: 120_000 }, async t => {
  const root = scratch(t);
  writeFileSync(join(root, 'notes.txt'), 'line 0\n');
  // As a loop in a terminal does: the same file, written again every few milliseconds.
  const writer = spawn(process.execPath, ['-e', 'const fs = require("node:fs"); let n = 0; setInterval(() => { ' +
    'try { fs.writeFileSync("notes.txt", "line " + (++n) + "\\n".repeat(1 + n % 50)); } catch {} }, 2)'], { cwd: root, stdio: 'ignore' });
  t.after(() => { writer.kill(); });
  await delay(500);
  // The pinned read alone: every refusal is the change, never "unsafe".
  for (let round = 0; round < 20; round++) {
    try { openWorkspaceFile(root, 'notes.txt', 512 * 1024); }
    catch (error) { assert.ok(error instanceof WorkspaceFileChanged, 'a rewrite during the read is reported as a change: ' + String(error)); }
  }
  // The assistant's read: all of them return a whole version of the file.
  for (let round = 0; round < 20; round++) {
    const [[, data]] = readSelectedProjectFiles(root, ['notes.txt'], () => {});
    assert.match(data.toString(), /^line \d+\n+$/);
  }
  writer.kill();
  await once(writer, 'exit');
});
