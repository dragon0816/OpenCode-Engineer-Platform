import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import { blockedExternalName } from '../runs/external-sources.ts';
import { scopedPath } from '../runs/workspace.ts';
import { ConfirmationCodes } from './confirmation-codes.ts';
import { objectRecord } from './tool-transport.ts';

export const terminalTool = 'oep_terminal';
const maxArgs = 48;
const maxArgLength = 4096;
export const terminalMaxFiles = 48;
const codePattern = /^[A-Z0-9]{6}$/;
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

export type TerminalCommand = {
  program: 'python' | 'git'; args: string[]; files: string[]; timeoutSeconds?: number; approval?: string; highRisk: boolean;
};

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
  if (!input || Object.keys(input).some(key => !['program', 'args', 'cwd', 'files', 'timeoutSeconds', 'approval'].includes(key))) return;
  const { program, args, cwd, files = [], timeoutSeconds, approval } = input;
  if (program !== 'python' && program !== 'git' || cwd !== undefined && cwd !== 'project' ||
      !Array.isArray(args) || !args.length || args.length > maxArgs || !args.every(arg => typeof arg === 'string' &&
        arg.length <= maxArgLength && arg.isWellFormed() && !arg.includes('\0')) ||
      Buffer.byteLength(JSON.stringify(args)) > 12_000 || !Array.isArray(files) || files.length > terminalMaxFiles ||
      !files.every(terminalPath) || new Set(files.map(file => file.toLowerCase())).size !== files.length ||
      timeoutSeconds !== undefined && (typeof timeoutSeconds !== 'number' || !Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 75) ||
      approval !== undefined && (typeof approval !== 'string' || !codePattern.test(approval))) return;
  if (program === 'git') {
    if (files.length || !readOnlyGit(args)) return;
    return { program, args, files, timeoutSeconds, approval, highRisk: false };
  }
  const [mode, source] = args;
  const version = (mode === '-V' || mode === '--version') && args.length === 1;
  const inline = mode === '-c' && typeof source === 'string' && Boolean(source.trim());
  const unittest = mode === '-m' && source === 'unittest';
  const script = terminalPath(mode) && !mode.startsWith('-') && mode.toLowerCase().endsWith('.py');
  if (!version && !inline && !unittest && !script) return;
  // Only version output, literal prints and echoing argv are known to be read-only. Every other Python invocation
  // can mutate its copy or try an absolute path, even when nothing in the outer argv looks like a delete or write.
  const prints = inline && (/^print\((?:"[^"\\\r\n]*"|'[^'\\\r\n]*')?\)$/.test(source) || source === 'import sys; print(sys.argv[1:])');
  return { program, args, files, timeoutSeconds, approval, highRisk: !version && !prints };
}

export const terminalToolDefinition = {
  name: terminalTool, readOnly: false, required: ['program', 'args'],
  description: 'Run Python or read-only Git in the isolated project copy. The argument array goes directly to the program. ' +
    'Python accepts --version, -c with Python source, -m unittest, or a project .py file. Specify other project files to copy in files. ' +
    'Use output/ for files the owner can download. Project edits go to the owner for review. ' +
    'Git supports status, log, diff, show, ls-files, blame, rev-parse and branch --list. ' +
    'If confirmationRequired is returned, ask the owner to use the confirmation shown in chat. When the owner sends it, ' +
    'repeat the exact invocation with approval set to the six characters from the owner’s message.',
  properties: {
    program: { type: 'string', enum: ['python', 'git'] },
    args: { type: 'array', maxItems: maxArgs, items: { type: 'string', maxLength: maxArgLength } },
    cwd: { type: 'string', enum: ['project'] },
    files: { type: 'array', maxItems: terminalMaxFiles, items: { type: 'string' } },
    timeoutSeconds: { type: 'integer', minimum: 5, maximum: 75 },
    approval: { type: 'string', pattern: codePattern.source },
  },
  validate: (value: unknown) => Boolean(parseTerminalCommand(value)),
};

type TerminalTurn = { owner: string; conversation: string; id: string; createdAt: number; text: string };
type PendingCommand = { fingerprint: string; turn: string; command: string };

export class TerminalApprovals {
  private readonly pending: ConfirmationCodes<PendingCommand>;

  constructor(now?: () => number) { this.pending = new ConfirmationCodes(now); }

  private key(owner: string, conversation: string) { return `${owner}:${conversation}`; }

  request(turn: TerminalTurn, fingerprint: string, command: string) {
    const key = this.key(turn.owner, turn.conversation);
    const pending = this.pending.get(key)?.value;
    if (pending?.turn === turn.id && pending.fingerprint === fingerprint) return;
    this.pending.issue(key, { turn: turn.id, fingerprint, command });
  }

  card(owner: string, conversation: string) {
    const entry = this.pending.get(this.key(owner, conversation));
    if (entry) return { command: entry.value.command, code: entry.code, expires: entry.expires };
  }

  consume(turn: TerminalTurn, fingerprint: string, code: string) {
    const typed = /^(?:確認執行|Confirm run)[ \t]+([A-Z0-9]{6})$/u.exec(turn.text.trim());
    return typed?.[1] === code && Boolean(this.pending.consume(this.key(turn.owner, turn.conversation), code, entry =>
      entry.value.fingerprint === fingerprint && entry.value.turn !== turn.id && entry.issuedAt < turn.createdAt));
  }
}

export function terminalFingerprint(command: TerminalCommand, revision: number | undefined, files: ReadonlyMap<string, Uint8Array>) {
  const contents = [...files].map(([name, data]) => [name, createHash('sha256').update(data).digest('hex')]);
  return createHash('sha256').update(JSON.stringify([command.program, command.args, command.timeoutSeconds, revision, contents])).digest('hex');
}
