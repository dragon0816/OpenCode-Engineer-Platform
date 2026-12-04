import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

// Security software can quarantine OEP's packaged helper executables right after extraction. Setup continues without a
// missing helper (the application uses the shipped source instead) and fails closed on a helper that was changed.
const windows = process.platform === 'win32';
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const jobHelper = 'vendor/oep/oep-job-helper.exe';
const proxyHelper = 'vendor/oep/oep-system-proxy.exe';

function release(root: string) {
  const files: Record<string, string> = {
    'OEP.exe': 'synthetic desktop executable', 'app/readme.txt': 'synthetic file',
    [jobHelper]: 'synthetic job helper', [proxyHelper]: 'synthetic proxy helper',
  };
  const entries = Object.entries(files).map(([path, text]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    return { path, size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
  });
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config/release.manifest.json'), JSON.stringify({ files: entries }));
}

/** Runs Verify-OEP (and optionally Copy-ReleaseOEP) on `root` and returns its output lines and recorded failure. */
function verify(root: string, copyTo?: string) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `. '${resolve('scripts/windows/OEP-Maintenance.ps1')}'`,
    `$root = '${root}'`,
    "$manifest = Get-Content -Raw -LiteralPath (Join-Path $root 'config/release.manifest.json') | ConvertFrom-Json",
    'try {',
    "  Verify-OEP $root $manifest.files 'config/release.manifest.json' -MetadataOnly:$false",
    copyTo ? `  Copy-ReleaseOEP @{ manifest = $manifest; manifestSize = [IO.FileInfo]::new((Join-Path $root 'config/release.manifest.json')).Length } $root '${copyTo}' '' ''` : '',
    "  [Console]::Out.WriteLine('verified')",
    "} catch { [Console]::Out.WriteLine('failed ' + $script:failure) }",
  ].join('\n');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

test('a helper quarantined after extraction is logged and skipped; a changed helper fails closed', { skip: !windows, timeout: 120_000 }, () => {
  mkdirSync('.phase0', { recursive: true });
  const root = mkdtempSync(join(resolve('.phase0'), 'helper-inventory-'));
  try {
    const source = join(root, 'source');
    release(source);
    assert.deepEqual(verify(source), ['verified']);

    unlinkSync(join(source, jobHelper));
    const copy = join(root, 'copy');
    const lines = verify(source, copy);
    assert.equal(lines.at(-1), 'verified');
    assert.deepEqual(lines.filter(line => line.startsWith('helper-missing-after-extract')), [
      `helper-missing-after-extract (possibly quarantined by security software): ${jobHelper}`,
      `helper-missing-after-extract (possibly quarantined by security software): ${jobHelper}`,
      `helper-missing-after-extract (possibly quarantined by security software): ${jobHelper}`,
    ], 'extracted inventory, copy and copied inventory each report the missing helper');
    assert.ok(!existsSync(join(copy, jobHelper)) && existsSync(join(copy, proxyHelper)) && existsSync(join(copy, 'OEP.exe')));

    writeFileSync(join(source, proxyHelper), 'changed by a scanner');
    const altered = verify(source).at(-1)!;
    assert.match(altered, /^failed 【vendor\/oep\/oep-system-proxy\.exe】檔案大小或 SHA-256 不符，安全軟體可能已修改或隔離此檔案/);
    assert.match(altered, /security software may have changed or quarantined this file/);

    release(source);
    writeFileSync(join(source, 'app/readme.txt'), 'edited, not a binary');
    assert.equal(verify(source).at(-1), 'failed 【app/readme.txt】檔案大小或 SHA-256 不符。');

    release(source);
    unlinkSync(join(source, 'app/readme.txt'));
    unlinkSync(join(source, proxyHelper));
    assert.equal(verify(source).at(-1), 'failed 【app/readme.txt】缺少清單列出的檔案。', 'other files stay mandatory');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});
