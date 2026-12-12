import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { processCreated } from '../../apps/adapter/src/runs/process-identity.ts';
import { commandWrapper, endJobProcesses, windowsMembers, type WriterJob } from '../../apps/adapter/src/runs/project-writer-jobs.ts';
import { checkJobHelper, jobHelperNow } from '../../apps/adapter/src/runs/windows-job-helper.ts';

const run = promisify(execFile);
const windows = { skip: process.platform !== 'win32', timeout: 180_000 };
const scratch = (name: string) => mkdtempSync(join(resolve('.phase0/tmp'), name));
const helper = jobHelperNow()!;
const ask = (...args: string[]) => run(helper.file, [...helper.args, ...args], { windowsHide: true, timeout: 30_000 });
const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/** Runs one command through the wrapper and returns what it printed, its exit code and how long the whole run took. */
async function wrapped(cwd: string, script: string) {
  const line = `"${process.execPath}" -e "${script}"`;
  const { file, args } = commandWrapper(helper, process.execPath, line);
  const started = performance.now();
  const child = spawn(file, args, { cwd, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, PATH: dirname(process.execPath) } });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text; });
  child.stdin.end();
  const [code] = await once(child, 'close') as [number];
  return { stdout: stdout.trim(), code, ms: performance.now() - started };
}

/** A writer Job as the registry hands it to a wrapper: an identifier and a launch permit on disk. */
function writer(root: string) {
  const id = randomUUID();
  const permit = join(root, id + '.permit');
  writeFileSync(permit, '');
  return { id, permit } as WriterJob;
}

/** Starts a program that prints its PID and then idles, in the writer's Job. */
async function idleInJob(job: WriterJob) {
  const line = `"${process.execPath}" -e "console.log(process.pid); setInterval(() => {}, 1000)"`;
  const { file, args } = commandWrapper(helper, process.execPath, line, undefined, job);
  const wrapper = spawn(file, args, { windowsHide: true, env: { SystemRoot: process.env.SystemRoot } });
  wrapper.stdin.end();
  const [text] = await Promise.race([once(wrapper.stdout, 'data'), once(wrapper, 'exit').then(() => { throw new Error('The wrapper ended first'); })]);
  return { wrapper, pid: Number(String(text).trim()) };
}

test('the Job helper answers on the Python OEP carries and compiles nothing', windows, async () => {
  assert.equal((await ask('probe')).stdout.trim(), 'OEP-JOB-HELPER 1');
  assert.equal(await checkJobHelper(), true);
  assert.match(helper.file, /python(?:\.exe)?$/i);
  assert.deepEqual(helper.args.slice(0, 3), ['-I', '-S', '-B']);
  const source = readFileSync(helper.args[3], 'utf8');
  // It calls Windows directly. User32 is used only to request foreground for the native sign-in console.
  assert.doesNotMatch(source, /^(?:import|from) subprocess|Popen|CDLL\(/m);
  assert.deepEqual([...new Set(source.match(/WinDLL\('\w+'/g))].sort(), ["WinDLL('advapi32'", "WinDLL('kernel32'", "WinDLL('user32'"]);
  assert.match(source, /def activate_sign_in_console[\s\S]*?free_console\(\)[\s\S]*?'AttachConsole'[\s\S]*?'SetForegroundWindow'[\s\S]*?finally:\s*free_console\(\)/);
  // Unknown modes and malformed calls are "cannot tell" (1), or "could not start" (251) for a helper run.
  for (const [args, code] of [[['members'], 1], [['members', 'not-a-uuid'], 1], [['end', randomUUID()], 1], [['nothing'], 1], [['helper'], 251],
    [['command', process.execPath, '!!', String(process.pid), '-', '-', '-'], 1]] as const) {
    await assert.rejects(ask(...args), (error: { code?: number }) => error.code === code, args.join(' '));
  }
});

test('the test-only hidden sign-in console still gives the CLI a console of its own and keeps the switch from it', windows, async t => {
  const root = scratch('jh-hidden-');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const script = join(root, 'cli.mjs');
  const report = join(root, 'report.json');
  writeFileSync(script, 'import { writeFileSync } from "node:fs";\n' +
    'writeFileSync(process.argv[2], JSON.stringify({ tty: Boolean(process.stdout.isTTY && process.stdin.isTTY), ' +
    'oep: Object.keys(process.env).filter(key => key.toUpperCase().startsWith("OEP_")) }));\nprocess.exitCode = 5;\n');
  const line = Buffer.from(`"${process.execPath}" "${script}" "${report}"`, 'utf8').toString('base64');
  const env = { SystemRoot: process.env.SystemRoot, OEP_HELPER_HIDDEN_CONSOLE: '1' };
  const child = spawn(helper.file, [...helper.args, 'helper-console', process.execPath, line, root], { windowsHide: true, env });
  child.stdin.end();
  const [code] = await once(child, 'close') as [number];
  assert.equal(code, 5);
  // A native console as in a real sign-in, and the request never reaches the CLI.
  assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), { tty: true, oep: [] });
  const source = readFileSync(helper.args[3], 'utf8');
  assert.match(source, /hidden = console and os\.environ\.get\('OEP_HELPER_HIDDEN_CONSOLE'\) == '1'/);
  assert.match(source, /window = CREATE_NEW_CONSOLE if console and not hidden else CREATE_NO_WINDOW/);
  assert.match(source, /if console and not hidden:\s*activate_sign_in_console/);
});

test('a command through the Job helper runs in the folder, returns its exit code and costs well under a second', windows, async t => {
  const root = scratch('jh-run-');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const direct = await wrapped(root, 'console.log(process.cwd().toLowerCase()); process.exit(7)');
  assert.deepEqual([direct.stdout, direct.code], [root.toLowerCase(), 7]);
  // A program ended by Windows keeps its 32-bit status as the wrapper's own exit code.
  assert.equal((await wrapped(root, 'process.exit(3221225786)')).code, 3221225786);
  // The field report on 1.0.43 measured 8 to 12 seconds per command with two PowerShell starts that compiled C#. The
  // program that replaced them took 0.09 s and was quarantined by antivirus. The target for the Python helper is one
  // second per command; five runs, the median counts. Next to fifty other tests a second says nothing, so a plain
  // start of the same Python at the same moment is the measure then.
  const started = performance.now();
  await ask('probe');
  const budget = Math.max(1_000, (performance.now() - started) * 4);
  const times: number[] = [];
  for (let round = 0; round < 5; round++) times.push((await wrapped(root, '0')).ms);
  const median = times.toSorted((a, b) => a - b)[2];
  // Asking Windows about a Job (the check after every command, and every second while a folder is reserved).
  const checks: number[] = [];
  for (let round = 0; round < 5; round++) {
    const asked = performance.now();
    assert.equal(await windowsMembers(randomUUID(), false), 0);
    checks.push(performance.now() - asked);
  }
  const check = checks.toSorted((a, b) => a - b)[2];
  t.diagnostic('command in a Job, median of 5: ' + Math.round(median) + ' ms; Job check, median of 5: ' + Math.round(check) + ' ms');
  assert.ok(median < budget, 'a command in a Job took ' + Math.round(median) + ' ms');
  assert.ok(check < budget, 'the Job check took ' + Math.round(check) + ' ms');
});

test('the wrapper consumes its permit by renaming it and names itself, and without a permit nothing starts', windows, async t => {
  const root = scratch('jh-permit-');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const marker = join(root, 'ran.txt');
  const launch = async (job: WriterJob) => {
    const line = `"${process.execPath}" -e "require('node:fs').writeFileSync(process.argv[1], 'ran')" "${marker}"`;
    const { file, args } = commandWrapper(helper, process.execPath, line, undefined, job);
    const child = spawn(file, args, { windowsHide: true, stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot } });
    return (await once(child, 'exit'))[0] as number;
  };
  const consumed = writer(root);
  assert.equal(await launch(consumed), 0);
  assert.equal(readFileSync(marker, 'utf8'), 'ran');
  assert.equal(existsSync(consumed.permit), false, 'the permit was consumed');
  // "PID creation time" of the wrapper, as Windows recorded it: a later process with that PID has another time.
  assert.match(readFileSync(consumed.permit.replace(/\.permit$/, '.launch'), 'utf8'), /^\d+ 1\d{17}$/);
  assert.equal(await windowsMembers(consumed.id, false), 0, 'the Job is gone with its wrapper');

  rmSync(marker);
  // The adapter revoked the permit first (the same rename): the wrapper starts nothing and leaves no Job behind.
  const revoked = writer(root);
  renameSync(revoked.permit, revoked.permit + '.revoked');
  assert.equal(await launch(revoked), 1);
  assert.equal(existsSync(marker), false, 'nothing ran without the permit');
  assert.equal(existsSync(revoked.permit.replace(/\.permit$/, '.launch')), false);
  // A permit is good for one start.
  assert.equal(await launch(consumed), 1);
  assert.equal(existsSync(marker), false);
  // An identifier that is no UUID never becomes part of an object name.
  const forged = { ...writer(root), id: 'x\\..\\OEP.Writer' } as WriterJob;
  assert.equal(await launch(forged), 1);
  assert.equal(existsSync(forged.permit), true, 'its permit was not touched');
  assert.equal(existsSync(marker), false);
});

test('only a verified member of the Job is ended: the reported creation time and Windows’ own membership both count', windows, async t => {
  const root = scratch('jh-end-');
  const job = writer(root);
  const { wrapper, pid } = await idleInJob(job);
  const outsider = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(async () => {
    outsider.kill();
    if (alive(wrapper)) { wrapper.kill(); await once(wrapper, 'exit'); }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await once(outsider, 'spawn');
  const [created, foreign] = [await processCreated(pid), await processCreated(outsider.pid!)];
  assert.match(created ?? '', /^1\d{17}$/);
  assert.ok(await windowsMembers(job.id, false) >= 1, 'Windows reports the program in the named Job');
  const ended = async (processes: string) => Number((await ask('end', job.id, processes)).stdout.trim());

  // Another process that has the PID now would have another creation time: it is left alone.
  assert.equal(await ended(pid + ':' + (BigInt(created!) + 1n)), 0);
  // A process OEP did not start is no member of the Job, whatever the request says about it.
  assert.equal(await ended(outsider.pid + ':' + foreign), 0);
  await endJobProcesses(job.id, [outsider.pid + ':' + foreign]);
  // Requests that name nothing are ignored, also next to a valid one that names an outsider.
  assert.equal(await ended(['x:1', pid + ':0', pid + ':-1', ':', outsider.pid + ':' + foreign].join(',')), 0);
  await delay(200);
  assert.deepEqual([alive(wrapper), alive(outsider)], [true, true]);
  assert.doesNotThrow(() => process.kill(pid, 0), 'the program in the Job is still running');

  // The member itself, by its own creation time, is ended, and with it the command the wrapper ran.
  assert.equal(await ended(pid + ':' + created), 1);
  const [code] = alive(wrapper) ? await once(wrapper, 'exit') : [wrapper.exitCode];
  assert.equal(code, 1);
  assert.equal(await windowsMembers(job.id, false), 0);
  assert.equal(alive(outsider), true, 'the outsider was never touched');
});

test('a Job that outlives a question is counted, and ending it ends every member and nothing else', windows, async t => {
  const root = scratch('jh-members-');
  const job = writer(root);
  const other = writer(root);
  const first = await idleInJob(job);
  const second = await idleInJob(other);
  t.after(async () => {
    for (const { wrapper } of [first, second]) if (alive(wrapper)) { wrapper.kill(); await once(wrapper, 'exit'); }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  assert.equal(await windowsMembers(randomUUID(), true), 0, 'a Job that does not exist has no members');
  assert.ok(await windowsMembers(job.id, false) >= 1);
  // Counting changes nothing.
  assert.doesNotThrow(() => process.kill(first.pid, 0));
  assert.equal(await windowsMembers(job.id, true), 0, 'the Job was ended and is empty');
  const [code] = alive(first.wrapper) ? await once(first.wrapper, 'exit') : [first.wrapper.exitCode];
  assert.equal(code, 1);
  assert.throws(() => process.kill(first.pid, 0));
  // The other writer's Job is another Job.
  assert.ok(await windowsMembers(other.id, false) >= 1);
  assert.doesNotThrow(() => process.kill(second.pid, 0));
  // A wrapper that ends takes its Job with it: Windows ends the members when the Job's last handle closes.
  second.wrapper.kill();
  await once(second.wrapper, 'exit');
  for (let waited = 0; waited < 50 && await windowsMembers(other.id, false); waited++) await delay(100);
  assert.equal(await windowsMembers(other.id, false), 0);
  assert.throws(() => process.kill(second.pid, 0));
});
