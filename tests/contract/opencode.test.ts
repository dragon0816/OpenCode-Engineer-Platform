import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OpenCodeClient } from '@opencode/client';
import { brokerMcpName } from '../../apps/adapter/src/opencode/permissions.ts';
import { awaitBrokerReady, createSession, latestMessages, settledSubmissionCount, submitOnce, withReadyPeer } from '../../apps/adapter/src/opencode/sessions.ts';
import { waitForOutcome } from '../../apps/adapter/src/opencode/reconcile.ts';
import { PeerOwnershipTimeout } from '../../scripts/phase0/probe-listeners.ts';
import { ProbeTransportError } from '../../scripts/phase0/probe-http.ts';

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

test('reply verification reads across transcript pages until it finds the submitted user message', async () => {
  const cursors: (string | undefined)[] = [];
  const client = { message: { list: async ({ cursor }: { cursor?: string }) => {
    cursors.push(cursor);
    return cursor ? { data: [{ id: 'msg_test', type: 'user' }], cursor: { next: 'older' } }
      : { data: [{ id: 'msg_answer', type: 'assistant', finish: 'stop' }], cursor: { next: 'next' } };
  } } } as unknown as OpenCodeClient;
  const messages = await latestMessages(client, 'ses_test', 'msg_test');
  assert.deepEqual(messages.map(({ id }) => id), ['msg_answer', 'msg_test']);
  assert.deepEqual(cursors, [undefined, 'next']);
});

test('cold MCP startup reconnects a socket that failed verification before sending prompt bytes', async () => {
  const directory = process.cwd();
  let listings = 0;
  let sockets = 0;
  let submissions = 0;
  const missedPeer = () => Object.assign(new Error('transport'), {
    name: 'ClientError', reason: 'Transport', cause: new PeerOwnershipTimeout(),
  });
  const client = {
    mcp: { list: async () => {
      if (++listings === 1) throw missedPeer();
      return { location: { directory }, data: [{ name: brokerMcpName, status: { status: 'connected' } }] };
    } },
    session: { prompt: async ({ id, sessionID }: { id: string; sessionID: string }) => {
      if (++sockets === 1) throw missedPeer();
      submissions++;
      return { id, sessionID };
    } },
  } as unknown as OpenCodeClient;
  await awaitBrokerReady(client, directory, AbortSignal.timeout(5_000));
  assert.equal(listings, 2);
  assert.equal(await submitOnce(client, { id: 'msg_test', sessionID: 'ses_test', text: 'Synthetic' }), 'accepted');
  assert.equal(sockets, 2);
  assert.equal(submissions, 1);
  let permissionUpdates = 0;
  await withReadyPeer(async () => { permissionUpdates++; }, AbortSignal.timeout(500));
  assert.equal(permissionUpdates, 1);
});

test('a session is created again only after a peer check that ended before any request byte', async () => {
  const profile = { agent: 'inspector', location: { directory: 'workspace' }, model: { id: 'contract-model', providerID: 'oep-relay' } };
  const missedPeer = () => Object.assign(new Error('transport'), {
    name: 'ClientError', reason: 'Transport', cause: new PeerOwnershipTimeout(),
  });
  let attempts = 0;
  const busy = { session: { create: async () => {
    // Two delegations that start together each check a new connection; one check runs past its time.
    if (++attempts === 1) throw missedPeer();
    return { ...profile, id: 'ses_created' };
  } } } as unknown as OpenCodeClient;
  assert.equal(await createSession(busy, 'workspace', 'inspector', 'contract-model'), 'ses_created');
  assert.equal(attempts, 2);

  // A request that may have reached OpenCode is never sent again: a second session would be left behind.
  let sent = 0;
  const lost = { session: { create: async () => {
    sent++;
    throw Object.assign(new Error('transport'), { name: 'ClientError', reason: 'Transport', cause: new ProbeTransportError() });
  } } } as unknown as OpenCodeClient;
  await assert.rejects(createSession(lost, 'workspace', 'inspector', 'contract-model'), { name: 'ClientError' });
  assert.equal(sent, 1);

  // The caller's stop ends the wait for a peer that never verifies.
  const stop = new AbortController();
  let checks = 0;
  const never = { session: { create: async () => {
    if (++checks === 2) stop.abort(new Error('stopped'));
    throw missedPeer();
  } } } as unknown as OpenCodeClient;
  await assert.rejects(createSession(never, 'workspace', 'inspector', 'contract-model', undefined, stop.signal), /stopped/);
  assert.equal(checks, 2);
});

test('turn cancellation aborts both in-flight submission checks', async (t) => {
  const stop = new AbortController();
  const started = Promise.withResolvers<void>();
  const interrupted: string[] = [];
  let requests = 0;
  const waitForAbort = (name: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      interrupted.push(name);
      reject(signal.reason);
    }, { once: true });
    if (++requests === 2) started.resolve();
  });
  const client = {
    session: { inbox: { list: (_: unknown, options: { signal: AbortSignal }) => waitForAbort('inbox', options) } },
    message: { list: (_: unknown, options: { signal: AbortSignal }) => waitForAbort('messages', options) },
    permission: { list: async () => [] },
  } as unknown as OpenCodeClient;
  const reason = new Error('Synthetic turn cancellation');
  const outcome = waitForOutcome(client, 'ses_test', undefined, 5_000, stop.signal, 'msg_test');
  const rejected = assert.rejects(outcome, error => error === reason);
  t.after(() => stop.abort(reason));
  await started.promise;
  stop.abort(reason);
  await rejected;
  assert.deepEqual(interrupted.sort(), ['inbox', 'messages']);
});

test('a missed peer or interrupted socket observation leaves an active tool running', async () => {
  let observed = 0;
  const client = {
    session: { get: async () => ({ outcome: 'succeeded' }), active: async () => observed === 3 ? { ses_test: true } : {} },
    permission: { list: async () => {
      if (++observed === 1) {
        throw Object.assign(new Error('Transport', { cause: new PeerOwnershipTimeout() }), {
          name: 'ClientError', reason: 'Transport',
        });
      }
      if (observed === 2) throw new ProbeTransportError();
      return [];
    } },
  } as unknown as OpenCodeClient;
  assert.equal(await waitForOutcome(client, 'ses_test'), 'succeeded');
  assert.equal(observed, 4);
  const unrelated = new ProbeTransportError('OpenCode listener ownership not verified');
  client.permission.list = async () => { throw unrelated; };
  await assert.rejects(waitForOutcome(client, 'ses_test'), error => error === unrelated);
});

test('a slow peer check after the outcome re-verifies the submission and reply reads instead of ending the turn', async () => {
  // A busy computer can make the netstat peer check miss its 750 ms budget. The guard fails before sending any bytes.
  const missedPeer = () => Object.assign(new Error('Transport', { cause: new PeerOwnershipTimeout() }), {
    name: 'ClientError', reason: 'Transport',
  });
  let inboxReads = 0;
  let messageReads = 0;
  const client = {
    session: { inbox: { list: async () => {
      if (++inboxReads === 1) throw missedPeer();
      return [];
    } } },
    message: { list: async ({ type }: { type?: string }) => {
      if (++messageReads === 1) throw missedPeer();
      return type === 'user' ? { data: [{ id: 'msg_test', type: 'user' }] } :
        { data: [{ id: 'msg_reply', type: 'assistant' }, { id: 'msg_test', type: 'user' }] };
    } },
  } as unknown as OpenCodeClient;
  assert.deepEqual(await settledSubmissionCount(client, 'ses_test', 'msg_test', AbortSignal.timeout(5_000)), { inbox: 0, messages: 1 });
  assert.equal(inboxReads, 2);
  messageReads = 0;
  assert.deepEqual((await latestMessages(client, 'ses_test')).map(({ id }) => id), ['msg_reply', 'msg_test']);
  assert.equal(messageReads, 2);
  const unrelated = new ProbeTransportError('OpenCode listener ownership not verified');
  client.message.list = async () => { throw unrelated; };
  await assert.rejects(settledSubmissionCount(client, 'ses_test', 'msg_test', AbortSignal.timeout(5_000)), error => error === unrelated);
  await assert.rejects(latestMessages(client, 'ses_test'), error => error === unrelated);
});
