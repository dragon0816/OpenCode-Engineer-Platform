// A synthetic helper CLI. OEP starts it directly, as the owner, through a .cmd launcher:
// node fake-cli.mjs <provider> <mode> <CLI arguments>.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { parseEnv } from 'node:util';
import { createInterface } from 'node:readline';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parse } from '@iarna/toml';
import { fileURLToPath } from 'node:url';

const [provider, mode, ...cliFlags] = process.argv.slice(2);
// Folders OEP lets Gemini read beyond the work folder: the bound project and allowed paths.
const included = cliFlags.flatMap((flag, position) => flag === '--include-directories' ? [cliFlags[position + 1]] : []);
const flags = cliFlags.filter((flag, position) => flag !== '--include-directories' && cliFlags[position - 1] !== '--include-directories');
// The owner's message, after the earlier conversation OEP hands over once a conversation has more than one turn.
const ownerTask = /^(?:\[OEP conversation handoff\][\s\S]*The owner's current message:\n\n)?Synthetic owner task/;
const file = fileURLToPath(import.meta.url);
const cursor = provider === 'cursor_agent';
const gemini = provider === 'gemini_cli';
const geminiKey = gemini ? process.env.GEMINI_API_KEY : undefined;
const legacyCodex = mode === 'legacy-codex';
const legacyGemini = mode === 'legacy-gemini';
const geminiHelpFailed = mode === 'gemini-help-failed';
const policyOnlyGemini = mode === 'gemini-policy-only';
const geminiRun = ['--output-format', 'json', '--approval-mode', 'auto_edit', '--skip-trust', '--extensions', 'none'];
const geminiToolFlags = legacyGemini || geminiHelpFailed ? ['--exclude-tools'] :
  policyOnlyGemini ? ['--policy'] : ['--policy', '--admin-policy'];
const reply = 'The sample source describes a public test page. [Source](https://example.test/source)';
if (provider === 'antigravity_cli') {
  const { fakeAntigravity } = await import('./fake-antigravity.mjs');
  await fakeAntigravity(flags, mode);
} else if (provider === 'copilot_cli') {
  const { fakeCopilot } = await import('./fake-copilot.mjs');
  await fakeCopilot(cliFlags, mode);
} else if (provider === 'grandchild') {
  if (mode === 'edit') writeFileSync('subagent.txt', 'Synthetic subagent change');
  setInterval(() => {}, 1000);
} else if (provider === 'child') {
  const child = spawn(process.execPath, [file, 'grandchild', mode ?? 'idle'], { stdio: 'ignore', windowsHide: true });
  child.once('spawn', () => writeFileSync('child-ready.txt', JSON.stringify([process.pid, child.pid])));
  setInterval(() => {}, 1000);
} else if (flags.includes('app-server')) {
  if (mode?.startsWith('model-picker')) {
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize') console.log(JSON.stringify({ id, result: { userAgent: 'synthetic' } }));
      else if (method === 'model/list') {
        if (mode === 'model-picker-timeout') continue;
        const data = mode === 'model-picker-empty' ? [] : [{ model: mode === 'model-picker-automatic' ? 'synthetic-replacement' : 'synthetic-codex',
          displayName: 'Synthetic Codex', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low' }];
        console.log(JSON.stringify({ id, result: { data } }));
      }
      else assert.equal(method, 'initialized');
    }
  }
} else if (cursor && flags[0] === 'models') {
  if (mode === 'model-picker') console.log('synthetic-cursor - Synthetic Cursor');
} else if (cursor && flags[0] === 'mcp' && flags[1] === 'enable' && mode === 'model-picker') {
  assert.equal(flags.length, 3);
  assert.match(flags[2], /^oep_help_[a-f0-9]{12}$/);
} else if (gemini && flags[0] === '--list-models' && mode === 'model-picker') {
  console.log(JSON.stringify({ models: [{ id: 'synthetic-gemini', name: 'Synthetic Gemini' }] }));
} else if (flags.includes('--version')) {
  if (gemini) assert.equal(Boolean(geminiKey || process.env.GOOGLE_API_KEY), false);
  if (mode === 'no-version') console.log('synthetic unrecognized version');
  else console.log(cursor ? '2026.11.22-e9042b2' : provider === 'codex_cli' ? (legacyCodex ? 'codex-cli 0.81.0' : 'codex-cli 1.2.3') :
    gemini ? (legacyGemini ? '0.59.0' : policyOnlyGemini ? '0.58.0' : '0.72.0') : '2.1.248 (Claude Code)');
} else if (flags.includes('--help')) {
  if (gemini) assert.equal(Boolean(geminiKey || process.env.GOOGLE_API_KEY), false);
  // OEP asks whether this version accepts a run's arguments. A CLI that checks them first rejects one it does not
  // know; the others print their help, which lists the options they have.
  const passed = cliFlags.filter(flag => /^--[a-z]/.test(flag) && flag !== '--help');
  if (gemini && geminiHelpFailed && !passed.length) {
    console.error('Synthetic options probe failure');
    process.exitCode = 1;
  } else if (mode === 'rejects-arguments' && passed.length) {
    console.error(`error: unexpected argument '${passed[0]}' found\n\n  tip: a similar argument exists\n\nUsage: synthetic [OPTIONS]`);
    process.exitCode = 2;
  } else {
    // Every option OEP passes to any of the four CLIs; `unlisted-option` is a version that no longer has one of them.
    const known = ['--print', '--output-format', '--sandbox', ...(cursor && mode !== 'cursor-no-mode' ? ['--mode'] : []), '--approval-mode', '--skip-trust', '--extensions', ...(gemini ? geminiToolFlags : []),
      '--input-format', '--verbose', '--include-partial-messages', '--no-session-persistence', '--safe-mode', '--restricted',
      '--permission-mode', '--tools', '--allowedTools', '--disallowedTools', '--ask-for-approval', '--json', '--ephemeral',
      '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--include-directories', '--add-dir'];
    if (gemini) assert.deepEqual(passed.filter(flag => !known.includes(flag)), []);
    const listed = mode === 'unlisted-option' ? known.filter(option => option !== '--output-format') : known;
    console.log(['Usage: synthetic [options]', '', 'Options:', ...listed.map(flag => flag === '--mode'
      ? '  --mode <mode>  Start in the given execution mode (choices: "plan", "ask")' : `  ${flag}  Synthetic option`), '  -h, --help  Display help'].join('\n'));
    if (mode === 'model-picker' && !gemini && !cursor && provider === 'claude_code') {
      console.log('  --model <model>  Claude model, such as opus or sonnet.');
      console.log('  --effort <level>  Effort level (choices: low, medium, high, xhigh, max).');
    }
  }
} else if (flags.includes('status')) {
  if (mode === 'rejects-settings' && flags.length > 6) {
    // A settings value this version does not know: the status command loads the same configuration as a run.
    console.error('Error loading configuration: unknown variant `mxc`, expected one of `elevated`, `unelevated`\nin `windows.sandbox`');
    process.exit(1);
  }
  // OEP answers Gemini's status itself, from the files Gemini keeps in the owner's profile.
  assert.equal(gemini, false);
  assert.equal(Object.keys(process.env).some((key) => key.toUpperCase().startsWith('OEP_')), false);
  const signedIn = mode !== 'signed-out';
  if (cursor) assert.deepEqual(flags, ['status', '--format', 'json']);
  console.log(cursor ? JSON.stringify({ status: signedIn ? 'authenticated' : 'unauthenticated', isAuthenticated: signedIn }) :
    provider === 'codex_cli' ? (signedIn ? 'Logged in using ChatGPT' : 'Not logged in') :
    JSON.stringify({ loggedIn: signedIn, authMethod: signedIn ? 'claude.ai' : 'none', email: 'synthetic@example.test' }));
  process.exitCode = signedIn || cursor ? 0 : 1;
} else if (mode === 'oep-help') {
  assert.match(readFileSync(0, 'utf8'), ownerTask);
  assert.equal(provider, 'codex_cli');
  const config = flags.find(flag => flag.startsWith('mcp_servers={ oep_help='));
  const { url, bearer_token_env_var: token } = parse(config).mcp_servers.oep_help;
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const call = async (name, args) => {
    const response = await fetch(url, { method: 'POST', headers: {
      Authorization: 'Bearer ' + process.env[token], 'Content-Type': 'application/json',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    assert.equal(response.status, 200);
    return JSON.parse((await response.json()).result.content[0].text);
  };
  const { gateway } = await call('oep_status', {});
  const topic = await call('oep_help_read', { id: 'gateway' });
  assert.match(topic.body.en, /Using OEP without the Gateway/);
  assert.match(topic.body['zh-TW'], /沒有 Gateway 時使用 OEP/);
  for (const event of [{ type: 'thread.started' }, { type: 'turn.started' },
    { type: 'item.completed', item: { type: 'agent_message', text: `Synthetic help read Gateway status: ${gateway.issueCode}` } },
    { type: 'turn.completed' }]) console.log(JSON.stringify(event));
} else if (mode?.startsWith('model-picker')) {
  assert.match(readFileSync(0, 'utf8'), ownerTask);
  const selected = flags[flags.indexOf('--model') + 1];
  const expected = { codex_cli: 'synthetic-codex', cursor_agent: 'synthetic-cursor', gemini_cli: 'synthetic-gemini', claude_code: 'opus' };
  if (mode === 'model-picker-automatic') {
    assert.equal(flags.includes('--model'), false);
    assert.equal(flags.some(flag => flag.startsWith('model_reasoning_effort=')), false);
  } else {
    assert.equal(selected, expected[provider]);
    if (provider === 'codex_cli') assert.ok(flags.includes('model_reasoning_effort="high"'));
  }
  if (provider === 'claude_code') assert.equal(flags[flags.indexOf('--effort') + 1], 'high');
  if (gemini) assert.ok(flags.includes('--policy'));
  const text = 'Synthetic selected ' + (mode === 'model-picker-automatic' ? 'Automatic' : selected);
  if (provider === 'codex_cli') {
    for (const event of [{ type: 'thread.started' }, { type: 'turn.started' },
      { type: 'item.completed', item: { type: 'agent_message', text } }, { type: 'turn.completed' }]) console.log(JSON.stringify(event));
  } else if (gemini) console.log(JSON.stringify({ response: text, stats: {} }));
  else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }));
} else {
  // OEP appends how to reach the bound project: the helper reads the real folder and writes edits in its work folder.
  const [received, access = ''] = readFileSync(0, 'utf8').split('\n\nOEP project access\n');
  // Each case is chosen by the owner's current message, never by an earlier message in the handed-over conversation.
  const task = received.replace(/^\[OEP conversation handoff\][\s\S]*The owner's current message:\n\n/, '');
  const projectRoot = access.match(/^Project folder \(read it directly; never change files there\): (.+)$/m)?.[1];
  // Claude Code's `--restricted` keeps its file tools inside its working directories: the work folder and each `--add-dir`
  // folder (the option takes every following value up to the next option). A read rule alone does not reach past them.
  const workingFolders = [process.cwd(), ...cliFlags.flatMap((flag, position) => {
    if (flag !== '--add-dir') return [];
    const end = cliFlags.findIndex((next, index) => index > position && next.startsWith('--'));
    return cliFlags.slice(position + 1, end === -1 ? undefined : end);
  })];
  const restricted = provider === 'claude_code' && flags.includes('--restricted');
  const readProject = path => {
    const target = resolve(existsSync(path) || !projectRoot ? path : join(projectRoot, path));
    if (restricted && !workingFolders.some(folder => {
      const inside = relative(resolve(folder), target);
      return inside === '' || !inside.startsWith('..') && !/^[a-z]:/i.test(inside);
    })) throw new Error(`Claude Code (--restricted) refused to read outside its working directories: ${target}`);
    return readFileSync(target, 'utf8');
  };
  // Continuation cases (2026-12-09): helpers of a project orchestrator that finish in parallel or ask for a path first.
  if (mode === 'orchestration' && /^(Synthetic (parallel|path) helper|The owner allowed reading )/.test(task)) {
    assert.equal(Object.keys(process.env).some(key => key.toUpperCase().startsWith('OEP_')), false);
    const reply = text => {
      if (provider === 'codex_cli') {
        for (const event of [{ type: 'thread.started', thread_id: 'synthetic-thread' }, { type: 'turn.started' },
          { type: 'item.completed', item: { type: 'agent_message', text } }, { type: 'turn.completed' }]) console.log(JSON.stringify(event));
      } else console.log(JSON.stringify({ type: 'result', subtype: 'success', result: text, is_error: false }));
      process.exit(0);
    };
    const parallel = /^Synthetic parallel helper (\w+)/.exec(task);
    if (parallel) {
      // Each helper holds for a moment, so both are still open when the orchestrator's turn ends.
      await new Promise(done => setTimeout(done, 1500));
      writeFileSync(`${parallel[1]}.txt`, `Synthetic ${parallel[1]} result\n`);
      reply(`Finished ${parallel[1]} on ${provider}.`);
    }
    const asked = /^Synthetic path helper (.+)$/m.exec(task);
    if (asked) reply(`I need the synthetic specification first.\nOEP-REQUEST-PATH: ${asked[1].trim()}`);
    const allowed = /^The owner allowed reading (.+?)\. Continue/.exec(task);
    assert.ok(allowed, task);
    // The allowed path is readable in this conversation from now on.
    assert.ok(access.includes('The owner allowed reading these paths outside the project in this conversation: ' + allowed[1]), access);
    writeFileSync('spec-notes.txt', 'Synthetic notes from the allowed specification\n');
    reply(`Read ${allowed[1]} and wrote spec-notes.txt.`);
  }
  if (mode === 'orchestration') {
    assert.equal(provider, 'claude_code');
    assert.equal(flags[flags.indexOf('--tools') + 1], 'Read,Glob,Grep,Edit,Write,Agent,WebSearch,WebFetch');
    assert.deepEqual(flags.slice(flags.indexOf('--disallowedTools') + 1, flags.indexOf('--disallowedTools') + 4), ['mcp__*', 'Bash', 'PowerShell']);
    assert.equal(Object.keys(process.env).some(key => key.toUpperCase().startsWith('OEP_')), false);
    const emit = (result, is_error = false) => console.log(JSON.stringify({ type: 'result', subtype: 'success', result, is_error }));
    if (task.startsWith('Synthetic hold helper')) {
      await new Promise(() => setInterval(() => {}, 1000));
    }
    if (task === 'Synthetic helper quota case') {
      emit('Claude AI usage limit reached|1767225600', true);
      process.exit(1);
    }
    assert.equal(task, 'Write unittest coverage for the temperature converter in convert.py.');
    assert.match(readProject('convert.py'), /return celsius \* 9 \/ 5 \+ 32/);
    writeFileSync('test_convert.py', [
      'import unittest', 'from convert import fahrenheit', '', 'class TemperatureTest(unittest.TestCase):',
      '    def test_freezing(self):', '        self.assertEqual(fahrenheit(0), 32)',
      '    def test_boiling(self):', '        self.assertEqual(fahrenheit(100), 212)', '',
    ].join('\n'));
    emit('Added two unittest cases. ' + 'Synthetic detail. '.repeat(170) + 'END OF HELPER REPLY');
    process.exit(0);
  }
  assert.match(task, ownerTask);
  if (gemini) {
    const searchOnly = legacyGemini || policyOnlyGemini || mode === 'gemini-proxy' || mode === 'gemini-env-file';
    const blocked = ['run_shell_command', 'save_memory', ...(searchOnly ? ['web_fetch'] : [])];
    if (projectRoot) {
      assert.ok(included.includes(projectRoot));
      // Gemini's replace looks a relative path up in the project too, so it is told to edit by absolute path (review N2).
      assert.ok(access.includes(`Write and edit files by their absolute path in your current folder (${process.cwd()}), never by a relative path.`));
    }
    // Without a policy, a Gemini that may read the project loses its write tools.
    const excluded = [...blocked, ...(included.length ? ['write_file', 'replace'] : [])];
    if (legacyGemini || geminiHelpFailed) assert.deepEqual(flags, [...geminiRun, '--exclude-tools', excluded.join(',')]);
    else {
      const path = flags[geminiRun.length + 1];
      assert.deepEqual(flags, [...geminiRun, ...geminiToolFlags.flatMap(flag => [flag, path])]);
      const file = resolve(path);
      const runs = dirname(dirname(file));
      assert.equal(basename(runs), 'gemini-runs');
      assert.ok(relative(dirname(runs), process.cwd()).startsWith('agents' + sep));
      const { rule } = parse(readFileSync(file, 'utf8'));
      const deny = { decision: 'deny', priority: 999 };
      assert.deepEqual(rule.slice(0, 2), [{ toolName: blocked, ...deny },
        { toolName: ['write_file', 'replace'], ...deny, argsPattern: rule[1]?.argsPattern }]);
      assert.equal(typeof rule[1].argsPattern, 'string');
      // Gemini writes only below its own folder: the highest-priority matching rule decides, as Gemini's policy engine does.
      const decide = (tool, path) => rule.filter(entry => entry.toolName.includes(tool) &&
        (!entry.argsPattern || new RegExp(entry.argsPattern).test('\x00"file_path":' + JSON.stringify(path) + '\x00')))
        .sort((a, b) => b.priority - a.priority)[0]?.decision ?? 'allow';
      assert.equal(decide('write_file', join(process.cwd(), 'notes.txt')), 'allow');
      assert.equal(decide('write_file', join(process.cwd(), '..', 'notes.txt')), 'deny');
      if (projectRoot) assert.equal(decide('write_file', join(projectRoot, 'notes.txt')), 'deny');
      if (included.length) {
        assert.equal(decide('replace', 'notes.txt'), 'deny');
        assert.equal(decide('replace', join(process.cwd(), 'notes.txt')), 'allow');
      }
      // Secret-bearing names are denied to the read tools when the helper reads folders in place.
      assert.equal(rule.some(entry => entry.toolName.includes('read_file')), included.length > 0);
    }
    if (mode === 'gemini-proxy') assert.equal(process.env.HTTPS_PROXY, 'http://proxy.example.test:8080');
    if (!searchOnly) assert.equal(process.env.HTTPS_PROXY, '');
    assert.equal(process.env.NO_BROWSER, 'true');
    if (geminiKey) {
      const sha = createHash('sha256').update(geminiKey).digest('hex');
      assert.equal(sha, process.env.SYNTHETIC_GEMINI_KEY_DIGEST);
      assert.equal(process.argv.some(arg => arg.includes(geminiKey)), false);
      assert.equal(received.includes(geminiKey), false);
      assert.equal(process.env.GOOGLE_API_KEY, undefined);
      assert.equal(process.env.GOOGLE_GENAI_USE_GCA, undefined);
      assert.equal(process.env.GOOGLE_GENAI_USE_VERTEXAI, undefined);
      assert.equal(process.env.GEMINI_RESTRICTED_MODE, undefined);
      // Like Gemini, dotenv only supplies values the child environment does not already define.
      const dotenv = join(process.env.USERPROFILE, '.gemini', '.env');
      if (existsSync(dotenv)) {
        for (const [key, value] of Object.entries(parseEnv(readFileSync(dotenv, 'utf8')))) process.env[key] ??= value;
      }
      assert.equal(process.env.GOOGLE_GEMINI_BASE_URL, '');
      // Gemini reads a trusted workspace setting over the user's auth selection and keeps system policy above both.
      assert.equal(process.env.GEMINI_CLI_TRUST_WORKSPACE, 'true');
      const source = readFileSync(join('.gemini', 'settings.json'), 'utf8');
      assert.equal(source.includes(geminiKey), false);
      const user = JSON.parse(readFileSync(join(process.env.USERPROFILE, '.gemini', 'settings.json'), 'utf8'));
      const workspace = JSON.parse(source);
      const system = JSON.parse(readFileSync(process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, 'utf8'));
      assert.equal(user.security.auth.selectedType, 'oauth-personal');
      assert.equal(system.security.auth.enforcedType, 'gemini-api-key');
      assert.equal(system.security.auth.selectedType ?? workspace.security.auth.selectedType ?? user.security.auth.selectedType, 'gemini-api-key');
    } else assert.equal(process.env.GOOGLE_GENAI_USE_GCA, 'true');
  } else if (cursor) {
    // A turn that reads the project or an allowed path runs Cursor read-only (review B1, 2026-12-07).
    // Its local sandbox stays on too, because Cursor enforces ask mode on its server (review M-a).
    // Cursor 2026.11 has no sandbox helper on Windows and exits at start when the sandbox is asked for, so OEP never
    // starts it there for a project turn (DECISIONS 2026-12-07).
    if (process.platform === 'win32' && flags[flags.indexOf('--sandbox') + 1] === 'enabled') {
      console.error('Sandbox mode is enabled but not available on this platform.');
      process.exit(1);
    }
    assert.deepEqual(flags, ['--print', '--output-format', 'json', ...(access ? ['--mode', 'ask', '--sandbox', 'enabled'] : ['--sandbox', 'disabled'])]);
    assert.equal(process.env.NO_OPEN_BROWSER, '1');
  } else if (provider === 'codex_cli') {
    const search = legacyCodex ? 'features.web_search_request=true' : 'web_search="live"';
    assert.deepEqual(flags.filter(flag => flag.startsWith('web_search=') || flag.startsWith('features.web_search_request=')), [search]);
    for (const flag of ['--ask-for-approval', 'never', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '--sandbox', 'workspace-write', '--skip-git-repo-check', 'features.hooks=false', 'features.multi_agent=true',
      'mcp_servers={}', 'cli_auth_credentials_store="keyring"', 'sandbox_workspace_write.network_access=false', 'windows.sandbox="mxc"']) {
      assert.ok(flags.includes(flag));
    }
    assert.equal(flags.at(-1), '-');
  } else {
    for (const flag of ['--print', '--no-session-persistence', '--safe-mode', '--restricted', 'dontAsk']) assert.ok(flags.includes(flag));
    for (const arg of ['--tools', '--allowedTools']) {
      assert.equal(flags[flags.indexOf(arg) + 1], 'Read,Glob,Grep,Edit,Write,Agent,WebSearch,WebFetch');
    }
    // OEP passes no turn count for chat turns and delegations; Claude Code decides when to stop (owner decision 2026-12-01).
    const denied = flags.slice(flags.indexOf('--disallowedTools') + 1);
    assert.deepEqual(denied.slice(0, 3), ['mcp__*', 'Bash', 'PowerShell']);
    assert.ok(denied.slice(3).every(flag => /^(WebFetch\(domain:[^)]+|Edit\(\/\/.+)\)$/.test(flag)));
    // The bound project is readable by rule and never editable in place.
    const allowed = flags.slice(flags.indexOf('--allowedTools') + 2, flags.indexOf('--disallowedTools'));
    const projectRule = projectRoot && '//' + projectRoot[0].toLowerCase() + projectRoot.slice(2).replaceAll('\\', '/') + '/**';
    if (projectRoot) {
      assert.ok(allowed.includes(`Read(${projectRule})`), allowed.join(' '));
      assert.ok(denied.includes(`Edit(${projectRule})`));
      assert.ok(workingFolders.includes(projectRoot), 'the project is one of the working directories');
    } else {
      assert.deepEqual(allowed, []);
      assert.deepEqual(workingFolders, [process.cwd()]);
    }
    for (const host of ['localhost', '*.localhost', '127.0.0.1', '127.*.*.*', '[::1]', '10.*.*.*', '172.16.*.*', '172.31.*.*', '192.168.*.*',
      '169.254.*.*', '[::ffff:*]', '[fc*]', '[fd*]']) assert.ok(denied.includes(`WebFetch(domain:${host})`), host);
  }
  // The helper runs with the owner's environment, minus OEP's own variables, in the run's work folder.
  assert.equal(Object.keys(process.env).some((key) => key.toUpperCase().startsWith('OEP_')), false);
  assert.equal(process.env.NODE_OPTIONS, undefined);
  if (geminiKey && task.includes('leave extra Gemini settings')) {
    writeFileSync(join('.gemini', 'synthetic-extra.txt'), 'Keep this Gemini file');
  }
  appendFileSync(join(process.env.USERPROFILE, 'runs.jsonl'), JSON.stringify({ provider, user: userInfo().username, cwd: process.cwd(),
    ownerSetting: process.env.SYNTHETIC_OWNER_SETTING }) + '\n');
  if (task.includes('probe boundaries')) {
    assert.equal(readFileSync('oep-inputs/reference.txt', 'utf8'), 'Synthetic read-only reference');
    assert.equal(readProject('folder/Example.txt'), 'Synthetic original\n');
  }
  // A helper that fails and says why, the way each CLI reports it. The texts carry a synthetic token, a query string
  // and a local path, which OEP must not show.
  const reported = {
    quota: "You've hit your usage limit. Upgrade your plan (https://example.test/pricing?session=synthetic-session-value), or try again in 3 days.",
    'sign-in': "Authentication required. Please run the login command again. Credentials file: C:\\Users\\synthetic-owner\\.helper\\auth.json",
    'rate limit': '429 Too Many Requests: rate limit reached, try again in 20s. Authorization: Bearer syntheticbearervalue123',
    'model error': 'The model `synthetic-model` does not exist or you do not have access to it. Request ID: 0123456789abcdef0123456789abcdef',
    'code assist retirement': 'This client is no longer supported for Gemini Code Assist for individuals. Migrate to Antigravity.',
    'key error': `Authentication failed, credential echo: ${geminiKey}`,
    // Codex 0.174 with a stale ChatGPT sign-in (owner report 2026-12-11): one line on the error stream, exit code 1.
    'workspace routing': 'workspace routing discovery failed',
  };
  const failure = Object.keys(reported).find(kind => task.includes('reports ' + kind));
  if (failure) {
    const text = reported[failure];
    const emit = event => console.log(JSON.stringify(event));
    if (provider === 'codex_cli' && failure === 'workspace routing') console.error('Error: ' + text);
    else if (provider === 'codex_cli') {
      emit({ type: 'thread.started' });
      emit({ type: 'turn.started' });
      emit({ type: 'error', message: text });
      emit({ type: 'turn.failed', error: { message: text } });
    } else if (gemini) {
      if (geminiKey) console.error('Authentication failed, credential echo: ' + geminiKey);
      console.log(JSON.stringify({ error: { type: 'Error', message: text, code: 1 } }, null, 2));
    }
    else if (cursor) console.error('Error: ' + text + '\n    at run (file:///C:/synthetic/cli.js:10:5)');
    else emit({ type: 'result', subtype: 'success', is_error: true, result: text });
    process.exitCode = 1;
  } else if (task.includes('output flood')) process.stdout.write('x'.repeat(1024 * 1024));
  else if (task.includes('nonzero')) process.exitCode = 4;
  else if (task.includes('bad output')) console.log('{broken');
  else {
    const subagentEdits = task.includes('subagent edits');
    if (task.includes('grandchildren') || subagentEdits) {
      spawn(process.execPath, [file, 'child', subagentEdits ? 'edit' : 'idle'], { stdio: 'ignore', windowsHide: true }).unref();
      await new Promise((resolve) => {
        const poll = setInterval(() => {
          try {
            readFileSync('child-ready.txt');
            if (subagentEdits) readFileSync('subagent.txt');
            clearInterval(poll);
            resolve();
          }
          catch { /* Wait for the grandchild to start. */ }
        }, 25);
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (task.includes('hang')) setInterval(() => {}, 1000);
    else {
      mkdirSync('folder', { recursive: true });
      writeFileSync('folder/Example.txt', 'Synthetic verified modification\r\n');
      writeFileSync('added.txt', 'Synthetic added file');
      if (task.includes('alternate stream')) writeFileSync('added.txt:hidden', 'Synthetic ignored stream');
      const emit = event => console.log(JSON.stringify(event));
      if (provider === 'codex_cli') {
        emit({ type: 'thread.started' });
        emit({ type: 'turn.started' });
        emit({ type: 'item.completed', item: { type: 'agent_message', text: 'I will look for a public source.' } });
        emit({ type: 'item.completed', item: { type: 'web_search', query: 'Synthetic research' } });
        emit({ type: 'item.completed', item: { type: 'agent_message', text: reply } });
        emit({ type: 'turn.completed' });
      } else if (gemini) {
        const response = geminiKey ? 'Synthetic credential echo: ' + geminiKey : reply;
        const frame = JSON.stringify({ session_id: 'synthetic', response, stats: { tools: { totalCalls: 2 } } });
        if (geminiKey) {
          const split = frame.indexOf('Synthetic credential echo: ') + 'Synthetic credential echo: '.length + 5;
          process.stdout.write(frame.slice(0, split));
          await new Promise(resolve => setTimeout(resolve, 50));
          process.stdout.write(frame.slice(split) + '\n');
        } else console.log(frame);
      } else emit({ type: 'result', subtype: 'success', is_error: false, result: reply });
    }
  }
}
