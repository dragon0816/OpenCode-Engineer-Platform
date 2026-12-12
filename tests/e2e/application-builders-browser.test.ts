// The knowledge-base builders inside their Applications (docs/design/APPLICATION_SELF_CONTAINED_UI.md §4): Knowledge
// Base 1.2.1 and BI Knowledge 1.9.1 carry the builder as their own page code and OEP shows it in the sandboxed frame.
// Checks both locales, light and dark, a narrow screen, the ⚙ Knowledge Server settings, the Git token through OEP's
// secret entry, per-viewer and per-session state, the side panels, the update notice of an older package, and that an
// import alone replaces the page (KB 1.1.1 → 1.2.1, the rollback to 1.1.1, then 1.2.2).
// The builder's flows themselves are covered by tests/e2e/kb-sources.test.ts and bi-plugin.test.ts on the legacy
// variants until 1.0.62; the builder code is the same source in both (plugins/shared-ui).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { startKnowledgeRuntime } from '../../apps/launcher/src/knowledge.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { buildBuilderUi } from '../../scripts/plugins/application-ui.mjs';
import { packBiPlugin, packKbSourcesPlugin } from '../../scripts/plugins/bi.mjs';
import { packPlugin } from '../../scripts/plugins/package.mjs';
import { memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';
import { applicationFrame, type AppFrame } from './application-frame.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

type Browser = Awaited<ReturnType<typeof chromium>>;
const kbEntry = '[data-plugin-page="oep.kb-sources.build"]';
const biEntry = '[data-plugin-page="oep.bi-knowledge.build"]';
const sourceKind = '#bi-builder-source-kind';
const authorPicker = '#kb-build-source';
const serverGear = '#bi-builder-server-settings';
const serverFields = '#kb-build-source-server';
const remote = 'https://git.example.invalid/synthetic/knowledge.git';

async function launch(root: string, local: string, knowledgeSourceCredentials: ReturnType<typeof memoryCredentials>) {
  mkdirSync(root, { recursive: true });
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const alias = 'synthetic-builders';
  const knowledge = await startKnowledgeRuntime(profile, audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias,
    aliases: [alias], fetch: async () => { throw new Error('This fixture needs no network or model call'); } }, () => alias, new ModelSeat());
  const runtime = { root, version: '1.0.60', alias, aliases: [alias], builtInAliases: [alias], aliasHealth: () => [],
    redact: (value: string) => value, knowledge, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
    async () => [local], { version: '1.0.60', knowledgeSourceCredentials });
  return { app, async close() { await app.close(); await knowledge.close(); } };
}

/** Clicks inside the frame (isolated world), once the control is visible and enabled. */
async function frameClick(frame: AppFrame, selector: string) {
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await frame.ready(`${target}?.checkVisibility() && !${target}.disabled`);
  await frame.dom(target + '.click()');
}

function frameFill(frame: AppFrame, selector: string, value: string) {
  return frame.dom(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

/** Saves a screenshot when OEP_APPLICATION_UI_SCREENSHOTS names a folder. */
function screenshots(browser: Browser) {
  return async (name: string) => {
    const shots = process.env.OEP_APPLICATION_UI_SCREENSHOTS;
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await delay(300);
    const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
  };
}

async function openKnowledgeBuild(browser: Browser) {
  await browser.ready('/^(?:已連線|Connected)$/.test(document.querySelector("#connection")?.textContent.trim())', 30_000);
  if (await browser.evaluate('document.querySelector("#session-sidebar").hidden && !document.querySelector("#open-capabilities")?.checkVisibility()')) {
    await browser.evaluate('document.querySelector("#toggle-sidebar").click()');
  }
  await browser.ready('document.querySelector("#open-capabilities")?.checkVisibility()');
  await browser.evaluate('document.querySelector("#open-capabilities").click()');
  await browser.ready('document.querySelector("#capability-knowledge")?.checkVisibility()');
  await browser.evaluate('document.querySelector("#capability-knowledge").click()');
  await browser.ready('document.querySelector("#knowledge-tab-build")?.checkVisibility()');
  await browser.evaluate('document.querySelector("#knowledge-tab-build").click()');
}

async function openBuilder(browser: Browser, entry: string, application: string) {
  await openKnowledgeBuild(browser);
  await browser.ready(`document.querySelector('${entry}')?.checkVisibility()`, 30_000);
  await browser.evaluate(`document.querySelector('${entry}').click()`);
  await browser.ready(`document.querySelector('iframe.application-frame[data-application="${application}"]')?.hasAttribute('data-ready')`, 30_000);
  const frame = await applicationFrame(browser, application);
  await frame.ready('document.querySelector("#bi-builder-form")?.checkVisibility()', 30_000);
  return frame;
}

test('the Knowledge-Base builder runs in its Application frame with OEP services through the bridge', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  mkdirSync(local, { recursive: true });
  const credentials = memoryCredentials();
  const oep = await launch(join(root, 'oep'), local, credentials);
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const kb = await packKbSourcesPlugin();
  const preview = await api.bytes('/api/applications/preview', 'Knowledge-Base.oepapp', Uint8Array.from(kb.bytes));
  const consent = await preview.json();
  assert.equal(preview.status, 200, JSON.stringify(consent));
  assert.equal(consent.ui.bridge, '^1.0');
  assert.equal((await api.post('/api/applications/install', { token: consent.token, consent: true })).status, 200);

  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  const screenshot = screenshots(browser);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: oep.app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  const frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  // The page is the Application's own: the workbench shows no legacy builder and no update notice.
  assert.equal(await browser.evaluate('document.querySelector("#plugin-page-view #bi-builder-form")'), null);
  assert.equal(await browser.evaluate('document.querySelector(".application-update-notice")'), null);
  assert.equal(await frame.dom('document.documentElement.lang'), 'zh-TW');
  await frame.ready(`document.querySelector('${sourceKind}')?.checkVisibility()`);
  assert.deepEqual(await frame.dom(`[...document.querySelector('#bi-builder-top-choices').querySelectorAll(':scope > label')]
    .map(label => [label.querySelector('span').innerText.trim(), label.querySelector('select').id])`),
  [['知識庫來源類型', 'bi-builder-source-kind'], ['知識庫', 'bi-builder-schema'], ['知識庫領域', 'bi-builder-domain-scope']]);
  assert.deepEqual(await frame.dom(`[...document.querySelectorAll('#bi-builder-steps button')].map(item => item.id)`),
    ['bi-builder-step-convert', 'bi-builder-step-ingest', 'bi-builder-step-testing', 'bi-builder-step-review', 'bi-builder-step-publish']);
  // The view tabs name the Knowledge-Base page's views, not BI Knowledge's (company test PC, 1.0.60).
  assert.equal(await frame.dom(`document.querySelector('#bi-builder-views').getAttribute('aria-label')`), '知識庫檢視');
  await screenshot('kb-sources-zh-TW-light');

  // ⚙ opens the Knowledge Server connection in the frame's own side panel; closing it returns the gear's state.
  await frameClick(frame, serverGear);
  await frame.ready(`document.querySelector('${serverFields} [name=service-url]')?.checkVisibility()`);
  assert.equal(await frame.dom(`!document.querySelector('#frame-panels').hidden &&
    document.querySelector('#frame-panels').contains(document.querySelector('${serverFields}'))`), true);
  assert.equal(await frame.dom(`document.querySelector('${serverGear}').getAttribute('aria-expanded')`), 'true');
  await screenshot('kb-sources-server-settings');
  await frameClick(frame, '#frame-panel-tabs .close-tab');
  await frame.ready(`document.querySelector('#frame-panels').hidden && document.querySelector('${serverGear}').getAttribute('aria-expanded') === 'false'`);

  // A Git token is never typed into the page: 「設定權杖…」 opens OEP's own masked dialog outside the frame, and the
  // value goes to the credential store. The page only learns that a token is stored.
  await frameFill(frame, sourceKind, 'git');
  await frame.ready(`document.querySelector('${authorPicker} [name=remote]')?.checkVisibility()`);
  assert.equal(await frame.dom(`document.querySelectorAll('${authorPicker} input[type=password], ${authorPicker} [name=token]').length`), 0);
  await frameFill(frame, `${authorPicker} [name=remote]`, remote);
  await frameFill(frame, `${authorPicker} [name=username]`, 'synthetic-user');
  await frame.dom(`document.querySelector('#kb-source-token').closest('details').open = true`);
  await frameClick(frame, '#kb-source-token');
  await browser.ready('document.querySelector("#secret-entry")?.open');
  assert.match(await browser.evaluate<string>('document.querySelector("#secret-entry-details").innerText'), /git\.example\.invalid/);
  // One host dialog at a time: no Application confirmation opens over the secret dialog.
  assert.equal(await browser.evaluate<string>(`import('/app-confirm.js').then(m => m.confirmForApplication({
    title: 't', intro: 'i', rows: [], confirmLabel: 'ok' })).then(() => 'opened', error => error.code)`), 'bridge-busy');
  assert.equal(await browser.evaluate('Boolean(document.querySelector("#application-confirm")?.open)'), false);
  await browser.evaluate(`(() => {
    const field = document.querySelector('#secret-entry-value');
    field.value = 'synthetic-token-value';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#secret-entry-save').click();
  })()`);
  await browser.ready('!document.querySelector("#secret-entry").open');
  await frame.ready(`document.querySelector('#kb-source-token').parentElement.querySelector('[role=status]').textContent === '這個遠端與使用者已儲存權杖。'`);
  assert.deepEqual([...credentials.map.values()], ['synthetic-token-value']);
  assert.equal(await frame.evaluate(`document.documentElement.outerHTML.includes('synthetic-token-value')`), false);

  // ...and no secret dialog opens over an open Application confirmation; the page gets bridge-busy instead.
  await browser.evaluate(`import('/app-confirm.js').then(m => { window.__heldConfirm = m.confirmForApplication({
    title: 't', intro: 'i', rows: [], confirmLabel: 'ok' }); })`);
  await browser.ready('document.querySelector("#application-confirm")?.open');
  await new Promise(resolve => setTimeout(resolve, 2_100)); // past the per-frame secret dialog cooldown (2 s)
  await frameClick(frame, '#kb-source-token');
  await new Promise(resolve => setTimeout(resolve, 1_000));
  assert.equal(await browser.evaluate('Boolean(document.querySelector("#secret-entry")?.open)'), false);
  await browser.evaluate('document.querySelector("#application-confirm-cancel").click()');
  assert.equal(await browser.evaluate('window.__heldConfirm'), false);

  // A local folder is picked by OEP: the page shows the folder's name and sends a handle, never the path.
  await frameFill(frame, sourceKind, 'local');
  await frameClick(frame, `${authorPicker} button`);
  await frame.ready(`document.querySelector('${authorPicker} [name=path]').value === 'folder'`);
  await frameFill(frame, '#bi-builder-title', 'Synthetic frame knowledge');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready('document.querySelector("#bi-builder-source-status")?.textContent.includes("Synthetic frame knowledge")', 60_000)
    .catch(async error => { throw new Error('Create status: ' + await frame.dom('document.querySelector("#bi-builder-source-status")?.textContent'), { cause: error }); });
  await frame.ready('document.querySelector("#kb-source-author")?.checkVisibility()');
  assert.doesNotMatch(await frame.dom<string>('document.body.innerText'), /oep-pick:/);

  // English and the dark theme follow the workbench while the page is open.
  await selectLocale(browser, 'en');
  await frame.ready(`document.documentElement.lang === 'en' && document.querySelector('#bi-builder-top-choices label span').innerText.trim() === 'Knowledge source type'`);
  // The view tabs' name follows the language switch while the page stays open.
  await frame.ready(`document.querySelector('#bi-builder-views').getAttribute('aria-label') === 'Knowledge Base views'`);
  await browser.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  await frame.ready(`document.documentElement.dataset.theme === 'dark' && getComputedStyle(document.documentElement).colorScheme === 'dark'`);
  await screenshot('kb-sources-en-dark');

  // On a narrow screen the frame's content fits without sideways scrolling.
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await frame.ready('document.documentElement.scrollWidth <= innerWidth + 1');
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
  await screenshot('kb-sources-en-dark-390');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // The collapsed top row is remembered per Application (viewer.*), and the unsent name per page session (session.*).
  await frameClick(frame, '#bi-builder-top-toggle');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'false'`);
  await frameFill(frame, sourceKind, 'local');
  await frame.dom(`document.querySelector('#bi-builder-top-toggle').click()`);
  await frameFill(frame, '#bi-builder-title', 'Unsent synthetic name');
  await delay(500);
  await browser.evaluate('document.querySelector("#knowledge-tab-build")?.click() ?? document.querySelector("#capability-knowledge").click()');
  await frame.detach().catch(() => {});
  const reopened = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  await reopened.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'true'`);
  assert.equal(await reopened.dom(`document.querySelector('#bi-builder-title').value`), 'Unsent synthetic name');
  // Opened in English: the view tabs' English name.
  assert.equal(await reopened.dom(`document.querySelector('#bi-builder-views').getAttribute('aria-label')`), 'Knowledge Base views');
  await reopened.dom(`document.querySelector('#bi-builder-top-toggle').click()`);
  await reopened.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'false'`);
  await delay(500);
  await browser.command('Page.reload', {});
  await browser.ready('document.readyState === "complete"');
  const afterReload = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  assert.equal(await afterReload.dom(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded')`), 'false');
});

test('the BI Knowledge builder runs in its Application frame and renders a PDF with its own pdf.js', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  mkdirSync(local, { recursive: true });
  const file = join(root, 'calibration.pdf');
  writeFileSync(file, pdf([stream('Synthetic calibration index.'), stream('SYN-ALPHA calibration limit is 13 mm.')]));
  const oep = await launch(join(root, 'oep'), local, memoryCredentials());
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const bi = await packBiPlugin();
  const preview = await api.bytes('/api/applications/preview', 'BI-Knowledge.oepapp', Uint8Array.from(bi.bytes));
  const consent = await preview.json();
  assert.equal(preview.status, 200, JSON.stringify(consent));
  assert.equal((await api.post('/api/applications/install', { token: consent.token, consent: true })).status, 200);

  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  const screenshot = screenshots(browser);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: oep.app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  const frame = await openBuilder(browser, biEntry, 'oep.bi-knowledge');
  // BI Knowledge keeps its single-source page: 「來源」 and three stages, no source type and no ⚙ connection.
  assert.deepEqual(await frame.dom(`({
    steps: [...document.querySelectorAll('#bi-builder-steps button')].map(item => item.id),
    kind: Boolean(document.querySelector('${sourceKind}')), gear: Boolean(document.querySelector('${serverGear}')),
  })`), { steps: ['bi-builder-step-convert', 'bi-builder-step-ingest', 'bi-builder-step-testing'], kind: false, gear: false });
  assert.equal(await frame.dom(`document.querySelector('#bi-builder-views').getAttribute('aria-label')`), 'BI 知識庫檢視');
  await screenshot('bi-knowledge-zh-TW-light');

  await frameFill(frame, '#bi-builder-title', 'Synthetic BI frame workspace');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready('document.querySelector("#bi-builder-source-status")?.textContent.includes("Synthetic BI frame workspace")', 60_000);
  await frameClick(frame, '#bi-builder-step-convert');
  // The file goes to OEP as bytes over the bridge (sources.add); the frame has no network.
  const { root: document } = await frame.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await frame.command<{ nodeId: number }>('DOM.querySelector', { nodeId: document.nodeId, selector: '#bi-builder-file' });
  await frame.command('DOM.setFileInputFiles', { nodeId, files: [file] });
  await frameClick(frame, '#bi-builder-run');
  await frame.ready('document.querySelector("#bi-builder-run-ingest")?.checkVisibility() && !document.querySelector("#bi-builder-run-ingest").disabled', 120_000)
    .catch(async error => { throw new Error('Conversion: ' + await frame.dom('document.querySelector("#bi-builder-form")?.innerText.slice(0, 1500)'), { cause: error }); });
  // The original PDF opens in the frame's side panel, drawn by the bundled pdf.js with its worker from a blob: URL and
  // its fonts and CMaps from OEP through the bridge.
  await frameClick(frame, '#bi-builder-original-pdf');
  await frame.ready("document.querySelector('#file-preview > div:not([hidden]) .pdf-paper')?.dataset.rendered === '1'", 60_000);
  assert.equal(await frame.dom("document.querySelector('#file-preview .pdf-page-count')?.textContent"), '/ 2');
  await screenshot('bi-knowledge-original-pdf');

  await selectLocale(browser, 'en');
  await browser.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  await frame.ready(`document.documentElement.lang === 'en' && document.documentElement.dataset.theme === 'dark'`);
  await screenshot('bi-knowledge-en-dark');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await frame.ready('document.documentElement.scrollWidth <= innerWidth + 1');
  await screenshot('bi-knowledge-en-dark-390');
});

test('an older Knowledge-Base package keeps the workbench builder with an update notice, and imports alone move between versions', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  mkdirSync(local, { recursive: true });
  const oep = await launch(join(root, 'oep'), local, memoryCredentials());
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const route = '/api/applications/oep.kb-sources';
  async function importPackage(bytes: Uint8Array) {
    const preview = await api.bytes('/api/applications/preview', 'Knowledge-Base.oepapp', Uint8Array.from(bytes));
    const consent = await preview.json();
    assert.equal(preview.status, 200, JSON.stringify(consent));
    const installed = await api.post('/api/applications/install', { token: consent.token, consent: true });
    assert.equal(installed.status, 200, await installed.clone().text());
  }
  const installedVersion = async () => ((await (await api.get('/api/applications')).json()) as { id: string; version: string }[])
    .find(({ id }) => id === 'oep.kb-sources')?.version;

  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  const screenshot = screenshots(browser);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: oep.app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  const notice = 'document.querySelector("#plugin-page-view .application-update-notice")';
  async function openLegacy() {
    await openKnowledgeBuild(browser);
    await browser.ready(`document.querySelector('${kbEntry}')?.checkVisibility()`, 30_000);
    await browser.evaluate(`document.querySelector('${kbEntry}').click()`);
    await browser.ready('document.querySelector("#plugin-page-view #bi-builder-form")?.checkVisibility()', 30_000);
  }

  // KB 1.1.1 has no page code: OEP shows its own (legacy) builder in the workbench and says a newer page exists.
  await importPackage((await packKbSourcesPlugin({ legacy: true })).bytes);
  assert.equal(await installedVersion(), '1.1.1');
  await openLegacy();
  assert.equal(await browser.evaluate('Boolean(document.querySelector("iframe.application-frame"))'), false);
  await browser.ready(`${notice}?.textContent === '有新版應用程式，匯入後可取得最新的頁面。'`);
  assert.equal(await browser.evaluate(`${notice}.getAttribute('role')`), 'note');
  await screenshot('kb-sources-legacy-notice-zh-TW');
  await selectLocale(browser, 'en');
  await browser.ready(`${notice}?.textContent === 'A newer version of this Application is available. Import it to get the newest page.'`);
  await selectLocale(browser, 'zh-TW');

  // Importing 1.2.1 is the whole update: same OEP process, and the page now runs in its frame without the notice.
  const current = await packKbSourcesPlugin();
  await importPackage(current.bytes);
  assert.equal(await installedVersion(), '1.2.1');
  let frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  assert.equal(await browser.evaluate(`Boolean(${notice})`), false);
  assert.equal(await frame.dom(`document.querySelector('#bi-builder-step-convert').innerText.includes('輸入與轉檔')`), true);

  // The rollback returns to 1.1.1, which the workbench builder shows again.
  const rolled = await api.post(route + '/rollback', {});
  assert.equal(rolled.status, 200, await rolled.clone().text());
  assert.equal(await installedVersion(), '1.1.1');
  await frame.detach().catch(() => {});
  await openLegacy();
  await browser.ready(`${notice}?.checkVisibility()`);

  // A UI-only fix (1.2.2, built here: a changed label in the page code) needs nothing but the import, also from the
  // rolled-back 1.1.1. (The registry keeps 1.2.1 as a version already tried, so the way forward is a newer version.)
  const ui = await buildBuilderUi({ multiSource: true });
  const script = ui['ui/main.js'].toString('utf8');
  assert.ok(script.includes('"輸入與轉檔"'));
  const fixed = packPlugin(join('plugins', 'kb-sources'), { ...ui, 'ui/main.js': Buffer.from(script.replaceAll('"輸入與轉檔"', '"輸入與轉檔（修正版）"')) },
    manifest => ({ ...manifest, version: '1.2.2' }));
  await importPackage(fixed.bytes);
  assert.equal(await installedVersion(), '1.2.2');
  frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  await frame.ready(`document.querySelector('#bi-builder-step-convert').innerText.includes('輸入與轉檔（修正版）')`);
  await screenshot('kb-sources-1.2.2-import');
});
