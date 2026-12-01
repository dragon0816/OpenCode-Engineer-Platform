import assert from 'node:assert/strict';
import { join, win32 } from 'node:path';
import { test } from 'node:test';
import type { HelperInstallResult, InstallStage } from '../../apps/adapter/src/runs/external-install.ts';
import { cursorVersion, helperSettings, installerSecret, success, withHelperInstaller } from './helper-install-fixture.ts';
import { webAPI } from './web-api.ts';

const install = helperSettings + '/install';

async function updates(response: Response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/x-ndjson/);
  return (await response.text()).trimEnd().split('\n').map((line) => JSON.parse(line) as { stage: InstallStage } | HelperInstallResult);
}

test('an owner install request streams progress, checks for Cursor again and reports its version', { timeout: 75_000 }, async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await withHelperInstaller({ run: async () => { started.resolve(); await finish.promise; return success; } }, async ({ pairURL, calls, checks }) => {
    const api = await webAPI(pairURL());
    assert.equal((await api.get(helperSettings)).status, 200);
    assert.equal((await api.post(helperSettings + '/recheck', { provider: 'cursor_agent' })).status, 200);
    assert.equal((await api.post(install, { provider: 'claude_code' })).status, 400);
    assert.equal((await fetch(api.origin + install, { method: 'POST', body: '{"provider":"cursor_agent"}' })).status, 403);
    assert.equal(calls.length, 0);
    const response = await api.post(install, { provider: 'cursor_agent' }, AbortSignal.timeout(20_000));
    try {
      await started.promise;
      assert.deepEqual(await updates(await api.post(install, { provider: 'cursor_agent' })), [{ issue: 'busy' }]);
      assert.equal(calls.length, 1);
      const [call] = calls;
      assert.equal(win32.basename(call.file), 'powershell.exe');
      assert.deepEqual(call.args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "irm 'https://cursor.com/install?win32=true' | iex"]);
      assert.ok(call.job && call.timeoutMs !== undefined && call.timeoutMs > 0);
      assert.ok(!Object.keys(call.environment).some((name) => name.startsWith('OEP_')));
    } finally { finish.resolve(); }
    const output = await updates(response);
    assert.deepEqual(output.slice(0, -1), [{ stage: 'checking' }, { stage: 'installing' }, { stage: 'working' }, { stage: 'checking' }]);
    assert.deepEqual(output.at(-1), { status: { installation: 'detected', version: cursorVersion, login: 'signedOut' } });
    assert.deepEqual(checks, ['cursor_agent', 'cursor_agent', 'cursor_agent']);
    assert.deepEqual(await updates(await api.post(install, { provider: 'cursor_agent' })), [{ stage: 'checking' }, output.at(-1)]);
    assert.equal(calls.length, 1);
    const settings = await (await api.get(helperSettings)).json();
    assert.equal(settings.find(({ provider }: { provider: string }) => provider === 'cursor_agent').status.version, cursorVersion);
  });
});

test('Gemini uses npm next to Node and installation failures return a short, redacted output tail', { timeout: 75_000, skip: process.platform !== 'win32' }, async () => {
  await withHelperInstaller({ node: true, run: async () => ({ ...success, exit: 1, stdout: 'Earlier line\n'.repeat(8),
    stderr: `Received ${installerSecret}\nAuthorization: Bearer synthetic-private-token\n\x1b[31mSynthetic npm error.\x1b[0m` }) },
  async ({ root, pairURL, calls, checks }) => {
    const api = await webAPI(pairURL());
    const output = await updates(await api.post(install, { provider: 'gemini_cli' }));
    assert.deepEqual(output.at(-1), { issue: 'failed', output: 'Earlier line\nEarlier line\nEarlier line\n[redacted]\n[redacted]\nSynthetic npm error.' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, join(root, 'bin', 'npm.cmd'));
    assert.deepEqual(calls[0].args, ['install', '-g', '@google/gemini-cli']);
    assert.deepEqual(checks, ['gemini_cli']);
  });
});

test('Gemini installation stops before running a process when Node is missing', { timeout: 75_000 }, async () => {
  await withHelperInstaller({}, async ({ pairURL, calls, checks }) => {
    const api = await webAPI(pairURL());
    const output = await updates(await api.post(install, { provider: 'gemini_cli' }));
    assert.deepEqual(output.at(-1), { issue: 'node-missing' });
    assert.equal(calls.length, 0);
    assert.deepEqual(checks, ['gemini_cli']);
  });
});

test('a zero exit code still reports failure when the recheck cannot find the helper', { timeout: 75_000 }, async () => {
  await withHelperInstaller({ appears: false, run: async () => ({ ...success, stdout: `Synthetic installer output\n${installerSecret}` }) },
    async ({ pairURL, checks }) => {
      const api = await webAPI(pairURL());
      const output = await updates(await api.post(install, { provider: 'cursor_agent' }));
      assert.deepEqual(output.at(-1), { issue: 'not-found', output: 'Synthetic installer output\n[redacted]' });
      assert.deepEqual(checks, ['cursor_agent', 'cursor_agent']);
    });
});
