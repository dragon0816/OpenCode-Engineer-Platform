import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { requireTestDataDir } from '../test-data-guard.ts';

// OEP 1.0.64 and 1.0.65 honour the upgrade's stop request and record a clean stop, but the launcher process can stay
// alive with its project file workers. The upgrade then ends exactly that launcher and its own descendants, and
// keeps today's failure when the process is not certainly that launcher or no clean stop was recorded.
const shells = [
  ['Windows PowerShell 5.1', join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
  ['PowerShell 7', 'pwsh.exe'],
] as const;
const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
const stuck = /【stop-\d+\.request】OEP 未在 30 秒內停止。請從網頁停止服務後重試。/;

// A stand-in launcher: it listens on loopback and keeps two file-worker-like children (one with a child of its own)
// on stdio pipes, plus a detached gateway-like process. On the stop request it closes its listener, writes the
// runtime records the real launcher writes (unless told not to) and lingers.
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
const gateway = spawn(process.execPath, [...idle, 'oep_gateway_run.py', 'launch'], { stdio: 'ignore', detached: true });
server.once('listening', () => setTimeout(() => writeFileSync(join(data, 'children.json'),
  JSON.stringify({ navigation: navigation.pid, memory: memory.pid, gateway: gateway.pid })), 500));
const watch = setInterval(() => {
  if (!existsSync(join(install, 'stop-' + process.pid + '.request'))) return;
  clearInterval(watch);
  server.close();
  if (mode === 'clean' || mode === 'dirty') {
    appendFileSync(join(launch, 'lifecycle.jsonl'), JSON.stringify({ event: 'stop', supervisorExit: mode === 'dirty' ? 1 : 0,
      childExit: 0, members: 3, orphans: 0 }) + '\n');
    writeFileSync(join(launch, 'server-1', 'exit.json'), JSON.stringify({ code: 0, signal: null, requested: true }));
    writeFileSync(join(launch, 'server-1', 'stopped.json'), JSON.stringify({ members: 3, orphans: 0 }));
  }
}, 100);
`;

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const descendants = (pid: number) => {
  const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `@(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${pid}" | ForEach-Object ProcessId) -join ','`], { encoding: 'utf8' });
  return result.stdout.trim().split(',').filter(Boolean).map(Number);
};

async function scenario(shell: string, mode: 'clean' | 'dirty' | 'stale' | 'identity') {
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
  // The launcher runs on the installation's own Node.js, except in the identity case: an executable outside the
  // installation is never ended.
  let node = process.execPath;
  if (mode !== 'identity') {
    node = join(target, 'vendor', 'node', 'node.exe');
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
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
  const launcher = spawn(node, [entry, install, data, mode === 'identity' ? 'clean' : mode], { stdio: 'ignore', windowsHide: true });
  let children: { navigation: number; memory: number; gateway: number } | undefined;
  try {
    for (let i = 0; i < 100 && !existsSync(join(data, 'children.json')); i++) await new Promise(done => setTimeout(done, 100));
    children = JSON.parse(readFileSync(join(data, 'children.json'), 'utf8'));
    const nested = descendants(children!.memory);
    assert.equal(nested.length, 1);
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
    assert.ok(alive(children!.gateway));
    if (mode === 'clean') {
      assert.equal(result.status, 0, result.stderr + log + result.stdout);
      for (const pid of [launcher.pid!, children!.navigation, children!.memory, ...nested]) assert.equal(alive(pid), false, `process ${pid} ended`);
      assert.match(log, new RegExp(`ENDED LINGERING OEP LAUNCHER ${launcher.pid} AFTER ITS CLEAN STOP: `));
      assert.match(result.stdout, /ENDED LINGERING OEP LAUNCHER/);
    } else {
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, stuck);
      for (const pid of [launcher.pid!, children!.navigation, children!.memory, ...nested]) assert.ok(alive(pid), `process ${pid} kept`);
      const reason = { dirty: 'no clean stop recorded', stale: 'no clean stop recorded', identity: 'identity' }[mode];
      assert.match(log, new RegExp(`LAUNCHER ${launcher.pid} STILL RUNNING; NOT ENDED \\(${reason}\\)`));
    }
  } finally {
    // Only processes this test started.
    spawnSync(taskkill, ['/pid', String(launcher.pid), '/t', '/f'], { stdio: 'ignore' });
    for (const pid of [unrelated.pid, children?.gateway]) if (pid) spawnSync(taskkill, ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

for (const [name, shell] of shells) {
  test(`upgrade ends a launcher that stopped cleanly but lingers, on ${name}`, { skip: process.platform !== 'win32', timeout: 120_000 },
    () => scenario(shell, 'clean'));
  test(`upgrade keeps its failure when the launcher reported no clean stop, on ${name}`, { skip: process.platform !== 'win32', timeout: 120_000 },
    () => scenario(shell, 'dirty'));
  test(`upgrade ignores clean records older than the launcher, on ${name}`, { skip: process.platform !== 'win32', timeout: 120_000 },
    () => scenario(shell, 'stale'));
  test(`upgrade never ends a launcher outside the installation, on ${name}`, { skip: process.platform !== 'win32', timeout: 120_000 },
    () => scenario(shell, 'identity'));
}
