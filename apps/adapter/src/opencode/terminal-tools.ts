import { win32 } from 'node:path';
import { blockedExternalName } from '../runs/external-sources.ts';
import { scopedPath } from '../runs/workspace.ts';
import { programBase } from './terminal-shell.ts';
import { objectRecord } from './tool-transport.ts';

export const terminalTool = 'oep_terminal';
const maxArgs = 48;
const maxArgLength = 4096;
export const terminalMaxFiles = 48;
/**
 * Time limits of one command, in seconds (owner decision 2026-12-16). A folder command may run up to 300 s: a cold-cache
 * `npm install` took about 85 s in the field and was ended at the old 75 s cap. A command that runs longer than one tool
 * call may wait (the broker's 80 s MCP deadline, unchanged) answers `running`, and the same call again keeps waiting
 * (`terminal-runs.ts`). The sandbox copy (`cwd: "project"`) has no such re-attach and keeps its 75 s chat cap.
 */
export const terminalLimits = { minSeconds: 5, maxSeconds: 300, defaultSeconds: 75, sandboxSeconds: 75 } as const;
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
  /** A folder inside the bound project folder to run in (`cwd: "folder"` only), relative, with `/` separators. */
  subfolder?: string;
};

/** Windows device names that open a device instead of a file or folder, also with extensions (`CON.tar.gz`). */
const reservedDevice = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

/**
 * The `subfolder` argument of a folder command, spelled as a plain relative folder of the project (owner decision
 * 2026-12-16): no drive (`C:`, also drive-relative `C:web`), no root or UNC start, no `.` or `..` part, no `:` (NTFS
 * streams), no device names, wildcards, control characters, or parts that end in a dot or space (Windows drops those).
 * Returns the folder with `/` separators, or undefined. Whether it exists, is a folder, and stays inside the project after
 * links and junctions are followed is checked at use (`resolveTerminalSubfolder`).
 */
export function terminalSubfolder(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 240 || !value.isWellFormed()) return;
  const parts = value.replace(/\x5c/g, '/').replace(/\/+$/, '').split('/');
  if (!parts[0] || parts.length > 16) return;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[\p{Cc}\p{Cf}<>:"|?*]/u.test(part) ||
        /[. ]$/.test(part) || /^ /.test(part) || reservedDevice.test(part)) return;
  }
  const normal = parts.join('/');
  return normal === '' ? undefined : normal;
}


const programName = /^[A-Za-z0-9][\w.+-]{0,63}$/;
const elevation = new Set(['runas', 'sudo', 'gsudo', 'psexec', 'psexec64']);
const powershell = /^(?:powershell|pwsh)(?:\.exe)?$/i;

/**
 * The two kinds of command the agent terminal never runs: anything elevated (administrator), and
 * Invoke-Expression-style download-and-run (`iex`, encoded PowerShell commands, or a download piped to a shell).
 */
export function refusedTerminalCommand(program: string, args: readonly string[]) {
  const text = args.join(' ');
  // Matched by the name Windows runs: `CMD.EXE`, `cmd.com` and a full path are `cmd` (review fix 2026-12-17).
  const base = programBase(program);
  const shell = base === 'cmd' ? args.findIndex(arg => /^\/[ck]$/i.test(arg)) : -1;
  return elevation.has(base) ||
    /(?:^|\s)[-\u2013\u2014\u2015]Verb(?::|\s+)['"]?RunAs\b/i.test(text) ||
    /\b(?:iex|Invoke-Expression)\b/i.test(text) ||
    powershell.test(base) && args.some(arg => encodedCommand.test(arg)) ||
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

/**
 * PowerShell's -EncodedCommand in every abbreviation it accepts (-e, -ec, -en, -enc, ...). PowerShell also reads the en
 * dash, em dash and horizontal bar (U+2013–U+2015) as `-` (review fix 2026-12-17).
 */
const encodedCommand = /^[-/\u2013\u2014\u2015]e(?:c|n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)?$/i;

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
    // The name Windows runs, as for the program itself: `runas.com`, `CMD.EXE` (review fix 2026-12-17).
    const name = (word: string) => programBase(word.replace(/"/g, '').replace(/^@+/, ''));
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
    const nested = started === 'cmd' ? rest.findIndex(word => /^\/[ck]$/i.test(word)) : -1;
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
  if (!input || Object.keys(input).some(key => !['program', 'args', 'cwd', 'files', 'timeoutSeconds', 'subfolder'].includes(key))) return;
  const { program, args, cwd, files = [], timeoutSeconds, subfolder } = input;
  if (typeof program !== 'string' || cwd !== undefined && cwd !== 'project' && cwd !== 'folder' ||
      !Array.isArray(args) || args.length > maxArgs || !args.every(arg => typeof arg === 'string' &&
        arg.length <= maxArgLength && arg.isWellFormed() && !arg.includes('\0')) ||
      Buffer.byteLength(JSON.stringify(args)) > 12_000 || !Array.isArray(files) || files.length > terminalMaxFiles ||
      !files.every(terminalPath) || new Set(files.map(file => file.toLowerCase())).size !== files.length ||
      timeoutSeconds !== undefined && (typeof timeoutSeconds !== 'number' || !Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < terminalLimits.minSeconds || timeoutSeconds > terminalLimits.maxSeconds)) return;
  if (cwd === 'folder') {
    if (!programName.test(program) || files.length) return;
    if (subfolder === undefined) return { program, args, files, timeoutSeconds, highRisk: true, folder: true };
    const folder = terminalSubfolder(subfolder);
    if (!folder) return;
    return { program, args, files, timeoutSeconds, highRisk: true, folder: true, subfolder: folder };
  }
  // The isolated copy has no subfolder, and one call there still ends within the broker's tool deadline.
  if (subfolder !== undefined || timeoutSeconds !== undefined && timeoutSeconds > terminalLimits.sandboxSeconds) return;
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
  description: 'Run a command for the owner. With cwd "folder", run any normal program (for example npm, npx, node, dotnet, py, ' +
    'pytest or git) directly in the bound project folder (Main without a project: its own work folder for this conversation); the argument array goes to the program without a shell, and ' +
    'elevated or download-and-run commands are refused; delegated work cannot use it. To run in a folder inside it, pass subfolder ' +
    '(relative, for example "web"); do not use cd for that. timeoutSeconds is 5-300 (default 75); give installs and builds 300. ' +
    'If the result says running, call again with exactly the same arguments to keep waiting; it is not started twice. ' +
    'program "cmd" with /c runs without asking only when every part is cd/pushd/popd inside the project, mkdir inside the project, ' +
    'echo, dir, type, where, set (read only), or npm, npx, pnpm, yarn, node, corepack, git, python, py, pip, dotnet or oep-app, ' +
    'joined by &&, || or &; anything else (del, rmdir, move, ren, > to a file, pipes, %VAR%, ^, start, call, for, other shells, ' +
    'paths outside the project) shows the owner an approval card and waits for their answer. program powershell, pwsh or another ' +
    'shell or script host always shows the card, except the Outlook Skill\'s oep-outlook-draft.ps1 helper run exactly as the ' +
    'Skill says; prefer npm, node, git or cmd for routine work. After a timeout or failure, check ' +
    'the folder, then rerunning the same command once is usually fine (npm reuses its cache); do not combine deleting files with ' +
    'installing in one command. Without cwd, or with cwd "project", run Python or read-only Git in an ' +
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
    subfolder: { type: 'string', maxLength: 240 },
    timeoutSeconds: { type: 'integer', minimum: terminalLimits.minSeconds, maximum: terminalLimits.maxSeconds },
  },
  validate: (value: unknown) => Boolean(parseTerminalCommand(value)),
};
