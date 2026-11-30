import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { readSkillZip } from '../../apps/adapter/src/runs/capability-library.ts';
import { builderToolNames, pythonTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { Builder, staticPython, workflowFile } from '../../apps/adapter/src/runs/builder/builder.ts';
import { builderTools, invokeBuilderTool, pythonToolDefinition } from '../../apps/adapter/src/runs/builder/build-tools.ts';
import { BuildStore } from '../../apps/adapter/src/runs/builder/build-store.ts';
import { ChatProposals, type StagedDraft } from '../../apps/adapter/src/runs/chat-proposals.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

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
  assert.deepEqual(check('fail'), ['static.format']);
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
  assert.equal(workflows.inspect(id).latestPreview, undefined, 'agent trials never count as the owner preview');
  assert.throws(() => workflows.approve(id, (trial as { status?: string }).status), HttpError);
  assert.equal(builder.proofForWorkflow(id)?.trials.length, 1);
  assert.deepEqual(builder.proofForWorkflow(id)?.notCovered, ['real lab data']);
  // The owner previews and approves in the existing panel; the card then reports applied.
  const preview = workflows.start(draft, 'preview', { value: 'ALDER-17' }, undefined, { assistant: 'main', model: 'synthetic' }, 'owner');
  assert.equal((await preview.done).status, 'succeeded');
  workflows.approve(id, preview.id);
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
