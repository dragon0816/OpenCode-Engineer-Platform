import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { nodeChildEnvironment } from '../../apps/adapter/src/node-child.ts';
import { StartupListenerTableError } from '../../apps/adapter/src/opencode/client.ts';
import { desktopChannel, shellMessage, type ServiceMessage } from '../../apps/launcher/src/desktop-channel.ts';
import { isPowerShellPolicyFailure, startJob } from '../../apps/launcher/src/job-object.ts';
import { StartupFailure, writeStartupFailure } from '../../apps/launcher/src/startup-failure.ts';
import { readinessIssue } from '../../apps/launcher/src/supervisor.ts';
import { startupFailure } from '../../apps/launcher/src/web.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { listen, ProbeDeadlineError } from '../../scripts/phase0/probe-http.ts';
import { ListenerOwnershipUnverified, ownerCheckedFetch, PeerOwnershipTimeout } from '../../scripts/phase0/probe-listeners.ts';
import { redactFields } from '../../scripts/phase0/probe-redaction.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

test('the Windows Job starts even under an inherited Restricted execution policy', { skip: process.platform !== 'win32' }, async () => {
  const data = requireTestDataDir();
  mkdirSync(data, { recursive: true });
  const control = mkdtempSync(join(data, 'job-'));
  const powershell = process.env.OEP_PWSH || join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot,
    SystemDrive: process.env.SystemDrive, PSExecutionPolicyPreference: 'Restricted', TEMP: control, TMP: control };
  const flags = ['-NoProfile', '-NonInteractive'];
  const options = { env, encoding: 'utf8' as const, windowsHide: true, timeout: 15_000 };
  try {
    const probe = join(control, 'probe.ps1');
    writeFileSync(probe, 'exit 0');
    const denied = spawnSync(powershell, [...flags, '-File', probe], options);
    assert.ifError(denied.error);
    assert.equal(denied.status, 1);
    assert.ok(isPowerShellPolicyFailure(denied.stderr));
    // The real job starts its usual Node worker, with a stand-in that closes on stdin EOF.
    writeFileSync(join(control, 'serve'), 'process.stdin.resume();');
    const job = startJob(control, control, { ...env, OEP_JOB_EXE: process.execPath,
      OEP_JOB_PORT: '1', OEP_JOB_TEST_SCOPE: randomBytes(16).toString('hex') });
    try {
      const ready = await job.ready();
      assert.ok(ready.members >= 2);
      assert.ok(job.alive());
    } finally {
      const stopped = await job.stop();
      assert.equal(stopped.supervisorExit, 0);
      assert.equal(stopped.childExit, 0);
      assert.ok(stopped.members >= 2);
      assert.equal(stopped.orphans, 0);
    }
  } finally { rmSync(control, { recursive: true, force: true }); }
});

test('the startup marker records an early Windows Job exit and redacts its first stderr line',
  { skip: process.platform !== 'win32' }, async t => {
    const data = requireTestDataDir();
    mkdirSync(data, { recursive: true });
    const control = mkdtempSync(join(data, 'job-'));
    t.after(() => rmSync(control, { recursive: true, force: true }));
    // The Python job reports only the exception type, never its message or a path.
    const redact = redactFields(['ValueError', control]);
    const job = startJob(control, control, { SystemRoot: process.env.SystemRoot, TEMP: control, TMP: control,
      OEP_JOB_TEST_SCOPE: 'invalid' }, redact);
    await assert.rejects(job.ready(), error => {
      assert.ok(error instanceof StartupFailure);
      assert.deepEqual(error.report, { stage: 'job-exited-before-readiness', exitCode: 1, stderr: '[redacted]' });
      writeStartupFailure(control, error.report);
      assert.deepEqual(JSON.parse(readFileSync(join(control, 'startup-failed'), 'utf8')), error.report);
      return true;
    });
  });

test('a slow OpenCode job stays alive as startup output advances the readiness deadline',
  { skip: process.platform !== 'win32', timeout: 45_000 }, async () => {
    const data = requireTestDataDir();
    mkdirSync(data, { recursive: true });
    const control = mkdtempSync(join(data, 'slow-job-'));
    const ready = join(control, 'fake-ready');
    const progress = join(control, 'startup-output');
    const idleMs = 1_800;
    const signal = new AbortController();
    writeFileSync(join(control, 'serve'), [
      "const { writeFileSync } = process.getBuiltinModule('node:fs');",
      "const progress = setInterval(() => { console.log('synthetic output'); console.error('synthetic diagnostics'); }, 100);",
      `const ready = setTimeout(() => { clearInterval(progress); writeFileSync(${JSON.stringify(ready)}, ''); }, 3800);`,
      "process.stdin.on('end', () => { clearTimeout(ready); clearInterval(progress); });",
      'process.stdin.resume();',
    ].join('\n'));
    const job = startJob(control, control, { SystemRoot: process.env.SystemRoot, TEMP: control, TMP: control,
      OEP_JOB_EXE: process.execPath, OEP_JOB_PORT: '1', OEP_JOB_TEST_SCOPE: randomBytes(16).toString('hex') }, undefined, signal.signal);
    try {
      await job.ready();
      const started = performance.now();
      await job.waitForStartup(async () => existsSync(ready) || undefined, idleMs);
      assert.ok(performance.now() - started > idleMs);
      assert.ok(job.alive());
      assert.ok(!existsSync(join(control, 'stop')));
      assert.equal(statSync(progress).size, 0, 'Startup activity stores no process output');
      job.finishStartup();
      await assert.rejects(job.waitForStartup(async () => undefined, 250), ProbeDeadlineError);
      const waiting = job.waitForStartup(async () => undefined);
      signal.abort();
      await assert.rejects(waiting, { name: 'AbortError' });
    } finally {
      const stopped = await job.stop();
      rmSync(control, { recursive: true, force: true });
      assert.equal(stopped.supervisorExit, 0);
      assert.equal(stopped.orphans, 0);
    }
  });

test('Windows readiness retries transient ownership and HTTP errors using fixed diagnostic reasons', () => {
  const sdkError = (reason: string, cause: unknown) => Object.assign(new Error('synthetic private path', { cause }),
    { name: 'ClientError', reason });
  const transport = (cause: Error) => sdkError('Transport', cause);
  const timeout = new DOMException('synthetic deadline', 'TimeoutError');
  const abort = Object.assign(new Error('synthetic child path', { cause: timeout }), { name: 'AbortError' });
  for (const [error, reason] of [
    [transport(new StartupListenerTableError('listener-table-failed')), 'listener-table-failed'],
    [transport(new StartupListenerTableError('listener-table-timeout')), 'listener-table-timeout'],
    [transport(new ListenerOwnershipUnverified()), 'listener-unverified'],
    [transport(new PeerOwnershipTimeout()), 'peer-ownership-timeout'],
    [transport(abort), 'request-timeout'],
    [sdkError('UnexpectedStatus', { status: 503 }), 'http-503'],
  ]) assert.deepEqual(readinessIssue(error), { reason, retry: true });
  assert.deepEqual(readinessIssue(sdkError('UnexpectedStatus', { status: 401 })), { reason: 'http-401', retry: false });
  assert.deepEqual(readinessIssue(new Error('synthetic private data')), { reason: 'unexpected-readiness-error', retry: false });
});

test('the startup peer window waits for proof before making an authenticated request', async () => {
  let requests = 0;
  const receiver = await listen(async (request, response) => {
    assert.equal(request.headers.authorization, 'Synthetic fixture');
    requests++;
    response.writeHead(200).end('ready');
  });
  try {
    let checkedAt: number | undefined;
    const fetch = ownerCheckedFetch(receiver.url, () => true, () => {
      checkedAt ??= performance.now();
      assert.equal(requests, 0);
      return performance.now() - checkedAt > 900;
    }, undefined, () => 5_000);
    const response = await fetch(receiver.url, { headers: { authorization: 'Synthetic fixture' }, signal: AbortSignal.timeout(6_000) });
    assert.equal(await response.text(), 'ready');
    assert.equal(requests, 1);
  } finally { receiver.close(); }
});

class FakePort extends EventEmitter {
  sent: ServiceMessage[] = [];
  connected = true;
  unrefs = 0;
  channel = { unref: () => { this.unrefs++; } };
  send = (message: ServiceMessage, callback: (error: Error | null) => void) => {
    this.sent.push(structuredClone(message));
    queueMicrotask(() => callback(null));
    return true;
  };
}

test('Node children of the Electron-hosted service run as plain Node', () => {
  assert.deepEqual(nodeChildEnvironment({ ...process.versions, electron: '45.5.0' }), { ELECTRON_RUN_AS_NODE: '1' });
  const plain = { ...process.versions } as NodeJS.ProcessVersions & { electron?: string };
  delete plain.electron;
  assert.deepEqual(nodeChildEnvironment(plain), {});
});

test('the desktop channel accepts only the stop, pair and folder result shell messages', () => {
  assert.deepEqual(shellMessage({ type: 'stop' }), { type: 'stop' });
  assert.deepEqual(shellMessage({ type: 'pair', id: 7 }), { type: 'pair', id: 7 });
  assert.deepEqual(shellMessage({ type: 'picked-folder', id: 7, paths: [] }), { type: 'picked-folder', id: 7, paths: [] });
  for (const value of [undefined, null, 'stop', { type: 'stop', extra: 1 }, { type: 'pair' }, { type: 'pair', id: 1.5 },
    { type: 'picked-folder', id: 1, paths: [false] }, { type: 'picked-folder', id: 1, paths: ['one', 'two'] },
    { type: 'pair', id: 2, url: 'http://127.0.0.1/' }, { type: 'open', url: 'https://example.invalid/' }]) {
    assert.equal(shellMessage(value), undefined);
  }
});

test('the browser folder picker compiles against the Windows PowerShell runtime', { skip: process.platform !== 'win32' }, () => {
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    '$syntax = $null',
    '$tree = [System.Management.Automation.Language.Parser]::ParseFile("scripts/windows/Pick-OEPLocalReference.ps1", [ref]$null, [ref]$syntax)',
    'if ($syntax) { throw $syntax[0] }',
    '$type = $tree.Find({ param($node) $node -is [System.Management.Automation.Language.StringConstantExpressionAst] ' +
      '-and $node.Value.StartsWith("using System;") }, $true)',
    'Add-Type -TypeDefinition $type.Value',
    '[OepFolderDialog].GetMethod("Choose").Name',
  ].join('; ')], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'Choose');
});

test('the desktop picker correlates each reply, preserves cancellation and stops on abort', async () => {
  const port = new FakePort();
  const channel = desktopChannel(port);
  try {
    const selected = channel.pickFolder('zh-TW', new AbortController().signal, 'bi-sources');
    const cancelled = channel.pickFolder('en', new AbortController().signal);
    const aborted = new AbortController();
    const pending = channel.pickFolder('en', aborted.signal);
    assert.deepEqual(port.sent, [
      { type: 'pick-folder', id: 1, locale: 'zh-TW', purpose: 'bi-sources' },
      { type: 'pick-folder', id: 2, locale: 'en' },
      { type: 'pick-folder', id: 3, locale: 'en' },
    ]);
    const folder = join(requireTestDataDir(), 'Synthetic folder');
    port.emit('message', { type: 'picked-folder', id: 2, paths: [] });
    port.emit('message', { type: 'picked-folder', id: 1, paths: [folder] });
    aborted.abort();
    await assert.rejects(pending, error => error instanceof HttpError && error.detail.code === 'reference-picker-unavailable');
    assert.deepEqual(await selected, [folder]);
    assert.deepEqual(await cancelled, []);
  } finally { channel.close(); }
});

test('the desktop channel hands off pairing URLs and stop requests over the private pipe', async () => {
  const port = new FakePort();
  const channel = desktopChannel(port);
  assert.equal(port.unrefs, 1);
  let stops = 0;
  let pairURL: string | undefined = 'http://127.0.0.1:1234/#pair=first';
  channel.attach(() => { stops++; }, () => pairURL);
  await channel.ready('http://127.0.0.1:1234/#pair=initial');
  await channel.reopen();
  port.emit('message', { type: 'pair', id: 3 });
  pairURL = undefined;
  port.emit('message', { type: 'pair', id: 4 });
  port.emit('message', { type: 'unknown' });
  await channel.failed('Known startup failure', { stage: 'job-exited-before-readiness', executionPolicyBlocked: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(port.sent, [
    { type: 'ready', url: 'http://127.0.0.1:1234/#pair=initial' },
    { type: 'reopen' },
    { type: 'pair', id: 3, url: 'http://127.0.0.1:1234/#pair=first' },
    { type: 'pair', id: 4 },
    { type: 'failed', message: 'Known startup failure', startup: { stage: 'job-exited-before-readiness', executionPolicyBlocked: true } },
  ]);
  assert.equal(stops, 0);
  port.emit('message', { type: 'stop' });
  assert.equal(stops, 1);
  channel.close();
  port.emit('message', { type: 'stop' });
  assert.equal(stops, 1);
});

test('a shell that disappears stops the service, even before the service attached', async () => {
  const port = new FakePort();
  const channel = desktopChannel(port);
  port.connected = false;
  port.emit('disconnect');
  let stops = 0;
  channel.attach(() => { stops++; }, () => undefined);
  assert.equal(stops, 1);
  await channel.failed('ignored');
  assert.deepEqual(port.sent, []);
  assert.throws(() => desktopChannel(Object.assign(new EventEmitter(), { send: undefined })), /IPC channel/);
});

test('startup failures keep their user-facing wording for the desktop shell', () => {
  assert.equal(startupFailure(new Error('執行紀錄資料庫版本比程式新。請更新')), '資料庫版本比程式新。請使用新版程式或先回退資料。');
  assert.equal(startupFailure(new Error('OEP 升級或回退尚未完成。請先執行回退。')), 'OEP 升級或回退尚未完成。請先執行回退。');
  assert.equal(startupFailure(new Error('C:\\secret\\path failed')),
    'OEP could not start or stop. Check the local OEP data directory and the setup instructions.');
});
