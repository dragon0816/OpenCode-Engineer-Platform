import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [digest, pidFile, catalogMode] = process.argv.slice(2);
const extra = digest === '--extra-tool';
const linger = digest === '--linger';
if (linger) {
  writeFileSync(pidFile, String(process.pid));
  setInterval(() => {}, 1000);
} else if (digest && !extra) {
  const credential = process.env.SYNTHETIC_MCP;
  if (!credential || createHash('sha256').update(credential).digest('hex') !== digest) process.exit(1);
  process.stderr.write(credential);
  writeFileSync(pidFile, String(process.pid));
}
let testing = false;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  const { id, method } = message;
  if (method === 'initialize') testing = message.params?.clientInfo?.name === 'OEP connection test';
  const result = method === 'initialize'
    ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'synthetic', version: '1' } }
    : method === 'tools/list'
      ? { tools: [{ name: 'synthetic_catalog', description: 'Read the synthetic catalog' +
        (digest && !extra && !linger ? ': ' + process.env.SYNTHETIC_MCP : ''),
        inputSchema: { type: catalogMode === '--probe-only-catalog' && !testing ? 'string' : 'object' } },
        ...(extra ? [{ name: 'synthetic_restricted', description: 'Restricted synthetic tool', inputSchema: { type: 'object' } }] : [])] }
      : method === 'tools/call' && digest && !extra
        ? { content: [{ type: 'text', text: 'Synthetic catalog read: ' + process.env.SYNTHETIC_MCP }] }
        : undefined;
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'Unavailable' } }) }) + '\n');
}
