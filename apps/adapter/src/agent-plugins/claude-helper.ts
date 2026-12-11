// Plugins on the Claude Code helper, phase 4 of PROPOSAL_APPLICATIONS_AND_PLUGINS (C.4, C.5, C.6). A turn of an agent with
// enabled plugins loads each plugin natively with --plugin-dir, from a view OEP builds per run from the stored copy: no hooks,
// bin/, LSP servers, monitors, output styles, workflows or themes (helper-view.ts), the owner's plain settings substituted,
// and only the MCP servers whose program is the one trusted at consent (owner decision 2026-12-08: Claude Code starts the
// plugin's MCP servers itself in v1; OEP's MCP broker, folder grants and audit do not see those calls). A Claude Code older
// than claudePluginMinimum gets the mapped path instead: the Skills and an expanded command as text in the prompt.
//
// Claude Code never sees a plugin server's own command line, address, environment or secrets: each server in the view's
// .mcp.json is OEP's launcher (scripts/windows/plugin-mcp-launcher.mjs, inside OEP's install) with the path of a per-run
// settings file kept outside every folder the model may read. Claude Code ignores `cwd` in a plugin's .mcp.json (it would
// run the server in the helper's writable work folder) and expands `${VAR}` there from its own environment; the launcher
// starts the program in the plugin's stored copy with a minimal environment instead (review follow-up, DECISIONS).
import { randomBytes } from 'node:crypto';
import { chmodSync, constants, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { nodeChildEnvironment } from '../node-child.ts';
import { claudePathRule, type ClaudePlugins } from '../runs/external-cli.ts';
import { type PluginFileSet, StoredFile } from './files.ts';
import { helperView } from './helper-view.ts';
import { splitFrontmatter, substituteVariables } from './projection.ts';

/**
 * A plugin server as OEP's launcher starts it. stdio: the program trusted at consent (`sha256` is its recorded hash), its
 * arguments, the plugin's stored copy as working folder and its literal environment. remote: the address, its literal
 * headers and the limits the launcher's HTTPS client keeps, as for a Gateway agent (custom-mcp-remote.mjs).
 */
export type HelperMcpEntry = { type: 'stdio'; command: string; args: string[]; cwd: string; env: Record<string, string>; sha256: string } |
  { type: 'remote'; url: string; headers: Record<string, string>; localService: boolean;
    timeouts: { startup: number; catalog: number; execution: number } };
/**
 * One MCP server of an enabled plugin, as the helper may start it.
 * - ready: the stored definition is on, its program is the one recorded at consent and its command line is safe.
 * - program-changed: the program is not the one trusted at consent (or no trust was recorded); paused until 信任目前版本.
 * - refused: a UNC, device or relative path in its command line, which would reach another computer or the helper's work folder.
 * - variable: a `${…}` left after OEP filled in its own variables. Claude Code would fill it from the environment of the
 *   helper (a token in a host name would leave the computer in DNS); OEP never does, so the server cannot work as written.
 * - unavailable: not derived (program not found) or waiting for settings.
 */
export type HelperPluginServer = { name: string; state: 'ready' | 'program-changed' | 'refused' | 'variable' | 'unavailable'; entry?: HelperMcpEntry;
  secrets: readonly { name: string; reference: string }[]; deniedTools: readonly string[] };
/**
 * One enabled plugin as a helper run gets it. `skills[].projected` is the OEP Skill name the Gateway uses (`<plugin>-<skill>`,
 * made unique at install); `agents` are its agent templates (file path in the plugin and description), which the Codex
 * helper registers as agent roles (phase 5).
 */
export type HelperPlugin = { name: string; root: string; data: string; files: PluginFileSet; manifest?: Record<string, unknown>;
  settings: Readonly<Record<string, string>>; servers: HelperPluginServer[];
  skills: { name: string; path: string; description: string; projected?: string }[];
  agents?: { name: string; path: string; description: string }[] };
export type PausedServer = { plugin: string; server: string; reason: Exclude<HelperPluginServer['state'], 'ready'> | 'secret-missing' };

/** The MCP server name Claude Code gives a plugin server (`plugin:<plugin>:<server>`), as its tools and rules spell it. */
export const claudeServerName = (plugin: string, server: string) => `plugin_${plugin}_${server}`.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * Whether an MCP argument would make the server read another computer, a device, or a file relative to its working folder.
 * Claude Code ignores `cwd` in a plugin's `.mcp.json` (checked with 2.1.337), so a relative script runs from the helper's
 * own work folder, which the helper writes: it is refused rather than run. Absolute local paths, flags, package names and
 * URLs pass, as they do for Gateway agents.
 */
export function unsafeMcpArgument(argument: string) {
  const value = /^--?[\w-]+=/.test(argument) ? argument.slice(argument.indexOf('=') + 1) : argument;
  if (/^[\\/]{2}/.test(value) || /^[a-z]:(?![\\/])/i.test(value)) return true;
  if (/^[a-z]:[\\/]/i.test(value) || /^[a-z][\w+.-]*:\/\//i.test(value) || value.startsWith('-') || value.startsWith('@')) return false;
  return /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(value) || /^[^\s]+\.(?:m?js|cjs|ts|py|pyw|ps1|bat|cmd|exe|jar|sh)$/i.test(value);
}

/**
 * Whether Claude Code would expand this text from its own environment: `${VAR}` and `${VAR:-default}` in a plugin's
 * .mcp.json command, arguments, environment, address and headers (Claude Code docs, checked live with 2.1.337; there is
 * no escape). OEP's own variables (CLAUDE_PLUGIN_ROOT, CLAUDE_PLUGIN_DATA, user_config) are filled in before this check.
 */
export const claudeExpands = (value: string) => value.includes('${');

const userConfigPattern = /\$\{user_config\.([A-Za-z0-9_-]+)\}/g;

/** How Claude Code starts OEP's launcher for one server: the line written to the view's .mcp.json. */
export type McpLauncher = (spec: Record<string, unknown>) => { type: 'stdio'; command: string; args: string[]; env: Record<string, string> };

/**
 * The view of one plugin for this run: helperView, the plain `${user_config.KEY}` values in its Markdown (a sensitive value
 * is never put in text the model reads), and a `.mcp.json` whose ready servers are launcher lines from `launch`. Each spec
 * handed to `launch` holds the server and its secrets filled in from `secrets` (credential name → value); it never goes
 * into the view. A server whose secret could not be read stays out.
 */
export function claudePluginView(plugin: HelperPlugin, secrets: Readonly<Record<string, string | undefined>>, launch: McpLauncher) {
  const files = pluginTextView(plugin);
  const servers: Record<string, ReturnType<McpLauncher>> = {};
  const included: HelperPluginServer[] = [];
  const { ready, paused } = launcherSpecs(plugin, secrets);
  for (const { server, spec } of ready) {
    const line = launch(spec);
    // OEP's own paths go into the launcher line; one Claude Code would expand keeps the server out rather than run it.
    if ([line.command, ...line.args, ...Object.values(line.env)].some(claudeExpands)) {
      paused.push({ plugin: plugin.name, server: server.name, reason: 'variable' });
      continue;
    }
    servers[server.name] = line;
    included.push(server);
  }
  if (included.length) files.set('.mcp.json', Buffer.from(JSON.stringify({ mcpServers: servers }, null, 2) + '\n'));
  return { files, included, paused };
}

/**
 * The helper view of a plugin (helperView) with the owner's plain `${user_config.KEY}` values in its Markdown. A sensitive
 * value is never put in text the model reads. Shared by the Claude Code and Codex helpers.
 */
export function pluginTextView(plugin: HelperPlugin) {
  const files = helperView(plugin.files, { name: plugin.name, manifest: plugin.manifest });
  for (const [path, data] of files) {
    if (!/\.md$/i.test(path)) continue;
    const text = data.toString('utf8');
    const substituted = text.replace(userConfigPattern, (match, key: string) => plugin.settings[key] ?? match);
    if (substituted !== text) files.set(path, Buffer.from(substituted));
  }
  return files;
}

/**
 * What OEP's launcher (scripts/windows/plugin-mcp-launcher.mjs) is given for each ready server of a plugin: the program
 * trusted at consent, its arguments, the stored copy as working folder, its literal environment and its secrets filled in
 * from `secrets` (credential name → value); or the remote address and headers. A server that is not ready, or whose secret
 * could not be read, is listed in `paused` instead. Shared by the Claude Code and Codex helpers.
 */
export function launcherSpecs(plugin: HelperPlugin, secrets: Readonly<Record<string, string | undefined>>) {
  const ready: { server: HelperPluginServer; spec: Record<string, unknown> }[] = [];
  const paused: PausedServer[] = [];
  for (const server of plugin.servers) {
    if (server.state !== 'ready' || !server.entry) {
      if (server.state !== 'ready') paused.push({ plugin: plugin.name, server: server.name, reason: server.state });
      continue;
    }
    const values = server.secrets.map(({ name, reference }) => [name, secrets[reference]] as const);
    if (values.some(([, value]) => !value)) {
      paused.push({ plugin: plugin.name, server: server.name, reason: 'secret-missing' });
      continue;
    }
    const filled = Object.fromEntries(values) as Record<string, string>;
    const entry = server.entry;
    ready.push({ server, spec: entry.type === 'stdio'
      ? { server: { transport: 'stdio', command: [entry.command, ...entry.args] }, cwd: entry.cwd, sha256: entry.sha256, env: entry.env,
        secrets: filled }
      : { server: { transport: 'remote', url: entry.url, plainHeaders: entry.headers, localService: entry.localService,
        timeouts: entry.timeouts }, secrets: filled } });
  }
  return { ready, paused };
}

/** The credential names the ready servers of these plugins use, read once per run. */
export function pluginSecretReferences(plugins: readonly HelperPlugin[]) {
  return [...new Set(plugins.flatMap(plugin => plugin.servers.filter(server => server.state === 'ready')
    .flatMap(server => server.secrets.map(({ reference }) => reference))))];
}

/** Reads the secrets of a run's plugin servers once; a store that cannot be read leaves those servers out of the run. */
export function readPluginSecrets(plugins: readonly HelperPlugin[], readSecrets: (names: string[]) => Record<string, string | undefined>) {
  const references = pluginSecretReferences(plugins);
  if (!references.length) return {};
  try { return readSecrets(references); }
  catch { return {}; }
}

const inside = (folder: string, target: string) => {
  const location = relative(folder, target);
  return Boolean(location) && location !== '..' && !location.startsWith('..' + sep) && !isAbsolute(location);
};

/** OEP's plugin MCP launcher, part of OEP's install (never a folder the helper or a plugin can write). */
export const pluginMcpLauncher = () => atRepo('scripts', 'windows', 'plugin-mcp-launcher.mjs');

/**
 * Writes the views of a run's plugins under `<profile>/oep-plugins/<plugin>/` and returns what the CLI arguments need: one
 * --plugin-dir per plugin (also added as a readable, never editable folder, so the model can read a Skill's resources), the
 * allow rule of each server started, and the deny rules of the tools 能力 → MCP turned off. `readSecrets` is asked once for
 * every credential the ready servers use; a store that cannot be read leaves those servers out. Each server's settings and
 * secrets go to `<profile>/oep-plugin-servers/<random>.json`, which only the launcher reads: it is outside every view and
 * --add-dir folder, and its folder is also denied to Read by name.
 */
export function stageClaudePlugins(profile: string, plugins: readonly HelperPlugin[],
  readSecrets: (names: string[]) => Record<string, string | undefined>, launcher = pluginMcpLauncher()): ClaudePlugins & { paused: PausedServer[] } {
  // The servers whose secrets cannot be read stay out of this run.
  const secrets = readPluginSecrets(plugins, readSecrets);
  const folder = join(profile, 'oep-plugins');
  const specs = join(profile, 'oep-plugin-servers');
  // Claude Code runs this line as written; the launcher's own environment carries nothing a plugin chose.
  const launch: McpLauncher = spec => {
    mkdirSync(specs, { recursive: true, mode: 0o700 });
    const file = join(specs, randomBytes(16).toString('hex') + '.json');
    writeFileSync(file, JSON.stringify(spec), { flag: 'wx', mode: 0o600 });
    return { type: 'stdio', command: process.execPath, args: [launcher, file], env: { ...nodeChildEnvironment(), NODE_OPTIONS: '', NODE_PATH: '' } };
  };
  const dirs: string[] = [];
  const allow: string[] = [];
  const deny: string[] = [];
  const paused: PausedServer[] = [];
  for (const plugin of plugins) {
    const view = claudePluginView(plugin, secrets, launch);
    const target = join(folder, plugin.name);
    for (const [path, data] of view.files) {
      const file = resolve(target, ...path.split('/'));
      if (!inside(target, file)) throw new Error('A plugin path left its view');
      mkdirSync(dirname(file), { recursive: true });
      if (data instanceof StoredFile) {
        // A data file is copied by the file system, never read into memory; `${CLAUDE_PLUGIN_ROOT}` in a Skill still finds it.
        copyFileSync(data.file, file, constants.COPYFILE_EXCL);
        chmodSync(file, 0o644);
      } else writeFileSync(file, data, { flag: 'wx', mode: 0o644 });
    }
    dirs.push(target);
    for (const server of view.included) {
      const name = claudeServerName(plugin.name, server.name);
      allow.push(`mcp__${name}`);
      deny.push(...server.deniedTools.map(tool => `mcp__${name}__${tool}`));
    }
    paused.push(...view.paused);
  }
  if (allow.length) deny.push(`Read(${claudePathRule(specs)}/**)`);
  return { dirs, allow, deny, paused };
}

/** The owner's `/plugin:command`, expanded by OEP, as a section after the owner's message (mapped Claude Code and Codex). */
export const expandedCommandSection = (command: string) =>
  `OEP expanded the plugin command at the start of the owner's message. Follow it:\n\n${command}`;

/** How much of the prompt the mapped Skills may take; Skills that do not fit are named. */
export const mappedSkillBudget = 24_000;

/**
 * The mapped path for a Claude Code older than claudePluginMinimum (C.4): the plugin Skills as text, and the owner's
 * `/plugin:command` expanded by OEP (`command`), since that Claude Code runs in safe mode and loads no plugin. MCP servers
 * and agent templates are not offered there.
 */
export function mappedPluginPrompt(plugins: readonly HelperPlugin[], command?: string) {
  const sections: string[] = [];
  const skipped: string[] = [];
  let used = 0;
  for (const plugin of plugins) {
    for (const skill of plugin.skills) {
      const folder = skill.path === '.' ? '' : skill.path + '/';
      const file = [...plugin.files].find(([path]) => path.toLowerCase() === (folder + 'SKILL.md').toLowerCase())?.[1];
      if (!file) continue;
      const skillDir = folder ? join(plugin.root, ...skill.path.split('/')) : plugin.root;
      const body = substituteVariables(splitFrontmatter(file.toString('utf8')).body, { root: plugin.root, data: plugin.data, skillDir,
        settings: plugin.settings }).trim();
      const section = `### ${plugin.name}:${skill.name}\n${skill.description.trim()}\n\n${body}`;
      if (used + section.length > mappedSkillBudget) { skipped.push(`${plugin.name}:${skill.name}`); continue; }
      used += section.length;
      sections.push(section);
    }
  }
  const parts: string[] = [];
  if (command) parts.push(expandedCommandSection(command));
  if (sections.length || skipped.length) {
    parts.push('Plugin Skills (外掛 Skill) of this agent. This Claude Code version cannot load plugins, so OEP gives them as text: ' +
      'follow a Skill when the owner\'s request matches it. Its scripts, MCP servers and agent templates are not available in this turn.\n\n' +
      sections.join('\n\n') + (skipped.length ? `\n\nNot included for size: ${skipped.join(', ')}.` : ''));
  }
  return parts.length ? '\n\n' + parts.join('\n\n') : '';
}
