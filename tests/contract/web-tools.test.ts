import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import { gatewaySearch } from '../../apps/adapter/src/opencode/gateway.ts';
import { exaCredentialName, exaSearch } from '../../apps/adapter/src/opencode/exa-search.ts';
import { activeWebSearch, runWebSearch } from '../../apps/adapter/src/opencode/web-search.ts';
import { readableMarkdown, requestPinned, WebReadError, webReader, webReadIssue, webReadMaxBytes, webURL } from '../../apps/adapter/src/opencode/web-read.ts';
import { hideWebEvidence, webEvidence, webGuidance } from '../../apps/adapter/src/opencode/web-tools.ts';
import { knowledgeFirst } from '../../apps/adapter/src/opencode/knowledge-first.ts';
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
    await t.test('accepts intranet hosts but rejects this computer, credentials, mixed DNS answers and a loopback redirect', async () => {
      // Model reads reach intranet hosts since the owner directive of 2026-11-30 (1.0.23 gates); only loopback stays out.
      const intranet = ['service', 'internal'].join('.');
      const privateIP = [10, 0, 0, 1].join('.');
      for (const url of [`http://${privateIP}/`, 'http://169.254.169.254/', `http://${intranet}/`, 'http://wiki/',
        `http://[${['fd00', '', '1'].join(':')}]/`]) assert.ok(webURL(url), url);
      const credentialed = new URL(article);
      credentialed.username = 'user';
      credentialed.password = 'fixture';
      for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://localhost/',
        'http://0.0.0.0/', credentialed.href]) {
        await assert.rejects(read(url, signal, () => {}), /public-url-required/);
      }
      answers = [publicIP, [192, 168, 0, 10].join('.')];
      assert.equal((await get('/article')).title, 'Synthetic article');
      answers = [publicIP, '127.0.0.1'];
      await assert.rejects(get('/article'), /public-url-required/);
      answers = [publicIP];
      await assert.rejects(get('/private-redirect'), /public-url-required/);
      assert.deepEqual(visits, ['/redirect', '/article', '/article', '/private-redirect']);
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

test('static reader presents a browser identity and decodes compressed pages under the same byte limit', async t => {
  const html = (body: string) => `<title>Fixture</title><main><article><h1>Fixture</h1><p>${body}</p></article></main>`;
  const long = (marker: string) => html(marker + ' ' + 'Readable sentence for the fixture page. '.repeat(20));
  const seen: { path: string; agent?: string; language?: string; encoding?: string }[] = [];
  const server = createServer((request, response) => {
    const path = request.url!;
    const agent = request.headers['user-agent'];
    seen.push({ path, agent, language: request.headers['accept-language'], encoding: request.headers['accept-encoding'] });
    // Like Wikipedia, refuse clients that do not name a browser.
    if (path === '/needs-agent') {
      if (!agent || !/Edg\//.test(agent) || /Headless/i.test(agent)) return response.writeHead(403).end('Forbidden');
      return response.writeHead(200, { 'content-type': 'text/html' }).end(long('Agent accepted.'));
    }
    const accepted = String(request.headers['accept-encoding']).split(/\s*,\s*/);
    const send = (encoding: string, data: Buffer) =>
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': encoding }).end(data);
    if (path === '/gzip-only') {
      if (!accepted.includes('gzip')) return response.writeHead(406).end();
      return send('gzip', gzipSync(long('Gzip evidence.')));
    }
    if (path === '/brotli') return send('br', brotliCompressSync(long('Brotli evidence.')));
    if (path === '/deflate') return send('deflate', deflateSync(long('Deflate evidence.')));
    if (path === '/raw-deflate') return send('deflate', deflateRawSync(long('Raw deflate evidence.')));
    // A small compressed body that expands past the byte limit.
    if (path === '/bomb') return send('gzip', gzipSync(Buffer.alloc(webReadMaxBytes + 1, 32)));
    if (path === '/corrupt') return send('gzip', Buffer.from('not gzip data'));
    if (path === '/unknown') return send('compress', Buffer.from(long('Unknown encoding.')));
    response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://${host}:${(server.address() as AddressInfo).port}`;
    const read = webReader(async () => [publicIP], (url, _address, signal) => requestPinned(url, '127.0.0.1', signal));
    const get = (path: string) => read(base + path, new AbortController().signal, () => {});
    await t.test('sends the regular Edge user agent and the OS language', async () => {
      const result = await get('/needs-agent');
      assert.match(result.text, /Agent accepted/);
      const { agent = '', language = '', encoding } = seen.at(-1)!;
      assert.match(agent, /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) .* Chrome\/\d+\.0\.0\.0 Safari\/537\.36 Edg\/\d+\.0\.0\.0$/);
      assert.doesNotMatch(agent, /Headless/i);
      assert.equal(language.split(',')[0], Intl.DateTimeFormat().resolvedOptions().locale);
      assert.match(language, /(?:^|,)en(?:;q=0\.\d)?$/);
      assert.equal(encoding, 'gzip, deflate, br');
    });
    await t.test('decodes gzip, Brotli and both deflate forms', async () => {
      for (const [path, marker] of [['/gzip-only', 'Gzip evidence'], ['/brotli', 'Brotli evidence'], ['/deflate', 'Deflate evidence'],
        ['/raw-deflate', 'Raw deflate evidence']]) {
        assert.match((await get(path)).text, new RegExp(marker));
      }
    });
    await t.test('counts decompressed bytes and rejects broken or unknown encodings', async () => {
      await assert.rejects(get('/bomb'), /size-limit/);
      await assert.rejects(get('/corrupt'), /web-read-encoding/);
      await assert.rejects(get('/unknown'), /content-type/);
    });
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('static reader hands refused, challenged and script-rendered pages to the browser reader', async t => {
  const shell = '<title>Forecast</title><main><div id="app">Loading</div></main><script src="/app.js"></script>';
  const article = '<title>Article</title><main><article><h1>Article</h1><p>' + 'Complete static text. '.repeat(30) + '</p></article></main>';
  const server = createServer((request, response) => {
    const path = request.url!;
    if (path === '/refused') return response.writeHead(403, { 'content-type': 'text/html' }).end('<title>Access denied</title>');
    if (path === '/limited') return response.writeHead(429).end();
    if (path === '/missing') return response.writeHead(404, { 'content-type': 'text/html' }).end('<title>Not found</title>');
    if (path === '/challenge') return response.writeHead(200, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }).end(article);
    if (path === '/text-challenge') return response.writeHead(200, { 'content-type': 'text/plain' }).end('Please enable JavaScript to continue.');
    if (path === '/shell') return response.writeHead(200, { 'content-type': 'text/html' }).end(shell);
    if (path === '/image-only') return response.writeHead(200, { 'content-type': 'text/html' }).end('<main><img src="/a.png" alt="SVG"></main>');
    if (path === '/redirect-shell') return response.writeHead(302, { location: '/shell' }).end();
    if (path === '/script-only') return response.writeHead(200, { 'content-type': 'text/html' }).end('<div id="app"></div><script src="/app.js"></script>');
    response.writeHead(200, { 'content-type': 'text/html' }).end(article);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://${host}:${(server.address() as AddressInfo).port}`;
    const calls: { url: string; limit?: number }[] = [];
    const audits: string[] = [];
    let renderer: (url: URL, authorize: () => void) => Promise<{ title: string; text: string; truncated: boolean; url: string }> =
      async url => ({ title: 'Rendered', text: 'Rendered forecast: 19 to 24 degrees. '.repeat(20), truncated: false, url: url.href });
    const read = webReader(async () => [publicIP], (url, _address, signal) => requestPinned(url, '127.0.0.1', signal),
      async (url, _signal, authorize, limit) => {
        calls.push({ url: url.href, limit });
        return renderer(url, authorize);
      });
    const get = (path: string, authorize = () => {}, budget?: number) =>
      read(base + path, new AbortController().signal, authorize, { budget, rendering: url => audits.push(url) });
    const rendered = ['/refused', '/limited', '/challenge', '/text-challenge', '/shell', '/image-only'];
    await t.test('renders after 401/403/429/503, a challenge header or a JavaScript notice, and audits each browser read', async () => {
      for (const path of rendered) {
        const result = await get(path);
        assert.equal(result.rendered, true, path);
        assert.match(result.text, /Rendered forecast/);
        assert.equal(result.title, 'Rendered');
      }
      assert.deepEqual(calls.splice(0).map(call => call.url), rendered.map(path => base + path));
      assert.deepEqual(audits.splice(0), rendered.map(path => base + path));
    });
    await t.test('renders the final URL after a redirect and passes the remaining budget', async () => {
      const result = await get('/redirect-shell', () => {}, 14_000);
      assert.equal(result.url, base + '/shell');
      const [call] = calls.splice(0);
      assert.equal(call.url, base + '/shell');
      assert.ok(call.limit! > 12_000 && call.limit! < 14_000, String(call.limit));
      audits.length = 0;
    });
    await t.test('does not render complete pages or plain failures', async () => {
      assert.match((await get('/article')).text, /Complete static text/);
      await assert.rejects(get('/missing'), /web-read-unavailable/);
      assert.deepEqual(calls, []);
      assert.deepEqual(audits, []);
    });
    await t.test('keeps the static extract when the browser read fails or reads less', async () => {
      renderer = async () => { throw new Error('Edge failed'); };
      const shellText = await get('/shell');
      assert.equal(shellText.rendered, undefined);
      assert.match(shellText.text, /Loading/);
      // The static text may be incomplete, and the result says why.
      assert.match(shellText.notice ?? '', /builds its content with JavaScript/);
      // A page with no static text needs a browser: that is not reported as a network failure.
      await assert.rejects(get('/script-only'), /web-read-script-required/);
      assert.equal(webReadIssue(new WebReadError('web-read-script-required')), 'script');
      await assert.rejects(get('/refused'), /web-read-unavailable/);
      renderer = async url => ({ title: 'Rendered', text: 'x', truncated: false, url: url.href });
      assert.match((await get('/shell')).text, /Loading/);
      renderer = async () => { throw new WebReadError('web-read-empty'); };
      await assert.rejects(get('/refused'), /web-read-empty/);
      calls.length = audits.length = 0;
    });
    await t.test('stops when the turn loses web access during the browser read', async () => {
      const denied = new Error('Web access changed');
      renderer = async (_url, authorize) => { authorize(); return { title: '', text: 'never', truncated: false, url: '' }; };
      let checks = 0;
      await assert.rejects(get('/refused', () => { if (++checks === 4) throw denied; }), error => error === denied);
      assert.equal(calls.length, 1);
    });
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('read failures map to short reasons the model can act on', () => {
  const timeout = new DOMException('The operation timed out.', 'TimeoutError');
  assert.equal(webReadIssue(timeout), 'timeout');
  assert.equal(webReadIssue(new WebReadError('web-read-timeout')), 'timeout');
  assert.equal(webReadIssue(new WebReadError('web-read-unavailable')), 'blocked');
  assert.equal(webReadIssue(new WebReadError('web-read-empty')), 'empty');
  assert.equal(webReadIssue(new WebReadError('web-read-size-limit')), 'unsupported');
  assert.equal(webReadIssue(new Error('socket hang up')), 'unavailable');
  assert.match(webGuidance(true, true, true, false), /readIssue \(blocked, timeout, empty\).*call oep_web_read on the next most relevant result URLs/);
  assert.equal(readableMarkdown('![晴時多雲](bi-asset:image:3) 19 - 24\n\n\n\n![SVG](bi-asset:image:4)'), '晴時多雲 19 - 24');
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

function exaFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'oep-exa-search-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const commands = new Map<string, string>();
  const credentials = {
    readCredentials(names: string[]) {
      assert.deepEqual(names, [exaCredentialName]);
      return Object.fromEntries(names.map(name => [name, commands.get(name)]));
    },
    writeCredential(name: string, value: string | null) {
      assert.equal(name, exaCredentialName);
      if (value === null) commands.delete(name);
      else commands.set(name, value);
    },
  };
  return { file: join(directory, 'cooldown.json'), credentials };
}

const exaPayload = (content: string) => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: content }] } });

test('Exa uses the hosted OpenCode search transport and returns only bounded, public results', async t => {
  const { file, credentials } = exaFixture(t);
  const marker = 'synthetic-exa-credential';
  const calls: (string | null)[] = [];
  const events: object[] = [];
  const blocks = [`Title: Synthetic result\nURL: ${article}\nPublished: 2026-12-01\nHighlights:\nFixture text`,
    `Title: Duplicate\nURL: ${article}#duplicate`, `Title: Private\nURL: http://${[192, 168, 1, 2].join('.')}/a`,
    'Title: Loopback\nURL: http://127.0.0.1/a', `Title: Credential\nURL: https://example.com/${marker}`];
  const fetchExa: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://mcp.exa.ai/mcp');
    assert.equal(init?.redirect, 'manual');
    assert.deepEqual(JSON.parse(String(init?.body)), { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'web_search_exa', arguments: { query: 'synthetic research', numResults: 8 } } });
    calls.push(new Headers(init?.headers).get('x-api-key'));
    return new Response('event: message\r\ndata: ' + JSON.stringify(exaPayload(blocks.join('\n\n---\n\n'))) + '\r\n\r\n');
  };
  const exa = exaSearch(file, credentials, value => value, { fetch: fetchExa, onAttempt: event => events.push(event) });
  const runtime = { exaSearch: exa };
  const provider = activeWebSearch(runtime, { gatewaySearchDefault: () => undefined, searxngFallback: () => false })!;
  const args = { query: ' synthetic research ', max_results: 20 };
  const signal = new AbortController().signal;
  const run = () => runWebSearch(runtime, provider, args, signal, () => {});
  assert.equal((await run()).searchEngine, 'exa');
  exa.saveKey(marker);
  assert.deepEqual((await run()).results, [{ title: 'Synthetic result', url: article, snippet: 'Fixture text', date: '2026-12-01' }]);
  assert.deepEqual(calls, [null, marker]);
  assert.ok(events.every(event => Object.keys(event).sort().join(',') === 'durationMs,engine,outcome,results,status'));
  assert.doesNotMatch(JSON.stringify(events), /synthetic|credential/i);
  exa.saveKey(null);
  assert.equal(exa.status().keyConfigured, false);
});

test('Exa cooldown survives a restart, skips requests until Retry-After, and clears on success', async t => {
  const { file, credentials } = exaFixture(t);
  let now = Date.UTC(2026, 11, 2);
  let requests = 0;
  const attempts: { outcome: string; status?: number }[] = [];
  const open = () => exaSearch(file, credentials, value => value, {
    now: () => now, onAttempt: event => attempts.push(event),
    fetch: async () => ++requests === 1 ? new Response(null, { status: 429, headers: { 'Retry-After': '120' } }) :
      Response.json(exaPayload('')),
  });
  const run = (exa: ReturnType<typeof open>) => exa.search({ query: 'synthetic' }, new AbortController().signal, () => {});
  await assert.rejects(run(open()), { reason: 'exa-quota' });
  const restarted = open();
  assert.deepEqual(restarted.status(), { state: 'quota-exhausted', until: now + 120_000, keyConfigured: false });
  await assert.rejects(run(restarted), { reason: 'exa-quota' });
  assert.equal(requests, 1);
  assert.equal(attempts.length, 1);
  now += 120_000;
  assert.deepEqual(await run(restarted), []);
  assert.equal(existsSync(file), false);
  assert.equal(open().status().state, 'available');
  assert.deepEqual(attempts.map(({ outcome, status }) => [outcome, status]), [['exa-quota', 429], ['no-results', 200]]);
});

test('Exa puts HTTP 402, reported MCP quota failures and network outages on a default cooldown', async t => {
  const { file, credentials } = exaFixture(t);
  const now = Date.UTC(2026, 11, 2);
  const failures: [typeof fetch, string, string][] = [
    [async () => new Response(null, { status: 402 }), 'exa-quota', 'quota-exhausted'],
    [async () => Response.json({ jsonrpc: '2.0', id: 1, result: { isError: true,
      content: [{ type: 'text', text: 'Request failed: insufficient credits' }] } }), 'exa-quota', 'quota-exhausted'],
    [async () => { throw new Error('synthetic network failure'); }, 'exa-unavailable', 'failing'],
  ];
  for (const [fetch, reason, state] of failures) {
    const exa = exaSearch(file, credentials, value => value, { fetch, now: () => now });
    await assert.rejects(exa.search({ query: 'synthetic' }, new AbortController().signal, () => {}), { reason });
    assert.deepEqual(exa.status(), { state, until: now + 3_600_000, keyConfigured: false });
    exa.saveKey('new-synthetic-key');
    exa.saveKey(null);
    assert.equal(existsSync(file), false);
  }
});

// Field report on 1.0.38: Main searched the web (27.7 s, failed) before asking the knowledge base it had been granted.
test('an assistant with granted knowledge asks it before searching the web and cites it', () => {
  assert.equal(knowledgeFirst([], true), '');
  const guidance = knowledgeFirst([{ id: 'synthetic-rf', title: 'Synthetic RF notes', kind: 'bi', about: 'Synthetic tester options', local: true }], true);
  assert.match(guidance, /^Knowledge first\. .*ask the relevant knowledge base with oep_knowledge_ask before other searches.*cite the knowledge base/);
  assert.match(guidance, /capability guidance when the owner asks to produce a named Workflow or Skill result/);
  assert.match(guidance, /Call oep_web_search only when the knowledge base has no answer .*or when the owner asks to search the web/);
  assert.match(guidance, /"id":"synthetic-rf","title":"Synthetic RF notes","kind":"bi","about":"Synthetic tester options","edition":"本機・未發布/);
  assert.doesNotMatch(knowledgeFirst([{ id: 'synthetic-rf', title: 'Synthetic RF notes' }], false), /oep_web_search/);
  // The system web guidance agrees: with knowledge, web search is the fallback for domain questions.
  assert.match(webGuidance(true, true, true, false, true), /^This assistant has granted knowledge bases: for a question they may cover, ask oep_knowledge_ask first and use oep_web_search only when/);
  assert.doesNotMatch(webGuidance(true, true, true, false), /granted knowledge bases/);
});
