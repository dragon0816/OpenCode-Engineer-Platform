// LAN access for the built-in gateway (DECISIONS 2026-11-30 "Optional LAN access for the built-in gateway").
// One inbound rule for the gateway's TCP port, Domain and Private profiles only, local subnet only. Adding or
// removing it needs administrator rights, so a non-elevated PowerShell starts the helper script with
// `Start-Process -Verb RunAs` for that single step; Windows shows its own UAC prompt. Declining keeps loopback.
// Tests pass a fake runner: nothing here runs netsh or New-NetFirewallRule by itself.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const firewallRuleName = 'OEP-LLM-Gateway-LAN';
export const firewallHelperScript = 'scripts/windows/Set-OEPGatewayFirewall.ps1';
export const lanHistoryFile = 'lan-used';
export const rememberLanUse = (home: string) => writeFile(join(home, lanHistoryFile), '', { flag: 'wx' }).catch(() => {});
export const gatewayRuleExists = (rule: FirewallRuleState) => rule === 'present' || rule === 'disabled';
export const powerShellSwitches = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'] as const;
/** Windows ERROR_CANCELLED: the owner declined the UAC prompt. */
export const elevationDeclined = 1223;

export type LanAction = 'add' | 'remove';
export type LanOutcome = 'ok' | 'declined' | 'failed';
export type FirewallRemoval = 'removed' | 'declined' | 'failed' | 'skipped' | 'not-needed';
export type FirewallRemovalPolicy = 'prompt' | 'silent-setup' | 'defer-to-settings';
export type FirewallRemovalReport = (removal: FirewallRemoval, reason?: string) => void;
export const firewallRuleStates = ['present', 'disabled', 'absent', 'unknown'] as const;
export type FirewallRuleState = typeof firewallRuleStates[number];
export type CommandResult = { code: number | null; stdout: string; failure?: 'spawn-failed' | 'timeout' };
export type CommandRunner = (argv: string[]) => Promise<CommandResult>;

export function powerShellPath(env: NodeJS.ProcessEnv = process.env) {
  return env.SystemRoot ? join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
}

const literal = (value: string) => "'" + value.replace(/'/g, "''") + "'";

function checkPort(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Gateway port is invalid');
}

/** The argument string the elevated PowerShell receives: the helper script and its two validated parameters. */
export function firewallHelperArguments(action: LanAction, port: number, helper: string) {
  checkPort(port);
  if (/["\u0000-\u001f]/.test(helper)) throw new Error('Helper path is invalid');
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', '"' + helper + '"', '-Action', action === 'add' ? 'Add' : 'Remove',
    '-Port', String(port)].join(' ');
}

/**
 * The non-elevated command that asks Windows to run the helper as administrator and returns its exit code.
 * A declined UAC prompt surfaces as ERROR_CANCELLED (1223) somewhere in the exception chain.
 */
export function firewallElevationCommand(action: LanAction, port: number, helper: string, powershell = powerShellPath()) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $process = Start-Process -FilePath ${literal(powershell)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden ` +
      `-ArgumentList ${literal(firewallHelperArguments(action, port, helper))}`,
    '} catch {',
    '  $failure = $_.Exception',
    `  while ($failure) { if ($failure.NativeErrorCode -eq ${elevationDeclined}) { exit ${elevationDeclined} }; ` +
      'if ($failure.NativeErrorCode -gt 0 -and $failure.NativeErrorCode -le 65535) { exit (10000 + $failure.NativeErrorCode) }; $failure = $failure.InnerException }',
    '  exit 5',
    '}',
    'exit $process.ExitCode',
  ].join('\n');
  return [powershell, ...powerShellSwitches, '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

/** A read-only query; no elevation is needed to list firewall rules. */
export function firewallQueryCommand(powershell = powerShellPath()) {
  return [powershell, ...powerShellSwitches, '-Command',
    `try { $rules = Get-NetFirewallRule -PolicyStore ActiveStore -ErrorAction Stop | Where-Object { $_.Name -eq ${literal(firewallRuleName)} }; if ($rules | Where-Object { $_.Enabled -eq 'True' }) { 'present' } elseif ($rules) { 'disabled' } else { 'absent' }; exit 0 } catch {}; ` +
    "try { $rules = (New-Object -ComObject HNetCfg.FwPolicy2 -ErrorAction Stop).Rules | Where-Object { $_.Name -eq 'OEP LLM Gateway (local network)' }; if ($rules | Where-Object Enabled) { 'present' } elseif ($rules) { 'disabled' } else { 'absent' } } catch { exit 1 }"];
}

export function lanOutcome(code: number | null): LanOutcome {
  return code === 0 ? 'ok' : code === elevationDeclined ? 'declined' : 'failed';
}

export async function changeFirewallRule(action: LanAction, port: number, helper: string, run: CommandRunner = runCommand,
  elevate = true) {
  try {
    checkPort(port);
    const command = elevate ? firewallElevationCommand(action, port, helper)
      : [powerShellPath(), '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', helper, '-Action', action === 'add' ? 'Add' : 'Remove', '-Port', String(port)];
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
    const child = spawn(argv[0], argv.slice(1), { windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'] });
    let stdout = '';
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    child.stdout!.setEncoding('utf8').on('data', chunk => { if (stdout.length < 1_000_000) stdout += chunk; });
    if (input !== undefined) child.stdin!.end(input);
    child.once('error', () => { clearTimeout(deadline); resolve({ code: null, stdout: '', failure: 'spawn-failed' }); });
    child.once('close', code => { clearTimeout(deadline); resolve({ code, stdout, ...(timedOut && { failure: 'timeout' }) }); });
  });
}
