import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gatewaySetup } from '../../apps/adapter/src/http/gateway-setup.ts';
import { builtinGatewayHome, pythonGatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import type { GatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { changeFirewallRule, firewallHelperScript } from '../../apps/adapter/src/llm-gateway/lan.ts';
import type { CommandRunner } from '../../apps/adapter/src/llm-gateway/lan.ts';
import { installGatewayRuntime, runtimeAvailable, runtimeChanged } from '../../apps/adapter/src/llm-gateway/runtime.ts';
import { gatewaySettingsJson, gatewaySetupConfigFile, parseGatewaySetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import type { GatewaySetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import { gatewayCredentialEnvironment } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { GatewayBuiltinStage, GatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';
import { gatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';

const defaultHealth = 'http://127.0.0.1:4000/health/liveliness';
const installerTimeout = 600_000;

const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const fields = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const httpUrl = (value: unknown) => {
  if (!nonempty(value) || !/^https?:\/\//i.test(value) || /[\s\\?#\u0000-\u001f\u007f]/.test(value)) return false;
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password);
};
const fileName = (value: string) => /^[^\\/:"*?<>|\u0000-\u001f]+$/.test(value) && !/[ .]$/.test(value) &&
  !/^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(\.|$)/i.test(value);

export function parseGatewayManifest(value: unknown) {
  const pack = fields(value);
  if (!pack || pack.formatVersion !== 1) return;
  const { name, version, archive, sha256, installer, installerArgs, defaultInstallDir, healthUrl } = pack;
  if (!nonempty(name) || !nonempty(version) || !nonempty(defaultInstallDir) ||
    !nonempty(archive) || !fileName(archive) || !/\.zip$/i.test(archive) ||
    !nonempty(sha256) || !/^[a-f0-9]{64}$/i.test(sha256) ||
    !nonempty(installer) || !installer.split(/[\\/]/).every(fileName) || !/\.ps1$/i.test(installer) ||
    !Array.isArray(installerArgs) || !installerArgs.every(arg => typeof arg === 'string' && !arg.includes('\0')) ||
    !nonempty(healthUrl) || !httpUrl(healthUrl)) return;
  return { archive, sha256, installer, installerArgs: installerArgs as string[] };
}

export function parseGatewayHandoff(value: unknown) {
  const handoff = fields(value);
  if (!handoff || handoff.formatVersion !== 1) return;
  const { baseUrl, healthUrl, keyFile, keyName, defaultModel, installDir, version } = handoff;
  if (!nonempty(baseUrl) || !httpUrl(baseUrl) || !nonempty(healthUrl) || !httpUrl(healthUrl) ||
    !nonempty(keyFile) || !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+[\\/])/i.test(keyFile) ||
    /[\u0000-\u001f]/.test(keyFile) || !nonempty(keyName) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyName) ||
    (defaultModel !== undefined && !nonempty(defaultModel)) || !nonempty(installDir) || !nonempty(version)) return;
  return { baseUrl, healthUrl, keyFile, keyName, defaultModel };
}

async function readJson(path: string) {
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as unknown;
}

export async function readGatewayKey(path: string, name: string) {
  if (!(await stat(path)).isFile()) return;
  const input = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const prefix = name + '=';
  try {
    for await (const line of lines) {
      const text = line.replace(/^\uFEFF/, '');
      if (!text.startsWith(prefix)) continue;
      const value = text.slice(prefix.length).trim();
      return /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value;
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

async function readHandoff(path: string) {
  try {
    const handoff = parseGatewayHandoff(await readJson(path));
    return handoff ? { handoff } : { stage: 'handoff-invalid' } as const;
  } catch (error) {
    return { stage: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'handoff-missing' : 'handoff-invalid' } as const;
  }
}

async function healthy(url: string, fetchGateway: typeof fetch) {
  try {
    const response = await fetchGateway(url, { redirect: 'manual', signal: AbortSignal.timeout(3_000) });
    await response.body?.cancel().catch(() => {});
    return response.status === 200;
  } catch { return false; }
}

export function gatewayInstallerExit(code: number | null): GatewayHandoffStage {
  switch (code) {
    case 0: return 'installer-ok';
    case 10: return 'sign-in-pending';
    case 20: return 'health-failed';
    case 30: return 'copy-failed';
    case 40: return 'port-busy';
    default: return 'installer-other';
  }
}

function runPowerShell(script: string, args: string[], cwd: string) {
  const powershell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  return new Promise<number | 'timeout' | null>(resolve => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { cwd, windowsHide: true, stdio: 'ignore' });
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, installerTimeout);
    child.once('close', code => {
      clearTimeout(deadline);
      resolve(timedOut ? 'timeout' : code);
    });
    child.once('error', () => {
      clearTimeout(deadline);
      resolve(timedOut ? 'timeout' : null);
    });
  });
}

/** Gateway homes checked after the handoff file: AEP's built-in gateway, then OEP's own. */
export type GatewayHomes = { aep?: string; oep?: string };

export function gatewayHomes(env: NodeJS.ProcessEnv = process.env): GatewayHomes {
  return { aep: env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'AgenticEngineeringPlatform', 'gateway') : undefined,
    oep: builtinGatewayHome(env) };
}

export type FoundGateway = {
  source: 'handoff' | 'aep' | 'oep' | 'health'; baseUrl: string; healthUrl: string; keyFile?: string; keyName: string;
  defaultModel?: string;
};

/** A gateway home with a token file: its gateway.json port (default 4000) and key file (gateway.env or secrets_file). */
async function homeGateway(home: string, source: 'aep' | 'oep'): Promise<FoundGateway | undefined> {
  let settings: Record<string, unknown> = {};
  try { settings = fields(await readJson(join(home, 'gateway.json'))) ?? {}; }
  catch { /* No settings file: the defaults apply. */ }
  const custom = settings.secrets_file;
  const keyFile = nonempty(custom) && isAbsolute(custom) && !/[\u0000-\u001f]/.test(custom) ? custom : join(home, 'gateway.env');
  if (!(await stat(keyFile).catch(() => undefined))?.isFile()) return;
  const port = typeof settings.port === 'number' && Number.isInteger(settings.port) && settings.port >= 1024 && settings.port <= 65535
    ? settings.port : 4000;
  const baseUrl = 'http://127.0.0.1:' + port;
  return { source, baseUrl, healthUrl: baseUrl + '/health/liveliness', keyFile, keyName: 'LITELLM_MASTER_KEY',
    ...(nonempty(settings.default_model) && { defaultModel: settings.default_model }) };
}

/**
 * The detection order of DECISIONS 2026-11-30 "Port AEP's built-in LLM gateway into OEP": the handoff file, AEP's
 * gateway home, OEP's gateway home, then the health route on port 4000 (which finds a gateway without its key).
 */
export async function findGateway(handoffPath: string, homes: GatewayHomes, fetchGateway: typeof fetch = fetch, probe = true):
  Promise<{ found?: FoundGateway; handoffStage?: 'handoff-missing' | 'handoff-invalid' }> {
  const { handoff, stage } = await readHandoff(handoffPath);
  if (handoff) return { found: { source: 'handoff', ...handoff } };
  for (const [source, home] of [['aep', homes.aep], ['oep', homes.oep]] as const) {
    const found = home ? await homeGateway(home, source) : undefined;
    if (found) return { found, handoffStage: stage };
  }
  if (probe && await healthy(defaultHealth, fetchGateway)) {
    return { found: { source: 'health', baseUrl: defaultHealth.replace('/health/liveliness', ''), healthUrl: defaultHealth,
      keyName: 'LITELLM_MASTER_KEY' }, handoffStage: stage };
  }
  return { handoffStage: stage };
}

export async function prepareGateway(setupDir: string, handoffPath: string, fetchGateway = fetch,
  homes: GatewayHomes = gatewayHomes()): Promise<GatewayHandoffStage> {
  // Any gateway found means 'detected'; the health route is probed first, as before the gateway homes were added.
  const { handoff } = await readHandoff(handoffPath);
  if (await healthy(handoff?.healthUrl ?? defaultHealth, fetchGateway) || handoff) return 'detected';
  if ((await findGateway(handoffPath, homes, fetchGateway, false)).found) return 'detected';
  let pack;
  try { pack = parseGatewayManifest(await readJson(join(setupDir, 'oep-gateway-pack.json'))); }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'pack-absent' : 'pack-invalid'; }
  if (!pack) return 'pack-invalid';

  const scratch = await mkdtemp(join(tmpdir(), 'oep-gw-'));
  try {
    const expand = fileURLToPath(new URL('./Expand-OEPGatewayPack.ps1', import.meta.url));
    const unpacked = await runPowerShell(expand, [join(setupDir, pack.archive), pack.sha256, scratch], scratch);
    if (unpacked !== 0) return unpacked === 11 ? 'pack-hash-mismatch' : 'pack-extract-failed';
    const script = join(scratch, ...pack.installer.split(/[\\/]/));
    if (!(await stat(script).catch(() => undefined))?.isFile()) return 'installer-missing';
    const code = await runPowerShell(script, pack.installerArgs, scratch);
    return code === 'timeout' ? 'installer-timeout' : gatewayInstallerExit(code);
  } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}); }
}

export async function readGatewaySetupConfig(setupDir: string): Promise<GatewaySetupConfig | 'absent' | 'invalid'> {
  try { return parseGatewaySetupConfig(await readJson(join(setupDir, gatewaySetupConfigFile))) ?? 'invalid'; }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' : 'invalid'; }
}

export type BuiltinInstallOptions = {
  source: string; setupDir: string; home: string; version: string; allowLan: boolean;
  cli?: GatewayCli; firewall?: CommandRunner; installRuntime?: typeof installGatewayRuntime;
};

/**
 * Installs OEP's built-in gateway when none was detected: its runtime, gateway.json from oep-gateway.json, the local
 * key (generated once), handoff.json, the LAN option, the logon task, the first token refresh and a start. Every step
 * fails soft; the result names the most important thing left for Settings.
 */
export async function installBuiltinGateway(options: BuiltinInstallOptions): Promise<GatewayBuiltinStage> {
  const { source, setupDir, home, version } = options;
  if (!runtimeAvailable(source)) return 'builtin-unavailable';
  const config = await readGatewaySetupConfig(setupDir);
  const runtime = join(home, 'runtime');
  const cli = options.cli ?? pythonGatewayCli(join(runtime, 'python.exe'), join(runtime, 'oep_gateway_run.py'), home);
  try {
    if ((await stat(join(runtime, 'python.exe')).catch(() => undefined))?.isFile()) await cli(['stop']).catch(() => undefined);
    await (options.installRuntime ?? installGatewayRuntime)(source, home);
  } catch { return 'builtin-failed'; }
  const settingsFile = join(home, 'setup-settings.json');
  let configured = false;
  try {
    const args = ['init', '--python', join(runtime, 'python.exe'), '--version', version];
    await mkdir(home, { recursive: true });
    if (typeof config === 'object') {
      await writeFile(settingsFile, JSON.stringify(gatewaySettingsJson(config)) + '\n');
      args.push('--settings-json', settingsFile);
    }
    const result = await cli(args);
    if (result.json?.ok !== true) return 'builtin-failed';
    configured = result.json.configured === true;
  } catch { return 'builtin-failed'; }
  finally { await rm(settingsFile, { force: true }).catch(() => {}); }

  let lan: GatewayBuiltinStage | undefined;
  if (options.allowLan) {
    const outcome = await changeFirewallRule('add', typeof config === 'object' ? config.port : 4000,
      join(source, firewallHelperScript), options.firewall);
    if (outcome === 'ok') {
      const result = await cli(['set', '--allow-lan', 'on']).catch(() => undefined);
      if (result?.json?.ok !== true) lan = 'builtin-lan-failed';
    } else lan = outcome === 'declined' ? 'builtin-lan-declined' : 'builtin-lan-failed';
  }
  await cli(['autostart', '--on']).catch(() => undefined);
  let signedIn = false;
  if (configured) {
    const refreshed = await cli(['refresh-token']).catch(() => undefined);
    signedIn = refreshed?.json?.ok === true;
    if (signedIn) await cli(['start']).catch(() => undefined);
  }
  if (config === 'invalid') return 'builtin-config-invalid';
  if (lan) return lan;
  if (!configured) return 'builtin-needs-upstream';
  return signedIn ? 'builtin-installed' : 'builtin-sign-in-pending';
}

/**
 * On an OEP upgrade with OEP's own gateway already installed: refresh the gateway package in its runtime, and when
 * the pinned wheels changed, stop the gateway OEP started, rebuild the runtime and start it again. The key, settings
 * and logon task are kept. A gateway without an OEP runtime (another product's, or a handoff) is left alone.
 */
export async function refreshBuiltinGateway(options: { source: string; home: string; cli?: GatewayCli;
  installRuntime?: typeof installGatewayRuntime }): Promise<GatewayBuiltinStage> {
  const { source, home } = options;
  const runtime = join(home, 'runtime');
  if (!runtimeAvailable(source) || !(await stat(join(runtime, 'runtime.json')).catch(() => undefined))?.isFile()) return 'builtin-not-ours';
  const cli = options.cli ?? pythonGatewayCli(join(runtime, 'python.exe'), join(runtime, 'oep_gateway_run.py'), home);
  const install = options.installRuntime ?? installGatewayRuntime;
  try {
    if (!await runtimeChanged(source, home)) {
      await install(source, home);
      return 'builtin-current';
    }
    const status = await cli(['status']).catch(() => undefined);
    const running = status?.json?.ours === true && status.json.state !== 'stopped';
    if (running) await cli(['stop']);
    try { await install(source, home); }
    finally { if (running) await cli(['start']).catch(() => undefined); }
    return 'builtin-refreshed';
  } catch { return 'builtin-refresh-failed'; }
}

export async function applyGatewayHandoff(dataRoot: string, path: string, prepared: GatewayHandoffStage,
  credentials = gatewayCredentialEnvironment, fetchGateway = fetch, homes: GatewayHomes = gatewayHomes()): Promise<GatewayHandoffStage> {
  if (prepared === 'sign-in-pending') return prepared;
  const { found, handoffStage } = await findGateway(path, homes, fetchGateway, false);
  if (!found?.keyFile) {
    const stage = handoffStage ?? 'handoff-missing';
    return stage === 'handoff-invalid' || prepared === 'detected' || prepared === 'installer-ok' ? stage : prepared;
  }
  let key;
  try { key = await readGatewayKey(found.keyFile, found.keyName); }
  catch { return 'key-unavailable'; }
  if (!key) return 'key-unavailable';
  try {
    const web = join(dataRoot, 'web');
    await mkdir(web, { recursive: true });
    const store = new WebStore(join(web, 'web.sqlite'));
    try {
      return await gatewaySetup(store, credentials, fetchGateway).applyHandoff({
        url: found.baseUrl, key, defaultModel: found.defaultModel,
      });
    } finally { store.close(); }
  } catch { return 'settings-failed'; }
}

if (import.meta.main) {
  const [action, location, prior, ...rest] = process.argv.slice(2);
  try {
    const path = join(process.env.LOCALAPPDATA!, 'oep-gateway', 'handoff.json');
    if (action === 'refresh-builtin') {
      // refresh-builtin <release folder>
      const home = builtinGatewayHome();
      console.log(home ? await refreshBuiltinGateway({ source: location, home }) : 'builtin-not-ours');
    } else if (action === 'install-builtin') {
      // install-builtin <release folder> <setup folder> <yes|no for LAN access> <OEP version>
      const home = builtinGatewayHome();
      console.log(home ? await installBuiltinGateway({ source: location, setupDir: prior, home, allowLan: rest[0] === 'yes',
        version: rest[1] ?? '0.0.0' }) : 'builtin-failed');
    } else {
      const prepared = prior && gatewayHandoffStage(prior);
      const result = action === 'prepare' ? await prepareGateway(location, path)
        : action === 'apply' && prepared ? await applyGatewayHandoff(location, path, prepared) : 'settings-failed';
      console.log(result);
    }
  } catch {
    console.log(action === 'prepare' ? 'installer-other' : action === 'install-builtin' ? 'builtin-failed'
      : action === 'refresh-builtin' ? 'builtin-refresh-failed' : 'settings-failed');
  }
}
