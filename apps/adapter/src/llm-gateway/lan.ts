// LAN access for the built-in gateway (DECISIONS 2026-11-30 "Optional LAN access for the built-in gateway").
// One inbound rule for the gateway's TCP port, Domain and Private profiles only, local subnet only. Adding or
// removing it needs administrator rights, so a non-elevated PowerShell starts the helper script with
// `Start-Process -Verb RunAs` for that single step; Windows shows its own UAC prompt. Declining keeps loopback.
// Tests pass a fake runner: nothing here runs netsh or New-NetFirewallRule by itself.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isWindowsSecurityBlock, securityBlockReason } from '../../../../packages/contracts/src/windows-security-block.ts';
import { atRepo } from '../../../launcher/src/paths.ts';

export const firewallRuleName = 'OEP-LLM-Gateway-LAN';
export const firewallHelperScript = 'scripts/windows/Set-OEPGatewayFirewall.ps1';
export const lanHistoryFile = 'lan-used';
export const rememberLanUse = (home: string) => writeFile(join(home, lanHistoryFile), '', { flag: 'wx' }).catch(() => {});
export const gatewayRuleExists = (rule: FirewallRuleState) => rule === 'present' || rule === 'disabled';
export const powerShellSwitches = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned'] as const;
/** Windows ERROR_CANCELLED: the owner declined the UAC prompt. */
export const elevationDeclined = 1223;

export type LanAction = 'add' | 'remove';
export type LanOutcome = 'ok' | 'declined' | 'failed';
export type FirewallRemoval = 'removed' | 'declined' | 'failed' | 'skipped' | 'not-needed';
export type FirewallRemovalPolicy = 'prompt' | 'silent-setup' | 'defer-to-settings';
export type FirewallRemovalReport = (removal: FirewallRemoval, reason?: string) => void;
export const firewallRuleStates = ['present', 'disabled', 'absent', 'unknown'] as const;
export type FirewallRuleState = typeof firewallRuleStates[number];
export type CommandResult = { code: number | null; stdout: string; failure?: 'spawn-failed' | 'timeout' | typeof securityBlockReason };
export type CommandRunner = (argv: string[]) => Promise<CommandResult>;

export function powerShellPath(env: NodeJS.ProcessEnv = process.env) {
  return env.SystemRoot ? join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
}

function checkPort(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Gateway port is invalid');
}

function firewallArguments(action: LanAction, port: number) {
  checkPort(port);
  return ['-Action', action === 'add' ? 'Add' : 'Remove', '-Port', String(port)];
}

/** The installed script asks Windows to elevate just this action. */
export function firewallElevationCommand(action: LanAction, port: number, helper: string, powershell = powerShellPath()) {
  if (/["\u0000-\u001f]/.test(helper)) throw new Error('Helper path is invalid');
  return [powershell, ...powerShellSwitches, '-File', helper, ...firewallArguments(action, port), '-RequestElevation'];
}

/** A read-only query; no elevation is needed to list firewall rules. */
export function firewallQueryCommand(powershell = powerShellPath(), helper = atRepo(firewallHelperScript)) {
  return [powershell, ...powerShellSwitches, '-File', helper, '-Action', 'Query'];
}

export function lanOutcome(code: number | null): LanOutcome {
  return code === 0 ? 'ok' : code === elevationDeclined ? 'declined' : 'failed';
}

export async function changeFirewallRule(action: LanAction, port: number, helper: string, run: CommandRunner = runCommand,
  elevate = true) {
  try {
    checkPort(port);
    const command = elevate ? firewallElevationCommand(action, port, helper)
      : [powerShellPath(), ...powerShellSwitches, '-File', helper, ...firewallArguments(action, port)];
    return lanOutcome((await run(command)).code);
  }
  catch { return 'failed' as const; }
}

export async function firewallRuleState(run: CommandRunner = runCommand): Promise<FirewallRuleState> {
  try {
    const { code, stdout } = await run(firewallQueryCommand());
    return (code === 0 ? firewallRuleStates.find(state => state === stdout.trim()) : undefined) ?? 'unknown';
  } catch { return 'unknown'; }
}

export async function removeGatewayFirewallRule(rule: FirewallRuleState, port: number, helper: string, policy: FirewallRemovalPolicy,
  run: CommandRunner = runCommand, report?: FirewallRemovalReport): Promise<FirewallRemoval> {
  const finish = (outcome: FirewallRemoval, reason?: string) => { report?.(outcome, reason); return outcome; };
  if (rule === 'absent') return finish('not-needed', 'rule-absent');
  if (rule === 'unknown') return finish('failed', 'rule-query-unavailable');
  if (policy !== 'prompt') return finish('skipped', policy);
  let result: CommandResult;
  try { result = await run(firewallElevationCommand('remove', port, helper)); }
  catch { return finish('failed', 'command-unavailable'); }
  const { code, failure } = result;
  if (code === elevationDeclined) return finish('declined', 'uac-cancelled');
  if (code !== 0) {
    const reason = failure ?? (code === null ? 'command-unavailable' : code === 2 ? 'helper-query-failed' : code === 3 ? 'helper-remove-failed'
      : code === 5 ? 'elevation-launch-failed' : code > 10000 && code <= 75535 ? 'elevation-error-' + (code - 10000) : 'helper-exit-' + code);
    return finish('failed', reason);
  }
  const after = await firewallRuleState(run);
  return after === 'absent' ? finish('removed') : finish('failed', after === 'unknown' ? 'verification-query-unavailable' : 'rule-still-present');
}

export const querySetupFirewall: CommandRunner = argv => runCommand(argv, 5_000);

/** Runs a command without a window, keeping only its standard output (never relayed to logs). */
export function runCommand(argv: string[], timeout = 180_000, input?: string): Promise<CommandResult> {
  return new Promise(resolve => {
    const child = spawn(argv[0], argv.slice(1), { windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stderr!.setEncoding('utf8').on('data', chunk => { if (stderr.length < 8192) stderr += chunk.slice(0, 8192 - stderr.length); });
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    child.stdout!.setEncoding('utf8').on('data', chunk => { if (stdout.length < 1_000_000) stdout += chunk; });
    if (input !== undefined) child.stdin!.end(input);
    child.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(deadline);
      resolve({ code: null, stdout: '', failure: isWindowsSecurityBlock(error.message, error.errno) ? securityBlockReason : 'spawn-failed' });
    });
    child.once('close', code => {
      clearTimeout(deadline);
      const launchStatus = argv.includes('-RequestElevation') && code !== null && code > 10000 && code <= 75535
        ? code - 10000 : undefined;
      const failure = timedOut ? 'timeout' : code !== 0 && isWindowsSecurityBlock(stderr, launchStatus) ? securityBlockReason : undefined;
      resolve({ code, stdout, ...(failure && { failure }) });
    });
  });
}
