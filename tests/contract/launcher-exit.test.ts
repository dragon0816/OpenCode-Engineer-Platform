import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

// After its stop flow the launcher gives leftover handles a short grace, then logs what was still open and exits, so
// the upgrader never waits on a process whose work is done. A process that ends naturally is never cut short.
const fixture = resolve('tests/fixtures/launcher-exit.ts');
const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

async function run(mode: 'leak' | 'clean', delay: number) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fixture, mode, String(delay)],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const started = Date.now();
  const timer = setTimeout(() => spawnSync(taskkill, ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }), 30_000);
  const [code] = await once(child, 'close');
  clearTimeout(timer);
  return { code, elapsed: Date.now() - started, stdout, stderr };
}

test('the launcher exits after its stop flow when handles are left open, and logs them', { timeout: 60_000 }, async () => {
  const result = await run('leak', 1_500);
  const leaked = Number(result.stdout.trim());
  try {
    assert.equal(result.code, 3, result.stderr);
    assert.ok(result.elapsed >= 1_500, `waited the grace period (${result.elapsed} ms)`);
    assert.match(result.stderr, /OEP service still had open resources after stopping: .*ProcessWrap/);
    assert.doesNotMatch(result.stderr, /Timeout/);
  } finally {
    if (leaked && alive(leaked)) spawnSync(taskkill, ['/pid', String(leaked), '/f'], { stdio: 'ignore' });
  }
});

test('the launcher exit guard never fires when the process ends by itself', { timeout: 60_000 }, async () => {
  const result = await run('clean', 10_000);
  assert.equal(result.code, 3, result.stderr);
  assert.ok(result.elapsed < 8_000, `ended without waiting for the guard (${result.elapsed} ms)`);
  assert.doesNotMatch(result.stderr, /open resources/);
});
