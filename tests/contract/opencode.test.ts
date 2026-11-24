import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OpenCodeClient } from '@opencode/client';
import { brokerMcpName } from '../../apps/adapter/src/opencode/permissions.ts';
import { awaitBrokerReady, submitOnce } from '../../apps/adapter/src/opencode/sessions.ts';

test('broker readiness waits for the built-in broker at the turn location', async () => {
  const directory = process.cwd();
  const first = Promise.withResolvers<void>();
  let calls = 0;
  let connected = false;
  const list: OpenCodeClient['mcp']['list'] = async (input) => {
    assert.deepEqual(input, { location: { directory } });
    const status = connected ? 'connected' : 'pending';
    calls++;
    if (calls === 2) first.resolve();
    return { location: { directory }, data: [
      { name: 'unrelated', status: { status: 'connected' } },
      ...(calls > 1 ? [{ name: brokerMcpName, status: { status } } as const] : []),
    ] };
  };
  const client = { mcp: { list } } as Pick<OpenCodeClient, 'mcp'>;
  let ready = false;
  const waiting = awaitBrokerReady(client, directory, AbortSignal.timeout(5_000)).then(() => { ready = true; });
  await first.promise;
  assert.equal(ready, false);
  connected = true;
  await waiting;
  assert.equal(calls, 3);

  client.mcp.list = async () => ({ location: { directory }, data: [{ name: brokerMcpName, status: { status: 'disabled' } }] });
  await assert.rejects(awaitBrokerReady(client, directory, AbortSignal.timeout(5_000)), /Tool broker unavailable/);
});

test('Reconcile a lost admission response without submitting a second time', async () => {
  let posts = 0;
  const input = { id: 'msg_test', sessionID: 'ses_test', text: 'Synthetic' };
  const client = {
    session: {
      prompt: async () => { posts++; throw new Error('lost response'); },
      inbox: { list: async () => [] },
    },
    message: { list: async () => ({ data: [{ id: input.id, type: 'user' }] }) },
  } as unknown as OpenCodeClient;
  assert.equal(await submitOnce(client, input), 'reconciled');
  assert.equal(posts, 1);
  client.message.list = async () => ({ data: [], cursor: {} });
  assert.equal(await submitOnce(client, input), 'indeterminate');
  assert.equal(posts, 2);
});
