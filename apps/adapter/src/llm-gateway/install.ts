import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GatewayBuiltinStage } from '../../../../packages/contracts/src/gateway-handoff.ts';
import { pythonGatewayCli } from './control.ts';
import type { GatewayCli } from './control.ts';
import type { GatewayHomes } from './detect.ts';
import { importGatewayUpstream, startConfiguredGateway } from './import-upstream.ts';
import { changeFirewallRule, firewallHelperScript, firewallRuleState, removeGatewayFirewallRule } from './lan.ts';
import type { CommandRunner, FirewallRemoval } from './lan.ts';
import { builtinGatewayPort, chooseGatewayPort } from './port.ts';
import { installGatewayRuntime, runtimeAvailable } from './runtime.ts';
import { gatewaySettingsJson, readGatewaySetupConfig } from './setup-config.ts';

export type BuiltinInstallOptions = {
  source: string; setupDir?: string; home: string; version: string; allowLan: boolean; silent?: boolean;
  cli?: GatewayCli; firewall?: CommandRunner; installRuntime?: typeof installGatewayRuntime;
  portAvailable?: (port: number) => Promise<boolean>; homes?: GatewayHomes;
  onFirewallRemoval?: (removal: FirewallRemoval) => void;
};

/** Install the runtime and initialize the home before starting the gateway or registering it at logon. */
export async function installBuiltinGateway(options: BuiltinInstallOptions): Promise<GatewayBuiltinStage> {
  const { source, setupDir, home, version } = options;
  if (!runtimeAvailable(source)) return 'builtin-unavailable';
  const config = setupDir ? await readGatewaySetupConfig(setupDir) : 'absent';
  const runtime = join(home, 'runtime');
  const cli = options.cli ?? pythonGatewayCli(join(runtime, 'python.exe'), join(runtime, 'oep_gateway_run.py'), home);
  const settingsFile = join(home, 'setup-settings.json');
  let upstream: Record<string, unknown>;
  let port: number;
  try {
    await (options.installRuntime ?? installGatewayRuntime)(source, home);
    const chosen = await chooseGatewayPort(await builtinGatewayPort(home), options.portAvailable);
    if (!chosen) return 'builtin-port-busy';
    port = chosen;
    await mkdir(home, { recursive: true });
    const settings = typeof config === 'object' ? gatewaySettingsJson(config) : {};
    await writeFile(settingsFile, JSON.stringify({ ...settings, port, allow_lan: false }) + '\n');
    const result = await cli(['init', '--python', join(runtime, 'python.exe'), '--version', version, '--settings-json', settingsFile]);
    if (result.json?.ok !== true) return 'builtin-failed';
    upstream = result.json;
    if (upstream.configured !== true) {
      upstream = await importGatewayUpstream(home, cli, setupDir, options.homes) ?? upstream;
    }
  } catch { return 'builtin-failed'; }
  finally { await rm(settingsFile, { force: true }).catch(() => {}); }

  let lan: GatewayBuiltinStage | undefined;
  if (options.allowLan) {
    const outcome = await changeFirewallRule('add', port, join(source, firewallHelperScript), options.firewall, !options.silent);
    if (outcome === 'ok') {
      const result = await cli(['set', '--allow-lan', 'on']).catch(() => undefined);
      if (result?.json?.ok !== true) lan = 'builtin-lan-failed';
    } else lan = outcome === 'declined' ? 'builtin-lan-declined' : 'builtin-lan-failed';
  } else if (options.onFirewallRemoval) {
    const rule = await firewallRuleState(options.firewall);
    const removal = await removeGatewayFirewallRule(rule, port, join(source, firewallHelperScript), options.silent === true, options.firewall);
    options.onFirewallRemoval(removal);
    if (removal === 'declined' || removal === 'failed' || removal === 'skipped') lan = 'builtin-firewall-removal-pending';
  }
  await cli(['autostart', '--on']).catch(() => undefined);
  const configured = upstream.configured === true;
  const signedIn = configured && await startConfiguredGateway(cli, upstream);
  if (lan) return lan;
  if (config === 'invalid' && !configured) return 'builtin-config-invalid';
  if (!configured) return 'builtin-needs-upstream';
  return signedIn ? 'builtin-installed' : 'builtin-sign-in-pending';
}
