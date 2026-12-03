import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { jobHelperKey, prepareJobHelper, verifiedJobHelper } from '../../apps/adapter/src/runs/windows-job-helper.ts';

// Review of the 1.0.43 terminal fixes: the cache folder was private only when OEP had created it. `icacls /grant:r` left
// a rule for another account that was already there, and the folder's owner, and a junction in place of the folder made
// OEP protect and prune the junction's target. The record next to the program proves nothing when the same writer can
// replace both. The folder is now read back after it is protected, and one that fails is set aside.

const run = promisify(execFile);
const windows = { skip: process.platform !== 'win32', timeout: 240_000 };
const system32 = (...parts: string[]) => join(process.env.SystemRoot ?? 'C:/Windows', 'System32', ...parts);
const icacls = system32('icacls.exe');
const windowsPowerShell = system32('WindowsPowerShell', 'v1.0', 'powershell.exe');
const users = 'S-1-5-32-545';
const expected = async () => [/"(S-1-[\d-]+)"\s*$/.exec((await run(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'])).stdout.trim())![1],
  'S-1-5-18', 'S-1-5-32-544'].sort();

function scratch(t: { after(run: () => void): void }, name: string) {
  mkdirSync(resolve('.phase0/tmp'), { recursive: true });
  const folder = mkdtempSync(join(resolve('.phase0/tmp'), name));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return folder;
}

/** The owner and the accounts with a rule on `path`, as SIDs. */
async function security(path: string) {
  const { stdout } = await run(windowsPowerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '$sid = [Security.Principal.SecurityIdentifier]; $acl = Get-Acl -LiteralPath $env:OEP_TEST_PATH; ' +
    "'owner ' + $acl.GetOwner($sid).Value; $acl.GetAccessRules($true, $true, $sid) | ForEach-Object { 'rule ' + $_.IdentityReference.Value }"],
  { env: { SystemRoot: process.env.SystemRoot, OEP_TEST_PATH: path }, windowsHide: true });
  const lines = stdout.trim().split(/\r?\n/).map(line => line.trim());
  return { owner: lines.find(line => line.startsWith('owner '))!.slice(6),
    rules: [...new Set(lines.filter(line => line.startsWith('rule ')).map(line => line.slice(5)))].sort() };
}
const rejected = (data: string) => readdirSync(data).filter(name => name.startsWith('job-helper.rejected-'));

test('a cache folder that was there with a rule for another account is made private or set aside, never used as it is', windows, async t => {
  const data = scratch(t, 'jhp-');
  const root = join(data, 'job-helper');
  const wanted = await expected();
  // The folder exists before OEP ever ran, and BUILTIN\Users may modify everything in it.
  mkdirSync(root);
  await run(icacls, [root, '/grant', `*${users}:(OI)(CI)M`]);
  assert.ok((await security(root)).rules.includes(users));
  const first = await prepareJobHelper(data);
  assert.ok(first.path, 'the program was built: ' + first.reason);
  // The folder's rules were replaced as a whole, so the other account's rule is gone from it and from the program.
  for (const path of [root, dirname(first.path), first.path]) assert.deepEqual((await security(path)).rules, wanted, path);
  assert.deepEqual(rejected(data), []);

  // A rule for another account on the program itself: whoever holds it could have replaced the program and its record
  // together. The whole folder is set aside under another name, with what is in it, and a new one is built.
  await run(icacls, [first.path, '/grant', `*${users}:M`]);
  assert.equal(verifiedJobHelper(dirname(first.path), jobHelperKey()), first.path, 'the record alone still looks right');
  const second = await prepareJobHelper(data);
  assert.equal(second.path, first.path);
  assert.deepEqual((await security(second.path!)).rules, wanted);
  const [aside] = rejected(data);
  assert.ok(aside && rejected(data).length === 1, 'the folder that failed the check was set aside');
  assert.deepEqual(readdirSync(join(data, aside, dirname(first.path).slice(root.length + 1))).sort(), ['manifest.json', 'oep-job-helper.exe'],
    'nothing in the folder that was set aside was deleted');
  assert.equal((await run(second.path!, ['probe'])).stdout.trim(), 'OEP-JOB-HELPER 1');

  // Another owner. Only an elevated process may give a folder away, so this part runs where that is possible.
  const gave = await run(icacls, [dirname(second.path!), '/setowner', '*S-1-5-18']).then(() => true, () => false);
  if (gave && (await security(dirname(second.path!))).owner === 'S-1-5-18') {
    const third = await prepareJobHelper(data);
    assert.equal(third.path, first.path);
    assert.equal(rejected(data).length, 2, 'a folder owned by another account was set aside');
    assert.ok(wanted.includes((await security(dirname(third.path!))).owner) );
  } else t.diagnostic('the owner of a folder could not be changed without elevation; the foreign-owner case was not run');
});

test('a junction in place of the cache folder or of a build is never followed', windows, async t => {
  const data = scratch(t, 'jhj-');
  const elsewhere = scratch(t, 'jhj-target-');
  const root = join(data, 'job-helper');
  writeFileSync(join(elsewhere, 'sentinel.txt'), 'synthetic');
  mkdirSync(join(elsewhere, 'old-build'));
  writeFileSync(join(elsewhere, 'old-build', 'keep.txt'), 'synthetic');

  // The cache folder is a junction to a folder somewhere else. Protecting and pruning it would act on that folder.
  symlinkSync(elsewhere, root, 'junction');
  const first = await prepareJobHelper(data);
  assert.ok(first.path, 'the program was built: ' + first.reason);
  assert.equal(lstatSync(root).isSymbolicLink(), false, 'the cache folder is a real folder now');
  assert.equal(realpathSync.native(first.path).toLowerCase().startsWith(realpathSync.native(data).toLowerCase()), true);
  const [aside] = rejected(data);
  assert.equal(lstatSync(join(data, aside)).isSymbolicLink(), true, 'the junction was renamed as a link');
  // Nothing was written to, pruned from or changed in the junction's target.
  assert.deepEqual(readdirSync(elsewhere).sort(), ['old-build', 'sentinel.txt']);
  assert.deepEqual(readdirSync(join(elsewhere, 'old-build')), ['keep.txt']);

  // The folder of the build is a junction to a folder that holds a program and a matching record.
  const build = dirname(first.path);
  const planted = join(elsewhere, 'planted');
  mkdirSync(planted);
  for (const name of ['oep-job-helper.exe', 'manifest.json']) copyFileSync(join(build, name), join(planted, name));
  rmSync(build, { recursive: true, force: true });
  symlinkSync(planted, build, 'junction');
  assert.equal(verifiedJobHelper(build, jobHelperKey()), undefined, 'a build behind a junction is not verified, whatever its record says');
  const second = await prepareJobHelper(data);
  assert.equal(second.path, first.path);
  assert.equal(lstatSync(build).isSymbolicLink(), false);
  assert.equal(realpathSync.native(second.path!).toLowerCase().startsWith(realpathSync.native(data).toLowerCase()), true);
  assert.equal(rejected(data).length, 2);
  assert.deepEqual(readdirSync(planted).sort(), ['manifest.json', 'oep-job-helper.exe'], 'the junction’s target was left as it was');
  assert.deepEqual(readdirSync(elsewhere).sort(), ['old-build', 'planted', 'sentinel.txt']);
});

// Found while rerunning the gates: one test process runs with an environment in which the check prints nothing. The
// first version took "the check did not run" for "the folder is not private" and set the cache aside under every other
// process that was using it, which failed a command in another test.
test('a check that could not run says nothing about the folder: nothing is set aside and the program is not used', windows, async t => {
  const data = scratch(t, 'jhu-');
  const first = await prepareJobHelper(data);
  assert.ok(first.path, 'the program was built: ' + first.reason);
  const built = statSync(first.path).mtimeMs;
  // A Windows folder whose PowerShell answers nothing the check understands: it exits with a code and prints nothing.
  const fake = scratch(t, 'jhu-windows-');
  mkdirSync(join(fake, 'System32', 'WindowsPowerShell', 'v1.0'), { recursive: true });
  copyFileSync(first.path, join(fake, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const blind = await prepareJobHelper(data, { ...process.env, SystemRoot: fake });
  assert.deepEqual([blind.path, blind.reason], [undefined, 'protect'], 'without the check the program is not used');
  assert.deepEqual(rejected(data), [], 'a folder is set aside on a finding only');
  assert.equal(verifiedJobHelper(dirname(first.path), jobHelperKey()), first.path, 'the cache is as it was');
  // With the check back, the same program is used again, without a new build.
  const again = await prepareJobHelper(data);
  assert.equal(again.path, first.path);
  assert.equal(statSync(first.path).mtimeMs, built);
});
