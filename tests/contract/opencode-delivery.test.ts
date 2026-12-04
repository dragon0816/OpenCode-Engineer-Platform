import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { test } from 'node:test';
import { observeDelivery, openCodeEndpoint } from '../../apps/adapter/src/opencode/client.ts';
import { submitOnce } from '../../apps/adapter/src/opencode/sessions.ts';

// Field report on 1.0.41 (P5): a submission that never reached OpenCode was recorded as "cannot confirm" and checked
// for more than an hour. The checked transport knows whether it wrote the request to a connection at all.
test('a submission is not sent only when no byte of it left the checked OpenCode connection', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.method + ' ' + request.url);
    request.resume();
    response.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"synthetic"}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let listening = true;
  t.after(() => { if (listening) { server.closeAllConnections(); server.close(); } });
  const { port } = server.address() as AddressInfo;
  const { client } = openCodeEndpoint(port, process.pid, 'synthetic-password', () => true);
  const input = { sessionID: 'ses_synthetic', id: 'msg_' + 'a'.repeat(32), text: 'Synthetic submission' };

  // The server answers every request with an error: the POST arrived, so its outcome is uncertain, never "not sent".
  assert.equal(await submitOnce(client, input), 'indeterminate');
  assert.ok(requests.some(entry => entry.startsWith('POST ')), 'the submission reached the server: ' + requests.join(', '));
  const read = await observeDelivery(() => client.session.get({ sessionID: input.sessionID }, { signal: AbortSignal.timeout(8_000) }));
  assert.deepEqual(read, { unsent: false });

  // Nothing listens any more. The listener check fails before a connection carries the request.
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  listening = false;
  const before = requests.length;
  // A new endpoint has no connection it checked earlier. A checked spare of the first one could still take the request
  // although the server just closed it, and that write is rightly uncertain.
  const later = openCodeEndpoint(port, process.pid, 'synthetic-password', () => true);
  assert.equal(await submitOnce(later.client, input), 'unsent');
  assert.equal(requests.length, before);
});

// Field report on 1.0.42 (P5): a suspended OpenCode still accepts connections and answers nothing, so a request to it
// never completes by itself. The checked transport must end such a request when its caller gives it up; the owner's
// Stop relies on that to close a turn within its bound.
test('a request to an OpenCode that accepts the connection and never answers ends when its caller gives it up', { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
  const accepted = new Set<Socket>();
  const posted = Promise.withResolvers<'received'>();
  const submissionSession = 'ses_submission';
  const server = createServer(request => {
    request.resume();
    if (request.method === 'POST' && request.url?.includes(submissionSession)) posted.resolve('received');
  });
  server.on('connection', socket => {
    accepted.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => accepted.delete(socket));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of accepted) socket.destroy(); server.close(); });
  const { port } = server.address() as AddressInfo;
  const { client } = openCodeEndpoint(port, process.pid, 'synthetic-password', () => true);
  const sessionID = 'ses_synthetic';
  const requests: [string, (signal: AbortSignal) => Promise<unknown>][] = [
    ['a read', signal => client.session.get({ sessionID }, { signal })],
    ['an interrupt', signal => client.session.interrupt({ sessionID }, { signal })],
    ['a transcript read', signal => client.message.list({ sessionID, order: 'desc', limit: 40 }, { signal })],
  ];
  for (const [name, request] of requests) {
    const started = Date.now();
    await assert.rejects(request(AbortSignal.timeout(1_500)), name + ' is rejected');
    const took = Date.now() - started;
    assert.ok(took >= 1_000 && took < 4_000, name + ' ends with its signal: ' + took + ' ms');
  }
  assert.ok(accepted.size > 0 || server.listening, 'the server accepted the connections');
  // A submission that is given up after it was written is uncertain, never "not sent", and ends with the signal too.
  const giveUp = new AbortController();
  const submission = submitOnce(client, { sessionID: submissionSession, id: 'msg_' + 'b'.repeat(32), text: 'Synthetic submission' }, giveUp.signal);
  assert.equal(await Promise.race([posted.promise, submission]), 'received', 'the server receives the submission before cancellation');
  const started = Date.now();
  giveUp.abort();
  assert.equal(await submission, 'indeterminate');
  assert.ok(Date.now() - started < 4_000, 'the submission ends when it is given up: ' + (Date.now() - started) + ' ms');
});

test('a client without the checked transport never reports a submission as not sent', async () => {
  const failed = await observeDelivery(async () => { throw new Error('Synthetic failure of a test double'); });
  assert.deepEqual(failed, { unsent: false });
  assert.deepEqual(await observeDelivery(async () => 'value'), { value: 'value' });
});
