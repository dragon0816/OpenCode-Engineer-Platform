import { win32 } from 'node:path';
import { redactFields } from '../../../../scripts/phase0/probe-redaction.ts';
import { helperEnvironment, type HelperStatus } from './external-cli.ts';
import { isFile, ownerHome, prependPath, runHelperProcess, userNodeFolders, windowsPowerShell } from './external-direct.ts';
import type { Provider } from './external-ledger.ts';
import { blockedExternalText } from './external-sources.ts';

// The official Windows installation command in https://cursor.com/docs/cli/installation.
const cursorInstallerUrl = 'https://cursor.com/install?win32=true';
const timeoutMs = 180_000;

export const canInstallHelper = (provider: unknown): provider is 'cursor_agent' | 'gemini_cli' =>
  provider === 'cursor_agent' || provider === 'gemini_cli';
export type InstallableHelper = Extract<Provider, 'cursor_agent' | 'gemini_cli'>;
export type InstallStage = 'checking' | 'installing' | 'working';
type InstallFailure = { issue: 'node-missing' | 'npm-missing' | 'timeout' | 'failed'; output?: string };
export type HelperInstallResult = { status: HelperStatus } | InstallFailure | { issue: 'not-found' | 'busy' | 'unavailable'; output?: string };
export type HelperInstaller = (provider: InstallableHelper, signal: AbortSignal, redact: (text: string) => string,
  working: () => void) => Promise<InstallFailure | { output?: string }>;

function findUserNpm(owner: NodeJS.ProcessEnv) {
  const folders = userNodeFolders(owner);
  for (const folder of folders) {
    for (const name of ['npm.cmd', 'npm.exe', 'npm.ps1']) {
      const file = win32.join(folder, name);
      if (isFile(file)) return { file, folder };
    }
  }
  return { issue: folders.length ? 'npm-missing' : 'node-missing' } as const;
}

const sensitiveVariable = /(?:key|token|secret|pass(?:word|phrase|wd)?|credential|authorization|cookie)(?:_|$)/i;
const sensitiveOutput = /(?:\b(?:authorization|set-cookie|cookie)\s*:|\bbearer\s+\S|(?:api[-_ ]?key|(?:auth[-_]?)?token|secret|pass(?:word|phrase|wd)?)\s*[:=]\s*\S|\b(?:npm_[a-z\d]{20,}|AIza[a-z\d_-]{30,})\b|https?:\/\/[^/\s@]+@)/i;

function failureTail(stdout: string, stderr: string | undefined, environment: Record<string, string>, redact: (text: string) => string) {
  const strip = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[^\P{Cc}\r\n\t]/gu, '');
  const text = strip(stdout + '\n' + (stderr ?? ''));
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) return '[redacted]';
  const secret = redactFields(Object.keys(environment).filter((name) => sensitiveVariable.test(name)).map((name) => environment[name]));
  return text.split(/\r?\n|\r/).map((line) => line.trim()).filter(Boolean).slice(-6).map((line) => {
    if (blockedExternalText.test(line) || sensitiveOutput.test(line)) return '[redacted]';
    return secret(redact(line)).slice(0, 300).toWellFormed();
  }).join('\n');
}

export function externalHelperInstaller(owner: NodeJS.ProcessEnv = process.env, run = runHelperProcess): HelperInstaller {
  return async (provider, signal, redact, working) => {
    const environment = helperEnvironment(provider, owner, 'probe');
    let file: string;
    let args: string[];
    if (provider === 'cursor_agent') {
      file = windowsPowerShell(owner);
      args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm '${cursorInstallerUrl}' | iex`];
    } else {
      const npm = findUserNpm(owner);
      if ('issue' in npm) return { issue: npm.issue };
      file = npm.file;
      args = ['install', '-g', '@google/gemini-cli'];
      prependPath(environment, npm.folder);
    }
    let reported = false;
    try {
      const receipt = await run({ file, args, cwd: ownerHome(owner), environment, signal, timeoutMs, job: true, onOutput: () => {
        if (reported) return;
        reported = true;
        working();
      } });
      const output = failureTail(receipt.stdout, receipt.stderr, environment, redact);
      if (receipt.exit === 0 && !receipt.reason && !receipt.orphans) return { output };
      const issue = receipt.exit === null && !receipt.reason && !receipt.orphans ? 'timeout' : 'failed';
      return { issue, ...(output && { output }) };
    } catch { return { issue: 'failed' }; }
  };
}
