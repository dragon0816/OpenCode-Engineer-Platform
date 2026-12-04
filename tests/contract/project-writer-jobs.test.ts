import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseTerminalCommand } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { runHelperProcess, windowsArgument, windowsPowerShell } from '../../apps/adapter/src/runs/external-direct.ts';
import { processCreated, windowsProcess } from '../../apps/adapter/src/runs/process-identity.ts';
import { askJob, commandWrapper, endRequestLimit, ProjectWriterJobs, windowsWrapperGone, type WriterJob } from '../../apps/adapter/src/runs/project-writer-jobs.ts';
import { jobHelperNow } from '../../apps/adapter/src/runs/windows-job-helper.ts';
import { runTerminalFolder, terminalFolderEnvironment } from '../../apps/adapter/src/runs/terminal-folder.ts';
import { ProjectLocks } from '../../apps/adapter/src/runs/turn-routing.ts';

for (const kind of ['helper', 'terminal', 'command'] as const) test(`${kind} writer retains its folder until its recovered Job has no members`, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-job-'));
  const folder = 'synthetic-physical-folder';
  const active = new Map<string, number>();
  const stops: string[] = [];
  let terminates = false;
  const observe = async (id: string, stop: boolean) => {
    if (stop) {
      stops.push(id);
      if (terminates) active.set(id, 0);
    }
    return active.get(id) ?? 0;
  };
  const originalLock = new ProjectLocks();
  const original = new ProjectWriterJobs(root, originalLock, observe);
  const signal = AbortSignal.timeout(8000);
  let jobId!: string;
  t.after(() => { original.close(); rmSync(root, { recursive: true, force: true }); });
  await originalLock.run(folder, 'wrapper', signal, () =>
    original.run(folder, 'wrapper', { project: 'synthetic', kind }, signal, job => {
      jobId = job!.id;
      assert.equal(existsSync(job!.permit), true);
      // The wrapper consumed its permit and started the worker. Its receipt arrived; its children have not exited.
      consumePermit(job!.permit);
      active.set(jobId, 2);
    }));
  assert.equal(original.has(jobId), true);
  assert.equal(originalLock.holder(folder), 'writer:' + jobId);
  original.close();

  const recoveredLock = new ProjectLocks();
  const recovered = new ProjectWriterJobs(root, recoveredLock, observe);
  t.after(() => recovered.close());
  assert.deepEqual(recovered.blocker(recoveredLock.holder(folder)!), { project: 'synthetic', kind, jobId, session: undefined });
  let admitted = false;
  const waiting = recoveredLock.run(folder, 'next-writer', signal, () => { admitted = true; });
  assert.equal(await recovered.stop(jobId, 'different-project'), false);
  assert.equal(await recovered.stop(jobId, 'synthetic'), false, 'a nonzero Job cannot release its folder');
  assert.equal(admitted, false);
  assert.equal(recovered.has(jobId), true);
  terminates = true;
  assert.equal(await recovered.stop(jobId, 'synthetic'), true);
  await waiting;
  assert.equal(admitted, true);
  assert.equal(recovered.has(jobId), false);
  assert.deepEqual(stops, [jobId, jobId]);
});

test('a restarted registry stops a named Windows Job whose wrapper exited with live descendants', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'named-writer-'));
  const locks = new ProjectLocks();
  const original = new ProjectWriterJobs(root, locks);
  const signal = AbortSignal.timeout(25_000);
  const workerReady = Promise.withResolvers<{ id: string; wrapper: ReturnType<typeof spawn> }>();
  const folder = 'synthetic-windows-folder';
  const project = 'synthetic';
  const writer = locks.run(folder, 'wrapper', signal, () => original.run(folder, 'wrapper',
    { project, kind: 'command' }, signal, async job => {
      const script = `
        const { spawn } = require('node:child_process');
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
        child.once('spawn', () => console.log('ready'));
        setInterval(() => {}, 1000);
      `;
      const command = [process.execPath, '-e', script].map(windowsArgument).join(' ');
      const { file, args } = commandWrapper(jobHelperNow()!, process.execPath, command, undefined, job);
      const wrapper = spawn(file, args, { windowsHide: true, env: process.env });
      wrapper.stdout.once('data', text => {
        if (String(text).includes('ready')) workerReady.resolve({ id: job!.id, wrapper });
      });
      await once(wrapper, 'exit');
      workerReady.reject(new Error('Writer wrapper exited before the fixture started'));
    }));
  void writer.catch(workerReady.reject);
  const recoveredLock = new ProjectLocks();
  let recovered: ProjectWriterJobs | undefined;
  t.after(async () => {
    await original.stopProject(project);
    await writer.catch(() => {});
    original.close();
    recovered?.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { id, wrapper } = await workerReady.promise;
  // Keep a second Job handle open so that killing the wrapper leaves its real Windows children alive.
  const holdScript = join(root, 'hold-job.ps1');
  writeFileSync(holdScript, String.raw`param([string]$JobId)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class FixtureJob {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr job);
}
'@
$job = [FixtureJob]::OpenJobObject(4, $false, "Local\OEP.Writer.$JobId")
if ($job -eq [IntPtr]::Zero) { exit 2 }
try {
    [Console]::WriteLine('held')
    [Console]::ReadLine() | Out-Null
} finally { [FixtureJob]::CloseHandle($job) | Out-Null }
`);
  const keeper = spawn(windowsPowerShell(process.env), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', holdScript, '-JobId', id], { windowsHide: true });
  const kept = once(keeper.stdout, 'data');
  const keeperExit = once(keeper, 'exit');
  t.after(async () => { keeper.stdin.end(); await keeperExit; });
  assert.match(String((await Promise.race([kept, keeperExit]))[0]), /held/);
  const wrapperExit = once(wrapper, 'exit');
  wrapper.kill();
  await wrapperExit;
  await writer;
  assert.equal(original.has(id), true);
  assert.equal(locks.holder(folder), 'writer:' + id);
  original.close();
  recovered = new ProjectWriterJobs(root, recoveredLock);
  let entered = false;
  const next = recoveredLock.run(folder, 'next-writer', signal, () => { entered = true; });
  assert.equal(entered, false);
  assert.equal(await recovered.stop(id, project), true);
  await next;
  assert.equal(entered, true);
});

// The Job observer runs on OEP's Python. On a machine where that is blocked it cannot run at all.
const observerUnavailable = async () => { throw new Error('Synthetic: the Job observer cannot run'); };
const journal = (root: string) => join(root, 'project-writer-jobs');
const journalFiles = (root: string) => existsSync(journal(root)) ? readdirSync(journal(root)) : [];
const sleeper = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
/** What the wrapper does under the launch gate before it starts anything: it consumes the permit and names itself. */
const consumePermit = (permit: string, identity = '') => {
  const launch = permit.replace(/\.permit$/, '.launch');
  renameSync(permit, launch);
  writeFileSync(launch, identity);
};
async function admitted(locks: ProjectLocks, folder: string, owner: string) {
  await locks.acquire(folder, owner, AbortSignal.timeout(5_000));
  locks.release(owner);
}

test('a wrapper that launched nothing frees its folder when the Job observer cannot run', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-unobserved-'));
  const folder = 'synthetic-unobserved-folder';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(15_000);
  let id = '';
  await locks.run(folder, 'turn', signal, () => jobs.run(folder, 'turn', { kind: 'command', project: 'synthetic' }, signal, job => {
    id = job!.id;
    // The wrapper exits 1 before it consumes its permit: it could not load, so it never started the command.
  }));
  assert.equal(locks.holder(folder), undefined, 'the command ended and launched nothing');
  assert.equal(jobs.has(id), false);
  assert.equal(await jobs.stop(id, 'synthetic'), true);
  assert.deepEqual(journalFiles(root), []);
  await admitted(locks, folder, 'next-writer');
  jobs.close();
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(root, restartedLocks, observerUnavailable);
  t.after(() => restarted.close());
  assert.equal(restartedLocks.holder(folder), undefined, 'the folder stays free after a restart');
});

test('Stop frees a folder whose wrapper hangs before it creates its Job, and ends that wrapper', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-hung-'));
  const folder = 'synthetic-hung-folder';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable);
  const wrapper = sleeper();
  t.after(() => { wrapper.kill(); jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(15_000);
  const started = Promise.withResolvers<string>();
  const turn = locks.run(folder, 'turn', signal, () => jobs.run(folder, 'turn', { kind: 'helper', project: 'synthetic' }, signal, async job => {
    job!.wrapper(wrapper);
    started.resolve(job!.id);
    // The turn waits for its wrapper, which is stuck loading and never reaches the launch gate.
    await once(wrapper, 'exit');
  }));
  const id = await started.promise;
  assert.equal(await jobs.stop(id, 'synthetic'), true);
  await turn;
  assert.notEqual(wrapper.exitCode ?? wrapper.signalCode, null, 'the hung wrapper was ended');
  assert.equal(locks.holder(folder), undefined);
  assert.deepEqual(journalFiles(root), []);
});

test('Stop ends a running wrapper it cannot observe, frees the folder, and the folder stays free after a restart', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-fallback-'));
  const folder = 'synthetic-fallback-folder';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable);
  const wrapper = sleeper();
  t.after(() => { wrapper.kill(); jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(15_000);
  const started = Promise.withResolvers<string>();
  const turn = locks.run(folder, 'turn', signal, () => jobs.run(folder, 'turn', { kind: 'command', project: 'synthetic' }, signal, async job => {
    job!.wrapper(wrapper);
    consumePermit(job!.permit, wrapper.pid + ' 1');
    started.resolve(job!.id);
    await once(wrapper, 'exit');
  }));
  const id = await started.promise;
  let next = false;
  const waiting = locks.acquire(folder, 'next-writer', signal).then(() => { next = true; });
  // Without Stop the live wrapper keeps the folder: its Job may hold running processes.
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(next, false);
  assert.equal(locks.holder(folder), 'turn');
  assert.equal(await jobs.stop(id, 'synthetic'), true, 'Stop is a way out even when Windows cannot be asked about the Job');
  await turn;
  await waiting;
  assert.notEqual(wrapper.exitCode ?? wrapper.signalCode, null);
  assert.equal(jobs.has(id), false);
  assert.deepEqual(journalFiles(root), []);
  locks.release('next-writer');
  jobs.close();
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(root, restartedLocks, observerUnavailable);
  t.after(() => restarted.close());
  assert.equal(restartedLocks.holder(folder), undefined);
});

test('a command that ended frees its folder when the Job observer stops working', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-ended-'));
  const folder = 'synthetic-ended-folder';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(15_000);
  const wrapper = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await locks.run(folder, 'turn', signal, () => jobs.run(folder, 'turn', { kind: 'command', project: 'synthetic' }, signal, async job => {
    job!.wrapper(wrapper);
    consumePermit(job!.permit, wrapper.pid + ' 1');
    await once(wrapper, 'exit');
  }));
  // The wrapper held the only handle of its kill-on-close Job; with the wrapper gone, nothing it started is left.
  assert.equal(locks.holder(folder), undefined);
  assert.deepEqual(journalFiles(root), []);
});

for (const [name, identity, alive] of [
  ['whose wrapper is still running', '4242 133800000000000000', true],
  ['whose wrapper is gone', '4242 133800000000000000', false],
] as const) test(`after a restart, Stop frees a reservation ${name} when the Job observer cannot run`, { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-restored-'));
  const folder = 'synthetic-restored-folder';
  const id = randomUUID();
  // OEP stopped while this writer ran: its reservation is journaled and its permit was consumed.
  mkdirSync(journal(root));
  writeFileSync(join(journal(root), id + '.json'), JSON.stringify({ id, folder, owner: 'turn', kind: 'helper', project: 'synthetic' }));
  writeFileSync(join(journal(root), id + '.launch'), identity);
  const asked: [number, string, boolean][] = [];
  let running = alive;
  const wrapperGone = async (pid: number, started: string, stop: boolean) => {
    asked.push([pid, started, stop]);
    if (stop) running = false;
    return !running;
  };
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable, wrapperGone);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(15_000);
  if (!alive) {
    // The wrapper named by the consumed permit no longer exists: the reservation ends without the owner.
    await admitted(locks, folder, 'next-writer');
    assert.deepEqual(asked.at(-1), [4242, '133800000000000000', false]);
  } else {
    assert.equal(locks.holder(folder), 'writer:' + id, 'restored before any writer is admitted');
    let next = false;
    const waiting = locks.acquire(folder, 'next-writer', signal).then(() => { next = true; });
    await new Promise(resolve => setTimeout(resolve, 2200));
    assert.equal(next, false, 'a reservation that cannot be verified is not released on a timer');
    assert.equal(await jobs.stop(id, 'other-project'), false);
    assert.equal(await jobs.stop(id, 'synthetic'), true, 'Stop ended the identified wrapper, which is proof');
    await waiting;
    assert.deepEqual(asked.at(-1), [4242, '133800000000000000', true]);
    locks.release('next-writer');
  }
  assert.deepEqual(journalFiles(root), []);
  jobs.close();
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(root, restartedLocks, observerUnavailable, wrapperGone);
  t.after(() => restarted.close());
  assert.equal(restartedLocks.holder(folder), undefined, 'the folder stays free after another restart');
});

test('a restart drops a reservation whose launch permit was never consumed', async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-unconsumed-'));
  const id = randomUUID();
  mkdirSync(journal(root));
  writeFileSync(join(journal(root), id + '.json'), JSON.stringify({ id, folder: 'synthetic', owner: 'turn', kind: 'terminal', project: 'synthetic' }));
  writeFileSync(join(journal(root), id + '.permit'), '');
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, async () => { throw new Error('not needed'); });
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  assert.equal(locks.holder('synthetic'), undefined);
  assert.equal(jobs.has(id), false);
  assert.deepEqual(journalFiles(root), []);
});

test('a Windows wrapper consumes its permit and names itself, and a revoked permit launches nothing', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-permit-'));
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(50_000);
  const marker = join(root, 'ran.txt');
  const launch = (job: WriterJob | undefined) => {
    const command = [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`].map(windowsArgument).join(' ');
    const { file, args } = commandWrapper(jobHelperNow()!, process.execPath, command, undefined, job);
    return spawn(file, args, { windowsHide: true, env: process.env, stdio: 'ignore' });
  };
  await locks.run('consumed', 'turn', signal, () => jobs.run('consumed', 'turn', { kind: 'command', project: 'synthetic' }, signal, async job => {
    const wrapper = launch(job);
    job!.wrapper(wrapper);
    const [exit] = await once(wrapper, 'exit');
    assert.equal(exit, 0);
    assert.equal(existsSync(job!.permit), false, 'the permit was consumed');
    const identity = /^(\d+) (\d+)$/.exec(readFileSync(job!.permit.replace(/\.permit$/, '.launch'), 'utf8'));
    assert.equal(Number(identity?.[1]), wrapper.pid, 'the consumed permit names the wrapper process');
    assert.equal(await windowsWrapperGone(wrapper.pid!, identity![2], false), true);
  }));
  assert.equal(readFileSync(marker, 'utf8'), 'ran');
  assert.equal(locks.holder('consumed'), undefined);
  rmSync(marker);
  await locks.run('revoked', 'turn', signal, () => jobs.run('revoked', 'turn', { kind: 'command', project: 'synthetic' }, signal, async job => {
    // Stop arrives before the wrapper reaches its launch gate.
    assert.equal(await jobs.stop(job!.id, 'synthetic'), true);
    const wrapper = launch(job);
    const [exit] = await once(wrapper, 'exit');
    assert.equal(exit, 1);
  }));
  assert.equal(existsSync(marker), false, 'a wrapper without a permit starts nothing');
  assert.deepEqual(journalFiles(root), []);
});

test('the wrapper fallback ends only the process with the recorded start time', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const child = sleeper();
  t.after(() => { child.kill(); });
  await once(child, 'spawn');
  const query = spawn(windowsPowerShell(process.env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `(Get-Process -Id ${child.pid}).StartTime.ToFileTimeUtc()`], { windowsHide: true, env: process.env });
  let text = '';
  query.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
  await once(query, 'close');
  const started = text.trim();
  assert.match(started, /^\d+$/);
  // Another process that later received the same PID has another start time: it is not the wrapper and is left alone.
  assert.equal(await windowsWrapperGone(child.pid!, String(BigInt(started) + 10_000_000n), true), true);
  assert.equal(child.exitCode, null);
  assert.equal(await windowsWrapperGone(child.pid!, started, false), false);
  const exited = once(child, 'exit');
  assert.equal(await windowsWrapperGone(child.pid!, started, true), true);
  await exited;
  await assert.rejects(windowsWrapperGone(child.pid!, '1; Stop-Process -Id 4', true));
});

/** A writer Job whose Stop cannot end anything, as on a machine where the Job observer cannot run. */
function unstoppableJob(root: string) {
  const id = randomUUID();
  const permit = join(root, id + '.permit');
  writeFileSync(permit, '');
  return { id, permit, stop: async () => false, wrapper: () => {}, programs: () => {}, endProcesses: async () => {},
    launched: () => existsSync(join(root, id + '.launch')) };
}
const gone = (pid: number) => {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
};
async function eventually(check: () => boolean, message: string, timeout = 15_000) {
  for (const deadline = Date.now() + timeout; !check();) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
const workerScript = `require('node:fs').writeFileSync('ready.txt', String(process.pid)); setInterval(() => {}, 1000)`;

test('a stopped folder command ends with its wrapper when its Job cannot be stopped', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-command-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const stop = new AbortController();
  const command = parseTerminalCommand({ program: 'node', cwd: 'folder', args: ['-e', workerScript] })!;
  const env = { ...terminalFolderEnvironment(), PATH: dirname(process.execPath) };
  const done = runTerminalFolder(root, command, stop.signal, text => text, env, unstoppableJob(root));
  const ready = join(root, 'ready.txt');
  await eventually(() => existsSync(ready) && readFileSync(ready, 'utf8').length > 0, 'the command did not start');
  const worker = Number(readFileSync(ready, 'utf8'));
  stop.abort();
  // A command that OEP ended says that it was stopped (it used to throw): the caller decides what to do with it.
  const ended = await done;
  assert.deepEqual([ended.error, ended.stopped, ended.isError], ['terminal-stopped', true, true]);
  await eventually(() => gone(worker), 'the command outlived its wrapper');
});

test('a stopped helper ends with its wrapper when its Job cannot be stopped', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-helper-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const stop = new AbortController();
  const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const done = runHelperProcess({ file: process.execPath, args: ['-e', workerScript], cwd: root, environment, signal: stop.signal,
    writerJob: unstoppableJob(root) });
  const ready = join(root, 'ready.txt');
  await eventually(() => existsSync(ready) && readFileSync(ready, 'utf8').length > 0, 'the helper did not start');
  const worker = Number(readFileSync(ready, 'utf8'));
  stop.abort();
  assert.equal((await done).exit, null);
  await eventually(() => gone(worker), 'the helper outlived its wrapper');
});

test('a launch permit that cannot be taken away keeps the folder, also after Stop, until it can be revoked', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-locked-permit-'));
  const folder = 'synthetic-locked-folder';
  const id = randomUUID();
  mkdirSync(journal(root));
  writeFileSync(join(journal(root), id + '.json'), JSON.stringify({ id, folder, owner: 'turn', kind: 'command', project: 'synthetic' }));
  writeFileSync(join(journal(root), id + '.permit'), '');
  // Something else holds the permit (antivirus, for example): it cannot be renamed away.
  const obstacle = join(journal(root), id + '.permit.revoked');
  mkdirSync(obstacle);
  writeFileSync(join(obstacle, 'held'), '');
  const stops: boolean[] = [];
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, async (_id, stop) => { stops.push(stop); return 0; });
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  assert.equal(locks.holder(folder), 'writer:' + id);
  await new Promise(resolve => setTimeout(resolve, 1200));
  // A usable permit can still start a writer, so an empty Job is not enough to release the folder.
  assert.equal(locks.holder(folder), 'writer:' + id);
  // Stop ends what is in the Job, but it is no proof either: the permit is still there and usable.
  assert.equal(await jobs.stop(id, 'synthetic'), false);
  assert.ok(stops.includes(true), 'Stop asked Windows to end the Job');
  assert.equal(locks.tryAcquire(folder, 'next-writer'), false);
  assert.ok(journalFiles(root).includes(id + '.json'), 'the reservation is still journaled');
  // Once the permit can be taken away it is revoked, and that is proof.
  rmSync(obstacle, { recursive: true });
  await admitted(locks, folder, 'next-writer');
  assert.deepEqual(journalFiles(root), []);
});

// Round 7: a reservation is released only on proof. Stop used to release one nobody could identify.
test('after a restart, a reservation whose writer cannot be identified stays, also after Stop, until Windows can be asked', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-unidentified-'));
  const folder = 'synthetic-unidentified-folder';
  const consumed = randomUUID();
  const bare = randomUUID();
  mkdirSync(journal(root));
  // One wrapper consumed its permit and was ended before it wrote its identity. The other record has no permit in any form.
  for (const id of [consumed, bare]) {
    writeFileSync(join(journal(root), id + '.json'), JSON.stringify({ id, folder, owner: 'turn-' + id, kind: 'helper', project: 'synthetic' }));
  }
  writeFileSync(join(journal(root), consumed + '.launch'), '');
  let observer: 'failing' | 'working' = 'failing';
  const asked: number[] = [];
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, async () => {
    if (observer === 'failing') throw new Error('Synthetic: the Job observer cannot run');
    return 0;
  }, async pid => { asked.push(pid); return true; });
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  await new Promise(resolve => setTimeout(resolve, 1200));
  for (const id of [consumed, bare]) {
    assert.equal(jobs.has(id), true, 'not released on a timer');
    assert.equal(await jobs.stop(id, 'synthetic'), false, 'not released by Stop without proof');
    assert.equal(jobs.has(id), true);
    assert.deepEqual(jobs.blocker('writer:' + id), { kind: 'helper', project: 'synthetic', jobId: id, session: undefined });
  }
  assert.equal(locks.tryAcquire(folder, 'next-writer'), false);
  assert.deepEqual(asked, [], 'no process was looked up without an identity');
  assert.deepEqual(journalFiles(root).sort(), [bare + '.json', consumed + '.json', consumed + '.launch'].sort());
  // Windows can be asked again: both Jobs are empty and neither permit can start anything any more.
  observer = 'working';
  assert.equal(await jobs.stop(consumed, 'synthetic'), true);
  assert.equal(await jobs.stop(bare, 'synthetic'), true);
  assert.equal(locks.tryAcquire(folder, 'next-writer'), true);
  assert.deepEqual(journalFiles(root), []);
});

// Reviewer probe (round 7): after a restart the Job observer cannot run and the query for the wrapper times out during
// Stop. The registry took "cannot tell" for an answer and deleted the reservation of a writer that was alive.
test('a wrapper query that fails during Stop keeps the journal and the folder of a live writer', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-query-fails-'));
  const folder = 'synthetic-folder';
  const id = randomUUID();
  mkdirSync(journal(root));
  writeFileSync(join(journal(root), id + '.json'),
    JSON.stringify({ id, folder, owner: 'synthetic-owner', kind: 'helper', project: 'synthetic-project', session: 'synthetic-session' }));
  writeFileSync(join(journal(root), id + '.launch'), '4242 133800000000000000');
  let alive = true;
  let failure: 'timeout' | 'none' = 'timeout';
  const asked: boolean[] = [];
  const query = async (_pid: number, _created: string, stop: boolean) => {
    asked.push(stop);
    if (stop && failure === 'timeout') throw new Error('Synthetic timeout opening the wrapper handle');
    if (stop) alive = false;
    return !alive;
  };
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable, query);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  await eventually(() => asked.includes(false), 'the passive check did not ask about the wrapper');
  assert.equal(locks.tryAcquire(folder, 'next'), false);
  // Stop still returns (it closes the turn elsewhere), but the folder stays with the writer.
  assert.equal(await jobs.stop(id, 'synthetic-project'), false);
  assert.ok(asked.includes(true), 'Stop tried to end the wrapper');
  assert.equal(jobs.has(id), true);
  assert.equal(locks.tryAcquire(folder, 'next'), false, 'a second writer cannot take the folder while the wrapper is alive');
  assert.deepEqual(jobs.blocker(locks.holder(folder)!),
    { kind: 'helper', project: 'synthetic-project', jobId: id, session: 'synthetic-session' });
  assert.deepEqual(journalFiles(root).sort(), [id + '.json', id + '.launch']);
  // The reservation also survives another restart, with the query still failing.
  jobs.close();
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(root, restartedLocks, observerUnavailable, query);
  t.after(() => restarted.close());
  assert.equal(restartedLocks.tryAcquire(folder, 'next'), false);
  assert.equal(await restarted.stop(id, 'synthetic-project'), false);
  // The stop action can be repeated. Once the query works, Stop ends the wrapper, and that is proof.
  failure = 'none';
  assert.equal(await restarted.stop(id, 'synthetic-project'), true);
  assert.equal(restartedLocks.tryAcquire(folder, 'next'), true);
  assert.deepEqual(journalFiles(root), []);
});

test('a failed wrapper query during Stop leaves a real live process and its folder alone', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-live-process-'));
  const child = sleeper();
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  await once(child, 'spawn');
  const created = await processCreated(child.pid!);
  assert.ok(created);
  const folder = 'synthetic-folder';
  const id = randomUUID();
  mkdirSync(journal(root));
  writeFileSync(join(journal(root), id + '.json'), JSON.stringify({ id, folder, owner: 'synthetic-owner', kind: 'helper', project: 'synthetic-project' }));
  writeFileSync(join(journal(root), id + '.launch'), `${child.pid} ${created}`);
  const locks = new ProjectLocks();
  let checks = 0;
  let failing = true;
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable, async (pid, timestamp, stop) => {
    if (stop && failing) throw new Error('Synthetic timeout opening the wrapper handle');
    const gone = await windowsProcess(pid, timestamp, stop) === 'gone';
    checks++;
    return gone;
  });
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  await eventually(() => checks > 0, 'the passive check did not verify the recorded process', 20_000);
  assert.equal(locks.tryAcquire(folder, 'next'), false);
  assert.equal(await jobs.stop(id), false);
  assert.equal(await windowsProcess(child.pid!, created, false), 'running');
  assert.equal(locks.tryAcquire(folder, 'next'), false, 'the folder stays with the live writer');
  assert.ok(journalFiles(root).includes(id + '.json'));
  // Repeating the stop action once the handle can be opened ends the wrapper and frees the folder.
  failing = false;
  const exited = once(child, 'exit');
  assert.equal(await jobs.stop(id), true);
  await exited;
  assert.equal(locks.tryAcquire(folder, 'next'), true);
  assert.deepEqual(journalFiles(root), []);
});

test('a permit is written before its record, and a permit without a record is removed at the next start', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-permit-first-'));
  const folder = 'synthetic-order-folder';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(15_000);
  let id = '';
  await locks.run(folder, 'turn', signal, () => jobs.run(folder, 'turn', { kind: 'command', project: 'synthetic' }, signal, job => {
    id = job!.id;
    // Inside the operation the record and its permit both exist.
    assert.deepEqual(journalFiles(root).sort(), [id + '.json', id + '.permit']);
  }));
  assert.deepEqual(journalFiles(root), []);
  jobs.close();
  // OEP stopped between writing a permit and writing its record. Nobody received that permit.
  const orphan = randomUUID();
  writeFileSync(join(journal(root), orphan + '.permit'), '');
  writeFileSync(join(journal(root), orphan + '.json.tmp'), '{');
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(root, restartedLocks, observerUnavailable);
  t.after(() => restarted.close());
  assert.equal(restarted.has(orphan), false);
  assert.equal(restartedLocks.tryAcquire(folder, 'next-writer'), true);
  assert.deepEqual(journalFiles(root), []);
});

// Reviewer probe (round 6): the Job observer fails and the wrapper named by the consumed permit is verifiably still
// alive after Stop tried to end it. The folder used to be released; it now stays with the writer.
test('Stop keeps a folder reserved when the Job observer fails and the identified wrapper survives', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-surviving-'));
  const folder = 'synthetic-live-folder';
  const id = randomUUID();
  mkdirSync(journal(root));
  writeFileSync(join(journal(root), id + '.json'),
    JSON.stringify({ id, folder, owner: 'synthetic-owner', kind: 'helper', project: 'synthetic-project', session: 'synthetic-session' }));
  writeFileSync(join(journal(root), id + '.launch'), '1234 133800000000000000');
  const asked: boolean[] = [];
  let survives = true;
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable, async (_pid, _created, stop) => {
    asked.push(stop);
    return !survives;
  });
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  assert.equal(await jobs.stop(id, 'synthetic-project'), false, 'Stop reports that the writer is still there');
  assert.equal(asked.at(-1), true, 'Stop tried to end the wrapper');
  assert.equal(jobs.has(id), true);
  assert.equal(locks.tryAcquire(folder, 'synthetic-next-writer'), false, 'a second writer cannot take the folder');
  // The waiting writer is told which writer blocks the folder, so the owner can stop it again.
  assert.deepEqual(jobs.blocker(locks.holder(folder)!),
    { kind: 'helper', project: 'synthetic-project', jobId: id, session: 'synthetic-session' });
  assert.deepEqual(journalFiles(root).sort(), [id + '.json', id + '.launch'], 'the reservation survives another restart');
  jobs.close();
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(root, restartedLocks, observerUnavailable, async () => !survives);
  t.after(() => restarted.close());
  assert.equal(restartedLocks.tryAcquire(folder, 'synthetic-next-writer'), false);
  assert.equal(await restarted.stop(id, 'synthetic-project'), false);
  // Once the wrapper is really gone the next Stop frees the folder.
  survives = false;
  assert.equal(await restarted.stop(id, 'synthetic-project'), true);
  assert.equal(restartedLocks.tryAcquire(folder, 'synthetic-next-writer'), true);
  assert.deepEqual(journalFiles(root), []);
});

test('Stop keeps a folder reserved when a wrapper this adapter started cannot be ended', { timeout: 40_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-unkillable-'));
  const folder = 'synthetic-unkillable-folder';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, observerUnavailable);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  // A wrapper process that ignores termination, as its process handle would report it.
  const wrapper = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null, pid: 4242, kills: 0,
    kill() { this.kills++; return true; } });
  const signal = AbortSignal.timeout(35_000);
  const started = Promise.withResolvers<string>();
  const release = Promise.withResolvers<void>();
  const turn = locks.run(folder, 'turn', signal, () => jobs.run(folder, 'turn', { kind: 'command', project: 'synthetic' }, signal, async job => {
    job!.wrapper(wrapper as unknown as ChildProcess);
    consumePermit(job!.permit, wrapper.pid + ' 1');
    started.resolve(job!.id);
    await release.promise;
  }));
  const id = await started.promise;
  assert.equal(await jobs.stop(id, 'synthetic'), false, 'the wrapper is still alive, so the folder is not free');
  assert.ok(wrapper.kills > 0, 'Stop tried to end the wrapper');
  release.resolve();
  await turn;
  // The turn is over and gave up its own hold, but the writer's reservation still blocks the folder.
  assert.equal(locks.holder(folder), 'writer:' + id);
  assert.equal(locks.tryAcquire(folder, 'next-writer'), false);
  assert.deepEqual(jobs.blocker(locks.holder(folder)!), { kind: 'command', project: 'synthetic', jobId: id, session: undefined });
  // The wrapper finally exits: the next check releases the folder without the owner.
  wrapper.exitCode = 1;
  wrapper.emit('exit', 1, null);
  await admitted(locks, folder, 'next-writer');
  assert.deepEqual(journalFiles(root), []);
});

// Reviewer probe (round 6): OEP stopped after it renamed the permit away and before it removed the reservation record.
// The next start ignored the revoked permit and restored a lock for a wrapper that can never launch.
test('a restart honours a permit that was revoked before the reservation record was removed', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-revoked-'));
  const folder = 'synthetic-revoked-folder';
  const id = randomUUID();
  const orphan = randomUUID();
  mkdirSync(journal(root));
  writeFileSync(join(journal(root), id + '.json'), JSON.stringify({ id, folder, owner: 'synthetic-owner', kind: 'helper', project: 'synthetic-project' }));
  writeFileSync(join(journal(root), id + '.permit.revoked'), '');
  // A crash one step later: the record is gone and only the proof is left.
  writeFileSync(join(journal(root), orphan + '.permit.revoked'), '');
  const observed: string[] = [];
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(root, locks, async job => { observed.push(job); throw new Error('Synthetic: the Job observer cannot run'); });
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  assert.equal(jobs.has(id), false, 'a revoked permit proves nothing was launched');
  assert.equal(locks.tryAcquire(folder, 'synthetic-next-writer'), true);
  assert.deepEqual(journalFiles(root), []);
  assert.deepEqual(observed, []);
});

test('revoking a permit leaves its proof on disk until the reservation record is removed', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-revoke-order-'));
  const folder = 'synthetic-order-folder';
  const locks = new ProjectLocks();
  // The crash is simulated at the moment the record is removed: the registry stops there, and the files stay as they were.
  class Crashing extends ProjectWriterJobs {
    seen: string[] | undefined;
    protected override removeRecord(id: string) {
      this.seen = journalFiles(root).sort();
      throw new Error('Synthetic: OEP stopped here ' + id);
    }
  }
  const jobs = new Crashing(root, locks, observerUnavailable);
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true }); });
  const signal = AbortSignal.timeout(15_000);
  let id = '';
  // The writer never consumes its permit, so the end of the turn revokes it.
  await locks.run(folder, 'turn', signal, () => jobs.run(folder, 'turn', { kind: 'command', project: 'synthetic' }, signal, job => { id = job!.id; }));
  assert.deepEqual(jobs.seen, [id + '.json', id + '.permit.revoked'], 'the proof is written before the record goes');
  assert.deepEqual(journalFiles(root).sort(), [id + '.json', id + '.permit.revoked']);
  jobs.close();
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(root, restartedLocks, observerUnavailable);
  t.after(() => restarted.close());
  assert.equal(restarted.has(id), false);
  assert.equal(restartedLocks.tryAcquire(folder, 'next-writer'), true);
  assert.deepEqual(journalFiles(root), []);
});

// Field report on 1.0.42 (P6): the check asked whether the caller was the first owner of the folder. A second writer can be
// recorded next to the first, and a nested run then gave the folder back under its caller.
test('a writer that holds the folder next to another one keeps it through a nested run and may start its Job', async () => {
  const locks = new ProjectLocks();
  const signal = new AbortController().signal;
  // A second writer recorded before this one, as after a restart or a program that started by itself in a terminal.
  locks.recover('physical-folder', 'writer:terminal');
  locks.recover('physical-folder', 'assistant');
  assert.equal(locks.holder('physical-folder'), 'writer:terminal');
  assert.equal(locks.holds('physical-folder', 'assistant'), true);
  await locks.run('physical-folder', 'assistant', signal, () => {});
  assert.equal(locks.holds('physical-folder', 'assistant'), true, 'a nested run gave the folder back under its caller');
  const directory = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'tn-'));
  const jobs = new ProjectWriterJobs(directory, locks, undefined);
  try {
    assert.equal(await jobs.run('physical-folder', 'assistant', { kind: 'command', project: 'synthetic-project' }, signal, () => 'ran'), 'ran');
    await assert.rejects(async () => jobs.run('physical-folder', 'nobody', { kind: 'command', project: 'synthetic-project' }, signal, () => 'ran'),
      { name: 'WriterUnreserved' });
  } finally { jobs.close(); rmSync(directory, { recursive: true, force: true }); }
});

// Review of the 1.0.42 field fixes: the wrapper took a request that was too long for it and ended nothing, and the
// adapter read the missing file as its answer. Both sides now use one limit, and the wrapper leaves what it cannot use.
test('programs are ended through the wrapper’s request file, and the other way when the list is too long or not taken', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'writer-end-request-'));
  const ended: string[][] = [];
  const jobs = new ProjectWriterJobs(root, new ProjectLocks(), async () => 0, async () => true,
    async (_id, processes) => { ended.push(processes); });
  t.after(() => { jobs.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  // A wrapper that runs, as far as the adapter can tell.
  const wrapper = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: () => true }) as unknown as ChildProcess;
  await jobs.standby('synthetic-folder', 'terminal:synthetic', { kind: 'terminal', project: 'synthetic-project' },
    new AbortController().signal, async job => {
      job!.wrapper(wrapper);
      const request = join(root, 'project-writer-jobs', job!.id + '.end');
      // Longer than the wrapper takes: no request is written and nothing waits for an answer.
      const long = Array.from({ length: 400 }, (_, index) => (100_000 + index) + ':133800000000000000');
      assert.ok(long.join(',').length > endRequestLimit);
      let started = Date.now();
      await job!.endProcesses(long);
      assert.ok(Date.now() - started < 1_000, 'a long list does not wait for the wrapper');
      assert.deepEqual(ended, [long]);
      assert.equal(existsSync(request), false);
      // The wrapper takes a request: it is the one that ends the programs.
      let taken = '';
      const taking = setInterval(() => {
        if (!existsSync(request)) return;
        taken = readFileSync(request, 'utf8');
        rmSync(request);
      }, 10);
      await job!.endProcesses(['4242:133800000000000001', 'not-a-process']);
      clearInterval(taking);
      assert.equal(taken, '4242:133800000000000001');
      assert.equal(ended.length, 1);
      // The wrapper does not take the request: it is withdrawn and the programs are ended the other way.
      started = Date.now();
      await job!.endProcesses(['4243:133800000000000002']);
      assert.ok(Date.now() - started >= 1_400, 'the wrapper gets its time to answer');
      assert.deepEqual(ended[1], ['4243:133800000000000002']);
      assert.equal(existsSync(request), false, 'a request that was not taken is withdrawn');
    });
});

// Review of the 1.0.43 terminal fixes: a helper that antivirus ended after its start left with an exit code, and every
// exit code was taken for the helper's own "cannot tell". Since 1.0.46 there is no Windows PowerShell wrapper to fall
// back to (it compiled C# at run time), so a question that was not answered is asked a second time, once.
test('a Job question the helper did not answer is asked once more, and its own "cannot tell" is kept', async () => {
  const helper = { file: 'python.exe', args: ['-I', 'oep_job.py'] };
  let calls = 0;
  let failed = 0;
  const fail = () => { failed++; };
  const ask = (...outcomes: (() => Promise<{ stdout: string }>)[]) => {
    calls = 0;
    failed = 0;
    return askJob(helper, ['members', 'job'], async (file, args) => {
      assert.deepEqual([file, args], ['python.exe', ['-I', 'oep_job.py', 'members', 'job']]);
      return outcomes[Math.min(calls++, outcomes.length - 1)]();
    }, fail);
  };
  const exit = (code: unknown, killed = false) => () => Promise.reject(Object.assign(new Error('synthetic'), { code, killed }));
  const answer = (stdout: string) => async () => ({ stdout });

  // The helper's answers.
  assert.equal(await ask(answer('0')), '0');
  assert.deepEqual([calls, failed], [1, 0]);
  await assert.rejects(ask(exit(1)), 'exit code 1 is "cannot tell"');
  assert.deepEqual([calls, failed], [1, 0]);
  await assert.rejects(ask(exit(null, true)), 'a question that ran into its time limit has no answer');
  assert.deepEqual([calls, failed], [1, 0]);

  // Not the helper's answers: ended by Windows or antivirus (NTSTATUS, unsigned and as a negative number), a code the
  // helper never returns, and a helper that could not be started.
  for (const code of [0xC0000005, 0xC000013A, -1073741819, 2, 251, 'ENOENT', 'EACCES']) {
    assert.equal(await ask(exit(code), answer('3')), '3', String(code));
    assert.deepEqual([calls, failed], [2, 1], String(code));
    // When the second start does not answer either, nothing is made up and it is not asked a third time.
    await assert.rejects(ask(exit(code)), String(code));
    assert.deepEqual([calls, failed], [2, 1], String(code));
    // The second start's own "cannot tell" is kept as well.
    await assert.rejects(ask(exit(code), exit(1)), String(code));
    assert.deepEqual([calls, failed], [2, 1], String(code));
  }
  // Without Windows Jobs there is nobody to ask.
  await assert.rejects(askJob(undefined, ['members', 'job'], answer('0'), fail));
});
