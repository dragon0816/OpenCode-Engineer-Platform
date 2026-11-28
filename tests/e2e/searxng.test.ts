import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { LocalSearxng } from '../../apps/launcher/src/searxng.ts';
import { leftover, processCount } from './edge-processes.ts';
import { dataDirectory } from './test-data.ts';

const python = process.env.OEP_PYTHON || 'python';
const template = join(process.cwd(), 'workers', 'searxng', 'settings.yml');

/** The real launcher and pwd shim with a synthetic searx.webapp in a private vendor folder. */
function vendor(t: TestContext) {
  const root = mkdtempSync(join(dataDirectory(), 'searxng-'));
  const folder = join(root, 'vendor', 'searxng');
  mkdirSync(folder, { recursive: true });
  cpSync(join('workers', 'searxng', 'launcher.py'), join(folder, 'launcher.py'));
  cpSync(join('workers', 'searxng', 'shim'), join(folder, 'shim'), { recursive: true });
  cpSync(join('tests', 'fixtures', 'searxng', 'searx'), join(folder, 'searx'), { recursive: true });
  t.after(async () => assert.equal(await leftover('python.exe', root), 0, 'SearXNG processes were left running'));
  return { root, launcher: join(folder, 'launcher.py'), data: join(root, 'data') };
}

function alive(pid: number | undefined) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test('local SearXNG starts on demand with a private secret, answers searches, and stops hard', { timeout: 120_000 }, async t => {
  const { launcher, data } = vendor(t);
  const options = { root: data, executable: python, args: ['-I', '-B', launcher], template };
  const searxng = new LocalSearxng(options);
  t.after(() => searxng.stop());
  assert.equal(searxng.status().state, 'stopped');
  const port = await searxng.ensure(AbortSignal.timeout(30_000));
  assert.equal(searxng.status().state, 'running');
  const settings = readFileSync(join(data, 'settings.yml'), 'utf8');
  // Settings come from OEP's template: loopback only, three engines, a generic contact and no secret.
  assert.match(settings, new RegExp(`port: ${port}\\b`));
  assert.match(settings, /bind_address: "127\.0\.0\.1"/);
  assert.match(settings, /keep_only: \[bing, wikipedia, wikidata\]/);
  assert.match(settings, /contact_url: "OEP local search"/);
  const secret = readFileSync(join(data, 'secret'), 'utf8');
  assert.match(secret, /^[a-f0-9]{64}$/);
  assert.ok(!settings.includes(secret));
  assert.ok(existsSync(join(data, 'limiter.toml')));
  const pid = searxng.pid;
  const { rows, unresponsive } = await searxng.search('台北市 今天 天氣', 'zh-TW', AbortSignal.timeout(10_000));
  assert.deepEqual(rows.map(row => [row.url, row.engines]), [['https://weather.example.org/taipei', ['bing']],
    ['https://encyclopedia.example.org/Taipei', ['wikipedia']]]);
  assert.equal(rows[0].title, 'Synthetic weather for 台北市 今天 天氣');
  assert.deepEqual(unresponsive, ['wikidata']);
  assert.equal(await searxng.ensure(AbortSignal.timeout(5_000)), port);
  assert.equal(searxng.pid, pid, 'a healthy SearXNG is reused');
  await searxng.stop();
  assert.equal(alive(pid), false);
  // The secret stays the same for this user across restarts.
  const again = new LocalSearxng(options);
  t.after(() => again.stop());
  await again.ensure(AbortSignal.timeout(30_000));
  assert.equal(readFileSync(join(data, 'secret'), 'utf8'), secret);
  await again.stop();
});

test('local SearXNG stops when idle and restarts after a crash', { timeout: 120_000 }, async t => {
  const { launcher, data } = vendor(t);
  const searxng = new LocalSearxng({ root: data, executable: python, args: ['-I', '-B', launcher], template, idleMs: 1_500 });
  t.after(() => searxng.stop());
  await searxng.search('first', 'en', AbortSignal.timeout(30_000));
  const first = searxng.pid;
  execFileSync('taskkill', ['/F', '/PID', String(first)], { windowsHide: true, stdio: 'ignore' });
  for (const until = Date.now() + 5_000; alive(first) && Date.now() < until;) await pause(100);
  const { rows } = await searxng.search('second', 'en', AbortSignal.timeout(30_000));
  assert.equal(rows.length, 2);
  assert.notEqual(searxng.pid, first);
  const second = searxng.pid;
  for (const until = Date.now() + 10_000; alive(second) && Date.now() < until;) await pause(200);
  assert.equal(alive(second), false, 'SearXNG should stop after the idle period');
  assert.equal(searxng.status().state, 'stopped');
});

test('the parent-PID watchdog ends SearXNG when OEP disappears', { timeout: 120_000 }, async t => {
  const { root, launcher, data } = vendor(t);
  const parent = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join('tests', 'fixtures', 'searxng', 'parent.ts'),
    data, python, launcher, template], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  t.after(() => { parent.kill(); });
  const [line] = await once(parent.stdout!, 'data') as [Buffer];
  const child = Number(String(line).trim());
  assert.ok(alive(child), 'SearXNG started from the parent');
  // Kill only the parent, as a crash of OEP would. SearXNG must notice and exit by itself.
  execFileSync('taskkill', ['/F', '/PID', String(parent.pid)], { windowsHide: true, stdio: 'ignore' });
  for (const until = Date.now() + 10_000; alive(child) && Date.now() < until;) await pause(100);
  assert.equal(alive(child), false);
  assert.equal(processCount('python.exe', root), 0);
});

test('a SearXNG that cannot start is reported and not retried at once', { timeout: 60_000 }, async t => {
  const { data } = vendor(t);
  const searxng = new LocalSearxng({ root: data, executable: python, args: ['-I', '-c', 'raise SystemExit(3)'], template });
  t.after(() => searxng.stop());
  await assert.rejects(searxng.ensure(AbortSignal.timeout(30_000)), /searxng-exited/);
  assert.deepEqual({ state: searxng.status().state, error: searxng.status().error }, { state: 'failed', error: 'searxng-exited' });
  await assert.rejects(searxng.search('again', 'en', AbortSignal.timeout(5_000)), /searxng-unavailable/);
  const missing = new LocalSearxng({ root: data, executable: join(data, 'missing.exe'), args: [], template });
  assert.equal(missing.available(), false);
  assert.equal(missing.status().state, 'unavailable');
});
