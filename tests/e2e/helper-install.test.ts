import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, win32 } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { zipSync } from 'fflate';
import { windowsPowerShell } from '../../apps/adapter/src/runs/external-direct.ts';
import { installFailureReason, type HelperInstallResult, type InstallStage } from '../../apps/adapter/src/runs/external-install.ts';
import { cursorVersion, helperSettings, installerSecret, success, withHelperInstaller } from './helper-install-fixture.ts';
import { dataDirectory } from './test-data.ts';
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
    // Reading the list starts a check of every helper that was never checked, and reports it as being checked.
    const first = await (await api.get(helperSettings)).json() as { provider: string; checking: boolean }[];
    assert.deepEqual(first.map(({ provider, checking }) => [provider, checking]),
      [['codex_cli', true], ['claude_code', true], ['cursor_agent', true], ['gemini_cli', true], ['antigravity_cli', true], ['copilot_cli', true]]);
    assert.equal((await api.post(helperSettings + '/recheck', { provider: 'cursor_agent' })).status, 200);
    assert.deepEqual(checks.splice(0).sort(), ['antigravity_cli', 'claude_code', 'codex_cli', 'copilot_cli', 'cursor_agent', 'cursor_agent', 'gemini_cli']);
    const checked = await (await api.get(helperSettings)).json() as { checking: boolean; status: { installation: string } }[];
    assert.ok(checked.every(({ checking, status }) => !checking && status.installation === 'missing'));
    assert.equal((await api.post(install, { provider: 'opencode' })).status, 400);
    assert.equal((await api.post(install, { provider: 'antigravity_cli' })).status, 400);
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
    assert.deepEqual(checks, ['cursor_agent', 'cursor_agent']);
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

test('Copilot installs the pinned GitHub Copilot CLI with npm next to Node and reports its version', { timeout: 75_000, skip: process.platform !== 'win32' }, async () => {
  await withHelperInstaller({ node: true }, async ({ root, pairURL, calls, checks }) => {
    const api = await webAPI(pairURL());
    const output = await updates(await api.post(install, { provider: 'copilot_cli' }));
    assert.equal(output.at(-1).status.installation, 'detected', JSON.stringify(output.at(-1)));
    assert.equal(output.at(-1).status.version, '1.2.3');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, join(root, 'bin', 'npm.cmd'));
    assert.deepEqual(calls[0].args, ['install', '-g', '@github/copilot@1.0.119']);
    assert.deepEqual(checks, ['copilot_cli', 'copilot_cli']);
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

const detectedSignedOut = { status: { installation: 'detected', version: '1.2.3', login: 'signedOut' } };

test('Codex without npm installs the official Windows build for the current user, then is detected', { timeout: 75_000 }, async () => {
  await withHelperInstaller({}, async ({ root, pairURL, calls, checks }) => {
    const api = await webAPI(pairURL());
    const output = await updates(await api.post(install, { provider: 'codex_cli' }));
    assert.deepEqual(output.slice(0, -1), [{ stage: 'checking' }, { stage: 'installing' }, { stage: 'working' }, { stage: 'checking' }]);
    assert.deepEqual(output.at(-1), detectedSignedOut);
    assert.equal(calls.length, 1);
    assert.equal(win32.basename(calls[0].file), 'powershell.exe');
    assert.equal(win32.basename(calls[0].args[calls[0].args.indexOf('-File') + 1]), 'install-codex.ps1');
    assert.equal(calls[0].args.at(-1), join(root, 'local', 'Programs', 'OpenAI', 'Codex', 'bin'));
    assert.ok(calls[0].job);
    assert.deepEqual(checks, ['codex_cli', 'codex_cli']);
  });
});

test('Codex and Claude Code use npm when there is one, Claude after its native installer fails', { timeout: 75_000, skip: process.platform !== 'win32' }, async () => {
  await withHelperInstaller({ node: true, run: async ({ args }) => args.at(-1)?.includes('claude.ai') ?
    { ...success, exit: 1, stdout: '', stderr: 'Invoke-RestMethod : The remote name could not be resolved: claude.ai' } : success },
  async ({ root, pairURL, calls }) => {
    const api = await webAPI(pairURL());
    assert.deepEqual((await updates(await api.post(install, { provider: 'codex_cli' }))).at(-1), detectedSignedOut);
    assert.deepEqual(calls.map(({ file, args }) => [file, args]), [[join(root, 'bin', 'npm.cmd'), ['install', '-g', '@openai/codex']]]);
    assert.deepEqual((await updates(await api.post(install, { provider: 'claude_code' }))).at(-1), detectedSignedOut);
    assert.deepEqual(calls.slice(1).map(({ args }) => args.at(-1)), ["irm 'https://claude.ai/install.ps1' | iex", '@anthropic-ai/claude-code']);
  });
});

test('an install failure reports why: no network, a blocked download or a folder without permission', { timeout: 75_000 }, async () => {
  assert.equal(installFailureReason('npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org failed'), 'network');
  assert.equal(installFailureReason('', 'Unable to connect to the remote server'), 'network');
  assert.equal(installFailureReason('npm error code E403\nnpm error 403 Forbidden - GET https://registry.npmjs.org/@openai%2fcodex'), 'blocked');
  assert.equal(installFailureReason('', 'This program is blocked by group policy.'), 'blocked');
  assert.equal(installFailureReason('npm error code EPERM\nnpm error syscall mkdir'), 'permission');
  assert.equal(installFailureReason('Synthetic unexpected error'), 'failed');
  await withHelperInstaller({ run: async () => ({ ...success, exit: 1, stdout: '',
    stderr: `Invoke-RestMethod : The remote name could not be resolved: 'claude.ai'\n${installerSecret}` }) }, async ({ pairURL, calls, checks }) => {
    const api = await webAPI(pairURL());
    const output = await updates(await api.post(install, { provider: 'claude_code' }));
    assert.deepEqual(output.at(-1), { issue: 'network', output: "Invoke-RestMethod : The remote name could not be resolved: 'claude.ai'\n[redacted]" });
    assert.equal(calls.length, 1);
    assert.deepEqual(checks, ['claude_code']);
    const settings = await (await api.get(helperSettings)).json() as { provider: string; enabled: boolean; status: { installation: string } }[];
    const claude = settings.find(({ provider }) => provider === 'claude_code')!;
    assert.equal(claude.status.installation, 'missing');
    assert.equal(claude.enabled, false);
  });
});

test('install-codex.ps1 copies the Windows build of a release into the user folder', { timeout: 60_000, skip: process.platform !== 'win32' }, async () => {
  const root = dataDirectory();
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const archive = Buffer.from(zipSync({ [`codex-${arch}-pc-windows-msvc.exe`]: Buffer.from('Synthetic Codex program'),
    'codex-command-runner.exe': Buffer.from('Synthetic helper program') }));
  const digest = createHash('sha256').update(archive).digest('hex');
  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    if (request.url === '/release' || request.url === '/tampered') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ tag_name: 'rust-v1.2.3', assets: [
        { name: `codex-responses-api-proxy-${arch}-pc-windows-msvc.exe.zip`, browser_download_url: origin + '/wrong' },
        { name: `codex-${arch}-pc-windows-msvc.exe.zip`, browser_download_url: origin + '/codex.zip',
          digest: 'sha256:' + (request.url === '/release' ? digest : '0'.repeat(64)) },
      ] }));
    } else if (request.url === '/codex.zip') response.end(archive);
    else { response.statusCode = 404; response.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const temp = join(root, 'temp');
    mkdirSync(temp);
    const script = fileURLToPath(new URL('../../scripts/windows/install-codex.ps1', import.meta.url));
    const powershell = windowsPowerShell(process.env);
    const env: NodeJS.ProcessEnv = { ...process.env, TEMP: temp, TMP: temp, NO_PROXY: '127.0.0.1' };
    // The synthetic installer only needs system modules for the Windows PowerShell version it runs.
    for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath') delete env[name];
    env.PSModulePath = win32.join(win32.dirname(powershell), 'Modules');
    const run = (destination: string, release: string) => promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive',
      '-ExecutionPolicy', 'Bypass', '-File', script, '-Destination', destination, '-ReleaseUrl', origin + release], { env, windowsHide: true });
    const destination = join(root, 'local', 'Programs', 'OpenAI', 'Codex', 'bin');
    const { stdout } = await run(destination, '/release');
    assert.match(stdout, /Installed Codex rust-v1\.2\.3/);
    assert.equal(readFileSync(join(destination, 'codex.exe'), 'utf8'), 'Synthetic Codex program');
    assert.equal(readFileSync(join(destination, 'codex-command-runner.exe'), 'utf8'), 'Synthetic helper program');
    assert.ok(!existsSync(join(destination, `codex-${arch}-pc-windows-msvc.exe`)));
    // A download that does not match its published SHA-256, or a missing release, is refused with a reason.
    for (const release of ['/tampered', '/missing']) {
      const failed = await run(join(root, 'refused'), release).then(() => undefined, (error: { code: number; stderr: string }) => error);
      assert.equal(failed?.code, 1);
      assert.ok(failed.stderr.trim());
      assert.ok(!existsSync(join(root, 'refused', 'codex.exe')));
    }
  } finally { server.close(); }
});
