import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { DelegationService } from '../../apps/adapter/src/runs/delegation.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { ExternalDelegations } from '../../apps/adapter/src/runs/external-delegations.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { verifiedExternalOutput } from '../../apps/adapter/src/runs/external-copy.ts';
import { helpers, type Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { ExternalSources } from '../../apps/adapter/src/runs/external-sources.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { restrictedJobFixture } from '../fixtures/external-helpers/isolation.ts';
import { memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { externalTurnSnapshot } from '../../apps/adapter/src/runs/external-turn.ts';
import { LocalReferences } from '../../apps/adapter/src/runs/local-references.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

async function assertDirectPolicy(provider: Provider) {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR!, 'direct-helper-')));
  const directory = join(folder, 'session');
  mkdirSync(join(directory, 'attachments'), { recursive: true });
  const store = new WebStore(join(folder, 'web.sqlite'));
  try {
    store.external.ensureTarget(provider);
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true, confirmEachRun: true });
    store.updateAgent('main', store.agents().find(({ id }) => id === 'main')!.revision, { modelSource: provider }, 'available');
    store.external.classifyWorkspace(helpers[provider].id, 'public');
    store.external.classifyWorkspace('legacy-default', 'public');
    const session = { project: 'default' as const, id: randomUUID(), upstreamID: 'synthetic', createdAt: Date.now(),
      agent: 'inspector' as const, alias: 'synthetic' };
    store.createSession(session);
    const attachments = new AttachmentService(store);
    const sources = new ExternalSources(store, { attachments, workspace: () => directory }, folder);
    const data = Buffer.from('Synthetic attachment');
    const file = await attachments.upload(session.id, directory, 'notes.txt', 'text/plain', data.length, async () => data);
    const secret = await attachments.upload(session.id, directory, 'restricted.txt', 'text/plain', data.length, async () => data);
    sources.classify(session, store.external.attachmentSource(session.id, secret.id)!, secret.sha256, 'confidential');
    const input = { id: randomUUID(), text: 'Synthetic message', attachments: [file.id], workbook: false };
    const capture = () => externalTurnSnapshot(store, store, session, provider, input, undefined, attachments, directory, AbortSignal.timeout(30_000));
    assert.equal((await capture()).manifest.inputs[0].sha256, file.sha256);
    input.attachments = [secret.id];
    await assert.rejects(capture, { code: 'external-confidential', item: 'restricted.txt' });
    input.attachments = [file.id];
    store.external.savePolicy(true, store.external.policy().revision);
    await assert.rejects(capture, { code: 'external-unclassified', item: 'notes.txt' });
    store.external.savePolicy(false, store.external.policy().revision);
    const confirmed = await capture();
    const helper = memoryHelper(folder, () => writeFileSync(join(directory, 'attachments', file.id + '.source'), 'Synthetic mutation'));
    await assert.rejects(helper.executor.execute(confirmed, input.id, { timeoutMs: 900_000 }, new AbortController().signal, () => {},
      async () => { await capture(); }, () => {}, capture), { code: 'external-changed', item: 'notes.txt' });
    assert.equal(helper.launched.length, 0);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

test('Codex direct input policy names blocked attachments and rejects changes at release', () => assertDirectPolicy('codex_cli'));
test('Cursor direct input policy names blocked attachments and rejects changes at release', () => assertDirectPolicy('cursor_agent'));
test('Gemini direct input policy names blocked attachments and rejects changes at release', () => assertDirectPolicy('gemini_cli'));

test('the adapter answers health requests during confirmed external project work', { timeout: 120_000 }, async (t) => {
  const root = dataDirectory();
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-responsive-project-'));
  const launch = join(root, 'launch');
  const profile = join(root, 'profile');
  mkdirSync(launch);
  mkdirSync(profile);
  writeFileSync(join(project, 'example.txt'), 'Synthetic project input');
  const runtime = await startRuntime(launch, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-project',
    aliases: ['synthetic-project'], isolatedJob: true, fetch: async () => Response.json({ data: [] }) }, profile);
  let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
  try {
    adapter = await startAdapter(root, runtime, () => {}, true, undefined, undefined, {
      executor: memoryHelper(root).executor,
      intakeFixture: () => ({ installation: 'detected', isolation: 'verified', login: 'signedIn', version: '1.2.3' }),
    });
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      assert.equal(response.status, status);
      return response.json();
    };
    const settingsRoute = '/api/settings/external-helpers';
    const settings = await json(await api.get(settingsRoute));
    const { provider, revision, timeoutSeconds, limitFields } = settings[0];
    assert.equal(timeoutSeconds, 900);
    assert.deepEqual(limitFields.timeoutSeconds, { min: 15, max: 1800, initial: 900 });
    assert.deepEqual(settings.find(({ provider }: { provider: string }) => provider === 'claude_code').limitFields.maxTurns,
      { min: 1, max: 100, initial: 40 });
    const update = { provider, revision, enabled: true, termsConfirmed: false, warningAccepted: true, confirmEachRun: false };
    await json(await api.post(settingsRoute, { ...update, timeoutSeconds: 1801 }), 400);
    const saved = await json(await api.post(settingsRoute, { ...update, timeoutSeconds: 1200 }));
    assert.equal(saved[0].timeoutSeconds, 1200);
    assert.equal(saved.find(({ provider }: { provider: string }) => provider === 'cursor_agent').timeoutSeconds, 900);
    const geminiSetting = saved.find(({ provider }: { provider: string }) => provider === 'gemini_cli');
    assert.deepEqual([geminiSetting.timeoutSeconds, geminiSetting.maxTurns, geminiSetting.limitFields.maxTurns], [900, undefined, undefined]);
    const { revision: choices } = await json(await api.get('/api/agents'));
    const { agent } = await json(await api.post('/api/agents', { revision: choices, name: 'Synthetic responsive Project',
      modelSource: provider, projectFolder: { path: project, confirm: true } }), 201);
    using grants = new DatabaseSync(join(root, 'web.sqlite'));
    const grant = grants.prepare('SELECT helper_sid, helper_access FROM assistant_project_grants').get()!;
    grants.prepare("UPDATE assistant_project_grants SET helper_sid='S-1-5-21-1234-5678-9012-3456', helper_access='read'").run();
    const blocked = await json(await api.post(settingsRoute + '/recheck', { provider }));
    assert.equal(blocked.isolation, 'unavailable');
    assert.equal(blocked.projectAccessReview, true);
    const refusal = await json(await api.post(settingsRoute + '/auth', { provider, action: 'logout' }), 409);
    assert.equal(refusal.errorDetail.code, 'external-project-access-review');
    grants.prepare('UPDATE assistant_project_grants SET helper_sid=?, helper_access=?').run(grant.helper_sid, grant.helper_access);
    const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
    const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
    const { id } = await json(await api.post(sessions, {}), 201);
    const route = sessions + '/' + id;
    const input = { id: randomUUID(), text: 'Synthetic project review', attachments: [], workbook: false, projectFiles: ['example.txt'] };
    const { errorDetail } = await json(await api.post(route + '/turns', input), 409);
    assert.equal(errorDetail.code, 'external-confirm-turn');
    const probe = () => new Promise<number>((resolve, reject) => {
      get(api.origin, { agent: false, signal: AbortSignal.timeout(15_000) }, response => {
        response.resume();
        response.once('error', reject);
        response.once('end', () => resolve(response.statusCode!));
      }).once('error', reject);
    });
    assert.equal(await probe(), 200);
    using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const read = ledger.prepare('SELECT record FROM runs WHERE id=?');

    let finished = false;
    const started = performance.now();
    const turn = (async () => {
      await json(await api.post(route + '/turns', { ...input, externalConfirmation: errorDetail.params.digest }), 202);
      return await until(async () => {
        const record = read.get(input.id)?.record;
        const run = typeof record === 'string' && JSON.parse(record);
        if (run && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
      }, 40_000);
    })().finally(() => { finished = true; });
    const probes = async () => {
      const timings: number[] = [];
      while (!finished) {
        const due = performance.now() + 25;
        await delay(25);
        const status = await probe();
        timings.push(performance.now() - due);
        assert.equal(status, 200);
      }
      return timings;
    };
    const [run, timings] = await Promise.all([turn, probes()]);
    assert.equal(run.state, 'verified', JSON.stringify(run.external?.issue));
    const slowest = Math.max(...timings);
    t.diagnostic(`${timings.length} health probes, slowest ${slowest.toFixed(1)} ms during a ${(performance.now() - started).toFixed(0)} ms turn`);
    assert.ok(timings.length > 1, 'health requests must overlap the turn');
    assert.ok(slowest < 500, `health request took ${slowest.toFixed(1)} ms`);
    assert.equal((await json(await api.get('/api/agents/' + agent.id + '/project-changes/' + input.id))).state, 'pending');
  } finally {
    await adapter?.close();
    await runtime.stop();
    rmSync(project, { recursive: true, force: true });
  }
});

test('external helpers stage only selected pinned references and fail closed on classification changes', async (t) => {
  const root = canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR!, 'reference-helper-')));
  const files = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-external-references-'));
  const directory = join(files, 'selected');
  mkdirSync(directory);
  const sample = join(directory, 'sample.txt');
  writeFileSync(sample, 'Synthetic selected content');
  writeFileSync(join(directory, '.env'), 'Synthetic disallowed control file');
  writeFileSync(join(files, 'unselected.txt'), 'Synthetic non-selected sibling');
  const store = new WebStore(join(root, 'web.sqlite'));
  t.after(() => {
    store.close();
    rmSync(files, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  const provider = 'codex_cli';
  store.external.ensureTarget(provider);
  store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
  store.updateAgent('main', store.agents().find(({ id }) => id === 'main')!.revision, { modelSource: provider }, 'available');
  const session = { project: 'default' as const, id: randomUUID(), upstreamID: 'synthetic', createdAt: Date.now(),
    agent: 'inspector' as const, alias: 'synthetic' };
  store.createSession(session);
  const references = new LocalReferences(store.references!, root);
  const [folder, file] = await references.attach(session.id, [directory, sample], () => true);
  const input = { id: randomUUID(), text: 'Synthetic question', attachments: [folder.id], workbook: false };
  const snapshot = () => externalTurnSnapshot(store, store, session, provider, input, undefined,
    new AttachmentService(store), root, AbortSignal.timeout(30_000), references);
  const approved = await snapshot();
  assert.deepEqual(approved.manifest.inputs.map(({ displayName }) => displayName), ['selected/sample.txt']);
  assert.equal(approved.manifest.inputs[0].sha256, sha256('Synthetic selected content'));
  const helper = memoryHelper(root);
  const result = await helper.executor.execute(approved, input.id, { timeoutMs: 900_000 }, new AbortController().signal,
    () => {}, () => {}, () => {}, () => {});
  const staged = join(result.copyDirectory, 'work', 'oep-inputs');
  assert.deepEqual(readdirSync(staged), [approved.manifest.inputs[0].name]);
  assert.equal(readFileSync(join(staged, approved.manifest.inputs[0].name), 'utf8'), 'Synthetic selected content');
  assert.ok(!helper.launched[0].includes(files));

  store.external.classifyWorkspace(helpers[provider].id, 'public');
  store.external.classifyWorkspace('legacy-default', 'public');
  store.external.savePolicy(true, store.external.policy().revision);
  await assert.rejects(snapshot, { code: 'external-unclassified', item: 'selected' });
  references.classify(session.id, folder, 'public');
  assert.equal((await snapshot()).manifest.inputs.length, 1);
  input.id = randomUUID();
  const beforeRelease = await snapshot();
  const blocked = memoryHelper(root, () => references.classify(session.id, file, 'confidential'));
  await assert.rejects(blocked.executor.execute(beforeRelease, input.id, { timeoutMs: 900_000 }, new AbortController().signal, () => {},
    async () => { await snapshot(); }, () => {}, () => {}), { code: 'external-confidential', item: 'selected' });
  assert.equal(blocked.launched.length, 0);
  assert.equal(existsSync(join(root, 'agents', helpers[provider].id, 'external', input.id)), false);
  input.attachments = [file.id];
  await assert.rejects(snapshot, { code: 'external-confidential', item: 'sample.txt' });
});

test('external CLI jobs use synthetic Windows restricted tokens and settle the delegation lease', { timeout: 240_000 }, async (t) => {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR!, 'helper-suite-')));
  const root = join(folder, 'web');
  const project = join(folder, 'project');
  const workspace = join(root, 'session');
  mkdirSync(join(workspace, 'attachments'), { recursive: true });
  mkdirSync(join(project, 'folder'), { recursive: true });
  const store = new WebStore(join(root, 'web.sqlite'));
  const dispatcher = new Dispatcher(store.workItems);
  const attachmentService = new AttachmentService(store);
  const sources = new ExternalSources(store, { attachments: attachmentService, workspace: () => workspace }, root);
  const original = 'Synthetic original\n';
  const path = join(project, 'folder', 'Example.txt');
  writeFileSync(path, original);
  const session = { project: 'default' as const, id: randomUUID(), upstreamID: 'synthetic-parent', createdAt: Date.now(),
    agent: 'inspector' as const, alias: 'synthetic' };
  const syntheticVariables = ['OEP_GATEWAY_KEY', 'OEP_TELEGRAM_TEST_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CURSOR_API_KEY', 'GEMINI_API_KEY',
    'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_GCA', 'NODE_OPTIONS'];
  const saved = syntheticVariables.map((variable) => process.env[variable]);
  for (const variable of syntheticVariables) process.env[variable] = 'synthetic-environment-canary';
  try {
    const fake = restrictedJobFixture(folder);
    const executor = new ExternalExecutor(root, fake.isolation);
    const delegations = new DelegationService(store, root, dispatcher);
    const external = new ExternalDelegations(store, dispatcher, sources, () => {}, { executor },
      (id, directory, digest) => delegations.exportExternalChanges(id, directory, digest));
    delegations.registerExternal(external);
    store.createSession(session);
    store.external.classifyWorkspace('legacy-default', 'public');
    store.addProjectFolder('default', project);
    const file = sources.register(session, { kind: 'workspace', folder: sha256(project), path: 'folder/Example.txt' });
    const mark = (id: string) => sources.classify(session, id, sources.inspect(session, id).sha256, 'public');
    mark(file);
    const ref = Buffer.from('Synthetic read-only reference');
    const attachment = await attachmentService.upload(session.id, workspace, 'reference.txt', 'text/plain', ref.length, async () => ref);
    const reference = store.external.attachmentSource(session.id, attachment.id)!;
    mark(reference);
    store.delegations.saveBudgets({ ...store.delegations.budgets(), modelRequestsPerDelegation: 2 });
    const intake = (provider: Provider, task: string, inputs = [file, reference]) => {
      const taskId = sources.register(session, { kind: 'owner_text', text: 'Synthetic owner task ' + task });
      mark(taskId);
      const snapshot = sources.create(session, randomUUID(), provider, taskId, inputs);
      const receipt = external.admit(session, snapshot.parentRunId, {
        specialistId: helpers[provider].id, publicInputId: snapshot.id, requestKey: randomUUID(),
      });
      const id = receipt.delegationId;
      const { challenge, digest, settingsRevision, parentRunId } = external.ownerDetails(id)!;
      const { workId } = store.delegations.get(id)!;
      const { runId } = store.workItems.get(workId)!;
      const copy = join(root, 'agents', helpers[provider].id, 'external', runId!);
      return { id, workId, copy, confirm: () => external.confirm(id, { provider, challenge, digest, settingsRevision, parentRunId }) };
    };
    const settle = async ({ id, workId }: ReturnType<typeof intake>) => {
      await dispatcher.wait(workId);
      return store.delegations.inspect(id)!;
    };
    const readDescendants = async (copy: string) => {
      const marker = join(copy, 'work', 'child-ready.txt');
      try {
        const pids = JSON.parse(readFileSync(marker, 'utf8')) as number[];
        if (pids.length === 2 && pids.every((pid) => Number.isSafeInteger(pid) && pid > 0)) return pids;
      } catch { /* Wait for the fake child to complete the marker. */ }
    };

    await t.test('isolation, installation, exact version and login determine readiness', async () => {
      fake.mode('unavailable');
      assert.equal((await external.refresh('codex_cli')).isolation, 'unavailable');
      assert.throws(() => external.requiresReady('codex_cli'), { code: 'external-isolation-unavailable' });
      fake.mode('missing');
      assert.equal((await external.refresh('codex_cli')).installation, 'missing');
      fake.mode('signed-out');
      const status = await external.refresh('claude_code');
      assert.deepEqual(status, { installation: 'detected', isolation: 'verified', version: '1.2.3', pinnedVersion: '1.2.3', login: 'signedOut' },
        fake.failures.at(-1) ?? JSON.stringify(fake.receipts.at(-1)));
      assert.throws(() => external.requiresReady('claude_code'), { code: 'external-cli-login-unavailable' });
      assert.equal((await external.refresh('cursor_agent')).login, 'signedOut');
      assert.throws(() => external.requiresReady('cursor_agent'), { code: 'external-cli-login-unavailable' });
      assert.deepEqual(await external.refresh('gemini_cli'),
        { installation: 'detected', isolation: 'verified', version: '1.2.3', pinnedVersion: '1.2.3', login: 'signedOut' });
      assert.throws(() => external.requiresReady('gemini_cli'), { code: 'external-cli-login-unavailable' });
      fake.mode('normal');
      assert.equal((await external.refresh('gemini_cli')).account, 'synthetic@example.test');
      for (const provider of ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'] as const) {
        assert.equal((await external.refresh(provider)).login, 'signedIn');
        store.external.ensureTarget(provider);
        store.external.classifyWorkspace(helpers[provider].id, 'public');
        if (provider === 'claude_code') {
          assert.throws(() => store.external.saveSettings({ ...store.external.settings(provider), enabled: true }), { code: 'external-terms-required' });
        }
        store.external.saveSettings({ ...store.external.settings(provider), enabled: true, confirmEachRun: true,
          termsConfirmed: provider === 'claude_code', ...(provider === 'claude_code' && { maxTurns: 64 }) });
      }
    });

    await t.test('hash changed after confirmation is rejected before any CLI job is released', async () => {
      const job = intake('codex_cli', 'probe boundaries');
      job.confirm();
      writeFileSync(path, 'Synthetic changed after approval');
      await dispatcher.start();
      const detail = await settle(job);
      assert.equal(detail.receipt.status, 'failed');
      assert.equal(detail.result && detail.result.reasonCode, 'external-changed');
      assert.equal(fake.launches(), 0);
      assert.equal(store.delegations.get(job.id)!.usedRequests, 0);
      assert.equal(existsSync(job.copy), false);
      writeFileSync(path, original);
      mark(file);
    });

    await t.test('all CLIs see scrubbed environments and read-only input, then record verified changes', async () => {
      for (const provider of ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'] as const) {
        const job = intake(provider, 'probe boundaries grandchildren');
        job.confirm();
        const info = await settle(job);
        const receipt = fake.receipts.at(-1);
        assert.equal(info.receipt.status, 'succeeded', JSON.stringify({ result: info.result, exit: receipt?.exit, diagnosis: receipt?.diagnosis }));
        const descendants = JSON.parse(readFileSync(join(job.copy, 'work', 'child-ready.txt'), 'utf8')) as number[];
        assert.equal(descendants.length, 2);
        assert.ok(descendants.every((pid) => fake.receipts.at(-1)?.observed.includes(pid)));
        assert.ok((info.events.find(({ reasonCode }) => reasonCode === 'external-job-stopped')?.metrics?.members ?? 0) >= 3);
        assert.equal(info.events.find(({ reasonCode }) => reasonCode === 'external-job-stopped')?.metrics?.orphans, 0);
        const row = store.delegations.get(job.id)!;
        assert.equal(row.reservedMs, 900_000);
        assert.equal(row.usedRequests, row.reservedRequests);
        assert.equal(row.usedTools, row.reservedTools);
        const manifest = readFileSync(join(job.copy, 'changed-files.json'));
        assert.equal(info.result && info.result.changes?.manifestSha256, sha256(manifest));
        assert.equal(info.result && info.result.changes?.count, 3);
        assert.deepEqual(JSON.parse(manifest.toString()).find(({ path: name }: { path: string }) => name === 'folder/Example.txt'),
          { path: 'folder/Example.txt', before: sha256(original), after: sha256('Synthetic verified modification\r\n') });
        if (provider === 'cursor_agent' || provider === 'gemini_cli') {
          assert.equal(info.result && info.result.summary, 'Synthetic summary');
          const download = info.result && info.result.files?.find(({ name }) => name === 'added.txt');
          assert.ok(download);
          assert.equal(delegations.exportFile(job.id, download.fileId)?.data.toString(), 'Synthetic added file');
        }
        assert.equal(readFileSync(path, 'utf8'), original);
        assert.equal(readFileSync(fake.canary, 'utf8'), 'Synthetic private canary');
        assert.equal(existsSync(join(job.copy, 'scratch')), false);
      }
    });

    await t.test('a synthetic subagent can edit only the staged copy and its output is verified', async () => {
      const job = intake('claude_code', 'subagent edits');
      job.confirm();
      const detail = await settle(job);
      assert.equal(detail.receipt.status, 'succeeded');
      const manifestSha256 = detail.result && detail.result.changes?.manifestSha256;
      assert.ok(manifestSha256);
      const changes = JSON.parse(readFileSync(join(job.copy, 'changed-files.json'), 'utf8')) as { path: string }[];
      const index = changes.findIndex(({ path }) => path === 'subagent.txt');
      assert.equal(verifiedExternalOutput(job.copy, manifestSha256, index)?.data.toString(), 'Synthetic subagent change');
      assert.equal(readFileSync(fake.canary, 'utf8'), 'Synthetic private canary');
      assert.equal(readFileSync(path, 'utf8'), original);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      writeFileSync(join(job.copy, 'work', 'subagent.txt'), 'changed after verification');
      assert.throws(() => verifiedExternalOutput(job.copy, manifestSha256, index), { code: 'external-changed' });
    });

    await t.test('floods, malformed output, nonzero exit and alternate streams publish no changes', async () => {
      for (const [task, reason] of [['output flood', 'external-cli-output-limit'], ['bad output', 'external-cli-invalid-output'],
        ['nonzero', 'external-cli-failed'], ['alternate stream', 'external-copy-unsafe']]) {
        const job = intake('codex_cli', task);
        job.confirm();
        const result = (await settle(job)).result;
        assert.equal(result && result.reasonCode, reason);
        assert.equal(existsSync(job.copy), false);
        assert.equal(fake.receipts.at(-1)?.orphans, 0);
      }
    });

    await t.test('owner cancel and helper deadline kill live synthetic subagents and grandchildren', async () => {
      const cancelled = intake('claude_code', 'grandchildren hang');
      cancelled.confirm();
      const descendants = await until(() => readDescendants(cancelled.copy), 20_000);
      await delegations.cancel(cancelled.id);
      const result = (await settle(cancelled)).result;
      assert.equal(result && result.status, 'cancelled');
      assert.equal(descendants.length, 2);
      assert.ok(descendants.every((pid) => fake.receipts.at(-1)?.observed.includes(pid)));
      assert.ok((fake.receipts.at(-1)?.members ?? 0) >= 3);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(cancelled.copy), false);
      const settings = store.external.settings('codex_cli');
      const shortened = store.external.saveSettings({ ...settings, timeoutSeconds: 15 });
      const stalled = intake('codex_cli', 'grandchildren hang');
      assert.equal(store.delegations.get(stalled.id)!.reservedMs, 15_000);
      stalled.confirm();
      const stalledDescendants = await until(() => readDescendants(stalled.copy), 20_000);
      const timeout = (await settle(stalled)).result;
      assert.equal(timeout && timeout.status, 'timed_out');
      assert.equal(fake.receipts.at(-1)?.exit, null);
      assert.ok(stalledDescendants.every((pid) => fake.receipts.at(-1)?.observed.includes(pid)));
      assert.ok((fake.receipts.at(-1)?.members ?? 0) >= 3);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(stalled.copy), false);
      store.external.saveSettings({ ...shortened, timeoutSeconds: settings.timeoutSeconds });
    });

    for (const helper of ['cursor_agent', 'gemini_cli'] as const) await t.test(`${helpers[helper].name} failures, cancellation and deadline discard changes and stop the Job`, async () => {
      for (const [task, reason] of [['nonzero', 'external-cli-failed'], ['bad output', 'external-cli-invalid-output'],
        ['output flood', 'external-cli-output-limit']]) {
        const job = intake(helper, task);
        job.confirm();
        const result = (await settle(job)).result;
        assert.equal(result && result.reasonCode, reason);
        assert.equal(fake.receipts.at(-1)?.orphans, 0);
        assert.equal(existsSync(job.copy), false);
      }
      const cancelled = intake(helper, 'grandchildren hang');
      cancelled.confirm();
      const descendants = await until(() => readDescendants(cancelled.copy), 20_000);
      await delegations.cancel(cancelled.id);
      const cancelledResult = (await settle(cancelled)).result;
      assert.equal(cancelledResult && cancelledResult.status, 'cancelled');
      assert.ok(descendants.every((pid) => fake.receipts.at(-1)?.observed.includes(pid)));
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(cancelled.copy), false);
      const settings = store.external.settings(helper);
      const shortened = store.external.saveSettings({ ...settings, timeoutSeconds: 15 });
      const stalled = intake(helper, 'hang');
      assert.equal(store.delegations.get(stalled.id)!.reservedMs, 15_000);
      stalled.confirm();
      const stalledResult = (await settle(stalled)).result;
      assert.equal(stalledResult && stalledResult.status, 'timed_out');
      assert.equal(fake.receipts.at(-1)?.exit, null);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(stalled.copy), false);
      store.external.saveSettings({ ...shortened, timeoutSeconds: settings.timeoutSeconds });
    });

    await t.test('zero tool budget and binary tampering block launch', async () => {
      const count = fake.launches();
      const limits = store.turnLimits();
      store.saveTurnLimits({ ...limits, toolCalls: 0 });
      const blocked = intake('codex_cli', 'zero tools');
      blocked.confirm();
      const result = (await settle(blocked)).result;
      assert.equal(result && result.reasonCode, 'external-budget-unavailable');
      assert.equal(fake.launches(), count);
      assert.equal(store.delegations.get(blocked.id)!.usedTools, 0);
      store.saveTurnLimits(limits);
      const originalBinary = readFileSync(fake.script);
      appendFileSync(fake.script, '\n// Synthetic replacement');
      assert.equal((await external.refresh('codex_cli')).installation, 'unsupported');
      assert.equal(fake.launches(), count);
      writeFileSync(fake.script, originalBinary);
    });

    await t.test('supervisor loss closes the Job and retains the unknown lease across restart', async () => {
      const interrupted = intake('claude_code', 'grandchildren hang');
      interrupted.confirm();
      const descendants = await until(() => readDescendants(interrupted.copy), 20_000);
      assert.equal(descendants.length, 2);
      assert.equal(fake.stopSupervisor(), true);
      const first = await settle(interrupted);
      assert.equal(first.receipt.status, 'indeterminate');
      assert.equal(first.result && first.result.reasonCode, 'external-stop-unverified');
      assert.ok(first.events.every(({ reasonCode }) => reasonCode !== 'external-job-stopped'));
      assert.equal(existsSync(join(interrupted.copy, 'changed-files.json')), false);
      const gone = (pid: number) => {
        try { process.kill(pid, 0); return false; }
        catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
      };
      await until(async () => descendants.every(gone) || undefined, 5_000);
      const started = fake.launches();
      const lease = store.workItems.get(interrupted.workId)!.leaseId!;
      assert.ok(lease);
      await dispatcher.close();
      const reopened = new Dispatcher(store.workItems);
      new ExternalDelegations(store, reopened, sources, () => {}, { executor });
      try {
        await reopened.start();
        assert.equal(store.workItems.get(interrupted.workId)?.leaseId, lease);
        assert.equal(await reopened.resolve(interrupted.workId, lease, 'failed'), false);
        assert.equal(fake.launches(), started);
      } finally { await reopened.close(); }
    });
  } finally {
    await dispatcher.close();
    store.close();
    for (const [index, variable] of syntheticVariables.entries()) {
      if (saved[index] === undefined) delete process.env[variable];
      else process.env[variable] = saved[index];
    }
    rmSync(folder, { recursive: true, force: true });
  }
});
