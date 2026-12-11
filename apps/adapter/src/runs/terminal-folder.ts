// Runs a normal program for the agent terminal directly in the bound project folder (cwd "folder").
// The owner asked for this in chat; it runs as the owner, never elevated, without a shell for executables, and
// with a short list of standard Windows variables so no OEP setting or secret reaches the program.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, extname, isAbsolute, join } from 'node:path';
import { withAppSdkPath } from '../app-sdk.ts';
import { HttpError } from '../http/errors.ts';
import { refusedTerminalCommand, type TerminalCommand } from '../opencode/terminal-tools.ts';
import { blockedExternalText } from './external-sources.ts';
import { windowsArgument } from './external-direct.ts';
import { commandWrapper, type WriterJob } from './project-writer-jobs.ts';
import { jobHelper, jobHelperFailed } from './windows-job-helper.ts';

export const terminalFolderOutputLimit = 8_000;
/** Said to the assistant with the result of a command that OEP ended (its time limit, or a stop). */
export const terminalStoppedNote = 'The command was ended before it finished. It ran in the project folder until then and may ' +
  'already have changed files. Check the folder before you report a failure or run it again.';

/**
 * A terminal command that failed inside OEP, not in the program. `code` is what the assistant is told. `reason` is a
 * fixed word or a system error code for the log, never a message, a path or a command line.
 */
export class TerminalFailure extends Error {
  readonly code: 'terminal-failed' | 'terminal-stopped';
  readonly reason: string;
  constructor(code: 'terminal-failed' | 'terminal-stopped', reason: string) {
    super(code);
    this.code = code;
    this.reason = reason;
  }
}

/**
 * What the assistant is told when a terminal command throws, and what OEP writes to its log. Every failure that is not
 * one of OEP's own answers used to be reported as "terminal-stopped", which hid the cause. The log line holds the code,
 * the kind of error and a system error code, and no message text.
 */
export function terminalFailure(error: unknown, log: (line: string) => void = line => console.error(line)) {
  const code = error instanceof HttpError ? error.detail.code : error instanceof TerminalFailure ? error.code : 'terminal-failed';
  const kind = error instanceof TerminalFailure ? error.reason : error instanceof HttpError ? 'HttpError' : error instanceof Error
    ? error.name +((error as NodeJS.ErrnoException).code ? ':' + String((error as NodeJS.ErrnoException).code).slice(0, 40) : '') : typeof error;
  log('OEP terminal command failed: ' + code + ' (' + kind.replace(/[^\w:.-]/g, '').slice(0, 80) + ')');
  return { isError: true as const, error: code };
}
const captureLimit = 64 * 1024;
const passed = ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE',
  'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)',
  'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'COMPUTERNAME', 'OS',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PSModulePath', 'PUBLIC', 'ALLUSERSPROFILE'];

export function terminalFolderEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const result: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && passed.some(known => known.toLowerCase() === name.toLowerCase())) result[name] = value;
  }
  return result;
}

/** Finds a program on PATH the way Windows does, trying PATHEXT when the name has no extension. */
export function resolveProgram(program: string, env: NodeJS.ProcessEnv) {
  const extensions = extname(program) ? [''] : (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const folder of (env.PATH ?? env.Path ?? '').split(delimiter).filter(folder => isAbsolute(folder))) {
    for (const extension of extensions) {
      const candidate = join(folder, program + extension);
      try { if (statSync(candidate).isFile()) return candidate; }
      catch { /* Not in this folder. */ }
    }
  }
}

/** Quoting for one cmd.exe argument: batch shims (npm.cmd and similar) can only start through cmd.exe. */
const cmdArgument = (value: string) => '"' + value.replace(/"/g, '""') + '"';
/** A cmd.exe operator given as an argument of its own: a command separator, a pipe, a group or a redirection. */
const cmdOperator = /^(?:&&?|\|\|?|[()]|\d?(?:>>?|<)(?:&\d|[^\s"&|<>^()]*))$/;
/** One word of a cmd.exe command. It is quoted only when cmd.exe would otherwise split it or read an operator in it. */
const cmdWord = (value: string) => cmdOperator.test(value) || /^[^\s"&|<>^()]+$/.test(value) ? value : cmdArgument(value);

/**
 * The command line for cmd.exe itself as the program (`cmd /c ...`). cmd.exe does not read its command line the way
 * other programs do: it takes everything after /c as text, and a backslash before a quote means nothing to it. Quoting
 * every argument the usual way gave it `"/c" "echo hi"`, which it read as a program called `"echo hi` (field report on
 * 1.0.43). So the switches go as they are, and the command goes after `/s /c` inside one pair of quotes: with /s
 * cmd.exe removes exactly that pair and runs the rest as written.
 * - One argument after /c is the command as the caller wrote it, operators and quotes included.
 * - Several arguments are the words of the command. A word with spaces, quotes or operator characters is quoted, so
 *   `a & b` stays one argument; an operator given as a word of its own (`&`, `&&`, `|`, `>`, `2>&1`, `>file`) stays one.
 */
export function cmdShellLine(comspec: string, args: readonly string[]) {
  const at = args.findIndex(arg => /^\/[ck]$/i.test(arg));
  if (at < 0) return [windowsArgument(comspec), ...args.map(cmdWord)].join(' ');
  const switches = args.slice(0, at).filter(arg => !/^\/s$/i.test(arg));
  const words = args.slice(at + 1);
  const command = words.length === 1 ? words[0] : words.map(cmdWord).join(' ');
  return [windowsArgument(comspec), ...switches.map(cmdWord), '/s', args[at], '"' + command + '"'].join(' ');
}

/**
 * How long the wrapper is given to start the command before the command's time limit begins anyway. The limit belongs
 * to the command, so the wrapper's own start is not taken from it; this only keeps a wrapper that never starts anything
 * from holding the tool call open.
 */
const wrapperStartMs = 60_000;

/**
 * The result of a command in the project folder. `stopped` marks a command OEP ended: `error` says whether its time
 * limit or a stop ended it, and `note` tells the assistant that it may have changed files before that.
 */
export type TerminalFolderResult = { stdout: string; stderr: string; exitCode: number; truncated: boolean; folder: true; isError?: true;
  error?: 'terminal-timeout' | 'terminal-stopped'; stopped?: true; note?: string };

export async function runTerminalFolder(folder: string, command: TerminalCommand, signal: AbortSignal,
  redact: (text: string) => string, env: NodeJS.ProcessEnv = process.env, writerJob?: WriterJob,
  extra: Readonly<Record<string, string>> = {}, onOutput?: (stream: 'stdout' | 'stderr', text: string) => void): Promise<TerminalFolderResult> {
  if (!command.folder) throw new HttpError(400, 'terminal-command-unavailable');
  if (refusedTerminalCommand(command.program, command.args)) throw new HttpError(403, 'terminal-command-refused');
  // `extra` carries the plugin variables of a command inside an enabled plugin's copy (CLAUDE_PLUGIN_ROOT and friends).
  // The Application SDK's oep-app command comes first on PATH (DECISIONS 2026-12-09).
  const environment = withAppSdkPath({ ...terminalFolderEnvironment(env), ...extra });
  signal.throwIfAborted();
  const executable = resolveProgram(command.program, environment);
  if (!executable) throw new HttpError(404, 'terminal-program-not-found');
  const batch = /\.(?:cmd|bat)$/i.test(executable);
  const timeoutSeconds = Math.min(75, command.timeoutSeconds ?? 75);
  const comspec = environment.ComSpec ?? join(environment.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  const argv = batch ? ['/d', '/s', '/c', '"' + [cmdArgument(executable), ...command.args.map(cmdArgument)].join(' ') + '"'] : command.args;
  const program = batch ? comspec : executable;
  const windows = process.platform === 'win32';
  const jobDirectory = windows && !writerJob ? mkdtempSync(join(tmpdir(), 'oep-folder-job-')) : undefined;
  const stopFile = jobDirectory && join(jobDirectory, 'stop');
  const line = batch ? [windowsArgument(program), ...argv].join(' ')
    : basename(executable).toLowerCase() === 'cmd.exe' ? cmdShellLine(executable, command.args)
      : [program, ...argv].map(windowsArgument).join(' ');
  const options = { cwd: folder, env: environment, windowsHide: true, shell: false } as const;
  const helper = await jobHelper();
  signal.throwIfAborted();
  const wrapper = helper && commandWrapper(helper, program, line, stopFile, writerJob);
  const child = wrapper ? spawn(wrapper.file, wrapper.args, options) : spawn(program, argv, options);
  // The Job helper could not be started (its Python is blocked or missing). Nothing ran and the launch permit is
  // untouched; the command fails as one that could not be started, and the log says why.
  if (wrapper && child.pid === undefined) jobHelperFailed();
  writerJob?.wrapper(child);
  child.stdin.on('error', () => {});
  child.stdin.end();
  let stdout = '';
  let stderr = '';
  let truncated = false;
  // A terminal card in chat shows the output while the command runs (owner request 2026-12-11). Each piece is redacted
  // like the final result; the final result is redacted again as a whole.
  const capture = (append: (text: string) => void, stream: 'stdout' | 'stderr') => (chunk: string) => {
    append(chunk);
    if (onOutput) {
      try { onOutput(stream, redactOutput(chunk)); } catch { /* A reader that fails never stops the command. */ }
    }
  };
  const redactOutput = (text: string) => redact(text).replace(new RegExp(blockedExternalText.source, 'gi'),
    match => (/^[\s"'=]/.test(match) ? match[0] : '') + '[redacted]').toWellFormed();
  child.stdout!.setEncoding('utf8').on('data', capture(text => {
    if (stdout.length < captureLimit) stdout += text.slice(0, captureLimit - stdout.length); else truncated = true;
  }, 'stdout'));
  child.stderr!.setEncoding('utf8').on('data', capture(text => {
    if (stderr.length < captureLimit) stderr += text.slice(0, captureLimit - stderr.length); else truncated = true;
  }, 'stderr'));
  // Why OEP asked for the command to end, if it did. Its own time limit comes first: ending a command in a writer Job
  // aborts the Job's signal too, and that used to turn every timeout into "stopped" (field report on 1.0.42).
  let stopRequest: 'terminal-timeout' | 'terminal-stopped' | undefined;
  const stopTree = (reason: NonNullable<typeof stopRequest>) => {
    if (child.pid === undefined || child.exitCode !== null) return;
    stopRequest ??= reason;
    // The Job is ended first. The wrapper is ended as a last resort, so one that hangs before it creates its Job
    // cannot keep the command and its turn waiting.
    if (writerJob) void writerJob.stop().catch(() => false).finally(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    else if (stopFile) writeFileSync(stopFile, '');
    else child.kill('SIGKILL');
  };
  const stopped = () => stopTree('terminal-stopped');
  // The time limit is the command's own run time. The wrapper consumes the launch permit immediately before it starts
  // the program, so the limit runs from there. It used to run from the start of the wrapper, which alone took up to
  // twelve seconds on a company PC, so a command with a ten-second limit was ended before it had started.
  let deadline: NodeJS.Timeout | undefined;
  const limit = () => { deadline ??= setTimeout(() => stopTree('terminal-timeout'), timeoutSeconds * 1000); };
  const spawned = Date.now();
  const launch = windows && writerJob ? setInterval(() => {
    if (!writerJob.launched() && Date.now() - spawned < wrapperStartMs) return;
    clearInterval(launch);
    limit();
  }, 20) : undefined;
  if (!launch) limit();
  signal.addEventListener('abort', stopped, { once: true });
  if (signal.aborted) stopped();
  try {
    const exitCode = await new Promise<number>((resolve, reject) => {
      // The program could not be started at all. The system's error code says why; no message text is kept.
      child.once('error', error => reject(new TerminalFailure('terminal-failed', 'spawn:' + ((error as NodeJS.ErrnoException).code ?? error.name))));
      child.once('close', code => resolve(code ?? -1));
    });
    // A command that ended before OEP asked it to is reported as it ended, also when the turn or the Job was stopped a
    // moment later: a result is never turned into a failure after the command did its work.
    const ended = stopRequest;
    // Secrets never reach the model: known values are redacted and key or token shapes are masked.
    const clean = (text: string) => {
      // The token pattern includes the separator before a token; keep it so lines stay apart.
      const value = redact(text).replace(new RegExp(blockedExternalText.source, 'gi'),
        match => (/^[\s"'=]/.test(match) ? match[0] : '') + '[redacted]');
      if (value.length > terminalFolderOutputLimit) truncated = true;
      return value.slice(0, terminalFolderOutputLimit).toWellFormed();
    };
    const output = { stdout: clean(stdout), stderr: clean(stderr), exitCode, truncated, folder: true as const };
    // A command OEP ended ran in the owner's folder until then. What it printed is returned, and the result says that it
    // may have changed files, so the assistant checks the folder instead of reporting that nothing happened.
    if (ended) return { ...output, isError: true, error: ended, stopped: true, note: terminalStoppedNote };
    return { ...output, ...(exitCode !== 0 && { isError: true as const }) };
  } finally {
    clearInterval(launch);
    clearTimeout(deadline);
    signal.removeEventListener('abort', stopped);
    if (stopFile && jobDirectory) {
      rmSync(stopFile, { force: true });
      rmdirSync(jobDirectory);
    }
  }
}
