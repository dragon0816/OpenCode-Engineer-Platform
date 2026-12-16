import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cliArgs, cliAuthArgs, cliLoginDetails, cliVersion, helperEnvironment, parsedCliResult } from '../../apps/adapter/src/runs/external-cli.ts';
import { copilotPackage, copilotProfile, copilotSettings, copilotSignIn, resetCopilotProfile } from '../../apps/adapter/src/runs/external-copilot.ts';
import { copyPathAllowed } from '../../apps/adapter/src/runs/external-copy.ts';
import { blockedExternalName } from '../../apps/adapter/src/runs/external-sources.ts';
import en from '../../apps/web/src/i18n/en.js';
import { helperFailure } from '../../apps/adapter/src/runs/external-failure.ts';
import { loginOutput, type LoginPrompt } from '../../apps/adapter/src/runs/external-login.ts';
import { helpers } from '../../apps/adapter/src/runs/external-ledger.ts';
import { discoverHelperModels } from '../../apps/adapter/src/runs/helper-models.ts';

const provider = 'copilot_cli';

function directory(t: { after: (callback: () => void) => void }) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-copilot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Copilot is a helper named Copilot, installed from the pinned npm package', () => {
  assert.deepEqual(helpers.copilot_cli, { id: 'external-copilot-cli', name: 'Copilot' });
  assert.equal(copilotPackage, '@github/copilot@1.0.119');
  assert.equal(cliVersion(provider, "GitHub Copilot CLI 1.0.119.\nRun 'copilot update' to check for updates."), '1.0.119');
  assert.equal(cliVersion(provider, 'copilot 1.0.119'), undefined);
});

test('a Copilot run gets only file tools, no shell, web or memory, and reads no secret files', () => {
  const args = cliArgs(provider, 'run', undefined, {}, '1.0.119', undefined, undefined, { provider, model: 'auto', effort: 'high' });
  const tools = args.slice(args.indexOf('--available-tools') + 1, args.findIndex((arg, index) => index > args.indexOf('--available-tools') && arg.startsWith('--')));
  assert.deepEqual(tools, ['view', 'create', 'edit', 'apply_patch', 'glob', 'grep', 'rg']);
  for (const flag of ['--no-auto-update', '--silent', '--no-custom-instructions', '--disable-builtin-mcps', '--disallow-temp-dir', '--no-ask-user',
    '--deny-tool=shell', '--deny-tool=url', '--deny-tool=memory', '--deny-tool=read(.env)', '--deny-tool=read(.git/**)', '--deny-tool=read(.oep/**)',
    // The names Claude Code may not read either, and Copilot's own settings.
    '--deny-tool=read(.oep)', '--deny-tool=read(AGENTS.md)', '--deny-tool=read(CLAUDE.md)', '--deny-tool=read(.mcp.json)',
    '--deny-tool=read(.copilot/**)', '--deny-tool=read(.github/mcp.json)',
    '--allow-tool=read', '--allow-tool=write']) assert.ok(args.includes(flag), flag);
  assert.deepEqual(args.slice(-4), ['--model', 'auto', '--reasoning-effort', 'high']);
  // No prompt on the command line, no session resume, no allow-all.
  for (const flag of ['-p', '--prompt', '--allow-all', '--allow-all-tools', '--yolo', '--resume', '--continue', '--add-dir']) {
    assert.equal(args.includes(flag), false, flag);
  }
  assert.equal(cliArgs(provider, 'run', undefined, { resume: '00000000-0000-4000-8000-000000000000' }).includes('--resume'), false);
});

test('a Copilot project turn reads the bound folders and cannot write', (t) => {
  const project = directory(t);
  const args = cliArgs(provider, 'run', undefined, {}, '1.0.119', undefined, undefined, undefined, { project, grants: [] });
  assert.ok(args.includes('--deny-tool=write'));
  assert.equal(args.includes('--allow-tool=write'), false);
  assert.deepEqual(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2), ['--add-dir', project]);
  for (const name of ['a,b', '(copy)']) {
    const path = join(project, name);
    mkdirSync(path);
    assert.throws(() => cliArgs(provider, 'run', undefined, {}, '1.0.119', undefined, undefined, undefined, { project: path, grants: [] }),
      { code: 'external-copilot-path' });
  }
});

test('a Copilot project turn refuses a folder with Skills or agents that --add-dir would load as trusted settings', (t) => {
  // `copilot --help`: --add-dir loads the folder's .github/skills and .github/agents as trusted configuration.
  for (const name of ['.github/skills', '.github/agents', '.agents', '.claude/skills', '.claude/agents', '.claude/commands', '.copilot']) {
    const project = directory(t);
    mkdirSync(join(project, ...name.split('/')), { recursive: true });
    assert.throws(() => cliArgs(provider, 'run', undefined, {}, '1.0.119', undefined, undefined, undefined, { project, grants: [] }),
      { code: 'external-copilot-project-config' }, name);
    const allowed = directory(t);
    assert.throws(() => cliArgs(provider, 'run', undefined, {}, '1.0.119', undefined, undefined, undefined, { grants: [project, allowed] }),
      { code: 'external-copilot-project-config' }, name);
  }
  // Other .github and .claude content is ordinary project data.
  const plain = directory(t);
  for (const name of ['.github/workflows', '.claude']) mkdirSync(join(plain, ...name.split('/')), { recursive: true });
  assert.ok(cliArgs(provider, 'run', undefined, {}, '1.0.119', undefined, undefined, undefined, { project: plain, grants: [] }).includes(plain));
});

test('Copilot signs in with its own GitHub flows and signs out by a new profile', () => {
  assert.deepEqual(cliAuthArgs(provider, 'cli'), ['login', '--web-flow']);
  assert.deepEqual(cliAuthArgs(provider, 'device'), ['login', '--device-code']);
  assert.deepEqual(cliAuthArgs(provider, 'key'), ['login', '--with-token']);
  assert.deepEqual(cliAuthArgs(provider, 'logout'), []);
  assert.deepEqual(cliArgs(provider, 'login'), []);
  assert.deepEqual(cliLoginDetails(provider, 0, '{"login":"signedIn","account":"synthetic-owner"}'), { login: 'signedIn', account: 'synthetic-owner' });
  assert.deepEqual(cliLoginDetails(provider, 1, '{"login":"signedOut"}'), { login: 'signedOut' });
  assert.equal(cliLoginDetails(provider, 0, 'not json').login, 'probeFailed');
});

test('OEP relays only GitHub sign-in links and device codes from Copilot', () => {
  const read = (lines: string[]) => {
    let prompt: LoginPrompt = {};
    const write = loginOutput(provider, next => { prompt = next; });
    write(1, new TextEncoder().encode(lines.join('\n') + '\n'));
    return prompt;
  };
  assert.deepEqual(read(['To authenticate, visit https://github.com/login/device and enter code ABCD-1234', 'Waiting for authorization...']),
    { url: 'https://github.com/login/device', deviceCode: 'ABCD-1234' });
  const authorize = 'https://github.com/login/oauth/authorize?client_id=Iv1.synthetic&redirect_uri=http%3A%2F%2F127.0.0.1%3A50000%2Fcallback' +
    '&scope=read%3Auser&state=synthetic&code_challenge=synthetic&code_challenge_method=S256';
  assert.deepEqual(read(["If it doesn't open automatically, visit:", authorize]), { url: authorize });
  for (const url of [authorize.replace('github.com', 'github.com.example.test'), authorize + '&access_token=synthetic',
    authorize.replace('127.0.0.1', 'example.test'), 'https://github.com/login/device?user_code=ABCD-1234',
    'https://example.test/login/device']) assert.deepEqual(read([url, 'enter code ABCD-1234']), {}, url);
});

test("Copilot's run environment keeps out the owner's GitHub tokens, Copilot settings and model providers", () => {
  const owner = { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32', GH_TOKEN: 'synthetic', GITHUB_TOKEN: 'synthetic',
    COPILOT_GITHUB_TOKEN: 'synthetic', COPILOT_PROVIDER_BASE_URL: 'https://models.example.test', COPILOT_HOME: 'C:\\Users\\owner\\.copilot',
    GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS: 'true', GH_HOST: 'github.example.test', GH_CONFIG_DIR: 'C:\\Users\\owner\\gh',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.test', USE_TGREP: 'true', GITHUB_REPOSITORY: 'synthetic/kept' };
  for (const operation of ['probe', 'login', 'run'] as const) {
    assert.deepEqual(helperEnvironment(provider, owner, operation),
      { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32', GITHUB_REPOSITORY: 'synthetic/kept' }, operation);
  }
});

test('the OEP Copilot profile is under the data folder, starts no process except sign-in, and resets on sign-out', (t) => {
  const root = directory(t);
  const run = copilotProfile(root, 'run');
  assert.equal(run.root, join(root, 'copilot-profile'));
  assert.equal(run.environment.COPILOT_HOME, join(root, 'copilot-profile', 'home'));
  assert.equal(run.environment.GH_CONFIG_DIR, join(root, 'copilot-profile', 'gh'));
  assert.equal(run.environment.COPILOT_ALLOW_PROCESS_SPAWN, '0');
  assert.equal(run.environment.COPILOT_AUTO_UPDATE, 'false');
  assert.equal(copilotProfile(root, 'login').environment.COPILOT_ALLOW_PROCESS_SPAWN, undefined);
  // Copilot finds no Skill on any drive: every drive root is an ignored Skill location, and a changed file is rewritten.
  const settings = join(run.home, 'settings.json');
  const ignored = (JSON.parse(readFileSync(settings, 'utf8')) as { ignoredSkillsLocations: string[] }).ignoredSkillsLocations;
  assert.equal(ignored.length, 26);
  assert.ok(ignored.includes('C:\\') && ignored.includes('D:\\') && ignored.includes('Z:\\'));
  writeFileSync(settings, '{"ignoredSkillsLocations":[]}');
  copilotProfile(root, 'run');
  assert.equal(readFileSync(settings, 'utf8'), copilotSettings);
  assert.deepEqual(copilotSignIn(run.home), { login: 'signedOut' });
  writeFileSync(join(run.home, 'config.json'), '// Synthetic\n{"firstLaunchAt":"2026-12-16T00:00:00.000Z"}');
  assert.deepEqual(copilotSignIn(run.home), { login: 'signedOut' });
  writeFileSync(join(run.home, 'config.json'), '// Synthetic\n{"last_logged_in_user":{"host":"https://github.com","login":"synthetic-owner"}}');
  assert.deepEqual(copilotSignIn(run.home), { login: 'signedIn', account: 'synthetic-owner' });
  writeFileSync(join(run.home, 'config.json'), '{"loggedInUsers":[{"host":"https://github.com","login":"bad login<script>"}]}');
  assert.deepEqual(copilotSignIn(run.home), { login: 'signedIn' });
  writeFileSync(join(run.home, 'config.json'), '{broken');
  assert.equal(copilotSignIn(run.home).login, 'probeFailed');
  assert.equal(resetCopilotProfile(root), false);
  assert.equal(existsSync(join(root, 'copilot-profile')), false);
  const next = copilotProfile(root);
  assert.match(next.root, /copilot-profile-[a-f0-9-]{36}$/);
  assert.deepEqual(copilotSignIn(next.home), { login: 'signedOut' });
  assert.deepEqual(readdirSync(root).sort(), ['copilot-profile-id', next.root.slice(root.length + 1)].sort());
});

test('Copilot failures say whether the account lacks Copilot or needs a new sign-in', () => {
  const failure = (stderr: string) => helperFailure(provider, { exit: 1, stdout: '', stderr }).code;
  assert.equal(failure('Error: Access denied by policy settings'), 'external-cli-copilot-access');
  assert.equal(failure('Error: No authentication information found.'), 'external-cli-sign-in');
  assert.equal(failure('Error: Authentication token found but could not be validated.'), 'external-cli-sign-in');
  assert.equal(failure('Classic personal access tokens (ghp_) are not supported.'), 'external-cli-sign-in');
  assert.equal(helperFailure('codex_cli', { exit: 1, stdout: '', stderr: 'Error: Access denied by policy settings' }).code === 'external-cli-copilot-access', false);
});

test("Copilot's reply is its plain text, and an empty reply is an error", () => {
  assert.deepEqual(parsedCliResult(provider, '\x1b[1mSynthetic\x1b[0m reply\n'), { reply: 'Synthetic reply' });
  assert.throws(() => parsedCliResult(provider, '  \n'));
});

test("Copilot's repository settings never reach its working copy", () => {
  for (const path of ['.github/copilot-instructions.md', '.github/instructions/a.instructions.md', '.github/agents/a.agent.md',
    '.github/skills/a/SKILL.md', '.github/hooks/hooks.json', '.github/prompts/a.prompt.md', '.copilot/settings.json', 'src/.copilot/mcp-config.json',
    '.agents/skills/a/SKILL.md', '.github/mcp.json', '.github/extensions/a/extension.mjs', '.mcp.json', 'src/.mcp.json']) {
    assert.equal(copyPathAllowed(path, provider), false, path);
  }
  assert.equal(copyPathAllowed('.github/copilot-instructions.md', 'codex_cli'), true);
  // A project MCP file never reaches any helper's copy.
  for (const helper of ['codex_cli', 'claude_code', 'gemini_cli'] as const) assert.equal(copyPathAllowed('.mcp.json', helper), false, helper);
  for (const path of ['.github/workflows/ci.yml', 'README.md', 'docs/copilot.md']) assert.equal(copyPathAllowed(path, provider), true, path);
});

test('the Copilot model choice is Auto with the reasoning levels its help lists', async (t) => {
  const root = directory(t);
  mkdirSync(join(root, 'unused'));
  const help = "  --model <model>\n      Set the AI model to use (use 'auto' to let Copilot pick)\n  --reasoning-effort <level>\n" +
    '      Set the reasoning effort level [possible values: none, low, medium, high]\n  -h, --help\n';
  const cli = { probe: async (args: string[]) => ({ exit: 0, members: 0, orphans: 0, stdout: args[0] === '--help' ? help : '' }),
    run: async () => { throw new Error('No run'); } };
  assert.deepEqual(await discoverHelperModels(provider, cli, AbortSignal.timeout(5000)),
    [{ id: 'auto', name: 'Auto', efforts: ['none', 'low', 'medium', 'high'] }]);
  const bare = { ...cli, probe: async () => ({ exit: 0, members: 0, orphans: 0, stdout: 'Usage: copilot\n' }) };
  assert.deepEqual(await discoverHelperModels(provider, bare, AbortSignal.timeout(5000)), []);
});

test("Copilot's settings folder counts as secret input, and the confidential-project hint names Copilot", () => {
  for (const path of ['.copilot/config.json', 'src/.copilot', '.copilot']) assert.ok(blockedExternalName.test(path), path);
  assert.ok(en['project.confidential-project-hint'].includes(helpers.copilot_cli.name));
  const zh = readFileSync(new URL('../../apps/web/src/i18n/zh-TW.js', import.meta.url), 'utf8');
  assert.match(zh, /'project\.confidential-project-hint': "[^"\n]*Copilot[^"\n]*"/);
});

test('the Copilot sign-in help says the sign-in is shared with terminal Copilot and stays after Sign out', () => {
  const help = en['externalHelpers.login.copilotHelp'];
  assert.match(help, /shared with Copilot in your own terminal/);
  assert.match(help, /does not delete that sign-in/);
  const zh = readFileSync(new URL('../../apps/web/src/i18n/zh-TW.js', import.meta.url), 'utf8');
  assert.match(zh, /'externalHelpers\.login\.copilotHelp': "[^"\n]*終端機[^"\n]*共用[^"\n]*不會刪除[^"\n]*"/);
});
