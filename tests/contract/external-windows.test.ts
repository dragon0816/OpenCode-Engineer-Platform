import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { supervisorScript, windowsExternalIsolation, windowsHelperOs, type WindowsHelperOs } from '../../apps/adapter/src/runs/external-windows.ts';

// A cold Windows PowerShell process also compiles the native helper used by this fixture.
const setupFixtureTimeout = 60_000;

test('Windows helper provisioning and token probes exercise platform fakes without changing host configuration', {
  skip: process.platform !== 'win32', timeout: setupFixtureTimeout + 5_000,
}, () => {
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const fixture = fileURLToPath(new URL('../fixtures/external-helpers/setup-fake.ps1', import.meta.url));
  const output = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fixture],
    { encoding: 'utf8', timeout: setupFixtureTimeout, windowsHide: true, env: { ...process.env, OEP_TEST_NODE: process.execPath } });
  assert.match(output, /Synthetic setup, repair, removal and verification passed\./);
  assert.match(output, /Synthetic Cursor package verification passed\./);
  assert.match(output, /Synthetic Gemini package verification passed\./);
});

test('Windows helper boundary fails closed and forwards credentials and release only to the pinned OS connection', async () => {
  const folder = mkdtempSync(join(process.env.OEP_DATA_DIR || tmpdir(), 'oep-helper-boundary-'));
  try {
    const copyRoot = join(folder, 'runs');
    const run = join(copyRoot, '13869f9a-5b24-40e9-9318-f35d140734db');
    const work = join(run, 'work');
    const inputs = join(work, 'oep-inputs');
    const scratch = join(run, 'scratch');
    mkdirSync(inputs, { recursive: true });
    mkdirSync(scratch);
    const output = (root: string) => ({ root, inode: 'synthetic' });
    const copy = { work: output(work), inputs: output(inputs), scratch: output(scratch), prompt: 'Synthetic public task' };
    const pin = { version: '1.2.3' as const, sha256: 'a'.repeat(64) };
    const os = {
      inspection: { isolation: 'unavailable', installation: 'unknown' } as Awaited<ReturnType<WindowsHelperOs['inspect']>>,
      signedIn: false,
      async inspect() { return this.inspection; },
      async invoke(request, _signal, release) {
        assert.deepEqual(request.pin, pin);
        assert.equal(request.provider, 'codex_cli');
        const receipt = (exit: number, stdout = '') => ({ exit, stdout, members: 1, orphans: 0 });
        if (request.operation === 'version') return receipt(0, 'codex-cli 1.2.3');
        if (request.operation === 'status') return this.signedIn ? receipt(0, 'Logged in using ChatGPT') : receipt(1, 'Not logged in');
        if (request.operation === 'key') {
          assert.equal(request.input, 'synthetic-key-value\n');
          assert.ok(request.arguments.includes('--with-api-key'));
          assert.ok(!request.arguments.includes('synthetic-key-value'));
          this.signedIn = true;
          return receipt(0);
        }
        assert.equal(request.operation, 'run');
        assert.equal(request.runId, '13869f9a-5b24-40e9-9318-f35d140734db');
        assert.equal(request.timeoutMs, 900_000);
        assert.equal(request.input, copy.prompt);
        await release?.();
        return receipt(0, 'synthetic result');
      },
    } satisfies WindowsHelperOs & { inspection: Awaited<ReturnType<WindowsHelperOs['inspect']>>; signedIn: boolean };
    const stop = new AbortController().signal;
    const isolation = windowsExternalIsolation(folder, os);
    const executor = new ExternalExecutor(folder, isolation);
    assert.equal((await executor.refresh('codex_cli', stop)).isolation, 'unavailable');
    await assert.rejects(executor.authenticate('codex_cli', { action: 'key', key: 'synthetic-key-value' }, stop), {
      code: 'external-isolation-unavailable',
    });
    os.inspection = { isolation: 'verified', installation: 'missing' };
    assert.equal((await executor.refresh('codex_cli', stop)).installation, 'missing');
    os.inspection = { isolation: 'verified', installation: 'unsupported' };
    assert.equal((await executor.refresh('codex_cli', stop)).installation, 'unsupported');
    os.inspection = { isolation: 'verified', copyRoot, pin };
    assert.equal((await executor.refresh('codex_cli', stop)).login, 'signedOut');
    assert.equal((await executor.authenticate('codex_cli', { action: 'key', key: 'synthetic-key-value' }, stop)).login, 'signedIn');
    const cli = await isolation.connect('codex_cli', stop);
    assert.ok('run' in cli);
    assert.equal(cli.copyRoot, copyRoot);
    assert.throws(() => cli.run([], { ...copy, scratch: output(folder) }, stop, assert.fail, 900_000), { code: 'external-isolation-unavailable' });
    assert.throws(() => cli.run([], copy, stop, assert.fail, 1_800_001), { code: 'external-isolation-unavailable' });
    await assert.rejects(cli.run([], copy, stop, () => { throw new Error('Synthetic launch gate rejected changed input'); }, 900_000), /launch gate/);
    let releases = 0;
    assert.equal((await cli.run([], copy, stop, () => { releases++; }, 900_000)).stdout, 'synthetic result');
    assert.equal(releases, 1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('Windows helper checks name supervisor refusals by exit code and never read its output', async () => {
  const folder = mkdtempSync(join(process.env.OEP_DATA_DIR || tmpdir(), 'oep-helper-issues-'));
  try {
    // Each fake supervisor prints a private-looking path before it exits; only the exit code may reach the status.
    const exiting = (code: number) => () => spawn(process.execPath, ['-e',
      `process.stdin.once('data', () => { process.stdout.write('C:/Users/synthetic/private'); process.exit(${code}); })`],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const stop = new AbortController().signal;
    for (const [code, issue] of [[10, 'busy'], [11, 'setup'], [12, 'mismatch'], [13, 'probe'], [1, 'failed'], [23, 'failed']] as const) {
      const isolation = windowsExternalIsolation(folder, windowsHelperOs(folder, exiting(code)));
      assert.deepEqual(await isolation.connect('codex_cli', stop), { isolation: 'unavailable', installation: 'unknown', issue });
      assert.deepEqual(await new ExternalExecutor(folder, isolation).refresh('claude_code', stop),
        { isolation: 'unavailable', installation: 'unknown', issue, login: 'unknown' });
    }
    // Only the packaged desktop end-to-end mode can name a synthetic supervisor, and only by an absolute script path.
    const real = supervisorScript({});
    assert.match(real, /[\\/]scripts[\\/]windows[\\/]external-helper-job\.ps1$/);
    const synthetic = join(folder, 'synthetic-supervisor.ps1');
    assert.equal(supervisorScript({ OEP_TEST_HELPER_SUPERVISOR: synthetic }), real);
    assert.equal(supervisorScript({ OEP_DESKTOP_E2E: '1', OEP_TEST_HELPER_SUPERVISOR: synthetic }), synthetic);
    assert.equal(supervisorScript({ OEP_DESKTOP_E2E: '1', OEP_TEST_HELPER_SUPERVISOR: 'synthetic-supervisor.ps1' }), real);
    assert.equal(supervisorScript({ OEP_DESKTOP_E2E: '1', OEP_TEST_HELPER_SUPERVISOR: join(folder, 'synthetic.exe') }), real);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

// On a PC without the administrator setup, the real supervisor refuses with its own exit code before any other step.
const helperSetupPresent = process.platform === 'win32' && spawnSync(join(process.env.SystemRoot!, 'System32', 'reg.exe'),
  ['query', String.raw`HKLM\SOFTWARE\OEP\ExternalHelper`], { stdio: 'ignore', windowsHide: true }).status === 0;
test('the Windows helper supervisor names a missing administrator setup', {
  skip: process.platform !== 'win32' || helperSetupPresent, timeout: 30_000,
}, async () => {
  const folder = mkdtempSync(join(process.env.OEP_DATA_DIR || tmpdir(), 'oep-helper-setup-'));
  try {
    assert.deepEqual(await windowsExternalIsolation(folder).connect('cursor_agent', AbortSignal.timeout(20_000)),
      { isolation: 'unavailable', installation: 'unknown', issue: 'setup' });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
