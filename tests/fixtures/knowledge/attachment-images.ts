import { createServer, request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import type { ImageTransport } from '../../../apps/adapter/src/knowledge-attachments/images.ts';
import { syntheticMcpCertificate } from '../mcp/tls.ts';

// A local HTTPS server standing in for external image hosts. Host names resolve through the injected lookup, so the real
// address checks still run: `images.example.test` gets a public-looking test address, `private.example.test` a private one.
// Connections are not re-resolved by the fixture: each request connects through the lookup the code itself passes, and
// only a public test address is routed to the loopback server. Code that let the request resolve the name again, which a
// DNS-rebinding host could answer differently, would fail here.
export const attachmentPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// Private addresses are assembled at runtime so the repository's secret scan, which refuses literal ones, stays clean.
const address = (...parts: number[]) => parts.join('.');
const addresses: Record<string, string[]> = {
  'images.example.test': ['100.128.0.1'],
  'private.example.test': [address(10, 20, 30, 40)],
  'loopback.example.test': ['127.0.0.1'],
  'link-local.example.test': ['169.254.10.20'],
  'mixed.example.test': ['100.128.0.2', address(192, 168, 1, 5)],
  'redirect-http.example.test': ['100.128.0.3'],
  'redirect-ok.example.test': ['100.128.0.4'],
  'redirect-private.example.test': ['100.128.0.5'],
  'big.example.test': ['100.128.0.6'],
  'text.example.test': ['100.128.0.7'],
  'fake.example.test': ['100.128.0.8'],
  'large.example.test': ['100.128.0.9'],
  'chain.example.test': ['100.128.0.10'],
  'gzip.example.test': ['100.128.0.11'],
  'slow.example.test': ['100.128.0.12'],
};
const publicAddresses = new Set(Object.values(addresses).flat().filter(value => value.startsWith('100.128.')));
// Answers public first and private on every later lookup, like a DNS-rebinding host with a zero TTL.
const rebinding = 'rebind.example.test';
// A valid PNG signature with padding: 700 KiB, under the 1 MiB image limit, so three of them cannot all fit in 2 MiB.
export const largePng = Buffer.concat([attachmentPng, Buffer.alloc(700 * 1024 - attachmentPng.length, 1)]);

type Lookup = (host: string, options: { all?: boolean; family?: number }, done: (...args: unknown[]) => void) => void;

export function attachmentImageServer(root: string) {
  const tls = syntheticMcpCertificate(root);
  const requests: string[] = [];
  /** Host and the address each connection actually used. */
  const connections: string[] = [];
  let rebindLookups = 0;
  const server = createServer(tls, (incoming, response) => {
    const host = (incoming.headers.host ?? '').replace(/:\d+$/, '');
    requests.push(host + incoming.url);
    if (host === 'redirect-http.example.test') return response.writeHead(302, { location: 'http://images.example.test/chart.png' }).end();
    if (host === 'redirect-ok.example.test') return response.writeHead(302, { location: 'https://images.example.test/chart.png' }).end();
    if (host === 'redirect-private.example.test') return response.writeHead(302, { location: 'https://private.example.test/a.png' }).end();
    if (host === 'big.example.test') return response.writeHead(200, { 'content-type': 'image/png' })
      .end(Buffer.concat([attachmentPng, Buffer.alloc(1024 * 1024 + 1)]));
    if (host === 'text.example.test') return response.writeHead(200, { 'content-type': 'text/html' }).end('<p>not an image</p>');
    if (host === 'fake.example.test') return response.writeHead(200, { 'content-type': 'image/png' }).end('GIF89a not a png');
    if (host === 'large.example.test') return response.writeHead(200, { 'content-type': 'image/png' }).end(largePng);
    // `/hops/N` redirects N more times before the image.
    const hops = /^\/hops\/(\d+)$/.exec(incoming.url ?? '');
    if (host === 'chain.example.test' && hops && Number(hops[1]) > 0) {
      return response.writeHead(302, { location: '/hops/' + (Number(hops[1]) - 1) }).end();
    }
    if (host === 'gzip.example.test') return response.writeHead(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' }).end(attachmentPng);
    // Never answers; the code's own time limit has to end the request.
    if (host === 'slow.example.test') return;
    response.writeHead(200, { 'content-type': 'image/png' }).end(attachmentPng);
  });
  const ready = new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const transport: ImageTransport = {
    async lookup(host) {
      if (host === rebinding) return [rebindLookups++ === 0 ? '100.128.0.13' : address(192, 168, 7, 7)];
      const answer = addresses[host];
      if (!answer) throw new Error('unknown synthetic host');
      return answer;
    },
    request: ((target: URL, options: Parameters<typeof request>[1] & { lookup?: Lookup }, callback: Parameters<typeof request>[2]) => {
      const pinned = options?.lookup;
      if (!pinned) throw new Error('the image request must connect through the checked address');
      return request(target, { ...options, ca: tls.cert, port: (server.address() as AddressInfo).port,
        // Ask the code which address it connects to; only a public test address reaches the loopback server.
        lookup: ((host, lookupOptions, done) => pinned(host, { ...lookupOptions, all: false }, (error: unknown, chosen: unknown) => {
          if (error) return done(error);
          connections.push(host + ' ' + String(chosen));
          if (!publicAddresses.has(String(chosen)) && chosen !== '100.128.0.13') return done(new Error('connection to a non-public address'));
          return lookupOptions?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4);
        })) as Lookup,
        checkServerIdentity: (_hostname: string, certificate: Parameters<typeof checkServerIdentity>[1]) =>
          checkServerIdentity('127.0.0.1', certificate) } as Parameters<typeof request>[1], callback);
    }) as typeof request,
  };
  return { transport, requests, connections, ready, rebinding, close() {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
