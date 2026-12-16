import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { test } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { maintenanceFixture } from './maintenance-fixture.ts';

test('release installation and destructive-action guards', { skip: process.platform !== 'win32' }, () => {
  const fixture = maintenanceFixture();
  try {
    const input = process.env.OEP_TEST_RELEASE ?? readdirSync('dist').find((name) => /^OEP-.*-windows-x64\.zip$/.test(name))?.replace(/^/, 'dist/');
    assert.ok(input, 'Run npm run build:release first');
    const source = resolve(input);
    const zip = basename(source);
    const install = (...args: string[]) => fixture.run('Install-OEP', ['-Source', source, ...args]);
    const checksumFolder = join(fixture.root, 'checksum');
    mkdirSync(checksumFolder);
    copyFileSync(source, join(checksumFolder, zip));
    writeFileSync(join(checksumFolder, 'SHA256SUMS'), '0'.repeat(64) + '  ' + zip + '\n');
    fixture.run('Install-OEP', ['-Source', join(checksumFolder, zip)], /ZIP 的 SHA-256/);
    install('-WhatIf');
    assert.ok(!existsSync(fixture.install));
    assert.deepEqual(readdirSync(fixture.data), []);
    install();
    install();
    assert.deepEqual(readdirSync(fixture.data), []);
    const pointer = join(fixture.install, 'current.json');
    const original = readFileSync(pointer);
    const current = JSON.parse(original.toString());
    // The Application SDK ships in the release, read-only beside OEP (DECISIONS 2026-12-09).
    for (const path of ['sdk/oep-app.mjs', 'sdk/bin/oep-app.cmd', 'sdk/bin/oep-app', 'sdk/templates/hello/manifest.json']) {
      assert.ok(existsSync(join(fixture.install, current.version, path)), path);
    }
    writeFileSync(pointer, JSON.stringify({ ...current, version: '999.0.0' }));
    fixture.run('Install-OEP', ['-Source', source], /已安裝較新版本/);
    writeFileSync(pointer, original);

    const files = unzipSync(readFileSync(source));
    const altered = join(fixture.root, 'altered.zip');
    const checksum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const check = (contents: typeof files, message: RegExp, expected?: string) => {
      const archive = zipSync(contents, { level: 0 });
      writeFileSync(altered, archive);
      writeFileSync(join(fixture.root, 'SHA256SUMS'), (expected ?? checksum(archive)) + '  altered.zip\n');
      fixture.run('Install-OEP', ['-Source', altered], message);
    };
    const license = files.LICENSE.slice();
    license[0] ^= 1;
    check({ ...files, LICENSE: license }, /ZIP 的 SHA-256 與 SHA256SUMS 不符/, checksum(zipSync(files, { level: 0 })));
    check({ ...files, LICENSE: license.subarray(1) }, /檔案大小/);
    check({ ...files, 'extra.txt': new Uint8Array([1]) }, /清單以外/);
    check({ ...files, 'vendor/python/Lib/__pycache__/example.cpython-312.pyc': new Uint8Array([1]) }, /清單以外/);
    check({ ...files, '../escape.txt': new Uint8Array([1]) }, /不安全的路徑/);
    assert.ok(!existsSync(join(fixture.root, 'escape.txt')));

    writeFileSync(join(fixture.data, 'keep.txt'), 'synthetic');
    fixture.run('Uninstall-OEP', ['-All', '-WhatIf']);
    assert.ok(existsSync(pointer));
    fixture.run('Uninstall-OEP', ['-All', '-RemoveData'], /刪除資料需要/);
    fixture.run('Uninstall-OEP', ['-All']);
    assert.ok(!existsSync(pointer));
    assert.equal(readFileSync(join(fixture.data, 'keep.txt'), 'utf8'), 'synthetic');
    fixture.run('Uninstall-OEP', ['-All', '-RemoveData', '-ConfirmRemoveData', 'DELETE OEP DATA']);
    assert.ok(!existsSync(fixture.data));
  } finally { fixture.cleanup(); }
});

// Field report 2026-12-16: a version folder deleted by hand left current.json behind, and setup then reported
// "already installed" without installing anything or creating a shortcut.
// A copy of the release one patch version higher, with its SHA256SUMS, like the upgrade fixtures build. It lets the
// older-version case run against any build, 0.0.0 included.
function higherRelease(source: string, root: string) {
  const files = unzipSync(readFileSync(source));
  const manifest = JSON.parse(Buffer.from(files['config/release.manifest.json']).toString('utf8')) as { version: string };
  const [major, minor, patch] = manifest.version.split('.').map(Number);
  const version = [major, minor, patch + 1].join('.');
  const folder = join(root, 'higher');
  mkdirSync(folder);
  const name = basename(source).replace(manifest.version, version);
  const zip = zipSync({ ...files, 'config/release.manifest.json': Buffer.from(JSON.stringify({ ...manifest, version })) }, { level: 0 });
  writeFileSync(join(folder, name), zip);
  writeFileSync(join(folder, 'SHA256SUMS'), createHash('sha256').update(zip).digest('hex') + '  ' + name + '\n');
  return { version, path: join(folder, name) };
}

test('a version folder that is missing is reinstalled with its shortcuts, and an intact one is left alone', { skip: process.platform !== 'win32' }, () => {
  const fixture = maintenanceFixture();
  try {
    const input = process.env.OEP_TEST_RELEASE ?? readdirSync('dist').find((name) => /^OEP-.*-windows-x64.*\.zip$/.test(name))?.replace(/^/, 'dist/');
    assert.ok(input, 'Run npm run build:release first or set OEP_TEST_RELEASE');
    const source = resolve(input);
    const shortcuts = join(fixture.root, 'shortcuts');
    Object.assign(fixture.env, { OEP_TEST_SHORTCUTS: shortcuts });
    delete fixture.env.ELECTRON_RUN_AS_NODE;
    const start = join(shortcuts, 'start', 'OEP.lnk');
    const desktop = join(shortcuts, 'desktop', 'OEP.lnk');
    mkdirSync(join(shortcuts, 'start'), { recursive: true });
    mkdirSync(join(shortcuts, 'desktop'));
    const install = (...args: string[]) => fixture.run('Install-OEP', ['-Source', source, ...args]);
    const pointer = join(fixture.install, 'current.json');

    install('-DesktopShortcut');
    const current = JSON.parse(readFileSync(pointer, 'utf8')) as { version: string; manifestSha256: string };
    const folder = join(fixture.install, current.version);
    assert.ok(existsSync(start) && existsSync(desktop));
    assert.match(install(), /already installed, nothing to do/);
    assert.ok(existsSync(desktop), 'an intact installation keeps its desktop shortcut');

    // Same version, folder and shortcuts deleted by hand: a first installation again.
    rmSync(folder, { recursive: true });
    rmSync(start);
    rmSync(desktop);
    const output = install('-DesktopShortcut');
    assert.match(output, new RegExp(`current\.json names ${current.version.replaceAll('.', '\.')} but its folder is missing; reinstalling`));
    assert.doesNotMatch(output, /already installed/);
    assert.ok(existsSync(join(folder, 'config/release.manifest.json')));
    assert.ok(existsSync(start) && existsSync(desktop));
    assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).manifestSha256, current.manifestSha256);

    // A reinstall without the option keeps the desktop shortcut the person already had.
    rmSync(folder, { recursive: true });
    install();
    assert.ok(existsSync(desktop));

    // An older version whose folder is missing: the release installs over it and current.json moves on.
    // Here the release under test is the older version, and a copy one patch higher installs over its missing folder.
    const higher = higherRelease(source, fixture.root);
    rmSync(folder, { recursive: true });
    const upgraded = fixture.run('Install-OEP', ['-Source', higher.path]);
    assert.match(upgraded, new RegExp(`current\\.json names ${current.version.replaceAll('.', '\\.')} but its folder is missing; reinstalling ${higher.version.replaceAll('.', '\\.')}`));
    assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).version, higher.version);
    assert.ok(existsSync(join(fixture.install, higher.version, 'config/release.manifest.json')));

    // A newer version whose folder is missing still blocks a downgrade.
    const [major, minor, patch] = current.version.split('.').map(Number);
    writeFileSync(pointer, JSON.stringify({ version: [major, minor, patch + 1].join('.'), manifestSha256: '0'.repeat(64) }));
    fixture.run('Install-OEP', ['-Source', source], /已安裝較新版本/);

    // A record without a valid version is a broken installation: reinstalled, data kept. A one-element array once
    // passed the version pattern and then failed the [version] cast.
    for (const record of ['{}', JSON.stringify({ version: [current.version] })]) {
      writeFileSync(pointer, record);
      assert.match(install(), /current\.json names no valid version; reinstalling/);
      assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).version, current.version);
    }

    // Upgrade-OEP.ps1 needs the installed version to back up and roll back, so it says to reinstall instead.
    rmSync(folder, { recursive: true });
    fixture.run('Upgrade-OEP', ['-Source', source], /目錄遺失或損毀，無法備份與回退。請重新執行安裝程式/);
    assert.ok(!existsSync(join(fixture.install, 'upgrade.journal.json')));

    // Run as administrator (stubbed): the warning asks first and Enter cancels.
    const elevated = spawnSync(fixture.powershell, ['-NoProfile', '-File', 'scripts/windows/Install-OEP.ps1',
      '-InstallRoot', fixture.install, '-DataRoot', fixture.data, '-Source', source],
    { encoding: 'utf8', input: '\n', timeout: 120_000, env: { ...fixture.env, OEP_TEST_ELEVATED: 'same' } });
    assert.equal(elevated.status, 2, elevated.stdout + elevated.stderr);
    assert.match(elevated.stderr + elevated.stdout, /OEP 只需一般權限安裝。以系統管理員身分執行可能讓 OEP 無法開啟。/);
    assert.match(elevated.stdout, /Installation cancelled/);
    assert.ok(!existsSync(folder));
    assert.equal(readdirSync(fixture.data).length, 0, 'the data folder is never touched');
  } finally { fixture.cleanup(); }
});
