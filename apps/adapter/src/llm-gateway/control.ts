// OEP's view of its built-in LLM gateway for Settings, Doctor and chat failure messages. The gateway's own
// control commands (workers/python/oep_gateway, standard library only) run in OEP's bundled Python; this module
// starts them, maps their JSON to what the Settings card shows, and handles the LAN option and the key copy.
// No token or key value ever reaches a response, a log or a command line.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { importGatewayUpstream, startConfiguredGateway } from './import-upstream.ts';
import type { GatewayHomes } from './detect.ts';
import type { CommandRunner, FirewallRuleState, LanOutcome } from './lan.ts';
import { changeFirewallRule, firewallHelperScript, firewallRuleState, powerShellPath, powerShellSwitches, runCommand } from './lan.ts';
import { builtinGatewayHome, gatewayUpstreamUrl, masterKeyName } from './setup-config.ts';

export const builtinGatewayStates = ['serving', 'starting', 'stopped', 'not-ours', 'absent'] as const;
export type BuiltinGatewayState = typeof builtinGatewayStates[number];
export type GatewayCliResult = { code: number | null; json?: Record<string, unknown> };
export type GatewayCli = (args: string[]) => Promise<GatewayCliResult>;

/** Runs `oep_gateway_run.py --home <home> <args>` and parses the one JSON object it prints. */
export function pythonGatewayCli(python: string, bootstrap: string, home: string, run: CommandRunner = runCommand): GatewayCli {
  return async (args) => {
    const { code, stdout } = await run([python, '-I', '-B', bootstrap, '--home', home, ...args]);
    const line = stdout.trim().split(/\r?\n/).at(-1) ?? '';
    try {
      const json = JSON.parse(line) as unknown;
      return { code, json: json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : undefined };
    } catch { return { code }; }
  };
}

export function defaultGatewayCli(home: string) {
  return pythonGatewayCli(process.env.OEP_PYTHON || 'python', atRepo('workers/python/oep_gateway_run.py'), home);
}

export type BuiltinGatewayView = {
  installed: boolean; state: BuiltinGatewayState; ours: boolean; managed: boolean; configured: boolean; upstreamConfigured: boolean; port: number;
  tokenDays: number | null; tokenExpired: boolean; tokenPresent: boolean; refreshError: string | null;
  allowLan: boolean; firewallRule: FirewallRuleState; autostart: boolean; lastTest: { ok: boolean; at: string } | null;
};

const integer = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const refreshErrors = new Set(['no_kerberos_ticket', 'kerberos_rejected', 'no_token_issued', 'script_failed', 'unreadable_token',
  'expired_token', 'not_windows', 'no_upstream', 'not_managed']);

/** Maps `status` JSON (never containing values) to the card's view. */
export function gatewayView(status: Record<string, unknown> | undefined, firewallRule: FirewallRuleState, installed: boolean,
  serving = false): BuiltinGatewayView {
  if (!installed || !status || status.ok !== true) {
    return { installed, state: serving ? 'not-ours' : 'absent', ours: false, managed: false, configured: false, upstreamConfigured: false, port: 4000,
      tokenDays: null, tokenExpired: false, tokenPresent: false, refreshError: null, allowLan: false, firewallRule,
      autostart: false, lastTest: null };
  }
  const token = (status.token ?? {}) as Record<string, unknown>;
  const ours = status.ours === true;
  const raw = status.state === 'serving' || status.state === 'starting' ? status.state : 'stopped';
  const state: BuiltinGatewayState = raw === 'serving' && !ours ? 'not-ours' : raw;
  const days = integer(token.days_left);
  const test = status.last_test as { at?: unknown; results?: { ok?: unknown }[] } | undefined;
  const refreshError = typeof status.last_refresh_error === 'string' && refreshErrors.has(status.last_refresh_error)
    ? status.last_refresh_error : null;
  return {
    installed, state, ours, managed: status.managed !== false, configured: status.configured === true,
    upstreamConfigured: status.upstream_configured === true || status.configured === true,
    port: integer(status.port) ?? 4000, tokenDays: days === undefined ? null : Math.max(0, Math.floor(days)),
    tokenExpired: token.expired === true, tokenPresent: token.present === true, refreshError,
    allowLan: status.allow_lan === true, firewallRule,
    autostart: (status.autostart as { on?: unknown } | undefined)?.on === true,
    lastTest: test && typeof test.at === 'string' && Array.isArray(test.results)
      ? { at: test.at, ok: test.results.every(result => result?.ok === true) } : null,
  };
}

/** Reads only the `LITELLM_MASTER_KEY=` line of the token file. */
export async function readMasterKey(file: string) {
  const prefix = masterKeyName + '=';
  const text = await readFile(file, 'utf8');
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    const value = line.slice(prefix.length).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value) return value;
  }
}

/** Puts a value on this computer's clipboard through PowerShell's standard input, never its command line. */
export function clipboardCommand(powershell = powerShellPath()) {
  return [powershell, ...powerShellSwitches, '-Command', 'Set-Clipboard -Value ([Console]::In.ReadLine())'];
}
export type ClipboardWriter = (value: string) => Promise<boolean>;
export const writeClipboard: ClipboardWriter = async (value) => (await runCommand(clipboardCommand(), 30_000, value + '\n')).code === 0;

export type BuiltinGatewayOptions = {
  home?: string; cli?: GatewayCli; firewall?: CommandRunner; clipboard?: ClipboardWriter; helper?: string;
  platform?: NodeJS.Platform; homes?: GatewayHomes;
};

export class BuiltinGateway {
  readonly home?: string;
  private readonly cli?: GatewayCli;
  private readonly options: BuiltinGatewayOptions;
  private firewallCache?: { at: number; state: FirewallRuleState };
  private last?: BuiltinGatewayView;
  private busy = false;

  constructor(options: BuiltinGatewayOptions = {}) {
    this.options = options;
    this.home = options.home ?? builtinGatewayHome();
    this.cli = options.cli ?? (this.home ? defaultGatewayCli(this.home) : undefined);
  }

  installed() { return Boolean(this.home && existsSync(join(this.home, 'gateway.json'))); }

  private async firewall(fresh = false) {
    if ((this.options.platform ?? process.platform) !== 'win32') return 'unknown' as const;
    if (!fresh && this.firewallCache && Date.now() - this.firewallCache.at < 60_000) return this.firewallCache.state;
    const state = await firewallRuleState(this.options.firewall);
    this.firewallCache = { at: Date.now(), state };
    return state;
  }

  /** The last view, for Doctor's synchronous reader. */
  snapshot() { return this.last; }

  async status(): Promise<BuiltinGatewayView> {
    const installed = this.installed();
    if (!installed || !this.cli) {
      // Without OEP's gateway home there is nothing of OEP's to show; another product's gateway is not probed.
      this.last = gatewayView(undefined, 'unknown', false);
      return this.last;
    }
    const [result, rule] = await Promise.all([this.cli(['status']), this.firewall()]);
    this.last = gatewayView(result.json, rule, true);
    return this.last;
  }

  private async run(args: string[]) {
    if (!this.installed() || !this.cli) throw new HttpError(409, 'llm-gateway-not-installed');
    const result = await this.cli(args);
    if (result.json?.ok !== true) {
      const code = result.json?.code;
      throw new HttpError(409, code === 'not_ours' ? 'llm-gateway-not-ours' : code === 'not_managed' ? 'llm-gateway-not-managed' :
        code === 'config' ? 'llm-gateway-needs-upstream' : 'llm-gateway-action-failed');
    }
    return result.json;
  }

  private async exclusive<T>(work: () => Promise<T>) {
    if (this.busy) throw new HttpError(409, 'llm-gateway-busy');
    this.busy = true;
    try { return await work(); } finally { this.busy = false; }
  }

  private async importIfNeeded(status?: Record<string, unknown>) {
    if (!this.home || !this.cli || status?.ok !== true || status.managed === false || status.configured === true) return;
    return importGatewayUpstream(this.home, this.cli, undefined, this.options.homes).catch(() => undefined);
  }

  start() {
    return this.exclusive(async () => {
      const imported = await this.importIfNeeded(await this.run(['status']));
      if (imported) await startConfiguredGateway(this.cli!, imported);
      else await this.run(['start']);
      return this.status();
    });
  }

  async startOnLaunch() {
    if (!this.installed() || !this.cli) return;
    const { json } = await this.cli(['status']);
    const view = gatewayView(json, 'unknown', true);
    if (view.state === 'stopped') {
      const imported = await this.importIfNeeded(json);
      if (imported) { await startConfiguredGateway(this.cli, imported, false); return; }
    }
    if (view.state === 'stopped' && view.managed && view.configured && view.tokenPresent && !view.tokenExpired) {
      await this.run(['start', '--wait', '10']);
    }
  }

  stop() {
    return this.exclusive(async () => {
      const current = await this.status();
      if (!current.ours) throw new HttpError(409, 'llm-gateway-not-ours');
      await this.run(['stop']);
      return this.status();
    });
  }

  test() {
    return this.exclusive(async () => {
      const result = await this.run(['test']).catch((error: unknown) => {
        if (error instanceof HttpError && error.detail.code === 'llm-gateway-action-failed') return { ok: false };
        throw error;
      });
      return { passed: result.ok === true, status: await this.status() };
    });
  }

  refresh() {
    return this.exclusive(async () => {
      if (this.installed() && this.cli) await this.importIfNeeded((await this.cli(['status'])).json);
      const result = this.installed() && this.cli ? await this.cli(['refresh-token', '--force', '--restart']) : undefined;
      if (!result) throw new HttpError(409, 'llm-gateway-not-installed');
      const code = typeof result.json?.code === 'string' ? result.json.code : 'script_failed';
      return { renewed: result.json?.ok === true, code: refreshErrors.has(code) || ['renewed', 'unchanged', 'not_due'].includes(code) ? code : 'script_failed',
        status: await this.status() };
    });
  }

  setUpstream(input: Record<string, unknown>) {
    return this.exclusive(async () => {
      if (Object.keys(input).some(name => name !== 'url' && name !== 'models')) throw new HttpError(400, 'invalid-json');
      const url = gatewayUpstreamUrl(typeof input.url === 'string' ? input.url.trim() : undefined);
      const models = typeof input.models === 'string' ? input.models.split(',').map(name => name.trim()).filter(Boolean) : [];
      if (!url) throw new HttpError(400, 'llm-gateway-upstream-invalid');
      if (!models.length || models.length > 64 || models.some(name => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(name))) {
        throw new HttpError(400, 'llm-gateway-models-invalid');
      }
      await this.run(['set', '--upstream', url, '--models', models.join(',')]);
      return this.status();
    });
  }

  /** Open the rule before listening on LAN. Return to loopback before requesting the rule's removal. */
  setLan(on: boolean, elevate = true) {
    return this.exclusive(async () => {
      const current = await this.status();
      if (!current.installed || !this.home) throw new HttpError(409, 'llm-gateway-not-installed');
      if (!current.managed) throw new HttpError(409, 'llm-gateway-not-managed');
      const helper = this.options.helper ?? atRepo(firewallHelperScript);
      let outcome: LanOutcome = 'ok';
      if (on) {
        if (!current.allowLan || current.firewallRule !== 'present') {
          outcome = await changeFirewallRule('add', current.port, helper, this.options.firewall, elevate);
        }
        if (outcome !== 'ok') return { outcome, status: current };
      }
      if (current.allowLan !== on) {
        await this.run(['set', '--allow-lan', on ? 'on' : 'off']);
        if (current.ours && current.state !== 'stopped') await this.run(['restart']);
      }
      const ruleExists = current.firewallRule === 'present' || current.firewallRule === 'disabled';
      if (!on && (ruleExists || current.allowLan && current.firewallRule === 'unknown')) {
        outcome = await changeFirewallRule('remove', current.port, helper, this.options.firewall, elevate);
      }
      this.firewallCache = undefined;
      return { outcome, status: await this.status() };
    });
  }

  /** Copies the local key to this computer's clipboard. The key is never part of the response. */
  async copyKey() {
    if (!this.installed() || !this.home) throw new HttpError(409, 'llm-gateway-not-installed');
    let key: string | undefined;
    try { key = await readMasterKey(join(this.home, 'gateway.env')); }
    catch { /* A missing token file is reported below. */ }
    if (!key) throw new HttpError(409, 'llm-gateway-key-missing');
    if (!await (this.options.clipboard ?? writeClipboard)(key)) throw new HttpError(503, 'llm-gateway-copy-failed');
    return { copied: true };
  }

  /** For chat failures on a loopback gateway: whether OEP's gateway is still starting or not running. */
  async failureHint(): Promise<'starting' | 'stopped' | undefined> {
    if (!this.installed()) return;
    const view = await this.status().catch(() => undefined);
    return view?.state === 'starting' ? 'starting' : view?.state === 'stopped' ? 'stopped' : undefined;
  }
}

// Chat turns that fail on a loopback gateway ask OEP's built-in gateway whether it is still starting or stopped.
let active: BuiltinGateway | undefined;
export function useBuiltinGateway(gateway: BuiltinGateway | undefined) { active = gateway; }

export const localGatewayStoppedMessage = 'The local gateway is not running. Start it in Settings > LLM Provider > Built-in LLM gateway.';
export const localGatewayStartingMessage = 'The local gateway is still starting. Try again in a minute, or check Settings > LLM Provider > Built-in LLM gateway.';

/** The chat failure text for a refused loopback connection: not running, still starting, or (unknown) restarting. */
export async function localGatewayFailure(restarting: string) {
  const hint = await active?.failureHint().catch(() => undefined);
  return hint === 'stopped' ? localGatewayStoppedMessage : hint === 'starting' ? localGatewayStartingMessage : restarting;
}
