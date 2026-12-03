import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { gatewayAliases, gatewayCredentialNames, savedRemoteGatewayNames } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { BuiltinGateway } from '../../apps/adapter/src/llm-gateway/control.ts';
import { gatewayBuiltinSetupFile } from '../../packages/contracts/src/gateway-handoff.ts';
import { webAPI } from '../e2e/web-api.ts';

const endpoint = '/api/settings/model/gateway';
const oldUrl = 'http://existing-gateway.example/v1';
const newUrl = 'https://next-gateway.example/service';
const normalizedUrl = newUrl + '/v1';
const [urlName, keyName] = gatewayCredentialNames;

async function fixture(options: { missingDefault?: boolean; writeFailure?: boolean; pendingBuiltin?: boolean; missingTicket?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oep-gateway-api-'));
  const oldKey = randomUUID();
  const newKey = randomUUID();
  const values = new Map<string, string>([[urlName, oldUrl], [keyName, oldKey]]);
  const builtin = join(root, 'builtin');
  const pending = join(root, gatewayBuiltinSetupFile);
  const builtinState = { healthy: false, models: false };
  if (options.pendingBuiltin || options.missingTicket) {
    mkdirSync(builtin);
    writeFileSync(join(builtin, 'gateway.json'), '{"port":4100,"default_model":"fixture-chat"}');
  }
  if (options.pendingBuiltin) {
    writeFileSync(pending, 'local');
  }
  const ids = options.missingDefault ? ['new-model-a', 'new-model-b'] : [...gatewayAliases];
  const calls: { method?: string; model?: string }[] = [];
  const writes: string[] = [];
  const checking = Promise.withResolvers<void>();
  const checkDone = Promise.withResolvers<{ alias: string; healthy: boolean }>();
  let restarts = 0;
  const runtime = {
    root, version: '2.3.2', alias: gatewayAliases[0], aliases: gatewayAliases, builtInAliases: gatewayAliases,
    credentialsConfigured: !options.missingTicket, aliasHealth: () => gatewayAliases.map((alias) => ({ alias, healthy: true })),
    redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) },
    checkModel: () => { checking.resolve(); return checkDone.promise; },
  } as unknown as Runtime;
  const server = await startAdapter(root, runtime, () => {}, false, () => { restarts++; },
    undefined, undefined, undefined, undefined, {
      ...(options.pendingBuiltin && { dataRoot: root, gatewayDetect: { handoffPath: join(builtin, 'handoff.json'), homes: { oep: builtin } } }),
      ...(options.missingTicket && { builtinGateway: new BuiltinGateway({ home: builtin, platform: 'linux', cli: async ([action]) => {
        assert.equal(action, 'status');
        return { code: 0, json: { ok: true, managed: true, configured: true, port: 4100, state: 'stopped',
          token: { present: false }, issue: { code: 'token-missing' }, last_refresh_error: 'no_kerberos_ticket' } };
      } }) }),
      gatewayCredentials: {
        readCredentials: (names) => Object.fromEntries(names.map((name) => [name, values.get(name)])),
        writeCredential(name, value) {
          if (![...gatewayCredentialNames, ...savedRemoteGatewayNames].some(expected => expected === name)) assert.fail('Unexpected credential name');
          writes.push(name);
          if (value === null) values.delete(name); else values.set(name, value);
          if (options.writeFailure && name === keyName && value === newKey) throw new Error(oldUrl + oldKey + newKey);
        },
      },
      async fetchGateway(input, init) {
        const url = new URL(String(input));
        if (options.pendingBuiltin && url.port === '4100') {
          if (url.pathname === '/health/liveliness') return new Response(null, { status: builtinState.healthy ? 200 : 503 });
          if (url.pathname === '/v1/models' && builtinState.models && !new Headers(init?.headers).has('authorization')) {
            return Response.json({ object: 'list', data: [{ id: 'fixture-chat' }] });
          }
          return new Response(null, { status: 401 });
        }
        if (url.hostname === '127.0.0.1' && url.port === '4101') throw new TypeError('Connection refused', { cause: { code: 'ECONNREFUSED' } });
        if (url.hostname === 'slow.example' && init?.method === 'POST') {
          await new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true }));
        }
        if (url.hostname === 'offline.example') throw new TypeError(newUrl + newKey);
        if (url.hostname === 'tls.example') throw new TypeError(oldKey, { cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } });
        if (url.hostname === 'redirect.example') return new Response(newKey, { status: 302, headers: { location: newUrl } });
        const auth = new Headers(init?.headers).get('authorization');
        const key = auth?.slice(7);
        if (url.hostname === 'keyless.example' ? auth !== null : key !== oldKey && key !== newKey) {
          return new Response(newKey, { status: 401 });
        }
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          calls.push({ method: 'POST', model: body.model });
          assert.equal(body.max_tokens, 512);
          assert.equal(body.messages[0].content, 'Reply with exactly OEP-READY.');
          return url.hostname === 'empty-reply.example' ? Response.json({ choices: [] }) :
            Response.json({ choices: [{ message: { content: key ?? 'OEP-READY' } }] });
        }
        if (url.pathname.endsWith('/models')) {
          calls.push({ method: init?.method });
          return Response.json({ object: 'list', data: [...ids, ...(key ? [key] : []), String(input)].map((id) => ({ id })) });
        }
        return new Response(newKey, { status: 404 });
      },
    });
  const api = await webAPI(server.pairURL());
  const forbidden = [oldKey, newKey, oldUrl, newUrl];
  function checkRedacted(value: string) {
    assert.ok(forbidden.every((marker) => !value.includes(marker)), 'Gateway credentials were exposed');
  }
  async function post(suffix: string, payload: object, status: number, error?: string) {
    const response = await api.post(endpoint + '/' + suffix, payload);
    assert.equal(response.status, status);
    const result = await response.text();
    checkRedacted(result);
    const body = JSON.parse(result);
    if (error) assert.equal(body.errorDetail.code, error);
    return body;
  }
  function audit() {
    const db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    try { return db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'gateway-%' AND section NOT LIKE 'gateway-source-%' ORDER BY id").all().map(({ section }) => section); }
    finally { db.close(); }
  }
  return {
    root, api, ids, calls, writes, values, oldKey, newKey, post, audit, checkRedacted, server, builtinState, pending,
    restarts: () => restarts, checking, checkDone,
    async close() {
      checkDone.resolve({ alias: gatewayAliases[0], healthy: true });
      await server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('automatic built-in selection keeps the working connection until keyless model discovery passes', async (t) => {
  const f = await fixture({ pendingBuiltin: true });
  t.after(() => f.close());
  const detect = (status: number) => f.post('detect', { automatic: true }, status);
  assert.equal((await detect(200)).result, 'not-running');
  f.builtinState.healthy = true;
  assert.equal((await detect(200)).result, 'models-failed');
  assert.equal(f.values.get(urlName), oldUrl);
  assert.ok(f.values.get(keyName) === f.oldKey);
  assert.deepEqual(f.writes, []);
  assert.equal(f.restarts(), 0);
  assert.ok(existsSync(f.pending));

  f.builtinState.models = true;
  assert.equal((await detect(202)).state, 'restarting');
  assert.equal(f.values.get(urlName), 'http://127.0.0.1:4100/v1');
  assert.equal(f.values.get(keyName), '');
  assert.equal(f.values.get(savedRemoteGatewayNames[0]), oldUrl);
  assert.equal(existsSync(f.pending), false);
  assert.equal(f.restarts(), 1);
});

test('both connection tests report the matching built-in gateway’s missing Windows sign-in', async (t) => {
  const f = await fixture({ missingTicket: true });
  t.after(() => f.close());
  for (const path of ['/api/settings/gateway/test', endpoint + '/test']) {
    const result = await f.api.post(path, { url: 'http://localhost:4100/v1' });
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.gatewayStatus.state, 'stopped');
    assert.equal(body.gatewayStatus.issue.code, 'token-missing');
    assert.equal(body.gatewayStatus.refreshError, 'no_kerberos_ticket');
    assert.equal(body.models, undefined);
  }
  await f.post('test', { url: '127.0.0.1:4101' }, 400, 'gateway-setup-refused');
  assert.deepEqual(f.writes, []);
});

for (const change of ['url', 'key', 'both'] as const) {
  test('Gateway settings API saves a ' + change + ' update without a prerequisite test', async (t) => {
    const f = await fixture();
    t.after(() => f.close());
    const logs = (['log', 'warn', 'error'] as const).map((name) => t.mock.method(console, name, () => undefined));
    const state = await f.api.get(endpoint);
    assert.equal(state.status, 200);
    assert.equal(state.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await state.json(), { url: oldUrl, keyConfigured: true });
    assert.equal((await fetch(f.api.origin + endpoint)).status, 401);
    const payload = { ...(change !== 'key' && { url: newUrl }), ...(change !== 'url' && { key: f.newKey }) };
    if (change === 'url') {
      const active = f.api.post('/api/settings/model/test', { alias: gatewayAliases[0] });
      await f.checking.promise;
      await f.post('save', payload, 409, 'restart-busy');
      assert.deepEqual(f.writes, []);
      assert.deepEqual(f.audit(), []);
      f.checkDone.resolve({ alias: gatewayAliases[0], healthy: true });
      assert.equal((await active).status, 200);
    }
    const restart = await f.post('save', payload, 202);
    assert.deepEqual(f.calls, []);
    assert.equal(restart.state, 'restarting');
    assert.match(restart.instance, /^[0-9a-f-]{36}$/i);
    assert.equal(f.restarts(), 1);
    assert.ok(f.values.get(urlName) === (change === 'key' ? oldUrl : normalizedUrl));
    assert.ok(f.values.get(keyName) === (change === 'url' ? f.oldKey : f.newKey));
    assert.deepEqual(f.writes, change === 'both' ? [...gatewayCredentialNames] : [change === 'url' ? urlName : keyName]);
    assert.deepEqual(f.audit(), ['gateway-connection']);
    const db = new DatabaseSync(join(f.root, 'web.sqlite'), { readOnly: true });
    const snapshot = join(f.root, 'snapshot.sqlite');
    try { await backup(db, snapshot); } finally { db.close(); }
    f.checkRedacted(readFileSync(snapshot).toString('utf8'));
    for (const name of readdirSync(f.root).filter((entry) => entry.endsWith('.jsonl'))) {
      f.checkRedacted(readFileSync(join(f.root, name), 'utf8'));
    }
    assert.deepEqual(logs.map(({ mock }) => mock.callCount()), [0, 0, 0]);
  });
}

test('Gateway settings validate inputs and can save a connection after a failed test', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const embeddedCredential = new URL('https://offline.example/v1');
  embeddedCredential.username = 'fixture';
  embeddedCredential.password = randomUUID();
  for (const url of ['ftp://offline.example', 'https:offline.example', embeddedCredential.href, 'https://offline.example?v=x']) {
    await f.post('test', { url }, 400, 'gateway-settings-address');
  }
  for (const key of ['has whitespace', 'bad\u0000header']) await f.post('test', { key }, 400, 'gateway-setup-key');
  await f.post('test', { extra: true }, 400, 'invalid-json');
  await f.post('test', { key: randomUUID() }, 400, 'gateway-setup-denied');
  await f.post('test', { url: '127.0.0.1:4101' }, 400, 'gateway-setup-refused');
  for (const [host, error] of [['tls', 'tls'], ['redirect', 'redirect'], ['empty-reply', 'completion'], ['offline', 'unreachable']]) {
    await f.post('test', { url: 'https://' + host + '.example' }, 400, 'gateway-setup-' + error);
  }
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.audit(), []);
  await f.post('save', { url: 'https://offline.example' }, 202);
  assert.deepEqual(f.audit(), ['gateway-connection']);
  const store = new WebStore(join(f.root, 'web.sqlite'));
  try {
    assert.equal(store.modelCatalog(), undefined);
    store.saveModelCatalog({ ids: f.ids.slice(1), discoveredAt: Date.now() }, gatewayAliases);
    assert.equal(store.defaultAlias(), gatewayAliases[1]);
    assert.equal(store.gatewayDefaultNeedsReview(), true);
    store.saveDefaultAlias(gatewayAliases[1]);
    assert.equal(store.gatewayDefaultNeedsReview(), false);
  } finally { store.close(); }
});

test('Gateway Settings test and save an empty key without sending an Authorization header', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const payload = { url: 'https://keyless.example', key: '' };
  assert.deepEqual(await f.post('test', payload, 200), { models: f.ids, needsDefault: false });
  assert.deepEqual(f.calls, [{ method: 'GET' }, { method: 'POST', model: gatewayAliases[0] }]);
  await f.post('save', payload, 202);
  assert.equal(f.values.get(urlName), 'https://keyless.example/v1');
  assert.equal(f.values.get(keyName), '');
});

test('Gateway Settings prompt for a key on 401 and allow testing again with one', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const prompt = await f.post('test', { key: '' }, 400, 'gateway-setup-key-needed');
  assert.match(prompt.error, /需要金鑰/);
  assert.deepEqual(await f.post('test', { key: f.newKey }, 200), { models: f.ids, needsDefault: false });
});

test('Gateway settings accept a tested replacement default when the new catalog omits the previous one', async (t) => {
  const f = await fixture({ missingDefault: true });
  t.after(() => f.close());
  const payload = { url: newUrl };
  assert.deepEqual(await f.post('test', payload, 200), { models: f.ids, needsDefault: true });
  await f.post('save', { ...payload, alias: gatewayAliases[0] }, 400, 'gateway-settings-default');
  await f.post('save', { ...payload, alias: f.ids[1] }, 202);
  const store = new WebStore(join(f.root, 'web.sqlite'));
  try { assert.deepEqual(store.modelSelection(gatewayAliases), { ids: [f.ids[1]], defaultAlias: f.ids[1] }); }
  finally { store.close(); }
});

test('Gateway settings normalize backslashes, infer HTTP and add /v1 to a bare local address', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  assert.deepEqual(await f.post('test', { url: '127.0.0.1:4100\\v1' }, 200), { models: f.ids, needsDefault: false });
  await f.post('save', { url: '127.0.0.1:4100' }, 202);
  assert.equal(f.values.get(urlName), 'http://127.0.0.1:4100/v1');
});

test('Gateway settings report a timeout if the completion exceeds the connection test deadline', { timeout: 25_000 }, async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  await f.post('test', { url: 'https://slow.example' }, 400, 'gateway-setup-timeout');
  assert.deepEqual(f.calls, [{ method: 'GET' }]);
  assert.deepEqual(f.writes, []);
});

test('Gateway settings roll back both credential writes when the store reports a partial failure', async (t) => {
  const f = await fixture({ writeFailure: true });
  t.after(() => f.close());
  const payload = { url: newUrl, key: f.newKey };
  await f.post('test', payload, 200);
  await f.post('save', payload, 503, 'credential-save-failed');
  assert.ok(f.values.get(urlName) === oldUrl && f.values.get(keyName) === f.oldKey);
  assert.deepEqual(f.audit(), []);
  assert.equal(f.restarts(), 0);
  assert.equal((await f.api.get(endpoint)).status, 200);
});
