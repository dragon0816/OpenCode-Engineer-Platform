import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { geminiRunWithPolicy, type GeminiRunPolicy } from './external-cli.ts';
import { ensureCopyDirectory } from './external-copy.ts';
import { checkDirectory } from './workspace.ts';

const runsFolder = 'gemini-runs';
const policyName = 'tool-deny.toml';
const stalePolicyMs = 5 * 60_000;
// Gemini surrounds each serialized top-level argument with NULs and doubles Windows backslashes in JSON.
// Keep the directory prefix optional via an empty alternative. Gemini rejects nested quantifiers in policy regexes.
const geminiPath = String.raw`\x00"file_path":"(?:[^\x00]*(?:/|\\\\)|[a-zA-Z]:|)\.[gG][eE][mM][iI][nN][iI](?:/|\\\\|"\x00)`;

const separator = String.raw`(?:/|\\\\)`;
const anyCase = (text: string) => [...text].map(char => /[a-z]/i.test(char) ? `[${char.toLowerCase()}${char.toUpperCase()}]` :
  char.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('');
// One folder as Gemini serializes it: any letter case and either separator.
const geminiFolder = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]+/).map(anyCase).join(separator);
const writeTools = ['write_file', 'replace'];
// A pattern inside the file_path argument only. Each top-level argument sits between NULs, so the file content or the
// replaced text (`content`, `old_string`, `new_string`) never matches a path rule.
const inPath = (pattern: string) => String.raw`\x00"file_path":"[^\x00]*` + pattern;
// Path spellings that name another place than they seem to under Windows rules: `.` and `..` segments, doubled
// separators (which also covers \\?\ and \\.\ prefixes), 8.3 short names (`~`), a trailing dot or space in a name,
// a colon after the drive (alternate data streams), a relative path that starts by going up, and any `%`: Gemini
// percent-decodes a path before it writes (`a%2F..%2F..%2Fx`).
export const geminiWriteBypass = [
  inPath(separator + String.raw`\.\.?(?:/|\\\\|"\x00)`),
  String.raw`\x00"file_path":"\.\.(?:/|\\\\|"\x00)`,
  inPath(separator + separator),
  inPath('~'),
  // A name ending in a dot or space; a `.` segment after a separator is the first rule, and a leading `./` stays relative.
  inPath(String.raw`[^/\\\x00"][. ](?:/|\\\\|"\x00)`),
  String.raw`\x00"file_path":"[^\x00"]{2,}:`,
  inPath('%'),
];
// A percent escape in a read tool's arguments: Gemini decodes it, so `%2Eenv` would name `.env`.
const percentEscape = '%[0-9a-fA-F]{2}';
// The names the project copy used to leave out (blockedExternalName), wherever they appear in a read tool's arguments.
// A name may end in a dot, a space (Windows drops both) or a colon (an NTFS stream) as well as a separator or the quote.
const nameEnd = String.raw`(?:[./" :]|\\\\)`;
const secretName = String.raw`(?:/|\\\\|")(?:` + [
  String.raw`\.(?:` + ['git', 'env', 'ssh', 'claude', 'codex'].map(anyCase).join('|') + ')' + nameEnd,
  anyCase('.oep') + nameEnd,
  '(?:' + ['AGENTS', 'CLAUDE'].map(anyCase).join('|') + String.raw`)\.[mM][dD]` + nameEnd,
  anyCase('.mcp.json') + nameEnd,
  '(?:' + ['credentials', 'secrets'].map(anyCase).join('|') + ')' + nameEnd,
  String.raw`[^\x00"]*\.(?:` + ['pem', 'pfx', 'key'].map(anyCase).join('|') + ')' + nameEnd,
].join('|') + ')';
// A pattern inside the named arguments only (their whole value, a string or a list).
const inKeys = (keys: string, pattern: string) => String.raw`\x00"(?:${keys})":[^\x00]*` + pattern;
// The read and search tools and the arguments that name files. With folders read in place each of them is denied a
// secret-bearing name, a percent escape, an 8.3 short name (`~`: `ENV~1` is `.env`) and a colon after the drive (an NTFS
// stream: `.env::$DATA` is `.env`). grep_search's `pattern` is the text it looks for, so it is left out.
const readRules = [
  { tools: ['read_file', 'read_many_files', 'glob'], keys: 'file_path|absolute_path|dir_path|paths|include|exclude|pattern' },
  { tools: ['grep_search'], keys: 'dir_path|include_pattern' },
];

/**
 * Writes the run's tool policy. Besides the shell, memory and Gemini settings rules, Gemini may write only below its own
 * folder: an allow rule for plain paths there, above a deny rule for every other write, and below deny rules for path
 * spellings that could leave the folder. The project folder and allowed paths it reads in place (and the folder an
 * allowed file brings along) are therefore never written. Reading secret-bearing names is denied as the copy step used to
 * leave them out (DECISIONS 2026-12-07).
 */
export function stageGeminiPolicy(args: string[], policy: GeminiRunPolicy, cwd: string, readOnly: readonly string[] = []) {
  const index = args.indexOf('--exclude-tools');
  const tools = index === -1 ? [] : args[index + 1]?.split(',') ?? [];
  if (!tools.includes('run_shell_command') || !policy.flags.length) throw new Error('Missing Gemini shell deny rule or policy flag');
  const deny = { decision: 'deny', priority: 999 } as const;
  const rules: { toolName: string[]; decision: 'deny' | 'allow'; priority: number; argsPattern?: string }[] = [
    { toolName: tools, ...deny },
    { toolName: writeTools, ...deny, argsPattern: geminiPath },
    ...geminiWriteBypass.map(argsPattern => ({ toolName: writeTools, ...deny, argsPattern })),
    { toolName: writeTools, decision: 'allow', priority: 990, argsPattern: String.raw`\x00"file_path":"` + geminiFolder(cwd) + separator +
      String.raw`[^\x00"]+"\x00` },
    // write_file resolves a relative path against Gemini's current folder. A drive (also `C:x`, a colon as second
    // character), a leading separator or a leading `@` (Gemini strips it, so `@C:\x` would be absolute) is not relative.
    // `replace` looks a relative path up in every workspace folder, the project's too, so with folders read in place it
    // takes absolute paths here only. Gemini silently drops a rule with a lookahead, so the pattern spells this out.
    { toolName: readOnly.length ? ['write_file'] : writeTools, decision: 'allow', priority: 990,
      argsPattern: String.raw`\x00"file_path":"[^\x00"/\\@](?:"|[^\x00":][^\x00"]*")\x00` },
    { toolName: writeTools, decision: 'deny', priority: 980 },
    ...readOnly.length ? readRules.flatMap(({ tools: toolName, keys }) =>
      [secretName, percentEscape, '~', String.raw`"[^\x00"]{2,}:`].map(pattern => ({ toolName, ...deny, argsPattern: inKeys(keys, pattern) }))) : [],
  ];
  const include = args.flatMap((arg, position) => arg === '--include-directories' ? [arg, args[position + 1]] : []);
  const content = rules.map(rule =>
    '[[rule]]\n' + Object.entries(rule).map(([key, value]) => key + ' = ' + JSON.stringify(value) + '\n').join('')).join('\n');

  const runs = ensureCopyDirectory(policy.root, runsFolder);
  const directory = mkdtempSync(join(runs.root, `run-${process.pid}-`));
  const file = join(directory, policyName);
  const dispose = () => {
    try { unlinkSync(file); } catch { /* The file may never have been created. */ }
    try { rmdirSync(directory); } catch { /* A cleanup failure must preserve the run receipt. */ }
  };
  try {
    // Gemini splits option values on commas. The relative path avoids any comma in the shared data root.
    const path = relative(cwd, file);
    if (path.includes(',')) throw new Error('Gemini policy path contains a comma');
    writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
    // Gemini ignores an unreadable policy file, so read back exactly what it will load.
    if (readFileSync(resolve(cwd, path), 'utf8') !== content) {
      throw new Error('Gemini policy does not contain the expected deny rules');
    }
    const modelIndex = args.indexOf('--model', index + 2);
    const model = modelIndex === -1 ? [] : args.slice(modelIndex, modelIndex + 2);
    return { args: [...model, ...geminiRunWithPolicy(policy.flags, path), ...include], dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function cleanGeminiRunPolicies(root: string) {
  const runs = join(root, runsFolder);
  const cutoff = Date.now() - stalePolicyMs;
  let entries;
  try {
    if (!lstatSync(runs, { throwIfNoEntry: false })?.isDirectory()) return;
    checkDirectory(runs);
    entries = readdirSync(runs, { withFileTypes: true });
  } catch { return; }
  for (const entry of entries) {
    const match = /^run-(?:(\d{1,10})-)?[a-z0-9]{6}$/i.exec(entry.name);
    if (!entry.isDirectory() || !match) continue;
    const directory = join(runs, entry.name);
    try {
      const entryInfo = lstatSync(directory);
      if (!entryInfo.isDirectory() || entryInfo.mtimeMs >= cutoff) continue;
      // A live adapter can be preparing a run or waiting for the CLI to finish. A reused PID can defer cleanup.
      if (match[1]) {
        try { process.kill(Number(match[1]), 0); continue; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue; }
      }
      const current = checkDirectory(directory);
      if (current.mtimeMs >= cutoff) continue;
      const names = readdirSync(directory);
      // An OEP run directory contains at most its own policy. Never recurse or remove a link.
      if (names.length) {
        if (names.length !== 1 || names[0] !== policyName) continue;
        const file = join(directory, policyName);
        const info = lstatSync(file);
        if (!info.isFile() || info.nlink !== 1 || info.mtimeMs >= cutoff) continue;
        unlinkSync(file);
      }
      rmdirSync(directory);
    } catch { /* A later startup can retry an inaccessible folder. */ }
  }
}
