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

type Segment = { words: string[]; text: string };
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
  const endWord = () => { if (word) words.push(word); word = ''; };
  const endSegment = (end: number) => {
    endWord();
    const text = line.slice(start, end).trim();
    if (!words.length) throw new Ask('unparsed', text || line.trim());
    result.push({ words, text });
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
const device = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\xb9\xb2\xb3]|lpt[0-9\xb9\xb2\xb3])(?:\.[^.]*)?$/i;

/**
 * Resolves a path written in a command against the line's current folder (parts relative to the project folder).
 * Undefined when it leaves the project: a drive (`C:`, `C:x`), a root (`\x`, `/x`), UNC, `~`, `..` above the project, a
 * stream (`:`), a device name, or a part Windows would trim.
 */
function resolve(current: readonly string[], value: string, wildcards = false): string[] | undefined {
  if (!value || /^[A-Za-z]:/.test(value) || /^[\\/~]/.test(value)) return;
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

/** A program argument that names a path outside the project, also as the value of `--name=value`. URLs are not paths. */
function outsideArgument(current: readonly string[], word: string, inside: InsideCheck) {
  const candidates = [word];
  const equals = word.indexOf('=');
  if (equals > 0) candidates.push(word.slice(equals + 1));
  return candidates.some(value => {
    if (!value || /^[a-z][a-z\d+.-]*:\/\//i.test(value) || /^-/.test(value) && value === word && equals < 0) return false;
    if (/^[A-Za-z]:/.test(value) || /^[\\/~]/.test(value)) return true;
    if (!/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) return false;
    const target = resolve(current, value, true);
    return !target || !inside(target);
  });
}

/**
 * Reads `cmd [/d] [/s] [/q] /c <line>` and says whether every command of the line is inside the scope. `start` is the
 * folder the line starts in (the command's subfolder), as parts relative to the project folder.
 */
export function cmdScope(args: readonly string[], start: readonly string[] = [], inside: InsideCheck = () => true): ShellVerdict {
  const at = args.findIndex(arg => /^\/c$/i.test(arg));
  const switches = at < 0 ? args : args.slice(0, at);
  const bad = switches.find(arg => !/^\/[dsq]$/i.test(arg));
  if (at < 0 || bad !== undefined) return { kind: 'ask', reason: 'switch', segment: bad ?? args.join(' ') };
  const line = cmdCommandText(args.slice(at + 1));
  try {
    if (!line.trim()) throw new Ask('unparsed', line);
    if (line.includes('^')) throw new Ask('escape', line.trim());
    if (/[%!]/.test(line)) throw new Ask('expansion', line.trim());
    let current = [...start];
    const stack: string[][] = [];
    for (const { words, text } of segments(line)) {
      const [first, ...rest] = words.map(unquote);
      const name = first.replace(/^@+/, '').toLowerCase();
      const ask = (reason: ShellReason): never => { throw new Ask(reason, text); };
      const path = (value: string, wildcards = false) => {
        const target = resolve(current, value, wildcards);
        if (!target || !inside(target)) ask('outside');
        return target!;
      };
      if (name === 'cd' || name === 'chdir' || name === 'pushd') {
        const target = rest.filter(word => !/^\/d$/i.test(word)).join(' ');
        if (!target) {
          if (name === 'pushd') ask('unparsed');
          continue;
        }
        const next = path(target);
        if (name === 'pushd') stack.push(current);
        current = next;
      } else if (name === 'popd') {
        if (rest.length) ask('unparsed');
        current = stack.pop() ?? current;
      } else if (name === 'mkdir' || name === 'md') {
        if (!rest.length) ask('unparsed');
        for (const word of rest) path(word);
      } else if (/^echo(?:$|[.:])/.test(name)) {
        // Text only: operators and redirections were read above.
      } else if (name === 'dir' || name === 'type') {
        for (const word of rest) if (!(name === 'dir' && /^\/[a-z:-]+$/i.test(word))) path(word, true);
      } else if (name === 'where') {
        for (let index = 0; index < rest.length; index++) {
          const word = rest[index];
          if (/^\/r$/i.test(word)) path(rest[++index] ?? ask('unparsed'));
          else if (/^\/[qft]$/i.test(word)) continue;
          else if (/[:\\/]/.test(word)) ask('outside');
        }
      } else if (name === 'set') {
        if (rest.length > 1 || rest.some(word => word.includes('=') || word.startsWith('/'))) ask('set');
      } else {
        const program = name.replace(programSuffix, '');
        if (/[\\/:]/.test(name) || !shellPrograms.has(program)) ask('command');
        for (const word of rest) if (outsideArgument(current, word, inside)) ask('outside');
      }
    }
    return { kind: 'run' };
  } catch (error) {
    if (error instanceof Ask) return { kind: 'ask', reason: error.reason, segment: error.segment.slice(0, 500) };
    throw error;
  }
}
