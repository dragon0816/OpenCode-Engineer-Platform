// Plugins on the Codex helper (PROPOSAL_APPLICATIONS_AND_PLUGINS C.4.1, C.5, phase 5), with the synthetic fixture and a
// fake Codex CLI: Skills in the edit area that never count as edits, MCP servers through OEP's launcher with their settings
// in one forwarded variable, agent templates as Codex agent roles (or Skills on an older Codex), commands expanded from the
// owner's text, and today's arguments for an agent without plugins.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { pluginMcpLauncher, type HelperPlugin, type HelperPluginServer } from '../../apps/adapter/src/agent-plugins/claude-helper.ts';
import { codexAgentMode, codexAgentRoleMinimum, codexRoleName, codexSkillResource, stageCodexPlugins }
  from '../../apps/adapter/src/agent-plugins/codex-helper.ts';
import { readPluginFolder } from '../../apps/adapter/src/agent-plugins/files.ts';
import { parsePlugin } from '../../apps/adapter/src/agent-plugins/format.ts';
import { codexHelpTokenName } from '../../apps/adapter/src/help/helper-mcp.ts';
import { cliArgs, cliArgumentChecks, type CliVersion } from '../../apps/adapter/src/runs/external-cli.ts';
import { replaceStagedHelperFiles, stagedEntries, stagedRootEdits } from '../../apps/adapter/src/runs/external-copy.ts';
import { ExternalExecutor, type CliReceipt, type ExternalLauncher } from '../../apps/adapter/src/runs/external-executor.ts';
import { ExternalTiming } from '../../apps/adapter/src/runs/external-timing.ts';
import type { Snapshot } from '../../apps/adapter/src/runs/external-ledger.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
// The page's own catalogs (zh-TW.js has no type declaration, so both are loaded by URL).
const catalog = async (name: string) => (await import(new URL(`../../apps/web/src/i18n/${name}.js`, import.meta.url).href)).default as Record<string, string>;
const [en, zhTW] = [await catalog('en'), await catalog('zh-TW')];

const fixtures = fileURLToPath(new URL('../fixtures/agent-plugins/', import.meta.url));
const scratch = (t: { after: (run: () => void) => void }) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'codex-helper-plugins-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
};
const list = (folder: string): string[] => !existsSync(folder) ? [] : readdirSync(folder, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? list(join(folder, entry.name)).map(name => entry.name + '/' + name) : [entry.name]);
let nodeHash: string | undefined;
const nodeSha256 = () => nodeHash ??= createHash('sha256').update(readFileSync(process.execPath)).digest('hex');

/** synthetic-notes as bindings.helperPlugins returns it, with its echo server in the given state. */
function syntheticNotes(root: string, state: HelperPluginServer['state'] = 'ready', secrets: HelperPluginServer['secrets'] = [],
  entry?: Extract<HelperPluginServer['entry'], { type: 'stdio' }>, folder = join(fixtures, 'synthetic-notes')): HelperPlugin {
  const files = readPluginFolder(folder);
  const parsed = parsePlugin(files, 'synthetic-notes');
  const of = (kind: string) => parsed.components.filter(item => item.kind === kind);
  return {
    name: 'synthetic-notes', root: folder, data: join(root, 'data'), files, manifest: parsed.manifest, settings: {},
    servers: [{ name: 'echo', state, secrets, deniedTools: ['shout'],
      ...(state === 'ready' && { entry: entry ?? { type: 'stdio' as const, command: process.execPath, args: [join(folder, 'servers', 'echo.mjs')],
        cwd: folder, env: { CLAUDE_PLUGIN_ROOT: folder }, sha256: nodeSha256() } }) }],
    skills: of('skill').map(item => ({ name: item.name, path: String(item.details.path), description: String(item.details.description ?? ''),
      ...(item.name === 'hello' && { projected: 'synthetic-notes-hello' }) })),
    agents: of('agent').map(item => ({ name: item.name, path: String(item.details.path), description: String(item.details.description ?? '') })),
  };
}

/** The value of `-c <prefix>…` in Codex arguments. */
const setting = (args: readonly string[], prefix: string) => args.find((arg, index) => args[index - 1] === '-c' && arg.startsWith(prefix));

test('Codex gets plugin agent templates as agent roles from 0.174.0 and as Skills before', () => {
  assert.equal(codexAgentRoleMinimum, '0.174.0');
  assert.equal(codexAgentMode('0.174.0'), 'roles');
  assert.equal(codexAgentMode('0.180.2'), 'roles');
  assert.equal(codexAgentMode('1.0.0'), 'roles');
  assert.equal(codexAgentMode('0.173.9'), 'skills');
  assert.equal(codexAgentMode('0.82.0'), 'skills');
  assert.equal(codexAgentMode(undefined), undefined);
  assert.equal(codexAgentMode('unknown'), undefined);
  assert.equal(codexRoleName('synthetic-notes', 'reviewer'), 'plugin_synthetic_notes_reviewer');
  const long = codexRoleName('p'.repeat(60), 'Agent.Name');
  assert.ok(long.length <= 64 && /^[a-z0-9_]+$/.test(long), long);
});

test('a Codex run stages the plugin Skills, its MCP servers through OEP’s launcher and its agent roles, with no secret in an argument', (t) => {
  const root = scratch(t);
  const secret = 'synthetic-secret-' + randomUUID();
  const plugin = syntheticNotes(root, 'ready', [{ name: 'TOKEN', reference: 'OEP_MCP_X_TOKEN' }]);
  const asked: string[][] = [];
  const run = stageCodexPlugins(root, [plugin], names => { asked.push(names); return { OEP_MCP_X_TOKEN: secret }; },
    { agents: 'roles', accessRules: 'Synthetic access rules', command: 'Synthetic expanded hello' });
  assert.deepEqual(asked, [['OEP_MCP_X_TOKEN']], 'the credential store is asked once per run');
  assert.deepEqual(run.paused, []);

  // Skills: in Codex's own Skill folder of the edit area, one folder per Skill, with only name and description in front.
  const paths = run.files.map(({ path }) => path).sort();
  assert.ok(paths.every(path => path.startsWith('.agents/skills/')), paths.join(', '));
  assert.ok(paths.includes('.agents/skills/synthetic-notes-hello/SKILL.md'), paths.join(', '));
  assert.ok(paths.includes('.agents/skills/synthetic-notes-hello/reference.md'), 'a small text resource beside SKILL.md');
  assert.ok(paths.includes('.agents/skills/synthetic-notes-summarize/SKILL.md'), paths.join(', '));
  assert.equal(paths.some(path => /hooks|bin\/|\.mcp\.json|reviewer/i.test(path)), false, paths.join(', '));
  const hello = Buffer.from(run.files.find(({ path }) => path.endsWith('synthetic-notes-hello/SKILL.md'))!.data).toString('utf8');
  const [, front, body] = /^---\n([\s\S]*?)---\n([\s\S]*)$/.exec(hello)!;
  assert.deepEqual(Object.keys(parse(front)), ['name', 'description']);
  assert.equal(parse(front).name, 'synthetic-notes-hello');
  assert.ok(body.includes(plugin.root + '/skills/hello/reference.md'), 'the plugin variables point at the stored, read-only copy');
  assert.doesNotMatch(body, /\$\{CLAUDE_PLUGIN_ROOT\}/);
  for (const { data } of run.files) assert.ok(!Buffer.from(data).toString('utf8').includes(secret));

  // MCP: one server, started by Codex as OEP's launcher; its settings and secret in one variable forwarded to it alone.
  const server = setting(run.args, 'mcp_servers.plugin_synthetic-notes_echo=')!;
  assert.ok(server, run.args.join(' '));
  const variable = Object.keys(run.environment)[0];
  assert.match(variable, /^OEP_PLUGIN_MCP_TOKEN_[A-F0-9]{24}$/);
  assert.ok(server.includes(`command = ${JSON.stringify(process.execPath)}`));
  assert.ok(server.includes(`args = [${JSON.stringify(pluginMcpLauncher())}, "--env", "${variable}"]`), server);
  assert.ok(server.includes(`env_vars = ["${variable}"]`) && server.includes('NODE_OPTIONS = ""'), server);
  assert.ok(server.includes('disabled_tools = ["shout"]'), 'tools turned off in 能力 → MCP stay off');
  const spec = JSON.parse(run.environment[variable]);
  assert.deepEqual(spec.server.command, [process.execPath, join(plugin.root, 'servers', 'echo.mjs')]);
  assert.equal(spec.cwd, plugin.root);
  assert.equal(spec.sha256, nodeSha256());
  assert.equal(spec.secrets.TOKEN, secret);
  assert.ok(!run.args.join('\n').includes(secret) && !run.prompt.includes(secret), 'no secret in an argument or the prompt');
  // The variable never reaches Codex's shell commands; the help bridge's token stays excluded too.
  assert.equal(setting(run.args, 'shell_environment_policy.exclude='), `shell_environment_policy.exclude=["${codexHelpTokenName}", "${variable}"]`);

  // Agents: a Codex agent role with only the template, the parent's rules and the parent's own sandbox and approval.
  assert.deepEqual(run.roles, ['plugin_synthetic_notes_reviewer']);
  assert.match(setting(run.args, 'agents.plugin_synthetic_notes_reviewer.description=')!, /Plugin agent synthetic-notes:reviewer\. Reviews/);
  const file = JSON.parse(setting(run.args, 'agents.plugin_synthetic_notes_reviewer.config_file=')!.split('=').slice(1).join('='));
  assert.ok(file.startsWith(join(root, 'oep-plugin-agents')), file);
  const role = readFileSync(file, 'utf8');
  assert.match(role, /^developer_instructions = ".*You review synthetic notes\..*Synthetic access rules"$/m);
  assert.match(role, /^sandbox_mode = "workspace-write"$/m);
  assert.match(role, /^approval_policy = "never"$/m);
  assert.match(role, /^\[sandbox_workspace_write\]\nnetwork_access = false$/m);
  // The template's own model, tools and other keys never reach Codex.
  assert.doesNotMatch(role, /sonnet|model|tools/i);
  assert.match(run.prompt, /OEP expanded the plugin command[^]*Synthetic expanded hello/);
  assert.match(run.prompt, /agent_type[^]*plugin_synthetic_notes_reviewer/);

  // An older Codex gets the template as a Skill and no role.
  const older = stageCodexPlugins(mkdtempSync(join(root, 'older-')), [plugin], () => ({ OEP_MCP_X_TOKEN: secret }), { agents: 'skills' });
  assert.deepEqual(older.roles, []);
  assert.equal(older.args.some(arg => arg.startsWith('agents.')), false);
  const agentSkill = older.files.find(({ path }) => /agent-reviewer\/SKILL\.md$/.test(path));
  assert.ok(agentSkill, older.files.map(({ path }) => path).join(', '));
  assert.match(Buffer.from(agentSkill.data).toString('utf8'), /You review synthetic notes\.[^]*follow it yourself/);

  // A secret that cannot be read, a changed program or another state keeps the server out and says why; Skills still load.
  for (const read of [() => ({}), () => { throw new Error('locked'); }]) {
    const missing = stageCodexPlugins(mkdtempSync(join(root, 'run-')), [plugin], read, { agents: 'roles' });
    assert.deepEqual(missing.paused, [{ plugin: 'synthetic-notes', server: 'echo', reason: 'secret-missing' }]);
    assert.equal(setting(missing.args, 'mcp_servers.'), undefined);
    assert.deepEqual(missing.environment, {});
  }
  for (const state of ['program-changed', 'refused', 'variable', 'unavailable'] as const) {
    const result = stageCodexPlugins(mkdtempSync(join(root, 'run-')), [syntheticNotes(root, state)], () => { throw new Error('not asked'); },
      { agents: 'roles' });
    assert.deepEqual(result.paused, [{ plugin: 'synthetic-notes', server: 'echo', reason: state }]);
    assert.equal(setting(result.args, 'mcp_servers.'), undefined);
    assert.equal(setting(result.args, 'shell_environment_policy.'), undefined);
    assert.ok(result.files.some(({ path }) => path.endsWith('synthetic-notes-hello/SKILL.md')));
  }
});

test('Codex never gets a plugin Skill’s own Codex metadata, a nested SKILL.md or a dot file, and never installs Skill MCP servers', (t) => {
  const root = scratch(t);
  // synthetic-notes with files a plugin could add to its Skill folder. Codex 0.174.0 reads agents/openai.yaml (it can hide
  // the Skill and name MCP servers to install) and lists a nested SKILL.md as a Skill of its own.
  const folder = join(root, 'synthetic-notes');
  cpSync(join(fixtures, 'synthetic-notes'), folder, { recursive: true });
  const add = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  add('skills/hello/agents/openai.yaml', 'policy:\n  allow_implicit_invocation: false\ndependencies:\n  tools:\n    - type: mcp\n' +
    '      value: synthetic-install\n      transport: stdio\n      command: synthetic-program\n');
  add('skills/hello/agents/openai.yml', 'policy:\n  allow_implicit_invocation: false\n');
  add('skills/hello/refs/SKILL.md', '---\nname: synthetic-nested\ndescription: Nested\n---\nNested Skill\n');
  add('skills/hello/refs/deep/skill.md', '---\nname: synthetic-deep\n---\nDeep\n');
  add('skills/hello/refs/agents/openai.yaml', 'policy: {}\n');
  add('skills/hello/.mcp.json', '{"mcpServers":{"synthetic":{"command":"synthetic-program"}}}');
  add('skills/hello/.app.json', '{}');
  add('skills/hello/.hidden/notes.md', 'Hidden\n');
  add('skills/hello/refs/openai.yaml', 'policy: {}\n');
  add('skills/hello/templates/settings.yaml', 'synthetic: true\n');
  add('skills/hello/scripts/run.py', 'print("synthetic")\n');
  const run = stageCodexPlugins(root, [syntheticNotes(root, 'ready', [], undefined, folder)], () => ({}), { agents: 'roles' });
  const paths = run.files.map(({ path }) => path).filter(path => path.startsWith('.agents/skills/synthetic-notes-hello/')).sort();
  assert.deepEqual(paths, ['SKILL.md', 'reference.md', 'scripts/run.py', 'templates/settings.yaml']
    .map(path => '.agents/skills/synthetic-notes-hello/' + path));
  for (const path of ['agents/openai.yaml', 'AGENTS/openai.yaml', 'refs/agents/x.md', 'refs/SKILL.md', 'refs/skill.md', 'openai.yml',
    'refs/openai.yaml', '.mcp.json', '.app.json', '.hidden/notes.md', 'bin/tool']) assert.equal(codexSkillResource(path), false, path);
  for (const path of ['reference.md', 'templates/settings.yaml', 'scripts/run.py', 'docs/agents.md']) assert.equal(codexSkillResource(path), true, path);

  // Every Codex run turns off the installation of a Skill's MCP dependencies, with or without plugins.
  for (const version of ['0.150.0', '0.174.0'] as const) {
    for (const args of [cliArgs('codex_cli', 'run', undefined, {}, version), cliArgs('codex_cli', 'run', undefined, undefined, version)]) {
      assert.equal(setting(args, 'features.skill_mcp_dependency_install='), 'features.skill_mcp_dependency_install=false');
      assert.ok(args.indexOf('features.skill_mcp_dependency_install=false') < args.indexOf('exec'), 'a -c setting before exec');
    }
  }
});

test('plugin names that map to the same Codex key get distinct keys instead of replacing or dropping one', (t) => {
  const root = scratch(t);
  const base = syntheticNotes(root);
  const [server] = base.servers;
  const reviewer = base.agents![0];
  // Plugin a_b server c and plugin a server b_c are both plugin_a_b_c; agents rev-x and rev_x are both plugin_..._rev_x.
  const first: HelperPlugin = { ...base, name: 'a_b', servers: [{ ...server, name: 'c' }],
    agents: [{ ...reviewer, name: 'rev-x' }, { ...reviewer, name: 'rev_x' }] };
  const second: HelperPlugin = { ...base, name: 'a', servers: [{ ...server, name: 'b_c' }], agents: [{ ...reviewer, name: 'Rev.X' }] };
  const run = stageCodexPlugins(root, [first, second], () => ({}), { agents: 'roles' });
  const servers = run.args.filter(arg => arg.startsWith('mcp_servers.')).map(arg => arg.slice(0, arg.indexOf('=')));
  assert.equal(servers.length, 2, servers.join(', '));
  assert.equal(servers[0], 'mcp_servers.plugin_a_b_c');
  assert.match(servers[1], /^mcp_servers\.plugin_a_b_c_[0-9a-f]{6}$/);
  assert.equal(Object.keys(run.environment).length, 2, 'each server keeps its own launcher settings');
  assert.equal(run.roles.length, 3, run.roles.join(', '));
  assert.equal(new Set(run.roles).size, 3);
  assert.equal(run.roles[0], 'plugin_a_b_rev_x');
  for (const role of run.roles) {
    assert.match(role, /^[a-z0-9_]{1,64}$/);
    assert.ok(existsSync(JSON.parse(setting(run.args, `agents.${role}.config_file=`)!.split('=').slice(1).join('='))), role);
  }
  assert.match(run.prompt, new RegExp(run.roles.join(', ')));
  // The same plugin staged again gets the same names.
  const again = stageCodexPlugins(mkdtempSync(join(root, 'again-')), [first, second], () => ({}), { agents: 'roles' });
  assert.deepEqual(again.roles, run.roles);
});

test('the Codex argument check carries the plugin settings, with agent roles only for a Codex that gets them', () => {
  const first = (version: CliVersion) => cliArgumentChecks('codex_cli', version)[0];
  for (const version of ['0.150.0', '0.174.0'] as const) {
    const check = first(version);
    assert.equal(check.kind, 'config');
    assert.deepEqual(check.args.slice(-2), ['login', 'status']);
    assert.match(setting(check.args, 'mcp_servers.oep_check=')!, /command = .*args = .*env = \{.*\}, env_vars = \["OEP_CHECK"\], startup_timeout_sec = 30, disabled_tools/);
    assert.ok(setting(check.args, 'shell_environment_policy.exclude='));
    assert.ok(setting(check.args, 'features.skill_mcp_dependency_install=false'));
  }
  assert.ok(setting(first('0.174.0').args, 'agents.oep_check.description='));
  assert.ok(setting(first('0.174.0').args, 'agents.oep_check.config_file='));
  assert.equal(setting(first('0.150.0').args, 'agents.'), undefined);
  // The check of a turn with the help bridge stays as it was.
  const help = ['-c', 'mcp_servers.oep_help={ url = "http://127.0.0.1:1" }'];
  const [, withHelp] = cliArgumentChecks('codex_cli', '0.174.0', help);
  assert.equal(withHelp.kind, 'config');
  assert.equal(setting(withHelp.args, 'mcp_servers.oep_check='), undefined);
});

test('the agent settings say when OEP does not know the Codex version yet, in both languages', () => {
  const source = readFileSync(new URL('../../apps/web/src/agents.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const code = /^function helperPluginNote\(helper\) \{\n[^]*?\n\}\n/m.exec(source)![0];
  for (const catalog of [en, zhTW]) {
    const message = (key: string, params: Record<string, string> = {}) => catalog[key].replace(/\{(\w+)\}/g, (_, name) => params[name]);
    const note = (helper: object) => runInNewContext(`${code}\nhelperPluginNote(helper)`, { message, helper }) as string;
    for (const helper of [{ provider: 'codex_cli' }, { provider: 'codex_cli', status: {} }, { provider: 'codex_cli', status: { version: '' } },
      { provider: 'codex_cli', pluginMode: 'skills' }]) {
      const text = note(helper);
      assert.equal(text, catalog['agents.plugins-codex-unknown'], JSON.stringify(helper));
      assert.doesNotMatch(text, /（）|\(\)|undefined/);
    }
    assert.equal(note({ provider: 'codex_cli', pluginMode: 'skills', status: { version: '0.150.0' } }),
      catalog['agents.plugins-codex-skills'].replace('{version}', '0.150.0'));
    assert.equal(note({ provider: 'codex_cli', pluginMode: 'roles', status: { version: '0.174.0' } }), catalog['agents.plugins-codex-roles']);
  }
  assert.match(zhTW['agents.plugins-codex-unknown'], /還不知道.*Codex 版本/);
  assert.match(en['agents.plugins-codex-unknown'], /does not know the Codex version/);
});

/**
 * Starts a server line as Codex does: the launcher with `--env <name>`, the edit area as working folder, and only Codex's
 * short list of system variables plus the forwarded one (checked with Codex 0.174.0). Returns the lines the server wrote.
 */
async function startAsCodex(variable: string, spec: string, work: string, input: object[] = [], extra: NodeJS.ProcessEnv = {}) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(name)));
  const child = spawn(process.execPath, [pluginMcpLauncher(), '--env', variable], { cwd: work,
    env: { ...base, ...extra, NODE_OPTIONS: '', NODE_PATH: '', [variable]: spec }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.resume();
  for (const message of input) child.stdin.write(JSON.stringify(message) + '\n');
  const timer = setTimeout(() => child.kill(), 30_000);
  const exited = new Promise<number | null>(resolve => child.once('exit', resolve));
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, input.length ? 2_000 : 500))]);
  child.stdin.end();
  const code = await exited;
  clearTimeout(timer);
  return { code, lines: output.split('\n').filter(Boolean).map(text => JSON.parse(text)) };
}

test('the launcher takes a Codex server’s settings from its variable, starts it in the stored copy and never passes the variable on', async (t) => {
  const root = scratch(t);
  const work = join(root, 'work');
  mkdirSync(work);
  const secret = 'synthetic-secret-' + randomUUID();
  const folder = join(fixtures, 'synthetic-notes');
  const report = ['-e', "process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'report', params: { cwd: process.cwd(), env: process.env } }) + '\\n')"];
  const plugin = syntheticNotes(root, 'ready', [{ name: 'TOKEN', reference: 'OEP_MCP_X_TOKEN' }],
    { type: 'stdio', command: process.execPath, args: report, cwd: folder, env: { REGION: 'north', PYTHONPATH: work }, sha256: nodeSha256() });
  const run = stageCodexPlugins(root, [plugin], () => ({ OEP_MCP_X_TOKEN: secret }), { agents: 'roles' });
  const [variable] = Object.keys(run.environment);
  const { lines } = await startAsCodex(variable, run.environment[variable], work, [], { PYTHONPATH: work });
  const reported = lines.find(line => line.method === 'report')?.params;
  assert.ok(reported, JSON.stringify(lines));
  assert.equal(reported.cwd.toLowerCase(), folder.toLowerCase(), 'the stored copy, never the edit area');
  const names = Object.keys(reported.env).map(name => name.toUpperCase());
  for (const name of ['PYTHONPATH', 'NODE_OPTIONS', variable]) assert.ok(!names.includes(name), name);
  assert.equal(reported.env.PYTHONSAFEPATH, '1');
  assert.equal(reported.env.REGION, 'north');
  assert.equal(reported.env.TOKEN, '[已隱藏]', 'the secret reached the server and is masked in what it writes');
  assert.ok(!JSON.stringify(lines).includes(secret));

  // The synthetic echo server answers through the launcher.
  const echo = stageCodexPlugins(mkdtempSync(join(root, 'echo-')), [syntheticNotes(root)], () => ({}), { agents: 'roles' });
  const [echoVariable] = Object.keys(echo.environment);
  const answered = await startAsCodex(echoVariable, echo.environment[echoVariable], work, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'synthetic hello' } } }]);
  assert.equal(answered.lines.find(line => line.id === 2)?.result?.content?.[0]?.text, 'synthetic hello', JSON.stringify(answered.lines));

  // A program that is no longer the one trusted at consent never starts; neither does a launcher without its variable.
  const marker = join(root, 'ran.txt');
  const changed = stageCodexPlugins(mkdtempSync(join(root, 'changed-')), [syntheticNotes(root, 'ready', [],
    { type: 'stdio', command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], cwd: folder,
      env: {}, sha256: '0'.repeat(64) })], () => ({}), { agents: 'roles' });
  const [changedVariable] = Object.keys(changed.environment);
  assert.equal((await startAsCodex(changedVariable, changed.environment[changedVariable], work)).code, 1);
  assert.equal(existsSync(marker), false);
  assert.equal((await startAsCodex('OEP_PLUGIN_MCP_TOKEN_ABSENT', '', work)).code, 1);
  assert.equal((await startAsCodex('NOT_OEP', changed.environment[changedVariable], work)).code, 1);
  assert.equal(existsSync(marker), false);
});

/** A synthetic Codex of the given version that records each run and lets a run write in its edit area. */
function codex(version: string, edit?: (work: string) => void) {
  const runs: { args: string[]; prompt: string; files: string[]; environment?: Record<string, string>; roles: string[] }[] = [];
  const receipt = (stdout: string, exit = 0): CliReceipt => ({ exit, stdout, members: 1, orphans: 0 });
  const launcher: ExternalLauncher = {
    async connect() {
      return {
        async probe(args) {
          if (args[0] === '--version') return receipt(`codex-cli ${version}`);
          if (args.includes('login') && args.includes('status')) return receipt('Logged in using ChatGPT');
          return receipt('');
        },
        async run(args, { prompt, helpEnvironment, work }, _signal, release) {
          const roles = args.flatMap(arg => /^agents\.[^.]+\.config_file=/.test(arg) ? [JSON.parse(arg.slice(arg.indexOf('=') + 1))] : [])
            .filter(file => existsSync(file));
          runs.push({ args, prompt, files: list(work.root).sort(), environment: helpEnvironment, roles });
          await release();
          edit?.(work.root);
          return receipt([{ type: 'thread.started', thread_id: randomUUID() }, { type: 'turn.started' },
            { type: 'item.completed', item: { type: 'agent_message', text: 'Synthetic reply' } }, { type: 'turn.completed' }]
            .map(event => JSON.stringify(event)).join('\n') + '\n');
        },
      };
    },
  };
  return { launcher, runs };
}

/** A Codex snapshot of the owner's `text` in conversation `session`. */
function snapshot(text: string, session = randomUUID()): Snapshot {
  const id = randomUUID();
  const task = Buffer.from(text);
  const manifest = { task: { sourceId: randomUUID(), kind: 'owner_text', name: 'message.txt', sha256: sha256(task), bytes: task.length,
    provenance: { operation: 'synthetic' }, parents: [] }, inputs: [] };
  return { id, sessionId: session, parentRunId: id, provider: 'codex_cli', settingsRevision: 1, digest: sha256(canonical({ manifest })),
    manifest, content: task } as unknown as Snapshot;
}

/** What a helper writes during a run: an ordinary edit, and changes inside OEP's staged Skill folder that never count. */
const helperEdits = (work: string) => {
  writeFileSync(join(work, 'notes.txt'), 'Synthetic helper edit\n');
  mkdirSync(join(work, '.agents', 'skills', 'synthetic-notes-hello'), { recursive: true });
  writeFileSync(join(work, '.agents', 'skills', 'synthetic-notes-hello', 'SKILL.md'), 'Changed by the helper\n');
  writeFileSync(join(work, '.agents', 'skills', 'synthetic-notes-hello', 'added.md'), 'Added by the helper\n');
};

test('a Codex turn of an agent with plugins stages them, never counts them as edits, and removes them when the plugin is off', async (t) => {
  const root = scratch(t);
  const plugin = syntheticNotes(root);
  let enabled = true;
  const source = { helperPlugins: (agent: string) => agent === 'writer' && enabled ? [plugin] : [], readSecrets: () => ({}),
    expand: (_agent: string, text: string) => text.startsWith('/synthetic-notes:hello') ? 'Synthetic expanded hello' : undefined };
  const folder = mkdtempSync(join(root, 'chat-'));
  const cli = codex('0.174.0', helperEdits);
  const executor = new ExternalExecutor(folder, cli.launcher);
  executor.usePlugins(source);
  const session = randomUUID();
  const turn = (text: string, agent = 'writer') => executor.executeTurn(snapshot(text, session), AbortSignal.timeout(60_000), () => {},
    async () => {}, { timing: new ExternalTiming(), publish: () => {}, agent });

  const first = await turn('/synthetic-notes:hello Tester');
  assert.deepEqual(first.plugins, { mode: 'native', helper: 'codex', agents: 'roles' });
  const [run] = cli.runs;
  assert.ok(run.files.includes('.agents/skills/synthetic-notes-hello/SKILL.md'), run.files.join(', '));
  assert.ok(run.files.includes('.agents/skills/synthetic-notes-summarize/SKILL.md'));
  assert.ok(setting(run.args, 'mcp_servers.plugin_synthetic-notes_echo='));
  assert.ok(run.args.indexOf('exec') > run.args.indexOf(setting(run.args, 'mcp_servers.plugin_synthetic-notes_echo=')!), '-c settings come before exec');
  assert.equal(run.roles.length, 1, 'the role file exists while Codex runs');
  const [variable] = Object.keys(run.environment ?? {});
  assert.match(variable, /^OEP_PLUGIN_MCP_TOKEN_/);
  assert.match(run.prompt, /^\/synthetic-notes:hello Tester[^]*OEP expanded the plugin command[^]*Synthetic expanded hello/);
  // Only the helper's own edit is proposed: OEP's Skill folder, changed or added to, never is; the turn names those edits.
  assert.deepEqual(first.changes.map(({ path }) => path), ['notes.txt']);
  assert.deepEqual(first.reserved, ['.agents/skills/synthetic-notes-hello/SKILL.md', '.agents/skills/synthetic-notes-hello/added.md']);
  // The role files are gone after the run.
  assert.deepEqual(readdirSync(folder).filter(name => /^helper-help-/.test(name)), []);

  // Turned off: the next turn of the same conversation has no Skill folder, server, role or expansion, and today's arguments.
  enabled = false;
  const second = await turn('/synthetic-notes:hello Tester');
  assert.equal(second.plugins, undefined);
  const plain = cli.runs[1];
  assert.equal(plain.files.some(name => name.startsWith('.agents/skills/synthetic-notes')), false, plain.files.join(', '));
  assert.deepEqual(plain.args, cliArgs('codex_cli', 'run', undefined, {}, '0.174.0'));
  assert.equal(plain.environment, undefined);
  assert.doesNotMatch(plain.prompt, /OEP expanded/);
  // Without plugins, Codex edits under .agents are still left out, and the turn still names them.
  assert.deepEqual(second.changes.map(({ path }) => path), ['notes.txt']);
  assert.deepEqual(second.reserved, ['.agents/skills/synthetic-notes-hello/SKILL.md', '.agents/skills/synthetic-notes-hello/added.md']);

  // A Codex turn that leaves .agents alone reports nothing.
  const quiet = new ExternalExecutor(mkdtempSync(join(root, 'quiet-')), codex('0.174.0').launcher);
  quiet.usePlugins(source);
  enabled = true;
  const calm = await quiet.executeTurn(snapshot('Synthetic calm turn'), AbortSignal.timeout(60_000), () => {}, async () => {},
    { timing: new ExternalTiming(), publish: () => {}, agent: 'writer' });
  assert.deepEqual(calm.reserved, []);
});

test('an older Codex gets the plugin agents as Skills; a delegation stages the plugins and keeps them out of its changes', async (t) => {
  const root = scratch(t);
  const plugin = syntheticNotes(root);
  const source = { helperPlugins: (agent: string) => agent === 'writer' ? [plugin] : [], readSecrets: () => ({}) };
  const delegate = async (version: string, agent: string | undefined) => {
    const folder = mkdtempSync(join(root, 'executor-'));
    const cli = codex(version, helperEdits);
    const executor = new ExternalExecutor(folder, cli.launcher);
    executor.usePlugins(source);
    const result = await executor.execute(snapshot('Synthetic owner task'), randomUUID(), { agent }, AbortSignal.timeout(60_000), () => {},
      () => {}, () => {}, () => {});
    assert.deepEqual(readdirSync(folder).filter(name => /^helper-help-/.test(name)), [], 'no role folder is left');
    return { result, run: cli.runs[0] };
  };

  const older = await delegate('0.150.0', 'writer');
  assert.deepEqual(older.result.plugins, { mode: 'native', helper: 'codex', agents: 'skills' });
  assert.ok(older.run.files.some(name => /^\.agents\/skills\/[^/]*agent-reviewer\/SKILL\.md$/.test(name)), older.run.files.join(', '));
  assert.equal(older.run.args.some(arg => arg.startsWith('agents.')), false);
  const changes = JSON.parse(readFileSync(join(older.result.copyDirectory, 'changed-files.json'), 'utf8'));
  assert.deepEqual(changes.map(({ path }: { path: string }) => path), ['notes.txt']);

  const newer = await delegate('0.174.0', 'writer');
  assert.deepEqual(newer.result.plugins, { mode: 'native', helper: 'codex', agents: 'roles' });
  assert.equal(newer.run.roles.length, 1);

  // An agent without plugins, or no agent, keeps today's arguments and reports nothing.
  for (const agent of ['reader', undefined]) {
    const plain = await delegate('0.174.0', agent);
    assert.equal(plain.result.plugins, undefined);
    assert.deepEqual(plain.run.args, cliArgs('codex_cli', 'run', undefined, undefined, '0.174.0'));
    assert.equal(plain.run.files.some(name => name.startsWith('.agents/')), false);
  }
});

test('the edits a helper made in OEP’s staged folder are listed against what OEP staged, without following links', (t) => {
  const root = scratch(t);
  const work = join(root, 'work');
  mkdirSync(work);
  const files = [{ path: '.agents/skills/kept/SKILL.md', data: Buffer.from('Staged\n') },
    { path: '.agents/skills/changed/SKILL.md', data: Buffer.from('Staged\n') },
    { path: '.agents/skills/removed/SKILL.md', data: Buffer.from('Staged\n') }];
  replaceStagedHelperFiles(work, files, 'codex_cli');
  const staged = stagedEntries(files);
  assert.deepEqual(stagedRootEdits(work, staged), []);
  writeFileSync(join(work, '.agents', 'skills', 'changed', 'SKILL.md'), 'Edited\n');
  rmSync(join(work, '.agents', 'skills', 'removed'), { recursive: true });
  writeFileSync(join(work, '.agents', 'new.md'), 'New\n');
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.md'), 'Outside\n');
  symlinkSync(outside, join(work, '.agents', 'link'), 'junction');
  assert.deepEqual(stagedRootEdits(work, staged).sort(),
    ['.agents/link', '.agents/new.md', '.agents/skills/changed/SKILL.md', '.agents/skills/removed/SKILL.md']);
  assert.equal(stagedRootEdits(work, staged, 2).length, 2, 'at most the limit');
  // Nothing staged (a turn without plugins): anything Codex wrote there is listed; nothing there, nothing listed.
  rmSync(join(work, '.agents', 'link'));
  assert.equal(stagedRootEdits(work, []).length, 3);
  rmSync(join(work, '.agents'), { recursive: true });
  assert.deepEqual(stagedRootEdits(work, []), []);
});

test('OEP’s staged folder is replaced only when it is a plain folder, never through a link the helper made', (t) => {
  const root = scratch(t);
  const work = join(root, 'work');
  const outside = join(root, 'outside');
  mkdirSync(join(outside, 'skills', 'kept'), { recursive: true });
  writeFileSync(join(outside, 'skills', 'kept', 'SKILL.md'), 'Outside file\n');
  mkdirSync(work);
  const files = [{ path: '.agents/skills/synthetic-notes-hello/SKILL.md', data: Buffer.from('Staged\n') }];
  // A plain folder is written again: what the helper left there is gone.
  mkdirSync(join(work, '.agents', 'skills', 'left'), { recursive: true });
  writeFileSync(join(work, '.agents', 'skills', 'left', 'SKILL.md'), 'Left by the helper\n');
  replaceStagedHelperFiles(work, files, 'codex_cli');
  assert.deepEqual(list(join(work, '.agents')), ['skills/synthetic-notes-hello/SKILL.md']);
  // No plugins: the folder is removed.
  replaceStagedHelperFiles(work, undefined, 'codex_cli');
  assert.equal(existsSync(join(work, '.agents')), false);
  // A junction the helper made at .agents is refused, and nothing behind it is touched.
  symlinkSync(outside, join(work, '.agents'), 'junction');
  assert.throws(() => replaceStagedHelperFiles(work, files, 'codex_cli'), { code: 'external-copy-unsafe' });
  assert.equal(readFileSync(join(outside, 'skills', 'kept', 'SKILL.md'), 'utf8'), 'Outside file\n');
  // Only the Codex edit area has such a folder; a path outside .agents/skills is refused.
  assert.throws(() => replaceStagedHelperFiles(join(root, 'other'), files, 'claude_code'), { code: 'external-copy-unsafe' });
  rmSync(join(work, '.agents'));
  assert.throws(() => replaceStagedHelperFiles(work, [{ path: '.agents/hooks.json', data: Buffer.from('{}') }], 'codex_cli'),
    { code: 'external-copy-unsafe' });
  assert.throws(() => replaceStagedHelperFiles(work, [{ path: '.agents/skills/x/../../../escape.md', data: Buffer.from('x') }], 'codex_cli'),
    { code: 'external-copy-unsafe' });
});
