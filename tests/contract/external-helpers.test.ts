import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { helperAuth, helperSettings } from '../../apps/adapter/src/http/external-helpers.ts';
import { checkCliResult, cliArgs, cliAuthArgs, cliLoginDetails, cliVersion, helperEnvironment } from '../../apps/adapter/src/runs/external-cli.ts';
import { loginOutput, type LoginPrompt } from '../../apps/adapter/src/runs/external-login.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { ExternalDelegations } from '../../apps/adapter/src/runs/external-delegations.ts';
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

test('external helpers default off and Claude requires persisted owner terms confirmation', () => {
  const folder = mkdtempSync(join(tmpdir(), 'oep-helper-settings-'));
  const path = join(folder, 'web.sqlite');
  let store = new WebStore(path);
  try {
    const codex = store.external.settings(provider);
    const claude = store.external.settings('claude_code');
    assert.equal(codex.enabled, false);
    assert.equal(claude.enabled, false);
    assert.equal(codex.confirmEachRun, false);
    assert.equal(claude.confirmEachRun, false);
    assert.equal(codex.timeoutSeconds, 900);
    assert.equal(claude.timeoutSeconds, 900);
    assert.equal(claude.maxTurns, 40);
    assert.equal(codex.maxTurns, undefined);
    // Strict mode is gone; only its last revision is kept to identify older snapshots.
    assert.deepEqual(store.external.policy(), { revision: 0 });
    assert.throws(() => store.external.saveSettings({ ...claude, enabled: true }), code('terms-required'));
    const saved = store.external.saveSettings({ ...codex, enabled: true, confirmEachRun: true, timeoutSeconds: 1800 });
    store.external.saveSettings({ ...claude, enabled: true, termsConfirmed: true, timeoutSeconds: 15, maxTurns: 100 });
    assert.throws(() => store.external.saveSettings({ ...codex, enabled: false }), code('settings-changed'));
    store.close();
    store = new WebStore(path);
    assert.deepEqual(store.external.settings(provider), saved);
    assert.equal(store.external.settings('claude_code').termsConfirmed, true);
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
    const updated = store.external.saveSettings(helperSettings({ ...legacy, confirmEachRun: true }).settings);
    assert.equal(updated.timeoutSeconds, timeoutSeconds);
    assert.equal(updated.maxTurns, maxTurns);
    assert.throws(() => store.external.saveSettings(legacy), code('settings-changed'));
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('helper settings accept bounded integer limits and reject an unsupported turn limit', () => {
  const input = { provider: 'claude_code', enabled: false, confirmEachRun: false, termsConfirmed: false, revision: 1 };
  assert.equal(helperSettings({ ...input, timeoutSeconds: 15, maxTurns: 1 }).settings.maxTurns, 1);
  assert.equal(helperSettings({ ...input, timeoutSeconds: 1800, maxTurns: 100 }).settings.timeoutSeconds, 1800);
  for (const values of [{ timeoutSeconds: 14 }, { timeoutSeconds: 1801 }, { timeoutSeconds: 20.5 },
    { maxTurns: 0 }, { maxTurns: 101 }, { maxTurns: '40' }, { provider: 'codex_cli', maxTurns: 40 },
    { provider: 'cursor_agent', maxTurns: 40 }, { provider: 'gemini_cli', maxTurns: 40 }, { provider: 'gemini_cli', termsConfirmed: true }]) {
    assert.throws(() => helperSettings({ ...input, ...values }),
      (error) => error instanceof HttpError && error.status === 400 && error.detail.code === 'external-invalid-input');
  }
});

test('Gemini CLI runs headless with excluded tools and parses only its own sign-in and result protocol', () => {
  assert.deepEqual(cliArgs('gemini_cli', 'version'), ['--version']);
  assert.deepEqual(cliArgs('gemini_cli', 'login'), []);
  assert.deepEqual(cliArgs('gemini_cli', 'run', 40), ['--output-format', 'json', '--approval-mode', 'auto_edit', '--skip-trust',
    '--extensions', 'none', '--exclude-tools', 'run_shell_command,web_fetch,google_web_search,save_memory']);
  assert.deepEqual(cliAuthArgs('gemini_cli', 'cli'), ['--list-models', '--output-format', 'json']);
  for (const action of ['key', 'logout', 'device'] as const) assert.deepEqual(cliAuthArgs('gemini_cli', action), []);
  // Helpers run with the owner's own environment, as in a terminal, minus OEP's own variables.
  const owner = { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32', OEP_LITELLM_KEY: 'synthetic-service-key',
    oep_data_dir: 'C:\\OEP', OPENCODE_CONFIG: 'synthetic', NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1', NODE_TEST_CONTEXT: 'child-v8' };
  const run = helperEnvironment('gemini_cli', owner, 'run');
  assert.deepEqual(run, { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32', NO_BROWSER: 'true', GOOGLE_GENAI_USE_GCA: 'true' });
  assert.deepEqual(helperEnvironment('gemini_cli', owner, 'login'), { USERPROFILE: 'C:\\Users\\owner', PATH: 'C:\\Windows\\System32',
    GOOGLE_GENAI_USE_GCA: 'true' });
  assert.equal(helperEnvironment('gemini_cli', { ...owner, GEMINI_API_KEY: 'synthetic' }, 'run').GOOGLE_GENAI_USE_GCA, undefined);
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
    ledger.saveSettings({ ...ledger.settings(provider), enabled: true, confirmEachRun: true });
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
    // A label itself still cannot be lowered from confidential; it just no longer blocks the helper.
    assert.throws(() => mark(confidential), code('confidential'));
    const restricted = sources.register(session, { kind: 'derived', text: 'Derived from confidential', sources: [derived, confidential] });
    assert.equal(sources.inspect(session, restricted).classification, 'confidential');
    assert.equal(prepare([restricted]).manifest.inputs.length, 1);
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
    ledger.approveVault(vault, revision, knowledge.vaultClassification(vault)!.revision);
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
    const waiting = admit();
    assert.equal(waiting.status, 'awaiting_confirmation');
    const id = waiting.delegationId;
    assert.equal(admit().delegationId, id);
    const { challenge, digest, settingsRevision, parentRunId } = delegations.ownerDetails(id)!;
    const confirmation = { provider, challenge, digest, settingsRevision, parentRunId };
    for (const overrides of [{ provider: 'claude_code' }, { digest: sha256('wrong') }, { settingsRevision: 1 }, { parentRunId: randomUUID() },
      { challenge: randomUUID() }]) {
      assert.throws(() => delegations.confirm(id, { ...confirmation, ...overrides }), code('confirmation-invalid'));
    }
    const expires = ledger.confirmation(id)!.expiresAt;
    assert.throws(() => delegations.confirm(id, confirmation, expires), code('confirmation-expired'));
    assert.equal(store.workItems.claim(() => true), undefined);
    const beforeChange = prepare([file]);
    const changeId = admit(beforeChange).delegationId;
    const changeDetails = delegations.ownerDetails(changeId)!;
    writeFileSync(path, 'Synthetic changed file');
    const binding = (value: typeof changeDetails) => ({ provider: value.provider, parentRunId: value.parentRunId,
      challenge: value.challenge, digest: value.digest, settingsRevision: value.settingsRevision });
    assert.throws(() => delegations.confirm(changeId, binding(changeDetails)), code('changed'));
    assert.throws(() => delegations.confirm(id, confirmation), code('changed'));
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
    const approved = binding(delegations.ownerDetails(accepted)!);
    await dispatcher.start();
    assert.equal(sent.length, 0);
    assert.deepEqual(delegations.confirm(accepted, approved), { status: 'queued' });
    assert.throws(() => delegations.confirm(accepted, approved), code('confirmation-replayed'));
    await dispatcher.wait(store.delegations.get(accepted)!.workId);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].digest, replacement.digest);
    assert.equal(store.delegations.get(accepted)?.status, 'succeeded');
    const revisionChange = admit(prepare()).delegationId;
    const beforeSettings = binding(delegations.ownerDetails(revisionChange)!);
    store.external.saveSettings({ ...store.external.settings(provider), confirmEachRun: false });
    assert.throws(() => delegations.confirm(revisionChange, beforeSettings), code('settings-changed'));
    const withoutDialog = admit(prepare());
    assert.equal(withoutDialog.status, 'queued');
    assert.equal(ledger.confirmation(withoutDialog.delegationId)?.decision, 'owner_selection');
  } finally {
    await dispatcher.close();
    knowledge.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('helper checks run one at a time and a start checks only the enabled helpers', async () => {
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
    const providers = ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'] as const;
    const manual = new ExternalDelegations(store, dispatchers[0], sources, () => {}, { executor });
    const statuses = await Promise.all(providers.map((name) => manual.refresh(name)));
    assert.equal(most, 1);
    assert.deepEqual(seen, providers);
    for (const status of statuses) assert.deepEqual(status, { installation: 'missing', login: 'unknown' });
    // Without the start option nothing is checked by itself.
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
    manual.checkEnabled();
    await manual.close();
    assert.deepEqual(seen, providers);
    seen.splice(0);
    const started = new ExternalDelegations(store, dispatchers[1], sources, () => {}, { executor, checkOnStart: true });
    started.checkEnabled();
    await started.refresh('cursor_agent');
    assert.deepEqual(seen, ['codex_cli', 'cursor_agent']);
    assert.equal(most, 1);
    await started.close();
    await started.refresh('claude_code');
    assert.deepEqual(seen, ['codex_cli', 'cursor_agent']);
  } finally {
    for (const dispatcher of dispatchers) await dispatcher.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
