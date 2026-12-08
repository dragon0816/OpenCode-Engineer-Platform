// Starts one MCP server of a plugin (外掛) for a Claude Code helper run (PROPOSAL_APPLICATIONS_AND_PLUGINS C.4, phase 4).
// Claude Code sees only this launcher in the plugin view's .mcp.json: `<OEP's node> <this file> <spec>`. The spec lives in
// the run's disposable Claude config folder, outside every folder the model may read, and holds what Claude Code must
// never see or expand: the program, its arguments, its environment and the secret values (claude-helper.ts).
//
// Claude Code ignores `cwd` in a plugin's .mcp.json and starts servers in the helper's work folder, which the helper writes
// and which persists across turns, and it expands `${VAR}` from its own environment. Here a local server instead
// - starts only when its program still has the SHA-256 trusted at consent;
// - runs with the plugin's stored, read-only copy as its working folder, so `python -m x`, `npx -y`, `uvx` and `uv run`
//   never resolve anything from a folder the helper can write;
// - gets the system essentials plus its own declared values, PYTHONSAFEPATH=1, and no PYTHONPATH, NODE_PATH or
//   NODE_OPTIONS, instead of the owner's whole environment.
// A remote server is reached from here over HTTPS (custom-mcp-remote.mjs, as for Gateway agents), so its address and
// headers never pass through Claude Code either. Output is masked as for Gateway servers (custom-mcp-serve.mjs).
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { allowedName, essentialEnvironment, serveMcp } from './custom-mcp-serve.mjs';

const [file] = process.argv.slice(2);
const fail = (reason) => {
  try { process.stderr.write(`OEP plugin MCP launcher: ${reason}\n`); } catch { /* Nothing else to report it to. */ }
  process.exit(1);
};
let spec;
try { spec = JSON.parse(readFileSync(file, 'utf8')); }
catch { fail('the server settings of this run are unavailable'); }
const { server, cwd, sha256 } = spec;
// Environment names of a local server, header names of a remote one; a local server's names are checked below.
const secrets = Object.entries(spec.secrets ?? {}).filter(([, value]) => typeof value === 'string' && value);
if (server?.transport === 'remote') {
  await serveMcp({ server, headers: Object.fromEntries(secrets), secrets: secrets.map(([, value]) => value) });
} else if (server?.transport === 'stdio') {
  const program = server.command?.[0];
  if (typeof program !== 'string' || !/^[a-z]:[\\/]/i.test(program) || typeof cwd !== 'string' || !/^[a-z]:[\\/]/i.test(cwd)) {
    fail('the server settings of this run are invalid');
  }
  const hash = createHash('sha256');
  try { for await (const chunk of createReadStream(program)) hash.update(chunk); }
  catch { fail('the program cannot be read'); }
  if (!/^[a-f0-9]{64}$/.test(sha256 ?? '') || hash.digest('hex') !== sha256) fail('the program changed since it was trusted');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => essentialEnvironment.test(name)));
  for (const [name, value] of [...Object.entries(spec.env ?? {}), ...secrets]) {
    if (allowedName(name) && typeof value === 'string' && !value.includes('\u0000')) env[name] = value;
  }
  // Python never adds the script's folder or the working folder to its module path; nothing names another module folder.
  env.PYTHONSAFEPATH = '1';
  await serveMcp({ server, env, cwd, secrets: secrets.map(([, value]) => value) });
} else {
  fail('the server settings of this run are invalid');
}
