// Plugins (外掛) on Gateway agents, phase 3 of PROPOSAL_APPLICATIONS_AND_PLUGINS (C.2, C.3, C.6). A plugin is enabled per
// agent as a whole (agent_capabilities kind 'plugin', §F 9). What an agent gets is computed per turn from its own grants
// plus its enabled plugins, so turning a plugin off, updating or removing it changes all of its parts at once and never
// rewrites the agent's own Skill and MCP choices. No permission, approval or classification gate is added (C.7).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { secretMcpHeader } from '../../../../packages/mcp/header-policy.js';
import { payloadPath } from '../plugins/zip.ts';
import { blockedEnvironment, type CustomMcp, type CustomStdioMcp, environmentName, validateCustomRemoteMcp,
  validateCustomStdioMcp } from '../runs/custom-mcp.ts';
import type { CredentialEnvironment } from '../runs/custom-mcp-credentials.ts';
import { type McpFingerprint, type McpTrust, monitorMcpTrust } from '../runs/mcp-trust.ts';
import { claudeExpands, type HelperPlugin, type HelperPluginServer, unsafeMcpArgument } from './claude-helper.ts';
import { AgentPluginError, sha256 } from './files.ts';
import { type McpDetails, parsePlugin, type PluginComponent } from './format.ts';
import { commandInside, credentialReference, expandCommand, pluginServerId, pluginSkillText, projectedSkillName,
  resolveMcpProgram, splitFrontmatter, substituteVariables } from './projection.ts';
import type { AgentPluginRegistry } from './registry.ts';
import { ignoredTemplateKeys, type PluginAgentTemplate, templateTextLimit } from './subagent-template.ts';

type StoredServer = CustomMcp & { createdAt?: number; updatedAt?: number };
/** Which plugin version a `/plugin:command` was expanded from (see `expandTurn`). */
export type PluginCommandStamp = { plugin: string; command: string; digest: string };
export type PluginBindingStore = {
  customMcpServers(): StoredServer[];
  saveCustomMcp(definition: CustomMcp): unknown;
  removeCustomMcp(id: string): boolean;
  /** The agent-settings write path (WebStore), so turning a plugin on from the install dialog changes the agent revision. */
  agents(): { id: string; revision: number; state: string }[];
  agentBindings(id: string): { plugins: string[] };
  updateAgent(id: string, revision: number, settings: { plugins: string[] }, channelStatus: string): void;
};
type Setting = { key: string; type: string; title?: string; description?: string; required: boolean; sensitive: boolean; default?: unknown };
type SkillRow = { name: string; plugin: string; skill: string; description: string; instructions: string; files: string; user_invocable: number };

const resourceLimit = 64 * 1024;
const readableResource = (name: string) => payloadPath(name) && !/(?:^|\/)SKILL\.md$/i.test(name) &&
  /\.(?:md|txt|json|csv|tsv|ya?ml|toml)$/i.test(name);
const decoder = new TextDecoder('utf-8', { fatal: true });
/** The header OEP puts above an expanded plugin command (C.3). */
export const commandHeader = (plugin: string, command: string) => `執行外掛指令 /${plugin}:${command}`;
const commandPattern = /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,63}):([^\s/]+)(?:\s+([\s\S]*))?$/;
const timeouts = { startup: 60_000, catalog: 30_000, execution: 60_000 };
/** Credential name of a sensitive plugin setting itself; the values a server needs are derived from it. */
const settingReference = (plugin: string, key: string, installKey: string | null) =>
  credentialReference(pluginServerId(plugin, '\u0000settings', installKey), `UC_${key}`);
const userConfigKeys = (value: string) => [...value.matchAll(/\$\{user_config\.([A-Za-z0-9_-]+)\}/g)].map(match => match[1]);
/** `${NAME}` references that are not plugin variables or settings: values the owner enters as MCP credentials (C.3). */
const credentialVariables = (value: string) => [...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map(match => match[1])
  .filter(name => !/^CLAUDE_(?:PLUGIN_ROOT|PLUGIN_DATA|SKILL_DIR|PROJECT_DIR)$/.test(name));

export class AgentPluginBindings {
  private readonly db: DatabaseSync;
  private readonly registry: AgentPluginRegistry;
  private readonly store: PluginBindingStore;
  private readonly projects: readonly string[];
  private readonly reserved: () => Iterable<string>;
  private readonly environment: () => NodeJS.ProcessEnv;
  private readonly unchangedProgram?: ReturnType<typeof monitorMcpTrust>;
  fingerprint?: (path: string) => McpFingerprint;
  credentials?: CredentialEnvironment;

  constructor(db: DatabaseSync, registry: AgentPluginRegistry, store: PluginBindingStore, options: { projects: readonly string[];
    reservedSkillNames: () => Iterable<string>; fingerprint?: (path: string) => McpFingerprint; credentials?: CredentialEnvironment;
    /** The environment bare MCP commands are looked up in (PATH); tests pass their own. */
    environment?: () => NodeJS.ProcessEnv }) {
    this.db = db;
    this.registry = registry;
    this.store = store;
    this.projects = options.projects;
    this.reserved = options.reservedSkillNames;
    this.fingerprint = options.fingerprint;
    this.credentials = options.credentials;
    this.environment = options.environment ?? (() => process.env);
    // The same executable check 能力 → MCP uses, cached by file identity, so a sync does not re-hash unchanged programs.
    if (options.fingerprint) this.unchangedProgram = monitorMcpTrust(options.fingerprint);
  }

  private ready(name: string) {
    return this.db.prepare("SELECT name, state FROM agent_plugins WHERE name = ?").get(name) as { name: string; state: string } | undefined;
  }

  private components(name: string) {
    return (this.db.prepare('SELECT kind, name, status, details FROM agent_plugin_components WHERE plugin = ? ORDER BY rowid').all(name) as
      { kind: PluginComponent['kind']; name: string; status: PluginComponent['status']; details: string }[])
      .map(row => ({ ...row, details: JSON.parse(row.details) as Record<string, unknown> }));
  }

  /** Active agents the plugin is enabled on. */
  enabledOn(name: string) {
    return (this.db.prepare(`SELECT c.agent_id AS id FROM agent_capabilities c JOIN agents a ON a.id = c.agent_id
      WHERE c.kind = 'plugin' AND c.capability_id = ? COLLATE NOCASE AND c.enabled = 1 AND a.state = 'active' ORDER BY c.agent_id`)
      .all(name) as { id: string }[]).map(({ id }) => id);
  }

  /** The plugins enabled on an agent that are ready (an integrity failure gives the agent nothing). */
  enabledFor(agent: string) {
    return (this.db.prepare(`SELECT p.name FROM agent_capabilities c JOIN agent_plugins p ON p.name = c.capability_id COLLATE NOCASE
      WHERE c.kind = 'plugin' AND c.agent_id = ? AND c.enabled = 1 AND p.state = 'ready' ORDER BY p.name`).all(agent) as { name: string }[])
      .map(({ name }) => name);
  }

  /**
   * Turns plugins on for agents, as the install dialog's 「同時啟用於」 does. Unknown or archived agents are refused. It
   * saves through the agent-settings write path, so each agent's revision changes and a settings page opened before
   * gets the usual revision conflict instead of silently turning the plugin off again.
   */
  enable(name: string, agents: readonly string[]) {
    if (!agents.length) return;
    const plugin = this.ready(name);
    if (!plugin) throw new AgentPluginError('not-found');
    const current = new Map(this.store.agents().filter(({ state }) => state === 'active').map(agent => [agent.id, agent]));
    if (agents.some(agent => !current.has(agent))) throw new AgentPluginError('invalid', 'Choose active agents');
    for (const agent of agents) {
      const { plugins } = this.store.agentBindings(agent);
      if (plugins.some(item => item.toLowerCase() === plugin.name.toLowerCase())) continue;
      // Only the plugin list changes; the channel status matters only to a model-source change.
      this.store.updateAgent(agent, current.get(agent)!.revision, { plugins: [...plugins, plugin.name] }, 'available');
    }
  }

  // Settings (userConfig) ---------------------------------------------------------------------------------------------

  private declared(name: string): Setting[] {
    return this.components(name).filter(item => item.kind === 'setting').map(item => ({ key: item.name, ...item.details }) as Setting);
  }

  private stored(name: string) {
    return new Map((this.db.prepare('SELECT key, value FROM agent_plugin_settings WHERE plugin = ?').all(name) as { key: string; value: string }[])
      .map(({ key, value }) => [key, JSON.parse(value) as unknown]));
  }

  /** Plain (non-sensitive) setting values with their defaults, as text for substitution. */
  private plainSettings(name: string) {
    const stored = this.stored(name);
    const values: Record<string, string> = {};
    for (const setting of this.declared(name)) {
      if (setting.sensitive) continue;
      const value = stored.has(setting.key) ? stored.get(setting.key) : setting.default;
      if (value !== undefined && value !== null && value !== '') values[setting.key] = String(value);
    }
    return values;
  }

  private sensitiveKeys(name: string) {
    return new Set(this.declared(name).filter(({ sensitive }) => sensitive).map(({ key }) => key));
  }

  /** The settings form: plain values, and for sensitive ones only whether a value is saved. */
  settings(name: string) {
    const stored = this.stored(name);
    const installKey = this.registry.installKey(name);
    const sensitive = this.declared(name).filter(item => item.sensitive).map(item => settingReference(name, item.key, installKey));
    let configured = new Set<string>();
    try { configured = sensitive.length && this.credentials ? new Set(Object.entries(this.credentials.readCredentials(sensitive))
      .filter(([, value]) => Boolean(value)).map(([key]) => key)) : new Set(); }
    catch { /* Shown as not saved; the owner can enter it again. */ }
    return this.declared(name).map(setting => ({ ...setting, ...(setting.sensitive ? { configured: configured.has(settingReference(name, setting.key, installKey)) } :
      { value: stored.get(setting.key) ?? null }) }));
  }

  /**
   * Saves plugin settings. Plain values go to agent_plugin_settings; a sensitive value goes to the Windows credential
   * store through the MCP credential path (the existing secure entry). Every server value made from a sensitive setting
   * is written again when any setting it uses changed.
   */
  saveSettings(name: string, values: Record<string, unknown>) {
    const plugin = this.ready(name);
    if (!plugin) throw new AgentPluginError('not-found');
    const declared = new Map(this.declared(plugin.name).map(setting => [setting.key, setting]));
    const secrets: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      const setting = declared.get(key);
      if (!setting) throw new AgentPluginError('invalid', `Unknown setting ${key}`);
      if (setting.sensitive) {
        if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) {
          throw new AgentPluginError('invalid', `Enter a value for ${key}`);
        }
        secrets[key] = value;
        continue;
      }
      if (value === null || value === '') continue;
      const valid = setting.type === 'boolean' ? typeof value === 'boolean' : setting.type === 'number' ? typeof value === 'number' && Number.isFinite(value) :
        typeof value === 'string' && value.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(value);
      if (!valid) throw new AgentPluginError('invalid', `Invalid value for ${key}`);
    }
    if (Object.keys(secrets).length && !this.credentials) throw new AgentPluginError('invalid', 'The credential store is unavailable');
    const installKey = this.registry.installKey(plugin.name);
    for (const [key, value] of Object.entries(secrets)) this.credentials!.writeCredential(settingReference(plugin.name, key, installKey), value);
    const upsert = this.db.prepare(`INSERT INTO agent_plugin_settings VALUES (?, ?, ?)
      ON CONFLICT(plugin, key) DO UPDATE SET value = excluded.value`);
    const remove = this.db.prepare('DELETE FROM agent_plugin_settings WHERE plugin = ? AND key = ?');
    for (const [key, value] of Object.entries(values)) {
      if (declared.get(key)!.sensitive) continue;
      if (value === null || value === '') remove.run(plugin.name, key);
      else upsert.run(plugin.name, key, JSON.stringify(value));
    }
    // The server values first, so a server the save completes starts with them.
    this.writeDerivedCredentials(plugin.name, Object.keys(values));
    this.sync(plugin.name);
  }

  /** The sensitive settings of a plugin that have a saved value. A store that cannot be read counts as none saved. */
  private savedSecrets(name: string) {
    const keys = [...this.sensitiveKeys(name)];
    if (!keys.length || !this.credentials) return new Map<string, string>();
    const installKey = this.registry.installKey(name);
    let stored: Record<string, string | undefined> = {};
    try { stored = this.credentials.readCredentials(keys.map(key => settingReference(name, key, installKey))); }
    catch { /* Servers that need them stay pending until the store answers. */ }
    return new Map(keys.flatMap(key => {
      const value = stored[settingReference(name, key, installKey)];
      return value ? [[key, value] as const] : [];
    }));
  }

  /**
   * Writes each server value made from a sensitive setting (`Bearer ${user_config.token} ${user_config.region}`) as that
   * server's credential, when any setting the value uses changed, plain or sensitive, or for every such value after an
   * install, update or rollback ('all'), whose templates may differ. A value that still misses a setting is left until it is
   * complete: its server stays pending meanwhile.
   */
  private writeDerivedCredentials(name: string, changed: readonly string[] | 'all') {
    if (changed !== 'all' && !changed.length || !this.credentials) return;
    const sensitive = this.sensitiveKeys(name);
    if (!sensitive.size) return;
    const plain = this.plainSettings(name);
    const { root, data } = this.registry.paths(name);
    const installKey = this.registry.installKey(name);
    let saved: Map<string, string> | undefined;
    for (const component of this.components(name).filter(item => item.kind === 'mcp')) {
      const details = component.details as McpDetails;
      const id = pluginServerId(name, component.name, installKey);
      const entries = Object.entries(details.transport === 'stdio' ? details.env ?? {} : details.headers ?? {});
      for (const [key, template] of entries) {
        const used = userConfigKeys(template);
        if (!used.some(item => sensitive.has(item)) || credentialVariables(template).length) continue;
        if (changed !== 'all' && !used.some(item => changed.includes(item))) continue;
        saved ??= this.savedSecrets(name);
        if (used.some(item => sensitive.has(item) ? !saved!.has(item) : plain[item] === undefined)) continue;
        const value = substituteVariables(template, { root, data, settings: { ...plain,
          ...Object.fromEntries(used.filter(item => sensitive.has(item)).map(item => [item, saved!.get(item)!])) } });
        this.credentials.writeCredential(credentialReference(id, key), value);
      }
    }
  }

  /**
   * Every credential name an install of the plugin owns: its sensitive settings, and each value of its servers (made from a
   * setting, or entered in 能力 → MCP for a `${VAR}`), whether or not the server is currently derived.
   */
  private secretNames(name: string) {
    const installKey = this.registry.installKey(name);
    const names = new Set(this.declared(name).filter(({ sensitive }) => sensitive).map(({ key }) => settingReference(name, key, installKey)));
    for (const component of this.components(name).filter(item => item.kind === 'mcp')) {
      const details = component.details as McpDetails;
      const id = pluginServerId(name, component.name, installKey);
      for (const key of Object.keys(details.transport === 'stdio' ? details.env ?? {} : details.headers ?? {})) names.add(credentialReference(id, key));
    }
    for (const server of this.store.customMcpServers().filter(item => item.plugin?.name.toLowerCase() === name.toLowerCase())) {
      for (const { reference } of server.environment) names.add(reference);
    }
    // Only names the credential store accepts (OEP_MCP_<ID>_<NAME>); a header such as `1x` never had a credential.
    return [...names].filter(reference => /^OEP_MCP_[A-F0-9]{32}_[A-Z_][A-Z0-9_]{0,63}$/.test(reference));
  }

  /**
   * 移除外掛: collects the plugin's secrets while its record exists and returns what deletes them once it is gone (D.2).
   * They go whether or not 保留外掛資料 is checked: that option keeps the data folder only, and the plain settings next to
   * these secrets are removed with the record. Unlike an ordinary removed MCP server, whose credentials stay for a restored
   * definition, a plugin's secrets would otherwise outlive the plugin the owner removed.
   */
  forgetSecrets(name: string) {
    const names = this.secretNames(name);
    return () => {
      if (!names.length) return;
      if (!this.credentials) throw new AgentPluginError('invalid', 'The credential store is unavailable');
      for (const reference of names) this.credentials.writeCredential(reference, null);
    };
  }

  // Projection --------------------------------------------------------------------------------------------------------

  /**
   * Rebuilds what a plugin derives (B.3 step 5): its Skills in the Skill library, the names of its commands and its
   * plugin-owned custom MCP servers. `consent` is true after an install, update, rollback or 信任目前版本: those are the
   * owner's confirmation, so a server's executable is trusted then (C.3 Trust). Otherwise an existing trust is kept, and a
   * trust that the executable check marked changed stays paused.
   */
  sync(name: string, consent = false) {
    const plugin = this.ready(name);
    const servers = this.store.customMcpServers().filter(server => server.plugin?.name.toLowerCase() === name.toLowerCase());
    if (!plugin) {
      for (const server of servers) this.store.removeCustomMcp(server.id);
      this.db.prepare('DELETE FROM agent_plugin_skills WHERE plugin = ?').run(name);
      this.db.prepare('DELETE FROM agent_plugin_settings WHERE plugin = ?').run(name);
      return;
    }
    const ready = plugin.state === 'ready';
    const components = this.components(plugin.name);
    const { root, data } = this.registry.paths(plugin.name);
    const settings = this.plainSettings(plugin.name);
    const derive = this.db.prepare('UPDATE agent_plugin_components SET derived_id = ? WHERE plugin = ? AND kind = ? AND name = ?');
    this.db.exec('SAVEPOINT agent_plugin_skills');
    try {
      this.db.prepare('DELETE FROM agent_plugin_skills WHERE plugin = ?').run(plugin.name);
      const taken = new Set<string>([...this.reserved(),
        ...(this.db.prepare('SELECT name FROM installed_skills').all() as { name: string }[]).map(row => row.name),
        ...(this.db.prepare('SELECT name FROM agent_plugin_skills').all() as { name: string }[]).map(row => row.name)]);
      const insert = this.db.prepare('INSERT INTO agent_plugin_skills VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const component of components.filter(item => item.kind === 'skill')) {
        const skill = ready ? this.readSkill(plugin.name, component, root, data, settings, taken) : undefined;
        if (skill) {
          taken.add(skill.name);
          insert.run(skill.name, plugin.name, component.name, skill.description, skill.instructions, skill.files, skill.userInvocable ? 1 : 0);
        }
        derive.run(skill?.name ?? null, plugin.name, 'skill', component.name);
      }
      for (const component of components.filter(item => item.kind === 'command')) {
        derive.run(ready ? `${plugin.name}:${component.name}` : null, plugin.name, 'command', component.name);
      }
      this.db.exec('RELEASE agent_plugin_skills');
    } catch (error) {
      this.db.exec('ROLLBACK TO agent_plugin_skills');
      this.db.exec('RELEASE agent_plugin_skills');
      throw error;
    }
    const enabledAgents = this.enabledOn(plugin.name).length;
    const installKey = this.registry.installKey(plugin.name);
    if (consent && ready) {
      // The new version's templates may use the saved settings differently.
      try { this.writeDerivedCredentials(plugin.name, 'all'); }
      catch (error) { console.error(`Plugin ${plugin.name} settings could not be applied: ${(error as Error).message}`); }
    }
    // A server that uses a sensitive setting stays pending until that setting has a value, like a missing plain one.
    const sensitive = this.sensitiveKeys(plugin.name);
    const saved = ready && components.some(item => item.kind === 'mcp' && ((item.details as McpDetails).userConfig ?? [])
      .some(key => sensitive.has(key))) ? new Set(this.savedSecrets(plugin.name).keys()) : new Set<string>();
    const kept = new Set<string>();
    for (const component of components.filter(item => item.kind === 'mcp')) {
      const id = pluginServerId(plugin.name, component.name, installKey);
      const existing = servers.find(server => server.id === id);
      const definition = ready ? this.serverDefinition(plugin.name, component, id, root, data, settings, saved, existing, consent,
        enabledAgents > 0) : undefined;
      if (definition) {
        kept.add(id);
        const { createdAt: _created, updatedAt: _updated, ...current } = existing ?? {} as StoredServer;
        if (!existing || JSON.stringify(current) !== JSON.stringify(definition)) this.store.saveCustomMcp(definition);
      }
      derive.run(definition ? id : null, plugin.name, 'mcp', component.name);
    }
    for (const server of servers) if (!kept.has(server.id)) this.store.removeCustomMcp(server.id);
  }

  /** Every installed plugin, at startup: derived objects follow the stored copies without new trust. */
  syncAll() {
    for (const { name } of this.db.prepare('SELECT name FROM agent_plugins').all() as { name: string }[]) {
      try { this.sync(name); }
      catch (error) { console.error(`Plugin ${name} could not be applied: ${(error as Error).message}`); }
    }
  }

  private readSkill(plugin: string, component: { name: string; details: Record<string, unknown> }, root: string, data: string,
    settings: Record<string, string>, taken: ReadonlySet<string>) {
    const folder = String(component.details.path ?? '.');
    const skillDir = folder === '.' ? root : join(root, ...folder.split('/'));
    let source: string;
    try { source = decoder.decode(readFileSync(join(skillDir, 'SKILL.md'))); }
    catch { return; }
    const resources: [string, string][] = [];
    const prefix = folder === '.' ? '' : folder + '/';
    const files = (this.db.prepare('SELECT files FROM agent_plugins WHERE name = ?').get(plugin) as { files: string }).files;
    for (const [path, , bytes] of JSON.parse(files) as [string, string, number][]) {
      if (!path.startsWith(prefix) || resources.length >= 20) continue;
      const relative = path.slice(prefix.length);
      if (!readableResource(relative) || bytes > resourceLimit || folder === '.' && /^(?:skills|commands|agents|hooks|\.claude-plugin)\//i.test(relative)) continue;
      try { resources.push([relative, readFileSync(join(root, ...path.split('/'))).toString('base64')]); }
      catch { /* An unreadable resource is left out; the integrity check reports the copy. */ }
    }
    resources.sort(([a], [b]) => a.localeCompare(b));
    const name = projectedSkillName(plugin, component.name, taken);
    const { body } = splitFrontmatter(source);
    const text = pluginSkillText({ name, plugin, skill: component.name, description: String(component.details.description ?? ''),
      body: substituteVariables(body, { root, data, skillDir, settings }), resources: resources.map(([path]) => path) });
    return { name, ...text, files: JSON.stringify(resources), userInvocable: component.details.userInvocable !== false };
  }

  private serverDefinition(plugin: string, component: { name: string; status: string; details: Record<string, unknown> }, id: string,
    root: string, data: string, settings: Record<string, string>, savedSecrets: ReadonlySet<string>, existing: StoredServer | undefined,
    consent: boolean, used: boolean): CustomMcp | undefined {
    const details = component.details as McpDetails;
    const sensitive = this.sensitiveKeys(plugin);
    const variables = { root, data, settings };
    const secret = (value: string) => userConfigKeys(value).some(key => sensitive.has(key)) || credentialVariables(value).length > 0;
    const unresolved = (value: string) => userConfigKeys(value).some(key => sensitive.has(key) ? !savedSecrets.has(key) : settings[key] === undefined);
    // The allowed projects are the owner's, as for any custom server (C.3): all of them at first, then what 能力 → MCP saved.
    const appliesToProjects = existing ? this.projects.filter(project => existing.appliesToProjects.includes(project as never)) : [...this.projects];
    const common = { name: `${plugin}:${component.name}`.slice(0, 80), timeouts, dataScope: '', appliesToProjects,
      deniedTools: existing?.deniedTools ?? [] };
    let waiting = false;
    try {
      if (details.transport === 'stdio') {
        const command = substituteVariables(details.command ?? '', variables);
        const args = (details.args ?? []).map(arg => substituteVariables(arg, variables));
        waiting ||= [details.command ?? '', ...details.args ?? []].some(unresolved);
        const program = resolveMcpProgram(command, args, root, this.environment());
        if ('missing' in program) return;
        const plainEnvironment: Record<string, string> = { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data };
        const environment: string[] = [];
        for (const [key, value] of Object.entries(details.env ?? {})) {
          if (!environmentName.test(key) || blockedEnvironment.test(key.toUpperCase())) continue;
          waiting ||= unresolved(value);
          if (secret(value)) environment.push(key);
          else plainEnvironment[key] = substituteVariables(value, variables);
        }
        const validated = validateCustomStdioMcp(id, { ...common, enabled: false, transport: 'stdio', command: [program.executable, ...program.args],
          cwd: root, environment }, this.projects as never);
        const trust = this.programTrust(id, existing, [program.executable, ...program.args.slice(0, program.args.length - args.length)],
          validated.command, consent);
        const enabled = used && !waiting && Boolean(trust) && !trust?.changed;
        return { ...validated, enabled, plainEnvironment, plugin: { name: plugin, server: component.name }, ...(trust && { trust }) } as CustomStdioMcp;
      }
      const url = substituteVariables(details.url ?? '', variables);
      waiting ||= unresolved(details.url ?? '');
      const headers: string[] = [];
      const plainHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(details.headers ?? {})) {
        const literal = substituteVariables(value, variables);
        waiting ||= unresolved(value);
        if (secret(value) || secretMcpHeader(key, literal)) headers.push(key);
        else plainHeaders[key] = literal;
      }
      const validated = validateCustomRemoteMcp(id, { ...common, enabled: false, transport: 'remote', url, headers, localService: false,
        plainHeaders }, this.projects as never);
      return { ...validated, enabled: used && !waiting, plugin: { name: plugin, server: component.name } };
    } catch { return; }
  }

  /**
   * The trust of a plugin server's program (C.3 Trust). The program is resolved (a bare `node` on PATH, an npm shim, a
   * `${user_config.*}` path) and fingerprinted only with the owner's consent: install, update, rollback and 信任目前版本.
   * Without consent no trust is ever created. A program that now resolves to another path (an earlier `node.exe` on PATH,
   * an nvm switch, a changed setting) or whose file changed keeps the old record marked changed, so the server pauses and
   * 能力 → MCP offers 「重新信任此版本」, as for any local server whose executable changed.
   */
  private programTrust(id: string, existing: StoredServer | undefined, resolved: readonly string[], command: readonly string[],
    consent: boolean): McpTrust | undefined {
    const previous = existing?.transport === 'stdio' ? existing : undefined;
    const samePath = Boolean(previous) && previous!.command.length === command.length &&
      resolved.every((part, index) => part.toLowerCase() === previous!.command[index].toLowerCase());
    if (consent) {
      if (samePath && previous!.trust && !previous!.trust.changed) return previous!.trust;
      try { return this.fingerprint?.(resolved[0]); }
      catch { return; } // An unreadable executable stays paused, as for any local server.
    }
    const trust = previous?.trust;
    if (!trust || trust.changed) return trust;
    if (!samePath) return { ...trust, changed: true };
    if (this.unchangedProgram && !this.unchangedProgram({ ...previous!, id, command: [...command], trust })) return { ...trust, changed: true };
    return trust;
  }

  // Per-agent views ---------------------------------------------------------------------------------------------------

  /** Plugin-owned MCP server IDs an agent gets through its enabled plugins (C.2: effective MCP = own grants ∪ these). */
  serverIds(agent: string) {
    const plugins = new Set(this.enabledFor(agent).map(name => name.toLowerCase()));
    return this.store.customMcpServers().filter(server => server.plugin && plugins.has(server.plugin.name.toLowerCase())).map(({ id }) => id);
  }

  /**
   * What `/plugin:name` runs: the command file, or else a user-invocable Skill of that name. A plugin may ship both under
   * one name (synthetic-notes has a hello command and a hello Skill); the command file is the one written to be typed.
   */
  private invocable(plugin: string) {
    const entries = new Map<string, ReturnType<AgentPluginBindings['components']>[number]>();
    for (const component of this.components(plugin)) {
      if (component.kind === 'command') entries.set(component.name, component);
      else if (component.kind === 'skill' && component.details.userInvocable !== false && entries.get(component.name)?.kind !== 'command') {
        entries.set(component.name, component);
      }
    }
    return entries;
  }

  /** `/plugin:command` entries for the composer and channels: commands and user-invocable Skills of enabled plugins. */
  commands(agent: string) {
    const result: { name: string; plugin: string; command: string; kind: 'command' | 'skill'; description?: string; argumentHint?: string }[] = [];
    for (const plugin of this.enabledFor(agent)) {
      for (const component of this.invocable(plugin).values()) {
        const { description, argumentHint } = component.details as { description?: string; argumentHint?: string };
        result.push({ name: `/${plugin}:${component.name}`, plugin, command: component.name, kind: component.kind as 'command' | 'skill',
          ...(description && { description: description.slice(0, 300) }), ...(argumentHint && { argumentHint: argumentHint.slice(0, 120) }) });
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Expands `/plugin:command args` for an agent that has the plugin enabled (C.3): OEP substitutes the arguments and the
   * plugin variables into the command body and sends it as the user's message under 「執行外掛指令 /plugin:command」.
   * Text that is not such a command, or names a plugin the agent does not have, is returned unchanged (undefined).
   */
  expand(agent: string, text: string) {
    return this.expandTurn(agent, text)?.text;
  }

  /**
   * `expand` with the plugin version it used. The turn may wait in a queue; when it starts, `commandCurrent` checks that
   * the plugin is still enabled on the agent and unchanged, so a turn never runs an expansion of a plugin the owner has
   * since turned off, removed or updated.
   */
  expandTurn(agent: string, text: string): { text: string; stamp: PluginCommandStamp } | undefined {
    const match = commandPattern.exec(text.trim());
    if (!match) return;
    const [, pluginName, commandName, args = ''] = match;
    const plugin = this.enabledFor(agent).find(name => name.toLowerCase() === pluginName.toLowerCase());
    if (!plugin) return;
    const component = this.invocable(plugin).get(commandName);
    if (!component) return;
    const { root, data } = this.registry.paths(plugin);
    const settings = this.plainSettings(plugin);
    const path = component.kind === 'command' ? String(component.details.path) :
      `${String(component.details.path) === '.' ? '' : String(component.details.path) + '/'}SKILL.md`;
    let source: string;
    try { source = decoder.decode(readFileSync(join(root, ...path.split('/')))); }
    catch { return; }
    const skillDir = component.kind === 'skill' ? join(root, ...String(component.details.path).split('/').filter(part => part !== '.')) : undefined;
    const body = expandCommand(source, args.trim(), { root, data, settings, ...(skillDir && { skillDir }) });
    const projected = component.kind === 'skill' ? (this.db.prepare('SELECT name FROM agent_plugin_skills WHERE plugin = ? AND skill = ?')
      .get(plugin, component.name) as { name: string } | undefined)?.name : undefined;
    const lead = projected ? `Follow the Skill ${projected}.` : '';
    return { text: [commandHeader(plugin, commandName), lead, body].filter(Boolean).join('\n\n'),
      stamp: { plugin, command: commandName, digest: this.digest(plugin) ?? '' } };
  }

  private digest(plugin: string) {
    return (this.db.prepare("SELECT digest FROM agent_plugins WHERE name = ? AND state = 'ready'").get(plugin) as { digest: string } | undefined)?.digest;
  }

  /** Whether an expanded command may still run for the agent: its plugin is enabled there, ready and the same version. */
  commandCurrent(agent: string, stamp: PluginCommandStamp) {
    return this.enabledFor(agent).includes(stamp.plugin) && this.digest(stamp.plugin) === stamp.digest &&
      this.invocable(stamp.plugin).has(stamp.command);
  }

  /**
   * The variables an oep_terminal folder command gets when its program or first argument lies inside an enabled plugin's
   * copy (C.6): CLAUDE_PLUGIN_ROOT, CLAUDE_PLUGIN_DATA and CLAUDE_PROJECT_DIR. Other commands get nothing extra.
   */
  terminalEnvironment(agent: string, program: string, args: readonly string[], projectDir?: string) {
    for (const plugin of this.enabledFor(agent)) {
      const { root, data } = this.registry.paths(plugin);
      if (commandInside(root, program, args)) {
        return { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, ...(projectDir && { CLAUDE_PROJECT_DIR: projectDir }) };
      }
    }
    return {};
  }

  // Plugin agents on Gateway agents (phase 3b) ------------------------------------------------------------------------

  /** The agent templates of the plugins enabled on an agent, as oep_run_plugin_agent lists them (C.5). */
  pluginAgents(agent: string) {
    return this.enabledFor(agent).flatMap(plugin => this.components(plugin).filter(item => item.kind === 'agent').map(item => ({
      id: `${plugin}:${item.name}`, plugin, agent: item.name, description: String(item.details.description ?? '').slice(0, 300) })));
  }

  /**
   * The template `plugin:agent` for a sub-agent of this agent, read from the plugin's stored copy. Undefined when the agent
   * does not have that plugin enabled (agent B never sees agent A's plugin agents), the plugin is not ready, or the file no
   * longer matches what was installed: then the plugin turns integrity-failed, as everywhere else.
   */
  pluginAgentTemplate(agent: string, id: string): PluginAgentTemplate | undefined {
    const match = /^([^:]+):(.+)$/.exec(id.trim());
    if (!match) return;
    const plugin = this.enabledFor(agent).find(name => name.toLowerCase() === match[1].toLowerCase());
    const digest = plugin && this.digest(plugin);
    if (!plugin || !digest) return;
    const components = this.components(plugin);
    const component = components.find(item => item.kind === 'agent' && item.name === match[2]);
    if (!component) return;
    const path = String(component.details.path);
    const files = JSON.parse((this.db.prepare('SELECT files FROM agent_plugins WHERE name = ?').get(plugin) as { files: string }).files) as
      [string, string, number][];
    const recorded = files.find(([file]) => file === path);
    const { root, data } = this.registry.paths(plugin);
    let source: Buffer | undefined;
    try { source = readFileSync(join(root, ...path.split('/'))); }
    catch { /* Reported as a changed copy below. */ }
    if (!recorded || !source || sha256(source) !== recorded[1]) {
      this.registry.verify(plugin);
      return;
    }
    let text: string;
    try { text = decoder.decode(source); }
    catch { return; }
    const { header, body } = splitFrontmatter(text);
    const details = component.details as { description?: string; tools?: string[]; disallowedTools?: string[]; skills?: string[];
      maxTurns?: number };
    const installKey = this.registry.installKey(plugin);
    const servers = Object.fromEntries(components.filter(item => item.kind === 'mcp')
      .map(item => [item.name, pluginServerId(plugin, item.name, installKey)]));
    const pluginSkills = Object.fromEntries((this.db.prepare('SELECT skill, name FROM agent_plugin_skills WHERE plugin = ?').all(plugin) as
      { skill: string; name: string }[]).map(({ skill, name }) => [skill, name]));
    return { id: `${plugin}:${component.name}`, plugin, agent: component.name, digest, description: String(details.description ?? ''),
      body: substituteVariables(body, { root, data, settings: this.plainSettings(plugin) }).slice(0, templateTextLimit),
      ...(details.tools && { tools: details.tools }), ...(details.disallowedTools && { disallowedTools: details.disallowedTools }),
      ...(details.skills && { skills: details.skills }),
      ...(typeof details.maxTurns === 'number' && details.maxTurns > 0 && { maxTurns: Math.floor(details.maxTurns) }),
      servers, pluginSkills, ignored: ignoredTemplateKeys(header) };
  }

  /** Whether a running sub-agent's template is still what it started from: enabled on the agent, ready and unchanged. */
  pluginAgentCurrent(agent: string, template: Pick<PluginAgentTemplate, 'plugin' | 'agent' | 'digest'>) {
    return this.enabledFor(agent).includes(template.plugin) && this.digest(template.plugin) === template.digest &&
      this.components(template.plugin).some(item => item.kind === 'agent' && item.name === template.agent);
  }

  // Claude Code helper (phase 4) ---------------------------------------------------------------------------------------

  /**
   * What a Claude Code helper turn of this agent loads (C.4): each enabled, ready plugin read from its stored copy, which must
   * still match its recorded digest (a changed copy turns the plugin to integrity-failed and gives the helper nothing of it,
   * as on the Gateway), with its plain settings and its MCP servers. A server is ready only when its stored definition is on
   * and, for a local server, its program is the one trusted at consent: install, update, rollback or 信任目前版本 (C.3 Trust).
   * The helper never re-resolves or re-trusts a program; a changed one pauses the server for the helper as for the Gateway.
   */
  helperPlugins(agent: string): HelperPlugin[] {
    const result: HelperPlugin[] = [];
    const stored = this.store.customMcpServers();
    for (const name of this.enabledFor(agent)) {
      const recorded = this.digest(name);
      if (!recorded) continue;
      const { root, data } = this.registry.paths(name);
      // Checked against the record (large data files by their signature once hashed); Markdown and small JSON are read and
      // hashed, data files stay on disk and are copied or left out by the views, never read into a prompt.
      const files = this.registry.helperFiles(name);
      if (!files) continue;
      let manifest: Record<string, unknown> | undefined;
      try { manifest = parsePlugin(files, name).manifest; }
      catch { continue; }
      const components = this.components(name);
      const installKey = this.registry.installKey(name);
      const servers = components.filter(item => item.kind === 'mcp').map((component): HelperPluginServer => {
        const server = stored.find(item => item.id === pluginServerId(name, component.name, installKey));
        const base = { name: component.name, secrets: [] as { name: string; reference: string }[], deniedTools: server?.deniedTools ?? [] };
        if (!server) return { ...base, state: 'unavailable' };
        if (server.transport === 'stdio') {
          if (!server.trust || server.trust.changed) return { ...base, state: 'program-changed' };
          if (this.unchangedProgram && !this.unchangedProgram(server)) {
            // Recorded as 能力 → MCP's own check does, so the server pauses everywhere and 「重新信任此版本」 is offered there.
            const { createdAt: _created, updatedAt: _updated, ...definition } = server;
            this.store.saveCustomMcp({ ...definition, enabled: false, trust: { ...server.trust, changed: true } });
            return { ...base, state: 'program-changed' };
          }
          if (!server.enabled) return { ...base, state: 'unavailable' };
          const [command, ...args] = server.command;
          if (args.some(unsafeMcpArgument)) return { ...base, state: 'refused' };
          // A `${…}` OEP did not fill in would be the helper's environment under Claude Code's rules; OEP never fills it.
          if ([command, ...args, ...Object.values(server.plainEnvironment ?? {})].some(claudeExpands)) return { ...base, state: 'variable' };
          // OEP's launcher starts it in the plugin's stored copy (never the helper's work folder) and checks the hash again.
          return { ...base, state: 'ready', secrets: server.environment,
            entry: { type: 'stdio', command, args, cwd: root, env: { ...server.plainEnvironment }, sha256: server.trust.sha256 } };
        }
        if (!server.enabled) return { ...base, state: 'unavailable' };
        if ([server.url, ...Object.values(server.plainHeaders ?? {})].some(claudeExpands)) return { ...base, state: 'variable' };
        // Reached by OEP's launcher over HTTPS as for a Gateway agent, so the address and headers never pass through Claude Code.
        return { ...base, state: 'ready', secrets: server.environment,
          entry: { type: 'remote', url: server.url, headers: { ...server.plainHeaders }, localService: server.localService,
            timeouts: server.timeouts } };
      });
      const projected = new Map((this.db.prepare('SELECT skill, name FROM agent_plugin_skills WHERE plugin = ?').all(name) as
        { skill: string; name: string }[]).map(({ skill, name: skillName }) => [skill, skillName]));
      const skills = components.filter(item => item.kind === 'skill').map(item => ({ name: item.name, path: String(item.details.path ?? '.'),
        description: String(item.details.description ?? ''), ...(projected.has(item.name) && { projected: projected.get(item.name) }) }));
      const agents = components.filter(item => item.kind === 'agent' && typeof item.details.path === 'string')
        .map(item => ({ name: item.name, path: String(item.details.path), description: String(item.details.description ?? '') }));
      result.push({ name, root, data, files, manifest, settings: this.plainSettings(name), servers, skills, agents });
    }
    return result;
  }

  /** Credential values for a helper run's plugin MCP servers (Windows Credential Manager, the MCP credential path). */
  readSecrets(names: string[]) {
    if (!this.credentials) throw new AgentPluginError('invalid', 'The credential store is unavailable');
    return this.credentials.readCredentials(names);
  }

  /** What a plugin adds for an agent, for the agent-settings checklist (D.3). */
  summary(name: string) {
    const components = this.components(name);
    const count = (kind: string) => components.filter(item => item.kind === kind).length;
    return { skills: count('skill'), mcp: count('mcp'), commands: count('command'), agents: count('agent') };
  }

  pluginSkill(name: string) {
    return this.db.prepare('SELECT * FROM agent_plugin_skills WHERE name = ?').get(name) as SkillRow | undefined;
  }
}
