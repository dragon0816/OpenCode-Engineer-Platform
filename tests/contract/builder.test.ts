import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { builderToolNames, pythonTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { Builder, staticPython, workflowFile } from '../../apps/adapter/src/runs/builder/builder.ts';
import { builderTools, invokeBuilderTool, pythonToolDefinition } from '../../apps/adapter/src/runs/builder/build-tools.ts';
import { BuildStore } from '../../apps/adapter/src/runs/builder/build-store.ts';
import { Proposals, type ProposalAuditEvent } from '../../apps/adapter/src/runs/proposals.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const origin = { sessionID: 'session-a', agentID: 'main', runID: 'run-1', origin: 'web' as const };
const owner = { agent: 'main', project: 'default', session: 'session-a' };
const fixed = (value: unknown) => ({ source: 'fixed', value });

function fixture(t: TestContext) {
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'builder-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.capabilityLibrary().seed();
  const workflows = new WorkflowService(store, root, root, { redact: text => text, knowledge: undefined });
  const audit: ProposalAuditEvent[] = [];
  let now = 1_000_000;
  const proposals = new Proposals(event => audit.push(event), () => now);
  const builds = new BuildStore(root);
  const builder = new Builder({ store: builds, library: () => store.capabilityLibrary(), workflowStore: () => store.workflowStore(),
    workflows, proposals, environment: () => 'unused', workflowsEnabled: () => true, redact: text => text.replaceAll('SECRET-VALUE', '[x]') });
  t.after(async () => {
    await workflows.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const context = { owner, origin, model: 'synthetic', signal: AbortSignal.timeout(60_000), current: () => {} };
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
  assert.deepEqual(allowed({ origin: 'web', agentID: 'main' }).filter(name => names.includes(name)), []);
  for (const scope of [{ origin: 'delegation' as const, agentID: 'lab' }, { origin: 'schedule' as const, agentID: 'main' },
    { origin: 'delegation' as const, agentID: 'main' }]) {
    assert.deepEqual(allowed({ ...scope, builder: true, python: true }).filter(name => names.includes(name)), [], scope.origin);
  }
});

test('consent cards open only for the owner, apply once with a fresh continuation and expire', async () => {
  const audit: ProposalAuditEvent[] = [];
  let now = 0;
  let applied = 0;
  const proposals = new Proposals(event => audit.push(event), () => now);
  proposals.register<{ value: string }>({ action: 'test.apply', reviewTarget: 'skill-install', open: staged => ({ value: staged.value }),
    apply: () => ++applied });
  const digest = 'a'.repeat(64);
  const card = proposals.prepare('test.apply', origin, { sourceType: 'builder-skill', digest, summary: { name: 'x' }, staged: { value: 'C:\\private\\path' } });
  assert.equal(card.state, 'review_required');
  assert.deepEqual(proposals.prepare('test.apply', origin, { sourceType: 'builder-skill', digest, summary: {}, staged: { value: 'again' } }).requestId,
    card.requestId, 'the same staged digest reuses the request');
  assert.deepEqual(proposals.status(card.requestId, 'other-session'), { state: 'request_expired' });
  assert.equal((proposals.status(card.requestId, origin.sessionID) as { state: string }).state, 'review_required');
  await assert.rejects(proposals.apply(card.requestId, 'owner', undefined), (error: HttpError) => error.detail.code === 'proposal-consent-required');
  const opened = await proposals.open(card.requestId, 'owner');
  assert.equal(opened.reviewTarget, 'skill-install');
  await assert.rejects(proposals.apply(card.requestId, 'another-owner', opened.continuation), HttpError);
  assert.equal(await proposals.apply(card.requestId, 'owner', opened.continuation), 1);
  await assert.rejects(proposals.apply(card.requestId, 'owner', opened.continuation), HttpError);
  assert.equal(applied, 1);
  assert.equal((proposals.status(card.requestId, origin.sessionID) as { state: string }).state, 'applied');
  const late = proposals.prepare('test.apply', origin, { sourceType: 'builder-skill', digest: 'b'.repeat(64), summary: {}, staged: { value: 'late' } });
  now += 15 * 60_000 + 1;
  assert.equal((proposals.status(late.requestId, origin.sessionID) as { state: string }).state, 'expired');
  await assert.rejects(proposals.open(late.requestId, 'owner'), HttpError);
  const decline = proposals.prepare('test.apply', origin, { sourceType: 'builder-skill', digest: 'c'.repeat(64), summary: {}, staged: { value: 'd' } });
  const reopened = await proposals.open(decline.requestId, 'owner');
  proposals.decline(decline.requestId, 'owner', reopened.continuation);
  assert.equal((proposals.status(decline.requestId, origin.sessionID) as { state: string }).state, 'declined');
  const pending = proposals.prepare('test.apply', origin, { sourceType: 'builder-skill', digest: 'd'.repeat(64), summary: {}, staged: { value: 'e' } });
  proposals.expireAll();
  assert.equal((proposals.status(pending.requestId, origin.sessionID) as { state: string }).state, 'expired');
  assert.deepEqual([...new Set(audit.map(event => event.event))].sort(),
    ['applied', 'expired', 'owner_approved', 'owner_declined', 'prepared', 'review_opened']);
  assert.doesNotMatch(JSON.stringify(audit), /private|path|continuation|[a-f\d]{64}/i);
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
  // A configured secret never reaches the build; a scanned pattern (an internal host name) fails the check.
  assert.throws(() => builder.write(context, { build, path: workflowFile, content: JSON.stringify({ ...workflowDefinition(id), description: 'SECRET-VALUE' }) }),
    (error: Error & { code?: string }) => error.code === 'build-secret');
  const host = ['lab', 'example', 'corp'].join('.');
  builder.write(context, { build, path: workflowFile, content: JSON.stringify({ ...workflowDefinition(id), description: 'Read from ' + host }) });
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
  assert.equal((proposals.status(submitted.requestId, owner.session) as { state: string }).state, 'applied');
  assert.equal(builds.get(build).state, 'approved');
  // A later edit moves to the next version and needs a new review.
  const next = builder.write(context, { build, path: workflowFile, content: JSON.stringify({ ...workflowDefinition(id), description: 'Changed.' }) });
  assert.equal(next.workflowId, id.replace('@1.0.0', '@1.0.1'));
  assert.equal(next.state, 'draft');
  assert.equal(next.check, 'not-run');
});

test('new Skills install only through the owner card; revisions stay checked until the owner approves', async (t) => {
  const { store, proposals, builder, context } = fixture(t);
  const skill = (name: string, body = 'Use synthetic data only.') => `---\nname: ${name}\ndescription: A synthetic test Skill.\n---\n${body}\n`;
  const created = builder.write(context, { kind: 'skill', name: 'synthetic-reader', path: 'SKILL.md', content: skill('synthetic-reader', 'Call oep_magic_tool.') });
  assert.ok(builder.check(context, created.build).findings.some(item => item.id === 'skill.tool'));
  builder.write(context, { build: created.build, path: 'SKILL.md', content: skill('synthetic-reader', 'Use oep_python with oep_logkit.') });
  assert.equal(builder.check(context, created.build).result, 'pass');
  assert.equal((await builder.trial(context, { build: created.build, case: 'format' })).result, 'pass');
  const card = builder.submit(context, { build: created.build, summary: 'Reads synthetic reports.' });
  assert.equal(card.reviewTarget, 'skill-install');
  assert.equal(store.capabilityLibrary().installedSkillSource('synthetic-reader'), undefined, 'submission installs nothing');
  const opened = await proposals.open(card.requestId, 'owner');
  assert.equal((opened.form as { name: string }).name, 'synthetic-reader');
  await proposals.apply(card.requestId, 'owner', opened.continuation);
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
