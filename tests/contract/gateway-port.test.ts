import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { networkInterfaces } from 'node:os';
import { test } from 'node:test';
import { chooseGatewayPort } from '../../apps/adapter/src/llm-gateway/port.ts';

async function withListener(host: string, check: (port: number) => Promise<void>) {
  const child = spawn(process.execPath, ['-e', `
    const server = require('node:net').createServer(socket => socket.destroy());
    process.on('disconnect', () => process.exit());
    server.listen({ port: 0, host: process.argv[1], exclusive: true }, () => process.send(server.address().port));
  `, host], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  const exited = once(child, 'exit');
  try {
    const [port] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(5_000) }),
      exited.then(([code]) => { throw new Error(`Test listener exited before binding (${code})`); }),
    ]);
    assert.equal(typeof port, 'number');
    await check(port);
    return port;
  } finally {
    if (child.connected) child.disconnect();
    await exited;
  }
}

async function assertFallback(port: number) {
  const chosen = await chooseGatewayPort(port);
  assert.ok(chosen && chosen >= 4100 && chosen <= 4199);
  assert.notEqual(chosen, port);
}

test('the Gateway probe rejects an occupied loopback port and accepts it after release', async () => {
  const port = await withListener('127.0.0.1', assertFallback);
  assert.equal(await chooseGatewayPort(port), port);
});

test('the Gateway probe rejects a wildcard listener in a separate process', async () => {
  await withListener('0.0.0.0', assertFallback);
});

const lan = Object.values(networkInterfaces()).flatMap(addresses => addresses ?? [])
  .find(({ family, internal }) => family === 'IPv4' && !internal);
test('the Gateway probe rejects a listener bound only to a LAN interface', { skip: !lan }, async () => {
  await withListener(lan!.address, assertFallback);
});
