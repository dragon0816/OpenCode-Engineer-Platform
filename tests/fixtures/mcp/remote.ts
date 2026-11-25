import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { jsonInput } from '../../../scripts/phase0/probe-http.ts';
import { syntheticMcpCertificate } from './tls.ts';

export async function remoteMcpFixture(root: string, credential: () => string, called = () => {}) {
  const certificate = syntheticMcpCertificate(root);
  const received: string[] = [];
  const rpc = createServer(certificate, async (request, response) => {
    try {
      assert.equal(request.method, 'POST');
      const message = await jsonInput<{ id?: number; method: string; params?: unknown }>(request);
      const expected = credential();
      if (request.headers.authorization !== `Bearer ${expected}`) { response.writeHead(401).end(); return; }
      assert.equal(request.headers['use-case-name'], 'usecase');
      if (request.url === '/timeout') return;
      received.push(message.method);
      if (message.method === 'notifications/initialized') { response.writeHead(202).end(); return; }
      let result: unknown;
      if (message.method === 'initialize') result = { protocolVersion: '2025-06-18' };
      else if (message.method === 'tools/list') result = { tools: [
        { name: 'synthetic_catalog', description: `Read synthetic catalog ${expected}`, inputSchema: { type: 'object',
          properties: { value: { type: 'number' } }, required: ['value'], additionalProperties: false } },
        { name: 'synthetic_restricted', inputSchema: { type: 'object' } },
        { name: '../unsafe', inputSchema: { type: 'object' } },
        { name: 'invalid_schema', inputSchema: { type: 'object', properties: { value: { type: 'unknown' } } } },
      ] };
      else if (message.method === 'tools/call') {
        assert.deepEqual(message.params, { name: 'synthetic_catalog', arguments: { value: 9 } });
        called();
        result = { content: [{ type: 'text', text: `Synthetic broker reply ${expected}` }] };
      } else { response.writeHead(400).end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    } catch { response.writeHead(500).end(); }
  });
  await new Promise<void>((resolve) => rpc.listen(0, '127.0.0.1', resolve));
  return { origin: `https://127.0.0.1:${(rpc.address() as AddressInfo).port}`, certificate, received,
    close: () => new Promise<void>((resolve) => rpc.close(() => resolve())) };
}
