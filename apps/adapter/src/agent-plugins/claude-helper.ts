// Plugins on the Claude Code helper, phase 4 of PROPOSAL_APPLICATIONS_AND_PLUGINS (C.4, C.5, C.6). A turn of an agent with
// enabled plugins loads each plugin natively with --plugin-dir, from a view OEP builds per run from the stored copy: no hooks,
// bin/, LSP servers, monitors, output styles, workflows or themes (helper-view.ts), the owner's plain settings substituted,
// and only the MCP servers whose program is the one trusted at consent (owner decision 2026-12-08: Claude Code starts the
// plugin's MCP servers itself in v1; OEP's MCP broker, folder grants and audit do not see those calls). A Claude Code older
// than claudePluginMinimum gets the mapped path instead: the Skills and an expanded command as text in the prompt.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import type { ClaudePlugins } from '../runs/external-cli.ts';
import type { PluginFiles } from './files.ts';
import { helperView } from './helper-view.ts';
import { splitFrontmatter, substituteVariables } from './projection.ts';

export type HelperMcpEntry = { type: 'stdio'; command: string; args: string[]; env: Record<string, string> } |
  { type: 'http' | 'sse'; url: string; headers: Record<string, string> };
/**
 * One MCP server of an enabled plugin, as the helper may start it.
 * - ready: the stored definition is on, its program is the one recorded at consent and its command line is safe.
 * - program-changed: the program is not the one trusted at consent (or no trust was recorded); paused until 信任目前版本.
 * - refused: a UNC, device or relative path in its command line, which would reach another computer or the helper's work folder.
 * - unavailable: not derived (program not found) or waiting for settings.
 */
export type HelperPluginServer = { name: string; state: 'ready' | 'program-changed' | 'refused' | 'unavailable'; entry?: HelperMcpEntry;
  secrets: readonly { name: string; reference: string }[]; deniedTools: readonly string[] };
export type HelperPlugin = { name: string; root: string; data: string; files: PluginFiles; manifest?: Record<string, unknown>;
  settings: Readonly<Record<string, string>>; servers: HelperPluginServer[]; skills: { name: string; path: string; description: string }[] };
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

const userConfigPattern = /\$\{user_config\.([A-Za-z0-9_-]+)\}/g;

/**
 * The view of one plugin for this run: helperView, the plain `${user_config.KEY}` values in its Markdown (a sensitive value
 * is never put in text the model reads), and a `.mcp.json` with the ready servers, their secrets filled in from `secrets`
 * (credential name → value). A server whose secret could not be read stays out.
 */
export function claudePluginView(plugin: HelperPlugin, secrets: Readonly<Record<string, string | undefined>>) {
  const files = helperView(plugin.files, { name: plugin.name, manifest: plugin.manifest });
  for (const [path, data] of files) {
    if (!/\.md$/i.test(path)) continue;
    const text = data.toString('utf8');
    const substituted = text.replace(userConfigPattern, (match, key: string) => plugin.settings[key] ?? match);
    if (substituted !== text) files.set(path, Buffer.from(substituted));
  }
  const servers: Record<string, HelperMcpEntry> = {};
  const included: HelperPluginServer[] = [];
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
    servers[server.name] = server.entry.type === 'stdio' ? { ...server.entry, env: { ...server.entry.env, ...filled } } :
      { ...server.entry, headers: { ...server.entry.headers, ...filled } };
    included.push(server);
  }
  if (included.length) files.set('.mcp.json', Buffer.from(JSON.stringify({ mcpServers: servers }, null, 2) + '\n'));
  return { files, included, paused };
}

const inside = (folder: string, target: string) => {
  const location = relative(folder, target);
  return Boolean(location) && location !== '..' && !location.startsWith('..' + sep) && !isAbsolute(location);
};

/**
 * Writes the views of a run's plugins under `<profile>/oep-plugins/<plugin>/` and returns what the CLI arguments need: one
 * --plugin-dir per plugin (also added as a readable, never editable folder, so the model can read a Skill's resources), the
 * allow rule of each server started, and the deny rules of the tools 能力 → MCP turned off. `readSecrets` is asked once for
 * every credential the ready servers use; a store that cannot be read leaves those servers out.
 */
export function stageClaudePlugins(profile: string, plugins: readonly HelperPlugin[],
  readSecrets: (names: string[]) => Record<string, string | undefined>): ClaudePlugins & { paused: PausedServer[] } {
  const references = [...new Set(plugins.flatMap(plugin => plugin.servers.filter(server => server.state === 'ready')
    .flatMap(server => server.secrets.map(({ reference }) => reference))))];
  let secrets: Record<string, string | undefined> = {};
  if (references.length) {
    try { secrets = readSecrets(references); }
    catch { /* The servers that need them stay out of this run. */ }
  }
  const folder = join(profile, 'oep-plugins');
  const dirs: string[] = [];
  const allow: string[] = [];
  const deny: string[] = [];
  const paused: PausedServer[] = [];
  for (const plugin of plugins) {
    const view = claudePluginView(plugin, secrets);
    const target = join(folder, plugin.name);
    for (const [path, data] of view.files) {
      const file = resolve(target, ...path.split('/'));
      if (!inside(target, file)) throw new Error('A plugin path left its view');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, data, { flag: 'wx', mode: path === '.mcp.json' ? 0o600 : 0o644 });
    }
    dirs.push(target);
    for (const server of view.included) {
      const name = claudeServerName(plugin.name, server.name);
      allow.push(`mcp__${name}`);
      deny.push(...server.deniedTools.map(tool => `mcp__${name}__${tool}`));
    }
    paused.push(...view.paused);
  }
  return { dirs, allow, deny, paused };
}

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
  if (command) parts.push(`OEP expanded the plugin command at the start of the owner's message. Follow it:\n\n${command}`);
  if (sections.length || skipped.length) {
    parts.push('Plugin Skills (外掛 Skill) of this agent. This Claude Code version cannot load plugins, so OEP gives them as text: ' +
      'follow a Skill when the owner\'s request matches it. Its scripts, MCP servers and agent templates are not available in this turn.\n\n' +
      sections.join('\n\n') + (skipped.length ? `\n\nNot included for size: ${skipped.join(', ')}.` : ''));
  }
  return parts.length ? '\n\n' + parts.join('\n\n') : '';
}
