import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { delegateTool, delegationResultTool, listSpecialistsTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { DelegationService } from '../../apps/adapter/src/runs/delegation.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { WebStore, type WebSession } from '../../apps/adapter/src/runs/web-store.ts';
import { dataDirectory } from '../e2e/test-data.ts';

// A Telegram turn runs in the channel store, which has no assistant settings tables. Delegation must read the
// assistant's model source and orchestration settings from the central Web store (regression of 2026-12-07).
function fixture() {
  const root = dataDirectory();
  const central = new WebStore(join(root, 'web.sqlite'));
  const telegram = new WebStore(join(root, 'telegram-chat.sqlite'));
  const dispatcher = new Dispatcher(central.workItems);
  const service = new DelegationService(central, root, dispatcher);
  const attachments = new AttachmentService(telegram);
  const channel = { agentId: 'main', accountId: 'synthetic-account', bindingRevision: 1, conversationKey: 'synthetic:1' };
  const start = (text = 'Owner asks BI for the synthetic weekly summary.') => {
    const workspaceID = central.defaultWorkspace('main')!;
    const session: WebSession = { id: randomUUID(), upstreamID: randomUUID(), agent: 'inspector', alias: 'synthetic',
      project: 'default', createdAt: Date.now() };
    telegram.createSession(session, { ...channel, workspaceID });
    const input = { id: randomUUID(), text, attachments: [], workbook: false };
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    // A channel turn is queued in the central work items and recorded in the channel store, as ChatService does.
    dispatcher.items.enqueue({ agentId: 'main', source: 'direct', sourceKey: 'channel:' + input.id, effectClass: 'write',
      run: { store: 'channel', id: input.id }, payload: { kind: 'chat', sessionId: session.id, input, channel } });
    telegram.saveTurn(session.id, { id: input.id, mode: 'web-chat', state: 'accepted', createdAt: Date.now(),
      workspace: root, alias: session.alias, sessionID: session.upstreamID, retries: 0, errors: [] }, hash);
    assert.ok(central.workItems.claim(item => item.runId === input.id));
    telegram.change(input.id, 'running');
    const turn = { store: telegram, session, input, channel, attachments, workspace: () => root };
    return { session, input, invoke: (tool: string, args: Record<string, unknown>) =>
      service.invoke(tool, args, turn, new AbortController().signal) };
  };
  return { central, telegram, start, [Symbol.dispose]: () => { telegram.close(); central.close(); } };
}

test('Telegram Main lists and delegates to OEP specialists with settings from the central store', () => {
  using f = fixture();
  const turn = f.start();
  const specialists = turn.invoke(listSpecialistsTool, {}) as { id: string }[] | { errorCode: string };
  assert.ok(Array.isArray(specialists), `listing failed: ${JSON.stringify(specialists)}`);
  assert.ok(specialists.some(({ id }) => id === 'bi'));
  const receipt = turn.invoke(delegateTool, { specialistId: 'bi', requestKey: 'synthetic-weekly', task: 'Summarize the synthetic week.' }) as
    { delegationId?: string; errorCode?: string };
  assert.equal(receipt.errorCode, undefined);
  assert.ok(receipt.delegationId);
  const row = f.central.delegations.get(receipt.delegationId)!;
  assert.equal(row.targetAgentId, 'bi');
  assert.equal(row.parentSessionId, turn.session.id);
  assert.equal(row.parentStore, 'channel');
  assert.ok(turn.invoke(delegationResultTool, { delegationId: receipt.delegationId }));
});

test('Telegram Main delegation follows the model source saved in the central store', () => {
  using f = fixture();
  const main = f.central.agents().find(({ id }) => id === 'main')!;
  f.central.updateAgent('main', main.revision, { modelSource: 'claude_code' }, 'available');
  assert.deepEqual(f.start().invoke(listSpecialistsTool, {}), { errorCode: 'DELEGATION_FORBIDDEN' });
});
