import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { endRecordedProcess, processCreated, recordedProcess, windowsProcess } from '../../apps/adapter/src/runs/process-identity.ts';

const sleeper = async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  await once(child, 'spawn');
  return child;
};
const alive = (child: Awaited<ReturnType<typeof sleeper>>) => child.exitCode === null && child.signalCode === null;
const windows = process.platform === 'win32';
// A token for a process created `ticks` file-time steps (100 ns) away from the real one.
const shifted = (created: string, ticks: bigint) => String(BigInt(created) + ticks);

test('a recorded process is told from another process with the same PID by the creation time the system reports', { timeout: 60_000 }, async t => {
  const child = await sleeper();
  t.after(() => { child.kill(); });
  const pid = child.pid!;
  const created = await processCreated(pid);
  assert.ok(created, 'the system reports when the process was created');
  assert.equal(await processCreated(pid), created, 'the reported creation time never changes');
  assert.equal(await recordedProcess({ pid, created }), 'running');
  assert.equal(await recordedProcess({ pid }), 'unknown', 'a PID without a recorded creation time cannot be identified');
  assert.equal(await recordedProcess({ pid, created }, async () => { throw new Error('Synthetic: cannot ask'); }), 'unknown');
  assert.equal(await recordedProcess({ pid, created }, async () => 'another creation time'), 'gone');
  assert.equal(await recordedProcess({ pid, created }, async () => undefined), 'gone');

  assert.equal(await endRecordedProcess({ pid }), 'unknown');
  assert.equal(alive(child), true, 'an unidentified PID is never signalled');
  if (windows) {
    const exited = once(child, 'exit');
    assert.equal(await endRecordedProcess({ pid, created }), 'gone');
    await exited;
    assert.equal(await processCreated(pid), undefined);
    assert.equal(await recordedProcess({ pid, created }), 'gone');
  } else {
    // The process cannot be held between the check and the signal here, so it is reported and left alone.
    assert.equal(await endRecordedProcess({ pid, created }), 'running');
    assert.equal(alive(child), true);
  }
  await assert.rejects(processCreated(0));
});

// Reviewer probe (round 6): a stale record whose PID was reused by a process created up to two seconds later matched
// that newer process, and Stop killed it. No tolerance remains: any other creation time is another process.
test('Stop leaves a newer process that reuses a recorded PID alone, however close the two creation times are', {
  skip: !windows, timeout: 60_000 }, async t => {
  const replacement = await sleeper();
  t.after(() => { replacement.kill(); });
  const pid = replacement.pid!;
  const created = (await processCreated(pid))!;
  // Stale records of an earlier process that had this PID: created one second, one millisecond and one 100 ns step
  // before the replacement. A record from the future is no match either.
  for (const ticks of [-10_000_000n, -10_000n, -1n, 1n, 10_000_000n]) {
    const stale = shifted(created, ticks);
    assert.equal(await recordedProcess({ pid, created: stale }), 'gone');
    assert.equal(await endRecordedProcess({ pid, created: stale }), 'gone');
    assert.equal(await windowsProcess(pid, stale, true), 'gone');
  }
  assert.equal(alive(replacement), true, 'the replacement survives every stale record');
  assert.equal(await windowsProcess(pid, created, false), 'running', 'looking at a process does not end it');
  assert.equal(alive(replacement), true);
  await assert.rejects(windowsProcess(pid, '1; Stop-Process -Id 4', true));
  await assert.rejects(windowsProcess(0, created, true));
});

test('the Windows check identifies and ends a process through one handle, also in Constrained Language Mode', {
  skip: !windows, timeout: 60_000 }, async t => {
  const child = await sleeper();
  t.after(() => { child.kill(); });
  const pid = child.pid!;
  const created = (await processCreated(pid))!;
  // The statements of windowsProcess, run where only built-in cmdlets, property reads and core-type methods are allowed.
  // The handle is opened before the creation time is read and stays open to the end, so Windows cannot hand the PID to
  // another process between the check and the termination.
  const script = [
    `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'`,
    `$found = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    `$handle = $null`,
    `try { $handle = $found.Handle } catch { }`,
    `if (-not $handle) { 'no-handle'; exit 0 }`,
    `if ($found.StartTime.ToFileTimeUtc() -ne ${created}) { 'mismatch'; exit 0 }`,
    `Stop-Process -InputObject $found -Force -ErrorAction SilentlyContinue`,
    `$null = Wait-Process -InputObject $found -Timeout 10 -ErrorAction SilentlyContinue`,
    `if ($found.HasExited) { 'gone' } else { 'running' }`,
  ].join('; ');
  const exited = once(child, 'exit');
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 30_000 });
  assert.equal(stdout.trim(), 'gone');
  await exited;
  assert.equal(await windowsProcess(pid, created, true), 'gone', 'a process that is gone stays gone');
});
