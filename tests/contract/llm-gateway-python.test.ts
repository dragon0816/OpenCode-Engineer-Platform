import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, toNamespacedPath } from 'node:path';
import { test } from 'node:test';
import { requireTestDataDir } from '../test-data-guard.ts';

// The built-in LLM gateway package (workers/python/oep_gateway) has standard library unit tests with fakes only.
test('built-in LLM gateway Python unit tests pass', () => {
  const result = spawnSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', 'tests/python/run_gateway_tests.py'],
    { encoding: 'utf8', windowsHide: true, timeout: 300_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.slice(-4000));
  assert.match(result.stderr, /\nOK\b/);
});

test('manual gateway repair CLI does not write bytecode to the installed version', () => {
  const data = requireTestDataDir();
  mkdirSync(data, { recursive: true });
  const root = mkdtempSync(join(data, 'gateway-bytecode-'));
  try {
    const workers = join(root, 'program', '7.8.9', 'workers', 'python');
    cpSync('workers/python/oep_gateway', join(workers, 'oep_gateway'), { recursive: true,
      filter: source => !/(?:__pycache__|\.pyc)$/.test(source) });
    const cli = join(workers, 'oep_gateway_run.py');
    cpSync('workers/python/oep_gateway_run.py', cli);
    const home = join(root, 'gateway');
    const cache = join(home, 'pycache');
    for (const flags of [[], ['-I', '-X', 'pycache_prefix=' + toNamespacedPath(cache)]]) {
      const result = spawnSync(process.env.OEP_PYTHON || 'python', [...flags, cli, '--home', home, '--help'], {
        encoding: 'utf8', windowsHide: true, timeout: 15_000,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: undefined, PYTHONPYCACHEPREFIX: undefined },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /usage:/);
      assert.deepEqual(readdirSync(workers, { recursive: true, encoding: 'utf8' })
        .filter(path => /(?:__pycache__|\.pyc)$/.test(path)), []);
    }
    assert.ok(readdirSync(cache, { recursive: true, encoding: 'utf8' }).some(path => /[\\/]oep_gateway[\\/]cli\..*\.pyc$/.test(path)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
