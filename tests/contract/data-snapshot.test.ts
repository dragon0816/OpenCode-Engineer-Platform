import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const malformed = Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(512, 0xff)]);
const snapshot = (...args: string[]) => spawnSync(process.execPath, [
  '--disable-warning=ExperimentalWarning', 'scripts/windows/data-snapshot.mjs', ...args,
], { encoding: 'utf8', timeout: 15_000 });

test('backup skips cache trees before visiting them and captures SQLite WAL data and regular file hashes', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-snapshot-cache-'));
  try {
    const data = join(root, 'data');
    const cacheTarget = join(root, 'cache-target');
    mkdirSync(join(data, 'web', 'profile'), { recursive: true });
    mkdirSync(join(data, 'searxng'), { recursive: true });
    mkdirSync(cacheTarget);
    const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';
    for (const name of ['job-helper', 'job-helper.rejected-a012', 'web/profile/cache', 'searxng/pycache', 'office-previews']) {
      symlinkSync(cacheTarget, join(data, name), directoryLink);
    }
    const note = Buffer.alloc(2 * 1024 * 1024 + 17, 9);
    writeFileSync(join(data, 'note.bin'), note);
    const modified = new Date('2020-04-12T05:06:07Z');
    utimesSync(join(data, 'note.bin'), modified, modified);
    using writer = new DatabaseSync(join(data, 'runs.sqlite'));
    writer.exec('PRAGMA journal_mode = WAL; CREATE TABLE fixture (id INTEGER); INSERT INTO fixture VALUES (1);');
    const copied = join(root, 'backup');
    const result = snapshot('backup', data, copied);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.inventory.map(({ path }: { path: string }) => path), ['note.bin', 'runs.sqlite']);
    assert.deepEqual(report.inventory[0], { path: 'note.bin', size: note.length, sha256: createHash('sha256').update(note).digest('hex') });
    assert.equal(statSync(join(copied, 'note.bin')).mtimeMs, modified.getTime());
    assert.deepEqual(readFileSync(join(copied, 'note.bin')), note);
    using restored = new DatabaseSync(join(copied, 'runs.sqlite'), { readOnly: true });
    assert.equal(restored.prepare('SELECT id FROM fixture').get()?.id, 1);
    symlinkSync(cacheTarget, join(data, 'unexpected-link'), directoryLink);
    assert.match(snapshot('backup', data, join(root, 'incomplete')).stderr, /【unexpected-link】/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('snapshot copies and hashes unknown SQLite files and sidecars without opening them', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-snapshot-scope-'));
  try {
    const data = join(root, 'data');
    const unknown = 'old-browser-profile/web.sqlite';
    mkdirSync(join(data, 'old-browser-profile'), { recursive: true });
    writeFileSync(join(data, unknown), malformed);
    writeFileSync(join(data, unknown + '-wal'), 'synthetic sidecar');
    const database = join(data, 'runs.sqlite');
    {
      using db = new DatabaseSync(database);
      db.exec('CREATE TABLE fixture (id INTEGER); INSERT INTO fixture VALUES (1);');
    }
    assert.throws(() => {
      using db = new DatabaseSync(join(data, unknown), { readOnly: true });
      db.prepare('PRAGMA quick_check').get();
    });
    const copied = join(root, 'copied');
    let result = snapshot('copy', data, copied);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(copied, unknown)), malformed);
    assert.equal(readFileSync(join(copied, unknown + '-wal'), 'utf8'), 'synthetic sidecar');
    const manifest = join(root, 'backup.manifest.json');
    result = snapshot('describe', copied, manifest);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
    assert.deepEqual(Object.keys(metadata.databases), ['runs.sqlite']);
    assert.equal(metadata.databases['runs.sqlite'].counts.fixture, 1);
    assert.deepEqual(metadata.inventory.find(({ path }: { path: string }) => path === unknown), {
      path: unknown, size: malformed.length, sha256: createHash('sha256').update(malformed).digest('hex'),
    });
    metadata.databases[unknown] = { userVersion: 0, counts: {} };
    writeFileSync(manifest, JSON.stringify(metadata));
    result = snapshot('reconcile-restore', copied, manifest);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    writeFileSync(manifest, '{}');
    const invalid = snapshot('reconcile-restore', copied, manifest);
    assert.ifError(invalid.error);
    assert.equal(invalid.status, 1);
    // The reason names the error and the failing checks, never a path or a value.
    assert.equal(invalid.stderr.trim(), '【backup.manifest.json】備份清單讀取或 JSON 結構檢查失敗。' +
      '原因：Error Invalid backup manifest，位置 check < backupManifest < reconcileRestore。');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('snapshot diagnostics name a broken OEP database in the console and journals', {
  skip: process.platform !== 'win32',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-snapshot-error-'));
  try {
    const data = join(root, 'data');
    const install = join(root, 'install');
    mkdirSync(join(data, 'web'), { recursive: true });
    mkdirSync(install);
    writeFileSync(join(data, 'web/web.sqlite'), malformed);
    const report = join(root, 'inventory.json');
    const direct = snapshot('describe', data, report);
    assert.ifError(direct.error);
    assert.equal(direct.status, 1);
    const diagnostic = '【web/web.sqlite】SQLite 結構、筆數或發布修訂讀取失敗。' +
      '原因：Error ERR_SQLITE_ERROR errcode 26 file is not a database，位置 check < describe。';
    assert.equal(direct.stderr.trim(), diagnostic);
    const journal = join(install, 'upgrade.journal.json');
    const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      '. ./scripts/windows/OEP-Maintenance.ps1',
      '. ./scripts/windows/OEP-Snapshot.ps1',
      '. ./scripts/windows/OEP-Upgrade.ps1',
      '$InstallRoot = Root-OEP $env:OEP_TEST_INSTALL',
      '$DataRoot = Root-OEP $env:OEP_TEST_DATA',
      'Guard-OEP $InstallRoot; Guard-OEP $DataRoot; Separate-OEP $InstallRoot $DataRoot',
      // Upgrade-OEP writes the normalized root, which can expand a short TEMP path.
      "$JournalPath = Join-Path $InstallRoot 'upgrade.journal.json'",
      "Write-OEP $JournalPath @{ format = 1; id = 'a' * 32; state = 'prepared'; dataRoot = $DataRoot }",
      '$script:failureLogRoot = $InstallRoot',
      "try { Invoke-Snapshot 'describe' $DataRoot $env:OEP_TEST_REPORT } catch {",
      "    Report-OEPFailure '升級失敗'",
      "    Record-UpgradeFailure $JournalPath $DataRoot '升級失敗'",
      "    $pending = Join-Path $DataRoot 'locked.tmp'",
      '    $held = [IO.File]::Open($pending, "Create", "ReadWrite", "None")',
      '    try { Clear-OEPArtifact $pending } finally { $held.Dispose() }',
      '    if (!$script:cleanupFailed) { throw "Expected locked file cleanup to fail" }',
      '    exit 1',
      '}',
    ].join('\n')], { encoding: 'utf8', timeout: 15_000, env: {
      ...process.env, OEP_MAINTENANCE_TEST: '1', OEP_TEST_INSTALL: install, OEP_TEST_DATA: data, OEP_TEST_REPORT: report,
    } });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr.trim(), diagnostic);
    const cleanupDiagnostic = '【locked.tmp】清除維護暫存項目失敗。';
    assert.ok(result.stdout.includes(cleanupDiagnostic));
    const log = readFileSync(join(install, 'maintenance.log'), 'utf8');
    assert.ok(log.includes(diagnostic));
    assert.ok(log.includes(cleanupDiagnostic));
    const record = JSON.parse(readFileSync(journal, 'utf8'));
    assert.equal(record.failures[0].message, diagnostic);
    assert.equal(record.state, 'prepared');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('upgrade data tools read their release files from any working directory and name a missing one', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-snapshot-cwd-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    // Like the desktop installer's temporary folder: no release files below the working directory.
    const elsewhere = join(root, 'installer-temp');
    mkdirSync(join(data, 'web'), { recursive: true });
    mkdirSync(elsewhere);
    new WebStore(join(data, 'web', 'web.sqlite')).close();
    assert.equal(snapshot('copy', data, copy).status, 0);
    assert.equal(snapshot('describe', copy, join(copy, 'backup.manifest.json')).status, 0);
    const { OEP_REPO_ROOT: _, ...inherited } = process.env;
    const tool = (env: NodeJS.ProcessEnv, file: string, ...args: string[]) => spawnSync(process.execPath,
      ['--disable-warning=ExperimentalWarning', join(process.cwd(), file), ...args],
      { encoding: 'utf8', timeout: 30_000, cwd: elsewhere, env });
    let result = tool(inherited, 'scripts/windows/migrate-data.ts', data);
    assert.equal(result.status, 0, result.stderr);
    result = tool(inherited, 'scripts/windows/data-snapshot.mjs', 'reconcile-upgrade', data, copy);
    assert.equal(result.status, 0, result.stderr);
    // A release root without the SQL definitions fails with the reason instead of the bare fallback.
    result = tool({ ...inherited, OEP_REPO_ROOT: elsewhere }, 'scripts/windows/data-snapshot.mjs', 'reconcile-upgrade', data, copy);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), '【web/web.sqlite】升級比對失敗。無法讀取 SQLite 欄位或工作狀態。' +
      '原因：Error ENOENT open，位置 readFileSync < definitions < verifyWorkItems。');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('maintenance runs each data tool from its own release root and restores the caller', {
  skip: process.platform !== 'win32',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-data-tool-'));
  try {
    const release = join(root, 'release');
    const caller = join(root, 'installer-temp');
    mkdirSync(join(release, 'scripts', 'windows'), { recursive: true });
    mkdirSync(caller);
    const probe = join(release, 'scripts', 'windows', 'probe.mjs');
    writeFileSync(probe, 'console.log(JSON.stringify({ repo: process.env.OEP_REPO_ROOT, cwd: process.cwd(), ' +
      'electron: process.env.ELECTRON_RUN_AS_NODE ?? null }));\n');
    // The desktop flavor runs data tools on OEP.exe through redirected pipes; node.exe under that name stands in.
    const desktop = join(root, 'desktop', 'OEP.exe');
    mkdirSync(dirname(desktop));
    try { linkSync(process.execPath, desktop); } catch { copyFileSync(process.execPath, desktop); }
    for (const node of [process.execPath, desktop]) {
      const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', [
        `. '${join(process.cwd(), 'scripts/windows/OEP-Maintenance.ps1')}'`,
        `. '${join(process.cwd(), 'scripts/windows/OEP-Snapshot.ps1')}'`,
        `Set-Location -LiteralPath '${caller}'`,
        "$env:OEP_REPO_ROOT = 'caller-value'",
        `$out = Invoke-OEPDataTool '${node}' '${probe}' @() '資料工具失敗。' '.'`,
        '@{ tool = ($out | ConvertFrom-Json); repo = $env:OEP_REPO_ROOT; location = (Get-Location).Path } | ConvertTo-Json -Compress',
      ].join('\n')], { encoding: 'utf8', timeout: 30_000 });
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout.trim());
      assert.deepEqual(report.tool, { repo: release, cwd: release, electron: node === desktop ? '1' : null });
      assert.equal(report.repo, 'caller-value');
      assert.equal(report.location, caller);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
