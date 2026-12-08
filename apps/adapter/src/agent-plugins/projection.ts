// How a plugin's parts become OEP objects for Gateway agents (PROPOSAL_APPLICATIONS_AND_PLUGINS C.3, C.6). Pure
// functions: names, the Skill text, command expansion and MCP command resolution. Nothing here runs a program.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { stringify } from 'yaml';
import { frontmatterPattern } from './format.ts';

/** OEP Skill names: kebab-case, at most 64 characters (capability-library `skillName`). */
export const skillNameLimit = 64;
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hash = (text: string, length: number) => createHash('sha256').update(text).digest('hex').slice(0, length);

const kebab = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The OEP Skill name of a plugin Skill: `<plugin>-<skill>`. A name over 64 characters is cut and ends with a 6-character
 * hash of the plugin and Skill; a name already taken (another plugin's Skill, an installed Skill) gets the same hash, and
 * a further number when even that is taken. The UI keeps showing `plugin:skill`.
 */
export function projectedSkillName(plugin: string, skill: string, taken: ReadonlySet<string>) {
  const base = kebab(`${plugin}-${skill}`) || 'plugin-skill';
  if (base.length <= skillNameLimit && skillName.test(base) && !taken.has(base)) return base;
  const suffix = hash(`${plugin.toLowerCase()}:${skill}`, 6);
  const head = (count: string) => base.slice(0, skillNameLimit - count.length - 1).replace(/-+$/, '');
  for (let attempt = 0; ; attempt++) {
    const tail = attempt ? `${suffix}-${attempt + 1}` : suffix;
    const candidate = `${head(tail)}-${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export type PluginVariables = { root: string; data: string; skillDir?: string; projectDir?: string;
  settings?: Readonly<Record<string, string>> };

/**
 * Substitutes the plugin variables (B.1) and non-sensitive `${user_config.KEY}` settings. Sensitive settings are never
 * placed in text; a reference to one that has no plain value stays as written.
 */
export function substituteVariables(text: string, variables: PluginVariables) {
  return text.replace(/\$\{(CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|CLAUDE_SKILL_DIR|CLAUDE_PROJECT_DIR|user_config\.([A-Za-z0-9_-]+))\}/g,
    (match, name: string, key?: string) => {
      if (key !== undefined) return variables.settings?.[key] ?? match;
      if (name === 'CLAUDE_PLUGIN_ROOT') return variables.root;
      if (name === 'CLAUDE_PLUGIN_DATA') return variables.data;
      if (name === 'CLAUDE_SKILL_DIR') return variables.skillDir ?? variables.root;
      return variables.projectDir ?? match;
    });
}

export function splitFrontmatter(text: string) {
  const source = text.replace(/^﻿/, '');
  const match = frontmatterPattern.exec(source);
  return match ? { header: match[1], body: source.slice(match[0].length) } : { header: '', body: source };
}

/** The line every plugin Skill carries about its scripts (C.6): only oep_terminal runs them, where the agent has it. */
export const scriptNote = 'Scripts and programs in this plugin run only through oep_terminal with cwd "folder" on the owner\'s own ' +
  'turn. If you do not have that tool, tell the owner that you can read the script paths but cannot run them.';

/**
 * The OEP Skill text of a plugin Skill (C.3). The frontmatter is rebuilt from the projected name and the description,
 * so `allowed-tools`, `model`, `context`, `agent`, `hooks` and other fields cannot steer OpenCode: the agent's own
 * per-turn permissions decide its tools. The body gets the plugin variables and the resource hint used by every Skill.
 */
export function pluginSkillText(input: { name: string; plugin: string; skill: string; description: string; body: string;
  resources: readonly string[] }) {
  const description = [...(input.description.trim() || `Skill ${input.skill} from the plugin ${input.plugin}.`)].slice(0, 1024).join('');
  const hint = input.resources.length ? `\n\nUse oep_file_read with skill "${input.name}" and resource set to the relative path to read an ` +
    'installed reference.\n' + input.resources.map(path => `- ${path}`).join('\n') + '\n' : '';
  const origin = `This Skill comes from the plugin ${input.plugin} (/${input.plugin}:${input.skill}). ${scriptNote}`;
  return { description, instructions: `---\n${stringify({ name: input.name, description })}---\n${input.body.trimEnd()}\n\n${origin}\n${hint}` };
}

/** Splits command arguments like a shell: spaces separate, quotes group (Claude Code `$ARGUMENTS[N]`). */
export function splitArguments(text: string) {
  const values: string[] = [];
  for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)) values.push(match[1]?.replace(/\\(.)/g, '$1') ?? match[2] ?? match[3]);
  return values;
}

/**
 * Expands a plugin command or user-invocable Skill body with its arguments (C.3): `$ARGUMENTS`, `$ARGUMENTS[N]` and `$N`
 * (0-based, as Claude Code documents them). When the body uses none of them, the arguments follow as `ARGUMENTS: …`, as in
 * Claude Code. `model` and `allowed-tools` in the frontmatter are ignored with the rest of the frontmatter.
 */
export function expandCommand(source: string, args: string, variables: PluginVariables) {
  const { body } = splitFrontmatter(source);
  const positional = splitArguments(args);
  let used = false;
  const expanded = substituteVariables(body, variables).replace(/\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS\b|\$(\d+)\b/g, (_match, indexed?: string, short?: string) => {
    used = true;
    const index = indexed ?? short;
    return index === undefined ? args : positional[Number(index)] ?? '';
  });
  return (used || !args.trim() ? expanded : `${expanded.trimEnd()}\n\nARGUMENTS: ${args}`).trim();
}

const insideFolder = (folder: string, target: string) => {
  const location = relative(folder, target);
  return Boolean(location) && location !== '..' && !location.startsWith('..' + sep) && !isAbsolute(location);
};

export type ResolvedProgram = { executable: string; args: string[] } | { missing: string };

function onPath(name: string, env: NodeJS.ProcessEnv) {
  const extensions = win32.extname(name) ? [''] : ['.exe', '.cmd', '.bat', ...(env.PATHEXT ?? '').split(';').map(item => item.toLowerCase())]
    .filter((item, index, all) => item && all.indexOf(item) === index);
  for (const folder of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    // Only local folders: a UNC folder on PATH would make OEP open SMB to another computer (phase 2 security review).
    if (!folder || !/^[a-z]:[\\/]/i.test(folder)) continue;
    for (const extension of extensions) {
      const candidate = join(folder, name + extension);
      try { if (statSync(candidate).isFile()) return candidate; }
      catch { /* Try the next location. */ }
    }
  }
}

/**
 * The program a `.cmd` shim made by npm's cmd-shim runs: `"%dp0%\node.exe" "%dp0%\node_modules\npm\bin\npx-cli.js" %*`.
 * The script is the last `%dp0%\…` path that is not the program itself; node comes from the shim's folder or PATH.
 */
function npmShim(shim: string, env: NodeJS.ProcessEnv) {
  let text: string;
  try { text = readFileSync(shim, 'utf8'); }
  catch { return; }
  const folder = dirname(shim);
  const scripts = [...text.matchAll(/"%~?dp0%?\\([^"%]+?\.(?:c?js|mjs))"/gi)].map(match => match[1]);
  const script = scripts.at(-1);
  if (!script) return;
  const target = resolve(folder, script);
  if (!insideFolder(folder, target)) return;
  const local = join(folder, 'node.exe');
  let node: string | undefined;
  try { if (statSync(local).isFile()) node = local; }
  catch { node = onPath('node', env); }
  if (!node || !node.toLowerCase().endsWith('.exe')) return;
  try { if (!statSync(target).isFile()) return; }
  catch { return; }
  return { executable: node, script: target };
}

/**
 * Resolves a stdio MCP `command` to an absolute `.exe`, because the custom MCP validator accepts only that (C.3):
 * a bare name (`node`, `python`, `uv`, `uvx`, `bun`, …) on PATH; an npm `.cmd` shim (`npx.cmd`) to node plus its script;
 * a path inside the plugin copy (`${CLAUDE_PLUGIN_ROOT}/bin/x.exe`). An absolute local `.exe` outside the copy is used
 * as written and not opened here. A UNC, device or relative path outside the copy is not resolved: the plugin detail
 * marks the program 「未檢查」 (registry `programCheck`) and no server is derived from it.
 */
export function resolveMcpProgram(command: string, args: readonly string[], root: string, env: NodeJS.ProcessEnv = process.env): ResolvedProgram {
  if (/^[\\/]{2}/.test(command) || /[*?"<>|\u0000-\u001f]/.test(command)) return { missing: command };
  if (/[\\/]/.test(command) || isAbsolute(command)) {
    const target = isAbsolute(command) ? resolve(command) : resolve(root, command);
    const extension = win32.extname(target).toLowerCase();
    if (insideFolder(root, target)) {
      try { if (!statSync(target).isFile()) return { missing: command }; }
      catch { return { missing: command }; }
      if (extension === '.exe') return { executable: target, args: [...args] };
      if (extension === '.cmd') {
        const shim = npmShim(target, env);
        return shim ? { executable: shim.executable, args: [shim.script, ...args] } : { missing: command };
      }
      return { missing: command };
    }
    // A relative path that leaves the copy (`../tool.exe`) is not resolved, whatever it points at.
    if (!isAbsolute(command)) return { missing: command };
    return /^[a-z]:[\\/]/i.test(target) && extension === '.exe' ? { executable: target, args: [...args] } : { missing: command };
  }
  if (/[:]/.test(command)) return { missing: command };
  const found = onPath(command, env);
  if (!found) return { missing: command };
  const extension = win32.extname(found).toLowerCase();
  if (extension === '.exe') return { executable: found, args: [...args] };
  if (extension === '.cmd' || extension === '.bat') {
    const shim = npmShim(found, env);
    if (shim) return { executable: shim.executable, args: [shim.script, ...args] };
  }
  return { missing: command };
}

/**
 * A 32-hex custom MCP ID for a plugin server, stable across updates and rollbacks so they keep its credentials and per-tool
 * switches. The install key (a random part chosen at each install) makes it, and so every credential name derived from
 * it, differ between installs: a later plugin with the same name never inherits secrets. A plugin installed before the
 * install key existed has none and keeps its earlier ID.
 */
export const pluginServerId = (plugin: string, server: string, installKey?: string | null) =>
  hash(`agent-plugin:${installKey ? installKey + ':' : ''}${plugin.toLowerCase()}:${server}`, 32);

/** The credential name of a plugin server value (OEP_MCP_<ID>_<NAME>, custom-mcp.ts). */
export const credentialReference = (id: string, name: string) => `OEP_MCP_${id.toUpperCase()}_${name.toUpperCase().replaceAll('-', '_')}`;

/** Whether a command's program or first argument lies inside the folder (C.6 terminal variables). */
export function commandInside(folder: string, program: string, args: readonly string[]) {
  return [program, args[0]].some(value => typeof value === 'string' && isAbsolute(value) && insideFolder(folder, resolve(value)));
}
