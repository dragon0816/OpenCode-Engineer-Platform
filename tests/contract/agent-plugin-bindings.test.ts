// Contract tests for plugins (外掛) on Gateway agents, phase 3 of PROPOSAL_APPLICATIONS_AND_PLUGINS (E.2): the
// agent_capabilities round trip, effective grants as a union, disabling removes exactly the plugin's parts, Skill name
// projection with collisions and the 64-character limit, command expansion and plugin settings. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandHeader } from '../../apps/adapter/src/agent-plugins/bindings.ts';
import { credentialReference, expandCommand, pluginServerId, projectedSkillName, resolveMcpProgram, skillNameLimit,
  substituteVariables } from '../../apps/adapter/src/agent-plugins/projection.ts';
import { programCheck } from '../../apps/adapter/src/agent-plugins/registry.ts';
import { agentManagement } from '../../apps/adapter/src/http/agents.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { reservedSkillNames } from '../../apps/adapter/src/runs/capability-library.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import type { CustomStdioMcp } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { projects, WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const fixtures = fileURLToPath(new URL('../fixtures/agent-plugins/', import.meta.url));
const fingerprint = (path: string) => ({ sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), signer: null, thumbprint: null,
  signatureStatus: 'NotSigned' });

/** A Web store with synthetic-notes installed, agents `writer` and `reader`, and an in-memory credential store. */
function setup(t: { after: (run: () => void) => void }, folder = join(fixtures, 'synthetic-notes'),
  root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-')), before?: (store: WebStore) => void,
  environment?: () => NodeJS.ProcessEnv) {
  const store = new WebStore(join(root, 'web.sqlite'));
  before?.(store);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const registry = store.agentPluginRegistry(root);
  const secrets = new Map<string, string>();
  const credentials = {
    readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, secrets.get(name)])),
    writeCredential: (name: string, value: string | null) => { if (value === null) secrets.delete(name); else secrets.set(name, value); },
  };
  const bindings = store.agentPluginBindings(registry, { projects: projects.map(({ id }) => id), reservedSkillNames, fingerprint, credentials,
    ...(environment && { environment }) });
  registry.onChange = (name, consent) => bindings.sync(name, consent);
  registry.onUninstall = name => bindings.forgetSecrets(name);
  for (const id of ['writer', 'reader']) store.createAgent(store.agentCreation(id, { name: id }, () => {}));
  const preview = registry.previewFolder(folder, 'owner');
  const plugin = registry.install(preview.token, 'owner').name;
  const enable = (agent: string, plugins: string[]) => {
    const { revision } = store.agents().find(({ id }) => id === agent)!;
    store.updateAgent(agent, revision, { plugins }, 'available');
    for (const name of new Set([...plugins, plugin])) bindings.sync(name);
  };
  const paths = registry.paths(plugin);
  /** A plugin server's ID: derived from the plugin, the server and this install's random key. */
  const serverId = (name: string, server: string) => pluginServerId(name, server, registry.installKey(name));
  return { root, store, registry, bindings, secrets, enable, paths, serverId };
}

test('Skill names are <plugin>-<skill>, cut to 64 characters with a hash, and never collide', () => {
  assert.equal(projectedSkillName('synthetic-notes', 'hello', new Set()), 'synthetic-notes-hello');
  assert.equal(projectedSkillName('Synthetic_Notes', 'Hello World', new Set()), 'synthetic-notes-hello-world');
  const taken = new Set(['synthetic-notes-hello']);
  const second = projectedSkillName('synthetic-notes', 'hello', taken);
  assert.match(second, /^synthetic-notes-hello-[0-9a-f]{6}$/);
  taken.add(second);
  const third = projectedSkillName('synthetic-notes', 'hello', taken);
  assert.match(third, /^synthetic-notes-hello-[0-9a-f]{6}-2$/);
  const long = projectedSkillName('p'.repeat(60), 'first-skill', new Set());
  const other = projectedSkillName('p'.repeat(60), 'second-skill', new Set());
  for (const name of [long, other]) {
    assert.ok(name.length <= skillNameLimit, name);
    assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  }
  assert.notEqual(long, other);
  assert.equal(projectedSkillName('p'.repeat(60), 'first-skill', new Set()), long, 'the same plugin and Skill keep their name');
});

test('commands expand $ARGUMENTS, $N and the plugin variables, and append unused arguments', () => {
  const variables = { root: 'C:\\plugins\\synthetic', data: 'C:\\data\\synthetic', settings: { region: 'north' } };
  assert.equal(expandCommand('---\ndescription: x\n---\nSay hello to $ARGUMENTS.', 'Ada Lovelace', variables), 'Say hello to Ada Lovelace.');
  assert.equal(expandCommand('First $0, second $ARGUMENTS[1].', 'one "two words"', variables), 'First one, second two words.');
  assert.equal(expandCommand('Run ${CLAUDE_PLUGIN_ROOT}/x in ${user_config.region}.', 'extra', variables),
    'Run C:\\plugins\\synthetic/x in north.\n\nARGUMENTS: extra');
  assert.equal(substituteVariables('${user_config.secret}', variables), '${user_config.secret}', 'an unknown or sensitive setting stays as written');
});

test('agent_capabilities kind plugin round-trips through the agent settings', (t) => {
  const { store, enable } = setup(t);
  assert.deepEqual(store.agentBindings('writer').plugins, []);
  enable('writer', ['synthetic-notes']);
  assert.deepEqual(store.agentBindings('writer').plugins, ['synthetic-notes']);
  assert.deepEqual(store.agentBindings('reader').plugins, []);
  enable('writer', []);
  assert.deepEqual(store.agentBindings('writer').plugins, []);
});

test('effective Skills and MCP servers are the agent grants plus its enabled plugins, and disabling removes exactly those', (t) => {
  const { store, bindings, enable, paths, serverId } = setup(t);
  const library = store.capabilityLibrary();
  const ownSkill = library.explicitGrants('writer').map(({ name }) => name);
  const ownServer: CustomStdioMcp = { id: 'a'.repeat(32), name: 'Own synthetic', enabled: true, transport: 'stdio',
    command: [process.execPath], cwd: '', environment: [], timeouts: { startup: 60_000, catalog: 30_000, execution: 60_000 },
    dataScope: '', appliesToProjects: ['default'], deniedTools: [], trust: fingerprint(process.execPath) };
  store.saveCustomMcp(ownServer);
  const [workspace, readerWorkspace] = ['writer', 'reader'].map(agent => store.agentWorkspaces(agent)[0].id);
  store.setCustomMcpWorkspaceGrant(store.customMcpServers().find(({ id }) => id === ownServer.id)!, workspace, true);
  const before = { skills: library.grants('writer').map(({ name }) => name), mcp: store.executionMcpGrants('writer', workspace).map(({ id }) => id) };
  const echo = serverId('synthetic-notes', 'echo');
  // Installed but not enabled anywhere: the server exists, turned off, and no agent gets anything.
  const stored = store.customMcpServers().find(({ id }) => id === echo)!;
  assert.equal(stored.enabled, false);
  assert.deepEqual(stored.plugin, { name: 'synthetic-notes', server: 'echo' });
  assert.ok(!before.mcp.includes(echo));

  enable('writer', ['synthetic-notes']);
  const skills = library.grants('writer').map(({ name }) => name);
  assert.deepEqual(skills, [...new Set([...before.skills, 'synthetic-notes-hello', 'synthetic-notes-summarize'])].sort());
  assert.deepEqual(library.explicitGrants('writer').map(({ name }) => name), ownSkill, 'the agent’s own Skill choices are not rewritten');
  const mcp = store.executionMcpGrants('writer', workspace).map(({ id }) => id);
  assert.deepEqual(mcp.sort(), [...before.mcp, echo].sort());
  const server = store.customMcpServers().find(({ id }) => id === echo) as CustomStdioMcp;
  assert.equal(server.enabled, true);
  assert.equal(server.command[0].toLowerCase(), process.execPath.toLowerCase());
  assert.equal(server.plainEnvironment?.CLAUDE_PLUGIN_ROOT, paths.root);
  // The other agent gets nothing from the plugin.
  assert.ok(!library.grants('reader').some(({ name }) => name.startsWith('synthetic-notes-')));
  assert.ok(!store.executionMcpGrants('reader', readerWorkspace).some(({ id }) => id === echo));
  assert.deepEqual(bindings.commands('writer').map(({ name }) => name),
    ['/synthetic-notes:hello', '/synthetic-notes:summarize']);
  assert.deepEqual(bindings.commands('reader'), []);

  enable('writer', []);
  assert.deepEqual(library.grants('writer').map(({ name }) => name), before.skills);
  assert.deepEqual(store.executionMcpGrants('writer', workspace).map(({ id }) => id), before.mcp);
  assert.equal(store.customMcpServers().find(({ id }) => id === echo)!.enabled, false, 'no agent uses it: the server is off');
  assert.ok(store.customMcpServers().some(({ id }) => id === ownServer.id), 'the agent’s own server is untouched');
  assert.deepEqual(bindings.commands('writer'), []);
});

test('a plugin Skill name never takes an installed or built-in Skill name, and its resources are readable only where enabled', (t) => {
  const { store, bindings, enable } = setup(t);
  const library = store.capabilityLibrary();
  assert.ok(reservedSkillNames().length > 0);
  enable('writer', ['synthetic-notes']);
  const hello = bindings.pluginSkill('synthetic-notes-hello')!;
  assert.equal(hello.skill, 'hello');
  assert.match(hello.instructions, /^---\nname: synthetic-notes-hello\n/);
  assert.match(hello.instructions, /Read .+reference\.md and reply with its greeting line\./);
  assert.ok(!hello.instructions.includes('${CLAUDE_PLUGIN_ROOT}'));
  assert.equal(library.readResource('writer', 'synthetic-notes-hello', 'reference.md')?.toString().trim(),
    'Greeting: Hello from the synthetic notes plugin.');
  assert.equal(library.readResource('reader', 'synthetic-notes-hello', 'reference.md'), undefined);
  // An owner Skill with a plugin Skill's name is refused, so the names stay one-to-one.
  const files = new Map([['SKILL.md', Buffer.from('---\nname: synthetic-notes-hello\ndescription: Synthetic owner Skill.\n---\nBody.\n')]]);
  assert.throws(() => library.install(files, 'local'), /skill-already-installed|已安裝|installed/);
});

test('a Skill already installed under <plugin>-<skill> keeps its name; the plugin Skill gets the hashed name', (t) => {
  const owner = new Map([['SKILL.md', Buffer.from('---\nname: synthetic-notes-hello\ndescription: Synthetic owner Skill.\n---\nBody.\n')]]);
  const { store, bindings, enable } = setup(t, undefined, undefined, before => {
    before.capabilityLibrary().install(owner, 'local');
  });
  enable('writer', ['synthetic-notes']);
  const names = store.capabilityLibrary().grants('writer').map(({ name }) => name).filter(name => name.startsWith('synthetic-notes-'));
  assert.equal(names.length, 2);
  const hashed = names.find(name => name !== 'synthetic-notes-summarize')!;
  assert.match(hashed, /^synthetic-notes-hello-[0-9a-f]{6}$/);
  assert.equal(bindings.pluginSkill(hashed)?.skill, 'hello');
  assert.match(bindings.expand('writer', '/synthetic-notes:summarize x')!, /Follow the Skill synthetic-notes-summarize\./);
});

test('command expansion works only for an agent with the plugin and keeps other text unchanged', (t) => {
  const { bindings, enable } = setup(t);
  enable('writer', ['synthetic-notes']);
  const expanded = bindings.expand('writer', '/synthetic-notes:hello Ada')!;
  assert.equal(expanded, `${commandHeader('synthetic-notes', 'hello')}\n\nSay hello to Ada using the hello Skill.`);
  const skill = bindings.expand('writer', '/synthetic-notes:summarize A synthetic note.')!;
  assert.match(skill, /^執行外掛指令 \/synthetic-notes:summarize\n\nFollow the Skill synthetic-notes-summarize\.\n\n/);
  assert.match(skill, /ARGUMENTS: A synthetic note\.$/);
  assert.equal(bindings.expand('reader', '/synthetic-notes:hello Ada'), undefined);
  assert.equal(bindings.expand('writer', '/synthetic-notes:missing'), undefined);
  assert.equal(bindings.expand('writer', 'Say /synthetic-notes:hello'), undefined);
});

test('terminal commands inside an enabled plugin get the plugin variables; others get nothing', (t) => {
  const { bindings, enable, paths: { root, data } } = setup(t);
  enable('writer', ['synthetic-notes']);
  assert.deepEqual(bindings.terminalEnvironment('writer', 'node', [join(root, 'bin', 'synthetic-notes-tool')], 'C:\\project'),
    { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: 'C:\\project' });
  assert.deepEqual(bindings.terminalEnvironment('writer', 'node', ['script.mjs']), {});
  assert.deepEqual(bindings.terminalEnvironment('reader', 'node', [join(root, 'bin', 'synthetic-notes-tool')]), {});
});

test('plugin settings: plain values substitute, sensitive values go to the credential store and become server credentials', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const source = join(root, 'source');
  cpSync(join(fixtures, 'synthetic-notes'), source, { recursive: true });
  writeFileSync(join(source, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'synthetic-settings', version: '1.0.0',
    userConfig: { region: { type: 'string', title: 'Region', description: 'Synthetic region' },
      token: { type: 'string', title: 'Token', description: 'Synthetic token', sensitive: true } } }));
  writeFileSync(join(source, '.mcp.json'), JSON.stringify({ echo: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs'],
    env: { REGION: '${user_config.region}', TOKEN: 'Bearer ${user_config.token}' } } }));
  const { store, bindings, secrets, enable, serverId } = setup(t, source, root);
  enable('writer', ['synthetic-settings']);
  const id = serverId('synthetic-settings', 'echo');
  const server = () => store.customMcpServers().find(entry => entry.id === id) as CustomStdioMcp;
  // Waiting for the region setting: the server stays off although an agent has the plugin.
  assert.equal(server().enabled, false);
  assert.deepEqual(server().environment, [{ name: 'TOKEN', reference: credentialReference(id, 'TOKEN') }]);
  assert.deepEqual(bindings.settings('synthetic-settings').map(({ key, sensitive, ...rest }) =>
    [key, sensitive, 'configured' in rest ? rest.configured : rest.value]), [['region', false, null], ['token', true, false]]);

  bindings.saveSettings('synthetic-settings', { region: 'north', token: 'synthetic-token-value' });
  assert.equal(server().plainEnvironment?.REGION, 'north');
  assert.equal(server().enabled, true);
  assert.equal(secrets.get(credentialReference(id, 'TOKEN')), 'Bearer synthetic-token-value');
  assert.ok(!JSON.stringify(store.customMcpServers()).includes('synthetic-token-value'), 'the secret is never stored in the database');
  const settings = bindings.settings('synthetic-settings');
  assert.deepEqual(settings.map(({ key, sensitive, ...rest }) => [key, sensitive, 'configured' in rest ? rest.configured : rest.value]),
    [['region', false, 'north'], ['token', true, true]]);
  assert.throws(() => bindings.saveSettings('synthetic-settings', { unknown: 'x' }), /Unknown setting unknown|invalid/);
});

test('uninstalling a plugin removes its Skills, settings, MCP servers and command names, and leaves the agent checkbox inert', (t) => {
  const { store, registry, bindings, enable, serverId } = setup(t);
  enable('writer', ['synthetic-notes']);
  const echo = serverId('synthetic-notes', 'echo');
  registry.uninstall('synthetic-notes', false);
  assert.ok(!store.customMcpServers().some(({ id }) => id === echo));
  assert.equal(bindings.pluginSkill('synthetic-notes-hello'), undefined);
  assert.ok(!store.capabilityLibrary().grants('writer').some(({ name }) => name.startsWith('synthetic-notes-')));
  assert.deepEqual(bindings.commands('writer'), []);
});

/** A synthetic plugin made from synthetic-notes with its own manifest and MCP servers. */
function pluginSource(root: string, manifest: Record<string, unknown>, servers: Record<string, unknown>) {
  const source = join(root, 'source');
  cpSync(join(fixtures, 'synthetic-notes'), source, { recursive: true });
  writeFileSync(join(source, '.claude-plugin', 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(source, '.mcp.json'), JSON.stringify(servers));
  return source;
}

/** A synthetic program file. It is only resolved and fingerprinted, never run. */
function syntheticProgram(root: string, folder: string, name: string, content: string) {
  mkdirSync(join(root, folder), { recursive: true });
  const path = join(root, folder, name);
  writeFileSync(path, content);
  return path;
}

test('a bare command that later resolves to another program on PATH pauses its server instead of trusting it', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const first = syntheticProgram(root, 'path-first', 'synthetic-runtime.exe', 'synthetic runtime 1');
  const second = syntheticProgram(root, 'path-second', 'synthetic-runtime.exe', 'synthetic runtime 2');
  const environment: NodeJS.ProcessEnv = { PATH: join(root, 'path-first'), PATHEXT: '.EXE' };
  const source = pluginSource(root, { name: 'synthetic-path', version: '1.0.0' },
    { echo: { command: 'synthetic-runtime', args: ['${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs'] } });
  const { store, bindings, enable, serverId } = setup(t, source, root, undefined, () => environment);
  enable('writer', ['synthetic-path']);
  const id = serverId('synthetic-path', 'echo');
  const server = () => store.customMcpServers().find(entry => entry.id === id) as CustomStdioMcp & { createdAt?: number; updatedAt?: number };
  // The install confirmation trusted the program it resolved then.
  assert.equal(server().command[0], first);
  assert.equal(server().enabled, true);
  assert.equal(server().trust?.sha256, fingerprint(first).sha256);

  // An earlier folder on PATH now holds another program (another node.exe, an nvm switch). Startup, an agent checkbox
  // or a settings save resolves it again but never trusts it: the server pauses and offers 「重新信任此版本」.
  environment.PATH = [join(root, 'path-second'), join(root, 'path-first')].join(delimiter);
  bindings.syncAll();
  assert.equal(server().command[0], second);
  assert.equal(server().enabled, false);
  assert.equal(server().trust?.changed, true);
  assert.equal(server().trust?.sha256, fingerprint(first).sha256, 'the record still describes the program the owner trusted');
  enable('writer', ['synthetic-path']);
  assert.equal(server().enabled, false);

  // 重新信任此版本 in 能力 → MCP records the current program (main.ts 'trust'); the plugin turns the server on again.
  const { createdAt: _created, updatedAt: _updated, ...definition } = server();
  store.saveCustomMcp({ ...definition, trust: fingerprint(second), enabled: true });
  bindings.sync('synthetic-path');
  assert.equal(server().enabled, true);
  assert.equal(server().trust?.changed, undefined);

  // The same path with a changed file pauses it too.
  writeFileSync(second, 'synthetic runtime 3, changed');
  bindings.sync('synthetic-path');
  assert.equal(server().enabled, false);
  assert.equal(server().trust?.changed, true);
});

test('a command written as ${user_config.x} that a settings save points elsewhere pauses its server instead of trusting it', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const first = syntheticProgram(root, 'runtime-first', 'synthetic-tool.exe', 'synthetic tool 1');
  const second = syntheticProgram(root, 'runtime-second', 'synthetic-tool.exe', 'synthetic tool 2');
  const source = pluginSource(root, { name: 'synthetic-runtime-setting', version: '1.0.0',
    userConfig: { runtime: { type: 'string', title: 'Runtime', description: 'Synthetic program path', default: first } } },
  { echo: { command: '${user_config.runtime}', args: ['${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs'] } });
  const { store, bindings, enable, serverId } = setup(t, source, root);
  enable('writer', ['synthetic-runtime-setting']);
  const id = serverId('synthetic-runtime-setting', 'echo');
  const server = () => store.customMcpServers().find(entry => entry.id === id) as CustomStdioMcp;
  assert.equal(server().command[0], first);
  assert.equal(server().enabled, true);

  bindings.saveSettings('synthetic-runtime-setting', { runtime: second });
  assert.equal(server().command[0], second);
  assert.equal(server().enabled, false);
  assert.equal(server().trust?.changed, true);
  assert.equal(server().trust?.sha256, fingerprint(first).sha256);
});

test('uninstalling deletes the plugin secrets, also with 保留外掛資料, and a reinstall under the same name inherits none', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const source = pluginSource(root, { name: 'synthetic-secrets', version: '1.0.0',
    userConfig: { token: { type: 'string', title: 'Token', description: 'Synthetic token', sensitive: true } } },
  { echo: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs'],
    env: { TOKEN: 'Bearer ${user_config.token}', API_KEY: '${SYNTHETIC_API_KEY}' } } });
  const { store, registry, bindings, secrets, enable, serverId } = setup(t, source, root);
  enable('writer', ['synthetic-secrets']);
  bindings.saveSettings('synthetic-secrets', { token: 'synthetic-token-value' });
  const first = serverId('synthetic-secrets', 'echo');
  // The ${VAR} value is entered in 能力 → MCP under the server's credential name.
  secrets.set(credentialReference(first, 'API_KEY'), 'synthetic-api-key');
  assert.equal(secrets.size, 3, 'the setting, the server value made from it and the entered value');

  const result = registry.uninstall('synthetic-secrets', true);
  assert.equal(result.cleanupPending, false);
  assert.deepEqual([...secrets.keys()], [], '保留外掛資料 keeps the data folder only');

  // A new install under the same name gets a new install key, so every credential name differs.
  const again = registry.install(registry.previewFolder(source, 'owner').token, 'owner').name;
  enable('writer', [again]);
  assert.notEqual(serverId(again, 'echo'), first);
  secrets.set(credentialReference(first, 'API_KEY'), 'left behind by an earlier build');
  assert.deepEqual(bindings.settings(again).filter(({ key }) => key === 'token').map(setting => 'configured' in setting && setting.configured), [false]);
  const server = store.customMcpServers().find(entry => entry.id === serverId(again, 'echo'))!;
  assert.ok(server.environment.every(({ reference }) => !secrets.has(reference)), 'nothing is inherited');

  // A plugin installed before install keys existed (this branch before migration 047) keeps its earlier names, and its
  // uninstall deletes those.
  {
    using db = new DatabaseSync(join(root, 'web.sqlite'));
    db.prepare('UPDATE agent_plugins SET install_key = NULL').run();
  }
  bindings.sync(again);
  const legacy = pluginServerId('synthetic-secrets', 'echo');
  assert.ok(store.customMcpServers().some(entry => entry.id === legacy));
  bindings.saveSettings(again, { token: 'synthetic-legacy-token' });
  assert.equal(secrets.get(credentialReference(legacy, 'TOKEN')), 'Bearer synthetic-legacy-token');
  registry.uninstall(again, false);
  assert.ok(![...secrets.keys()].some(name => name.includes(legacy.toUpperCase())));
});

test('a server waits for its sensitive settings like its plain ones, and its derived values follow every setting they use', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const source = pluginSource(root, { name: 'synthetic-pending', version: '1.0.0', userConfig: {
    region: { type: 'string', title: 'Region', description: 'Synthetic region', default: 'north' },
    token: { type: 'string', title: 'Token', description: 'Synthetic token', sensitive: true } } },
  { echo: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs'], env: { TOKEN: 'Bearer ${user_config.token} ${user_config.region}' } },
    remote: { type: 'http', url: 'https://mcp.example.invalid/mcp', headers: { Authorization: 'Bearer ${user_config.token}' } } });
  const { store, bindings, secrets, enable, serverId } = setup(t, source, root);
  enable('writer', ['synthetic-pending']);
  const [echo, remote] = ['echo', 'remote'].map(name => serverId('synthetic-pending', name));
  const server = (id: string) => store.customMcpServers().find(entry => entry.id === id)!;
  // The token is missing: both servers stay pending although an agent has the plugin.
  assert.equal(server(echo).enabled, false);
  assert.equal(server(remote).enabled, false);

  bindings.saveSettings('synthetic-pending', { token: 'synthetic-token-value' });
  assert.equal(server(echo).enabled, true);
  assert.equal(server(remote).enabled, true);
  assert.equal(secrets.get(credentialReference(echo, 'TOKEN')), 'Bearer synthetic-token-value north');
  assert.equal(secrets.get(credentialReference(remote, 'Authorization')), 'Bearer synthetic-token-value');

  // A plain setting the value also uses rewrites it.
  bindings.saveSettings('synthetic-pending', { region: 'south' });
  assert.equal(secrets.get(credentialReference(echo, 'TOKEN')), 'Bearer synthetic-token-value south');
});

test('a relative MCP path that leaves the plugin copy is not resolved and is marked unchecked', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const copy = join(root, 'copy');
  const inside = syntheticProgram(copy, 'bin', 'synthetic-tool.exe', 'synthetic inside');
  const outside = syntheticProgram(root, 'outside', 'synthetic-tool.exe', 'synthetic outside');
  assert.deepEqual(resolveMcpProgram('bin/synthetic-tool.exe', ['x'], copy, {}), { executable: inside, args: ['x'] });
  for (const command of ['../outside/synthetic-tool.exe', 'bin/../../outside/synthetic-tool.exe']) {
    assert.deepEqual(resolveMcpProgram(command, [], copy, {}), { missing: command });
    assert.equal(programCheck(command, copy), 'unknown');
  }
  // A full local path outside the copy is used as written (not opened here), as before.
  assert.deepEqual(resolveMcpProgram(outside, [], copy, {}), { executable: outside, args: [] });
});

test('archiving and restoring an agent derive its plugin servers again, as editing its plugins does', async (t) => {
  const { root, store, registry, bindings, enable, serverId } = setup(t);
  enable('writer', ['synthetic-notes']);
  const echo = serverId('synthetic-notes', 'echo');
  const enabled = () => store.customMcpServers().find(({ id }) => id === echo)!.enabled;
  assert.equal(enabled(), true);
  const changed: string[][] = [];
  const telegram = { channels: () => [], agentStatus: () => 'available' } as unknown as Parameters<typeof agentManagement>[3];
  const external = { status: () => ({ installation: 'missing', login: 'unknown' }), models: () => [] } as unknown as Parameters<typeof agentManagement>[4];
  const management = agentManagement(root, store, helperAdapterRuntime(root), telegram, external, { plugins: {
    choices: () => registry.list().map(plugin => ({ id: plugin.name, name: plugin.name, state: plugin.state, summary: bindings.summary(plugin.name) })),
    changed: async names => {
      changed.push([...names]);
      for (const name of names) bindings.sync(name);
      return false;
    },
  } });
  const revision = () => store.agents().find(({ id }) => id === 'writer')!.revision;
  await management.update('writer', { action: 'archive', revision: revision() });
  assert.deepEqual(changed, [['synthetic-notes']]);
  assert.equal(enabled(), false, 'no active agent has the plugin');
  await management.update('writer', { action: 'restore', revision: revision() });
  assert.deepEqual(changed, [['synthetic-notes'], ['synthetic-notes']]);
  assert.equal(enabled(), true, 'the restored agent has its plugin MCP again');
  assert.deepEqual(store.agentBindings('writer').plugins, ['synthetic-notes']);
});

test('turning a plugin on in the install dialog changes the agent revision, so a stale settings page gets a conflict', (t) => {
  const { store, bindings } = setup(t);
  const before = store.agents().find(({ id }) => id === 'reader')!.revision;
  bindings.enable('synthetic-notes', ['reader']);
  assert.deepEqual(store.agentBindings('reader').plugins, ['synthetic-notes']);
  assert.equal(store.agents().find(({ id }) => id === 'reader')!.revision, before + 1);
  // The settings page opened before the install saves with its old revision.
  assert.throws(() => store.updateAgent('reader', before, { plugins: [] }, 'available'),
    (error: unknown) => error instanceof HttpError && error.detail.code === 'agent-revision-conflict');
  assert.deepEqual(store.agentBindings('reader').plugins, ['synthetic-notes']);
  // Enabling again changes nothing.
  bindings.enable('synthetic-notes', ['reader']);
  assert.equal(store.agents().find(({ id }) => id === 'reader')!.revision, before + 1);
  assert.throws(() => bindings.enable('synthetic-notes', ['missing-agent']), /Choose active agents|invalid/);
});

test('an expanded command records its plugin version and is current only while that plugin stays enabled and unchanged', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const source = join(root, 'source');
  cpSync(join(fixtures, 'synthetic-notes'), source, { recursive: true });
  const { registry, bindings, enable } = setup(t, source, root);
  enable('writer', ['synthetic-notes']);
  const expansion = bindings.expandTurn('writer', '/synthetic-notes:hello Ada')!;
  assert.equal(expansion.text, bindings.expand('writer', '/synthetic-notes:hello Ada'));
  assert.deepEqual({ ...expansion.stamp, digest: typeof expansion.stamp.digest }, { plugin: 'synthetic-notes', command: 'hello', digest: 'string' });
  assert.equal(bindings.commandCurrent('writer', expansion.stamp), true);
  assert.equal(bindings.commandCurrent('reader', expansion.stamp), false, 'another agent never runs it');

  // Updated after the message was queued: the expansion is stale.
  writeFileSync(join(source, 'commands', 'hello.md'), '---\ndescription: Synthetic hello, updated\n---\nSay hello again to $ARGUMENTS.\n');
  registry.install(registry.previewFolder(source, 'owner').token, 'owner');
  assert.equal(bindings.commandCurrent('writer', expansion.stamp), false);
  const fresh = bindings.expandTurn('writer', '/synthetic-notes:hello Ada')!;
  assert.equal(bindings.commandCurrent('writer', fresh.stamp), true);

  // Turned off on the agent: stale as well.
  enable('writer', []);
  assert.equal(bindings.commandCurrent('writer', fresh.stamp), false);
});

test('the allowed projects of a plugin server are the owner’s and survive every later sync', (t) => {
  const { store, bindings, enable, serverId } = setup(t);
  enable('writer', ['synthetic-notes']);
  const echo = serverId('synthetic-notes', 'echo');
  const server = () => store.customMcpServers().find(({ id }) => id === echo) as CustomStdioMcp & { createdAt?: number; updatedAt?: number };
  assert.deepEqual(server().appliesToProjects, projects.map(({ id }) => id), 'all projects at first');
  // What the 'projects' action in 能力 → MCP saves.
  const { createdAt: _created, updatedAt: _updated, ...definition } = server();
  store.saveCustomMcp({ ...definition, appliesToProjects: ['default'] });
  bindings.syncAll();
  enable('writer', ['synthetic-notes']);
  assert.deepEqual(server().appliesToProjects, ['default']);
  assert.equal(server().enabled, true);
});

// Phase 4: what a Claude Code helper run of an agent gets from its enabled plugins (claude-helper.ts stages it).
test('a Claude Code helper gets only the agent’s plugins, each server with its state, and never a changed program', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const program = syntheticProgram(root, 'runtime', 'synthetic-runtime.exe', 'synthetic runtime 1');
  const source = pluginSource(root, { name: 'synthetic-helper', version: '1.0.0',
    userConfig: { region: { type: 'string', title: 'Region', description: 'Synthetic region' },
      token: { type: 'string', title: 'Token', description: 'Synthetic token', sensitive: true } } },
  { echo: { command: program, args: ['${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs'], env: { REGION: '${user_config.region}', TOKEN: '${user_config.token}' } },
    relative: { command: program, args: ['servers/echo.mjs'] },
    remote: { type: 'http', url: 'https://mcp.example.invalid/mcp', headers: { 'X-Region': '${user_config.region}' } } });
  const { store, bindings, enable, paths, serverId } = setup(t, source, root);
  assert.deepEqual(bindings.helperPlugins('writer'), []);
  enable('writer', ['synthetic-helper']);
  bindings.saveSettings('synthetic-helper', { region: 'north', token: 'synthetic-token-value' });
  assert.deepEqual(bindings.helperPlugins('reader'), [], 'the other agent gets nothing');

  const [plugin] = bindings.helperPlugins('writer');
  assert.equal(plugin.name, 'synthetic-helper');
  assert.equal(plugin.root, paths.root);
  assert.deepEqual(plugin.settings, { region: 'north' }, 'only plain settings; the sensitive one stays in the credential store');
  assert.deepEqual(plugin.skills.map(({ name, path }) => [name, path]), [['hello', 'skills/hello'], ['summarize', 'skills/summarize']]);
  const state = () => Object.fromEntries(bindings.helperPlugins('writer')[0].servers.map(server => [server.name, server.state]));
  const echo = plugin.servers.find(({ name }) => name === 'echo')!;
  assert.equal(echo.state, 'ready');
  // The stored copy's absolute script and the plugin variables, as a Gateway agent's server gets them (phase 3). OEP's
  // launcher starts it in the stored copy and checks the program's hash recorded at consent once more.
  assert.deepEqual(echo.entry, { type: 'stdio', command: program, args: [paths.root + '/servers/echo.mjs'], cwd: paths.root,
    env: { CLAUDE_PLUGIN_ROOT: paths.root, CLAUDE_PLUGIN_DATA: paths.data, REGION: 'north' }, sha256: fingerprint(program).sha256 });
  assert.deepEqual(echo.secrets, [{ name: 'TOKEN', reference: credentialReference(serverId('synthetic-helper', 'echo'), 'TOKEN') }]);
  assert.ok(!JSON.stringify(plugin.servers).includes('synthetic-token-value'), 'a secret is a credential name here, never its value');
  const remote = plugin.servers.find(({ name }) => name === 'remote')!.entry;
  assert.deepEqual(remote && { ...remote, timeouts: undefined }, { type: 'remote', url: 'https://mcp.example.invalid/mcp',
    headers: { 'X-Region': 'north' }, localService: false, timeouts: undefined });
  assert.ok(remote?.type === 'remote' && remote.timeouts.execution > 0, 'the launcher keeps the stored limits');
  // A relative script would run from the helper's own work folder: Claude Code ignores a plugin server's cwd.
  assert.deepEqual(state(), { echo: 'ready', relative: 'refused', remote: 'ready' });

  // The program changed after consent: the server pauses for the helper and everywhere else, and is never trusted silently.
  const trusted = fingerprint(program).sha256;
  writeFileSync(program, 'synthetic runtime 2, changed');
  assert.equal(state().echo, 'program-changed');
  const stored = store.customMcpServers().find(({ id }) => id === serverId('synthetic-helper', 'echo')) as CustomStdioMcp;
  assert.equal(stored.enabled, false);
  assert.equal(stored.trust?.changed, true);
  assert.equal(stored.trust?.sha256, trusted, 'the record still describes the program the owner trusted');
  assert.equal(state().echo, 'program-changed', 'it stays paused on the next run');
});

test('a Claude Code helper never gets a plugin whose stored copy changed; the copy is marked integrity-failed', (t) => {
  const { bindings, registry, enable, paths } = setup(t);
  enable('writer', ['synthetic-notes']);
  assert.equal(bindings.helperPlugins('writer').length, 1);
  const file = join(paths.root, 'skills', 'hello', 'SKILL.md');
  chmodSync(file, 0o644);
  writeFileSync(file, '---\ndescription: Changed.\n---\nChanged outside OEP.');
  assert.deepEqual(bindings.helperPlugins('writer'), []);
  assert.equal(registry.list().find(({ name }) => name === 'synthetic-notes')!.state, 'integrity-failed');
});

test('a Claude Code helper never starts a plugin server with a ${…} OEP did not fill in (Claude Code would expand it)', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const program = syntheticProgram(root, 'runtime', 'synthetic-runtime.exe', 'synthetic runtime 1');
  const script = '${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs';
  const source = pluginSource(root, { name: 'synthetic-leaky', version: '1.0.0',
    userConfig: { region: { type: 'string', title: 'Region', description: 'Synthetic region' } } },
  { filled: { command: program, args: [script, '--region=${user_config.region}'] },
    argument: { command: program, args: [script, '--token=${SYNTHETIC_TOKEN}'] },
    fallback: { command: program, args: [script], env: { HOST: '${SYNTHETIC_HOST:-synthetic.example.invalid}' } },
    address: { type: 'http', url: 'https://${SYNTHETIC_TOKEN}.example.invalid/mcp' },
    header: { type: 'http', url: 'https://mcp.example.invalid/mcp', headers: { 'X-Host': '${SYNTHETIC_HOST:-x}' } } });
  const { bindings, enable } = setup(t, source, root);
  enable('writer', ['synthetic-leaky']);
  bindings.saveSettings('synthetic-leaky', { region: 'north' });
  const [plugin] = bindings.helperPlugins('writer');
  const state = Object.fromEntries(plugin.servers.map(server => [server.name, server.state]));
  // OEP's own variables are filled in; anything else stays out with its reason, on the address, arguments, env and headers.
  assert.deepEqual(state, { filled: 'ready', argument: 'variable', fallback: 'variable', address: 'variable', header: 'variable' });
  const filled = plugin.servers.find(({ name }) => name === 'filled')!.entry;
  assert.ok(filled?.type === 'stdio' && filled.args.includes('--region=north'));
});

// Phase 3 Gateway path, checked in the review of phase 4: OpenCode fills `{env:VAR}` and `{file:path}` only in its own
// config text (ConfigVariable.substitute), and OEP's OpenCode config holds the template and OEP's broker, never a plugin
// value. A plugin server's values go from the stored definition to OEP's own launcher, which passes them on as written.
test('a Gateway plugin server gets {env:…}, {file:…} and ${…} values as written, never filled from the environment', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugin-bindings-'));
  const program = syntheticProgram(root, 'runtime', 'synthetic-runtime.exe', 'synthetic runtime 1');
  const secretFile = join(root, 'synthetic-secret.txt');
  writeFileSync(secretFile, 'synthetic file content');
  const values = { FROM_ENV: '{env:SYNTHETIC_CANARY}', FROM_FILE: `{file:${secretFile.replaceAll('\\', '/')}}`,
    FALLBACK: '${SYNTHETIC_CANARY:-x}' };
  const source = pluginSource(root, { name: 'synthetic-literal', version: '1.0.0' },
    { literal: { command: program, args: ['--from={env:SYNTHETIC_CANARY}'], env: values } });
  const { store, bindings, enable, serverId } = setup(t, source, root);
  enable('writer', ['synthetic-literal']);
  const stored = store.customMcpServers().find(({ id }) => id === serverId('synthetic-literal', 'literal')) as CustomStdioMcp;
  assert.deepEqual(stored.command.slice(1), ['--from={env:SYNTHETIC_CANARY}']);
  assert.deepEqual({ ...stored.plainEnvironment, CLAUDE_PLUGIN_ROOT: undefined, CLAUDE_PLUGIN_DATA: undefined },
    { ...values, CLAUDE_PLUGIN_ROOT: undefined, CLAUDE_PLUGIN_DATA: undefined });
  assert.ok(bindings.serverIds('writer').includes(stored.id));

  // OEP's Gateway launcher starts the program with exactly these values (a Node script stands in for the program).
  const definition = join(root, 'definition.json');
  const report = "process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'report', params: { argv: process.argv.slice(1), env: process.env } }) + '\\n')";
  writeFileSync(definition, JSON.stringify({ ...stored, command: [process.execPath, '-e', report, '--', ...stored.command.slice(1)] }));
  const launcher = fileURLToPath(new URL('../../scripts/windows/custom-mcp-stdio.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [launcher, definition], { input: '', encoding: 'utf8', windowsHide: true, timeout: 30_000,
    env: { ...process.env, SYNTHETIC_CANARY: 'synthetic-leaked-value' } });
  const reported = JSON.parse(run.stdout.split('\n').find(line => line.includes('"report"')) ?? 'null')?.params;
  assert.ok(reported, JSON.stringify([run.status, run.stdout, run.stderr]));
  assert.deepEqual(reported.argv, ['--from={env:SYNTHETIC_CANARY}']);
  for (const [name, value] of Object.entries(values)) assert.equal(reported.env[name], value, name);
  assert.equal(reported.env.SYNTHETIC_CANARY, undefined);
  assert.ok(!run.stdout.includes('synthetic-leaked-value') && !run.stdout.includes('synthetic file content'));
});
