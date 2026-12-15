import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runPythonJob } from '../../apps/adapter/src/plugins/python.ts';
import { PluginError } from '../../apps/adapter/src/plugins/zip.ts';

/**
 * Application workers (the BI Knowledge and Knowledge-Base conversion) run in a Windows AppContainer and Job. Where this
 * computer or its session cannot create one (for example a sandboxed agent shell without the AppContainer profile
 * service or the firewall services), every conversion ends with `isolation-unavailable` and a suite that waits for a
 * review would only time out. Call this first so such a suite says why at once (docs/OPERATIONS.md, 測試資料隔離).
 */
export async function requireWorkerIsolation(root: string) {
  try {
    await runPythonJob(root, new Map([['payload/sandbox_runner.py', readFileSync('workers/python/sandbox_runner.py')]]),
      { entry: 'sandbox_runner.py', timeoutMs: 30_000, dependencies: [] }, { code: 'print("isolated")' }, AbortSignal.timeout(60_000),
      () => {}, async () => null, undefined, undefined, new Map());
  } catch (error) {
    if (error instanceof PluginError && error.code === 'isolation-unavailable') {
      assert.fail('This environment cannot start an isolated Application worker (Windows AppContainer and Job): ' +
        'isolation-unavailable. Run this suite in a normal Windows user session; see tests/e2e/worker-isolation.ts.');
    }
    throw error;
  }
}
