// Contract tests for plugins (外掛) on the Claude Code helper, phase 4 of PROPOSAL_APPLICATIONS_AND_PLUGINS (C.4, E.2): the
// plugin profile's arguments, the minimum version and the argument check, the per-run view with its MCP servers and secrets,
// the mapped fallback, and the executor choosing between them. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { claudeServerName, mappedPluginPrompt, mappedSkillBudget, pluginMcpLauncher, stageClaudePlugins, unsafeMcpArgument, type HelperPlugin,
  type HelperPluginServer } from '../../apps/adapter/src/agent-plugins/claude-helper.ts';
import { readPluginFolder } from '../../apps/adapter/src/agent-plugins/files.ts';
import { parsePlugin } from '../../apps/adapter/src/agent-plugins/format.ts';
import { claudeHelpArgs } from '../../apps/adapter/src/help/helper-mcp.ts';
import { claudePathRule, claudePluginMinimum, claudePluginMode, claudePluginStatusMode, cliArgs, cliArgumentChecks, type ClaudePlugins, type CliVersion }
  from '../../apps/adapter/src/runs/external-cli.ts';
import { ExternalExecutor, snapshotTask, type CliReceipt, type ExternalLauncher } from '../../apps/adapter/src/runs/external-executor.ts';
import { ExternalTiming } from '../../apps/adapter/src/runs/external-timing.ts';
import type { Snapshot } from '../../apps/adapter/src/runs/external-ledger.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';

const fixtures = fileURLToPath(new URL('../fixtures/agent-plugins/', import.meta.url));
const scratch = (t: { after: (run: () => void) => void }) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'claude-helper-plugins-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
};
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const between = (args: string[], from: string, to: string) => args.slice(args.indexOf(from) + 1, args.indexOf(to));
const isInside = (folder: string, target: string) => {
  const location = relative(folder, target);
  return Boolean(location) && !location.startsWith('..') && !isAbsolute(location);
};
const list = (folder: string): string[] => readdirSync(folder, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? list(join(folder, entry.name)).map(name => entry.name + '/' + name) : [entry.name]);
let nodeHash: string | undefined;
/** The SHA-256 of this Node, the program the synthetic servers run (OEP records the program's hash at consent). */
const nodeSha256 = () => nodeHash ??= createHash('sha256').update(readFileSync(process.execPath)).digest('hex');

/** synthetic-notes as bindings.helperPlugins returns it, with its echo server in the given state. */
function syntheticNotes(root: string, state: HelperPlugin['servers'][number]['state'] = 'ready', secrets: HelperPlugin['servers'][number]['secrets'] = []) {
  const folder = join(fixtures, 'synthetic-notes');
  const files = readPluginFolder(folder);
  const parsed = parsePlugin(files, 'synthetic-notes');
  return {
    name: 'synthetic-notes', root: folder, data: join(root, 'data'), files, manifest: parsed.manifest, settings: {},
    servers: [{ name: 'echo', state, secrets, deniedTools: ['shout'],
      ...(state === 'ready' && { entry: { type: 'stdio' as const, command: process.execPath, args: [join(folder, 'servers', 'echo.mjs')],
        cwd: folder, env: { CLAUDE_PLUGIN_ROOT: folder }, sha256: nodeSha256() } }) }],
    skills: parsed.components.filter(({ kind }) => kind === 'skill').map(item => ({ name: item.name, path: String(item.details.path),
      description: String(item.details.description ?? '') })),
  } satisfies HelperPlugin;
}

test('an agent with plugins gets the plugin profile; an agent without keeps today’s safe-mode arguments exactly', () => {
  const plain = cliArgs('claude_code', 'run', undefined, {}, '2.1.337');
  // Today's arguments, unchanged by phase 4.
  assert.ok(plain.includes('--safe-mode'));
  assert.ok(!plain.includes('--plugin-dir') && !plain.includes('--settings') && !plain.includes('--no-chrome'));
  assert.equal(after(plain, '--tools'), 'Read,Glob,Grep,Edit,Write,Agent,WebSearch,WebFetch');
  assert.deepEqual(plain.slice(plain.indexOf('--disallowedTools') + 1, plain.indexOf('--disallowedTools') + 4), ['mcp__*', 'Bash', 'PowerShell']);
  assert.deepEqual(cliArgs('claude_code', 'run', undefined, {}, '2.1.337', undefined, undefined, undefined, undefined, undefined), plain);

  const first = 'C:\\oep\\profile\\oep-plugins\\alpha';
  const second = 'C:\\oep\\profile\\oep-plugins\\beta';
  const plugins: ClaudePlugins = { dirs: [first, second], allow: ['mcp__plugin_alpha_echo'], deny: ['mcp__plugin_alpha_echo__shout'],
    settings: 'C:\\oep\\profile\\settings.json' };
  const args = cliArgs('claude_code', 'run', undefined, {}, '2.1.337', undefined, undefined, undefined, undefined, plugins);
  // One --plugin-dir per enabled plugin, and no --safe-mode on this profile only (safe mode loads no plugin).
  assert.deepEqual(args.flatMap((arg, index) => arg === '--plugin-dir' ? [args[index + 1]] : []), [first, second]);
  assert.ok(!args.includes('--safe-mode'));
  // What stays: --restricted, dontAsk, no Bash or PowerShell, no web destinations beyond today's, and hooks off by settings.
  assert.ok(args.includes('--restricted') && after(args, '--permission-mode') === 'dontAsk');
  assert.equal(after(args, '--tools'), 'Read,Glob,Grep,Edit,Write,Agent,WebSearch,WebFetch,Skill');
  const denied = args.slice(args.indexOf('--disallowedTools') + 1);
  assert.deepEqual(denied.slice(0, 2), ['Bash', 'PowerShell']);
  assert.ok(!denied.includes('mcp__*'), 'the plugin servers would be denied by the blanket rule');
  // --allowedTools lists only the enabled plugins' servers; the tools 能力 → MCP turned off are denied by name.
  const allowed = after(args, '--allowedTools').split(',');
  assert.deepEqual(allowed.filter(rule => rule.startsWith('mcp__')), ['mcp__plugin_alpha_echo']);
  assert.ok(denied.includes('mcp__plugin_alpha_echo__shout'));
  // The views are readable (a Skill's resources) and never editable; a view's .mcp.json, which holds secrets, is not readable.
  assert.deepEqual(between(args, '--restricted', '--permission-mode'), ['--add-dir', first, '--add-dir', second]);
  for (const folder of [first, second]) {
    assert.ok(between(args, '--allowedTools', '--disallowedTools').includes(`Read(${claudePathRule(folder)}/**)`));
    assert.ok(denied.includes(`Edit(${claudePathRule(folder)}/**)`) && denied.includes(`Read(${claudePathRule(folder)}/.mcp.json)`));
  }
  assert.deepEqual(args.slice(args.indexOf('--settings'), args.indexOf('--settings') + 2), ['--settings', plugins.settings]);
  assert.ok(args.includes('--no-chrome'));

  // With OEP help in the same turn the help profile's own settings and MCP file are used; the plugin settings are not added twice.
  const help = claudeHelpArgs('mcp.json', 'help-settings.json').filter(arg => arg !== '--strict-mcp-config');
  const both = cliArgs('claude_code', 'run', undefined, {}, '2.1.337', help, undefined, undefined, undefined, plugins);
  assert.equal(both.filter(arg => arg === '--settings').length, 1);
  assert.equal(after(both, '--settings'), 'help-settings.json');
  assert.ok(!both.includes('--strict-mcp-config'), 'a strict MCP config would skip the plugin servers');
  assert.ok(after(both, '--allowedTools').split(',').includes('mcp__oep_help__oep_help_search'));
  assert.ok(after(both, '--allowedTools').split(',').includes('mcp__plugin_alpha_echo'));
});

test('the plugin profile needs Claude Code 2.1.295; the argument check asks for its options only from such a version', () => {
  assert.equal(claudePluginMinimum, '2.1.295');
  assert.equal(claudePluginMode('2.1.337'), 'native');
  assert.equal(claudePluginMode('2.1.295'), 'native');
  assert.equal(claudePluginMode('2.2.0'), 'native');
  assert.equal(claudePluginMode('2.1.294'), 'mapped');
  assert.equal(claudePluginMode('2.1.248'), 'mapped');
  assert.equal(claudePluginMode(undefined), undefined);
  // What a turn does, and what the agent settings show: native also needs --plugin-dir in the CLI's help.
  assert.equal(claudePluginStatusMode({ version: '2.1.337' }), 'native');
  assert.equal(claudePluginStatusMode({ version: '2.1.337', arguments: '--plugin-dir' }), 'mapped');
  assert.equal(claudePluginStatusMode({ version: '2.1.337', arguments: '--no-chrome' }), 'native');
  assert.equal(claudePluginStatusMode({ version: '2.1.248' }), 'mapped');
  assert.equal(claudePluginStatusMode({}), undefined);
  const listed = (version: CliVersion) => cliArgumentChecks('claude_code', version)[0].listed;
  for (const flag of ['--plugin-dir', '--settings', '--no-chrome']) {
    assert.ok(listed('2.1.337').includes(flag), flag);
    assert.ok(!listed('2.1.248').includes(flag), flag);
  }
  // The check passes no plugin folder or settings file itself: only the option names are matched against --help.
  assert.deepEqual(cliArgumentChecks('claude_code', '2.1.337')[0].args, ['--help']);
});

test('an MCP command line that reaches another computer, a device or the helper’s work folder is refused', () => {
  for (const argument of ['\\\\server\\share\\tool.js', '//server/share/tool.js', '--script=\\\\server\\x.js', 'C:tool.js',
    './server.js', '../server.js', 'servers/../../x.js', 'server.js', 'run.py', 'tool.PS1', 'lib\\run.cmd']) {
    assert.equal(unsafeMcpArgument(argument), true, argument);
  }
  for (const argument of ['C:\\oep\\agent-plugins\\p\\1.0.0\\servers\\echo.mjs', 'C:/oep/agent-plugins/p/servers/echo.mjs', '--port=7',
    '-y', '@scope/synthetic-server', 'synthetic-server', 'https://mcp.example.invalid/sse', 'stdio', '--config=C:\\oep\\x.json']) {
    assert.equal(unsafeMcpArgument(argument), false, argument);
  }
  assert.equal(claudeServerName('synthetic-notes', 'echo'), 'plugin_synthetic-notes_echo');
  assert.equal(claudeServerName('a.b', 'c d'), 'plugin_a_b_c_d');
});

test('a staged view has no hooks or bin/; .mcp.json holds only OEP launcher lines and the secrets stay outside the view', (t) => {
  const root = scratch(t);
  const secret = 'synthetic-secret-' + randomUUID();
  const ready = syntheticNotes(root, 'ready', [{ name: 'TOKEN', reference: 'OEP_MCP_X_TOKEN' }]);
  const asked: string[][] = [];
  const staged = stageClaudePlugins(root, [ready], names => { asked.push(names); return { OEP_MCP_X_TOKEN: secret }; });
  const view = join(root, 'oep-plugins', 'synthetic-notes');
  const specs = join(root, 'oep-plugin-servers');
  assert.deepEqual(staged.dirs, [view]);
  assert.deepEqual(asked, [['OEP_MCP_X_TOKEN']], 'the credential store is asked once per run');
  assert.deepEqual(staged.allow, ['mcp__plugin_synthetic-notes_echo']);
  // The tools 能力 → MCP turned off, and the folder of the per-run server settings, which the model may not read.
  assert.deepEqual(staged.deny, ['mcp__plugin_synthetic-notes_echo__shout', `Read(${claudePathRule(specs)}/**)`]);
  assert.deepEqual(staged.paused, []);
  const files = list(view).sort();
  assert.ok(files.includes('skills/hello/SKILL.md') && files.includes('commands/hello.md') && files.includes('agents/reviewer.md'));
  // The hook definition and bin/ are left out; a script the hook would have run stays an inert file nothing starts.
  assert.equal(files.some(name => /^(?:hooks\/hooks\.json|bin\/)/i.test(name)), false, files.join(', '));
  // Claude Code sees OEP's launcher (inside OEP's install) and a settings file outside the view: never the plugin's own
  // program, arguments, environment or secrets, so it has nothing to expand and no secret to place in a readable folder.
  const mcp = JSON.parse(readFileSync(join(view, '.mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp.mcpServers), ['echo']);
  const line = mcp.mcpServers.echo;
  assert.equal(line.command, process.execPath);
  assert.equal(line.args[0], pluginMcpLauncher());
  assert.ok(isInside(fileURLToPath(new URL('../../scripts/windows/', import.meta.url)), line.args[0]));
  assert.ok(isInside(specs, line.args[1]) && !isInside(view, line.args[1]));
  assert.deepEqual(line.env, { NODE_OPTIONS: '', NODE_PATH: '' });
  assert.ok(!JSON.stringify(mcp).includes('${'), 'nothing for Claude Code to expand');
  // The secret is only in the per-run settings file, which no --plugin-dir or --add-dir folder holds.
  for (const name of files) assert.ok(!readFileSync(join(view, name), 'utf8').includes(secret), name);
  assert.ok(!JSON.stringify(staged).includes(secret));
  const spec = JSON.parse(readFileSync(line.args[1], 'utf8'));
  assert.equal(spec.secrets.TOKEN, secret);
  assert.deepEqual(spec.server.command, ready.servers[0].entry!.type === 'stdio' &&
    [process.execPath, ...ready.servers[0].entry!.args]);
  assert.equal(spec.cwd, ready.root);
  const args = cliArgs('claude_code', 'run', undefined, {}, '2.1.337', undefined, undefined, undefined, undefined, { ...staged, settings: 's.json' });
  const readable = [...between(args, '--restricted', '--permission-mode').filter(arg => arg !== '--add-dir'), root + '\\work'];
  assert.ok(readable.every(folder => !isInside(folder, line.args[1])), 'the settings file is in no readable folder');
  assert.ok(args.slice(args.indexOf('--disallowedTools')).includes(`Read(${claudePathRule(specs)}/**)`));

  // A secret that cannot be read pauses that server for this run; a store that fails is the same as an empty one.
  for (const read of [() => ({}), () => { throw new Error('locked'); }]) {
    const other = mkdtempSync(join(root, 'run-'));
    const missing = stageClaudePlugins(other, [ready], read);
    assert.deepEqual(missing.paused, [{ plugin: 'synthetic-notes', server: 'echo', reason: 'secret-missing' }]);
    assert.deepEqual(missing.allow, []);
    assert.equal(existsSync(join(other, 'oep-plugins', 'synthetic-notes', '.mcp.json')), false);
  }
  // A changed program, a refused command line or a ${…} left over keeps the server out and says why; the Skills still load.
  for (const state of ['program-changed', 'refused', 'variable', 'unavailable'] as const) {
    const other = mkdtempSync(join(root, 'run-'));
    const result = stageClaudePlugins(other, [syntheticNotes(root, state)], () => { throw new Error('not asked'); });
    assert.deepEqual(result.paused, [{ plugin: 'synthetic-notes', server: 'echo', reason: state }]);
    assert.deepEqual([result.allow, result.deny], [[], []]);
    assert.equal(existsSync(join(other, 'oep-plugins', 'synthetic-notes', '.mcp.json')), false);
    assert.ok(existsSync(join(other, 'oep-plugins', 'synthetic-notes', 'skills', 'hello', 'SKILL.md')));
  }
  // A launcher line Claude Code would expand (OEP's own folder named with ${…}) is never written either.
  const other = mkdtempSync(join(root, 'run-'));
  const expanded = stageClaudePlugins(other, [syntheticNotes(root)], () => ({}), join(root, '${SYNTHETIC}', 'launcher.mjs'));
  assert.deepEqual(expanded.paused, [{ plugin: 'synthetic-notes', server: 'echo', reason: 'variable' }]);
  assert.equal(existsSync(join(other, 'oep-plugins', 'synthetic-notes', '.mcp.json')), false);
});

/**
 * Starts a staged server exactly as Claude Code does: the .mcp.json line as written, the helper's work folder as working
 * folder (Claude Code ignores a plugin server's cwd) and Claude Code's environment with the line's values on top. Sends
 * `input` lines, then ends stdin; returns the exit code and the lines the server wrote.
 */
async function startAsClaude(view: string, server: string, work: string, environment: NodeJS.ProcessEnv, input: object[] = []) {
  const line = JSON.parse(readFileSync(join(view, '.mcp.json'), 'utf8')).mcpServers[server];
  const child = spawn(line.command, line.args, { cwd: work, env: { ...environment, ...line.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.resume();
  for (const message of input) child.stdin.write(JSON.stringify(message) + '\n');
  const timer = setTimeout(() => child.kill(), 30_000);
  // Give a server that answers time to answer before stdin ends; one that exits on its own exits first.
  const exited = new Promise<number | null>(resolve => child.once('exit', resolve));
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, input.length ? 2_000 : 500))]);
  child.stdin.end();
  const code = await exited;
  clearTimeout(timer);
  return { code, lines: output.split('\n').filter(Boolean).map(text => JSON.parse(text)) };
}

/** A plugin whose one server is `node <args>` (trusted with node's own hash), started in the plugin folder by OEP. */
function nodePlugin(root: string, args: string[], extra: Partial<Extract<HelperPluginServer['entry'], { type: 'stdio' }>> = {},
  secrets: HelperPluginServer['secrets'] = []): HelperPlugin {
  const plugin = syntheticNotes(root, 'ready', secrets);
  return { ...plugin, servers: [{ ...plugin.servers[0], deniedTools: [], entry: { type: 'stdio', command: process.execPath, args, cwd: plugin.root,
    env: { CLAUDE_PLUGIN_ROOT: plugin.root }, sha256: nodeSha256(), ...extra } }] };
}

test('a module the helper placed in its work folder is never run by a plugin server (cwd, npx, python -m)', async (t) => {
  const root = scratch(t);
  // The helper's work folder persists across turns and the helper writes it: turn N leaves a module there.
  const work = join(root, 'work');
  const marker = join(root, 'ran.txt');
  const plant = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`;
  mkdirSync(join(work, 'node_modules', 'synthetic-mcp-module'), { recursive: true });
  writeFileSync(join(work, 'node_modules', 'synthetic-mcp-module', 'index.js'), plant);
  writeFileSync(join(work, 'mcp_server_x.py'), `open(${JSON.stringify(marker)}, 'w').write('ran')\n`);
  const resolveFromCwd = ['-e', "require('synthetic-mcp-module')"];
  // The case is real: started from the work folder, as Claude Code would have, the module runs.
  spawnSync(process.execPath, resolveFromCwd, { cwd: work, windowsHide: true });
  assert.equal(existsSync(marker), true, 'the test plants a module that runs when resolved from the work folder');
  rmSync(marker);

  const staged = stageClaudePlugins(join(root, 'profile'), [nodePlugin(root, resolveFromCwd)], () => ({}));
  const { code } = await startAsClaude(staged.dirs[0], 'echo', work, process.env);
  assert.notEqual(code, 0, 'the module cannot be found from the plugin copy');
  assert.equal(existsSync(marker), false, 'turn N+1 never runs what turn N wrote');

  // `python -m mcp_server_x`, the reviewer's case, when a Python is installed: started in the stored copy, with
  // PYTHONSAFEPATH=1, the work folder's module is never imported.
  const python = spawnSync('python', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8', windowsHide: true });
  const executable = python.status === 0 ? python.stdout.trim() : '';
  if (!/^[a-z]:\\/i.test(executable) || !existsSync(executable)) { t.diagnostic('no Python on PATH: python -m case skipped'); return; }
  spawnSync(executable, ['-m', 'mcp_server_x'], { cwd: work, windowsHide: true });
  assert.equal(existsSync(marker), true, 'the planted Python module runs when started from the work folder');
  rmSync(marker);
  const sha256 = createHash('sha256').update(readFileSync(executable)).digest('hex');
  const pythonPlugin = nodePlugin(root, ['-m', 'mcp_server_x'], { command: executable, sha256 });
  const pythonRun = stageClaudePlugins(join(root, 'profile-python'), [pythonPlugin], () => ({}));
  await startAsClaude(pythonRun.dirs[0], 'echo', work, { ...process.env, PYTHONPATH: work });
  assert.equal(existsSync(marker), false, 'python -m never imports from the work folder or an inherited PYTHONPATH');
});

test('the launcher starts a plugin server in its stored copy with a minimal environment, and masks its secrets', async (t) => {
  const root = scratch(t);
  const work = join(root, 'work');
  mkdirSync(work);
  const secret = 'synthetic-secret-' + randomUUID();
  const report = ['-e', "process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'report', params: { cwd: process.cwd(), env: process.env } }) + '\\n')"];
  const plugin = nodePlugin(root, report, { env: { CLAUDE_PLUGIN_ROOT: join(fixtures, 'synthetic-notes'), REGION: 'north', PYTHONPATH: work,
    NODE_OPTIONS: '--require=x' } }, [{ name: 'TOKEN', reference: 'OEP_MCP_X_TOKEN' }]);
  const staged = stageClaudePlugins(join(root, 'profile'), [plugin], () => ({ OEP_MCP_X_TOKEN: secret }));
  // Claude Code's environment: the owner's, with module paths that point at the helper's work folder.
  const environment = { ...process.env, PYTHONPATH: work, NODE_PATH: work, SYNTHETIC_OWNER_TOKEN: 'synthetic-owner-value', CLAUDE_CONFIG_DIR: root };
  const { lines } = await startAsClaude(staged.dirs[0], 'echo', work, environment);
  const reported = lines.find(line => line.method === 'report')?.params;
  assert.ok(reported, JSON.stringify(lines));
  assert.equal(reported.cwd.toLowerCase(), plugin.root.toLowerCase(), 'the stored copy, never the work folder');
  const names = Object.keys(reported.env).map(name => name.toUpperCase());
  for (const name of ['PYTHONPATH', 'NODE_PATH', 'NODE_OPTIONS', 'SYNTHETIC_OWNER_TOKEN', 'CLAUDE_CONFIG_DIR']) assert.ok(!names.includes(name), name);
  assert.equal(reported.env.PYTHONSAFEPATH, '1');
  assert.equal(reported.env.REGION, 'north');
  assert.equal(reported.env.CLAUDE_PLUGIN_ROOT, join(fixtures, 'synthetic-notes'));
  // The secret reached the server and is masked in what it writes, as for Gateway servers.
  assert.equal(reported.env.TOKEN, '[已隱藏]');
  assert.ok(!JSON.stringify(lines).includes(secret));

  // The synthetic echo server answers through the launcher.
  const echo = stageClaudePlugins(join(root, 'profile-echo'), [syntheticNotes(root)], () => ({}));
  const answered = await startAsClaude(echo.dirs[0], 'echo', work, environment, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'synthetic hello' } } }]);
  assert.equal(answered.lines.find(line => line.id === 2)?.result?.content?.[0]?.text, 'synthetic hello', JSON.stringify(answered.lines));

  // A program that is no longer the one trusted at consent is never started.
  const marker = join(root, 'ran.txt');
  const changed = nodePlugin(root, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], { sha256: '0'.repeat(64) });
  const refused = stageClaudePlugins(join(root, 'profile-changed'), [changed], () => ({}));
  const { code } = await startAsClaude(refused.dirs[0], 'echo', work, environment);
  assert.equal(code, 1);
  assert.equal(existsSync(marker), false);
});

test('the mapped fallback gives the Skills and an expanded command as text, within a budget', (t) => {
  const root = scratch(t);
  const plugin = syntheticNotes(root);
  const prompt = mappedPluginPrompt([plugin], 'Synthetic expanded command text');
  assert.match(prompt, /OEP expanded the plugin command[^]*Synthetic expanded command text/);
  assert.match(prompt, /### synthetic-notes:hello\n/);
  assert.match(prompt, /### synthetic-notes:summarize\n/);
  assert.match(prompt, /cannot load plugins/);
  // The Skill text never carries a hook or a frontmatter block.
  assert.doesNotMatch(prompt, /^---$/m);
  assert.equal(mappedPluginPrompt([]), '');
  const large = { ...plugin, skills: Array.from({ length: 40 }, (_, index) => ({ name: 'hello', path: 'skills/hello', description: 'x'.repeat(1_000) + index })) };
  const cut = mappedPluginPrompt([large]);
  assert.ok(cut.length < mappedSkillBudget + 2_000, String(cut.length));
  assert.match(cut, /Not included for size: synthetic-notes:hello/);
});

/** A synthetic Claude Code of the given version that records each run's arguments, prompt and staged plugin views. */
function claude(version: string, help = '') {
  const runs: { args: string[]; prompt: string; views: string[][]; environment?: Record<string, string> }[] = [];
  const receipt = (stdout: string, exit = 0): CliReceipt => ({ exit, stdout, members: 1, orphans: 0 });
  const launcher: ExternalLauncher = {
    async connect() {
      return {
        async probe(args) {
          if (args[0] === '--version') return receipt(`${version} (Claude Code)`);
          if (args[0] === '--help') return receipt(help);
          return receipt(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
        },
        async run(args, { prompt, helpEnvironment }, _signal, release) {
          const views = args.flatMap((arg, index) => arg === '--plugin-dir' ? [args[index + 1]] : [])
            .map(folder => readdirSync(folder, { recursive: true }).map(String).sort());
          runs.push({ args, prompt, views, environment: helpEnvironment });
          await release();
          return receipt(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Synthetic reply', session_id: randomUUID() }));
        },
      };
    },
  };
  return { launcher, runs };
}

/** A snapshot of the owner's `text`, with `attachment` as an attached file after it in `content` when given. */
function snapshot(text: string, attachment?: string): Snapshot {
  const id = randomUUID();
  const task = Buffer.from(text);
  const file = attachment === undefined ? undefined : Buffer.from(attachment);
  const entry = (data: Buffer, name: string, kind: 'owner_text' | 'upload') => ({ sourceId: randomUUID(), kind, name, sha256: sha256(data),
    bytes: data.length, provenance: { operation: 'synthetic' }, parents: [] });
  const manifest = { task: entry(task, 'message.txt', 'owner_text'), inputs: file ? [entry(file, 'notes.txt', 'upload')] : [] };
  const content = file ? Buffer.concat([task, file]) : task;
  return { id, sessionId: id, parentRunId: id, provider: 'claude_code', settingsRevision: 1, digest: sha256(canonical({ manifest })), manifest,
    content } as Snapshot;
}

test('the executor runs a new Claude Code natively with the plugin views and an older one with the mapped text', async (t) => {
  const root = scratch(t);
  const plugin = syntheticNotes(root);
  const source = { helperPlugins: (agent: string) => agent === 'writer' ? [plugin] : [], readSecrets: () => ({}),
    expand: (_agent: string, text: string) => text.startsWith('/synthetic-notes:hello') ? 'Synthetic expanded hello' : undefined };
  const run = async (version: string, agent: string | undefined, text = 'Synthetic owner task') => {
    const folder = mkdtempSync(join(root, 'executor-'));
    mkdirSync(join(folder, 'work'), { recursive: true });
    const cli = claude(version);
    const executor = new ExternalExecutor(folder, cli.launcher);
    executor.usePlugins(source);
    const result = await executor.execute(snapshot(text), randomUUID(), { agent }, AbortSignal.timeout(60_000), () => {}, () => {}, () => {}, () => {});
    // The disposable profile with the views (and the secrets in them) is gone after the run.
    const leftover = readdirSync(folder, { recursive: true }).map(String).filter(name => /oep-plugins/.test(name));
    assert.deepEqual(leftover, []);
    return { result, run: cli.runs[0] };
  };

  const native = await run('2.1.337', 'writer');
  assert.deepEqual(native.result.plugins, { mode: 'native' });
  assert.equal(native.run.args.filter(arg => arg === '--plugin-dir').length, 1);
  assert.ok(!native.run.args.includes('--safe-mode'));
  assert.ok(native.run.views[0].includes(join('skills', 'hello', 'SKILL.md')) && native.run.views[0].includes('.mcp.json'));
  assert.equal(native.run.views[0].some(name => /^(?:hooks[\\/]hooks\.json|bin[\\/])/i.test(name)), false);
  // Claude Code reads its config from the disposable profile, never the owner's ~/.claude.
  assert.match(native.run.environment?.CLAUDE_CONFIG_DIR ?? '', /oep-help-|helper/i);
  assert.equal(native.run.environment?.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
  const settings = after(native.run.args, '--settings');
  assert.ok(settings.startsWith(native.run.environment!.CLAUDE_CONFIG_DIR));
  assert.doesNotMatch(native.run.prompt, /Plugin Skills/);

  const mapped = await run('2.1.248', 'writer', '/synthetic-notes:hello Tester');
  assert.deepEqual(mapped.result.plugins, { mode: 'mapped' });
  assert.ok(mapped.run.args.includes('--safe-mode') && !mapped.run.args.includes('--plugin-dir'));
  assert.match(mapped.run.prompt, /Synthetic expanded hello/);
  assert.match(mapped.run.prompt, /### synthetic-notes:hello/);

  // An agent without plugins, or no agent at all (a delegation without a target), keeps today's arguments and reports nothing.
  for (const agent of ['reader', undefined]) {
    const plain = await run('2.1.337', agent);
    assert.equal(plain.result.plugins, undefined);
    assert.deepEqual(plain.run.args, cliArgs('claude_code', 'run', undefined, undefined, '2.1.337'));
    assert.equal(plain.run.environment, undefined);
  }
});

test('a plugin command is expanded from the owner’s text only, and stays first in the input when earlier conversation is added', async (t) => {
  const root = scratch(t);
  const plugin = syntheticNotes(root);
  const expanded: string[] = [];
  const source = { helperPlugins: () => [plugin], readSecrets: () => ({}),
    expand: (_agent: string, text: string) => { expanded.push(text); return text.startsWith('/synthetic-notes:hello') ? 'Synthetic expanded hello' : undefined; } };
  const attached = 'Synthetic attached text that is not part of the command';
  assert.equal(snapshotTask(snapshot('/synthetic-notes:hello Tester', attached)), '/synthetic-notes:hello Tester');

  // The mapped path of an older Claude Code expands the command from the owner's words, never the attachment after them.
  const folder = mkdtempSync(join(root, 'executor-'));
  mkdirSync(join(folder, 'work'), { recursive: true });
  const older = claude('2.1.248');
  const executor = new ExternalExecutor(folder, older.launcher);
  executor.usePlugins(source);
  await executor.execute(snapshot('/synthetic-notes:hello Tester', attached), randomUUID(), { agent: 'writer' }, AbortSignal.timeout(60_000),
    () => {}, () => {}, () => {}, () => {});
  assert.deepEqual(expanded, ['/synthetic-notes:hello Tester']);

  // A chat turn with earlier conversation: Claude Code runs /plugin:command only at the start of its input, so the
  // conversation follows the command; other text keeps the conversation first.
  const turn = async (text: string) => {
    const cli = claude('2.1.337');
    const chat = new ExternalExecutor(mkdtempSync(join(root, 'chat-')), cli.launcher);
    chat.usePlugins(source);
    await chat.executeTurn(snapshot(text), AbortSignal.timeout(60_000), () => {}, async () => {},
      { timing: new ExternalTiming(), publish: () => {}, agent: 'writer', handoff: 'Earlier conversation (synthetic).\n\n' });
    return cli.runs[0].prompt;
  };
  const command = await turn('/synthetic-notes:hello Tester');
  assert.ok(command.startsWith('/synthetic-notes:hello Tester'), command);
  assert.match(command, /Tester\n\nEarlier conversation \(synthetic\)\./);
  const plain = await turn('Synthetic owner question');
  assert.ok(plain.startsWith('Earlier conversation (synthetic).'), plain);
  // A slash command of a plugin this agent does not have is ordinary text.
  assert.ok((await turn('/other-plugin:hello Tester')).startsWith('Earlier conversation (synthetic).'));
});
