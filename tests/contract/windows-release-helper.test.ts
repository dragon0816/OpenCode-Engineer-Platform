import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { releaseHelper } from '../../apps/adapter/src/runs/windows-release-helper.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

test('a missing packaged helper enables the source fallback and changed bytes fail integrity checks', t => {
  const data = requireTestDataDir();
  mkdirSync(data, { recursive: true });
  const release = mkdtempSync(join(data, 'helper-release-'));
  t.after(() => rmSync(release, { recursive: true, force: true }));
  mkdirSync(join(release, 'config'));
  mkdirSync(join(release, 'vendor/oep'), { recursive: true });
  const report = t.mock.method(console, 'error', () => {});
  const manifest = join(release, 'config/release.manifest.json');
  writeFileSync(manifest, '{"files":[]}');
  assert.equal(releaseHelper('oep-job-helper.exe', release), undefined);
  assert.equal(report.mock.calls.length, 0);
  const bytes = Buffer.from('synthetic packaged helper');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const helpers = ['oep-job-helper.exe', 'oep-system-proxy.exe'] as const;
  writeFileSync(manifest, JSON.stringify({ files: helpers.map(name => ({ path: 'vendor/oep/' + name, sha256 })) }));
  for (const name of helpers) {
    assert.equal(releaseHelper(name, release), undefined);
    assert.deepEqual(report.mock.calls.at(-1)?.arguments, ['OEP ' + name + ' missing: blocked-by-security-software']);
    const path = join(release, 'vendor/oep', name);
    writeFileSync(path, bytes);
    assert.deepEqual(releaseHelper(name, release), { path, sha256 });
    writeFileSync(path, 'changed');
    assert.throws(() => releaseHelper(name, release), /windows-helper-integrity/);
  }
});
