// Serves one custom MCP server on this process's stdin and stdout: a local program started with the given environment
// and working folder, or a remote server reached over HTTPS. Every line written out is JSON with the secret values
// masked. Used by custom-mcp-stdio.mjs (the Gateway broker's local servers) and plugin-mcp-launcher.mjs (plugin servers
// of a Claude Code helper run).
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { sendRemoteMcp } from './custom-mcp-remote.mjs';

/** The variables a local server inherits from the process that starts it; everything else is set explicitly. */
export const essentialEnvironment = /^(?:SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATH|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i;
/** Names a server's own environment may not set: they change how programs and modules load. */
export const blockedEnvironment =
  /^(?:PATH|PATHEXT|COMSPEC|SYSTEMROOT|SYSTEMDRIVE|WINDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|PSMODULEPATH|PYTHON.*|NODE_.*|BUN_.*|DENO_.*|LD_.*|DYLD_.*|OPENCODE_.*|OEP_.*)$/i;
export const allowedName = (name) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) && !blockedEnvironment.test(name);

/**
 * `server` is a stored custom MCP definition. `env` is the whole environment of a local program, `headers` the secret
 * headers of a remote one, `secrets` the values to mask, and `cwd` the local program's working folder (inherited when
 * left out).
 */
export async function serveMcp({ server, env = {}, headers = {}, secrets = [], cwd }) {
  const sensitive = secrets.filter(Boolean).flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
  async function write(line) {
    let normalized;
    try { normalized = JSON.stringify(JSON.parse(line)); } catch { return; }
    for (const value of sensitive) normalized = normalized.replaceAll(value, '[已隱藏]');
    if (sensitive.some((value) => normalized.includes(value))) return;
    try { JSON.parse(normalized); } catch { return; }
    if (!process.stdout.write(normalized + '\n')) await new Promise((resolve) => process.stdout.once('drain', resolve));
  }

  if (server.transport === 'remote') {
    const session = {};
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      const message = JSON.parse(line);
      const phase = message.method === 'initialize' ? 'startup' :
        message.method?.endsWith('/list') ? 'catalog' : 'execution';
      try {
        const reply = await sendRemoteMcp(server, message, session, headers, AbortSignal.timeout(server.timeouts[phase]));
        if (reply) await write(JSON.stringify(reply));
      } catch (error) {
        if (message.id !== undefined) {
          await write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } }));
        }
      }
    }
    return;
  }
  const { command } = server;
  const child = spawn(command[0], command.slice(1), { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], ...(cwd && { cwd }) });
  child.once('error', () => process.exit(1));
  child.once('exit', (code) => { process.exitCode = code === 0 ? 0 : 1; process.stdin.destroy(); });
  child.stdin.on('error', () => child.kill());
  process.stdin.pipe(child.stdin);
  let pending = Buffer.alloc(0);
  for await (const chunk of child.stdout) {
    pending = Buffer.concat([pending, chunk]);
    let newline;
    while ((newline = pending.indexOf(10)) !== -1) {
      if (newline > 1024 * 1024) { child.kill(); break; }
      await write(pending.subarray(0, newline).toString('utf8'));
      pending = pending.subarray(newline + 1);
    }
    if (pending.length > 1024 * 1024) { child.kill(); break; }
  }
}
