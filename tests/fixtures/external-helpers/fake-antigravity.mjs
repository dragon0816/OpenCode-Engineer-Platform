import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const privateText = 'synthetic-account@example.test https://example.test/sign-in?state=synthetic-private-state';

export async function fakeAntigravity(flags, mode) {
  const env = process.env;
  const home = env.GEMINI_HOME;
  assert.equal(home, join(env.USERPROFILE, '.gemini'));
  assert.equal(env.HOME, env.USERPROFILE);
  assert.equal(env.SYNTHETIC_OWNER_SETTING, undefined);
  assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  if (flags[0] === '--version') {
    console.log(mode === 'no-version' ? 'unknown version' : '1.5.25');
    return;
  }
  assert.equal(flags[0], 'acp');
  const arg = name => flags[flags.indexOf(name) + 1];
  assert.equal(arg('--gemini-dir'), home);
  assert.equal(arg('--app-data-dir'), 'antigravity-cli');
  assert.equal(arg('--log-file'), 'NUL');
  assert.ok(flags.includes('--include-default-customizations=false'));
  assert.ok(flags.includes('--disable-telemetry'));
  assert.equal(flags.includes('--continue'), false);
  const settings = JSON.parse(readFileSync(join(home, arg('--app-data-dir'), 'settings.json'), 'utf8'));
  assert.equal(settings.agentMode, 'accept-edits');
  assert.equal(settings.allowNonWorkspaceAccess, false);
  for (const tool of ['command', 'mcp', 'read_url', 'execute_url', 'download_url']) {
    assert.ok(settings.permissions.deny.includes(tool + '(*)'));
  }
  const event = (type, data = {}) => appendFileSync(join(home, 'fixture-events.jsonl'), JSON.stringify({ type, ...data }) + '\n');
  const marker = join(home, 'fixture-ready');
  if (flags.includes('--login')) {
    assert.equal(Boolean(process.stdout.isTTY), true, 'sign-in uses a native console');
    event('login');
    console.log(privateText);
    writeFileSync(marker, 'Synthetic sign-in');
    return;
  }
  const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
  const sessionId = 'synthetic-provider-session';
  let phase = 'initialize';
  let promptId;
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    assert.equal(message.jsonrpc, '2.0');
    if (phase === 'initialize') {
      assert.equal(message.method, 'initialize');
      assert.deepEqual(message.params, { protocolVersion: 1, clientCapabilities: {} });
      send({ id: message.id, result: { protocolVersion: 1, authMethods: [{ description: privateText }] } });
      phase = 'session/new';
    } else if (phase === 'session/new') {
      assert.equal(message.method, 'session/new');
      assert.deepEqual(message.params, { cwd: process.cwd(), mcpServers: [] });
      event('session/new');
      if (mode === 'agy-unknown') send({ id: message.id, error: { code: -32603, message: privateText } });
      else if (!existsSync(marker)) send({ id: message.id, error: { code: -32000, message: 'Authentication required ' + privateText } });
      else send({ id: message.id, result: { sessionId, account: privateText } });
      phase = 'session/prompt';
    } else if (phase === 'session/prompt') {
      assert.equal(message.method, 'session/prompt');
      assert.equal(message.params.sessionId, sessionId);
      assert.equal(message.params.prompt[0].type, 'text');
      assert.equal(existsSync('.agents'), false);
      event('session/prompt');
      promptId = message.id;
      if (message.params.prompt[0].text.includes('reports sign-in')) {
        console.error(privateText);
        send({ id: promptId, error: { code: -32000, message: privateText } });
        phase = 'done';
        continue;
      }
      if (message.params.prompt[0].text.includes('edit copy')) writeFileSync('added.txt', 'Synthetic added file');
      send({ id: 'permission', method: 'session/request_permission', params: { sessionId } });
      phase = 'permission';
    } else if (phase === 'permission') {
      assert.equal(message.id, 'permission');
      assert.deepEqual(message.result, { outcome: { outcome: 'cancelled' } });
      send({ id: 'terminal', method: 'terminal/create', params: { sessionId } });
      phase = 'terminal';
    } else {
      assert.equal(phase, 'terminal');
      assert.equal(message.id, 'terminal');
      assert.equal(message.error.code, -32601);
      const update = (sessionUpdate, text) =>
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } } });
      update('agent_thought_chunk', privateText);
      update('tool_call_update', privateText);
      update('agent_message_chunk', 'O');
      update('agent_message_chunk', 'K');
      send({ id: promptId, result: { stopReason: 'end_turn' } });
      phase = 'done';
    }
  }
}
