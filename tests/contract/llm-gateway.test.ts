import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { unzipSync, zipSync } from 'fflate';
import { BuiltinGateway, clipboardCommand, gatewayView, localGatewayFailure, localGatewayStartingMessage, localGatewayStoppedMessage,
  pythonGatewayCli, useBuiltinGateway } from '../../apps/adapter/src/llm-gateway/control.ts';
import { describeTurnError } from '../../apps/adapter/src/http/messages.ts';
import { Doctor } from '../../apps/adapter/src/runs/doctor.ts';
import type { GatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { gatewayWatchSchedule, type GatewayWatchState } from '../../apps/adapter/src/llm-gateway/watch.ts';
import { changeFirewallRule, firewallElevationCommand, firewallQueryCommand, lanOutcome,
  removeGatewayFirewallRule, runCommand } from '../../apps/adapter/src/llm-gateway/lan.ts';
import type { CommandRunner } from '../../apps/adapter/src/llm-gateway/lan.ts';
import { GatewayRuntimeError, installGatewayRuntime, parseWheelList, wheelMemberPath, withGatewaySetup } from '../../apps/adapter/src/llm-gateway/runtime.ts';
import { builtinGatewayConnection } from '../../apps/adapter/src/llm-gateway/detect.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { classify, complianceArtifacts } from '../../scripts/release/compliance.mjs';
import { gatewayWheelFiles, pypiName } from '../../scripts/release/llm-gateway.mjs';
import { gatewaySettingsJson, parseGatewaySetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import { gatewayCredentialNames, gatewayPing, savedRemoteGatewayNames } from '../../apps/adapter/src/opencode/gateway.ts';
import { GatewayHealth } from '../../apps/launcher/src/gateway-health.ts';
import { applyGatewayHandoff, findGateway, formatGatewaySetupProgress, installBuiltinGateway, refreshBuiltinGateway } from '../../scripts/windows/gateway-handoff.ts';
import { startupGatewayConnection } from '../../apps/launcher/src/gateway-connection.ts';
import { gatewayBuiltinSetupFile, gatewayHandoffStatusFile, gatewayRemoteSetupFile } from '../../packages/contracts/src/gateway-handoff.ts';
import { desktopSetupArchive } from '../fixtures/desktop-setup-archive.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const scratch = () => {
  mkdirSync(resolve('.phase0/tmp'), { recursive: true });
  return mkdtempSync(join(resolve('.phase0/tmp'), 'lg-'));
};
const config = {
  formatVersion: 1, upstreamUrl: 'https://llm.example.com/api', models: ['model-a', { name: 'model-b', upstream: 'up-b' }],
  defaultModel: 'model-a', authentication: 'windows-integrated', port: 4000, allowLan: false,
};
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const bootstrap = resolve('workers/python/oep_gateway_run.py');
const python = process.env.OEP_PYTHON || 'python';
const keyPrefix = ['LITELLM_MASTER_KEY', ''].join('=');
const keyLine = (home: string) => readFileSync(join(home, 'gateway.env'), 'utf8').split(/\r?\n/)
  .find(line => line.startsWith(keyPrefix))!.slice(keyPrefix.length);

test('a model that remains listed after rejection cannot trigger a completion loop', async () => {
  let now = 0;
  let stale = false;
  let catalogReads = 0;
  const health = new GatewayHealth(() => now);
  const aliases = ['model-a', 'model-b'];
  const requests: { name: string; at: number }[] = [];
  const ping = gatewayPing({ url: 'https://synthetic-gateway.invalid', key: '', fetch: async (_input, init) => {
    const name = JSON.parse(String(init?.body)).model;
    requests.push({ name, at: now });
    return name === 'model-a' ? Response.json({ error: { message: 'Invalid model name' } }, { status: 400 }) :
      Response.json({ choices: [{ message: { content: 'ok' } }] });
  } }, name => { if (health.rejected(name)) stale = true; });
  for (now = 0; now <= 60_000; now += 2_000) {
    if (stale) { catalogReads++; stale = false; } // The fresh list still includes both aliases.
    for (const name of health.due(aliases)) await health.probe(name, ping);
  }
  assert.equal(catalogReads, 1);
  assert.deepEqual(requests.filter(request => request.name === 'model-a').map(request => request.at),
    [0, 2_000, 6_000, 14_000, 30_000]);
  assert.deepEqual(requests.filter(request => request.name === 'model-b').map(request => request.at), [0]);
  assert.equal(health.healthy('model-a'), false);
  assert.equal(health.healthy('model-b'), true);
  for (const at of [62_000, 126_000, 246_000]) {
    now = at;
    assert.deepEqual(health.due(aliases), ['model-a']);
    await health.probe('model-a', ping);
    now = at + 1;
    assert.deepEqual(health.due(aliases), []);
  }
});

test('gateway watching shares one quick status per tick and backs off in each steady state', async () => {
  const home = scratch();
  try {
    writeFileSync(join(home, 'gateway.json'), '{}');
    for (const state of ['ready', 'sign-in', 'stopped'] satisfies GatewayWatchState[]) {
      let now = 0;
      const schedule = gatewayWatchSchedule(() => now);
      const calls: number[] = [];
      const gateway = new BuiltinGateway({ home, cli: async args => {
        if (args[0] !== 'status') return { code: 1, json: { ok: false } };
        assert.deepEqual(args, ['status', '--quick']);
        calls.push(now);
        const ready = state === 'ready';
        return { code: 0, json: { ok: true, state: ready ? 'serving' : 'stopped', ours: ready, configured: true,
          token: { present: state !== 'sign-in' }, issue: ready ? undefined : { code: state === 'sign-in' ? 'token-missing' : 'not-running' } } };
      } });
      const tick = async () => {
        if (!schedule.due()) return;
        const observation = await gateway.quickStatus();
        await gateway.checkRecovery(() => true, () => now, observation);
        const { view } = observation;
        schedule.settled(view.state === 'serving' ? 'ready' : view.issue?.code === 'token-missing' ? 'sign-in' : 'stopped');
        assert.equal(gateway.snapshot()?.state, view.state);
      };
      for (now = 0; now <= 250_000; now += 2_000) await tick();
      if (state === 'ready') assert.deepEqual(calls, Array.from({ length: 16 }, (_, index) => index * 16_000));
      else assert.deepEqual(calls, [0, 2_000, 6_000, 14_000, 30_000, 62_000, 126_000, 246_000]);
      schedule.wake(); // Explicit Sign in and start bypasses the current wait.
      await tick();
      assert.equal(calls.at(-1), 252_000);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('first launch verifies the built-in gateway without its legacy key and can recover a saved keyless remote', async () => {
  const root = scratch();
  const home = join(root, 'gateway');
  mkdirSync(home);
  const key = randomUUID();
  const remoteUrl = 'https://gateway.example.invalid/v1';
  const [urlName, keyName] = gatewayCredentialNames;
  const [savedUrl, savedKey] = savedRemoteGatewayNames;
  const values = new Map<string, string>([[urlName, remoteUrl], [keyName, '']]);
  const credentials = {
    readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, values.get(name)])),
    writeCredential: (name: string, value: string | null) => { if (value === null) values.delete(name); else values.set(name, value); },
  };
  writeFileSync(join(home, 'gateway.json'), '{"port":4105}');
  writeFileSync(join(home, 'gateway.env'), keyPrefix + key + '\n');
  const marker = join(root, gatewayBuiltinSetupFile);
  const remoteMarker = join(root, gatewayRemoteSetupFile);
  const handoff = join(root, gatewayHandoffStatusFile);
  writeFileSync(marker, 'local');
  writeFileSync(remoteMarker, 'remote');
  writeFileSync(handoff, 'not-running');
  const store = new WebStore(join(root, 'web.sqlite'));
  let healthy = false;
  let models = false;
  const gateway = new BuiltinGateway({ home, cli: async () => ({ code: 0, json: {
    ok: true, port: 4105, state: 'serving', ours: true, managed: true,
  } }) });
  const connect = (workbench = store) => startupGatewayConnection(root, workbench, credentials, true, { oep: home }, async (input, init) => {
    const url = new URL(String(input));
    const builtin = url.hostname === '127.0.0.1';
    if (url.pathname === '/health/liveliness') return new Response(null, { status: healthy ? 200 : 503 });
    if (url.pathname === '/v1/models' && (!builtin || models) && !new Headers(init?.headers).has('authorization')) {
      return Response.json({ object: 'list', data: [{ id: 'fixture-chat' }] });
    }
    return new Response(null, { status: 401 });
  }, gateway);
  try {
    assert.equal((await connect()).url, remoteUrl);
    assert.equal(store.gatewayUsesBuiltin(), false);
    assert.equal(existsSync(marker), true);
    rmSync(remoteMarker);
    assert.equal((await connect()).url, remoteUrl);
    healthy = true;
    assert.equal((await connect()).url, remoteUrl);
    assert.equal(existsSync(marker), true);
    assert.equal(store.gatewayUsesBuiltin(), false);
    assert.equal(values.get(urlName), remoteUrl);
    models = true;
    const url = 'http://127.0.0.1:4105/v1';
    assert.equal((await connect()).url, url);
    assert.equal(values.get(urlName), url);
    assert.equal(values.get(keyName), '');
    assert.equal(values.get(savedUrl), remoteUrl);
    assert.equal(values.get(savedKey), '');
    assert.equal(store.gatewayUsesBuiltin(), true);
    assert.equal(existsSync(marker), false);
    assert.equal(readFileSync(handoff, 'utf8'), 'not-running');
    const audit = store.gatewayConnectionChanged();
    assert.equal(audit, true);
    assert.equal((await connect()).url, url);
    const legacy = new WebStore(join(root, 'legacy.sqlite'));
    values.set(keyName, key);
    try {
      assert.ok((await connect(legacy)).key === '');
      assert.ok(values.get(keyName) === '');
      assert.equal(legacy.gatewayUsesBuiltin(), true);
    } finally { legacy.close(); }
    models = false;
    assert.equal((await connect()).url, remoteUrl);
    assert.equal(values.get(keyName), '');
    assert.equal(existsSync(marker), true);
    assert.equal(store.gatewayUsesBuiltin(), false);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('first launch waits for a selected Gateway with a valid token instead of saving another connection', async () => {
  const root = scratch();
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const home = join(root, 'gateway');
    mkdirSync(home);
    writeFileSync(join(home, 'gateway.json'), '{"port":4105}');
    const pending = join(root, gatewayBuiltinSetupFile);
    const remote = 'https://saved-gateway.example.invalid/v1';
    const [urlName] = gatewayCredentialNames;
    const [remoteName] = savedRemoteGatewayNames;
    const values = new Map<string, string>([[urlName, remote], [remoteName, remote]]);
    const credentials = {
      readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, values.get(name)])),
      writeCredential: (name: string, value: string | null) => { if (value === null) values.delete(name); else values.set(name, value); },
    };
    let serving = false;
    let available = true;
    let observations = 0;
    const gateway = new BuiltinGateway({ home, cli: async () => {
      observations++;
      return available ? { code: 0, json: { ok: true, port: 4105,
        state: serving ? 'serving' : 'stopped', ours: serving, managed: true, configured: true,
        token: { present: true, readable: true, expired: false, days_left: 27 } } } : { code: null };
    } });
    const url = 'http://127.0.0.1:4105/v1';
    const connect = () => startupGatewayConnection(root, store, credentials, true, { oep: home }, async input => {
      assert.equal(new URL(String(input)).origin, 'http://127.0.0.1:4105', 'startup must avoid saved or detected alternatives');
      return Response.json({ object: 'list', data: [{ id: 'fixture-chat' }] });
    }, gateway);
    assert.equal((await connect()).url, remote);
    assert.equal(observations, 0, 'a remote connection does not wait for an unselected built-in Gateway');
    assert.equal(existsSync(pending), false);
    writeFileSync(pending, 'local');
    assert.equal((await connect()).url, undefined);
    assert.equal(values.get(urlName), remote);
    serving = true;
    assert.equal((await connect()).url, url);
    assert.equal(store.gatewayUsesBuiltin(), true);
    serving = false;
    assert.equal((await connect()).url, undefined);
    available = false;
    assert.equal((await connect()).url, undefined);
    assert.equal(values.get(urlName), url);
    assert.equal(values.get(remoteName), remote);
    assert.equal(store.gatewayUsesBuiltin(), true);
    assert.equal(existsSync(pending), true);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('first launch will not adopt a listener without matching built-in ownership', async () => {
  const home = scratch();
  const store = new WebStore(join(home, 'web.sqlite'));
  try {
    writeFileSync(join(home, 'gateway.json'), '{"port":4105}');
    const pending = join(home, gatewayBuiltinSetupFile);
    writeFileSync(pending, 'local');
    let calls = 0;
    let writes = 0;
    const credentials = { readCredentials: () => ({ [gatewayCredentialNames[0]]: 'http://127.0.0.1:4105/v1' }),
      writeCredential: () => { writes++; } };
    const fetchGateway: typeof fetch = async input => {
      calls++;
      return new URL(String(input)).pathname.endsWith('/models') ? Response.json({ data: [{ id: 'model-a' }] }) : new Response(null);
    };
    for (const [ours, port] of [[false, 4105], [true, 4106]] as const) {
      const gateway = new BuiltinGateway({ home, cli: async args => {
        assert.deepEqual(args, ['status', '--quick']);
        return { code: 0, json: { ok: true, state: 'serving', ours, managed: true, port } };
      } });
      assert.equal((await startupGatewayConnection(home, store, credentials, true, { oep: home }, fetchGateway, gateway)).url, undefined);
    }
    assert.equal(calls, 0);
    assert.equal(writes, 0);
    assert.equal(store.gatewayUsesBuiltin(), false);
    assert.equal(existsSync(pending), true);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('launch and connection tests synchronize valid gateway settings and try missing sign-in once', async () => {
  const home = scratch();
  writeFileSync(join(home, 'gateway.json'), '{}');
  const calls: string[][] = [];
  let state = 'stopped';
  let token = { present: false, expired: false };
  let stale = true;
  let renewed = false;
  let issue: Record<string, unknown> | null = null;
  const gateway = new BuiltinGateway({ home, platform: 'linux', homes: {}, cli: async (args) => {
    calls.push(args);
    if (args[0] === 'sync') stale = false;
    if (args[0] === 'refresh-token') return { code: renewed ? 0 : 1, json: { ok: renewed } };
    if (args[0] === 'start' || args[0] === 'restart') { state = 'serving'; token.present = true; }
    return { code: 0, json: { ok: true, state, ours: state === 'serving' || state === 'starting', configured: true,
      managed: true, token, config_stale: stale, issue } };
  } });
  try {
    await gateway.startOnLaunch();
    assert.deepEqual(calls.splice(0), [['status', '--quick'], ['sync'], ['refresh-token']]);
    token = { present: true, expired: true };
    await gateway.startOnLaunch();
    assert.deepEqual(calls.splice(0), [['status', '--quick']]);
    issue = { code: 'config-invalid', line: 3, column: 1 };
    assert.deepEqual((await gateway.prepareConnection()).issue, issue);
    assert.deepEqual(calls.splice(0), [['status'], ['status']]);
    issue = null;
    renewed = true;
    stale = true;
    token = { present: false, expired: false };
    assert.equal((await gateway.prepareConnection()).state, 'serving');
    assert.deepEqual(calls.splice(0), [['status'], ['sync'], ['refresh-token'], ['start', '--wait', '30'], ['status']]);
    stale = true;
    assert.equal((await gateway.test(true)).passed, true);
    assert.deepEqual(calls.splice(0), [['status'], ['sync'], ['restart', '--wait', '30'], ['status'], ['test'], ['status']]);
    await gateway.startOnLaunch();
    assert.deepEqual(calls, [['status', '--quick']]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Restart Gateway selects a free port and leaves the process occupying the old port alone', async () => {
  const home = scratch();
  writeFileSync(join(home, 'gateway.json'), '{}');
  const calls: string[][] = [];
  let port = 4000;
  let serving = false;
  const gateway = new BuiltinGateway({ home, platform: 'linux', portAvailable: async candidate => candidate === 4101,
    cli: async (args) => {
      calls.push(args);
      if (args[0] === 'set') port = Number(args[2]);
      if (args[0] === 'start') serving = true;
      return { code: 0, json: { ok: true, managed: true, configured: true, port,
        state: 'serving', ours: serving, issue: serving ? null : { code: 'port-in-use' }, token: { present: true } } };
    } });
  try {
    assert.equal((await gateway.prepareConnection()).issue?.code, 'port-in-use');
    assert.deepEqual(calls.splice(0), [['status'], ['status']]);
    const recovered = await gateway.restart();
    assert.equal(recovered.port, 4101);
    assert.equal(recovered.issue, null);
    assert.deepEqual(calls, [['status'], ['set', '--port', '4101'], ['start', '--wait', '30'], ['status']]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('oep-gateway.json is parsed strictly and carries no secret or default address', () => {
  assert.deepEqual(parseGatewaySetupConfig(config), {
    upstreamUrl: config.upstreamUrl, defaultModel: 'model-a', port: 4000, allowLan: false,
    models: [{ name: 'model-a', upstream: 'model-a' }, { name: 'model-b', upstream: 'up-b' }],
  });
  const { port: _port, allowLan: _lan, defaultModel: _default, ...minimal } = config;
  assert.deepEqual(parseGatewaySetupConfig(minimal), { upstreamUrl: config.upstreamUrl, defaultModel: 'model-a', port: 4000,
    models: [{ name: 'model-a', upstream: 'model-a' }, { name: 'model-b', upstream: 'up-b' }] });
  const { upstreamUrl: _missing, ...noUpstream } = config;
  assert.equal(parseGatewaySetupConfig(noUpstream), undefined, 'missing upstream');
  for (const change of [
    { upstreamUrl: 'http://llm.example.com/api' }, { upstreamUrl: ['https://user:pw', 'llm.example.com'].join('@') },
    { upstreamUrl: 'https://llm.example.com/api?token=x' }, { upstreamUrl: 'https://llm.example.com/a#b' }, { upstreamUrl: '' },
    { authentication: 'basic' }, { formatVersion: 2 }, { models: [] }, { models: ['a', 'a'] }, { models: ['bad name'] },
    { models: [{ name: 'a', key: 'x' }] }, { defaultModel: 'missing' }, { port: 80 }, { port: 4000.5 }, { allowLan: 'yes' },
    { apiKey: 'x' },
  ]) assert.equal(parseGatewaySetupConfig({ ...config, ...change }), undefined, JSON.stringify(change));
  assert.ok(parseGatewaySetupConfig({ ...config, upstreamUrl: 'http://127.0.0.1:9000/v1' }));
  assert.deepEqual(gatewaySettingsJson(parseGatewaySetupConfig(config)!), { port: 4000, upstream: config.upstreamUrl,
    default_model: 'model-a', models: [{ name: 'model-a', upstream: 'model-a', note: '' }, { name: 'model-b', upstream: 'up-b', note: '' }] });
  // The repository carries no upstream default: only documentation examples and the LiteLLM cost-map host appear.
  const sources = [...readdirSync('apps/adapter/src/llm-gateway').map(name => join('apps/adapter/src/llm-gateway', name)),
    'scripts/windows/gateway-handoff.ts', 'scripts/windows/Set-OEPGatewayFirewall.ps1', 'scripts/windows/Install-OEPDesktop.ps1',
    'scripts/windows/Get-OEPDesktopGatewayChoice.ps1', 'scripts/release/build-desktop.mjs', 'scripts/release/desktop-installer.nsi',
    ...readdirSync('workers/python/oep_gateway').filter(name => name.endsWith('.py')).map(name => join('workers/python/oep_gateway', name))];
  for (const path of sources) {
    for (const [url] of readFileSync(path, 'utf8').matchAll(/https:\/\/[A-Za-z0-9.-]+/g)) {
      assert.match(url, /^https:\/\/(?:raw\.githubusercontent\.com)$/, path + ' ' + url);
    }
  }
});

test('gateway detection follows handoff, AEP home, OEP home, then health', async () => {
  const root = scratch();
  try {
    const aep = join(root, 'aep');
    const oep = join(root, 'oep');
    const handoff = join(root, 'handoff.json');
    let probes = 0;
    const health: typeof fetch = async () => { probes++; return new Response(null, { status: 200 }); };
    const down: typeof fetch = async () => { probes++; throw new Error('refused'); };
    assert.deepEqual(await findGateway(handoff, { aep, oep }, down), { handoffStage: 'handoff-missing' });
    assert.equal((await findGateway(handoff, { aep, oep }, health)).found?.source, 'health');
    assert.equal((await findGateway(handoff, { aep, oep }, health, false)).found, undefined);
    mkdirSync(oep, { recursive: true });
    writeFileSync(join(oep, 'gateway.env'), '');
    writeFileSync(join(oep, 'gateway.json'), JSON.stringify({ port: 4100, default_model: 'model-a' }));
    probes = 0;
    assert.deepEqual((await findGateway(handoff, { aep, oep }, health)).found, {
      source: 'oep', baseUrl: 'http://127.0.0.1:4100', healthUrl: 'http://127.0.0.1:4100/health/liveliness',
      installDir: oep, keyFile: join(oep, 'gateway.env'), keyName: 'LITELLM_MASTER_KEY', defaultModel: 'model-a' });
    assert.equal(probes, 0);
    mkdirSync(aep, { recursive: true });
    writeFileSync(join(aep, 'gateway.json'), JSON.stringify({ port: 'x' }));
    assert.equal((await findGateway(handoff, { aep, oep }, health)).found?.source, 'oep', 'AEP home without its token file');
    writeFileSync(join(aep, 'gateway.env'), '');
    const fromAep = (await findGateway(handoff, { aep, oep }, health)).found;
    assert.deepEqual([fromAep?.source, fromAep?.baseUrl], ['aep', 'http://127.0.0.1:4000']);
    writeFileSync(handoff, JSON.stringify({ formatVersion: 1, baseUrl: 'http://127.0.0.1:4200', healthUrl: 'http://127.0.0.1:4200/health/liveliness',
      keyFile: join(root, 'other.env'), keyName: 'KEY', installDir: root, version: '1' }));
    assert.equal((await findGateway(handoff, { aep, oep }, health)).found?.source, 'handoff');
    writeFileSync(handoff, '{');
    assert.deepEqual(await findGateway(handoff, {}, down), { handoffStage: 'handoff-invalid' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the gateway command runner classifies antivirus wording but preserves ordinary exit codes', async () => {
  const command = (message: string) => [process.execPath, '-e', 'console.error(' + JSON.stringify(message) + '); process.exit(5)'];
  assert.deepEqual(await runCommand(command('RemoveFileSystemItemUnAuthorizedAccess')), { code: 5, stdout: '' });
  assert.deepEqual(await runCommand(command('This file contains a virus')), {
    code: 5, stdout: '', failure: 'blocked-by-security-software',
  });
});

test('LAN firewall commands elevate one interactive helper step for Domain and Private profiles only', async () => {
  const helper = 'C:\\Program Files\\OEP\\scripts\\windows\\Set-OEPGatewayFirewall.ps1';
  const add = firewallElevationCommand('add', 4000, helper, 'powershell.exe');
  assert.deepEqual(add, ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
    '-File', helper, '-Action', 'Add', '-Port', '4000', '-RequestElevation']);
  assert.deepEqual(firewallElevationCommand('remove', 4100, helper, 'powershell.exe').slice(-5),
    ['-Action', 'Remove', '-Port', '4100', '-RequestElevation']);
  assert.throws(() => firewallElevationCommand('add', 80, helper));
  assert.throws(() => firewallElevationCommand('add', 4000, 'C:\\a"b.ps1'));
  assert.deepEqual(firewallQueryCommand('powershell.exe', helper).slice(-4), ['-File', helper, '-Action', 'Query']);
  assert.deepEqual([0, 1223, 1, null].map(lanOutcome), ['ok', 'declined', 'failed', 'failed']);
  const silent: string[][] = [];
  assert.equal(await changeFirewallRule('add', 4000, helper, async argv => {
    silent.push(argv);
    return { code: 1, stdout: '' };
  }, false), 'failed');
  assert.equal(silent.length, 1);
  assert.deepEqual(silent[0].slice(-6), ['-File', helper, '-Action', 'Add', '-Port', '4000']);
  const script = readFileSync('scripts/windows/Set-OEPGatewayFirewall.ps1', 'utf8');
  assert.match(script, /Start-Process.*-Verb RunAs -Wait -PassThru/);
  assert.match(script, /Get-NetFirewallRule -PolicyStore ActiveStore/);
  const rule = script.split('\n').filter(line => /New-NetFirewallRule|-Direction|-Profile|-RemoteAddress/.test(line)).join('\n');
  assert.match(rule, /-Direction Inbound -Action Allow -Protocol TCP -LocalPort \$Port/);
  assert.match(rule, /-Profile Domain, Private -RemoteAddress LocalSubnet/);
  assert.doesNotMatch(rule, /Public|Any\b/);
  assert.match(script, /Get-NetFirewallRule -PolicyStore PersistentStore \|\s+Where-Object \{ \$_\.Name -eq \$name \}/);
  assert.match(script, /if \(\$rules\) \{ \$rules \| Remove-NetFirewallRule \}/);
  assert.match(script, /if \(\$Action -eq 'Add'\)/);
  assert.match(script, /\[ValidateRange\(1024, 65535\)\]/);
  assert.doesNotMatch(script, /netsh/i);
});

test('wheel members map into site-packages and unsafe names are refused', () => {
  assert.equal(wheelMemberPath('litellm/__init__.py'), 'litellm/__init__.py');
  assert.equal(wheelMemberPath('pywin32.pth'), 'pywin32.pth');
  assert.equal(wheelMemberPath('pkg-1.0.data/purelib/pkg/x.py'), 'pkg/x.py');
  assert.equal(wheelMemberPath('pkg-1.0.data/scripts/tool.py'), undefined);
  assert.equal(wheelMemberPath('folder/'), undefined);
  assert.equal(wheelMemberPath('litellm/proxy/out/__next.!KGRhc2hib2FyZCk/a b.txt'), 'litellm/proxy/out/__next.!KGRhc2hib2FyZCk/a b.txt');
  for (const name of ['../x.py', '/x.py', 'C:/x.py', 'a\\b.py', 'a//b.py', 'a/./b.py']) assert.throws(() => wheelMemberPath(name), name);
});

function fakeRelease(root: string, wheels: Record<string, Record<string, string>>) {
  const source = join(root, 'release');
  mkdirSync(join(source, 'vendor', 'python', 'Lib', 'site-packages', 'oep_only'), { recursive: true });
  writeFileSync(join(source, 'vendor', 'python', 'python.exe'), 'fake python');
  writeFileSync(join(source, 'vendor', 'python', 'python312.zip'), 'stdlib');
  writeFileSync(join(source, 'vendor', 'python', 'python312._pth'), 'python312.zip\r\n.\r\nLib\\site-packages\r\n');
  writeFileSync(join(source, 'vendor', 'python', 'Lib', 'site-packages', 'oep_only', 'x.py'), '');
  mkdirSync(join(source, 'vendor', 'llm-gateway', 'wheels'), { recursive: true });
  const list = Object.entries(wheels).map(([filename, files]) => {
    const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)])));
    writeFileSync(join(source, 'vendor', 'llm-gateway', 'wheels', filename), bytes);
    return { name: filename.split('-')[0], version: '1.0', filename, sha256: sha256(bytes), license: 'MIT' };
  });
  writeFileSync(join(source, 'vendor', 'llm-gateway', 'wheels.json'), JSON.stringify({ format: 1, litellm: '1.94.1', wheels: list }));
  mkdirSync(join(source, 'workers', 'python', 'oep_gateway'), { recursive: true });
  for (const name of readdirSync('workers/python/oep_gateway').filter(file => /\.(?:py|ps1)$/.test(file))) {
    writeFileSync(join(source, 'workers', 'python', 'oep_gateway', name), readFileSync(join('workers/python/oep_gateway', name)));
  }
  writeFileSync(join(source, 'workers', 'python', 'oep_gateway_run.py'), readFileSync(bootstrap));
  return source;
}

test('the gateway runtime is built from the bundled Python and verified wheels', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {
      'alpha-1.0-py3-none-any.whl': { 'alpha/__init__.py': 'A = 1\n', 'alpha-1.0.data/scripts/alpha.exe': 'x', 'alpha.pth': 'alpha\n' },
      'beta-1.0-py3-none-any.whl': { 'beta-1.0.data/platlib/beta.py': 'B = 2\n' },
    });
    const home = join(root, 'home');
    assert.equal(await installGatewayRuntime(source, home), 'installed');
    const runtime = join(home, 'runtime');
    // The gateway reads the Windows proxy settings in its own process: no program of OEP's own is put next to it, and
    // one that OEP 1.0.45 left there is removed when the package files are refreshed.
    const leftovers = ['oep-system-proxy.exe', 'oep-system-proxy.sha256'];
    for (const name of leftovers) assert.ok(!existsSync(join(runtime, name)), name);
    for (const name of leftovers) writeFileSync(join(runtime, name), 'left by 1.0.45');
    assert.equal(await installGatewayRuntime(source, home), 'current');
    for (const name of leftovers) assert.ok(!existsSync(join(runtime, name)), name);
    assert.equal(readFileSync(join(runtime, 'python312._pth'), 'utf8'), 'python312.zip\r\n.\r\n');
    assert.ok(existsSync(join(runtime, 'Lib', 'site-packages', 'alpha', '__init__.py')));
    assert.ok(existsSync(join(runtime, 'Lib', 'site-packages', 'alpha.pth')));
    assert.ok(existsSync(join(runtime, 'Lib', 'site-packages', 'beta.py')));
    assert.ok(!existsSync(join(runtime, 'Lib', 'site-packages', 'oep_only')), 'OEP packages stay out of the gateway runtime');
    assert.ok(!readdirSync(runtime, { recursive: true }).some(path => String(path).includes('scripts')));
    assert.ok(existsSync(join(runtime, 'oep_gateway', 'launcher.py')) && existsSync(join(runtime, 'oep_gateway_run.py')));
    assert.equal(await installGatewayRuntime(source, home), 'current');
    writeFileSync(join(source, 'vendor', 'llm-gateway', 'wheels', 'beta-1.0-py3-none-any.whl'), 'tampered');
    const list = JSON.parse(readFileSync(join(source, 'vendor', 'llm-gateway', 'wheels.json'), 'utf8'));
    list.litellm = 'changed';
    writeFileSync(join(source, 'vendor', 'llm-gateway', 'wheels.json'), JSON.stringify(list));
    await assert.rejects(installGatewayRuntime(source, home), /SHA-256 mismatch/);
    await assert.rejects(installGatewayRuntime(source, home), (error: unknown) => error instanceof GatewayRuntimeError &&
      error.step === 'wheel' && error.code === 'sha256' && error.file === 'vendor/llm-gateway/wheels/beta-1.0-py3-none-any.whl');
    assert.ok(existsSync(join(runtime, 'Lib', 'site-packages', 'beta.py')), 'a failed rebuild keeps the working runtime');
    assert.ok(!existsSync(runtime + '.new'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a runtime file held open keeps the previous runtime and names the step and file', { skip: process.platform !== 'win32' }, async () => {
  const root = scratch();
  const holders: ReturnType<typeof spawn>[] = [];
  // A process whose working folder is inside the runtime holds that folder open, as a scanner or a stale gateway can.
  const hold = async (folder: string) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: folder, stdio: 'ignore', windowsHide: true });
    holders.push(child);
    await new Promise(done => child.once('spawn', done));
    return child;
  };
  try {
    const source = fakeRelease(root, { 'alpha-1.0-py3-none-any.whl': { 'alpha/__init__.py': 'A = 1\n' } });
    const home = join(root, 'home');
    const runtime = join(home, 'runtime');
    assert.equal(await installGatewayRuntime(source, home), 'installed');
    const marker = readFileSync(join(runtime, 'runtime.json'), 'utf8');
    const list = JSON.parse(readFileSync(join(source, 'vendor', 'llm-gateway', 'wheels.json'), 'utf8'));
    list.litellm = 'changed';
    writeFileSync(join(source, 'vendor', 'llm-gateway', 'wheels.json'), JSON.stringify(list));
    const holder = await hold(join(runtime, 'Lib'));
    await assert.rejects(installGatewayRuntime(source, home), (error: unknown) => error instanceof GatewayRuntimeError &&
      error.step === 'swap' && /^E[A-Z]+$/.test(error.code) && error.file === 'runtime');
    assert.equal(readFileSync(join(runtime, 'runtime.json'), 'utf8'), marker, 'the working runtime is untouched');
    assert.ok(existsSync(join(runtime, 'python.exe')) && existsSync(join(runtime, 'Lib', 'site-packages', 'alpha', '__init__.py')));
    assert.ok(!existsSync(runtime + '.new') && !existsSync(runtime + '.old'));
    holder.kill();
    await new Promise(done => holder.once('exit', done));
    assert.equal(await installGatewayRuntime(source, home), 'installed');

    // Refreshing only the package swaps the oep_gateway folder the same way.
    writeFileSync(join(source, 'workers', 'python', 'oep_gateway', 'state.py'), '# refreshed\n');
    const packageHolder = await hold(join(runtime, 'oep_gateway'));
    await assert.rejects(installGatewayRuntime(source, home), (error: unknown) => error instanceof GatewayRuntimeError &&
      error.step === 'swap' && error.file === 'oep_gateway');
    assert.notEqual(readFileSync(join(runtime, 'oep_gateway', 'state.py'), 'utf8'), '# refreshed\n');
    assert.ok(existsSync(join(runtime, 'oep_gateway', 'launcher.py')) && !existsSync(join(runtime, 'oep_gateway.new')));
    packageHolder.kill();
    await new Promise(done => packageHolder.once('exit', done));
    assert.equal(await installGatewayRuntime(source, home), 'current');
    assert.equal(readFileSync(join(runtime, 'oep_gateway', 'state.py'), 'utf8'), '# refreshed\n');
  } finally {
    for (const child of holders) child.kill();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a failed runtime install restarts the previous gateway and logs where it stopped', async () => {
  const lines: string[] = [];
  const calls: string[][] = [];
  const cli: GatewayCli = async args => {
    calls.push(args);
    if (args[0] === 'status') return { code: 0, json: { ok: true, ours: true, state: 'serving', managed: true, configured: true, port: 4100 } };
    return { code: 0, json: { ok: true } };
  };
  const root = scratch();
  try {
    const source = fakeRelease(root, { 'alpha-1.0-py3-none-any.whl': { 'alpha/__init__.py': 'A = 1\n' } });
    const outcome = await installBuiltinGateway({ source, home: join(root, 'home'), version: '1.0.0', allowLan: false, existing: true, cli,
      installRuntime: async () => { throw new GatewayRuntimeError('wheel', 'vendor/llm-gateway/wheels/alpha-1.0-py3-none-any.whl', 'EPERM'); },
      stopRuntimeProcesses: async () => 0, onProgress: progress => lines.push(...formatGatewaySetupProgress(progress).split('\n')) });
    assert.equal(outcome, 'builtin-failed');
    assert.deepEqual(calls.map(args => args[0]), ['status', 'stop', 'start']);
    assert.deepEqual(lines.filter(line => line.startsWith('gateway-runtime-failure')), [
      'gateway-runtime-failure wheel EPERM vendor/llm-gateway/wheels/alpha-1.0-py3-none-any.whl',
      'gateway-runtime-failure wheel EPERM vendor/llm-gateway/wheels/alpha-1.0-py3-none-any.whl']);
    assert.equal(lines.at(-2), 'gateway-step runtime failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
  const setupScript = readFileSync('scripts/windows/Install-OEPDesktop.ps1', 'utf8');
  assert.match(setupScript, /-cmatch '\^gateway-runtime-failure \(wheel-list\|python\|wheel\|package\|helper\|swap\) /);
  assert.match(setupScript, /Security software may have quarantined, locked or changed a gateway runtime file/);
  assert.match(setupScript, /安全軟體可能隔離、鎖定或修改了 Gateway 執行環境的檔案/);
});

/** The real Python control commands for init and set; everything that would touch Windows is faked. */
function setupCli(home: string, calls: string[][]): GatewayCli {
  const real = pythonGatewayCli(python, bootstrap, home);
  return async (args) => {
    calls.push(args);
    if (['init', 'set', 'sync'].includes(args[0])) return real(args);
    if (args[0] === 'start') return { code: 0, json: { ok: true, state: 'serving', ours: true,
      port: JSON.parse(readFileSync(join(home, 'gateway.json'), 'utf8')).port } };
    if (args[0] === 'verify-models') {
      const { port, models } = JSON.parse(readFileSync(join(home, 'gateway.json'), 'utf8'));
      return { code: 0, json: { ok: true, port, count: models.length } };
    }
    return { code: 0, json: { ok: true } };
  };
}

test('setup reports a fixed reason when company sign-in is pending', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {});
    const home = join(root, 'home');
    writeFileSync(join(root, 'oep-gateway.json'), JSON.stringify(config));
    for (const code of ['kerberos_rejected', 'sign_in_tls_failed', 'sign_in_https_required', 'https://fixture.example.invalid/private']) {
      const progress: unknown[] = [];
      const result = await installBuiltinGateway({ source, setupDir: root, home, version: '1.0.43', allowLan: false,
        installRuntime: async () => 'installed', portAvailable: async () => true,
        cli: async ([command]) => command === 'refresh-token'
          ? { code: 1, json: { ok: false, code, detail: 'synthetic private diagnostic' } }
          : { code: 0, json: { ok: true, configured: true } },
        onProgress: step => progress.push(step) });
      assert.equal(result, 'builtin-sign-in-pending');
      assert.deepEqual(progress.at(-1), { step: 'sign-in', result: 'failed',
        reason: code.startsWith('https:') ? 'status-unavailable' : code });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('setup stops before changing an existing Gateway when its status is unavailable', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {});
    const home = join(root, 'home');
    const calls: unknown[] = [];
    const gateway = new BuiltinGateway({ home, cli: async (args, timeout) => {
      calls.push([args, timeout]);
      return { code: null };
    } });
    mkdirSync(home);
    writeFileSync(join(home, 'gateway.json'), '{}');
    await gateway.quickStatus(5_000);
    assert.equal(await installBuiltinGateway({ source, home, version: '1.0.44', existing: true, allowLan: false,
      cli: async (args, timeout) => { calls.push([args, timeout]); return { code: null }; },
      installRuntime: async () => assert.fail('Setup must preserve the existing runtime when status is unknown'),
    }), 'builtin-refresh-failed');
    assert.deepEqual(calls, [[['status', '--quick'], 5_000], [['status', '--quick'], undefined]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('upgrading with a sidecar preserves a valid token and verifies the restarted gateway', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {});
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'gateway.json'), '{"port":4100}');
    writeFileSync(join(root, 'oep-gateway.json'), JSON.stringify(config));
    const token = { present: true, readable: true, expired: false, days_left: 27 };
    const calls: string[] = [];
    const progress: unknown[] = [];
    const cli: GatewayCli = async ([command]) => {
      calls.push(command);
      return { code: 0, json: { ok: true, configured: true, state: 'serving', ours: true, port: 4100, count: 2, token } };
    };
    assert.equal(await installBuiltinGateway({ source, setupDir: root, home, version: '1.0.44', existing: true, allowLan: false,
      cli, installRuntime: async () => 'current', portAvailable: async port => port === 4100,
      onProgress: step => progress.push(step) }), 'builtin-installed');
    assert.deepEqual(calls, ['status', 'stop', 'init', 'sync', 'start', 'verify-models']);
    assert.deepEqual(progress.slice(-3), [{ step: 'sign-in', result: 'ok' }, { step: 'start', result: 'ok' },
      { step: 'models', result: 'ok', port: 4100, count: 2 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('setup renews a due or unreadable token without force and can start with a still-valid token', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {});
    const home = join(root, 'home');
    writeFileSync(join(root, 'oep-gateway.json'), JSON.stringify(config));
    for (const readable of [true, false]) {
      const calls: string[][] = [];
      const cli: GatewayCli = async args => {
        calls.push(args);
        if (args[0] === 'refresh-token') return { code: 1, json: { ok: false, code: 'no_kerberos_ticket' } };
        return { code: 0, json: { ok: true, configured: true, state: 'serving', ours: true, port: 4100, count: 2,
          token: { present: true, readable, expired: false, days_left: readable ? 0.5 : null } } };
      };
      assert.equal(await installBuiltinGateway({ source, setupDir: root, home, version: '1.0.44', allowLan: false, cli,
        installRuntime: async () => 'current', portAvailable: async port => port === 4100 }),
      readable ? 'builtin-installed' : 'builtin-sign-in-pending');
      const attempt = calls.find(([command]) => command === 'refresh-token');
      assert.deepEqual(attempt, ['refresh-token']);
      assert.equal(calls.some(([command]) => command === 'start'), readable);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the watcher renews a serving owned Gateway when due and paces further attempts', async () => {
  const home = scratch();
  try {
    writeFileSync(join(home, 'gateway.json'), '{}');
    let now = 0;
    let days_left = 8;
    const attempts: number[] = [];
    const cli: GatewayCli = async args => {
      if (args[0] === 'refresh-token') {
        assert.deepEqual(args, ['refresh-token', '--restart']);
        attempts.push(now);
        return { code: 1, json: { ok: false, code: 'no_kerberos_ticket' } };
      }
      return { code: 0, json: { ok: true, state: 'serving', ours: true, managed: true, configured: true,
        token: { present: true, readable: true, expired: false, days_left } } };
    };
    const gateway = new BuiltinGateway({ home, cli });
    const tick = () => gateway.checkRecovery(() => true, () => now);
    await tick();
    days_left = 7;
    await tick();
    now = 16_000;
    await tick();
    now = 900_000;
    await tick();
    assert.deepEqual(attempts, [0, 900_000]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('setup rechecks a late owned gateway on its saved port before applying its models', async () => {
  const root = scratch();
  try {
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'gateway.json'), JSON.stringify({ port: 4100 }));
    writeFileSync(join(root, 'oep-gateway.json'), JSON.stringify(config));
    for (const folder of ['vendor/python', 'vendor/llm-gateway', 'workers/python']) mkdirSync(join(root, folder), { recursive: true });
    for (const file of ['vendor/python/python.exe', 'vendor/llm-gateway/wheels.json', 'workers/python/oep_gateway_run.py']) {
      writeFileSync(join(root, file), 'fixture');
    }
    const available: number[] = [];
    const progress: unknown[] = [];
    const firewall: unknown[] = [];
    const run = setupCli(home, []);
    let launched = false;
    const cli: GatewayCli = async args => {
      if (args[0] === 'status') return { code: 0, json: { ok: true, port: 4100, ours: true,
        state: launched ? 'serving' : 'starting' } };
      if (args[0] === 'start') { launched = true; return { code: 0, json: { ok: true, port: 4100, ours: true, state: 'starting' } }; }
      return run(args);
    };
    assert.equal(await installBuiltinGateway({ source: root, setupDir: root, home, cli, version: '1.0.40', existing: true,
      allowLan: false, installRuntime: async () => 'installed', portAvailable: async port => { available.push(port); return port === 4100; },
      firewall: async () => ({ code: 0, stdout: 'absent' }), onFirewallRemoval: (...args) => firewall.push(args),
      onProgress: step => progress.push(step) }), 'builtin-installed');
    assert.deepEqual(available, [4100]);
    assert.deepEqual(firewall, [['not-needed', 'rule-absent']]);
    assert.deepEqual(progress.slice(-2), [{ step: 'start', result: 'ok' }, { step: 'models', result: 'ok', port: 4100, count: 2 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('firewall removal reports absence, UAC cancellation, command errors and failed verification separately', async () => {
  const cases = [
    ['absent', null, '', 'not-needed', 'rule-absent'],
    ['unknown', null, '', 'failed', 'rule-query-unavailable'],
    ['present', 1223, '', 'declined', 'uac-cancelled'],
    ['present', 3, '', 'failed', 'helper-remove-failed'],
    ['present', 5, '', 'failed', 'elevation-launch-failed'],
    ['present', 10005, '', 'failed', 'elevation-error-5'],
    ['present', 0, 'present', 'failed', 'rule-still-present'],
    ['disabled', 0, 'absent', 'removed', undefined],
  ] as const;
  for (const [rule, code, after, result, reason] of cases) {
    let calls = 0;
    const reports: unknown[] = [];
    assert.equal(await removeGatewayFirewallRule(rule, 4100, 'synthetic.ps1', 'prompt',
      async () => ++calls === 1 ? { code, stdout: '' } : { code: 0, stdout: after }, (...args) => reports.push(args)), result);
    assert.deepEqual(reports, [[result, reason]]);
    assert.equal(calls, rule === 'absent' || rule === 'unknown' ? 0 : code === 0 ? 2 : 1);
  }
});

test('local-only gateway installation distinguishes confirmed rules from unknown state without elevation', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {});
    const home = join(root, 'home');
    writeFileSync(join(root, 'oep-gateway.json'), JSON.stringify(config));
    for (const [index, rule] of ['unknown', 'present', 'disabled', 'unknown'].entries()) {
      const reports: unknown[] = [];
      const commands: string[][] = [];
      const stage = await installBuiltinGateway({ source, setupDir: root, home, version: '1.0.42', allowLan: false,
        cli: setupCli(home, []), installRuntime: async () => 'installed', portAvailable: async () => true,
        firewall: async argv => { commands.push(argv); return { code: 0, stdout: rule }; },
        onFirewallRemoval: (...args) => reports.push(args) });
      assert.equal(stage, rule === 'unknown' ? 'builtin-installed' : 'builtin-firewall-removal-pending');
      assert.deepEqual(reports, rule === 'unknown' ? [['failed', 'rule-query-unavailable']] : [['skipped', 'defer-to-settings']]);
      assert.equal(commands.length, 1);
      assert.deepEqual(commands[0].slice(-2), ['-Action', 'Query']);
      assert.equal(existsSync(join(home, 'lan-used')), index > 0);
    }
    assert.equal(JSON.parse(readFileSync(join(home, 'gateway.json'), 'utf8')).allow_lan, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the selected built-in gateway restarts after two misses, refreshes sign-in and backs off on failed attempts', { timeout: 5_000 }, async () => {
  const home = scratch();
  try {
    writeFileSync(join(home, 'gateway.json'), '{}');
    let now = 1_000_000;
    let selected = false;
    let state = 'stopped';
    let expired = true;
    let refreshWorks = false;
    const calls: string[][] = [];
    const start = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const status = () => ({ ok: true, managed: true, configured: true, port: 4100, state, ours: state !== 'stopped',
      token: { present: true, expired } });
    const gateway = new BuiltinGateway({ home, platform: 'linux', cli: async args => {
      calls.push(args);
      if (args[0] === 'refresh-token') {
        if (refreshWorks) expired = false;
        return { code: refreshWorks ? 0 : 1, json: { ok: refreshWorks } };
      }
      if (args[0] === 'start') {
        start.resolve();
        await release.promise;
        state = 'serving';
      }
      if (args[0] === 'stop') state = 'stopped';
      return { code: 0, json: status() };
    } });
    const check = () => gateway.checkRecovery(() => selected, () => now);
    await check();
    assert.deepEqual(calls, []);
    selected = true;
    await withGatewaySetup(home, check);
    assert.deepEqual(calls, []);
    await check();
    assert.deepEqual(calls, [['status', '--quick']]);
    await check();
    assert.deepEqual(calls.at(-1), ['refresh-token', '--force']);
    assert.deepEqual((await gateway.status()).recovery, { state: 'backoff', reason: 'sign-in', retryAt: now + 10_000 });
    now += 10_000;
    await check();
    assert.deepEqual((await gateway.status()).recovery, { state: 'backoff', reason: 'sign-in', retryAt: now + 20_000 });
    now += 5_000;
    await check();
    assert.deepEqual(calls.at(-1), ['status', '--quick']);
    now += 15_000;
    refreshWorks = true;
    const running = check();
    await start.promise;
    try {
      const view = await gateway.status();
      assert.equal(view.state, 'starting');
      assert.deepEqual(view.recovery, { state: 'restarting' });
    } finally { release.resolve(); }
    await running;
    assert.equal((await gateway.status()).state, 'serving');
    assert.equal((await gateway.status()).recovery, undefined);
    await gateway.stop();
    await check();
    assert.deepEqual(calls.at(-1), ['status']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('setup imports a detected LiteLLM configuration and only its referenced upstream credential', { skip: process.platform !== 'win32' }, async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {});
    const setupDir = join(root, 'setup');
    const foreign = join(root, 'foreign');
    const home = join(root, 'home');
    for (const dir of [setupDir, foreign, home]) mkdirSync(dir);
    const upstream = 'https://chat.example.invalid/api';
    const token = randomUUID();
    const foreignKey = randomUUID();
    const foreignEnv = join(foreign, '.env');
    const localEnv = join(home, 'gateway.env');
    const tokenName = 'FIXTURE_UPSTREAM';
    const upstreamPrefix = 'OEP_GATEWAY_UPSTREAM_TOKEN=';
    writeFileSync(foreignEnv, keyPrefix + foreignKey + '\n' + tokenName + '="' + token + '"\nOTHER=fixture\n');
    writeFileSync(join(foreign, 'litellm-config.yaml'), [
      'model_list:',
      '  - model_name: fixture-chat',
      '    litellm_params:',
      '      model: hosted_vllm/upstream-chat',
      '      api_base: ' + upstream,
      '      api_key: os.environ/' + tokenName,
      '  - model_name: fixture-faster',
      '    litellm_params:',
      '      model: hosted_vllm/fixture-faster',
      '      api_base: ' + upstream + '/',
      '      api_key: os.environ/' + tokenName,
      '  - model_name: fixture-embedding',
      '    model_info: {mode: embedding}',
      '    litellm_params: {api_base: https://embeddings.example.invalid}',
    ].join('\n'));
    const baseUrl = 'http://127.0.0.1:4000';
    const handoff = JSON.stringify({ formatVersion: 1, baseUrl, healthUrl: baseUrl + '/health/liveliness',
      keyFile: foreignEnv, keyName: 'LITELLM_MASTER_KEY', installDir: foreign, version: 'fixture', defaultModel: 'fixture-faster' });
    writeFileSync(join(home, 'handoff.json'), handoff);
    const calls: string[][] = [];
    const install = (target: string, aep?: string) => installBuiltinGateway({ source, setupDir, home: target,
      version: '1.0.0', allowLan: false, cli: setupCli(target, calls), installRuntime: async () => 'installed',
      portAvailable: async port => port === 4100, homes: { oep: target, aep } });
    assert.equal(await install(home), 'builtin-installed');
    const settings = JSON.parse(readFileSync(join(home, 'gateway.json'), 'utf8'));
    assert.equal(settings.upstream, upstream);
    assert.equal(settings.port, 4100);
    assert.equal(settings.default_model, 'fixture-faster');
    assert.deepEqual(settings.models.map(({ name, upstream }: { name: string; upstream: string }) => [name, upstream]),
      [['fixture-chat', 'upstream-chat'], ['fixture-faster', 'fixture-faster']]);
    const storedEnv = readFileSync(localEnv, 'utf8');
    assert.ok(storedEnv.split(/\r?\n/).includes(upstreamPrefix + token), 'The imported credential is available');
    assert.ok(!storedEnv.includes(foreignKey) && !storedEnv.includes('OTHER='));
    assert.ok(!JSON.stringify(calls).includes(token), 'The upstream credential is not on the command line');
    assert.ok(!JSON.stringify(settings).includes(token), 'The upstream credential is not in gateway settings');
    assert.deepEqual(calls.map(args => args[0]), ['init', 'autostart', 'sync', 'refresh-token', 'start', 'verify-models']);
    // A gateway started by hand from the runtime keeps its files open: setup stops those runtime processes and retries.
    let attempts = 0;
    const stoppedFolders: string[] = [];
    assert.equal(await installBuiltinGateway({ source, setupDir, home, version: '1.0.0', allowLan: false, cli: setupCli(home, []),
      installRuntime: async () => { if (attempts++ === 0) throw new Error('EBUSY'); return 'installed'; },
      stopRuntimeProcesses: async folder => { stoppedFolders.push(folder); return 1; },
      portAvailable: async port => port === 4100, homes: { oep: home } }), 'builtin-installed');
    assert.deepEqual([attempts, stoppedFolders], [2, [join(home, 'runtime')]]);
    assert.equal(readFileSync(join(home, 'handoff.json'), 'utf8'), handoff);

    const marker = join(root, gatewayBuiltinSetupFile);
    writeFileSync(marker, 'local');
    const store = new WebStore(join(root, 'web.sqlite'));
    try {
      const values: Record<string, string | undefined> = {};
      const credentials = { readCredentials: () => ({ ...values }),
        writeCredential: (name: string, value: string | null) => { values[name] = value ?? undefined; } };
      const fetchGateway: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.port !== '4000') return new Response(null, { status: 503 });
        if (url.pathname === '/health/liveliness') return new Response(null);
        if (url.pathname === '/v1/models' && new Headers(init?.headers).get('authorization') === 'Bearer ' + foreignKey) {
          return Response.json({ object: 'list', data: [{ id: 'fixture-faster' }] });
        }
        return new Response(null, { status: 401 });
      };
      assert.equal((await startupGatewayConnection(root, store, credentials, true, { oep: home }, fetchGateway)).url, baseUrl + '/');
      assert.equal(store.gatewayUsesBuiltin(), false);
      assert.equal(existsSync(marker), true);
    } finally { store.close(); }

    const aep = join(root, 'prior');
    const aepTarget = join(root, 'from-prior');
    mkdirSync(aep);
    mkdirSync(aepTarget);
    const aepUpstream = 'https://prior.example.invalid/api';
    writeFileSync(join(aep, 'gateway.json'), JSON.stringify({ upstream: aepUpstream, models: [{ name: 'fixture-prior' }] }));
    writeFileSync(join(aepTarget, 'handoff.json'), handoff);
    assert.equal(await install(aepTarget, aep), 'builtin-installed');
    assert.equal(JSON.parse(readFileSync(join(aepTarget, 'gateway.json'), 'utf8')).upstream, aepUpstream);

    const sidecarTarget = join(root, 'from-sidecar');
    mkdirSync(sidecarTarget);
    writeFileSync(join(sidecarTarget, 'handoff.json'), handoff);
    writeFileSync(join(setupDir, 'oep-gateway.json'), JSON.stringify({ ...config, upstreamUrl: 'https://sidecar.example.invalid' }));
    assert.equal(await install(sidecarTarget, aep), 'builtin-installed');
    assert.equal(JSON.parse(readFileSync(join(sidecarTarget, 'gateway.json'), 'utf8')).upstream, 'https://sidecar.example.invalid');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('setup leaves the foreign gateway on 4000 and hands off the built-in gateway on 4100', async () => {
  const root = scratch();
  const server = createServer((request, response) => {
    if (request.url === '/health/liveliness') return response.writeHead(200).end();
    if (request.url === '/v1/models' && request.headers.authorization === undefined) {
      return response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: [{ id: 'model-a' }, { id: 'model-b' }] }));
    }
    response.writeHead(404).end();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const fixturePort = (server.address() as AddressInfo).port;
    const port = 4100;
    const source = fakeRelease(root, {});
    const setupDir = join(root, 'setup');
    mkdirSync(setupDir);
    writeFileSync(join(setupDir, 'oep-gateway.json'), JSON.stringify({ ...config, port }));
    const home = join(root, 'home');
    const calls: string[][] = [];
    const elevations: string[][] = [];
    const probed: number[] = [];
    const stage = await installBuiltinGateway({ source, setupDir, home, version: '1.0.22', allowLan: true, silent: true,
      cli: setupCli(home, calls), installRuntime: async () => 'installed',
      portAvailable: async candidate => { probed.push(candidate); return candidate === port; },
      firewall: async (argv) => { elevations.push(argv); return { code: 0, stdout: '' }; } });
    assert.equal(stage, 'builtin-installed');
    assert.deepEqual(probed, [4100]);
    assert.deepEqual(calls.map(args => args[0]), ['init', 'set', 'autostart', 'sync', 'refresh-token', 'start', 'verify-models']);
    assert.deepEqual(elevations[0].slice(-2), ['-Port', '4100']);
    assert.ok(!existsSync(join(home, 'setup-settings.json')));
    const settings = JSON.parse(readFileSync(join(home, 'gateway.json'), 'utf8'));
    assert.deepEqual([settings.port, settings.upstream, settings.allow_lan, settings.default_model], [port, config.upstreamUrl, true, 'model-a']);
    const lanKey = keyLine(home);
    assert.match(lanKey, /^sk-oep-[a-f0-9]{32}$/);

    const values: Record<string, string | null> = {};
    const credentials = { readCredentials: () => ({ ...values }), writeCredential: (name: string, value: string | null) => { values[name] = value; } };
    const data = join(root, 'data');
    const builtinHandoff = JSON.parse(readFileSync(join(home, 'handoff.json'), 'utf8'));
    assert.equal(new URL(builtinHandoff.healthUrl).port, '4100');
    const foreignFile = join(root, 'foreign.env');
    writeFileSync(foreignFile, 'LITELLM_MASTER_KEY=foreign-fixture');
    const handoff = join(root, 'handoff.json');
    writeFileSync(handoff, JSON.stringify({ ...builtinHandoff, keyFile: foreignFile,
      baseUrl: 'http://127.0.0.1:4000', healthUrl: 'http://127.0.0.1:4000/health/liveliness' }));
    const fetchGateway: typeof fetch = async (target, options) => {
      const url = new URL(String(target));
      assert.equal(url.port, '4100', 'Built-in selection must never probe the foreign listener');
      url.port = String(fixturePort);
      return fetch(url, options);
    };
    const applied = await applyGatewayHandoff(data, handoff, 'installer-ok', credentials as never, fetchGateway, { oep: home }, 'local');
    assert.equal(applied, 'configured');
    assert.equal(values[gatewayCredentialNames[0]], 'http://127.0.0.1:' + port + '/v1');
    assert.equal(values[gatewayCredentialNames[1]], '');
    const active = await builtinGatewayConnection(home);
    assert.equal(active.key, '');
    assert.equal(new URL(active.url!).port, '4100');
    const store = new WebStore(join(data, 'web', 'web.sqlite'));
    try { assert.equal(store.gatewayUsesBuiltin(), true); } finally { store.close(); }

    // The old LAN key stays out of local responses and configuration.
    await installBuiltinGateway({ source, setupDir, home, version: '1.0.23', allowLan: false, cli: setupCli(home, []),
      installRuntime: async () => 'current', portAvailable: async candidate => candidate === port });
    assert.ok(keyLine(home) === lanKey);
    for (const name of readdirSync(home, { recursive: true }).map(String)) {
      if (name.startsWith('gateway.env') || !existsSync(join(home, name)) || !name.includes('.')) continue;
      assert.ok(!readFileSync(join(home, name), 'utf8').includes(lanKey), name);
    }
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a declined UAC prompt keeps the built-in gateway on loopback', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, {});
    const setupDir = join(root, 'setup');
    mkdirSync(setupDir);
    writeFileSync(join(setupDir, 'oep-gateway.json'), JSON.stringify(config));
    const home = join(root, 'home');
    const calls: string[][] = [];
    const elevations: string[][] = [];
    const declined: CommandRunner = async (argv) => { elevations.push(argv); return { code: 1223, stdout: '' }; };
    const stage = await installBuiltinGateway({ source, setupDir, home, version: '1.0.22', allowLan: true, cli: setupCli(home, calls),
      installRuntime: async () => 'installed', portAvailable: async () => true, firewall: declined });
    assert.equal(stage, 'builtin-lan-declined');
    assert.equal(elevations.length, 1);
    assert.ok(elevations[0].includes('-RequestElevation'));
    assert.deepEqual(elevations[0].slice(-5), ['-Action', 'Add', '-Port', '4000', '-RequestElevation']);
    assert.ok(!calls.some(args => args[0] === 'set'));
    assert.equal(JSON.parse(readFileSync(join(home, 'gateway.json'), 'utf8')).allow_lan, false);

    const accepted = join(root, 'home2');
    const stage2 = await installBuiltinGateway({ source, setupDir, home: accepted, version: '1.0.22', allowLan: true,
      cli: setupCli(accepted, []), installRuntime: async () => 'installed', portAvailable: async () => true,
      firewall: async () => ({ code: 0, stdout: '' }) });
    assert.equal(stage2, 'builtin-installed');
    assert.equal(JSON.parse(readFileSync(join(accepted, 'gateway.json'), 'utf8')).allow_lan, true);

    rmSync(join(setupDir, 'oep-gateway.json'));
    const bare = join(root, 'home3');
    const bareCalls: string[][] = [];
    assert.equal(await installBuiltinGateway({ source, setupDir, home: bare, version: '1.0.22', allowLan: false,
      cli: setupCli(bare, bareCalls), installRuntime: async () => 'installed', portAvailable: async () => true }), 'builtin-needs-upstream');
    assert.deepEqual(bareCalls.map(args => args[0]), ['init', 'autostart']);
    assert.equal(existsSync(join(bare, 'gateway.env')), false);
    writeFileSync(join(setupDir, 'oep-gateway.json'), JSON.stringify({ ...config, upstreamUrl: 'http://llm.example.com' }));
    assert.equal(await installBuiltinGateway({ source, setupDir, home: join(root, 'home4'), version: '1.0.22', allowLan: false,
      cli: setupCli(join(root, 'home4'), []), installRuntime: async () => 'installed', portAvailable: async () => true }), 'builtin-config-invalid');
    assert.equal(await installBuiltinGateway({ source: join(root, 'missing'), setupDir, home: join(root, 'home5'), version: '1', allowLan: false }),
      'builtin-unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('status maps to serving, starting, stopped and not ours without values', () => {
  const base = { ok: true, port: 4000, managed: true, configured: true, allow_lan: false, autostart: { on: true },
    token: { present: true, days_left: 12.7, expired: false }, last_refresh_error: 'secret-ish', last_test: null };
  const view = (change: object, installed = true, serving = false) => gatewayView({ ...base, ...change }, 'absent', installed, serving);
  assert.deepEqual([view({ state: 'serving', ours: true }).state, view({ state: 'serving', ours: false }).state,
    view({ state: 'starting', ours: true }).state, view({ state: 'stopped', ours: false }).state, view({ state: 'odd' }).state],
  ['serving', 'not-ours', 'starting', 'stopped', 'stopped']);
  assert.equal(view({ state: 'serving' }, false, true).state, 'not-ours');
  assert.equal(view({ state: 'serving' }, false, false).state, 'absent');
  const shown = view({ state: 'serving', ours: true, allow_lan: true, last_refresh_error: 'no_kerberos_ticket' });
  assert.deepEqual([shown.tokenDays, shown.allowLan, shown.refreshError, shown.autostart, shown.firewallRule], [12, true, 'no_kerberos_ticket', true, 'absent']);
  assert.equal(view({ state: 'serving' }).refreshError, null);
  assert.equal(gatewayView({ ok: false }, 'unknown', true).state, 'absent');
});

test('Settings actions copy the key without returning it and keep loopback when UAC is declined', async () => {
  const root = scratch();
  try {
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'gateway.json'), '{}');
    const key = ['sk', 'oep', 'f'.repeat(32)].join('-');
    writeFileSync(join(home, 'gateway.env'), 'OTHER=1\nLITELLM_MASTER_KEY=' + key + '\n');
    let state = 'serving';
    let ours = true;
    let allowLan = false;
    const calls: string[][] = [];
    const cli: GatewayCli = async (args) => {
      calls.push(args);
      if (args[0] === 'set' && args[1] === '--allow-lan') allowLan = args[2] === 'on';
      if (args[0] === 'status') return { code: 0, json: { ok: true, state, ours, port: 4000, managed: true, configured: true,
        allow_lan: allowLan, token: {} } };
      return { code: 0, json: { ok: true } };
    };
    const copied: string[] = [];
    let firewallCode = 1223;
    const gateway = new BuiltinGateway({ home, cli, platform: 'linux', helper: 'helper.ps1',
      firewall: async () => ({ code: firewallCode, stdout: '' }), clipboard: async (value) => { copied.push(value); return true; } });
    await assert.rejects(gateway.copyKey(), (error: { detail?: { code?: string } }) => error.detail?.code === 'llm-gateway-key-missing');
    assert.deepEqual(copied, []);
    assert.ok(!clipboardCommand('powershell.exe').join(' ').includes(key));
    assert.deepEqual(clipboardCommand('powershell.exe').slice(1, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned']);

    const declined = await gateway.setLan(true);
    assert.equal(declined.outcome, 'declined');
    assert.ok(!calls.some(args => args[0] === 'set'));
    firewallCode = 0;
    const accepted = await gateway.setLan(true);
    assert.equal(accepted.outcome, 'ok');
    assert.deepEqual(await gateway.copyKey(), { copied: true });
    assert.equal(copied.length, 1);
    assert.ok(copied[0] === key);
    assert.deepEqual(calls.filter(args => args[0] !== 'status'), [['set', '--allow-lan', 'on'], ['restart']]);
    calls.length = 0;
    firewallCode = 1;
    assert.equal((await gateway.setLan(false)).outcome, 'failed');
    assert.deepEqual(calls.filter(args => args[0] !== 'status'), [['set', '--allow-lan', 'off'], ['restart']],
      'turning LAN off stops listening on the network even when the rule removal failed');

    ours = false;
    await assert.rejects(gateway.stop(), (error: { detail?: { code?: string } }) => error.detail?.code === 'llm-gateway-not-ours');
    state = 'starting';
    ours = true;
    assert.equal(await gateway.failureHint(), 'starting');
    state = 'stopped';
    assert.equal(await gateway.failureHint(), 'stopped');
    await assert.rejects(gateway.setUpstream({ url: 'http://llm.example.com', models: 'a' }));
    await assert.rejects(gateway.setUpstream({ url: 'https://llm.example.com', models: '' }));
    calls.length = 0;
    await gateway.setUpstream({ url: 'https://llm.example.com/api', models: 'a, b' });
    assert.deepEqual(calls.find(args => args[0] === 'set'), ['set', '--upstream', 'https://llm.example.com/api', '--models', 'a,b']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('desktop setup installs the built-in gateway when none is found and records its result', { skip: process.platform !== 'win32' }, async () => {
  const root = scratch();
  const server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'model-a' }] }));
    }
    response.writeHead(404).end();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const source = join(root, 'src');
    const windows = join(source, 'scripts', 'windows');
    mkdirSync(windows, { recursive: true });
    mkdirSync(join(source, 'vendor', 'llm-gateway'), { recursive: true });
    writeFileSync(join(source, 'vendor', 'llm-gateway', 'wheels.json'), '{}');
    writeFileSync(join(source, 'package.json'), '{"type":"module"}');
    copyFileSync(process.execPath, join(source, 'OEP.exe'));
    writeFileSync(join(windows, 'Install-OEP.ps1'), String.raw`
param($Source, $InstallRoot, $DataRoot, [switch]$SetupProgress, [switch]$VerifiedPayload)
$target = Join-Path $InstallRoot '1.0.22'
[void][IO.Directory]::CreateDirectory("$target\scripts\windows")
[void][IO.Directory]::CreateDirectory($DataRoot)
New-Item -ItemType HardLink -Path "$target\OEP.exe" -Target "$Source\OEP.exe" | Out-Null
Copy-Item -LiteralPath "$Source\package.json" -Destination $target
Copy-Item -LiteralPath "$Source\scripts\windows\gateway-handoff.ts" -Destination "$target\scripts\windows"
[IO.File]::WriteAllText("$InstallRoot\current.json", '{"version":"1.0.22"}')
`);
    // A fake setup tool: the built-in install writes a key file and handoff like oep_gateway's init would.
    writeFileSync(join(windows, 'gateway-handoff.ts'), `
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [action, ...args] = process.argv.slice(2);
const home = join(process.env.LOCALAPPDATA, 'oep-gateway');
appendFileSync(join(process.env.LOCALAPPDATA, 'calls.txt'), [action, ...args.slice(2)].join(' ') + String.fromCharCode(10));
if (action === 'inspect') console.log(JSON.stringify({ defaultMode: 'local', presetMode: 'lan' }));
else if (action === 'prepare') console.log('pack-absent');
else if (action === 'install-builtin') {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'gateway.env'), ['LITELLM_MASTER_KEY', 'fixture'].join('='));
  console.log('builtin-lan-declined');
} else if (action === 'builtin-port') console.log('4100');
else console.log(args[1] === 'installer-ok' ? 'configured' : 'settings-failed');
`);
    const archiveArgs = desktopSetupArchive(root, source, '1.0.22', ['vendor/llm-gateway/wheels.json']);
    const local = join(root, 'local');
    const setupDir = join(root, 'setup');
    mkdirSync(local);
    mkdirSync(setupDir);
    writeFileSync(join(setupDir, 'oep-gateway.json'), JSON.stringify({ ...config, upstreamUrl: origin, mode: 'lan' }));
    const data = join(root, 'data');
    const log = join(root, 'setup.log');
    const portResult = join(root, 'port.txt');
    const powerShell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    await new Promise<void>((done, fail) => execFile(powerShell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', resolve('scripts/windows/Install-OEPDesktop.ps1'), ...archiveArgs, '-SetupDirectory', setupDir, '-Log', log,
      '-InstallRoot', join(root, 'app'), '-DataRoot', data, '-InstallerLanguage', '1033', '-GatewayPortFile', portResult, '-Silent'],
    { env: { ...process.env, TEMP: root, TMP: root, LOCALAPPDATA: local, OEP_DATA_DIR: data }, windowsHide: true, timeout: 120_000 },
    error => error ? fail(error) : done()));
    const setupLog = readFileSync(log, 'utf8');
    assert.match(setupLog, /gateway choice lan\r?\nStep 3\/6: Install or update the built-in LLM gateway\r?\n/);
    assert.match(setupLog, /gateway install-builtin builtin-lan-declined[\s\S]+> Install-OEP\.ps1/);
    assert.match(setupLog, /gateway apply configured/);
    assert.match(setupLog, /Windows administrator approval was declined. The gateway was set up for this computer only./);
    const calls = readFileSync(join(local, 'calls.txt'), 'utf8').trim().split(/\r?\n/);
    // The fake apply step answers 'configured' only when setup passed 'installer-ok' after the built-in install.
    assert.deepEqual(calls, ['inspect silent', 'install-builtin yes 1.0.22 silent', 'builtin-port', 'save-connectors',
      'apply local']); // save-connectors: the setup folder has oep-gateway.json
    assert.match(setupLog, /Built-in LLM gateway port 4100/);
    assert.equal(readFileSync(portResult, 'utf8'), '4100');
    assert.equal(readFileSync(join(data, 'gateway-builtin.status'), 'utf8'), 'builtin-lan-declined');
    assert.equal(readFileSync(join(data, 'gateway-handoff.status'), 'utf8'), 'configured');
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const bundledDesktop = process.env.OEP_TEST_DESKTOP_RELEASE && resolve(process.env.OEP_TEST_DESKTOP_RELEASE);

test('desktop setup reuses an established token on repair and signs in again after losing its upstream settings',
  { skip: process.platform !== 'win32' || !bundledDesktop, timeout: 300_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'gw-'));
    const home = join(root, 'gw');
    const runtime = join(home, 'runtime');
    const source = join(root, 'release');
    const windows = join(source, 'scripts', 'windows');
    const install = join(root, 'installed');
    const data = join(root, 'data');
    const logs = join(root, 'setup.log');
    const result = join(root, 'gateway-setup-result.txt');
    const fixtureVersion = '9.1.0';
    requireTestDataDir();
    const jwt = [Buffer.from('{"alg":"none"}').toString('base64url'),
      Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 30 * 86_400 })).toString('base64url'), randomUUID()].join('.');
    let signIns = 0;
    let authorized = 0;
    const server = createServer((request, response) => {
      if (request.url === '/oauth/oidc/login') {
        signIns++;
        return response.writeHead(200, { 'set-cookie': 'token=' + jwt + '; Path=/; HttpOnly' }).end();
      }
      if (request.method === 'POST' && request.url === '/v1/chat/completions' && request.headers.authorization === 'Bearer ' + jwt) {
        authorized++;
        request.resume();
        return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          id: 'chatcmpl-setup-fixture', object: 'chat.completion', created: 0, model: 'synthetic',
          choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }));
      }
      response.writeHead(401).end();
    });
    const socket = createServer();
    const control = pythonGatewayCli(join(runtime, 'python.exe'), join(runtime, 'oep_gateway_run.py'), home);
    try {
      await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
      await new Promise<void>(done => socket.listen(0, '127.0.0.1', done));
      const port = (socket.address() as AddressInfo).port;
      await new Promise<void>(done => socket.close(() => done()));
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const models = ['preset-a', 'preset-b'];
      writeFileSync(join(root, 'oep-gateway.json'), JSON.stringify({ ...config, upstreamUrl: origin + '/v1', models,
        defaultModel: models[0], port }));
      writeFileSync(join(root, 'klist.cmd'), '@echo foreign klist fixture\r\n');
      mkdirSync(windows, { recursive: true });
      copyFileSync(process.execPath, join(source, 'OEP.exe'));
      writeFileSync(join(source, 'package.json'), '{"type":"module"}');
      const files = unzipSync(readFileSync(bundledDesktop!), { filter: ({ name }) => !name.endsWith('/') &&
        (name.startsWith('vendor/python/') || name.startsWith('vendor/llm-gateway/')) });
      assert.ok(files['vendor/python/python.exe'] && files['vendor/llm-gateway/wheels.json']);
      const workerFiles = readdirSync(resolve('workers/python/oep_gateway')).filter(name => /\.(?:py|ps1)$/.test(name))
        .map(name => 'workers/python/oep_gateway/' + name).concat('workers/python/oep_gateway_run.py');
      for (const name of workerFiles) files[name] = readFileSync(resolve(name));
      // Keep the synthetic upstream on loopback HTTP. Only the throwaway test runtime substitutes the transport
      // and skips the machine's real ticket cache; the production code still applies its HTTPS origin checks.
      const refreshScript = 'workers/python/oep_gateway/token_refresh.py';
      const refreshSource = Buffer.from(files[refreshScript]).toString('utf8');
      assert.match(refreshSource, /negotiate.get_token\(service/);
      files[refreshScript] = Buffer.from(refreshSource
        .replace('ticket = check_ticket(runner)', 'ticket = 0')
        .replace('service = service_of(settings)', 'service = service_of(settings).replace("http:", "https:", 1)')
        .replace('negotiate.get_token(service, sign_in_path, sspi)',
          'negotiate.get_token(service, sign_in_path, sspi, connect=negotiate.http.client.HTTPConnection)'));
      for (const [name, bytes] of Object.entries(files)) {
        const target = join(source, name);
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, bytes);
      }
      writeFileSync(join(windows, 'Install-OEP.ps1'), [
        'param($Source, $InstallRoot, $DataRoot, [switch]$SetupProgress, [switch]$VerifiedPayload)',
        '$target = Join-Path $InstallRoot $env:FIXTURE_VERSION',
        '[void][IO.Directory]::CreateDirectory((Join-Path $target "scripts/windows"))',
        '[void][IO.Directory]::CreateDirectory($DataRoot)',
        'Copy-Item -LiteralPath (Join-Path $Source "OEP.exe"), (Join-Path $Source "package.json") -Destination $target',
        'Copy-Item -LiteralPath (Join-Path $Source "scripts/windows/gateway-handoff.ts") -Destination (Join-Path $target "scripts/windows")',
        '$pointer = @{ version = $env:FIXTURE_VERSION; manifestSha256 = $env:FIXTURE_MANIFEST } | ConvertTo-Json -Compress',
        '[IO.File]::WriteAllText((Join-Path $InstallRoot "current.json"), $pointer)',
      ].join('\r\n'));
      writeFileSync(join(windows, 'gateway-handoff.ts'), [
        'import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'import { applyGatewayHandoff, formatGatewaySetupProgress, inspectGatewayChoice, installBuiltinGateway, refreshBuiltinGateway, selectLocalGateway } from ' +
          JSON.stringify(pathToFileURL(resolve('scripts/windows/gateway-handoff.ts')).href) + ';',
        'import { pythonGatewayCli } from ' + JSON.stringify(pathToFileURL(resolve('apps/adapter/src/llm-gateway/control.ts')).href) + ';',
        'import { builtinGatewayPort } from ' + JSON.stringify(pathToFileURL(resolve('apps/adapter/src/llm-gateway/port.ts')).href) + ';',
        'const [action, source, prior, ...rest] = process.argv.slice(2);',
        'appendFileSync(process.env.FIXTURE_TRACE, action + "\\n");',
        'const home = process.env.OEP_GATEWAY_HOME, homes = { oep: home }, handoff = join(home, "handoff.json");',
        'const runtime = join(home, "runtime");',
        'const real = pythonGatewayCli(join(runtime, "python.exe"), join(runtime, "oep_gateway_run.py"), home);',
        'const cli = args => args[0] === "autostart" ? Promise.resolve({ code: 0, json: { ok: true } }) : real(args);',
        'const options = { home, homes, source, cli, allowLan: false, onProgress: progress => console.log(formatGatewaySetupProgress(progress)) };',
        'const values = {};',
        'const creds = { readCredentials: () => values, writeCredential: (name, value) => { values[name] = value; } };',
        'if (action === "inspect") console.log(JSON.stringify(await inspectGatewayChoice(source, handoff, undefined, homes)));',
        'else if (action === "install-builtin") console.log(await installBuiltinGateway({ ...options, setupDir: prior, version: rest[1] }));',
        'else if (action === "refresh-builtin") console.log(await refreshBuiltinGateway({ ...options, start: rest[0] === "start", setupDir: rest[2], firewall: async () => ({ code: 0, stdout: "absent" }) }));',
        'else if (action === "builtin-port") console.log(await builtinGatewayPort(home));',
        'else if (action === "apply" || action === "select-local") {',
        '  const outcome = action === "apply" ? await applyGatewayHandoff(source, handoff, prior, creds, fetch, homes, rest[0])',
        '    : await selectLocalGateway(source, handoff, prior, creds, fetch, homes);',
        '  appendFileSync(process.env.FIXTURE_TRACE, outcome + "\\n");',
        '  mkdirSync(source, { recursive: true });',
        '  writeFileSync(join(source, "fixture-credentials.json"), JSON.stringify(values));',
        '  console.log(outcome);',
        '}',
      ].join('\n'));
      const archive = desktopSetupArchive(root, source, fixtureVersion, Object.keys(files));
      const shell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const run = promisify(execFile);
      const trace = join(root, 'trace.txt');
      for (const [repair, broken] of [[false, false], [true, false], [true, true]]) {
        if (broken) {
          assert.equal((await control(['stop'])).json?.ok, true);
          writeFileSync(join(home, 'gateway.json'), '{\n  "models": ["obsolete"],\n}\n');
        }
        await run(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/windows/Install-OEPDesktop.ps1'),
          ...archive, '-SetupDirectory', root, '-Log', logs, '-InstallRoot', install, '-DataRoot', data,
          '-GatewayMode', 'local', '-GatewayPortFile', join(root, 'gateway-port.txt')],
        { env: { ...process.env, LOCALAPPDATA: root, TEMP: root, TMP: root, OEP_DATA_DIR: data, OEP_GATEWAY_HOME: home,
          OEP_MAINTENANCE_TEST: '1', OEP_TEST_ISOLATED_INSTALL: '1', OEP_REPO_ROOT: resolve('.'), PATH: root + ';' + process.env.PATH,
          FIXTURE_VERSION: fixtureVersion, FIXTURE_MANIFEST: archive.at(-1), FIXTURE_TRACE: trace }, windowsHide: true, timeout: 140_000 });
        const log = readFileSync(logs, 'utf8');
        assert.ok(!log.includes(jwt));
        assert.ok(!existsSync(join(runtime, 'oep-system-proxy.exe')), 'no program of OEP’s own is installed with the gateway');
        assert.deepEqual(readFileSync(result, 'utf8').trim().split(/\r?\n/), ['ready', String(port), '2'], log + readFileSync(trace, 'utf8'));
        assert.match(log, new RegExp('gateway-step settings ok[\\s\\S]+gateway-step render ok[\\s\\S]+gateway-step sign-in ok' +
          '[\\s\\S]+gateway-step start ok[\\s\\S]+gateway-step models ok ' + port + ' 2[\\s\\S]+gateway-step apply ok'));
        assert.equal(log.includes('Matching OEP release.'), repair);
        assert.equal(signIns, broken ? 2 : 1);
        const settings = JSON.parse(readFileSync(join(home, 'gateway.json'), 'utf8'));
        assert.deepEqual(settings.models, models.map(name => ({ name, upstream: name, note: '' })));
        assert.match(readFileSync(join(home, 'litellm-config.yaml'), 'utf8'), /model_name: preset-b/);
        const store = new WebStore(join(data, 'web', 'web.sqlite'));
        try { assert.equal(store.gatewayUsesBuiltin(), true); } finally { store.close(); }
        const saved = JSON.parse(readFileSync(join(data, 'fixture-credentials.json'), 'utf8'));
        assert.equal(saved[gatewayCredentialNames[0]], 'http://127.0.0.1:' + port + '/v1');
        assert.ok(!saved[gatewayCredentialNames[1]]);
        const response = await fetch(saved[gatewayCredentialNames[0]] + '/chat/completions', {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({ model: models[0], messages: [{ role: 'user', content: 'setup fixture' }] }),
        });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).choices[0].message.content, 'OK');
        assert.equal(authorized, broken ? 3 : repair ? 2 : 1);
      }
    } finally {
      if (existsSync(join(runtime, 'python.exe'))) await control(['stop']).catch(() => undefined);
      server.closeAllConnections();
      server.close();
      if (socket.listening) socket.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    }
  });

test('chat failures on a refused loopback gateway say not running or still starting, with a pointer to Settings', async () => {
  const restart = 'The local gateway is restarting. Try again in a minute.';
  let state = 'stopped';
  const root = scratch();
  try {
    mkdirSync(join(root, 'home'));
    writeFileSync(join(root, 'home', 'gateway.json'), '{}');
    const cli: GatewayCli = async () => ({ code: 0, json: { ok: true, state, ours: state === 'starting', managed: true, token: {} } });
    useBuiltinGateway(undefined);
    assert.equal(await localGatewayFailure(restart), restart);
    useBuiltinGateway(new BuiltinGateway({ home: join(root, 'home'), cli, platform: 'linux' }));
    assert.equal(await localGatewayFailure(restart), localGatewayStoppedMessage);
    state = 'starting';
    assert.equal(await localGatewayFailure(restart), localGatewayStartingMessage);
    state = 'serving';
    assert.equal(await localGatewayFailure(restart), restart);
    assert.equal(describeTurnError(localGatewayStoppedMessage).code, 'local-gateway-stopped');
    assert.equal(describeTurnError(localGatewayStartingMessage).code, 'local-gateway-starting');
    assert.match(describeTurnError(localGatewayStoppedMessage).text, /設定 → 模型提供者 → 內建 LLM Gateway/);
  } finally {
    useBuiltinGateway(undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test('Doctor shows the built-in gateway area from bounded observations only', () => {
  const doctor = new Doctor(() => 1_000_000);
  doctor.readFrom('gateway', () => ({ values: { builtinState: 'not-ours', builtinOurs: false, builtinTokenDays: 21, lanExposed: true,
    firewallRule: 'present', builtinSetup: 'builtin-lan-declined', builtinRefresh: 'no_kerberos_ticket',
    pid: 1234, builtinKey: 'x', firewallRuleName: 'OEP-LLM-Gateway-LAN' } }));
  const status = doctor.status('gateway');
  assert.ok('values' in status);
  assert.deepEqual(status.values, { builtinState: 'not-ours', builtinOurs: false, builtinTokenDays: 21, lanExposed: true,
    firewallRule: 'present', builtinSetup: 'builtin-lan-declined', builtinRefresh: 'no_kerberos_ticket' });
  doctor.readFrom('gateway', () => ({ values: { builtinState: 'exploded', firewallRule: 'open', builtinSetup: 'other' } }));
  const rejected = doctor.status('gateway');
  assert.ok('values' in rejected);
  assert.deepEqual(rejected.values, {});
});

test('the gateway wheel pin is exact, excludes litellm-enterprise and passes the license policy', () => {
  const pin = JSON.parse(readFileSync('config/runtime.pin.json', 'utf8')).llmGateway;
  const policy = JSON.parse(readFileSync('config/license-allowlist.json', 'utf8')) as { purl: string; license: string }[];
  assert.equal(pin.litellm, '1.94.1');
  assert.equal(pin.wheels.length, 106);
  const names = pin.wheels.map((wheel: { name: string }) => pypiName(wheel.name));
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes('litellm') && names.includes('litellm-proxy-extras'));
  assert.ok(!names.includes('litellm-enterprise'), 'the proprietary enterprise package is never bundled');
  for (const wheel of pin.wheels as { name: string; version: string; file: string; sha256: string; license: string }[]) {
    const filename = wheel.file.split('/').pop()!;
    assert.match(filename, /-(?:cp312-cp312-win_amd64|cp3\d+-abi3-win_amd64|py3-none-win_amd64|py2\.py3-none-win_amd64|py3-none-any|py2\.py3-none-any)\.whl$/, filename);
    assert.match(wheel.sha256, /^[a-f0-9]{64}$/);
    assert.match(wheel.file, /^[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60}\//);
    const kind = classify(wheel.license);
    const purl = 'pkg:pypi/' + pypiName(wheel.name) + '@' + wheel.version;
    assert.ok(kind === 'permissive' || kind === 'weak copyleft' || policy.some(item => item.purl === purl && item.license === wheel.license),
      purl + ' ' + wheel.license);
  }
  const total = pin.wheels.reduce((sum: number, wheel: { size: number }) => sum + wheel.size, 0);
  assert.ok(total > 130e6 && total < 150e6, 'documented size ' + total);
});

test('release packaging ships the gateway wheels unmodified with a verified list and one license entry each', () => {
  const wheel = (name: string, files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)])));
  const bytes = [
    wheel('alpha', { 'alpha/__init__.py': '', 'alpha-1.0.dist-info/licenses/LICENSE': 'MIT text' }),
    wheel('tokenizers', { 'tokenizers/__init__.py': '', 'tokenizers-0.23.1.dist-info/METADATA': '' }),
    wheel('six', { 'six.py': '', 'six-1.17.0.dist-info/LICENSE': 'MIT text' }),
  ];
  const pin = { litellm: '1.94.1', wheels: [
    { name: 'alpha', version: '1.0', file: 'aa/bb/' + 'c'.repeat(60) + '/alpha-1.0-py3-none-any.whl', sha256: sha256(bytes[0]), license: 'MIT' },
    { name: 'tokenizers', version: '0.23.1', file: 'aa/bb/' + 'd'.repeat(60) + '/tokenizers-0.23.1-cp310-abi3-win_amd64.whl', sha256: sha256(bytes[1]), license: 'Apache-2.0' },
    { name: 'six', version: '1.17.0', file: 'aa/bb/' + 'e'.repeat(60) + '/six-1.17.0-py2.py3-none-any.whl', sha256: sha256(bytes[2]), license: 'MIT' },
  ] };
  const { files, components } = gatewayWheelFiles(pin, bytes, [{ purl: 'pkg:pypi/six@1.17.0' }]);
  assert.deepEqual(Object.keys(files).sort(), ['vendor/llm-gateway/wheels.json', 'vendor/llm-gateway/wheels/alpha-1.0-py3-none-any.whl',
    'vendor/llm-gateway/wheels/six-1.17.0-py2.py3-none-any.whl', 'vendor/llm-gateway/wheels/tokenizers-0.23.1-cp310-abi3-win_amd64.whl']);
  assert.equal(files['vendor/llm-gateway/wheels/alpha-1.0-py3-none-any.whl'], bytes[0]);
  const list = parseWheelList(JSON.parse(Buffer.from(files['vendor/llm-gateway/wheels.json']).toString('utf8')));
  assert.deepEqual(list?.wheels.map(item => [item.filename, item.sha256]), pin.wheels.map(item => [item.file.split('/').pop(), item.sha256]));
  assert.deepEqual(components.map(item => item.purl), ['pkg:pypi/alpha@1.0', 'pkg:pypi/tokenizers@0.23.1'], 'a component listed for another set appears once');
  assert.match(components[1].text, /Apache License/);
  assert.ok(complianceArtifacts(components)['THIRD_PARTY_LICENSES.md'].toString().includes('## tokenizers 0.23.1'));
  assert.throws(() => gatewayWheelFiles(pin, bytes.slice(1)), /pin mismatch/);
});

test('an OEP upgrade restarts its gateway for old authentication or updated wheels', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, { 'alpha-1.0-py3-none-any.whl': { 'alpha/__init__.py': 'A = 1\n' } });
    const home = join(root, 'home');
    const calls: string[][] = [];
    let authCurrent = false;
    const cli: GatewayCli = async (args) => {
      calls.push(args);
      if (args[0] === 'restart') authCurrent = true;
      return { code: 0, json: { ok: true, state: 'serving', ours: true, port: 4000, auth_current: authCurrent } };
    };
    assert.equal(await refreshBuiltinGateway({ source, home, cli }), 'builtin-not-ours');
    await installGatewayRuntime(source, home);
    writeFileSync(join(home, 'runtime', 'oep_gateway', 'cli.py'), 'stale');
    assert.equal(await refreshBuiltinGateway({ source, home, cli }), 'builtin-current');
    assert.deepEqual(calls.splice(0), [['status'], ['status'], ['restart']], 'the old auth mode is replaced even with unchanged wheels');
    assert.equal(await refreshBuiltinGateway({ source, home, cli, start: true,
      portAvailable: async () => assert.fail('The running OEP gateway keeps port 4000') }), 'builtin-current');
    assert.deepEqual(calls.splice(0), [['status'], ['status']], 'the migrated runtime stays running');
    assert.notEqual(readFileSync(join(home, 'runtime', 'oep_gateway', 'cli.py'), 'utf8'), 'stale');
    const updated = fakeRelease(join(root, 'next'), { 'alpha-1.0-py3-none-any.whl': { 'alpha/__init__.py': 'A = 2\n' } });
    assert.equal(await refreshBuiltinGateway({ source: updated, home, cli }), 'builtin-refreshed');
    assert.deepEqual(calls.map(args => args[0]), ['status', 'stop', 'start']);
    assert.equal(readFileSync(join(home, 'runtime', 'Lib', 'site-packages', 'alpha', '__init__.py'), 'utf8'), 'A = 2\n');
    calls.length = 0;
    const broken = fakeRelease(join(root, 'broken'), { 'alpha-1.0-py3-none-any.whl': { 'alpha/__init__.py': 'A = 3\n' } });
    writeFileSync(join(broken, 'vendor', 'llm-gateway', 'wheels', 'alpha-1.0-py3-none-any.whl'), 'tampered');
    assert.equal(await refreshBuiltinGateway({ source: broken, home, cli }), 'builtin-refresh-failed');
    assert.deepEqual(calls.map(args => args[0]), ['status', 'stop', 'start'], 'a failed rebuild restarts the working gateway');
    assert.equal(readFileSync(join(home, 'runtime', 'Lib', 'site-packages', 'alpha', '__init__.py'), 'utf8'), 'A = 2\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('setup returns to loopback without elevating for existing firewall rules and Model Providers can retry', async () => {
  const root = scratch();
  try {
    const source = fakeRelease(root, { 'alpha-1.0-py3-none-any.whl': { 'alpha/__init__.py': 'A = 1\n' } });
    const home = join(root, 'home');
    await installGatewayRuntime(source, home);
    writeFileSync(join(home, 'gateway.json'), '{}');
    let lan = true;
    let rule = true;
    let allowRemoval = false;
    const actions: string[] = [];
    const cli: GatewayCli = async (args) => {
      if (args[0] === 'set') { lan = args[2] === 'on'; actions.push(args.join(' ')); }
      if (args[0] === 'restart') actions.push('restart');
      return { code: 0, json: { ok: true, state: 'serving', ours: true, managed: true, port: 4000, allow_lan: lan } };
    };
    const firewall: CommandRunner = async argv => {
      if (argv.includes('-RequestElevation')) {
        const command = argv.join(' ');
        if (command.includes('-Action Remove')) {
          actions.push('remove firewall rule');
          if (!allowRemoval) return { code: 1223, stdout: '' };
          rule = false;
        } else {
          assert.match(command, /-Action Add/);
          actions.push('add firewall rule');
          rule = true;
        }
      }
      return { code: 0, stdout: rule ? 'present' : 'absent' };
    };
    const platform = 'win32';
    const gateway = new BuiltinGateway({ home, cli, firewall, platform });
    if (process.platform === 'win32') {
      assert.equal(await refreshBuiltinGateway({ source, home, cli, firewall, allowLan: true }), 'builtin-current');
    }
    assert.deepEqual(actions, []);
    if (process.platform === 'win32') {
      const outcomes: unknown[] = [];
      const options = { source, home, cli, firewall, allowLan: false, onFirewallRemoval: (...args: unknown[]) => outcomes.push(args) };
      assert.equal(await refreshBuiltinGateway(options), 'builtin-firewall-removal-pending');
      assert.deepEqual(outcomes, [['skipped', 'defer-to-settings']]);
      assert.equal(await refreshBuiltinGateway({ ...options, silent: true }), 'builtin-firewall-removal-pending');
      assert.deepEqual(outcomes, [['skipped', 'defer-to-settings'], ['skipped', 'silent-setup']]);
      assert.deepEqual(actions, ['set --allow-lan off', 'restart']);
      assert.equal(await refreshBuiltinGateway({ ...options, firewall: async () => ({ code: null, stdout: '', failure: 'timeout' }) }), 'builtin-current');
      assert.deepEqual(outcomes.at(-1), ['failed', 'rule-query-unavailable']);
      assert.deepEqual(actions, ['set --allow-lan off', 'restart']);
    } else {
      assert.equal((await gateway.setLan(false)).outcome, 'declined');
      assert.deepEqual(actions, ['set --allow-lan off', 'restart', 'remove firewall rule']);
    }
    const local = await gateway.status();
    assert.equal(local.allowLan, false);
    assert.equal(local.firewallRule, 'present');
    allowRemoval = true;
    actions.length = 0;
    const removed = await gateway.setLan(false);
    assert.equal(removed.outcome, 'ok');
    assert.equal(removed.status.firewallRule, 'absent');
    assert.deepEqual(actions, ['remove firewall rule']);
    actions.length = 0;
    assert.equal(await refreshBuiltinGateway({ source, home, cli, firewall, allowLan: true }), 'builtin-current');
    assert.deepEqual(actions, ['add firewall rule', 'set --allow-lan on', 'restart']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
