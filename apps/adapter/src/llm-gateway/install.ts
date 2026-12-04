import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GatewayBuiltinStage } from '../../../../packages/contracts/src/gateway-handoff.ts';
import { atRepo } from '../../../launcher/src/paths.ts';
import { gatewayRefreshError, gatewayToken, gatewayTokenDue, gatewayTokenValid, pythonGatewayCli } from './control.ts';
import type { GatewayCli } from './control.ts';
import type { GatewayHomes } from './detect.ts';
import { findLocalGatewayUpstream } from './import-upstream.ts';
import { changeFirewallRule, firewallHelperScript, firewallRuleState, gatewayRuleExists, querySetupFirewall, rememberLanUse, removeGatewayFirewallRule } from './lan.ts';
import type { CommandRunner, FirewallRemovalReport } from './lan.ts';
import { builtinGatewayPort, chooseGatewayPort, validGatewayPort } from './port.ts';
import { GatewayRuntimeError, installGatewayRuntime, runtimeAvailable, withGatewaySetup } from './runtime.ts';
import type { RuntimeFailureStep } from './runtime.ts';
import { gatewaySettingsJson, readGatewaySetupConfig } from './setup-config.ts';

export type BuiltinInstallOptions = {
  source: string; setupDir?: string; home: string; version: string; allowLan: boolean; silent?: boolean;
  cli?: GatewayCli; firewall?: CommandRunner; installRuntime?: typeof installGatewayRuntime;
  portAvailable?: (port: number) => Promise<boolean>; homes?: GatewayHomes;
  existing?: boolean; onProgress?: (progress: BuiltinSetupProgress) => void;
  stopRuntimeProcesses?: (runtime: string) => Promise<number>;
  onFirewallRemoval?: FirewallRemovalReport;
};

type BuiltinSetupStep = 'runtime' | 'stop' | 'port' | 'settings' | 'render' | 'autostart' | 'sign-in' | 'start' | 'models';
export type BuiltinSetupProgress = {
  step: BuiltinSetupStep; result: 'ok' | 'failed' | 'missing' | 'invalid'; port?: number; count?: number;
  reason?: 'readiness-timeout' | 'port-in-use' | 'wrong-port' | 'not-owned' | 'process-stopped' | 'status-unavailable' |
    NonNullable<ReturnType<typeof gatewayRefreshError>>;
  /** Where a failed runtime install stopped: its step, an error code and a release-relative file name. */
  failure?: { step: RuntimeFailureStep; code: string; file: string };
};

const runtimeFailure = (error: unknown): BuiltinSetupProgress['failure'] => error instanceof GatewayRuntimeError
  ? { step: error.step, code: error.code, file: error.file } : undefined;

/** Install the runtime and initialize the home before starting the gateway or registering it at logon. */
export async function installBuiltinGateway(options: BuiltinInstallOptions): Promise<GatewayBuiltinStage> {
  if (!runtimeAvailable(options.source)) {
    options.onProgress?.({ step: 'runtime', result: 'missing' });
    return 'builtin-unavailable';
  }
  return withGatewaySetup(options.home, () => prepareBuiltinGateway(options));
}

async function prepareBuiltinGateway(options: BuiltinInstallOptions): Promise<GatewayBuiltinStage> {
  const { source, setupDir, home, version } = options;
  const report = (step: BuiltinSetupStep, result: BuiltinSetupProgress['result'], fields?: Partial<BuiltinSetupProgress>) =>
    options.onProgress?.({ step, result, ...fields });
  const config = setupDir ? await readGatewaySetupConfig(setupDir) : 'absent';
  const runtime = join(home, 'runtime');
  const cli = options.cli ?? pythonGatewayCli(join(runtime, 'python.exe'), join(runtime, 'oep_gateway_run.py'), home);
  const run = async (args: string[]) => (await cli(args).catch(() => undefined))?.json;
  const previous = options.existing ? await run(['status', '--quick']) : undefined;
  if (options.existing && previous?.ok !== true) {
    report('settings', 'failed', { reason: 'status-unavailable' });
    return 'builtin-refresh-failed';
  }
  const wasRunning = previous?.ours === true && previous.state !== 'stopped';
  if (previous?.managed === false) { report('settings', 'failed'); return 'builtin-not-ours'; }
  if (previous?.allow_lan === true) await rememberLanUse(home);
  if (wasRunning) {
    if ((await run(['stop']))?.ok !== true) { report('stop', 'failed'); return 'builtin-start-failed'; }
    report('stop', 'ok');
  }
  // A gateway started by hand from the runtime (or a stale one) keeps its files open, so the runtime cannot be
  // replaced. Those processes are OEP's own gateway runtime: stop them and retry once.
  const install = () => (options.installRuntime ?? installGatewayRuntime)(source, home);
  let restartAfter = wasRunning;
  try { await install(); }
  catch (first) {
    report('runtime', 'failed', { failure: runtimeFailure(first) });
    const stopped = await (options.stopRuntimeProcesses ?? stopProcessesUnder)(runtime).catch(() => 0);
    if (stopped) restartAfter = true;
    try { await install(); }
    catch (second) {
      // The install builds beside the working runtime and swaps last, so the previous runtime is still in place.
      if (restartAfter) await run(['start']);
      report('runtime', 'failed', { failure: runtimeFailure(second) });
      return 'builtin-failed';
    }
  }
  report('runtime', 'ok');
  const priorIssue = (previous?.issue as { code?: unknown } | null)?.code;
  const usable = previous?.configured === true && priorIssue !== 'config-invalid' && priorIssue !== 'models-invalid';
  const imported = typeof config !== 'object' && !usable ? await findLocalGatewayUpstream(home, options.homes).catch(() => undefined) : undefined;
  const preset = typeof config === 'object' ? config : imported?.config;
  const preferred = await builtinGatewayPort(home) ?? (usable && validGatewayPort(previous?.port) ? previous.port : preset?.port);
  const port = await chooseGatewayPort(preferred, options.portAvailable);
  if (!port) { report('port', 'failed'); return 'builtin-port-busy'; }
  report('port', 'ok');
  const settingsFile = join(home, 'setup-settings.json');
  let configured = false;
  let upstreamChanged = false;
  try {
    await mkdir(home, { recursive: true });
    const settings = preset ? gatewaySettingsJson(preset) : {};
    await writeFile(settingsFile, JSON.stringify({ ...settings, port, allow_lan: false }) + '\n');
    const args = ['init', '--force', '--settings-only', '--python', join(runtime, 'python.exe'), '--version', version, '--settings-json', settingsFile];
    if (imported?.envFile && imported.variable) args.push('--upstream-token-file', imported.envFile, '--upstream-token-name', imported.variable);
    const result = await run(args);
    if (result?.ok !== true) { report('settings', 'failed'); return 'builtin-config-invalid'; }
    configured = result.configured === true;
    upstreamChanged = result.upstream_changed === true;
    report('settings', configured ? 'ok' : config === 'invalid' ? 'invalid' : 'missing');
  } catch { report('settings', 'failed'); return 'builtin-config-invalid'; }
  finally { await rm(settingsFile, { force: true }).catch(() => {}); }

  let lan: GatewayBuiltinStage | undefined;
  if (options.allowLan) {
    const outcome = await changeFirewallRule('add', port, join(source, firewallHelperScript), options.firewall, !options.silent);
    if (outcome === 'ok') {
      await rememberLanUse(home);
      const result = await cli(['set', '--allow-lan', 'on']).catch(() => undefined);
      if (result?.json?.ok !== true) lan = 'builtin-lan-failed';
    } else lan = outcome === 'declined' ? 'builtin-lan-declined' : 'builtin-lan-failed';
  } else if (options.onFirewallRemoval) {
    const query = options.firewall ?? querySetupFirewall;
    const rule = await firewallRuleState(query);
    if (gatewayRuleExists(rule)) await rememberLanUse(home);
    const removal = await removeGatewayFirewallRule(rule, port, join(source, firewallHelperScript),
      options.silent ? 'silent-setup' : 'defer-to-settings', query, options.onFirewallRemoval);
    if (removal === 'skipped') lan = 'builtin-firewall-removal-pending';
  }
  if (!options.existing) report('autostart', (await run(['autostart', '--on']))?.ok === true ? 'ok' : 'failed');
  if (!configured) return lan ?? (config === 'invalid' ? 'builtin-config-invalid' : 'builtin-needs-upstream');
  const synced = await run(['sync']);
  if (synced?.ok !== true) { report('render', 'failed'); return lan ?? 'builtin-render-failed'; }
  report('render', 'ok');
  if (upstreamChanged || gatewayTokenDue(synced)) {
    const signIn = await run(upstreamChanged ? ['refresh-token', '--force'] : ['refresh-token']);
    if (signIn?.ok !== true) {
      const final = await run(['status', '--quick']);
      // Another sign-in can finish while this setup is running. Use the credentials on disk.
      if (upstreamChanged || !gatewayTokenValid(final ?? synced)) {
        if (signIn?.ok === false || gatewayToken(final)?.present === false || gatewayToken(final)?.expired === true) {
          report('sign-in', 'failed', { reason: gatewayRefreshError(signIn?.code) ?? 'status-unavailable' });
          return lan ?? 'builtin-sign-in-pending';
        }
        report('start', 'failed', { reason: 'status-unavailable' });
        return lan ?? 'builtin-start-failed';
      }
    }
  }
  report('sign-in', 'ok');
  const ready = (status: Record<string, unknown> | undefined) =>
    status?.ok === true && status.state === 'serving' && status.ours === true && status.port === port;
  let started = await run(['start', '--wait', '90']);
  if (!ready(started)) started = await run(['status', '--quick']) ?? started;
  if (!ready(started)) {
    const issue = (started?.issue as { code?: unknown } | undefined)?.code;
    if (issue === 'token-missing' || issue === 'token-expired') {
      report('sign-in', 'failed', { reason: gatewayRefreshError(started?.last_refresh_error) });
      return lan ?? 'builtin-sign-in-pending';
    }
    const reason = !started ? 'status-unavailable' : started.port !== undefined && started.port !== port ? 'wrong-port'
      : issue === 'port-in-use' ? 'port-in-use' : started.state === 'serving' ? 'not-owned'
      : started.state === 'starting' ? 'readiness-timeout' : started.state === 'stopped' ? 'process-stopped' : 'status-unavailable';
    report('start', 'failed', { reason });
    return lan ?? 'builtin-start-failed';
  }
  report('start', 'ok');
  const models = await run(['verify-models']);
  const count = models?.count;
  if (models?.ok !== true || models.port !== port || typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 64) {
    report('models', 'failed');
    return lan ?? 'builtin-models-failed';
  }
  report('models', 'ok', { port, count });
  return lan ?? 'builtin-installed';
}

/** Stop processes whose executable lives in the gateway runtime folder (Windows only). Returns how many were stopped. */
export function stopProcessesUnder(folder: string): Promise<number> {
  if (process.platform !== 'win32') return Promise.resolve(0);
  const prefix = folder.replace(/[\\/]+$/, '') + '\\';
  return new Promise(resolve => execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', atRepo('scripts/windows/Stop-OEPGatewayRuntime.ps1')], { env: { ...process.env, OEP_RUNTIME_PREFIX: prefix }, windowsHide: true, timeout: 30_000 },
    (error, stdout) => resolve(error ? 0 : Number.parseInt(String(stdout).trim(), 10) || 0)));
}
