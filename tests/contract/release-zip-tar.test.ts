import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { zipSync } from 'fflate';
import { assertTarFriendly, tarUnfriendlyNames, windowsTarLists } from '../../scripts/release/zip-check.mjs';

// A field setup logged "tar.exe: Archive entry has empty or unreadable filename" and fell back to .NET extraction
// (149 s): two shipped guides had Chinese file names that tar could not convert to that PC's code page.
test('release ZIP entry names are printable ASCII files', () => {
  assert.deepEqual(tarUnfriendlyNames(['OEP.exe', 'docs/guides/OEP_Quick_Start.md', 'vendor/python/Lib/a b.py']), []);
  assert.deepEqual(tarUnfriendlyNames(['docs/guides/OEP_快速開始.md', 'folder/', 'a//b', ' lead', 'trail ', '../x', 'a/./b', 'tab\tname']),
    ['docs/guides/OEP_快速開始.md', 'folder/', 'a//b', ' lead', 'trail ', '../x', 'a/./b', 'tab\tname']);
  assert.throws(() => assertTarFriendly('unused.zip', ['docs/guides/OEP_快速開始.md']), /可列印的 ASCII/);
  const build = readFileSync('scripts/release/build-release.mjs', 'utf8');
  assert.match(build, /assertTarFriendlyNames\(Object\.keys\(files\)\);\s+const zip = zipSync/);
  assert.match(build, /writeFileSync\(resolve\(output, filename\), zip\);[\s\S]{0,200}assertTarFriendly\(resolve\(output, filename\), Object\.keys\(files\)\)/);
});

test('every tracked file a release can ship has a tar-friendly name', () => {
  const tracked = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const shipped = tracked.filter(name => /^(apps|packages|scripts\/windows|plugins\/bi-knowledge|workers|config|vendor)\//.test(name));
  assert.deepEqual(tarUnfriendlyNames(shipped), []);
  const exact = /const exact = new Set\(\[([\s\S]*?)\]\);/.exec(readFileSync('scripts/release/build-release.mjs', 'utf8'))?.[1];
  assert.ok(exact, 'build-release.mjs lists its fixed release files');
  assert.deepEqual(tarUnfriendlyNames([...exact.matchAll(/'([^']+)'/g)].map(match => match[1])), []);
});

test('Windows tar lists a release-shaped ZIP without errors', { skip: process.platform !== 'win32' }, () => {
  mkdirSync('.phase0', { recursive: true });
  const root = mkdtempSync(join(resolve('.phase0'), 'zip-tar-'));
  try {
    const files = { 'OEP.exe': Buffer.from('synthetic'), 'docs/guides/OEP_Quick_Start.md': Buffer.from('# Quick start\n'),
      'vendor/oep/oep-job-helper.exe': Buffer.from('synthetic helper') };
    const path = join(root, 'release.zip');
    writeFileSync(path, zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) }));
    assert.equal(windowsTarLists(path, Object.keys(files)), true);
    assert.doesNotThrow(() => assertTarFriendly(path, Object.keys(files)));
    assert.equal(windowsTarLists(path, [...Object.keys(files), 'missing.txt']), false, 'every expected entry is listed');
    writeFileSync(path, 'not a zip');
    assert.equal(windowsTarLists(path, Object.keys(files)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
