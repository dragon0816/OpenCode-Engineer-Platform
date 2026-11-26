import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { webReadTool, webSearchTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { requestPinned, webReader } from '../../apps/adapter/src/opencode/web-read.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { BrowserSearchBlocked, BrowserSearchRateLimit, browserSearch } from '../../apps/launcher/src/browser-search.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { completion, toolCall, type WireRequest, type WireMessage } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const alias = 'synthetic-web-tools';
const searchName = 'synthetic-news';
const date = new Date().toISOString().slice(0, 10);
const outlets = ['Photon Review', 'Die Report', 'Wafer Journal'];
const excerpts = ['Synthetic evidence: Photon testing finished.', 'Synthetic evidence: Packaging trial began.',
  'Synthetic evidence: Verification equipment shipped.'];
const privateExcerpt = 'Private synthetic attachment marker.';
const guidanceUnavailable = 'Ask the Gateway administrator to configure a LiteLLM search tool';

function modelEvidence(message: WireMessage) {
  const content = typeof message.content === 'string' ? message.content :
    (message.content as { text?: string }[]).map(part => part.text).join('');
  return JSON.parse(content);
}

test('the real Web and Telegram assistant paths search and read synthetic stories with citations', { timeout: 240_000 }, async context => {
  const root = mkdtempSync(join(dataDirectory(), 'assistant-web-tools-'));
  const profile = join(root, 'profile');
  const launch = join(root, 'launch');
  mkdirSync(profile);
  mkdirSync(launch);
  const queries: string[] = [];
  const browserQueries: (string | null)[] = [];
  const blockedRequests: string[] = [];
  const visits: string[] = [];
  const upstreamFailures: unknown[] = [];
  const deliveries: string[] = [];
  let update: object | undefined;
  let configured = false;
  let localAvailable = false;
  let unavailableChecked = false;
  let confidentialChecked = false;
  let expiredChecked = false;
  const server = createServer(async (request, response) => {
    const target = new URL(request.url ?? '/', 'http://localhost');
    if (target.pathname === '/synthetic-results') {
      assert.match(request.headers['user-agent'] ?? '', /Edg\//);
      assert.equal(request.headers.cookie, undefined);
      assert.equal(request.headers.authorization, undefined);
      browserQueries.push(target.searchParams.get('q'));
      return response.setHeader('Content-Type', 'text/html; charset=utf-8')
        .setHeader('Set-Cookie', 'synthetic=discard').end(`<!doctype html><img src="/never-load">
          <script>fetch('/never-load')</script><ol id="b_results">
          <li class="b_ad"><h2><a href="/never-load">Synthetic ad</a></h2></li>
          ${outlets.map((title, index) => `<li class="b_algo"><h2><a href="${urls[index]}">${title}</a></h2>
            <div class="b_caption"><time datetime="${date}"></time><p>Synthetic browser result</p></div></li>`).join('')}</ol>`);
    }
    if (target.pathname === '/never-load') {
      blockedRequests.push(target.pathname);
      return response.writeHead(404).end();
    }
    if (request.url === '/v1/search/tools') {
      return response.setHeader('content-type', 'application/json').end(JSON.stringify({ object: 'list',
        data: configured ? [{ search_tool_name: searchName, search_provider: 'synthetic' }] : [] }));
    }
    if (request.url === '/v1/search' && request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      if (!configured || input.search_tool_name !== searchName) return response.writeHead(400).end();
      queries.push(input.query);
      return response.setHeader('content-type', 'application/json').end(JSON.stringify({ object: 'search',
        results: outlets.map((title, index) => ({ title, url: urls[index], snippet: 'Synthetic news result', date })) }));
    }
    const story = /^\/story\/(\d)$/.exec(request.url ?? '');
    const index = story ? Number(story[1]) : -1;
    if (index < 0 || index >= outlets.length) return response.writeHead(404).end();
    visits.push(request.url!);
    response.setHeader('content-type', 'text/html; charset=utf-8')
      .end(`<title>${outlets[index]}</title><article><h1>${outlets[index]}</h1><p>${date}</p><p>${excerpts[index]}</p></article>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const urls = outlets.map((_, index) => `http://news.example.com:${port}/story/${index}`);
  const local = browserSearch(value => value, new URL(`http://127.0.0.1:${port}/synthetic-results`));
  assert.ok(local.available(), 'Microsoft Edge is required for the local search fixture');
  const evidenceOnWire: string[] = [];
  const mainBot = 42;
  const owner = 51;
  class FixtureTelegram extends TelegramApi {
    override async call<T>(method: string, payload: unknown): Promise<T> {
      if (method === 'getMe') return { id: mainBot, is_bot: true, username: 'synthetic_news_bot' } as T;
      if (method === 'getUpdates') {
        const pending = update;
        update = undefined;
        return (pending ? [pending] : []) as T;
      }
      if (method === 'sendMessage') {
        deliveries.push(String((payload as { text: string }).text));
        return { message_id: deliveries.length } as T;
      }
      throw new Error('Unexpected Telegram API call');
    }
  }
  let runtime: Awaited<ReturnType<typeof startRuntime>> | undefined;
  let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    runtime = await startRuntime(launch, { url: `http://127.0.0.1:${port}`, key: randomUUID(), alias, aliases: [alias], isolatedJob: true,
      browserSearch: { ...local, available: () => localAvailable && local.available() },
      readWebPage: webReader(async () => ['8.8.8.8'], (url, address, signal) => {
        assert.equal(address, '8.8.8.8');
        return requestPinned(url, '127.0.0.1', signal);
      }),
      async fetch(input, init) {
        const { pathname } = new URL(String(input));
        if (pathname.startsWith('/v1/search')) return fetch(input, init);
        if (pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: alias }] });
        if (pathname !== '/v1/chat/completions' || !init?.body) return new Response(null, { status: 404 });
        const request = JSON.parse(String(init.body)) as WireRequest & { stream?: boolean };
        if (!request.stream) return Response.json({ choices: [{ message: { content: 'Synthetic ready' } }] });
        try {
          const { messages, model, tools = [] } = request;
          const user = messages.findLastIndex(message => message.role === 'user');
          const prompt = JSON.stringify(messages[user].content);
          const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
          const offered = tools.map(tool => tool.function?.name);
          const reply = (content: string) => completion(model, [{ role: 'assistant', content }], 'stop');
          if (prompt.includes('Check Gateway setup')) {
            assert.ok(offered.includes(webReadTool));
            assert.ok(!offered.includes(webSearchTool));
            assert.ok(system.includes(guidanceUnavailable));
            unavailableChecked = true;
            return reply(guidanceUnavailable + '.');
          }
          if (prompt.includes('Classified lookup')) {
            assert.ok(!offered.includes(webSearchTool) && !offered.includes(webReadTool));
            assert.match(system, /contains confidential material/);
            confidentialChecked = true;
            return reply('這個會話含有機密資料，已封鎖網路查詢。');
          }
          if (prompt.includes('Check evidence expiry')) {
            assert.ok(!JSON.stringify(messages).includes(excerpts[0]));
            assert.match(JSON.stringify(messages), /Web evidence is available only during the turn/);
            expiredChecked = true;
            return reply('Evidence expiry checked.');
          }
          if (!prompt.includes('news') && !prompt.includes('新聞')) return reply('Synthetic ready');
          assert.ok(offered.includes(webSearchTool) && offered.includes(webReadTool));
          assert.match(system, /read 3–8.*Deduplicate.*cite source URLs and dates/);
          const results = messages.slice(user + 1).filter(message => message.role === 'tool');
          const call = (name: string, args: object) => completion(model,
            toolCall(0, 'synthetic_news_' + results.length, name, args), 'tool_calls');
          if (!results.length) return call(webSearchTool, { query: 'synthetic AI semiconductor news', max_results: 10, recency: 'week' });
          const search = modelEvidence(results[0]).results;
          assert.deepEqual(search.map((result: { url: string }) => result.url), urls);
          if (prompt.includes('Browser fixture')) {
            assert.ok(search.every((result: { snippet: string; date: string }) =>
              result.snippet === 'Synthetic browser result' && result.date.startsWith(date)));
          }
          if (results.length <= outlets.length) return call(webReadTool, { url: search[results.length - 1].url });
          const read = results.slice(1).map(modelEvidence);
          for (const [index, story] of read.entries()) {
            assert.equal(story.title, outlets[index]);
            assert.equal(story.url, urls[index]);
            assert.ok(story.text.includes(excerpts[index]));
            evidenceOnWire.push(story.url);
          }
          const zh = prompt.includes('新聞');
          const headline = zh ? '本週 AI 與半導體新聞（合成示範）' : 'This week in AI and semiconductors (synthetic example)';
          const summaries = zh ? ['光子測試完成。', '封裝試驗啟動。', '驗證設備已出貨。'] :
            ['Photon testing finished.', 'A packaging trial began.', 'Verification equipment shipped.'];
          return reply(`## ${headline}\n\n` + read.map((story, index) =>
            `- ${date} · ${summaries[index]} [${story.title}](${story.url})`).join('\n'));
        } catch (error) {
          upstreamFailures.push(error);
          return new Response(null, { status: 500 });
        }
      },
    }, profile);
    adapter = await startAdapter(root, runtime, () => {}, true, undefined, {
      readCredentials: names => Object.fromEntries(names.map(name => [name, name.endsWith('ALLOWED_USER_ID') ? String(owner) :
        name.endsWith('MAIN_BOT_TOKEN') ? mainBot + ':' + randomUUID() : undefined])),
      createApi: value => new FixtureTelegram(value),
    });
    const api = await webAPI(adapter.pairURL());
    page = await chromium(join(root, 'chromium'));
    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready("!document.querySelector('#new-session')?.disabled && location.hash === ''");
    const click = (selector: string) => page!.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const openModel = async () => {
      await click('#open-settings');
      await click('#settings-nav [data-section="model"]');
    };
    const capture = async (name: string, selector: string, flag = 'OEP_CAPTURE_WEB_TOOLS') => {
      if (process.env[flag] !== '1') return;
      await page!.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'start' })`);
      const { data } = await page!.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      const directory = join('docs', 'validation', 'assistant-web-tools');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, name + '.png'), Buffer.from(data, 'base64'));
    };
    const ask = async (prompt: string, expected: string) => {
      await page!.ready("!document.querySelector('#prompt').disabled");
      await page!.evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(prompt)};
        document.querySelector('#prompt').dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#composer').requestSubmit();`);
      await page!.ready(`[...document.querySelectorAll('.message.assistant')].some(x => x.textContent.includes(${JSON.stringify(expected)})) &&
        !document.querySelector('#send').disabled`, 30_000).catch(error => {
        assert.deepEqual(upstreamFailures, []);
        throw error;
      });
      assert.deepEqual(upstreamFailures, []);
    };
    const assertCitations = async () => {
      assert.deepEqual(await page!.evaluate("[...document.querySelectorAll('.message.assistant .reader-link')].map(link => link.dataset.readerUrl)"), urls);
      assert.ok(await page!.evaluate(`document.querySelector('.message.assistant:has(.reader-link)').textContent.includes(${JSON.stringify(date)})`));
    };
    await openModel();
    await page.ready("document.querySelector('#gateway-search-status').textContent.includes('Gateway 尚未設定搜尋服務')");
    assert.equal(await page.evaluate("document.querySelector('#gateway-search-default').disabled"), true);
    await click('#open-chat');
    await click('#new-session');
    await ask('Check Gateway setup for current news', guidanceUnavailable);
    assert.ok(unavailableChecked);
    assert.equal(queries.length, 0);
    assert.equal(browserQueries.length, 0);

    localAvailable = true;
    assert.deepEqual(await (await api.get('/api/settings/model/search')).json(), { engine: 'bing', available: true });
    assert.equal((await api.post('/api/settings/model/search', { engine: 'invalid' })).status, 400);
    await openModel();
    await page.ready("document.querySelector('#browser-search-privacy').textContent.includes('這台電腦的瀏覽器送到 Bing')");
    const changeEngine = async (engine: string) => {
      await page!.evaluate(`(() => { const select = document.querySelector('#browser-search-engine');
        select.value = ${JSON.stringify(engine)}; select.dispatchEvent(new Event('change')); })()`);
      await click('#browser-search-save');
      await page!.ready(`document.querySelector('#browser-search-privacy').textContent.includes(
        document.querySelector('#browser-search-engine').selectedOptions[0].textContent) &&
        document.querySelector('#browser-search-engine').value === ${JSON.stringify(engine)} &&
        document.querySelector('#browser-search-save').disabled`);
      assert.equal((await (await api.get('/api/settings/model/search')).json()).engine, engine);
    };
    await changeEngine('duckduckgo');
    await changeEngine('google');
    await changeEngine('bing');
    for (const locale of ['zh-TW', 'en'] as const) {
      await selectLocale(page, locale);
      await capture(locale + '-local-search', '#model-gateway-title', 'OEP_CAPTURE_LOCAL_SEARCH');
    }
    await selectLocale(page, 'zh-TW');
    await click('#open-chat');
    await ask('Browser fixture: What is this week’s AI and semiconductor news?', 'This week in AI and semiconductors');
    await assertCitations();
    assert.deepEqual(browserQueries, ['synthetic AI semiconductor news']);
    assert.deepEqual(blockedRequests, []);
    assert.equal(queries.length, 0);
    context.diagnostic('Headless Edge supplied dated organic results and the assistant cited all three sources');

    configured = true;
    await openModel();
    await click('#gateway-search-refresh');
    await page.ready("!document.querySelector('#gateway-search-default').disabled");
    await page.evaluate(`const select = document.querySelector('#gateway-search-default');
      select.value = ${JSON.stringify(searchName)}; select.dispatchEvent(new Event('change'));`);
    await click('#gateway-search-save');
    await page.ready("document.querySelector('#gateway-search-status').textContent.includes('已儲存')");
    for (const locale of ['zh-TW', 'en'] as const) {
      await selectLocale(page, locale);
      await capture(locale + '-gateway', '#model-gateway-title');
      await click('#settings-nav [data-section="assistant"]');
      await click('#open-main-agent');
      await page.ready("!!document.querySelector('#agent-tab-ability')");
      await click('#agent-tab-ability');
      assert.ok(await page.evaluate("document.querySelector('#assistant-web-read').checked && document.querySelector('#assistant-web-search').checked"));
      await capture(locale + '-assistant', '#agent-tab-ability');
      await click('#close-agent');
      await click('#open-chat');
      const previous = await page.evaluate<string>("document.querySelector('[aria-current=true]')?.dataset.session");
      await click('#new-session');
      await page.ready(`!!document.querySelector('[aria-current=true]')?.dataset.session &&
        document.querySelector('[aria-current=true]').dataset.session !== ${JSON.stringify(previous)}`);
      await ask(locale === 'zh-TW' ? '本週有哪些 AI 與半導體新聞？' : 'What is this week’s AI and semiconductor news?',
        locale === 'zh-TW' ? '本週 AI 與半導體新聞' : 'This week in AI and semiconductors');
      await assertCitations();
      await capture(locale + '-answer', '.message.assistant:has(.reader-link)');
      if (locale === 'en') await ask('Check evidence expiry', 'Evidence expiry checked');
      await openModel();
    }
    assert.ok(expiredChecked);
    await click('#web-lookup-audit summary');
    await page.ready("document.querySelectorAll('#web-audit-entries tr').length === 12");
    assert.ok(await page.evaluate("document.querySelector('#web-audit-entries').textContent.includes('synthetic AI semiconductor news')"));

    update = { update_id: 1, message: { message_id: 1, chat: { id: owner, type: 'private' }, from: { id: owner },
      text: '本週 AI 與半導體新聞' } };
    await until(async () => {
      assert.deepEqual(upstreamFailures, []);
      return deliveries.some(message => urls.every(url => message.includes(url))) || undefined;
    }, 75_000).catch(cause => {
      throw new Error(`Telegram did not deliver the cited answer after ${queries.length} searches and ${visits.length} reads`, { cause });
    });
    assert.equal(queries.length, 3);
    assert.equal(browserQueries.length, 1);
    assert.equal(visits.length, 12);
    assert.equal(evidenceOnWire.length, 12);
    context.diagnostic('Web zh-TW/en and Telegram delivered three dated source URLs each');

    configured = false;
    const previousDeliveries = deliveries.length;
    update = { update_id: 2, message: { message_id: 2, chat: { id: owner, type: 'private' }, from: { id: owner },
      text: 'Browser fixture: 本週 AI 與半導體新聞' } };
    await until(async () => {
      assert.deepEqual(upstreamFailures, []);
      return deliveries.slice(previousDeliveries).some(message => urls.every(url => message.includes(url))) || undefined;
    }, 75_000).catch(cause => {
      throw new Error(`Telegram fallback did not deliver the cited answer after ${browserQueries.length} browser searches`, { cause });
    });
    assert.equal(queries.length, 3);
    assert.equal(browserQueries.length, 2);
    assert.equal(visits.length, 15);
    assert.equal(evidenceOnWire.length, 15);

    const mainSession = await page.evaluate<string>("document.querySelector('[aria-current=true]')?.dataset.session");
    const sessionPath = '/api/sessions/' + mainSession;
    const uploaded = await api.upload(sessionPath + '/attachments', 'private-synthetic.txt', privateExcerpt);
    assert.equal(uploaded.status, 201);
    const { id: file } = await uploaded.json();
    const state = await (await api.get(sessionPath + '/state')).json();
    assert.ok(!JSON.stringify(state).includes(excerpts[0]), 'Raw page text reached conversation history');
    const { sourceId, sha256 } = state.attachments.find((entry: { id: string }) => entry.id === file);
    assert.equal((await api.post(sessionPath + '/external-sources/' + sourceId, { sha256, classification: 'confidential' })).status, 200);
    await click('#open-chat');
    await ask('Classified lookup', '已封鎖網路查詢');
    assert.ok(confidentialChecked);
    assert.equal(queries.length, 3);
    assert.equal(browserQueries.length, 2);
    assert.equal(visits.length, 15);
    const audit = await (await api.post('/api/settings/web-audit', {})).json();
    assert.equal(audit.entries.length, 20);
    assert.ok(audit.entries.every((entry: { assistant: string }) => entry.assistant === 'main'));
    assert.ok(!JSON.stringify(audit).includes(privateExcerpt));
    assert.ok(!JSON.stringify(audit).includes(excerpts[0]));
  } finally {
    server.closeAllConnections();
    await Promise.all([page?.close(), new Promise<void>(resolve => server.close(() => resolve()))]);
    try { await adapter?.close(); }
    finally {
      if (runtime) assert.equal((await runtime.stop()).orphans, 0);
    }
  }
});

test('Edge parses DuckDuckGo and Google results and blocks search-page redirects', { timeout: 60_000 }, async () => {
  const story = 'https://news.example.com/organic';
  const outbound: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    outbound.push(url.pathname);
    if (url.pathname === '/redirect') return response.writeHead(302, { Location: '/forbidden' }).end();
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/duckduckgo') {
      assert.equal(url.searchParams.get('q'), 'synthetic site:news.example.com');
      return response.end(`<div id="links"><div class="result result--ad">Advertisement</div><div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=${encodeURIComponent(story)}">Organic result</a>
        <a class="result__snippet">Snippet from DuckDuckGo</a></div></div>`);
    }
    if (url.pathname === '/google') {
      assert.equal(url.searchParams.get('tbs'), 'qdr:w');
      return response.end(`<div id="search"><div class="MjjYud"><div class="g">
        <a href="https://www.google.com/url?q=${encodeURIComponent(story)}"><h3>Organic result</h3></a>
        <div class="VwiC3b">Snippet from Google</div><time datetime="${date}"></time></div></div>
        <div class="g"><a href="https://news.example.com/old"><h3>Stale result</h3></a><time datetime="2000-01-01"></time></div></div>`);
    }
    return response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const provider = (path: string) => browserSearch(value => value, new URL(path, origin));
  const signal = AbortSignal.timeout(45_000);
  const authorize = () => {};
  try {
    const duck = provider('/duckduckgo');
    const args = { query: 'synthetic', domains: ['news.example.com'], recency: 'week' as const };
    const duckResults = duck.search('duckduckgo', args, signal, authorize);
    const cancelled = new AbortController();
    const waiting = duck.search('duckduckgo', args, cancelled.signal, () => assert.fail('Cancelled queued search ran'));
    await assert.rejects(duck.search('duckduckgo', { query: 'synthetic' }, signal, authorize), BrowserSearchRateLimit);
    cancelled.abort();
    await assert.rejects(waiting, { name: 'AbortError' });
    const queued = duck.search('duckduckgo', args, signal, authorize);
    const expected = [{ title: 'Organic result', snippet: 'Snippet from DuckDuckGo', url: story, date: null }];
    assert.deepEqual(await duckResults, expected);
    assert.deepEqual(await queued, expected);
    const google = await provider('/google').search('google', { query: 'synthetic', recency: 'week' }, signal, authorize);
    assert.deepEqual(google, [{ title: 'Organic result', snippet: 'Snippet from Google', url: story, date: date + 'T00:00:00.000Z' }]);
    await assert.rejects(provider('/redirect').search('bing', { query: 'synthetic' }, signal, authorize), BrowserSearchBlocked);
    assert.deepEqual(outbound, ['/duckduckgo', '/duckduckgo', '/google', '/redirect']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
