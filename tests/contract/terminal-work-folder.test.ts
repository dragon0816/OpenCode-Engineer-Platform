// OEP's own writes and deletes in Main's terminal work folder never follow a link the agent put there (review fixes
// 2026-12-11): the agent runs as the owner and can replace the helper, the work folder or the conversation workspace with
// a hard link, a symbolic link or a junction to a file or folder outside OEP's data. Synthetic temporary folders only.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { outlookDraftHelper, prepareTerminalWorkFolder, removeTerminalWorkFolder } from '../../apps/adapter/src/runs/terminal-work-folder.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

const helper = 'scripts/windows/' + outlookDraftHelper;
const outside = 'synthetic outside file';

function fixture(t: TestContext) {
  const root = guardedFixtureDirectory('oep-work-folder-links-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, 'data', 'sessions', '00000000-0000-4000-8000-000000000001');
  const victim = join(root, 'victim');
  mkdirSync(join(victim, 'terminal'), { recursive: true });
  writeFileSync(join(victim, 'keep.txt'), outside);
  writeFileSync(join(victim, 'terminal', 'keep.txt'), outside);
  return { workspace, victim, folder: prepareTerminalWorkFolder(workspace) };
}

/** A file symbolic link needs Developer Mode or elevation on Windows; the test is skipped where it cannot be made. */
function fileSymlink(target: string, path: string) {
  try { symlinkSync(target, path, 'file'); return true; }
  catch (error) { if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return false; throw error; }
}

test('a hard link in place of the helper is replaced, and the file it shared stays as it was', t => {
  const { victim, folder } = fixture(t);
  const copy = join(folder, outlookDraftHelper);
  rmSync(copy);
  linkSync(join(victim, 'keep.txt'), copy);
  prepareTerminalWorkFolder(join(folder, '..'));
  assert.equal(readFileSync(join(victim, 'keep.txt'), 'utf8'), outside);
  assert.ok(readFileSync(copy).equals(readFileSync(helper)), 'the helper is in place');
  assert.equal(lstatSync(copy).nlink, 1);
});

test('a symbolic link in place of the helper is removed as a link, and its target stays as it was', t => {
  const { victim, folder } = fixture(t);
  const copy = join(folder, outlookDraftHelper);
  rmSync(copy);
  if (!fileSymlink(join(victim, 'keep.txt'), copy)) return t.skip('file symbolic links need Developer Mode or elevation');
  prepareTerminalWorkFolder(join(folder, '..'));
  assert.equal(readFileSync(join(victim, 'keep.txt'), 'utf8'), outside);
  assert.equal(lstatSync(copy).isSymbolicLink(), false);
  assert.deepEqual(readFileSync(copy), readFileSync(helper));
});

test('a junction in place of the work folder is removed as a link before the helper is written', t => {
  const { workspace, victim, folder } = fixture(t);
  rmSync(folder, { recursive: true });
  symlinkSync(join(victim, 'terminal'), folder, 'junction');
  assert.equal(prepareTerminalWorkFolder(workspace), folder);
  assert.equal(lstatSync(folder).isSymbolicLink(), false);
  assert.equal(existsSync(join(victim, 'terminal', outlookDraftHelper)), false);
  assert.equal(readFileSync(join(victim, 'terminal', 'keep.txt'), 'utf8'), outside);
});

/** Replaces the conversation workspace with a junction to the victim folder, the way the agent's own command could. */
function junctionWorkspace(workspace: string, victim: string) {
  renameSync(workspace, workspace + '-moved');
  symlinkSync(victim, workspace, 'junction');
}
const attempt = (action: () => unknown) => { try { action(); } catch { /* Refusing is the expected outcome. */ } };

test('preparing the work folder through a junction in place of the conversation workspace writes nothing outside', t => {
  const { workspace, victim } = fixture(t);
  rmSync(join(victim, 'terminal'), { recursive: true });
  junctionWorkspace(workspace, victim);
  assert.throws(() => prepareTerminalWorkFolder(workspace));
  assert.equal(existsSync(join(victim, 'terminal')), false, 'no folder is made outside');
});

test('preparing a new workspace through a junction further up (the sessions folder) makes no folder outside', t => {
  const { workspace, victim } = fixture(t);
  const sessions = join(workspace, '..');
  renameSync(sessions, sessions + '-moved');
  const target = join(victim, 'sessions-target');
  mkdirSync(target);
  symlinkSync(target, sessions, 'junction');
  const fresh = join(sessions, '00000000-0000-4000-8000-000000000002');
  assert.throws(() => prepareTerminalWorkFolder(fresh));
  assert.equal(existsSync(join(target, '00000000-0000-4000-8000-000000000002')), false, 'no folder is made outside');
});

test('a read-only, changed helper is replaced with the current one', t => {
  const { folder } = fixture(t);
  const copy = join(folder, outlookDraftHelper);
  writeFileSync(copy, 'changed');
  chmodSync(copy, 0o444);
  prepareTerminalWorkFolder(join(folder, '..'));
  assert.ok(readFileSync(copy).equals(readFileSync(helper)), 'the helper is current');
});

test('removing the work folder through a junction in place of the conversation workspace deletes nothing outside', t => {
  const { workspace, victim } = fixture(t);
  junctionWorkspace(workspace, victim);
  attempt(() => removeTerminalWorkFolder(workspace));
  assert.equal(existsSync(join(victim, 'terminal', 'keep.txt')), true, 'the outside folder is still there');
});

test('removing the work folder through a junction further up (the sessions folder) deletes nothing outside', t => {
  const { workspace, victim } = fixture(t);
  const sessions = join(workspace, '..');
  renameSync(sessions, sessions + '-moved');
  const target = join(victim, 'sessions-target');
  mkdirSync(join(target, '00000000-0000-4000-8000-000000000001', 'terminal'), { recursive: true });
  writeFileSync(join(target, '00000000-0000-4000-8000-000000000001', 'terminal', 'keep.txt'), outside);
  symlinkSync(target, sessions, 'junction');
  attempt(() => removeTerminalWorkFolder(workspace));
  assert.equal(existsSync(join(target, '00000000-0000-4000-8000-000000000001', 'terminal', 'keep.txt')), true);
});

test('removing the work folder removes a junction in its place, or inside it, as a link only', t => {
  const { workspace, victim, folder } = fixture(t);
  symlinkSync(victim, join(folder, 'inside'), 'junction');
  removeTerminalWorkFolder(workspace);
  assert.equal(existsSync(folder), false);
  assert.equal(readFileSync(join(victim, 'keep.txt'), 'utf8'), outside);
  symlinkSync(join(victim, 'terminal'), folder, 'junction');
  removeTerminalWorkFolder(workspace);
  assert.equal(existsSync(folder), false);
  assert.equal(readFileSync(join(victim, 'terminal', 'keep.txt'), 'utf8'), outside);
  // A deleted conversation without a workspace has nothing to remove.
  rmSync(workspace, { recursive: true });
  assert.doesNotThrow(() => removeTerminalWorkFolder(workspace));
});
