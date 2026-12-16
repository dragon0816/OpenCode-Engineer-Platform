import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { helperAuth, helperSettings } from '../../apps/adapter/src/http/external-helpers.ts';
import { checkCliResult, cliArgs, cliArgumentChecks, cliArgumentIssue, cliAuthArgs, cliLoginDetails, cliVersion, geminiPolicyFlags, helperEnvironment } from '../../apps/adapter/src/runs/external-cli.ts';
import { loginOutput, type LoginPrompt } from '../../apps/adapter/src/runs/external-login.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { biExtractionTimeout, ExternalDelegations } from '../../apps/adapter/src/runs/external-delegations.ts';
import { ExternalExecutor, type ExternalLauncher } from '../../apps/adapter/src/runs/external-executor.ts';
import { helpers, type Snapshot } from '../../apps/adapter/src/runs/external-ledger.ts';
import { ExternalSources } from '../../apps/adapter/src/runs/external-sources.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { goldFixture } from '../fixtures/knowledge/gold.ts';

const code = (name: string) => ({ code: 'external-' + name });
const provider = 'codex_cli';
const specialistId = helpers[provider].id;

test('BI helper conversion uses the guarded copy, limits capabilities and time, and handles missing output, timeout, and Stop', async () => {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(tmpdir(), 'oep-bi-helper-')));
  const store = new WebStore(join(folder, 'web.sqlite'));
  const dispatcher = new Dispatcher(store.workItems);
  const sources = new ExternalSources(store, { attachments: new AttachmentService(store), workspace: () => folder }, folder);
  const answer = { sections: [{ locator: 'page:1', text: 'Synthetic conversion' }] };
  const seen: number[] = [];
  let scenario: 'success' | 'missing' | 'timeout' | 'stop' = 'success';
  let stop: AbortController;
  const launcher: ExternalLauncher = {
    async connect() {
      return {
        async probe(args) { return { exit: 0, members: 1, orphans: 0,
          stdout: args[0] === '--version' ? 'codex-cli 0.100.0' : 'Logged in using ChatGPT' }; },
        async run(args, { work, inputs, prompt }, signal, release, timeoutMs) {
          assert.ok(args.includes('web_search="disabled"'));
          assert.match(prompt, /write the JSON result/i);
          assert.ok(timeoutMs && timeoutMs > 120_000 && timeoutMs <= 300_000);
          seen.push(timeoutMs);
          assert.equal(readFileSync(join(inputs.root, 'source.pdf')).subarray(0, 14).toString(), 'Synthetic file');
          await release();
          if (scenario === 'stop') {
            stop.abort();
            assert.equal(signal.aborted, true);
          }
          if (scenario === 'stop' || scenario === 'timeout') return { exit: null, stdout: '', members: 1, orphans: 0 };
          if (scenario === 'success') writeFileSync(join(work.root, 'conversion.json'), JSON.stringify(answer));
          return { exit: 0, members: 1, orphans: 0, stdout: [
            { type: 'thread.started' }, { type: 'turn.started' },
            { type: 'item.completed', item: { type: 'agent_message', text: 'Synthetic helper reply' } }, { type: 'turn.completed' },
          ].map(event => JSON.stringify(event)).join('\n') };
        },
      };
    },
  };
  const delegations = new ExternalDelegations(store, dispatcher, sources, () => {}, { executor: new ExternalExecutor(folder, launcher) });
  try {
    const id = randomUUID();
    store.createAgent(store.agentCreation(id, { name: 'Synthetic conversion assistant', modelSource: provider }, () => {}));
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
    await delegations.refresh(provider);
    const conversion = delegations.biConversion();
    assert.ok(conversion.list().some(agent => agent.id === id && agent.provider === provider));
    const run = (count = 1) => {
      stop = new AbortController();
      const segments = Array.from({ length: count }, (_, index) => ({ locator: `page:${index + 1}`, text: 'Synthetic page' }));
      return conversion.run(id, 'Synthetic conversion task', { ref: 'sample.pdf', bytes: Buffer.from('Synthetic file'), segments }, stop.signal);
    };
    assert.deepEqual(await run(), answer);
    scenario = 'missing';
    await assert.rejects(run(60), code('copy-unsafe'));
    assert.ok(seen[1] > seen[0]);
    scenario = 'timeout';
    await assert.rejects(run(), code('cli-failed'));
    scenario = 'stop';
    await assert.rejects(run(), { name: 'AbortError' });
    scenario = 'success';
    assert.deepEqual(await run(), answer);
    assert.ok(cliArgs('cursor_agent', 'run', undefined, undefined, undefined, undefined, 'bi-conversion').includes('enabled'));
    assert.ok(cliArgs('codex_cli', 'run', undefined, undefined, '0.80.0', undefined, 'bi-conversion').includes('features.web_search_request=false'));
  } finally {
    await delegations.close();
    await dispatcher.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('BI helper extraction stages only chunks, schema and Skill, scales its deadline and reads candidates.json', async () => {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(tmpdir(), 'oep-bi-extract-')));
  const store = new WebStore(join(folder, 'web.sqlite'));
  const dispatcher = new Dispatcher(store.workItems);
  const sources = new ExternalSources(store, { attachments: new AttachmentService(store), workspace: () => folder }, folder);
  const answer = { candidates: [{ name: 'Synthetic sensor', fields: { content: { value: '7 mm', quote: 'reads 7 mm', segment: '1.1' } } }] };
  const seen: number[] = [];
  let reply = JSON.stringify(answer);
  const launcher: ExternalLauncher = {
    async connect() {
      return {
        async probe(args) { return { exit: 0, members: 1, orphans: 0,
          stdout: args[0] === '--version' ? 'codex-cli 0.100.0' : 'Logged in using ChatGPT' }; },
        async run(args, { work, inputs, prompt }, _signal, release, timeoutMs) {
          assert.ok(args.includes('web_search="disabled"'));
          assert.match(prompt, /Write candidates\.json/);
          seen.push(timeoutMs!);
          assert.deepEqual(readdirSync(inputs.root).sort(), ['chunks.json', 'extraction-skill.md', 'schema.json']);
          assert.equal(JSON.parse(readFileSync(join(inputs.root, 'chunks.json'), 'utf8')).chunks[0][0].text, 'Synthetic sensor reads 7 mm.');
          assert.deepEqual(JSON.parse(readFileSync(join(inputs.root, 'schema.json'), 'utf8')), { fields: ['content'] });
          assert.equal(readFileSync(join(inputs.root, 'extraction-skill.md'), 'utf8'), 'Synthetic extraction Skill.');
          await release();
          writeFileSync(join(work.root, 'candidates.json'), reply);
          return { exit: 0, members: 1, orphans: 0, stdout: [{ type: 'thread.started' }, { type: 'turn.started' },
            { type: 'item.completed', item: { type: 'agent_message', text: 'Synthetic helper reply' } }, { type: 'turn.completed' },
          ].map(event => JSON.stringify(event)).join('\n') };
        },
      };
    },
  };
  const delegations = new ExternalDelegations(store, dispatcher, sources, () => {}, { executor: new ExternalExecutor(folder, launcher) });
  try {
    const id = randomUUID();
    store.createAgent(store.agentCreation(id, { name: 'Synthetic extraction assistant', modelSource: provider }, () => {}));
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
    await delegations.refresh(provider);
    const { extract } = delegations.biConversion();
    const run = (count: number, skill = 'Synthetic extraction Skill.') => extract(id, 'Synthetic extraction prompt.', {
      chunks: Array.from({ length: count }, () => [{ id: '1.1', text: 'Synthetic sensor reads 7 mm.' }]), schema: { fields: ['content'] }, skill,
    }, new AbortController().signal);
    assert.deepEqual(await run(1), answer);
    assert.deepEqual(await run(12), answer);
    assert.deepEqual(seen, [140_000, 360_000]);
    assert.equal(biExtractionTimeout(48), 600_000);
    // A malformed result comes back empty so the caller can retry it once.
    reply = '{"candidates": [';
    assert.equal(await run(1), undefined);
    await assert.rejects(run(1, 'Use the key sk-proj-' + 'a'.repeat(30)), code('secret'));
  } finally {
    await delegations.close();
    await dispatcher.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('external helpers default off and enable in one step without a terms confirmation', () => {
  const folder = mkdtempSync(join(tmpdir(), 'oep-helper-settings-'));
  const path = join(folder, 'web.sqlite');
  let store = new WebStore(path);
  try {
    const codex = store.external.settings(provider);
    const claude = store.external.settings('claude_code');
    assert.equal(codex.enabled, false);
    assert.equal(claude.enabled, false);
    // The per-run confirmation and the Claude terms checkbox are gone (DECISIONS 2026-11-30, 1.0.23 gates).
    assert.equal('confirmEachRun' in codex, false);
    assert.equal('termsConfirmed' in claude, false);
    assert.equal(codex.timeoutSeconds, 900);
    assert.equal(claude.timeoutSeconds, 900);
    assert.equal(claude.maxTurns, 40);
    assert.equal(codex.maxTurns, undefined);
    // Strict mode is gone; only its last revision is kept to identify older snapshots.
    assert.deepEqual(store.external.policy(), { revision: 0 });
    const saved = store.external.saveSettings({ ...codex, enabled: true, timeoutSeconds: 1800 });
    store.external.saveSettings({ ...claude, enabled: true, timeoutSeconds: 15, maxTurns: 100 });
    assert.throws(() => store.external.saveSettings({ ...codex, enabled: false }), code('settings-changed'));
    store.close();
    store = new WebStore(path);
    assert.deepEqual(store.external.settings(provider), saved);
    assert.equal(store.external.settings('claude_code').enabled, true);
    assert.equal(store.external.settings('claude_code').timeoutSeconds, 15);
    assert.equal(store.external.settings('claude_code').maxTurns, 100);
    assert.equal(store.external.settings('cursor_agent').timeoutSeconds, 900);
    const gemini = store.external.settings('gemini_cli');
    assert.deepEqual([gemini.enabled, gemini.timeoutSeconds, gemini.maxTurns], [false, 900, undefined]);
    const geminiSaved = store.external.saveSettings({ ...gemini, enabled: true, timeoutSeconds: 120 });
    assert.deepEqual([geminiSaved.enabled, geminiSaved.timeoutSeconds, geminiSaved.maxTurns, geminiSaved.revision], [true, 120, undefined, 2]);
    assert.throws(() => store.external.saveSettings({ ...geminiSaved, maxTurns: 10 }));
    store.close();
    store = new WebStore(path);
    assert.deepEqual(store.external.settings('gemini_cli'), geminiSaved);
    const { timeoutSeconds, maxTurns, ...legacy } = store.external.settings('claude_code');
    // An older page may still send the removed fields; they are ignored.
    const updated = store.external.saveSettings(helperSettings({ ...legacy, enabled: false, confirmEachRun: true, termsConfirmed: true,
      warningAccepted: true }));
    assert.equal(updated.revision, legacy.revision + 1);
    assert.equal(updated.timeoutSeconds, timeoutSeconds);
    assert.equal(updated.maxTurns, maxTurns);
    assert.throws(() => store.external.saveSettings(legacy), code('settings-changed'));
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('helper settings ignore the run deadline and turn count older pages send', () => {
  const input = { provider: 'claude_code', enabled: false, revision: 1 };
  // OEP sets no run deadline or turn count for a helper (owner decision 2026-12-01).
  assert.deepEqual(helperSettings({ ...input, timeoutSeconds: 15, maxTurns: 1 }), input);
  assert.deepEqual(helperSettings({ ...input, provider: 'codex_cli', timeoutSeconds: 99_999, maxTurns: 40 }), { ...input, provider: 'codex_cli' });
  assert.equal(helperSettings({ ...input, provider: 'gemini_cli', termsConfirmed: true }).provider, 'gemini_cli');
  for (const values of [{ timeoutSeconds: '900' }, { maxTurns: '40' }, { revision: 0 }, { unknown: 1 },
    { confirmEachRun: 'yes' }, { warningAccepted: 1 }]) {
    assert.throws(() => helperSettings({ ...input, ...values }),
      (error) => error instanceof HttpError && error.status === 400 && error.detail.code === 'external-invalid-input');
  }
});

test('Claude Code runs without a turn count unless a caller asks for one bounded reply', () => {
  const run = cliArgs('claude_code', 'run');
  assert.equal(run.includes('--max-turns'), false);
  assert.deepEqual(cliArgs('claude_code', 'run', 1).slice(-2), ['--max-turns', '1']);
  assert.throws(() => cliArgs('claude_code', 'run', 0), code('budget-unavailable'));
});

test('Codex chooses the native search setting supported by its detected version', () => {
  for (const [version, search] of [['0.81.0', 'features.web_search_request=true'], ['0.82.0', 'web_search="live"'],
    ['1.2.3', 'web_search="live"']] as const) {
    const args = cliArgs('codex_cli', 'run', undefined, {}, version);
    assert.deepEqual(args.filter(flag => flag.startsWith('web_search=') || flag.startsWith('features.web_search_request=')), [search]);
    assert.ok(args.includes('sandbox_workspace_write.network_access=false'));
  }
});

test('Gemini CLI runs headless with excluded tools and parses only its own sign-in and result protocol', () => {
  assert.deepEqual(cliArgs('gemini_cli', 'version'), ['--version']);
  assert.deepEqual(cliArgs('gemini_cli', 'login'), []);
  assert.deepEqual(cliArgs('gemini_cli', 'run', 40), ['--output-format', 'json', '--approval-mode', 'auto_edit', '--skip-trust',
    '--extensions', 'none', '--exclude-tools', 'run_shell_command,save_memory']);
  assert.equal(cliArgs('gemini_cli', 'run', undefined, undefined, '0.59.0').at(-1), 'run_shell_command,save_memory,web_fetch');
  assert.equal(cliArgs('gemini_cli', 'run', undefined, undefined, '0.60.0').at(-1), 'run_shell_command,save_memory');
  assert.deepEqual(cliAuthArgs('gemini_cli', 'cli'), ['--list-models', '--output-format', 'json']);
  for (const action of ['key', 'logout', 'device'] as const) assert.deepEqual(cliAuthArgs('gemini_cli', action), []);
  // Helpers run with the owner's own environment, as in a terminal, minus OEP's own variables.
  const owner = { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32', OEP_LITELLM_KEY: 'synthetic-service-key',
    oep_data_dir: 'C:\\OEP', OPENCODE_CONFIG: 'synthetic', NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1', NODE_TEST_CONTEXT: 'child-v8' };
  const run = helperEnvironment('gemini_cli', owner, 'run');
  assert.deepEqual(run, { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32', NO_BROWSER: 'true', GOOGLE_GENAI_USE_GCA: 'true' });
  assert.deepEqual(helperEnvironment('gemini_cli', owner, 'login'), { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32',
    GOOGLE_GENAI_USE_GCA: 'true' });
  assert.equal(helperEnvironment('gemini_cli', { ...owner, GEMINI_API_KEY: 'synthetic' }, 'run').GOOGLE_GENAI_USE_GCA, 'true');
  assert.deepEqual(helperEnvironment('claude_code', owner, 'run'), { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32' });
  assert.equal(helperEnvironment('cursor_agent', owner, 'probe').NO_OPEN_BROWSER, '1');
  assert.equal(helperEnvironment('cursor_agent', owner, 'login').NO_OPEN_BROWSER, undefined);

  assert.equal(cliVersion('gemini_cli', '0.71.1\r\n'), '0.71.1');
  for (const output of ['0.71', 'v0.71.1', '0.71.1-nightly', 'gemini 0.71.1', '1.2.3 (Claude Code)']) {
    assert.equal(cliVersion('gemini_cli', output), undefined, output);
  }
  const status = (exit: number, value: unknown) => cliLoginDetails('gemini_cli', exit, JSON.stringify(value));
  assert.deepEqual(status(0, { authType: 'oauth-personal', account: 'owner@example.test' }), { login: 'signedIn', account: 'owner@example.test' });
  assert.deepEqual(status(0, { authType: 'oauth-personal', account: 'not an address' }), { login: 'signedIn' });
  assert.deepEqual(status(0, { authType: 'gemini-api-key', account: 'owner@example.test' }), { login: 'signedIn' });
  assert.deepEqual(status(1, { authType: 'none' }), { login: 'signedOut' });
  for (const [exit, value] of [[1, { authType: 'oauth-personal' }], [0, { authType: 'none' }], [0, { authType: 'vertex-ai' }], [0, []], [2, {}]] as const) {
    assert.deepEqual(status(exit, value), { login: 'probeFailed' }, JSON.stringify(value));
  }
  assert.deepEqual(cliLoginDetails('gemini_cli', 0, 'Logged in'), { login: 'probeFailed' });

  const reply = JSON.stringify({ session_id: 'synthetic', response: 'Synthetic summary', stats: { models: {} } }, null, 2);
  assert.equal(checkCliResult('gemini_cli', reply), 'Synthetic summary');
  for (const output of [JSON.stringify({ error: { type: 'Error', message: 'synthetic', code: 41 } }),
    JSON.stringify({ response: 'partial', error: { message: 'synthetic' } }), JSON.stringify({ response: 7 }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Claude-shaped' }), '{broken']) {
    assert.throws(() => checkCliResult('gemini_cli', output), code('cli-invalid-output'), output);
  }

  const relayed: LoginPrompt[] = [];
  const receive = loginOutput('gemini_cli', (prompt) => relayed.push(prompt));
  const authorize = 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A49152%2Foauth2callback' +
    '&access_type=offline&scope=openid&state=synthetic&response_type=code&client_id=synthetic.apps.googleusercontent.com';
  for (const invalid of [authorize.replace('127.0.0.1', 'example.test'), authorize.replace('%3A49152', ''), authorize + '&state=again',
    authorize.replace('&client_id=synthetic.apps.googleusercontent.com', ''), 'http' + authorize.slice(5),
    authorize.replace('oauth2callback', 'oauth2callback%3Fnext%3Dx'), authorize + '#fragment']) {
    receive(1, Buffer.from(invalid + '\n'));
  }
  assert.deepEqual(relayed, []);
  receive(1, Buffer.from('Otherwise navigate to:\n\n' + authorize + '\n'));
  assert.deepEqual(relayed, [{ url: authorize }]);
  // Codex and Claude sign-in pages are not accepted for Gemini, nor Google for the others.
  const others: LoginPrompt[] = [];
  loginOutput('codex_cli', (prompt) => others.push(prompt))(1, Buffer.from(authorize + '\n'));
  loginOutput('gemini_cli', (prompt) => others.push(prompt))(1,
    Buffer.from('https://auth.openai.com/oauth/authorize?response_type=code&state=s&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback\n'));
  assert.deepEqual(others, []);

  const invalid = (input: Record<string, unknown>) => assert.throws(() => helperAuth(input),
    (error) => error instanceof HttpError && error.status === 400 && error.detail.code === 'external-invalid-input');
  invalid({ provider: 'gemini_cli', action: 'cli' });
  invalid({ provider: 'gemini_cli', action: 'device', exchange: randomUUID() });
  invalid({ provider: 'gemini_cli', action: 'key', key: 'short' });
  assert.deepEqual(helperAuth({ provider: 'gemini_cli', action: 'key', key: 'synthetic-gemini-key' }).request,
    { action: 'key', key: 'synthetic-gemini-key' });
  const exchange = randomUUID();
  assert.deepEqual(helperAuth({ provider: 'gemini_cli', action: 'cli', exchange }), { provider: 'gemini_cli', request: { action: 'cli' }, exchange });
});

test('Gemini argument checks use the policy options advertised by the CLI', () => {
  const base = ['--output-format', '--approval-mode', '--skip-trust', '--extensions'];
  for (const [version, listed, flags] of [
    ['0.71.1', ['--policy', '--admin-policy'], ['--policy', '--admin-policy']],
    ['0.60.0', ['--policy'], ['--policy']],
    ['0.59.0', ['--policy-extra', '--exclude-tools  See --policy for newer builds'], []],
  ] as const) {
    const help = [...base, ...listed, '--include-directories', '-h, --help'].map(option => `  ${option}  Option`).join('\n');
    const policy = geminiPolicyFlags(help);
    assert.deepEqual(policy, flags);
    const [options, run] = cliArgumentChecks('gemini_cli', version, undefined, policy);
    // A project turn passes its read-only folders with --include-directories.
    assert.deepEqual(options.listed, [...base, ...(flags.length ? flags : ['--exclude-tools']), '--include-directories']);
    assert.equal(cliArgumentIssue(options, { exit: 0, stdout: help }), undefined);
    assert.deepEqual(run.args.slice(7), [...(flags.length ? flags.flatMap(flag => [flag, 'oep-gemini-policy.toml']) :
      ['--exclude-tools', 'run_shell_command,save_memory,web_fetch']), '--help']);
  }
});

// Classification labels no longer stop work from reaching a helper (DECISIONS 2026-11-30): unclassified and confidential
// sources are sent like public ones. Secrets are still held back, and changed sources are still refused.
test('snapshots pin selected bytes, inherit provenance, ignore classification and release only the confirmed synthetic run', async () => {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(tmpdir(), 'oep-external-')));
  const root = join(folder, 'web');
  const project = join(folder, 'public-example');
  const workspace = join(root, 'session');
  mkdirSync(join(workspace, 'attachments'), { recursive: true });
  mkdirSync(project);
  const store = new WebStore(join(root, 'web.sqlite'));
  const knowledge = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const dispatcher = new Dispatcher(store.workItems);
  try {
    const session = { project: 'default' as const, id: randomUUID(), upstreamID: 'synthetic-parent', createdAt: Date.now(),
      agent: 'inspector' as const, alias: 'synthetic' };
    store.createSession(session);
    const attachmentService = new AttachmentService(store);
    const sources = new ExternalSources(store, { attachments: attachmentService, workspace: () => workspace }, root, knowledge);
    const sent: Snapshot[] = [];
    const delegations = new ExternalDelegations(store, dispatcher, sources, () => {}, { synthetic: (snapshot) => { sent.push(snapshot); } });
    const ledger = store.external;
    ledger.ensureTarget(provider);
    ledger.saveSettings({ ...ledger.settings(provider), enabled: true });
    ledger.classifyWorkspace(specialistId, 'public');
    ledger.classifyWorkspace('legacy-default', 'public');
    store.addProjectFolder('default', project);
    const taskText = 'Synthetic owner task';
    const task = sources.register(session, { kind: 'owner_text', text: taskText });
    const mark = (id: string) => sources.classify(session, id, sources.inspect(session, id).sha256, 'public');
    const prepare = (inputs: string[] = [], runId = randomUUID()) => sources.create(session, runId, provider, task, inputs);
    assert.equal(prepare().manifest.task.sha256, sha256(taskText));
    mark(task);
    const fileBytes = Buffer.from('Synthetic example before editing');
    const path = join(project, 'example.txt');
    writeFileSync(path, fileBytes);
    const file = sources.register(session, { kind: 'workspace', folder: sha256(project), path: 'example.txt' });
    assert.equal(prepare([file]).manifest.inputs[0].sha256, sha256(fileBytes));
    mark(file);
    assert.throws(() => prepare([randomUUID()]), code('provenance-missing'));
    assert.throws(() => sources.register(session, { kind: 'derived', text: 'Unknown source', sources: [randomUUID()] }),
      code('provenance-missing'));
    const bytes = Buffer.from('Synthetic attachment material');
    const uploaded = await attachmentService.upload(session.id, workspace, 'source.txt', 'text/plain', bytes.length, async () => bytes);
    const attachment = ledger.attachmentSource(session.id, uploaded.id)!;
    assert.equal(prepare([attachment]).manifest.inputs.length, 1);
    mark(attachment);
    const derived = sources.register(session, { kind: 'derived', text: 'Derived synthetic text', sources: [file, attachment] });
    mark(derived);
    assert.equal(sources.inspect(session, derived).classification, 'public');
    const second = await attachmentService.upload(session.id, workspace, 'confidential.txt', 'text/plain', bytes.length, async () => bytes);
    const confidential = ledger.attachmentSource(session.id, second.id)!;
    sources.classify(session, confidential, second.sha256, 'confidential');
    assert.equal(prepare([confidential]).manifest.inputs[0].sha256, sha256(bytes));
    const restricted = sources.register(session, { kind: 'derived', text: 'Derived from confidential', sources: [derived, confidential] });
    assert.equal(sources.inspect(session, restricted).classification, 'confidential');
    assert.equal(prepare([restricted]).manifest.inputs.length, 1);
    mark(confidential);
    assert.equal(sources.inspect(session, confidential).classification, 'public');
    // Keys and credentials are never sent.
    assert.throws(() => sources.register(session, { kind: 'derived', text: 'key sk-ant-' + 'a'.repeat(30), sources: [file] }), code('secret'));

    const { snapshot: publication } = goldFixture();
    publication.sources.forEach((source) => { source.sha256 = sha256(source.id); });
    knowledge.import(publication, Buffer.from(canonical(publication)), true);
    const vault = publication.vault.id;
    const revision = publication.publication.revision;
    store.updateAgent('main', store.agents().find(({ id }) => id === 'main')!.revision, { knowledgeReads: [vault] }, 'available');
    const passage = publication.passages[0];
    const citation = sources.register(session, { kind: 'citation', vault, revision, passage: passage.id, sha256: passage.sha256 });
    assert.equal(knowledge.classifyVault(vault, revision, 'public'), 'saved');
    mark(citation);
    store.saveKnowledgeSettings('', false);
    assert.throws(() => prepare([citation]), code('provenance-missing'));
    store.saveKnowledgeSettings('', true);

    const snapshot = prepare([file, attachment, derived, citation]);
    assert.equal(snapshot.manifest.inputs[0].sha256, sha256(fileBytes));
    assert.deepEqual(snapshot.manifest.inputs[2].parents.map(({ sourceId }) => sourceId), [file, attachment]);
    assert.deepEqual(Buffer.from(snapshot.content),
      Buffer.concat([Buffer.from(taskText), fileBytes, bytes, Buffer.from('Derived synthetic text'), Buffer.from(passage.text)]));
    const admit = (value = snapshot, target: string = specialistId) => delegations.admit(session, value.parentRunId,
      { specialistId: target, publicInputId: value.id, requestKey: randomUUID() });
    assert.throws(() => admit(snapshot, helpers.claude_code.id), code('provenance-missing'));
    // The owner's request starts the delegation: it is queued at once, with no per-run confirmation (DECISIONS 2026-11-30,
    // 1.0.23 gates). A repeated request returns the same delegation.
    const queued = admit();
    assert.equal(queued.status, 'queued');
    const id = queued.delegationId;
    assert.equal(admit().delegationId, id);
    assert.equal(ledger.confirmation(id)?.decision, 'owner_selection');
    const details = delegations.ownerDetails(id)!;
    const binding = (value: typeof details) => ({ provider: value.provider, parentRunId: value.parentRunId,
      challenge: value.challenge, digest: value.digest, settingsRevision: value.settingsRevision });
    assert.throws(() => delegations.confirm(id, binding(details)), code('confirmation-replayed'));
    const beforeChange = prepare([file]);
    writeFileSync(path, 'Synthetic changed file');
    // A selected file that changed after it was selected is still refused, at admission and when the helper starts.
    assert.throws(() => admit(beforeChange), code('changed'));
    assert.throws(() => prepare([derived]), code('changed'));
    const original = await attachmentService.upload(session.id, workspace, 'altered.txt', 'text/plain', bytes.length, async () => bytes);
    const altered = ledger.attachmentSource(session.id, original.id)!;
    mark(altered);
    writeFileSync(join(workspace, 'attachments', original.id + '.source'), 'Synthetic changed attachment');
    assert.throws(() => prepare([altered]), code('changed'));
    assert.equal(sent.length, 0);
    mark(file);
    assert.throws(() => mark(derived), code('changed'));
    const replacement = prepare([file, attachment, citation]);
    const accepted = admit(replacement).delegationId;
    await dispatcher.start();
    await dispatcher.wait(store.delegations.get(id)!.workId);
    await dispatcher.wait(store.delegations.get(accepted)!.workId);
    // The first delegation selected the file before it changed, so it never reaches the helper.
    assert.notEqual(store.delegations.get(id)?.status, 'succeeded');
    assert.deepEqual(sent.map(({ digest }) => digest), [replacement.digest]);
    assert.equal(store.delegations.get(accepted)?.status, 'succeeded');
    const beforeSettings = prepare();
    store.external.saveSettings({ ...store.external.settings(provider), timeoutSeconds: 60 });
    assert.throws(() => admit(beforeSettings), code('settings-changed'));
  } finally {
    await dispatcher.close();
    knowledge.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('helper checks run one at a time and a start checks every helper', async () => {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(tmpdir(), 'oep-helper-checks-')));
  const root = join(folder, 'web');
  mkdirSync(root);
  const store = new WebStore(join(root, 'web.sqlite'));
  const dispatchers = [new Dispatcher(store.workItems), new Dispatcher(store.workItems)];
  try {
    const sources = new ExternalSources(store, { attachments: new AttachmentService(store), workspace: () => root }, root);
    let active = 0;
    let most = 0;
    const seen: string[] = [];
    // Checks start the helper CLIs one at a time; overlapping requests are counted.
    const launcher: ExternalLauncher = {
      async connect(name, signal) {
        most = Math.max(most, ++active);
        seen.push(name);
        await delay(30);
        active--;
        signal.throwIfAborted();
        return { installation: 'missing' };
      },
    };
    const executor = new ExternalExecutor(root, launcher);
    const providers = ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli', 'antigravity_cli', 'copilot_cli'] as const;
    const manual = new ExternalDelegations(store, dispatchers[0], sources, () => {}, { executor });
    const statuses = await Promise.all(providers.map((name) => manual.refresh(name)));
    assert.equal(most, 1);
    assert.deepEqual(seen, providers);
    for (const status of statuses) assert.deepEqual(status, { installation: 'missing', login: 'unknown' });
    // Without the start option nothing is checked by itself.
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
    manual.checkAll();
    assert.equal(manual.checking('codex_cli'), false);
    await manual.close();
    assert.deepEqual(seen, providers);
    seen.splice(0);
    const started = new ExternalDelegations(store, dispatchers[1], sources, () => {}, { executor, checkOnStart: true });
    // A start checks the helpers that are turned off too, so Settings never shows one as unchecked.
    started.checkAll();
    assert.equal(started.checking('gemini_cli'), true);
    await started.refresh('cursor_agent');
    assert.deepEqual(seen, [...providers, 'cursor_agent']);
    for (const name of providers) assert.equal(started.checking(name), false);
    assert.equal(most, 1);
    await started.close();
    await started.refresh('claude_code');
    assert.deepEqual(seen, [...providers, 'cursor_agent']);
  } finally {
    for (const dispatcher of dispatchers) await dispatcher.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
