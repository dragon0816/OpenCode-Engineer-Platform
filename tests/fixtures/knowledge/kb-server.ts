import assert from 'node:assert/strict';
import { createServer, request, type RequestListener } from 'node:http';
import type { Server as NetServer } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { loopback, readSecrets, type Config } from '../../../apps/kb-server/src/config.ts';

export const tunnelHost = 'kb.example.com';
export const tunnelPeer = '203.0.113.12';

export async function listen(server: NetServer, port = 0) {
  await new Promise<void>((finish, reject) => {
    server.once('error', reject);
    server.listen(port, loopback, finish);
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return address.port;
}

export function close(server: NetServer & { closeAllConnections(): void }) {
  return new Promise<void>(finish => { server.close(() => finish()); server.closeAllConnections(); });
}

export async function reservePorts(count: number) {
  const servers = Array.from({ length: count }, () => createServer());
  const ports = await Promise.all(servers.map(server => listen(server)));
  await Promise.all(servers.map(close));
  return ports;
}

export function tunnelHop(port: number, hostname = tunnelHost, reject?: (url: string) => number | undefined): RequestListener {
  return (req, res) => {
    const status = reject?.(req.url ?? '') ?? (Number(req.headers['content-length']) > 100_000_000 ? 413 : undefined);
    if (status) { res.writeHead(status, { Connection: 'close' }).end(); return; }
    const upstream = request({ hostname: loopback, port, path: req.url, method: req.method,
      headers: { ...req.headers, host: hostname, 'x-forwarded-proto': 'https',
        'cf-connecting-ip': tunnelPeer, 'x-forwarded-for': '198.51.100.8, ' + tunnelPeer },
    }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      void pipeline(response, res).catch(() => {});
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    upstream.flushHeaders();
    void pipeline(req, upstream).catch(() => {});
  };
}

export async function operator(config: Config, route: string, name?: string) {
  const response = await fetch(config.internalOrigin + '/control/member' + route, {
    method: name === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + readSecrets(config).control,
      ...(name !== undefined && { 'content-type': 'application/json' }) },
    ...(name !== undefined && { body: JSON.stringify({ name }) }),
  });
  return { status: response.status, body: await response.json() };
}
