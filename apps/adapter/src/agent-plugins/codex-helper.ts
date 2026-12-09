// Plugins on the Codex helper, phase 5 of PROPOSAL_APPLICATIONS_AND_PLUGINS (C.4.1, C.5, C.6). Codex keeps its own plugin
// feature off (`features.plugins=false`, `--ignore-user-config`), so OEP maps each part of an enabled plugin onto what
// `codex exec` already loads, per run, without touching the owner's ~/.codex:
//
// - Skills: written to `.agents/skills/<name>/` in the run's edit area, the only Skill folder Codex reads besides its own
//   home and the owner's ~/.agents (checked with `codex debug prompt-input` on 0.174.0: a parent folder's .agents/skills
//   is not read outside a Git repository). The edit area never counts them as helper edits (external-copy.ts). Only
//   SKILL.md and plain resources are copied, never Codex's own Skill metadata (codexSkillResource), and every Codex run
//   keeps `features.skill_mcp_dependency_install=false` (external-cli.ts).
// - Commands: expanded by OEP from the owner's own text, as for a Claude Code too old for plugins.
// - MCP servers: one `-c mcp_servers.<name>={…}` per ready server. Codex starts OEP's launcher (the same as phase 4, with
//   the same program trust by SHA-256 and the plugin's stored copy as working folder); the launcher's settings, secrets
//   included, travel in one environment variable that Codex forwards to that server only (`env_vars`) and that is
//   excluded from Codex's shell commands. Codex hands an MCP server only a short list of system variables plus those
//   (checked on 0.174.0), never the owner's whole environment.
// - Agent templates: Codex agent roles, `-c agents.<role>.description` and `.config_file` (a role file with only the
//   template's instructions and the parent's own sandbox and approval settings), from codexAgentRoleMinimum on; an older
//   Codex gets each template as a Skill instead (「以 Skill 方式提供」).
// - Hooks never run: the view has none and the run keeps `features.hooks=false`.
//
// As on Claude Code in v1 (owner decision 2026-12-08), these MCP calls do not go through OEP's MCP broker or audit.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { nodeChildEnvironment } from '../node-child.ts';
import { codexHelpTokenName } from '../help/helper-mcp.ts';
import { copyPathAllowed, stagedSkillsFolder, type StagedHelperFile } from '../runs/external-copy.ts';
import { claudeServerName, expandedCommandSection, launcherSpecs, pluginMcpLauncher, pluginTextView, readPluginSecrets, type HelperPlugin,
  type PausedServer } from './claude-helper.ts';
import { projectedSkillName, splitFrontmatter, substituteVariables } from './projection.ts';

/**
 * The oldest Codex whose `-c agents.<role>.description/config_file` OEP relies on. Checked offline on 0.174.0 with
 * `codex debug prompt-input` (no model call): the role is listed among spawn_agent's agent types with its description, and
 * the run's other settings are unchanged. Older versions get the agent templates as Skills.
 */
export const codexAgentRoleMinimum = '0.174.0';

/** How a Codex of this version gets plugin agent templates: as Codex agent roles, or as Skills; undefined when unknown. */
export function codexAgentMode(version?: string): 'roles' | 'skills' | undefined {
  const parts = version?.split('-')[0].split('.').map(Number);
  if (!parts || parts.length !== 3 || parts.some(part => !Number.isSafeInteger(part))) return;
  const want = codexAgentRoleMinimum.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    if (parts[index] !== want[index]) return parts[index] > want[index] ? 'roles' : 'skills';
  }
  return 'roles';
}

const textLimit = 24_000;
const descriptionLimit = 1_024;
const resourceLimit = 64 * 1024;
const resourcesPerSkill = 20;
const readableResource = (path: string) => /\.(?:md|txt|json|ya?ml|toml|csv|xml|html?|py|m?js|cjs|ts|ps1|sh)$/i.test(path);
const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 6);

/**
 * Whether a file of a plugin Skill, relative to its SKILL.md, is copied next to it in `.agents/skills`. Codex reads more
 * than SKILL.md there (checked on 0.174.0 with `codex debug prompt-input`): `agents/openai.yaml` can hide the Skill and
 * declare MCP servers that Codex would install and start outside OEP's program trust, and a nested SKILL.md is listed as a
 * Skill of its own with its frontmatter unchecked. Only plain text resources are copied: none in a folder named `agents`
 * or starting with a dot (`.mcp.json`, `.app.json`), no other SKILL.md and no `openai.yaml`. Everything stays readable in
 * the plugin's stored copy, which the Skill text names.
 */
export function codexSkillResource(relative: string) {
  const parts = relative.split('/');
  const name = parts.at(-1)!.toLowerCase();
  return readableResource(relative) && name !== 'skill.md' && !/^openai\.ya?ml$/.test(name) &&
    !parts.some(part => part.startsWith('.') || part.toLowerCase() === 'agents');
}

/** `base`, or when that name is taken (in any case) a name with a short hash of `key`, at most 64 characters. */
function uniqueName(base: string, key: string, taken: Set<string>) {
  let name = base;
  for (let attempt = 0; taken.has(name.toLowerCase()); attempt++) {
    name = `${base.slice(0, 57).replace(/_+$/, '')}_${hash(`${key}:${attempt}`)}`;
  }
  taken.add(name.toLowerCase());
  return name;
}

/** A Codex agent role name: `plugin_<plugin>_<agent>` in lower case, letters, digits and underscores, at most 64 characters. */
export function codexRoleName(plugin: string, agent: string) {
  const base = `plugin_${plugin}_${agent}`.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/_$/, '');
  return base.length <= 64 ? base : `${base.slice(0, 57).replace(/_+$/, '')}_${hash(`${plugin}:${agent}`)}`;
}

/** The Skill text Codex reads: only `name` and `description` in the frontmatter, so no other key can steer Codex. */
function skillText(name: string, description: string, body: string, origin: string) {
  const summary = [...(description.trim() || name)].slice(0, descriptionLimit).join('').replace(/\s+/g, ' ');
  return `---\n${stringify({ name, description: summary })}---\n${body.trimEnd()}\n\n${origin}\n`;
}

export type CodexPluginOptions = {
  /** Plugin agent templates as Codex agent roles ('roles') or as Skills ('skills'). */
  agents: 'roles' | 'skills';
  /** What the parent turn may read, repeated for its sub-agents (they do not see the parent's prompt). */
  accessRules?: string;
  /** The owner's `/plugin:command`, expanded by OEP from the owner's own text. */
  command?: string;
};

/** What a Codex run needs for its agent's plugins. `close` is the caller's: it removes `folder`. */
export type CodexPluginRun = {
  /** `-c` settings: the MCP servers, the agent roles and the shell exclusion of the servers' variables. */
  args: string[];
  /** The servers' launcher settings, one variable each, set on the Codex process and forwarded to that server only. */
  environment: Record<string, string>;
  /** The Skill files for the edit area (`.agents/skills/...`). */
  files: StagedHelperFile[];
  /** OEP's text after the owner's message: an expanded command and the names of the agent roles. */
  prompt: string;
  paused: PausedServer[];
  roles: string[];
};

const toml = (value: string) => JSON.stringify(value);
const tomlList = (values: readonly string[]) => `[${values.map(toml).join(', ')}]`;

/**
 * Builds the Codex run of an agent's plugins. Role files go to `<folder>/oep-plugin-agents/`, a folder of OEP's data that is
 * not the edit area: the sandboxed Codex reads but never writes it. `readSecrets` is asked once for the credentials of the
 * ready servers; a store that cannot be read leaves those servers out.
 */
export function stageCodexPlugins(folder: string, plugins: readonly HelperPlugin[],
  readSecrets: (names: string[]) => Record<string, string | undefined>, options: CodexPluginOptions,
  launcher = pluginMcpLauncher()): CodexPluginRun {
  const secrets = readPluginSecrets(plugins, readSecrets);
  const args: string[] = [];
  const environment: Record<string, string> = {};
  const files: StagedHelperFile[] = [];
  const paused: PausedServer[] = [];
  const roles: string[] = [];
  // Names that differ only in case or punctuation (`rev-x` and `rev_x`, plugin `a_b` server `c` and plugin `a` server
  // `b_c`) map to the same Codex key; the later one gets a hashed suffix instead of replacing or being dropped.
  const roleNames = new Set<string>();
  const serverNames = new Set<string>();
  const taken = new Set<string>();
  const skillFolder = (name: string) => {
    let folder = name;
    for (let attempt = 2; taken.has(folder); attempt++) folder = `${name}-${attempt}`;
    taken.add(folder);
    return folder;
  };
  const stage = (folderName: string, relative: string, data: Buffer) => {
    const path = `${stagedSkillsFolder}/${folderName}/${relative}`;
    if (copyPathAllowed(path)) files.push({ path, data });
  };
  for (const plugin of plugins) {
    const view = pluginTextView(plugin);
    const variables = { root: plugin.root, data: plugin.data, settings: plugin.settings };

    for (const skill of plugin.skills) {
      const prefix = skill.path === '.' ? '' : skill.path + '/';
      const main = [...view].find(([path]) => path.toLowerCase() === (prefix + 'SKILL.md').toLowerCase());
      if (!main) continue;
      const name = skill.projected ?? projectedSkillName(plugin.name, skill.name, taken);
      const folderName = skillFolder(name);
      // Codex reads the stored copy in place (it is read-only for its sandbox); the folder here holds the Skill text and
      // its small text resources, so references relative to SKILL.md resolve as well.
      const skillDir = prefix ? join(plugin.root, ...skill.path.split('/')) : plugin.root;
      const body = substituteVariables(splitFrontmatter(main[1].toString('utf8')).body, { ...variables, skillDir }).slice(0, textLimit);
      stage(folderName, 'SKILL.md', Buffer.from(skillText(folderName, skill.description, body,
        `This Skill comes from the plugin ${plugin.name} (/${plugin.name}:${skill.name}). All of its files, scripts included, are in ` +
        `${skillDir} (read-only).`)));
      if (!prefix) continue;
      let count = 0;
      for (const [path, data] of view) {
        if (!path.startsWith(prefix) || path === main[0] || !codexSkillResource(path.slice(prefix.length)) ||
          data.length > resourceLimit) continue;
        if (++count > resourcesPerSkill) break;
        stage(folderName, path.slice(prefix.length), data);
      }
    }

    const { ready, paused: left } = launcherSpecs(plugin, secrets);
    paused.push(...left);
    for (const { server, spec } of ready) {
      const name = uniqueName(claudeServerName(plugin.name, server.name), `${plugin.name}:${server.name}`, serverNames);
      const variable = `OEP_PLUGIN_MCP_TOKEN_${randomBytes(12).toString('hex').toUpperCase()}`;
      environment[variable] = JSON.stringify(spec);
      const env = Object.entries({ ...nodeChildEnvironment(), NODE_OPTIONS: '', NODE_PATH: '' }).map(([key, value]) => `${key} = ${toml(value)}`);
      args.push('-c', `mcp_servers.${name}={ command = ${toml(process.execPath)}, args = ${tomlList([launcher, '--env', variable])}, ` +
        `env = { ${env.join(', ')} }, env_vars = ${tomlList([variable])}, startup_timeout_sec = 30` +
        (server.deniedTools.length ? `, disabled_tools = ${tomlList(server.deniedTools)}` : '') + ' }');
    }

    for (const agent of plugin.agents ?? []) {
      const source = view.get(agent.path);
      if (!source) continue;
      const body = substituteVariables(splitFrontmatter(source.toString('utf8')).body, variables).slice(0, textLimit).trim();
      const label = `${plugin.name}:${agent.name}`;
      if (options.agents === 'skills') {
        const name = skillFolder(projectedSkillName(plugin.name, `agent-${agent.name}`, taken));
        stage(name, 'SKILL.md', Buffer.from(skillText(name, `Plugin agent ${label}: ${agent.description}`, body,
          `This is the agent template ${label} of the plugin ${plugin.name}, provided as a Skill because this Codex cannot start ` +
          'plugin agents: follow it yourself in this turn.')));
        continue;
      }
      const role = uniqueName(codexRoleName(plugin.name, agent.name), `${plugin.name}:${agent.name}`, roleNames);
      const instructions = [`You are the plugin agent ${label}, started by an OEP Codex turn.`, body,
        ...(options.accessRules ? [options.accessRules] : [])].join('\n\n');
      const directory = join(folder, 'oep-plugin-agents');
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const file = join(directory, `${role}.toml`);
      // The parent's own sandbox and approval settings, stated again so a role can never run with more.
      writeFileSync(file, [`developer_instructions = ${toml(instructions)}`, 'sandbox_mode = "workspace-write"', 'approval_policy = "never"',
        '', '[sandbox_workspace_write]', 'network_access = false', ''].join('\n'), { flag: 'wx', mode: 0o600 });
      const description = [...`Plugin agent ${label}. ${agent.description}`.replace(/\s+/g, ' ').trim()].slice(0, descriptionLimit).join('');
      args.push('-c', `agents.${role}.description=${toml(description)}`, '-c', `agents.${role}.config_file=${toml(file)}`);
      roles.push(role);
    }
  }
  const variables = Object.keys(environment);
  // The help bridge's own exclusion is kept: this setting replaces the list it set.
  if (variables.length) args.push('-c', `shell_environment_policy.exclude=${tomlList([codexHelpTokenName, ...variables])}`);
  const parts: string[] = [];
  if (options.command) parts.push(expandedCommandSection(options.command));
  if (roles.length) {
    parts.push('Plugin agents of this OEP agent are Codex agent roles. Start one with spawn_agent and agent_type set to its role when ' +
      `the owner's request matches it: ${roles.join(', ')}.`);
  }
  return { args, environment, files, prompt: parts.length ? '\n\n' + parts.join('\n\n') : '', paused, roles };
}
