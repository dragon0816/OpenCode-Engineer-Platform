import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { windowsArgument, windowsPowerShell } from '../../apps/adapter/src/runs/external-direct.ts';
import { ProjectWriterJobs, writerJobArgs } from '../../apps/adapter/src/runs/project-writer-jobs.ts';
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
      active.set(jobId, 2);
      // A wrapper receipt arrived. Its children have not exited.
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
      const wrapper = spawn(windowsPowerShell(process.env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', 'scripts/windows/project-terminal.ps1', '-Executable', process.execPath,
        '-CommandLine', Buffer.from(command).toString('base64'), '-OwnerProcess', String(process.pid), ...writerJobArgs(job)],
      { windowsHide: true, env: process.env });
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
