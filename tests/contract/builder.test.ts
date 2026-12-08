import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { readSkillZip, readWorkflow } from '../../apps/adapter/src/runs/capability-library.ts';
import { builderToolNames, pythonTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { Builder, staticPython, workflowFile } from '../../apps/adapter/src/runs/builder/builder.ts';
import { builderTools, buildCheckTool, buildTrialTool, buildWriteTool, invokeBuilderTool, pythonToolDefinition } from '../../apps/adapter/src/runs/builder/build-tools.ts';
import { BuildStore } from '../../apps/adapter/src/runs/builder/build-store.ts';
import { installedSalesScript, salesOrdersTemplate, salesTemplateText } from '../../apps/adapter/src/runs/builder/sales-template.ts';
import { buildPhrases, ownerIntent } from '../../apps/adapter/src/runs/builder/build-phrases.ts';
import { trialFailure } from '../../apps/adapter/src/runs/builder/plan.ts';
import { salesSopMapping } from '../fixtures/workflows/sales-sop.ts';
import { ChatProposals, type StagedDraft } from '../../apps/adapter/src/runs/chat-proposals.ts';
import { checkWorkflow, targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { workflowLimits, WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { salesWorkbookTarget } from '../../apps/adapter/src/runs/workflow-sales-workbook.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { publicRun } from '../../apps/adapter/src/http/chat.ts';
import { stageCodingChange } from '../../apps/adapter/src/runs/workflow-coding.ts';
import { TurnProgress } from '../../apps/adapter/src/telegram/progress.ts';
import type { WorkflowRound } from '../../packages/contracts/src/run.ts';

const owner = { agent: 'main', project: 'default', session: 'session-a' };
const noPrepare = async (): Promise<never> => assert.fail('builder drafts are staged, never prepared by a tool');
const fixed = (value: unknown) => ({ source: 'fixed', value });

function fixture(t: TestContext) {
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'builder-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.capabilityLibrary().seed();
  const workflows = new WorkflowService(store, root, root, { redact: text => text, knowledge: undefined });
  const audit: object[] = [];
  let now = 1_000_000;
  const proposals = new ChatProposals(noPrepare, () => {}, row => audit.push(row), () => now);
  const builds = new BuildStore(root);
  const builder = new Builder({ store: builds, library: () => store.capabilityLibrary(), workflowStore: () => store.workflowStore(),
    workflows, proposals, environment: () => 'unused', workflowsEnabled: () => true, redact: text => text.replaceAll('SECRET-VALUE', '[x]') });
  t.after(async () => {
    await workflows.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  // The paired owner browser that sent the turn; submissions are reviewable only there.
  const context = { owner, pairing: { owner: 'owner', current: () => true }, model: 'synthetic', signal: AbortSignal.timeout(60_000),
    current: () => {} };
  return { root, store, workflows, proposals, builds, builder, audit, context, advance: (ms: number) => { now += ms; } };
}

const workflowDefinition = (identity: string, script?: unknown) => ({
  kind: 'workflow', metadata: { identity, title: 'Synthetic record' }, description: 'Record a synthetic inspection value.',
  parameters: [{ name: 'value', label: 'Value', kind: 'text', required: true }],
  steps: [
    { capability: targets.value, inputs: { value: { source: 'run', path: ['value'] } } },
    { capability: targets.write, inputs: { name: fixed('record.txt'), content: { source: 'step', step_index: 0 } } },
    ...(script ? [{ capability: targets.python, inputs: { request: script } }] : []),
  ],
  outputs: { value: { source: 'step', step_index: 0 } },
});

function chatRoundFixture(store: WebStore, root: string) {
  const id = randomUUID();
  store.create({ id, state: 'accepted', createdAt: Date.now(), workspace: root, mode: 'web', retries: 0, errors: [] });
  store.change(id, 'running');
  const read = (ledger: WebStore) => publicRun(ledger.get(id)).workflowConclusions ?? [];
  return {
    progress: (group: string, round: WorkflowRound) => store.recordWorkflowRound(id, group, round),
    live: () => read(store),
    settle() {
      store.change(id, 'verified', { finishedAt: Date.now() });
      const reopened = new WebStore(join(root, 'web.sqlite'));
      try { return read(reopened); }
      finally { reopened.close(); }
    },
  };
}

test('a Workflow revision shows one conclusion per check and a final conclusion in the reopened chat ledger', async t => {
  const { builder, context, root, store } = fixture(t);
  const turn = chatRoundFixture(store, root);
  const draft = builder.write(context, { kind: 'workflow', name: 'synthetic-revision', path: workflowFile, content: '{}' });
  const invoke = (name: string, args: Record<string, unknown> = {}) => invokeBuilderTool(name, { ...args, build: draft.build }, {
    ...context, readAttachment: () => assert.fail('No attachment needed'), progress: turn.progress,
  }, builder);
  await invoke(buildWriteTool, { path: workflowFile, content: '{ "SYNTHETIC-CONTENT"' });
  await invoke(buildCheckTool);
  assert.deepEqual(turn.live().map(line => line.messages.map(({ code }) => code)),
    [['workflow-round-number', 'workflow-round-check', 'workflow-round-failed', 'workflow-round-json']]);
  await invoke(buildWriteTool, { path: workflowFile, content: JSON.stringify(workflowDefinition(draft.workflowId!)) });
  await invoke(buildCheckTool);
  const live = turn.live();
  assert.equal(live.length, 2);
  const persisted = turn.settle();
  assert.deepEqual(persisted.slice(0, 2), live);
  assert.deepEqual(persisted.slice(0, 2).map(line => line.messages[0].params?.round), [1, 2]);
  assert.equal(persisted[1].messages.at(-1)?.code, 'workflow-round-passed');
  assert.equal(persisted.length, 3);
  assert.equal(persisted[2].final, true);
  assert.equal(persisted[2].messages[0].code, 'workflow-final-checked');
  assert.doesNotMatch(JSON.stringify(persisted), /SYNTHETIC-CONTENT/);
});

for (const repairsPass of [true, false]) {
  test(`coding change rounds ${repairsPass ? 'report a successful repair' : 'report why the repair limit stopped work'}`, async t => {
    const { root, store } = fixture(t);
    const turn = chatRoundFixture(store, root);
    const repository = new Map([
      ['reading.py', Buffer.from('value = 0\n')],
      ['tests/test_reading.py', Buffer.from('import unittest\nfrom reading import value\n\nclass Reading(unittest.TestCase):\n' +
        '    def test_value(self):\n        self.assertEqual(value, 2, "SYNTHETIC-TEST-DETAIL")\n')],
    ]);
    let attempts = 0;
    const execution = stageCodingChange(root, { repository: randomUUID(), requirement: 'Use the expected reading.',
      file: 'reading.py', tests: ['tests/test_reading.py'], max_repairs: 1 }, repository, new AbortController().signal, () => {},
    async () => {
      const round = ++attempts;
      if (round === 2) assert.equal(turn.live().length, 1, 'the failing result is available before the next model call');
      return JSON.stringify({ summary: 'Change the synthetic reading.',
        files: [{ path: 'reading.py', content: `value = ${repairsPass ? round : 1}\n` }] });
    }, undefined, round => turn.progress('coding', round));
    if (repairsPass) assert.equal((await execution).attempts, 2);
    else await assert.rejects(execution, error => error instanceof HttpError && error.detail.code === 'workflow-repairs-exhausted');
    const persisted = turn.settle();
    assert.equal(attempts, 2);
    assert.equal(persisted.length, 3);
    assert.equal(persisted[0].messages.at(-1)?.code, 'workflow-round-selected-test');
    assert.equal(persisted[1].messages.at(-1)?.code, repairsPass ? 'workflow-round-passed' : 'workflow-round-selected-test');
    assert.equal(persisted[2].final, true);
    assert.deepEqual(persisted[2].messages.map(({ code }) => code), repairsPass ? ['workflow-final-tested'] :
      ['workflow-final-stopped', 'workflow-repairs-exhausted', 'workflow-round-selected-test', 'workflow-final-retry-tests']);
    if (!repairsPass) assert.equal(persisted[1].messages[2].code, 'workflow-repairs-exhausted');
    assert.doesNotMatch(JSON.stringify(persisted), /SYNTHETIC-TEST-DETAIL|reading\.py/);
    for (const locale of ['en', 'zh-TW'] as const) {
      let posted = '';
      const progress = new TurnProgress(locale, text => { posted = text; });
      progress.workflow(persisted);
      assert.match(posted, locale === 'en' ? /Round 1.*Selected test 1 failed\nRound 2/ : /第 1 輪.*選定的第 1 項測試未通過\n第 2 輪/);
      assert.match(progress.finish(repairsPass ? 'completed' : 'failed'), locale === 'en' ? /Conclusion/ : /結論/);
    }
  });
}

test('builder tools are proposal-only and never granted to delegated or scheduled turns', () => {
  const names = [...builderTools.map(({ name }) => name), pythonToolDefinition.name];
  assert.deepEqual(names, [...builderToolNames, pythonTool]);
  for (const name of names) assert.doesNotMatch(name, /approve|install|enable|grant|trust|consent/);
  for (const tool of builderTools) {
    for (const property of Object.keys(tool.properties)) assert.doesNotMatch(property, /approve|consent|continuation|grant|trust/);
  }
  const allowed = (scope: Parameters<typeof sessionPermissions>[0]) => sessionPermissions(scope)
    .filter(rule => rule.effect === 'allow').map(rule => rule.action);
  assert.ok(allowed({ origin: 'web', agentID: 'main', builder: true, python: true }).includes('oep_build_submit'));
  assert.ok(allowed({ origin: 'channel', agentID: 'main', builder: true, python: true }).includes(pythonTool));
  // Channel turns have no paired owner browser to bind a submission to, so they get sandbox Python but no builder tools.
  assert.deepEqual(allowed({ origin: 'channel', agentID: 'main', builder: true, python: true })
    .filter(name => (builderToolNames as readonly string[]).includes(name)), []);
  assert.deepEqual(allowed({ origin: 'web', agentID: 'main' }).filter(name => names.includes(name)), []);
  for (const scope of [{ origin: 'delegation' as const, agentID: 'lab' }, { origin: 'schedule' as const, agentID: 'main' },
    { origin: 'delegation' as const, agentID: 'main' }]) {
    assert.deepEqual(allowed({ ...scope, builder: true, python: true }).filter(name => names.includes(name)), [], scope.origin);
  }
});

test('builder consent cards are bound to the draft hash and the pairing, claim once with a fresh continuation and expire', async () => {
  const audit: object[] = [];
  let now = 0;
  let paired = true;
  let draftHash = 'a'.repeat(64);
  const settled: boolean[] = [];
  const proposals = new ChatProposals(noPrepare, () => {}, row => audit.push(row), () => now);
  const conversation = '0a0a0a0a-0000-4000-8000-00000000000a';
  const pairing = { owner: 'owner', conversation, current: () => paired };
  const route = '/api/capabilities/skills/zip';
  const draft = (digest: string): StagedDraft => ({ digest, guard: () => draftHash === digest, settle: applied => settled.push(applied),
    plan: { route, label: 'synthetic-reader', prefill: { folder: 'C:\\private\\path' } } });
  const stage = (digest: string) => {
    draftHash = digest;
    const card = proposals.stage('builder-skill', pairing, draft(digest));
    assert.ok('requestId' in card, JSON.stringify(card));
    return card;
  };
  const stateOf = (id: string, session = conversation) => proposals.state(id, session).state;

  const card = stage('a'.repeat(64));
  assert.equal(card.state, 'review_required');
  assert.ok(!('continuation' in card));
  assert.equal(stage('a'.repeat(64)).requestId, card.requestId, 'the same staged draft hash reuses the request');
  assert.equal(stateOf(card.requestId, 'other-session'), 'request_expired');
  assert.equal(stateOf(card.requestId), 'review_required');
  assert.deepEqual(proposals.cards('another-owner', conversation), [], 'another paired browser does not see the card');
  await assert.rejects(proposals.claim('no-continuation', 'owner', route, {}), /consent_required/);
  assert.throws(() => proposals.review(card.requestId, 'another-owner'), /request_expired/);
  const review = proposals.review(card.requestId, 'owner');
  assert.equal(review.reviewTarget, 'builder-skill');
  await assert.rejects(proposals.claim(review.continuation, 'another-owner', route, {}), /consent_required/);
  await assert.rejects(proposals.claim(review.continuation, 'owner', '/api/plugins/install', {}), /consent_required/);
  const approved = await proposals.claim(review.continuation, 'owner', route, {});
  await assert.rejects(proposals.claim(review.continuation, 'owner', route, {}), /consent_required/, 'a replay fails');
  approved.finish(true);
  assert.equal(stateOf(card.requestId), 'applied');
  assert.deepEqual(settled, [true]);

  // Approval is bound to the draft hash: an edit after submission ends the request at review or at claim.
  const edited = stage('b'.repeat(64));
  draftHash = 'c'.repeat(64);
  assert.throws(() => proposals.review(edited.requestId, 'owner'), /target_changed/);
  assert.equal(stateOf(edited.requestId), 'failed');
  const late = stage('d'.repeat(64));
  const lateReview = proposals.review(late.requestId, 'owner');
  draftHash = 'e'.repeat(64);
  await assert.rejects(proposals.claim(lateReview.continuation, 'owner', route, {}), /target_changed/);
  assert.equal(stateOf(late.requestId), 'failed');

  // 15 minutes, owner decline, unpairing and a turn without a current pairing.
  const expiring = stage('f'.repeat(64));
  now += 15 * 60_000;
  assert.equal(stateOf(expiring.requestId), 'request_expired');
  assert.throws(() => proposals.review(expiring.requestId, 'owner'), /request_expired/);
  const declined = stage('1'.repeat(64));
  await proposals.decline(declined.requestId, 'owner', proposals.review(declined.requestId, 'owner').continuation);
  assert.equal(stateOf(declined.requestId), 'owner_cancelled');
  assert.deepEqual(settled, [true, false]);
  const unpaired = stage('2'.repeat(64));
  paired = false;
  assert.equal(stateOf(unpaired.requestId), 'request_expired');
  assert.deepEqual(proposals.stage('builder-skill', pairing, draft('3'.repeat(64))), { state: 'error', code: 'owner_ui_required' });
  paired = true;

  // A restart keeps terminal receipts readable and ends every outstanding request.
  const pending = stage('4'.repeat(64));
  const restarted = new ChatProposals(noPrepare, () => {}, () => {}, () => now);
  restarted.recover(audit.map(row => JSON.stringify(row)));
  assert.equal(restarted.state(card.requestId, conversation).state, 'applied');
  assert.equal(restarted.state(pending.requestId, conversation).state, 'request_expired');
  assert.deepEqual([...new Set(audit.map(row => Reflect.get(row, 'event')))].sort(),
    ['applied', 'expired', 'failed', 'owner_approved', 'owner_declined', 'prepared', 'review_opened']);
  assert.doesNotMatch(JSON.stringify(audit), /private|path|continuation|[a-f\d]{64}/i, 'the audit keeps no paths, contents, tokens or hashes');
});

test('a Workflow build is checked, trialed and submitted as an unapproved draft the agent cannot approve', async (t) => {
  const { store, workflows, proposals, builds, builder, context } = fixture(t);
  const created = builder.write(context, { kind: 'workflow', name: 'synthetic-record', path: workflowFile, content: '{}' });
  const id = created.workflowId!;
  assert.match(id, /^oep\/synthetic-record-[a-f\d]{8}@1\.0\.0$/);
  const build = created.build;
  const check = (expected: 'pass' | 'fail') => {
    const result = builder.check(context, build);
    assert.equal(result.result, expected, JSON.stringify(result.findings));
    return result.findings.map(item => item.id);
  };
  // An empty draft gets one finding per missing part, each naming the field to fix.
  assert.deepEqual([...new Set(check('fail'))], ['static.format']);
  assert.deepEqual(builder.check(context, build).findings.map(item => item.message.split(' ')[0]),
    ['metadata.identity', 'description', 'steps']);
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(workflowDefinition('oep/other@1.0.0')) });
  assert.ok(check('fail').includes('workflow.identity'));
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(workflowDefinition(id, { source: 'run', path: ['value'] })) });
  assert.ok(check('fail').some(item => item === 'workflow.fixed-code' || item === 'static.format'));
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(workflowDefinition(id,
    fixed({ workspace: 'workflow', script: 'import subprocess\nsubprocess.run(["cmd"])' }))) });
  assert.ok(check('fail').includes('static.python.import'));
  // A configured secret never reaches the build and a credential pattern fails the check. An intranet host name is the
  // owner's own content and passes since the owner directive of 2026-11-30.
  assert.throws(() => builder.write(context, { build, path: workflowFile, content: JSON.stringify({ ...workflowDefinition(id), description: 'SECRET-VALUE' }) }),
    (error: Error & { code?: string }) => error.code === 'build-secret');
  const host = ['lab', 'example', 'corp'].join('.');
  builder.write(context, { build, path: workflowFile, content: JSON.stringify({ ...workflowDefinition(id), description: 'Read from ' + host }) });
  assert.ok(!check('pass').includes('static.secret'));
  builder.write(context, { build, path: workflowFile, content: JSON.stringify({ ...workflowDefinition(id),
    description: 'Read from ' + ['10', '20', '30', '40'].join('.') + ' with ' + ['sk', 'proj', 'a'.repeat(30)].join('-') }) });
  assert.ok(check('fail').includes('static.secret'));
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(workflowDefinition(id)) });
  check('pass');
  const early = await invokeBuilderTool('oep_build_submit', { build, summary: 'Records a value.' }, { ...context, readAttachment: () => assert.fail() }, builder);
  assert.equal((early as { error?: string }).error, 'build-trial-required');
  const failing = await builder.trial(context, { build, case: 'missing value', parameters: {} }).catch(error => error);
  assert.ok(failing instanceof HttpError || failing?.result === 'fail');
  const trial = await builder.trial(context, { build, case: 'normal', parameters: { value: 'ALDER-17' }, expect: 'ALDER-17' });
  assert.equal(trial.result, 'pass', JSON.stringify(trial));
  assert.deepEqual((trial as { log?: { state: string }[] }).log?.map(item => item.state), ['running', 'succeeded', 'running', 'planned']);
  const submitted = builder.submit(context, { build, summary: 'Records a synthetic value.', notCovered: ['real lab data'] });
  assert.equal(submitted.state, 'review_required');
  assert.equal(submitted.reviewTarget, 'workflow-review');
  const draft = workflows.get(id);
  assert.equal(store.workflowStore().approved(draft), false);
  // The assistant's passing trial counts: the owner can install the draft without previewing it again (owner decision
  // 2026-12-02, no extra gates). Anything else is still refused.
  const trialRun = builds.get(build).trials.findLast(item => item.result === 'pass')!.run;
  assert.equal(workflows.inspect(id).latestPreview, trialRun);
  assert.equal(store.workflowStore().latestSuccessfulPreview(draft), trialRun);
  assert.throws(() => workflows.approve(id, (trial as { status?: string }).status), HttpError);
  assert.equal(builder.proofForWorkflow(id)?.trials.length, 1);
  assert.deepEqual(builder.proofForWorkflow(id)?.notCovered, ['real lab data']);
  // The trial used no attachment, so the run form has no default file.
  assert.equal(builder.trialFiles(id), undefined);
  // The owner approves in the existing panel with the trial as evidence; the card then reports applied.
  workflows.approve(id, trialRun);
  assert.equal(store.workflowStore().approved(draft), true);
  assert.equal(proposals.state(submitted.requestId, owner.session).state, 'applied');
  assert.equal(builds.get(build).state, 'approved');
  // A later edit moves to the next version and needs a new review.
  const next = builder.write(context, { build, path: workflowFile, content: JSON.stringify({ ...workflowDefinition(id), description: 'Changed.' }) });
  assert.equal(next.workflowId, id.replace('@1.0.0', '@1.0.1'));
  assert.equal(next.state, 'draft');
  assert.equal(next.check, 'not-run');
});

test('new Skills install only through the owner card; revisions stay checked until the owner approves', async (t) => {
  const { store, proposals, builds, builder, context } = fixture(t);
  const skill = (name: string, body = 'Use synthetic data only.') => `---\nname: ${name}\ndescription: A synthetic test Skill.\n---\n${body}\n`;
  const created = builder.write(context, { kind: 'skill', name: 'synthetic-reader', path: 'SKILL.md', content: skill('synthetic-reader', 'Call oep_magic_tool.') });
  assert.ok(builder.check(context, created.build).findings.some(item => item.id === 'skill.tool'));
  builder.write(context, { build: created.build, path: 'SKILL.md', content: skill('synthetic-reader', 'Use oep_python with oep_logkit.') });
  assert.equal(builder.check(context, created.build).result, 'pass');
  assert.equal((await builder.trial(context, { build: created.build, case: 'format' })).result, 'pass');
  const card = builder.submit(context, { build: created.build, summary: 'Reads synthetic reports.' });
  assert.equal(card.reviewTarget, 'skill-install');
  assert.equal(store.capabilityLibrary().installedSkillSource('synthetic-reader'), undefined, 'submission installs nothing');
  const opened = proposals.review(card.requestId, 'owner');
  assert.equal(opened.prefill.name, 'synthetic-reader');
  assert.match(String(opened.prefill.instructions), /oep_logkit/);
  assert.equal((opened.prefill.proof as { trials: unknown[] }).trials.length, 1);
  // Install is the existing Skills → Import (ZIP) route, which claims the card and installs the claimed package.
  const approved = await proposals.claim(opened.continuation, 'owner', '/api/capabilities/skills/zip', {});
  store.capabilityLibrary().install(readSkillZip(approved.artifact!.bytes), approved.artifact!.name);
  approved.finish(true);
  assert.equal(proposals.state(card.requestId, owner.session).state, 'applied');
  assert.equal(builds.get(created.build).state, 'approved');
  assert.match(store.capabilityLibrary().installedSkillSource('synthetic-reader') ?? '', /oep_logkit/);
  assert.equal(store.capabilityLibrary().grants('main').some(({ name }) => name === 'synthetic-reader'), false, 'installing grants nothing');

  const revision = builder.write(context, { kind: 'skill', revise: 'oep-skill-creator', path: 'SKILL.md',
    content: skill('oep-skill-creator', 'Revised synthetic procedure using oep_build_write.') });
  assert.throws(() => builder.write(context, { build: revision.build, path: 'notes.md', content: 'x' }));
  assert.equal(builder.check(context, revision.build).result, 'pass');
  await builder.trial(context, { build: revision.build, case: 'format' });
  const revised = builder.submit(context, { build: revision.build, summary: 'Updates the procedure.' });
  assert.equal(revised.reviewTarget, 'skill-revision');
  const target = revised.target as { name: string; revision: number };
  assert.equal(store.capabilityLibrary().skillRevision(target.name, target.revision).state, 'checked');
  assert.doesNotMatch(store.capabilityLibrary().installedSkillSource('oep-skill-creator') ?? '', /Revised synthetic procedure/);
  assert.ok(builder.proofForSkillRevision(target.name, target.revision));
  // The owner approves in the existing revision panel; the card then reports applied.
  const checked = store.capabilityLibrary().skillRevision(target.name, target.revision);
  store.capabilityLibrary().editSkillRevision(target.name, target.revision, 'approve', checked.digest, undefined);
  assert.equal(proposals.state(revised.requestId, owner.session).state, 'applied');
  assert.equal(builds.get(revision.build).state, 'approved');
});

test('a submission needs the paired owner browser, and an edit after submission ends the review', async (t) => {
  const { proposals, builder, context } = fixture(t);
  const created = builder.write(context, { kind: 'skill', name: 'paired-only', path: 'SKILL.md',
    content: '---\nname: paired-only\ndescription: A synthetic test Skill.\n---\nUse synthetic data only.\n' });
  assert.equal(builder.check(context, created.build).result, 'pass');
  await builder.trial(context, { build: created.build, case: 'format' });
  const unpaired = await invokeBuilderTool('oep_build_submit', { build: created.build, summary: 'x' },
    { ...context, pairing: undefined, readAttachment: () => assert.fail() }, builder);
  assert.equal((unpaired as { error?: string }).error, 'owner_ui_required');
  const card = builder.submit(context, { build: created.build, summary: 'Synthetic.' });
  builder.write(context, { build: created.build, path: 'notes.md', content: 'changed after submission' });
  assert.throws(() => proposals.review(card.requestId, 'owner'), /target_changed/);
});

test('builds are private to their assistant and project, and edits reset checks, trials and submission', (t) => {
  const { builds, builder, context } = fixture(t);
  const created = builder.write(context, { kind: 'skill', name: 'private-skill', path: 'SKILL.md', content: '---\nname: private-skill\ndescription: x\n---\nBody\n' });
  assert.throws(() => builds.get(created.build, { agent: 'lab', project: 'default' }));
  assert.throws(() => builds.get(created.build, { agent: 'main', project: 'other' }));
  assert.equal(builder.catalog(owner).builds.length, 1);
  assert.throws(() => builder.write(context, { build: created.build, path: '../escape.md', content: 'x' }));
  builder.check(context, created.build);
  assert.equal(builds.get(created.build).state, 'checked');
  builder.write(context, { build: created.build, path: 'notes.md', content: 'extra' });
  assert.equal(builds.get(created.build).state, 'draft');
  assert.equal(builds.get(created.build).check, undefined);
  assert.equal(JSON.parse(readFileSync(join(builds.folder(created.build), '..', 'build.json'), 'utf8')).state, 'draft');
});

test('the Python static check rejects process, native, network and dynamic execution', () => {
  const findings = staticPython(new Map([
    ['ok.py', 'import json, re, csv\nprint(json.dumps({"ok": True}))\n'],
    ['bad.py', 'import socket\nfrom subprocess import run\nimport os\nos.system("x")\neval(input())\nimport ctypes.wintypes\n'],
    ['broken.py', 'def x(:\n'],
  ]));
  const ids = findings.map(item => `${item.file}:${item.id}`);
  assert.ok(!ids.some(id => id.startsWith('ok.py')));
  for (const expected of ['bad.py:static.python.import', 'bad.py:static.python.process', 'bad.py:static.python.dynamic', 'broken.py:static.python.syntax']) {
    assert.ok(ids.includes(expected), expected);
  }
});

// Live acceptance A4 (1.0.32): the model wrote a placeholder Sales OI draft (one fixed sample row, no CRM browser steps) and
// the check answered only "invalid at sales-workbook". The check now names the broken rule, and the builder offers a complete
// template built from the hand-built sales-orders Workflow.
test('a Sales OI draft gets the exact failing rule, and the sales-orders template passes the check as written', async (t) => {
  const { builder, context } = fixture(t);
  const created = builder.write(context, { kind: 'workflow', name: 'sales-oi', path: workflowFile, content: '{}' });
  const build = created.build;
  const identity = created.workflowId!;
  const placeholder = {
    kind: 'workflow', metadata: { identity, title: 'Sales workbook test' }, description: 'Test.',
    parameters: [{ name: 'mapping', label: 'Mapping', kind: 'upload', required: true, accept: ['.xlsx'] },
      { name: 'date_from', label: 'From', kind: 'date', required: true }, { name: 'date_to', label: 'To', kind: 'date', required: true }],
    steps: [
      { capability: targets.checkpoint, inputs: { prompt: fixed('Continue?'), fields: fixed([{ name: 'proceed', label: 'Continue', kind: 'boolean', required: true }]) } },
      { capability: salesWorkbookTarget, inputs: { mapping: { source: 'run', path: ['mapping'] }, settings: { source: 'run', path: [] },
        browser: fixed({}), table: fixed('rows'), sample: fixed([{ ID: '1' }]), approved: { source: 'step', step_index: 0, path: ['proceed'] } } },
    ],
  };
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(placeholder) });
  const placeholderCheck = builder.check(context, build);
  assert.equal(placeholderCheck.result, 'fail');
  assert.match(placeholderCheck.findings[0].message, /^Invalid Workflow definition at sales-workbook: The graph has 2 steps; it must have 3 or 4\./);
  assert.match(placeholderCheck.findings[0].message, /oep_capability_format kind "sales-orders"/);

  // A browser step that only reads cannot be the CRM search.
  const readOnly = { ...placeholder, steps: [placeholder.steps[0],
    { capability: targets.web, inputs: { actions: fixed([{ do: 'open', url: 'https://crm.example.com/' },
      { do: 'read_table', table: 'table', key_column: 'ID', save_as: 'rows' }]) } }, placeholder.steps[1]] };
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(readOnly) });
  assert.match(builder.check(context, build).findings[0].message, /The CRM step \(step 2\) must search the CRM/);

  // Unknown inputs, a bad binding and a broken browser action each name the place.
  const badInputs = { ...placeholder, steps: [{ ...placeholder.steps[0], inputs: { ...placeholder.steps[0].inputs, title: fixed('x') } }] };
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(badInputs) });
  assert.match(builder.check(context, build).findings[0].message,
    /Step 1 \(oep\/request-input@1\.0\.0\): unknown inputs title\. Required: prompt, fields; optional: proposal, summary\./);
  const badBinding = { ...placeholder, steps: [{ capability: targets.value, inputs: { value: { source: 'run', path: ['missing'] } } }] };
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(badBinding) });
  assert.match(builder.check(context, build).findings[0].message, /run path starts with "missing", which is not a declared parameter/);
  const badAction = { ...placeholder, steps: [{ capability: targets.web, inputs: { actions: fixed([{ do: 'open', url: 'https://crm.example.com/' },
    { do: 'type', target: { label: 'Search' } }]) } }] };
  builder.write(context, { build, path: workflowFile, content: JSON.stringify(badAction) });
  assert.match(builder.check(context, build).findings[0].message, /Action 1 has an unknown do; use one of open, reload, wait_for/);
  builder.write(context, { build, path: workflowFile, content: '{"kind":"workflow","metadata":' });
  assert.match(builder.check(context, build).findings[0].message, /^workflow\.json is not valid JSON \(/);

  // The template from the format tool, written as a JSON object in two parts, passes the check unchanged.
  const format = await invokeBuilderTool('oep_capability_format', { kind: 'sales-orders' }, { ...context, readAttachment: () => assert.fail() },
    builder) as unknown as { source: string; guide: string; template: Record<string, unknown> & { steps: { capability: string; inputs: Record<string, { value?: unknown }> }[] } };
  assert.equal(format.source, 'synthetic example');
  assert.match(format.guide, /sample` holds synthetic rows that only previews use/);
  const template = { ...format.template, metadata: { ...format.template.metadata as object, identity } };
  assert.deepEqual(template.steps.map(step => step.capability), [targets.checkpoint, targets.web, salesWorkbookTarget]);
  const actions = template.steps[1].inputs.actions.value as { do: string }[];
  assert.deepEqual([...new Set(actions.map(action => action.do))], ['open', 'wait_for', 'click', 'fill', 'click_wait_network', 'read_table']);
  const text = JSON.stringify(template, null, 2);
  const half = Math.floor(text.length / 2);
  const tools = (args: Record<string, unknown>) => invokeBuilderTool('oep_build_write', args, { ...context, readAttachment: () => assert.fail() }, builder);
  assert.deepEqual(await tools({ build, path: 'other.json', content: 'x', append: true }),
    { isError: true, error: 'build-append-missing', message: 'append adds to an existing file: write its first part without append.' });
  await tools({ build, path: workflowFile, content: text.slice(0, half) });
  assert.match(builder.check(context, build).findings[0].message, /not valid JSON/);
  await tools({ build, path: workflowFile, content: text.slice(half), append: true });
  const passed = builder.check(context, build);
  assert.equal(passed.result, 'pass', JSON.stringify(passed.findings));
  const writeTool = builderTools.find(tool => tool.name === 'oep_build_write')!;
  assert.equal(writeTool.validate({ build, path: workflowFile, content: template }), false);
  assert.match(writeTool.explain({ build, path: workflowFile, content: template })!, /content must be text: for workflow\.json, the JSON as a string/);
  assert.match(writeTool.explain({ build, kind: 'workflow', path: workflowFile, content: '{}' })!, /leave out kind, name and revise/);
  assert.match(writeTool.explain({ kind: 'workflow', name: 'Sales_OI', path: workflowFile, content: '{}' })!, /lowercase kebab-case/);
  assert.match(writeTool.explain({ path: workflowFile, content: '{}' })!, /To start a new draft pass kind/);
  const trialTool = builderTools.find(tool => tool.name === 'oep_build_trial')!;
  assert.equal(trialTool.validate({ build, case: '正常案例 (FY2026)' }), true, 'A case name may use any language');
  // An attachment is named by its ID or its file name; a path is neither.
  assert.equal(trialTool.validate({ build, case: 'x', uploads: { mapping: 'owner-map.xlsx' } }), true);
  assert.match(trialTool.explain({ build, case: 'x', uploads: { mapping: 'folder/owner-map.xlsx' } })!, /uploads maps up to 4 upload parameter names/);
});

test('the sales-orders template adapts the installed hand-built browser script from the local company profile', async (t) => {
  const { root, store, workflows, proposals, builds, context } = fixture(t);
  const crm = 'https://crm.synthetic.example';
  const sso = 'https://sso.synthetic.example';
  writeFileSync(join(root, 'company-workflows.json'), JSON.stringify({ sales: {
    'sales.browser': { allowedOrigins: [crm], identityOrigins: [sso], actions: [
      { do: 'open', url: crm + '/app' },
      { do: 'fill', target: { css: '#from' }, value: '{from}' },
      { do: 'fill', target: { css: '#to' }, value: '{to}' },
      { do: 'click_wait_network', target: { label: 'Search', kind: 'button' } },
      { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'sales_orders_all_pages' },
    ] },
    'sales.report': { dateFrom: '2026-07-01', dateTo: '2027-06-30', rates: { EUR: '1', USD: '0.9', TWD: '0.028' } },
  } }));
  const builder = new Builder({ store: builds, library: () => store.capabilityLibrary(), workflowStore: () => store.workflowStore(),
    workflows, proposals, environment: () => 'unused', workflowsEnabled: () => true, redact: text => text,
    salesScript: () => installedSalesScript(root) });
  const example = builder.salesOrdersExample();
  assert.match(example.source, /installed sales-orders Workflow/);
  const template = example.template;
  assert.deepEqual(template.web.origins, [crm, sso]);
  const actions = (template.steps[1].inputs as { actions: { value: { value?: string }[] } }).actions.value;
  assert.deepEqual(actions.map(action => action.value).filter(Boolean), ['{crm_from}', '{crm_to}']);
  const defaults = Object.fromEntries(template.parameters.map(field => [field.name, (field as { default?: unknown }).default]));
  assert.deepEqual(defaults, { date_from: '2026-07-01', date_to: '2027-06-30', crm_from: '01.07.2026', crm_to: '30.06.2027',
    usd: 0.9, twd: 0.028, mapping: undefined });
  const created = builder.write(context, { kind: 'workflow', name: 'sales-from-profile', path: workflowFile, content: '{}' });
  builder.write(context, { build: created.build, path: workflowFile,
    content: JSON.stringify({ ...template, metadata: { ...template.metadata, identity: created.workflowId } }) });
  const checked = builder.check(context, created.build);
  assert.equal(checked.result, 'pass', JSON.stringify(checked.findings));
  assert.equal(installedSalesScript(join(root, 'missing')), undefined);
});

// Live A4 on 1.0.34: the model could not send a whole Sales OI workflow.json in one tool call. The template is written on the
// OEP side, and small patches change it.
test('oep_build_from_template writes the sales-orders draft on the server and oep_build_patch edits it until the check passes', async (t) => {
  const { root, store, workflows, proposals, builds, context } = fixture(t);
  const crm = 'https://crm.synthetic.example';
  const sso = 'https://sso.synthetic.example';
  writeFileSync(join(root, 'company-workflows.json'), JSON.stringify({ sales: {
    'sales.browser': { allowedOrigins: [crm], identityOrigins: [sso], headless: false, actionTimeoutSeconds: 90, actions: [
      { do: 'open', url: crm + '/app' },
      { do: 'fill', target: { css: '#from' }, value: '{from}' },
      { do: 'fill', target: { css: '#to' }, value: '{to}' },
      { do: 'click_wait_network', target: { label: 'Search', kind: 'button' } },
      { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'sales_orders_all_pages' },
    ] },
  } }));
  const builder = new Builder({ store: builds, library: () => store.capabilityLibrary(), workflowStore: () => store.workflowStore(),
    workflows, proposals, environment: () => 'unused', workflowsEnabled: () => true, redact: text => text,
    salesScript: () => installedSalesScript(root) });
  const call = (name: string, args: Record<string, unknown>) =>
    invokeBuilderTool(name, args, { ...context, readAttachment: () => assert.fail() }, builder) as Promise<Record<string, unknown>>;
  const templateTool = builderTools.find(tool => tool.name === 'oep_build_from_template')!;
  const patchTool = builderTools.find(tool => tool.name === 'oep_build_patch')!;
  assert.equal(templateTool.validate({ kind: 'sales-orders' }), false);
  assert.match(templateTool.explain({ kind: 'sales-orders' })!, /Give name/);
  assert.match(templateTool.explain({ kind: 'sales-orders', name: 'sales-oi', parameters: { usd: -1 } })!, /usd and twd \(positive numbers\)/);

  const created = await call('oep_build_from_template', { kind: 'sales-orders', name: 'sales-oi',
    parameters: { date_from: '2025-07-01', date_to: '2026-06-30', usd: '0.91', twd: 0.03 }, folder: 'C:/Reports/OI' });
  const build = created.build as string;
  const outline = created.outline as { identity: string; steps: { capability: string; inputs: string[] }[];
    parameters: { name: string; default?: unknown }[] };
  assert.equal(outline.identity, created.workflowId);
  assert.deepEqual(outline.steps.map(step => step.capability), [targets.checkpoint, targets.web, salesWorkbookTarget]);
  assert.ok(outline.steps[1].inputs.includes('session'));
  assert.deepEqual(Object.fromEntries(outline.parameters.map(field => [field.name, field.default])),
    { date_from: '2025-07-01', date_to: '2026-06-30', crm_from: '01.07.2025', crm_to: '30.06.2026', usd: 0.91, twd: 0.03, mapping: undefined });
  const file = () => readFileSync(join(builds.folder(build), workflowFile));
  const draft = () => JSON.parse(file().toString('utf8')) as {
    metadata: { title: string }; parameters: { name: string; default?: unknown }[];
    steps: { capability: string; inputs: Record<string, { value?: unknown }> }[] };
  // The CRM step signs in like the hand-built Workflow: same identity site, window and wait.
  assert.deepEqual(draft().steps[1].inputs.session.value,
    { profile: 'signed-in', identity_origins: [sso], headless: false, action_timeout_seconds: 90 });
  assert.equal(draft().steps[2].inputs.folder.value, 'C:/Reports/OI');
  assert.equal(builder.check(context, build).result, 'pass');

  const actions = [{ do: 'open', url: crm + '/orders' }, { do: 'fill', target: { label: 'From', kind: 'field' }, value: '{crm_from}' },
    { do: 'fill', target: { label: 'To', kind: 'field' }, value: '{crm_to}' },
    { do: 'click_wait_network', target: { label: 'Search', kind: 'button' } },
    { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'sales_orders_all_pages' }];
  const patched = await call('oep_build_patch', { build, operations: [
    { op: 'set_step_input', step: 1, input: 'actions', value: fixed(actions) },
    { op: 'set_parameter', name: 'twd', default: 0.031 },
    { op: 'set', path: ['metadata', 'title'], value: 'Sales OI FY2025' },
  ] });
  assert.equal(patched.applied, 3, JSON.stringify(patched));
  assert.equal(patched.check, 'not-run', 'an edit resets the check');
  assert.equal(draft().metadata.title, 'Sales OI FY2025');
  assert.equal(draft().parameters.find(field => field.name === 'twd')?.default, 0.031);
  assert.deepEqual((draft().steps[1].inputs.actions.value as { do: string }[]).map(action => action.do),
    ['open', 'fill', 'fill', 'click_wait_network', 'read_table']);
  assert.equal(builder.check(context, build).result, 'pass');

  // A failing operation names itself and applies nothing.
  const failed = await call('oep_build_patch', { build, operations: [{ op: 'set_parameter', name: 'twd', default: 1 },
    { op: 'remove_step', step: 9 }] });
  assert.equal(failed.error, 'build-patch-invalid');
  assert.match(String(failed.message), /Operation 1 \(remove_step\): There is no step 9; the draft has 3 steps \(0 to 2\)\. No operation was applied\./);
  assert.equal(draft().parameters.find(field => field.name === 'twd')?.default, 0.031);
  assert.equal(patchTool.validate({ build, operations: [{ op: 'rename', step: 1 }] }), false);
  assert.match(patchTool.explain({ build, operations: [{ op: 'rename', step: 1 }] })!, /Operation 0: op must be one of set_step_input/);
  assert.match(patchTool.explain({ build, operations: [{ op: 'set_step_input', step: 1, input: 'actions' }] })!, /missing value/);
  // Removing a step leaves bindings for the check to name.
  await call('oep_build_patch', { build, operations: [{ op: 'remove_step', step: 1 }] });
  assert.match(builder.check(context, build).findings[0].message, /input browser: step_index must be the 0-based index of an earlier step \(0 to 0\)/);
  // Replacing the draft from the template keeps the build and its identity.
  const again = await call('oep_build_from_template', { kind: 'sales-orders', build });
  assert.equal(again.build, build);
  assert.equal(builder.check(context, build).result, 'pass');

  // A drafted Sales OI Workflow gets the hand-built Workflow's 600 s budget for owner runs, with room for a CRM table.
  const checked = checkWorkflow(readWorkflow(file()));
  assert.deepEqual([workflowLimits(checked, 'owner').timeoutMs, workflowLimits(checked, 'owner').bytes], [600_000, 16 * 1024 * 1024]);
  assert.equal(workflowLimits(checked, 'chat').timeoutMs, 90_000, 'a chat preview keeps the standard budget');
});

test('without a hand-built script the template CRM step still uses the signed-in profile, in a visible window', async (t) => {
  const { builder, context } = fixture(t);
  const created = builder.fromTemplate(context, { kind: 'sales-orders', name: 'sales-synthetic' });
  assert.equal(builder.check(context, created.build).result, 'pass');
  const template = builder.salesOrdersExample().template;
  assert.deepEqual((template.steps[1].inputs as { session: { value: unknown } }).session.value,
    { profile: 'signed-in', identity_origins: [], headless: false, action_timeout_seconds: 60 });
});

// SOP plan-then-build (docs/design/PROPOSAL_SOP_PLAN_THEN_BUILD.md): the model states a plan, OEP fills what it knows and lists
// what is missing, the owner edits it by reply, and OEP assembles, checks and trials the Workflow from it in one call.
test('oep_build_plan lists missing values and questions, an edited plan is a new revision, and oep_build_assemble builds, ' +
  'checks and trials it with the conversation attachment', async (t) => {
  const { builder, builds, context } = fixture(t);
  const mapping = { id: '6f1c2d3e-4b5a-4c6d-8e7f-90a1b2c3d4e5', name: 'owner-map.xlsx' };
  const files = [{ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', name: 'sop.docx' }, mapping];
  const call = (name: string, args: Record<string, unknown>) => invokeBuilderTool(name, args, { ...context, attachments: () => files,
    readAttachment: (id: string) => {
      assert.equal(id, mapping.id, 'the trial reads the attached mapping');
      return { name: mapping.name, data: Buffer.from(salesSopMapping()) };
    } }, builder) as Promise<Record<string, unknown>>;
  const crm = 'https://crm.synthetic.example';
  const actions = [{ do: 'open', url: crm + '/orders' }, { do: 'fill', target: { label: 'From', kind: 'field' }, value: '{crm_from}' },
    { do: 'fill', target: { label: 'To', kind: 'field' }, value: '{crm_to}' },
    { do: 'click_wait_network', target: { label: 'Search', kind: 'button' } },
    { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'sales_orders_all_pages' }];
  const steps = [
    { text: 'Confirm before searching the CRM', capability: targets.checkpoint, template_step: 0 },
    { text: 'Open the CRM, filter the orders by fiscal year and read every page', capability: targets.web, template_step: 1 },
    { text: 'Map each owner to a department and write the Owner x month EUR workbook', capability: salesWorkbookTarget, template_step: 2 },
  ];
  const planTool = builderTools.find(tool => tool.name === 'oep_build_plan')!;
  assert.equal(planTool.validate({ title: 'Sales OI', steps }), false);
  assert.match(planTool.explain({ title: 'Sales OI', steps })!, /Give name/);
  assert.match(planTool.explain({ name: 'sales-oi', title: 'Sales OI', steps, parameters: [{ name: 'USD' }] })!, /Parameter 0/);

  // 1. The SOP leaves the fiscal year and the TWD rate open: they are listed as missing, with the model's question.
  const first = await call('oep_build_plan', { name: 'sales-oi-plan', title: 'Sales OI by owner and month', template: 'sales-orders', steps,
    parameters: [{ name: 'usd', value: 0.92, source: 'sop' }], questions: ['Which fiscal year should the report cover?'],
    operations: [{ op: 'set_step_input', step: 1, input: 'actions', value: fixed(actions) }, { op: 'set', path: ['web', 'origins'], value: [crm] }] });
  const build = first.build as string;
  const firstPlan = first.plan as { revision: number; parameters: { name: string; value?: unknown; source?: string; missing: boolean }[];
    operations: number; buildDirectly: boolean };
  assert.equal(firstPlan.revision, 1, JSON.stringify(first));
  assert.deepEqual(first.missing, ['date_from', 'date_to', 'crm_from', 'crm_to', 'twd']);
  assert.deepEqual(first.questions, ['Which fiscal year should the report cover?']);
  assert.deepEqual(firstPlan.parameters.find(item => item.name === 'mapping'), { name: 'mapping', label: 'Owner to department mapping (.xlsx)',
    value: 'owner-map.xlsx', source: 'attachment', missing: false }, 'the attached .xlsx is the mapping');
  assert.equal(firstPlan.parameters.find(item => item.name === 'usd')?.value, 0.92);
  assert.equal(firstPlan.operations, 2);
  assert.equal(firstPlan.buildDirectly, false);
  assert.match(String(first.next), /「照這個計畫建置」[\s\S]*ask the open questions/);
  assert.equal(builds.files(build).size, 0, 'planning writes no Workflow');

  // Assembling with values missing builds and checks the draft but cannot trial it, and says what it needs.
  const partial = await call('oep_build_assemble', { build });
  assert.deepEqual([partial.stage, partial.result, partial.check], ['trial', 'skipped', 'pass'], JSON.stringify(partial));
  assert.deepEqual(partial.needs, ['date_from', 'date_to', 'crm_from', 'crm_to', 'twd']);

  // 2. The owner answers by reply: the plan is revised (the SOP edits stay) and assembled again, then the trial passes.
  const second = await call('oep_build_plan', { build, title: 'Sales OI FY2026', template: 'sales-orders', steps, parameters: [
    { name: 'usd', value: 0.92, source: 'sop' }, { name: 'twd', value: '0.029', source: 'owner' },
    { name: 'date_from', value: '2026-07-01', source: 'owner' }, { name: 'date_to', value: '2027-06-30', source: 'owner' }] });
  const secondPlan = second.plan as typeof firstPlan;
  assert.equal(secondPlan.revision, 2);
  assert.deepEqual(second.missing, []);
  assert.equal(secondPlan.operations, 2, 'a revised plan keeps the previous SOP edits');
  assert.deepEqual(secondPlan.parameters.filter(item => item.name.startsWith('crm_')).map(item => [item.value, item.source]),
    [['01.07.2026', 'template'], ['30.06.2027', 'template']]);
  assert.deepEqual(builder.planState(context.owner, build), { revision: 2, assembled: false });
  const done = await call('oep_build_assemble', { build });
  assert.deepEqual([done.stage, done.result], ['done', 'pass'], JSON.stringify(done));
  assert.equal(done.workflowId, first.workflowId);
  assert.deepEqual(builder.planState(context.owner, build), { revision: 2, assembled: true });
  assert.deepEqual(builder.runOffer(context.owner, build), { workflowId: first.workflowId }, 'the owner can run the draft now');
  // The owner's run form starts with the attachment the trial used for the mapping (owner decision 2026-12-02).
  assert.deepEqual(builder.trialFiles(first.workflowId as string), { session: context.owner.session,
    files: [{ parameter: 'mapping', attachment: mapping.id, name: 'owner-map.xlsx' }] });
  const draft = JSON.parse(readFileSync(join(builds.folder(build), workflowFile), 'utf8')) as { metadata: { title: string };
    web: { origins: string[] }; parameters: { name: string; default?: unknown }[]; steps: { inputs: { actions?: { value: unknown[] } } }[] };
  assert.equal(draft.metadata.title, 'Sales OI FY2026');
  assert.deepEqual(draft.web.origins, [crm]);
  assert.deepEqual(draft.steps[1].inputs.actions!.value, actions);
  assert.deepEqual(Object.fromEntries(draft.parameters.map(item => [item.name, item.default])),
    { date_from: '2026-07-01', date_to: '2027-06-30', crm_from: '01.07.2026', crm_to: '30.06.2027', usd: 0.92, twd: 0.029, mapping: undefined });

  // A broken SOP edit and a failing check come back with the exact place, in the same call.
  const patchFailure = await call('oep_build_assemble', { build, operations: [{ op: 'remove_step', step: 7 }] });
  assert.deepEqual([patchFailure.stage, patchFailure.result, patchFailure.isError], ['patch', 'fail', true]);
  assert.match(String(patchFailure.message), /Operation 0 \(remove_step\): There is no step 7/);
  const checkFailure = await call('oep_build_assemble', { build, operations: [{ op: 'remove_step', step: 1 }] });
  assert.deepEqual([checkFailure.stage, checkFailure.result], ['check', 'fail']);
  assert.match((checkFailure.findings as { message: string }[])[0].message, /step_index must be the 0-based index of an earlier step/);
  assert.equal(builder.runOffer(context.owner, build), undefined, 'a draft that no longer passes cannot be run from the card');
  assert.equal(builder.trialFiles(first.workflowId as string), undefined, 'a changed draft has no trial attachment');

  // Values OEP cannot use are named with what would work.
  const unknownCapability = await call('oep_build_plan', { build, title: 'x', steps: [{ text: 'Send mail', capability: 'oep/mail@1.0.0' }] });
  assert.equal(unknownCapability.error, 'build-plan-invalid');
  assert.match(String(unknownCapability.message), /Step 0 uses oep\/mail@1\.0\.0, which the builder cannot use\. Use one of: /);
  const unknownFile = await call('oep_build_plan', { build, title: 'x', template: 'sales-orders', steps,
    parameters: [{ name: 'mapping', value: 'other.xlsx' }] });
  assert.match(String(unknownFile.message), /no attachment of this conversation is called "other\.xlsx"\. Attachments of this conversation: .*owner-map\.xlsx/);
  const unknownParameter = await call('oep_build_plan', { build, title: 'x', template: 'sales-orders', steps, parameters: [{ name: 'region', value: 'EU' }] });
  assert.match(String(unknownParameter.message), /The template has no parameter region\. Its parameters are date_from, date_to/);
  assert.deepEqual(builder.planState(context.owner, build), { revision: 2, assembled: true }, 'a rejected plan changes nothing');
});

test('a plan the owner asked to build directly tells the model to assemble at once, and a failed trial names the step', async (t) => {
  const { builder, context } = fixture(t);
  const direct = builder.plan(context, { name: 'direct-plan', title: 'Sales OI', template: 'sales-orders', build_directly: true,
    steps: [{ text: 'Read the CRM orders and write the workbook', capability: salesWorkbookTarget }],
    parameters: [{ name: 'date_from', value: '2026-07-01' }] }, []);
  assert.equal(direct.plan.buildDirectly, true);
  assert.match(direct.next, new RegExp(`^The owner asked to build directly: call oep_build_assemble \\{"build": "${direct.build}"\\} now`));
  assert.deepEqual(direct.missing, ['date_to', 'crm_to', 'usd', 'twd', 'mapping']);
  // Without a template OEP keeps the plan, but the model writes the Workflow itself.
  const free = builder.plan(context, { name: 'free-plan', title: 'Summarize a log', steps: [{ text: 'Summarize', capability: targets.model }],
    parameters: [{ name: 'log_name' }] }, []);
  assert.deepEqual(free.missing, ['log_name']);
  await assert.rejects(builder.assemble(context, { build: free.build }, []), (error: Error & { code?: string }) =>
    error.code === 'build-plan-template-missing');
  assert.deepEqual(trialFailure({ status: 'failed', error: 'browser-target-missing', log: [
    { step: 1, target: targets.checkpoint, state: 'succeeded' },
    { step: 2, target: targets.web, state: 'failed', reason: 'browser-target-missing', action: 3,
      detail: { do: 'click', target: 'Search (button)', page: 'https://crm.synthetic.example/orders', timeoutSeconds: 60 } }] }), {
    step: 2, target: targets.web, reason: 'browser-target-missing', action: 3,
    detail: { do: 'click', target: 'Search (button)', page: 'https://crm.synthetic.example/orders', timeoutSeconds: 60 }, status: 'failed',
    text: `Step 2 (${targets.web}) failed at browser action 3 (click Search (button)) on https://crm.synthetic.example/orders: browser-target-missing` });
});

// Field report on 1.0.38: with a plain request the model planned AND built in the same turn, writing that the owner had asked
// to build directly. Only the owner's own message decides: a plan made in a turn waits unless that message says to build
// directly, or confirms a plan an earlier message showed.
test('a plan made in this turn waits for the owner unless the owner\'s own message says to build directly', async (t) => {
  const { builder, builds, context, root } = fixture(t);
  const turn = (id: string, text: string) => ({ ...context, turn: { id, text }, locale: 'zh-TW' as const });
  const steps = [
    { text: '搜尋前先確認', capability: targets.checkpoint, template_step: 0 },
    { text: '開啟 CRM 訂單清單', capability: targets.web },
    { text: '依會計年度篩選', capability: targets.web, template_step: 1 },
    { text: '讀取每一頁', capability: targets.web, template_step: 1 },
    { text: '產生 Owner × 月份活頁簿', capability: salesWorkbookTarget },
  ];
  const plainRequest = turn('turn-1', 'Build the Sales OI Workflow from this SOP, fiscal year 2026, output folder C:/Reports');
  const planned = builder.plan(plainRequest, { name: 'sales-oi-wait', title: 'Sales OI', template: 'sales-orders', steps,
    build_directly: true, folder: 'C:/Reports', parameters: [{ name: 'date_from', value: '2026-07-01' }] }, []);
  assert.equal(planned.plan.buildDirectly, false, 'the model\'s build_directly does not count');
  assert.match(planned.next, /end your turn and wait for the owner: do not call oep_build_assemble in this turn \(the owner's message did not ask/);
  // Five plan parts map to the three Workflow steps of the run log.
  assert.deepEqual(planned.plan.steps.map(step => step.templateStep), [0, 1, 1, 1, 2]);
  assert.deepEqual(planned.plan.workflowSteps, [targets.checkpoint, targets.web, salesWorkbookTarget]);
  assert.equal('turn' in planned.plan || 'firstTurn' in planned.plan, false, 'turn IDs stay on the server');
  // Template labels follow the conversation's language.
  assert.equal(planned.plan.parameters.find(item => item.name === 'date_to')?.label, '會計年度結束日');

  const build = planned.build;
  const waiting = await builder.assemble(plainRequest, { build }, []) as Record<string, unknown>;
  assert.deepEqual([waiting.stage, waiting.result, waiting.isError], ['plan', 'waiting', undefined]);
  assert.match(String(waiting.next), /Never write that the owner asked to build directly unless they did/);
  for (const [name, args] of [['oep_build_from_template', { kind: 'sales-orders', build }], ['oep_build_trial', { build, case: 'x' }],
    ['oep_build_write', { build, path: workflowFile, content: '{}' }]] as const) {
    const result = await invokeBuilderTool(name, args, { ...plainRequest, readAttachment: () => assert.fail('no trial') }, builder) as
      Record<string, unknown>;
    assert.equal(result.result, 'waiting', `${name} waits as well`);
  }
  assert.equal(builds.files(build).size, 0, 'nothing is built while the plan waits');
  assert.deepEqual(builder.planState(context.owner, build), { revision: 1, assembled: false });

  // A revision in the next turn after the owner's changes still waits; 「照這個計畫建置」 then builds it.
  const changes = turn('turn-2', '會計年度改成 2025-07-01 到 2026-06-30');
  builder.plan(changes, { build, title: 'Sales OI', template: 'sales-orders', steps, parameters: [{ name: 'date_from', value: '2025-07-01' }] }, []);
  assert.equal((await builder.assemble(changes, { build }, []) as Record<string, unknown>).result, 'waiting');
  const confirm = turn('turn-3', '照這個計畫建置');
  const revised = builder.plan(confirm, { build, title: 'Sales OI', template: 'sales-orders', steps,
    parameters: [{ name: 'date_from', value: '2025-07-01' }, { name: 'date_to', value: '2026-06-30' }] }, []);
  assert.match(revised.next, /^The owner confirmed the plan in this message: call oep_build_assemble/);
  const built = await builder.assemble(confirm, { build }, []) as Record<string, unknown>;
  assert.deepEqual([built.stage, built.result, built.check], ['trial', 'skipped', 'pass'], JSON.stringify(built));
  const draft = JSON.parse(readFileSync(join(builds.folder(build), workflowFile), 'utf8')) as { metadata: { title: string }; description: string;
    parameters: { name: string; label: string }[]; steps: { inputs: { prompt?: { value: string }; fields?: { value: { label: string }[] } } }[] };
  assert.equal(draft.steps[0].inputs.prompt!.value, '要搜尋所選期間的 CRM 銷售訂單，並寫出新的 Excel 活頁簿嗎？');
  assert.equal(draft.steps[0].inputs.fields!.value[0].label, '搜尋 CRM 並寫出活頁簿');
  assert.equal(draft.parameters.find(item => item.name === 'mapping')?.label, '負責人與部門對照表（.xlsx）');
  // A plan from an earlier turn was shown already: a later turn may build it (the model judges the owner's reply).
  assert.equal(builder.planWaiting(turn('turn-4', '好'), build), undefined);

  // The owner's own "build directly" lets the model build in the same turn; a negated phrase does not.
  const direct = builder.plan(turn('turn-5', '直接建，不用確認計畫'), { name: 'sales-oi-direct', title: 'Sales OI', template: 'sales-orders',
    steps }, []);
  assert.equal(direct.plan.buildDirectly, true);
  assert.equal(builder.planWaiting(turn('turn-5', '直接建，不用確認計畫'), direct.build), undefined);
  const negated = builder.plan(turn('turn-6', 'Please do not build directly; show me the plan'), { name: 'sales-oi-negated',
    title: 'Sales OI', template: 'sales-orders', steps, build_directly: true }, []);
  assert.equal(negated.plan.buildDirectly, false);
  // Pressing the button text in the very turn that made the first plan does not skip the plan either.
  const sameTurn = turn('turn-7', '照這個計畫建置');
  const early = builder.plan(sameTurn, { name: 'sales-oi-early', title: 'Sales OI', template: 'sales-orders', steps }, []);
  assert.equal((await builder.assemble(sameTurn, { build: early.build }, []) as Record<string, unknown>).result, 'waiting');

  // A template plan step whose Workflow step cannot be told from its capability is named with the steps to choose from.
  assert.throws(() => builder.plan(turn('turn-8', 'x'), { name: 'sales-oi-unmapped', title: 'Sales OI', template: 'sales-orders',
    steps: [{ text: 'Summarize', capability: targets.model }] }, []), (error: Error & { detail?: string }) =>
    /Step 0: give template_step, the Workflow step this part belongs to \(0 .*, 1 .*, 2 .*\)\. The Workflow runs 3 steps/
      .test(String(error.detail)));

  // The phrase lists ship with OEP and a data-folder file replaces a list.
  const shipped = buildPhrases();
  assert.equal(ownerIntent('Build it directly, no need to confirm', shipped), 'direct');
  assert.equal(ownerIntent('請依 SOP 建立 Sales OI Workflow，會計年度 2026', shipped), undefined);
  assert.equal(ownerIntent('Build from this plan', shipped), 'confirm');
  assert.equal(ownerIntent('先不要直接建', shipped), undefined);
  writeFileSync(join(root, 'build-phrases.json'), JSON.stringify({ direct: ['馬上做'] }));
  const custom = buildPhrases(root);
  assert.equal(ownerIntent('馬上做', custom), 'direct');
  assert.equal(ownerIntent('直接建', custom), undefined, 'the custom list replaces the shipped one');
  assert.deepEqual(custom.confirm, shipped.confirm, 'a list the file leaves out stays');
});

test('the sales-orders template speaks the conversation language and keeps its steps and bindings', () => {
  const english = salesOrdersTemplate();
  const chinese = salesOrdersTemplate(undefined, undefined, undefined, {}, undefined, 'zh-TW');
  assert.equal(english.steps[0].inputs.prompt!.value, 'Search the CRM sales orders for the selected period and write a new Excel workbook?');
  assert.equal(chinese.metadata.title, salesTemplateText['zh-TW'].title);
  assert.deepEqual(chinese.parameters.map(item => item.label), ['會計年度開始日', '會計年度結束日', 'CRM 篩選欄位輸入的開始日期（DD.MM.YYYY）',
    'CRM 篩選欄位輸入的結束日期（DD.MM.YYYY）', 'USD 兌 EUR 匯率', 'TWD 兌 EUR 匯率', '負責人與部門對照表（.xlsx）']);
  const shape = (template: typeof english) => JSON.stringify({ ...template, metadata: undefined, description: undefined,
    parameters: template.parameters.map(({ label: _label, ...rest }) => rest),
    steps: template.steps.map((step, index) => index ? step : { capability: step.capability }) });
  assert.equal(shape(chinese), shape(english), 'only the words differ, never the steps, bindings or workbook settings');
});

test('a draft trial serializes edits to the same draft while another draft remains usable', async (t) => {
  const { context, builder } = fixture(t);
  const draft = randomUUID();
  const other = randomUUID();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  t.mock.method(builder, 'planWaiting', () => undefined);
  t.mock.method(builder, 'trial', async () => {
    calls.push('trial');
    entered.resolve();
    await release.promise;
    return { result: 'pass' };
  });
  t.mock.method(builder, 'write', (_context: unknown, args: { build: string }) => {
    calls.push(args.build);
    return { build: args.build };
  });
  const invocation = { ...context, locale: 'en' as const, readAttachment: () => assert.fail('Synthetic draft has no attachments') };
  const testDraft = invokeBuilderTool(buildTrialTool, { build: draft, case: 'synthetic' }, invocation, builder);
  try {
    await entered.promise;
    const update = invokeBuilderTool(buildWriteTool, { build: draft, path: 'workflow.json' }, invocation, builder);
    assert.deepEqual(await invokeBuilderTool(buildWriteTool, { build: other, path: 'workflow.json' }, invocation, builder), { build: other });
    assert.deepEqual(calls, ['trial', other]);
    release.resolve();
    await Promise.all([testDraft, update]);
    assert.deepEqual(calls, ['trial', other, draft]);
  } finally { release.resolve(); }
});

test('a build stored before the Applications rename reads as an Application build', (t) => {
  const { builds, root } = fixture(t);
  const record = builds.create('application', 'synthetic-dashboard', owner);
  const file = join(root, 'builds', record.id, 'build.json');
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...stored, kind: 'plugin', state: 'submitted', submission: { digest: stored.digest,
    proofDigest: 'a'.repeat(64), requestId: randomUUID(), at: 1, target: { kind: 'plugin-install', id: 'oep.synthetic-dashboard',
      packageDigest: 'b'.repeat(64) } } }));
  const read = builds.get(record.id, owner);
  assert.equal(read.kind, 'application');
  assert.deepEqual(read.submission?.target, { kind: 'application-install', id: 'oep.synthetic-dashboard', packageDigest: 'b'.repeat(64) });
  const write = builderTools.find(({ name }) => name === buildWriteTool)!;
  for (const kind of ['application', 'plugin']) {
    assert.ok(write.validate({ kind, name: 'synthetic-app', path: 'manifest.json', content: '{}' }), kind);
  }
  assert.ok(!write.validate({ kind: 'extension', name: 'synthetic-app', path: 'manifest.json', content: '{}' }));
});
