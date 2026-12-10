// Parser and validator for the Claude Code plugin format (PROPOSAL_APPLICATIONS_AND_PLUGINS B.1, B.3).
// It reads files already held in memory and never runs anything. Reason texts follow `claude plugin validate` (2.1.337)
// where Claude Code refuses the same input; the duplicate-name rule is OEP's own, because OEP derives one object per name.
import { parseDocument } from 'yaml';
import { fileBytes, invalidPlugin, type PluginFileSet, reservedDevice } from './files.ts';

export type ComponentKind = 'skill' | 'command' | 'agent' | 'mcp' | 'hook' | 'lsp' | 'output-style' | 'workflow' | 'monitor' |
  'theme' | 'bin' | 'setting';
export type ComponentStatus = 'available' | 'claude-code-only' | 'unsupported' | 'missing-program';
export type PluginComponent = { kind: ComponentKind; name: string; status: ComponentStatus; details: Record<string, unknown> };
export type McpDetails = {
  transport: 'stdio' | 'http' | 'sse'; source: string;
  command?: string; args?: string[]; env?: Record<string, string>; commandLine?: string; downloads?: boolean;
  url?: string; headers?: Record<string, string>; userConfig: string[];
};
export type ParsedPlugin = {
  name: string;
  version?: string;
  manifest?: Record<string, unknown>;
  metadata: { displayName?: string; description?: string; author?: string; homepage?: string; repository?: string; license?: string;
    keywords?: string[] };
  components: PluginComponent[];
  warnings: string[];
  unknownKeys: string[];
};

export const manifestPath = '.claude-plugin/plugin.json';
const knownKeys = new Set(['$schema', 'name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license',
  'keywords', 'icon', 'engines', 'dependencies', 'network', 'userConfig', 'defaultEnabled', 'skills', 'commands', 'agents',
  'outputStyles', 'workflows', 'hooks', 'mcpServers', 'lspServers', 'experimental', 'channels']);
const defaultComponents = ['skills/', 'commands/', 'agents/', 'hooks/hooks.json', '.mcp.json', '.lsp.json', 'output-styles/',
  'workflows/', 'themes/', 'monitors/monitors.json', 'bin/', 'SKILL.md'];
/** Programs that download a package on first start (§F 5: allowed; the preview shows the exact command line). */
const downloaders = new Set(['npx', 'uvx', 'pipx', 'bunx', 'pnpx']);
export const frontmatterPattern = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const decoder = new TextDecoder('utf-8', { fatal: true });
/** Claude Code runs `!`command`` anywhere in a Skill or command body, and ```! blocks, before the model sees it. */
const preprocessingPattern = /!`|^[ \t]*```!/m;

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const typeName = (value: unknown) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const optionalString = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const join = (folder: string, name: string) => folder ? `${folder}/${name}` : name;

/** The frontmatter `hooks` of a Skill, command or agent, also when it comes in through a YAML merge key (`<<`). */
export function frontmatterHooks(fields: Record<string, unknown>) {
  if (fields.hooks !== undefined) return fields.hooks;
  return [fields['<<']].flat().find((value): value is Record_ => isRecord(value) && value.hooks !== undefined)?.hooks;
}

/** Why Claude Code (or OEP's folder layout) refuses this plugin name, or undefined. */
export function nameProblem(name: string) {
  if (!name) return 'name: Plugin name cannot be empty';
  if (/\s/.test(name)) return 'name: Plugin name cannot contain spaces. Use kebab-case (e.g., "my-plugin")';
  if (/[:@/\\\u0000-\u001f\u007f]/.test(name)) {
    return `name: Plugin name "${name}" is not kebab-case. Claude Code refuses a plugin with this name when it is loaded by path ` +
      '(such as --plugin-dir), and cannot install it from a marketplace that lists it under this name. The Claude.ai marketplace ' +
      'sync requires kebab-case (lowercase letters, digits, and hyphens only, e.g., "my-plugin").';
  }
  const lower = name.toLowerCase();
  const tokens = lower.split('-');
  const official = tokens.some((token, index) => token === 'official' &&
    ['claude', 'anthropic'].some(word => tokens[index - 1] === word || tokens[index + 1] === word));
  if (/^(?:claude-|anthropic-|anthropics-|cc-plugin-)/.test(lower) ||
    ['claude', 'anthropic', 'anthropics', 'claude-code', 'claude-mods'].includes(lower) || official) {
    return `name: Plugin name "${name}" is reserved: it passes as one of Anthropic's own. A third party's plugin name cannot start ` +
      'with "claude-", "anthropic-", "anthropics-", or "cc-plugin-", be "claude", "anthropic", "anthropics", "claude-code", or ' +
      '"claude-mods", or put "official" beside "claude" or "anthropic". Name it for what it does. If this is one of Anthropic\'s ' +
      'own plugins, validate the marketplace that lists it.';
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) {
    return `name: Plugin name "${name}" cannot be used by OEP. Use kebab-case (lowercase letters, digits, and hyphens only, ` +
      'e.g., "my-plugin"), at most 64 characters.';
  }
  if (reservedDevice.test(name)) return `name: Plugin name "${name}" cannot be used by OEP: ${deviceReason}`;
}

const deviceReason = 'it is a Windows device name (CON, PRN, AUX, NUL, COM1–COM9, LPT1–LPT9), so its folder cannot be stored.';

function quote(value: string) {
  return /^[\w@%+=:,./${}-]+$/.test(value) ? value : `"${value.replaceAll('"', '\\"')}"`;
}

export const commandLine = (command: string, args: readonly string[] = []) => [command, ...args].map(quote).join(' ');

const userConfigRefs = (values: readonly string[]) =>
  [...new Set(values.flatMap(value => [...value.matchAll(/\$\{user_config\.([A-Za-z0-9_-]+)\}/g)].map(match => match[1])))].sort();

export function parsePlugin(files: PluginFileSet, fallbackName: string): ParsedPlugin {
  const errors: string[] = [];
  const warnings: string[] = [];
  // Component paths match without regard to letter case: OEP stores plugins on NTFS, where Claude Code reading
  // hooks/hooks.json also opens Hooks/HOOKS.JSON. A case variant is therefore the component itself, listed and stripped
  // like it; the readers already refuse two paths that differ only in case, so each lower-case path names one file.
  const lowerPaths = new Map([...files.keys()].map(path => [path.toLowerCase(), path]));
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const has = (path: string) => lowerPaths.has(path.toLowerCase());
  const isFolder = (path: string) => path === '' ? files.size > 0 : [...lowerPaths.keys()].some(name => name.startsWith(path.toLowerCase() + '/'));
  const under = (folder: string) => [...lowerPaths].filter(([name]) => folder === '' || name.startsWith(folder.toLowerCase() + '/'))
    .map(([, path]) => path).sort();

  function text(path: string) {
    try { return decoder.decode(fileBytes(files.get(lowerPaths.get(path.toLowerCase()) ?? path)!)).replace(/^﻿/, ''); }
    catch {
      errors.push(`${path}: File is not UTF-8 text`);
      return undefined;
    }
  }

  function json(path: string, label: string) {
    const source = text(path);
    if (source === undefined) return undefined;
    try { return JSON.parse(source) as unknown; }
    catch (error) {
      errors.push(`${label}: Invalid JSON syntax: ${(error as Error).message}`);
      return undefined;
    }
  }

  function frontmatter(path: string, kind: string) {
    const source = text(path);
    if (source === undefined) return { fields: {} as Record_, body: '' };
    const match = frontmatterPattern.exec(source);
    if (!match) {
      if (kind === 'skill') warnings.push(`${path} frontmatter: No frontmatter block found. Add YAML frontmatter between --- delimiters ` +
        'at the top of the file to set description and other metadata.');
      return { fields: {} as Record_, body: source };
    }
    const document = parseDocument(match[1], { schema: 'core', uniqueKeys: true });
    const fields = document.errors.length ? undefined : document.toJS({ maxAliasCount: 0 }) as unknown;
    if (fields !== null && !isRecord(fields)) {
      errors.push(`${path} frontmatter: Invalid YAML frontmatter`);
      return { fields: {} as Record_, body: source };
    }
    return { fields: fields ?? {}, body: source.slice(match[0].length) };
  }

  // 1. The manifest, or the folder name when there is none.
  let manifest: Record_ | undefined;
  if (has(manifestPath)) {
    const value = json(manifestPath, 'json');
    if (value !== undefined && !isRecord(value)) errors.push('root: manifest must be an object');
    if (isRecord(value)) manifest = value;
    if (!manifest) throw invalidPlugin(errors.join('; '));
  } else if (has('.codex-plugin/plugin.json') || has('plugin.json')) {
    throw invalidPlugin('Codex and Agent Plugins manifests (.codex-plugin/plugin.json, plugin.json) are converted in a later OEP ' +
      'version. Add .claude-plugin/plugin.json to install this plugin now.');
  } else if (!defaultComponents.some(path => path.endsWith('/') ? isFolder(path.slice(0, -1)) : has(path))) {
    throw invalidPlugin('No plugin found: the folder has no .claude-plugin/plugin.json and no plugin component folders ' +
      '(skills, commands, agents, hooks, .mcp.json)');
  }
  const rawName = manifest ? manifest.name : fallbackName;
  if (typeof rawName !== 'string') errors.push(`name: Invalid input: expected string, received ${typeName(rawName)}`);
  const name = typeof rawName === 'string' ? rawName : '';
  const problem = typeof rawName === 'string' ? nameProblem(name) : undefined;
  if (problem) errors.push(manifest ? problem : problem + ' (the name comes from the folder name)');
  if (errors.length) throw invalidPlugin(errors.join('; '));

  const m = manifest ?? {};
  const unknownKeys = Object.keys(m).filter(key => !knownKeys.has(key)).sort();
  for (const key of unknownKeys) warnings.push(`${key}: Unknown field '${key}'. Claude Code ignores it at load time.`);
  if (m.version !== undefined && typeof m.version !== 'string') {
    errors.push(`version: Invalid input: expected string, received ${typeName(m.version)}`);
  } else if (typeof m.version === 'string' && reservedDevice.test(m.version.trim())) {
    errors.push(`version: Version "${m.version.trim()}" cannot be used by OEP: ${deviceReason}`);
  }
  for (const key of ['displayName', 'description', 'homepage', 'license'] as const) {
    if (m[key] !== undefined && typeof m[key] !== 'string') errors.push(`${key}: Invalid input: expected string, received ${typeName(m[key])}`);
  }
  const author = typeof m.author === 'string' ? m.author : isRecord(m.author) ? optionalString(m.author.name) : undefined;
  const repository = typeof m.repository === 'string' ? m.repository : isRecord(m.repository) ? optionalString(m.repository.url) : undefined;
  const keywords = Array.isArray(m.keywords) ? m.keywords.filter((word): word is string => typeof word === 'string').slice(0, 20) : undefined;
  const experimental = isRecord(m.experimental) ? m.experimental : {};

  /** Resolves component paths from the manifest. Each must start with "./" and stay inside the plugin. */
  function specPaths(key: string, value: unknown, label = key): string[] {
    const values = Array.isArray(value) ? value : [value];
    const paths: string[] = [];
    values.forEach((item, index) => {
      const at = Array.isArray(value) ? `${label}[${index}]` : label;
      if (typeof item !== 'string') {
        if (!isRecord(item)) errors.push(`${at}: Invalid input`);
        return;
      }
      if (!item.startsWith('./')) errors.push(`${label}: Invalid string: must start with "./"`);
      const relative = item.replace(/^\.\//, '').replace(/\/+$/, '');
      if (relative.split(/[\\/]/).includes('..')) {
        errors.push(`${Array.isArray(value) ? at : `${label}[0]`}: Path contains ".." which could be a path traversal attempt: ${item}`);
        return;
      }
      if (!item.startsWith('./')) return;
      if (!has(relative) && !isFolder(relative)) {
        errors.push(`${at}: Path not found: ${item}. The runtime loader will report this as a load failure.`);
        return;
      }
      paths.push(relative);
    });
    return paths;
  }

  const components: PluginComponent[] = [];
  const named = new Map<string, string>();
  function add(kind: ComponentKind, componentName: string, status: ComponentStatus, details: Record_, where: string, unique = true) {
    let final = componentName;
    const key = () => `${kind}\u0000${final.toLowerCase()}`;
    if (named.has(key())) {
      if (unique) {
        errors.push(`${kind === 'mcp' ? 'mcpServers' : kind + 's'}: Duplicate ${kind === 'mcp' ? 'MCP server' : kind} name ` +
          `"${componentName}": ${named.get(key())} and ${where}`);
        return;
      }
      for (let count = 2; named.has(key()); count++) final = `${componentName} #${count}`;
    }
    named.set(key(), where);
    components.push({ kind, name: final, status, details });
  }

  // 2. Skills: the default folder plus the manifest's paths; a root SKILL.md alone is one skill.
  const componentHooks: { kind: 'skill' | 'command' | 'agent'; name: string; hooks: unknown }[] = [];
  function addSkill(folder: string) {
    const path = join(folder, 'SKILL.md');
    const skillName = folder ? baseName(folder) : name;
    const { fields, body } = frontmatter(path, 'skill');
    const description = [optionalString(fields.description), optionalString(fields.when_to_use)].filter(Boolean).join(' ');
    const hooks = frontmatterHooks(fields);
    if (hooks !== undefined) componentHooks.push({ kind: 'skill', name: skillName, hooks });
    add('skill', skillName, 'available', {
      path: folder || '.', ...(description && { description }),
      ...(fields['user-invocable'] === false && { userInvocable: false }),
      ...(fields['disable-model-invocation'] === true && { modelInvocation: false }),
      ...(optionalString(fields['argument-hint']) && { argumentHint: optionalString(fields['argument-hint']) }),
      ...(preprocessingPattern.test(body) && { preprocessing: true }),
      ...(hooks !== undefined && { hooks: true }),
      resources: under(folder).filter(file => !same(file, path)).length,
    }, path);
  }
  function scanSkills(folder: string) {
    if (has(join(folder, 'SKILL.md'))) { addSkill(folder); return; }
    const children = new Set(under(folder).map(file => file.slice(folder ? folder.length + 1 : 0).split('/')[0]));
    for (const child of [...children].sort()) if (has(join(join(folder, child), 'SKILL.md'))) addSkill(join(folder, child));
  }
  if (isFolder('skills')) scanSkills('skills');
  if (m.skills !== undefined) {
    for (const path of specPaths('skills', m.skills)) {
      if (has(path)) {
        if (same(baseName(path), 'SKILL.md')) addSkill(parentOf(path));
        else errors.push(`skills: A skill path must be a folder or a SKILL.md file: ./${path}`);
      } else scanSkills(path);
    }
  }
  if (has('SKILL.md') && !components.some(({ kind }) => kind === 'skill')) addSkill('');

  // 3. Commands: the manifest's paths replace the default folder. Subfolders become ":" segments.
  const markdownUnder = (folder: string, recursive: boolean) => under(folder)
    .filter(file => /\.md$/i.test(file) && (recursive || same(parentOf(file), folder)));
  function addCommand(path: string, commandName: string) {
    const { fields, body } = frontmatter(path, 'command');
    const hooks = frontmatterHooks(fields);
    if (hooks !== undefined) componentHooks.push({ kind: 'command', name: commandName, hooks });
    add('command', commandName, 'available', { path, ...(hooks !== undefined && { hooks: true }),
      ...(preprocessingPattern.test(body) && { preprocessing: true }),
      ...(optionalString(fields.description) && { description: optionalString(fields.description) }),
      ...(optionalString(fields['argument-hint']) && { argumentHint: optionalString(fields['argument-hint']) }) }, path);
  }
  const commandPaths = m.commands !== undefined ? specPaths('commands', m.commands) : isFolder('commands') ? ['commands'] : [];
  for (const path of commandPaths) {
    if (has(path)) addCommand(path, baseName(path).replace(/\.md$/i, ''));
    else for (const file of markdownUnder(path, true)) addCommand(file, file.slice(path ? path.length + 1 : 0).replace(/\.md$/i, '').replaceAll('/', ':'));
  }

  // 4. Agents (OEP calls them agent templates, 智能體範本).
  const agentPaths = m.agents !== undefined ? specPaths('agents', m.agents) : isFolder('agents') ? ['agents'] : [];
  for (const path of agentPaths) {
    for (const file of has(path) ? [path] : markdownUnder(path, false)) {
      const { fields } = frontmatter(file, 'agent');
      if (fields.name !== undefined && typeof fields.name !== 'string') errors.push(`${file}: name must be a string`);
      const agentName = optionalString(fields.name) ?? baseName(file).replace(/\.md$/i, '');
      const listed = (value: unknown) => typeof value === 'string' ? value.split(',').map(item => item.trim()).filter(Boolean) :
        Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
      const ignored = ['permissionMode', 'hooks', 'mcpServers', 'initialPrompt'].filter(key => fields[key] !== undefined);
      const hooks = frontmatterHooks(fields);
      if (hooks !== undefined) componentHooks.push({ kind: 'agent', name: agentName, hooks });
      add('agent', agentName, 'available', { path: file, ...(hooks !== undefined && { hooks: true }),
        ...(optionalString(fields.description) && { description: optionalString(fields.description) }),
        ...(listed(fields.tools) && { tools: listed(fields.tools) }),
        ...(listed(fields.disallowedTools) && { disallowedTools: listed(fields.disallowedTools) }),
        ...(listed(fields.skills) && { skills: listed(fields.skills) }),
        ...(optionalString(fields.model) && { model: optionalString(fields.model) }),
        ...(typeof fields.maxTurns === 'number' && { maxTurns: fields.maxTurns }),
        ...(ignored.length && { ignored }) }, file);
    }
  }

  // 5. MCP servers: .mcp.json merged with the manifest's mcpServers (inline maps or JSON files).
  const serverMaps: [string, unknown][] = [];
  if (has('.mcp.json')) serverMaps.push(['.mcp.json', json('.mcp.json', '.mcp.json')]);
  for (const [index, value] of (Array.isArray(m.mcpServers) ? m.mcpServers : m.mcpServers === undefined ? [] : [m.mcpServers]).entries()) {
    const label = Array.isArray(m.mcpServers) ? `mcpServers[${index}]` : 'mcpServers';
    if (typeof value === 'string') for (const path of specPaths('mcpServers', value, label)) serverMaps.push([path, json(path, path)]);
    else if (isRecord(value)) serverMaps.push([manifestPath, value]);
    else errors.push(`${label}: Invalid input`);
  }
  for (const [source, raw] of serverMaps) {
    if (raw === undefined) continue;
    const map = isRecord(raw) && isRecord(raw.mcpServers) && Object.keys(raw).length === 1 ? raw.mcpServers : raw;
    if (!isRecord(map)) { errors.push(`${source}: MCP servers must be an object of named servers`); continue; }
    for (const [serverName, server] of Object.entries(map)) {
      const at = `mcpServers.${serverName}`;
      if (!isRecord(server)) { errors.push(`${at}: Invalid input`); continue; }
      const type = server.type ?? (server.command !== undefined ? 'stdio' : 'http');
      const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string');
      const stringMap = (value: unknown) => isRecord(value) && Object.values(value).every(item => typeof item === 'string');
      if (type === 'stdio') {
        if (typeof server.command !== 'string' || !server.command.trim()) { errors.push(`${at}.command: Invalid input: expected string`); continue; }
        if (server.args !== undefined && !strings(server.args)) { errors.push(`${at}.args: Invalid input: expected array of strings`); continue; }
        if (server.env !== undefined && !stringMap(server.env)) { errors.push(`${at}.env: Invalid input: expected object of strings`); continue; }
        const args = (server.args ?? []) as string[];
        const env = (server.env ?? {}) as Record<string, string>;
        const program = baseName(server.command.replaceAll('\\', '/')).replace(/\.(?:cmd|exe|bat)$/i, '').toLowerCase();
        const details: McpDetails = { transport: 'stdio', source, command: server.command, args, env, commandLine: commandLine(server.command, args),
          downloads: downloaders.has(program), userConfig: userConfigRefs([server.command, ...args, ...Object.values(env)]) };
        add('mcp', serverName, 'available', details, source);
      } else if (type === 'http' || type === 'sse' || type === 'streamable-http') {
        if (typeof server.url !== 'string' || !server.url.trim()) { errors.push(`${at}.url: Invalid input: expected string`); continue; }
        if (server.headers !== undefined && !stringMap(server.headers)) { errors.push(`${at}.headers: Invalid input: expected object of strings`); continue; }
        const headers = (server.headers ?? {}) as Record<string, string>;
        const details: McpDetails = { transport: type === 'sse' ? 'sse' : 'http', source, url: server.url, headers,
          userConfig: userConfigRefs([server.url, ...Object.values(headers)]) };
        add('mcp', serverName, 'available', details, source);
      } else errors.push(`${at}.type: Unsupported MCP server type "${String(type)}"`);
    }
  }

  // 6. Hooks: listed with their events and matchers, never run (D.4).
  function addHooks(source: string, raw: unknown, owner?: { kind: 'skill' | 'command' | 'agent'; name: string }) {
    const events = isRecord(raw) && isRecord(raw.hooks) ? raw.hooks : raw;
    // A Skill's hooks keep their plain "(skill)" label; command and agent hooks name their kind.
    const label = owner && (owner.kind === 'skill' ? owner.name : `${owner.kind} ${owner.name}`);
    const ownerDetail = owner && { [owner.kind]: owner.name };
    if (!isRecord(events)) {
      add('hook', label ? `(${label})` : source, 'unsupported', { source, ...ownerDetail, unreadable: true }, source, false);
      return;
    }
    for (const [event, entries] of Object.entries(events)) {
      for (const entry of Array.isArray(entries) ? entries : [entries]) {
        const matcher = isRecord(entry) && typeof entry.matcher === 'string' && entry.matcher ? entry.matcher : '';
        const types = isRecord(entry) && Array.isArray(entry.hooks) ?
          [...new Set(entry.hooks.map(hook => isRecord(hook) && typeof hook.type === 'string' ? hook.type : 'command'))] : [];
        add('hook', `${event} · ${matcher || '*'}${label ? ` (${label})` : ''}`, 'unsupported',
          { event, ...(matcher && { matcher }), types, source, ...ownerDetail }, source, false);
      }
    }
  }
  if (has('hooks/hooks.json')) addHooks('hooks/hooks.json', json('hooks/hooks.json', 'hooks/hooks.json'));
  for (const value of Array.isArray(m.hooks) ? m.hooks : m.hooks === undefined ? [] : [m.hooks]) {
    if (typeof value === 'string') for (const path of specPaths('hooks', value, 'hooks')) addHooks(path, json(path, path));
    else if (isRecord(value)) addHooks(manifestPath, value);
    else errors.push('hooks: Invalid input');
  }
  for (const { kind, name: owner, hooks } of componentHooks) addHooks(`${kind} ${owner}`, hooks, { kind, name: owner });

  // 7. Parts OEP lists as not supported in v1.
  const keyed = (kind: ComponentKind, source: string, raw: unknown) => {
    if (isRecord(raw)) for (const key of Object.keys(raw)) add(kind, key, 'unsupported', { source }, source, false);
  };
  if (has('.lsp.json')) keyed('lsp', '.lsp.json', json('.lsp.json', '.lsp.json'));
  for (const value of Array.isArray(m.lspServers) ? m.lspServers : m.lspServers === undefined ? [] : [m.lspServers]) {
    if (typeof value === 'string') for (const path of specPaths('lspServers', value)) keyed('lsp', path, json(path, path));
    else keyed('lsp', manifestPath, value);
  }
  const folderFiles = (kind: ComponentKind, key: unknown, folder: string, pattern: RegExp, recursive: boolean) => {
    const paths = key !== undefined ? specPaths(kind, key) : isFolder(folder) ? [folder] : [];
    for (const path of paths) {
      for (const file of has(path) ? [path] : under(path).filter(file => pattern.test(file) && (recursive || same(parentOf(file), path)))) {
        add(kind, file.slice(path === file ? parentOf(file).length : path.length).replace(/^\//, ''), 'unsupported', { path: file }, file, false);
      }
    }
  };
  folderFiles('output-style', m.outputStyles, 'output-styles', /\.md$/i, true);
  folderFiles('workflow', m.workflows, 'workflows', /\.[cm]?js$/i, false);
  folderFiles('theme', experimental.themes, 'themes', /./, true);
  if (has('monitors/monitors.json')) add('monitor', 'monitors/monitors.json', 'unsupported', { path: 'monitors/monitors.json' }, 'monitors', false);
  if (experimental.monitors !== undefined) add('monitor', 'plugin.json', 'unsupported', { source: manifestPath }, manifestPath, false);
  for (const file of under('bin')) add('bin', file.slice(4), 'unsupported', { path: file }, file, false);

  // 8. Settings the owner fills in when a plugin is enabled (phase 3); sensitive values go to secure entry.
  const declared = new Set<string>();
  if (m.userConfig !== undefined && !isRecord(m.userConfig)) errors.push('userConfig: Invalid input: expected object');
  for (const [key, option] of Object.entries(isRecord(m.userConfig) ? m.userConfig : {})) {
    if (!isRecord(option)) { errors.push(`userConfig.${key}: Invalid input`); continue; }
    declared.add(key);
    add('setting', key, 'available', {
      type: optionalString(option.type) ?? 'string', ...(optionalString(option.title) && { title: optionalString(option.title) }),
      ...(optionalString(option.description) && { description: optionalString(option.description) }),
      required: option.required === true, sensitive: option.sensitive === true,
      ...(option.sensitive !== true && option.default !== undefined && { default: option.default }),
    }, manifestPath);
  }
  for (const component of components) {
    for (const key of (component.details.userConfig as string[] | undefined) ?? []) {
      if (!declared.has(key)) warnings.push(`mcpServers.${component.name}: \${user_config.${key}} is not declared in userConfig`);
    }
  }

  if (errors.length) throw invalidPlugin(errors.join('; '));
  return {
    name,
    ...(typeof m.version === 'string' && m.version.trim() && { version: m.version.trim() }),
    ...(manifest && { manifest }),
    metadata: {
      ...(optionalString(m.displayName) && { displayName: optionalString(m.displayName) }),
      ...(optionalString(m.description) && { description: optionalString(m.description) }),
      ...(author && { author }), ...(optionalString(m.homepage) && { homepage: optionalString(m.homepage) }),
      ...(repository && { repository }), ...(optionalString(m.license) && { license: optionalString(m.license) }),
      ...(keywords?.length && { keywords }),
    },
    components,
    warnings,
    unknownKeys,
  };
}
