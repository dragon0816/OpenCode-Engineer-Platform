import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { listen, send } from '../../scripts/phase0/probe-http.ts';
import { ownerCheckedFetch } from '../../scripts/phase0/probe-listeners.ts';

// OpenCode requests check the server end of every new connection (a netstat run on Windows). Read-only requests reuse
// connections that already passed that check; submissions and other writes always get a new, checked connection.
test('read-only requests reuse checked connections and writes always check a new one', async () => {
  const ports = new Set<number>();
  let received = 0;
  const server = await listen(async (request, reply) => {
    received++;
    ports.add(request.socket.remotePort!);
    for await (const _ of request) { /* drain */ }
    send(reply, 200, { ok: true });
  });
  let listenerChecks = 0;
  let peerChecks = 0;
  const transport = ownerCheckedFetch(server.url, () => { listenerChecks++; return true; }, () => { peerChecks++; return true; },
    undefined, () => 750, { idleMs: 4_000 });
  try {
    for (let index = 0; index < 5; index++) assert.deepEqual(await (await transport(server.url + '/api/session/a')).json(), { ok: true });
    assert.equal(peerChecks, 1, 'sequential reads share one checked connection');
    assert.equal(listenerChecks, 1);
    await Promise.all([0, 1, 2].map(async () => (await transport(server.url + '/api/session/a/inbox')).json()));
    const afterParallel = peerChecks;
    assert.ok(afterParallel <= 3, 'parallel reads open at most one connection each');
    await Promise.all([0, 1, 2].map(async () => (await transport(server.url + '/api/session/a/inbox')).json()));
    assert.equal(peerChecks, afterParallel, 'the connections of earlier parallel reads are reused');
    for (let index = 0; index < 2; index++) {
      const response = await transport(server.url + '/api/session/a/prompt', { method: 'POST', body: '{}' });
      assert.equal(response.status, 200);
      await response.json();
    }
    assert.equal(peerChecks, afterParallel + 2, 'every write checks a new connection');
    assert.equal(received, 13);
  } finally { server.close(); }
});

test('a read never uses an unchecked connection and a refused check sends nothing', async () => {
  let received = 0;
  const server = await listen(async (_request, reply) => { received++; send(reply, 200, {}); });
  try {
    const refused = ownerCheckedFetch(server.url, () => true, () => false, undefined, () => 50, { idleMs: 4_000 });
    await assert.rejects(refused(server.url + '/api/session/a'), /peer ownership/);
    await assert.rejects(refused(server.url + '/api/session/a'), /peer ownership/);
    assert.equal(received, 0);
    const listenerRefused = ownerCheckedFetch(server.url, () => false, () => true, undefined, () => 750, { idleMs: 4_000 });
    await assert.rejects(listenerRefused(server.url + '/api/session/a'), /listener ownership/);
    assert.equal(received, 0);
  } finally { server.close(); }
});

test('a reused connection the server closed is replaced by a new checked one', async () => {
  let peerChecks = 0;
  const server = createServer((_request, reply) => { reply.writeHead(200, { 'content-type': 'application/json' }).end('{}'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const transport = ownerCheckedFetch(url, () => true, () => { peerChecks++; return true; }, undefined, () => 750, { idleMs: 4_000 });
  try {
    await (await transport(url + '/api/x')).json();
    server.closeIdleConnections();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal((await transport(url + '/api/x')).status, 200);
    assert.equal(peerChecks, 2);
  } finally { server.closeAllConnections(); server.close(); }
});
