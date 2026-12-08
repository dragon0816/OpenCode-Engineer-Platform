import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { sampleID, samplePage, samplePlugin } from '../fixtures/plugins/package.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import { until } from '../../scripts/phase0/probe-http.ts';

test('Chromium installs an unsigned plugin with consent and mounts the bilingual page with keyboard navigation', async () => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-plugin', aliases: ['synthetic-plugin'], builtInAliases: ['synthetic-plugin'],
    aliasHealth: () => [{ alias: 'synthetic-plugin', healthy: true }], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined, { dataRoot: root, version: '0.8.0' });
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    page = await chromium(join(root, 'chromium'));
    await page.command('Page.navigate', { url: app.pairURL() });
    await page.ready('document.querySelector("#open-capabilities")?.disabled === false');
    await page.ready('document.querySelector("#connection").textContent === "已連線"');
    await page.evaluate('document.querySelector("#open-capabilities").click()');
    await page.ready('!document.querySelector("#capabilities-view").hidden');
    await page.evaluate('document.querySelector("#install-plugin").focus()');
    const file = join(root, 'synthetic.oepplugin');
    const sample = samplePlugin({ range: '^2.0.0', body: '<img src=x onerror=alert(1)> Synthetic Application content' });
    writeFileSync(file, sample);
    const { root: documentRoot } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
    const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: documentRoot.nodeId, selector: '#plugin-file' });
    await page.command('DOM.setFileInputFiles', { nodeId, files: [file] });
    await page.ready('document.querySelector("#plugin-dialog").open');
    assert.match(await page.evaluate<string>('document.querySelector("#plugin-dialog").innerText'), /申請權限[\s\S]*相容範圍/u);
    // The owner compares this with the hash `oep-plugin pack` printed (help page and SDK, 1.0.54 acceptance).
    assert.ok((await page.evaluate<string>('document.querySelector("#plugin-dialog").innerText'))
      .includes('套件 SHA-256：' + verifyPackage(sample).digest));
    // No consent checkbox (DECISIONS 2026-11-30, 1.0.23 gates): only the compatibility override of this out-of-range plugin.
    assert.equal(await page.evaluate('document.querySelectorAll("#plugin-dialog input").length'), 1);
    assert.equal(await page.evaluate('document.querySelector("#plugin-dialog button:last-child").disabled'), true);
    await page.evaluate(`document.querySelector('#plugin-dialog input').click(); document.querySelector('#plugin-dialog button:last-child').click()`);
    await page.ready('!document.querySelector("#plugin-dialog").open && !!document.querySelector("[data-plugin-page]") && document.activeElement.id === "install-plugin"', 25_000);
    const entry = `#rail-functions [data-plugin-page="${samplePage}"]`;
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(entry)}).textContent`), '合成建置工具');
    const pressSpace = async () => {
      for (const type of ['keyDown', 'keyUp']) {
        await page!.command('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32,
          ...(type === 'keyDown' ? { text: ' ' } : {}) });
      }
    };
    await page.evaluate(`document.querySelector(${JSON.stringify(entry)}).focus()`);
    assert.equal(await page.evaluate('document.activeElement.dataset.pluginPage'), samplePage);
    await pressSpace();
    await page.ready('document.querySelector("#plugin-page-content").textContent === "合成應用程式內容"').catch(async (error) => {
      const state = await page!.evaluate(`({ focus: document.activeElement.outerHTML.slice(0, 180), railHidden: document.querySelector('#session-sidebar').hidden,
        pageHidden: document.querySelector('#plugin-page-view').hidden, content: document.querySelector('#plugin-page-content').textContent })`);
      throw new Error('Plugin page did not mount: ' + JSON.stringify(state), { cause: error });
    });
    assert.equal(await page.evaluate('document.activeElement.id'), 'plugin-page-title');
    assert.equal(await page.evaluate('document.querySelector("#work-area #plugin-page-title").textContent'), '合成建置工具');
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(entry)}).getAttribute('aria-current')`), 'page');
    const api = `/api/plugins/${sampleID}/pages/${samplePage}/${verifyPackage(sample).digest}`;
    const headers = await page.evaluate<string[]>(`fetch(${JSON.stringify(api)}).then(r => [r.headers.get('content-type'), r.headers.get('content-security-policy')])`);
    assert.match(headers[0], /^application\/json/);
    assert.match(headers[1], /default-src 'none'.*frame-ancestors 'none'/);

    await page.evaluate(`const picker = document.querySelector('#menu-locale'); picker.value = 'en'; picker.dispatchEvent(new Event('change'))`);
    await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await page.ready('innerWidth === 390 && document.querySelector("#session-sidebar").hidden');
    assert.match(await page.evaluate<string>('document.querySelector("#plugin-page-content").textContent'), /^<img src=x onerror=alert\(1\)> Synthetic Application content$/);
    assert.equal(await page.evaluate('document.querySelector("#plugin-page-content img") === null'), true);
    await page.evaluate('document.querySelector("#toggle-sidebar").focus()');
    await pressSpace();
    await page.ready('!document.querySelector("#session-sidebar").hidden');
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(entry)}).textContent`), 'Synthetic builder');
    await page.evaluate(`document.querySelector(${JSON.stringify(entry)}).focus()`);
    await pressSpace();
    await page.ready('document.querySelector("#session-sidebar").hidden && document.activeElement.id === "plugin-page-title"');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);

    const worker = await page.evaluate<number>(`fetch('/api/plugins/${sampleID}/workers/oep.synthetic.worker').then(r => r.status)`);
    assert.equal(worker, 404);
    {
      using db = new DatabaseSync(join(web, 'web.sqlite'), { readOnly: true });
      const row = db.prepare('SELECT artifact FROM plugin_packages WHERE plugin_id = ?').get(sampleID);
      assert.ok(row);
      writeFileSync(join(root, 'plugins', 'packages', sampleID, '1.0.0', row.artifact + '.oepplugin'), samplePlugin({ body: 'Trusted recovery' }));
    }
    await page.evaluate(`fetch(${JSON.stringify(api)}).then(r => r.status)`);
    await page.evaluate(`document.querySelector('#toggle-sidebar').click(); document.querySelector('#open-capabilities').click()`);
    await page.ready(`document.querySelector('#plugins-list').textContent.includes('Disabled because the installed package changed')`);
    await page.evaluate(`[...document.querySelectorAll('#plugins-list button')].find(button => button.textContent === 'Reinstall / trust current version').click()`);
    await page.ready(`document.querySelector('#plugins-status').textContent === 'Application changes saved.' && !!document.querySelector('[data-plugin-page]')`);
  } finally {
    await page?.close();
    await app.close();
  }
});

test('manifest intake routes Telegram and Web to declared workers, with consent and durable owner choices', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const owner = { id: 42 };
  const chat = { id: 42, type: 'private' };
  const updates: Update[] = [];
  const messages: { text: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } }[] = [];
  const csv = Buffer.from('device,count\nSYN-1,3\n');
  const transport = createServer(async (request, response) => {
    if (request.method === 'GET') {
      assert.match(request.url!, /\/documents\/synthetic\.csv$/);
      response.end(csv);
      return;
    }
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const input = JSON.parse(raw);
    let result: unknown = true;
    switch (request.url?.split('/').at(-1)) {
      case 'getMe': result = { id: 73, is_bot: true }; break;
      case 'getUpdates': result = updates.filter(({ update_id }) => update_id >= input.offset); break;
      case 'getFile': result = { file_path: 'documents/synthetic.csv', file_size: csv.length }; break;
      case 'sendMessage':
        result = { message_id: messages.push(input) };
        break;
      case 'editMessageText': result = { message_id: input.message_id }; break;
    }
    response.end(JSON.stringify({ ok: true, result }));
  });
  await new Promise<void>(done => transport.listen(0, '127.0.0.1', done));
  const address = transport.address();
  assert.ok(address && typeof address !== 'string');
  const runtime = { root, alias: 'synthetic', aliases: ['synthetic'], builtInAliases: ['synthetic'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, true, undefined, {
    readCredentials: () => ({ OEP_TELEGRAM_ALLOWED_USER_ID: '42', OEP_TELEGRAM_MAIN_BOT_TOKEN: '73:fixture-intake' }),
    createApi: value => new TelegramApi(value, 'http://127.0.0.1:' + address.port),
  }, undefined, undefined, undefined, { dataRoot: root, version: '0.8.0' });
  let browser: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    browser = await chromium(join(root, 'chromium'));
    await browser.command('Page.navigate', { url: app.pairURL() });
    await browser.ready('document.querySelector("#connection").textContent === "已連線"');
    const api = <T>(path: string, options: string = '{}') =>
      browser!.evaluate<T>(`import('/api.js').then(({request}) => request(${JSON.stringify(path)}, ${options}))`);
    const post = <T>(path: string, data: object, token?: string) => api<T>(path, JSON.stringify({ data, pluginToken: token }));
    const ungranted = samplePlugin({ intake: 'ungranted' });
    const denied = await browser.evaluate<number>(`import('/api.js').then(({request}) =>
      request('/api/plugins/preview', { bytes: new Uint8Array(${JSON.stringify([...ungranted])}) }).catch(error => error.status))`);
    assert.equal(denied, 400);
    assert.deepEqual(await api('/api/plugins'), []);

    const sample = samplePlugin({ intake: 'valid' });
    const archive = join(root, 'synthetic-intake.oepplugin');
    writeFileSync(archive, sample);
    await browser.evaluate('document.querySelector("#open-capabilities").click()');
    const { root: documentRoot } = await browser.command<{ root: { nodeId: number } }>('DOM.getDocument');
    const { nodeId } = await browser.command<{ nodeId: number }>('DOM.querySelector', { nodeId: documentRoot.nodeId, selector: '#plugin-file' });
    await browser.command('DOM.setFileInputFiles', { nodeId, files: [archive] });
    await browser.ready('document.querySelector("#plugin-dialog").open');
    const consent = await browser.evaluate<string>('document.querySelector("#plugin-dialog").innerText');
    for (const text of ['收件規則', '摘要合成網址', '處理合成表格', 'telegram-main', '.csv', 'text/csv']) assert.ok(consent.includes(text));
    // A compatible plugin installs with the Install button alone.
    assert.equal(await browser.evaluate('document.querySelectorAll("#plugin-dialog input").length'), 0);
    await browser.evaluate('document.querySelector("#plugin-dialog button:last-child").click()');
    await browser.ready('!document.querySelector("#plugin-dialog").open && !!document.querySelector("[data-plugin-page]")');

    const path = '/api/plugins/' + sampleID;
    const pagePath = `${path}/pages/${samplePage}/${verifyPackage(sample).digest}`;
    let { token } = await api<{ token: string }>(pagePath);
    const call = <T>(method: string, params: object = {}) => post<T>(path + '/runtime', { method, params }, token);
    const landed = (event: number) => {
      using db = new DatabaseSync(join(web, 'web.sqlite'), { readOnly: true, timeout: 5000 });
      return db.prepare('SELECT id,state,progress,length(bytes) AS bytes FROM plugin_intakes WHERE json_extract(event_key,\'$[4]\')=?')
        .get(String(event));
    };
    const waitState = async (event: number, state: string) => {
      await until(() => landed(event)?.state === state ? Promise.resolve(true) : Promise.resolve(undefined));
      assert.equal(landed(event)?.state, state);
    };
    const message = (update_id: number, payload: Pick<Update['message'] & object, 'text' | 'document'>) =>
      updates.push({ update_id, message: { chat, from: owner, ...payload } });

    message(1, { text: 'https://public.invalid/synthetic' });
    await waitState(1, 'succeeded');
    assert.equal(landed(1)?.progress, 100);
    assert.equal(landed(1)?.bytes, null);

    message(2, { text: 'https://north.tables.invalid/report' });
    await waitState(2, 'choice');
    const attempted = await until(async () => messages.find(message => message.reply_markup?.inline_keyboard));
    assert.ok(attempted);
    const buttons = attempted.reply_markup!.inline_keyboard.flat();
    assert.deepEqual(buttons.map(button => button.text), ['摘要合成網址', '處理合成表格']);
    const callback = { id: 'synthetic-choice', message: { chat }, data: buttons[0].callback_data };
    updates.push({ update_id: 3, callback_query: { ...callback, from: { id: 999 } } });
    updates.push({ update_id: 4, callback_query: { ...callback, from: owner } });
    await waitState(2, 'succeeded');

    message(5, { document: { file_id: 'synthetic-csv', file_name: 'SYN.CSV', file_size: csv.length, mime_type: 'text/csv' } });
    await waitState(5, 'settings');
    const { id } = landed(5)!;
    assert.equal(landed(5)?.bytes, csv.length);
    await browser.evaluate('document.querySelector("[data-plugin-page]").click()');
    await browser.ready('document.querySelector("#plugin-page-actions").textContent.includes("工作表名稱")');
    await browser.evaluate(`const label = [...document.querySelectorAll('#plugin-page-actions label')].find(item => item.textContent === '工作表名稱');
      label.querySelector('input').value = 'Synthetic Sheet';
      [...label.parentElement.querySelectorAll('button')].find(button => button.textContent === '繼續處理').click();`);
    await waitState(5, 'succeeded');
    assert.equal(landed(5)?.id, id);

    await post(path + '/disable', {});
    message(6, { text: 'https://public.invalid/disabled' });
    await waitState(6, 'parked');
    await post(path + '/enable', {});
    await waitState(6, 'succeeded');

    ({ token } = await api<{ token: string }>(pagePath));
    const choice = await call<{ id: string; state: string; candidates: { rule: string; index: number }[] }>('intake.submit',
      { id: randomUUID(), text: 'https://west.tables.invalid/web-entry' });
    assert.equal(choice.state, 'choice');
    const result = await call<{ state: string }>('intake.resume', { id: choice.id, choice: choice.candidates[0].index });
    assert.equal(result.state, 'succeeded');
  } finally {
    await browser?.close();
    await app.close();
    transport.closeAllConnections();
    await new Promise<void>((done, fail) => transport.close(error => error ? fail(error) : done()));
  }
});

test('Chromium streams a synthetic plugin build and opens its panel and owner review', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const reviewStore = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-plugin', aliases: ['synthetic-plugin'], builtInAliases: ['synthetic-plugin'],
    aliasHealth: () => [], redact: (value: string) => value, knowledge: { reviewStore, overview: () => reviewStore.overview() },
    endpoint: { request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: root, version: '0.8.0' });
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    const archive = join(root, 'runtime.oepplugin');
    const source = join(root, 'source.txt');
    writeFileSync(archive, samplePlugin({ runtime: true }));
    writeFileSync(source, 'The synthetic amplifier bandwidth is 32 MHz.');
    page = await chromium(join(root, 'chromium'));
    await page.command('Page.navigate', { url: app.pairURL() });
    await page.ready('document.querySelector("#open-capabilities")?.disabled === false');
    await page.ready('document.querySelector("#connection").textContent === "已連線"');
    await page.evaluate('document.querySelector("#open-capabilities").click()');
    await page.ready('!document.querySelector("#capabilities-view").hidden');
    const setFile = async (selector: string, file: string) => {
      const { root } = await page!.command<{ root: { nodeId: number } }>('DOM.getDocument');
      const { nodeId } = await page!.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector });
      assert.ok(nodeId);
      await page!.command('DOM.setFileInputFiles', { nodeId, files: [file] });
    };
    await setFile('#plugin-file', archive);
    await page.ready('document.querySelector("#plugin-dialog").open');
    await page.evaluate('document.querySelector("#plugin-dialog button:last-child").click()');
    await page.ready('!document.querySelector("#plugin-dialog").open && !!document.querySelector("[data-plugin-page]")');
    await page.evaluate('document.querySelector("[data-plugin-page]").click()');
    await page.ready('document.querySelector("#plugin-page-actions").textContent.includes("建置合成知識庫")');
    await page.evaluate('[...document.querySelectorAll("#plugin-page-actions button")].find(b => b.textContent === "開啟詳細資料面板").click()');
    await page.ready('document.querySelector("#file-preview").textContent.includes("合成擷取詳細資料")');
    await page.evaluate('const picker = document.querySelector("#menu-locale"); picker.value = "en"; picker.dispatchEvent(new Event("change"))');
    await page.ready('document.querySelector("#plugin-page-actions").textContent.includes("Build synthetic knowledge") && document.querySelector("#file-preview").textContent.includes("Synthetic extraction details")');
    await setFile('#plugin-page-actions input[type=file]', source);
    await page.evaluate(`(() => {
      const actions = document.querySelector('#plugin-page-actions');
      const track = actions.querySelector('progress');
      window.pluginProgress = [];
      new MutationObserver(() => window.pluginProgress.push(track.value)).observe(track, { attributes: true, attributeFilter: ['value'] });
      actions.querySelector('input:not([type=file])').value = 'Chromium synthetic build';
      [...actions.querySelectorAll('button')].find(b => b.textContent === 'Build synthetic knowledge').click();
    })()`);
    await page.ready('document.querySelector("#plugin-page-actions [role=status]").textContent === "Worker completed."', 45_000);
    const values = await page.evaluate<number[]>('window.pluginProgress');
    assert.ok(values.includes(100));
    assert.ok(values.some((value) => value > 0 && value < 100));
    await page.evaluate('[...document.querySelectorAll("#plugin-page-actions button")].find(b => b.textContent === "Open owner review").click()');
    await page.ready('!document.querySelector("#review-view").hidden && document.querySelector("#review-bi-pending").textContent.includes("Chromium synthetic build")');
    assert.equal(reviewStore.reviews()[0].status, 'pending');
    assert.equal(reviewStore.overview().length, 0);
    // The file install preview shows the package SHA-256 in English too.
    await page.evaluate('document.querySelector("#open-capabilities").click()');
    await page.ready('!document.querySelector("#capabilities-view").hidden');
    // Another file name, so the file input reports a new choice.
    const again = join(root, 'runtime-again.oepplugin');
    writeFileSync(again, readFileSync(archive));
    await setFile('#plugin-file', again);
    await page.ready('document.querySelector("#plugin-dialog").open');
    assert.ok((await page.evaluate<string>('document.querySelector("#plugin-dialog").innerText'))
      .includes('Package SHA-256: ' + verifyPackage(readFileSync(archive)).digest));
    await page.evaluate('document.querySelector("#plugin-dialog").close()');
  } finally {
    await page?.close();
    await app.close();
    reviewStore.close();
  }
});
