// OEP's view of its built-in LLM gateway for Settings, Doctor and chat failure messages. The gateway's own
// control commands (workers/python/oep_gateway, standard library only) run in OEP's bundled Python; this module
// starts them, maps their JSON to what the Settings card shows, and handles the LAN option and the key copy.
// No token or key value ever reaches a response, a log or a command line.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { findBuiltinGateway, readGatewayKey } from './detect.ts';
import { importGatewayUpstream, startConfiguredGateway } from './import-upstream.ts';
import type { GatewayHomes } from './detect.ts';
import type { CommandRunner, FirewallRemovalPolicy, FirewallRemovalReport, FirewallRuleState, LanOutcome } from './lan.ts';
import { changeFirewallRule, firewallHelperScript, firewallRuleState, gatewayRuleExists, powerShellPath, powerShellSwitches, rememberLanUse, removeGatewayFirewallRule, runCommand } from './lan.ts';
import { chooseGatewayPort, validGatewayPort } from './port.ts';
import { gatewaySetupInProgress } from './runtime.ts';
import { builtinGatewayHome, gatewayUpstreamUrl, masterKeyName } from './setup-config.ts';

export const builtinGatewayStates = ['serving', 'starting', 'stopped', 'not-ours', 'absent'] as const;
export type BuiltinGatewayState = typeof builtinGatewayStates[number];
export type GatewayCliResult = { code: number | null; json?: Record<string, unknown> };
export type GatewayCli = (args: string[], timeout?: number) => Promise<GatewayCliResult>;
type QuickObservation = { raw?: Record<string, unknown>; view: BuiltinGatewayView; operation: number };

export const gatewayToken = (status?: Record<string, unknown>) =>
  status?.token as { present?: boolean; readable?: boolean; expired?: boolean; days_left?: number; expires_at?: string } | undefined;

export function gatewayTokenValid(status?: Record<string, unknown>) {
  const token = gatewayToken(status);
  return token?.present === true && token.readable === true && token.expired === false &&
    (token.expires_at === undefined || Date.parse(token.expires_at) > Date.now());
}

export function gatewayTokenDue(status?: Record<string, unknown>) {
  const daysLeft = gatewayToken(status)?.days_left;
  // Match the renewal window in token_refresh.py. The CLI makes the final decision using the unrounded expiry.
  return !gatewayTokenValid(status) || typeof daysLeft !== 'number' || !Number.isFinite(daysLeft) || daysLeft <= 7;
}

/** Runs `oep_gateway_run.py --home <home> <args>` and parses the one JSON object it prints. */
export function pythonGatewayCli(python: string, bootstrap: string, home: string, run?: CommandRunner): GatewayCli {
  return async (args, timeout) => {
    const command = [python, '-I', '-B', bootstrap, '--home', home, ...args];
    const { code, stdout } = await (run ? run(command) : runCommand(command, timeout));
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
  issue: BuiltinGatewayIssue | null;
  configStale?: true;
  recovery?: GatewayRecovery;
};

type RecoveryFailure = 'sign-in' | 'configuration' | 'start';
type GatewayRecovery = { state: 'restarting' } | { state: 'backoff'; reason: RecoveryFailure; retryAt: number };
const startupGraceMs = 90_000;

const gatewayIssues = ['config-invalid', 'models-invalid', 'upstream-missing', 'token-missing', 'token-expired',
  'not-running', 'crashed', 'port-in-use'] as const;
const crashSummaries = ['address-in-use', 'runtime-patch', 'runtime-import', 'output-encoding', 'runtime-launch',
  'invalid-yaml', 'startup-error', 'unexpected-exit'] as const;
type BuiltinGatewayIssue = { code: typeof gatewayIssues[number]; line?: number; column?: number; summary?: typeof crashSummaries[number] };

function gatewayIssue(status: Record<string, unknown>): BuiltinGatewayIssue | null {
  const issue = status.issue as { code?: unknown; line?: unknown; column?: unknown; summary?: unknown } | undefined;
  const code = gatewayIssues.find(value => value === issue?.code);
  if (!code) return null;
  const line = integer(issue?.line);
  const column = integer(issue?.column);
  const summary = crashSummaries.find(value => value === issue?.summary);
  return { code, ...(line && column && { line, column }), ...(summary && { summary }) };
}

const integer = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const refreshErrors = ['blocked-by-security-software', 'no_kerberos_ticket', 'kerberos_rejected', 'no_token_issued', 'script_failed', 'unreadable_token', 'sign_in_tls_failed', 'sign_in_https_required', 'sign_in_proxy_failed',
  'redirect_blocked', 'negotiate_not_offered',
  'expired_token', 'not_windows', 'no_upstream', 'not_managed'] as const;
export const gatewayRefreshError = (value: unknown) => refreshErrors.find(code => code === value);

/** Maps `status` JSON (never containing values) to the card's view. */
export function gatewayView(status: Record<string, unknown> | undefined, firewallRule: FirewallRuleState, installed: boolean,
  serving = false): BuiltinGatewayView {
  if (!installed || !status || status.ok !== true) {
    return { installed, state: serving ? 'not-ours' : 'absent', ours: false, managed: false, configured: false, upstreamConfigured: false, port: 4000,
      tokenDays: null, tokenExpired: false, tokenPresent: false, refreshError: null, allowLan: false, firewallRule,
      autostart: false, lastTest: null, issue: installed ? { code: 'not-running' } : null };
  }
  const token = (status.token ?? {}) as Record<string, unknown>;
  const ours = status.ours === true;
  const raw = status.state === 'serving' || status.state === 'starting' ? status.state : 'stopped';
  const state: BuiltinGatewayState = raw === 'serving' && !ours ? 'not-ours' : raw;
  const days = integer(token.days_left);
  const test = status.last_test as { at?: unknown; results?: { ok?: unknown }[] } | undefined;
  const refreshError = gatewayRefreshError(status.last_refresh_error) ?? null;
  return {
    installed, state, ours, managed: status.managed !== false, configured: status.configured === true,
    upstreamConfigured: status.upstream_configured === true || status.configured === true,
    ...(status.config_stale === true && { configStale: true }),
    port: integer(status.port) ?? 4000, tokenDays: days === undefined ? null : Math.max(0, Math.floor(days)),
    tokenExpired: token.expired === true, tokenPresent: token.present === true, refreshError,
    allowLan: status.allow_lan === true, firewallRule,
    autostart: (status.autostart as { on?: unknown } | undefined)?.on === true,
    lastTest: test && typeof test.at === 'string' && Array.isArray(test.results)
      ? { at: test.at, ok: test.results.every(result => result?.ok === true) } : null,
    issue: gatewayIssue(status),
  };
}

/** Puts a value on this computer's clipboard through PowerShell's standard input, never its command line. */
export function clipboardCommand(powershell = powerShellPath()) {
  return [powershell, ...powerShellSwitches, '-File', atRepo('scripts/windows/Copy-OEPGatewayKey.ps1')];
}
export type ClipboardWriter = (value: string) => Promise<boolean>;
export const writeClipboard: ClipboardWriter = async (value) => (await runCommand(clipboardCommand(), 30_000, value + '\n')).code === 0;

export type BuiltinGatewayOptions = {
  home?: string; cli?: GatewayCli; firewall?: CommandRunner; clipboard?: ClipboardWriter; helper?: string;
  platform?: NodeJS.Platform; homes?: GatewayHomes;
  portAvailable?: (port: number) => Promise<boolean>;
};

export class BuiltinGateway {
  readonly home?: string;
  private readonly cli?: GatewayCli;
  private readonly options: BuiltinGatewayOptions;
  private firewallCache?: { at: number; state: FirewallRuleState };
  private last?: BuiltinGatewayView;
  private busy = false;
  private operation = 0;
  private checkingRecovery = false;
  private recovery?: GatewayRecovery;
  private misses = 0;
  private healthyChecks = 0;
  private recoveryAttempts = 0;
  private retryAt = 0;
  private renewAt = 0;
  private stoppedByOwner = false;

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
  snapshot() {
    return this.last && (this.recovery ? { ...this.last, recovery: this.recovery,
      ...(this.recovery.state === 'restarting' && { state: 'starting' as const, issue: null }) } : this.last);
  }

  async status(): Promise<BuiltinGatewayView> {
    const installed = this.installed();
    if (!installed || !this.cli) {
      // Without OEP's gateway home there is nothing of OEP's to show; another product's gateway is not probed.
      this.last = gatewayView(undefined, 'unknown', false);
      return this.last;
    }
    const [result, rule] = await Promise.all([this.cli(['status']), this.firewall()]);
    this.last = gatewayView(result.json, rule, true);
    return this.snapshot()!;
  }

  /** The watch and recovery share one observation, without querying Task Scheduler or Windows Firewall. */
  async quickStatus(timeout?: number): Promise<QuickObservation> {
    const installed = this.installed();
    const operation = this.operation;
    const result = installed ? await this.cli?.(['status', '--quick'], timeout).catch(() => undefined) : undefined;
    const view = gatewayView(result?.json, this.firewallCache?.state ?? 'unknown', installed);
    if (installed && this.last) view.autostart = this.last.autostart;
    if (operation === this.operation && !this.busy) this.last = view;
    return { raw: result?.json, view, operation };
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
    this.operation++;
    try { return await work(); } finally { this.busy = false; }
  }

  private async importIfNeeded(status?: Record<string, unknown>) {
    if (!this.home || !this.cli || status?.ok !== true || status.managed === false || status.configured === true ||
        ['config-invalid', 'models-invalid'].includes(gatewayIssue(status)?.code ?? '')) return;
    return importGatewayUpstream(this.home, this.cli, undefined, this.options.homes).catch(() => undefined);
  }

  start() {
    return this.exclusive(async () => {
      this.resetRecovery();
      const imported = await this.importIfNeeded(await this.run(['status']));
      if (imported) await startConfiguredGateway(this.cli!, imported);
      else await this.run(['start']);
      return this.status();
    });
  }

  private async prepare({ restart = false, refreshMissing = true, onLaunch = false,
    recovery, observed }: { restart?: boolean; refreshMissing?: boolean; onLaunch?: boolean;
    recovery?: () => boolean; observed?: Record<string, unknown> } = {}): Promise<RecoveryFailure | undefined> {
    if (!this.installed() || !this.cli) return;
    const json = observed ?? (await this.cli(onLaunch ? ['status', '--quick'] : ['status'])).json;
    if (!json || json.ok !== true || json.managed === false) return;
    const diagnosis = gatewayIssue(json);
    const issue = diagnosis?.code;
    if (issue === 'config-invalid' || issue === 'models-invalid') return;
    const imported = recovery ? undefined : await this.importIfNeeded(json);
    const status = imported ?? json;
    if (status.configured !== true) return;
    const stale = !imported && json.config_stale === true;
    const reload = stale || json.port_changed === true || restart;
    const choosePort = issue === 'port-in-use' || restart && diagnosis?.summary === 'address-in-use';
    if (choosePort) {
      if (!restart) return;
      const port = await chooseGatewayPort(validGatewayPort(json.port) ? json.port : undefined, this.options.portAvailable);
      if (!port || port !== json.port && (await this.cli(['set', '--port', String(port)])).json?.ok !== true) return;
    } else if (json.state === 'serving' && json.ours !== true) return;
    const wait = recovery ? '90' : onLaunch ? '10' : '30';
    if (json.state !== 'stopped' && !reload) {
      if (json.state === 'starting' && !onLaunch) await this.cli(['start', '--wait', wait]);
      return;
    }
    if (recovery && !recovery()) return;
    if (stale && issue !== 'port-in-use' && (await this.cli(['sync'])).json?.ok !== true) return 'configuration';
    const token = status.token as { present?: boolean; expired?: boolean } | undefined;
    if (!recovery && token?.expired === true) return;
    if (recovery && !recovery()) return;
    if (token?.expired === true || token?.present !== true) {
      if (!refreshMissing || (await this.cli(['refresh-token', ...(token?.expired === true ? ['--force'] : [])])).json?.ok !== true) return 'sign-in';
    }
    if (recovery && !recovery()) return;
    const action = json.ours === true && reload ? 'restart' : 'start';
    const started = (await this.cli([action, '--wait', wait])).json;
    if (recovery && (started?.ok !== true || started.state !== 'serving' || started.ours !== true || started.port !== json.port)) return 'start';
  }

  private resetRecovery() {
    this.stoppedByOwner = false;
    this.recovery = undefined;
    this.misses = this.healthyChecks = this.recoveryAttempts = this.retryAt = 0;
  }

  async checkRecovery(selected: () => boolean, clock = Date.now, observation?: QuickObservation) {
    if (this.busy || this.checkingRecovery) return;
    if (!selected()) { this.resetRecovery(); return; }
    const home = this.home;
    if (this.stoppedByOwner || !home || !this.installed() || !this.cli) return;
    const recover = () => selected() && !gatewaySetupInProgress(home);
    if (!recover()) { this.misses = 0; return; }
    this.checkingRecovery = true;
    const operation = this.operation;
    try {
      const quick = observation ?? await this.quickStatus();
      if (!recover() || quick.operation !== operation || operation !== this.operation) return;
      const observed = quick.raw;
      const issue = observed && gatewayIssue(observed)?.code;
      if (observed?.state === 'serving' && observed.ours === true && issue !== 'port-in-use') {
        this.recovery = undefined;
        this.misses = 0;
        if (++this.healthyChecks >= 2) this.resetRecovery();
        const now = clock();
        if (observed.ok === true && observed.managed !== false && observed.configured === true &&
            typeof gatewayToken(observed)?.readable === 'boolean' && gatewayTokenDue(observed) && now >= this.renewAt) {
          // A failed Windows sign-in leaves a still-valid token in use. Retry periodically while the app is running.
          this.renewAt = now + 15 * 60_000;
          const cli = this.cli;
          await this.exclusive(() => cli(['refresh-token', '--restart'])).catch(() => undefined);
        }
        return;
      }
      this.healthyChecks = 0;
      if (observed?.ok !== true || observed.managed === false || observed.configured !== true ||
          observed.state === 'serving' || issue === 'port-in-use' || issue === 'config-invalid' || issue === 'models-invalid') {
        this.misses = 0;
        this.recovery = undefined;
        return;
      }
      if (++this.misses < 2) return;
      const now = clock();
      if (now < this.retryAt) {
        this.recovery ??= { state: 'backoff', reason: 'start', retryAt: this.retryAt };
        return;
      }
      const startedAt = typeof observed.started_at === 'string' ? Date.parse(observed.started_at) : NaN;
      if (observed.state === 'starting' && now - startedAt < startupGraceMs) return;
      await this.exclusive(async () => {
        this.recovery = { state: 'restarting' };
        const failure = await this.prepare({ restart: observed.ours === true, recovery: recover, observed }).catch(() => 'start' as const);
        this.retryAt = clock() + Math.min(300_000, 10_000 * 2 ** this.recoveryAttempts++);
        this.recovery = failure ? { state: 'backoff', reason: failure, retryAt: this.retryAt } : undefined;
      });
    } finally { this.checkingRecovery = false; }
  }

  startOnLaunch(refreshMissing = true) {
    return this.exclusive(() => this.prepare({ refreshMissing, onLaunch: true }));
  }

  prepareConnection() {
    return this.exclusive(async () => { this.resetRecovery(); await this.prepare(); return this.status(); });
  }

  restart() {
    return this.exclusive(async () => { this.resetRecovery(); await this.prepare({ restart: true }); return this.status(); });
  }

  stop() {
    return this.exclusive(async () => {
      const current = await this.status();
      if (!current.ours) throw new HttpError(409, 'llm-gateway-not-ours');
      await this.run(['stop']);
      this.resetRecovery();
      this.stoppedByOwner = true;
      return this.status();
    });
  }

  test(selected = false) {
    return this.exclusive(async () => {
      if (selected) {
        this.resetRecovery();
        await this.prepare();
        const status = await this.status();
        if (status.managed && (status.state !== 'serving' || status.issue)) return { passed: false, status };
      }
      const result = await this.run(['test']).catch((error: unknown) => {
        if (error instanceof HttpError && error.detail.code === 'llm-gateway-action-failed') return { ok: false };
        throw error;
      });
      return { passed: result.ok === true, status: await this.status() };
    });
  }

  refresh() {
    return this.exclusive(async () => {
      this.resetRecovery();
      if (this.installed() && this.cli) await this.importIfNeeded((await this.cli(['status'])).json);
      const result = this.installed() && this.cli ? await this.cli(['refresh-token', '--force', '--restart']) : undefined;
      if (!result) throw new HttpError(409, 'llm-gateway-not-installed');
      const code = typeof result.json?.code === 'string' ? result.json.code : 'script_failed';
      return { renewed: result.json?.ok === true, code: gatewayRefreshError(code) ?? (['renewed', 'unchanged', 'not_due'].includes(code) ? code : 'script_failed'),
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
      const current = await this.status();
      if (!current.managed && current.installed) throw new HttpError(409, 'llm-gateway-not-managed');
      await this.run(['set', '--upstream', url, '--models', models.join(',')]);
      if (current.ours && current.tokenPresent && !current.tokenExpired) await this.run(['restart', '--wait', '10']);
      return this.status();
    });
  }

  /** Open the rule before listening on LAN. Return to loopback before requesting the rule's removal. */
  setLan(on: boolean, policy: FirewallRemovalPolicy = 'prompt', onFirewallRemoval?: FirewallRemovalReport) {
    return this.exclusive(async () => {
      const current = await this.status();
      if (!current.installed || !this.home) throw new HttpError(409, 'llm-gateway-not-installed');
      if (!current.managed) throw new HttpError(409, 'llm-gateway-not-managed');
      const helper = this.options.helper ?? atRepo(firewallHelperScript);
      let outcome: LanOutcome = 'ok';
      if (on) {
        if (!current.allowLan || current.firewallRule !== 'present') {
          outcome = await changeFirewallRule('add', current.port, helper, this.options.firewall, policy !== 'silent-setup');
        }
        if (outcome !== 'ok') return { outcome, status: current };
      }
      if (current.allowLan || on || gatewayRuleExists(current.firewallRule)) await rememberLanUse(this.home);
      if (current.allowLan !== on) {
        await this.run(['set', '--allow-lan', on ? 'on' : 'off']);
        if (current.ours && current.state !== 'stopped') await this.run(['restart']);
      }
      const removal = on ? undefined : await removeGatewayFirewallRule(current.firewallRule, current.port, helper, policy,
        this.options.firewall, onFirewallRemoval);
      if (removal === 'declined' || removal === 'failed') outcome = removal;
      this.firewallCache = undefined;
      return { outcome, ...(removal && { removal }), status: await this.status() };
    });
  }

  /** Copies the local key to this computer's clipboard. The key is never part of the response. */
  async copyKey() {
    if (!this.installed() || !this.home) throw new HttpError(409, 'llm-gateway-not-installed');
    if (!(await this.status()).allowLan) throw new HttpError(409, 'llm-gateway-key-missing');
    const found = await findBuiltinGateway(this.home);
    const key = found?.keyFile && await readGatewayKey(found.keyFile, masterKeyName).catch(() => undefined);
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
