import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gatewaySearch } from '../../apps/adapter/src/opencode/gateway.ts';
import { requestPinned, webReader, webReadMaxBytes } from '../../apps/adapter/src/opencode/web-read.ts';
import { hideWebEvidence, webEvidence } from '../../apps/adapter/src/opencode/web-tools.ts';
import { allowedModelTool, sessionPermissions, webReadTool, webSearchTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const publicIP = '8.8.8.8';
const host = 'news.example.com';
const article = 'https://' + host + '/article';

test('LiteLLM search uses the discovered tool, bounds results and applies optional filters', async () => {
  const requests: unknown[] = [];
  const fakeKey = 'fixture-search-credential';
  const now = new Date().toISOString();
  let empty = false;
  const server = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.headers.authorization !== 'Bearer ' + fakeKey) return response.writeHead(401).end();
    if (request.url === '/prefix/v1/search/tools' && request.method === 'GET') {
      return response.end(JSON.stringify({ object: 'list', data: empty ? [] :
        [{ search_tool_name: 'fixture-search', search_provider: 'synthetic' }, { search_tool_name: 'fixture-search' },
          { search_tool_name: fakeKey }] }));
    }
    if (request.url !== '/prefix/v1/search' || request.method !== 'POST') return response.writeHead(404).end();
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    response.end(JSON.stringify({ object: 'search', results: [
      { title: 'Synthetic source', url: article, snippet: 'Example excerpt', date: now, raw_content: 'Unrequested full page' },
      { title: 'Duplicate', url: article + '#anchor', snippet: 'Example excerpt', date: now },
      { title: 'Stale', url: article + '/old', date: '2001-01-01' },
      { title: 'Other domain', url: 'https://elsewhere.example.com/story', date: now },
    ] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const client = gatewaySearch({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/prefix/v1/`, key: fakeKey,
    });
    assert.deepEqual(await client.discover(), ['fixture-search']);
    const results = await client.search('fixture-search', {
      query: ' synthetic developments ', max_results: 5, domains: [host], recency: 'week',
    }, new AbortController().signal);
    assert.deepEqual(requests, [{ search_tool_name: 'fixture-search', query: 'synthetic developments', max_results: 5,
      search_domain_filter: [host], search_recency_filter: 'week' }]);
    assert.deepEqual(results, [{ title: 'Synthetic source', url: article, snippet: 'Example excerpt', date: now }]);
    empty = true;
    assert.deepEqual(await client.discover(), []);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('public reader validates each DNS answer and redirect, pins the address, and bounds content', async t => {
  const visits: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url!;
    visits.push(path);
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.authorization, undefined);
    if (path === '/redirect') return response.writeHead(302, { location: '/article' }).end();
    if (path === '/private-redirect') return response.writeHead(302, { location: 'http://127.0.0.1/blocked' }).end();
    if (path === '/loop') return response.writeHead(302, { location: '/loop' }).end();
    if (path === '/oversize') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.write('X'.repeat(webReadMaxBytes));
      return response.end('Y');
    }
    if (path === '/wrong-type') return response.writeHead(200, { 'content-type': 'application/octet-stream' }).end('synthetic');
    if (path === '/paper') return response.writeHead(200, { 'content-type': 'application/pdf' })
      .end(readFileSync(new URL('../fixtures/attachments/marker.pdf', import.meta.url)));
    if (path === '/long-text') return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify('X'.repeat(15_000)));
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'fixture=value' })
      .end('<title>Fixture page</title><nav>Ignore this</nav><main><article><h1>Synthetic article</h1><p>Readable evidence.</p></article></main>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://${host}:${(server.address() as AddressInfo).port}`;
    const signal = new AbortController().signal;
    const connected: string[] = [];
    let lookups = 0;
    let answers = [publicIP];
    const read = webReader(async () => {
      lookups++;
      return answers;
    }, async (url, address, signal) => {
      connected.push(address);
      // Only the socket is replaced by the local fixture. The production URL, DNS, and redirect checks still run.
      return requestPinned(url, '127.0.0.1', signal);
    });
    const get = (path: string) => read(base + path, signal, () => {});
    await t.test('extracts a public article through a redirect and keeps the final URL', async () => {
      const result = await get('/redirect');
      assert.equal(result.url, base + '/article');
      assert.equal(result.title, 'Synthetic article');
      assert.equal(result.truncated, false);
      assert.match(result.text, /Readable evidence/);
      assert.doesNotMatch(result.text, /Ignore this/);
      assert.ok(Number.isFinite(Date.parse(result.fetchedAt)));
      assert.deepEqual(visits, ['/redirect', '/article']);
      assert.deepEqual(connected, [publicIP, publicIP]);
      assert.equal(lookups, 2);
    });
    await t.test('rejects IP literals, mixed DNS answers, and an internal redirect before connecting', async () => {
      const credentialed = new URL(article);
      credentialed.username = 'user';
      credentialed.password = 'fixture';
      const intranet = ['service', 'internal'].join('.');
      const privateIP = [10, 0, 0, 1].join('.');
      for (const url of [`http://${privateIP}/`, 'http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
        'http://169.254.169.254/', `http://${intranet}/`, credentialed.href]) {
        await assert.rejects(read(url, signal, () => {}), /public-url-required/);
      }
      answers = [publicIP, [192, 168, 0, 10].join('.')];
      await assert.rejects(get('/article'), /public-url-required/);
      answers = [publicIP];
      await assert.rejects(get('/private-redirect'), /public-url-required/);
      assert.deepEqual(visits, ['/redirect', '/article', '/private-redirect']);
    });
    await t.test('uses one resolved socket address and revalidates on a fresh hop', async () => {
      let resolution = 0;
      const pinned = webReader(async () => ++resolution === 1 ? [publicIP] : ['127.0.0.1'],
        async (url, verified, signal) => {
          assert.equal(verified, publicIP);
          return requestPinned(url, '127.0.0.1', signal);
        });
      await assert.rejects(pinned(base + '/redirect', signal, () => {}), /public-url-required/);
      assert.equal(resolution, 2);
      assert.deepEqual(visits.slice(-2), ['/private-redirect', '/redirect']);
    });
    await t.test('caps redirects and bytes and returns a truncation notice for accepted text', async () => {
      await assert.rejects(get('/loop'), /redirect-limit/);
      await assert.rejects(get('/oversize'), /size-limit/);
      await assert.rejects(get('/wrong-type'), /content-type/);
      const result = await get('/long-text');
      assert.equal(result.truncated, true);
      assert.match(result.notice ?? '', /truncated/);
      assert.equal(result.text.length, 12_000);
    });
    await t.test('extracts a PDF text layer', async () => {
      const result = await get('/paper');
      assert.match(result.text, /[A-Za-z]{4}/);
      assert.equal(result.url, base + '/paper');
    });
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('web excerpts can be expanded only for the active turn', () => {
  const evidence = webEvidence();
  const marker = evidence.hold({ text: 'Temporary excerpt' });
  assert.doesNotMatch(marker, /Temporary excerpt/);
  assert.deepEqual(JSON.parse(evidence.project(JSON.stringify(marker), true) as string), { text: 'Temporary excerpt' });
  assert.match(String(evidence.project(marker, false)), /only during the turn/);
  assert.match(String(webEvidence().project(marker, true)), /only during the turn/);
  assert.doesNotMatch(hideWebEvidence(marker), /oep-evidence/);
});

test('assistant web settings default by role, persist independently and keep native web tools denied', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-agent-web-settings-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'web.sqlite');
  const store = new WebStore(path);
  try {
    assert.deepEqual(store.agentWebSettings('main'), { webRead: true, webSearch: true });
    assert.deepEqual(store.agentWebSettings('bi'), { webRead: false, webSearch: false });
    const bi = store.agents().find(agent => agent.id === 'bi')!;
    store.updateAgent('bi', bi.revision, { webRead: true }, 'disabled');
  } finally { store.close(); }
  const reopened = new WebStore(path);
  try {
    const settings = reopened.agentWebSettings('bi');
    assert.deepEqual(settings, { webRead: true, webSearch: false });
    for (const origin of ['web', 'channel', 'delegation'] as const) {
      const policy = sessionPermissions({ origin, agentID: 'bi', ...settings });
      assert.equal(allowedModelTool(policy, webReadTool), true);
      assert.equal(allowedModelTool(policy, webSearchTool), false);
      assert.equal(allowedModelTool(policy, 'webfetch'), false);
      assert.equal(allowedModelTool(policy, 'bash'), false);
    }
  } finally { reopened.close(); }
});

test('browser search preserves existing engine preferences and persists the fallback order', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-browser-search-settings-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'web.sqlite');
  const store = new WebStore(path);
  try {
    assert.equal(store.browserSearchEngine(), 'bing');
    assert.equal(store.browserSearchFallbackOrder(), 'bing');
    store.saveBrowserSearchEngine('google');
    assert.equal(store.browserSearchFallbackOrder(), 'bing');
    store.saveBrowserSearchEngine('google', 'duckduckgo');
  } finally { store.close(); }
  const reopened = new WebStore(path);
  try {
    assert.equal(reopened.browserSearchEngine(), 'google');
    assert.equal(reopened.browserSearchFallbackOrder(), 'duckduckgo');
  } finally { reopened.close(); }
});
