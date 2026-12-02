import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { browserTool, webReadTool, webSearchTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { exaCredentialName, exaSearch } from '../../apps/adapter/src/opencode/exa-search.ts';
import { requestPinned, webReader } from '../../apps/adapter/src/opencode/web-read.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { BrowserSearchError, BrowserSearchRateLimit, browserSearch, type BrowserSearchReason, type SearchAttempt } from '../../apps/launcher/src/browser-search.ts';
import { routeFor, type SystemNetwork } from '../../apps/adapter/src/opencode/system-proxy.ts';
import { renderedReader } from '../../apps/launcher/src/rendered-read.ts';
import { WebEdge } from '../../apps/launcher/src/web-edge.ts';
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
const guidanceUnavailable = 'Web search is unavailable. Check the active search path in Settings';
const testQuery = 'Open source software definition';
const initialQuery = 'synthetic AI semiconductor news';
const followUp = 'synthetic semiconductor packaging verification';
const fallbackQuery = 'synthetic browser fallback';
const upstreamDetail = 'synthetic private provider error';
const staticReaderText = 'Static text from the synthetic loopback reader.';
const renderedReaderText = 'Rendered text loaded by the synthetic script.';
const verifiedReaderText = 'Synthetic article after the owner completes the check.';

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
  const bingSessions: string[] = [];
  const alternateQueries: { engine: string; query: string | null; time: number }[] = [];
  const blockedRequests: string[] = [];
  const visits: string[] = [];
  const readerVisits: string[] = [];
  const upstreamFailures: unknown[] = [];
  const deliveries: string[] = [];
  let update: object | undefined;
  let configured = false;
  let localAvailable = false;
  let testMode: 'success' | 'blocked' | 'empty' | 'duck-empty' = 'success';
  let unavailableChecked = false;
  let confidentialChecked = false;
  let expiredChecked = false;
  let readerVerified = false;
  let submissions = 0;
  const server = createServer(async (request, response) => {
    const target = new URL(request.url ?? '/', 'http://localhost');
    if (target.pathname === '/search-redirect') return response.writeHead(302, { Location: staticReaderURL }).end();
    if (target.pathname === '/submit-fixture') {
      return response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end('<title>Synthetic form</title><form method="post" action="/submit-fixture/done"><button>Submit sample</button></form>');
    }
    if (target.pathname === '/submit-fixture/done' && request.method === 'POST') {
      submissions++;
      return response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Submitted</title>Sample received.');
    }
    if (target.pathname.startsWith('/reader/')) {
      readerVisits.push(target.pathname);
      const text = (value: string) => response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(value);
      const html = (value: string) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(value);
      if (target.pathname === '/reader/static') return html('<!--' + 'markup '.repeat(90_000) + '-->' +
        `<article><h1>Loopback reader</h1><p>${staticReaderText}</p><p>${'Synthetic detail. '.repeat(30)}</p></article>`);
      if (target.pathname === '/reader/script') return html(`<title>Script reader</title><main id="article">Loading</main>
        <script>window.readerFixtureRan = true; fetch('/reader/data').then(reply => reply.text()).then(text => {
          document.querySelector('#article').textContent = text;
        });</script>`);
      if (target.pathname === '/reader/data') return text(renderedReaderText + ' ' + 'Synthetic rendered detail. '.repeat(30));
      if (target.pathname === '/reader/check') {
        return html(readerVerified ? `<title>Synthetic article</title><article>${verifiedReaderText}
          ${'Synthetic article details. '.repeat(20)}</article>` :
          '<title>Verify you are human</title><div class="g-recaptcha" data-sitekey="synthetic"></div>Complete the check.');
      }
      if (target.pathname === '/reader/long') return text('Synthetic report '.repeat(12_000));
      if (target.pathname === '/reader/limit') return text('Synthetic report '.repeat(160_000));
      if (target.pathname === '/reader/empty') return text('');
      return response.writeHead(451).end(upstreamDetail);
    }
    if (target.pathname === '/') {
      assert.equal(request.url, '/');
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.cookie, undefined);
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers.referer, undefined);
      const session = 'synthetic-bing=' + randomUUID();
      bingSessions.push(session);
      return response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': session + '; Path=/; HttpOnly' })
        .end('<title>Synthetic Bing</title><img src="/never-load">');
    }
    if (target.pathname === '/synthetic-google' || target.pathname === '/synthetic-duckduckgo') {
      assert.match(request.headers['user-agent'] ?? '', /Edg\//);
      assert.doesNotMatch(request.headers['user-agent'] ?? '', /Headless/i);
      assert.equal(request.headers.cookie, undefined);
      assert.equal(request.headers.authorization, undefined);
      const engine = target.pathname.slice('/synthetic-'.length);
      const query = target.searchParams.get('q');
      alternateQueries.push({ engine, query, time: performance.now() });
      if (engine === 'google') {
        return response.writeHead(302, { Location: 'https://consent.google.com/synthetic?private=upstream' }).end();
      }
      if (query === 'synthetic blocked engine' || query === testQuery && testMode === 'blocked') {
        return response.writeHead(403).end(upstreamDetail);
      }
      // An empty first engine now hands the query to the fallback engine, which has nothing either.
      if (query === fallbackQuery || query === testQuery && (testMode === 'empty' || testMode === 'duck-empty')) {
        return response.setHeader('Content-Type', 'text/html').end('<div id="links"><div class="result--no-result">No results</div></div>');
      }
      return response.setHeader('Content-Type', 'text/html; charset=utf-8').end(`<div id="links">
        ${outlets.map((title, index) => `<div class="result"><a href="${urls[index]}" class="result__a">${title}</a>
          <span class="result__snippet">Synthetic fallback result</span><time datetime="${date}"></time></div>`).join('')}</div>`);
    }
    if (target.pathname === '/synthetic-results') {
      assert.match(request.headers['user-agent'] ?? '', /Edg\//);
      assert.doesNotMatch(request.headers['user-agent'] ?? '', /Headless/i);
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers.referer, undefined);
      const query = target.searchParams.get('q');
      browserQueries.push(query);
      if (request.headers.cookie !== bingSessions[browserQueries.length - 1] || !request.headers.cookie) {
        return response.setHeader('Content-Type', 'text/html').end(`<ol id="b_results">
          <li class="b_algo"><h2><a href="https://example.com/unrelated">Unrelated result</a></h2></li></ol>`);
      }
      if (query === 'synthetic blocked engine' || (query === testQuery && testMode === 'blocked')) {
        return response.writeHead(403).end(upstreamDetail);
      }
      if (query === testQuery && testMode === 'empty') {
        return response.setHeader('Content-Type', 'text/html').end('<ol id="b_results"><li class="b_no">No results</li></ol>');
      }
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
      if (input.query === testQuery && testMode === 'blocked') return response.writeHead(502).end(upstreamDetail);
      return response.setHeader('content-type', 'application/json').end(JSON.stringify({ object: 'search',
        results: outlets.map((title, index) => ({ title, url: urls[index], snippet: 'Synthetic news result', date })) }));
    }
    const story = /^\/story\/(\d)$/.exec(request.url ?? '');
    const index = story ? Number(story[1]) : -1;
    if (index < 0 || index >= outlets.length) return response.writeHead(404).end();
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.authorization, undefined);
    visits.push(request.url!);
    response.setHeader('content-type', 'text/html; charset=utf-8')
      .end(`<title>${outlets[index]}</title><article><h1>${outlets[index]}</h1><p>${date}</p><p>${excerpts[index]}</p></article>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const urls = outlets.map((_, index) => `http://news.example.com:${port}/story/${index}`);
  const staticReaderURL = `http://127.0.0.1:${port}/reader/static`;
  const scriptedReaderURL = `http://localhost:${port}/reader/script`;
  const challengeReaderURL = `http://127.0.0.1:${port}/reader/check`;
  const submitOrigin = `http://actions.example.com:${port}`;
  const edge = new WebEdge({ profile: join(root, 'reader-edge'), visibleHandoff: false,
    lookup: async host => host === 'actions.example.com' ? ['8.8.8.8'] : [],
    dial: (address, target) => {
      assert.equal(address, '8.8.8.8');
      assert.equal(target, port);
      return connect({ host: '127.0.0.1', port: target });
    },
  });
  context.after(() => edge.close());
  const local = browserSearch(value => value, {
    bing: new URL(`http://127.0.0.1:${port}/synthetic-results`),
    google: new URL(`http://127.0.0.1:${port}/synthetic-google`),
    duckduckgo: new URL(`http://127.0.0.1:${port}/synthetic-duckduckgo`),
  });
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
    // Give the synthetic Gateway a distinct identity so its output redactor keeps the reader fixture's loopback links.
    runtime = await startRuntime(launch, { url: 'http://gateway.example.invalid', key: randomUUID(), alias, aliases: [alias], isolatedJob: true,
      webEdge: edge,
      browserSearch: { ...local, available: () => localAvailable && local.available() },
      readWebPage: webReader(async () => ['8.8.8.8'], (url, address, signal) => {
        assert.equal(address, '8.8.8.8');
        return requestPinned(url, '127.0.0.1', signal);
      }),
      async fetch(input, init) {
        const { pathname, search } = new URL(String(input));
        if (pathname.startsWith('/v1/search')) return fetch(`http://127.0.0.1:${port}${pathname}${search}`, init);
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
          if (prompt.includes('Request sample submission')) {
            assert.ok(offered.includes(browserTool));
            const results = messages.slice(user + 1).filter(message => message.role === 'tool');
            const call = (args: object) => completion(model, toolCall(0, 'synthetic_submit_' + results.length, browserTool, args), 'tool_calls');
            if (!results.length) return call({ action: 'open', url: submitOrigin + '/submit-fixture' });
            // The submit action sends at once: no approval code (DECISIONS 2026-11-30, 1.0.23 gates).
            if (results.length === 1) return call({ action: 'submit', label: 'Submit sample', kind: 'button' });
            assert.equal(modelEvidence(results[1]).submitted, true);
            return reply('Sample submitted.');
          }
          if (prompt.includes('Open reader fixtures')) return reply(
            `Reader fixtures. [Static page](${staticReaderURL}), [Scripted page](${scriptedReaderURL}) and [Site check](${challengeReaderURL}).`);
          if (prompt.includes('Check Gateway setup')) {
            assert.ok(offered.includes(webReadTool));
            assert.ok(!offered.includes(webSearchTool));
            assert.ok(system.includes(guidanceUnavailable));
            unavailableChecked = true;
            return reply(guidanceUnavailable + '.');
          }
          if (prompt.includes('Classified lookup')) {
            // Labels are informational since 2026-11-30: a conversation with a confidential source keeps its web tools.
            assert.ok(offered.includes(webSearchTool) && offered.includes(webReadTool));
            assert.doesNotMatch(system, /contains confidential material/);
            confidentialChecked = true;
            return reply('這個會話仍可使用網路查詢。');
          }
          if (prompt.includes('Check evidence expiry')) {
            assert.ok(!JSON.stringify(messages).includes(excerpts[0]));
            assert.match(JSON.stringify(messages), /Web evidence is available only during the turn/);
            expiredChecked = true;
            return reply('Evidence expiry checked.');
          }
          if (!prompt.includes('news') && !prompt.includes('新聞')) return reply('Synthetic ready');
          assert.ok(offered.includes(webSearchTool) && offered.includes(webReadTool));
          assert.match(system, /Use the returned page extracts.*call oep_web_read.*cite verified source URLs and dates/);
          const results = messages.slice(user + 1).filter(message => message.role === 'tool');
          const call = (name: string, args: object) => completion(model,
            toolCall(0, 'synthetic_news_' + results.length, name, args), 'tool_calls');
          if (prompt.includes('Blocked browser news')) {
            if (!results.length) return call(webSearchTool, { query: 'synthetic blocked engine' });
            const report = modelEvidence(results[0]);
            assert.equal(report.searchIssue, 'engine-blocked');
            assert.deepEqual(report.searchFallback, { from: 'duckduckgo', to: 'bing', reason: 'engine-blocked' });
            assert.ok(!JSON.stringify(results).includes(upstreamDetail));
            return reply('No verified news.');
          }
          if (prompt.includes('Exa result links')) {
            if (!results.length) return call(webSearchTool, { query: 'synthetic redirect and loopback' });
            const report = modelEvidence(results[0]);
            assert.equal(report.searchEngine, 'exa');
            assert.equal(report.results.length, 1, 'The literal loopback result must be dropped');
            assert.equal(report.results[0].readIssue, 'blocked', 'The automatic read must refuse a loopback redirect');
            if (results.length === 1) return call(webReadTool, { url: report.results[0].url });
            assert.equal(JSON.parse(modelEvidence(results[1]).error.message).error, 'web-read-public-url-required');
            return reply('Loopback links blocked.');
          }
          const fallback = prompt.includes('Fallback fixture');
          if (!results.length) return call(webSearchTool, { query: fallback ? fallbackQuery : initialQuery, max_results: 10, recency: 'week' });
          const follow = prompt.includes('Browser fixture');
          if (follow && results.length === 1) {
            assert.equal(modelEvidence(results[0]).results.length, outlets.length);
            return call(webSearchTool, { query: followUp, max_results: 10, recency: 'week' });
          }
          const firstRead = follow ? 2 : 1;
          const report = modelEvidence(results[firstRead - 1]);
          const search = report.results;
          if (fallback) {
            assert.equal(report.searchEngine, 'bing');
            assert.deepEqual(report.searchFallback, { from: 'duckduckgo', to: 'bing', reason: 'no-results' });
          }
          assert.deepEqual(search.map((result: { url: string }) => result.url), urls);
          if (prompt.includes('Browser fixture')) {
            assert.ok(search.every((result: { snippet: string; date: string }) =>
              result.snippet === 'Synthetic fallback result' && result.date.startsWith(date)));
          }
          assert.equal(search[2].page, undefined, 'Search should only read the first two results');
          if (results.length === firstRead) return call(webReadTool, { url: search[2].url });
          const read = [search[0].page, search[1].page, ...results.slice(firstRead).map(modelEvidence)];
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
          return reply(`## ${headline}\n\n` + (fallback ? 'Bing supplied the results.\n\n' : '') + read.map((story, index) =>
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
    await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''");
    await selectLocale(page, 'zh-TW');
    const click = (selector: string) => page!.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const openModel = async () => {
      await click('#open-settings');
      await click('#settings-nav [data-section="model"]');
      await page!.ready("!document.querySelector('#settings-view').hidden && !document.querySelector('#settings-model').hidden");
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
      await page!.ready("!document.querySelector('#prompt').disabled && !document.querySelector('#send').disabled");
      await page!.evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(prompt)};
        document.querySelector('#prompt').dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#composer').requestSubmit();`);
      await page!.ready(`[...document.querySelectorAll('.message.assistant')].some(x => x.textContent.includes(${JSON.stringify(expected)})) &&
        !document.querySelector('#send').disabled`, 30_000).catch(async cause => {
        assert.deepEqual(upstreamFailures, []);
        const status = await page!.evaluate(`['progress', 'error'].map(id => document.getElementById(id)?.textContent)`);
        throw new Error('Chat did not finish the synthetic turn: ' + JSON.stringify(status), { cause });
      });
      assert.deepEqual(upstreamFailures, []);
    };
    const assertCitations = async () => {
      assert.deepEqual(await page!.evaluate("[...document.querySelectorAll('.message.assistant .reader-link')].map(link => link.dataset.readerUrl)"), urls);
      assert.ok(await page!.evaluate(`document.querySelector('.message.assistant:has(.reader-link)').textContent.includes(${JSON.stringify(date)})`));
    };
    const newSession = async () => {
      const previous = await page!.evaluate<string>("document.querySelector('[aria-current=true]')?.dataset.session");
      await click('#new-session');
      await page!.ready(`!!document.querySelector('[aria-current=true]')?.dataset.session &&
        document.querySelector('[aria-current=true]').dataset.session !== ${JSON.stringify(previous)}`);
    };
    const testSearch = async (expected: string) => {
      await page!.ready("!document.querySelector('#test-search').disabled");
      await click('#test-search');
      await page!.ready(`document.querySelector('#test-search-status').textContent.includes(${JSON.stringify(expected)}) &&
        !document.querySelector('#test-search').disabled`, 30_000).catch(async cause => {
        const status = await page!.evaluate("document.querySelector('#test-search-status').textContent");
        throw new Error(`Test search returned ${JSON.stringify(status)}, expected ${JSON.stringify(expected)}`, { cause });
      });
      assert.ok(!await page!.evaluate(`document.querySelector('#test-search-status').textContent.includes(${JSON.stringify(upstreamDetail)})`));
    };
    await openModel();
    await page.ready("document.querySelector('#gateway-search-status').textContent.includes('Gateway 尚未設定搜尋服務')").catch(async cause => {
      const status = await page!.evaluate("document.querySelector('#gateway-search-status').textContent");
      throw new Error(`Unexpected Gateway search status: ${status}`, { cause });
    });
    assert.equal(await page.evaluate("document.querySelector('#gateway-search-default').disabled"), true);
    await page.ready("document.querySelector('#active-search-path').textContent.includes('沒有可用的搜尋方式')");
    await testSearch('找不到 Microsoft Edge');
    assert.equal((await api.post('/api/settings/model/search/test', { query: 'unexpected user-supplied text' })).status, 400);
    await click('#open-chat');
    await newSession();
    await ask('Check Gateway setup for current news', guidanceUnavailable);
    assert.ok(unavailableChecked);
    assert.equal(queries.length, 0);
    assert.equal(browserQueries.length, 0);

    await context.test('opens owner-selected loopback links and renders script pages in the reader panel', async () => {
      await ask('Open reader fixtures', 'Reader fixtures.');
      assert.deepEqual(readerVisits, []);
      const activePanel = '#file-preview > div:not([hidden])';
      const open = async (url: string, expected: string) => {
        await click(`.reader-link[data-reader-url="${url}"]`);
        await page!.ready(`document.querySelector('${activePanel} .external-reader')?.textContent.includes(${JSON.stringify(expected)})`);
        assert.equal(await page!.evaluate(`document.querySelector('${activePanel} .preview-browser').textContent`), '在瀏覽器開啟');
        assert.equal(await page!.evaluate(`!!document.querySelector('${activePanel} :is(iframe, script)') || !!window.readerFixtureRan`), false);
      };
      await open(staticReaderURL, staticReaderText);
      assert.deepEqual(readerVisits, ['/reader/static']);
      await open(scriptedReaderURL, renderedReaderText);
      assert.deepEqual(readerVisits, ['/reader/static', '/reader/script', '/reader/script', '/reader/data']);
      const read = async (url: string) => {
        const result = await api.post('/api/preview/reader', { url });
        assert.equal(result.status, 200);
        return result.json();
      };
      for (const url of ['file:///synthetic.txt', 'javascript:void(0)', 'data:text/plain,synthetic']) {
        assert.deepEqual(await read(url), { issue: 'unsupported' });
      }
      const base = `http://127.0.0.1:${port}/reader/`;
      assert.equal((await read(base + 'long')).markdown.length, 48_000);
      for (const [path, issue] of [['limit', 'unsupported'], ['empty', 'empty'], ['blocked', 'blocked']]) {
        assert.deepEqual(await read(base + path), { issue });
      }
    });

    await context.test('shows an owner-selected loopback site check in both languages and retries after Continue', async () => {
      const activePanel = '#file-preview > div:not([hidden])';
      const handoff = activePanel + ' .browser-handoff';
      await click(`.reader-link[data-reader-url="${challengeReaderURL}"]`);
      await page!.ready(`document.querySelector('${handoff} p')?.textContent.includes('網站需要你確認') &&
        document.querySelector('${handoff} button:not([disabled])')?.textContent === '繼續'`, 30_000);
      const pending = await api.get('/api/web/browser-handoff');
      assert.equal(pending.status, 200);
      assert.equal((await pending.json()).handoff.kind, 'captcha');
      await edge.handoffOpened();
      assert.equal(edge.visible, true);
      await selectLocale(page!, 'en');
      await page!.ready(`document.querySelector('${handoff} p')?.textContent.includes('Finish in the OEP browser window') &&
        document.querySelector('${handoff} button')?.textContent === 'Continue'`);
      const previousVisits = readerVisits.filter(path => path === '/reader/check').length;
      readerVerified = true;
      await click(handoff + ' button');
      await page!.ready(`document.querySelector('${activePanel} .external-reader')?.textContent.includes(${JSON.stringify(verifiedReaderText)}) &&
        !document.querySelector('${handoff}')`, 30_000);
      assert.deepEqual(await (await api.get('/api/web/browser-handoff')).json(), { handoff: null });
      assert.equal(readerVisits.filter(path => path === '/reader/check').length, previousVisits + 1);
      await selectLocale(page!, 'zh-TW');
    });

    localAvailable = true;
    const edgeOrder = { order: ['duckduckgo', 'bing'] };
    assert.deepEqual((await (await api.get('/api/settings/model/search')).json()).provider, edgeOrder);
    assert.equal((await api.post('/api/settings/model/search', { engine: 'invalid' })).status, 400);
    assert.equal((await api.post('/api/settings/model/search', { exaKey: 'invalid key input' })).status, 400);

    await context.test('Exa reaches the model, reports quota in settings and falls back in Edge order', async () => {
      let exaNow = Date.now();
      let exaQuota = false;
      let storedKey: string | undefined;
      const key = 'synthetic-exa-settings-key';
      const exaCalls: string[] = [];
      const cooldownFile = join(root, 'exa-search-cooldown.json');
      runtime!.exaSearch = exaSearch(cooldownFile, {
        readCredentials(names) {
          assert.deepEqual(names, [exaCredentialName]);
          return { [exaCredentialName]: storedKey };
        },
        writeCredential(name, value) {
          assert.equal(name, exaCredentialName);
          storedKey = value ?? undefined;
        },
      }, value => value, {
        now: () => exaNow,
        async fetch(_, init) {
          const query = JSON.parse(String(init?.body)).params.arguments.query;
          exaCalls.push(query);
          assert.equal(new Headers(init?.headers).get('x-api-key'), storedKey ?? null);
          if (exaQuota) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
          const text = query === testQuery ? outlets.map((title, index) => `Title: ${title}\nURL: ${urls[index]}`).join('\n\n---\n\n') :
            `Title: Redirect fixture\nURL: http://news.example.com:${port}/search-redirect\n\n---\n\nTitle: Loopback fixture\nURL: ${staticReaderURL}`;
          return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } });
        },
      });
      try {
        await openModel();
        await selectLocale(page!, 'en');
        await page!.ready("!document.querySelector('#exa-search-key').disabled");
        await page!.evaluate(`const field = document.querySelector('#exa-search-key');
          field.value = ${JSON.stringify(key)}; field.dispatchEvent(new Event('input'));`);
        await click('#browser-search-save');
        await page!.ready("document.querySelector('#exa-search-key-status').textContent.includes('Windows Credential Manager')");
        assert.equal(storedKey, key);
        assert.equal(await page!.evaluate("document.querySelector('#exa-search-key').value"), '');
        assert.doesNotMatch(await (await api.get('/api/settings/model/search')).text(), /synthetic-exa-settings-key/);
        await testSearch('Results found: 3');
        assert.equal(alternateQueries.length, 0);
        assert.equal(browserQueries.length, 0);

        const previousVisits = readerVisits.length;
        await click('#open-chat');
        await newSession();
        await ask('Exa result links for synthetic news', 'Loopback links blocked.');
        assert.equal(readerVisits.length, previousVisits);
        await openModel();

        exaQuota = true;
        testMode = 'duck-empty';
        await testSearch('Bing supplied the results after DuckDuckGo failed (no-results)');
        assert.deepEqual(alternateQueries.map(({ query }) => query), [testQuery]);
        assert.deepEqual(browserQueries, [testQuery]);
        assert.deepEqual(JSON.parse(readFileSync(cooldownFile, 'utf8')), { reason: 'exa-quota', until: exaNow + 60_000 });
        await page!.ready("document.querySelector('#search-source-status').textContent.includes('Quota or rate limit reached until')");
        const calls = exaCalls.length;
        testMode = 'success';
        await testSearch('DuckDuckGo supplied the results after Exa (OpenCode) failed (exa-quota)');
        assert.equal(exaCalls.length, calls);
        assert.deepEqual(browserQueries, [testQuery]);

        exaQuota = false;
        exaNow += 60_000;
        await testSearch('Results found: 3');
        assert.equal(exaCalls.length, calls + 1);
        assert.equal(existsSync(cooldownFile), false);
        await click('#exa-search-clear');
        await page!.ready("document.querySelector('#exa-search-key-status').textContent.includes('public service')");
        assert.equal(storedKey, undefined);
      } finally { runtime!.exaSearch = undefined; testMode = 'success'; }
    });

    const duckBefore = alternateQueries.length;
    const bingBefore = browserQueries.length;
    for (const locale of ['zh-TW', 'en'] as const) {
      await selectLocale(page, locale);
      await page.ready("document.querySelector('#active-search-path').textContent.includes('Exa (OpenCode) → DuckDuckGo → Bing → SearXNG → Gateway')");
      await capture(locale + '-local-search', '#model-gateway-title', 'OEP_CAPTURE_LOCAL_SEARCH');
      await click('#open-chat');
      await newSession();
      await ask(locale === 'zh-TW' ? 'Browser fixture: 本週有哪些 AI 與半導體新聞？' :
        'Browser fixture: What is this week’s AI and semiconductor news?',
      locale === 'zh-TW' ? '本週 AI 與半導體新聞' : 'This week in AI and semiconductors');
      await assertCitations();
      await openModel();
    }
    assert.deepEqual(alternateQueries.slice(duckBefore).map(({ query }) => query), [initialQuery, followUp, initialQuery, followUp]);
    assert.equal(browserQueries.length, bingBefore);
    assert.deepEqual(blockedRequests, []);
    assert.equal(queries.length, 0);

    await click('#open-chat');
    await newSession();
    await ask('Blocked browser news', 'No verified news');
    await page.ready(`document.querySelector('.web-search-notice')?.textContent.includes('The search engine blocked the request') &&
      document.querySelector('.web-search-notice').textContent.includes('OEP then tried Bing')`);
    await openModel();
    assert.equal(await page.evaluate("document.querySelector('#test-search').textContent"), 'Test search');
    await testSearch('Results found: 3');
    testMode = 'blocked';
    await testSearch('OEP then tried Bing');
    assert.ok(await page.evaluate("document.querySelector('#test-search-status').textContent.includes('(engine-blocked)')"));
    testMode = 'empty';
    await testSearch('The search returned no usable results');
    testMode = 'success';
    assert.deepEqual(browserQueries.slice(bingBefore), ['synthetic blocked engine', testQuery, testQuery]);

    await click('#open-chat');
    await newSession();
    await ask('Fallback fixture: What is this week’s AI and semiconductor news?', 'Bing supplied the results.');
    await assertCitations();
    await page.ready("document.querySelector('.web-search-notice')?.textContent.includes('Bing supplied the results after DuckDuckGo failed (no-results).')");
    await openModel();
    const duckTimes = alternateQueries.map(({ time }) => time);
    assert.ok(duckTimes.slice(1).every((time, index) => time - duckTimes[index] >= 4900), JSON.stringify(duckTimes));
    assert.equal(bingSessions.length, browserQueries.length);

    configured = true;
    await selectLocale(page, 'zh-TW');
    await click('#gateway-search-refresh');
    await page.ready("!document.querySelector('#gateway-search-default').disabled");
    await page.evaluate(`const select = document.querySelector('#gateway-search-default');
      select.value = ${JSON.stringify(searchName)}; select.dispatchEvent(new Event('change'));`);
    await click('#gateway-search-save');
    await page.ready("document.querySelector('#gateway-search-status').textContent.includes('已儲存')");
    await page.ready(`document.querySelector('#search-source-status').textContent.includes('Gateway · ${searchName}')`);
    await testSearch('找到 3 筆結果');
    assert.deepEqual(queries, [], 'Successful Edge search does not reach Gateway');
    testMode = 'empty';
    await testSearch('找到 3 筆結果');
    assert.deepEqual(queries, [testQuery], 'An empty Edge search reaches the configured Gateway');
    localAvailable = false;
    testMode = 'blocked';
    await testSearch('已設定的 Gateway 搜尋工具沒有回應');
    testMode = 'success';
    assert.deepEqual(queries, [testQuery, testQuery]);
    const bingAfter = browserQueries.length;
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
    await page.ready("document.querySelectorAll('#web-audit-entries tr').length >= 46");
    assert.ok(await page.evaluate("document.querySelector('#web-audit-entries').textContent.includes('synthetic AI semiconductor news')"));

    update = { update_id: 1, message: { message_id: 1, chat: { id: owner, type: 'private' }, from: { id: owner },
      text: '本週 AI 與半導體新聞' } };
    await until(async () => {
      assert.deepEqual(upstreamFailures, []);
      return deliveries.some(message => urls.every(url => message.includes(url))) || undefined;
    }, 75_000).catch(cause => {
      throw new Error(`Telegram did not deliver the cited answer after ${queries.length} searches and ${visits.length} reads`, { cause });
    });
    assert.equal(queries.length, 5);
    assert.equal(browserQueries.length, bingAfter);
    assert.equal(visits.length, 22);
    assert.equal(evidenceOnWire.length, 18);
    context.diagnostic('Web zh-TW/en and Telegram delivered three dated source URLs each');

    configured = false;
    localAvailable = true;
    const duckAfter = alternateQueries.length;
    const previousDeliveries = deliveries.length;
    update = { update_id: 2, message: { message_id: 2, chat: { id: owner, type: 'private' }, from: { id: owner },
      text: 'Browser fixture: 本週 AI 與半導體新聞' } };
    await until(async () => {
      assert.deepEqual(upstreamFailures, []);
      return deliveries.slice(previousDeliveries).some(message => urls.every(url => message.includes(url))) || undefined;
    }, 75_000).catch(cause => {
      throw new Error(`Telegram fallback did not deliver the cited answer after ${browserQueries.length} browser searches`, { cause });
    });
    assert.equal(queries.length, 5);
    assert.equal(browserQueries.length, bingAfter);
    assert.equal(alternateQueries.length, duckAfter + 2);
    assert.equal(bingSessions.length, browserQueries.length);
    assert.equal(visits.length, 27);
    assert.equal(evidenceOnWire.length, 21);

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
    await ask('Classified lookup', '仍可使用網路查詢');
    assert.ok(confidentialChecked);
    assert.equal(queries.length, 5);
    assert.equal(browserQueries.length, bingAfter);
    assert.equal(visits.length, 27);
    const audit = await (await api.post('/api/settings/web-audit', {})).json();
    assert.equal(audit.entries.length, 50);
    assert.equal(typeof audit.next, 'number');
    const earlier = await (await api.post('/api/settings/web-audit', { before: audit.next })).json();
    assert.ok(earlier.entries.length >= 1);
    assert.equal(earlier.next, null);
    const entries = [...audit.entries, ...earlier.entries];
    const tests = entries.filter((entry: { assistant: string }) => entry.assistant !== 'main');
    assert.ok(tests.length >= 12);
    assert.ok(tests.every((entry: { assistant: string; target: string; kind: string }) =>
      entry.assistant === 'settings:search-test' && entry.target === testQuery && entry.kind === 'search'));
    assert.ok(!JSON.stringify(entries).includes(privateExcerpt));
    assert.ok(!JSON.stringify(entries).includes(excerpts[0]));

    await context.test('chat submits through the submit action in one turn, without an approval code', async () => {
      await newSession();
      await selectLocale(page!, 'zh-TW');
      await ask('Request sample submission', 'Sample submitted.');
      assert.equal(submissions, 1);
      assert.equal(await page!.evaluate("!!document.querySelector('#chat-browser-approval')"), false);
    });
  } finally {
    server.closeAllConnections();
    await Promise.all([page?.close(), new Promise<void>(resolve => server.close(() => resolve()))]);
    try { await adapter?.close(); }
    finally {
      if (runtime) assert.equal((await runtime.stop()).orphans, 0);
    }
  }
});

test('Edge parses readable results and classifies blocked and unreadable search pages', { timeout: 90_000 }, async () => {
  const story = 'https://news.example.com/organic';
  const outbound: string[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    outbound.push(url.pathname);
    if (url.pathname === '/') {
      return response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'synthetic-bing=session; Path=/; HttpOnly' })
        .end('<title>Synthetic Bing</title>');
    }
    if (url.pathname === '/redirect') return response.writeHead(302, { Location: '/forbidden' }).end();
    if (url.pathname === '/consent-redirect') return response.writeHead(302, { Location: 'https://consent.google.com/synthetic' }).end();
    if (url.pathname === '/challenge-redirect') return response.writeHead(302, { Location: '/sorry/index' }).end();
    if (url.pathname === '/network') return response.writeHead(502).end();
    if (url.pathname === '/timeout') return;
    if (url.pathname === '/challenge') {
      return response.writeHead(429, { 'Content-Type': 'text/html' }).end('<title>Unusual traffic</title><div id="captcha-form"></div>');
    }
    if (url.pathname === '/duckduckgo-challenge') {
      return response.writeHead(202, { 'Content-Type': 'text/html' }).end('<form id="challenge-form"></form>');
    }
    if (url.pathname === '/duckduckgo-accepted') {
      return response.writeHead(202, { 'Content-Type': 'text/html' }).end('<div class="result--no-result"></div>');
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/consent-page') return response.end('<title>Consent</title><div id="bnp_container"></div>');
    if (url.pathname === '/google-script') {
      return response.end('<meta http-equiv="refresh" content="0; url=/httpservice/retry/enablejs?synthetic">');
    }
    if (url.pathname === '/client-rendered') return response.end(`<div id="b_results"></div>
      <script>document.querySelector('#b_results').innerHTML = '<li class="b_algo"><h2><a href="${story}">Script only</a></h2></li>'</script>`);
    if (url.pathname === '/unsourced-answer') return response.end(`<ol id="b_results">
      <li class="b_ans"><h2>Forecast</h2><a class="wtr_source" href="https://www.bing.com/search?q=forecast">Bing weather</a></li></ol>`);
    if (url.pathname === '/slow-answer') {
      response.write('<ol id="b_results"><li class="b_ans"><div class="news-card">');
      await new Promise(resolve => setTimeout(resolve, 400));
      return response.end(`<h3><a href="${story}">Organic result</a></h3><time datetime="${date}"></time>
        <p class="b_lineclamp2">Snippet from Bing</p></div></li></ol>
        <aside id="b_context"><div class="b_ans"><a class="wtr_source" href="https://weather.example.com/forecast">Forecast source</a></div></aside>`);
    }
    if (url.pathname === '/duckduckgo') {
      assert.equal(url.searchParams.get('q'), 'synthetic site:news.example.com');
      return response.end(`<div id="links"><div class="result result--ad">Advertisement</div><div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=${encodeURIComponent(story)}">Organic result</a>
        <a class="result__snippet">Snippet from DuckDuckGo</a></div></div>`);
    }
    if (url.pathname === '/google') {
      assert.equal(url.searchParams.get('tbs'), 'qdr:w');
      response.setHeader('Accept-CH', 'Sec-CH-UA-Arch');
      response.setHeader('Critical-CH', 'Sec-CH-UA-Arch');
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
    // Two searches may wait behind the running one, as many as one turn runs at once; a third is refused.
    const waiting = [1, 2].map(() => duck.search('duckduckgo', args, cancelled.signal, () => assert.fail('Cancelled queued search ran')));
    await assert.rejects(duck.search('duckduckgo', { query: 'synthetic' }, signal, authorize), BrowserSearchRateLimit);
    cancelled.abort();
    for (const queued of waiting) await assert.rejects(queued, { name: 'AbortError' });
    const queued = duck.search('duckduckgo', args, signal, authorize);
    const expected = [{ title: 'Organic result', snippet: 'Snippet from DuckDuckGo', url: story, date: null }];
    assert.deepEqual(await duckResults, expected);
    assert.deepEqual(await queued, expected);
    const google = await provider('/google').search('google', { query: 'synthetic', recency: 'week' }, signal, authorize);
    assert.deepEqual(google, [{ title: 'Organic result', snippet: 'Snippet from Google', url: story, date: date + 'T00:00:00.000Z' }]);
    const failures: [string, 'bing' | 'google' | 'duckduckgo', BrowserSearchReason][] = [
      ['/redirect', 'bing', 'redirect-blocked'],
      ['/consent-redirect', 'google', 'consent'],
      ['/challenge-redirect', 'google', 'challenge'],
      ['/challenge', 'google', 'challenge'],
      ['/duckduckgo-challenge', 'duckduckgo', 'challenge'],
      ['/duckduckgo-accepted', 'duckduckgo', 'engine-blocked'],
      ['/consent-page', 'bing', 'consent'],
      ['/google-script', 'google', 'layout'],
      ['/client-rendered', 'bing', 'layout'],
      ['/unsourced-answer', 'bing', 'layout'],
      ['/network', 'bing', 'engine-http'],
      ['/timeout', 'bing', 'timeout'],
    ];
    const answer = await provider('/slow-answer').search('bing', { query: 'synthetic' }, signal, authorize);
    assert.deepEqual(answer, [
      { title: 'Organic result', snippet: 'Snippet from Bing', url: story, date: date + 'T00:00:00.000Z' },
      { title: 'Forecast source', snippet: '', url: 'https://weather.example.com/forecast', date: null },
    ]);
    const denied = new BrowserSearchError('consent');
    let authorizationCalls = 0;
    await assert.rejects(provider('/forbidden').searchWithFallback('bing', { query: 'synthetic' }, signal, () => {
      authorizationCalls++;
      throw denied;
    }, 'duckduckgo'), error => error === denied);
    assert.equal(authorizationCalls, 1);
    for (const [path, engine, reason] of failures) {
      const query = { query: 'synthetic' };
      // Each case launches its own Edge; a shared budget for the whole table would expire under load.
      const caseSignal = AbortSignal.timeout(45_000);
      await assert.rejects(provider(path).search(engine, query, caseSignal, authorize), { reason, message: reason });
    }
    // A timeout or an HTTP error moves on to the fallback engine within the same ten-second budget.
    const started = performance.now();
    await assert.rejects(browserSearch(value => value, { bing: new URL('/timeout', origin), duckduckgo: new URL('/network', origin) })
      .searchWithFallback('bing', { query: 'synthetic' }, AbortSignal.timeout(45_000), authorize, 'duckduckgo'),
    { reason: 'engine-http', fallback: { from: 'bing', to: 'duckduckgo', reason: 'timeout' } });
    assert.ok(performance.now() - started < 12_000, String(performance.now() - started));
    assert.deepEqual(outbound, ['/duckduckgo', '/duckduckgo', '/google', '/', '/slow-answer',
      ...failures.flatMap(([path, engine]) => engine === 'bing' ? ['/', path] : [path]), '/', '/timeout', '/network']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

/** A synthetic search engine: a home page that sets the session cookie, an empty Bing page and readable result pages. */
async function engineFixture(context: { after: (fn: () => unknown) => void }, story: string, outbound: string[]) {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    outbound.push(url.pathname);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/') return response.writeHead(200, { 'Set-Cookie': 'synthetic-bing=session; Path=/' }).end('<title>Synthetic Bing</title>');
    // Like Bing for a throttled company address: HTTP 200 and a results page without results.
    if (url.pathname === '/bing-empty') return response.end('<ol id="b_results"><li class="b_no">There are no results</li></ol>');
    if (url.pathname === '/bing') return response.end(`<ol id="b_results"><li class="b_algo"><h2><a href="${story}">Organic result</a></h2></li></ol>`);
    if (url.pathname === '/duckduckgo') {
      return response.end(`<div id="links"><div class="result"><a class="result__a" href="https://duckduckgo.com/l/?uddg=${
        encodeURIComponent(story)}">Organic result</a><a class="result__snippet">Snippet from DuckDuckGo</a></div></div>`);
    }
    response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  return (server.address() as AddressInfo).port;
}

test('an empty Bing page falls back to DuckDuckGo at once, and a repeatedly empty Bing moves behind it', { timeout: 120_000 }, async context => {
  const story = 'https://news.example.com/organic';
  const outbound: string[] = [];
  const origin = `http://127.0.0.1:${await engineFixture(context, story, outbound)}`;
  const attempts: SearchAttempt[] = [];
  const search = browserSearch(value => value, { bing: new URL('/bing-empty', origin), duckduckgo: new URL('/duckduckgo', origin) },
    { onAttempt: attempt => attempts.push(attempt) });
  const query = 'synthetic weather query';
  const run = () => search.searchWithFallback('bing', { query }, AbortSignal.timeout(45_000), () => {}, 'duckduckgo');
  const first = await run();
  assert.equal(first.searchEngine, 'duckduckgo');
  assert.deepEqual(first.searchFallback, { from: 'bing', to: 'duckduckgo', reason: 'no-results' });
  assert.deepEqual(first.results.map(result => result.url), [story]);
  await run();
  outbound.length = 0;
  // After two empty answers in a row Bing goes second, so the next search asks DuckDuckGo only and says why.
  const third = await run();
  assert.equal(third.searchEngine, 'duckduckgo');
  assert.deepEqual(third.searchFallback, { from: 'bing', to: 'duckduckgo', reason: 'no-results' });
  assert.deepEqual(outbound, ['/duckduckgo']);
  // One record per attempt: engine, outcome, HTTP status and duration, never the query.
  assert.deepEqual(attempts.map(attempt => [attempt.engine, attempt.outcome, attempt.status, attempt.fallback]), [
    ['bing', 'no-results', 200, false], ['duckduckgo', 'ok', 200, true],
    ['bing', 'no-results', 200, false], ['duckduckgo', 'ok', 200, true],
    ['duckduckgo', 'ok', 200, false]]);
  assert.ok(attempts.every(attempt => attempt.durationMs >= 0 && !JSON.stringify(attempt).includes(query)));
});

test('browser search reaches the engine through the system proxy and still refuses this computer', { timeout: 120_000 }, async context => {
  const story = 'https://news.example.com/organic';
  const outbound: string[] = [];
  const fixture = await engineFixture(context, story, outbound);
  // A synthetic company proxy: absolute-form requests for search.example.invalid reach the fixture, the rest is refused.
  const seen: string[] = [];
  const proxy = createServer((request, response) => {
    seen.push(request.url ?? '');
    const target = URL.parse(request.url ?? '');
    if (target?.hostname !== 'search.example.invalid') {
      return response.writeHead(403, { 'X-Squid-Error': 'ERR_ACCESS_DENIED 0', 'Content-Type': 'text/html' }).end('<title>Denied</title>');
    }
    const forward = httpRequest({ host: '127.0.0.1', port: fixture, path: target.pathname + target.search, method: request.method,
      headers: request.headers }, reply => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    });
    forward.once('error', () => response.destroy());
    forward.end();
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  context.after(() => {
    proxy.closeAllConnections();
    return new Promise<void>(resolve => proxy.close(() => resolve()));
  });
  const proxyPort = (proxy.address() as AddressInfo).port;
  // A synthetic PAC answer for every name, and a company DNS that knows no public names.
  const network: SystemNetwork = { resolve: async url => routeFor(url, { auto: { detect: true } }, `PROXY 127.0.0.1:${proxyPort}`) };
  const lookup = async (host: string) => host === 'rebind.example.invalid' ? ['127.0.0.1'] :
    Promise.reject(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }));
  const engine = (host: string) => browserSearch(value => value, { bing: new URL(`http://${host}:${fixture}/bing`) }, { network, lookup });
  const results = await engine('search.example.invalid').search('bing', { query: 'synthetic' }, AbortSignal.timeout(45_000), () => {});
  assert.deepEqual(results.map(result => result.url), [story]);
  assert.deepEqual(seen.map(url => new URL(url).pathname), ['/', '/bing']);
  assert.deepEqual(outbound, ['/', '/bing']);
  // A name whose local answer is this computer is refused before the proxy is asked.
  await assert.rejects(engine('rebind.example.invalid').search('bing', { query: 'synthetic' }, AbortSignal.timeout(45_000), () => {}),
    BrowserSearchError);
  assert.equal(seen.length, 2);
  // A site the proxy refuses is reported as blocked by the proxy, not as an engine failure.
  await assert.rejects(engine('other.example.invalid').search('bing', { query: 'synthetic' }, AbortSignal.timeout(45_000), () => {}),
    { reason: 'proxy-blocked' });
  assert.equal(outbound.length, 2);
});

test('Edge primes a disposable Bing session before releasing the search request', async context => {
  const outbound: { url: string; method?: string; cookie?: string; authorized: number }[] = [];
  const crossOriginRequests: string[] = [];
  const crossOrigin = createServer((request, response) => {
    crossOriginRequests.push(request.url!);
    response.writeHead(404).end();
  });
  crossOrigin.listen(0, '127.0.0.1');
  await once(crossOrigin, 'listening');
  context.after(() => {
    crossOrigin.closeAllConnections();
    return new Promise<void>(resolve => crossOrigin.close(() => resolve()));
  });
  const crossPort = (crossOrigin.address() as AddressInfo).port;
  const offOrigin = `http://127.0.0.1:${crossPort}/forbidden`;
  const resultURL = 'https://weather.example.com/forecast';
  const session = 'synthetic-bing=session';
  let authorized = 0;
  let priming: 'success' | 'consent' | 'challenge' | 'missing-cookie' = 'success';
  const server = createServer((request, response) => {
    const { url = '', method, headers } = request;
    outbound.push({ url, method, cookie: headers.cookie, authorized });
    if (url === '/') {
      if (priming === 'consent') return response.writeHead(302, { Location: '/consent' }).end();
      response.setHeader('Content-Type', 'text/html');
      if (priming === 'challenge') return response.writeHead(429).end('<div id="b_captcha"></div>');
      if (priming === 'success') response.setHeader('Set-Cookie', [session + '; Path=/; HttpOnly; SameSite=Strict',
        'path-only=discard; Path=/elsewhere', 'domain-only=discard; Domain=example.com']);
      return response.end(`<title>Synthetic Bing</title><img src="/forbidden"><iframe src="${offOrigin}"></iframe>
        <script>fetch('/forbidden')</script>`);
    }
    if (url.startsWith('/search?')) {
      response.setHeader('Content-Type', 'text/html');
      // Like Bing, return unrelated results without a session or to a client that announces headless mode.
      const href = headers.cookie === session && !/Headless/i.test(headers['user-agent'] ?? '') && headers['accept-language'] ?
        resultURL : 'https://example.com/unrelated';
      return response.end(`<iframe src="${offOrigin}"></iframe><ol id="b_results">
        <li class="b_algo"><h2><a href="${href}">Organic result</a></h2></li></ol>`);
    }
    response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/search`);
  const args = { query: '台北市 今天 天氣', domains: ['weather.example.com'] };
  const lookup = (authorize = () => { authorized++; }) =>
    browserSearch(value => value, url).search('bing', args, new AbortController().signal, authorize);
  assert.deepEqual(await lookup(), [{ title: 'Organic result', url: resultURL, snippet: '', date: null }]);
  const query = new URLSearchParams({ q: '台北市 今天 天氣 site:weather.example.com' });
  assert.deepEqual(outbound.splice(0), [
    { url: '/', method: 'GET', cookie: undefined, authorized: 1 },
    { url: '/search?' + query, method: 'GET', cookie: session, authorized: 2 },
  ]);
  const denied = new Error('Search authorization changed');
  await assert.rejects(lookup(() => {
    if (++authorized === 4) throw denied;
  }), error => error === denied);
  assert.deepEqual(outbound.splice(0), [{ url: '/', method: 'GET', cookie: undefined, authorized: 3 }]);
  for (const [mode, reason] of [['consent', 'consent'], ['challenge', 'challenge'], ['missing-cookie', 'engine-blocked']] as const) {
    priming = mode;
    const expected = authorized + 1;
    await assert.rejects(lookup(), { reason });
    assert.equal(authorized, expected);
    assert.deepEqual(outbound.splice(0), [{ url: '/', method: 'GET', cookie: undefined, authorized: expected }]);
  }
  assert.deepEqual(crossOriginRequests, []);
});

test('the browser reader renders script pages in the dedicated Edge and denies private, popup, dialog and download effects', { timeout: 120_000 }, async t => {
  const publicIP = [8, 8, 8, 8].join('.');
  const loopback = [127, 0, 0, 1].join('.');
  const marker = 'Rendered synthetic forecast: 19 to 24 degrees with light wind.';
  const paragraph = (text: string) => `<p>${text} ${'Additional rendered sentence for the synthetic page. '.repeat(12)}</p>`;
  const visits: { path: string; agent?: string; language?: string; cookie?: string }[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    visits.push({ path, agent: request.headers['user-agent'], language: request.headers['accept-language'], cookie: request.headers.cookie });
    const html = (body: string) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    if (path === '/script-page') {
      return html(`<title>Synthetic forecast</title><main id="app">Loading</main><script>
        setTimeout(async () => {
          const data = await (await fetch('/forecast.json')).json();
          document.querySelector('#app').innerHTML = ${JSON.stringify(paragraph(''))}.replace('<p>', '<p>' + data.text);
        }, 300);</script>`);
    }
    if (path === '/forecast.json') return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: marker }));
    if (path === '/private-page') {
      return html(`<title>Private probes</title><main id="app">Loading</main>
        <iframe src="http://localhost:${port}/secret-localhost"></iframe><script>
        const probes = ['http://${loopback}:${port}/secret-literal', 'http://rebind.example.com:${port}/secret-rebind',
          'http://mixed.example.com:${port}/secret-mixed', 'http://[::1]:${port}/secret-v6', 'file:///C:/Windows/win.ini'];
        Promise.allSettled(probes.map(url => fetch(url))).then(() => {
          new Image().src = '/secret-image.png';
          document.querySelector('#app').innerHTML = ${JSON.stringify(paragraph('Private probes finished.'))};
        });</script>`);
    }
    if (path === '/dialog-page') {
      return html(`<title>Dialogs</title><main id="app">Loading</main><script>
        alert('synthetic alert'); confirm('synthetic confirm');
        const opened = window.open('/popup-open');
        const link = Object.assign(document.createElement('a'), { href: '/popup-link', target: '_blank' });
        document.body.append(link); link.click();
        document.querySelector('#app').innerHTML = ${JSON.stringify(paragraph('Dialogs dismissed.'))} + (opened ? 'opened' : 'no window');
        </script>`);
    }
    if (path === '/download-page') {
      return html(`<title>Downloads</title><main id="app">Loading</main><script>
        document.querySelector('#app').innerHTML = ${JSON.stringify(paragraph('Download page text.'))};
        const link = Object.assign(document.createElement('a'), { href: '/download-link', download: 'synthetic.bin' });
        document.body.append(link); link.click();
        setTimeout(() => { location.href = '/download-navigation'; }, 100);</script>`);
    }
    if (path.startsWith('/download-')) {
      return response.writeHead(200, { 'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="synthetic.bin"' }).end('synthetic download body');
    }
    // A plain refusal. A human check such as "Just a moment..." is handed to the owner instead (tests/e2e/web-edge.test.ts).
    if (path === '/refused') return response.writeHead(403, { 'content-type': 'text/html' }).end('<title>403 Forbidden</title>');
    response.writeHead(404).end();
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const lookups: string[] = [];
  const dials: string[] = [];
  const blocked: string[] = [];
  const lookup = async (host: string) => {
    lookups.push(host);
    return host === 'rebind.example.com' ? [[10, 0, 0, 1].join('.')] :
      host === 'mixed.example.com' ? [publicIP, [192, 168, 0, 10].join('.')] : [publicIP];
  };
  const render = renderedReader({
    profile: join(mkdtempSync(join(dataDirectory(), 'web-edge-')), 'profile'),
    lookup,
    // Only the socket is replaced by the local fixture. Edge, CDP interception and the proxy checks still run.
    dial: (address, target) => {
      dials.push(`${address}:${target}`);
      // Intranet answers are reachable since 2026-11-30 (1.0.23 gates); the fixture serves every host on loopback.
      assert.ok(address === publicIP || address === [10, 0, 0, 1].join('.'), address);
      return connect({ host: loopback, port: target });
    },
    blocked: (kind, url) => blocked.push(`${kind} ${url}`),
  });
  assert.ok(render.available(), 'Microsoft Edge is required for the browser reader');
  t.after(() => render.close());
  const staticRead = webReader(lookup, (url, address, signal) => {
    assert.equal(address, publicIP);
    return requestPinned(url, loopback, signal);
  });
  const read = webReader(lookup, (url, address, signal) => requestPinned(url, loopback, signal), render);
  const base = `http://pages.example.com:${port}`;
  const audits: string[] = [];
  let authorized = 0;
  const get = (path: string, authorize = () => { authorized++; }) =>
    read(base + path, new AbortController().signal, authorize, { rendering: url => audits.push(url) });
  await t.test('a static read gets the script shell and the browser read gets the rendered text', async () => {
    const shell = await staticRead(base + '/script-page', new AbortController().signal, () => {});
    assert.match(shell.text, /Loading/);
    assert.doesNotMatch(shell.text, /Rendered synthetic forecast/);
    visits.length = 0;
    const page = await get('/script-page');
    assert.equal(page.rendered, true);
    assert.equal(page.url, base + '/script-page');
    assert.equal(page.title, 'Synthetic forecast');
    assert.ok(page.text.includes(marker));
    assert.ok(page.text.length <= 12_000);
    assert.deepEqual(audits.splice(0), [base + '/script-page']);
    assert.ok(authorized >= 4, String(authorized));
    const browserVisits = visits.filter(visit => visit.path === '/script-page').slice(1);
    assert.equal(browserVisits.length, 1);
    for (const visit of [...browserVisits, ...visits.filter(visit => visit.path === '/forecast.json')]) {
      assert.match(visit.agent ?? '', /Edg\//);
      assert.doesNotMatch(visit.agent ?? '', /Headless/i);
      assert.match(visit.language ?? '', new RegExp('^' + Intl.DateTimeFormat().resolvedOptions().locale));
      assert.equal(visit.cookie, undefined);
    }
    assert.ok(dials.every(dial => dial.startsWith(publicIP + ':')));
  });
  await t.test('loopback, localhost and non-HTTP requests from the page never leave the browser; intranet hosts are reached', async () => {
    blocked.length = visits.length = 0;
    const page = await get('/private-page');
    assert.match(page.text, /Private probes finished/);
    // Names whose DNS answers are private (intranet) are reached since 2026-11-30 (DECISIONS, 1.0.23 gates).
    assert.deepEqual(visits.filter(visit => visit.path.startsWith('/secret')).map(visit => visit.path).sort(),
      ['/secret-mixed', '/secret-rebind']);
    const denied = blocked.join('\n');
    // CDP denies literal loopback targets and localhost: this computer stays out of reach.
    assert.match(denied, new RegExp(`address http://${loopback.replaceAll('.', '\\.')}:${port}/secret-literal`));
    assert.match(denied, /address http:\/\/\[::1\]:\d+\/secret-v6/);
    assert.match(denied, /address http:\/\/localhost:\d+\/secret-localhost/);
    assert.doesNotMatch(denied, /rebind\.example\.com|mixed\.example\.com/);
    assert.match(denied, /resource http:\/\/pages\.example\.com:\d+\/secret-image\.png/);
    assert.ok(lookups.includes('rebind.example.com') && lookups.includes('mixed.example.com'));
    audits.length = 0;
  });
  await t.test('dialogs are dismissed and new windows never open', async () => {
    blocked.length = visits.length = 0;
    const page = await get('/dialog-page');
    assert.match(page.text, /Dialogs dismissed\.[\s\S]*no window/);
    assert.ok(blocked.filter(entry => entry.startsWith('dialog')).length >= 2, blocked.join('\n'));
    assert.deepEqual(visits.filter(visit => visit.path.startsWith('/popup')), []);
    audits.length = 0;
  });
  await t.test('downloads are abandoned and the page keeps its text', async () => {
    blocked.length = 0;
    const page = await get('/download-page');
    assert.match(page.text, /Download page text/);
    assert.equal(page.url, base + '/download-page');
    assert.ok(blocked.some(entry => /^(?:download|resource) .*\/download-link$/.test(entry)), blocked.join('\n'));
    assert.ok(blocked.some(entry => /^download .*\/download-navigation$/.test(entry)), blocked.join('\n'));
    audits.length = 0;
  });
  await t.test('a page that stays refused in the browser fails as blocked', async () => {
    await assert.rejects(get('/refused'), /web-read-unavailable/);
    assert.deepEqual(audits.splice(0), [base + '/refused']);
  });
  await t.test('losing web access stops the browser read', async () => {
    const denied = new Error('Web access changed');
    let checks = 0;
    await assert.rejects(get('/script-page', () => { if (++checks === 5) throw denied; }), error => error === denied);
  });
});
