import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { requireTestDataDir } from '../test-data-guard.ts';

// OEP 1.0.64 and 1.0.65 honour the upgrade's stop request and record a clean stop, but the launcher process can stay
// alive with its project file workers. The upgrade then ends exactly that launcher and its own descendants, and
// keeps today's failure when the process is not certainly that launcher or no clean stop was recorded.
const system = process.env.SystemRoot ?? 'C:\\Windows';
const shells = [
  ['Windows PowerShell 5.1', join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
  ['PowerShell 7', 'pwsh.exe'],
] as const;
const taskkill = join(system, 'System32', 'taskkill.exe');
const stuck = /【stop-\d+\.request】OEP 未在 30 秒內停止。請從網頁停止服務後重試。/;

type Mode = 'clean' | 'shell' | 'dirty' | 'stale' | 'identity' | 'listening' | 'orphans' | 'unrequested' | 'missing';
const refusals: Partial<Record<Mode, string>> = {
  dirty: 'no clean stop recorded', stale: 'no clean stop recorded', orphans: 'no clean stop recorded',
  unrequested: 'no clean stop recorded', missing: 'no clean stop recorded', identity: 'identity', listening: 'still listening',
};

// A stand-in launcher: it listens on loopback and keeps two file-worker-like children (one with a child of its own)
// on stdio pipes, plus a detached gateway-like process. On the stop request it closes its listener (except in
// "listening"), writes the runtime records the real launcher writes (varied by mode) and lingers.
const launcherSource = String.raw`
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [install, data, mode] = process.argv.slice(2);
const launch = join(data, 'web', 'launch-' + process.pid);
if (mode !== 'stale') {
  mkdirSync(join(launch, 'server-1'), { recursive: true });
  appendFileSync(join(launch, 'lifecycle.jsonl'), JSON.stringify({ event: 'ready' }) + '\n');
}
const server = createServer().listen(0, '127.0.0.1');
const idle = ['-e', 'setInterval(() => {}, 1e6)'];
const navigation = spawn(process.execPath, [...idle, 'windows_project.py', 'navigation'], { stdio: ['pipe', 'pipe', 'ignore'] });
const memory = spawn(process.execPath, ['-e', "require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)', 'nested'], { stdio: 'ignore' }); setInterval(() => {}, 1e6)",
  'windows_project.py', 'memory'], { stdio: ['pipe', 'pipe', 'ignore'] });
// The real gateway runs on Python, never on OEP.exe; the desktop case gives it another executable.
const gateway = spawn(process.env.STANDIN_GATEWAY_NODE ?? process.execPath, [...idle, 'oep_gateway_run.py', 'launch'], { stdio: 'ignore', detached: true });
server.once('listening', () => setTimeout(() => writeFileSync(join(data, 'children.json'),
  JSON.stringify({ launcher: process.pid, navigation: navigation.pid, memory: memory.pid, gateway: gateway.pid })), 500));
const watch = setInterval(() => {
  if (!existsSync(join(install, 'stop-' + process.pid + '.request'))) return;
  clearInterval(watch);
  if (mode !== 'listening') server.close();
  if (mode === 'stale') return;
  appendFileSync(join(launch, 'lifecycle.jsonl'), JSON.stringify({ event: 'stop', supervisorExit: mode === 'dirty' ? 1 : 0,
    childExit: 0, members: 3, orphans: 0 }) + '\n');
  if (mode === 'missing') return;
  writeFileSync(join(launch, 'server-1', 'exit.json'), JSON.stringify({ code: 0, signal: null, requested: mode !== 'unrequested' }));
  writeFileSync(join(launch, 'server-1', 'stopped.json'), JSON.stringify({ members: 3, orphans: mode === 'orphans' ? 1 : 0 }));
}, 100);
`;

// A stand-in desktop shell (OEP.exe without web.ts): it starts the service and, like the real shell, quits when the
// service has gone, recording that it was not ended by anyone else.
const shellSource = String.raw`
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// Like the real shell, its own command line does not name web.ts.
const entry = join(dirname(fileURLToPath(import.meta.url)), 'apps', 'launcher', 'src', 'web.ts');
const [install, data] = process.argv.slice(2);
const service = spawn(process.execPath, [entry, install, data, 'clean'], { stdio: 'ignore' });
service.once('exit', () => { writeFileSync(join(data, 'shell-exit.json'), JSON.stringify({ shell: process.pid })); process.exit(0); });
`;

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const descendants = (pid: number) => {
  const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `@(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${pid}" | ForEach-Object ProcessId) -join ','`], { encoding: 'utf8' });
  return result.stdout.trim().split(',').filter(Boolean).map(Number);
};
const until = async (check: () => boolean, ms: number) => {
  for (const started = Date.now(); !check() && Date.now() - started < ms;) await new Promise(done => setTimeout(done, 100));
  return check();
};

async function scenario(shell: string, mode: Mode) {
  const base = requireTestDataDir();
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'oep-launcher-stop-'));
  const install = join(root, 'program');
  const data = join(root, 'data');
  const target = join(install, '1.0.64');
  const entry = join(target, 'apps', 'launcher', 'src', 'web.ts');
  mkdirSync(join(entry, '..'), { recursive: true });
  mkdirSync(join(data, 'web'), { recursive: true });
  writeFileSync(entry, launcherSource);
  // The launcher runs on the installation's own Node.js (OEP.exe for the desktop flavor), except in the identity case:
  // an executable outside the installation is never ended.
  let node = process.execPath;
  if (mode !== 'identity') {
    node = mode === 'shell' ? join(target, 'OEP.exe') : join(target, 'vendor', 'node', 'node.exe');
    mkdirSync(join(node, '..'), { recursive: true });
    copyFileSync(process.execPath, node);
  }
  if (mode === 'stale') {
    // Clean records from an earlier launcher: they predate this process and never count.
    const old = join(data, 'web', 'launch-earlier', 'server-1');
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, '..', 'lifecycle.jsonl'), JSON.stringify({ event: 'stop', supervisorExit: 0, childExit: 0, orphans: 0 }) + '\n');
    writeFileSync(join(old, 'exit.json'), JSON.stringify({ code: 0, requested: true }));
    writeFileSync(join(old, 'stopped.json'), JSON.stringify({ members: 3, orphans: 0 }));
    await new Promise(done => setTimeout(done, 100));
  }
  const started: number[] = [];
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
  started.push(unrelated.pid!);
  let top;
  if (mode === 'shell') {
    const shellScript = join(target, 'shell.mjs');
    writeFileSync(shellScript, shellSource);
    top = spawn(node, [shellScript, install, data], { stdio: 'ignore', windowsHide: true,
      env: { ...process.env, STANDIN_GATEWAY_NODE: process.execPath } });
  } else top = spawn(node, [entry, install, data, mode === 'identity' ? 'clean' : mode], { stdio: 'ignore', windowsHide: true });
  started.push(top.pid!);
  try {
    assert.ok(await until(() => existsSync(join(data, 'children.json')), 10_000), 'stand-in launcher ready');
    const children: { launcher: number; navigation: number; memory: number; gateway: number } =
      JSON.parse(readFileSync(join(data, 'children.json'), 'utf8'));
    const nested = descendants(children.memory);
    assert.equal(nested.length, 1);
    started.push(...Object.values(children), ...nested);
    const tree = [children.launcher, children.navigation, children.memory, ...nested];
    const harness = join(root, 'harness.ps1');
    writeFileSync(harness, '\ufeff' + [
      `$ErrorActionPreference = 'Stop'`,
      `. '${resolve('scripts/windows/OEP-Maintenance.ps1')}'`,
      `. '${resolve('scripts/windows/OEP-Upgrade.ps1')}'`,
      `$InstallRoot = '${install}'`,
      `$DataRoot = '${data}'`,
      `try { Stop-UpgradeLauncher $InstallRoot @{ version = '1.0.64' } }`,
      `catch { [Console]::Error.WriteLine($script:failure); [Console]::Error.WriteLine("$_ " + $_.ScriptStackTrace); exit 1 }`,
    ].join('\n'));
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], {
      encoding: 'utf8', timeout: 90_000, env: { ...process.env, OEP_MAINTENANCE_TEST: '1', OEP_TEST_ISOLATED_INSTALL: '1',
        OEP_DATA_DIR: root, OEP_TEST_LAUNCHER_STOP_MS: '1500' },
    });
    const log = existsSync(join(install, 'maintenance.log')) ? readFileSync(join(install, 'maintenance.log'), 'utf8') : '';
    // Never anything outside the launcher's own tree.
    assert.ok(alive(unrelated.pid!));
    assert.ok(alive(children.gateway));
    if (mode === 'clean' || mode === 'shell') {
      assert.equal(result.status, 0, result.stderr + log + result.stdout);
      for (const pid of tree) assert.equal(alive(pid), false, `process ${pid} ended`);
      assert.match(log, new RegExp(`ENDED LINGERING OEP LAUNCHER ${children.launcher} AFTER ITS CLEAN STOP: `));
      assert.match(result.stdout, /ENDED LINGERING OEP LAUNCHER/);
      if (mode === 'shell') {
        // The shell above the service was not ended: it saw its service go and quit by itself.
        assert.doesNotMatch(log, new RegExp(`OEP\\.exe ${top.pid}\\b`));
        assert.deepEqual(JSON.parse(readFileSync(join(data, 'shell-exit.json'), 'utf8')), { shell: top.pid });
      }
    } else {
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, stuck);
      for (const pid of tree) assert.ok(alive(pid), `process ${pid} kept`);
      assert.match(log, new RegExp(`LAUNCHER ${children.launcher} STILL RUNNING; NOT ENDED \\(${refusals[mode]}\\)`));
    }
  } finally {
    // Only processes this test started. The stand-ins run from node.exe copies inside the folder, so wait until they
    // are gone before removing it.
    for (const pid of started) spawnSync(taskkill, ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
    await until(() => !started.some(alive), 15_000);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

for (const [name, shell] of shells) {
  const run = (title: string, mode: Mode) => test(`${title}, on ${name}`, { skip: process.platform !== 'win32', timeout: 120_000 },
    () => scenario(shell, mode));
  run('upgrade ends a launcher that stopped cleanly but lingers', 'clean');
  run('upgrade ends a lingering desktop service and leaves its shell to quit by itself', 'shell');
  run('upgrade keeps its failure when the launcher reported no clean stop', 'dirty');
  run('upgrade keeps its failure when the server records are missing', 'missing');
  run('upgrade keeps its failure when the server left orphans', 'orphans');
  run('upgrade keeps its failure when the server did not stop on request', 'unrequested');
  run('upgrade keeps its failure while the launcher still listens', 'listening');
  run('upgrade ignores clean records older than the launcher', 'stale');
  run('upgrade never ends a launcher outside the installation', 'identity');
}
