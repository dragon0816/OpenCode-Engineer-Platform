import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import filesystem from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cliArgs, cliTextStream, helperDoctorReason, helperDoctorState, type HelperStatus } from '../../apps/adapter/src/runs/external-cli.ts';
import { configuredPathVariable, directExternalHelpers, findHelperCli, helperCommand, runHelperProcess,
  windowsArgument } from '../../apps/adapter/src/runs/external-direct.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { stageGeminiKeyAuth } from '../../apps/adapter/src/runs/external-gemini-auth.ts';
import { windowsCredentials } from '../../apps/adapter/src/runs/custom-mcp-credentials.ts';
import { helperFailure } from '../../apps/adapter/src/runs/external-failure.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { directCliFixture, processGone } from '../fixtures/external-helpers/direct-cli.ts';

const windows = process.platform === 'win32';
const stagedAuth = '{"security":{"auth":{"selectedType":"gemini-api-key"}}}';

function folder(t: TestContext) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'helper-direct-'));
  // Windows can retain an open handle briefly after a test confirms the helper tree has exited.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return root;
}

// A synthetic CLI behind a .cmd launcher, like the ones npm installs.
function syntheticCli(directory: string, name: string, source: string) {
  mkdirSync(directory, { recursive: true });
  const script = join(directory, name + '.mjs');
  writeFileSync(script, source);
  const launcher = join(directory, name + '.cmd');
  writeFileSync(launcher, `@"${process.execPath}" "${script}" %*\r\n`);
  return launcher;
}

test('Antigravity resolves the configured absolute launcher, Windows install and then PATH', { skip: !windows }, async t => {
  const root = folder(t);
  const local = join(root, 'local');
  const installedFolder = join(local, 'agy', 'bin');
  mkdirSync(installedFolder, { recursive: true });
  const installed = join(installedFolder, 'agy.exe');
  writeFileSync(installed, 'Synthetic executable marker');
  const onPath = syntheticCli(join(root, 'bin'), 'agy', '');
  const configured = syntheticCli(join(root, 'selected'), 'selected-agy', '');
  const owner = { LOCALAPPDATA: local, PATH: join(root, 'bin'), OEP_ANTIGRAVITY_CLI_PATH: configured };
  assert.equal(await findHelperCli('antigravity_cli', owner), configured);
  assert.equal(await findHelperCli('antigravity_cli', { ...owner, OEP_ANTIGRAVITY_CLI_PATH: 'selected-agy.cmd' }), installed);
  assert.equal(await findHelperCli('antigravity_cli', { PATH: owner.PATH }), onPath);
  assert.equal(await findHelperCli('antigravity_cli', { PATH: owner.PATH }, false), undefined);
});

const echoCli = `
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('codex-cli 1.2.3');
else if (args.at(-1) === 'status') console.log('Logged in using ChatGPT');
else console.log(JSON.stringify({ args, cwd: process.cwd(), user: userInfo().username, input: readFileSync(0, 'utf8'),
  service: Object.keys(process.env).filter((key) => key.toUpperCase().startsWith('OEP_')) }));
`;

test('helper CLIs are found on the configured path, then the known install locations, then PATH', { skip: !windows }, async (t) => {
  const root = folder(t);
  const onPath = syntheticCli(join(root, 'path bin'), 'codex', echoCli);
  const known = syntheticCli(join(root, 'roaming', 'npm'), 'codex', echoCli);
  const configured = syntheticCli(join(root, 'configured'), 'my-codex', echoCli);
  const base = { PATH: [join(root, 'missing'), join(root, 'path bin')].join(';'), PATHEXT: '.COM;.EXE;.BAT;.CMD', USERPROFILE: root };
  assert.equal(await findHelperCli('codex_cli', base), onPath);
  assert.equal(await findHelperCli('codex_cli', { ...base, APPDATA: join(root, 'roaming') }), known);
  assert.equal(await findHelperCli('codex_cli', { ...base, APPDATA: join(root, 'roaming'), OEP_CODEX_CLI_PATH: configured }), configured);
  // A configured path that is not there falls back to the usual places; without search only the configured path counts.
  assert.equal(await findHelperCli('codex_cli', { ...base, OEP_CODEX_CLI_PATH: join(root, 'gone.cmd') }), onPath);
  assert.equal(await findHelperCli('codex_cli', base, false), undefined);
  assert.equal(await findHelperCli('codex_cli', { ...base, [configuredPathVariable.codex_cli]: configured }, false), configured);
  assert.equal(await findHelperCli('claude_code', base), undefined);
  // Windows environment names are case-insensitive.
  assert.equal(await findHelperCli('codex_cli', { Path: join(root, 'path bin'), UserProfile: root }), onPath);
});

test('a PowerShell CLI on PATH runs with the helper arguments even when PATHEXT omits .ps1', { skip: !windows }, async (t) => {
  const root = folder(t);
  const file = join(root, 'gemini.ps1');
  writeFileSync(file, "if ($args[0] -eq '--version') { '1.2.3' } else { exit 1 }\r\n");
  const owner = { USERPROFILE: root, GEMINI_CLI_HOME: root, PATH: root, PATHEXT: '.EXE;.CMD' };
  assert.equal(await findHelperCli('gemini_cli', owner), file);
  assert.equal(await findHelperCli('gemini_cli', { OEP_GEMINI_CLI_PATH: file }, false), file);
  const executor = new ExternalExecutor(root, directExternalHelpers({ environment: owner }));
  assert.deepEqual(await executor.refresh('gemini_cli', AbortSignal.timeout(20_000)),
    { installation: 'detected', version: '1.2.3', login: 'signedOut' });
});

test('generic agent on PATH must report a Cursor version or be in a Cursor folder', { skip: !windows }, async (t) => {
  const root = folder(t);
  syntheticCli(join(root, 'other'), 'agent', "console.log('agent 1.2.3');");
  const onPath = syntheticCli(join(root, 'bin'), 'agent', "if (!process.env.CURSOR_API_KEY) console.log('2026.11.22-e9042b2');");
  const underCursor = syntheticCli(join(root, 'Cursor', 'bin'), 'agent', 'throw Error()');
  const owner = { USERPROFILE: root, PATH: join(root, 'other'), CURSOR_API_KEY: 'synthetic-cursor-credential' };
  assert.equal(await findHelperCli('cursor_agent', owner), undefined);
  assert.equal(await findHelperCli('cursor_agent', { ...owner, PATH: join(root, 'Cursor') + '\\..\\other' }), undefined);
  assert.equal(await findHelperCli('cursor_agent', { ...owner, PATH: owner.PATH + ';' + join(root, 'bin') }), onPath);
  assert.equal(await findHelperCli('cursor_agent', { ...owner, PATH: join(root, 'Cursor', 'bin') }), underCursor);
});

test('Gemini is found in nvm, Volta and pnpm locations before PATH', { skip: !windows }, async (t) => {
  const root = folder(t);
  const onPath = syntheticCli(join(root, 'bin'), 'gemini', '');
  const owner = { PATH: join(root, 'bin') };
  const locations = [
    [{ NVM_HOME: join(root, 'nvm-a') }, join(root, 'nvm-a', 'v24.10.0')],
    [{ APPDATA: join(root, 'roaming') }, join(root, 'roaming', 'nvm', 'v22.3.0')],
    [{ LOCALAPPDATA: join(root, 'volta') }, join(root, 'volta', 'Volta', 'bin')],
    [{ LOCALAPPDATA: join(root, 'pnpm') }, join(root, 'pnpm', 'pnpm')],
  ] as const;
  assert.equal(await findHelperCli('gemini_cli', owner), onPath);
  for (const [environment, location] of locations) {
    const file = syntheticCli(location, 'gemini', '');
    assert.equal(await findHelperCli('gemini_cli', { ...owner, ...environment }), file);
  }
});

test('Gemini key storage, launch precedence, redaction and removal work with an OAuth profile', { skip: !windows, timeout: 120_000 }, async (t) => {
  const root = folder(t);
  const provider = 'gemini_cli';
  const credentials = windowsCredentials({ GEMINI_API_KEY: 'OEP/TEST/Gemini/' + randomUUID() }, false);
  t.after(() => credentials.writeCredential('GEMINI_API_KEY', null));
  const fake = directCliFixture(root, credentials);
  fake.mode('legacy-gemini');
  const profile = fake.environment.USERPROFILE!;
  const userSettings = join(profile, '.gemini', 'settings.json');
  const oauth = '{"security":{"auth":{"selectedType":"oauth-personal"}}}';
  writeFileSync(userSettings, oauth);
  const systemSettings = join(root, 'synthetic-system.json');
  const system = '{"security":{"auth":{"enforcedType":"gemini-api-key"}}}';
  writeFileSync(systemSettings, system);
  fake.environment.GEMINI_CLI_SYSTEM_SETTINGS_PATH = systemSettings;
  fake.environment.google_genai_use_gca = 'true';
  fake.environment.GOOGLE_GENAI_USE_VERTEXAI = 'true';
  fake.environment.gemini_restricted_mode = 'true';
  fake.environment.google_gemini_base_url = 'https://inherited.example.test';
  writeFileSync(join(profile, '.gemini', '.env'), 'GOOGLE_GEMINI_BASE_URL=https://dotenv.example.test\n');

  const signal = AbortSignal.timeout(110_000);
  const executor = new ExternalExecutor(root, fake.launcher);
  const work = join(root, 'work');
  mkdirSync(join(work, 'folder'), { recursive: true });
  const status = () => executor.refresh(provider, signal);
  const launch = async (key: string | undefined, task: string) => {
    fake.environment.SYNTHETIC_GEMINI_KEY_DIGEST = key && createHash('sha256').update(key).digest('hex');
    const cli = await fake.launcher.connect(provider, signal);
    assert.ok('run' in cli);
    const published: string[] = [];
    const receipt = await cli.run(cliArgs(provider, 'run', undefined, undefined, '0.59.0'),
      { work: { root: work, inode: '' }, inputs: { root: work, inode: '' }, prompt: 'Synthetic owner task ' + task },
      signal, () => {}, undefined, { stdout: cliTextStream(provider, text => published.push(text)) });
    assert.equal(receipt.orphans, 0);
    assert.equal(existsSync(join(work, '.gemini')), false, 'auth settings were cleaned up after the CLI exited');
    if (key) {
      assert.deepEqual(published, [], 'raw output containing a credential must never reach the streaming parser');
      const visible = JSON.stringify({ receipt, runs: fake.runs(), status: executor.status(provider) });
      assert.equal(visible.includes(key) || visible.includes(JSON.stringify(key).slice(1, -1)), false);
      assert.match(receipt.stdout, /\[redacted\]/);
    } else if (receipt.exit === 0) {
      assert.deepEqual(published, [JSON.parse(receipt.stdout).response], 'the same Gemini protocol publishes text without a key');
    }
    return receipt;
  };
  assert.equal((await status()).account, 'synthetic@example.test');
  const inherited = 'synthetic-fallback-gemini';
  fake.environment.google_api_key = inherited;
  assert.equal((await status()).account, 'synthetic@example.test');
  assert.equal((await launch(undefined, 'reply')).exit, 0);
  fake.environment.GEMINI_API_KEY = 'synthetic-gemini-environment';
  assert.equal((await status()).geminiKeySource, 'environment');
  assert.equal((await launch(fake.environment.GEMINI_API_KEY, 'reply')).exit, 0);
  const stored = 'synthetic-gemini"\\credential';
  assert.equal((await executor.authenticate(provider, { action: 'key', key: stored }, signal)).geminiKeySource, 'stored');
  assert.equal((await launch(stored, 'reply')).exit, 0);
  const failed = await launch(stored, 'reports key error');
  assert.equal(failed.exit, 1);
  const failure = helperFailure(provider, failed);
  assert.equal(failure.code, 'external-cli-sign-in');
  assert.match(failure.diagnostics.stderr ?? '', /\[redacted\]/);

  const replacement = 'synthetic-replacement-gemini';
  await executor.authenticate(provider, { action: 'key', key: replacement }, signal);
  assert.equal((await launch(replacement, 'reply')).exit, 0);
  assert.equal((await executor.authenticate(provider, { action: 'remove-key' }, signal)).geminiKeySource, 'environment');
  assert.deepEqual(credentials.readCredentials(['GEMINI_API_KEY']), {});
  delete fake.environment.GEMINI_API_KEY;
  assert.equal((await status()).account, 'synthetic@example.test');
  await executor.authenticate(provider, { action: 'logout' }, signal);
  assert.equal((await status()).geminiKeySource, 'google-environment');
  assert.equal((await launch(inherited, 'reply')).exit, 0);
  delete fake.environment.google_api_key;
  writeFileSync(join(profile, '.gemini', 'oauth_creds.json'), '{"access_token":"synthetic"}');
  writeFileSync(join(profile, '.gemini', 'google_accounts.json'), '{"active":"synthetic@example.test"}');
  assert.equal((await status()).account, 'synthetic@example.test');
  assert.equal(helperFailure(provider, await launch(undefined, 'reports code assist retirement')).code, 'external-cli-gemini-google-discontinued');
  assert.ok(fake.probes.every(({ args }) => !args.length || args.includes('--version') || args.includes('--help') ||
    JSON.stringify(args) === JSON.stringify(['--list-models', '--output-format', 'json'])));
  assert.equal(readFileSync(userSettings, 'utf8'), oauth);
  assert.equal(readFileSync(systemSettings, 'utf8'), system);
});

test('a failed Gemini credential read leaves Google sign-in and environment keys available', { skip: !windows }, async (t) => {
  const root = folder(t);
  const provider = 'gemini_cli';
  let reads: Error | undefined = new Error('synthetic-access-failure');
  const fake = directCliFixture(root, {
    readCredentials: () => { if (reads) throw reads; return {}; },
    writeCredential() { assert.fail('the fallback must not write a credential'); },
  });
  fake.mode('legacy-gemini');
  const executor = new ExternalExecutor(root, fake.launcher);
  const signal = AbortSignal.timeout(60_000);
  const status = () => executor.refresh(provider, signal);
  const oauth = await status();
  assert.equal(oauth.account, 'synthetic@example.test');
  assert.equal(oauth.geminiKeyReadFailed, true);
  assert.equal(helperDoctorReason(oauth), 'gemini-key-read-failed');
  const work = join(root, 'work');
  mkdirSync(join(work, 'folder'), { recursive: true });
  const cli = await fake.launcher.connect(provider, signal);
  assert.ok('run' in cli);
  const launch = () => cli.run(cliArgs(provider, 'run', undefined, undefined, '0.59.0'), {
    work: { root: work, inode: '' }, inputs: { root: work, inode: '' }, prompt: 'Synthetic owner task reply',
  }, signal, () => {});
  const oauthReply = await launch();
  assert.equal(oauthReply.exit, 0, oauthReply.stderr);
  const fallback = 'synthetic-env-fallback';
  fake.environment.GEMINI_API_KEY = fallback;
  fake.expectGeminiKey(fallback);
  reads = Object.assign(new Error('synthetic-timeout'), { code: 'ETIMEDOUT' });
  const environment = await status();
  assert.equal(environment.geminiKeySource, 'environment');
  assert.equal(environment.geminiKeyReadFailed, true);
  const keyedReply = await launch();
  assert.equal(keyedReply.exit, 0, keyedReply.stderr);
  assert.match(keyedReply.stdout, /\[redacted\]/);
  reads = undefined;
  assert.equal((await status()).geminiKeyReadFailed, undefined);
});

test('Gemini retries a locked staged settings file and refuses to remove unexpected copy contents', async (t) => {
  const root = folder(t);
  const directory = join(root, '.gemini');
  const file = join(directory, 'settings.json');
  const dispose = await stageGeminiKeyAuth(root);
  const unlink = filesystem.unlink;
  let attempts = 0;
  let lock = 'once';
  t.mock.method(filesystem, 'unlink', async (path: string) => {
    if (path === file && (++attempts === 1 || lock === 'always')) throw Object.assign(new Error('synthetic lock'), { code: 'EPERM' });
    return unlink(path);
  });
  await dispose();
  assert.equal(attempts, 2);
  assert.equal(existsSync(directory), false);

  mkdirSync(directory);
  writeFileSync(file, stagedAuth);
  lock = 'always';
  await assert.rejects(async () => stageGeminiKeyAuth(root), { code: 'external-gemini-copy-reset' });
  assert.equal(attempts, 6);
  assert.equal(readFileSync(file, 'utf8'), stagedAuth);
  lock = 'once';
  writeFileSync(file, stagedAuth + '\n');
  await assert.rejects(async () => stageGeminiKeyAuth(root), { code: 'external-gemini-copy-reset' });
  assert.equal(readFileSync(file, 'utf8'), stagedAuth + '\n');
  writeFileSync(file, stagedAuth);
  const extra = join(directory, 'synthetic-extra.txt');
  writeFileSync(extra, 'keep this file');
  await assert.rejects(async () => stageGeminiKeyAuth(root), { code: 'external-gemini-copy-reset' });
  assert.equal(readFileSync(extra, 'utf8'), 'keep this file');
  assert.equal(readFileSync(file, 'utf8'), stagedAuth);
});

test('command lines keep every argument intact through .cmd launchers', () => {
  assert.equal(windowsArgument('plain'), '"plain"');
  assert.equal(windowsArgument('say "hi"'), '"say \\"hi\\""');
  assert.equal(windowsArgument('C:\\folder\\'), '"C:\\folder\\\\"');
  const direct = helperCommand('C:\\Tools\\codex.exe', ['--version'], { SystemRoot: 'C:\\Windows' });
  assert.deepEqual([direct.file, direct.args, direct.verbatim], ['C:\\Tools\\codex.exe', ['--version'], false]);
  const shim = helperCommand('C:\\Users\\A B\\npm\\codex.cmd', ['a&b'], { SystemRoot: 'C:\\Windows' });
  assert.equal(shim.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(shim.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(shim.verbatim, true);
  assert.equal(shim.args[3], '"C:\\Users\\A^ B\\npm\\codex.cmd ^^^"a^^^&b^^^""');
  const script = helperCommand('C:\\Tools A\\gemini.ps1', ['--version'], { SystemRoot: 'C:\\Windows' });
  assert.equal(script.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(script.args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', 'C:\\Tools A\\gemini.ps1', '--version']);
});

test('a fake CLI found on PATH runs directly as the owner in the work folder, with no isolation in its status',
  { skip: !windows, timeout: 120_000 }, async (t) => {
    const root = folder(t);
    syntheticCli(join(root, 'bin'), 'codex', echoCli);
    const work = join(root, 'project', 'work');
    mkdirSync(work, { recursive: true });
    const environment = { SystemRoot: process.env.SystemRoot!, PATH: join(root, 'bin'), USERPROFILE: root,
      OEP_LITELLM_SYNTHETIC_KEY: 'synthetic-service-key' };
    // search: true looks on PATH like a terminal. The PATH here holds only the synthetic CLI.
    const launcher = directExternalHelpers({ environment, search: true });
    const executor = new ExternalExecutor(join(root, 'web'), launcher);
    const status: HelperStatus = await executor.refresh('codex_cli', AbortSignal.timeout(60_000));
    assert.deepEqual(status, { installation: 'detected', version: '1.2.3', login: 'signedIn' });
    assert.deepEqual([helperDoctorState(status), helperDoctorReason(status)], ['ok', undefined]);
    const cli = await launcher.connect('codex_cli', AbortSignal.timeout(10_000));
    assert.ok('run' in cli);
    let released = false;
    const receipt = await cli.run(cliArgs('codex_cli', 'run'), { work: { root: work, inode: '' }, inputs: { root: join(work, 'oep-inputs'), inode: '' },
      scratch: { root: join(root, 'project', 'scratch'), inode: '' }, prompt: 'Synthetic owner task' }, AbortSignal.timeout(60_000),
    () => { released = true; }, 60_000);
    assert.equal(released, true);
    assert.deepEqual([receipt.exit, receipt.orphans], [0, 0]);
    const seen = JSON.parse(receipt.stdout) as { args: string[]; cwd: string; user: string; input: string; service: string[] };
    assert.deepEqual(seen.args, cliArgs('codex_cli', 'run'));
    assert.equal(seen.cwd.toLowerCase(), work.toLowerCase());
    assert.equal(seen.user, userInfo().username);
    assert.equal(seen.input, 'Synthetic owner task');
    assert.deepEqual(seen.service, []);

    // Doctor reports a CLI that is not found, or found but signed out, without isolation reasons.
    const missing = await new ExternalExecutor(join(root, 'web'), directExternalHelpers({ environment: { ...environment, PATH: '' } }))
      .refresh('codex_cli', AbortSignal.timeout(10_000));
    assert.deepEqual(missing, { installation: 'missing', login: 'unknown' });
    assert.deepEqual([helperDoctorState(missing), helperDoctorReason(missing)], ['degraded', 'not-found']);
    assert.equal(helperDoctorReason({ installation: 'detected', version: '1.2.3', login: 'signedOut' }), 'signed-out');
    assert.equal(helperDoctorState({ installation: 'unknown', login: 'unknown' }), 'unknown');
  });

test('cancelling a helper ends the CLI and every process it started', { skip: !windows, timeout: 120_000 }, async (t) => {
  const root = folder(t);
  const marker = join(root, 'pids.json');
  const tree = syntheticCli(join(root, 'bin'), 'tree', `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const [role] = process.argv.slice(2);
if (role === 'grandchild') setInterval(() => {}, 1000);
else if (role === 'child') {
  const grandchild = spawn(process.execPath, [process.argv[1], 'grandchild'], { stdio: 'ignore', windowsHide: true });
  grandchild.once('spawn', () => writeFileSync(${JSON.stringify(marker)}, JSON.stringify([process.pid, grandchild.pid])));
  setInterval(() => {}, 1000);
} else {
  spawn(process.execPath, [process.argv[1], 'child'], { stdio: 'ignore', windowsHide: true }).unref();
  setInterval(() => {}, 1000);
}
`);
  const stop = new AbortController();
  const running = runHelperProcess({ file: tree, args: [], cwd: root, environment: { SystemRoot: process.env.SystemRoot!, PATH: '' },
    signal: stop.signal, timeoutMs: 90_000, input: '', job: true });
  const pids = await until(async () => {
    try { return JSON.parse(readFileSync(marker, 'utf8')) as number[]; }
    catch { return undefined; }
  }, 60_000);
  assert.equal(pids.length, 2);
  assert.equal(pids.some(processGone), false);
  stop.abort();
  const receipt = await running;
  assert.deepEqual([receipt.exit, receipt.orphans], [null, 0]);
  await until(async () => pids.every(processGone) || undefined, 10_000);
});
