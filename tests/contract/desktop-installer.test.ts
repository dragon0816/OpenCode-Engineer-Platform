import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { zipSync } from 'fflate';
import { requireTestDataDir } from '../test-data-guard.ts';

const windows = process.platform === 'win32';
const powershell = windows ? join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe') : '';
const setup = resolve('scripts/windows/Install-OEPDesktop.ps1');
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function setupFixture() {
  const base = requireTestDataDir();
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'setup-'));
  const install = join(root, 'program');
  const data = join(root, 'data');
  const log = join(root, 'setup.log');
  mkdirSync(install);
  mkdirSync(data);
  const env = { ...process.env, OEP_MAINTENANCE_TEST: '1', OEP_TEST_ISOLATED_INSTALL: '1',
    OEP_DATA_DIR: data, LOCALAPPDATA: root, TEMP: root, TMP: root };
  const run = (args: string[], status = 0) => {
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', setup, '-Log', log,
      '-InstallRoot', install, '-DataRoot', data, ...args], { encoding: 'utf8', timeout: 30_000, env });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stdout + result.stderr + (existsSync(log) ? readFileSync(log, 'utf8') : ''));
    return result.stdout;
  };
  return { root, data, install, log, env, run,
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) };
}

test('matching setup exits before opening the archive unless repairing or recovering', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const version = '7.8.9';
    const digest = sha256(Buffer.from('synthetic manifest'));
    const pointer = join(fixture.install, 'current.json');
    const original = JSON.stringify({ version, manifestSha256: digest });
    writeFileSync(pointer, original);
    const args = ['-CheckOnly', '-ReleaseVersion', version, '-ManifestSha256', digest];
    const output = fixture.run(args);
    assert.match(output, /already installed, nothing to do|無須再安裝/);
    assert.ok(output.trimEnd().endsWith(fixture.log));
    assert.ok(readFileSync(fixture.log, 'utf8').trimEnd().endsWith(fixture.log));
    assert.equal(readFileSync(pointer, 'utf8'), original);
    assert.ok(!existsSync(join(fixture.install, 'upgrade-backups')));
    assert.ok(!existsSync(join(fixture.install, 'upgrade.active')));
    fixture.run([...args, '-Repair'], 10);
    fixture.run([...args.slice(0, -1), sha256(Buffer.from('different manifest'))], 10);
    writeFileSync(join(fixture.install, 'upgrade.journal.json'), JSON.stringify({ state: 'prepared' }));
    fixture.run(args, 10);
  } finally { fixture.cleanup(); }
});

test('interactive setup collects the gateway mode in a native NSIS page before installing', () => {
  const nsis = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
  const script = readFileSync(setup, 'utf8');
  assert.match(nsis, /Page custom ShowGatewayPage SaveGatewayChoice\s+!insertmacro MUI_PAGE_INSTFILES/);
  assert.match(nsis, /Function ShowGatewayPage[\s\S]+?nsExec::ExecToLog .+ -PrepareGatewayPage[\s\S]+?nsDialogs::Show/);
  assert.equal([...nsis.matchAll(/NSD_CreateRadioButton/g)].length, 3);
  for (const mode of ['local', 'lan', 'remote']) assert.ok(nsis.includes(`StrCpy $GatewayMode "${mode}"`));
  assert.match(nsis, /\$1 -UsePreparedPayload -GatewayMode \$GatewayMode/);
  assert.doesNotMatch(script, /Windows\.Forms|ShowDialog/);
  assert.match(nsis, /\$\(FirewallRemovalText\)/);
  assert.match(nsis, /Function FailSetup\s+MessageBox [\s\S]+?SetErrorLevel 1\s+Quit\s+FunctionEnd/);
});

for (const persistent of [false, true]) {
  test(persistent ? 'release publish copies and verifies a fresh stage when the original stays locked'
    : 'release publish retries a temporarily locked staging directory', { skip: !windows }, () => {
    const fixture = setupFixture();
    try {
      const script = join(fixture.root, 'publish.ps1');
      writeFileSync(script, String.raw`
param($Maintenance, $InstallRoot, $DataRoot, [switch]$Persistent)
. $Maintenance
$source = Root-OEP (Join-Path $InstallRoot 'source')
$stage = Root-OEP (Join-Path $InstallRoot '.stage')
$target = Root-OEP (Join-Path $InstallRoot '7.8.9')
[void][IO.Directory]::CreateDirectory((Join-Path $source 'config'))
$contents = 'synthetic release files'
$file = Join-Path $source 'data.txt'
[IO.File]::WriteAllText($file, $contents)
$manifest = @{
    format = 1; platform = 'windows-x64'; variant = 'desktop'; version = '7.8.9'
    files = @(@{ path = 'data.txt'; size = $contents.Length; sha256 = (Hash-OEP $file) })
}
Write-OEP (Join-Path $source 'config/release.manifest.json') $manifest
$release = Read-ReleaseManifestOEP $source
$SetupProgress = $true
$script:delays = @()
$script:lock = $null
$MaintenanceProgressHandler = {
    param($Phase)
    if ($Phase -eq 'publish') {
        $script:lock = [IO.File]::Open((Join-Path $stage 'data.txt'), 'Open', 'Read', 'Read')
    }
    if ($Phase -eq 'publish-verify') { $script:lock.Dispose() }
}
function Start-Sleep ([int]$Seconds) {
    $script:delays += $Seconds
    if (!$Persistent) { $script:lock.Dispose() }
}
try {
    Stage-ReleaseOEP $release $target $stage
    if ($Persistent) { $expected = '1,2,4,8,15,30' } else { $expected = '1' }
    if (($script:delays -join ',') -ne $expected) { throw "Unexpected retry delays: $script:delays" }
    if ([IO.File]::ReadAllText((Join-Path $target 'data.txt')) -cne $contents) { throw 'Unexpected published data' }
    if ((Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath "$stage-copy")) { throw 'Staging directory remains' }
    Verify-StagedRelease $release $target
} finally { if ($script:lock) { $script:lock.Dispose() } }
`);
      const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', script,
        resolve('scripts/windows/OEP-Maintenance.ps1'), fixture.install, fixture.data, ...(persistent ? ['-Persistent'] : [])],
      { env: fixture.env, windowsHide: true, encoding: 'utf8', timeout: 20_000 });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /Release directory rename failed:[\s\S]+\.stage/);
    } finally { fixture.cleanup(); }
  });
}

test('setup checks the ZIP SHA-256 before extraction and the extractor rejects a bad CRC', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const contents = Buffer.from('synthetic ZIP CRC test contents');
    const manifest = { format: 1, platform: 'windows-x64', variant: 'desktop', version: '7.8.9',
      files: [{ path: 'data.txt', size: contents.length, sha256: sha256(contents) }] };
    const zip = Buffer.from(zipSync({ 'data.txt': contents,
      'config/release.manifest.json': Buffer.from(JSON.stringify(manifest)) }, { level: 0 }));
    const corrupt = Buffer.from(zip);
    const dataOffset = corrupt.indexOf(contents);
    assert.ok(dataOffset >= 0);
    corrupt[dataOffset] ^= 1;
    const source = join(fixture.root, 'release.zip');
    const output = join(fixture.root, 'out');
    writeFileSync(source, corrupt);
    const args = ['-Source', source, '-ExtractTo', output, '-PackageSha256'];
    fixture.run([...args, sha256(zip)], 1);
    assert.match(readFileSync(fixture.log, 'utf8'), /ZIP 的 SHA-256/);
    assert.ok(!existsSync(output));
    fixture.run([...args.slice(0, 3), join(fixture.root, 'bad-crc'), '-PackageSha256', sha256(corrupt)], 1);
    assert.match(readFileSync(fixture.log, 'utf8'), /CRC 失敗/);
    writeFileSync(source, zip);
    fixture.run([...args, sha256(zip)]);
    assert.deepEqual(readFileSync(join(output, 'data.txt')), contents);
  } finally { fixture.cleanup(); }
});

for (const rolledBack of [false, true]) {
  test(rolledBack ? 'failed setup reports the stop and reopens the previous version after rollback'
    : 'setup reopens a stopped app through Explorer outside the setup process tree', { skip: !windows, timeout: 35_000 }, async (t) => {
    const explorer = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '$shell = New-Object -ComObject Shell.Application; $handle = 0; ' +
      'if (!$shell.Windows().FindWindowSW(0, 0, 8, [ref]$handle, 1)) { exit 1 }'],
    { timeout: 5_000, windowsHide: true });
    if (explorer.status !== 0) { t.skip('The test session has no Explorer desktop'); return; }
    const fixture = setupFixture();
    const started = join(fixture.data, 'started');
    const stop = join(fixture.data, 'stop');
    const done = join(fixture.data, 'done');
    try {
      const version = '7.8.9';
      const previousVersion = '7.8.8';
      const runningVersion = rolledBack ? previousVersion : version;
      const scripts = join(fixture.install, runningVersion, 'scripts/windows');
      mkdirSync(scripts, { recursive: true });
      const pointer = join(fixture.install, 'current.json');
      writeFileSync(pointer, JSON.stringify({ version: previousVersion }));
      writeFileSync(join(scripts, 'Start-OEP.ps1'), [
        'param([string]$DataRoot)',
        '[IO.File]::WriteAllText((Join-Path $DataRoot started), $PWD.Path)',
        '$deadline = [DateTime]::UtcNow.AddSeconds(20)',
        'while (!(Test-Path (Join-Path $DataRoot stop)) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }',
        '[IO.File]::WriteAllText((Join-Path $DataRoot done), "")',
      ].join('\r\n'));
      // A small maintenance child reports the stop and leaves the final pointer and journal for setup.
      const scriptPath = 'scripts/windows/Upgrade-OEP.ps1';
      const child = Buffer.from([
        'param($Source, $InstallRoot, $DataRoot, [switch]$SetupProgress, [switch]$VerifiedPayload)',
        '[Console]::WriteLine("OEP-RESTART")',
        `[IO.File]::WriteAllText((Join-Path $InstallRoot 'current.json'), '{"version":"${runningVersion}"}')`,
        `[IO.File]::WriteAllText((Join-Path $InstallRoot 'upgrade.journal.json'), '{"state":"${rolledBack ? 'rolledBack' : 'committed'}"}')`,
        `exit ${rolledBack ? 1 : 0}`,
      ].join('\r\n'));
      const manifest = { format: 1, platform: 'windows-x64', variant: 'desktop', version,
        files: [{ path: scriptPath, size: child.length, sha256: sha256(child) }] };
      const zip = zipSync({ [scriptPath]: child,
        'config/release.manifest.json': Buffer.from(JSON.stringify(manifest)) }, { level: 0 });
      const archive = join(fixture.root, 'release.zip');
      writeFileSync(archive, zip);
      const psArgs = ['-NoProfile', '-NonInteractive', '-File', setup, '-Silent', '-Source', archive,
        '-PackageSha256', sha256(zip), '-Log', fixture.log,
        '-InstallRoot', fixture.install, '-DataRoot', fixture.data].map((arg) => '"' + arg + '"').join(' ');
      const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
        'exit (Start-Process -FilePath $env:OEP_TEST_SHELL -ArgumentList $env:OEP_TEST_SHELL_ARGS -WindowStyle Hidden -Wait -PassThru).ExitCode'],
      { env: { ...fixture.env, OEP_TEST_SHELL: powershell, OEP_TEST_SHELL_ARGS: psArgs },
        windowsHide: true, encoding: 'utf8', timeout: 12_000 });
      assert.ifError(result.error);
      assert.equal(result.status, rolledBack ? 1 : 0, result.stdout + result.stderr);
      for (let attempt = 0; attempt < 50 && !existsSync(started); attempt++) await pause(100);
      assert.equal(readFileSync(started, 'utf8'), join(fixture.install, runningVersion));
      assert.ok(!existsSync(done), 'The caller returned while the shortcut command was running');
      assert.match(readFileSync(fixture.log, 'utf8'),
        /(?:OEP is closed during the upgrade and will reopen|升級期間 OEP 已關閉)[\s\S]+restart requested through Explorer/);
    } finally {
      writeFileSync(stop, '');
      // The Explorer-started command holds its folder until it exits; give it time on a busy PC before cleanup.
      for (let attempt = 0; attempt < 150 && existsSync(started) && !existsSync(done); attempt++) await pause(100);
      await pause(1_000);
      fixture.cleanup();
    }
  });
}
