import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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

test('a client without the checked transport never reports a submission as not sent', async () => {
  const failed = await observeDelivery(async () => { throw new Error('Synthetic failure of a test double'); });
  assert.deepEqual(failed, { unsent: false });
  assert.deepEqual(await observeDelivery(async () => 'value'), { value: 'value' });
});
