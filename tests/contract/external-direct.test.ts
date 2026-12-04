import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cliArgs, helperDoctorReason, helperDoctorState, type HelperStatus } from '../../apps/adapter/src/runs/external-cli.ts';
import { configuredPathVariable, directExternalHelpers, findHelperCli, helperCommand, runHelperProcess,
  windowsArgument } from '../../apps/adapter/src/runs/external-direct.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { processGone } from '../fixtures/external-helpers/direct-cli.ts';

const windows = process.platform === 'win32';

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
