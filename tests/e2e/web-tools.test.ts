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
  const visits: string[] = [];
  const upstreamFailures: unknown[] = [];
  const deliveries: string[] = [];
  let update: object | undefined;
  let configured = false;
  let unavailableChecked = false;
  let confidentialChecked = false;
  let expiredChecked = false;
  const server = createServer(async (request, response) => {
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
    const capture = async (name: string, selector: string) => {
      if (process.env.OEP_CAPTURE_WEB_TOOLS !== '1') return;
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
        !document.querySelector('#send').disabled`, 30_000);
      assert.deepEqual(upstreamFailures, []);
    };
    await openModel();
    await page.ready("document.querySelector('#gateway-search-status').textContent.includes('Gateway 尚未設定搜尋服務')");
    assert.equal(await page.evaluate("document.querySelector('#gateway-search-default').disabled"), true);
    await click('#open-chat');
    await click('#new-session');
    await ask('Check Gateway setup for current news', guidanceUnavailable);
    assert.ok(unavailableChecked);
    assert.equal(queries.length, 0);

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
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.message.assistant a[href]')].map(a => a.getAttribute('href'))"), urls);
      assert.ok(await page.evaluate(`document.querySelector('.message.assistant:has(a[href])').textContent.includes(${JSON.stringify(date)})`));
      await capture(locale + '-answer', '.message.assistant:has(a[href])');
      if (locale === 'en') await ask('Check evidence expiry', 'Evidence expiry checked');
      await openModel();
    }
    assert.ok(expiredChecked);
    await click('#web-lookup-audit summary');
    await page.ready("document.querySelectorAll('#web-audit-entries tr').length === 8");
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
    assert.equal(visits.length, 9);
    assert.equal(evidenceOnWire.length, 9);
    context.diagnostic('Web zh-TW/en and Telegram delivered three dated source URLs each');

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
    assert.equal(visits.length, 9);
    const audit = await (await api.post('/api/settings/web-audit', {})).json();
    assert.equal(audit.entries.length, 12);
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
