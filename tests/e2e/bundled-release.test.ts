import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';
import { maintenanceFixture } from './maintenance-fixture.ts';

test('installed bundled runtimes run the synthetic Excel campaign and web launcher', {
  skip: process.platform !== 'win32' || process.env.OEP_TEST_BUNDLED !== '1',
}, async () => {
  const fixture = maintenanceFixture(true);
  try {
    const source = resolve(process.env.OEP_TEST_RELEASE ?? 'dist/OEP-0.0.0-windows-x64-bundled.zip');
    const shortcuts = join(fixture.root, 'shortcuts');
    Object.assign(fixture.env, { OEP_TEST_SHORTCUTS: shortcuts });
    for (const folder of ['start', 'desktop']) mkdirSync(join(shortcuts, folder), { recursive: true });
    execFileSync(fixture.powershell, ['-NoProfile', '-NonInteractive', '-Command',
      'if ($PSVersionTable.PSVersion.ToString() -notlike "5.1.*" -or (Get-Command pwsh.exe -ErrorAction SilentlyContinue) -or $env:OEP_PYTHON) { exit 1 }'],
    { env: fixture.env, timeout: 15_000 });
    fixture.run('Install-OEP', ['-Source', source, '-WhatIf']);
    assert.ok(!existsSync(fixture.install));
    const extracted = join(fixture.root, 'extracted OEP');
    for (const [name, bytes] of Object.entries(unzipSync(readFileSync(source)))) {
      const target = join(extracted, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    const wizard = spawnSync(process.env.ComSpec!, ['/d', '/s', '/c',
      `""${join(extracted, 'Install OEP.cmd')}" -InstallRoot "${fixture.install}" -DataRoot "${fixture.data}""`],
    { windowsVerbatimArguments: true, input: '\r\n', encoding: 'utf8', env: fixture.env, timeout: 120_000 });
    assert.ifError(wizard.error);
    assert.equal(wizard.status, 0, wizard.stdout + wizard.stderr);
    fixture.run('Install-OEP', ['-Source', source, '-DesktopShortcut']);
    const { version } = JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8'));
    const installed = join(fixture.install, version);
    const links = ['start/OEP.lnk', 'desktop/OEP.lnk', 'start/Uninstall OEP.lnk'].map((name) => join(shortcuts, name));
    for (const link of links) assert.ok(existsSync(link));
    const env = { ...fixture.env, OEP_REPO_ROOT: installed, OEP_DATA_DIR: fixture.data,
      OEP_PYTHON: join(installed, 'vendor/python/python.exe') };
    for (const name of ['sop.md', 'sop.pdf']) {
      copyFileSync(join('tests/fixtures/d08', name), join(installed, 'tests/fixtures/d08', name));
    }
    execFileSync(join(installed, 'vendor/node/node.exe'),
      ['--disable-warning=ExperimentalWarning', resolve('tests/e2e/sop-to-xlsx.test.ts'), '--synthetic'],
      { cwd: installed, env, timeout: 180_000, stdio: 'inherit' });

    const data = join(fixture.root, 'launcher-data');
    mkdirSync(data);
    const preload = pathToFileURL(resolve('tests/e2e/launch-bridge.ts')).href;
    const syntheticURL = 'http://example.invalid/v1';
    const launcher = spawn(join(installed, 'vendor/node/node.exe'),
      ['--disable-warning=ExperimentalWarning', join(installed, 'apps/launcher/src/web.ts')],
      { cwd: installed, windowsHide: true, stdio: 'inherit', env: {
        ...env, OEP_DATA_DIR: data, NODE_OPTIONS: '--import=' + preload,
        OEP_PYTHON: '', OEP_TEST_PYTHON_BUNDLED: '1',
        OEP_LITELLM_BASE_URL: syntheticURL, OEP_LITELLM_API_KEY: randomUUID(),
      } });
    const ended = new Promise<number | null>((done, fail) => {
      launcher.once('error', fail);
      launcher.once('exit', done);
    });
    try {
      await Promise.race([until(async () => existsSync(join(data, 'browser.jsonl')) || undefined, 90_000),
        ended.then(() => { throw new Error('Bundled launcher exited before browser handoff'); })]);
      writeFileSync(join(data, 'stop-test'), '');
      assert.equal(await waitForExit(ended, 15_000), 0);
    } finally {
      if (launcher.exitCode === null && launcher.signalCode === null) {
        launcher.kill();
        await waitForExit(ended, 15_000);
      }
    }
    writeFileSync(join(fixture.data, 'keep.txt'), 'synthetic');
    fixture.run('Uninstall-OEP', ['-All', '-WhatIf'], undefined, join(installed, 'scripts/windows'));
    assert.ok(existsSync(installed));
    fixture.run('Uninstall-OEP', ['-All'], undefined, join(installed, 'scripts/windows'));
    assert.ok(!existsSync(installed));
    assert.ok(!existsSync(join(fixture.install, 'current.json')));
    for (const link of links) assert.ok(!existsSync(link));
    assert.equal(readFileSync(join(fixture.data, 'keep.txt'), 'utf8'), 'synthetic');
  } finally { fixture.cleanup(); }
});

test('Windows PowerShell prerequisites report reaches a synthetic Gateway without a credential', {
  skip: process.platform !== 'win32' || process.env.OEP_TEST_BUNDLED !== '1',
}, async () => {
  const fixture = maintenanceFixture(true);
  const server = createServer((socket) => socket.end());
  try {
    await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
    const address = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const run = (value: string) => promisify(execFile)(fixture.powershell, ['-NoProfile', '-NonInteractive', '-File',
      'scripts/windows/Check-OEP-Prereqs.ps1', '-GatewayAddress', value], { env: fixture.env, timeout: 15_000 });
    const { stdout, stderr } = await run(address);
    assert.equal(stderr, '');
    assert.match(stdout, /Windows .*X64/);
    assert.match(stdout, /權限：(?:一般使用者|系統管理員)/);
    assert.match(stdout, /可用空間/);
    assert.match(stdout, /Microsoft Edge：/);
    assert.match(stdout, /WebView2 Runtime：/);
    assert.match(stdout, /Windows OCR 語言：/);
    assert.match(stdout, /主機連接埠可達/);
    assert.ok(!stdout.includes(address));
    const marker = randomUUID();
    await assert.rejects(run(address + '/?key=' + marker), (error: { code: number; stdout: string; stderr: string }) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /請輸入完整的 HTTP 或 HTTPS 網址/);
      assert.ok(![error.stdout, error.stderr].some((value) => value.includes(marker)));
      return true;
    });
    console.log(stdout.trim());
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    fixture.cleanup();
  }
});
