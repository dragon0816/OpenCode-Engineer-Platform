import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { requireTestDataDir } from '../test-data-guard.ts';

// Field report (OEP 1.0.64 → 1.0.65): after project folder browsing, the launcher's idle workspace threads kept their
// Python file workers (windows_project.py) running after the service stopped. Stopping now ends them, and the
// process exits on its own.
const fileWorkers = (pid: number) => {
  const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $all = @(Get-CimInstance Win32_Process)
    $tree = @(${pid}); $found = @()
    for ($i = 0; $i -lt $tree.Count; $i++) {
      foreach ($child in $all | Where-Object { $_.ParentProcessId -eq $tree[$i] -and $_.CreationDate -ge ($all | Where-Object ProcessId -eq $tree[$i]).CreationDate }) {
        $tree += $child.ProcessId
        if ($child.CommandLine -match 'windows_project\.py') { $found += $child.ProcessId }
      }
    }
    $found -join ','`], { encoding: 'utf8', timeout: 30_000 });
  return result.stdout.trim().split(',').filter(Boolean).map(Number);
};
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const until = async (check: () => boolean, ms: number) => {
  for (const started = Date.now(); !check() && Date.now() - started < ms;) await new Promise(done => setTimeout(done, 100));
  return check();
};
const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');

test('stopping the workspace threads ends their project file workers and lets the process exit', {
  skip: process.platform !== 'win32', timeout: 120_000,
}, async () => {
  const base = requireTestDataDir();
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'oep-workspace-close-'));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', resolve('tests/fixtures/workspace-workers-close.ts'), root],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const exited = once(child, 'exit');
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    assert.equal((await lines.next()).value, 'ready');
    const workers = fileWorkers(child.pid!);
    assert.ok(workers.length >= 1, 'project file workers are running');
    child.stdin.write('close\n');
    assert.equal((await lines.next()).value, 'closed');
    // Closing waits for each pool to end its worker; allow the OS a moment to retire the process.
    await until(() => !workers.some(alive), 5_000);
    for (const pid of workers) assert.equal(alive(pid), false, `file worker ${pid} ended`);
    child.stdin.end();
    const [code] = await Promise.race([exited, new Promise<never>((_, fail) => setTimeout(() => fail(new Error('Process did not exit')), 10_000))]);
    assert.equal(code, 0);
  } finally {
    if (child.exitCode === null) spawnSync(taskkill, ['/pid', String(child.pid), '/t', '/f']);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
