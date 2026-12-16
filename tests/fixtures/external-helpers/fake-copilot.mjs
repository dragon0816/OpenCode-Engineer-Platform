// A synthetic GitHub Copilot CLI, run by fake-cli.mjs as `node fake-cli.mjs copilot_cli <mode> <CLI arguments>`. It
// follows what Copilot CLI 1.0.119 prints and accepts (docs/design/PROPOSAL_COPILOT_HELPER.md) and fails when OEP passes
// an argument or variable the real CLI would treat differently. It never contacts GitHub.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const privateText = 'synthetic-copilot-state-0123456789 github_pat_synthetic0123456789';
const tools = ['view', 'create', 'edit', 'apply_patch', 'glob', 'grep', 'rg'];
// Every option OEP may pass; the real CLI rejects an unknown option even with --help.
const known = new Set(['--no-auto-update', '--output-format', '--silent', '--no-custom-instructions', '--disable-builtin-mcps',
  '--disallow-temp-dir', '--no-ask-user', '--no-eager-powershell-resolution', '--available-tools', '--add-dir', '--model',
  '--reasoning-effort', '--help']);
const withValue = new Set(['--output-format', '--add-dir', '--model', '--reasoning-effort']);
const help = `Usage: copilot [OPTIONS] [COMMAND]

Options:
      --model <model>
          Set the AI model to use (use 'auto' to let Copilot pick
          automatically)
      --reasoning-effort <level>
          Set the reasoning effort level; supported levels depend on the model [possible values: none, minimal, low, medium, high, xhigh, max]
  -h, --help
          Print help
`;

const event = (home, type, data = {}) => appendFileSync(join(home, 'fixture-events.jsonl'), JSON.stringify({ type, ...data }) + '\n');

function signIn(home, login = 'synthetic-owner') {
  const user = { host: 'https://github.com', login };
  writeFileSync(join(home, 'config.json'), '// Synthetic Copilot settings\n' +
    JSON.stringify({ firstLaunchAt: '2026-12-16T00:00:00.000Z', lastLoggedInUser: user, loggedInUsers: [user] }, null, 2));
}

async function readInput() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

/** The options and rule values of a run, checked the way the real CLI parses them. */
function parse(flags) {
  const options = new Map();
  const rules = { allow: [], deny: [] };
  const tools = [];
  let list;
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    const rule = /^--(allow|deny)-tool=(.+)$/.exec(flag);
    if (rule) {
      rules[rule[1]].push(rule[2]);
      list = undefined;
      continue;
    }
    if (flag === '--available-tools') {
      list = tools;
      continue;
    }
    if (list && !flag.startsWith('--')) {
      list.push(flag);
      continue;
    }
    list = undefined;
    if (!known.has(flag)) return { error: `error: unexpected argument '${flag}' found` };
    if (withValue.has(flag)) {
      const value = flags[++index];
      if (value === undefined) return { error: `error: a value is required for '${flag}'` };
      options.set(flag, [...options.get(flag) ?? [], value]);
    } else options.set(flag, [true]);
  }
  return { options, rules, tools };
}

export async function fakeCopilot(flags, mode) {
  const env = process.env;
  const home = env.COPILOT_HOME;
  // The OEP Copilot profile of the data folder: never the owner's ~/.copilot or GitHub CLI sign-in.
  assert.ok(home && basename(home) === 'home' && /^copilot-profile(?:-[a-f0-9-]{36})?$/.test(basename(dirname(home))));
  assert.notEqual(home, join(env.USERPROFILE, '.copilot'));
  assert.equal(env.COPILOT_CACHE_HOME, join(dirname(home), 'cache'));
  assert.equal(env.GH_CONFIG_DIR, join(dirname(home), 'gh'));
  assert.equal(env.COPILOT_AUTO_UPDATE, 'false');
  assert.equal(env.COPILOT_PLUGIN_DIR_ONLY, 'true');
  // Copilot skips the Skills of every folder below an ignored location: OEP's settings name the root of every drive, so
  // the search through the working folder's parents (up to the user's profile) finds none.
  const ignored = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ignoredSkillsLocations;
  assert.ok(ignored.includes(process.cwd().slice(0, 2).toUpperCase() + '\\'), 'the working folder\'s drive is ignored');
  assert.equal(ignored.length, 26);
  // The owner's own GitHub tokens and Copilot settings never reach the helper.
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_MODEL',
    'GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS', 'GH_HOST']) assert.equal(env[name], undefined, name);
  const login = flags[0] === 'login';
  // Only the browser and device sign-in may start a process (the browser).
  assert.equal(env.COPILOT_ALLOW_PROCESS_SPAWN, login && flags[1] !== '--with-token' ? undefined : '0');
  if (flags[0] === '--version') {
    assert.equal(flags.length, 1);
    console.log(mode === 'no-version' ? 'unknown version' : 'GitHub Copilot CLI 1.0.119.\nRun \'copilot update\' to check for updates.');
    return;
  }
  if (login) {
    const approval = join(env.USERPROFILE, 'approve-copilot');
    event(home, 'login', { flow: flags[1] });
    if (flags[1] === '--with-token') {
      assert.equal(flags.length, 2);
      const token = (await readInput()).trim();
      if (token.startsWith('ghp_')) {
        console.error('Error: Classic personal access tokens (ghp_) are not supported. ' + privateText);
        process.exitCode = 1;
        return;
      }
      assert.match(token, /^github_pat_/);
      signIn(home);
      console.log('Signed in successfully as synthetic-owner.');
      return;
    }
    if (flags[1] === '--device-code') {
      assert.equal(flags.length, 2);
      console.log('To authenticate, visit https://github.com/login/device and enter code ABCD-1234');
    } else {
      assert.deepEqual(flags, ['login', '--web-flow']);
      console.log('Opening your browser to authenticate...');
      console.log("If it doesn't open automatically, visit:\nhttps://github.com/login/oauth/authorize?client_id=Iv1.synthetic&redirect_uri=" +
        encodeURIComponent('http://127.0.0.1:54321/callback') + '&scope=read%3Auser&state=synthetic-state&code_challenge=synthetic&code_challenge_method=S256');
      console.log('https://github.com/login/oauth/authorize?access_token=' + privateText);
    }
    console.log('Waiting for authorization...');
    while (!existsSync(approval)) await delay(20);
    const outcome = readFileSync(approval, 'utf8');
    if (outcome === 'deny') {
      console.error('Error: Authorization denied. ' + privateText);
      process.exitCode = 1;
      return;
    }
    signIn(home);
    console.log('Signed in successfully as synthetic-owner.');
    return;
  }
  const parsed = parse(flags);
  if (parsed.error) {
    console.error(parsed.error);
    process.exitCode = 1;
    return;
  }
  const { options, rules } = parsed;
  // The run profile OEP always passes.
  for (const flag of ['--no-auto-update', '--silent', '--no-custom-instructions', '--disable-builtin-mcps', '--disallow-temp-dir',
    '--no-ask-user', '--no-eager-powershell-resolution']) assert.ok(options.has(flag), flag);
  assert.deepEqual(options.get('--output-format'), ['text']);
  assert.deepEqual(parsed.tools, tools);
  for (const rule of ['shell', 'url', 'memory']) assert.ok(rules.deny.includes(rule), rule);
  for (const rule of ['read(.git/**)', 'read(.env)', 'read(.env.*)', 'read(.oep/**)', 'read(.copilot/**)', 'read(*.pem)']) {
    assert.ok(rules.deny.includes(rule), rule);
  }
  assert.ok(rules.allow.includes('read'));
  const project = rules.deny.includes('write');
  // Plain turns may change only the working copy; project and allowed-folder turns are read-only.
  assert.equal(rules.allow.includes('write'), !project);
  assert.equal(Boolean(options.get('--add-dir')?.length), project && mode !== 'files-only');
  if (options.has('--help')) {
    if (mode === 'help-rejected') {
      console.error("error: unexpected argument '--disallow-temp-dir' found");
      process.exitCode = 1;
      return;
    }
    process.stdout.write(help);
    return;
  }
  if (options.has('--model')) assert.deepEqual(options.get('--model'), ['auto']);
  // --add-dir would load these as trusted settings: OEP never passes a folder that has one.
  for (const folder of options.get('--add-dir') ?? []) {
    for (const name of ['.github/skills', '.github/agents', '.agents', '.claude/skills']) assert.equal(existsSync(join(folder, name)), false, name);
  }
  const prompt = await readInput();
  assert.ok(prompt.includes('Synthetic owner task'), 'the prompt arrives on standard input');
  assert.equal(flags.includes(prompt.trim()), false);
  // Copilot's repository settings never reach the working copy.
  for (const path of ['.github/copilot-instructions.md', '.github/hooks', '.copilot']) assert.equal(existsSync(path), false, path);
  event(home, 'run', { project, folders: options.get('--add-dir') ?? [] });
  if (prompt.includes('no entitlement')) {
    console.error('Error: Access denied by policy settings ' + privateText);
    process.exitCode = 1;
    return;
  }
  if (prompt.includes('reports sign-in')) {
    console.error('Error: No authentication information found. ' + privateText);
    process.exitCode = 1;
    return;
  }
  if (prompt.includes('edit copy')) writeFileSync('added.txt', 'Synthetic added file');
  if (prompt.includes('read project')) {
    const [folder] = options.get('--add-dir');
    process.stdout.write('Synthetic project: ' + readFileSync(join(folder, 'notes.txt'), 'utf8').trim() + '\n');
    return;
  }
  process.stdout.write('\x1b[1mO\x1b[0m');
  await delay(20);
  process.stdout.write('K\n');
}
