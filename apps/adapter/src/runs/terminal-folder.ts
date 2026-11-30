// Runs a normal program for the agent terminal directly in the bound project folder (cwd "folder").
// The owner asked for this in chat; it runs as the owner, never elevated, without a shell for executables, and
// with a short list of standard Windows variables so no OEP setting or secret reaches the program.
import { spawn, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { refusedTerminalCommand, type TerminalCommand } from '../opencode/terminal-tools.ts';
import { blockedExternalText } from './external-sources.ts';

export const terminalFolderOutputLimit = 8_000;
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

export async function runTerminalFolder(folder: string, command: TerminalCommand, signal: AbortSignal,
  redact: (text: string) => string, env: NodeJS.ProcessEnv = process.env) {
  if (!command.folder) throw new HttpError(400, 'terminal-command-unavailable');
  if (refusedTerminalCommand(command.program, command.args)) throw new HttpError(403, 'terminal-command-refused');
  const environment = terminalFolderEnvironment(env);
  const executable = resolveProgram(command.program, environment);
  if (!executable) throw new HttpError(404, 'terminal-program-not-found');
  const batch = /\.(?:cmd|bat)$/i.test(executable);
  const timeoutSeconds = Math.min(75, command.timeoutSeconds ?? 75);
  const comspec = environment.ComSpec ?? join(environment.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  const child = batch
    ? spawn(comspec, ['/d', '/s', '/c', '"' + [cmdArgument(executable), ...command.args.map(cmdArgument)].join(' ') + '"'],
      { cwd: folder, env: environment, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(executable, command.args, { cwd: folder, env: environment, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let truncated = false;
  const capture = (append: (text: string) => void) => (chunk: string) => append(chunk);
  child.stdout!.setEncoding('utf8').on('data', capture(text => {
    if (stdout.length < captureLimit) stdout += text.slice(0, captureLimit - stdout.length); else truncated = true;
  }));
  child.stderr!.setEncoding('utf8').on('data', capture(text => {
    if (stderr.length < captureLimit) stderr += text.slice(0, captureLimit - stderr.length); else truncated = true;
  }));
  const stopTree = () => {
    if (child.pid === undefined || child.exitCode !== null) return;
    if (process.platform === 'win32') {
      spawnSync(join(environment.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore' });
    } else child.kill('SIGKILL');
  };
  let timedOut = false;
  const deadline = setTimeout(() => { timedOut = true; stopTree(); }, timeoutSeconds * 1000);
  signal.addEventListener('abort', stopTree, { once: true });
  try {
    const exitCode = await new Promise<number>((resolve, reject) => {
      child.once('error', () => reject(new HttpError(422, 'terminal-stopped')));
      child.once('close', code => resolve(code ?? -1));
    });
    signal.throwIfAborted();
    if (timedOut) throw new HttpError(408, 'terminal-timeout');
    // Secrets never reach the model: known values are redacted and key or token shapes are masked.
    const clean = (text: string) => {
      // The token pattern includes the separator before a token; keep it so lines stay apart.
      const value = redact(text).replace(new RegExp(blockedExternalText.source, 'gi'),
        match => (/^[\s"'=]/.test(match) ? match[0] : '') + '[redacted]');
      if (value.length > terminalFolderOutputLimit) truncated = true;
      return value.slice(0, terminalFolderOutputLimit).toWellFormed();
    };
    return { stdout: clean(stdout), stderr: clean(stderr), exitCode, truncated, folder: true,
      ...(exitCode !== 0 && { isError: true }) };
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', stopTree);
  }
}
