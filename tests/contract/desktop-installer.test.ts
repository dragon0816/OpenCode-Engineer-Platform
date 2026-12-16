import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { unzipSync, zipSync } from 'fflate';
import { requireTestDataDir } from '../test-data-guard.ts';

const windows = process.platform === 'win32';
const powershell = windows ? join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe') : '';
const setup = resolve('scripts/windows/Install-OEPDesktop.ps1');
const gatewayChoiceScript = 'Get-OEPDesktopGatewayChoice.ps1';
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
  const env: NodeJS.ProcessEnv = { ...process.env, OEP_MAINTENANCE_TEST: '1', OEP_TEST_ISOLATED_INSTALL: '1',
    OEP_DATA_DIR: data, LOCALAPPDATA: root, TEMP: root, TMP: root };
  const run = (args: string[], status = 0, script = setup, cwd?: string) => {
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Log', log,
      ...(!script.endsWith(gatewayChoiceScript) ? ['-InstallRoot', install] : []), '-DataRoot', data, ...args],
    { encoding: 'utf8', timeout: 30_000, env, cwd });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stdout + result.stderr + (existsSync(log) ? readFileSync(log, 'utf8') : ''));
    return result.stdout;
  };
  return { root, data, install, log, env, run,
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }) };
}

test('upgrade sets UTF-8 before setup starts reading its redirected output', () => {
  const source = readFileSync('scripts/windows/Upgrade-OEP.ps1', 'utf8');
  assert.match(source, /\)\r?\n\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]::new\(\$false\)\r?\n\. "\$PSScriptRoot\/OEP-Maintenance\.ps1"/);
});

// A synthetic desktop release: its manifest lists every file, and its install scripts only record how setup called them.
function syntheticRelease(version: string) {
  const stub = (name: string) => Buffer.from(`[IO.File]::AppendAllText($env:OEP_STUB_RECORD, "${name} $($args -join ' ')` + '`n' +
    `")\r\n[Console]::WriteLine('${name} stub')\r\n`);
  const contents: Record<string, Buffer> = {
    'scripts/windows/Install-OEP.ps1': stub('Install-OEP'),
    'scripts/windows/Upgrade-OEP.ps1': stub('Upgrade-OEP'),
    'data.txt': Buffer.from('synthetic release ' + version),
  };
  const manifest = Buffer.from(JSON.stringify({ format: 1, platform: 'windows-x64', variant: 'desktop', version,
    files: Object.entries(contents).map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) })) }));
  const files = { ...contents, 'config/release.manifest.json': manifest };
  const zip = Buffer.from(zipSync(files, { level: 0 }));
  // Writes the version folder current.json names, as an installation leaves it.
  const install = (root: string) => {
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(dirname(join(root, version, path)), { recursive: true });
      writeFileSync(join(root, version, path), bytes);
    }
    writeFileSync(join(root, 'current.json'), JSON.stringify({ version, manifestSha256: sha256(manifest) }));
  };
  return { version, digest: sha256(manifest), zip, install };
}

test('matching setup exits before opening the archive unless repairing, recovering or its folder is broken', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const release = syntheticRelease('7.8.9');
    release.install(fixture.install);
    const pointer = join(fixture.install, 'current.json');
    const original = readFileSync(pointer, 'utf8');
    const args = ['-CheckOnly', '-ReleaseVersion', release.version, '-ManifestSha256', release.digest];
    const output = fixture.run(args);
    assert.match(output, /already installed, nothing to do|無須再安裝/);
    assert.ok(output.trimEnd().endsWith(fixture.log));
    assert.ok(readFileSync(fixture.log, 'utf8').trimEnd().endsWith(fixture.log));
    assert.doesNotMatch(readFileSync(fixture.log, 'utf8'), /reinstalling|elevated/);
    assert.equal(readFileSync(pointer, 'utf8'), original);
    assert.ok(!existsSync(join(fixture.install, 'upgrade-backups')));
    assert.ok(!existsSync(join(fixture.install, 'upgrade.active')));
    fixture.run([...args, '-Repair'], 10);
    fixture.run([...args.slice(0, -1), sha256(Buffer.from('different manifest'))], 10);
    // A version folder that changed by hand is not an installation: setup goes on to install it.
    writeFileSync(join(fixture.install, release.version, 'data.txt'), 'altered by hand');
    fixture.run(args, 10);
    assert.match(readFileSync(fixture.log, 'utf8'), /current\.json names 7\.8\.9 but its folder failed verification \(files\); reinstalling/);
    rmSync(join(fixture.install, release.version), { recursive: true });
    fixture.run(args, 10);
    assert.match(readFileSync(fixture.log, 'utf8'), /current\.json names 7\.8\.9 but its folder is missing; reinstalling/);
    release.install(fixture.install);
    fixture.run(args);
    writeFileSync(join(fixture.install, 'upgrade.journal.json'), JSON.stringify({ state: 'prepared' }));
    fixture.run(args, 10);
  } finally { fixture.cleanup(); }
});

test('setup reinstalls a version whose folder is missing or broken as a first installation, shortcut included', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const record = join(fixture.root, 'calls.txt');
    fixture.env.OEP_STUB_RECORD = record;
    delete fixture.env.ELECTRON_RUN_AS_NODE;
    const release = syntheticRelease('7.8.9');
    const archive = join(fixture.root, 'synthetic.zip');
    writeFileSync(archive, release.zip);
    const setupArgs = ['-Source', archive, '-PackageSha256', sha256(release.zip), '-ReleaseVersion', release.version,
      '-ManifestSha256', release.digest, '-DesktopShortcut'];
    const calls = () => existsSync(record) ? readFileSync(record, 'utf8').trim().split(/\r?\n/) : [];
    const reset = () => {
      rmSync(fixture.install, { recursive: true, force: true });
      mkdirSync(fixture.install);
      rmSync(record, { force: true });
      rmSync(fixture.log, { force: true });
    };

    // Intact: nothing to do, and the package is not opened.
    release.install(fixture.install);
    assert.match(fixture.run(setupArgs), /already installed, nothing to do|無須再安裝/);
    assert.deepEqual(calls(), []);

    // The field case: the version folder was deleted by hand. Setup installs it again, with the desktop shortcut.
    rmSync(join(fixture.install, release.version), { recursive: true });
    rmSync(fixture.log);
    fixture.run(setupArgs);
    assert.equal(calls().length, 1);
    assert.match(calls()[0], /^Install-OEP .*-SetupProgress -VerifiedPayload -DesktopShortcut$/);
    const log = readFileSync(fixture.log, 'utf8');
    assert.match(log, /current\.json names 7\.8\.9 but its folder is missing; reinstalling/);
    assert.match(log, /Installing 7\.8\.9 as a first installation, with its shortcuts\./);
    assert.doesNotMatch(log, /already installed|無須再安裝/);

    // A repair of a missing folder is the same reinstallation.
    reset();
    release.install(fixture.install);
    rmSync(join(fixture.install, release.version), { recursive: true });
    fixture.run([...setupArgs, '-Repair']);
    assert.match(calls().join('\n'), /^Install-OEP /);

    // An older version whose folder is missing: install the new version instead of upgrading from nothing.
    reset();
    syntheticRelease('7.8.8').install(fixture.install);
    rmSync(join(fixture.install, '7.8.8'), { recursive: true });
    fixture.run(setupArgs);
    assert.match(calls().join('\n'), /^Install-OEP .*-DesktopShortcut$/);
    assert.match(readFileSync(fixture.log, 'utf8'), /current\.json names 7\.8\.8 but its folder is missing; reinstalling/);

    // An intact older version still upgrades, with backup and rollback.
    reset();
    syntheticRelease('7.8.8').install(fixture.install);
    fixture.run(setupArgs);
    assert.match(calls().join('\n'), /^Upgrade-OEP /);
    assert.doesNotMatch(readFileSync(fixture.log, 'utf8'), /reinstalling/);

    // An interrupted upgrade is recovered from its journal, never reinstalled over.
    reset();
    syntheticRelease('7.8.8').install(fixture.install);
    rmSync(join(fixture.install, '7.8.8'), { recursive: true });
    writeFileSync(join(fixture.install, 'upgrade.journal.json'), JSON.stringify({ state: 'prepared' }));
    fixture.run(setupArgs);
    assert.match(calls().join('\n'), /^Upgrade-OEP /);

    // A record without a valid version is a broken installation: setup reinstalls it, and Install-OEP.ps1 agrees.
    // Also an array, non-ASCII digits and a trailing newline, which look like a version to a loose pattern.
    for (const record of ['{}', '{"version":"bad"}', JSON.stringify({ version: ['7.8.8'] }), JSON.stringify({ version: '\u0661.\u0662.\u0663' }),
      JSON.stringify({ version: '7.8.8\n' })]) {
      reset();
      writeFileSync(join(fixture.install, 'current.json'), record);
      fixture.run(setupArgs);
      assert.match(calls().join('\n'), /^Install-OEP .*-DesktopShortcut$/);
      const log = readFileSync(fixture.log, 'utf8');
      assert.match(log, /current\.json names no valid version; reinstalling/);
      assert.match(log, /Installing 7\.8\.9 as a first installation/);
      reset();
      writeFileSync(join(fixture.install, 'current.json'), record);
      fixture.run([...setupArgs, '-Repair']);
      assert.match(calls().join('\n'), /^Install-OEP /);
    }

    // A version folder that is a link fails with that reason, not an earlier one, and nothing behind it changes.
    reset();
    syntheticRelease('7.8.8').install(fixture.install);
    const elsewhere = join(fixture.root, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, 'keep.txt'), 'synthetic');
    rmSync(join(fixture.install, '7.8.8'), { recursive: true });
    symlinkSync(elsewhere, join(fixture.install, '7.8.8'), 'junction');
    fixture.run(setupArgs, 1);
    assert.match(readFileSync(fixture.log, 'utf8'), /路徑含有連結/);
    assert.deepEqual(calls(), []);
    assert.equal(readFileSync(join(elsewhere, 'keep.txt'), 'utf8'), 'synthetic');
    rmSync(join(fixture.install, '7.8.8'));

    // A newer version stays protected from a downgrade even when its folder is gone.
    reset();
    syntheticRelease('7.9.0').install(fixture.install);
    rmSync(join(fixture.install, '7.9.0'), { recursive: true });
    fixture.run(setupArgs, 3);
    assert.deepEqual(calls(), []);
  } finally { fixture.cleanup(); }
});

test('setup logs an elevated run, and the wizard asks before installing with Cancel as the default', { skip: !windows }, () => {
  const nsis = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
  assert.match(nsis, /^RequestExecutionLevel user$/m);
  assert.match(nsis, /LangString ElevatedWarning \$\{LANG_TRADCHINESE\} "OEP 只需一般權限安裝。以系統管理員身分執行可能讓 OEP 無法開啟。請關閉後直接雙擊安裝檔重新執行。/);
  assert.match(nsis, /LangString ElevatedWarning \$\{LANG_ENGLISH\} "OEP only needs normal user rights to install\. Running setup as administrator can stop OEP from opening\./);
  const init = nsis.match(/^Function \.onInit\r?\n([\s\S]*?)^FunctionEnd$/m)![1];
  assert.match(init, /\$\{If\} \$ExtractTo == ""\s+Call WarnElevated/);
  const warn = nsis.match(/^Function WarnElevated\r?\n([\s\S]*?)^FunctionEnd$/m)![1];
  assert.match(warn, /\$\{If\} \$\{Silent\}[\s\S]+?Call AppendSetupLog\s+Return/);
  assert.match(warn, /MessageBox MB_OKCANCEL\|MB_ICONEXCLAMATION\|MB_DEFBUTTON2 "\$\(ElevatedWarning\)" IDOK/);
  assert.match(warn, /cancelled setup[\s\S]+?Quit/);
  assert.match(nsis.match(/^Function CheckElevation\r?\n([\s\S]*?)^FunctionEnd$/m)![1], /GetTokenInformation\(p r1, i 20,/);

  const fixture = setupFixture();
  try {
    const release = syntheticRelease('7.8.9');
    release.install(fixture.install);
    const args = ['-CheckOnly', '-ReleaseVersion', release.version, '-ManifestSha256', release.digest];
    fixture.env.OEP_TEST_ELEVATED = 'same';
    fixture.run(args);
    assert.match(readFileSync(fixture.log, 'utf8'), /warning: setup is running elevated \(as administrator\) for the same account as the desktop\. OEP only needs normal user rights\./);
    fixture.env.OEP_TEST_ELEVATED = 'other';
    fixture.run(args);
    assert.match(readFileSync(fixture.log, 'utf8'), /elevated \(as administrator\) for another account than the desktop; OEP is installed in that account's profile/);
  } finally { fixture.cleanup(); }
});

test('a tail without share-write cannot fail setup or hide the package failure reason', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const archive = join(fixture.root, 'synthetic.zip');
    const failure = join(fixture.root, 'reason.txt');
    writeFileSync(archive, 'synthetic invalid archive');
    const script = join(fixture.root, 'locked-log.ps1');
    writeFileSync(script, `
$held = [IO.File]::Open($env:FIXTURE_LOG, 'Open', 'Read', 'Read')
try {
    & $env:FIXTURE_SETUP -CheckOnly -Log $env:FIXTURE_LOG -InstallRoot $env:FIXTURE_INSTALL
    if ($LASTEXITCODE -ne 10) { exit 101 }
    $params = @{ Source = $env:FIXTURE_ARCHIVE; PackageSha256 = '0' * 64; Log = $env:FIXTURE_LOG; InstallerLanguage = 1033
        InstallRoot = $env:FIXTURE_INSTALL; SetupFailureFile = $env:FIXTURE_FAILURE }
    & $env:FIXTURE_SETUP @params
    exit $LASTEXITCODE
} finally { $held.Dispose() }
`);
    writeFileSync(fixture.log, '');
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', timeout: 15_000, env: { ...fixture.env, FIXTURE_LOG: fixture.log, FIXTURE_SETUP: setup, FIXTURE_ARCHIVE: archive,
        FIXTURE_INSTALL: fixture.install, FIXTURE_FAILURE: failure },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(readFileSync(failure, 'utf16le'), 'The installation archive failed SHA-256 verification.');
    assert.ok(existsSync(failure + '.no-log'));
    assert.equal(readFileSync(fixture.log, 'utf8'), '');
  } finally { fixture.cleanup(); }
});

test('setup logs a missing maintenance script and omits the placeholder diagnostic on an unspecified failure', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const bootstrap = join(fixture.root, 'Install-OEPDesktop.ps1');
    const maintenance = join(fixture.root, 'OEP-Maintenance.ps1');
    const reason = join(fixture.root, 'reason.txt');
    copyFileSync(setup, bootstrap);
    const args = ['-CheckOnly', '-InstallerLanguage', '1033', '-SetupFailureFile', reason];
    fixture.run(args, 1, bootstrap);
    assert.equal(readFileSync(reason, 'utf16le'), 'Setup could not load the OEP maintenance script.');
    assert.match(readFileSync(fixture.log, 'utf8'), /Setup could not load the OEP maintenance script/);
    assert.equal(existsSync(reason + '.no-log'), false);

    const original = readFileSync(resolve('scripts/windows/OEP-Maintenance.ps1'), 'utf8');
    writeFileSync(maintenance, original + "\nfunction Root-OEP { throw 'Synthetic unspecified failure' }\n", 'utf8');
    rmSync(reason);
    fixture.run(args, 1, bootstrap);
    assert.equal(existsSync(reason), false);
    assert.match(readFileSync(fixture.log, 'utf8'), /RuntimeException/);

    const policy = 'Script cannot be loaded because running scripts is disabled on this system.';
    writeFileSync(maintenance, original + "\nfunction Root-OEP { throw '" + policy + "' }\n", 'utf8');
    fixture.run(args, 1, bootstrap);
    assert.match(readFileSync(reason, 'utf16le'), /^PowerShell execution policy blocked/);
    const log = readFileSync(fixture.log, 'utf8');
    assert.ok(log.includes(policy));
    assert.doesNotMatch(log, /blocked-by-security-software/);
  } finally { fixture.cleanup(); }
});

test('interactive setup collects the gateway mode in a native NSIS page before installing', () => {
  const nsis = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
  const script = readFileSync(setup, 'utf8');
  assert.match(nsis, /Page custom ShowGatewayPreflight ConfirmGatewayInstall\s+!insertmacro MUI_PAGE_INSTFILES/);
  assert.equal([...nsis.matchAll(/NSD_CreateRadioButton/g)].length, 3);
  for (const mode of ['local', 'lan', 'remote']) assert.ok(nsis.includes(`StrCpy $GatewayMode "${mode}"`));
  assert.match(nsis, /\$1 -GatewayMode \$GatewayMode/);
  assert.doesNotMatch(script, /Windows\.Forms|ShowDialog/);
  assert.match(nsis, /\$\(FirewallRemovalText\)/);
  for (const [language, file] of [['ENGLISH', 'en'], ['TRADCHINESE', 'zh-TW']]) {
    const locale = readFileSync(`apps/web/src/i18n/${file}.js`, 'utf8');
    const title = /'providers.title': "([^"]+)"/.exec(locale)![1];
    assert.ok(nsis.split(/\r?\n/).find(line => line.startsWith(`LangString FirewallRemovalText \${LANG_${language}}`))?.includes(title));
    assert.match(nsis, new RegExp(`LangString GatewayInstallHint \\$\\{LANG_${language}\\} "[^"\\n]+"`));
  }
  assert.doesNotMatch(nsis, /模型供應商|Model Providers/);
  const finish = /Function ShowSetupResult\r?\n([\s\S]*?)FunctionEnd/.exec(nsis)![1];
  assert.match(finish, /Call ReadGatewaySetupResult[\s\S]*StrCpy \$0 "\$\(InstalledText\)"/);
  assert.match(finish, /\$1 == "unknown"\s+StrCpy .+\$\(FirewallUnknownText\)/);
  assert.doesNotMatch(finish, /\$\\r\$\\n\$\\r\$\\n/);
  assert.match(nsis, /Function FailSetup\s+[\s\S]+?FileReadUTF16LE[\s\S]+?MessageBox MB_OK[\s\S]+?SetErrorLevel 1\s+Quit\s+FunctionEnd/);
  assert.match(nsis, /\$\{AndIfNot\} \$\{FileExists\} "\$PLUGINSDIR\\setup-failure\.txt\.no-log"\s+MessageBox MB_YESNO\|MB_ICONSTOP "\$2[^"]+\$\(OpenSetupLog\)"/);
  assert.match(nsis, /!ifdef COMPANY_GATEWAY_CONFIG\s+\$\{If\} \$ExtractTo == ""\s+File \/oname=oep-gateway\.json "\$\{COMPANY_GATEWAY_CONFIG\}"/);
  assert.match(nsis, /-File "\$PLUGINSDIR\\Get-OEPDesktopGatewayChoice\.ps1" -SetupDirectory .+ \$\{SetupGateway\} -Log/);
  assert.match(nsis, /\$\{SetupTarget\} \$\{SetupGateway\} -ProgressWindow/);
});

const companyConfig = {
  formatVersion: 1, authentication: 'windows-integrated', upstreamUrl: 'https://chat.example.invalid/api',
  models: [{ name: 'fixture-company-model', upstream: 'fixture-company-upstream' }], mode: 'local',
};

test('desktop build rejects invalid, repository and linked repository company input paths before packaging', () => {
  const base = resolve('.phase0');
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'company-build-'));
  try {
    // A disposable repository tests both sides of the build's boundary with all fixture data under the test root.
    const checkout = join(root, 'checkout');
    for (const name of ['scripts/release/build-desktop.mjs', 'scripts/release/desktop.mjs', 'scripts/release/desktop-icon.mjs',
      'apps/adapter/src/llm-gateway/setup-config.ts', 'apps/adapter/src/runs/connector-settings.ts', 'config/runtime.pin.json', 'package.json']) {
      const file = join(checkout, name);
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(name, file);
    }
    const git = spawnSync('git', ['init', '--quiet', '--template='], { cwd: checkout, encoding: 'utf8' });
    assert.ifError(git.error);
    assert.equal(git.status, 0, git.stderr);
    const input = join(root, 'invalid.json');
    writeFileSync(input, '{"upstreamUrl":"https://chat.example.invalid/api",');
    const output = join(root, 'output');
    const run = (args: string[], configPath?: string) => {
      const env = { ...process.env, npm_execpath: 'fixture-npm', OEP_COMPANY_GATEWAY_CONFIG: configPath };
      const result = spawnSync(process.execPath, [join(checkout, 'scripts/release/build-desktop.mjs'), '0.0.0', output, ...args],
        { env, encoding: 'utf8', timeout: 15_000 });
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /chat\.example\.invalid|fixture-company-model/);
      assert.ok(!existsSync(output));
      return result.stderr;
    };
    assert.match(run([], input), /Invalid company gateway config/);
    writeFileSync(input, JSON.stringify({ ...companyConfig, models: [] }));
    assert.match(run(['--company-config', input]), /Invalid company gateway config/);
    assert.match(run(['--company-config', 'package.json'], input), /Use an absolute path/);
    assert.match(run(['--company-config', join(checkout, 'package.json')]), /must be outside the repository and its worktrees/);
    const link = join(root, 'repo-link');
    symlinkSync(checkout, link, windows ? 'junction' : 'dir');
    assert.match(run(['--company-config', join(link, 'package.json')]), /must be outside the repository and its worktrees/);
    assert.match(run(['--company-help', 'docs/help']), /Use an absolute path for the company help folder/);
    assert.match(run(['--company-help', checkout]), /must be outside the repository and its worktrees/);
    assert.match(run(['--company-help', link]), /must be outside the repository and its worktrees/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('company preflight honors config mode and a real sidecar overrides the embedded upstream', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const privateDir = join(fixture.root, 'setup-private');
    const sidecarDir = join(fixture.root, 'setup-exe');
    mkdirSync(privateDir);
    mkdirSync(sidecarDir);
    const script = join(privateDir, 'Install-OEPDesktop.ps1');
    const preflight = join(privateDir, gatewayChoiceScript);
    copyFileSync(setup, script);
    copyFileSync(resolve('scripts/windows/OEP-Maintenance.ps1'), join(privateDir, 'OEP-Maintenance.ps1'));
    copyFileSync(resolve('scripts/windows/Get-OEPDesktopGatewayChoice.ps1'), join(privateDir, 'Get-OEPDesktopGatewayChoice.ps1'));
    copyFileSync(resolve('scripts/windows/OEP-Maintenance.ps1'), join(privateDir, 'OEP-Maintenance.ps1'));
    Object.assign(fixture.env, { OEP_LITELLM_BASE_URL: '' });
    // The connectors part (DECISIONS 2026-12-13 "Connectors") passes the preflight: its mode below is the company's.
    writeFileSync(join(privateDir, 'oep-gateway.json'), JSON.stringify({ ...companyConfig,
      connectors: { google: { clientId: 'synthetic-client.example.invalid' } } }));
    const files = {
      'OEP.exe': readFileSync(process.execPath),
      'package.json': Buffer.from('{"type":"module"}'),
      'vendor/llm-gateway/wheels.json': Buffer.from('{}'),
      'scripts/windows/setup-config.ts': readFileSync(resolve('apps/adapter/src/llm-gateway/setup-config.ts')),
      'scripts/runs/connector-settings.ts': readFileSync(resolve('apps/adapter/src/runs/connector-settings.ts')),
      'scripts/windows/gateway-handoff.ts': Buffer.from(`
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatewaySettingsJson, readGatewaySetupConfig } from './setup-config.ts';
const [action, first, second] = process.argv.slice(2);
if (action === 'inspect') {
  const path = join(first, 'oep-gateway.json');
  let presetMode;
  try { presetMode = JSON.parse(readFileSync(path, 'utf8')).mode; } catch {}
  console.log(JSON.stringify({ defaultMode: 'remote', presetMode }));
} else if (action === 'install-builtin') {
  const config = await readGatewaySetupConfig(second);
  if (typeof config !== 'object') process.exit(1);
  writeFileSync(join(process.env.OEP_DATA_DIR, 'settings.json'), JSON.stringify(gatewaySettingsJson(config)));
  console.log('builtin-sign-in-pending');
}
`),
      'scripts/windows/Install-OEP.ps1': Buffer.from('param($Source,$InstallRoot,$DataRoot,[switch]$SetupProgress,[switch]$VerifiedPayload)\nexit 0\n'),
    };
    const version = '7.8.9';
    const manifest = { format: 1, platform: 'windows-x64', variant: 'desktop', version,
      files: Object.entries(files).map(([path, content]) => ({ path, size: content.length, sha256: sha256(content) })) };
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    const payload = zipSync({ ...files, 'config/release.manifest.json': manifestBytes }, { level: 0 });
    const archive = join(privateDir, 'release.zip');
    writeFileSync(archive, payload);
    const args = ['-ManifestSha256', sha256(manifestBytes), '-ReleaseVersion', version, '-SetupDirectory', sidecarDir, '-EmbeddedGatewayConfig'];
    const installArgs = [...args, '-Source', archive, '-PackageSha256', sha256(payload)];
    const preflightArgs = ['-SetupDirectory', sidecarDir, '-EmbeddedGatewayConfig'];
    const check = (mode: string, upstream: string, model: string) => {
      fixture.run(preflightArgs, 0, preflight);
      assert.equal(readFileSync(join(privateDir, 'gateway-choice.txt'), 'utf8').split(/\r?\n/)[0], mode);
      assert.ok(!existsSync(join(privateDir, 'payload')));
      fixture.run([...installArgs, '-GatewayMode', mode], 0, script);
      const settings = JSON.parse(readFileSync(join(fixture.data, 'settings.json'), 'utf8'));
      assert.equal(settings.upstream, upstream);
      assert.equal(settings.default_model, model);
      assert.doesNotMatch(readFileSync(fixture.log, 'utf8'), /chat\.example\.invalid|override\.example\.invalid|fixture-company-model|fixture-override/);
      assert.ok(!existsSync(join(privateDir, 'payload')));
    };
    check('local', companyConfig.upstreamUrl, 'fixture-company-model');
    const override = { ...companyConfig, upstreamUrl: 'https://override.example.invalid/api', models: ['fixture-override'], mode: 'lan' };
    writeFileSync(join(sidecarDir, 'oep-gateway.json'), JSON.stringify(override));
    check('lan', override.upstreamUrl, override.models[0]);
    fixture.run([...installArgs, '-Silent'], 0, script);
    assert.match(readFileSync(fixture.log, 'utf8'), /gateway choice lan/);
    writeFileSync(join(sidecarDir, 'oep-gateway.json'), JSON.stringify({ ...override, mode: 'remote' }));
    fixture.run(preflightArgs, 0, preflight);
    assert.equal(readFileSync(join(privateDir, 'gateway-choice.txt'), 'utf8').split(/\r?\n/)[0], 'remote');
  } finally { fixture.cleanup(); }
});

const wizardScenarios = [
  { config: 'embedded', saved: '', timedOut: false }, { config: 'embedded', saved: '', timedOut: true },
  { config: 'sidecar', saved: '', timedOut: false }, { config: 'sidecar', saved: '', timedOut: true },
  { config: 'no', saved: '', timedOut: false }, { config: 'no', saved: '', timedOut: true },
  { config: 'sidecar', saved: 'lan', timedOut: false }, { config: 'sidecar', saved: 'remote', timedOut: false },
  { config: 'sidecar', saved: 'lan', timedOut: true }, { config: 'sidecar', saved: 'remote', timedOut: true },
];
for (const { config, saved, timedOut } of wizardScenarios) {
  test(`gateway wizard defaults with ${config} config, ${saved || 'no'} saved mode and ${timedOut ? 'a timeout' : 'a completed preflight'}`, { skip: !windows }, async () => {
    const fixture = setupFixture();
    try {
      const sidecar = join(fixture.root, 'setup-exe');
      mkdirSync(sidecar);
      for (const name of ['Install-OEPDesktop.ps1', 'OEP-Maintenance.ps1', 'Get-OEPDesktopGatewayChoice.ps1']) {
        copyFileSync(resolve('scripts/windows', name), join(fixture.root, name));
      }
      if (config !== 'no') writeFileSync(join(config === 'sidecar' ? sidecar : fixture.root, 'oep-gateway.json'),
        JSON.stringify({ ...companyConfig, mode: timedOut ? 'lan' : undefined }));
      const script = join(fixture.root, gatewayChoiceScript);
      const args = ['-SetupDirectory', sidecar, ...(config === 'embedded' ? ['-EmbeddedGatewayConfig'] : [])];
      Object.assign(fixture.env, { OEP_LITELLM_BASE_URL: saved === 'remote' ? 'https://saved-gateway.example.invalid/v1' : '' });
      if (saved) writeFileSync(join(fixture.install, 'current.json'), '{"version":"0.9.0"}');
      if (saved === 'lan') {
        const home = join(fixture.root, 'oep-gateway');
        mkdirSync(join(home, 'runtime'), { recursive: true });
        writeFileSync(join(home, 'runtime', 'runtime.json'), '{}');
        writeFileSync(join(home, 'gateway.json'), '{"allow_lan":true}');
      }

      // Apply the native wizard's timeout contract independently of the worker's eventual selection.
      const nsis = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
      const partial = /Function UsePartialGatewayChoice\s+([\s\S]*?)FunctionEnd/.exec(nsis)![1];
      assert.match(nsis, /gateway-choice\.txt"[\s\S]*?FileRead \$0 \$2[\s\S]*?\$GatewayChoiceTouched != 1[\s\S]*?StrCpy \$GatewayMode \$2/);
      if (timedOut) {
        const worker = join(fixture.root, 'Get-OEPDesktopGatewayChoice.ps1');
        const checkpoint = saved ? "    $existing = Invoke-PreflightPhase 'loopback-health'" : '    $current = Invoke-PreflightPhase';
        assert.ok(readFileSync(worker, 'utf8').includes(checkpoint));
        const paused = join(fixture.root, 'fixture-paused');
        const source = readFileSync(worker, 'utf8').replace(checkpoint,
          '    [IO.File]::WriteAllText((Join-Path $PSScriptRoot "fixture-paused"), "")\n    Start-Sleep -Seconds 60\n' + checkpoint);
        writeFileSync(worker, source);
        const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
          '-Log', fixture.log, '-DataRoot', fixture.data, ...args],
        { env: fixture.env, stdio: 'ignore', windowsHide: true });
        const exited = once(child, 'exit');
        try {
          const deadline = performance.now() + 10_000;
          while (!existsSync(paused)) {
            assert.equal(child.exitCode, null, 'the worker exited before the simulated timeout');
            assert.ok(performance.now() < deadline, 'the worker never reached the simulated timeout');
            await pause(25);
          }
        } finally {
          if (child.exitCode === null) child.kill();
          await exited;
        }
        assert.ok(!existsSync(join(fixture.root, 'gateway-choice.txt')));
        const defaultFile = join(fixture.root, 'gateway-default-mode.txt');
        if (saved) assert.equal(readFileSync(defaultFile, 'utf8'), saved);
        else assert.ok(!existsSync(defaultFile));
        assert.match(partial, /\$GatewayChoiceTouched == 1\s+Return/);
        assert.match(partial, /gateway-company-mode\.txt[\s\S]*?gateway-default-mode\.txt[\s\S]*?\$1 == "lan"[\s\S]*?\$1 == "remote"/);
        const company = join(fixture.root, 'gateway-company-mode.txt');
        if (config !== 'no') assert.equal(readFileSync(company, 'utf8'), 'lan');
        else assert.ok(!existsSync(company));
        assert.doesNotMatch(partial, /gateway-choice\.txt|COMPANY_GATEWAY_CONFIG/);
      } else {
        fixture.run(args, 0, script);
        assert.equal(readFileSync(join(fixture.root, 'gateway-choice.txt'), 'utf8').split(/\r?\n/)[0], saved || 'local');
        assert.equal(readFileSync(join(fixture.root, 'gateway-default-mode.txt'), 'utf8'), saved || 'local');
      }
    } finally { fixture.cleanup(); }
  });
}

test('a failed saved-address lookup does not report LAN before remote precedence is known', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const home = join(fixture.root, 'oep-gateway');
    mkdirSync(join(home, 'runtime'), { recursive: true });
    writeFileSync(join(home, 'runtime', 'runtime.json'), '{}');
    writeFileSync(join(home, 'gateway.json'), '{"allow_lan":true}');
    const remote = 'https://remote.example.invalid/v1';
    Object.assign(fixture.env, { OEP_LITELLM_BASE_URL: remote });
    const worker = join(fixture.root, gatewayChoiceScript);
    copyFileSync(resolve('scripts/windows/OEP-Maintenance.ps1'), join(fixture.root, 'OEP-Maintenance.ps1'));
    const original = readFileSync(resolve('scripts/windows', gatewayChoiceScript), 'utf8');
    const lookup = '        $address = ConvertTo-PreflightGatewayUri (Read-PreflightGatewayAddress)';
    assert.ok(original.includes(lookup));
    writeFileSync(worker, original.replace(lookup, "        throw 'Synthetic saved-address failure'"));
    fixture.run(['-SetupDirectory', fixture.root], 1, worker);
    assert.ok(!existsSync(join(fixture.root, 'gateway-default-mode.txt')));
    writeFileSync(worker, original);
    fixture.run(['-SetupDirectory', fixture.root], 0, worker);
    assert.equal(readFileSync(join(fixture.root, 'gateway-default-mode.txt'), 'utf8'), 'remote');
  } finally { fixture.cleanup(); }
});

test('gateway preflight shows the choices without advancing and the Install action is required', () => {
  const nsis = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
  const functionBody = (name: string) => nsis.match(new RegExp('^Function ' + name + '\\r?\\n([\\s\\S]*?)^FunctionEnd$', 'm'))![1];
  const progressPage = functionBody('ShowGatewayPreflight');
  assert.match(progressPage, /Call InitialGatewayChoice[\s\S]+?Call ShowGatewayChoices[\s\S]+?NSD_CreateTimer\} PollGatewayPreflight 100[\s\S]+?nsDialogs::Show/);
  const start = functionBody('StartGatewayPreflight');
  assert.match(start, /-File "\$PLUGINSDIR\\Get-OEPDesktopGatewayChoice\.ps1"/);
  assert.doesNotMatch(start, /Call PrepareSetup|Install-OEPDesktop\.ps1/);
  assert.match(start, /CreateProcessW/);
  assert.match(functionBody('PollGatewayPreflight'), /WaitForSingleObject\(p \$PreflightProcess, i 0\)/);
  assert.match(functionBody('PollGatewayPreflight'), /Call UsePartialGatewayChoice[\s\S]*Call FinishGatewayPreflight/);
  assert.match(functionBody('FinishGatewayPreflight'), /\$GatewayChoiceTouched != 1\s+Call DisplayGatewaySelection/);
  assert.match(functionBody('TouchGatewayChoice'), /StrCpy \$GatewayChoiceTouched 1\s+Call SaveGatewayChoice/);
  assert.match(functionBody('ShowGatewayChoices'), /Call FocusGatewaySelection[\s\S]+?NSD_OnClick\} \$GatewayLocalRadio TouchGatewayChoice/);
  for (const radio of ['Local', 'Lan', 'Remote']) {
    assert.ok(functionBody('ShowGatewayChoices').includes('${NSD_OnClick} $Gateway' + radio + 'Radio TouchGatewayChoice'));
  }
  const observe = functionBody('ObserveGatewayPreflightPhase');
  assert.match(observe, /FileExists\} "\$PLUGINSDIR\\gateway-phase-company-config"/);
  assert.doesNotMatch(observe, /FileOpen|FileRead/);
  assert.doesNotMatch(functionBody('PollGatewayPreflight'), /NotifyOuterNext|PostMessageW|InstallConfirmed/);
  assert.match(functionBody('LogGatewayPreflight'), /last phase: \$PreflightPhase/);
  assert.match(nsis, /!define MUI_CUSTOMFUNCTION_ABORT CancelGatewayPreflight/);
  assert.match(functionBody('CancelGatewayPreflight'), /TerminateProcess\(p \$PreflightProcess/);
  assert.doesNotMatch([progressPage, start, ...['PollGatewayPreflight', 'PrepareSetup', 'ShowGatewayChoices'].map(functionBody)].join('\n'),
    /-Source|SetupRelease|release\.zip|ExtractSetupArchive|CheckInstalled|nsExec::|ExecWait/);
  assert.match(progressPage, /GetDlgItem \$0 \$HWNDPARENT 1\s+EnableWindow \$0 0/);
  assert.match(functionBody('ShowGatewayChoices'), /NSD_OnClick\} \$GatewayInstallButton ClickGatewayInstall/);
  assert.match(functionBody('ShowGatewayChoices'), /NSD_CreateLabel\} [^\n]+"\$\(GatewayInstallHint\)"/);
  assert.match(functionBody('ShowGatewayChoices'), /NSD_CreateLabel\} [^\n]+"\$\(GatewayLocalDetail\)"/);
  assert.doesNotMatch(functionBody('ShowGatewayChoices'), /GatewayLocalInfo|FirewallRemovalText/);
  assert.match(functionBody('ClickGatewayInstall'), /GetKeyState\(i 0x0D\)[\s\S]+?GetFocus\(\)[\s\S]+?\$1 != \$GatewayInstallButton\s+Return[\s\S]+?InstallConfirmed 1[\s\S]+?NotifyOuterNext/);
  assert.doesNotMatch(functionBody('ClickGatewayInstall'), /StrCpy \$GatewayChoiceTouched/);
  assert.match(nsis, /\$\{ElseIf\} \$GatewayChoiceTouched == 1\s+\$\{OrIf\} \$GatewayDefaultKnown == 1\s+StrCpy \$1 "\$1 -GatewayMode \$GatewayMode"/);
  assert.match(functionBody('ConfirmGatewayInstall'), /\$InstallConfirmed != 1\s+Abort/);
  assert.match(nsis, /Section "-Install"\s+\$\{IfNot\} \$\{Silent\}\s+\$\{AndIf\} \$InstallConfirmed != 1\s+Call FailSetup/);
  assert.match(nsis, /Section "-Install"[\s\S]+?Call ExtractSetupArchive[\s\S]+?nsExec::ExecToLog .+SetupRelease/);
  assert.match(nsis, /nsExec::ExecToLog '\$\{SetupPowerShell\} \$1 \$Repair -NativeWizard \$\{SetupRelease\}/);
  assert.doesNotMatch(nsis, /nsExec::ExecToLog .*-(GatewayPortFile|GatewayFirewallPendingFile|SetupFailureFile)/);
  assert.match(nsis, /\$\{If\} \$\{Silent\}\s+Call CheckInstalled/);
  assert.equal([...nsis.matchAll(/Call ExtractSetupArchive/g)].length, 1);
  assert.match(functionBody('SetupLogPath'), /\$\{If\} \$LogPath == ""[\s\S]+?OEP-setup-\$\{VERSION\}-\$0\.log/);
  assert.doesNotMatch(nsis, /Delete "\$LogPath"/);
});

test('preflight moves radio focus with its selection without counting the focus notification as a choice', () => {
  const nsis = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
  const body = (name: string) => nsis.match(new RegExp('^Function ' + name + '\\r?\\n([\\s\\S]*?)^FunctionEnd$', 'm'))![1];
  assert.match(body('DisplayGatewaySelection'), /GetFocus\(\)[\s\S]+?\$0 == \$GatewayRemoteRadio\s+Call FocusGatewaySelection/);
  const focus = body('FocusGatewaySelection');
  for (const option of ['Local', 'Lan', 'Remote']) assert.ok(focus.includes('StrCpy $0 $Gateway' + option + 'Radio'));
  assert.match(focus, /StrCpy \$GatewayChangingFocus 1[\s\S]+?SetFocus\(p r0\)[\s\S]+?StrCpy \$GatewayChangingFocus 0/);
  assert.match(body('TouchGatewayChoice'), /\$GatewayChangingFocus == 1\s+Return[\s\S]+?StrCpy \$GatewayChoiceTouched 1/);
});

test('Install ignores input queued before the Gateway page could respond and the log names how the page was left', () => {
  const nsis = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
  const body = (name: string) => nsis.match(new RegExp('^Function ' + name + '\\r?\\n([\\s\\S]*?)^FunctionEnd$', 'm'))![1];
  assert.match(body('ShowGatewayPreflight'), /GetTickCount\(\) i \.s'\s+Pop \$GatewayInputReady\s+nsDialogs::Show/);
  assert.match(body('PollGatewayPreflight'), /Call StartGatewayPreflight[\s\S]+?GetTickCount\(\) i \.s'\s+Pop \$GatewayInputReady\s+Return/);
  const click = body('ClickGatewayInstall');
  assert.match(click, /^\s+Pop \$0\s+(;[^\n]*\s+)+System::Call 'user32::GetMessageTime\(\) i \.r2'\s+IntOp \$2 \$GatewayInputReady - \$2\s+\$\{If\} \$2 > 0[\s\S]+?Call LogGatewayPage\s+Return/);
  assert.ok(click.indexOf('GetMessageTime') < click.indexOf('InstallConfirmed'));
  assert.match(click, /StrCpy \$InstallConfirmed 1[\s\S]+?left by Install[\s\S]+?Call LogGatewayPage[\s\S]+?Call CancelGatewayPreflight/);
  assert.match(body('LeaveGatewayPage'), /"left by Back"\s+Call LogGatewayPage/);
});

// The NSIS 3.11 archive that build:desktop caches. The native wizard test needs it and is skipped without it.
const nsisArchive = (() => {
  const pin = JSON.parse(readFileSync('config/runtime.pin.json', 'utf8')).nsis as { version: string; sha256: string };
  const path = join(process.env.OEP_RELEASE_CACHE || resolve('dist/.cache'), pin.sha256);
  return existsSync(path) && sha256(readFileSync(path)) === pin.sha256 ? { path, version: pin.version } : undefined;
})();

test('the native Gateway page waits for Install when a click was queued while it was starting the worker',
  { skip: !windows ? 'Windows only' : !nsisArchive ? 'NSIS archive not in the release cache (run build:desktop once or set OEP_RELEASE_CACHE)' : false,
    timeout: 120_000 }, async () => {
    const base = requireTestDataDir();
    mkdirSync(base, { recursive: true });
    const root = mkdtempSync(join(base, 'wizard-'));
    try {
      for (const [name, bytes] of Object.entries(unzipSync(readFileSync(nsisArchive!.path)))) {
        if (name.endsWith('/')) continue;
        mkdirSync(dirname(join(root, 'nsis', name)), { recursive: true });
        writeFileSync(join(root, 'nsis', name), bytes);
      }
      const nsisRoot = join(root, 'nsis', 'nsis-' + nsisArchive!.version);
      writeFileSync(join(root, 'payload.zip'), zipSync({ 'payload.txt': new TextEncoder().encode('synthetic') }));
      let script = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
      const section = 'Section "-Install"\n';
      const prepared = '  StrCpy $0 "worker files prepared"\n';
      assert.ok(script.includes(section) && script.includes(prepared));
      // The wizard stops where installation would begin and records whether Install confirmed it.
      // A two-second pause stands in for the slow worker preparation measured on the company PC.
      script = script.replace(section, section + '  FileOpen $9 "$EXEDIR\\left-page.txt" w\n  FileWrite $9 "confirmed=$InstallConfirmed"\n  FileClose $9\n  Quit\n')
        .replace(prepared, '  Sleep 2000\n' + prepared);
      writeFileSync(join(root, 'wizard.nsi'), script);
      const compiled = spawnSync(join(nsisRoot, 'makensis.exe'), ['-V1', '-INPUTCHARSET', 'UTF8', '-DVERSION=0.0.0',
        '-DPAYLOAD=' + join(root, 'payload.zip'), '-DPAYLOAD_SHA256=0', '-DMANIFEST_SHA256=0', '-DWINDOWS_SCRIPTS=' + resolve('scripts/windows'),
        '-DOUTFILE=' + join(root, 'wizard-test.exe'), '-DICON=' + join(nsisRoot, 'Contrib/Graphics/Icons/modern-install.ico'), join(root, 'wizard.nsi')],
      { encoding: 'utf8', timeout: 60_000, windowsHide: true });
      assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
      for (const folder of ['local', 'data', 'temp']) mkdirSync(join(root, folder));
      const driver = join(root, 'drive.ps1');
      writeFileSync(driver, String.raw`param([string]$Exe, [string]$Temp)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Wizard {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
}
'@
function Wait-Until([scriptblock]$Condition, [string]$What) {
  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  while (-not (& $Condition)) { if ([DateTime]::UtcNow -gt $deadline) { throw "timed out waiting for $What" }; Start-Sleep -Milliseconds 50 }
}
function Get-SetupLog { (Get-ChildItem $Temp -Filter 'OEP-setup-*.log' | ForEach-Object { [IO.File]::ReadAllText($_.FullName) }) -join '' }
function Find-InstallButton {
  $page = [IntPtr]::Zero
  while (($page = [Wizard]::FindWindowEx($script:window, $page, '#32770', [NullString]::Value)) -ne [IntPtr]::Zero) {
    $button = [IntPtr]::Zero
    while (($button = [Wizard]::FindWindowEx($page, $button, 'Button', [NullString]::Value)) -ne [IntPtr]::Zero) {
      # BS_PUSHBUTTON or BS_DEFPUSHBUTTON; the Gateway choices are radio buttons.
      if (([Wizard]::GetWindowLong($button, -16) -band 0xF) -le 1) { return $button }
    }
  }
  [IntPtr]::Zero
}
function Send-Click([IntPtr]$Button) {
  [void][Wizard]::PostMessage($Button, 0x201, [IntPtr]1, [IntPtr]0x00050005)
  [void][Wizard]::PostMessage($Button, 0x202, [IntPtr]0, [IntPtr]0x00050005)
}
$process = Start-Process $Exe -PassThru
$marker = Join-Path (Split-Path $Exe) 'left-page.txt'
try {
  Wait-Until { $process.Refresh(); $process.MainWindowHandle -ne 0 } 'the wizard window'
  $script:window = $process.MainWindowHandle
  $next = [Wizard]::GetDlgItem($script:window, 1)
  foreach ($page in 'welcome', 'components') {
    Wait-Until { [Wizard]::IsWindowEnabled($next) } "Next on the $page page"
    [void][Wizard]::PostMessage($script:window, 0x408, [IntPtr]1, [IntPtr]0)
    Start-Sleep -Milliseconds 300
  }
  Wait-Until { (Get-SetupLog) -match 'gateway setup page: choices displayed' } 'the Gateway choices'
  $install = Find-InstallButton
  if ($install -eq [IntPtr]::Zero) { throw 'Install button not found' }
  # The page is now busy starting the worker. This click waits in the queue until it is done.
  Send-Click $install
  Wait-Until { (Get-SetupLog) -match 'gateway setup page: worker launched' } 'the worker'
  Start-Sleep -Milliseconds 1500
  $early = [pscustomobject]@{ left = (Test-Path $marker) -or $process.HasExited; log = Get-SetupLog }
  Send-Click $install
  Wait-Until { Test-Path $marker } 'the page to be left by Install'
  Start-Sleep -Milliseconds 300
  [pscustomobject]@{ early = $early; marker = [IO.File]::ReadAllText($marker); log = Get-SetupLog } | ConvertTo-Json -Depth 3 -Compress
} finally {
  if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force }
}
`);
      const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: join(root, 'local'), OEP_DATA_DIR: join(root, 'data'), TEMP: join(root, 'temp'), TMP: join(root, 'temp') };
      delete env.ELECTRON_RUN_AS_NODE;
      const driven = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', driver,
        '-Exe', join(root, 'wizard-test.exe'), '-Temp', join(root, 'temp')], { encoding: 'utf8', timeout: 90_000, env, windowsHide: true });
      const result = JSON.parse(driven.stdout.trim()) as { early: { left: boolean; log: string }; marker: string; log: string };
      assert.equal(result.early.left, false, result.early.log);
      assert.match(result.early.log, /gateway setup page: worker launched after \d+ ms\r?\ngateway setup page: ignored an Install activation queued \d+ ms before the page accepted input/);
      assert.doesNotMatch(result.early.log, /cancelled|left by/);
      assert.equal(result.marker.trim(), 'confirmed=1');
      assert.match(result.log, /gateway setup page: left by Install \(click or Space\) after \d+ ms/);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    }
  });

test('an elevated wizard warns before installing, Cancel is the default and ends setup, and a silent install only logs it',
  { skip: !windows ? 'Windows only' : !nsisArchive ? 'NSIS archive not in the release cache (run build:desktop once or set OEP_RELEASE_CACHE)' : false,
    timeout: 180_000 }, async () => {
    const base = requireTestDataDir();
    mkdirSync(base, { recursive: true });
    const root = mkdtempSync(join(base, 'elevated-'));
    try {
      for (const [name, bytes] of Object.entries(unzipSync(readFileSync(nsisArchive!.path)))) {
        if (name.endsWith('/')) continue;
        mkdirSync(dirname(join(root, 'nsis', name)), { recursive: true });
        writeFileSync(join(root, 'nsis', name), bytes);
      }
      const nsisRoot = join(root, 'nsis', 'nsis-' + nsisArchive!.version);
      writeFileSync(join(root, 'payload.zip'), zipSync({ 'payload.txt': new TextEncoder().encode('synthetic') }));
      let script = readFileSync(resolve('scripts/release/desktop-installer.nsi'), 'utf8');
      const section = 'Section "-Install"\n';
      const check = 'Function CheckElevation\n  StrCpy $Elevated 0\n';
      assert.ok(script.includes(section) && script.includes(check));
      // The token check is stubbed as elevated. Installation stops where it would begin and leaves a marker.
      script = script.replace(check, 'Function CheckElevation\n  StrCpy $Elevated 1\n  Return\n')
        .replace(section, section + '  FileOpen $9 "$EXEDIR\\install-started.txt" w\n  FileClose $9\n  Quit\n');
      writeFileSync(join(root, 'elevated.nsi'), script);
      const compiled = spawnSync(join(nsisRoot, 'makensis.exe'), ['-V1', '-INPUTCHARSET', 'UTF8', '-DVERSION=0.0.0',
        '-DPAYLOAD=' + join(root, 'payload.zip'), '-DPAYLOAD_SHA256=0', '-DMANIFEST_SHA256=0', '-DWINDOWS_SCRIPTS=' + resolve('scripts/windows'),
        '-DOUTFILE=' + join(root, 'elevated-test.exe'), '-DICON=' + join(nsisRoot, 'Contrib/Graphics/Icons/modern-install.ico'), join(root, 'elevated.nsi')],
      { encoding: 'utf8', timeout: 60_000, windowsHide: true });
      assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
      for (const folder of ['local', 'data', 'temp']) mkdirSync(join(root, folder));
      const driver = join(root, 'drive.ps1');
      writeFileSync(driver, String.raw`param([string]$Exe, [string]$Temp, [ValidateSet('enter','ok','silent')][string]$Answer)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Warning {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
}
'@
function Wait-Until([scriptblock]$Condition, [string]$What) {
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while (-not (& $Condition)) { if ([DateTime]::UtcNow -gt $deadline) { throw "timed out waiting for $What" }; Start-Sleep -Milliseconds 50 }
}
function Get-SetupLog { (Get-ChildItem $Temp -Filter 'OEP-setup-*.log' | ForEach-Object { [IO.File]::ReadAllText($_.FullName) }) -join '' }
$marker = Join-Path (Split-Path $Exe) 'install-started.txt'
if ($Answer -eq 'silent') {
  $process = Start-Process $Exe -ArgumentList '/S' -PassThru
  Wait-Until { $process.HasExited } 'the silent installer'
  return [pscustomobject]@{ exit = $process.ExitCode; started = (Test-Path $marker); log = Get-SetupLog } | ConvertTo-Json -Compress
}
$process = Start-Process $Exe -PassThru
try {
  Wait-Until { $process.Refresh(); $process.MainWindowHandle -ne 0 } 'the warning'
  $box = $process.MainWindowHandle
  $class = [Text.StringBuilder]::new(64)
  [void][Warning]::GetClassName($box, $class, 64)
  # DM_GETDEFID: the high word is DC_HASDEFID, the low word the default button.
  $default = [int64][Warning]::SendMessage($box, 0x400, [IntPtr]::Zero, [IntPtr]::Zero) -band 0xFFFF
  if ($Answer -eq 'enter') {
    # Enter chooses the default button.
    [void][Warning]::PostMessage($box, 0x100, [IntPtr]0x0D, [IntPtr]0x001C0001)
    [void][Warning]::PostMessage($box, 0x101, [IntPtr]0x0D, [IntPtr]0xC01C0001)
    Wait-Until { $process.HasExited } 'setup to end'
    $exit = $process.ExitCode
  } else {
    [void][Warning]::PostMessage($box, 0x111, [IntPtr]1, [IntPtr]::Zero)
    Wait-Until { (Get-SetupLog) -match 'chose to continue' } 'the choice to continue'
    $exit = $null
  }
  [pscustomobject]@{ class = $class.ToString(); default = $default; exit = $exit; started = (Test-Path $marker); log = Get-SetupLog } | ConvertTo-Json -Compress
} finally {
  if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force }
}
`);
      const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: join(root, 'local'), OEP_DATA_DIR: join(root, 'data'), TEMP: join(root, 'temp'), TMP: join(root, 'temp') };
      delete env.ELECTRON_RUN_AS_NODE;
      const drive = async (answer: string) => {
        rmSync(join(root, 'temp'), { recursive: true, force: true });
        mkdirSync(join(root, 'temp'));
        const driven = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', driver,
          '-Exe', join(root, 'elevated-test.exe'), '-Temp', join(root, 'temp'), '-Answer', answer], { encoding: 'utf8', timeout: 90_000, env, windowsHide: true });
        return JSON.parse(driven.stdout.trim()) as { class?: string; default?: number; exit: number | null; started: boolean; log: string };
      };
      const cancelled = await drive('enter');
      assert.equal(cancelled.class, '#32770');
      assert.equal(cancelled.default, 2, 'Cancel (IDCANCEL) is the default button');
      assert.equal(cancelled.exit, 2);
      assert.equal(cancelled.started, false);
      assert.match(cancelled.log, /setup is running elevated \(as administrator\); the person cancelled setup at the warning/);
      const continued = await drive('ok');
      assert.equal(continued.started, false, 'OK continues to the wizard pages');
      assert.match(continued.log, /the person chose to continue at the warning/);
      const silent = await drive('silent');
      assert.equal(silent.started, true, silent.log);
      assert.match(silent.log, /warning: setup is running elevated \(as administrator\)\. OEP only needs normal user rights\./);
      assert.doesNotMatch(silent.log, /cancelled|chose to continue/);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    }
  });

test('the installer progress range for staging advances from inventory through copying and verification', () => {
  const script = readFileSync(setup, 'utf8');
  const phases = new Map([...script.matchAll(/^\s*'([a-z-]+)'\s*=\s*@\(\d+, (\d+), (\d+),/gm)]
    .map(([, name, start, end]) => [name, [Number(start), Number(end)]] as const));
  for (const steps of [
    ['inventory', 'prepare-copy', 'stage', 'copy', 'staged', 'publish'],
    ['inventory', 'stage', 'copy', 'staged', 'app-stopped', 'installed', 'backup', 'publish'],
    ['inventory', 'app-stopped', 'repair-check', 'repair-copy', 'backup', 'repair-apply'],
  ]) {
    let previous = 0;
    for (const name of steps) {
      const [start, end] = phases.get(name)!;
      assert.ok(start >= previous && end >= start, name);
      previous = end;
    }
  }
  assert.ok(phases.get('copy')![0] > phases.get('inventory')![1]);
});

test('gateway preflight reads only local configuration and logs its phases without opening the package',
  { skip: !windows, timeout: 30_000 }, async () => {
    const fixture = setupFixture();
    const script = join(fixture.root, gatewayChoiceScript);
    const state = join(fixture.root, 'gateway-choice.txt');
    const home = join(fixture.root, 'oep-gateway');
    const contents = () => readFileSync(state, 'utf8').trim().split(/\r?\n/);
    const healthServer = createServer((request, response) =>
      response.writeHead(request.url === '/health/liveliness' ? 200 : 404).end());
    try {
      for (const name of ['Install-OEPDesktop.ps1', 'OEP-Maintenance.ps1', 'Get-OEPDesktopGatewayChoice.ps1']) {
        copyFileSync(resolve('scripts/windows', name), join(fixture.root, name));
      }
      writeFileSync(join(fixture.root, 'release.zip'), 'invalid synthetic package');
      const digest = sha256(Buffer.from('synthetic gateway preflight manifest'));
      const runPreflight = async (address = '') => {
        await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-File', script,
          '-Log', fixture.log, '-DataRoot', fixture.data, '-SetupDirectory', fixture.root],
        { env: { ...fixture.env, OEP_LITELLM_BASE_URL: address }, timeout: 8_000 });
      };
      await runPreflight();
      assert.deepEqual(contents(), ['local', 'local', 'new']);
      const remote = 'https://preflight-fixture.example.invalid/v1';
      await runPreflight(remote);
      assert.deepEqual(contents(), ['remote', 'local', 'remote']);
      mkdirSync(join(home, 'runtime'), { recursive: true });
      writeFileSync(join(home, 'runtime', 'runtime.json'), '{}');
      writeFileSync(join(home, 'gateway.json'), JSON.stringify({ port: 4100, allow_lan: true }));
      await runPreflight('http://127.0.0.1:4100/v1');
      assert.deepEqual(contents(), ['lan', 'local', 'new']);
      await runPreflight('http://127.0.0.1:4101/v1');
      assert.deepEqual(contents(), ['lan', 'local', 'existing']);

      await new Promise<void>(resolve => healthServer.listen(0, '127.0.0.1', resolve));
      const listener = healthServer.address();
      assert.ok(listener && typeof listener !== 'string');
      const aep = join(fixture.root, 'AgenticEngineeringPlatform', 'gateway');
      mkdirSync(aep, { recursive: true });
      writeFileSync(join(aep, 'gateway.json'), JSON.stringify({ port: listener.port }));
      writeFileSync(join(aep, 'gateway.env'), '');
      await runPreflight();
      assert.deepEqual(contents(), ['lan', 'local', 'existing']);
      const log = readFileSync(fixture.log, 'utf8');
      for (const phase of ['company-config', 'saved-address', 'builtin-settings', 'loopback-health', 'write-choice']) {
        for (const event of ['start', 'end: \\d+ ms']) {
          assert.equal([...log.matchAll(new RegExp('gateway preflight ' + phase + ' ' + event, 'g'))].length, 5);
        }
      }
      assert.match(log, /gateway preflight loopback-probe start/);
      assert.match(log, /gateway preflight loopback-probe end: \d+ ms/);
      assert.ok(!log.includes(remote));
      assert.doesNotMatch(log, /package (verify|extract):/);
      assert.ok(!existsSync(join(fixture.root, 'payload')));

      fixture.run(['-Source', join(fixture.root, 'release.zip'), '-PackageSha256', digest,
        '-ExtractTo', join(fixture.root, 'extract')], 1);
      const combinedLog = readFileSync(fixture.log, 'utf8');
      assert.ok(combinedLog.startsWith(log));
      assert.match(combinedLog.slice(log.length), /OEP desktop setup/);

      rmSync(state);
      writeFileSync(join(fixture.install, 'current.json'), 'invalid pointer deliberately ignored by preflight');
      await runPreflight();
      assert.deepEqual(contents(), ['lan', 'local', 'existing']);
    } finally {
      healthServer.close();
      fixture.cleanup();
    }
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
    const filename = 'data.txt';
    const unicodeFilename = '資料/é/model.txt';
    const files = [filename, unicodeFilename].map(path => ({ path, size: contents.length, sha256: sha256(contents) }));
    const manifest = { format: 1, platform: 'windows-x64', variant: 'desktop', version: '7.8.9',
      files };
    const zip = Buffer.from(zipSync({ [filename]: contents, [unicodeFilename]: contents,
      'config/release.manifest.json': Buffer.from(JSON.stringify(manifest)) }, { level: 0 }));
    const corrupt = Buffer.from(zip);
    const dataOffset = corrupt.indexOf(contents);
    assert.ok(dataOffset >= 0);
    corrupt[dataOffset] ^= 1;
    const pluginDir = join(fixture.root, 'fake NSIS 目錄');
    mkdirSync(pluginDir);
    writeFileSync(join(pluginDir, 'System.dll'), 'synthetic native plugin');
    const source = join(pluginDir, 'release.zip');
    const output = join(pluginDir, 'out');
    writeFileSync(source, corrupt);
    const args = ['-Source', source, '-ExtractTo', output, '-PackageSha256'];
    fixture.run([...args, sha256(zip)], 1);
    assert.match(readFileSync(fixture.log, 'utf8'), /ZIP 的 SHA-256/);
    assert.ok(!existsSync(output));
    fixture.run([...args.slice(0, 3), join(pluginDir, 'bad-crc'), '-PackageSha256', sha256(corrupt)], 1, setup, pluginDir);
    const failure = readFileSync(fixture.log, 'utf8');
    assert.match(failure, /tar: exit code [1-9]\d* \| stderr: .*(?:CRC|checksum)/i);
    assert.match(failure, /extract: using \.NET ZIP extraction/);
    assert.match(failure, /extract: failed: .*CRC mismatch/);
    assert.doesNotMatch(failure, /CRC helper unavailable/);
    writeFileSync(source, zip);
    fixture.run([...args, sha256(zip)], 0, setup, pluginDir);
    assert.deepEqual(readFileSync(join(output, filename)), contents);
    assert.deepEqual(readFileSync(join(output, unicodeFilename)), contents);
  } finally { fixture.cleanup(); }
});

test('an upgrade stages the incoming release while OEP is still available', () => {
  const source = readFileSync('scripts/windows/Upgrade-OEP.ps1', 'utf8');
  assert.match(source, /ShouldProcess\(\$target[\s\S]+Prepare-StagedReleaseOEP \$release \$stage[\s\S]+Stop-UpgradeLauncher \$InstallRoot \$current/);
  assert.match(source, /Stop-UpgradeLauncher \$InstallRoot \$current[\s\S]+New-Backup \$DataRoot[\s\S]+Write-OEP \$journalPath \$journal[\s\S]+Publish-StagedReleaseOEP \$release \$target \$stage/);
});

test('setup displays bilingual sign-in recovery for the pending stage and only accepts fixed diagnostic codes', () => {
  const nsis = readFileSync('scripts/release/desktop-installer.nsi', 'utf8');
  const bootstrap = readFileSync(setup, 'utf8');
  assert.match(nsis, /GatewaySignInFailed \$\{LANG_TRADCHINESE\}.*尚未登入.*模型提供者.*登入並啟動/);
  assert.match(nsis, /GatewaySignInFailed \$\{LANG_ENGLISH\}.*not signed in.*LLM Provider.*Sign in and start/);
  assert.match(nsis, /\$\{Case\} "sign-in-failed"\s+StrCpy \$1 "\$\(GatewaySignInFailed\)"/);
  assert.match(nsis, /GatewaySignInNoTicket \$\{LANG_TRADCHINESE\}.*VPN.*Win\+L.*登入並啟動/);
  assert.match(nsis, /GatewaySignInNoTicket \$\{LANG_ENGLISH\}.*VPN.*Win\+L.*Sign in and start/);
  assert.match(nsis, /\$\{Case\} "sign-in-no-ticket"\s+StrCpy \$1 "\$\(GatewaySignInNoTicket\)"/);
  assert.match(bootstrap, /-cmatch '\^gateway-step [^\r\n]*\bkerberos_rejected\b[^\r\n]*\$'/);
  assert.doesNotMatch(bootstrap, /\$result -cin @\('builtin-sign-in-pending', 'sign-in-pending'\)/);
});

test('ZIP fallback replaces partial tar output with files beyond the legacy Windows path limit', { skip: !windows }, () => {
  const fixture = setupFixture();
  try {
    const source = join(fixture.root, 'fallback.zip');
    const output = join(fixture.root, 'fallback');
    const deep = Array.from({ length: 5 }, (_, index) => `${index}-${'p'.repeat(54)}`).join('/');
    const files = Object.fromEntries(Array.from({ length: 130 }, (_, index) => [`${deep}/資料-${index}.txt`, Buffer.from(`${index}`)]));
    const zip = zipSync(files);
    writeFileSync(source, zip);
    const script = join(fixture.root, 'force-fallback.ps1');
    writeFileSync(script, String.raw`
param($Maintenance, $Archive, $Destination, $Hash, $Deep)
. $Maintenance
function Invoke-ReleaseTarOEP($Tar, $Archive, $Destination) {
    $leftover = '\\?\' + [IO.Path]::Combine($Destination, $Deep.Replace('/', '\'))
    [void][IO.Directory]::CreateDirectory($leftover)
    [IO.File]::WriteAllText([IO.Path]::Combine($leftover, 'stale.txt'), 'partial tar output')
    return $false
}
Expand-Release $Archive $Destination $Hash
`);
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
      resolve('scripts/windows/OEP-Maintenance.ps1'), source, output, sha256(zip), deep], {
      encoding: 'utf8', env: fixture.env, timeout: 30_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /using \.NET ZIP extraction/);
    assert.doesNotMatch(result.stdout, /CRC helper unavailable/);
    assert.ok(!existsSync(join(output, deep, 'stale.txt')));
    for (const [name, contents] of Object.entries(files)) assert.deepEqual(readFileSync(join(output, name)), contents);
  } finally { fixture.cleanup(); }
});

// Lists the files already in an installed version folder in its release manifest and returns the manifest's SHA-256.
function installedManifest(folder: string, version: string) {
  mkdirSync(join(folder, 'config'), { recursive: true });
  writeFileSync(join(folder, 'data.txt'), 'synthetic release ' + version);
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name)).map((path) => {
      const bytes = readFileSync(path);
      return { path: relative(folder, path).replaceAll('\\', '/'), size: bytes.length, sha256: sha256(bytes) };
    });
  const manifest = Buffer.from(JSON.stringify({ format: 1, platform: 'windows-x64', variant: 'desktop', version, files }));
  writeFileSync(join(folder, 'config/release.manifest.json'), manifest);
  return sha256(manifest);
}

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
      writeFileSync(join(scripts, 'Start-OEP.ps1'), [
        'param([string]$DataRoot)',
        '[IO.File]::WriteAllText((Join-Path $DataRoot started), $PWD.Path)',
        '$deadline = [DateTime]::UtcNow.AddSeconds(20)',
        'while (!(Test-Path (Join-Path $DataRoot stop)) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }',
        '[IO.File]::WriteAllText((Join-Path $DataRoot done), "")',
      ].join('\r\n'));
      // The previous version is installed intact, so setup upgrades it instead of reinstalling.
      writeFileSync(pointer, JSON.stringify({ version: previousVersion,
        manifestSha256: installedManifest(join(fixture.install, previousVersion), previousVersion) }));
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
