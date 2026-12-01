import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gatewayAddress, gatewaySetup } from '../../apps/adapter/src/http/gateway-setup.ts';
import { BuiltinGateway, builtinGatewayHome, pythonGatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { findBuiltinGateway, findGateway, findOtherLocalGateway, gatewayHomes, healthy, isLoopbackGateway, localGatewayHealth, readGatewayKey,
  readHandoff, writeDetectedHandoff } from '../../apps/adapter/src/llm-gateway/detect.ts';
import type { FoundGateway, GatewayHomes } from '../../apps/adapter/src/llm-gateway/detect.ts';
import type { GatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { changeFirewallRule, firewallHelperScript } from '../../apps/adapter/src/llm-gateway/lan.ts';
import type { CommandRunner } from '../../apps/adapter/src/llm-gateway/lan.ts';
import { installGatewayRuntime, runtimeAvailable, runtimeChanged } from '../../apps/adapter/src/llm-gateway/runtime.ts';
import { gatewayInstallMode, gatewaySettingsJson, gatewaySetupConfigFile, parseGatewaySetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import type { GatewaySetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import { gatewayCredentialEnvironment, gatewayCredentialNames, gatewayCredentialValues } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { GatewayBuiltinStage, GatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';
import { gatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';

const defaultHealth = 'http://127.0.0.1:4000/health/liveliness';
export { findGateway, gatewayHomes, parseGatewayHandoff, readGatewayKey } from '../../apps/adapter/src/llm-gateway/detect.ts';
export type { FoundGateway, GatewayHomes } from '../../apps/adapter/src/llm-gateway/detect.ts';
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

async function readJson(path: string) {
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as unknown;
}

type GatewayMode = 'remote' | 'local' | 'existing';
type LocalMode = Exclude<GatewayMode, 'remote'>;
const localMode = (value?: string): LocalMode | undefined => value === 'local' || value === 'existing' ? value : undefined;
const isFile = async (path: string) => Boolean((await stat(path).catch(() => undefined))?.isFile());
const isInstalled = (home?: string) => home ? isFile(join(home, 'runtime', 'runtime.json')) : Promise.resolve(false);

function sameLocalGateway(url: string | undefined, found: FoundGateway | undefined) {
  if (!url || !found) return false;
  const address = new URL(url);
  const candidate = new URL(found.baseUrl);
  return isLoopbackGateway(address) && isLoopbackGateway(candidate) &&
    address.protocol === candidate.protocol && address.port === candidate.port;
}

function prefersStoredGateway(dataRoot: string) {
  // Inspect without opening or migrating the workbench database during release preparation.
  const path = join(dataRoot, 'web', 'web.sqlite');
  try {
    const store = new DatabaseSync(path, { readOnly: true });
    try {
      return Boolean(store.prepare("SELECT 1 FROM web_settings_audit WHERE section IN " +
        "('gateway-connection', 'gateway-handoff-configured', 'gateway-handoff-pending') OR section LIKE 'gateway-setup-locale:%' LIMIT 1").get());
    } finally { store.close(); }
  } catch { return false; }
}

function configuredAddress(dataRoot: string) {
  const name = gatewayCredentialNames[0];
  try {
    return gatewayAddress((!prefersStoredGateway(dataRoot) && process.env[name]) ||
      gatewayCredentialEnvironment.readCredentials([name])[name]);
  } catch { return undefined; }
}

export async function inspectGatewayChoice(setupDir: string, handoffPath: string, currentAddress?: string,
  homes: GatewayHomes = gatewayHomes(), fetchGateway = fetch, silent = false) {
  const address = gatewayAddress(currentAddress);
  const current = address ? new URL(address) : undefined;
  const preset = fields(await readJson(join(setupDir, gatewaySetupConfigFile)).catch(() => undefined));
  const presetMode = gatewayInstallMode(preset?.mode);
  const installed = await isInstalled(homes.oep);
  const builtin = installed ? await findBuiltinGateway(homes.oep) : undefined;
  const currentMode: GatewayMode | undefined = !current ? undefined : !isLoopbackGateway(current) ? 'remote'
    : sameLocalGateway(address, builtin) ? 'local' : 'existing';
  const detectOther = !silent || presetMode !== 'remote' && (Boolean(presetMode) || !currentMode);
  const other = currentMode === 'existing' || detectOther && Boolean((await findOtherLocalGateway(handoffPath, homes, fetchGateway)).found);
  const lan = installed ? fields(await readJson(join(homes.oep!, 'gateway.json')).catch(() => undefined))?.allow_lan === true : false;
  const adoptOther = other && currentMode !== 'local';
  const defaultMode = currentMode === 'remote' ? 'remote' : !adoptOther && lan ? 'lan' : 'local';
  return { currentMode, defaultMode, remoteHost: currentMode === 'remote' ? current?.hostname : undefined, adoptOther, installed,
    legacyLanPreset: preset?.allowLan === true, presetMode };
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
  try {
    const value = await readJson(join(setupDir, gatewaySetupConfigFile));
    const preset = fields(value);
    if (preset && Object.keys(preset).every(name => name === 'mode' || name === 'allowLan') &&
      (gatewayInstallMode(preset.mode) || preset.mode === undefined) &&
      (preset.allowLan === undefined || typeof preset.allowLan === 'boolean')) return 'absent';
    return parseGatewaySetupConfig(value) ?? 'invalid';
  }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' : 'invalid'; }
}

export type BuiltinInstallOptions = {
  source: string; setupDir: string; home: string; version: string; allowLan: boolean; silent?: boolean;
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
      join(source, firewallHelperScript), options.firewall, !options.silent);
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
  if (lan) return lan;
  if (config === 'invalid') return 'builtin-config-invalid';
  if (!configured) return 'builtin-needs-upstream';
  return signedIn ? 'builtin-installed' : 'builtin-sign-in-pending';
}

/**
 * On an OEP upgrade with OEP's own gateway already installed: refresh the gateway package in its runtime, and when
 * the pinned wheels changed, stop the gateway OEP started, rebuild the runtime and start it again. The key, settings
 * and logon task are kept. A gateway without an OEP runtime (another product's, or a handoff) is left alone.
 */
export async function refreshBuiltinGateway(options: { source: string; home: string; cli?: GatewayCli;
  installRuntime?: typeof installGatewayRuntime; allowLan?: boolean; start?: boolean; firewall?: CommandRunner;
  silent?: boolean }): Promise<GatewayBuiltinStage> {
  const { source, home } = options;
  const runtime = join(home, 'runtime');
  if (!runtimeAvailable(source) || !(await stat(join(runtime, 'runtime.json')).catch(() => undefined))?.isFile()) return 'builtin-not-ours';
  const cli = options.cli ?? pythonGatewayCli(join(runtime, 'python.exe'), join(runtime, 'oep_gateway_run.py'), home);
  const install = options.installRuntime ?? installGatewayRuntime;
  try {
    const changed = await runtimeChanged(source, home);
    const status = changed || options.start || options.allowLan !== undefined ? await cli(['status']).catch(() => undefined) : undefined;
    const running = status?.json?.ours === true && status.json.state !== 'stopped';
    if (changed && running) await cli(['stop']);
    try { await install(source, home); }
    finally { if (changed && running) await cli(['start']).catch(() => undefined); }
    let lanDeclined = false;
    if (options.allowLan === false && status?.json?.allow_lan === true) {
      // This install choice changes only the listen address. Firewall management stays in Settings.
      const result = await cli(['set', '--allow-lan', 'off']);
      if (result.json?.ok !== true) return 'builtin-lan-failed';
      if (running && (await cli(['restart'])).json?.ok !== true) return 'builtin-lan-failed';
    } else if (options.allowLan === true && status?.json?.allow_lan !== true) {
      const control = new BuiltinGateway({ home, cli, helper: join(source, firewallHelperScript), firewall: options.firewall });
      const { outcome } = await control.setLan(true, !options.silent);
      lanDeclined = outcome === 'declined';
      if (outcome === 'failed') return 'builtin-lan-failed';
    }
    if (options.start && !running && status?.json?.configured === true) {
      const refreshed = await cli(['refresh-token']).catch(() => undefined);
      if (refreshed?.json?.ok === true) await cli(['start']).catch(() => undefined);
      else if (!lanDeclined) return 'builtin-sign-in-pending';
    }
    if (lanDeclined) return 'builtin-lan-declined';
    return changed ? 'builtin-refreshed' : 'builtin-current';
  } catch { return 'builtin-refresh-failed'; }
}

export async function applyGatewayHandoff(dataRoot: string, path: string, prepared: GatewayHandoffStage,
  credentials = gatewayCredentialEnvironment, fetchGateway = fetch, homes: GatewayHomes = gatewayHomes(),
  selected?: LocalMode): Promise<GatewayHandoffStage> {
  return configureLocalGateway(dataRoot, path, prepared, credentials, fetchGateway, homes, selected, true);
}

// A deliberate connection switch on an already configured data root does not repeat the installer handoff.
export async function selectLocalGateway(dataRoot: string, path: string, selected: LocalMode,
  credentials = gatewayCredentialEnvironment, fetchGateway = fetch, homes: GatewayHomes = gatewayHomes()) {
  return configureLocalGateway(dataRoot, path, 'detected', credentials, fetchGateway, homes, selected, false);
}

async function configureLocalGateway(dataRoot: string, path: string, prepared: GatewayHandoffStage,
  credentials: typeof gatewayCredentialEnvironment, fetchGateway: typeof fetch, homes: GatewayHomes,
  selected: LocalMode | undefined, recordHandoff: boolean): Promise<GatewayHandoffStage> {
  try {
    const web = join(dataRoot, 'web');
    await mkdir(web, { recursive: true });
    const store = new WebStore(join(web, 'web.sqlite'));
    try {
      const effective = gatewayCredentialValues(credentials !== gatewayCredentialEnvironment ||
        store.gatewayConnectionChanged() || store.gatewaySetupLocale() ? credentials : undefined);
      const setup = gatewaySetup(store, credentials, fetchGateway, effective);
      if (!selected && await setup.hasWorkingConnection()) return 'existing-kept';
      if (prepared === 'sign-in-pending') return prepared;
      const { found, handoffStage } = selected === 'local' ? { found: await findBuiltinGateway(homes.oep), handoffStage: undefined }
        : selected === 'existing' ? await findOtherLocalGateway(path, homes, fetchGateway)
          : await findGateway(path, homes, fetchGateway, false);
      const address = gatewayAddress(effective.url);
      if (selected && effective.key && (sameLocalGateway(address, found) ||
        selected === 'existing' && !found && address && isLoopbackGateway(new URL(address)))) return 'existing-kept';
      if (!found) {
        const stage = handoffStage ?? 'handoff-missing';
        return stage === 'handoff-invalid' || prepared === 'detected' || prepared === 'installer-ok' ? stage : prepared;
      }
      if (!await localGatewayHealth(found, fetchGateway)) return 'not-running';
      const key = found.keyFile && await readGatewayKey(found.keyFile, found.keyName).catch(() => undefined);
      if (!key) return 'key-unavailable';
      const result = await setup.prepareHandoff({ url: found.baseUrl, key, defaultModel: found.defaultModel });
      if (result.save) {
        result.save();
        if (recordHandoff) await writeDetectedHandoff(path, found);
      }
      return result.stage;
    } finally { store.close(); }
  } catch { return 'settings-failed'; }
}

if (import.meta.main) {
  const [action, location, prior, ...rest] = process.argv.slice(2);
  try {
    const path = join(process.env.LOCALAPPDATA!, 'oep-gateway', 'handoff.json');
    if (action === 'inspect') {
      // inspect <setup folder> <data root> <silent|interactive>; setup captures the host for its interactive form only.
      console.log(JSON.stringify(await inspectGatewayChoice(location, path, configuredAddress(prior), gatewayHomes(), fetch,
        rest[0] === 'silent')));
    } else if (action === 'refresh-builtin') {
      // refresh-builtin <release folder> <yes|no|keep for LAN access> <start|keep> <silent|interactive>
      const home = builtinGatewayHome();
      console.log(home ? await refreshBuiltinGateway({ source: location, home, start: rest[0] === 'start', silent: rest[1] === 'silent',
        allowLan: prior === 'yes' ? true : prior === 'no' ? false : undefined }) : 'builtin-not-ours');
    } else if (action === 'install-builtin') {
      // install-builtin <release folder> <setup folder> <yes|no for LAN access> <OEP version> <silent|interactive>
      const home = builtinGatewayHome();
      console.log(home ? await installBuiltinGateway({ source: location, setupDir: prior, home, allowLan: rest[0] === 'yes',
        version: rest[1] ?? '0.0.0', silent: rest[2] === 'silent' }) : 'builtin-failed');
    } else if (action === 'select-local') {
      const selected = localMode(prior);
      console.log(selected ? await selectLocalGateway(location, path, selected) : 'settings-failed');
    } else {
      const prepared = prior && gatewayHandoffStage(prior);
      const result = action === 'prepare' ? await prepareGateway(location, path)
        : action === 'apply' && prepared ? await applyGatewayHandoff(location, path, prepared,
          gatewayCredentialEnvironment, fetch, gatewayHomes(), localMode(rest[0])) : 'settings-failed';
      console.log(result);
    }
  } catch {
    console.log(action === 'inspect' ? '{}' : action === 'prepare' ? 'installer-other' : action === 'install-builtin' ? 'builtin-failed'
      : action === 'refresh-builtin' ? 'builtin-refresh-failed' : 'settings-failed');
  }
}
