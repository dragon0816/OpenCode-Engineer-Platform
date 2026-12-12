import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../../apps/adapter/src/http/chat.ts';
import { discoverGatewayModels, gatewayAliases, gatewayPing, invalidModelResponse, maxDiscoveredModels, maxSelectedModels,
  startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { waitForExit } from '../../scripts/phase0/probe-http.ts';

const list = (ids: string[]) => ({ object: 'list', data: ids.map((id) => ({ object: 'model', id, owned_by: 'ignored' })) });

test('discovery normalizes the endpoint, keeps only safe verbatim IDs, and caps the list', async () => {
  const url = 'https://synthetic-discovery.invalid/provider/v1/';
  const key = randomUUID();
  const expected = ['synthetic-model-a', 'team/synthetic-model-b:latest', 'Synthetic/Model@2',
    ...Array.from({ length: maxDiscoveredModels }, (_, i) => `synthetic-extra-${i}`)].slice(0, maxDiscoveredModels);
  const payload = list([url, key, `prefix-${key}`, 'synthetic-discovery.invalid', expected[0], ...expected, 'synthetic-over-cap']);
  const observed: { url: string; method?: string; redirect?: RequestRedirect; authorization: string | null; signal: boolean }[] = [];
  const before = Date.now();
  const result = await discoverGatewayModels({ url, key, fetch: async (input, init) => {
    observed.push({ url: String(input), method: init?.method, redirect: init?.redirect,
      authorization: new Headers(init?.headers).get('authorization'), signal: init?.signal instanceof AbortSignal });
    return observed.length === 1 ? Response.json(payload) : new Response(null, { status: 404 });
  } });
  assert.deepEqual(observed, ['/v1/models', '/v1/model/info', '/model/info'].map((path) => ({
    url: 'https://synthetic-discovery.invalid/provider' + path, method: 'GET', redirect: 'manual',
    authorization: `Bearer ${key}`, signal: true,
  })));
  assert.deepEqual(result?.ids, expected);
  assert.ok(result && result.discoveredAt >= before && result.discoveredAt <= Date.now());
  assert.deepEqual(Object.keys(result).sort(), ['discoveredAt', 'ids']);
});

test('model info projects only unambiguous mappings for public models and falls back across endpoints', async () => {
  const url = 'https://synthetic-discovery.invalid';
  const key = randomUUID();
  const upstreamKey = randomUUID();
  const apiBase = 'https://synthetic-upstream.invalid/v1';
  const aliases = ['synthetic-alias', 'synthetic-namespace', 'synthetic-identical', 'synthetic-ambiguous',
    'synthetic-url', 'synthetic-host', 'synthetic-key', 'synthetic-gateway-key', '__proto__'];
  const row = (model_name: string, model: string) => ({ model_name,
    litellm_params: { model, api_base: apiBase, api_key: upstreamKey }, model_info: { id: upstreamKey } });
  const result = await discoverGatewayModels({ url, key, fetch: async (input) => {
    switch (String(input)) {
      case url + '/v1/models': return Response.json(list(aliases));
      case url + '/v1/model/info': return new Response(apiBase, { status: 403 });
      case url + '/model/info': return Response.json({ data: [
        row(aliases[0], 'hosted_vllm/gpt-5.5'), row(aliases[0], 'openai/gpt-5.5'),
        row(aliases[1], 'custom_provider/team/synthetic-model'), row(aliases[2], 'openai/' + aliases[2]),
        row(aliases[3], 'openai/gpt-5.5'), row(aliases[3], 'openai/gpt-5.4'), row(aliases[3], 'openai/gpt-5.5'),
        row(aliases[4], apiBase), row(aliases[5], 'openai/' + new URL(apiBase).hostname),
        row(aliases[6], 'openai/' + upstreamKey), row(aliases[7], 'openai/' + key),
        row(aliases[8], 'openai/synthetic-model'), row('synthetic-private', 'openai/gpt-5.4'),
      ] });
      default: assert.fail('Unexpected discovery path');
    }
  } });
  assert.deepEqual(result?.ids, aliases);
  assert.deepEqual(result?.mappedModels, { [aliases[0]]: 'gpt-5.5', [aliases[1]]: 'team/synthetic-model',
    [aliases[8]]: 'synthetic-model' });
  const persisted = JSON.stringify(result);
  for (const secret of [key, upstreamKey, apiBase, new URL(apiBase).hostname, 'api_base', 'api_key']) {
    assert.equal(persisted.includes(secret), false);
  }
});

test('forbidden model info preserves public discovery without logging upstream details', async (t) => {
  const key = randomUUID();
  const url = 'https://synthetic-discovery.invalid';
  const logs = ['log', 'warn', 'error'].map((name) => t.mock.method(console, name as 'log', () => undefined));
  const requests: string[] = [];
  const result = await discoverGatewayModels({ url, key, fetch: async (input) => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    if (path === '/v1/models') return Response.json(list(['synthetic-model-a']));
    return new Response(key, { status: path === '/v1/model/info' ? 404 : 403 });
  } });
  assert.deepEqual(requests, ['/v1/models', '/v1/model/info', '/model/info']);
  assert.deepEqual(result?.ids, ['synthetic-model-a']);
  assert.deepEqual(Object.keys(result ?? {}).sort(), ['discoveredAt', 'ids']);
  assert.deepEqual(logs.map(({ mock }) => mock.callCount()), [0, 0, 0]);
});

test('failed discovery omits credentials, status details and response bodies', async (t) => {
  const key = randomUUID();
  const url = 'https://synthetic-discovery.invalid';
  const logs = ['log', 'warn', 'error'].map((name) => t.mock.method(console, name as 'log', () => undefined));
  for (const response of [Response.json(list([])), Response.json({ data: [{ id: 'synthetic-model-a' }] }),
    Response.json({ object: 'list', data: [{ id: 'synthetic-model-a' }, null] }),
    Response.json({ object: 'list', data: [{ id: 42 }] }), new Response('[' + url + key),
    new Response(url + key, { status: 401 }), new Response('x'.repeat(2 * 1024 * 1024 + 1)),
    Response.json(list(['https://unexpected.invalid/', 'x'.repeat(161), 'has whitespace']))]) {
    assert.equal(await discoverGatewayModels({ url, key, fetch: async () => response }), undefined);
  }
  let requestedInvalidURL = false;
  assert.equal(await discoverGatewayModels({ url: `${url}?credential=${key}`, key, fetch: async () => {
    requestedInvalidURL = true;
    return Response.json(list(['synthetic-model-a']));
  } }), undefined);
  assert.equal(requestedInvalidURL, false);
  assert.equal(await discoverGatewayModels({ url, key, fetch: async () => { throw new Error(url + key); } }), undefined);
  assert.deepEqual(logs.map(({ mock }) => mock.callCount()), [0, 0, 0]);
});

test('discovery refuses an actual redirect and aborts a slow response', async () => {
  let destinationRequests = 0;
  const slowBody = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    if (request.url === '/redirect/v1/models') response.writeHead(302, { location: '/destination' }).end();
    else if (request.url === '/slow/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"object":"list","data":[');
      slowBody.resolve();
    } else { destinationRequests++; response.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const key = randomUUID();
    assert.equal(await discoverGatewayModels({ url: url + '/redirect', key }), undefined);
    assert.equal(destinationRequests, 0);
    const controller = new AbortController();
    const pending = discoverGatewayModels({ url: url + '/slow', key }, controller.signal);
    await slowBody.promise;
    const timeout = AbortSignal.timeout(20);
    timeout.addEventListener('abort', () => controller.abort(timeout.reason), { once: true });
    assert.equal(await pending, undefined);
    assert.equal(controller.signal.reason.name, 'TimeoutError');
  } finally {
    const closed = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }
});

test('model storage preserves legacy defaults and the last good catalog, and validates saved choices', async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-model-store-'));
  const path = join(root, 'web.sqlite');
  let store = new WebStore(path);
  try {
    const [a, b] = ['synthetic-model-a', 'synthetic-model-b'];
    assert.equal(store.modelCatalog(), undefined);
    assert.deepEqual(store.modelChoices(gatewayAliases), gatewayAliases);
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: gatewayAliases, defaultAlias: gatewayAliases[0] });
    store.saveDefaultAlias(gatewayAliases[1]);
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: gatewayAliases, defaultAlias: gatewayAliases[1] });
    const catalog = { ids: [a, b, ...Array.from({ length: maxSelectedModels }, (_, i) => `synthetic-extra-${i}`)], discoveredAt: 100 };
    store.saveModelCatalog(catalog, gatewayAliases);
    // Once the gateway's list is known, built-ins it does not serve leave the selection (colleague report: 400 for one).
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: [a], defaultAlias: a });
    assert.deepEqual(store.modelChoices(gatewayAliases), catalog.ids, 'only discovered models can be chosen');
    for (const [selected, alias] of [[[], a], [[a, a], a], [[a, b], 'unknown'], [[a, 'unknown'], a], [catalog.ids, a]]) {
      assert.equal(store.saveModelSelection(selected, alias, gatewayAliases), false);
    }
    assert.equal(store.saveModelSelection([a, b], b, gatewayAliases), true);
    const failed = await discoverGatewayModels({ url: 'https://example.invalid', key: randomUUID(), fetch: async () => new Response(null, { status: 503 }) });
    if (failed) store.saveModelCatalog(failed, gatewayAliases);
    store.close();
    store = new WebStore(path);
    assert.deepEqual(store.modelCatalog(), catalog);
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: [a, b], defaultAlias: b });
    store.saveModelCatalog({ ids: [a], discoveredAt: 200 }, gatewayAliases);
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: [a], defaultAlias: a });
    store.saveModelCatalog({ ids: [b], discoveredAt: 300 }, gatewayAliases);
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: [b], defaultAlias: b }, 'a served model, never a built-in stand-in');
    assert.deepEqual(store.modelChoices(gatewayAliases), [b]);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a reconnected Gateway keeps the saved default it still serves and asks for review only when it is gone', () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-model-review-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const [a, b] = ['synthetic-model-a', 'synthetic-model-b'];
    // A Gateway that serves none of the built-ins and no saved selection: the owner's default is the only saved choice.
    store.saveModelCatalog({ ids: [b, a], discoveredAt: 100 }, gatewayAliases);
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: [b], defaultAlias: b });
    store.saveDefaultAlias(b);
    // The connection is saved again without a model list (company test PC after the 1.0.59 → 1.0.60 upgrade).
    store.saveGatewayConnection(undefined, gatewayAliases);
    assert.equal(store.modelCatalog(), undefined);
    store.saveModelCatalog({ ids: [a, b], discoveredAt: 200 }, gatewayAliases, gatewayAliases[0]);
    assert.equal(store.defaultAlias(), b);
    assert.equal(store.gatewayDefaultNeedsReview(), false, 'the previous default is still served');
    assert.ok(store.modelSelection(gatewayAliases).ids.includes(b));
    // The notice stays when the Gateway really stopped serving the default.
    store.saveGatewayConnection(undefined, gatewayAliases);
    store.saveModelCatalog({ ids: [a], discoveredAt: 300 }, gatewayAliases, gatewayAliases[0]);
    assert.equal(store.defaultAlias(), a);
    assert.equal(store.gatewayDefaultNeedsReview(), true);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('owner notes survive refreshing, model removal and reopening the store', () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-model-notes-'));
  const path = join(root, 'web.sqlite');
  const [a, b] = ['synthetic-model-a', 'synthetic-model-b'];
  let store = new WebStore(path);
  try {
    store.saveModelCatalog({ ids: [a, b], discoveredAt: 100, mappedModels: { [a]: 'gpt-5.5', [b]: 'gpt-5.4' } }, gatewayAliases);
    assert.deepEqual(store.modelNotes([a, b]), { [a]: { mappedModel: 'gpt-5.5', note: null }, [b]: { mappedModel: 'gpt-5.4', note: null } });
    assert.throws(() => store.saveModelSelection([a, b], b, gatewayAliases, { unknown: 'Unknown model' }), { status: 400 });
    assert.deepEqual(store.modelSelection(gatewayAliases).ids, [a], 'built-ins the gateway does not serve are not selected');
    assert.equal(store.saveModelSelection([a, b], b, gatewayAliases, { [a]: 'Owner note', [b]: '' }), true);
    store.saveModelCatalog({ ids: [a], discoveredAt: 200 }, gatewayAliases);
    store.close();
    store = new WebStore(path);
    store.saveModelCatalog({ ids: [a, b], discoveredAt: 300, mappedModels: { [a]: 'gpt-5.4', [b]: 'gpt-5.5' } }, gatewayAliases);
    assert.deepEqual(store.modelNotes([a, b]), { [a]: { mappedModel: 'gpt-5.4', note: 'Owner note' },
      [b]: { mappedModel: 'gpt-5.5', note: '' } });
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a session with a removed model switches once before admitting its next turn', async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-model-session-'));
  for (const folder of ['sessions', 'model-work']) mkdirSync(join(root, folder));
  const store = new WebStore(join(root, 'web.sqlite'));
  const previous = 'synthetic-model-a';
  const fallback = 'synthetic-model-b';
  const calls: string[] = [];
  let alias = previous;
  let failSwitch = true;
  let profile: object;
  let message: { id: string; type: 'user'; text: string } | undefined;
  const runtime = {
    alias: previous, aliases: [previous], setTurnBoundary: () => undefined,
    gatewayCursor: () => 0, gatewaySince: () => [{ status: 200, output: 'text' }], redact: (text: string) => text,
    client: {
      session: {
        create: async (input: object) => {
          profile = { ...input, id: 'synthetic-session' };
          return profile;
        },
        switchModel: async (input: { sessionID: string; model: { providerID: string; id: string } }) => {
          assert.equal(input.sessionID, 'synthetic-session');
          assert.deepEqual(input.model, { providerID: 'oep-relay', id: fallback });
          if (failSwitch) throw new Error('Synthetic switch failure');
          calls.push('switch');
          alias = input.model.id;
        },
        prompt: async (input: { id: string; text: string; sessionID: string }) => {
          assert.equal(alias, fallback);
          calls.push('prompt');
          message = { id: input.id, text: input.text, type: 'user' };
          return { id: input.id, sessionID: input.sessionID };
        },
        get: async () => ({ ...profile, model: { id: alias, providerID: 'oep-relay' }, outcome: 'succeeded' }),
        update: async () => {}, active: async () => ({}), inbox: { list: async () => [] },
      },
      permission: { list: async () => [] },
      message: { list: async ({ type }: { type?: string }) => ({ data: !message ? [] : type === 'user' ? [message] :
        [{ id: 'synthetic-reply', type: 'assistant', content: [{ type: 'text', text: 'Synthetic reply' }] }, message] }) },
    },
  };
  const verified = Promise.withResolvers<void>();
  const chat = new ChatService(store, runtime as unknown as Runtime, root, join(root, 'audit.jsonl'), (id) => {
    if (store.turns(id).at(-1)?.state === 'verified') verified.resolve();
  });
  try {
    const session = await chat.create('inspector');
    runtime.aliases = [fallback];
    runtime.alias = fallback;
    await assert.rejects(chat.switchModel(session, previous), { status: 400 });
    const input = { id: randomUUID(), text: 'Synthetic question', attachments: [], workbook: false };
    await assert.rejects(chat.submit(session, input), /Synthetic switch failure/);
    assert.equal(store.sessions()[0].alias, previous);
    assert.deepEqual(store.turns(session.id), []);
    failSwitch = false;
    const run = await chat.submit(session, input);
    assert.ok('modelFallback' in run);
    assert.equal(run.modelFallback, fallback);
    assert.equal(store.sessions()[0].alias, fallback);
    assert.equal(store.get(input.id).alias, fallback);
    assert.equal(await waitForExit(verified.promise.then(() => true), 5_000), true);
    await chat.submit(session, input);
    assert.deepEqual(calls, ['switch', 'prompt']);
  } finally { await chat.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

// Colleague report: the built-in gateway served gpt-5.4-mini, gpt-5.5 and gpt-5.4, but OEP pinged the built-in stand-in
// claude-haiku-4-5-20251001 and got 400 "Invalid model name". Such an answer now marks the model list as out of date.
test('a gateway answer that a model is not served is reported, from health pings and from relayed model requests', async () => {
  const invalid = () => new Response(JSON.stringify({ error: { message: 'Invalid model name passed in model=claude-haiku-4-5-20251001' } }),
    { status: 400, headers: { 'content-type': 'application/json' } });
  const reported: string[] = [];
  const ping = gatewayPing({ url: 'https://synthetic-gateway.invalid', key: randomUUID(), fetch: async (_input, init) =>
    JSON.parse(String(init?.body)).model === 'synthetic-busy' ? new Response('{"error":{"message":"rate limited"}}', { status: 429 }) : invalid() },
  alias => reported.push(alias));
  assert.equal(await ping('claude-haiku-4-5-20251001'), false);
  assert.equal(await ping('synthetic-busy'), false);
  assert.deepEqual(reported, ['claude-haiku-4-5-20251001'], 'only an unserved model is reported, not other failures');
  assert.equal(await invalidModelResponse(new Response('{"error":{"message":"The model `x` does not exist"}}', { status: 404 })), true);
  assert.equal(await invalidModelResponse(new Response('{"error":{"message":"Bad request"}}', { status: 400 })), false);

  const traces: { issue?: string }[] = [];
  const relayed: string[] = [];
  const relay = await startGateway({ url: 'https://synthetic-gateway.invalid', key: randomUUID(), alias: 'claude-haiku-4-5-20251001',
    trace: value => traces.push(value), fetch: async () => invalid(), invalidModel: model => relayed.push(model) });
  try {
    const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: `Bearer ${relay.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', messages: [{ role: 'user', content: 'hi' }], stream: false }) });
    assert.equal(response.status, 400);
    await response.body?.cancel();
    assert.deepEqual(relayed, ['claude-haiku-4-5-20251001']);
    assert.equal(traces.at(-1)?.issue, 'invalid-model');
  } finally { await relay.close(); }
});

test('before the gateway list is read the built-ins stand in; afterwards only the served models are offered', () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-model-served-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    assert.deepEqual(store.modelSelection(gatewayAliases).ids, [...gatewayAliases], 'no list yet: the built-ins');
    const served = ['gpt-5.4-mini', 'gpt-5.5', 'gpt-5.4'];
    store.saveModelCatalog({ ids: served, discoveredAt: 1 }, gatewayAliases);
    assert.deepEqual(store.modelSelection(gatewayAliases), { ids: ['gpt-5.4-mini'], defaultAlias: 'gpt-5.4-mini' });
    assert.deepEqual(store.modelChoices(gatewayAliases), served);
    assert.equal(store.saveModelSelection(['gpt-5.4-mini', 'claude-haiku-4-5-20251001'], 'gpt-5.4-mini', gatewayAliases), false,
      'a built-in the gateway does not serve cannot be selected');
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
