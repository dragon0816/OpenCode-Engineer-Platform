import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from '@iarna/toml';
import { geminiRunWithPolicy, type GeminiRunPolicy } from './external-cli.ts';
import { ensureCopyDirectory } from './external-copy.ts';
import { checkDirectory } from './workspace.ts';

const runsFolder = 'gemini-runs';
const policyName = 'tool-deny.toml';
const stalePolicyMs = 5 * 60_000;
// Gemini surrounds each serialized top-level argument with NULs and doubles Windows backslashes in JSON.
// Keep the directory prefix optional via an empty alternative. Gemini rejects nested quantifiers in policy regexes.
const geminiPath = String.raw`\x00"file_path":"(?:[^\x00]*(?:/|\\\\)|[a-zA-Z]:|)\.[gG][eE][mM][iI][nN][iI](?:/|\\\\|"\x00)`;

export function stageGeminiPolicy(args: string[], policy: GeminiRunPolicy, cwd: string) {
  const index = args.indexOf('--exclude-tools');
  const tools = index === -1 ? [] : args[index + 1]?.split(',') ?? [];
  if (!tools.includes('run_shell_command') || !policy.flags.length) throw new Error('Missing Gemini shell deny rule or policy flag');
  const deny = { decision: 'deny', priority: 999 } as const;
  const rules = [
    { toolName: tools, ...deny },
    { toolName: ['write_file', 'replace'], ...deny, argsPattern: geminiPath },
  ];
  const content = rules.map(rule =>
    '[[rule]]\n' + Object.entries(rule).map(([key, value]) => key + ' = ' + JSON.stringify(value) + '\n').join('')).join('\n');

  const runs = ensureCopyDirectory(policy.root, runsFolder);
  const directory = mkdtempSync(join(runs.root, 'run-'));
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
    if (!isDeepStrictEqual(parse(readFileSync(resolve(cwd, path), 'utf8')), { rule: rules })) {
      throw new Error('Gemini policy does not contain the expected deny rules');
    }
    return { args: geminiRunWithPolicy(policy.flags, path), dispose };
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
    if (!entry.isDirectory() || !/^run-[a-z0-9]{6}$/i.test(entry.name)) continue;
    const directory = join(runs, entry.name);
    try {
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
