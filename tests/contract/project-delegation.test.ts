import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { allowsFolderCommand, grantsTerminal } from '../../apps/adapter/src/http/chat.ts';
import { allowedModelTool, delegateTool, delegationResultTool, listSpecialistsTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { withheldTools } from '../../apps/adapter/src/opencode/tool-groups.ts';
import { helperFix } from '../../apps/adapter/src/opencode/delegation-guidance.ts';
import { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { DelegationService } from '../../apps/adapter/src/runs/delegation.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { ExternalDelegations } from '../../apps/adapter/src/runs/external-delegations.ts';
import { helpers } from '../../apps/adapter/src/runs/external-ledger.ts';
import { ExternalSources } from '../../apps/adapter/src/runs/external-sources.ts';
import { externalTurnSnapshot } from '../../apps/adapter/src/runs/external-turn.ts';
import { WebStore, type WebSession } from '../../apps/adapter/src/runs/web-store.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from '../e2e/test-data.ts';

const provider = 'claude_code';
const helperId = helpers[provider].id;
const folderSettings = { mode: 'review', classification: 'unclassified', confirm: true } as const;

type Status = { installation: 'detected' | 'missing' | 'unknown'; login: 'signedIn' | 'signedOut' | 'unknown' };

function fixture(status: Status = { installation: 'detected', login: 'signedIn' }) {
  const root = dataDirectory();
  const store = new WebStore(join(root, 'web.sqlite'));
  const dispatcher = new Dispatcher(store.workItems);
  const service = new DelegationService(store, root, dispatcher);
  const attachments = new AttachmentService(store);
  const external = new ExternalDelegations(store, dispatcher, new ExternalSources(store, { attachments,
    workspace: () => root }, root), () => {}, { synthetic() {}, intakeFixture: () => ({ ...status }) });
  service.registerExternal(external);
  store.external.ensureTarget(provider);
  store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
  const folders = store.assistantProjects!;
  // Orchestration is on by default for a folder-bound assistant; these fixtures save the owner's choice explicitly unless
  // `orchestrate` is 'default'.
  const create = async (agent: string, path?: string, orchestrate: boolean | 'default' = false) => {
    store.createAgent(store.agentCreation(agent, { name: agent }, () => {}));
    if (path) await folders.configure(agent, { ...folderSettings, path },
      seal => store.updateAgent(agent, 1, orchestrate === 'default' ? {} : { orchestrationEnabled: orchestrate }, 'available', false, seal));
  };
  const start = (agentId: string) => {
    const workspaceID = store.defaultWorkspace(agentId)!;
    const session: WebSession = { id: randomUUID(), upstreamID: randomUUID(), agent: 'inspector', alias: 'synthetic',
      project: 'default', createdAt: Date.now() };
    store.createSession(session, undefined, { agentId, workspaceID });
    const input = { id: randomUUID(), text: 'Owner asks for a synthetic program.', attachments: [], workbook: false };
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    store.saveTurn(session.id, { id: input.id, mode: 'web-chat', state: 'accepted', createdAt: Date.now(),
      workspace: root, alias: session.alias, sessionID: session.upstreamID, retries: 0, errors: [] }, hash, undefined,
      { agentId, source: 'direct', sourceKey: input.id, effectClass: 'verified_read', run: { store: 'web', id: input.id }, payload: { kind: 'chat' } });
    assert.ok(store.workItems.claim(item => item.runId === input.id));
    store.change(input.id, 'running');
    const turn = { store, session, input, attachments, workspace: () => root };
    return { session, input, invoke: (tool: string, args: Record<string, unknown>) =>
      service.invoke(tool, args, turn, new AbortController().signal) };
  };
  return { store, service, folders, create, start, [Symbol.dispose]: () => store.close() };
}

test('project helper delegation records model-written tasks and verifies the existing argument and source scope', {
  skip: process.platform !== 'win32',
}, async () => {
  using f = fixture();
  const project = guardedFixtureDirectory('oep-project-contract-');
  await f.create('project-writer', project);
  await f.create('project-lead', project, true);
  await f.create('different-project', guardedFixtureDirectory('oep-other-project-contract-'));
  const lead = f.store.agents().find(agent => agent.id === 'project-lead')!;
  f.store.updateAgent(lead.id, lead.revision, { modelSource: provider }, 'available');
  const projectTurn = f.start('project-lead');
  const blocked = f.start('project-lead');
  blocked.session.modelSelection = { provider, model: null };
  assert.deepEqual(blocked.invoke(listSpecialistsTool, {}), { errorCode: 'DELEGATION_FORBIDDEN' });
  projectTurn.session.modelSelection = { provider: 'gateway', model: projectTurn.session.alias };
  f.store.saveConversationModel(projectTurn.session.id, projectTurn.session.modelSelection);
  const main = f.start('main');
  const task = 'Create the Python implementation from the supplied example.';
  const args = { specialistId: helperId, requestKey: 'synthetic-implementation', task };
  assert.deepEqual(main.invoke(delegateTool, args), { errorCode: 'external-reference-unverified' });
  for (const forged of [{ ...args, parentRunId: projectTurn.input.id }, { ...args, provider }, { ...args, projectPath: project }]) {
    assert.deepEqual(projectTurn.invoke(delegateTool, forged), { errorCode: 'DELEGATION_ARGUMENTS_INVALID' });
  }
  assert.deepEqual(projectTurn.invoke(delegateTool, { ...args, attachmentIds: [randomUUID()] }),
    { errorCode: 'DELEGATION_ATTACHMENT_UNAVAILABLE' });
  const syntheticSecret = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  assert.deepEqual(projectTurn.invoke(delegateTool, { ...args, task: syntheticSecret }),
    { errorCode: 'external-secret' });
  assert.deepEqual(projectTurn.invoke(delegateTool, { ...args, specialistId: 'different-project' }),
    { errorCode: 'DELEGATION_TARGET_UNAVAILABLE' });
  const targets = projectTurn.invoke(listSpecialistsTool, {}) as { id: string; project: boolean; readOnly: boolean }[];
  assert.deepEqual(targets.map(({ id, project, readOnly }) => [id, project, readOnly]).sort(),
    [[helperId, true, false], ['project-writer', true, false]]);
  const writer = f.store.agents().find(agent => agent.id === 'project-writer')!;
  const model = { provider, model: 'sonnet', effort: 'high' } as const;
  f.store.updateAgent(writer.id, writer.revision, { modelSource: provider, helperModel: model }, 'available');
  const receipt = projectTurn.invoke(delegateTool, args) as { delegationId: string };
  assert.equal(projectTurn.input.text.includes(task), false);
  assert.deepEqual(projectTurn.invoke(delegateTool, args), receipt);
  const row = f.store.delegations.get(receipt.delegationId)!;
  assert.equal(row.targetAgentId, helperId);
  // A helper delegation has no time limit (owner rule: OEP sets no turn or time limits); Stop is the way out.
  assert.equal(row.reservedMs, 0);
  const work = f.store.workItems.get(row.workId)!;
  assert.equal(work.payload.task, task);
  assert.equal(work.effectClass, 'write');
  assert.deepEqual(work.payload.project, { agentId: 'project-writer', parentAgentId: 'project-lead',
    parentRevision: f.folders.get('project-lead')!.revision, revision: f.folders.get('project-writer')!.revision, writable: true, provider });
  writeFileSync(join(project, 'example.txt'), 'Synthetic delegation input');
  const session: WebSession = { id: randomUUID(), upstreamID: randomUUID(), agent: 'inspector', alias: 'synthetic',
    project: 'default', createdAt: Date.now() };
  f.store.createSession(session, undefined, { agentId: writer.id, workspaceID: f.store.defaultWorkspace(writer.id)!, origin: 'delegation' });
  const snapshot = await externalTurnSnapshot(f.store, f.store, session, provider,
    { id: randomUUID(), text: task, attachments: [], workbook: false, projectFiles: ['example.txt'] },
    undefined, new AttachmentService(f.store), project, AbortSignal.timeout(15_000), undefined, undefined, true, () => true);
  assert.deepEqual(snapshot.modelSelection, model);
  // The delegated helper reads the bound folder in place: the snapshot names the folder and the selected file, and
  // carries no copy of it (owner decision 2026-12-07).
  assert.equal(snapshot.manifest.project?.root?.toLowerCase(), f.folders.get('project-writer')!.path.toLowerCase());
  assert.deepEqual(snapshot.manifest.project?.selected, ['example.txt']);
  assert.equal(snapshot.manifest.inputs.some(file => file.kind === 'workspace'), false);
  assert.doesNotMatch(snapshot.content.toString(), /Synthetic delegation input/);
});

test('delegated terminal capability follows the admitted writable project scope', () => {
  const scope = { origin: 'delegation', task: false, delegated: true, paired: false, available: true,
    projectBound: true, projectDelegation: true, agent: 'project-writer' } as const;
  const rules = sessionPermissions({ origin: scope.origin, agentID: scope.agent, terminal: grantsTerminal(scope), projectDelegation: true });
  assert.equal(allowedModelTool(rules, terminalTool), true);
  for (const removed of [{ projectDelegation: false }, { projectBound: false }, { agent: 'bi' }, { delegated: false }, { task: true }]) {
    assert.equal(grantsTerminal({ ...scope, ...removed }), false);
  }
  const permissions = sessionPermissions({ origin: 'delegation', agentID: scope.agent, projectDelegation: true, delegation: true, secretEntry: true });
  assert.equal(allowedModelTool(permissions, delegateTool), false);
  assert.equal(allowedModelTool(permissions, 'oep_request_secret'), false);
  const parent = sessionPermissions({ origin: 'web', agentID: 'project-lead', projectDelegation: true, delegation: true });
  assert.equal(allowedModelTool(parent, delegateTool), true);
});

test('delegated work never runs a folder command, and a paired owner turn still does', () => {
  // F1/F2 (Tech Lead decision 2026-12-04): delegated turns run their commands only in the sandbox copy, in direct and
  // review mode alike. The orchestrator's own turn is the owner's paired turn and keeps cwd "folder".
  assert.equal(allowsFolderCommand({ delegated: true, paired: false }), false);
  assert.equal(allowsFolderCommand({ delegated: true, paired: true }), false);
  assert.equal(allowsFolderCommand({ delegated: false, paired: false }), false);
  assert.equal(allowsFolderCommand({ delegated: false, paired: true }), true);
  // The owner's Telegram message runs folder commands too (owner decision 2026-12-10); delegated work still never does.
  assert.equal(allowsFolderCommand({ delegated: false, paired: false, channel: true }), true);
  assert.equal(allowsFolderCommand({ delegated: true, paired: false, channel: true }), false);
});

test('result reads return project paths, full replies and failure reasons only to their conversation', async () => {
  using f = fixture();
  await f.create('synthetic-programmer');
  const first = f.start('main');
  const second = f.start('main');
  const add = (task: string) => {
    const receipt = first.invoke(delegateTool, { specialistId: 'synthetic-programmer', requestKey: task, task }) as { delegationId: string };
    const lease = f.store.workItems.claim(work => work.sourceKey === receipt.delegationId)!;
    f.store.delegations.claim(lease);
    return { args: { delegationId: receipt.delegationId }, lease };
  };
  const { args, lease } = add('synthetic success');
  const reply = 'Detail. '.repeat(600) + 'End of reply';
  f.store.delegations.finish(lease, 'succeeded', undefined,
    { status: 'succeeded', summary: reply.slice(0, 2000), reply, projectFiles: ['src/convert.py'] });
  assert.deepEqual(first.invoke(delegationResultTool, args), { ...args, specialist: 'synthetic-programmer',
    status: 'succeeded', summary: reply.slice(0, 2000), reply, projectFiles: ['src/convert.py'] });
  assert.deepEqual(second.invoke(delegationResultTool, args), { errorCode: 'DELEGATION_NOT_FOUND' });
  assert.ok(!('reply' in f.store.delegations.cards(first.session.id)[0]));
  const failed = add('synthetic failure');
  f.store.delegations.finish(failed.lease, 'failed', 'external-cli-quota', undefined, { detail: 'Synthetic usage limit' });
  assert.deepEqual(first.invoke(delegationResultTool, failed.args), { ...failed.args, specialist: 'synthetic-programmer',
    status: 'failed', reasonCode: 'external-cli-quota', reasonDetail: 'Synthetic usage limit' });
  assert.equal(withheldTools([], 'Ordinary prompt').withheld.has(delegationResultTool), true);
  assert.equal(withheldTools([{ role: 'assistant', tool_calls: [{ function: { name: delegateTool } }] }], 'Ordinary prompt')
    .withheld.has(delegationResultTool), false);
});

test('stopping a parent turn or archiving its assistant cancels the delegations it started', {
  skip: process.platform !== 'win32',
}, async () => {
  using f = fixture();
  const project = guardedFixtureDirectory('oep-project-stop-contract-');
  await f.create('project-writer', project);
  await f.create('project-lead', project, true);
  const first = f.start('project-lead');
  const second = f.start('project-lead');
  const other = f.start('main');
  await f.create('synthetic-reviewer');
  const queue = (turn: typeof first, specialistId: string, requestKey: string) =>
    (turn.invoke(delegateTool, { specialistId, requestKey, task: 'Synthetic queued task ' + requestKey }) as { delegationId: string }).delegationId;
  const helper = queue(first, helperId, 'helper');
  const gateway = queue(first, 'project-writer', 'gateway');
  const later = queue(second, helperId, 'later');
  const unrelated = queue(other, 'synthetic-reviewer', 'unrelated');
  const status = (id: string) => f.store.delegations.get(id)!.status;
  assert.deepEqual(f.store.delegations.openForParent('web', first.input.id), [helper, gateway]);
  await f.service.cancelForParent('web', first.input.id);
  assert.deepEqual([status(helper), status(gateway), status(later), status(unrelated)], ['cancelled', 'cancelled', 'queued', 'queued']);
  // A delegation that outlived its parent turn ends with the assistant whose conversation started it.
  assert.deepEqual(f.store.delegations.openForAgent('project-lead'), [later]);
  await f.service.cancelForAgent('project-lead');
  assert.deepEqual([status(later), status(unrelated)], ['cancelled', 'queued']);
  assert.equal((f.store.delegations.inspect(later)!.result || undefined)?.reasonCode, 'cancelled-before-dispatch');
});

test('a helper is neither offered nor delegated to when its binding is read-only', {
  skip: process.platform !== 'win32',
}, async () => {
  // F8: a helper always proposes changes. With a read-only binding they could only become a pending change the owner
  // cannot apply, so such a helper is not a target. A read-only Gateway specialist still reviews and answers.
  using f = fixture();
  const project = guardedFixtureDirectory('oep-project-readonly-contract-');
  await f.create('project-writer', project);
  await f.create('project-lead', project, true);
  await f.create('helper-reader', project);
  const revision = (id: string) => f.store.agents().find(agent => agent.id === id)!.revision;
  f.store.updateAgent('helper-reader', revision('helper-reader'), { modelSource: provider }, 'available', false);
  assert.equal(f.folders.get('helper-reader')!.access, 'read');
  const lead = f.start('project-lead');
  type Listed = { id: string; readOnly: boolean; status: string; reason?: string; fix?: string };
  const listed = () => lead.invoke(listSpecialistsTool, {}) as Listed[];
  const targets = () => listed().filter(({ status }) => status !== 'unavailable').map(({ id, readOnly }) => [id, readOnly]).sort();
  assert.deepEqual(targets(), [[helperId, false], ['project-writer', false]]);
  const task = (specialistId: string) => ({ specialistId, requestKey: specialistId, task: 'Synthetic read-only task' });
  assert.deepEqual(lead.invoke(delegateTool, task('helper-reader')), { errorCode: 'DELEGATION_TARGET_UNAVAILABLE',
    reason: 'read-only-folder', fix: helperFix(provider, 'read-only-folder') });
  // Without an active writer the standing helper would run under the lead's read-only binding.
  f.store.updateAgent('project-writer', revision('project-writer'), null, 'available', false);
  assert.deepEqual(targets(), []);
  // The orchestrator is told why the helper is missing and how the owner fixes it (owner decision 2026-12-07).
  const [blocked] = listed();
  assert.deepEqual([listed().length, blocked.id, blocked.status, blocked.reason], [1, helperId, 'unavailable', 'read-only-folder']);
  assert.match(blocked.fix!, /read-only.*write access/);
  assert.deepEqual(lead.invoke(delegateTool, task(helperId)),
    { errorCode: 'DELEGATION_TARGET_UNAVAILABLE', reason: 'read-only-folder', fix: blocked.fix });
});

test('Main orchestrates by its delegation setting, a project assistant by its orchestration setting; the delegation setting only accepts work', {
  skip: process.platform !== 'win32',
}, async () => {
  // F7: agent_delegation_settings.enabled used to mean both "can be delegated to" and "can orchestrate", so every
  // folder-bound specialist was offered the delegation tools.
  using f = fixture();
  const project = guardedFixtureDirectory('oep-project-orchestrator-contract-');
  await f.create('project-writer', project);
  await f.create('project-lead', project, true);
  const ledger = f.store.delegations;
  assert.equal(ledger.activeOrchestrator('main'), true);
  assert.equal(ledger.activeOrchestrator('project-lead'), true);
  assert.equal(ledger.activeOrchestrator('project-writer'), false);
  assert.deepEqual(f.start('project-writer').invoke(listSpecialistsTool, {}), { errorCode: 'DELEGATION_FORBIDDEN' });
  assert.equal(f.store.agentBindings('project-lead').orchestrationEnabled, true);
  assert.equal(f.store.agentBindings('project-writer').orchestrationEnabled, false);
  const revision = (id: string) => f.store.agents().find(agent => agent.id === id)!.revision;
  // Not accepting delegated work leaves the designation alone, and the other way round.
  f.store.updateAgent('project-lead', revision('project-lead'), { delegationEnabled: false }, 'available', false);
  assert.equal(ledger.activeOrchestrator('project-lead'), true);
  // The list inside a project (Main's own list leaves out project orchestrators, owner decision 2026-12-09).
  assert.equal(ledger.specialists(false, false).some(({ id }) => id === 'project-lead'), false);
  f.store.updateAgent('project-writer', revision('project-writer'), { orchestrationEnabled: true }, 'available', false);
  assert.equal(ledger.activeOrchestrator('project-writer'), true);
  assert.equal(ledger.specialists(false, false).some(({ id }) => id === 'project-writer'), true);
  assert.equal(ledger.specialists().some(({ id }) => id === 'project-writer'), false, 'the folder writer is a project orchestrator');
  // Main keeps orchestrating by its own delegation setting.
  f.store.updateAgent('main', revision('main'), { delegationEnabled: false }, 'available', false);
  assert.equal(ledger.activeOrchestrator('main'), false);
});

test('a folder-bound assistant orchestrates by default, and an explicit "off" is respected', {
  skip: process.platform !== 'win32',
}, async () => {
  // Owner decision 2026-12-07: a colleague's project assistant answered that it had no sub-agent tool, because
  // orchestration was a hidden setting that was off by default.
  using f = fixture();
  const project = guardedFixtureDirectory('oep-project-default-orchestrator-');
  await f.create('project-writer', project, 'default');
  const ledger = f.store.delegations;
  assert.equal(ledger.activeOrchestrator('project-writer'), true);
  assert.equal(f.store.agentBindings('project-writer').orchestrationEnabled, true);
  const listed = f.start('project-writer').invoke(listSpecialistsTool, {}) as { id: string }[];
  assert.deepEqual(listed.map(({ id }) => id), [helperId]);
  // Not bound to a folder: the setting reads on, but the delegation service offers no project tools.
  await f.create('unbound', undefined, 'default');
  assert.equal(f.store.agentBindings('unbound').orchestrationEnabled, true);
  assert.deepEqual(f.start('unbound').invoke(listSpecialistsTool, {}), { errorCode: 'DELEGATION_FORBIDDEN' });
  const revision = (id: string) => f.store.agents().find(agent => agent.id === id)!.revision;
  f.store.updateAgent('project-writer', revision('project-writer'), { orchestrationEnabled: false }, 'available', false);
  assert.equal(ledger.activeOrchestrator('project-writer'), false);
  assert.equal(f.store.agentBindings('project-writer').orchestrationEnabled, false);
  assert.deepEqual(f.start('project-writer').invoke(listSpecialistsTool, {}), { errorCode: 'DELEGATION_FORBIDDEN' });
  f.store.updateAgent('project-writer', revision('project-writer'), { orchestrationEnabled: true }, 'available', false);
  assert.equal(ledger.activeOrchestrator('project-writer'), true);
});

test('a project orchestrator is told why a helper is not ready and how to fix it', {
  skip: process.platform !== 'win32',
}, async () => {
  const status: Status = { installation: 'detected', login: 'signedIn' };
  using f = fixture(status);
  const project = guardedFixtureDirectory('oep-project-helper-ready-');
  await f.create('project-lead', project, 'default');
  const lead = f.start('project-lead');
  type Listed = { id: string; status: string; provider?: string; reason?: string; fix?: string };
  const helper = () => (lead.invoke(listSpecialistsTool, {}) as Listed[]).find(({ id }) => id === helperId)!;
  const task = { specialistId: helperId, requestKey: randomUUID(), task: 'Turn the synthetic program into a plugin.' };
  assert.equal(helper().status, 'available');
  const cases: [Partial<Status>, boolean, string, RegExp][] = [
    [{ installation: 'unknown', login: 'unknown' }, true, 'not-checked', /Recheck all/],
    [{ installation: 'missing', login: 'unknown' }, true, 'not-installed', /not installed.*Recheck all/],
    [{ installation: 'detected', login: 'signedOut' }, true, 'not-signed-in', /not signed in.*LLM Provider/],
    [{ installation: 'detected', login: 'signedIn' }, false, 'turned-off', /turned off.*Enable it/],
  ];
  for (const [change, enabled, reason, fix] of cases) {
    Object.assign(status, change);
    f.store.external.saveSettings({ ...f.store.external.settings(provider), enabled });
    const entry = helper();
    assert.deepEqual([entry.status, entry.provider, entry.reason], ['unavailable', provider, reason], reason);
    assert.match(entry.fix!, fix, reason);
    assert.match(entry.fix!, /Claude Code/, reason);
    // This fixture's helper skips the CLI readiness check when it admits work, so only the setting refuses here.
    if (enabled) continue;
    const refused = lead.invoke(delegateTool, task) as { errorCode: string; reason?: string; fix?: string };
    assert.deepEqual(refused, { errorCode: 'external-disabled', reason, fix: entry.fix }, reason);
  }
  // Main's listing is unchanged: a helper that is not ready is left out.
  const main = f.start('main').invoke(listSpecialistsTool, {}) as Listed[];
  assert.equal(main.some(({ id }) => id === helperId), false);
});

// Owner rule 2026-12-07 (review M2): a project marked 機密專案 never reaches an external helper, whichever way the turn
// arrives. A Telegram conversation has no project binding of its own, so the assistant's folder decides.
test('a confidential project refuses external helpers for Telegram and Web turns alike', { skip: process.platform !== 'win32' }, async () => {
  using f = fixture();
  const project = guardedFixtureDirectory('oep-confidential-contract-');
  f.store.createAgent(f.store.agentCreation('secret-project', { name: 'secret-project' }, () => {}));
  await f.folders.configure('secret-project', { ...folderSettings, classification: 'confidential', path: project },
    seal => f.store.updateAgent('secret-project', 1, { orchestrationEnabled: false }, 'available', false, seal));
  const agent = f.store.agents().find(({ id }) => id === 'secret-project')!;
  f.store.updateAgent(agent.id, agent.revision, { modelSource: provider }, 'available');
  const workspaceID = f.store.defaultWorkspace(agent.id)!;
  const telegram: WebSession = { id: randomUUID(), upstreamID: randomUUID(), agent: 'inspector', alias: 'synthetic',
    project: 'default', createdAt: Date.now() };
  f.store.createSession(telegram, { agentId: agent.id, workspaceID, accountId: 'synthetic-bot', conversationKey: 'synthetic-chat',
    bindingRevision: 1 } as never);
  const web = f.start(agent.id).session;
  for (const session of [telegram, web]) {
    assert.equal(f.store.sessionOwner(session)?.origin, session === telegram ? 'channel' : 'web');
    await assert.rejects(externalTurnSnapshot(f.store, f.store, session, provider,
      { id: randomUUID(), text: 'Synthetic confidential question', attachments: [], workbook: false },
      undefined, new AttachmentService(f.store), project, AbortSignal.timeout(15_000)),
    (error: Error & { code?: string }) => error.code === 'external-project-confidential');
  }
});

// Review minor 3: dispatch takes the turn's snapshot again just before the helper starts, so a Telegram turn accepted
// before the owner ticked 機密專案 is refused then.
test('a Telegram turn accepted before its project became confidential is refused when it is dispatched', { skip: process.platform !== 'win32' }, async () => {
  using f = fixture();
  const project = guardedFixtureDirectory('oep-later-confidential-contract-');
  f.store.createAgent(f.store.agentCreation('later-secret', { name: 'later-secret' }, () => {}));
  const bind = (classification: 'unclassified' | 'confidential') => f.folders.configure('later-secret',
    { ...folderSettings, classification, path: project }, seal => {
      const current = f.store.agents().find(({ id }) => id === 'later-secret')!;
      return f.store.updateAgent('later-secret', current.revision, { orchestrationEnabled: false }, 'available', false, seal);
    });
  await bind('unclassified');
  const agent = f.store.agents().find(({ id }) => id === 'later-secret')!;
  f.store.updateAgent(agent.id, agent.revision, { modelSource: provider }, 'available');
  const telegram: WebSession = { id: randomUUID(), upstreamID: randomUUID(), agent: 'inspector', alias: 'synthetic',
    project: 'default', createdAt: Date.now() };
  f.store.createSession(telegram, { agentId: agent.id, workspaceID: f.store.defaultWorkspace(agent.id)!, accountId: 'synthetic-bot',
    conversationKey: 'synthetic-chat', bindingRevision: 1 } as never);
  const input = { id: randomUUID(), text: 'Synthetic question before the box was ticked', attachments: [], workbook: false };
  const snapshot = () => externalTurnSnapshot(f.store, f.store, telegram, provider, input, undefined, new AttachmentService(f.store), project,
    AbortSignal.timeout(15_000));
  assert.match((await snapshot()).digest, /^[0-9a-f]{64}$/);
  await bind('confidential');
  await assert.rejects(snapshot(), (error: Error & { code?: string }) => error.code === 'external-project-confidential');
});
