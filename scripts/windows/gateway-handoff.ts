import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gatewayAddress, gatewaySetup, prepareLocalGateway } from '../../apps/adapter/src/http/gateway-setup.ts';
import { BuiltinGateway, pythonGatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { builtinGatewayConnection, findBuiltinGateway, findGateway, findOtherLocalGateway, gatewayHomes, healthy, isBuiltinHandoff, isLoopbackGateway,
  readHandoff, sameLocalGateway, writeDetectedHandoff } from '../../apps/adapter/src/llm-gateway/detect.ts';
import type { GatewayHomes } from '../../apps/adapter/src/llm-gateway/detect.ts';
import type { GatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { findLocalGatewayUpstream, importGatewayUpstream, startConfiguredGateway } from '../../apps/adapter/src/llm-gateway/import-upstream.ts';
import { firewallHelperScript, lanHistoryFile, querySetupFirewall, rememberLanUse } from '../../apps/adapter/src/llm-gateway/lan.ts';
import type { CommandRunner, FirewallRemovalReport } from '../../apps/adapter/src/llm-gateway/lan.ts';
import { installGatewayRuntime, runtimeAvailable, runtimeChanged, withGatewaySetup } from '../../apps/adapter/src/llm-gateway/runtime.ts';
import { builtinGatewayHome, gatewayInstallMode, gatewaySetupConfigFile, masterKeyName, parseGatewaySetupConfig, readConnectorSetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import { saveConnectorClients } from '../../apps/adapter/src/runs/connector-settings.ts';
import { builtinGatewayPort, chooseGatewayPort, validGatewayPort } from '../../apps/adapter/src/llm-gateway/port.ts';
import { installBuiltinGateway } from '../../apps/adapter/src/llm-gateway/install.ts';
import type { BuiltinSetupProgress } from '../../apps/adapter/src/llm-gateway/install.ts';
import { gatewayCredentialEnvironment, gatewayCredentialNames, gatewayCredentialValues } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { GatewayBuiltinStage, GatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';
import { gatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';

const defaultHealth = 'http://127.0.0.1:4000/health/liveliness';
export { installBuiltinGateway };

export function formatGatewaySetupProgress({ step, result, port, count, reason, failure }: BuiltinSetupProgress) {
  const line = `gateway-step ${step} ${result}` + (port && count ? ` ${port} ${count}` : reason ? ` ${reason}` : '');
  // Setup logs this second line only when it matches its strict pattern; the file is release-relative.
  return failure ? line + `\ngateway-runtime-failure ${failure.step} ${failure.code} ${failure.file || '-'}` : line;
}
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
const isInstalled = async (home?: string) => Boolean(home && await isFile(join(home, 'runtime', 'runtime.json')) &&
  await isFile(join(home, 'gateway.json')));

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
  const detectOther = !silent || presetMode === 'remote' || !currentMode && !presetMode;
  const other = detectOther ? (await findOtherLocalGateway(handoffPath, homes, fetchGateway)).found : undefined;
  const allowLan = Boolean(homes.oep &&
    fields(await readJson(join(homes.oep, 'gateway.json')).catch(() => undefined))?.allow_lan === true);
  const lan = installed && allowLan;
  let previouslySharedLan = Boolean(homes.oep && (allowLan || await isFile(join(homes.oep, lanHistoryFile))));
  if (homes.oep && !previouslySharedLan) {
    const { handoff } = await readHandoff(join(homes.oep, 'handoff.json'));
    previouslySharedLan = Boolean(handoff && 'keyName' in handoff && handoff.keyName === masterKeyName &&
      await isBuiltinHandoff({ ...handoff, source: 'handoff' }, homes.oep));
  }
  const defaultMode = currentMode === 'remote' ? 'remote' : lan ? 'lan' : 'local';
  return { currentMode, defaultMode, existingLocal: currentMode === 'existing' || Boolean(other), installed,
    previouslySharedLan,
    legacyLanPreset: preset?.allowLan === true, presetMode, currentLan: lan, hasSetupConfig: Boolean(parseGatewaySetupConfig(preset)) };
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
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', script, ...args],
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

/**
 * On an OEP upgrade with OEP's own gateway already installed: refresh the gateway package in its runtime, and when
 * the pinned wheels changed, stop the gateway OEP started, rebuild the runtime and start it again. Restart an older
 * owned process once to apply the new authentication mode, even when the wheels stayed the same.
 */
type BuiltinRefreshOptions = { source: string; home: string; cli?: GatewayCli;
  installRuntime?: typeof installGatewayRuntime; allowLan?: boolean; start?: boolean; firewall?: CommandRunner;
  silent?: boolean; portAvailable?: (port: number) => Promise<boolean>; setupDir?: string; homes?: GatewayHomes;
  onProgress?: (progress: BuiltinSetupProgress) => void;
  onFirewallRemoval?: FirewallRemovalReport };

export async function refreshBuiltinGateway(options: BuiltinRefreshOptions): Promise<GatewayBuiltinStage> {
  const manifest = options.start && fields(await readJson(join(options.source, 'config', 'release.manifest.json')).catch(() => undefined));
  const version = manifest && typeof manifest.version === 'string' ? manifest.version : undefined;
  if (version) return installBuiltinGateway({ ...options, version,
    allowLan: options.allowLan === true, existing: true });
  const runtime = join(options.home, 'runtime');
  if (!runtimeAvailable(options.source) || !(await stat(join(runtime, 'runtime.json')).catch(() => undefined))?.isFile()) return 'builtin-not-ours';
  return withGatewaySetup(options.home, () => refreshInstalledGateway(options, runtime));
}

async function refreshInstalledGateway(options: BuiltinRefreshOptions, runtime: string): Promise<GatewayBuiltinStage> {
  const { source, home } = options;
  const cli = options.cli ?? pythonGatewayCli(join(runtime, 'python.exe'), join(runtime, 'oep_gateway_run.py'), home);
  const install = options.installRuntime ?? installGatewayRuntime;
  try {
    const changed = await runtimeChanged(source, home);
    const status = await cli(['status']).catch(() => undefined);
    if (status?.json?.allow_lan === true) await rememberLanUse(home);
    const running = status?.json?.ours === true && status.json.state !== 'stopped';
    if (changed && running) await cli(['stop']);
    try { await install(source, home); }
    finally { if (changed && running) await cli(['start']).catch(() => undefined); }
    let lanDeclined = false;
    if (options.start && !running) {
      const previous = status?.json?.port;
      const port = await chooseGatewayPort(validGatewayPort(previous) ? previous : await builtinGatewayPort(home), options.portAvailable);
      if (!port) return 'builtin-port-busy';
      if (port !== previous && (await cli(['set', '--port', String(port), '--allow-lan', 'off'])).json?.ok !== true) return 'builtin-failed';
    }
    let removalPending = false;
    if (options.allowLan !== undefined) {
      const firewall = options.firewall ?? (options.allowLan ? undefined : querySetupFirewall);
      const control = new BuiltinGateway({ home, cli, helper: join(source, firewallHelperScript), firewall });
      const policy = options.silent ? 'silent-setup' : options.allowLan ? 'prompt' : 'defer-to-settings';
      const { outcome, removal } = await control.setLan(options.allowLan, policy, options.onFirewallRemoval);
      lanDeclined = options.allowLan && outcome === 'declined';
      if (options.allowLan && outcome === 'failed') return 'builtin-lan-failed';
      removalPending = removal === 'skipped';
    }
    if (running && !changed) {
      const updated = await cli(['status']).catch(() => undefined);
      if (updated?.json?.managed !== false && updated?.json?.ours === true && updated.json.auth_current === false &&
          (await cli(['restart'])).json?.ok !== true) return 'builtin-refresh-failed';
    }
    if (options.start && !running && status?.json) {
      const upstream = status.json.configured === true ? status.json
        : await importGatewayUpstream(home, cli, options.setupDir, options.homes) ?? status.json;
      if (upstream.configured === true && !await startConfiguredGateway(cli, upstream) && !lanDeclined && !removalPending) {
        return 'builtin-sign-in-pending';
      }
    }
    if (removalPending) return 'builtin-firewall-removal-pending';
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
      const effective = store.gatewayUsesBuiltin() ? await builtinGatewayConnection(homes.oep) : gatewayCredentialValues(credentials !== gatewayCredentialEnvironment ||
        store.gatewayConnectionChanged() || store.gatewaySetupLocale() ? credentials : undefined);
      const setup = gatewaySetup(store, credentials, fetchGateway, effective);
      if (!selected && await setup.hasWorkingConnection()) return 'existing-kept';
      if (prepared === 'sign-in-pending') return prepared;
      const { found, handoffStage } = selected === 'local' ? { found: await findBuiltinGateway(homes.oep), handoffStage: undefined }
        : selected === 'existing' ? await findOtherLocalGateway(path, homes, fetchGateway)
          : await findGateway(path, homes, fetchGateway, false);
      const address = gatewayAddress(effective.url);
      if (selected === 'existing' && !found && !store.gatewayUsesBuiltin() && address && isLoopbackGateway(new URL(address)) &&
          !sameLocalGateway(address, await findBuiltinGateway(homes.oep)) && await setup.hasWorkingConnection()) return 'existing-kept';
      if (!found) {
        const stage = handoffStage ?? 'handoff-missing';
        return stage === 'handoff-invalid' || prepared === 'detected' || prepared === 'installer-ok' ? stage : prepared;
      }
      const result = await prepareLocalGateway(setup, found, fetchGateway, selected === 'local' || await isBuiltinHandoff(found, homes.oep));
      if (result.save) {
        result.save();
        if (recordHandoff || selected === 'existing') await writeDetectedHandoff(path, found, selected === 'existing' ? homes.oep : undefined);
      }
      return result.stage;
    } finally { store.close(); }
  } catch { return 'settings-failed'; }
}

/**
 * 能力 → 連接器: keeps the `connectors` part of the company oep-gateway.json in the OEP data folder, because setup reads
 * that file only from its own temporary folder. A setup without it (a public installer upgrade) keeps the saved values.
 */
export async function saveSetupConnectors(setupDir: string, dataRoot: string) {
  const settings = await readConnectorSetupConfig(setupDir);
  if (typeof settings !== 'object') return settings === 'absent' ? 'connectors-absent' : 'connectors-invalid';
  await mkdir(dataRoot, { recursive: true });
  saveConnectorClients(dataRoot, settings);
  return 'connectors-saved';
}

if (import.meta.main) {
  const [action, location, prior, ...rest] = process.argv.slice(2);
  try {
    const onFirewallRemoval: FirewallRemovalReport = (removal, reason) =>
      console.log('firewall-removal-' + removal + (reason ? ' ' + reason : ''));
    const onProgress = (progress: BuiltinSetupProgress) => console.log(formatGatewaySetupProgress(progress));
    const home = builtinGatewayHome();
    const path = home ? join(home, 'handoff.json') : '';
    if (action === 'inspect') {
      // inspect <setup folder> <data root> <silent|interactive>; setup receives mode and status only.
      const silent = rest[0] === 'silent';
      const homes = gatewayHomes();
      const choice = await inspectGatewayChoice(location, path, configuredAddress(prior), homes, fetch, silent);
      if (silent && home && !choice.presetMode && !choice.hasSetupConfig && (!choice.currentMode || choice.currentMode === 'local')) {
        choice.hasSetupConfig = Boolean(await findLocalGatewayUpstream(home, homes).catch(() => undefined));
      }
      console.log(JSON.stringify(choice));
    } else if (action === 'refresh-builtin') {
      // refresh-builtin <release folder> <yes|no|keep for LAN access> <start|keep> <silent|interactive> [setup folder]
      console.log(home ? await refreshBuiltinGateway({ source: location, home, start: rest[0] === 'start', silent: rest[1] === 'silent',
        setupDir: rest[2], allowLan: prior === 'yes' ? true : prior === 'no' ? false : undefined,
        onFirewallRemoval, onProgress }) : 'builtin-not-ours');
    } else if (action === 'install-builtin') {
      // install-builtin <release folder> <setup folder> <yes|no for LAN access> <OEP version> <silent|interactive>
      console.log(home ? await installBuiltinGateway({ source: location, setupDir: prior, home, allowLan: rest[0] === 'yes',
        version: rest[1] ?? '0.0.0', silent: rest[2] === 'silent', onProgress, ...(rest[0] === 'no' && { onFirewallRemoval }) }) : 'builtin-failed');
    } else if (action === 'save-connectors') {
      // save-connectors <setup folder> <data root>
      console.log(await saveSetupConnectors(location, prior));
    } else if (action === 'builtin-port') {
      if (home) console.log(await builtinGatewayPort(home) ?? '');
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
      : action === 'refresh-builtin' ? 'builtin-refresh-failed' : action === 'save-connectors' ? 'connectors-invalid' : 'settings-failed');
  }
}
