import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactFields } from '../../../../scripts/phase0/probe-redaction.ts';
import { helperEnvironment, type HelperStatus } from './external-cli.ts';
import { environmentValue, isFile, ownerHome, prependPath, runHelperProcess, userNodeFolders, windowsPowerShell } from './external-direct.ts';
import type { Provider } from './external-ledger.ts';
import { blockedExternalText } from './external-sources.ts';
import { copilotPackage } from './external-copilot.ts';
import { sensitiveVariable } from './sensitive-names.ts';

// The official Windows installation commands: https://cursor.com/docs/cli/installation and
// https://code.claude.com/docs/en/setup (native installer, per user, no administrator rights).
const cursorInstallerUrl = 'https://cursor.com/install?win32=true';
const claudeInstallerUrl = 'https://claude.ai/install.ps1';
const codexScript = fileURLToPath(new URL('../../../../scripts/windows/install-codex.ps1', import.meta.url));
const timeoutMs = 180_000;

export type InstallableHelper = Exclude<Provider, 'antigravity_cli'>;
// Antigravity uses Google's standalone installer, linked from Settings.
export const canInstallHelper = (provider: unknown): provider is InstallableHelper =>
  provider === 'codex_cli' || provider === 'claude_code' || provider === 'cursor_agent' || provider === 'gemini_cli' || provider === 'copilot_cli';
export type InstallStage = 'checking' | 'installing' | 'working';
// Why an installation failed, read from the installer's output: no connection to the download site, a company policy or
// registry that refused it, a folder the installer could not write, or something else.
export type InstallIssue = 'node-missing' | 'npm-missing' | 'timeout' | 'network' | 'blocked' | 'permission' | 'failed';
type InstallFailure = { issue: InstallIssue; output?: string };
export type HelperInstallResult = { status: HelperStatus } | InstallFailure | { issue: 'not-found' | 'busy' | 'unavailable'; output?: string };
export type HelperInstaller = (provider: InstallableHelper, signal: AbortSignal, redact: (text: string) => string,
  working: () => void) => Promise<InstallFailure | { output?: string }>;

const npmPackages: Partial<Record<Provider, string>> = {
  codex_cli: '@openai/codex', claude_code: '@anthropic-ai/claude-code', gemini_cli: '@google/gemini-cli',
  // GitHub's official package, at the version OEP was checked with (https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli).
  copilot_cli: copilotPackage,
};

// Where install-codex.ps1 puts codex.exe. Helper discovery searches it (external-direct.ts).
export function codexInstallFolder(owner: NodeJS.ProcessEnv) {
  const local = environmentValue(owner, 'LOCALAPPDATA');
  return local && win32.isAbsolute(local) ? win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin') : undefined;
}

function findUserNpm(owner: NodeJS.ProcessEnv) {
  const folders = userNodeFolders(owner);
  for (const folder of folders) {
    for (const name of ['npm.cmd', 'npm.exe', 'npm.ps1']) {
      const file = win32.join(folder, name);
      if (isFile(file)) return { file, folder, issue: undefined };
    }
  }
  return { issue: folders.length ? 'npm-missing' as const : 'node-missing' as const, file: undefined, folder: undefined };
}

const sensitiveOutput = /(?:\b(?:authorization|set-cookie|cookie)\s*:|\bbearer\s+\S|(?:api[-_ ]?key|(?:auth[-_]?)?token|secret|pass(?:word|phrase|wd)?)\s*[:=]\s*\S|\b(?:npm_[a-z\d]{20,}|AIza[a-z\d_-]{30,})\b|https?:\/\/[^/\s@]+@)/i;
const strip = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[^\P{Cc}\r\n\t]/gu, '');

// Common messages of npm, PowerShell and Windows for each reason. The first match in this order wins.
const failureReasons: [InstallIssue, RegExp][] = [
  ['network', /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|SELF_SIGNED_CERT_IN_CHAIN|CERT_HAS_EXPIRED)\b|getaddrinfo|remote name could not be resolved|unable to connect to the remote server|no such host is known|network is unreachable|could not establish trust relationship|underlying connection was closed|operation has timed out|fetch failed|request to \S+ failed/i],
  ['blocked', /\bE40[13]\b|\b40[37] (?:Forbidden|Proxy Authentication Required)\b|blocked by (?:group policy|your (?:system )?administrator)|AppLocker|software restriction polic|running scripts is disabled|is not digitally signed|execution polic|ConstrainedLanguage|This program is blocked/i],
  ['permission', /\b(?:EPERM|EACCES)\b|access (?:to the path .{1,200} )?is denied|permission denied/i],
];

export function installFailureReason(stdout: string, stderr = ''): InstallIssue {
  const text = strip(stdout + '\n' + stderr);
  return failureReasons.find(([, pattern]) => pattern.test(text))?.[0] ?? 'failed';
}

function failureTail(stdout: string, stderr: string | undefined, environment: Record<string, string>, redact: (text: string) => string) {
  const text = strip(stdout + '\n' + (stderr ?? ''));
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) return '[redacted]';
  const secret = redactFields(Object.keys(environment).filter((name) => sensitiveVariable.test(name)).map((name) => environment[name]));
  return text.split(/\r?\n|\r/).map((line) => line.trim()).filter(Boolean).slice(-6).map((line) => {
    if (blockedExternalText.test(line) || sensitiveOutput.test(line)) return '[redacted]';
    return secret(redact(line)).slice(0, 300).toWellFormed();
  }).join('\n');
}

type Step = { file: string; args: string[]; node?: string; installed?: () => boolean };

// The installation steps in the order they are tried. A later step runs only when the earlier one failed.
function installSteps(provider: InstallableHelper, owner: NodeJS.ProcessEnv): Step[] | { issue: 'node-missing' | 'npm-missing' } {
  const powershell = (command: string) => ({ file: windowsPowerShell(owner), args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command] });
  const npm = findUserNpm(owner);
  const npmStep = (): Step[] => npm.issue ? [] : [{ file: npm.file, args: ['install', '-g', npmPackages[provider]!], node: npm.folder }];
  if (provider === 'cursor_agent') return [powershell(`irm '${cursorInstallerUrl}' | iex`)];
  if (provider === 'gemini_cli' || provider === 'copilot_cli') return npm.issue ? { issue: npm.issue } : npmStep();
  if (provider === 'claude_code') {
    // The native installer prints success even when its own setup step failed, so the installed program is checked too.
    const profile = environmentValue(owner, 'USERPROFILE');
    const claude = profile && win32.isAbsolute(profile) ? win32.join(profile, '.local', 'bin', 'claude.exe') : '';
    return [{ ...powershell(`irm '${claudeInstallerUrl}' | iex`), installed: () => Boolean(claude) && isFile(claude) },
      ...npmStep()];
  }
  // Codex: npm when the computer has it, otherwise the official Windows build from GitHub. OEP ships no npm.
  const folder = codexInstallFolder(owner);
  return [...npmStep(), ...(folder ? [{ file: windowsPowerShell(owner),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', codexScript, '-Destination', folder] }] : [])];
}

export function externalHelperInstaller(owner: NodeJS.ProcessEnv = process.env, run = runHelperProcess): HelperInstaller {
  return async (provider, signal, redact, working) => {
    const steps = installSteps(provider, owner);
    if (!Array.isArray(steps)) return { issue: steps.issue };
    let reported = false;
    let failure: InstallFailure = { issue: 'failed' };
    for (const step of steps) {
      signal.throwIfAborted();
      const environment = helperEnvironment(provider, owner, 'probe');
      if (step.node) prependPath(environment, step.node);
      try {
        const receipt = await run({ file: step.file, args: step.args, cwd: ownerHome(owner), environment, signal, timeoutMs, job: true,
          onOutput: () => {
            if (reported) return;
            reported = true;
            working();
          } });
        const output = failureTail(receipt.stdout, receipt.stderr, environment, redact);
        if (receipt.exit === 0 && !receipt.reason && !receipt.orphans && (step.installed?.() ?? true)) return { output };
        const issue = receipt.exit === null && !receipt.reason && !receipt.orphans ? 'timeout' :
          installFailureReason(receipt.stdout, receipt.stderr);
        failure = { issue, ...(output && { output }) };
        if (issue === 'timeout') break;
      } catch {
        if (signal.aborted) throw signal.reason;
        failure = { issue: 'failed' };
      }
    }
    return failure;
  };
}
