import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, isAbsolute, join, relative, win32 } from 'node:path';
import { windowsArgument } from '../../../../packages/contracts/src/windows-command-line.ts';
import { DelegationError } from './delegation-ledger.ts';
import { cliVersion, geminiReadFolders, helperEnvironment, helperOutputLimit, type HelperAuthAction } from './external-cli.ts';
import { stageGeminiPolicy } from './external-gemini-policy.ts';
import { geminiCopyReset, geminiKeyFormat, geminiKeyName, redactGeminiReceipt, stageGeminiKeyAuth } from './external-gemini-auth.ts';
import type { CredentialEnvironment } from './custom-mcp-credentials.ts';
import { helperFailure } from './external-failure.ts';
import type { CliReceipt, ExternalLauncher, HelperCli, HelperProcessStarted } from './external-executor.ts';
import { processCreated } from './process-identity.ts';
import type { Provider } from './external-ledger.ts';
import { loginOutput, type LoginRelay } from './external-login.ts';
import type { WriterJob } from './project-writer-jobs.ts';
import { jobHelper, jobHelperFailed, jobHelperNow, type JobHelper } from './windows-job-helper.ts';
import { stageClaudeHelpProfile } from '../help/claude-profile.ts';
import { cursorHelpCommands } from '../help/cursor-profile.ts';
import { antigravityExchange, antigravityProfile, cleanRetiredAntigravityProfiles, resetAntigravityProfile } from './external-antigravity.ts';
import { cleanRetiredCopilotProfiles, copilotProfile, copilotSignIn, resetCopilotProfile } from './external-copilot.ts';
import { codexModelDialogue } from './helper-models.ts';

// The longest bounded helper run a caller may ask for. Chat turns and delegations ask for none.
const helperRunMaxMs = 1_800_000;

// External helpers run directly under the owner's Windows account, like the owner running the CLI in a terminal
// (DECISIONS 2026-11-30). OEP finds the CLI, starts it as a normal child process and supervises it: one operation at a
// time per helper check, deadlines, an output limit, and a Windows Job that only ends every process the CLI started.

// The owner can name the executable when it is not in a usual place.
export const configuredPathVariable: Record<Provider, string> = {
  claude_code: 'OEP_CLAUDE_CODE_PATH', codex_cli: 'OEP_CODEX_CLI_PATH', cursor_agent: 'OEP_CURSOR_AGENT_PATH', gemini_cli: 'OEP_GEMINI_CLI_PATH',
  antigravity_cli: 'OEP_ANTIGRAVITY_CLI_PATH', copilot_cli: 'OEP_COPILOT_CLI_PATH',
};
const commandNames: Record<Provider, string[]> = {
  claude_code: ['claude'], codex_cli: ['codex'], cursor_agent: ['cursor-agent', 'agent'], gemini_cli: ['gemini'],
  antigravity_cli: ['agy'], copilot_cli: ['copilot'],
};
const runnable = /\.(?:exe|cmd|bat|com|ps1)$/i;
const extensions = ['.com', '.exe', '.bat', '.cmd', '.ps1'];
const probeDeadline = 20_000;
const loginDeadline = 170_000;

// Windows environment names are case-insensitive.
export function environmentValue(environment: NodeJS.ProcessEnv, name: string) {
  if (environment[name] !== undefined) return environment[name];
  const upper = name.toUpperCase();
  const key = Object.keys(environment).find((key) => key.toUpperCase() === upper);
  return key === undefined ? undefined : environment[key];
}

export const isFile = (path: string) => {
  try { return statSync(path).isFile(); }
  catch { return false; }
};

function windowsDirectory(root: string | undefined, ...parts: string[]) {
  return root && win32.isAbsolute(root) ? [win32.join(root, ...parts)] : [];
}

export function pathFolders(environment: NodeJS.ProcessEnv) {
  return (environmentValue(environment, 'PATH') ?? '').split(';')
    .map((folder) => folder.trim().replace(/^"(.*)"$/, '$1')).filter(win32.isAbsolute);
}

export function nodeManagerFolders(environment: NodeJS.ProcessEnv) {
  const local = environmentValue(environment, 'LOCALAPPDATA');
  const roots = new Set([...windowsDirectory(environmentValue(environment, 'NVM_HOME')),
    ...windowsDirectory(environmentValue(environment, 'APPDATA'), 'nvm')]);
  const versions = (root: string) => {
    try {
      return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && /^v\d+\.\d+\.\d+$/i.test(entry.name))
        .map(({ name }) => name).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((name) => win32.join(root, name));
    } catch { return []; }
  };
  return [...windowsDirectory(environmentValue(environment, 'NVM_SYMLINK')), ...[...roots].flatMap((root) => [root, ...versions(root)]),
    ...windowsDirectory(environmentValue(environment, 'VOLTA_HOME'), 'bin'), ...windowsDirectory(local, 'Volta', 'bin')];
}

export function userNodeFolders(environment: NodeJS.ProcessEnv) {
  const programs = ['ProgramFiles', 'ProgramFiles(x86)'].flatMap((name) => windowsDirectory(environmentValue(environment, name), 'nodejs'));
  return [...new Set([...pathFolders(environment), ...programs, ...nodeManagerFolders(environment)])]
    .filter((folder) => isFile(win32.join(folder, 'node.exe')));
}

export function prependPath(environment: Record<string, string>, folder: string) {
  const path = Object.keys(environment).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  environment[path] = [folder, environment[path]].filter(Boolean).join(';');
}

function cursorVersionEnvironment(owner: NodeJS.ProcessEnv) {
  // A generic agent on PATH has not been identified yet, so only give it the environment needed for a version check.
  const environment: Record<string, string> = { NO_OPEN_BROWSER: '1' };
  for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
    'ProgramFiles', 'TEMP', 'TMP']) {
    const value = environmentValue(owner, name);
    if (value !== undefined) environment[name] = value;
  }
  return environment;
}

// Where the providers' own Windows installers put the CLI.
function knownLocations(provider: Provider, environment: NodeJS.ProcessEnv) {
  const home = environmentValue(environment, 'USERPROFILE');
  const roaming = environmentValue(environment, 'APPDATA');
  const local = environmentValue(environment, 'LOCALAPPDATA');
  const at = windowsDirectory;
  const launchers = (folders: string[], names: string[]) => folders.flatMap((folder) =>
    names.flatMap((name) => ['.cmd', '.ps1', '.exe'].map((extension) => win32.join(folder, name + extension))));
  const npm = at(roaming, 'npm');
  if (provider === 'claude_code') return [...at(home, '.local', 'bin', 'claude.exe'), ...launchers(npm, ['claude'])];
  // install-codex.ps1 (OEP's install for computers without npm) uses the Programs folder.
  if (provider === 'codex_cli') {
    return [...launchers(npm, ['codex']), ...at(home, '.local', 'bin', 'codex.exe'), ...at(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')];
  }
  if (provider === 'cursor_agent') {
    return [...launchers(at(local, 'cursor-agent'), commandNames.cursor_agent),
      ...at(home, '.local', 'bin', 'cursor-agent.exe')];
  }
  if (provider === 'antigravity_cli') return at(local, 'agy', 'bin', 'agy.exe');
  // The npm package's own Windows program first: started directly, a long run line does not pass through cmd.exe. Then
  // the npm and WinGet launchers.
  if (provider === 'copilot_cli') {
    const program = ['@github', 'copilot-win32-x64', 'copilot.exe'];
    return [...npm.flatMap(folder => [win32.join(folder, 'node_modules', '@github', 'copilot', 'node_modules', ...program),
      win32.join(folder, 'node_modules', ...program)]), ...launchers(npm, ['copilot']),
    ...at(local, 'Microsoft', 'WinGet', 'Links', 'copilot.exe')];
  }
  return launchers([...npm, ...nodeManagerFolders(environment), ...at(local, 'pnpm')], ['gemini']);
}

// Finds the CLI the way the owner's terminal would: the configured path, then the known install locations, then PATH.
// With search off only the configured path counts, so tests never pick up a CLI installed on the test computer.
export async function findHelperCli(provider: Provider, environment: NodeJS.ProcessEnv, search = true,
  signal = AbortSignal.timeout(probeDeadline)) {
  signal.throwIfAborted();
  const configured = environmentValue(environment, configuredPathVariable[provider])?.trim().replace(/^"(.*)"$/, '$1');
  if (configured && isAbsolute(configured) && runnable.test(configured) && isFile(configured)) return configured;
  if (!search) return;
  for (const path of knownLocations(provider, environment)) if (isFile(path)) return path;
  const pathExtensions = environmentValue(environment, 'PATHEXT')?.split(';')
    .map((value) => value.trim().toLowerCase()).filter((value) => extensions.includes(value));
  const suffixes = new Set([...(pathExtensions ?? extensions), '.ps1']);
  for (const directory of pathFolders(environment)) {
    for (const name of commandNames[provider]) {
      for (const extension of suffixes) {
        const path = win32.join(directory, name + extension);
        if (!isFile(path)) continue;
        if (name !== 'agent' || win32.dirname(path).split(/[\\/]/).some((part) => /^(?:\.?cursor|cursor-agent)$/i.test(part))) return path;
        const receipt = await runHelperProcess({ file: path, args: ['--version'], cwd: ownerHome(environment),
          environment: cursorVersionEnvironment(environment), signal, timeoutMs: 5_000 });
        signal.throwIfAborted();
        if (receipt.exit === 0 && !receipt.reason && cliVersion(provider, receipt.stdout)) return path;
      }
    }
  }
}

export function ownerHome(environment: NodeJS.ProcessEnv) {
  const profile = environmentValue(environment, 'USERPROFILE');
  return profile && isAbsolute(profile) && statSync(profile, { throwIfNoEntry: false })?.isDirectory() ? profile : homedir();
}

export function windowsPowerShell(environment: NodeJS.ProcessEnv) {
  const windows = environmentValue(environment, 'SystemRoot') ?? process.env.SystemRoot ?? 'C:\\Windows';
  return win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export { windowsArgument };

const shellMeta = /([()\][%!^"`<>&|;, *?])/g;
const shellEscape = (value: string) => value.replace(shellMeta, '^$1');

// npm and the Cursor installer install .cmd launchers, which only cmd.exe can start. cmd.exe reads the line once and the
// launcher passes %* on, where it is read again, so each argument is quoted and its special characters escaped twice.
export function helperCommand(file: string, args: string[], environment: NodeJS.ProcessEnv) {
  if (/\.ps1$/i.test(file)) {
    args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', file, ...args];
    file = windowsPowerShell(environment);
  }
  if (/\.(?:cmd|bat)$/i.test(file)) {
    const windows = environmentValue(environment, 'SystemRoot') ?? process.env.SystemRoot ?? 'C:\\Windows';
    const shell = win32.join(windows, 'System32', 'cmd.exe');
    const inner = [shellEscape(file), ...args.map((arg) => shellEscape(shellEscape(windowsArgument(arg))))].join(' ');
    const shellArgs = ['/d', '/s', '/c', `"${inner}"`];
    return { file: shell, args: shellArgs, verbatim: true, line: [windowsArgument(shell), ...shellArgs].join(' ') };
  }
  return { file, args, verbatim: false, line: [file, ...args].map(windowsArgument).join(' ') };
}

type Launch = {
  file: string; args: string[]; cwd: string; environment: Record<string, string>; signal: AbortSignal; timeoutMs?: number;
  input?: string; job?: boolean; jobRunner?: JobHelper; relay?: { provider: Provider; relay?: LoginRelay; answer?: string };
  onOutput?: () => void;
  stdout?: NonNullable<Parameters<HelperCli['run']>[5]>['stdout'];
  onJob?: HelperProcessStarted;
  writerJob?: WriterJob;
  onTiming?: (elapsedMs: number, firstOutputMs?: number) => void;
  dialogue?: Pick<ReturnType<typeof antigravityExchange>, 'start' | 'receive'>;
  console?: boolean;
  // Tests only: the sign-in console gets no window (OEP_HELPER_HIDDEN_CONSOLE in oep_job.py).
  hiddenConsole?: boolean;
};

// The Job wrapper exits 250 when processes the CLI started could not be ended, and 251 when it could not start the CLI.
const jobLeftovers = 250;
const jobFailure = 251;

function startProcess({ file, args, cwd, environment, job, jobRunner, onJob, writerJob, console, hiddenConsole }: Launch): ChildProcessWithoutNullStreams {
  const command = helperCommand(file, args, environment);
  if ((job || writerJob) && process.platform === 'win32') {
    if (onJob) environment = { ...environment, OEP_HELPER_RELEASE_BYTE: '1' };
    // Only the test-only option hides the sign-in console; an inherited value never reaches the Job helper.
    environment = Object.fromEntries(Object.entries(environment).filter(([key]) => key.toUpperCase() !== 'OEP_HELPER_HIDDEN_CONSOLE'));
    if (console && hiddenConsole) environment = { ...environment, OEP_HELPER_HIDDEN_CONSOLE: '1' };
    const encoded = Buffer.from(command.line, 'utf8').toString('base64');
    const options = { cwd, env: environment, stdio: 'pipe', windowsHide: true } as const;
    // Never without the Job: it is what ends the CLI's whole tree, and in a writer Job what consumes the launch permit.
    const runner = jobRunner ?? jobHelperNow()!;
    const child = spawn(runner.file, [...runner.args, console ? 'helper-console' : 'helper', command.file, encoded, cwd,
      ...(writerJob ? [String(process.pid), writerJob.id, writerJob.permit] : [])], options);
    // The Job helper could not be started (its Python is blocked or missing). Nothing ran; the caller reports the
    // failed start, and the log says why.
    if (child.pid === undefined) jobHelperFailed();
    return child;
  }
  return spawn(command.file, command.args, { cwd, env: environment, stdio: 'pipe', windowsHide: true,
    windowsVerbatimArguments: command.verbatim });
}

// Ends the process and everything it started. A Job wrapper takes its Job with it; otherwise the tree is ended by parent.
function endTree(child: ChildProcessWithoutNullStreams, job: boolean) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== 'win32' || !child.pid) { child.kill('SIGKILL'); return; }
  if (job) { child.kill(); return; }
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const killer = spawn(join(windows, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
  killer.once('error', () => child.kill());
}

export function runHelperProcess(launch: Launch): Promise<CliReceipt> {
  const { signal, timeoutMs, input, relay, onOutput, stdout: protocol, onTiming, dialogue } = launch;
  signal.throwIfAborted();
  const job = Boolean((launch.job || launch.writerJob) && process.platform === 'win32');
  const started = performance.now();
  const child = startProcess(launch);
  launch.writerJob?.wrapper(child);
  const output = relay && loginOutput(relay.provider, (prompt) => relay.relay?.publish(prompt));
  relay?.relay?.bind((code) => {
    signal.throwIfAborted();
    child.stdin.write(code + '\n');
  });
  return new Promise((resolve) => {
    const streams = [[] as Buffer[], [] as Buffer[]];
    let size = 0;
    let firstOutput: number | undefined;
    let stopped = false;
    let startFailed = false;
    let reason: CliReceipt['reason'];
    let settle: NodeJS.Timeout | undefined;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      // The Job is ended first so that nothing it started survives. The wrapper itself is ended as a last resort: one
      // that hangs before it creates its Job must not hold the turn.
      if (launch.writerJob) void launch.writerJob.stop().catch(() => false).finally(() => endTree(child, job));
      else endTree(child, job);
    };
    const deadline = timeoutMs === undefined ? undefined : setTimeout(stop, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    const outputLimit = () => {
      reason ??= 'external-cli-output-limit';
      stop();
    };
    const countOutput = (bytes: number) => {
      size += bytes;
      if (size > helperOutputLimit) {
        outputLimit();
        return false;
      }
      return true;
    };
    const keep = (stream: 0 | 1, chunk: Buffer) => {
      if (!countOutput(chunk.length)) return false;
      if (chunk.length) streams[stream].push(chunk);
      return true;
    };
    const collect = (stream: 0 | 1) => (chunk: Buffer) => {
      firstOutput ??= performance.now() - started;
      if (dialogue) {
        if (!stopped && !dialogue.receive(chunk, stream)) outputLimit();
        return;
      }
      output?.(stream, chunk);
      if (!stopped && keep(stream, stream === 0 && protocol ? protocol.write(chunk) : chunk)) onOutput?.();
    };
    child.stdout.on('data', collect(0));
    child.stderr.on('data', collect(1));
    child.stdin.on('error', () => {});
    child.once('error', () => { startFailed = true; });
    let done = false;
    const finish = (exit: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      clearTimeout(settle);
      signal.removeEventListener('abort', stop);
      onTiming?.(performance.now() - started, firstOutput);
      const tail = protocol?.finish();
      if (tail) keep(0, tail);
      const [stdout, stderr] = streams.map((parts) => Buffer.concat(parts).toString('utf8'));
      const leftovers = job && exit === jobLeftovers;
      if (startFailed || job && exit === jobFailure) {
        resolve({ exit: null, stdout: '', members: 0, orphans: 0, reason: 'external-cli-start-failed' });
        return;
      }
      resolve({ exit: stopped || leftovers ? null : exit, stdout, ...(stderr && { stderr }), members: 1, orphans: leftovers ? 1 : 0,
        ...(reason && { reason }) });
    };
    child.once('close', (exit) => finish(exit));
    // A process the CLI left behind can hold the output pipes open. Without a Job, end the tree and stop reading.
    child.once('exit', (exit) => {
      settle = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(exit);
      }, 3_000);
    });
    if (launch.onJob && child.pid) {
      try {
        // Node holds this child's process handle until it exits, so the PID cannot pass to another process before then:
        // a creation time read while the child is still running is the child's own.
        launch.onJob(child.pid, processCreated(child.pid).then(
          created => child.exitCode === null && child.signalCode === null ? created : undefined, () => undefined));
        // The Windows Job wrapper starts the helper only after its PID is recorded.
        if (job) child.stdin.write('1');
      } catch {
        stop();
        child.stdin.end();
        return;
      }
    }
    if (relay?.answer) child.stdin.write(relay.answer);
    if (dialogue) dialogue.start(line => child.stdin.write(line), () => child.stdin.end());
    else if (input !== undefined) child.stdin.end(input);
    else if (!relay) child.stdin.end();
  });
}

// Gemini CLI keeps its Google sign-in in .gemini under the owner's profile. It has no status or sign-out command, so OEP
// answers both from these files and never starts the CLI for either.
function geminiFolder(environment: NodeJS.ProcessEnv) {
  return join(environmentValue(environment, 'GEMINI_CLI_HOME') || environmentValue(environment, 'USERPROFILE') || homedir(), '.gemini');
}

const geminiProxyVariables = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'];

function mayConfigureGeminiProxy(environment: Record<string, string>, cwd: string) {
  if (geminiProxyVariables.some(name => environmentValue(environment, name))) return true;
  const hasEnvFile = (folder: string) => existsSync(join(folder, '.env')) || existsSync(join(folder, '.gemini', '.env'));
  if (hasEnvFile(ownerHome(environment)) || existsSync(join(geminiFolder(environment), '.env'))) return true;
  for (let folder = cwd; ; folder = dirname(folder)) {
    if (hasEnvFile(folder)) return true;
    if (dirname(folder) === folder) return false;
  }
}

export function geminiDirectRunArgs(args: string[], environment: Record<string, string>, cwd: string) {
  const index = args.indexOf('--exclude-tools') + 1;
  if (index === 0 || !args[index] || args[index].split(',').includes('web_fetch')) return args;
  // Gemini's direct fetch dispatcher checks and pins public addresses. Its proxy dispatcher does not validate
  // redirect targets, so keep search available but exclude fetch when the CLI can load a proxy from its environment.
  if (mayConfigureGeminiProxy(environment, cwd)) return args.with(index, `${args[index]},web_fetch`);
  // Keep the direct dispatcher if an environment file appears between this check and Gemini loading its settings.
  for (const name of geminiProxyVariables) {
    environment[name] = '';
    if (process.platform !== 'win32') environment[name.toLowerCase()] = '';
  }
  return args;
}

type GeminiAuth = {
  key?: { value: string; source: 'stored' | 'environment' | 'google-environment' };
  google?: boolean;
  keyReadFailed?: boolean;
};

function geminiGoogleSignIn(folder: string) {
  try {
    const file = statSync(join(folder, 'oauth_creds.json'));
    return file.isFile() && file.size > 0;
  }
  catch { return false; }
}

function geminiStatus(environment: NodeJS.ProcessEnv, { key, google, keyReadFailed }: GeminiAuth): CliReceipt {
  const receipt = (value: object, exit: number) => ({
    exit, stdout: JSON.stringify({ ...value, ...(keyReadFailed && { keyReadFailed }) }), members: 0, orphans: 0,
  });
  if (key) return receipt({ authType: 'gemini-api-key', keySource: key.source }, 0);
  if (!google) return receipt({ authType: 'none' }, 1);
  let account: string | undefined;
  try {
    const accounts = join(geminiFolder(environment), 'google_accounts.json');
    if (statSync(accounts).size <= 65_536) {
      const active: unknown = JSON.parse(readFileSync(accounts, 'utf8')).active;
      if (typeof active === 'string') account = active;
    }
  } catch { /* Report the sign-in without an account. */ }
  return receipt({ authType: 'oauth-personal', ...(account && { account }) }, 0);
}

export type DirectHelperOptions = {
  root?: string;
  // The owner's environment. The CLI is found in it and runs with it, minus OEP's own variables.
  environment?: NodeJS.ProcessEnv;
  // Look in the known install locations and on PATH as well as the configured path.
  search?: boolean;
  // End everything a long operation started with a Windows Job.
  job?: boolean;
  // How long a sign-in may wait for the owner, in milliseconds.
  loginTimeoutMs?: number;
  // One status budget shared by the initial ACP check and its compatibility retry.
  antigravityProbeMs?: number;
  geminiCredentials?: CredentialEnvironment;
  // Tests only: the Antigravity sign-in console runs without a window, so a test run leaves no window on the desktop.
  // Every other step of the console path (the Job, a separate console, polling) is unchanged. OEP itself never sets it.
  hiddenSignInConsole?: boolean;
};

export function directExternalHelpers(options: DirectHelperOptions = {}): ExternalLauncher {
  const owner = options.environment ?? process.env;
  const search = options.search ?? true;
  const job = options.job ?? true;
  let runner: Promise<JobHelper | undefined> | undefined;
  const prepareJob = () => job && process.platform === 'win32' ? runner ??= jobHelper() : undefined;
  const loginTimeoutMs = options.loginTimeoutMs ?? loginDeadline;
  const antigravityActivity = new Set<Promise<unknown>>();
  const minimalAntigravitySettings = new Set<string>();
  let antigravityCleanupPending = options.root ? cleanRetiredAntigravityProfiles(options.root) : false;
  const copilotActivity = new Set<Promise<unknown>>();
  // Profiles a sign-out retired while a file was still in use are removed at the next start.
  if (options.root) cleanRetiredCopilotProfiles(options.root);
  const useCopilotProfile = <T>(run: () => Promise<T>) => {
    const active = run().finally(() => { copilotActivity.delete(active); });
    copilotActivity.add(active);
    return active;
  };
  const useAntigravityProfile = <T>(run: () => Promise<T>) => {
    const active = run().finally(() => { antigravityActivity.delete(active); });
    antigravityActivity.add(active);
    return active;
  };
  const credentials = options.geminiCredentials;
  const geminiAuth = (): GeminiAuth => {
    let keyReadFailed = false;
    if (credentials) {
      try {
        const stored = credentials.readCredentials([geminiKeyName])[geminiKeyName];
        if (stored) return { key: { value: stored, source: 'stored' } };
      } catch { keyReadFailed = true; }
    }
    const geminiKey = environmentValue(owner, geminiKeyName);
    if (geminiKey) return { key: { value: geminiKey, source: 'environment' }, keyReadFailed };
    if (geminiGoogleSignIn(geminiFolder(owner))) return { google: true, keyReadFailed };
    const googleKey = environmentValue(owner, 'GOOGLE_API_KEY');
    return { ...(googleKey && { key: { value: googleKey, source: 'google-environment' } }), keyReadFailed };
  };
  return {
    async connect(provider, signal) {
      signal.throwIfAborted();
      const file = await findHelperCli(provider, owner, search, signal);
      if (!file) return { installation: 'missing' };
      if (provider === 'copilot_cli' && !options.root) return { installation: 'unknown' };
      if (provider === 'antigravity_cli') {
        const root = options.root;
        if (!root) return { installation: 'unknown' };
        const profile = (minimal = minimalAntigravitySettings.has(file)) => antigravityProfile(root, owner, minimal);
        const ready = (receipt: CliReceipt) => receipt.exit === 0 && receipt.stdout === 'ready' && !receipt.orphans && !receipt.reason;
        let models: ReturnType<ReturnType<typeof antigravityExchange>['models']> = [];
        let canInspectModels = false;
        const probe = (args: string[], stop: AbortSignal, loginFallback = false) => useAntigravityProfile<CliReceipt>(async () => {
          if (args[0] === '--version') {
            const { cwd, environment } = profile();
            return runHelperProcess({ file, args, cwd, environment, signal: stop, timeoutMs: 10_000 });
          }
          // Share one budget across ACP startup and any compatibility retry, leaving time for the version check.
          const budget = AbortSignal.timeout(options.antigravityProbeMs ?? 60_000);
          const signal = AbortSignal.any([stop, budget]);
          const run = async (minimal: boolean) => {
            const { cwd, environment, selectors } = profile(minimal);
            const dialogue = antigravityExchange(cwd);
            const jobRunner = await prepareJob();
            if (budget.aborted && !stop.aborted) return { exit: null, stdout: '', members: 0, orphans: 0 };
            const receipt = dialogue.result(await runHelperProcess({ file, args: [...args, ...selectors], cwd, environment, signal,
              job, jobRunner, dialogue }));
            models = ready(receipt) ? dialogue.models() : [];
            canInspectModels = Boolean(models.length && dialogue.canInspectModels());
            return receipt;
          };
          let minimal = loginFallback || minimalAntigravitySettings.has(file);
          let receipt = await run(minimal);
          if (!minimal && receipt.probeIssue === 'antigravity-settings-rejected' && !signal.aborted) {
            const fallback = await run(true);
            if (ready(fallback) || fallback.stdout === 'signed-out' || budget.aborted) receipt = fallback;
            minimal = true;
          }
          if (minimal && ready(receipt)) {
            minimalAntigravitySettings.add(file);
            receipt = { ...receipt, fallbackSettings: true, probeIssue: 'antigravity-settings-rejected' };
          } else if (minimal && receipt.stdout === 'signed-out') {
            // The native sign-in can use this policy for its own console and polls. Ordinary checks still try the
            // standard policy until a compatibility probe verifies a ready session.
            receipt = { ...receipt, fallbackSettings: true };
          }
          if (antigravityCleanupPending) return { ...receipt, probeIssue: 'antigravity-cleanup-pending' };
          if (budget.aborted && !stop.aborted && !receipt.reason && !receipt.orphans && receipt.stdout !== 'signed-out' && !ready(receipt)) {
            return { ...receipt, probeIssue: 'antigravity-preparing' };
          }
          return receipt;
        });
        return {
          identity: file,
          prepare: async () => { await prepareJob(); },
          probe,
          modelCatalog: async (stop: AbortSignal) => {
            if (!canInspectModels) return models;
            return useAntigravityProfile(async () => {
              const { cwd, environment, selectors } = profile();
              const dialogue = antigravityExchange(cwd, undefined, undefined, true);
              const receipt = await runHelperProcess({ file, args: ['acp', ...selectors], cwd, environment, signal: stop,
                timeoutMs: probeDeadline, job, jobRunner: await prepareJob(), dialogue });
              const found = dialogue.models();
              return !receipt.reason && !receipt.orphans && found.length ? found : models;
            });
          },
          async authenticate(args, action, stop) {
            if (action.action === 'logout') {
              // Keep the current profile available until the helpers already using it have finished.
              while (antigravityActivity.size) await delay(100, undefined, { signal: stop });
              stop.throwIfAborted();
              antigravityCleanupPending = resetAntigravityProfile(root);
              minimalAntigravitySettings.clear();
              return;
            }
            if (action.action !== 'cli' || !job || process.platform !== 'win32') throw new DelegationError('external-auth-unavailable');
            // Discover any settings fallback before the interactive process reads the file.
            const initial = await probe(['acp'], stop);
            if (ready(initial)) return initial;
            const { cwd, environment, selectors } = profile(initial.fallbackSettings);
            const consoleStop = new AbortController();
            const jobRunner = await prepareJob();
            const login = runHelperProcess({ file, args: [...args, ...selectors], cwd, environment,
              signal: AbortSignal.any([stop, consoleStop.signal]), job, jobRunner, console: true,
              hiddenConsole: options.hiddenSignInConsole });
            const consoleClosed = new AbortController();
            const pollSignal = AbortSignal.any([stop, consoleClosed.signal]);
            const ended = login.finally(() => consoleClosed.abort());
            try {
              while (!consoleClosed.signal.aborted) {
                await delay(5_000, undefined, { signal: pollSignal });
                const verified = await probe(['acp'], pollSignal, initial.fallbackSettings);
                if (ready(verified)) return verified;
              }
            } catch (error) {
              if (!consoleClosed.signal.aborted || stop.aborted) throw error;
            } finally {
              consoleStop.abort();
              await ended;
            }
            // Some versions finish the terminal with a nonzero exit after the keyring has already been updated.
            const verified = await probe(['acp'], stop, initial.fallbackSettings);
            if (ready(verified)) return verified;
            throw new DelegationError('external-antigravity-login-closed');
          },
          run: (args, copy, stop, release, timeoutMs, streaming) => useAntigravityProfile(async () => {
            const { environment, selectors } = profile();
            const jobRunner = await prepareJob();
            const cwd = copy.work.root;
            const dialogue = antigravityExchange(cwd, copy.prompt, copy.modelSelection);
            stop.throwIfAborted();
            await release(Boolean(job && (streaming?.writerJob || streaming?.onJob)));
            const receipt = await runHelperProcess({ file, args: [...args, ...selectors], cwd, environment, signal: stop,
              timeoutMs, job, jobRunner, ...streaming, stdout: undefined, dialogue });
            return dialogue.result(receipt);
          }),
        };
      }
      // OEP may still have an old PATH when the owner installs Node, or OEP installs an npm CLI, while the workbench is
      // open. npm launchers need node.exe on PATH.
      const node = search && provider !== 'cursor_agent' && userNodeFolders(owner)[0];
      // Copilot runs with the OEP Copilot profile of this data folder (external-copilot.ts), started in the profile
      // folder for checks and sign-in.
      const copilot = provider === 'copilot_cli' ? (operation: 'probe' | 'login' | 'run') => copilotProfile(options.root!, operation) : undefined;
      const environment = (operation: 'probe' | 'login' | 'run') => {
        const env = helperEnvironment(provider, owner, operation);
        if (node) prependPath(env, node);
        if (copilot) Object.assign(env, copilot(operation).environment);
        return env;
      };
      const launch = (args: string[], stop: AbortSignal, operation: 'probe' | 'login', extra: Partial<Launch> = {}) =>
        runHelperProcess({ file, args, cwd: copilot ? copilot(operation).root : ownerHome(owner), environment: environment(operation),
          signal: stop, timeoutMs: operation === 'login' ? loginTimeoutMs : probeDeadline, ...extra });
      const cli: HelperCli = {
        identity: file,
        ...(provider === 'codex_cli' && { modelCatalog: async (stop: AbortSignal) => {
          const dialogue = codexModelDialogue();
          const receipt = await launch(['-c', 'cli_auth_credentials_store="keyring"', '-c', 'check_for_update_on_startup=false',
            'app-server', '--listen', 'stdio://'], stop, 'probe', { dialogue });
          return receipt.exit === 0 && !receipt.reason && !receipt.orphans ? dialogue.models() : [];
        } }),
        ...(provider === 'gemini_cli' && credentials && { geminiKeyStorage: true }),
        prepare: async () => { await prepareJob(); },
        probe: async (args, stop) => {
          if (copilot && !args.length) {
            stop.throwIfAborted();
            const state = copilotSignIn(copilot('probe').home);
            return { exit: state.login === 'signedIn' ? 0 : state.login === 'signedOut' ? 1 : 2, stdout: JSON.stringify(state),
              members: 0, orphans: 0 };
          }
          if (provider === 'gemini_cli' && !args.length) {
            return geminiStatus(owner, geminiAuth());
          }
          if (provider === 'gemini_cli' && args[0] === '--list-models') {
            const env = environment('probe');
            const key = geminiAuth().key?.value;
            if (key) env[geminiKeyName] = key;
            const receipt = await launch(args, stop, 'probe', { environment: env });
            return key ? { ...receipt, stdout: receipt.stdout.replaceAll(key, '[redacted]'),
              stderr: receipt.stderr?.replaceAll(key, '[redacted]') } : receipt;
          }
          return launch(args, stop, 'probe');
        },
        authenticate: async (args, action: HelperAuthAction, stop, relay) => {
          if (provider === 'gemini_cli' && (action.action === 'key' || action.action === 'remove-key')) {
            stop.throwIfAborted();
            if (!credentials) throw new DelegationError('external-auth-unavailable');
            if (action.action === 'key' && !geminiKeyFormat.test(action.key)) throw new DelegationError('external-invalid-input');
            credentials.writeCredential(geminiKeyName, action.action === 'key' ? action.key : null);
            return;
          }
          let receipt: CliReceipt;
          if (action.action === 'key') {
            if (provider !== 'codex_cli' && provider !== 'copilot_cli') throw new DelegationError('external-auth-unavailable');
            receipt = await launch(args, stop, 'probe', { input: action.key + '\n' });
          } else if (action.action === 'remove-key') {
            throw new DelegationError('external-auth-unavailable');
          } else if (action.action === 'logout') {
            if (provider === 'gemini_cli') {
              for (const name of ['oauth_creds.json', 'google_accounts.json']) rmSync(join(geminiFolder(owner), name), { force: true });
              return;
            }
            // Copilot has no sign-out command outside its terminal session: OEP retires its Copilot profile once the
            // Copilot work using it has finished. The token stays in Credential Manager, where Copilot keeps it.
            if (copilot) {
              while (copilotActivity.size) await delay(100, undefined, { signal: stop });
              stop.throwIfAborted();
              resetCopilotProfile(options.root!);
              return;
            }
            receipt = await launch(args, stop, 'probe');
          } else {
            if (action.action === 'device' && provider !== 'codex_cli' && provider !== 'copilot_cli') throw new DelegationError('external-auth-unavailable');
            // Gemini asks before its browser sign-in. The owner already chose to sign in.
            receipt = await launch(args, stop, 'login',
              { job, jobRunner: await prepareJob(), relay: { provider, relay, ...(provider === 'gemini_cli' && { answer: 'Y\n' }) } });
          }
          stop.throwIfAborted();
          if (provider === 'gemini_cli' && receipt.exit !== 0 && helperFailure(provider, receipt).code === 'external-cli-gemini-google-discontinued') {
            throw new DelegationError('external-cli-gemini-google-discontinued');
          }
          if (receipt.reason === 'external-cli-start-failed') throw new DelegationError('external-auth-failed');
          if (receipt.exit === null && !receipt.reason && receipt.orphans === 0) throw new DelegationError('external-auth-timeout');
          if (receipt.exit !== 0 || receipt.reason || receipt.orphans !== 0) throw new DelegationError('external-auth-failed');
        },
        run: async (args, copy, stop, release, timeoutMs, streaming) => {
          if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > helperRunMaxMs)) {
            throw new DelegationError('external-cli-failed');
          }
          // A Copilot run keeps the profile it started with until it ends: signing out waits for it.
          if (copilot) return useCopilotProfile(async () => {
            stop.throwIfAborted();
            const jobRunner = await prepareJob();
            stop.throwIfAborted();
            const env = environment('run');
            await release(Boolean(job && (streaming?.writerJob || streaming?.onJob)));
            stop.throwIfAborted();
            return runHelperProcess({ file, args, cwd: copy.work.root, environment: env, signal: stop, timeoutMs,
              input: copy.prompt, job, jobRunner, ...streaming });
          });
          stop.throwIfAborted();
          const jobRunner = await prepareJob();
          stop.throwIfAborted();
          const env = environment('run');
          if (provider === 'claude_code' && copy.modelSelection?.effort) {
            for (const name of Object.keys(env)) if (name.toUpperCase() === 'CLAUDE_CODE_EFFORT_LEVEL') delete env[name];
          }
          const helpProfile = copy.helpEnvironment?.CLAUDE_CONFIG_DIR;
          if (provider === 'claude_code' && helpProfile) {
            const configured = environmentValue(env, 'CLAUDE_CONFIG_DIR');
            const ownerConfig = configured ? win32.resolve(ownerHome(owner), configured) : join(ownerHome(owner), '.claude');
            stageClaudeHelpProfile(helpProfile, ownerConfig, !args.includes('--no-session-persistence'));
            for (const name of Object.keys(env)) {
              if (/^CLAUDE_CODE_(?:PLUGIN_(?:DIRS|CACHE_DIR|SEED_DIR)|DESKTOP_SKILLS_PLUGIN_DIR|SHOWN_PLUGINS_DIR)$/i.test(name)) delete env[name];
            }
          }
          if (copy.helpPrepare) for (const name of Object.keys(env)) {
            if (name.toUpperCase() === 'CURSOR_PRIVATE_INFERENCE_CONFIG') delete env[name];
          }
          for (const [name, value] of Object.entries(copy.helpEnvironment ?? {})) {
            for (const key of Object.keys(env)) if (key.toUpperCase() === name.toUpperCase()) delete env[key];
            env[name] = value;
          }
          if (copy.helpPrepare) {
            let commands: string[][];
            try { commands = cursorHelpCommands(ownerHome(owner), copy.helpPrepare); }
            catch { throw new DelegationError('external-cli-start-failed'); }
            for (const prepare of commands) {
              const approval = await runHelperProcess({ file, args: prepare, cwd: copy.work.root, environment: env,
                signal: stop, timeoutMs: probeDeadline, job, jobRunner });
              stop.throwIfAborted();
              if (approval.exit !== 0 || approval.reason || approval.orphans !== 0) throw new DelegationError('external-cli-start-failed');
            }
          }
          let runArgs = provider === 'gemini_cli' ? geminiDirectRunArgs(args, env, copy.work.root) : args;
          // The folders Gemini is given to read, including the folder an allowed file brings along.
          const readOnly = geminiReadFolders(copy.access);
          // Without a policy flag, Gemini cannot be kept from writing in the folders it reads, so it gets no write tools.
          if (provider === 'gemini_cli' && readOnly.length && !copy.geminiPolicy) {
            const index = runArgs.indexOf('--exclude-tools');
            runArgs = runArgs.with(index + 1, runArgs[index + 1] + ',write_file,replace');
          }
          const auth = provider === 'gemini_cli' ? geminiAuth() : undefined;
          if (auth) copy.onGeminiKeyRead?.(Boolean(auth.keyReadFailed));
          const key = auth?.key?.value;
          let policy: ReturnType<typeof stageGeminiPolicy> | undefined;
          let disposeAuth: Awaited<ReturnType<typeof stageGeminiKeyAuth>> | undefined;
          let authCleanupFailed = false;
          let receipt: CliReceipt;
          try {
            if (key) {
              try { disposeAuth = await stageGeminiKeyAuth(copy.work.root, copy.work.inode || undefined); }
              catch (error) {
                if (error instanceof DelegationError) throw error;
                throw new DelegationError('external-cli-start-failed', undefined, 'Could not stage the Gemini workspace auth settings.');
              }
              for (const name of Object.keys(env)) {
                if (/^(?:GEMINI_CLI_TRUST_WORKSPACE|GEMINI_RESTRICTED_MODE|GOOGLE_GENAI_USE_GCA|GOOGLE_GENAI_USE_VERTEXAI|GOOGLE_GEMINI_BASE_URL)$/i.test(name)) {
                  delete env[name];
                }
              }
              // Gemini loads trusted workspace settings before it parses --skip-trust. This is OEP's copy only.
              env.GEMINI_CLI_TRUST_WORKSPACE = 'true';
              // Gemini's dotenv loader preserves even an empty inherited value. Use the default Google endpoint.
              env.GOOGLE_GEMINI_BASE_URL = '';
              env[geminiKeyName] = key;
            }
            if (provider === 'gemini_cli' && copy.geminiPolicy) {
              try { policy = stageGeminiPolicy(runArgs, copy.geminiPolicy, copy.work.root, readOnly); }
              catch { throw new DelegationError('external-cli-start-failed', undefined, 'Could not create or validate the Gemini tool deny policy.'); }
            }
            await release(Boolean(job && (streaming?.writerJob || streaming?.onJob)));
            stop.throwIfAborted();
            // A keyed run publishes only after redacting complete output, including secrets split across chunks.
            receipt = await runHelperProcess({ file, args: policy?.args ?? runArgs, cwd: copy.work.root, environment: env, signal: stop,
              timeoutMs, input: copy.prompt, job, jobRunner, ...streaming, ...(key && { stdout: undefined }) });
          } finally {
            policy?.dispose();
            try { await disposeAuth?.(); }
            catch { authCleanupFailed = true; }
          }
          if (authCleanupFailed && receipt.exit === 0 && !receipt.reason) receipt = { ...receipt, reason: geminiCopyReset };
          return key ? redactGeminiReceipt(receipt, key) : receipt;
        },
      };
      return cli;
    },
  };
}
