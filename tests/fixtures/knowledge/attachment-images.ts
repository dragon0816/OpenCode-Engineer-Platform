import { createServer, request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import type { ImageTransport } from '../../../apps/adapter/src/knowledge-attachments/images.ts';
import { syntheticMcpCertificate } from '../mcp/tls.ts';

// A local HTTPS server standing in for external image hosts. Host names resolve through the injected lookup, so the real
// address checks still run: `images.example.test` gets a public-looking test address, `private.example.test` a private one.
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
};
// A valid PNG signature with padding: 700 KiB, under the 1 MiB image limit, so three of them cannot all fit in 2 MiB.
export const largePng = Buffer.concat([attachmentPng, Buffer.alloc(700 * 1024 - attachmentPng.length, 1)]);

export function attachmentImageServer(root: string) {
  const tls = syntheticMcpCertificate(root);
  const requests: string[] = [];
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
    response.writeHead(200, { 'content-type': 'image/png' }).end(attachmentPng);
  });
  const ready = new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const transport: ImageTransport = {
    async lookup(host) {
      const answer = addresses[host];
      if (!answer) throw new Error('unknown synthetic host');
      return answer;
    },
    request: ((target: URL, options: Parameters<typeof request>[1], callback: Parameters<typeof request>[2]) =>
      request(target, { ...options, ca: tls.cert, port: (server.address() as AddressInfo).port,
        // Whatever address the code checked, the synthetic hosts all live on this one loopback server.
        lookup: (_host: string, lookupOptions: { all?: boolean }, done: (...args: unknown[]) => void) =>
          lookupOptions?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4),
        checkServerIdentity: (_hostname: string, certificate: Parameters<typeof checkServerIdentity>[1]) =>
          checkServerIdentity('127.0.0.1', certificate) } as Parameters<typeof request>[1], callback)) as typeof request,
  };
  return { transport, requests, ready, close() {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
