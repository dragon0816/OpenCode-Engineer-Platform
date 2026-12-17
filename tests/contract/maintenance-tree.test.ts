import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { requireTestDataDir } from '../test-data-guard.ts';

// Verify-OEP walks the tree with a compiled helper (one enumeration, link counts read through attribute-only handles)
// and falls back to the FileSystem provider walk. Both must give the same items, in the same order, and the same
// verification result and message for every case. Both PowerShell editions run it.
const shells = [
  ['Windows PowerShell 5.1', join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')],
  ['PowerShell 7', 'pwsh.exe'],
] as const;

function tree(root: string) {
  const files: { path: string; size: number; sha256: string }[] = [];
  const add = (path: string, text: string, listed = true) => {
    const body = Buffer.from(text);
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), body);
    if (listed) files.push({ path, size: body.length, sha256: createHash('sha256').update(body).digest('hex') });
  };
  for (let a = 0; a < 6; a++) for (let b = 0; b < 5; b++) add(`vendor/pkg${a}/mod_${b}/file${a}${b}.py`, `synthetic ${a} ${b}\n`);
  for (const name of ['_first', 'Beta', 'alpha', 'Z last', '.hidden']) add(`apps/${name}/index.js`, `export default '${name}';\n`);
  add('workers/files/windows_project.py', 'print("synthetic")\n');
  add('LICENSE', 'synthetic\n');
  add('config/release.manifest.json', '{}', false);
  return files;
}

const script = (root: string, cases: object) => `
$ErrorActionPreference = 'Stop'
. '${resolve('scripts/windows/OEP-Maintenance.ps1')}'
$root = '${root}'
$cases = ConvertFrom-Json -InputObject @'
${JSON.stringify(cases)}
'@
function Run-Walks {
  @{
    # Every caller collects the whole walk first, so a link fails before any item is used.
    files = @(try { $items = @(Tree-OEP $root); $items | ForEach-Object { $_.FullName.Substring($root.Length) } } catch { $script:failure })
    all = @(try { $items = @(Tree-OEP $root $root -IncludeDirectories); $items | ForEach-Object { $_.FullName.Substring($root.Length) } } catch { $script:failure })
    verify = @(foreach ($case in $cases) {
      try {
        Verify-OEP $root @($case.files) 'config/release.manifest.json' -MetadataOnly -PreviewPythonCache:([bool]$case.preview)
        'ok'
      } catch { $script:failure }
    })
  }
}
$compiled = Run-Walks
$helper = 'OEP.FileTree' -as [type]
$script:fileTreeUnavailable = $true
$provider = Run-Walks
@{ compiled = $compiled; provider = $provider; helper = [bool]$helper } | ConvertTo-Json -Depth 5 -Compress
`;

for (const [name, shell] of shells) {
  test(`metadata verification gives the provider walk's results on ${name}`, { skip: process.platform !== 'win32', timeout: 120_000 }, () => {
    const base = requireTestDataDir();
    mkdirSync(base, { recursive: true });
    const scratch = mkdtempSync(join(base, 'oep-tree-'));
    const root = join(scratch, 'release');
    const harness = join(scratch, 'harness.ps1');
    try {
      const files = tree(root);
      const cache = 'workers/files/__pycache__/windows_project.cpython-312.pyc';
      mkdirSync(join(root, cache, '..'), { recursive: true });
      writeFileSync(join(root, cache), 'bytecode');
      const without = (path: string) => files.filter(file => file.path !== path);
      const cases = [
        { files, preview: true },
        // The cache file is outside the manifest: allowed only with -PreviewPythonCache.
        { files, preview: false },
        { files: [...files, { path: 'vendor/pkg9/missing.py', size: 1, sha256: '0'.repeat(64) }], preview: true },
        { files: without('apps/Beta/index.js'), preview: true },
        { files: files.map(file => file.path === 'apps/alpha/index.js' ? { ...file, size: file.size + 1 } : file), preview: true },
        // Manifest paths match the disk without regard to case.
        { files: files.map(file => file.path === 'apps/Z last/index.js' ? { ...file, path: 'APPS/z LAST/INDEX.JS' } : file), preview: true },
        { files: [...files, { path: 'apps/CON/x.js', size: 1, sha256: '0'.repeat(64) }], preview: true },
        { files: [...files, { path: 'apps/trailing./x.js', size: 1, sha256: '0'.repeat(64) }], preview: true },
        { files: [files[0], files[0]], preview: true },
      ];
      const run = (expected: string[]) => {
        // Windows PowerShell reads a script without a byte order mark in the ANSI code page.
        writeFileSync(harness, '﻿' + script(root, cases));
        const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness],
          { encoding: 'utf8', timeout: 90_000, env: { ...process.env, OEP_MAINTENANCE_TEST: '1' } });
        assert.equal(result.status, 0, result.stderr);
        const output = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)!);
        assert.equal(output.helper, true, 'the compiled walk ran');
        // Windows PowerShell 5.1 (setup's shell) lists folders in the file system's order, as the helper does.
        // PowerShell 7 sorts them itself, so there only the items must match.
        const order = (walk: { files: string[]; all: string[]; verify: string[] }) => shell === 'pwsh.exe'
          ? { ...walk, files: walk.files.toSorted(), all: walk.all.toSorted() } : walk;
        assert.deepEqual(order(output.compiled), order(output.provider));
        assert.deepEqual(output.compiled.verify, expected);
        return output.compiled;
      };
      const walked = run([
        'ok',
        '【workers/files/__pycache__/windows_project.cpython-312.pyc】發現清單以外的檔案。',
        '【vendor/pkg9/missing.py】缺少清單列出的檔案。',
        '【apps/Beta/index.js】發現清單以外的檔案。',
        '【apps/alpha/index.js】檔案大小或 SHA-256 不符。',
        'ok',
        '【release】清單或壓縮檔含有不安全的路徑。',
        '【release】清單或壓縮檔含有不安全的路徑。',
        '【vendor/pkg0/mod_0/file00.py】檔案清單格式錯誤或含有重複項目。',
      ]);
      // Directories before files in each folder, a directory after its own children.
      assert.equal(walked.files.length, files.length + 2);
      assert.ok(walked.all.indexOf('\\apps\\_first') > walked.all.indexOf('\\apps\\_first\\index.js'));
      if (shell !== 'pwsh.exe') assert.deepEqual(walked.all.slice(-2), ['\\workers', '\\LICENSE']);

      // A hard-linked file and a junction fail the same way in both walks.
      linkSync(join(root, 'apps/alpha/index.js'), join(root, 'apps/alpha/copy.js'));
      assert.deepEqual(run(Array(cases.length).fill('【apps/alpha/copy.js】發現檔案或目錄連結。').map((message, index) =>
        index >= 6 ? ['【release】清單或壓縮檔含有不安全的路徑。', '【release】清單或壓縮檔含有不安全的路徑。',
          '【vendor/pkg0/mod_0/file00.py】檔案清單格式錯誤或含有重複項目。'][index - 6] : message)).files, ['【apps/alpha/copy.js】發現檔案或目錄連結。']);
      rmSync(join(root, 'apps/alpha/copy.js'));
      symlinkSync(join(root, 'vendor'), join(root, 'apps/linked'), 'junction');
      assert.deepEqual(run(Array(cases.length).fill('【apps/linked】發現檔案或目錄連結。').map((message, index) =>
        index >= 6 ? ['【release】清單或壓縮檔含有不安全的路徑。', '【release】清單或壓縮檔含有不安全的路徑。',
          '【vendor/pkg0/mod_0/file00.py】檔案清單格式錯誤或含有重複項目。'][index - 6] : message)).all, ['【apps/linked】發現檔案或目錄連結。']);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
}
