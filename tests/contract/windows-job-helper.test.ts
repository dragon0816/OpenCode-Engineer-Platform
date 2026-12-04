import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { commandWrapper, windowsMembers } from '../../apps/adapter/src/runs/project-writer-jobs.ts';
import { helperState, jobHelper, jobHelperKey, prepareJobHelper, verifiedJobHelper } from '../../apps/adapter/src/runs/windows-job-helper.ts';

const run = promisify(execFile);
const windows = { skip: process.platform !== 'win32', timeout: 180_000 };
const scratch = (name: string) => mkdtempSync(join(resolve('.phase0/tmp'), name));
// Windows' own tools by their full paths: under Git Bash the bare names find GNU tools of the same name.
const system32 = (...parts: string[]) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...parts);
const whoami = system32('whoami.exe');
const windowsPowerShell = system32('WindowsPowerShell', 'v1.0', 'powershell.exe');

/** Runs one command through a wrapper and returns what it printed, its exit code and how long the whole run took. */
async function wrapped(helper: string | undefined, cwd: string, script: string) {
  const line = `"${process.execPath}" -e "${script}"`;
  const { file, args } = commandWrapper(helper, process.env, process.execPath, line);
  const started = performance.now();
  const child = spawn(file, args, { cwd, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, PATH: dirname(process.execPath) } });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text; });
  child.stdin.end();
  const [code] = await once(child, 'close') as [number];
  return { stdout: stdout.trim(), code, ms: performance.now() - started };
}

test('the Job helper is named by its sources, so a changed source is another build', () => {
  const key = jobHelperKey();
  assert.match(key, /^[a-f\d]{64}$/);
  assert.equal(jobHelperKey(), key);
  const changed = jobHelperKey(path => path.endsWith('helper-process-job.cs') ? Buffer.from('changed') : readFileSync(path));
  assert.notEqual(changed, key);
});

test('plugin recovery and CLI wrappers can use an existing Job assembly without compiling', windows, async t => {
  const root = scratch('job-assembly-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assembly = await prepareJobHelper(root);
  assert.ok(assembly.path, assembly.reason);
  const command = '"' + process.execPath + '" -e "console.log(12345)"';
  for (const [script, args, expected] of [
    ['plugin-job.ps1', '', ''],
    ['helper-process-job.ps1', '-Executable $env:OEP_TEST_EXE -CommandLine $env:OEP_TEST_LINE -Directory $env:TMP', '12345'],
  ]) {
    const { stdout }: { stdout: string } = await run(windowsPowerShell, ['-NoProfile', '-NonInteractive', '-Command',
      "function Add-Type { throw 'runtime compilation requested' }; & $env:OEP_TEST_SCRIPT " + args],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root,
      OEP_JOB_ASSEMBLY: assembly.path, OEP_PLUGIN_RECOVER: '1', OEP_PLUGIN_INSTANCE: randomUUID().replaceAll('-', ''),
      OEP_TEST_SCRIPT: resolve('scripts/windows', script), OEP_TEST_EXE: process.execPath,
      OEP_TEST_LINE: Buffer.from(command).toString('base64') } });
    assert.equal(stdout.trim(), expected);
  }
});

test('the Job helper is built once, kept in a folder only the owner can write, and built again when its bytes or record differ', windows, async t => {
  const data = scratch('jh-');
  t.after(() => rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const first = await prepareJobHelper(data);
  assert.ok(first.path, 'the program was built: ' + first.reason);
  const folder = dirname(first.path);
  assert.equal(dirname(folder), join(data, 'job-helper'));
  assert.deepEqual(readdirSync(folder).sort(), ['manifest.json', 'oep-job-helper.exe']);
  assert.equal(verifiedJobHelper(folder, jobHelperKey()), first.path);
  assert.equal((await run(first.path, ['probe'])).stdout.trim(), 'OEP-JOB-HELPER 1');

  // Only the owner, SYSTEM and Administrators hold rights on the folder and on what is in it, and none is inherited
  // from the data folder above: no other user can replace the program.
  const owner = /"(S-1-[\d-]+)"\s*$/.exec((await run(whoami, ['/user', '/fo', 'csv', '/nh'])).stdout.trim())![1];
  for (const path of [join(data, 'job-helper'), folder, first.path]) {
    const { stdout } = await run(windowsPowerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '(Get-Acl -LiteralPath $env:OEP_TEST_PATH).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value + " " + [int]$_.FileSystemRights }; ' +
      '"protected " + (Get-Acl -LiteralPath $env:OEP_TEST_PATH).AreAccessRulesProtected'],
    { env: { SystemRoot: process.env.SystemRoot, OEP_TEST_PATH: path }, windowsHide: true });
    const lines = stdout.trim().split(/\r?\n/).map(line => line.trim());
    const rules = lines.filter(line => line.startsWith('S-1-')).map(line => line.split(' ')[0]).sort();
    assert.deepEqual(rules, ['S-1-5-18', 'S-1-5-32-544', owner].sort(), 'only these three hold rights on ' + path);
    if (path === join(data, 'job-helper')) assert.ok(lines.includes('protected True'), 'the cache folder inherits no rules');
  }

  // A second start finds the same program and does not build again.
  const built = statSync(first.path).mtimeMs;
  const second = await prepareJobHelper(data);
  assert.equal(second.path, first.path);
  assert.equal(statSync(first.path).mtimeMs, built);

  // Bytes that are not the recorded ones are never started: the build is removed and made again.
  writeFileSync(first.path, Buffer.concat([readFileSync(first.path), Buffer.from('tampered')]));
  assert.equal(verifiedJobHelper(folder, jobHelperKey()), undefined);
  const rebuilt = await prepareJobHelper(data);
  assert.equal(rebuilt.path, first.path);
  assert.equal(verifiedJobHelper(folder, jobHelperKey()), first.path);
  assert.equal((await run(first.path, ['probe'])).stdout.trim(), 'OEP-JOB-HELPER 1');

  // A record for other sources (an older OEP's build under this name) is not accepted either.
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ key: 'other', sha256: 'other' }));
  assert.equal(verifiedJobHelper(folder, jobHelperKey()), undefined);
  assert.equal((await prepareJobHelper(data)).path, first.path);
  assert.equal(JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')).key, jobHelperKey());
});

test('a command through the Job helper costs well under a second, and Windows PowerShell gives the same result', windows, async t => {
  const helper = await jobHelper();
  assert.ok(helper, 'the Job helper is available on this machine');
  const root = scratch('jh-run-');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const script = 'console.log(process.cwd().toLowerCase()); process.exit(7)';
  const direct = await wrapped(helper, root, script);
  assert.deepEqual([direct.stdout, direct.code], [root.toLowerCase(), 7]);
  // The other way, for a machine where the program cannot be built or started.
  const fallback = await wrapped(undefined, root, script);
  assert.deepEqual([fallback.stdout, fallback.code], [direct.stdout, 7]);
  // The field report measured 8 to 12 seconds per command with two PowerShell starts. Five runs, the median counts.
  // The target is one second. When this test runs next to fifty others, a second says nothing about the helper, so the
  // budget is then half of what the PowerShell way took at the same moment (it is about a fifteenth on a quiet machine).
  const budget = Math.max(1_000, fallback.ms / 2);
  const times: number[] = [];
  for (let round = 0; round < 5; round++) times.push((await wrapped(helper, root, '0')).ms);
  const median = times.toSorted((a, b) => a - b)[2];
  assert.ok(median < budget, 'a command in a Job took ' + Math.round(median) + ' ms with the helper; PowerShell took ' + Math.round(fallback.ms));
  // Asking Windows about a Job (the check after every command, and every second while a folder is reserved).
  const checks: number[] = [];
  for (let round = 0; round < 5; round++) {
    const asked = performance.now();
    assert.equal(await windowsMembers(randomUUID(), false), 0);
    checks.push(performance.now() - asked);
  }
  const check = checks.toSorted((a, b) => a - b)[2];
  assert.ok(check < budget, 'the Job check took ' + Math.round(check) + ' ms; PowerShell took ' + Math.round(fallback.ms) + ' for a command');
});

// Review of the 1.0.43 terminal fixes: while a first build hung, every Job operation waited the full twenty seconds for
// it again before it used PowerShell.
test('a preparation that hangs is waited for once, a failed one is not tried again, and changed bytes are not started', async t => {
  const folder = scratch('jh-state-');
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const lines: string[] = [];
  const log = (line: string) => { lines.push(line); };
  type Result = { path?: string; sha256?: string; reason?: string };
  let calls = 0;
  let settle!: (result: Result) => void;
  const hung = helperState(() => { calls++; return new Promise<Result>(resolve => { settle = resolve; }); }, 300, log);
  // The first caller waits, for the given time and no longer.
  let started = performance.now();
  assert.equal(await hung.get(), undefined);
  assert.ok(performance.now() - started >= 250, 'the first caller waited for the preparation');
  // Later callers are told at once, and the preparation is not started again.
  started = performance.now();
  for (let round = 0; round < 5; round++) assert.equal(await hung.get(), undefined);
  assert.ok(performance.now() - started < 150, 'later callers did not wait again: ' + Math.round(performance.now() - started) + ' ms');
  assert.deepEqual([hung.now(), calls, lines.length], [undefined, 1, 0]);
  // Once it has settled, the program is used.
  const path = join(folder, 'program.bin');
  writeFileSync(path, 'synthetic program');
  settle({ path, sha256: createHash('sha256').update('synthetic program').digest('hex') });
  await delay(20);
  assert.deepEqual([await hung.get(), hung.now(), calls], [path, path, 1]);
  // Bytes that are no longer the verified ones are not started, and the process stops using the program.
  writeFileSync(path, 'replaced');
  assert.deepEqual([await hung.get(), hung.now()], [undefined, undefined]);
  writeFileSync(path, 'synthetic program');
  assert.equal(await hung.get(), undefined, 'a program that was given up stays given up in this process');
  assert.deepEqual(lines, ['OEP job helper is not used: changed. Windows PowerShell runs the Job operations instead.']);

  // A build that failed is known for the rest of the process: one attempt, one log line, no waiting.
  lines.length = 0;
  calls = 0;
  const broken = helperState(async () => { calls++; return { reason: 'build' }; }, 300, log);
  started = performance.now();
  for (let round = 0; round < 5; round++) assert.equal(await broken.get(), undefined);
  assert.ok(performance.now() - started < 150);
  assert.deepEqual([calls, lines], [1, ['OEP job helper is not used: build. Windows PowerShell runs the Job operations instead.']]);
  const thrown = helperState(() => { calls++; return Promise.reject(new Error('synthetic')); }, 300, log);
  assert.deepEqual([await thrown.get(), await thrown.get(), calls], [undefined, undefined, 2]);
  assert.match(lines[1], /not used: error\./);
});
