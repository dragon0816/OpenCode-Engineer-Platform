import { win32 } from 'node:path';
import { blockedExternalName } from '../runs/external-sources.ts';
import { scopedPath } from '../runs/workspace.ts';
import { objectRecord } from './tool-transport.ts';

export const terminalTool = 'oep_terminal';
const maxArgs = 48;
const maxArgLength = 4096;
export const terminalMaxFiles = 48;
const gitOptions: Record<string, RegExp> = {
  status: /^(?:--short|--porcelain(?:=v[12])?|--branch|--(?:untracked-files)(?:=(?:no|normal|all))?|-s|-b)$/,
  log: /^(?:--oneline|--stat|--name-only|--name-status|--graph|--all|--decorate(?:=short)?|-n[1-9]\d{0,2}|--max-count=[1-9]\d{0,2})$/,
  diff: /^(?:--stat|--name-only|--name-status|--cached|--staged|--check|--shortstat|-U[0-9]{1,2})$/,
  show: /^(?:--stat|--name-only|--name-status|--oneline)$/,
  'ls-files': /^(?:--cached|--deleted|--modified|--others|--exclude-standard|--stage|-c|-d|-m|-o|-s)$/,
  blame: /^(?:--line-porcelain|--porcelain|-w|-L[1-9]\d{0,6},[1-9]\d{0,6})$/,
  'rev-parse': /^(?:--verify|--short(?:=[1-9]\d?)?|--abbrev-ref|--is-inside-work-tree)$/,
};
const revision = /^(?:HEAD|@|[\w][\w./-]*)(?:[~^]\d{0,3})?(?:\.\.\.?[\w][\w./-]*(?:[~^]\d{0,3})?)?$/;

/**
 * `cwd: 'project'` (the default) runs Python or read-only Git in the isolated copy; Python edits become project
 * changes. `cwd: 'folder'` runs any normal program directly in the bound project folder as the owner, without a
 * shell, never elevated (DECISIONS 2026-11-30 "Remove the 1.0.18-1.0.21 gates"). Main without a project runs it in
 * its own work folder for the conversation (DECISIONS 2026-12-10). Only the owner's own paired desktop turn or Telegram
 * message may use it; delegated work is refused in chat.ts (`allowsFolderCommand`, DECISIONS 2026-12-04).
 */
export type TerminalCommand = {
  program: string; args: string[]; files: string[]; timeoutSeconds?: number; highRisk: boolean; folder: boolean;
};

const programName = /^[A-Za-z0-9][\w.+-]{0,63}$/;
const elevation = new Set(['runas', 'sudo', 'gsudo', 'psexec', 'psexec64']);
const powershell = /^(?:powershell|pwsh)(?:\.exe)?$/i;

/**
 * The two kinds of command the agent terminal never runs: anything elevated (administrator), and
 * Invoke-Expression-style download-and-run (`iex`, encoded PowerShell commands, or a download piped to a shell).
 */
export function refusedTerminalCommand(program: string, args: readonly string[]) {
  const text = args.join(' ');
  const shell = cmdShell.test(program) ? args.findIndex(arg => /^\/[ck]$/i.test(arg)) : -1;
  return elevation.has(program.toLowerCase().replace(/\.exe$/, '')) ||
    /(?:^|\s)-Verb(?::|\s+)['"]?RunAs\b/i.test(text) ||
    /\b(?:iex|Invoke-Expression)\b/i.test(text) ||
    powershell.test(program) && args.some(arg => encodedCommand.test(arg)) ||
    shell >= 0 && refusedShellText(args.slice(shell + 1).join(' ')) ||
    /\|\s*(?:sh|bash|zsh|cmd|powershell|pwsh|python|py|node)(?:\.exe)?\b/i.test(text);
}

/**
 * The same refusals for a script that the owner runs from a terminal card in chat (owner request 2026-12-11): the script
 * as the text given to `powershell -Command`, and each of its commands one level down, the way `cmd /c` lines are checked.
 * PowerShell also separates commands with `;`, so the script is split there as well. No other rule is added.
 */
export function refusedPowerShellScript(script: string) {
  return refusedTerminalCommand('powershell', ['-Command', script]) || refusedShellText(script.replace(/;/g, '\n'));
}

const cmdShell = /^cmd(?:\.exe)?$/i;
/** PowerShell's -EncodedCommand in every abbreviation it accepts (-e, -ec, -en, -enc, ...). */
const encodedCommand = /^[-/]e(?:c|n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)?$/i;

/**
 * The same two refusals for a command line that cmd.exe runs (`cmd /c ...`, `cmd /k ...`). The checks above look at
 * the program the assistant names, so `cmd /c runas ...` and `cmd /c powershell -enc ...` passed although `runas ...`
 * and `powershell -enc ...` are refused. This looks at the program each command of the line starts: the first word
 * after an operator, after `@`, `call` and `start` with its switches and title. It is the existing rule applied one
 * level down, not another one: a word such as "sudo" among a command's arguments is not a program and is left alone.
 */
function refusedShellText(text: string, depth = 0): boolean {
  for (const command of text.split(/&&?|\|\|?|[()\r\n]/)) {
    const words = command.match(/"[^"]*"?|[^\s"]+/g) ?? [];
    const name = (word: string) => word.replace(/"/g, '').replace(/^@+/, '').replace(/^.*[\\/]/, '').toLowerCase().replace(/\.exe$/, '');
    for (let first = words[0]; first !== undefined && ['', 'call', 'start'].includes(name(first)); first = words[0]) {
      words.shift();
      const starter = name(first) === 'start';
      // `start "title" /b program`: the title is the first quoted word, and switches begin with a slash.
      if (starter && words[0]?.startsWith('"')) words.shift();
      while (starter && words[0]?.startsWith('/')) words.shift();
    }
    const [program, ...others] = words;
    if (program === undefined) continue;
    const started = name(program);
    const rest = others.map(word => word.replace(/"/g, ''));
    if (elevation.has(started)) return true;
    if (powershell.test(started) && rest.some(word => encodedCommand.test(word))) return true;
    const nested = cmdShell.test(started) ? rest.findIndex(word => /^\/[ck]$/i.test(word)) : -1;
    if (nested >= 0 && depth < 4 && refusedShellText(rest.slice(nested + 1).join(' '), depth + 1)) return true;
  }
  return false;
}

export function terminalPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 240 || blockedExternalName.test(value) ||
      /^(?:output|\.git)(?:\/|$)/i.test(value) || value.split('/').length > 16) return false;
  try { scopedPath(win32.resolve('C:/oep-project'), value); return true; }
  catch { return false; }
}

export function readOnlyGit(args: readonly string[]) {
  const [command, ...rest] = args;
  if (command === 'branch') return rest.length === 1 && rest[0] === '--list';
  const options = Object.hasOwn(gitOptions, command) && gitOptions[command];
  if (!options) return false;
  const separator = rest.indexOf('--');
  const flags = separator === -1 ? rest : rest.slice(0, separator);
  const paths = separator === -1 ? [] : rest.slice(separator + 1);
  if (command === 'status' && paths.length || command === 'rev-parse' && separator !== -1) return false;
  return flags.every(value => value.startsWith('-') ? options.test(value) :
    !['status', 'ls-files'].includes(command) && revision.test(value) && !value.includes('/../')) &&
    paths.every(terminalPath);
}

export function parseTerminalCommand(value: unknown): TerminalCommand | undefined {
  const input = objectRecord(value);
  if (!input || Object.keys(input).some(key => !['program', 'args', 'cwd', 'files', 'timeoutSeconds'].includes(key))) return;
  const { program, args, cwd, files = [], timeoutSeconds } = input;
  if (typeof program !== 'string' || cwd !== undefined && cwd !== 'project' && cwd !== 'folder' ||
      !Array.isArray(args) || args.length > maxArgs || !args.every(arg => typeof arg === 'string' &&
        arg.length <= maxArgLength && arg.isWellFormed() && !arg.includes('\0')) ||
      Buffer.byteLength(JSON.stringify(args)) > 12_000 || !Array.isArray(files) || files.length > terminalMaxFiles ||
      !files.every(terminalPath) || new Set(files.map(file => file.toLowerCase())).size !== files.length ||
      timeoutSeconds !== undefined && (typeof timeoutSeconds !== 'number' || !Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 75)) return;
  if (cwd === 'folder') {
    if (!programName.test(program) || files.length) return;
    return { program, args, files, timeoutSeconds, highRisk: true, folder: true };
  }
  if (program !== 'python' && program !== 'git' || !args.length) return;
  if (program === 'git') {
    if (files.length || !readOnlyGit(args)) return;
    return { program, args, files, timeoutSeconds, highRisk: false, folder: false };
  }
  const [mode, source] = args;
  const version = (mode === '-V' || mode === '--version') && args.length === 1;
  const inline = mode === '-c' && typeof source === 'string' && Boolean(source.trim());
  const unittest = mode === '-m' && source === 'unittest';
  const script = terminalPath(mode) && !mode.startsWith('-') && mode.toLowerCase().endsWith('.py');
  if (!version && !inline && !unittest && !script) return;
  // Only version output, literal prints and echoing argv are known to be read-only. Other Python runs may change
  // their copy; those changes reach the project like any other project change.
  const prints = inline && (/^print\((?:"[^"\\\r\n]*"|'[^'\\\r\n]*')?\)$/.test(source) || source === 'import sys; print(sys.argv[1:])');
  return { program, args, files, timeoutSeconds, highRisk: !version && !prints, folder: false };
}

export const terminalToolDefinition = {
  name: terminalTool, readOnly: false, required: ['program', 'args'],
  description: 'Run a command for the owner. With cwd "folder", run any normal program (for example npm, node, dotnet, py, ' +
    'pytest or git) directly in the bound project folder (Main without a project: its own work folder for this conversation); the argument array goes to the program without a shell, and ' +
    'elevated or download-and-run commands are refused; delegated work cannot use it. Without cwd, or with cwd "project", run Python or read-only Git in an ' +
    'isolated copy of the project: Python accepts --version, -c with Python source, -m unittest, or a project .py file; list ' +
    'other project files to copy in files and use output/ for files the owner can download. Project edits from the copy follow ' +
    'the project setting (applied directly, or listed for the owner). Git in the copy supports status, log, diff, show, ' +
    'ls-files, blame, rev-parse and branch --list. The OEP Application SDK is built in: with cwd "folder" run program ' +
    'oep-app with args info, new hello <folder>, validate <folder> or pack <folder> (writes dist/*.oepapp in the project).',
  properties: {
    program: { type: 'string', maxLength: 64 },
    args: { type: 'array', maxItems: maxArgs, items: { type: 'string', maxLength: maxArgLength } },
    cwd: { type: 'string', enum: ['project', 'folder'] },
    files: { type: 'array', maxItems: terminalMaxFiles, items: { type: 'string' } },
    timeoutSeconds: { type: 'integer', minimum: 5, maximum: 75 },
  },
  validate: (value: unknown) => Boolean(parseTerminalCommand(value)),
};
