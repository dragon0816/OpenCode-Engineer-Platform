// Synthetic stdio MCP server: one tool, "echo", that returns its text argument.
import { createInterface } from 'node:readline';

const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    write({ id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} },
      serverInfo: { name: 'synthetic-echo', version: '1.0.0' } } });
  } else if (message.method === 'tools/list') {
    write({ id: message.id, result: { tools: [{ name: 'echo', description: 'Echoes the text back.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
  } else if (message.method === 'tools/call') {
    write({ id: message.id, result: { content: [{ type: 'text', text: String(message.params?.arguments?.text ?? '') }] } });
  } else write({ id: message.id, error: { code: -32601, message: 'Method not found' } });
});
