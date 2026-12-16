// The scope of `cmd /c <line>` in the agent terminal (owner decision 2026-12-16, docs/design/PROPOSAL_TERMINAL_SHELL.md).
// The owner's words: 「承認 agent 可用的 cmd 指令，如果有超過定義的權限，需經跳出卡片要求使用者的同意」. A line whose every part
// is inside the scope runs as before. Anything else is not refused: it waits for the owner's Allow on an approval card.
// Elevation and download-and-run stay refused before this (`refusedTerminalCommand`), card or not.
//
// This is a reader of what cmd.exe will run, not a sandbox: a program inside the scope (npm, node) can still change any
// file the owner can. It keeps shell built-ins that delete, move, redirect or reach outside the project behind the card.

import type { TerminalShellReason } from '../../../../packages/contracts/src/run.ts';

/** Quoting for one cmd.exe argument. */
export const cmdArgument = (value: string) => '"' + value.replace(/"/g, '""') + '"';
/** A cmd.exe operator given as an argument of its own: a command separator, a pipe, a group or a redirection. */
const cmdOperator = /^(?:&&?|\|\|?|[()]|\d?(?:>>?|<)(?:&\d|[^\s"&|<>^()]*))$/;
/** One word of a cmd.exe command. It is quoted only when cmd.exe would otherwise split it or read an operator in it. */
export const cmdWord = (value: string) => cmdOperator.test(value) || /^[^\s"&|<>^()]+$/.test(value) ? value : cmdArgument(value);

/** The text cmd.exe runs after /c: one argument as written, or several arguments as the words of the command. */
export function cmdCommandText(words: readonly string[]) {
  return words.length === 1 ? words[0] : words.map(cmdWord).join(' ');
}

export const cmdShell = /^cmd(?:\.exe)?$/i;

/**
 * A program name as Windows finds it, for matching: the last part of a path, lower case, without the extension PATHEXT
 * would add. `C:\Windows\System32\CMD.EXE`, `cmd.com` and `cmd` are all `cmd` (review fix 2026-12-17).
 */
export const programBase = (program: string) => program.replace(/^.*[\\/]/, '').toLowerCase().replace(/\.(?:exe|com|bat|cmd)$/, '');

/**
 * Shells and script hosts other than cmd.exe. OEP does not read what they run, so a direct call of one always waits for
 * the owner's Allow on the card (owner decision 2026-12-17 for PowerShell: 「PowerShell 一律跳卡片，Outlook 技能例外」;
 * the other shells for the same reason). The Outlook Skill's own helper script is the one exception (`outlookHelperCommand`).
 */
export const scriptHosts = new Set(['powershell', 'pwsh', 'powershell_ise', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'csh',
  'tcsh', 'wsl', 'cscript', 'wscript', 'mshta', 'conhost', 'rundll32', 'regsvr32', 'forfiles',
  // Windows programs that run other commands or code given to them (review fix 2026-12-17). dotnet covers builds.
  'cmstp', 'installutil', 'ftp', 'bitsadmin', 'schtasks', 'explorer', 'syncappvpublishingserver', 'pcalua', 'wmic', 'hh',
  'msbuild', 'msiexec', 'odbcconf', 'regasm', 'regsvcs', 'msxsl', 'scriptrunner', 'at']);

/** Why a cmd line needs the owner's answer. Each code has a plain-language sentence on the card. */
export type ShellReason = TerminalShellReason;
export type ShellVerdict = { kind: 'run' } | { kind: 'ask'; reason: ShellReason; segment: string };

/** Programs a cmd line may start without a card: the developer tools the owner's field test used, and OEP's SDK. */
export const shellPrograms = new Set(['npm', 'npx', 'pnpm', 'yarn', 'node', 'corepack', 'git', 'python', 'py', 'pip', 'dotnet', 'oep-app']);
const programSuffix = /\.(?:exe|cmd|bat|com)$/i;

/**
 * Whether a folder inside the project, given as its parts relative to the project folder, is still inside it once links
 * and junctions are followed. The caller checks the real folder; the default only knows the spelling.
 */
export type InsideCheck = (parts: readonly string[]) => boolean;

/** One command of a line, and the operator before it (`''` for the first). */
type Segment = { words: string[]; text: string; after: '' | '&' | '&&' | '||' };
class Ask extends Error {
  readonly reason: ShellReason;
  readonly segment: string;
  constructor(reason: ShellReason, segment: string) {
    super(reason);
    this.reason = reason;
    this.segment = segment;
  }
}

/**
 * Splits a cmd line into its commands at `&&`, `||` and `&`, and each command into words. Quotes keep operators literal.
 * Redirections that only discard output (`>nul`, `2>nul`, `2>&1`) are dropped; any other operator asks.
 */
function segments(line: string): Segment[] {
  const result: Segment[] = [];
  let words: string[] = [];
  let word = '';
  let quoted = false;
  let start = 0;
  let after: Segment['after'] = '';
  const endWord = () => { if (word) words.push(word); word = ''; };
  const endSegment = (end: number) => {
    endWord();
    const text = line.slice(start, end).trim();
    if (!words.length) throw new Ask('unparsed', text || line.trim());
    result.push({ words, text, after });
    words = [];
  };
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '\r' || char === '\n') throw new Ask('unparsed', line.trim());
    if (char === '"') { quoted = !quoted; word += char; continue; }
    if (quoted) { word += char; continue; }
    if (char === ' ' || char === '\t') { endWord(); continue; }
    if (char === '&' || char === '|') {
      const double = line[index + 1] === char;
      if (char === '|' && !double) throw new Ask('pipe', line.slice(start).trim());
      endSegment(index);
      after = double ? (char === '&' ? '&&' : '||') : '&';
      if (double) index++;
      start = index + 1;
      continue;
    }
    if (char === '(' || char === ')') throw new Ask('group', line.slice(start).trim());
    if (char === '<') throw new Ask('redirect', line.slice(start).trim());
    if (char === '>') {
      // `2>`: the stream number is the word just before, written against the operator.
      if (/^[12]$/.test(word)) word = '';
      let at = index + 1;
      if (line[at] === '>') at++;
      while (line[at] === ' ' || line[at] === '\t') at++;
      const target = /^(?:&[12]|nul)(?=$|[\s&|<>()])/i.exec(line.slice(at))?.[0];
      if (!target) throw new Ask('redirect', line.slice(start).trim());
      endWord();
      index = at + target.length - 1;
      continue;
    }
    word += char;
  }
  if (quoted) throw new Ask('unparsed', line.trim());
  endSegment(line.length);
  return result;
}

const unquote = (word: string) => word.replace(/"/g, '');
/** Device names, also with any extension after them (`CON.tar.gz` opens the console too). */
const device = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\xb9\xb2\xb3]|lpt[0-9\xb9\xb2\xb3])(?:\..*)?$/i;
/**
 * Characters that separate the arguments of cmd.exe's own commands besides spaces: `type a,C:\x` reads `C:\x` as well,
 * and so do `;`, `=` and some blank characters (review fix 2026-12-17). Quoted text keeps them.
 */
const builtinSeparator = /[,;=\v\f\xa0]/;
const unquotedText = (word: string) => word.replace(/"[^"]*(?:"|$)/g, '');
const builtins = new Set(['cd', 'chdir', 'pushd', 'popd', 'mkdir', 'md', 'dir', 'type', 'where']);
const drive = /^[A-Za-z]:/;
const rooted = /^[\\/~]/;
const parentPart = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
/**
 * A URL that is not a path. A `file://` URL names a path anywhere (`file:///C:/x`, `file://server/share`) and always
 * asks, also under a compound scheme (`git+file:///C:/repo`, review fix 2026-12-17); npm's `file:<path>` is checked as
 * the path after the colon.
 */
const url = /^(?!(?:[a-z][a-z\d+.-]*\+)?file:)[a-z][a-z\d+.-]*:\/\//i;
const fileUrl = /^(?:[a-z][a-z\d+.-]*\+)?file:\/\//i;

/**
 * Resolves a path written in a command against the line's current folder (parts relative to the project folder).
 * Undefined when it leaves the project: a drive (`C:`, `C:x`), a root (`\x`, `/x`), UNC, `~`, `..` above the project, a
 * stream (`:`), a device name, or a part Windows would trim.
 */
function resolve(current: readonly string[], value: string, wildcards = false): string[] | undefined {
  if (!value || drive.test(value) || rooted.test(value)) return;
  const parts = [...current];
  for (const part of value.split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return;
      parts.pop();
      continue;
    }
    if (/[\p{Cc}\p{Cf}:<>|"]/u.test(part) || !wildcards && /[*?]/.test(part) || /[. ]$/.test(part) || device.test(part)) return;
    parts.push(part);
  }
  return parts;
}

/**
 * The parts of a program argument that may name a path (review fixes 2026-12-17). Each is checked as a path against
 * the real project folder:
 * - the argument without a leading `@` (a response file: `dotnet build @C:\x.rsp`);
 * - the value of `name=value`, `--name=value`, `--name:value`, `/name:value` (`/p:OutDir=C:\x`) and `key:value`
 *   (`OutDir:C:\x`, `-f:link`): what follows each `:` that is not a drive letter's;
 * - what may follow a short option written together with it, after one or more option letters (`-Cweb`, `-qtlink`).
 * A URL other than `file:` is no path.
 */
function argumentValues(word: string) {
  const value = word.replace(/^@+/, '');
  if (url.test(value)) return [];
  const values: string[] = [];
  if (value.startsWith('--')) {
    const option = /^--[^=:]+[=:](.*)$/s.exec(value)?.[1];
    if (option) values.push(option);
  } else if (value.startsWith('-')) {
    for (let index = 2; index < value.length; index++) values.push(value.slice(index));
  } else if (/^\/[A-Za-z][\w.-]*:/.test(value)) {
    // A `/name:value` switch (dotnet, msbuild-style tools): its value is checked, the switch itself is no root path.
    values.push(value.slice(value.indexOf(':') + 1));
  } else values.push(value);
  for (const candidate of [...values]) {
    const equals = candidate.indexOf('=');
    if (equals > 0) values.push(candidate.slice(equals + 1));
  }
  for (const candidate of [...values]) {
    if (url.test(candidate)) continue;
    for (let at = candidate.indexOf(':'); at >= 0; at = candidate.indexOf(':', at + 1)) {
      if (at === 1 && /^[A-Za-z]/.test(candidate)) continue;
      values.push(candidate.slice(at + 1));
    }
  }
  return values;
}

/**
 * A program argument that names a path outside the project from any folder the command may run in. A value that reads
 * as a path inside the project is checked on the real folder too, so a junction inside the project that leads out
 * (`node link\evil.js`) asks. A value that is no path (code, a version, a name with `:`) is left alone. URLs are not
 * paths, except `file:` URLs, which always ask.
 */
function outsideArgument(folders: readonly (readonly string[])[], word: string, inside: InsideCheck) {
  return argumentValues(word).some(value => {
    if (!value || url.test(value)) return false;
    if (fileUrl.test(value) || drive.test(value) || rooted.test(value)) return true;
    return folders.some(current => {
      const target = resolve(current, value, true);
      if (!target) return parentPart.test(value);
      return !inside(target);
    });
  });
}

/**
 * Reads `cmd [/d] [/s] [/q] /c <line>` and says whether every command of the line is inside the scope. `start` is the
 * folder the line starts in (the command's subfolder), as parts relative to the project folder.
 *
 * The folder each command runs in is followed through cd, pushd and popd. cmd.exe runs the command after `&` or `||`
 * also when a `cd` before it failed (a folder that does not exist), so the earlier folder still counts (review fix
 * 2026-12-17): while every operator so far is `&&` the folder is known exactly; after the first `&` or `||`, a path must
 * stay inside the project from every folder the line has reached.
 */
export function cmdScope(args: readonly string[], start: readonly string[] = [], inside: InsideCheck = () => true): ShellVerdict {
  const at = args.findIndex(arg => /^\/c$/i.test(arg));
  const switches = at < 0 ? args : args.slice(0, at);
  const bad = switches.find(arg => !/^\/(?:[dsq]|v:off)$/i.test(arg));
  if (at < 0 || bad !== undefined) return { kind: 'ask', reason: 'switch', segment: bad ?? args.join(' ') };
  const line = cmdCommandText(args.slice(at + 1));
  try {
    if (!line.trim()) throw new Ask('unparsed', line);
    // `^` and `!` inside double quotes are plain text: cmd.exe reads no escape inside quotes, and OEP always starts it
    // with delayed expansion off (`/v:off`, `cmdShellLine`), also where the registry turns it on (review fix
    // 2026-12-17: `npx jest -t "^Login"`, `node -e "if (!ok) …"`). Outside quotes they still ask, and `%` always does.
    const bare = unquotedText(line);
    if (bare.includes('^')) throw new Ask('escape', line.trim());
    if (line.includes('%') || bare.includes('!')) throw new Ask('expansion', line.trim());
    // `exact` is the folder of the next command while the line has only `&&` so far; `reached` is every folder it may be.
    let exact: string[] | undefined = [...start];
    const reached = new Map<string, string[]>();
    const reach = (parts: string[]) => reached.set(JSON.stringify(parts.map(part => part.toLowerCase())), parts);
    reach([...start]);
    const stack: string[][] = [];
    for (const { words, text, after } of segments(line)) {
      if (after && after !== '&&') exact = undefined;
      const folders = exact ? [exact] : [...reached.values()];
      const [first, ...rest] = words.map(unquote);
      const name = first.replace(/^@+/, '').toLowerCase();
      const ask = (reason: ShellReason): never => { throw new Ask(reason, text); };
      const paths = (value: string, wildcards = false) => folders.map(current => {
        const target = resolve(current, value, wildcards);
        if (!target || !inside(target)) ask('outside');
        return target!;
      });
      if (builtins.has(name) && words.slice(1).some(word => builtinSeparator.test(unquotedText(word)))) ask('unparsed');
      if (name === 'cd' || name === 'chdir' || name === 'pushd') {
        const target = rest.filter(word => !/^\/d$/i.test(word)).join(' ');
        if (!target) {
          if (name === 'pushd') ask('unparsed');
          continue;
        }
        const next = paths(target);
        for (const folder of next) reach(folder);
        if (exact) {
          if (name === 'pushd') stack.push(exact);
          exact = next[0];
        }
      } else if (name === 'popd') {
        if (rest.length) ask('unparsed');
        // Every folder popd may return to was reached before.
        if (exact) exact = stack.pop() ?? exact;
      } else if (name === 'mkdir' || name === 'md') {
        if (!rest.length) ask('unparsed');
        for (const word of rest) paths(word);
      } else if (/^echo(?:$|[.:])/.test(name)) {
        // Text only: operators and redirections were read above.
      } else if (name === 'dir' || name === 'type') {
        for (const word of rest) if (!(name === 'dir' && /^\/[a-z:-]+$/i.test(word))) paths(word, true);
      } else if (name === 'where') {
        for (let index = 0; index < rest.length; index++) {
          const word = rest[index];
          if (/^\/r$/i.test(word)) paths(rest[++index] ?? ask('unparsed'));
          else if (/^\/[qft]$/i.test(word)) continue;
          else if (/[:\\/]/.test(word)) ask('outside');
        }
      } else if (name === 'set') {
        if (rest.length > 1 || rest.some(word => word.includes('=') || word.startsWith('/'))) ask('set');
      } else {
        const program = name.replace(programSuffix, '');
        if (/[\\/:]/.test(name) || !shellPrograms.has(program)) ask('command');
        for (const word of rest) if (outsideArgument(folders, word, inside)) ask('outside');
      }
    }
    return { kind: 'run' };
  } catch (error) {
    if (error instanceof Ask) return { kind: 'ask', reason: error.reason, segment: error.segment.slice(0, 500) };
    throw error;
  }
}

/**
 * Whether a folder command the assistant names directly needs the owner's Allow (review fix 2026-12-17, owner decision
 * 2026-12-17): `cmd` by its line (`cmdScope`); PowerShell and every other shell or script host always, except the
 * Outlook Skill's helper (`outlookHelper`, checked by the caller on the real file); any other program as before.
 */
export function folderCommandScope(program: string, args: readonly string[], start: readonly string[] = [],
  inside: InsideCheck = () => true, outlookHelper: () => boolean = () => false): ShellVerdict {
  const base = programBase(program);
  if (base === 'cmd') return cmdScope(args, start, inside);
  if (scriptHosts.has(base)) {
    if (base === 'powershell' && outlookHelper()) return { kind: 'run' };
    return { kind: 'ask', reason: 'shell', segment: [program, ...args].join(' ').slice(0, 500) };
  }
  return { kind: 'run' };
}
