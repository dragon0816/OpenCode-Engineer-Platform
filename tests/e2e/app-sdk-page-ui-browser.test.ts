// A third party's Application page, from the SDK template to OEP (design docs/design/APPLICATION_SELF_CONTAINED_UI.md §5,
// the standing integration item "OEP can build, pack, import and run an Application end to end"): `oep-app new page-ui`,
// `validate`, `preview` in Chromium with the fake host (fixtures, the manifest's refusals, language and theme, reload
// after an edit, a refused package), then `pack`, install in OEP and run the page with its real worker.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { run, sdkLocation } from '../../apps/app-sdk/src/cli.ts';
import { startPreview } from '../../apps/app-sdk/src/preview.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { applicationFrame, frameAt, type AppFrame } from './application-frame.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const text = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.textContent`;

async function fill(frame: AppFrame, selector: string, value: string) {
  await frame.dom(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}

async function click(frame: AppFrame, selector: string) {
  await frame.ready(`!document.querySelector(${JSON.stringify(selector)})?.disabled`);
  await frame.dom(`document.querySelector(${JSON.stringify(selector)}).click()`);
}

test('a page-ui Application goes from the SDK template through the preview to a running page in OEP', { timeout: 300_000 }, async context => {
  const root = dataDirectory();
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const lines: string[] = [];
  const location = sdkLocation(resolve('apps/app-sdk/src/cli.ts'));
  const cli = (...args: string[]) => run(args, { out: line => lines.push(line), err: line => lines.push(line) }, location, project);

  // 1. The template, as a developer starts from it.
  assert.equal(await cli('new', 'page-ui', 'my-page'), 0, lines.join('\n'));
  const folder = join(project, 'my-page');
  // Test only: the page reports what OEP refuses, so both hosts can be compared.
  appendFileSync(join(folder, 'payload', 'ui', 'main.js'), `
const refusal = method => oep.call(method, { path: 'x' }).then(() => 'allowed', error => error.code);
document.body.dataset.refusals = JSON.stringify({ data: await refusal('data.read'), bi: await refusal('bi.start'), status: await refusal('jobs.status') });
`);
  lines.length = 0;
  assert.equal(await cli('validate', 'my-page'), 0, lines.join('\n'));
  assert.ok(lines.some(line => /^Page UI: 1 page\(s\), 7 files, \d+ bytes, bridge \^1\.0$/.test(line)), lines.join('\n'));
  assert.ok(!lines.some(line => line.startsWith('Warning:')), lines.join('\n'));

  // 2. The preview with the fake host, in Chromium.
  const preview = await startPreview(folder, location);
  context.after(() => preview.close());
  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  const shots = process.env.OEP_APPLICATION_UI_SCREENSHOTS;
  const screenshot = async (name: string) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await delay(200);
    const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
  };
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: preview.url + '?locale=en' });
  await browser.ready(`document.body.hasAttribute('data-ready')`, 30_000);
  let frame = await frameAt(browser, '/ui/index.html');
  await frame.ready(`${text('#title')} === 'Page UI Example'`);
  assert.deepEqual(await frame.dom('[document.documentElement.lang, document.documentElement.dataset.theme]'), ['en', 'light']);
  await frame.ready('Boolean(document.body.dataset.refusals)');
  assert.deepEqual(JSON.parse(await frame.dom<string>('document.body.dataset.refusals')),
    { data: 'runtime-forbidden', bi: 'runtime-forbidden', status: 'preview-no-fixture' });
  // The page's CSP holds in the preview too: no requests of its own.
  assert.equal(await frame.evaluate(`fetch('/config').then(() => 'reached', () => 'blocked')`), 'blocked');
  await fill(frame, '#name', 'Ada');
  await click(frame, '#run');
  await frame.ready(`${text('#result')} === 'Hello from the preview fixture!'`);
  await frame.ready(`${text('#remembered')}.includes('Ada')`);
  const calls = await browser.evaluate<string[]>(`[...document.querySelectorAll('#calls li')].map(item => item.textContent)`);
  for (const call of ['host.info → ok', 'viewer.set → ok', 'jobs.start → fixture', 'data.read → runtime-forbidden', 'ui.ready → ok']) {
    assert.ok(calls.includes(call), call + ' in ' + JSON.stringify(calls));
  }
  await screenshot('sdk-preview-en-light');

  // Language and theme switches reach the page.
  await browser.evaluate(`(() => { const select = document.querySelector('#locale'); select.value = 'zh-TW'; select.dispatchEvent(new Event('change')); })()`);
  await frame.ready(`${text('#title')} === '自訂頁面範例' && document.documentElement.lang === 'zh-TW'`);
  await browser.evaluate(`(() => { const select = document.querySelector('#theme'); select.value = 'dark'; select.dispatchEvent(new Event('change')); })()`);
  await frame.ready(`document.documentElement.dataset.theme === 'dark'`);
  await screenshot('sdk-preview-zh-TW-dark');

  // A reload shows an edit; a package the SDK refuses shows why.
  const messages = join(folder, 'payload', 'ui', 'messages.js');
  writeFileSync(messages, readFileSync(messages, 'utf8').replace(`title: '自訂頁面範例',`, `title: '自訂頁面範例（已修改）',`));
  await browser.evaluate(`document.querySelector('#reload').click()`);
  await browser.ready(`document.body.hasAttribute('data-ready')`, 30_000);
  frame = await frameAt(browser, '/ui/index.html');
  await frame.ready(`${text('#title')} === '自訂頁面範例（已修改）'`);
  const manifestFile = join(folder, 'manifest.json');
  const manifest = readFileSync(manifestFile, 'utf8');
  writeFileSync(manifestFile, manifest.replace('"version": "1.0.0"', '"version": "one"'));
  await browser.evaluate(`document.querySelector('#reload').click()`);
  await browser.ready(`!document.querySelector('#problem').hidden && document.querySelector('#problem').textContent.length > 0`);
  writeFileSync(manifestFile, manifest);
  await preview.close();

  // 3. Pack, install in OEP and run the page with its worker.
  lines.length = 0;
  assert.equal(await cli('pack', 'my-page'), 0, lines.join('\n'));
  const bytes = readFileSync(join(project, 'dist', 'example.pageui-1.0.0-unsigned-dev.oepapp'));
  const data = join(root, 'oep');
  mkdirSync(join(data, 'web'), { recursive: true });
  const runtime = { root: data, version: '1.0.60', alias: 'synthetic-ui', aliases: ['synthetic-ui'], builtInAliases: ['synthetic-ui'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(join(data, 'web'), runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: data, version: '1.0.60' });
  context.after(() => app.close());
  const api = await webAPI(app.pairURL());
  const previewed = await api.bytes('/api/applications/preview', 'example.pageui-1.0.0-unsigned-dev.oepapp', Uint8Array.from(bytes));
  const consent = await previewed.json();
  assert.equal(previewed.status, 200, JSON.stringify(consent));
  assert.equal(consent.ui.files, 7);
  const installed = await api.post('/api/applications/install', { token: consent.token });
  assert.equal(installed.status, 200, await installed.clone().text());

  await browser.command('Page.navigate', { url: app.pairURL() });
  const entry = '[data-plugin-page="example.pageui.page"]';
  await browser.ready(`Boolean(document.querySelector('${entry}'))`, 30_000);
  await browser.evaluate(`document.querySelector('${entry}').click()`);
  await browser.ready(`document.querySelector('iframe.application-frame')?.hasAttribute('data-ready')`, 30_000);
  frame = await applicationFrame(browser, 'example.pageui');
  await frame.ready(`${text('#title')} === '自訂頁面範例（已修改）'`);
  await frame.ready('Boolean(document.body.dataset.refusals)');
  const refusals = JSON.parse(await frame.dom<string>('document.body.dataset.refusals'));
  assert.notEqual(refusals.data, 'allowed');
  assert.notEqual(refusals.bi, 'allowed');
  await fill(frame, '#name', 'Ada');
  await click(frame, '#run');
  await frame.ready(`${text('#result')} === 'Hello, Ada!'`, 60_000);
  await screenshot('sdk-page-ui-in-oep');
});
