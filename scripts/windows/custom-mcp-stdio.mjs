import { readFileSync } from 'node:fs';
import { allowedName, essentialEnvironment, serveMcp } from './custom-mcp-serve.mjs';

const [definition] = process.argv.slice(2);
const server = JSON.parse(readFileSync(definition, 'utf8'));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => essentialEnvironment.test(name)));
// A plugin server (外掛) starts with its literal environment: CLAUDE_PLUGIN_ROOT, CLAUDE_PLUGIN_DATA and its own values.
// The adapter left out names that change how programs load (PATH, NODE_*, PYTHON*, …); they are checked again here.
for (const [name, value] of Object.entries(server.transport === 'stdio' ? server.plainEnvironment ?? {} : {})) {
  if (allowedName(name) && typeof value === 'string' && !value.includes('\u0000')) env[name] = value;
}
const headers = {};
const values = [];
for (const { name, reference } of server.environment) {
  const value = process.env[reference];
  if (!value) process.exit(1);
  if (server.transport === 'remote') headers[name] = value;
  else env[name] = value;
  values.push(value);
}
await serveMcp({ server, env, headers, secrets: values });
