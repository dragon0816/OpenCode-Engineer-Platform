import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowedModelTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { proposalTools } from '../../apps/adapter/src/opencode/product-tools.ts';
import { ChatProposals, proposalActions, type ProposalAction } from '../../apps/adapter/src/runs/chat-proposals.ts';

const testInputs: Record<ProposalAction, object> = {
  project: { name: 'Synthetic project' },
  skill: { source: { type: 'folder', folder: 'synthetic-folder' } },
  application: { source: { type: 'local', file: 'synthetic-attachment' } },
  workflow: { source: { type: 'download', url: 'https://example.invalid/workflow.json' } },
  knowledge: { source: { type: 'git', url: 'https://example.invalid/synthetic.git' } },
  mcp: { source: { type: 'remote', url: 'https://example.invalid/mcp' } },
};

for (const [index, action] of proposalActions.entries()) test(`${action} prepare emits a scoped consent card and cannot self-approve`, async () => {
  const audit: object[] = [];
  const route = '/synthetic/' + action;
  const service = new ChatProposals(async () => ({
    route, label: 'Synthetic review', prefill: { target: 'owner-only' },
    check: input => input.approved === true,
  }), () => {}, entry => audit.push(entry));
  const tool = proposalTools[index];
  const owner = { owner: 'owner-fixture', conversation: 'chat-fixture', current: () => true };
  const input = testInputs[action];
  assert.ok(tool.validate(input));
  assert.ok(!tool.validate({ ...input, approve: true }));
  const permissions = (origin: 'channel' | 'web' | 'delegation', agentID: string, paired: boolean) =>
    allowedModelTool(sessionPermissions({ origin, agentID, ownerProductTools: paired }), tool.name);
  assert.ok(permissions('web', 'main', true));
  assert.ok(!permissions('web', 'main', false));
  assert.ok(!permissions('channel', 'main', true));
  assert.ok(!permissions('delegation', 'main', true));
  assert.ok(!permissions('web', 'specialist', true));
  const prepared = await service.prepare(action, input, owner, AbortSignal.timeout(1000));
  assert.equal(prepared.state, 'review_required');
  assert.ok('requestId' in prepared && prepared.requestId);
  assert.ok(!('continuation' in prepared));
  assert.deepEqual(service.cards(owner.owner, owner.conversation), [prepared]);
  assert.deepEqual(service.cards('other', owner.conversation), []);
  assert.throws(() => service.review(prepared.requestId, 'other'), /request_expired/);
  await assert.rejects(service.claim(prepared.requestId, owner.owner, route, { approved: true }), /consent_required/);
  const review = service.review(prepared.requestId, owner.owner);
  await assert.rejects(service.claim(review.continuation, 'other', route, { approved: true }), /consent_required/);
  await assert.rejects(service.claim(review.continuation, owner.owner, '/wrong', { approved: true }), /consent_required/);
  const [first, second] = await Promise.allSettled([
    service.claim(review.continuation, owner.owner, route, { approved: true }),
    service.claim(review.continuation, owner.owner, route, { approved: true }),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  first.value.finish(true);
  assert.equal(service.cards(owner.owner, owner.conversation)[0].state, 'applied');
  assert.deepEqual(audit.map(item => Reflect.get(item, 'event')), ['prepared', 'review_opened', 'owner_approved', 'applied']);
  assert.ok(!JSON.stringify(audit).includes('owner-only'));
});

test('expired and revoked chat proposals lose the continuation and local staging', async () => {
  let now = 1_000_000;
  let paired = true;
  const service = new ChatProposals(async () => ({ route: '/synthetic', label: 'Synthetic', prefill: {} }),
    () => {}, () => {}, () => now);
  const owner = { owner: 'owner-fixture', conversation: 'chat-fixture', current: () => paired };
  const one = await service.prepare('project', testInputs.project, owner, AbortSignal.timeout(1000));
  assert.ok('requestId' in one && one.requestId);
  now += 15 * 60_000;
  assert.throws(() => service.review(one.requestId, owner.owner), /request_expired/);
  const two = await service.prepare('project', testInputs.project, owner, AbortSignal.timeout(1000));
  assert.ok('requestId' in two && two.requestId);
  const review = service.review(two.requestId, owner.owner);
  paired = false;
  await assert.rejects(service.claim(review.continuation, owner.owner, '/synthetic'), /consent_required/);
});

test('restart restores terminal receipts and marks an interrupted apply uncertain without restoring consent', async () => {
  const audit: string[] = [];
  const create = () => new ChatProposals(async () => ({ route: '/synthetic', label: 'Synthetic', prefill: {} }),
    () => {}, row => audit.push(JSON.stringify(row)));
  const first = create();
  const owner = { owner: 'old-pair', conversation: 'a'.repeat(36), current: () => true };
  for (const finished of [true, false]) {
    const prepared = await first.prepare('project', testInputs.project, owner, AbortSignal.timeout(1000));
    assert.ok('requestId' in prepared && prepared.requestId);
    const review = first.review(prepared.requestId, owner.owner);
    const claimed = await first.claim(review.continuation, owner.owner, '/synthetic');
    if (finished) claimed.finish(true);
  }
  const restarted = create();
  restarted.recover(audit);
  const cards = restarted.cards('new-pair', owner.conversation);
  assert.deepEqual(cards.map(card => card.state), ['applied', 'outcome_unknown']);
  assert.throws(() => restarted.review(cards[0].requestId, 'new-pair'), /request_expired/);
});

test('receipts from before the Applications rename read plugin as application', () => {
  const now = Date.now();
  const conversation = 'b'.repeat(36);
  const receipt = (requestId: string, action: string, sourceType: string) => JSON.stringify({ schemaVersion: 1, requestId,
    conversation, action, sourceType, origin: 'owner-chat', event: 'applied', state: 'applied', at: now - 1000 });
  const service = new ChatProposals(async () => ({ route: '/synthetic', label: 'Synthetic', prefill: {} }), () => {}, () => {},
    () => now);
  service.recover([receipt('1'.repeat(8) + '-1111-4111-8111-' + '1'.repeat(12), 'plugin', 'local'),
    receipt('2'.repeat(8) + '-2222-4222-8222-' + '2'.repeat(12), 'builder-plugin', 'build'),
    receipt('3'.repeat(8) + '-3333-4333-8333-' + '3'.repeat(12), 'plugin', 'folder')]);
  assert.deepEqual(service.cards('owner', conversation).map(card => [card.action, card.state]),
    [['application', 'applied'], ['builder-application', 'applied']]);
  const tool = proposalTools.find(({ name }) => name === 'oep_prepare_application_install');
  assert.ok(tool?.validate({ source: { type: 'local', file: 'synthetic-attachment' } }));
  assert.equal(proposalTools.some(({ name }) => name === 'oep_prepare_plugin_install'), false);
});
