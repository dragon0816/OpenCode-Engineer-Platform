import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { antigravityExchange, antigravityProfile, resetAntigravityProfile } from '../../apps/adapter/src/runs/external-antigravity.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { helperDoctorReason, helperDoctorState } from '../../apps/adapter/src/runs/external-cli.ts';
import { runHelperProcess } from '../../apps/adapter/src/runs/external-direct.ts';
import { directCliFixture } from '../fixtures/external-helpers/direct-cli.ts';

const ok = { exit: 0, stdout: '', members: 1, orphans: 0 };

function turn() {
  const exchange = antigravityExchange('synthetic', 'Synthetic prompt');
  const sent: Record<string, unknown>[] = [];
  exchange.start(line => sent.push(JSON.parse(line)), () => {});
  const frame = (message: object) => {
    const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    exchange.receive(bytes.subarray(0, 13));
    exchange.receive(bytes.subarray(13));
  };
  frame({ id: 1, result: { protocolVersion: 1 } });
  frame({ id: 2, result: { sessionId: 'synthetic' } });
  const update = (sessionUpdate: string, text = '') =>
    frame({ method: 'session/update', params: { sessionId: 'synthetic', update: { sessionUpdate, content: { type: 'text', text } } } });
  return { exchange, sent, frame, update };
}

test('Antigravity rejects a tool without stopping its turn and preserves natural reply text', () => {
  const { exchange, sent, frame, update } = turn();
  const prompt = (id: number, options: object[]) => frame({ id, method: 'session/request_permission', params: { options } });
  const allow = { kind: 'allow_once', optionId: 'allow' };
  const once = { kind: 'reject_once', optionId: 'once' };
  const always = { kind: 'reject_always', optionId: 'always' };
  for (const [id, options] of [[4, [allow, always, once]], [5, [allow, always]], [6, [allow]]] as const) prompt(id, [...options]);
  assert.deepEqual(sent.slice(-3).map(message => message.result), [
    { outcome: { outcome: 'selected', optionId: 'once' } },
    { outcome: { outcome: 'selected', optionId: 'always' } },
    { outcome: { outcome: 'cancelled' } },
  ]);
  const first = 'Passed 4/5 tests on 4/12. git@github.com:org/repo, user@example.com, Bearer token, https://example.test/?code=demo&state=ok.';
  update('agent_message_chunk', first);
  update('tool_call');
  update('agent_thought_chunk', 'Private synthetic thought');
  update('agent_message_chunk', 'Done.');
  frame({ id: 3, result: { stopReason: 'end_turn' } });
  assert.deepEqual(JSON.parse(exchange.result(ok).stdout), { response: first + '\n\nDone.' });
});

test('Antigravity keeps only a classified ACP error code', () => {
  for (const [message, code] of [
    ['quota exhausted', 'external-cli-quota'], ['rate limit exceeded', 'external-cli-rate-limited'],
    ['connection reset', 'external-cli-network'], ['authentication required', 'external-cli-sign-in'],
  ]) {
    const { exchange, frame } = turn();
    frame({ id: 3, error: { code: -32603, message: message + ' synthetic private detail' } });
    assert.deepEqual(exchange.result(ok), { ...ok, exit: 1, failureCode: code });
  }
  const { exchange } = turn();
  exchange.receive(Buffer.from('connection re'), 1);
  exchange.receive(Buffer.from('set with synthetic private detail\n'), 1);
  assert.deepEqual(exchange.result({ ...ok, exit: 1 }), { ...ok, exit: 1, failureCode: 'external-cli-network' });
});

test('Antigravity uses a successful ACP session as sign-in evidence', () => {
  const exchange = antigravityExchange('synthetic');
  exchange.start(() => {}, () => {});
  exchange.receive(Buffer.from('Previous sign-in attempt: Authentication required\n'), 1);
  exchange.receive(Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\n'));
  exchange.receive(Buffer.from('{"jsonrpc":"2.0","id":2,"result":{"sessionId":"synthetic"}}\n'));
  assert.deepEqual(exchange.result(ok), { ...ok, stdout: 'ready' });
});

test('Antigravity authentication takes precedence over settings warnings', () => {
  for (const message of [{ code: -32000, message: 'Synthetic sign-in' }, { code: -32603, message: 'Authentication required' }]) {
    const exchange = antigravityExchange('synthetic');
    exchange.start(() => {}, () => {});
    exchange.receive(Buffer.from('Unknown setting agentMode\n'), 1);
    exchange.receive(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, error: message }) + '\n'));
    assert.deepEqual(exchange.result(ok), { ...ok, stdout: 'signed-out' });
  }
});

test('Antigravity discards oversized tool frames and continues beyond the old transport cap', async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-transport-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = join(root, 'transport.mjs');
  writeFileSync(fake, [
    'import { createInterface } from "node:readline";',
    'const send = data => console.log(JSON.stringify({jsonrpc:"2.0", ...data}));',
    'const update = data => send({ method:"session/update", params:{sessionId:"fixture", update:data} });',
    'for await (const line of createInterface({input:process.stdin})) {',
    '  const {id} = JSON.parse(line);',
    '  if (id === 1) send({id, result:{protocolVersion:1}});',
    '  else if (id === 2) send({id, result:{sessionId:"fixture"}});',
    '  else {',
    '    for (let index = 0; index < 7; index++) update({sessionUpdate:"tool_call_update", content:[{type:"diff",oldText:"a".repeat(5000000), newText:"b".repeat(5000000)}]});',
    '    for (let index = 0; index < 1000; index++) update({sessionUpdate:"agent_thought_chunk", content:{type:"text",text:"Synthetic thought"}});',
    '    update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"OK"}});',
    '    send({id, result:{stopReason:"end_turn"}});',
    '  }',
    '}',
  ].join('\n'));
  const dialogue = antigravityExchange(root, 'Synthetic prompt');
  const receipt = await runHelperProcess({ file: process.execPath, args: [fake], cwd: root,
    environment: { SystemRoot: process.env.SystemRoot! }, signal: AbortSignal.timeout(10_000), dialogue });
  assert.deepEqual(dialogue.result(receipt), { ...ok, stdout: '{"response":"OK"}' });
});

test('Antigravity bounds assistant bytes and unterminated frames separately', () => {
  const { exchange, frame } = turn();
  const update = (text: string) => JSON.stringify({ jsonrpc: '2.0', method: 'session/update',
    params: { sessionId: 'synthetic', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }) + '\n';
  assert.equal(exchange.receive(Buffer.from(update('a'.repeat(199_999)))), true);
  assert.equal(exchange.receive(Buffer.from(update('界'))), false);
  frame({ id: 3, result: { stopReason: 'end_turn' } });
  const next = turn();
  assert.equal(next.exchange.receive(Buffer.alloc(8 * 1024 * 1024 + 1, 32)), true);
  assert.equal(next.exchange.receive(Buffer.from('\n')), true);
  const oversized = turn();
  assert.equal(oversized.exchange.receive(Buffer.from(update('a'.repeat(8 * 1024 * 1024)))), false);
});

test('Antigravity strips only provider OAuth shapes even when they span chunks', () => {
  const { exchange, frame, update } = turn();
  update('agent_message_chunk', 'Google: https://' + ['accounts', 'google', 'com'].join('.'));
  update('agent_message_chunk', '/o/oauth2/auth?state=fixture). Token: ' + 'ya');
  update('agent_message_chunk', '29.' + 'synthetic-fixture.');
  frame({ id: 3, result: { stopReason: 'end_turn' } });
  assert.deepEqual(JSON.parse(exchange.result(ok).stdout), { response: 'Google: [redacted]). Token: [redacted].' });
});

test('Antigravity tries standard settings again when fallback does not make the CLI ready', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-compat-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = directCliFixture(root);
  const executor = new ExternalExecutor(root, fake.launcher);
  const signal = AbortSignal.timeout(40_000);
  fake.mode('agy-settings-unusable');
  assert.equal((await executor.refresh('antigravity_cli', signal)).login, 'unknown');
  fake.mode('normal');
  writeFileSync(join(root, 'antigravity-profile', 'home', '.gemini', 'fixture-ready'), 'Synthetic sign-in');
  assert.deepEqual(await executor.refresh('antigravity_cli', signal), { installation: 'detected', version: '1.5.25', login: 'signedIn' });
});

test('Antigravity shares the status deadline with its compatibility retry and reports preparing', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-prep-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = directCliFixture(root, undefined, { antigravityProbeMs: 5000 });
  fake.mode('agy-settings-slow');
  const executor = new ExternalExecutor(root, fake.launcher);
  const status = await executor.refresh('antigravity_cli', AbortSignal.timeout(40_000));
  assert.deepEqual(status, { installation: 'detected', version: '1.5.25', login: 'unknown', issue: 'antigravity-preparing' });
  assert.equal(helperDoctorState(status, 'antigravity_cli'), 'unknown');
});

test('Antigravity keeps proxy, trust and machine variables, and leaves unchanged settings in place', t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const allowed = Object.fromEntries(['http_proxy', 'HTTPS_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
    'NODE_EXTRA_CA_CERTS', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']
    .map(name => [name, 'synthetic-' + name]));
  const owner = { ...allowed, GOOGLE_API_KEY: 'synthetic-key', OEP_PRIVATE: 'synthetic-private' };
  const first = antigravityProfile(root, owner);
  for (const [name, value] of Object.entries(allowed)) assert.equal(first.environment[name], value, name);
  assert.equal(first.environment.GOOGLE_API_KEY, undefined);
  assert.equal(first.environment.OEP_PRIVATE, undefined);
  assert.ok(!first.selectors.includes('NUL'));
  const home = first.environment.GEMINI_HOME;
  const file = join(home, 'antigravity-cli', 'settings.json');
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const scope = join(root, 'antigravity-profile').replaceAll('\\', '/');
  for (const verb of ['read_file', 'write_file']) assert.ok(settings.permissions.deny.includes(verb + '(' + scope + '/**)'));
  utimesSync(file, 1000, 1000);
  const original = statSync(file).mtimeMs;
  antigravityProfile(root, owner);
  assert.equal(statSync(file).mtimeMs, original);
});

test('Antigravity keeps its settings if a file lock prevents replacement and resets only its profile', t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-reset-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { environment } = antigravityProfile(root, {});
  const file = join(environment.GEMINI_HOME, 'antigravity-cli', 'settings.json');
  const auth = join(environment.GEMINI_HOME, 'synthetic-auth');
  const other = join(root, 'keep.txt');
  writeFileSync(auth, 'Synthetic profile marker');
  writeFileSync(other, 'Keep this file');
  const contents = readFileSync(file, 'utf8');
  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('Fixture lock'), { code: 'EPERM' }); });
  syncBuiltinESMExports();
  try {
    antigravityProfile(root, {}, true);
    assert.equal(readFileSync(file, 'utf8'), contents);
  } finally {
    rename.mock.restore();
    syncBuiltinESMExports();
  }
  resetAntigravityProfile(root);
  const reset = antigravityProfile(root, {});
  assert.notEqual(reset.environment.GEMINI_HOME, environment.GEMINI_HOME);
  assert.equal(existsSync(auth), false);
  assert.equal(readFileSync(other, 'utf8'), 'Keep this file');
});

test('Antigravity reset signs out with cleanup pending and retries the retired directory at startup', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-retired-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const retired = join(root, 'antigravity-profile');
  const { launcher } = directCliFixture(root);
  const executor = new ExternalExecutor(root, launcher);
  const signal = AbortSignal.timeout(40_000);
  const { environment } = antigravityProfile(root, {});
  writeFileSync(join(environment.GEMINI_HOME, 'fixture-ready'), 'Synthetic sign-in');
  const remove = fs.rmSync;
  const lock = t.mock.method(fs, 'rmSync', (path: Parameters<typeof remove>[0], options: Parameters<typeof remove>[1]) => {
    if (path === retired) throw Object.assign(new Error('Synthetic locked profile'), { code: 'EPERM' });
    remove(path, options);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await executor.authenticate('antigravity_cli', { action: 'logout' }, signal), {
      installation: 'detected', version: '1.5.25', login: 'signedOut', issue: 'antigravity-cleanup-pending',
    });
    assert.equal(existsSync(retired), true);
  } finally {
    lock.mock.restore();
    syncBuiltinESMExports();
  }
  directCliFixture(root);
  assert.equal(existsSync(retired), false);
  assert.equal(existsSync(antigravityProfile(root, {}).environment.GEMINI_HOME), true);
});

test('Antigravity accepts a sign-in confirmed after the terminal exits with a nonzero code', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-auth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = directCliFixture(root);
  fake.mode('agy-login-nonzero');
  const executor = new ExternalExecutor(root, fake.launcher);
  const status = await executor.authenticate('antigravity_cli', { action: 'cli' }, AbortSignal.timeout(40_000));
  assert.deepEqual(status, { installation: 'detected', version: '1.5.25', login: 'signedIn' });
});

test('Antigravity leaves the sign-in console open beyond the other helpers’ login deadline', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-auth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = directCliFixture(root, undefined, { loginTimeoutMs: 500 });
  fake.mode('agy-login-slow');
  const executor = new ExternalExecutor(root, fake.launcher);
  const status = await executor.authenticate('antigravity_cli', { action: 'cli' }, AbortSignal.timeout(40_000));
  assert.equal(status.login, 'signedIn');
});

test('Antigravity reports when the sign-in console closes before authentication', {
  skip: process.platform !== 'win32', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agy-auth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = directCliFixture(root);
  fake.mode('agy-login-closed');
  const executor = new ExternalExecutor(root, fake.launcher);
  await assert.rejects(executor.authenticate('antigravity_cli', { action: 'cli' }, AbortSignal.timeout(40_000)),
    { code: 'external-antigravity-login-closed' });
  assert.equal(executor.status('antigravity_cli').login, 'signedOut');
});

test('Doctor distinguishes ambiguous Antigravity status and preserves existing helper reasons', () => {
  const unknown = { installation: 'detected', login: 'unknown' } as const;
  assert.equal(helperDoctorState(unknown, 'antigravity_cli'), 'unknown');
  for (const provider of ['claude_code', 'codex_cli', 'cursor_agent', 'gemini_cli'] as const) {
    assert.equal(helperDoctorReason(unknown, provider), 'signed-out');
    assert.equal(helperDoctorState({ ...unknown, login: 'probeFailed' }, provider), 'degraded');
    assert.equal(helperDoctorState({ ...unknown, login: 'signedIn' }, provider), 'ok');
  }
});
