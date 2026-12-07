import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const privateText = 'synthetic-account@example.test https://example.test/sign-in?state=synthetic-private-state';
const naturalReply = 'Passed 4/5 tests. git@github.com:org/repo and user@example.com.';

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
  assert.match(arg('--app-data-dir'), /^antigravity-cli(?:-[a-f0-9-]+)?$/);
  assert.equal(flags.includes('--log-file'), false);
  assert.ok(flags.includes('--include-default-customizations=false'));
  assert.ok(flags.includes('--disable-telemetry'));
  assert.equal(flags.includes('--continue'), false);
  const settings = JSON.parse(readFileSync(join(home, arg('--app-data-dir'), 'settings.json'), 'utf8'));
  if (mode === 'agy-settings-legacy' || mode === 'agy-settings-unusable' || mode === 'agy-settings-slow') {
    if (mode === 'agy-settings-slow') await delay(3000);
    if (settings.agentMode !== undefined) {
      console.error('Unknown setting agentMode ' + privateText);
      process.exitCode = 1;
      return;
    }
    assert.deepEqual(Object.keys(settings).sort(), ['allowNonWorkspaceAccess', 'permissions']);
  } else {
    assert.equal(settings.agentMode, 'accept-edits');
  }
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
    if (mode === 'agy-login-closed') return;
    if (mode === 'agy-login-slow') await delay(1200);
    if (mode === 'agy-login-held') while (!existsSync(join(home, 'release-sign-in'))) await delay(50);
    writeFileSync(marker, 'Synthetic sign-in');
    if (mode === 'agy-settings-legacy') setInterval(() => {}, 1000);
    if (mode === 'agy-login-nonzero') process.exitCode = 1;
    return;
  }
  const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
  const sessionId = 'synthetic-provider-session';
  let phase = 'initialize';
  let promptId;
  let large = false;
  let selectedModel;
  let selectedEffort;
  const configOptions = () => {
    const second = selectedModel === 'synthetic-agy-b';
    return [
      { id: 'model', category: 'model', currentValue: selectedModel ?? 'synthetic-agy', options: [
        { value: 'synthetic-agy', name: 'Synthetic Antigravity' }, { value: 'synthetic-agy-b', name: 'Synthetic Antigravity B' },
      ] },
      { id: 'effort', category: 'thought_level', currentValue: second ? 'medium' : 'low',
        options: (second ? ['medium', 'max'] : ['low', 'high']).map(value => ({ value })) },
    ];
  };
  const update = (sessionUpdate, text, fields = {}) =>
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text }, ...fields } } });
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
      if (mode === 'agy-unknown' || mode === 'agy-settings-unusable') send({ id: message.id, error: { code: -32603, message: privateText } });
      else if (!existsSync(marker)) send({ id: message.id, error: { code: -32000, message: 'Authentication required ' + privateText } });
      else send({ id: message.id, result: { sessionId, account: privateText, ...(mode === 'model-picker' && { configOptions: configOptions() }) } });
      phase = 'session/prompt';
    } else if (phase === 'session/prompt') {
      if (message.method === 'session/set_config_option' && mode === 'model-picker') {
        if (message.params.configId === 'model') selectedModel = message.params.value;
        else if (message.params.configId === 'effort') selectedEffort = message.params.value;
        else assert.fail('Unexpected ACP config option');
        send({ id: message.id, result: { configOptions: configOptions() } });
        continue;
      }
      assert.equal(message.method, 'session/prompt');
      assert.equal(message.params.sessionId, sessionId);
      assert.equal(message.params.prompt[0].type, 'text');
      assert.equal(existsSync('.agents'), false);
      event('session/prompt');
      if (mode === 'model-picker') {
        assert.equal(selectedModel, 'synthetic-agy');
        assert.equal(selectedEffort, 'high');
        update('agent_message_chunk', 'Synthetic selected ' + selectedModel);
        send({ id: message.id, result: { stopReason: 'end_turn' } });
        phase = 'done';
        continue;
      }
      if (message.params.prompt[0].text.includes('hold for reset')) {
        while (!existsSync(join(home, 'release-turn'))) await delay(50);
      }
      promptId = message.id;
      if (message.params.prompt[0].text.includes('reports sign-in')) {
        console.error(privateText);
        send({ id: promptId, error: { code: -32000, message: privateText } });
        phase = 'done';
        continue;
      }
      if (message.params.prompt[0].text.includes('edit copy')) writeFileSync('added.txt', 'Synthetic added file');
      large = message.params.prompt[0].text.endsWith(' reply');
      if (large) {
        update('agent_message_chunk', naturalReply);
        update('tool_call', '', { toolCallId: 'synthetic-tool' });
        update('tool_call_update', '', { toolCallId: 'synthetic-tool',
          content: [{ type: 'diff', path: 'synthetic.txt', oldText: 'a'.repeat(600_000), newText: 'b'.repeat(600_000) }] });
        for (let index = 0; index < 1500; index++) update('agent_thought_chunk', privateText);
      }
      send({ id: 'permission', method: 'session/request_permission', params: { sessionId, options: [
        { kind: 'allow_once', optionId: 'allow', name: 'Allow' }, { kind: 'reject_always', optionId: 'never', name: 'Always reject' },
        { kind: 'reject_once', optionId: 'once', name: 'Reject' },
      ] } });
      phase = 'permission';
    } else if (phase === 'permission') {
      assert.equal(message.id, 'permission');
      if (message.result?.outcome?.outcome === 'cancelled') {
        send({ id: promptId, result: { stopReason: 'cancelled' } });
        phase = 'done';
        continue;
      }
      assert.deepEqual(message.result, { outcome: { outcome: 'selected', optionId: 'once' } });
      send({ id: 'terminal', method: 'terminal/create', params: { sessionId } });
      phase = 'terminal';
    } else {
      assert.equal(phase, 'terminal');
      assert.equal(message.id, 'terminal');
      assert.equal(message.error.code, -32601);
      update('agent_thought_chunk', privateText);
      update('tool_call_update', privateText);
      update('agent_message_chunk', 'O');
      update('agent_message_chunk', 'K');
      const final = JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } }) + '\n';
      process.stdout.write(final.slice(0, 12));
      // Separate the writes so the client also exercises incomplete frame buffering.
      await new Promise(resolve => setTimeout(resolve, 20));
      process.stdout.write(final.slice(12));
      phase = 'done';
    }
  }
}
