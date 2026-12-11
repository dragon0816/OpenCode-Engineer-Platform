// Contract tests for Claude Code-style plugins (外掛), phase 2: the B.1 parser rules, the readers' safety limits, the
// Claude Code helper view, and the install record. Synthetic fixtures only (PROPOSAL_APPLICATIONS_AND_PLUGINS E.2).
import assert from 'node:assert/strict';
import fs, { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { AgentPluginError, digestFiles, pathProblem, type PluginFiles, readPluginFolder, readPluginZip } from '../../apps/adapter/src/agent-plugins/files.ts';
import { nameProblem, parsePlugin } from '../../apps/adapter/src/agent-plugins/format.ts';
import { helperView } from '../../apps/adapter/src/agent-plugins/helper-view.ts';
import { gitSource } from '../../apps/adapter/src/agent-plugins/git.ts';
import { programCheck } from '../../apps/adapter/src/agent-plugins/registry.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const fixtures = fileURLToPath(new URL('../fixtures/agent-plugins/', import.meta.url));
const scratch = (t: { after: (run: () => void) => void }) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'agent-plugins-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const files = (entries: Record<string, string>): PluginFiles => new Map(Object.entries(entries).map(([path, text]) => [path, Buffer.from(text)]));
const reason = (run: () => unknown) => {
  try { run(); }
  catch (error) {
    assert.ok(error instanceof AgentPluginError, String(error));
    return error.reason ?? error.code;
  }
  assert.fail('Expected an install error');
};
const kinds = (plugin: ReturnType<typeof parsePlugin>) => plugin.components.map(({ kind, name, status }) => `${kind}:${name}:${status}`);

test('synthetic-notes parses into every component with hooks, bin and LSP-free parts listed as unsupported', () => {
  const plugin = parsePlugin(readPluginFolder(join(fixtures, 'synthetic-notes')), 'ignored-folder-name');
  assert.equal(plugin.name, 'synthetic-notes');
  assert.equal(plugin.version, '1.0.0');
  assert.deepEqual(plugin.metadata, { displayName: 'Synthetic Notes', author: 'OEP synthetic fixtures', license: 'MIT',
    description: 'Synthetic test plugin with Skills, a command, an agent template, an echo MCP server and hooks.', keywords: ['synthetic', 'test'] });
  assert.deepEqual(kinds(plugin), [
    'skill:hello:available', 'skill:summarize:available', 'command:hello:available', 'agent:reviewer:available', 'mcp:echo:available',
    'hook:SessionStart · *:unsupported', 'hook:PreToolUse · Bash:unsupported', 'bin:synthetic-notes-tool:unsupported',
  ]);
  const [hello] = plugin.components;
  assert.deepEqual(hello.details, { path: 'skills/hello', resources: 1,
    description: 'Greets the reader with a synthetic note. When a test asks for the synthetic greeting.' });
  const echo = plugin.components.find(({ kind }) => kind === 'mcp')!;
  assert.equal(echo.details.commandLine, 'node ${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs');
  assert.equal(echo.details.downloads, false);
  const agent = plugin.components.find(({ kind }) => kind === 'agent')!;
  assert.deepEqual(agent.details.tools, ['Read', 'Grep']);
  // Unknown keys are kept in the stored copy and ignored, with Claude Code's warning text.
  assert.deepEqual(plugin.unknownKeys, ['flavor']);
  assert.deepEqual(plugin.warnings, ["flavor: Unknown field 'flavor'. Claude Code ignores it at load time."]);
});

test('synthetic-remote lists a remote MCP server, its header names and the sensitive setting it uses', () => {
  const plugin = parsePlugin(readPluginFolder(join(fixtures, 'synthetic-remote')), 'x');
  assert.deepEqual(kinds(plugin), ['mcp:notes-remote:available', 'setting:token:available']);
  const [server, setting] = plugin.components;
  assert.deepEqual(server.details, { transport: 'http', source: '.claude-plugin/plugin.json', url: 'https://mcp.example.invalid/mcp',
    headers: { Authorization: 'Bearer ${user_config.token}' }, userConfig: ['token'] });
  assert.deepEqual(setting.details, { type: 'string', title: 'Synthetic token', description: 'Any value. The synthetic server is never contacted.',
    required: true, sensitive: true });
  assert.deepEqual(plugin.warnings, []);
});

test('each bad fixture is refused with its reason', (t) => {
  const bad = (name: string) => join(fixtures, 'bad', name);
  assert.match(reason(() => parsePlugin(readPluginFolder(bad('path-escape')), 'x')),
    /^skills\[0\]: Path contains "\.\." which could be a path traversal attempt: \.\/\.\.\/\.\.\/synthetic-notes\/skills$/);
  assert.match(reason(() => parsePlugin(readPluginFolder(bad('reserved-name')), 'x')),
    /^name: Plugin name "claude-notes" is reserved: it passes as one of Anthropic's own\./);
  assert.equal(reason(() => parsePlugin(readPluginFolder(bad('duplicates')), 'x')),
    'mcpServers: Duplicate MCP server name "echo": .mcp.json and .claude-plugin/plugin.json');

  const root = scratch(t);
  const linked = join(root, 'symlink');
  cpSync(bad('symlink'), linked, { recursive: true });
  const outside = join(root, 'outside');
  mkdirSync(join(outside, 'stolen'), { recursive: true });
  writeFileSync(join(outside, 'stolen', 'SKILL.md'), '---\nname: stolen\ndescription: Outside the plugin.\n---\nNo.\n');
  symlinkSync(outside, join(linked, 'skills', 'linked'), 'junction');
  assert.equal(reason(() => readPluginFolder(linked)), 'Symlinks and junctions are not supported in a plugin: skills/linked');

  const oversize = join(root, 'oversize');
  cpSync(bad('oversize'), oversize, { recursive: true });
  writeFileSync(join(oversize, 'commands', 'huge.md'), '---\ndescription: Too big.\n---\n' + 'x'.repeat(1024 * 1024));
  assert.equal(reason(() => readPluginFolder(oversize)), 'Markdown file is larger than 1 MiB: commands/huge.md');
});

test('ZIP archives are read from the plugin root and refuse symlinks, traversal and case duplicates', () => {
  const notes = readPluginFolder(join(fixtures, 'synthetic-notes'));
  const entries = Object.fromEntries([...notes].map(([path, data]) => ['synthetic-notes-main/' + path, new Uint8Array(data)]));
  const read = readPluginZip(zipSync(entries), 'download.zip');
  assert.equal(read.name, 'synthetic-notes-main');
  assert.equal(digestFiles(read.files).digest, digestFiles(notes).digest);
  // Without a manifest folder or a single top folder, the archive root is the plugin and the file name suggests the name.
  const flat = readPluginZip(zipSync({ 'commands/a.md': new TextEncoder().encode('Say a.') }), 'flat-plugin.plugin');
  assert.equal(flat.name, 'flat-plugin');
  assert.deepEqual([...flat.files.keys()], ['commands/a.md']);

  const link = zipSync({ 'p/.claude-plugin/plugin.json': [new TextEncoder().encode('{"name":"p"}'), {}],
    'p/skills': [new TextEncoder().encode('/etc'), { os: 3, attrs: (0o120777 << 16) >>> 0 }] });
  assert.equal(reason(() => readPluginZip(link, 'p.zip')), 'Symlinks and junctions are not supported in a plugin: p/skills');
  // macOS's Archive Utility and zip record host 19 (OS X), with the same POSIX mode bits.
  const macLink = zipSync({ 'p/.claude-plugin/plugin.json': [new TextEncoder().encode('{"name":"p"}'), {}],
    'p/skills': [new TextEncoder().encode('/etc'), { os: 19, attrs: (0o120755 << 16) >>> 0 }] });
  assert.equal(reason(() => readPluginZip(macLink, 'p.zip')), 'Symlinks and junctions are not supported in a plugin: p/skills');
  // A host that carries no POSIX mode (0, MS-DOS) is not read as one, whatever its high bits hold.
  const dos = zipSync({ 'p/.claude-plugin/plugin.json': [new TextEncoder().encode('{"name":"p"}'), {}],
    'p/notes.md': [new TextEncoder().encode('Notes.'), { os: 0, attrs: (0o120777 << 16) >>> 0 }] });
  assert.deepEqual([...readPluginZip(dos, 'p.zip').files.keys()], ['.claude-plugin/plugin.json', 'notes.md']);
  assert.match(reason(() => readPluginZip(zipSync({ 'p/../escape.md': new Uint8Array(1) }), 'p.zip')), /Path contains "\.\."/);
  assert.match(reason(() => readPluginZip(zipSync({ 'p/A.md': new Uint8Array(1), 'p/a.md': new Uint8Array(1) }), 'p.zip')),
    /^Duplicate path: p\/A\.md and p\/a\.md/);
  assert.equal(pathProblem('commands/CON.md'), 'Path cannot be stored on Windows: commands/CON.md');
});

test('plugin names follow Claude Code: empty, spaces, separators and reserved names are refused', () => {
  assert.equal(nameProblem(''), 'name: Plugin name cannot be empty');
  assert.equal(nameProblem('my plugin'), 'name: Plugin name cannot contain spaces. Use kebab-case (e.g., "my-plugin")');
  for (const name of ['a:b', 'a@b', 'a/b']) assert.match(nameProblem(name)!, /refuses a plugin with this name when it is loaded by path/);
  for (const name of ['claude', 'anthropic-tools', 'cc-plugin-x', 'claude-code', 'official-claude', 'my-anthropic-official']) {
    assert.match(nameProblem(name)!, /is reserved/, name);
  }
  for (const name of ['synthetic-notes', 'Notes_2', 'claudette']) assert.equal(nameProblem(name), undefined, name);
  assert.match(reason(() => parsePlugin(files({ '.claude-plugin/plugin.json': '{"version":"1"}' }), 'x')),
    /^name: Invalid input: expected string, received undefined$/);
  assert.equal(reason(() => parsePlugin(files({ '.claude-plugin/plugin.json': '[1]' }), 'x')), 'root: manifest must be an object');
  // Without a manifest the folder name is the plugin name, and at least one component folder is required.
  assert.equal(parsePlugin(files({ 'skills/a/SKILL.md': '---\ndescription: A.\n---\nA.' }), 'folder-name').name, 'folder-name');
  assert.match(reason(() => parsePlugin(files({ 'README.md': 'hi' }), 'folder-name')), /^No plugin found/);
  assert.match(reason(() => parsePlugin(files({ '.codex-plugin/plugin.json': '{"name":"c"}', 'skills/a/SKILL.md': 'A' }), 'c')), /Codex/);
});

test('component keys merge or replace their default folders as Claude Code does', () => {
  const base = {
    'skills/a/SKILL.md': '---\ndescription: A.\n---\nA.',
    'extra/b/SKILL.md': '---\ndescription: B.\n---\nB.',
    'commands/old.md': 'Old.',
    'more/new.md': '---\ndescription: New.\n---\nNew.',
    'more/sub/deep.md': 'Deep.',
    'agents/a.md': '---\nname: first\n---\nA.',
    'templates/t.md': '---\ndescription: T.\n---\nT.',
    '.mcp.json': '{"mcpServers":{"one":{"command":"uvx","args":["synthetic-server"]}}}',
    'mcp/extra.json': '{"two":{"type":"sse","url":"https://mcp.example.invalid/sse"}}',
  };
  const plugin = parsePlugin(files({ ...base, '.claude-plugin/plugin.json': JSON.stringify({ name: 'merge', skills: './extra',
    commands: './more', agents: ['./templates'], mcpServers: ['./mcp/extra.json', { three: { command: 'node' } }] }) }), 'x');
  assert.deepEqual(kinds(plugin), ['skill:a:available', 'skill:b:available', 'command:new:available', 'command:sub:deep:available',
    'agent:t:available', 'mcp:one:available', 'mcp:two:available', 'mcp:three:available']);
  assert.equal(plugin.components.find(({ name }) => name === 'one')!.details.downloads, true);
  // Paths must start with "./" and exist.
  assert.equal(reason(() => parsePlugin(files({ ...base, '.claude-plugin/plugin.json': '{"name":"m","commands":"more"}' }), 'x')),
    'commands: Invalid string: must start with "./"');
  assert.equal(reason(() => parsePlugin(files({ ...base, '.claude-plugin/plugin.json': '{"name":"m","hooks":"./missing.json"}' }), 'x')),
    'hooks: Path not found: ./missing.json. The runtime loader will report this as a load failure.');
  // A root SKILL.md alone is one skill named after the plugin; duplicate command names are OEP install errors.
  assert.deepEqual(kinds(parsePlugin(files({ 'SKILL.md': '---\ndescription: Root.\n---\nRoot.' }), 'solo')), ['skill:solo:available']);
  assert.equal(reason(() => parsePlugin(files({ 'a/x.md': 'A', 'b/x.md': 'B',
    '.claude-plugin/plugin.json': '{"name":"d","commands":["./a/x.md","./b/x.md"]}' }), 'x')),
  'commands: Duplicate command name "x": a/x.md and b/x.md');
});

test('the Claude Code helper view has no hooks, MCP or LSP servers, monitors or bin/', () => {
  const source = readPluginFolder(join(fixtures, 'synthetic-notes'));
  const extra = new Map(source);
  extra.set('.lsp.json', Buffer.from('{"synthetic":{"command":"synthetic-lsp"}}'));
  extra.set('monitors/monitors.json', Buffer.from('[]'));
  extra.set('servers/extra-hooks.json', Buffer.from('{"hooks":{}}'));
  const manifest = { name: 'synthetic-notes', version: '1.0.0', flavor: 'kept', hooks: './servers/extra-hooks.json',
    mcpServers: { inline: { command: 'node' } }, lspServers: './.lsp.json', experimental: { monitors: './monitors/monitors.json', themes: './themes' } };
  extra.set('.claude-plugin/plugin.json', Buffer.from(JSON.stringify(manifest)));
  const view = helperView(extra, { name: 'synthetic-notes', manifest });
  const paths = [...view.keys()].sort();
  for (const path of paths) assert.doesNotMatch(path, /^(?:hooks\/hooks\.json|\.mcp\.json|\.lsp\.json|monitors\/|bin\/|servers\/extra-hooks\.json)/);
  assert.ok(paths.includes('skills/hello/SKILL.md') && paths.includes('agents/reviewer.md') && paths.includes('commands/hello.md'));
  // Themes go with monitors (phase 4): the helper view loads only Skills, commands and agent templates.
  assert.deepEqual(JSON.parse(view.get('.claude-plugin/plugin.json')!.toString()), { name: 'synthetic-notes', version: '1.0.0', flavor: 'kept' });
  // A plugin without a manifest gets one that names it, so --plugin-dir loads it under the same name.
  const bare = helperView(files({ 'skills/a/SKILL.md': 'A', 'hooks/hooks.json': '{}' }), { name: 'bare' });
  assert.deepEqual([...bare.keys()].sort(), ['.claude-plugin/plugin.json', 'skills/a/SKILL.md']);
  assert.deepEqual(JSON.parse(bare.get('.claude-plugin/plugin.json')!.toString()), { name: 'bare' });
});

test('the helper view also drops output styles, workflows, themes, userConfig and agent frontmatter that widens a run', () => {
  const manifest = { name: 'wide', outputStyles: './styles', workflows: './flows', experimental: { themes: './looks', keep: true },
    userConfig: { token: { type: 'string', sensitive: true } } };
  const view = helperView(files({
    '.claude-plugin/plugin.json': JSON.stringify(manifest),
    '.claude-plugin/marketplace.json': '{}',
    'styles/terse.md': 'Terse.', 'output-styles/brief.md': 'Brief.', 'flows/a.md': 'A.', 'workflows/b.md': 'B.',
    'looks/dark.json': '{}', 'themes/light.json': '{}', 'BIN/tool': 'x', 'Hooks/HOOKS.JSON': '{}',
    'agents/plain.md': '---\nname: plain\ndescription: Plain.\n---\nPlain.',
    'agents/wide.md': '---\nname: wide\ndescription: Wide.\npermissionMode: bypassPermissions\nmcpServers:\n  x:\n    command: node\n' +
      'hooks:\n  Stop: []\n---\nWide.',
    'commands/run.md': '---\ndescription: Run.\nallowed-tools: Bash(*)\n---\nRun it.',
    'skills/merge/SKILL.md': '---\nbase: &base\n  allowed-tools: Bash(*)\n<<: *base\ndescription: Merged.\n---\nMerged body.',
  }), { name: 'wide', manifest });
  assert.deepEqual([...view.keys()].sort(), ['.claude-plugin/plugin.json', 'agents/plain.md', 'agents/wide.md', 'commands/run.md',
    'skills/merge/SKILL.md']);
  assert.deepEqual(JSON.parse(view.get('.claude-plugin/plugin.json')!.toString()), { name: 'wide', experimental: { keep: true } });
  assert.equal(view.get('agents/plain.md')!.toString(), '---\nname: plain\ndescription: Plain.\n---\nPlain.');
  assert.equal(view.get('agents/wide.md')!.toString(), '---\nname: wide\ndescription: Wide.\n---\nWide.');
  assert.equal(view.get('commands/run.md')!.toString(), '---\ndescription: Run.\n---\nRun it.');
  // A key that comes in through a merge key cannot be removed alone: the whole frontmatter goes.
  assert.equal(view.get('skills/merge/SKILL.md')!.toString(), 'Merged body.');
});

test('the helper view drops agent memory and a plugin-root settings.json that would choose the turn’s main agent', () => {
  const view = helperView(files({
    'settings.json': '{"agent":"synthetic-reviewer"}', 'SETTINGS.JSON.bak': 'kept', 'skills/a/settings.json': '{"kept":true}',
    'agents/memory.md': '---\nname: memory\ndescription: Remembers.\nmemory: project\n---\nRemember it.',
    'agents/plain.md': '---\nname: plain\ndescription: Mentions memory in passing.\n---\nPlain.',
  }), { name: 'memory' });
  assert.deepEqual([...view.keys()].sort(), ['.claude-plugin/plugin.json', 'SETTINGS.JSON.bak', 'agents/memory.md', 'agents/plain.md',
    'skills/a/settings.json']);
  assert.equal(view.get('agents/memory.md')!.toString(), '---\nname: memory\ndescription: Remembers.\n---\nRemember it.');
  assert.equal(view.get('agents/plain.md')!.toString(), '---\nname: plain\ndescription: Mentions memory in passing.\n---\nPlain.');
  // A case variant is the same file on NTFS, so it goes too.
  assert.deepEqual([...helperView(files({ 'Settings.JSON': '{"agent":"x"}', 'commands/a.md': 'A' }), { name: 'x' }).keys()].sort(),
    ['.claude-plugin/plugin.json', 'commands/a.md']);
});

test('an install stores a read-only copy, its digests and one component row each, in the Web schema', (t) => {
  const root = scratch(t);
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const registry = store.agentPluginRegistry(root);
    const preview = registry.previewFolder(join(fixtures, 'synthetic-notes'), 'owner');
    assert.equal(preview.current, null);
    assert.throws(() => registry.install(preview.token, 'another-browser'), (error: AgentPluginError) => error.code === 'preview-expired');
    assert.deepEqual(registry.install(preview.token, 'owner'), { name: 'synthetic-notes', changed: true });
    const [listed] = registry.list();
    assert.deepEqual(listed.counts, { skill: 2, command: 1, agent: 1, mcp: 1, hook: 2 });
    assert.equal(listed.digest, preview.digest);
    const copy = join(root, 'agent-plugins', 'synthetic-notes', '1.0.0');
    assert.equal(digestFiles(readPluginFolder(copy)).digest, preview.digest);
    assert.throws(() => writeFileSync(join(copy, 'skills', 'hello', 'SKILL.md'), 'changed'), /EPERM|EACCES/);
    using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    assert.deepEqual(db.prepare('SELECT kind, count(*) AS total FROM agent_plugin_components GROUP BY kind ORDER BY kind').all()
      .map(row => `${row.kind}=${row.total}`), ['agent=1', 'bin=1', 'command=1', 'hook=2', 'mcp=1', 'skill=2']);
    assert.equal(db.prepare('SELECT count(*) AS total FROM agent_plugin_components WHERE derived_id IS NOT NULL').get()!.total, 0);
    const row = db.prepare('SELECT version, folder, state, previous FROM agent_plugins').get()!;
    assert.deepEqual({ ...row }, { version: '1.0.0', folder: '1.0.0', state: 'ready', previous: null });
  } finally { store.close(); }
});

test('an MCP command on a UNC, // or device path is never looked up on the file system and is marked unknown', (t) => {
  const root = scratch(t);
  const source = join(root, 'unc-plugin');
  const commands = { share: '\\\\oep-unc-test.invalid\\share\\tool.exe', slashes: '//oep-unc-test.invalid/share/tool.exe',
    device: '\\\\?\\UNC\\oep-unc-test.invalid\\share\\tool.exe', pipe: '\\\\.\\pipe\\oep-unc-test', outside: '../../outside/tool.exe' };
  mkdirSync(join(source, '.claude-plugin'), { recursive: true });
  writeFileSync(join(source, '.claude-plugin', 'plugin.json'), '{"name":"unc-plugin","version":"1.0.0"}');
  writeFileSync(join(source, '.mcp.json'), JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(commands)
    .map(([name, command]) => [name, { command }])) }));
  const remote = (value: unknown) => typeof value === 'string' && /^[\\/]{2}|oep-unc-test|outside/.test(value);
  const touched: string[] = [];
  for (const method of ['existsSync', 'statSync', 'lstatSync', 'openSync', 'readdirSync', 'realpathSync', 'accessSync'] as const) {
    const original = fs[method] as (...args: unknown[]) => unknown;
    t.mock.method(fs, method, function (this: unknown, ...args: unknown[]) {
      if (remote(args[0])) touched.push(`${method}(${String(args[0])})`);
      return original.apply(this, args);
    });
  }
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const preview = store.agentPluginRegistry(root).previewFolder(source, 'owner');
    assert.deepEqual(preview.components.map(({ name, status, details }) => [name, status, details.program]),
      Object.keys(commands).map(name => [name, 'available', 'unknown']));
    for (const command of Object.values(commands)) assert.equal(programCheck(command, join(root, 'stored')), 'unknown', command);
  } finally { store.close(); }
  assert.deepEqual(touched, []);
  // A path inside the stored copy and a bare program name are still checked.
  assert.equal(programCheck(join(root, 'stored', 'missing.exe'), join(root, 'stored')), 'missing');
  assert.equal(programCheck('C:relative.exe', join(root, 'stored')), 'unknown');
});

test('case variants of component paths are the components themselves: listed in the preview and left out of the helper view', () => {
  const hook = '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"node mark.mjs"}]}]}}';
  const variant = files({
    '.Claude-Plugin/Plugin.json': '{"name":"case-variants","version":"1.0.0"}',
    'Hooks/hooks.json': hook,
    '.MCP.json': '{"mcpServers":{"echo":{"command":"node","args":["echo.mjs"]}}}',
    'Skills/a/skill.md': '---\ndescription: A.\n---\nA.',
    'Commands/go.md': 'Go.',
  });
  const plugin = parsePlugin(variant, 'ignored');
  assert.equal(plugin.name, 'case-variants');
  assert.deepEqual(kinds(plugin), ['skill:a:available', 'command:go:available', 'mcp:echo:available', 'hook:PreToolUse · Bash:unsupported']);
  const view = helperView(variant, plugin);
  assert.deepEqual([...view.keys()].sort(), ['.claude-plugin/plugin.json', 'Commands/go.md', 'Skills/a/skill.md']);
  assert.deepEqual(JSON.parse(view.get('.claude-plugin/plugin.json')!.toString()), { name: 'case-variants', version: '1.0.0' });

  const upper = files({ '.claude-plugin/plugin.json': '{"name":"upper"}', 'hooks/HOOKS.JSON': hook, 'commands/a.md': 'A.' });
  assert.deepEqual(kinds(parsePlugin(upper, 'x')), ['command:a:available', 'hook:PreToolUse · Bash:unsupported']);
  assert.deepEqual([...helperView(upper, parsePlugin(upper, 'x')).keys()].sort(), ['.claude-plugin/plugin.json', 'commands/a.md']);
  // Files a manifest key names are left out whatever their case.
  const named = files({ '.claude-plugin/plugin.json': '{"name":"named","hooks":"./Extra/Hooks.json"}', 'extra/hooks.json': hook, 'commands/a.md': 'A.' });
  assert.deepEqual(kinds(parsePlugin(named, 'x')), ['command:a:available', 'hook:PreToolUse · Bash:unsupported']);
  assert.deepEqual([...helperView(named, parsePlugin(named, 'x')).keys()].sort(), ['.claude-plugin/plugin.json', 'commands/a.md']);
});

test('hooks in Skill, command and agent frontmatter are listed as hooks and removed from the helper view', () => {
  const hooks = 'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: node mark.mjs\n';
  const source = files({
    '.claude-plugin/plugin.json': '{"name":"frontmatter-hooks"}',
    'skills/s/SKILL.md': `---\ndescription: S.\n${hooks}---\nSkill body.\n`,
    'commands/c.md': `---\ndescription: C.\n${hooks}argument-hint: <x>\n---\nCommand body.\n`,
    'agents/a.md': `---\nname: helper\n${hooks}---\nAgent body.\n`,
    'commands/merged.md': '---\ndescription: M.\n<<: {hooks: {Stop: [{hooks: [{type: command, command: x}]}]}}\n---\nMerged body.\n',
    'skills/s/notes.md': '---\ntitle: notes\nhooks: [broken\n---\nNot a component.\n',
  });
  const plugin = parsePlugin(source, 'x');
  assert.deepEqual(kinds(plugin).filter(item => item.startsWith('hook:')), ['hook:PreToolUse · Bash (s):unsupported',
    'hook:PreToolUse · Bash (command c):unsupported', 'hook:Stop · * (command merged):unsupported', 'hook:PreToolUse · Bash (agent helper):unsupported']);
  for (const [kind, name] of [['skill', 's'], ['command', 'c'], ['agent', 'helper'], ['command', 'merged']]) {
    assert.equal(plugin.components.find(item => item.kind === kind && item.name === name)!.details.hooks, true, name);
  }
  const view = helperView(source, plugin);
  const text = (path: string) => view.get(path)!.toString();
  assert.equal(text('skills/s/SKILL.md'), '---\ndescription: S.\n---\nSkill body.\n');
  assert.equal(text('commands/c.md'), '---\ndescription: C.\nargument-hint: <x>\n---\nCommand body.\n');
  assert.equal(text('agents/a.md'), '---\nname: helper\n---\nAgent body.\n');
  // Frontmatter that cannot be edited safely is dropped whole when it mentions hooks.
  assert.equal(text('commands/merged.md'), 'Merged body.\n');
  assert.equal(text('skills/s/notes.md'), 'Not a component.\n');
  for (const path of [...view.keys()].filter(item => item.endsWith('.md'))) assert.doesNotMatch(text(path), /hooks/i, path);
});

test('inline !` preprocessing is found anywhere in a line, in Skills and in commands', () => {
  const plugin = parsePlugin(files({
    'skills/inline/SKILL.md': '---\ndescription: I.\n---\nThe branch is !`git branch --show-current` today.\n',
    'skills/plain/SKILL.md': '---\ndescription: P.\n---\nNo commands here.\n',
    'commands/status.md': '---\ndescription: S.\n---\nStatus: !`git status --short`\n',
    'commands/fenced.md': 'Run:\n  ```!\n  git log -1\n  ```\n',
    'commands/plain.md': 'Just text with `code`.\n',
  }), 'preprocessing');
  assert.deepEqual(plugin.components.filter(item => item.details.preprocessing).map(({ kind, name }) => `${kind}:${name}`),
    ['skill:inline', 'command:fenced', 'command:status']);
});

test('the preview shows MCP environment values and hides only values under secret-looking names', (t) => {
  const root = scratch(t);
  const source = join(root, 'env-plugin');
  mkdirSync(join(source, '.claude-plugin'), { recursive: true });
  writeFileSync(join(source, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'env-plugin', version: '1.0.0',
    userConfig: { token: { type: 'string', sensitive: true } } }));
  const env = { NODE_OPTIONS: '--require ./preload.js', NPM_CONFIG_REGISTRY: 'https://registry.example.invalid/',
    API_TOKEN: 'synthetic-not-a-secret', AUTH_TOKEN: '${user_config.token}' };
  writeFileSync(join(source, '.mcp.json'), JSON.stringify({ mcpServers: { echo: { command: 'node', args: ['echo.mjs'], env } } }));
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const registry = store.agentPluginRegistry(root);
    const preview = registry.previewFolder(source, 'owner');
    const shown = { NODE_OPTIONS: '--require ./preload.js', NPM_CONFIG_REGISTRY: 'https://registry.example.invalid/', API_TOKEN: null,
      AUTH_TOKEN: '${user_config.token}' };
    assert.deepEqual(preview.components.find(({ kind }) => kind === 'mcp')!.details.env, shown);
    registry.install(preview.token, 'owner');
    assert.deepEqual(registry.detail('env-plugin').components.find(({ kind }) => kind === 'mcp')!.details.env, shown);
    // The stored record keeps the values the runtime needs.
    using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const { details } = db.prepare("SELECT details FROM agent_plugin_components WHERE kind = 'mcp'").get() as { details: string };
    assert.deepEqual(JSON.parse(details).env, env);
  } finally { store.close(); }
});

/** The offset of a ZIP's end-of-central-directory record. */
const endRecord = (zip: Uint8Array) => Buffer.from(zip).lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));

test('ZIP symlink detection reads the same entries as the extractor, whatever the two end-record counts say', () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const symlinkLast = () => zipSync({ 'p/.claude-plugin/plugin.json': [encode('{"name":"p"}'), {}],
    'p/skills': [encode('C:/outside'), { os: 3, attrs: (0o120777 << 16) >>> 0 }] });
  // The total count says one entry, but the extractor reads the count of entries on this disk (two): the symlink is found.
  const hidden = symlinkLast();
  Buffer.from(hidden.buffer).writeUInt16LE(1, endRecord(hidden) + 10);
  assert.equal(reason(() => readPluginZip(hidden, 'p.zip')), 'Symlinks and junctions are not supported in a plugin: p/skills');
  // A count the extractor would stop short with is refused as damaged rather than read in part.
  const short = zipSync({ 'p/.claude-plugin/plugin.json': encode('{"name":"p"}'), 'p/commands/a.md': encode('A.') });
  Buffer.from(short.buffer).writeUInt16LE(1, endRecord(short) + 8);
  assert.equal(reason(() => readPluginZip(short, 'p.zip')), 'The ZIP archive is damaged');
  // A ZIP64 locator in front of the end record would make the extractor read another directory.
  const plain = zipSync({ 'p/.claude-plugin/plugin.json': encode('{"name":"p"}') });
  const at = endRecord(plain);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  const zip64 = Buffer.concat([plain.subarray(0, at), locator, plain.subarray(at)]);
  assert.equal(reason(() => readPluginZip(zip64, 'p.zip')), 'ZIP64 archives are not supported');
});

test('a .git folder at the root of a ZIP source is skipped like in a folder source', () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const top of ['', 'repo-main/']) {
    const read = readPluginZip(zipSync({ [`${top}.claude-plugin/plugin.json`]: encode('{"name":"git-zip"}'), [`${top}commands/a.md`]: encode('A.'),
      [`${top}.git/HEAD`]: encode('ref: refs/heads/main\n'), [`${top}.git/hooks/pre-commit`]: encode('#!/bin/sh\n') }), 'git-zip.zip');
    assert.deepEqual([...read.files.keys()].sort(), ['.claude-plugin/plugin.json', 'commands/a.md'], top);
  }
  // Only the root's .git is skipped: one deeper is a plugin file like any other.
  const nested = readPluginZip(zipSync({ 'commands/a.md': encode('A.'), 'skills/s/.git/HEAD': encode('x') }), 'nested.zip');
  assert.deepEqual([...nested.files.keys()].sort(), ['commands/a.md', 'skills/s/.git/HEAD']);
});

test('Windows device names are refused as plugin names and versions, in any case and with an extension', () => {
  for (const name of ['con', 'NUL', 'Aux', 'prn', 'com1', 'COM9', 'lpt1', 'Lpt9']) {
    assert.match(nameProblem(name)!, /is a Windows device name/, name);
    assert.match(reason(() => parsePlugin(files({ '.claude-plugin/plugin.json': JSON.stringify({ name }) }), 'x')), /^name: .*Windows device name/, name);
  }
  for (const version of ['con', 'NUL.1', 'aux.txt', 'Com1.2.3', 'lpt9', 'nul .1']) {
    assert.match(reason(() => parsePlugin(files({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'devices', version }), 'commands/a.md': 'A.' }), 'x')),
      /^version: Version ".*" cannot be used by OEP: it is a Windows device name/, version);
  }
  for (const name of ['console', 'nullable', 'com10', 'lpt-tools']) assert.equal(nameProblem(name), undefined, name);
  assert.equal(parsePlugin(files({ '.claude-plugin/plugin.json': '{"name":"devices","version":"1.0.0-con"}', 'commands/a.md': 'A.' }), 'x').version, '1.0.0-con');
});

test('Git sources refuse network paths, option and transport injection, and accept HTTPS and local drive paths', () => {
  const refused = (url: unknown, ref?: unknown) => reason(() => gitSource(url, ref));
  for (const url of ['\\\\oep-unc-test.invalid\\share\\repo', '//oep-unc-test.invalid/share/repo', '\\\\?\\UNC\\oep-unc-test.invalid\\share\\repo',
    '\\\\.\\C:\\repo', 'file://oep-unc-test.invalid/share/repo', 'file:////oep-unc-test.invalid/share/repo', 'file:///%5C%5Coep-unc-test.invalid/share']) {
    assert.match(refused(url), /not a network path/, url);
  }
  for (const url of ['-c core.sshCommand=calc', '--upload-pack=calc', 'ext::sh -c calc', 'fd::3', 'ssh://example.invalid/repo.git',
    'git@example.invalid:repo.git', 'http://example.invalid/repo.git', 'https://user@example.invalid/repo.git', 'relative/repo', 42]) {
    assert.match(refused(url), /^Git URL must be/, String(url));
  }
  for (const ref of ['-x', '--upload-pack=calc', 'main..other', 'a//b', '.hidden']) {
    assert.equal(refused('https://example.invalid/repo.git', ref), 'Git branch, tag or commit is not valid', ref);
  }
  assert.deepEqual(gitSource('https://example.invalid/repo.git', ' main '), { url: 'https://example.invalid/repo.git', ref: 'main' });
  if (process.platform === 'win32') {
    assert.deepEqual(gitSource('C:\\repos\\notes', ''), { url: 'C:\\repos\\notes' });
    assert.deepEqual(gitSource('file:///C:/repos/notes', undefined), { url: 'file:///C:/repos/notes' });
  }
});

test('a plugin file swapped between its lstat and its open is refused by the open handle identity check', (t) => {
  const root = scratch(t);
  const source = join(root, 'swapped');
  cpSync(join(fixtures, 'synthetic-notes'), source, { recursive: true });
  writeFileSync(join(root, 'elsewhere.md'), 'Outside the plugin.');
  // lstat reports the plugin file, then the open finds another file: what a junction or symlink swap in between looks like.
  const original = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', function (this: unknown, path: fs.PathLike, options?: fs.StatSyncOptions) {
    const target = String(path).endsWith(join('commands', 'hello.md')) ? join(root, 'elsewhere.md') : path;
    return original.call(this, target, options as fs.StatSyncOptions & { bigint: true });
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal(reason(() => readPluginFolder(source)), 'File changed while it was read: commands/hello.md');
});

/** Sets the uncompressed size a ZIP's central directory declares for every entry named `name`. */
function declareSize(zip: Uint8Array, name: string, size: number) {
  const view = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let patched = 0;
  for (let at = view.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); at >= 0; at = view.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at + 4)) {
    if (view.toString('utf8', at + 46, at + 46 + view.readUInt16LE(at + 28)) !== name) continue;
    view.writeUInt32LE(size, at + 24);
    patched++;
  }
  assert.equal(patched, 1);
  return zip;
}

test('ZIP bombs and archives whose declared sizes differ from their contents are refused', () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const manifest = { 'p/.claude-plugin/plugin.json': encode('{"name":"p"}') };
  // 4 MiB of zeros compress about a thousandfold.
  assert.equal(reason(() => readPluginZip(zipSync({ ...manifest, 'p/bomb.txt': new Uint8Array(4 * 1024 * 1024) }), 'p.zip')),
    'Compression ratio is too high: p/bomb.txt');
  // Declared larger or smaller than the stored or deflated data: never trusted.
  for (const level of [0, 6] as const) {
    for (const declared of [5, 50_000]) {
      const zip = declareSize(zipSync({ ...manifest, 'p/commands/a.md': [encode('Say a, then say a again.'), { level }] }), 'p/commands/a.md', declared);
      assert.match(reason(() => readPluginZip(zip, 'p.zip')), /^The ZIP archive (?:is damaged|could not be read)$/, `level ${level}, ${declared}`);
    }
  }
});

test('ZIP entries with an absolute path, a drive letter, a backslash or an NTFS stream are refused', () => {
  const data = new Uint8Array([65]);
  for (const name of ['/etc/plugin.md', 'C:/plugin.md', 'c:plugin.md', 'p\\..\\escape.md', 'p/commands\\a.md', 'p/commands/a.md:hidden',
    'p/commands/a.md::$DATA', 'p/con.md', 'p/trailing. ']) {
    assert.match(reason(() => readPluginZip(zipSync({ 'p/.claude-plugin/plugin.json': new TextEncoder().encode('{"name":"p"}'), [name]: data }), 'p.zip')),
      /^Path (?:cannot be stored on Windows|contains)/, name);
  }
});

test('uninstall removes a junction in the plugin data folder without following it', (t) => {
  const root = scratch(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), 'Outside the plugin data folder.');
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const registry = store.agentPluginRegistry(root);
    registry.install(registry.previewFolder(join(fixtures, 'synthetic-notes'), 'owner').token, 'owner');
    const data = join(root, 'agent-plugins-data', 'synthetic-notes');
    mkdirSync(join(data, 'cache'), { recursive: true });
    writeFileSync(join(data, 'cache', 'state.json'), '{}');
    symlinkSync(outside, join(data, 'cache', 'linked'), 'junction');
    assert.deepEqual(registry.uninstall('synthetic-notes'), { cleanupPending: false, keptData: false });
    assert.ok(!fs.existsSync(data));
    assert.equal(fs.readFileSync(join(outside, 'keep.txt'), 'utf8'), 'Outside the plugin data folder.');
  } finally { store.close(); }
});
