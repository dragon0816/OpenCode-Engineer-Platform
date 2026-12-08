// Contract tests for plugins (外掛) on the Claude Code helper, phase 4 of PROPOSAL_APPLICATIONS_AND_PLUGINS (C.4, E.2): the
// plugin profile's arguments, the minimum version and the argument check, the per-run view with its MCP servers and secrets,
// the mapped fallback, and the executor choosing between them. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { claudeServerName, mappedPluginPrompt, mappedSkillBudget, stageClaudePlugins, unsafeMcpArgument, type HelperPlugin }
  from '../../apps/adapter/src/agent-plugins/claude-helper.ts';
import { readPluginFolder } from '../../apps/adapter/src/agent-plugins/files.ts';
import { parsePlugin } from '../../apps/adapter/src/agent-plugins/format.ts';
import { claudeHelpArgs } from '../../apps/adapter/src/help/helper-mcp.ts';
import { claudePathRule, claudePluginMinimum, claudePluginMode, cliArgs, cliArgumentChecks, type ClaudePlugins, type CliVersion }
  from '../../apps/adapter/src/runs/external-cli.ts';
import { ExternalExecutor, type CliReceipt, type ExternalLauncher } from '../../apps/adapter/src/runs/external-executor.ts';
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

/** synthetic-notes as bindings.helperPlugins returns it, with its echo server in the given state. */
function syntheticNotes(root: string, state: HelperPlugin['servers'][number]['state'] = 'ready', secrets: HelperPlugin['servers'][number]['secrets'] = []) {
  const folder = join(fixtures, 'synthetic-notes');
  const files = readPluginFolder(folder);
  const parsed = parsePlugin(files, 'synthetic-notes');
  return {
    name: 'synthetic-notes', root: folder, data: join(root, 'data'), files, manifest: parsed.manifest, settings: {},
    servers: [{ name: 'echo', state, secrets, deniedTools: ['shout'],
      ...(state === 'ready' && { entry: { type: 'stdio' as const, command: process.execPath, args: [join(folder, 'servers', 'echo.mjs')],
        env: { CLAUDE_PLUGIN_ROOT: folder } } }) }],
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

test('a staged view has no hooks or bin/, and only its ready servers with their secrets, in .mcp.json alone', (t) => {
  const root = scratch(t);
  const secret = 'synthetic-secret-' + randomUUID();
  const ready = syntheticNotes(root, 'ready', [{ name: 'TOKEN', reference: 'OEP_MCP_X_TOKEN' }]);
  const asked: string[][] = [];
  const staged = stageClaudePlugins(root, [ready], names => { asked.push(names); return { OEP_MCP_X_TOKEN: secret }; });
  const view = join(root, 'oep-plugins', 'synthetic-notes');
  assert.deepEqual(staged.dirs, [view]);
  assert.deepEqual(asked, [['OEP_MCP_X_TOKEN']], 'the credential store is asked once per run');
  assert.deepEqual(staged.allow, ['mcp__plugin_synthetic-notes_echo']);
  assert.deepEqual(staged.deny, ['mcp__plugin_synthetic-notes_echo__shout']);
  assert.deepEqual(staged.paused, []);
  const list = (folder: string): string[] => readdirSync(folder, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? list(join(folder, entry.name)).map(name => entry.name + '/' + name) : [entry.name]);
  const files = list(view).sort();
  assert.ok(files.includes('skills/hello/SKILL.md') && files.includes('commands/hello.md') && files.includes('agents/reviewer.md'));
  // The hook definition and bin/ are left out; a script the hook would have run stays an inert file nothing starts.
  assert.equal(files.some(name => /^(?:hooks\/hooks\.json|bin\/)/i.test(name)), false, files.join(', '));
  const mcp = JSON.parse(readFileSync(join(view, '.mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp.mcpServers), ['echo']);
  assert.equal(mcp.mcpServers.echo.env.TOKEN, secret);
  // The secret is only in .mcp.json, which Claude Code reads and the model may not (see the deny rule above).
  for (const name of files.filter(name => name !== '.mcp.json')) assert.ok(!readFileSync(join(view, name), 'utf8').includes(secret), name);
  assert.ok(!JSON.stringify(staged).includes(secret));

  // A secret that cannot be read pauses that server for this run; a store that fails is the same as an empty one.
  for (const read of [() => ({}), () => { throw new Error('locked'); }]) {
    const other = mkdtempSync(join(root, 'run-'));
    const missing = stageClaudePlugins(other, [ready], read);
    assert.deepEqual(missing.paused, [{ plugin: 'synthetic-notes', server: 'echo', reason: 'secret-missing' }]);
    assert.deepEqual(missing.allow, []);
    assert.equal(existsSync(join(other, 'oep-plugins', 'synthetic-notes', '.mcp.json')), false);
  }
  // A changed program or a refused command line keeps the server out and says why; the Skills still load.
  for (const state of ['program-changed', 'refused', 'unavailable'] as const) {
    const other = mkdtempSync(join(root, 'run-'));
    const result = stageClaudePlugins(other, [syntheticNotes(root, state)], () => { throw new Error('not asked'); });
    assert.deepEqual(result.paused, [{ plugin: 'synthetic-notes', server: 'echo', reason: state }]);
    assert.deepEqual([result.allow, result.deny], [[], []]);
    assert.equal(existsSync(join(other, 'oep-plugins', 'synthetic-notes', '.mcp.json')), false);
    assert.ok(existsSync(join(other, 'oep-plugins', 'synthetic-notes', 'skills', 'hello', 'SKILL.md')));
  }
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

function snapshot(text: string): Snapshot {
  const id = randomUUID();
  const content = Buffer.from(text);
  const manifest = { task: { sourceId: id, kind: 'owner_text' as const, name: 'message.txt', sha256: sha256(content), bytes: content.length,
    provenance: { operation: 'synthetic' }, parents: [] }, inputs: [] };
  return { id, sessionId: id, parentRunId: id, provider: 'claude_code', settingsRevision: 1, digest: sha256(canonical({ manifest })), manifest, content };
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
