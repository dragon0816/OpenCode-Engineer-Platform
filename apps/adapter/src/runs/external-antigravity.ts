import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ensureCopyDirectory } from './external-copy.ts';
import type { CliReceipt } from './external-executor.ts';
import { checkDirectory } from './workspace.ts';

const appDataName = 'antigravity-cli';
const osEnvironment = /^(?:SystemRoot|WINDIR|ComSpec|PATH|PATHEXT|ProgramFiles(?:\(x86\))?|ProgramW6432|SystemDrive)$/i;
export function antigravityProfile(root: string, owner: NodeJS.ProcessEnv) {
  const profile = ensureCopyDirectory(root, 'antigravity-profile');
  const home = ensureCopyDirectory(profile, 'home');
  const geminiRoot = join(home.root, '.gemini');
  mkdirSync(geminiRoot, { recursive: true });
  const gemini = { root: geminiRoot, inode: String(checkDirectory(geminiRoot).ino) };
  const data = ensureCopyDirectory(gemini, appDataName);
  const cwd = ensureCopyDirectory(profile, 'empty-workspace').root;
  const temp = ensureCopyDirectory(profile, 'temp').root;
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(owner)) {
    if (value !== undefined && osEnvironment.test(name)) environment[name] = value;
  }
  Object.assign(environment, { HOME: home.root, USERPROFILE: home.root, GEMINI_HOME: gemini.root,
    APPDATA: ensureCopyDirectory(profile, 'roaming').root, LOCALAPPDATA: ensureCopyDirectory(profile, 'local').root,
    TEMP: temp, TMP: temp, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  // Replace only the managed policy. Sign-in state belongs to agy and is never read by OEP.
  const scope = profile.root.replaceAll('\\', '/');
  const settings = JSON.stringify({
    auth: { type: 'oauth-personal' },
    agentMode: 'accept-edits', allowNonWorkspaceAccess: false, disableSlashCommands: true, historySize: 0,
    permissions: { deny: ['command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)',
      'read_file(' + scope + ')', 'write_file(' + scope + ')'] },
  }) + '\n';
  const pending = join(data.root, 'settings-' + randomUUID() + '.tmp');
  writeFileSync(pending, settings, { flag: 'wx' });
  try { renameSync(pending, join(data.root, 'settings.json')); }
  finally { rmSync(pending, { force: true }); }
  const selectors = ['--gemini-dir', gemini.root, '--app-data-dir', appDataName, '--include-default-customizations=false',
    '--disable-telemetry', '--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null'];
  return { cwd, environment, selectors };
}

type ObjectRecord = Record<string, unknown>;
const record = (value: unknown): ObjectRecord | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectRecord : undefined;

// ACP metadata and error text may contain account or authentication information. Only the assistant's text ever
// becomes a transcript. Filter common credential forms after assembling its chunks, before handing it to OEP.
function replyText(text: string) {
  return text.replace(/https?:\/\/(?:accounts\.google\.com|antigravity\.google\/oauth-callback)\S*/gi, '[redacted]')
    .replace(/https?:\/\/\S*[?&](?:access_token|id_token|refresh_token|code|client_id|login_hint|state)=\S*/gi, '[redacted]')
    .replace(/\b(?:ya29\.|1\/\/|4\/)[\w./~-]+|\bBearer\s+[\w./~-]+/gi, '[redacted]')
    .replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[redacted]');
}

/** One ACP connection, with a fresh session and at most one session/prompt request. */
export function antigravityExchange(cwd: string, prompt?: string) {
  const decoder = new StringDecoder('utf8');
  let buffered = '';
  let send: (message: ObjectRecord) => void;
  let end: () => void;
  let state: 'unknown' | 'signed-out' | 'ready' = 'unknown';
  let expected = 1;
  let sessionId: string | undefined;
  let reply = '';
  let completed = false;
  const finish = () => { expected = 0; end(); };
  const request = (id: number, method: string, params: ObjectRecord) => {
    expected = id;
    send({ jsonrpc: '2.0', id, method, params });
  };
  const frame = (line: string) => {
    if (!expected || !line.trim()) return;
    let message: ObjectRecord | undefined;
    try { message = record(JSON.parse(line)); }
    catch { finish(); return; }
    if (message?.jsonrpc !== '2.0') { finish(); return; }
    const { id, method } = message;
    if (typeof method === 'string') {
      if (typeof id === 'number' || typeof id === 'string') {
        // The client grants neither permission nor terminal/filesystem capabilities.
        send({ jsonrpc: '2.0', id, ...(method === 'session/request_permission'
          ? { result: { outcome: { outcome: 'cancelled' } } } : { error: { code: -32601, message: 'Method not supported' } }) });
      } else if (expected === 3 && method === 'session/update') {
        const params = record(message.params);
        const update = record(params?.update);
        const content = record(update?.content);
        if (params?.sessionId === sessionId && update?.sessionUpdate === 'agent_message_chunk' &&
            content?.type === 'text' && typeof content.text === 'string') reply += content.text;
      }
      return;
    }
    if (id !== expected) return;
    const error = record(message.error);
    if (error?.code === -32000) state = 'signed-out';
    if (message.error !== undefined) { finish(); return; }
    const result = record(message.result);
    if (expected === 1 && result?.protocolVersion === 1) {
      request(2, 'session/new', { cwd, mcpServers: [] });
      return;
    }
    if (expected === 2 && typeof result?.sessionId === 'string' && result.sessionId) {
      state = 'ready';
      sessionId = result.sessionId;
      if (prompt !== undefined) {
        request(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
        return;
      }
    }
    completed = expected === 3 && (result?.stopReason === 'end_turn' || result?.stopReason === 'refusal');
    finish();
  };
  return {
    start(write: (line: string) => void, closeInput: () => void) {
      send = message => write(JSON.stringify(message) + '\n');
      end = closeInput;
      request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    },
    receive(chunk: Buffer) {
      const lines = (buffered + decoder.write(chunk)).split('\n');
      buffered = lines.pop()!;
      for (const line of lines) frame(line);
    },
    result(receipt: CliReceipt): CliReceipt {
      if (receipt.exit === null || receipt.reason || receipt.orphans) return receipt;
      if (prompt === undefined && state === 'signed-out') return { ...receipt, exit: 0, stdout: state };
      if (state === 'signed-out') return { ...receipt, exit: 1, stderr: 'Authentication required.' };
      if (receipt.exit !== 0) return receipt;
      if (prompt === undefined) return { ...receipt, stdout: state };
      return { ...receipt, stdout: completed ? JSON.stringify({ response: replyText(reply) }) : '' };
    },
  };
}
