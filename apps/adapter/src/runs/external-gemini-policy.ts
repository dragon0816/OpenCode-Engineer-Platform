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
    return { args: [...model, ...geminiRunWithPolicy(policy.flags, path)], dispose };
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
