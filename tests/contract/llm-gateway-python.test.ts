import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

// The built-in LLM gateway package (workers/python/oep_gateway) has standard library unit tests with fakes only.
test('built-in LLM gateway Python unit tests pass', () => {
  const result = spawnSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', 'tests/python/run_gateway_tests.py'],
    { encoding: 'utf8', windowsHide: true, timeout: 300_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.slice(-4000));
  assert.match(result.stderr, /\nOK\b/);
});
