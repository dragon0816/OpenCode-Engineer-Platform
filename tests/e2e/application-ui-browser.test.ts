// An Application page with its own code, end to end in Chromium (docs/design/APPLICATION_SELF_CONTAINED_UI.md):
// the UI route and its headers, the sandboxed frame and the bridge handshake, locale and theme from the workbench,
// per-viewer state, a permission the manifest does not grant, the frame's isolation (no network, storage, popups or
// navigation of OEP), the second-load rule, a bridge MAJOR mismatch, and an update that is only an import.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { applicationUiPolicy } from '../../apps/adapter/src/plugins/http.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { sampleID, samplePage, samplePlugin } from '../fixtures/plugins/package.ts';
import { applicationFrame } from './application-frame.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const entry = `[data-plugin-page="${samplePage}"]`;
const strings = (heading: string, stages: string) => `export const strings = {
  en: { heading: ${JSON.stringify(heading)}, locale: 'Language: English', light: 'Light theme', dark: 'Dark theme',
    stages: ${stages}, note: 'Note', remember: 'Remember', remembered: 'Remembered: {value}', run: 'Run worker', job: 'Job {state}' },
  'zh-TW': { heading: ${JSON.stringify(heading)}, locale: '語言：繁體中文', light: '淺色主題', dark: '深色主題',
    stages: ${stages}, note: '備註', remember: '記住', remembered: '已記住：{value}', run: '執行工作', job: '工作 {state}' },
};
`;

test('an Application page runs its own code in an isolated frame and updates by import alone', { timeout: 300_000 }, async context => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const reviewStore = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const runtime = { root, version: '1.0.60', alias: 'synthetic-ui', aliases: ['synthetic-ui'], builtInAliases: ['synthetic-ui'],
    aliasHealth: () => [], redact: (value: string) => value, knowledge: { reviewStore, propose: async () => ({ content: '' }) },
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const launches: string[] = [];
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: root, version: '1.0.60', openPreviewBrowser: async (url: string) => { launches.push(url); } });
  context.after(() => app.close());
  const api = await webAPI(app.pairURL());
  const install = async (bytes: Buffer) => {
    const preview = await api.bytes('/api/applications/preview', 'synthetic.oepapp', Uint8Array.from(bytes));
    const body = await preview.json();
    assert.equal(preview.status, 200, JSON.stringify(body));
    const installed = await api.post('/api/applications/install', { token: body.token });
    assert.equal(installed.status, 200, await installed.clone().text());
    return body;
  };

  // The consent preview says the package carries page code.
  const first = samplePlugin({ runtime: true, ui: true });
  const preview = await install(first);
  assert.equal(preview.ui.files, 5);
  assert.equal(preview.ui.bridge, '^1.0');
  const digest = verifyPackage(first).digest;

  // The page grant names the frame entry, never the legacy builder flags.
  const view = await (await api.get(`/api/applications/${sampleID}/pages/${samplePage}/${digest}`)).json();
  assert.deepEqual(view.ui, { entry: 'index.html', bridge: '1.0.0', range: '^1.0', minHeight: 480 });
  assert.equal(view.biBuilder, undefined);
  const uiRoute = `${api.origin}/api/applications/${sampleID}/ui/${view.token}/`;
  // The UI route needs no cookie (the frame sends none) but the live grant; it serves only the page's files.
  const script = await fetch(uiRoute + 'main.js');
  assert.equal(script.status, 200);
  assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(script.headers.get('content-security-policy'), applicationUiPolicy(api.origin));
  assert.equal(script.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(script.headers.get('cache-control'), 'no-store');
  assert.equal(script.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(script.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(script.headers.get('x-frame-options'), null);
  assert.match(script.headers.get('permissions-policy') ?? '', /camera=\(\)/);
  for (const [path, headers] of [['worker.py', {}], ['page.json', {}], ['index.html', { 'sec-fetch-dest': 'document' }],
    ['missing.js', {}]] as const) {
    assert.equal((await fetch(uiRoute + path, { headers })).status, 404, path);
  }
  // A page in use keeps its grant (OEP 1.0.65): each use moves the 30-minute expiry on, and the host's keep-alive is such
  // a use. Before, the grant ended 30 minutes after the page opened, however busy the page (1.2.11 field report).
  const renew = () => api.post(`/api/applications/${sampleID}/runtime/renew`, {}, undefined, { 'x-oep-plugin': view.token });
  const realNow = Date.now;
  try {
    for (const [minutes, status] of [[20, 200], [45, 200], [74, 200], [105, 403]] as const) {
      Date.now = () => realNow() + minutes * 60_000;
      assert.equal((await renew()).status, status, minutes + ' minutes');
    }
  } finally { Date.now = realNow; }
  assert.equal((await fetch(`${api.origin}/api/applications/${sampleID}/ui/${crypto.randomUUID()}/main.js`)).status, 404);
  assert.equal((await fetch(uiRoute + 'main.js', { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${api.origin}/api/applications/oep.other/ui/${view.token}/main.js`)).status, 404);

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
  const openPage = async () => {
    await browser.ready(`Boolean(document.querySelector('${entry}'))`, 30_000);
    await browser.evaluate(`document.querySelector('${entry}').click()`);
    await browser.ready(`document.querySelector('iframe.application-frame')?.hasAttribute('data-ready')`, 30_000);
    return applicationFrame(browser, sampleID);
  };
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  let frame = await openPage();
  const element = await browser.evaluate<{ sandbox: string; allow: string; referrer: string; title: string }>(`(() => {
    const frame = document.querySelector('iframe.application-frame');
    return { sandbox: frame.getAttribute('sandbox'), allow: frame.getAttribute('allow'), referrer: frame.getAttribute('referrerpolicy'), title: frame.title };
  })()`);
  assert.deepEqual(element, { sandbox: 'allow-scripts allow-forms allow-downloads', allow: '', referrer: 'no-referrer', title: '合成建置工具' });
  // The fallback paragraphs from page.json are hidden once the page reports ready.
  assert.equal(await browser.evaluate('document.querySelector("#plugin-page-content").hidden'), true);

  // Locale and theme follow the workbench.
  await frame.ready(`document.querySelector('#heading').textContent === '合成頁面程式'`);
  assert.equal(await frame.dom('document.documentElement.lang'), 'zh-TW');
  await screenshot('synthetic-zh-TW-light');
  await selectLocale(browser, 'en');
  await frame.ready(`document.querySelector('#heading').textContent === 'Synthetic page code' && document.documentElement.lang === 'en'`);
  await browser.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  await frame.ready(`document.body.dataset.scheme === 'dark' && document.querySelector('#scheme').textContent === 'Dark theme'`);
  assert.equal(await frame.dom(`getComputedStyle(document.documentElement).colorScheme`), 'dark');
  // The workbench tokens reach the page as custom properties.
  assert.match(await frame.dom<string>(`document.documentElement.style.getPropertyValue('--canvas')`), /light-dark\(/);
  await screenshot('synthetic-en-dark');
  await browser.evaluate(`document.documentElement.dataset.theme = 'light'`);
  await frame.ready(`document.body.dataset.scheme === 'light'`);

  // A permission the manifest does not declare is refused by the adapter, and the page sees the code.
  await frame.dom(`document.querySelector('#probe').click()`);
  await frame.ready(`document.querySelector('#probe-result').textContent === 'plugin-runtime-forbidden'`);

  // The page's own code has no network, no storage, no popups, and cannot reach or navigate the workbench.
  const isolation = await frame.evaluate<Record<string, string>>(`(async () => {
    const result = {};
    const violations = [];
    document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective + ' ' + event.blockedURI));
    const attempt = async (name, action) => { try { result[name] = String(await action()); } catch (error) { result[name] = 'blocked:' + error.name; } };
    await attempt('fetch', () => fetch('/api/applications').then(response => response.status));
    await attempt('external', () => fetch('https://example.invalid/').then(response => response.status));
    await attempt('storage', () => localStorage.length);
    await attempt('cookie', () => document.cookie);
    await attempt('open', () => window.open('https://example.invalid/') === null ? 'null' : 'opened');
    await attempt('parent', () => parent.document.title);
    await attempt('top', () => { top.location.href = 'https://example.invalid/'; return 'navigated'; });
    await attempt('beacon', () => navigator.sendBeacon('https://example.invalid/', 'x'));
    const image = new Image();
    image.src = 'https://example.invalid/pixel.png';
    const inline = document.createElement('script');
    inline.textContent = 'window.inlineRan = true';
    document.head.append(inline);
    await new Promise(resolve => setTimeout(resolve, 500));
    result.inline = String(Boolean(window.inlineRan));
    result.violations = violations.sort().join(',');
    result.origin = String(self.origin);
    return result;
  })()`);
  assert.match(isolation.fetch, /^blocked:/);
  assert.match(isolation.external, /^blocked:/);
  assert.match(isolation.storage, /^blocked:/);
  assert.ok(isolation.cookie === '' || /^blocked:/.test(isolation.cookie), isolation.cookie);
  assert.equal(isolation.open, 'null');
  assert.match(isolation.parent, /^blocked:/);
  assert.match(isolation.top, /^blocked:/);
  // sendBeacon queues and reports true; the CSP then refuses the request.
  assert.ok(isolation.beacon === 'false' || /^blocked:/.test(isolation.beacon) ||
    /connect-src https:\/\/example\.invalid/.test(isolation.violations), isolation.beacon + ' ' + isolation.violations);
  assert.equal(isolation.inline, 'false');
  assert.match(isolation.violations, /img-src/);
  assert.match(isolation.violations, /script-src/);
  assert.equal(isolation.origin, 'null');
  // The workbench is still where it was.
  assert.equal(await browser.evaluate('location.origin'), api.origin);

  // Per-viewer state lives in OEP (viewer.*), survives a reload, and is the page's own.
  await frame.dom(`(() => {
    const note = document.querySelector('#note');
    note.value = 'Synthetic remembered note';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#remember').click();
  })()`);
  await frame.ready(`document.querySelector('#remembered').textContent === 'Remembered: Synthetic remembered note'`);
  await frame.detach();
  await browser.command('Page.reload', {});
  await browser.ready('document.readyState === "complete"');
  frame = await openPage();
  await frame.ready(`document.querySelector('#remembered').textContent === 'Remembered: Synthetic remembered note'`);

  // Narrow screens keep the page inside the window.
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await frame.ready(`document.documentElement.scrollWidth <= innerWidth`);
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  await screenshot('synthetic-en-390');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  // A link from the page opens in the browser only after the person confirms it in OEP's own dialog (§2.5 host confirm):
  // workbench DOM outside the frame, naming the Application and the full address. Cancel opens nothing.
  const link = 'https://example.com/synthetic-docs?topic=sources#part-2';
  const external = () => frame.evaluate<string>(`oep.call('nav.external', { url: ${JSON.stringify(link)} })
    .then(result => JSON.stringify(result), error => 'error:' + error.code)`);
  let asked = external();
  await browser.ready('document.querySelector("#application-confirm")?.open');
  const dialog = await browser.evaluate<{ text: string; inFrameArea: boolean; focused: string }>(`(() => {
    const dialog = document.querySelector('#application-confirm');
    return { text: dialog.innerText, inFrameArea: Boolean(dialog.closest('#plugin-page-view')), focused: document.activeElement?.id };
  })()`);
  assert.match(dialog.text, /Synthetic|合成/);
  assert.ok(dialog.text.includes(link), dialog.text);
  assert.equal(dialog.inFrameArea, false);
  assert.equal(dialog.focused, 'application-confirm-cancel');
  await screenshot('synthetic-confirm-external');
  // A second request while OEP is asking is refused, not stacked over the first.
  assert.equal(await external(), 'error:bridge-busy');
  assert.deepEqual(launches, []);
  await browser.evaluate(`document.querySelector('#application-confirm-cancel').click()`);
  assert.equal(await asked, JSON.stringify({ opened: false }));
  assert.deepEqual(launches, []);
  asked = external();
  await browser.ready('document.querySelector("#application-confirm")?.open');
  await browser.evaluate(`document.querySelector('#application-confirm-accept').click()`);
  assert.equal(await asked, JSON.stringify({ opened: true }));
  assert.deepEqual(launches, [link]);
  // The adapter itself never hands a loopback address to the browser.
  assert.equal((await api.post('/api/preview/open', { url: 'http://127.0.0.1:9/pair' })).status, 400);
  assert.equal((await api.post('/api/preview/open', { url: 'http://localhost:8776/' })).status, 400);
  assert.deepEqual(launches, [link]);
  // The reader makes OEP fetch a page: a page that is not a builder may not ask for it, nor for the builder's secrets.
  const call = (method: string, params: object) => frame.evaluate<string>(`oep.call(${JSON.stringify(method)}, ${JSON.stringify(params)})
    .then(result => JSON.stringify(result), error => 'error:' + error.code)`);
  assert.equal(await call('nav.open', { target: 'reader', url: link }), 'error:bridge-forbidden');
  assert.equal(await call('secrets.clear', { kind: 'git', remote: 'https://git.example.invalid/x.git', username: 'synthetic-user' }), 'error:bridge-forbidden');
  assert.equal(await browser.evaluate('document.querySelector("#application-confirm").open'), false);
  // Host methods refuse a missing id instead of passing undefined on.
  assert.equal(await call('panels.get', {}), 'error:bridge-invalid');
  assert.equal(await call('jobs.watch', {}), 'error:bridge-invalid');
  assert.equal(await call('jobs.unwatch', {}), 'error:bridge-invalid');
  // Downloads are rate-limited per frame. The browser saves none of them (the bridge result is what is checked).
  await browser.command('Browser.setDownloadBehavior', { behavior: 'deny' });
  const downloads = await frame.evaluate<string[]>(`Promise.all(Array.from({ length: 12 }, (_, index) =>
    oep.call('ui.download', { name: 'synthetic-' + index + '.txt', bytes: new TextEncoder().encode('x').buffer, type: 'text/plain' })
      .then(() => 'ok', error => error.code)))`);
  assert.equal(downloads.filter(outcome => outcome === 'ok').length, 10);
  assert.deepEqual(downloads.filter(outcome => outcome !== 'ok'), ['bridge-busy', 'bridge-busy']);

  // A second document in the frame ends its grant: OEP shows the fallback and the UI route refuses the old token.
  const grant = await browser.evaluate<string>(`new URL(document.querySelector('iframe.application-frame').src).pathname.split('/')[5]`);
  await frame.evaluate(`setTimeout(() => location.reload(), 10), true`);
  await frame.detach().catch(() => {});
  await browser.ready(`!document.querySelector('#plugin-page-content').hidden && /Could not show the Application page/.test(document.querySelector('.application-frame-status')?.textContent)`, 20_000);
  // The frame that navigated is taken out of the workbench, not only cut off from the bridge.
  assert.equal(await browser.evaluate('document.querySelector("iframe.application-frame")'), null);
  await until(async () => (await fetch(`${api.origin}/api/applications/${sampleID}/ui/${grant}/main.js`)).status === 404 || undefined, 10_000);

  // Importing a new version is the whole update: a new label and stage order, the same OEP and no restart.
  await install(samplePlugin({ runtime: true, version: '1.0.1', ui: { files: { 'strings.js': strings('Synthetic page code, updated', "['Review', 'Convert', 'Sources']") } } }));
  await browser.command('Page.reload', {});
  await browser.ready('document.readyState === "complete"');
  frame = await openPage();
  await frame.ready(`document.querySelector('#heading').textContent === 'Synthetic page code, updated'`);
  assert.deepEqual(await frame.dom(`[...document.querySelectorAll('#stages li')].map(item => item.textContent)`), ['Review', 'Convert', 'Sources']);
  await frame.ready(`document.querySelector('#remembered').textContent === 'Remembered: Synthetic remembered note'`);
  await frame.detach();

  // A page whose bundled client needs another bridge MAJOR tells OEP, which shows the update message.
  await install(samplePlugin({ runtime: true, version: '1.0.2', ui: { files: {
    'app-bridge.js': (await import('node:fs')).readFileSync('apps/app-sdk/lib/app-bridge.js', 'utf8')
      .replace("export const clientVersion = '1.0.0';", "export const clientVersion = '2.0.0';"),
  } } }));
  await browser.command('Page.reload', {});
  await browser.ready(`Boolean(document.querySelector('${entry}'))`, 30_000);
  await browser.evaluate(`document.querySelector('${entry}').click()`);
  await browser.ready(`/needs a newer OEP/.test(document.querySelector('.application-frame-status')?.textContent)`, 30_000);
});
