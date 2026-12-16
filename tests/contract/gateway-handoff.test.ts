import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { zipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { gatewaySetup } from '../../apps/adapter/src/http/gateway-setup.ts';
import { describeTurnError } from '../../apps/adapter/src/http/messages.ts';
import { BuiltinGateway } from '../../apps/adapter/src/llm-gateway/control.ts';
import { gatewayAliases, gatewayCredentialNames, localGatewayRestartMessage, savedRemoteGatewayNames, startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { gatewayBuiltinSetupFile, gatewayHandoffStatusFile, gatewayRemoteSetupFile } from '../../packages/contracts/src/gateway-handoff.ts';
import { applyGatewayHandoff, findGateway, gatewayInstallerExit, inspectGatewayChoice, parseGatewayHandoff, parseGatewayManifest,
  prepareGateway, readGatewayKey, selectLocalGateway } from '../../scripts/windows/gateway-handoff.ts';
import { litellmConfigPath, litellmPort, taskScriptFolders, writeDetectedHandoff } from '../../apps/adapter/src/llm-gateway/detect.ts';
import type { LocalGatewaySignals } from '../../apps/adapter/src/llm-gateway/detect.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { webAPI } from '../e2e/web-api.ts';
import { desktopSetupArchive } from '../fixtures/desktop-setup-archive.ts';

const exec = promisify(execFile);
const setup = resolve('scripts/windows/Install-OEPDesktop.ps1');
const handoffTool = new URL('../../scripts/windows/gateway-handoff.ts', import.meta.url).href;
const gatewayTool = new URL('../../apps/adapter/src/opencode/gateway.ts', import.meta.url).href;
const fixtureUrl = 'http://127.0.0.1:4000';
const defaultModel = 'synthetic-default';
const installDir = 'C:\\Gateway Fixture';


// Writes an intact installed version folder and the current.json that names it.
function installedVersion(install: string, version: string) {
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const data = Buffer.from('synthetic release ' + version);
  const manifest = Buffer.from(JSON.stringify({ format: 1, platform: 'windows-x64', variant: 'desktop', version,
    files: [{ path: 'data.txt', size: data.length, sha256: digest(data) }] }));
  mkdirSync(dirname(join(install, version, 'config/release.manifest.json')), { recursive: true });
  writeFileSync(join(install, version, 'data.txt'), data);
  writeFileSync(join(install, version, 'config/release.manifest.json'), manifest);
  writeFileSync(join(install, 'current.json'), JSON.stringify({ version, manifestSha256: digest(manifest) }));
}

test('the verified legacy pack supports RemoteSigned without unblocking unrelated files', { skip: process.platform !== 'win32' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-pack-zone-'));
  try {
    const archive = join(root, 'gateway.zip');
    const destination = join(root, 'expanded');
    mkdirSync(destination);
    const own = join(destination, 'installer.ps1');
    const unrelated = join(destination, 'unrelated.ps1');
    const zone = '[ZoneTransfer]\r\nZoneId=3\r\n';
    const bytes = zipSync({ 'installer.ps1': Buffer.from("[Console]::WriteLine('synthetic installer')\n") });
    writeFileSync(archive, bytes);
    writeFileSync(archive + ':Zone.Identifier', zone);
    writeFileSync(unrelated, 'exit 1\n');
    writeFileSync(unrelated + ':Zone.Identifier', zone);
    const ps = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const switches = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File'];
    const expand = resolve('scripts/windows/Expand-OEPGatewayPack.ps1');
    const options = { cwd: root, windowsHide: true, timeout: 30_000 };
    await assert.rejects(exec(ps, [...switches, expand, archive, '0'.repeat(64), destination], options),
      { code: 11 });
    assert.equal(existsSync(own), false);
    await exec(ps, [...switches, expand, archive, createHash('sha256').update(bytes).digest('hex'), destination], options);
    assert.equal((await exec(ps, [...switches, own], options)).stdout.trim(), 'synthetic installer');
    assert.equal(readFileSync(unrelated + ':Zone.Identifier', 'utf8'), zone);
    assert.equal(readFileSync(archive + ':Zone.Identifier', 'utf8'), zone);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
const keyName = 'GATEWAY_KEY';
const handoff = {
  formatVersion: 1, baseUrl: fixtureUrl, healthUrl: fixtureUrl + '/health/liveliness',
  keyFile: installDir + '\\.env', keyName, defaultModel, installDir, version: '1.0.0',
};
const manifest = {
  formatVersion: 1, name: 'Gateway fixture', version: '1.0.0', archive: 'fixture.zip', sha256: '0'.repeat(64),
  installer: 'setup/install.ps1', installerArgs: [], defaultInstallDir: installDir, healthUrl: handoff.healthUrl,
};

test('gateway pack manifest requires the contract fields and safe Windows paths', () => {
  assert.deepEqual(parseGatewayManifest(manifest), {
    archive: manifest.archive, sha256: manifest.sha256, installer: manifest.installer, installerArgs: [],
  });
  for (const key of Object.keys(manifest)) {
    const value: Record<string, unknown> = { ...manifest };
    delete value[key];
    assert.equal(parseGatewayManifest(value), undefined, key);
  }
  for (const installer of ['../install.ps1', 'setup\\..\\install.ps1', 'setup/./install.ps1', '/install.ps1',
    'C:\\install.ps1', 'C:install.ps1', '\\\\remote\\share\\install.ps1', 'setup/aux/install.ps1', 'setup/install.cmd']) {
    assert.equal(parseGatewayManifest({ ...manifest, installer }), undefined, installer);
  }
  for (const archive of ['../fixture.zip', 'C:\\fixture.zip', '//remote/fixture.zip', 'folder/fixture.zip', 'fixture.zip ', 'NUL.zip']) {
    assert.equal(parseGatewayManifest({ ...manifest, archive }), undefined, archive);
  }
  for (const fields of [{ formatVersion: '1' }, { sha256: 'g'.repeat(64) }, { installerArgs: 'arg' }, { installerArgs: [7] }]) {
    assert.equal(parseGatewayManifest({ ...manifest, ...fields }), undefined);
  }
});

test('gateway handoff accepts no key reference and validates references when provided', () => {
  assert.deepEqual(parseGatewayHandoff(handoff), {
    baseUrl: handoff.baseUrl, healthUrl: handoff.healthUrl, keyFile: handoff.keyFile, keyName, defaultModel, installDir: handoff.installDir,
  });
  assert.ok(parseGatewayHandoff({ ...handoff, defaultModel: undefined }));
  assert.ok(parseGatewayHandoff({ ...handoff, keyFile: undefined, keyName: undefined }));
  for (const key of Object.keys(handoff).filter(name => name !== 'defaultModel')) {
    const value: Record<string, unknown> = { ...handoff };
    delete value[key];
    assert.equal(parseGatewayHandoff(value), undefined, key);
  }
  for (const fields of [{ keyFile: '.env' }, { keyFile: 'C:.env' }, { keyName: 'KEY=unexpected' },
    { baseUrl: 'http://example.test#fragment' }, { healthUrl: 'http://user@example.test' }, { defaultModel: 17 }]) {
    assert.equal(parseGatewayHandoff({ ...handoff, ...fields }), undefined);
  }
});

test('gateway key reader matches only the named assignment and accepts CRLF, BOM and paired quotes', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, '.env');
  const marker = randomUUID();
  for (const quote of ["'", '"', '']) {
    writeFileSync(path, '\uFEFFOTHER_VAR=ignored\r\n#GATEWAY_KEY=ignored\r\nGATEWAY_KEY_OTHER=ignored\r\n' +
      keyName + '=' + quote + marker + quote + '\r\n');
    assert.ok(await readGatewayKey(path, keyName) === marker);
    assert.equal(await readGatewayKey(path, 'NOT_PRESENT'), undefined);
  }
  writeFileSync(path, '\uFEFF' + keyName + '="' + marker + '"\r\n');
  assert.ok(await readGatewayKey(path, keyName) === marker);
});

test('gateway installer result maps documented exit codes', () => {
  assert.deepEqual([0, 10, 20, 30, 40, 42, null].map(gatewayInstallerExit), [
    'installer-ok', 'sign-in-pending', 'health-failed', 'copy-failed', 'port-busy', 'installer-other', 'installer-other',
  ]);
});

test('an open health route or valid handoff skips the pack', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const handoffPath = join(root, 'handoff.json');
  writeFileSync(join(root, 'oep-gateway-pack.json'), 'invalid pack');
  assert.equal(await prepareGateway(root, handoffPath, async (target, init) => {
    assert.equal(target, handoff.healthUrl);
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.headers, undefined);
    return new Response(null, { status: 200 });
  }, {}), 'detected');
  writeFileSync(handoffPath, '\uFEFF' + JSON.stringify({ ...handoff, healthUrl: fixtureUrl + '/other-health' }));
  assert.equal(await prepareGateway(root, handoffPath, async (target) => {
    assert.equal(target, fixtureUrl + '/other-health');
    throw new Error('unavailable');
  }, {}), 'detected');
});

test('loopback connection refusal reports a gateway restart without retrying the relay request', async (t) => {
  let requests = 0;
  const traces: unknown[] = [];
  const alias = gatewayAliases[0];
  const relay = await startGateway({
    url: 'http://[::1]:4000/v1', key: randomUUID(), alias, trace: value => traces.push(value.error),
    fetch: async () => { requests++; throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); },
  });
  t.after(() => relay.close());
  const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: alias, messages: [] }) });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: { message: localGatewayRestartMessage } });
  assert.equal(describeTurnError(localGatewayRestartMessage).code, 'local-gateway-restarting');
  assert.deepEqual(traces, ['local-gateway-restarting']);
  assert.equal(requests, 1);
});

test('desktop setup installs OEP after each synthetic gateway pack outcome', { skip: process.platform !== 'win32' }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'src');
  const windows = join(source, 'scripts', 'windows');
  mkdirSync(windows, { recursive: true });
  copyFileSync(process.execPath, join(source, 'OEP.exe'));
  writeFileSync(join(source, 'package.json'), '{"type":"module"}');
  writeFileSync(join(windows, 'Install-OEP.ps1'), String.raw`
param($Source, $InstallRoot, $DataRoot, [switch]$SetupProgress, [switch]$VerifiedPayload)
$ErrorActionPreference = 'Stop'
if (!$SetupProgress) { exit 78 }
$target = Join-Path $InstallRoot '1.0.0'
[void][IO.Directory]::CreateDirectory("$target\scripts\windows")
[void][IO.Directory]::CreateDirectory($DataRoot)
New-Item -ItemType HardLink -Path "$target\OEP.exe" -Target "$Source\OEP.exe" | Out-Null
Copy-Item -LiteralPath "$Source\package.json" -Destination $target
Copy-Item -LiteralPath "$Source\scripts\windows\gateway-handoff.ts" -Destination "$target\scripts\windows"
[IO.File]::WriteAllText("$InstallRoot\current.json", '{"version":"1.0.0"}')
[Console]::WriteLine('OEP-PROGRESS inventory 4200 13600')
[Console]::WriteLine('OEP-PROGRESS ' + $env:FIXTURE_SECRET + ' 1 2')
Write-Output 'OEP fixture installed'
`);
  writeFileSync(join(windows, 'gateway-handoff.ts'), `
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { applyGatewayHandoff, gatewayHomes, inspectGatewayChoice, prepareGateway } from ${JSON.stringify(handoffTool)};
import { gatewayCredentialNames } from ${JSON.stringify(gatewayTool)};
const [action, location, prior] = process.argv.slice(2);
const path = join(process.env.LOCALAPPDATA, 'oep-gateway', 'handoff.json');
// The fixture's homes live under the temporary LOCALAPPDATA; this computer's own processes and tasks stay out.
const homes = { ...gatewayHomes(), signals: undefined };
const fixtureFetch = (target, init) =>
  fetch(target === ${JSON.stringify(handoff.healthUrl)} ? process.env.FIXTURE_GATEWAY + '/not-ready' : target, init);
if (action === 'inspect') console.log(JSON.stringify(await inspectGatewayChoice(location, path, undefined, homes, fixtureFetch)));
else if (action === 'prepare') console.log(await prepareGateway(location, path, fixtureFetch, homes));
else {
  const values = {};
  const stage = await applyGatewayHandoff(location, path, prior, {
    readCredentials: () => ({ ...values }),
    writeCredential: (name, value) => { values[name] = value; },
  }, fetch, homes);
  if (Object.keys(values).length) {
    const [address, key] = gatewayCredentialNames;
    const expected = await readFile(join(process.env.LOCALAPPDATA, 'test-key'), 'utf8');
    await writeFile(join(location, 'credentials.json'), JSON.stringify({
      names: Object.keys(values), url: values[address], matchingKey: values[key] === expected,
    }));
  }
  console.log(stage);
}
`);
  const archiveArgs = desktopSetupArchive(root, source, '1.0.0');
  const marker = randomUUID();
  const calls: string[] = [];
  let modelListed = true;
  const server = createServer((req, res) => {
    calls.push(req.url!);
    if (req.url === '/health/liveliness') return res.writeHead(200).end();
    if (req.url === '/v1/models' && req.headers.authorization === 'Bearer ' + marker) {
      const ids = ['synthetic-other', ...(modelListed ? [defaultModel] : [])];
      return res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: ids.map(id => ({ id })) }));
    }
    return res.writeHead(404).end();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const powerShell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');

  const scenarios = { ok: 'installer-ok', existing: 'detected', 'already-attempted': 'detected', 'missing-default': 'installer-ok',
    absent: 'pack-absent', hash: 'pack-hash-mismatch', traversal: 'pack-extract-failed', 'sign-in': 'sign-in-pending' } as const;
  for (const [scenario, prepared] of Object.entries(scenarios)) {
    await t.test(scenario, async () => {
      calls.length = 0;
      modelListed = scenario !== 'missing-default';
      const folder = join(root, scenario);
      const local = join(folder, 'local');
      const gw = join(local, 'oep-gateway');
      const data = join(folder, 'data');
      const install = join(folder, 'app');
      const log = join(folder, 'setup.log');
      const file = join(gw, '.env');
      const keyFile = 'OTHER=ignore\r\n' + keyName + '="' + marker + '"\r\n';
      const json = JSON.stringify({ ...handoff, baseUrl: origin + '/v1', healthUrl: origin + '/health/liveliness',
        keyFile: file, installDir: gw });
      mkdirSync(local, { recursive: true });
      writeFileSync(join(local, 'test-key'), marker);
      if (scenario === 'existing' || scenario === 'already-attempted') {
        mkdirSync(gw);
        writeFileSync(file, keyFile);
        writeFileSync(join(gw, 'handoff.json'), json);
      }
      if (scenario === 'already-attempted') {
        mkdirSync(data);
        writeFileSync(join(data, gatewayHandoffStatusFile), 'not-running');
      }
      if (scenario !== 'absent') {
        const packScript = String.raw`
param([string]$Description)
$ErrorActionPreference = 'Stop'
if ($Description -cne 'fixture argument with spaces') { exit 77 }
$gateway = Join-Path $env:LOCALAPPDATA 'oep-gateway'
[void][IO.Directory]::CreateDirectory($gateway)
[IO.File]::WriteAllText("$gateway\.env", '${keyFile.trimEnd()}' + [Environment]::NewLine)
[IO.File]::WriteAllText("$gateway\handoff.json", '${json}')
[Console]::Out.WriteLine('${marker}')
[Console]::Error.WriteLine('${marker}')
exit ${scenario === 'sign-in' ? 10 : 0}
`;
        const files = { [manifest.installer]: Buffer.from(packScript),
          ...(scenario === 'traversal' && { '../escaped.txt': Buffer.from('synthetic') }) };
        const archive = zipSync(files);
        writeFileSync(join(folder, manifest.archive), archive);
        writeFileSync(join(folder, 'oep-gateway-pack.json'), JSON.stringify({ ...manifest,
          installerArgs: ['-Description', 'fixture argument with spaces'],
          sha256: scenario === 'hash' ? manifest.sha256 : createHash('sha256').update(archive).digest('hex') }));
      }
      const zh = scenario === 'existing' || scenario === 'absent';
      const { stdout, stderr } = await exec(powerShell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', setup, ...archiveArgs, '-SetupDirectory', folder, '-Log', log, '-InstallRoot', install, '-DataRoot', data,
        '-InstallerLanguage', zh ? '1028' : '1033', '-Silent'], {
        env: { ...process.env, TEMP: root, TMP: root, LOCALAPPDATA: local, OEP_DATA_DIR: data, OEP_REPO_ROOT: resolve('.'),
          FIXTURE_GATEWAY: origin, FIXTURE_SECRET: marker },
        encoding: 'utf16le',
        windowsHide: true,
      });
      const setupLog = readFileSync(log, 'utf8');
      assert.ok(![setupLog, stdout, stderr].some(output => output.includes(marker)), 'Gateway key escaped setup');
      assert.ok(existsSync(join(install, 'current.json')));
      const expected = scenario === 'ok' || scenario === 'existing' ? 'configured' : scenario === 'missing-default' ? 'select-model' :
        scenario === 'already-attempted' ? 'already-attempted' : prepared;
      const lines = zh
        ? ['步驟 3/6：檢查是否已有 Gateway', '步驟 4/6：核對解開的檔案清單及大小 4,200 / 13,600（31%）', '步驟 6/6：設定 Gateway 連線']
        : ['Step 3/6: Check for an existing gateway', 'Step 4/6: Check the extracted file inventory and sizes 4,200 / 13,600 (31%)',
          'Step 6/6: Configure the gateway connection'];
      for (const line of lines) {
        assert.ok(stdout.includes(line), line);
        assert.ok(setupLog.includes(line), line);
      }
      assert.ok(!stdout.includes('OEP fixture installed'));
      assert.ok(!stdout.includes('OEP-PROGRESS'));
      assert.match(setupLog, new RegExp('gateway prepare ' + prepared + '[\\s\\S]+> Install-OEP\\.ps1[\\s\\S]+' +
        'OEP fixture installed[\\s\\S]+gateway apply ' + expected));
      if (scenario === 'already-attempted') {
        assert.equal(readFileSync(join(data, gatewayHandoffStatusFile), 'utf8'), 'not-running');
        assert.ok(!existsSync(join(data, 'credentials.json')));
        assert.ok(!calls.includes('/v1/models'));
        return;
      }
      assert.equal(readFileSync(join(data, gatewayHandoffStatusFile), 'utf8'), expected);
      if (expected !== 'configured' && expected !== 'select-model') {
        assert.ok(!existsSync(join(data, 'credentials.json')));
        assert.ok(!calls.includes('/v1/models'));
        return;
      }
      assert.ok(calls.includes('/v1/models'));
      assert.ok(!calls.includes('/v1/v1/models'));
      if (scenario === 'existing') assert.ok(calls.includes('/health/liveliness'));
      assert.deepEqual(JSON.parse(readFileSync(join(data, 'credentials.json'), 'utf8')), {
        names: [...gatewayCredentialNames], url: origin + '/v1', matchingKey: true,
      });
      const db = join(data, 'web', 'web.sqlite');
      assert.ok(!readFileSync(db).includes(Buffer.from(marker)));
      const store = new WebStore(db);
      try {
        assert.equal(store.gatewayConnectionChanged(), true);
        if (expected === 'select-model') {
          assert.equal(store.gatewayHandoffNeedsModel(), true);
          assert.equal(store.defaultAlias(), undefined);
        } else {
          assert.equal(store.gatewayHandoffNeedsModel(), false);
          assert.deepEqual(store.modelSelection(gatewayAliases), { ids: [defaultModel], defaultAlias: defaultModel });
        }
      } finally { store.close(); }
    });
  }
});

test('gateway first-run bootstrap reports the sign-in-pending result', async (t) => {
  const data = mkdtempSync(join(tmpdir(), 'gw-'));
  writeFileSync(join(data, gatewayHandoffStatusFile), 'sign-in-pending');
  writeFileSync(join(data, gatewayBuiltinSetupFile), 'local');
  const home = join(data, 'gateway');
  mkdirSync(home);
  writeFileSync(join(home, 'gateway.json'), '{"port":4100}');
  const builtinGateway = new BuiltinGateway({ home, platform: 'linux', cli: async () => ({ code: 0, json: {
    ok: true, state: 'stopped', managed: true, configured: true, port: 4100, token: { present: false },
  } }) });
  const web = join(data, 'web');
  mkdirSync(web);
  const runtime = {
    root: web, version: '2.3.2', alias: gatewayAliases[0], aliases: gatewayAliases, builtInAliases: gatewayAliases,
    credentialsConfigured: false, aliasHealth: () => [], gatewayObservation: () => ({}),
    redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime;
  const service = await startAdapter(web, runtime, () => {}, false, () => {}, undefined, undefined, undefined, undefined,
    { dataRoot: data, builtinGateway, gatewayCredentials: { readCredentials: () => ({}), writeCredential: () => assert.fail('Unexpected write') } });
  t.after(async () => { await service.close(); rmSync(data, { recursive: true, force: true }); });
  const api = await webAPI(service.pairURL());
  const bootstrap = await (await api.get('/api/bootstrap')).json();
  assert.equal(bootstrap.gatewaySetup, 'required');
  assert.equal(bootstrap.gatewayHandoffStage, 'sign-in-pending');
  assert.equal(bootstrap.gatewayBuiltinSetup, true);
  const settings = await (await api.get('/api/settings/llm-gateway')).json();
  assert.deepEqual([settings.port, settings.state, settings.tokenPresent], [4100, 'stopped', false]);
  const doctor = await api.post('/api/doctor/v1/status', { area: 'gateway' });
  assert.equal(doctor.status, 200);
  assert.equal((await doctor.json()).values.handoffStage, 'sign-in-pending');
  const locale = readFileSync(new URL('../../apps/web/src/i18n/zh-TW.js', import.meta.url), 'utf8');
  assert.match(locale, /'gateway.handoff-sign-in-pending': "本機 Gateway 尚未登入公司帳號/);
});

test('setup defaults to the built-in gateway or the current remote connection', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'handoff.json');
  const fetchGateway: typeof fetch = async () => new Response(null, { status: 503 });
  const inspect = (url?: string) => inspectGatewayChoice(root, path, url, {}, fetchGateway);
  assert.equal((await inspect()).defaultMode, 'local');
  const remote = await inspect('https://gateway.example.invalid:8443/gateway/v1');
  assert.equal(remote.defaultMode, 'remote');
  assert.equal(remote.currentMode, 'remote');
  assert.ok(!JSON.stringify(remote).includes('/gateway/v1'));
  const otherKey = join(root, 'foreign.env');
  writeFileSync(otherKey, 'LITELLM_MASTER_KEY=fixture');
  writeFileSync(path, JSON.stringify({ ...handoff, keyFile: otherKey }));
  const foreign = await inspectGatewayChoice(root, path, undefined, {}, async () => new Response(null, { status: 200 }));
  assert.equal(foreign.defaultMode, 'local');
  assert.equal(foreign.existingLocal, true);
  assert.equal((await inspect('https://gateway.example.invalid/v1')).defaultMode, 'remote');
  const builtin = join(root, 'builtin');
  mkdirSync(join(builtin, 'runtime'), { recursive: true });
  writeFileSync(join(builtin, 'runtime', 'runtime.json'), '{}');
  writeFileSync(join(builtin, 'gateway.env'), '');
  const builtInChoice = () => inspectGatewayChoice(root, path, 'http://127.0.0.1:4100', { oep: builtin }, fetchGateway);
  writeFileSync(join(builtin, 'gateway.json'), '{"port":4100,"allow_lan":false}');
  const loopback = await builtInChoice();
  assert.equal(loopback.defaultMode, 'local');
  assert.equal(loopback.previouslySharedLan, false);
  writeFileSync(join(builtin, 'handoff.json'), JSON.stringify({ ...handoff, baseUrl: 'http://127.0.0.1:4100',
    healthUrl: 'http://127.0.0.1:4100/health/liveliness', installDir: builtin, keyFile: join(builtin, 'gateway.env'),
    keyName: 'LITELLM_MASTER_KEY' }));
  const legacyLan = await builtInChoice();
  assert.equal(legacyLan.defaultMode, 'local');
  assert.equal(legacyLan.previouslySharedLan, true);
  writeFileSync(join(builtin, 'gateway.json'), '{"port":4100,"allow_lan":true}');
  assert.equal((await builtInChoice()).defaultMode, 'lan');
});

test('option 3 adopts the detected local gateway from its handoff without the built-in key', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const builtin = join(root, 'builtin');
  mkdirSync(builtin);
  writeFileSync(join(builtin, 'gateway.json'), '{"port":4100}');
  writeFileSync(join(builtin, 'gateway.env'), 'LITELLM_MASTER_KEY=builtin-fixture');
  const keyFile = join(root, 'foreign.env');
  const key = randomUUID();
  writeFileSync(keyFile, 'LITELLM_MASTER_KEY=' + key);
  const path = join(root, 'handoff.json');
  writeFileSync(path, JSON.stringify({ ...handoff, baseUrl: 'http://127.0.0.1:4000',
    healthUrl: 'http://127.0.0.1:4000/health/liveliness', keyFile, keyName: 'LITELLM_MASTER_KEY' }));
  const values = new Map<string, string>();
  const credentials = {
    readCredentials: () => Object.fromEntries(values),
    writeCredential: (name: string, value: string | null) => {
      if (value === null) values.delete(name);
      else values.set(name, value);
    },
  };
  const fetchGateway: typeof fetch = async (target, options) => {
    const url = new URL(String(target));
    assert.equal(url.port, '4000');
    if (url.pathname === '/health/liveliness') return new Response(null, { status: 200 });
    if (url.pathname === '/v1/models' && new Headers(options?.headers).get('authorization') === 'Bearer ' + key) {
      return Response.json({ object: 'list', data: [{ id: defaultModel }] });
    }
    return new Response(null, { status: 404 });
  };
  assert.equal(await selectLocalGateway(root, path, 'existing', credentials, fetchGateway, { oep: builtin }), 'configured');
  assert.equal(values.get(gatewayCredentialNames[0]), 'http://127.0.0.1:4000/');
  assert.ok(values.get(gatewayCredentialNames[1]) === key);
  const store = new WebStore(join(root, 'web', 'web.sqlite'));
  try { assert.equal(store.gatewayUsesBuiltin(), false); } finally { store.close(); }
});

test('desktop setup chooses remote without running gateway preparation and opens remote settings at first start',
  { skip: process.platform !== 'win32' }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'gw-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const source = join(root, 'src');
    const windows = join(source, 'scripts', 'windows');
    mkdirSync(windows, { recursive: true });
    mkdirSync(join(source, 'vendor', 'llm-gateway'), { recursive: true });
    writeFileSync(join(source, 'vendor', 'llm-gateway', 'wheels.json'), '{}');
    copyFileSync(process.execPath, join(source, 'OEP.exe'));
    writeFileSync(join(source, 'package.json'), '{"type":"module"}');
    const fixtureInstall = String.raw`
param($Source, $InstallRoot, $DataRoot, [switch]$SetupProgress, [switch]$VerifiedPayload)
[void][IO.Directory]::CreateDirectory("$InstallRoot\1.0.0\scripts\windows")
[IO.File]::Copy("$Source\OEP.exe", "$InstallRoot\1.0.0\OEP.exe")
[IO.File]::Copy("$Source\package.json", "$InstallRoot\1.0.0\package.json")
[IO.File]::Copy("$Source\scripts\windows\gateway-handoff.ts", "$InstallRoot\1.0.0\scripts\windows\gateway-handoff.ts")
[void][IO.Directory]::CreateDirectory($InstallRoot)
[void][IO.Directory]::CreateDirectory($DataRoot)
[IO.File]::WriteAllText("$InstallRoot\current.json", '{"version":"1.0.0"}')
`;
    writeFileSync(join(windows, 'Install-OEP.ps1'), fixtureInstall);
    writeFileSync(join(windows, 'Upgrade-OEP.ps1'), fixtureInstall);
    writeFileSync(join(windows, 'gateway-handoff.ts'), `
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspectGatewayChoice } from ${JSON.stringify(handoffTool)};
const [action, setup] = process.argv.slice(2);
appendFileSync(join(process.env.LOCALAPPDATA, 'calls.txt'), action + '\\n');
if (action === 'inspect') {
  const health = async () => new Response(null, { status: process.env.FIXTURE_OTHER === '1' ? 200 : 503 });
  const choice = await inspectGatewayChoice(setup, join(setup, 'handoff.json'),
    process.env.FIXTURE_REMOTE, { oep: join(process.env.LOCALAPPDATA, 'fixture-gateway') }, health);
  console.log(JSON.stringify(choice));
} else if (action === 'install-builtin') {
  if (process.env.FIXTURE_NO_TICKET === '1') {
    console.log('gateway-step sign-in failed no_kerberos_ticket');
    console.log('builtin-sign-in-pending');
  } else if (process.env.FIXTURE_SECURITY_BLOCK === '1') {
    console.log('gateway-step sign-in failed blocked-by-security-software');
    console.log('builtin-sign-in-pending');
  } else if (process.env.FIXTURE_UNKNOWN_RULE === '1') {
    console.log('firewall-removal-failed rule-query-unavailable');
    console.log('builtin-sign-in-pending');
  } else if (process.env.FIXTURE_REMOTE) {
    console.log('firewall-removal-skipped defer-to-settings');
    console.log('builtin-firewall-removal-pending');
  } else console.log('builtin-sign-in-pending');
} else if (action === 'refresh-builtin') {
  if (process.argv[4] !== 'keep' || process.argv[5] !== 'keep') throw new Error('Unexpected LAN or Gateway change');
  console.log('builtin-ready');
} else if (action === 'builtin-port') console.log('4100');
else if (action === 'select-local' || action === 'apply' && process.argv.at(-1) === 'local') console.log('not-running');
else if (action === 'apply' && process.argv.at(-1) === 'existing') console.log('configured');
else throw new Error('Unexpected Gateway write');
`);
    const archiveArgs = desktopSetupArchive(root, source, '1.0.0', ['vendor/llm-gateway/wheels.json', 'scripts/windows/Upgrade-OEP.ps1']);
    const fixtureSetup = join(root, 'Install-OEPDesktop.ps1');
    copyFileSync(setup, fixtureSetup);
    copyFileSync(resolve('scripts/windows/OEP-Maintenance.ps1'), join(root, 'OEP-Maintenance.ps1'));
    const powerShell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');

    for (const scenario of ['fresh-remote', 'keep-remote', 'early-remote', 'early-lan', 'choose-local', 'unknown-rule', 'unknown-rule-after-lan',
      'unknown-rule-legacy-settings', 'unknown-rule-legacy-status', 'silent-preset', 'silent-keep',
      'existing-local', 'existing-lan', 'existing-adopt', 'no-ticket-en', 'no-ticket-zh', 'security-block-en', 'security-block-zh'] as const) {
      await t.test(scenario, async () => {
        const dir = join(root, scenario);
        mkdirSync(dir);
        const data = join(dir, 'data');
        const log = join(dir, 'setup.log');
        const silent = scenario.startsWith('silent');
        const unknownRule = scenario.startsWith('unknown-rule');
        const noTicket = scenario.startsWith('no-ticket-');
        const securityBlock = scenario.startsWith('security-block-');
        const zh = scenario === 'keep-remote' || scenario.endsWith('-zh');
        const chooseLocal = scenario === 'choose-local' || unknownRule;
        const adoptOther = scenario.startsWith('existing-');
        const early = scenario.startsWith('early-');
        const hasRemote = scenario === 'keep-remote' || scenario === 'early-remote' || scenario === 'silent-keep' || chooseLocal;
        const remote = hasRemote ? 'https://gateway.example.invalid:8443/private/path' :
          scenario === 'early-lan' ? 'http://127.0.0.1:4100/v1' : '';
        const install = join(dir, 'app');
        if (hasRemote || early) {
          // An intact earlier installation, so setup upgrades it (a missing folder is reinstalled instead).
          installedVersion(install, '0.9.0');
        }
        if (early) {
          mkdirSync(data);
          writeFileSync(join(dir, 'oep-gateway.json'), JSON.stringify({ mode: 'local' }));
          if (scenario === 'early-remote') writeFileSync(join(data, gatewayRemoteSetupFile), 'remote');
          else {
            const home = join(dir, 'fixture-gateway');
            mkdirSync(join(home, 'runtime'), { recursive: true });
            writeFileSync(join(home, 'runtime', 'runtime.json'), '{}');
            writeFileSync(join(home, 'gateway.json'), '{"port":4100,"allow_lan":true}');
          }
        }
        if (chooseLocal) {
          mkdirSync(data);
          writeFileSync(join(data, gatewayHandoffStatusFile), 'existing-kept');
        }
        if (scenario === 'unknown-rule-after-lan') {
          const home = join(dir, 'fixture-gateway');
          mkdirSync(home);
          writeFileSync(join(home, 'lan-used'), '');
        }
        if (scenario === 'unknown-rule-legacy-settings') {
          const home = join(dir, 'fixture-gateway');
          mkdirSync(home);
          writeFileSync(join(home, 'gateway.json'), '{"port":4100,"allow_lan":true}');
        }
        if (scenario === 'unknown-rule-legacy-status') {
          writeFileSync(join(data, 'gateway-builtin.status'), 'builtin-firewall-removal-pending');
        }
        if (scenario === 'silent-preset') {
          writeFileSync(join(dir, 'oep-gateway.json'), JSON.stringify({ mode: 'remote' }));
        }
        if (adoptOther) {
          const keyFile = join(dir, 'foreign.env');
          writeFileSync(keyFile, 'LITELLM_MASTER_KEY=fixture');
          writeFileSync(join(dir, 'handoff.json'), JSON.stringify({ ...handoff, keyFile }));
        }
        const firewallPending = join(dir, 'firewall-pending.txt');
        const gatewayPort = join(dir, 'gateway-port.txt');
        const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', fixtureSetup, ...archiveArgs, '-SetupDirectory', dir, '-Log', log, '-InstallRoot', install,
          '-DataRoot', data, '-InstallerLanguage', zh ? '1028' : '1033',
          '-ProgressWindow', '0', '-GatewayFirewallPendingFile', firewallPending, '-GatewayPortFile', gatewayPort,
          ...(silent ? ['-Silent'] : [])];
        const options = {
          env: { ...process.env, TEMP: root, TMP: root, LOCALAPPDATA: dir, OEP_DATA_DIR: data, FIXTURE_REMOTE: remote,
            FIXTURE_OTHER: adoptOther ? '1' : '0', FIXTURE_UNKNOWN_RULE: unknownRule ? '1' : '0', FIXTURE_NO_TICKET: noTicket ? '1' : '0',
            FIXTURE_SECURITY_BLOCK: securityBlock ? '1' : '0' },
          encoding: 'utf16le' as const, windowsHide: true, cwd: root, timeout: 30_000,
        };
        const mode = scenario === 'existing-lan' ? 'lan' : chooseLocal || noTicket || securityBlock || scenario === 'existing-local'
          ? 'local' : scenario === 'silent-keep' || early ? 'keep' : 'remote';
        if (!silent && !early) args.push('-GatewayMode', mode);
        const { stdout, stderr } = await exec(powerShell, args, options);
        const setupLog = readFileSync(log, 'utf8');
        assert.equal(existsSync(join(root, 'payload')), false);
        assert.equal((setupLog.match(/package verify: \d+ ms/g) ?? []).length, 1);
        assert.match(setupLog, /(?:Verifying the installation package SHA-256…|正在核對安裝套件的 SHA-256…) 100%/);
        assert.match(setupLog, /package extract: \d+ ms/);
        assert.match(setupLog, new RegExp('gateway choice ' + mode));
        assert.match(setupLog, hasRemote || early ? /> Upgrade-OEP.ps1/ : /> Install-OEP.ps1/);
        assert.ok(![setupLog, stdout, stderr].some(output => output.includes('gateway.example.invalid')));
        if (securityBlock) {
          assert.match(setupLog, /gateway-step sign-in failed blocked-by-security-software/);
          assert.match(setupLog, zh ? /公司防毒軟體阻擋了 OEP 的背景工作/ : /Security software blocked an OEP background task/);
          assert.doesNotMatch(setupLog, /no_kerberos_ticket/);
          assert.equal(readFileSync(join(dir, 'gateway-setup-result.txt'), 'utf8').trim(), 'sign-in-security-blocked');
          return;
        }
        if (early) {
          // A setup folder with oep-gateway.json also hands its connectors part to the data folder (save-connectors).
          assert.equal(readFileSync(join(dir, 'calls.txt'), 'utf8'),
            (scenario === 'early-lan' ? 'inspect\nrefresh-builtin\n' : 'inspect\n') + 'save-connectors\n');
          assert.equal(existsSync(join(data, gatewayRemoteSetupFile)), hasRemote);
          assert.equal(existsSync(join(data, gatewayBuiltinSetupFile)), false);
          return;
        }
        if (noTicket) {
          assert.match(setupLog, /gateway-step sign-in failed no_kerberos_ticket/);
          assert.match(setupLog, zh ? /公司網域登入憑證.*VPN.*Win\+L.*登入 Windows.*登入並啟動/
            : /company domain sign-in credentials.*VPN.*Win\+L.*sign back in to Windows.*Sign in and start/);
          assert.equal(readFileSync(join(dir, 'gateway-setup-result.txt'), 'utf8').trim(), 'sign-in-no-ticket');
          assert.equal(readFileSync(join(data, gatewayHandoffStatusFile), 'utf8'), 'sign-in-pending');
          return;
        }
        if (unknownRule) {
          assert.match(setupLog, /gateway firewall-removal-failed rule-query-unavailable\r?\ngateway install-builtin builtin-sign-in-pending/);
          if (scenario !== 'unknown-rule') assert.equal(readFileSync(firewallPending, 'utf8'), 'unknown');
          else assert.equal(existsSync(firewallPending), false);
          assert.equal(existsSync(join(dir, 'gateway-setup-result.txt')), false, 'a generic stage does not establish a sign-in failure');
        } else if (chooseLocal) {
          assert.match(setupLog, /gateway firewall-removal-skipped defer-to-settings\r?\ngateway install-builtin builtin-firewall-removal-pending/);
          assert.equal(readFileSync(firewallPending, 'utf8'), 'pending');
        } else assert.equal(existsSync(firewallPending), false);
        const freshBuiltin = scenario === 'existing-local' || scenario === 'existing-lan';
        assert.equal(readFileSync(join(dir, 'calls.txt'), 'utf8'), (chooseLocal ? 'inspect\ninstall-builtin\nbuiltin-port\nselect-local\n'
            : freshBuiltin ? 'inspect\ninstall-builtin\nbuiltin-port\napply\n' : adoptOther ? 'inspect\napply\n'
            : scenario === 'silent-preset' ? 'inspect\nsave-connectors\n' : 'inspect\n'));
        if (chooseLocal || freshBuiltin) {
          assert.equal(readFileSync(join(data, gatewayBuiltinSetupFile), 'utf8'), 'local');
          assert.equal(existsSync(join(data, gatewayRemoteSetupFile)), false);
        }
        if (freshBuiltin) {
          assert.equal(readFileSync(join(data, gatewayHandoffStatusFile), 'utf8'), 'not-running');
          return;
        }
        assert.equal(existsSync(join(dir, 'oep-gateway')), false);
        if (adoptOther) {
          assert.equal(readFileSync(join(data, gatewayHandoffStatusFile), 'utf8'), 'configured');
          assert.equal(existsSync(join(data, gatewayRemoteSetupFile)), false);
          return;
        }
        if (chooseLocal) {
          assert.equal(readFileSync(join(data, gatewayHandoffStatusFile), 'utf8'), 'not-running');
          assert.match(setupLog, /gateway select-local not-running[\s\S]+gateway apply not-running/);
        }
        else assert.equal(existsSync(join(data, gatewayHandoffStatusFile)), false);
        assert.equal(existsSync(join(data, gatewayRemoteSetupFile)), !hasRemote);
        if (hasRemote) return;

        const web = join(data, 'web');
        mkdirSync(web);
        const store = new WebStore(join(web, 'web.sqlite'));
        store.skipGatewaySetup(); // A fresh setup choice also reopens a wizard that was skipped before.
        store.close();
        const runtime = {
          root: web, version: '2.3.2', alias: gatewayAliases[0], aliases: gatewayAliases, builtInAliases: gatewayAliases,
          credentialsConfigured: false, aliasHealth: () => [], gatewayObservation: () => ({}),
          redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) },
        } as unknown as Runtime;
        const service = await startAdapter(web, runtime, () => {}, false, () => {}, undefined, undefined, undefined, undefined,
          { dataRoot: data, builtinGateway: null,
            gatewayCredentials: { readCredentials: () => ({}), writeCredential: () => assert.fail('Unexpected write') } });
        try {
          const api = await webAPI(service.pairURL());
          const bootstrap = await (await api.get('/api/bootstrap')).json();
          assert.equal(bootstrap.gatewaySetup, 'required');
          assert.equal(bootstrap.gatewayRemoteSetup, true);
          assert.equal((await api.post('/api/settings/gateway/skip', {})).status, 200);
          assert.equal(existsSync(join(data, gatewayRemoteSetupFile)), false);
          assert.equal((await (await api.get('/api/bootstrap')).json()).gatewaySetup, 'skipped');
        } finally { await service.close(); }
      });
    }
  });

test('explicit built-in selection keeps the remote credentials available in Gateway settings', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const builtin = join(root, 'builtin');
  const web = join(root, 'web');
  mkdirSync(builtin);
  mkdirSync(web);
  const remoteKey = randomUUID();
  const remote = 'https://gateway.example.invalid/v1';
  const [activeUrl, activeKey] = gatewayCredentialNames;
  const [savedUrl, savedKey] = savedRemoteGatewayNames;
  const current: Record<string, string> = { [activeUrl]: remote, [activeKey]: remoteKey };
  const credentials = {
    readCredentials: (names: string[]) => Object.fromEntries(names.filter(name => current[name]).map(name => [name, current[name]])),
    writeCredential: (name: string, value: string | null) => { if (value === null) delete current[name]; else current[name] = value; },
  };
  writeFileSync(join(builtin, 'gateway.json'), JSON.stringify({ default_model: defaultModel, port: 4100 }));
  const path = join(root, 'handoff.json');
  const status = join(root, gatewayHandoffStatusFile);
  writeFileSync(status, 'existing-kept');
  let healthy = false;
  const fetchGateway: typeof fetch = async (target, options) => {
    const url = new URL(String(target));
    if (url.pathname === '/health/liveliness') return new Response(null, { status: healthy ? 200 : 503 });
    const expected = url.hostname === '127.0.0.1' ? null : 'Bearer ' + remoteKey;
    const authorized = new Headers(options?.headers).get('authorization') === expected;
    if (authorized && url.pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: defaultModel }] });
    if (authorized && options?.method === 'POST') return Response.json({ choices: [{ message: { content: 'fixture' } }] });
    return new Response(null, { status: 404 });
  };
  assert.equal(await selectLocalGateway(root, path, 'local', credentials, fetchGateway, { oep: builtin }), 'not-running');
  assert.equal(current[activeUrl], remote);
  assert.equal(current[savedUrl], undefined);
  healthy = true;
  assert.equal(await selectLocalGateway(root, path, 'local', credentials, fetchGateway, { oep: builtin }), 'configured');
  assert.equal(current[activeUrl], 'http://127.0.0.1:4100/v1');
  assert.equal(current[activeKey], '');
  assert.equal(current[savedUrl], remote);
  assert.ok(current[savedKey] === remoteKey);
  assert.equal(readFileSync(status, 'utf8'), 'existing-kept');
  assert.equal(existsSync(path), false);
  const store = new WebStore(join(web, 'web.sqlite'));
  try {
    assert.equal(store.gatewayUsesBuiltin(), true);
    const settings = gatewaySetup(store, credentials, fetchGateway);
    assert.equal(settings.savedRemoteAddress(), remote);
    const remoteSelection = { savedRemote: true };
    assert.deepEqual((await settings.testEdit('fixture', remoteSelection, defaultModel)).models, [defaultModel]);
    settings.saveEdit('fixture', remoteSelection, gatewayAliases, defaultModel, save => save());
    assert.equal(settings.state().url, remote);
    assert.ok(String(current[activeKey]) === remoteKey);
    assert.equal(store.gatewayUsesBuiltin(), false);
  } finally { store.close(); }
});

test('first-run model selection can reuse the stored handoff key for the saved address', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const key = randomUUID();
  const writes = new Map<string, string | null>();
  const models = ['synthetic-a', 'synthetic-b'];
  const setup = gatewaySetup(store, {
    readCredentials: () => Object.fromEntries([...writes].map(([name, value]) => [name, value ?? undefined])),
    writeCredential: (name, value) => { writes.set(name, value); },
  }, async (target, options) => {
    if (new Headers(options?.headers).get('authorization') !== 'Bearer ' + key) return new Response(null, { status: 401 });
    if (new URL(String(target)).pathname !== '/v1/models') return new Response(null, { status: 404 });
    return Response.json({ object: 'list', data: models.map(id => ({ id })) });
  });
  const adoption = await setup.prepareHandoff({ url: fixtureUrl, key, defaultModel: 'not-listed' });
  assert.equal(adoption.stage, 'select-model');
  adoption.save!();
  assert.deepEqual(setup.state(), { url: fixtureUrl + '/', keyConfigured: true });
  await assert.rejects(setup.test('fixture', { url: fixtureUrl + '/', key: '' }), /需要金鑰/);
  const connection = { url: fixtureUrl + '/' };
  assert.deepEqual((await setup.test('fixture', connection)).models, models);
  setup.save('fixture', { ...connection, selected: models, alias: models[1], locale: 'zh-TW' });
  assert.equal(store.gatewayHandoffNeedsModel(), false);
  assert.equal(store.defaultAlias(), models[1]);
});

test('option 3 can adopt a keyless handoff after verifying its model list', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'handoff.json');
  const { keyFile: _keyFile, keyName: _keyName, ...keyless } = handoff;
  writeFileSync(path, JSON.stringify(keyless));
  const saved: Record<string, string> = {};
  const credentials = {
    readCredentials: () => ({ ...saved }),
    writeCredential: (name: string, value: string | null) => { if (value === null) delete saved[name]; else saved[name] = value; },
  };
  const upstream: typeof fetch = async (input, options) => {
    if (new Headers(options?.headers).has('authorization')) return new Response(null, { status: 401 });
    const path = new URL(String(input)).pathname;
    if (path === '/health/liveliness') return new Response(null);
    if (path !== '/v1/models') return new Response(null, { status: 404 });
    return Response.json({ object: 'list', data: [{ id: defaultModel }] });
  };
  assert.equal(await selectLocalGateway(root, path, 'existing', credentials, upstream, {}), 'configured');
  assert.equal(saved[gatewayCredentialNames[0]], fixtureUrl + '/');
  assert.equal(saved[gatewayCredentialNames[1]], '');
});

// A hand-installed LiteLLM gateway (no handoff file): found from its process or scheduled task, with temp folders.
const fakeSignals = (signals: Partial<LocalGatewaySignals>): LocalGatewaySignals => ({
  processes: async () => [], listeners: async () => [], tasks: async () => [], ...signals,
});
const handInstalled = (root: string, key: string) => {
  const folder = join(root, 'Hand Gateway');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'litellm-config.yaml'), 'model_list: []\n');
  writeFileSync(join(folder, '.env'), ['OTHER_SETTING=keep-out', 'LITELLM_MASTER_KEY=' + key, ''].join('\r\n'));
  return folder;
};

test('LiteLLM command lines yield only an absolute litellm-config.yaml and an optional port', () => {
  assert.equal(litellmConfigPath('python.exe -m litellm --config "C:\\Gate Way\\litellm-config.yaml" --port 4100'),
    'C:\\Gate Way\\litellm-config.yaml');
  assert.equal(litellmConfigPath('litellm.exe --config=C:\\gw\\litellm-config.yaml'), 'C:\\gw\\litellm-config.yaml');
  for (const line of ['litellm --config litellm-config.yaml', 'litellm --config C:\\gw\\other.yaml',
    'litellm --configure C:\\gw\\litellm-config.yaml', 'litellm --config \\\\server\\share\\litellm-config.yaml']) {
    assert.equal(litellmConfigPath(line), undefined, line);
  }
  assert.equal(litellmPort('litellm --config C:\\gw\\litellm-config.yaml --port 4100'), 4100);
  assert.equal(litellmPort('litellm --port 80'), undefined);
  assert.deepEqual(taskScriptFolders({ execute: 'powershell.exe', arguments: '-File "C:\\Hand Gateway\\refresh.ps1" -Quiet' }),
    ['C:\\Hand Gateway']);
  assert.deepEqual(taskScriptFolders({ execute: 'C:\\gw\\start.cmd', workingDirectory: '"D:\\other\\"' }), ['C:\\gw', 'D:\\other']);
});

test('detection finds a hand-installed gateway from its listening process, then from a scheduled task', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = handInstalled(root, randomUUID());
  const handoffPath = join(root, 'handoff', 'handoff.json');
  const command = 'python.exe -m litellm --config "' + join(folder, 'litellm-config.yaml') + '" --port 4100';
  const down: typeof fetch = async () => { throw new Error('No health probe is expected'); };
  const expected = { baseUrl: 'http://127.0.0.1:4100', healthUrl: 'http://127.0.0.1:4100/health/liveliness',
    keyFile: join(folder, '.env'), keyName: 'LITELLM_MASTER_KEY', installDir: folder };

  // The listener is a worker the LiteLLM process started.
  let found = await findGateway(handoffPath, { signals: fakeSignals({
    processes: async () => [{ pid: 10, parentPid: 1, commandLine: command }, { pid: 11, parentPid: 10, commandLine: 'worker' }],
    listeners: async () => [{ port: 4100, pid: 11 }],
  }) }, down, false);
  assert.deepEqual(found.found, { source: 'process', ...expected });
  // A venv launcher started in the gateway folder with a relative config (`gateway.py --config litellm-config.yaml`).
  const relative = 'gateway.py --config litellm-config.yaml --port 4100';
  found = await findGateway(handoffPath, { signals: fakeSignals({
    processes: async () => [
      { pid: 20, parentPid: 1, commandLine: '"' + join(folder, '.venv', 'Scripts', 'python.exe') + '" ' + relative,
        executablePath: join(folder, '.venv', 'Scripts', 'python.exe') },
      { pid: 21, parentPid: 20, commandLine: 'python.exe ' + relative, executablePath: 'C:\Python312\python.exe' }],
    listeners: async () => [{ port: 4100, pid: 21 }],
  }) }, down, false);
  assert.deepEqual(found.found, { source: 'process', ...expected });
  // A process with the config but nothing listening on its port is not enough.
  found = await findGateway(handoffPath, { signals: fakeSignals({
    processes: async () => [{ pid: 10, commandLine: command }], listeners: async () => [{ port: 4000, pid: 10 }],
  }) }, down, false);
  assert.equal(found.found, undefined);
  // The scheduled task that runs a script in the gateway folder.
  found = await findGateway(handoffPath, { signals: fakeSignals({
    tasks: async () => [{ execute: 'notepad.exe' }, { execute: 'powershell.exe', arguments: '-File "' + join(folder, 'refresh.ps1') + '"' }],
  }) }, down, false);
  assert.deepEqual(found.found, { source: 'task', ...expected, baseUrl: 'http://127.0.0.1:4000',
    healthUrl: 'http://127.0.0.1:4000/health/liveliness' });
  // A folder without its env file, or an operating system query that fails, finds nothing.
  rmSync(join(folder, '.env'));
  found = await findGateway(handoffPath, { signals: fakeSignals({
    tasks: async () => [{ execute: join(folder, 'start.cmd') }], processes: async () => { throw new Error('denied'); },
  }) }, down, false);
  assert.deepEqual(found, { handoffStage: 'handoff-missing' });
  // Gateway homes still come first.
  const oep = join(root, 'oep');
  mkdirSync(oep);
  writeFileSync(join(oep, 'gateway.json'), '{"port":4100}');
  writeFileSync(join(oep, 'gateway.env'), '');
  assert.equal((await findGateway(handoffPath, { oep, signals: fakeSignals({ processes: async () => assert.fail('Homes first') }) },
    down, false)).found?.source, 'oep');
});

test('a detected gateway is stored in Credential Manager and recorded as a handoff file without its key', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  const key = randomUUID();
  const folder = handInstalled(root, key);
  const server = createServer((req, res) => {
    if (req.url === '/health/liveliness') return res.writeHead(200).end();
    if (req.url === '/v1/models' && req.headers.authorization === 'Bearer ' + key) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'synthetic-other' }] }));
    } else { res.statusCode = 401; res.end(); }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  const signals = fakeSignals({
    tasks: async () => [{ execute: 'powershell.exe', arguments: '-File "' + join(folder, 'refresh.ps1') + '" --port ' + port }],
  });
  const handoffPath = join(root, 'handoff', 'handoff.json');
  const values: Record<string, string | null> = {};
  const credentials = { readCredentials: () => ({ ...values }), writeCredential: (name: string, value: string | null) => { values[name] = value; } };
  const data = join(root, 'data');
  assert.equal(await applyGatewayHandoff(data, handoffPath, 'detected', credentials as never, fetch, { signals }), 'select-model');
  assert.equal(values[gatewayCredentialNames[0]], 'http://127.0.0.1:' + port + '/');
  assert.equal(values[gatewayCredentialNames[1]], key);
  const written = readFileSync(handoffPath, 'utf8');
  assert.doesNotMatch(written, new RegExp(key));
  assert.doesNotMatch(written, /keep-out/);
  assert.deepEqual(parseGatewayHandoff(JSON.parse(written)), { baseUrl: 'http://127.0.0.1:' + port,
    healthUrl: 'http://127.0.0.1:' + port + '/health/liveliness', keyFile: join(folder, '.env'), keyName: 'LITELLM_MASTER_KEY',
    defaultModel: undefined, installDir: folder });
  // A valid handoff file is kept as it is.
  assert.equal(await writeDetectedHandoff(handoffPath, { source: 'task', baseUrl: 'http://127.0.0.1:4000',
    healthUrl: 'http://127.0.0.1:4000/health/liveliness', keyFile: join(root, 'x.env'), keyName: 'K', installDir: root }), false);
  assert.equal(readFileSync(handoffPath, 'utf8'), written);
});

test('setup preserves a working remote and reports a stopped local gateway without saving it', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'handoff.json');
  const key = randomUUID();
  const remote = 'https://gateway.example.invalid/v1';
  const keyFile = join(root, 'gateway.env');
  writeFileSync(keyFile, keyName + '=' + randomUUID());
  writeFileSync(path, JSON.stringify({ ...handoff, keyFile }));
  let existing = true;
  const credentials = {
    readCredentials: () => existing ? { [gatewayCredentialNames[0]]: remote, [gatewayCredentialNames[1]]: key } : {},
    writeCredential: () => assert.fail('Unexpected gateway write'),
  };
  const requests: string[] = [];
  const fetchGateway: typeof fetch = async (target, options) => {
    requests.push(String(target));
    if (String(target) === remote + '/models' && new Headers(options?.headers).get('authorization') === 'Bearer ' + key) {
      return Response.json({ object: 'list', data: [{ id: defaultModel }] });
    }
    return new Response(null, { status: 503 });
  };
  assert.equal(await applyGatewayHandoff(root, path, 'detected', credentials, fetchGateway, {}), 'existing-kept');
  assert.ok(requests.includes(remote + '/models'));
  assert.ok(!requests.some(url => url.startsWith(fixtureUrl)));
  existing = false;
  requests.length = 0;
  assert.equal(await applyGatewayHandoff(root, path, 'detected', credentials, fetchGateway, {}), 'not-running');
  assert.deepEqual(requests, [handoff.healthUrl]);
});

test('Settings "Detect local gateway" stores the found gateway and restarts, or reports none', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gw-'));
  const key = randomUUID();
  const folder = handInstalled(root, key);
  const web = join(root, 'web');
  mkdirSync(web);
  const values: Record<string, string | undefined> = {};
  let restarts = 0;
  let healthy = false;
  let acceptsKey = false;
  const remote = 'https://gateway.example.invalid/v1';
  const remoteKey = randomUUID();
  let tasks: { execute: string; arguments?: string }[] = [];
  const runtime = {
    root: web, version: '2.3.2', alias: gatewayAliases[0], aliases: gatewayAliases, builtInAliases: gatewayAliases,
    credentialsConfigured: false, aliasHealth: () => [], gatewayObservation: () => ({}),
    redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime;
  const start = (listener?: Awaited<ReturnType<typeof startAdapter>>['listener']) => startAdapter(web, runtime, () => {}, false,
    keepPairing => { assert.equal(keepPairing, true); restarts++; }, undefined, undefined, undefined, undefined, {
    dataRoot: root,
    listener, builtinGateway: null,
    gatewayCredentials: { readCredentials: () => ({ ...values }), writeCredential: (name, value) => { values[name] = value ?? undefined; } },
    fetchGateway: async (target, options) => {
      const url = new URL(String(target));
      const authorization = new Headers(options?.headers).get('authorization');
      if (url.pathname === '/health/liveliness') return new Response(null, { status: healthy ? 200 : 503 });
      if (url.pathname === '/v1/models' && (url.hostname === '127.0.0.1' ? acceptsKey && authorization === 'Bearer ' + key :
        authorization === 'Bearer ' + remoteKey)) return Response.json({ object: 'list', data: [{ id: 'synthetic-other' }] });
      return new Response(null, { status: 401 });
    },
    gatewayDetect: { handoffPath: join(root, 'handoff.json'), homes: { signals: fakeSignals({ tasks: async () => tasks }) } },
  });
  let service = await start();
  t.after(async () => { await service.close(); rmSync(root, { recursive: true, force: true }); });
  const api = await webAPI(service.pairURL());
  let response = await api.post('/api/settings/model/gateway/detect', {});
  assert.deepEqual([response.status, await response.json()], [200, { result: 'not-found' }]);
  assert.deepEqual(values, {});
  tasks = [{ execute: 'powershell.exe', arguments: '-File "' + join(folder, 'refresh.ps1') + '"' }];
  values[gatewayCredentialNames[0]] = remote;
  values[gatewayCredentialNames[1]] = remoteKey;
  response = await api.post('/api/settings/model/gateway/detect', {});
  assert.deepEqual([response.status, await response.json()], [200, { result: 'existing-kept' }]);
  assert.equal(values[gatewayCredentialNames[0]], remote);
  delete values[gatewayCredentialNames[0]];
  delete values[gatewayCredentialNames[1]];
  response = await api.post('/api/settings/model/gateway/detect', {});
  assert.deepEqual([response.status, await response.json()], [200, { result: 'not-running', source: 'task' }]);
  healthy = true;
  response = await api.post('/api/settings/model/gateway/detect', {});
  assert.deepEqual([response.status, await response.json()], [200, { result: 'models-failed', source: 'task' }]);
  assert.deepEqual(values, {});
  assert.equal(restarts, 0);
  assert.ok(!existsSync(join(root, 'handoff.json')));
  acceptsKey = true;
  response = await api.post('/api/settings/model/gateway/detect', { automatic: true });
  const result = await response.json();
  assert.equal(response.status, 202);
  assert.deepEqual(result, { result: 'select-model', source: 'task', state: 'restarting', instance: result.instance });
  assert.doesNotMatch(JSON.stringify(result), new RegExp(key));
  assert.ok(values[gatewayCredentialNames[1]] === key);
  assert.equal(values[gatewayCredentialNames[0]], 'http://127.0.0.1:4000/');
  await until(async () => restarts === 1 && existsSync(join(root, 'handoff.json')) || undefined, 5_000);
  assert.equal(restarts, 1);
  assert.ok(existsSync(join(root, 'handoff.json')));
  writeFileSync(join(root, gatewayHandoffStatusFile), 'select-model');
  values[gatewayCredentialNames[0]] = remote;
  values[gatewayCredentialNames[1]] = remoteKey;
  const { listener } = service;
  await service.close(true);
  const bootstrapRequest = () => until<Response>(signal => api.get('/api/bootstrap', signal).catch((error: unknown) => {
    if ((error as { cause?: NodeJS.ErrnoException })?.cause?.code !== 'ECONNRESET') throw error;
    return undefined;
  }), 5_000);
  assert.equal((await bootstrapRequest()).status, 503);
  service = await start(listener);
  const bootstrap = await bootstrapRequest();
  assert.equal(bootstrap.status, 200);
  const state = await bootstrap.json();
  assert.notEqual(state.instance, result.instance);
  assert.equal(state.gatewayHandoffStage, 'select-model');
  assert.equal(values[gatewayCredentialNames[0]], remote);
  assert.equal(values[gatewayCredentialNames[1]], remoteKey);
  assert.equal(restarts, 1, 'the status file does not trigger another apply on restart');
});
