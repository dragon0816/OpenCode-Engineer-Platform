// The knowledge-base builders inside their Applications (docs/design/APPLICATION_SELF_CONTAINED_UI.md §4): Knowledge
// Base (its current version) and BI Knowledge 1.9.8 (frozen 2026-12-15) carry the builder as their own page code and OEP
// shows it in the sandboxed frame.
// Checks both locales, light and dark, a narrow screen, the ⚙ Knowledge Server settings, the Git token through OEP's
// secret entry, per-viewer and per-session state, the side panels, the update notice of an older package, and that an
// import alone replaces the page (KB 1.1.1 → the current version, the rollback to 1.1.1, then a UI-only fix built here).
// The builder's flows themselves are covered by tests/e2e/kb-sources.test.ts and bi-plugin.test.ts on the legacy
// variants until 1.0.62; the builder code is the same source in both (plugins/shared-ui).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpsServer, request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { startKnowledgeRuntime } from '../../apps/launcher/src/knowledge.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { buildBuilderUi } from '../../scripts/plugins/application-ui.mjs';
import { packBiPlugin, packKbSourcesPlugin } from '../../scripts/plugins/bi.mjs';
import { packPlugin } from '../../scripts/plugins/package.mjs';
import { close, listen } from '../fixtures/knowledge/kb-server.ts';
import { syntheticMarketplace } from '../fixtures/knowledge/marketplace.ts';
import { memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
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

async function launch(root: string, local: string, knowledgeSourceCredentials: ReturnType<typeof memoryCredentials>,
  { model, pick, helpers }: { model?: typeof fetch; pick?: () => string; helpers?: object } = {}) {
  mkdirSync(root, { recursive: true });
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const alias = 'synthetic-builders';
  const knowledge = await startKnowledgeRuntime(profile, audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias,
    aliases: [alias], fetch: model ?? (async () => { throw new Error('This fixture needs no network or model call'); }) }, () => alias, new ModelSeat());
  const runtime = { root, version: '1.0.60', alias, aliases: [alias], builtInAliases: [alias], aliasHealth: () => [],
    redact: (value: string) => value, knowledge, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, helpers, undefined,
    async () => [pick?.() ?? local], { version: '1.0.60', knowledgeSourceCredentials });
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

/**
 * The builder's top block (command bar) and the first content below it, measured inside the frame. `rows` is the block
 * without the progress line, which shows only while it has something to say.
 */
function measureHeader(frame: AppFrame) {
  return frame.dom<{ height: number; rows: number; position: string; covered: string[]; scrollWidth: number; width: number }>(`(() => {
    const bar = document.querySelector('.bi-command-bar');
    const box = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    const last = [...bar.children].filter(node => node.checkVisibility() && !node.matches('.bi-progress')).at(-1);
    const rows = last.getBoundingClientRect().bottom - box.top + parseFloat(style.paddingBlockEnd) + parseFloat(style.borderBlockEndWidth);
    // Nothing visible in the page may sit under the bar: probe the visible text blocks below it at their own top edge.
    const covered = [...document.querySelectorAll('#bi-builder-form :is(h3, p, label, [role=status], legend)')]
      .filter(node => !bar.contains(node) && node.checkVisibility() && node.textContent.trim())
      .filter(node => {
        const rect = node.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= innerHeight || rect.width === 0) return false;
        const x = Math.min(rect.left + 4, innerWidth - 1);
        const y = Math.max(rect.top + 2, 0);
        const hit = document.elementFromPoint(x, y);
        return hit && bar.contains(hit);
      }).map(node => (node.id || node.tagName) + ': ' + node.textContent.trim().slice(0, 40));
    return { height: Math.round(box.height), rows: Math.round(rows), position: getComputedStyle(bar).position, covered,
      scrollWidth: document.documentElement.scrollWidth, width: innerWidth };
  })()`);
}

/** Which parts of the Knowledge-Base top block show, and where the toggle and the connection state sit. */
function topBlock(frame: AppFrame) {
  return frame.dom<Record<string, unknown>>(`(() => {
    const visible = selector => Boolean(document.querySelector(selector)?.checkVisibility());
    const toggle = document.querySelector('#bi-builder-top-toggle');
    const state = document.querySelector('#bi-builder-server-state');
    const caption = state.querySelector('.bi-server-caption');
    return { header: visible('#bi-builder-header'), tabs: visible('#bi-builder-tab-row'), views: visible('#bi-builder-views'),
      gear: visible('#bi-builder-server-settings'), stages: visible('#bi-builder-steps'), auto: visible('#bi-builder-auto'),
      toggle: toggle.checkVisibility(), toggleInStages: Boolean(toggle.closest('.bi-build-bar')),
      stateInStages: Boolean(state.closest('.bi-build-bar')), dot: visible('#bi-builder-server-state .bi-server-dot'),
      caption: caption.getBoundingClientRect().width > 1, stateTitle: state.title !== '' && state.title === caption.textContent,
      controls: toggle.getAttribute('aria-controls'), expanded: toggle.getAttribute('aria-expanded') };
  })()`);
}

const collapsedBlock = { header: false, tabs: false, views: false, gear: false, stages: true, auto: true, toggle: true,
  toggleInStages: true, stateInStages: true, dot: true, caption: false, stateTitle: true,
  controls: 'bi-builder-header bi-builder-tab-row', expanded: 'false' };
const expandedBlock = { ...collapsedBlock, header: true, tabs: true, views: true, gear: true, toggleInStages: false,
  stateInStages: false, caption: true, expanded: 'true' };

/** Presses a key on the element focused in the frame (the frame element has the page's focus). */
async function pressKey(browser: Browser, key: 'Enter' | ' ' | 'Escape' | 'ArrowLeft' | 'ArrowRight' | 'Delete') {
  const code = key === ' ' ? 'Space' : key;
  const windowsVirtualKeyCode = { 'Enter': 13, ' ': 32, 'Escape': 27, 'ArrowLeft': 37, 'ArrowRight': 39, 'Delete': 46 }[key];
  const text = { 'Enter': '\r', ' ': ' ', 'Escape': undefined, 'ArrowLeft': undefined, 'ArrowRight': undefined, 'Delete': undefined }[key];
  await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, ...(text && { text }), windowsVirtualKeyCode });
  await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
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
  // Knowledge-Base 1.2.x is legacy beside the Knowledge app (DECISIONS 2026-12-17).
  assert.equal(await browser.evaluate<string>(`document.querySelector('${kbEntry} [data-legacy-application]')?.textContent`), '舊版');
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

  // The top block stays small on a 1366×768 laptop and covers nothing (owner request 2026-12-13).
  const header: Record<string, Awaited<ReturnType<typeof measureHeader>>> = {};
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await delay(300);
  header.expanded1366 = await measureHeader(frame);
  await screenshot('kb-header-expanded-1366');
  await frameClick(frame, '#bi-builder-top-toggle');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'false'`);
  header.collapsed1366 = await measureHeader(frame);
  await screenshot('kb-header-collapsed-1366');
  // Collapsed is the stage row alone (owner request 2026-12-15): no header line and no view tab row; the connection dot
  // (its words as title and accessible name) and 展開 sit at the end of the stage row.
  assert.deepEqual(await topBlock(frame), collapsedBlock);
  // With the choices hidden the start hint points at 展開 (round 4); expanded it names the choices at the top again.
  const hint = () => frame.dom<string>(`document.querySelector('#bi-builder-status').textContent`);
  assert.equal(await hint(), '按「展開」選擇現有知識庫，或在「輸入與轉檔」的來源欄位建立或匯入。');
  // Company test PC, 1.2.8: the hint made the collapsed block 91 px. Collapsed, the guidance is left out and the block
  // is the stage row alone; a real status still shows under it.
  const progressShown = () => frame.dom<boolean>(`document.querySelector('.bi-progress').checkVisibility()`);
  assert.equal(await progressShown(), false);
  await frame.dom(`document.querySelector('#bi-builder-status').textContent = 'Synthetic status'`);
  await frame.ready(`document.querySelector('.bi-progress').checkVisibility()`);
  assert.ok((await measureHeader(frame)).height > header.collapsed1366.height);
  await frame.dom(`document.querySelector('#bi-builder-status').textContent = ${JSON.stringify('按「展開」選擇現有知識庫，或在「輸入與轉檔」的來源欄位建立或匯入。')}`);
  await frame.ready(`!document.querySelector('.bi-progress').checkVisibility()`);
  // The toggle works by keyboard and keeps the focus while it moves between the header line and the stage row.
  await browser.evaluate(`document.querySelector('iframe.application-frame[data-application="oep.kb-sources"]').focus()`);
  await frame.dom(`document.querySelector('#bi-builder-top-toggle').focus()`);
  await pressKey(browser, 'Enter');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'true'`);
  assert.equal(await frame.dom(`document.activeElement?.id`), 'bi-builder-top-toggle');
  assert.deepEqual(await topBlock(frame), expandedBlock);
  assert.equal((await measureHeader(frame)).height, header.expanded1366.height);
  assert.equal(await hint(), '請在上方選擇現有知識庫，或在「輸入與轉檔」的來源欄位建立或匯入。');
  await pressKey(browser, ' ');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'false'`);
  assert.equal(await frame.dom(`document.activeElement?.id`), 'bi-builder-top-toggle');
  assert.equal((await measureHeader(frame)).height, header.collapsed1366.height);
  // Collapsed from 儀表板 the stage row still shows (展開 stays reachable), and a stage chip returns to 建置.
  await frameClick(frame, '#bi-builder-top-toggle');
  await frameClick(frame, '#bi-builder-view-dashboard');
  await frameClick(frame, '#bi-builder-top-toggle');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'false'`);
  assert.deepEqual(await topBlock(frame), collapsedBlock);
  await frameClick(frame, '#bi-builder-step-convert');
  await frame.ready(`document.querySelector('#bi-builder-view-build').getAttribute('aria-selected') === 'true' &&
    document.querySelector('#bi-builder-viewbody-build').checkVisibility()`);
  await frame.dom('document.scrollingElement.scrollTop = 0');
  // Scrolled, and with a stage heading focused (which scrolls it into view), nothing hides under the block.
  await frame.dom('document.scrollingElement.scrollTop = 160');
  await delay(100);
  header.scrolled1366 = await measureHeader(frame);
  await frame.dom('document.scrollingElement.scrollTop = 0');
  await frameClick(frame, '#bi-builder-step-ingest');
  await delay(100);
  header.stage1366 = await measureHeader(frame);
  await frameClick(frame, '#bi-builder-step-convert');
  await frame.dom('document.scrollingElement.scrollTop = 0');
  // With OEP's right-hand panel open the frame is about 900 px wide; the header wrapped to two or three lines there
  // (~290 px, 1.0.63 field check). The window is sized so that the frame is 900 px wide.
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1366 - header.collapsed1366.width + 900, height: 768,
    deviceScaleFactor: 1, mobile: false });
  await delay(300);
  header.collapsed900 = await measureHeader(frame);
  await screenshot('kb-header-collapsed-900');
  assert.deepEqual(await topBlock(frame), collapsedBlock);
  await frameClick(frame, '#bi-builder-top-toggle');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'true'`);
  header.expanded900 = await measureHeader(frame);
  await screenshot('kb-header-expanded-900');
  // Visually hidden, not removed: display:none or visibility:hidden would drop the selects' accessible names.
  assert.equal(await frame.dom(`(() => { const style = getComputedStyle(document.querySelector('${sourceKind}').labels[0].querySelector('span'));
    return style.display !== 'none' && style.visibility !== 'hidden'; })()`), true);
  await frameClick(frame, '#bi-builder-top-toggle');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'false'`);
  // The labels stay the selects' accessible names when they are not shown.
  assert.equal(await frame.dom(`document.querySelector('${sourceKind}').labels[0].querySelector('span').textContent`), '知識庫來源類型');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await delay(300);
  header.collapsed390 = await measureHeader(frame);
  await screenshot('kb-header-collapsed-390');
  assert.deepEqual(await topBlock(frame), collapsedBlock);
  await frameClick(frame, '#bi-builder-top-toggle');
  await frame.ready(`document.querySelector('#bi-builder-top-toggle').getAttribute('aria-expanded') === 'true'`);
  header.expanded390 = await measureHeader(frame);
  await screenshot('kb-header-expanded-390');
  // With the frame's side panel open (⚙ here) the builder gets about three fifths of the frame. Company test PC, 1.0.64:
  // the expanded header took 294 px (three lines) at 1440×900 and 210 px at 1920×1080, 172 px with the panel closed.
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    await browser.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await delay(300);
    if (await frame.dom('document.querySelector("#frame-panels").hidden')) await frameClick(frame, serverGear);
    await frame.ready('!document.querySelector("#frame-panels").hidden');
    await delay(300);
    header['panel' + width] = await measureHeader(frame);
    await screenshot('kb-header-panel-' + width);
    // Field test of KB 1.2.17: at 1440 px with the side panel open the stage names were cut (「輸入與…」).
    const cut = await frame.dom<string[]>(`[...document.querySelectorAll('#bi-builder-steps button > span:not(.bi-step-number)')]
      .filter(name => name.checkVisibility() && name.scrollWidth > name.clientWidth + 1).map(name => name.textContent)`);
    assert.deepEqual(cut, [], 'panel' + width);
  }
  await frameClick(frame, '#frame-panel-tabs .close-tab');
  await frame.ready('document.querySelector("#frame-panels").hidden');
  // Measured before the change on the same fixture: 338 px expanded and 313 px collapsed at 1366×768, sticky, with the
  // stage heading and the source fields hidden under it once scrolled.
  for (const [name, measured] of Object.entries(header)) {
    assert.ok(!['sticky', 'fixed'].includes(measured.position), name + ' ' + JSON.stringify(measured));
    assert.deepEqual(measured.covered, [], name);
    assert.ok(measured.scrollWidth <= measured.width + 1, name + ' ' + JSON.stringify(measured));
  }
  for (const name of ['expanded1366', 'collapsed1366', 'expanded900', 'collapsed900']) assert.ok(header[name].height <= 180, name + ' ' + JSON.stringify(header[name]));
  // Collapsed only the stage row stays (owner request 2026-12-15). Before: 169 px collapsed (as expanded) at 1366×768 and
  // 900 px, 387 px at 390 px; expanded 169, 169 and 470 px, unchanged. After: 60 px at 1366 and 900 px (92 px while the
  // progress line shows its sentence, as in this fixture), 275 px at 390 px. Round 5 (1.2.8 field report: 91.4 px): the
  // default guidance is left out while collapsed, so the whole block is the stage row.
  for (const name of ['collapsed1366', 'collapsed900']) assert.ok(header[name].rows <= 60 && header[name].height <= 60, name + ' ' + JSON.stringify(header[name]));
  // With the right-hand panel open the header follows the builder's own width, not the window's (round 3, 2026-12-15).
  // Before: 253 px at 1440×900 and 169 px at 1920×1080 expanded. After: 169 px at both.
  for (const name of ['panel1440', 'panel1920']) assert.ok(header[name].height <= 180, name + ' ' + JSON.stringify(header[name]));
  for (const width of ['1366', '900', '390']) {
    assert.ok(header['collapsed' + width].height < header['expanded' + width].height, width + ' ' + JSON.stringify(header));
  }
  // Before the 1.0.64 fix the expanded header was 207 px at 900 px (two lines of choices).
  for (const name of ['expanded900', 'collapsed900']) assert.ok(Math.abs(header[name].width - 900) <= 2, name + ' ' + JSON.stringify(header[name]));
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // ⚙ opens the Knowledge Server connection in the frame's own side panel; closing it returns the gear's state.
  await frameClick(frame, serverGear);
  await frame.ready(`document.querySelector('${serverFields} [name=service-url]')?.checkVisibility()`);
  assert.equal(await frame.dom(`!document.querySelector('#frame-panels').hidden &&
    document.querySelector('#frame-panels').contains(document.querySelector('${serverFields}'))`), true);
  assert.equal(await frame.dom(`document.querySelector('${serverGear}').getAttribute('aria-expanded')`), 'true');
  await screenshot('kb-sources-server-settings');
  // A connection attempt that saves nothing (no server here) still leaves its address for the next visit.
  await frameFill(frame, `${serverFields} [name=service-url]`, '127.0.0.1:1');
  await frameClick(frame, `${serverFields} [data-service-action=connect]`);
  await frame.ready(`!document.querySelector('${serverFields} [data-service-action=connect]').disabled &&
    document.querySelector('${serverFields} [role=status]').textContent.trim() !== ''`, 60_000);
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
  // A local folder has no Git line.
  assert.equal(await frame.dom('document.querySelector("#kb-source-git-line").checkVisibility()'), false);

  // A Git knowledge base: 建置來源 shows one compact Git line, and 「Git 儲存庫…」 opens the Git fieldset in the frame's
  // side panel by keyboard, with the focus inside; Escape closes it and gives the focus back (owner request 2026-12-15).
  const bare = join(root, 'remote.git');
  await new GitRunner(join(root, 'git')).run(['init', '--bare', '--quiet', '--template=', '--initial-branch=main', bare]);
  await frameFill(frame, sourceKind, 'git');
  await frame.ready(`document.querySelector('${authorPicker} [name=mode]')?.checkVisibility()`);
  await frameClick(frame, `${authorPicker} [name=mode][value=init]`);
  await frameFill(frame, `${authorPicker} [name=remote]`, bare);
  // The HTTPS user name typed for the token above belongs to the other remote.
  await frameFill(frame, `${authorPicker} [name=username]`, '');
  await frameFill(frame, '#bi-builder-title', 'Synthetic frame Git knowledge');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready('/^main (?:[0-9a-f]{7} )?· /.test(document.querySelector("#kb-source-git-summary")?.textContent ?? "") && document.querySelector("#kb-source-git-line").checkVisibility()', 60_000)
    .catch(async error => { throw new Error('Git create status: ' + await frame.dom('JSON.stringify([document.querySelector("#bi-builder-source-status")?.textContent, document.querySelector("#kb-source-git-summary")?.textContent, document.querySelector("#kb-source-git-line")?.checkVisibility(), document.querySelector("#kb-source-author")?.innerText])'), { cause: error }); });
  assert.equal(await frame.dom('document.querySelector("#kb-source-git").checkVisibility()'), false);
  await screenshot('kb-git-line');
  await browser.evaluate(`document.querySelector('iframe.application-frame[data-application="oep.kb-sources"]').focus()`);
  await frame.dom(`document.querySelector('#kb-source-git-open').focus()`);
  await pressKey(browser, 'Enter');
  await frame.ready('document.querySelector("#frame-panels #kb-source-git")?.checkVisibility()');
  assert.equal(await frame.dom(`document.querySelector('#kb-source-git-open').getAttribute('aria-expanded')`), 'true');
  assert.equal(await frame.dom('Boolean(document.activeElement?.closest("#frame-panels"))'), true);
  assert.equal(await frame.dom('document.querySelector("#frame-panels #kb-git-refresh").checkVisibility()'), true);
  // The title is drawn once, on the tab (round 4); the focused heading and the group keep it as their accessible name.
  assert.deepEqual(await frame.dom(`(() => {
    const title = document.querySelector('#frame-panel-tabs [aria-selected=true]').textContent;
    const drawn = [...document.querySelectorAll('#frame-panels *')].filter(node => node.childElementCount === 0 &&
      node.textContent.trim() === title && node.checkVisibility() && node.getBoundingClientRect().width > 1);
    return { drawn: drawn.length, heading: document.activeElement.textContent === title,
      name: document.querySelector('#frame-panels #kb-source-git').getAttribute('aria-label') === title };
  })()`), { drawn: 1, heading: true, name: true });
  // Owner request 2026-12-16: the frame's side-panel tabs look like the workbench's 「專案檔案 ×」 tab. Before: each tab
  // and its × were separate bordered buttons, wrapped, with a dark GrayText line beside the panel (oep.css has no
  // --border). With ⚙ open beside the Git panel there are two tabs.
  await frameClick(frame, serverGear);
  await frame.ready(`document.querySelectorAll('#frame-panel-tabs [role=tab]').length === 2`);
  const look = await frame.dom<Record<string, unknown>>(`(() => {
    const color = name => {
      const probe = document.createElement('i');
      probe.style.color = 'var(' + name + ')';
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const css = (node, property) => getComputedStyle(node).getPropertyValue(property);
    const row = document.querySelector('#frame-panel-tabs');
    const items = [...row.children];
    const active = items.find(item => item.querySelector('[aria-selected=true]'));
    const other = items.find(item => item !== active);
    const tab = active.querySelector('[role=tab]');
    const close = active.querySelector('.close-tab');
    const top = items[0].getBoundingClientRect().top;
    return {
      roles: items.map(item => item.getAttribute('role')),
      rowLine: [css(row, 'border-bottom-width'), css(row, 'border-bottom-color') === color('--line')],
      activeBackground: css(active, 'background-color') === color('--selected'),
      otherBackground: css(other, 'background-color'),
      accent: [css(active, 'border-bottom-width'), css(active, 'border-bottom-color') === color('--focus')],
      otherAccent: css(other, 'border-bottom-color'),
      borders: [css(tab, 'border-top-width'), css(close, 'border-top-width')],
      closeInline: close.getBoundingClientRect().height <= tab.getBoundingClientRect().height,
      oneRow: items.every(item => Math.abs(item.getBoundingClientRect().top - top) < 1),
      panelLine: css(document.querySelector('#frame-panels'), 'border-left-color') === color('--line'),
      controls: document.getElementById(tab.getAttribute('aria-controls'))?.getAttribute('aria-labelledby') === tab.id,
      selected: tab.textContent,
    };
  })()`);
  assert.deepEqual({ ...look, selected: undefined }, { roles: ['presentation', 'presentation'], rowLine: ['1px', true],
    activeBackground: true, otherBackground: 'rgba(0, 0, 0, 0)', accent: ['2px', true], otherAccent: 'rgba(0, 0, 0, 0)',
    borders: ['0px', '0px'], closeInline: true, oneRow: true, panelLine: true, controls: true, selected: undefined });
  await screenshot('kb-frame-tabs');
  // The tabs keep the keyboard: the arrows move between them with a focus ring, Delete closes one.
  await frame.dom(`document.querySelector('#frame-panel-tabs [aria-selected=true]').focus()`);
  await pressKey(browser, 'ArrowLeft');
  await frame.ready(`document.activeElement?.getAttribute('role') === 'tab' && document.activeElement.getAttribute('aria-selected') === 'true' &&
    document.activeElement.textContent !== ${JSON.stringify(look.selected)}`);
  assert.deepEqual(await frame.dom(`[getComputedStyle(document.activeElement).outlineStyle, getComputedStyle(document.activeElement).outlineWidth,
    document.activeElement.matches(':focus-visible'), [...document.querySelectorAll('#frame-panel-tabs [role=tab]')].map(tab => tab.tabIndex)]`),
  ['solid', '2px', true, [0, -1]]);
  await pressKey(browser, 'ArrowRight');
  await frame.ready(`document.activeElement?.textContent === ${JSON.stringify(look.selected)}`);
  await pressKey(browser, 'Delete');
  await frame.ready(`document.querySelectorAll('#frame-panel-tabs [role=tab]').length === 1 && document.querySelector('#frame-panels #kb-source-git')?.checkVisibility()`);
  // Gemini review of KB 1.2.15, finding 3: with a tab left, the keyboard stays on it (not on ⚙, the closed panel's opener).
  assert.deepEqual(await frame.dom(`[document.activeElement?.getAttribute('role'), document.activeElement?.getAttribute('aria-selected'),
    document.activeElement === document.querySelector('#frame-panel-tabs [role=tab]')]`), ['tab', 'true', true]);
  await frame.dom(`document.querySelector('#frame-panels #kb-source-git').closest('.feature-preview').querySelector('h2').focus()`);
  await screenshot('kb-git-panel');
  // Company test PC, 1.2.11 (150 % scaling, builder frame 1044 px): with the side panel open the stage row took two
  // lines and cut the chips' text. Measured at that frame width: the five stages and 自動執行 share one line.
  const hostWidth = await browser.evaluate<number>('window.innerWidth');
  const frameWidth = await browser.evaluate<number>(`document.querySelector('iframe.application-frame[data-application="oep.kb-sources"]').getBoundingClientRect().width`);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: Math.round(hostWidth - frameWidth + 1044), height: 900, deviceScaleFactor: 1, mobile: false });
  await frame.ready('Math.abs(window.innerWidth - 1044) <= 1');
  await frame.ready('document.querySelector("#frame-panels #kb-source-git")?.checkVisibility()');
  const stageRow = await frame.dom(`(() => {
    const items = [...document.querySelectorAll('#bi-builder-steps > li, #bi-builder-auto')].filter(item => item.checkVisibility());
    const [first] = items.map(item => item.getBoundingClientRect());
    const bar = document.querySelector('.bi-build-bar');
    return { items: items.length, oneLine: items.every(item => { const box = item.getBoundingClientRect(); return box.top < first.bottom && box.bottom > first.top; }),
      overflow: bar.scrollWidth > bar.clientWidth + 1, panelOpen: document.querySelector('#frame-panels').checkVisibility() };
  })()`);
  assert.deepEqual(stageRow, { items: 6, oneLine: true, overflow: false, panelOpen: true });
  await frame.dom('document.querySelector(".bi-command-bar").scrollIntoView()');
  await screenshot('kb-stage-row-1044');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: hostWidth, height: 900, deviceScaleFactor: 1, mobile: false });
  await pressKey(browser, 'Escape');
  await frame.ready('document.querySelector("#frame-panels").hidden');
  assert.equal(await frame.dom('document.activeElement?.id'), 'kb-source-git-open');
  assert.equal(await frame.dom(`document.querySelector('#kb-source-git-open').getAttribute('aria-expanded')`), 'false');

  // Company test PC, 1.2.8: right after 建立此知識庫 the Git line showed the previous knowledge base's commit with
  // 「Git 操作失敗」 for about 3 s. While the new one loads the line is neutral: never the previous working copy under
  // the new name, and no failure marker without a failed Git action.
  const secondBare = join(root, 'second.git');
  await new GitRunner(join(root, 'git')).run(['init', '--bare', '--quiet', '--template=', '--initial-branch=main', secondBare]);
  const firstWorktree = await frame.dom<string>(`document.querySelector('#kb-source-git p[data-ui-content]').textContent`);
  const firstLabel = await frame.dom<string>(`document.querySelector('#bi-builder-schema').selectedOptions[0].label`);
  await frame.dom(`(() => {
    window.__gitLine = [];
    const record = () => window.__gitLine.push([document.querySelector('#bi-builder-schema').selectedOptions[0]?.label ?? '',
      document.querySelector('#kb-source-git p[data-ui-content]')?.textContent ?? '', document.querySelector('#kb-source-git-line').checkVisibility(),
      document.querySelector('#kb-source-git-alert').checkVisibility(), document.querySelector('#kb-source-git-summary').textContent,
      document.querySelector('#bi-builder-source-status')?.textContent ?? '', document.querySelector('#kb-source-loading')?.checkVisibility() ?
        document.querySelector('#kb-source-loading').textContent : '', document.querySelector('#bi-builder-summary')?.textContent ?? '',
      document.querySelector('#bi-builder-status')?.textContent ?? '', document.querySelector('#bi-builder-elapsed').textContent,
      document.querySelector('#bi-builder-run-summary').checkVisibility()]);
    new MutationObserver(record).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  })()`);
  await frameFill(frame, `${authorPicker} [name=remote]`, secondBare);
  await frameClick(frame, `${authorPicker} [name=mode][value=init]`);
  await frameFill(frame, '#bi-builder-title', 'Synthetic second Git knowledge');
  // The previous knowledge base's build time, as after a build (1.2.12 field test: 「321 秒」 while creating).
  await frame.dom(`document.querySelector('#bi-builder-elapsed').textContent = '321 秒'`);
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready(`document.querySelector('#bi-builder-schema').selectedOptions[0]?.label === 'Synthetic second Git knowledge' &&
    /^main (?:[0-9a-f]{7} )?· /.test(document.querySelector('#kb-source-git-summary').textContent) && document.querySelector('#kb-source-git-line').checkVisibility() &&
    document.querySelector('#kb-source-git p[data-ui-content]').textContent !== ${JSON.stringify(firstWorktree)}`, 60_000);
  await delay(4_000);
  const gitLine = await frame.dom<[string, string, boolean, boolean, string, string, string, string, string, string, boolean][]>('window.__gitLine');
  assert.deepEqual(gitLine.filter(([, , , alert]) => alert), []);
  assert.deepEqual(gitLine.filter(([label, worktree, line]) => label === 'Synthetic second Git knowledge' && line && worktree === firstWorktree), []);
  // Company test PC, 1.2.10: for ~7 s of 「正在建立知識庫…」 the line still showed the previous knowledge base and its
  // commit. While creating, 建置來源 says so instead, and no Git line shows.
  const creating = gitLine.filter(([, , , , , status]) => status === '正在建立知識庫…');
  assert.ok(creating.length > 0);
  assert.deepEqual(creating.filter(([, , line]) => line), []);
  assert.ok(creating.some(([, , , , , , loading]) => loading === '正在建立知識庫…'), JSON.stringify(creating.slice(0, 3)));
  // Company test PC, 1.2.11: the top 知識庫 list kept the previous knowledge base for about 7 s and the build lines its
  // 「已發布」 summary for about 12 s. While creating, the list says 「正在建立知識庫…」 and the summary is empty.
  assert.deepEqual(creating.filter(([label]) => label === firstLabel), []);
  const beforeNew = creating.filter(([label]) => label !== 'Synthetic second Git knowledge');
  assert.ok(beforeNew.length > 0);
  assert.ok(beforeNew.every(([label, , , , , , , summary, status]) => label === '正在建立知識庫…' && summary === '' &&
    status === '正在建立知識庫…'), JSON.stringify(beforeNew.slice(0, 3)));
  // 建置進度 is neutral too: no time and no 建置摘要 button of the previous build (1.2.12 field test).
  assert.ok(beforeNew.every(([, , , , , , , , , time, summaryButton]) => time === '' && !summaryButton), JSON.stringify(beforeNew.slice(0, 3)));
  // 1.2.10 field report on 發布: the text of a hidden stage held 「Git 操作失敗」 although nothing failed. The marker
  // carries its words only while it shows.
  assert.equal(await frame.dom(`document.querySelector('#kb-source-author').textContent.includes('Git 操作失敗')`), false);
  assert.equal(await frame.dom(`document.querySelector('#kb-source-git-alert').textContent`), '');
  // Company test PC, 1.2.11: after switching to a local-folder knowledge base, the hidden Git block still held the
  // previous knowledge base's branch, commit and working copy. A section that does not show keeps none of its text.
  const secondWorktree = await frame.dom<string>(`document.querySelector('#kb-source-git p[data-ui-content]').textContent`);
  assert.ok(secondWorktree);
  await frameFill(frame, sourceKind, 'local');
  await frame.ready(`[...document.querySelector('#bi-builder-schema').options].some(option => option.label === 'Synthetic frame knowledge')`);
  const localChoice = await frame.dom<string>(`[...document.querySelector('#bi-builder-schema').options].find(option => option.label === 'Synthetic frame knowledge').value`);
  if (await frame.dom<string>(`document.querySelector('#bi-builder-schema').value`) !== localChoice) await frameFill(frame, '#bi-builder-schema', localChoice);
  await frame.ready(`document.querySelector('#kb-source-git-summary').textContent === '' &&
    document.querySelector('#kb-source-git p[data-ui-content]').textContent === '' && !document.querySelector('#kb-source-git-line').checkVisibility()`, 30_000)
    .catch(async error => { throw new Error('Local folder: ' + await frame.dom(`document.querySelector('#kb-source-author').textContent`), { cause: error }); });
  assert.equal(await frame.dom(`document.querySelector('#kb-source-author').textContent.includes(${JSON.stringify(secondWorktree)})`), false);
  // 1.2.12 field test: the hidden reading line of a local-folder knowledge base kept 「正在讀取知識庫來源…」.
  await frame.ready(`!document.querySelector('#kb-source-loading').checkVisibility()`, 30_000);
  assert.equal(await frame.dom(`document.querySelector('#kb-source-loading').textContent`), '');
  // Code review 2026-12-16: a status that failed on every retry hid 建置來源 and its reason, and a switch away and back could
  // run two retry chains for one knowledge base. Every status read fails here: one chain (the read and 3 retries), then
  // the section stays with the reason.
  await browser.evaluate(`(() => {
    window.__statusFails = 0;
    window.__realFetch = window.fetch;
    window.fetch = (resource, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      if (body.includes('"action":"status"') && body.includes('"bi.source"')) {
        window.__statusFails++;
        return Promise.resolve(new Response(JSON.stringify({ error: 'synthetic', errorDetail: { code: 'plugin-runtime-failed' } }),
          { status: 500, headers: { 'content-type': 'application/json' } }));
      }
      return window.__realFetch(resource, init);
    };
  })()`);
  await frameFill(frame, sourceKind, 'git');
  await frame.ready(`document.querySelector('#bi-builder-schema').selectedOptions[0]?.label === 'Synthetic second Git knowledge'`, 30_000);
  await frame.ready(`document.querySelector('#kb-source-author').checkVisibility() && document.querySelector('#kb-source-loading').checkVisibility() &&
    document.querySelector('#kb-source-loading').textContent !== '正在讀取知識庫來源…' && document.querySelector('#kb-source-loading').textContent !== ''`, 30_000)
    .catch(async error => { throw new Error('Failed status: ' + await frame.dom(`document.querySelector('#kb-source-author').innerText`), { cause: error }); });
  await delay(2_500);
  assert.equal(await browser.evaluate<number>('window.__statusFails'), 4);
  await browser.evaluate('window.fetch = window.__realFetch');
  await frameFill(frame, sourceKind, 'local');
  await frameFill(frame, sourceKind, 'git');
  await frame.ready(`document.querySelector('#bi-builder-schema').selectedOptions[0]?.label === 'Synthetic second Git knowledge' &&
    document.querySelector('#kb-source-git-line').checkVisibility()`, 30_000);

  // English and the dark theme follow the workbench while the page is open.
  await selectLocale(browser, 'en');
  await frame.ready(`document.documentElement.lang === 'en' && document.querySelector('#bi-builder-top-choices label span').innerText.trim() === 'Knowledge source type'`);
  // The view tabs' name follows the language switch while the page stays open.
  await frame.ready(`document.querySelector('#bi-builder-views').getAttribute('aria-label') === 'Knowledge Base views'`);
  await browser.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  await frame.ready(`document.documentElement.dataset.theme === 'dark' && getComputedStyle(document.documentElement).colorScheme === 'dark'`);
  await screenshot('kb-sources-en-dark');
  // Gemini review of KB 1.2.19: in English the stage row ran past the header at a 516–650 px top block. At every width
  // of that range the row stays inside it, the stage names stay whole and nothing overlaps.
  const narrowRow = await frame.dom<Record<string, unknown>[]>(`(() => {
    const bar = document.querySelector('.bi-command-bar');
    const results = [];
    for (const width of [516, 540, 580, 620, 650, 700]) {
      bar.style.inlineSize = width + 'px';
      const row = document.querySelector('.bi-build-bar');
      const limit = bar.getBoundingClientRect();
      const items = [...document.querySelectorAll('#bi-builder-steps > li, #bi-builder-auto, .bi-collapsed-tools')].filter(item => item.checkVisibility());
      const boxes = items.map(item => item.getBoundingClientRect());
      const overlap = boxes.some((box, index) => boxes.some((other, at) => at > index && box.left < other.right - 1 &&
        other.left < box.right - 1 && box.top < other.bottom - 1 && other.top < box.bottom - 1));
      const cut = [...document.querySelectorAll('#bi-builder-steps button > span:not(.bi-step-number)')]
        .filter(name => name.checkVisibility() && name.scrollWidth > name.clientWidth + 1).map(name => name.textContent);
      results.push({ width, overflow: row.scrollWidth > row.clientWidth + 1 || boxes.some(box => box.right > limit.right + 1),
        overlap, cut });
    }
    bar.style.inlineSize = '';
    return results;
  })()`);
  assert.deepEqual(narrowRow, [516, 540, 580, 620, 650, 700].map(width => ({ width, overflow: false, overlap: false, cut: [] })));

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
  // ⚙ shows the address used last, not an empty field (company test PC, 1.0.62).
  await frameClick(reopened, serverGear);
  await reopened.ready(`document.querySelector('${serverFields} [name=service-url]')?.value === '127.0.0.1:1'`);
  await frameClick(reopened, '#frame-panel-tabs .close-tab');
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

test('in the Knowledge-Base frame the new knowledge base stays selected, an empty benchmark is skipped, and 開啟審核 works right after 送審', { timeout: 360_000 }, async context => {
  // Field report on 1.0.62 (company test PC): right after 送審 the 發布 area said 「無法完成操作。」 and 開啟審核 said
  // 「無法開啟這筆審核。」, because the frame bridge capped review ids at 64 characters ('extract-' + 64 hex digits are 72).
  const root = dataDirectory();
  const folders = ['first', 'second'].map(name => join(root, name + '-folder'));
  for (const folder of folders) mkdirSync(folder, { recursive: true });
  const queue = [...folders];
  // A specification sheet: the model is named in the heading, each table row holds one value (field test of
  // KB 1.2.17: the row cards were published, but 問答 found nothing when asked about the model).
  const file = join(root, 'orbit-spec.md');
  const fact = '| Calibration interval | 18 months |';
  writeFileSync(file, '# SYN-OX900 specifications\n\n| Parameter | Value |\n| --- | --- |\n' + fact + '\n');
  const asked: { id: string; text: string }[][] = [];
  const model: typeof fetch = async (_target, init) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
    const input = JSON.parse(messages.find(({ role }) => role === 'user')!.content);
    if (typeof input.question === 'string' && Array.isArray(input.evidence)) {
      const evidence = input.evidence as { id: string; text: string }[];
      asked.push(evidence);
      const cited = evidence.find(({ text }) => text.includes('18 months'));
      const content = JSON.stringify(cited ? { state: 'answer', citations: [{ passageID: cited.id, quote: '18 months' }] } : { state: 'abstain' });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
    }
    if (!Array.isArray(input.segments)) throw new Error('Unexpected model call: ' + Object.keys(input).join(','));
    // The heading is sent on its own: no card there.
    const segment = (input.segments as { id: string; text: string }[]).find(({ text }) => text.includes(fact));
    if (!segment) return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } }] });
    // A model follows the prompt: a property row is named with its "Card name" line.
    const name = /^Card name: (.+)$/m.exec(segment.text)?.[1] ?? 'Calibration interval';
    const content = JSON.stringify({ candidates: [{ name, fields: { content: { value: '18 months', quote: fact, segment: segment.id } } }] });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  };
  const oep = await launch(join(root, 'oep'), folders[0], memoryCredentials(), { model, pick: () => queue.shift() ?? folders[1] });
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const kb = await packKbSourcesPlugin();
  const preview = await api.bytes('/api/applications/preview', 'Knowledge-Base.oepapp', Uint8Array.from(kb.bytes));
  const consent = await preview.json();
  assert.equal(preview.status, 200, JSON.stringify(consent));
  assert.equal((await api.post('/api/applications/install', { token: consent.token, consent: true })).status, 200);

  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: oep.app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  const frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  // The form's button is not named like the 建立知識庫 menu entry (two controls with the same name before 1.0.63).
  assert.equal(await frame.dom(`document.querySelector('#bi-builder-create-workspace').textContent`), '建立此知識庫');
  // The entry is 建立知識庫 followed by the 舊版 badge of a legacy Application (DECISIONS 2026-12-17, S14).
  assert.equal(await browser.evaluate(`document.querySelector('${kbEntry}').textContent.trim()`), '建立知識庫 舊版');
  const selected = () => frame.dom<string>(`document.querySelector('#bi-builder-schema').selectedOptions[0]?.label`);
  for (const title of ['Synthetic first knowledge', 'Synthetic second knowledge']) {
    await frameFill(frame, sourceKind, 'local');
    await frameClick(frame, `${authorPicker} button`);
    await frame.ready(`document.querySelector('${authorPicker} [name=path]').value !== ''`);
    await frameFill(frame, '#bi-builder-title', title);
    await frameClick(frame, '#bi-builder-create-workspace');
    await frame.ready(`document.querySelector("#bi-builder-source-status")?.textContent.includes(${JSON.stringify(title)})`, 60_000);
    // The knowledge base just created is the one selected in the top 知識庫 list.
    assert.equal(await selected(), title);
  }
  // Another source type and back: the knowledge base chosen last for 本機資料夾 comes back, not the first one listed.
  await frameFill(frame, sourceKind, 'git');
  await frame.ready(`document.querySelector('#bi-builder-schema').selectedOptions[0]?.label !== 'Synthetic second knowledge'`);
  assert.notEqual(await selected(), 'Synthetic first knowledge');
  await frameFill(frame, sourceKind, 'local');
  await frame.ready(`document.querySelector('#bi-builder-schema').selectedOptions[0]?.label === 'Synthetic second knowledge'`);
  // Two knowledge bases with the same name can be told apart in the list (company test PC, 1.2.8: two entries 「X」).
  await frameClick(frame, `${authorPicker} button`);
  await frame.ready(`document.querySelector('${authorPicker} [name=path]').value !== ''`);
  await frameFill(frame, '#bi-builder-title', 'Synthetic first knowledge');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready(`[...document.querySelector('#bi-builder-schema').options].filter(option => option.label.startsWith('Synthetic first knowledge')).length === 2`, 60_000);
  const twins = await frame.dom<string[]>(`[...document.querySelector('#bi-builder-schema').options].map(option => option.label).filter(label => label.startsWith('Synthetic first knowledge'))`);
  assert.equal(new Set(twins).size, 2, JSON.stringify(twins));
  assert.ok(twins.every(label => /^Synthetic first knowledge · [0-9a-f]{6}$/.test(label)), JSON.stringify(twins));
  const second = await frame.dom<string>(`[...document.querySelector('#bi-builder-schema').options].find(option => option.label === 'Synthetic second knowledge').value`);
  await frameFill(frame, '#bi-builder-schema', second);
  await frame.ready(`document.querySelector('#bi-builder-schema').selectedOptions[0]?.label === 'Synthetic second knowledge' && !document.querySelector('#bi-builder-schema').disabled`);

  // Convert, ingest and test (no questions), then 送審.
  await frameClick(frame, '#bi-builder-step-convert');
  const { root: documentNode } = await frame.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await frame.command<{ nodeId: number }>('DOM.querySelector', { nodeId: documentNode.nodeId, selector: '#bi-builder-file' });
  await frame.command('DOM.setFileInputFiles', { nodeId, files: [file] });
  const form = 'document.querySelector("#bi-builder-form")?.innerText.slice(0, 1500)';
  const step = async (id: string, next: string) => {
    await frameClick(frame, id).catch(async error => {
      throw new Error(id + ' ' + JSON.stringify(await frame.dom(`[document.querySelector('${id}')?.checkVisibility(), document.querySelector('${id}')?.disabled,
        document.querySelector('#bi-builder-create-workspace')?.disabled, document.querySelector('#bi-builder-schema').value, document.querySelector('#bi-builder-status')?.textContent]`)) +
        ': ' + JSON.stringify(await frame.dom(form)), { cause: error });
    });
    await frame.ready(`document.querySelector('${next}')?.checkVisibility() && !document.querySelector('${next}').disabled`, 120_000)
      .catch(async error => { throw new Error(id + ': ' + await frame.dom(form), { cause: error }); });
  };
  await step('#bi-builder-run', '#bi-builder-run-ingest');
  // Field test of KB 1.2.17: 擷取入庫's time counts from its own start, not from the conversion's (「23 秒」 as it
  // started): the four seconds before it are not in it.
  await delay(4000);
  await step('#bi-builder-run-ingest', '#bi-builder-run-testing');
  const ingestTime = await frame.dom<string>('document.querySelector("#bi-builder-elapsed").textContent');
  assert.match(ingestTime, /^[0-3] 秒$/);
  await frameClick(frame, '#bi-builder-run-testing');
  await frame.ready('document.querySelector("#bi-builder-step-testing small")?.dataset.status === "skipped"', 120_000)
    .catch(async error => { throw new Error('Benchmark: ' + await frame.dom(form), { cause: error }); });
  // An empty benchmark is 「已略過」, not 「已完成」, and the report says that no answer was checked.
  assert.equal(await frame.dom('document.querySelector("#bi-builder-step-testing small").textContent'), '已略過');
  assert.match(await frame.dom<string>('document.querySelector("#bi-builder-report").textContent'), /基準測試已略過/);
  await frame.dom('(() => { const next = document.querySelector("#bi-builder-next-review"); if (next?.checkVisibility()) next.click(); })()');
  await step('#bi-builder-submit', '#bi-builder-review');
  // The 發布 area reads the new review's progress over the bridge.
  await frame.ready(`document.querySelector('#bi-builder-publish-reason')?.textContent.includes('未決定')`, 30_000)
    .catch(async error => { throw new Error('Publish area: ' + await frame.dom(`document.querySelector('#bi-builder-publish-reason')?.textContent`), { cause: error }); });
  const { reviews } = await (await api.get('/api/knowledge/reviews')).json() as { reviews: { id: string }[] };
  assert.equal(reviews.length, 1);
  assert.ok(reviews[0].id.length > 64, reviews[0].id);
  await frameClick(frame, '#bi-builder-review');
  await browser.ready(`document.querySelector('#review-card-workspace')?.dataset.reviewId === ${JSON.stringify(reviews[0].id)}`, 30_000)
    .catch(async error => { throw new Error('Open review: ' + await frame.dom('document.querySelector("#bi-builder-status")?.textContent'), { cause: error }); });

  // Field report on KB 1.2.12: with every card decided, step 2 said only 「已決定 11／11 張 · 剩餘 0 張」 and 發布 stayed
  // off without saying why. Approving is its own last step (「核准」 at the bottom of the review); the page now names it,
  // and once the review is approved 發布 turns on and the stage row moves on.
  const approveLink = '#bi-builder-approve-review';
  const publish = '#bi-builder-publish-review';
  const nextStep = () => frame.dom<Record<string, unknown>>(`({
    progress: document.querySelector('#bi-builder-review-progress').textContent,
    link: document.querySelector('${approveLink}').textContent,
    primary: document.querySelector('${approveLink}').classList.contains('bi-primary'),
    linkShown: !document.querySelector('${approveLink}').hidden,
    reason: document.querySelector('#bi-builder-publish-reason').textContent,
    publish: document.querySelector('${publish}').disabled,
    review: document.querySelector('#bi-builder-step-review small').textContent,
    stage: document.querySelector('#bi-builder-step-publish small').textContent })`);
  assert.deepEqual(await nextStep(), { progress: '已決定 0／1 張 · 剩餘 1 張', link: '決定卡片並核准', primary: false, linkShown: true,
    reason: '還有 1 張卡片未決定。', publish: true, review: '可開始', stage: '等待' });
  const reviewPrimary = () => frame.dom<boolean>(`document.querySelector('#bi-builder-review').classList.contains('bi-primary')`);
  assert.equal(await reviewPrimary(), true);
  await browser.ready('document.querySelector("#review-cards-select-all")?.checkVisibility()');
  await browser.evaluate('document.querySelector("#review-cards-select-all").click()');
  await browser.ready('document.querySelector("#review-cards-apply-selected")?.disabled === false');
  await browser.evaluate('document.querySelector("#review-cards-apply-selected").click()');
  await frame.ready(`document.querySelector('${approveLink}')?.textContent === '開啟審核並核准'`, 30_000)
    .catch(async error => { throw new Error('All decided: ' + JSON.stringify(await nextStep()), { cause: error }); });
  assert.deepEqual(await nextStep(), { progress: '已決定全部 1 張卡片。下一步：開啟審核，按最下方的「核准」。', link: '開啟審核並核准',
    primary: true, linkShown: true, publish: true, review: '待核准', stage: '等待',
    reason: '還差最後一步：在審核中按「核准」。核准後這裡的發布會自動啟用。全部卡片都排除時「核准」無法使用，請至少採用一張，或退回審核。' });
  // Field test of KB 1.2.17: 建置進度 says the next step too, not 「已送審。請開啟審核工作台…」, and the
  // 「已建立…請前往「輸入與轉檔」」 notice went once the conversion started.
  assert.equal(await frame.dom('document.querySelector("#bi-builder-status").textContent'), '已決定全部 1 張卡片。下一步：開啟審核，按最下方的「核准」。');
  assert.doesNotMatch(await frame.dom<string>('document.querySelector("#bi-builder-source-status").textContent'), /請前往/);
  // Only 「開啟審核並核准」 is highlighted now (field test of KB 1.2.17: 「開啟審核」 was too).
  assert.equal(await reviewPrimary(), false);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-step-review small").dataset.status'), 'ready');
  // The highlighted action opens the same review, where 「核准」 is the last step.
  // The review covers the page; closing it returns to the page, as the person does.
  const closeReview = async () => {
    for (const type of ['keyDown', 'keyUp']) {
      await browser.command('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
    await browser.ready('document.querySelector("#chat-files").hidden');
  };
  await closeReview();
  // Stage 5, where the field report stopped.
  await frameClick(frame, '#bi-builder-step-publish');
  await frameClick(frame, approveLink);
  await browser.ready("document.querySelector('.review-actions button[data-review-approve]')?.disabled === false", 30_000);
  // The review opens at its 核准 button (field test of KB 1.2.17: it stayed out of sight at the bottom).
  await browser.ready("document.activeElement?.matches('[data-review-approve]')", 10_000);
  await browser.evaluate("document.querySelector('.review-actions button[data-review-approve]').click()");
  await browser.ready(`document.querySelector('#review-card-workspace [data-bi-review-publish]')?.checkVisibility()`, 30_000);
  await closeReview();
  await frame.ready(`!document.querySelector('${publish}').disabled`, 30_000)
    .catch(async error => { throw new Error('Approved: ' + JSON.stringify(await nextStep()), { cause: error }); });
  assert.deepEqual(await nextStep(), { progress: '已核准', link: '決定卡片並核准', primary: false, linkShown: false, publish: false,
    review: '已完成', stage: '可開始', reason: await frame.dom<string>(`document.querySelector('#bi-builder-publish-reason').textContent`) });
  assert.doesNotMatch(await frame.dom<string>(`document.querySelector('#bi-builder-publish-reason').textContent`), /還差最後一步|核准審核項目/);

  // Published, 問答 answers a question that names the model from the heading, in both languages, with the row as evidence:
  // the row's card is named "SYN-OX900 specifications › Calibration interval" (KB app) and 問答 finds a card by a model
  // number in its name (OEP core), as it already did for knowledge bases kept in a repository.
  await frameClick(frame, publish);
  const vaultId = await until(async () => {
    const { vaults } = await (await api.get('/api/knowledge/vaults')).json() as { vaults: { id: string; title?: string }[] };
    return vaults.find(({ title }) => title === 'Synthetic second knowledge')?.id;
  }, 60_000).catch(async error => { throw new Error('Published: ' + await frame.dom('document.querySelector("#bi-builder-status")?.textContent'), { cause: error }); });
  for (const question of ['What is the calibration interval of SYN-OX900?', 'SYN-OX900 的校正週期是多久？']) {
    const result = await (await api.post('/api/knowledge/ask', { vault: vaultId, question })).json() as
      { state: string; reason?: string; answer?: string; citations?: { quote: string }[] };
    assert.equal(result.state, 'verified', question + ' ' + JSON.stringify(result) + ' ' + JSON.stringify(asked));
    assert.equal(result.answer, '18 months');
  }
});

test('in the Knowledge-Base frame 自動執行 on a folder goes on past failed files to 審核, and says why it stops otherwise', { timeout: 360_000 }, async context => {
  // Owner report on KB 1.2.12: 自動執行 on several files stopped after conversion with 「已轉檔 5 · 略過 0 · 失敗 2」,
  // stages 2–5 waiting. A folder or several files convert as a batch in step mode, so nothing ran after conversion.
  const root = dataDirectory();
  const home = join(root, 'home-folder');
  const folder = (name: string, files: Record<string, string | Buffer>) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    for (const [file, bytes] of Object.entries(files)) writeFileSync(join(path, file), bytes);
    return path;
  };
  mkdirSync(home, { recursive: true });
  const facts = ['SYN-ALPHA calibration interval is 12 months.', 'SYN-BETA warm-up time is 30 minutes.'];
  // Not UTF-8, and not a PDF: both fail to convert.
  const bad = { 'broken-encoding.txt': Buffer.from([0x53, 0x59, 0x4e, 0xc3, 0x28, 0xa0, 0xa1, 0x0a]), 'broken.pdf': '%PDF-1.7\nnot a real document\n' };
  const empty = folder('empty-folder', {});
  const failing = folder('failing-folder', bad);
  // The overview's card has a value its quote does not hold: it needs attention and is held back from the review.
  const overview = 'SYN-DELTA is a synthetic overview.';
  const mixed = folder('mixed-folder', { 'alpha-note.txt': 'Alpha note\n\n' + facts[0] + '\n',
    'beta-note.md': '# Beta note\n\n' + facts[1] + '\n\n' + overview + '\n', ...bad });
  const gamma = 'SYN-GAMMA torque limit is 4 newton metres.';
  const epsilon = 'SYN-EPSILON drift is 3 parts per million.';
  const stale = folder('stale-folder', { 'gamma-note.txt': 'Gamma note\n\n' + gamma + '\n', 'broken.pdf': bad['broken.pdf'] });
  // Runs once, while the benchmark asks its question (Gemini review of KB 1.2.15, finding 1).
  let duringBenchmark: (() => Promise<void>) | undefined;
  const model: typeof fetch = async (_target, init) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
    const input = JSON.parse(messages.find(({ role }) => role === 'user')!.content);
    if (typeof input.question === 'string' && duringBenchmark) {
      const change = duringBenchmark;
      duringBenchmark = undefined;
      await change();
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
    }
    const segments = (input.segments as { id: string; text: string }[] | undefined) ?? [];
    if (!segments.length) throw new Error('Unexpected model call: ' + Object.keys(input).join(','));
    const candidates = segments.flatMap(segment => [...facts, gamma, epsilon, overview].filter(fact => segment.text.includes(fact)).map(fact =>
      ({ name: fact.split(' ')[0], fields: { content: { value: fact === overview ? '42 units' : fact, quote: fact, segment: segment.id } } })));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates }) } }] });
  };
  // The first folder chosen holds other files.
  const picks = [failing];
  const oep = await launch(join(root, 'oep'), home, memoryCredentials(), { model, pick: () => picks.shift() ?? home });
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const kb = await packKbSourcesPlugin();
  const preview = await api.bytes('/api/applications/preview', 'Knowledge-Base.oepapp', Uint8Array.from(kb.bytes));
  const consent = await preview.json();
  assert.equal(preview.status, 200, JSON.stringify(consent));
  assert.equal((await api.post('/api/applications/install', { token: consent.token, consent: true })).status, 200);
  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: oep.app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  const frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  await frameFill(frame, sourceKind, 'local');
  // Field test of KB 1.2.17: 本機資料夾 creates a knowledge base in an empty folder. The page says so, and says
  // why a folder holding other files is refused; that notice goes when the source type changes.
  const sourceStatus = () => frame.dom<string>('document.querySelector("#bi-builder-source-status").textContent');
  // The stage-1 hint says 自動執行 goes on to 送審 and stops at 審核 (it said it stopped at the benchmark).
  assert.match(await frame.dom<string>('document.querySelector("#bi-builder-convert-hint").textContent'), /並送審，停在「審核」/);
  assert.match(await frame.dom<string>(`document.querySelector('${authorPicker}').innerText`), /請選擇空資料夾：OEP 會把知識庫的檔案放在裡面/);
  await frameClick(frame, `${authorPicker} button`);
  await frame.ready(`document.querySelector('${authorPicker} [name=path]').value !== ''`);
  await frameFill(frame, '#bi-builder-title', 'Synthetic refused knowledge');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready(`document.querySelector("#bi-builder-source-status")?.textContent.includes('要建立知識庫請選擇空資料夾')`, 60_000)
    .catch(async error => { throw new Error(await sourceStatus(), { cause: error }); });
  await frameFill(frame, sourceKind, 'git');
  assert.equal(await sourceStatus(), '');
  await frameFill(frame, sourceKind, 'local');
  await frameClick(frame, `${authorPicker} button`);
  await frame.ready(`document.querySelector('${authorPicker} [name=path]').value !== ''`);
  await frameFill(frame, '#bi-builder-title', 'Synthetic batch knowledge');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready(`document.querySelector("#bi-builder-source-status")?.textContent.includes('Synthetic batch knowledge')`, 60_000);

  const feedback = () => frame.dom<string>('document.querySelector("#bi-builder-status")?.textContent ?? ""');
  const seconds = async () => Number((await frame.dom<string>('document.querySelector("#bi-builder-elapsed").textContent')).match(/^(\d+) 秒$/)?.[1] ?? NaN);
  // When each 自動執行 started, and the time shown as it started.
  const started = { at: 0, shown: '' };
  const autoRun = async (path: string, until: string) => {
    await frameClick(frame, '#bi-builder-step-convert');
    await frameFill(frame, '#bi-builder-folder-path', path);
    await frameClick(frame, '#bi-builder-use-folder-path');
    await frame.ready(`!document.querySelector('#bi-builder-picked-sources')?.hidden`);
    started.at = Date.now();
    await frameClick(frame, '#bi-builder-auto');
    started.shown = await frame.dom<string>('document.querySelector("#bi-builder-elapsed").textContent');
    await frame.ready(`document.querySelector("#bi-builder-status")?.textContent.includes(${JSON.stringify(until)}) && !document.querySelector('#bi-builder-auto').disabled`, 180_000)
      .catch(async error => { throw new Error(until + ': ' + await feedback(), { cause: error }); });
    return feedback();
  };
  const badges = () => frame.dom<string[]>(`[...document.querySelectorAll('#bi-builder-steps small')].map(badge => badge.textContent)`);

  // No file to convert: it stops and says what to choose.
  assert.match(await autoRun(empty, '沒有可轉檔的檔案'), /自動執行已停止/);
  // Every file fails: it stops, names them, and points at the reasons.
  const none = await autoRun(failing, '沒有檔案轉檔成功');
  assert.match(none, /失敗 2/);
  assert.match(none, /broken-encoding\.txt/);
  assert.match(none, /broken\.pdf/);
  assert.equal(await frame.dom('document.querySelectorAll("#bi-builder-batch-results [data-batch-state=failed]").length'), 2);
  assert.equal((await (await api.get('/api/knowledge/reviews')).json() as { reviews: unknown[] }).reviews.length, 0);
  // No run came of it, so no time is shown for one (Gemini review of KB 1.2.19: an ended 自動執行 without a run matched
  // 「no current run」 and kept showing its time).
  assert.equal(await frame.dom<string>('document.querySelector("#bi-builder-elapsed").textContent'), '');

  // Gemini review of KB 1.2.15, finding 1: the benchmark settings change while the benchmark runs, so 送審 would refuse
  // the run. 自動執行 stops at that stage the way 送審 would (hidden), and keeps the failed-file notice; in English the
  // one failed file is named in the singular.
  const schemaId = await frame.dom<string>('document.querySelector("#bi-builder-schema").value');
  const runtime = async (method: string, params: object) => {
    const page = await (await api.get(`/api/plugins/oep.kb-sources/pages/oep.kb-sources.build/${kb.digest}`)).json() as { token: string };
    const response = await api.post('/api/plugins/oep.kb-sources/runtime', { method, params }, undefined, { 'x-oep-plugin': page.token });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const { settings: saved } = await runtime('bi.questions', { schema: schemaId, domain: '' }) as { settings: { testing: object } };
  const checks = (threshold: number) => runtime('bi.configure', { schema: schemaId, stage: 'testing', domain: '', value: {
    name: 'Synthetic checks', model: '', threshold, evidenceChecks: false, questions: [
      { question: 'Which passages are covered?', expect: null, check: 'coverage' },
      { question: 'What is the SYN-GAMMA torque limit?', expect: '4 newton metres' }] } });
  await checks(50);
  duringBenchmark = async () => { await checks(40); };
  const stopped = await autoRun(stale, '自動執行停在');
  assert.equal(duringBenchmark, undefined);
  // Each failed file is named with its reason (field test of KB 1.2.17).
  assert.match(stopped, /1 個檔案轉檔失敗，未納入：broken\.pdf（這個 PDF 已損壞或不是 PDF）。/);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-submit").hidden'), true);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-benchmark-stale").hidden'), false);
  assert.equal((await (await api.get('/api/knowledge/reviews')).json() as { reviews: unknown[] }).reviews.length, 0);
  await selectLocale(browser, 'en');
  await frame.ready(String.raw`document.querySelector("#bi-builder-status")?.textContent.match(/1 file could not be converted and was left out: broken\.pdf \(This PDF is damaged or is not a PDF\)\./)`, 30_000)
    .catch(async error => { throw new Error(await feedback(), { cause: error }); });
  await selectLocale(browser, 'zh-TW');
  await runtime('bi.configure', { schema: schemaId, stage: 'testing', domain: '', value: saved.testing });

  // Two good files and two bad: the good ones go through 擷取入庫 and 基準測試 to 送審; the run stops at 審核.
  const shownBefore = await frame.dom<string>('document.querySelector("#bi-builder-elapsed").textContent');
  const done = await autoRun(mixed, '自動執行完成');
  // Field test of KB 1.2.17: the time is 自動執行's whole time, from its start to its end, not the last stage's,
  // and the previous run's time is not shown as it starts.
  const took = (Date.now() - started.at) / 1000;
  assert.ok(shownBefore !== '' && /^(|0 秒)$/.test(started.shown), JSON.stringify([shownBefore, started.shown]));
  assert.ok(await seconds() >= Math.floor(took) - 1 && await seconds() <= Math.ceil(took), JSON.stringify([await seconds(), took]));
  assert.match(done, /已轉檔 2 個檔案/);
  // Field test of KB 1.2.17: the card held back is counted, with where to fix it.
  assert.match(done, /1 張卡片需處理，未送審：請到「擷取入庫」查看原因並修正。/);
  const encoding = String.raw`broken-encoding\.txt（請將來源另存為 UTF-8 後再試）`;
  const pdf = String.raw`broken\.pdf（這個 PDF 已損壞或不是 PDF）`;
  assert.match(done, new RegExp(`2 個檔案轉檔失敗，未納入：(${encoding}、${pdf}|${pdf}、${encoding})。`));
  // The run log names each source and its state apart, and a file that was not converted says why.
  const log = await frame.dom<string[]>(`[...document.querySelectorAll('#bi-builder-history li')].map(row => row.textContent)`);
  assert.ok(log.includes('broken-encoding.txt · 失敗：請將來源另存為 UTF-8 後再試。'), JSON.stringify(log));
  assert.ok(log.every(row => !/\S擷取未完成/u.test(row)), JSON.stringify(log));
  await selectLocale(browser, 'en');
  await frame.ready(String.raw`/2 files could not be converted and were left out: (broken-encoding\.txt \(Save the source as UTF-8 and try again\), broken\.pdf \(This PDF is damaged or is not a PDF\)|broken\.pdf \(This PDF is damaged or is not a PDF\), broken-encoding\.txt \(Save the source as UTF-8 and try again\))\./.test(document.querySelector("#bi-builder-status")?.textContent)`, 30_000)
    .catch(async error => { throw new Error(await feedback(), { cause: error }); });
  await selectLocale(browser, 'zh-TW');
  const { reviews } = await (await api.get('/api/knowledge/reviews')).json() as { reviews: { id: string }[] };
  assert.equal(reviews.length, 1);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-step-review").getAttribute("aria-current")'), 'step');
  assert.deepEqual(await badges(), ['已完成', '已完成', '已略過', '可開始', '等待']);
  // Both converted files reached the review, one card each.
  const { candidate } = await (await api.post('/api/knowledge/reviews', { action: 'compare', id: reviews[0].id })).json() as
    { candidate: { cards: { fields: Record<string, string> }[] } };
  assert.deepEqual(candidate.cards.map(card => card.fields.content).sort(), [...facts].sort());

  // Gemini review of KB 1.2.19: 自動執行 on one file (as on one URL, the same path) went only as far as the benchmark.
  // It now goes on to 送審 and stops at 審核, with the whole time and the card held back, as for several files.
  const single = join(root, 'epsilon-note.md');
  writeFileSync(single, '# Epsilon note\n\n' + epsilon + '\n\n' + overview + '\n');
  await frameClick(frame, '#bi-builder-step-convert');
  await frame.command('DOM.setFileInputFiles', { nodeId: (await frame.command<{ nodeId: number }>('DOM.querySelector',
    { nodeId: (await frame.command<{ root: { nodeId: number } }>('DOM.getDocument')).root.nodeId, selector: '#bi-builder-file' })).nodeId, files: [single] });
  started.at = Date.now();
  await frameClick(frame, '#bi-builder-auto');
  await frame.ready(`document.querySelector("#bi-builder-status")?.textContent.includes('自動執行完成') && !document.querySelector('#bi-builder-auto').disabled`, 180_000)
    .catch(async error => { throw new Error(await feedback(), { cause: error }); });
  const one = await feedback();
  const singleTook = (Date.now() - started.at) / 1000;
  assert.match(one, /已轉檔 1 個檔案、擷取入庫並送審/);
  assert.match(one, /1 張卡片需處理，未送審：請到「擷取入庫」查看原因並修正。/);
  assert.ok(await seconds() >= Math.floor(singleTook) - 1 && await seconds() <= Math.ceil(singleTook), JSON.stringify([await seconds(), singleTook]));
  assert.equal(await frame.dom('document.querySelector("#bi-builder-step-review").getAttribute("aria-current")'), 'step');
  const after = (await (await api.get('/api/knowledge/reviews')).json() as { reviews: { id: string }[] }).reviews;
  assert.equal(after.length, 2);
  // Once every card is decided, 自動執行's 「已送審」 message gives way to the next step and keeps its held-card note
  // (Gemini review of KB 1.2.19).
  await frameClick(frame, '#bi-builder-review');
  await browser.ready('document.querySelector("#review-cards-select-all")?.checkVisibility()', 30_000);
  await browser.evaluate('document.querySelector("#review-cards-select-all").click()');
  await browser.ready('document.querySelector("#review-cards-apply-selected")?.disabled === false');
  await browser.evaluate('document.querySelector("#review-cards-apply-selected").click()');
  await frame.ready(`document.querySelector("#bi-builder-status")?.textContent.startsWith('已決定全部 1 張卡片。下一步：開啟審核，按最下方的「核准」。')`, 30_000)
    .catch(async error => { throw new Error(await feedback(), { cause: error }); });
  assert.match(await feedback(), /1 張卡片需處理，未送審/);
});

test('in the Knowledge-Base frame 擷取方法 lists the external helpers, names where the text goes, and flags a helper that cannot run', { timeout: 360_000 }, async context => {
  // Owner decision 2026-12-16: 擷取方法 offers the external helpers themselves; confidential labels do not stop them;
  // the page names the service that receives the text; the benchmark and 「請 AI 幫我修」 stay on the Gateway.
  const root = dataDirectory();
  const home = join(root, 'home-folder');
  const project = join(root, 'helper-project');
  for (const path of [home, project, join(root, 'second-project'), join(root, 'helper')]) mkdirSync(path, { recursive: true });
  const fact = 'SYN-GAMMA torque limit is 4 newton metres.';
  const file = join(root, 'gamma-note.txt');
  writeFileSync(file, 'Gamma note\n\n' + fact + '\n');
  const find = (folder: string, name: string): string | undefined => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isFile() && entry.name === name) return path;
      if (entry.isDirectory()) { const found = find(path, name); if (found) return found; }
    }
  };
  const helperChunks: string[] = [];
  // The fake helper answers from chunks.json, as a helper CLI would, in the candidates.json format OEP asks for.
  const helper = memoryHelper(join(root, 'helper'), undefined, undefined, (work: string) => {
    // OEP stages the inputs read-only under the work folder (oep-inputs/chunks.json).
    const staged = find(work, 'chunks.json');
    assert.ok(staged, 'chunks.json staged for the helper');
    const { chunks } = JSON.parse(readFileSync(staged, 'utf8')) as { chunks: { id: string; text: string }[][] };
    const segments = chunks.flat();
    helperChunks.push(...segments.map(({ text }) => text));
    const candidates = segments.filter(({ text }) => text.includes(fact)).map(({ id }) =>
      ({ name: 'SYN-GAMMA', fields: { content: { value: fact, quote: fact, segment: id } } }));
    writeFileSync(join(work, 'candidates.json'), JSON.stringify({ candidates }));
    return 'Synthetic helper extraction';
  });
  const gatewayCalls: string[] = [];
  const model: typeof fetch = async (_target, init) => {
    gatewayCalls.push(String(init?.body).slice(0, 80));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } }] });
  };
  const oep = await launch(join(root, 'oep'), home, memoryCredentials(), { model, helpers: {
    executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }) } });
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const json = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const settingsRoute = '/api/settings/external-helpers';
  const helperSettings = async () => (await json(await api.get(settingsRoute)) as { provider: string; revision: string }[])
    .find(({ provider }) => provider === 'codex_cli')!;
  const initial = await helperSettings();
  await json(await api.post(settingsRoute, { provider: initial.provider, revision: initial.revision, enabled: true }));
  const { agent } = await json(await api.post('/api/agents', { name: 'Synthetic extraction helper', modelSource: 'codex_cli',
    revision: (await json(await api.get('/api/agents'))).revision, projectFolder: { path: project, confirm: true } }), 201);
  const kb = await packKbSourcesPlugin();
  const preview = await api.bytes('/api/applications/preview', 'Knowledge-Base.oepapp', Uint8Array.from(kb.bytes));
  const consent = await preview.json();
  assert.equal(preview.status, 200, JSON.stringify(consent));
  assert.equal((await api.post('/api/applications/install', { token: consent.token, consent: true })).status, 200);
  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: oep.app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  const frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  await frameFill(frame, sourceKind, 'local');
  await frameClick(frame, `${authorPicker} button`);
  await frame.ready(`document.querySelector('${authorPicker} [name=path]').value !== ''`);
  await frameFill(frame, '#bi-builder-title', 'Synthetic helper knowledge');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready(`document.querySelector("#bi-builder-source-status")?.textContent.includes('Synthetic helper knowledge')`, 60_000);
  // The knowledge base's only domain is confidential: the owner chose to send it anyway (KB extraction only).
  const schemaId = await frame.dom<string>('document.querySelector("#bi-builder-schema").value');
  const runtime = async (method: string, params: object) => {
    const page = await json(await api.get(`/api/plugins/oep.kb-sources/pages/oep.kb-sources.build/${kb.digest}`));
    return json(await api.post('/api/plugins/oep.kb-sources/runtime', { method, params }, undefined, { 'x-oep-plugin': page.token }));
  };
  await runtime('bi.domain', { schema: schemaId, label: 'Synthetic restricted', confidential: true });

  // 擷取方法 lists the helper by name between the Gateway and the field rules; the note names the external service.
  await frameClick(frame, '#bi-builder-step-ingest');
  await frameClick(frame, '#bi-builder-ingest-settings');
  await frame.ready(`document.querySelector('#bi-builder-extractor')?.checkVisibility() && document.querySelector('#bi-builder-extractor').options.length === 3`, 30_000);
  assert.deepEqual(await frame.dom(`[...document.querySelector('#bi-builder-extractor').options].map(option => [option.value, option.textContent, option.disabled])`),
    [['model', 'Gateway 模型擷取', false], ['helper:' + agent.id, '外部幫手：Synthetic extraction helper（Codex）', false], ['rules', '欄位標籤規則', false]]);
  assert.equal(await frame.dom('Boolean(document.querySelector("#bi-builder-method")?.checkVisibility())'), false);
  const destination = '執行擷取會把轉換後的文字、欄位與擷取技能傳送至外部服務 Codex（助理「Synthetic extraction helper」），由該服務以你的帳號處理，' +
    '不經過公司 Gateway；標為機密的資料也會傳送。每次助理執行最多 12 段，結果須通過與 Gateway 相同的逐字引文檢查。基準測試與「請 AI 幫我修」仍把相關段落傳送至已設定的 Gateway 模型。';
  await frameFill(frame, '#bi-builder-extractor', 'helper:' + agent.id);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-ingest-destination").textContent'), destination);
  await frameClick(frame, '#bi-builder-save-ingest');
  await frame.ready(`document.querySelector('#bi-builder-ingest-stage-destination')?.textContent === ${JSON.stringify(destination)}`, 30_000);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-ingest-stage-destination").checkVisibility()'), true);
  await frame.dom(`document.querySelector('#frame-panel-tabs .close-tab')?.click()`);

  // Gemini review of KB 1.2.16, finding 3: conversion fixes the method for the run, so stage 1 says it too, next to
  // 轉檔 and 自動執行.
  await frameClick(frame, '#bi-builder-step-convert');
  await frame.ready(`document.querySelector('#bi-builder-convert-destination')?.checkVisibility()`, 30_000);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-convert-destination").textContent'), destination);
  assert.equal(await frame.dom(`document.querySelector('#bi-builder-convert-destination').nextElementSibling.contains(document.querySelector('#bi-builder-run'))`), true);

  // Convert one file step by step; the run keeps the 擷取 settings saved before it started.
  const { root: documentNode } = await frame.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await frame.command<{ nodeId: number }>('DOM.querySelector', { nodeId: documentNode.nodeId, selector: '#bi-builder-file' });
  await frame.command('DOM.setFileInputFiles', { nodeId, files: [file] });
  await frameClick(frame, '#bi-builder-run');
  await frame.ready(`document.querySelector('#bi-builder-run-ingest')?.checkVisibility() && !document.querySelector('#bi-builder-run-ingest').disabled`, 120_000);

  // The helper turned off in Settings: the run says why and where to fix it. Nothing reached the helper.
  const off = await helperSettings();
  await json(await api.post(settingsRoute, { provider: off.provider, revision: off.revision, enabled: false }));
  await frameClick(frame, '#bi-builder-step-convert');
  await frameClick(frame, '#bi-builder-run-ingest');
  await frame.ready(`document.querySelector('#bi-builder-helper-fix')?.checkVisibility()`, 120_000)
    .catch(async error => { throw new Error('Helper off: ' + await frame.dom('document.querySelector("#bi-builder-status").textContent'), { cause: error }); });
  assert.match(await frame.dom<string>('document.querySelector("#bi-builder-helper-fix").parentElement.textContent'), /此外部幫手尚未啟用。/);
  // Gemini review of KB 1.2.16, finding 2: a failed extraction is not continued, and the method is fixed at conversion,
  // so the fix ends with converting again (as done below), never 「執行擷取入庫」 again.
  const helperFix = await frame.dom<string>('document.querySelector("#bi-builder-helper-fix").textContent');
  assert.match(helperFix, /「設定」→「外部幫手」/);
  assert.match(helperFix, /回到「輸入與轉檔」重新轉檔/);
  assert.doesNotMatch(helperFix, /執行擷取入庫/);
  assert.equal(helperChunks.length, 0);

  // Turned on again, the helper extracts the card; the quote is checked as for the Gateway, and no Gateway call extracts.
  const on = await helperSettings();
  await json(await api.post(settingsRoute, { provider: on.provider, revision: on.revision, enabled: true }));
  const before = gatewayCalls.length;
  // The failed run is converted again, as 「請檢查原因，再回到「輸入與轉檔」重試」 says.
  await frameClick(frame, '#bi-builder-step-convert');
  await frame.command('DOM.setFileInputFiles', { nodeId: (await frame.command<{ nodeId: number }>('DOM.querySelector',
    { nodeId: (await frame.command<{ root: { nodeId: number } }>('DOM.getDocument')).root.nodeId, selector: '#bi-builder-file' })).nodeId, files: [file] });
  await frameClick(frame, '#bi-builder-run');
  await frame.ready(`document.querySelector('#bi-builder-run-ingest')?.checkVisibility() && !document.querySelector('#bi-builder-run-ingest').disabled`, 120_000);
  await frameClick(frame, '#bi-builder-run-ingest');
  await frame.ready(`document.querySelector('#bi-builder-run-testing')?.checkVisibility() && !document.querySelector('#bi-builder-run-testing').disabled`, 120_000)
    .catch(async error => { throw new Error('Helper on: ' + await frame.dom('document.querySelector("#bi-builder-status").textContent'), { cause: error }); });
  assert.ok(helperChunks.some(text => text.includes(fact)), JSON.stringify(helperChunks));
  assert.equal(gatewayCalls.length, before);
  assert.equal(await frame.dom('Boolean(document.querySelector("#bi-builder-helper-fix")?.checkVisibility())'), false);

  // Gemini review of KB 1.2.16, finding 4: content a helper may not take (a token in it) is not a Settings problem.
  const keyed = join(root, 'delta-note.txt');
  writeFileSync(keyed, 'Delta note\n\nSYN-DELTA warm-up time is 9 minutes.\n\nSynthetic token sk-ant-' + 'a'.repeat(30) + '\n');
  await frameClick(frame, '#bi-builder-step-convert');
  await frame.command('DOM.setFileInputFiles', { nodeId: (await frame.command<{ nodeId: number }>('DOM.querySelector',
    { nodeId: (await frame.command<{ root: { nodeId: number } }>('DOM.getDocument')).root.nodeId, selector: '#bi-builder-file' })).nodeId, files: [keyed] });
  await frameClick(frame, '#bi-builder-run');
  await frame.ready(`document.querySelector('#bi-builder-run-ingest')?.checkVisibility() && !document.querySelector('#bi-builder-run-ingest').disabled`, 120_000);
  const chunksBefore = helperChunks.length;
  await frameClick(frame, '#bi-builder-run-ingest');
  await frame.ready(`document.querySelector('#bi-builder-helper-fix')?.checkVisibility()`, 120_000)
    .catch(async error => { throw new Error('Keyed source: ' + await frame.dom('document.querySelector("#bi-builder-status").textContent'), { cause: error }); });
  const keyFix = await frame.dom<string>('document.querySelector("#bi-builder-helper-fix").textContent');
  assert.match(keyFix, /私密金鑰或存取權杖/);
  assert.doesNotMatch(keyFix, /「設定」→「外部幫手」/);
  assert.equal(helperChunks.length, chunksBefore);

  // Gemini review of KB 1.2.16, finding 1: the saved helper is archived while another one exists. 擷取方法 shows it as
  // no longer available instead of the other helper, and saving neither keeps it nor switches to the other one.
  const agents = async () => (await json(await api.get('/api/agents'))) as { revision: string; agents: { id: string; revision: string }[] };
  const { agent: second } = await json(await api.post('/api/agents', { name: 'Synthetic second helper', modelSource: 'codex_cli',
    revision: (await agents()).revision, projectFolder: { path: join(root, 'second-project'), confirm: true } }), 201);
  const archived = (await agents()).agents.find(({ id }) => id === agent.id)!;
  await json(await api.post('/api/agents/' + agent.id, { action: 'archive', revision: archived.revision }));
  // Saving the conversion defaults reads the helper list again, as opening the page does.
  await frame.dom(`document.querySelector('#bi-builder-save-conversion-defaults').click()`);
  await frame.ready(`[...document.querySelector('#bi-builder-extractor').options].some(option => option.value === ${JSON.stringify('helper:' + second.id)})`, 30_000);
  await frameClick(frame, '#bi-builder-step-ingest');
  await frameClick(frame, '#bi-builder-ingest-settings');
  await frame.ready(`document.querySelector('#bi-builder-extractor')?.checkVisibility()`, 30_000);
  const unavailable = '此擷取方法的外部幫手已無法使用（已在「智能體」移除或停用）。請改選其他擷取方法或外部幫手，再儲存。';
  assert.deepEqual(await frame.dom(`(() => {
    const extractor = document.querySelector('#bi-builder-extractor');
    const shown = extractor.selectedOptions[0];
    return [extractor.value, shown.textContent, shown.disabled, document.querySelector('#bi-builder-ingest-destination').textContent,
      document.querySelector('#bi-builder-ingest-stage-destination').textContent];
  })()`), ['helper:' + agent.id, '外部幫手（已無法使用）', true, unavailable, unavailable]);
  await frameClick(frame, '#bi-builder-save-ingest');
  await frame.ready(`document.querySelector('#bi-builder-status')?.textContent === ${JSON.stringify(unavailable)}`, 30_000);
  assert.equal(await frame.dom('document.querySelector("#bi-builder-ingest-stage-destination").textContent'), unavailable);
  // Choosing the other helper and saving uses it.
  await frameFill(frame, '#bi-builder-extractor', 'helper:' + second.id);
  await frameClick(frame, '#bi-builder-save-ingest');
  await frame.ready(`document.querySelector('#bi-builder-ingest-stage-destination')?.textContent.includes('Synthetic second helper')`, 30_000);
  assert.equal(await frame.dom(`[...document.querySelector('#bi-builder-extractor').options].some(option => option.disabled && option.value.startsWith('helper:'))`), false);

  // Field test of KB 1.2.17: the main assistant, whose name stays empty until the owner names it, set to an
  // external helper showed as 「外部幫手：（Claude Code）」. It shows as its provider.
  const main = (await json(await api.get('/api/agents/main'))).agent as { name: string; revision: string };
  assert.equal(main.name, '');
  await json(await api.post('/api/agents/main', { action: 'edit', revision: main.revision, modelSource: 'codex_cli' }));
  await frame.dom(`document.querySelector('#bi-builder-save-conversion-defaults').click()`);
  await frame.ready(`[...document.querySelector('#bi-builder-extractor').options].some(option => option.value === 'helper:main')`, 30_000);
  assert.equal(await frame.dom(`document.querySelector('#bi-builder-extractor option[value="helper:main"]').textContent`), '外部幫手：Codex');

  // Backlog after the KB 1.2.17 re-check: 自動執行, on every stage, names where the text goes in its tooltip; and on a
  // switch to another knowledge base whose settings fail to load, the previous one's helper notice goes.
  const stageNotice = () => frame.dom<[boolean, string, string]>(`[
    document.querySelector('#bi-builder-ingest-stage-destination').checkVisibility(),
    document.querySelector('#bi-builder-ingest-stage-destination').textContent, document.querySelector('#bi-builder-auto').title]`);
  const [shown, notice, tooltip] = await stageNotice();
  assert.ok(shown && notice.includes('Synthetic second helper'), notice);
  assert.equal(tooltip, notice);
  await browser.evaluate(`(() => {
    const original = window.fetch;
    window.fetch = (input, init) => typeof init?.body === 'string' && init.body.includes('"bi.questions"') ?
      Promise.reject(new TypeError('Synthetic settings failure')) : original(input, init);
    window.restoreSyntheticFetch = () => { window.fetch = original; };
  })()`);
  const other = await frame.dom<string>(`[...document.querySelector('#bi-builder-schema').options]
    .find(option => option.value && !option.disabled && option.value !== document.querySelector('#bi-builder-schema').value)?.value ?? ''`);
  assert.ok(other);
  await frameFill(frame, '#bi-builder-schema', other);
  await frame.ready(`!document.querySelector('#bi-builder-ingest-stage-destination').checkVisibility()`, 30_000)
    .catch(async error => { throw new Error(JSON.stringify(await stageNotice()), { cause: error }); });
  assert.equal((await stageNotice())[2], '');
  await browser.evaluate('window.restoreSyntheticFetch()');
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
  // BI Knowledge is frozen at 1.9.8: its side-panel tabs keep their look (the workbench-style tabs are Knowledge-Base's).
  assert.equal(await frame.dom('document.body.dataset.sources ?? null'), null);
  // BI Knowledge is frozen and marked legacy where Applications are listed (DECISIONS 2026-12-16).
  assert.equal(await browser.evaluate<string>(`document.querySelector('${biEntry} [data-legacy-application]')?.textContent`), '舊版');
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
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await delay(300);
  // One header line, compact stages, nothing covered (owner request 2026-12-13; 252 px before at 1366×768).
  const biHeader = await measureHeader(frame);
  assert.ok(biHeader.height <= 180 && biHeader.position === 'static' && !biHeader.covered.length, JSON.stringify(biHeader));
  await screenshot('bi-header-1366');
  // The frame at about 900 px, as with OEP's right-hand panel open (1.0.63 field check).
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1366 - biHeader.width + 900, height: 768, deviceScaleFactor: 1, mobile: false });
  await delay(300);
  const biHeader900 = await measureHeader(frame);
  // 211 px before the 1.0.64 fix (知識庫, its buttons and 知識領域 on two lines).
  await screenshot('bi-header-900');
  assert.ok(Math.abs(biHeader900.width - 900) <= 2 && biHeader900.height <= 180 && !biHeader900.covered.length &&
    biHeader900.scrollWidth <= biHeader900.width + 1, JSON.stringify(biHeader900));
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await delay(300);
  // 「專案 ▾」 is a menu button with the three project actions: ↓ opens it on the first item, End moves to the last,
  // Escape closes it and returns to the button.
  const menu = '#bi-builder-project-menu';
  const key = (name: string) => `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true }))`;
  await frame.ready(`document.querySelector('${menu}')?.checkVisibility()`);
  assert.deepEqual(await frame.dom(`({ popup: document.querySelector('${menu}').getAttribute('aria-haspopup'),
    expanded: document.querySelector('${menu}').getAttribute('aria-expanded'), text: document.querySelector('${menu}').textContent,
    items: [...document.querySelectorAll('#bi-builder-project-actions [role=menuitem]')].map(item => item.id) })`), {
    popup: 'menu', expanded: 'false', text: '專案▾',
    items: ['bi-builder-open-domain-project', 'bi-builder-apply-domain-project', 'bi-builder-sync-domain-project'] });
  // Keyboard focus goes to the frame first, as a click into the page would do.
  await browser.evaluate(`document.querySelector('iframe.application-frame').focus()`);
  await frame.dom(`document.querySelector('${menu}').focus()`);
  await frame.ready(`document.activeElement?.id === 'bi-builder-project-menu'`);
  await frame.dom(key('ArrowDown'));
  assert.deepEqual(await frame.dom(`[document.querySelector('${menu}').getAttribute('aria-expanded'), document.activeElement.id,
    document.querySelector('#bi-builder-project-actions').checkVisibility()]`), ['true', 'bi-builder-open-domain-project', true]);
  await screenshot('bi-project-menu-1366');
  await frame.dom(key('End'));
  assert.equal(await frame.dom('document.activeElement.id'), 'bi-builder-sync-domain-project');
  await frame.dom(key('Escape'));
  assert.deepEqual(await frame.dom(`[document.querySelector('${menu}').getAttribute('aria-expanded'), document.activeElement.id,
    document.querySelector('#bi-builder-project-actions').checkVisibility()]`), ['false', 'bi-builder-project-menu', false]);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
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

test('the frozen BI Knowledge page says why it cannot set the Telegram inbox schedule that Knowledge-Base holds', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  mkdirSync(local, { recursive: true });
  const oep = await launch(join(root, 'oep'), local, memoryCredentials());
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const install = async (name: string, bytes: Buffer) => {
    const preview = await api.bytes('/api/applications/preview', name, Uint8Array.from(bytes));
    const consent = await preview.json();
    assert.equal(preview.status, 200, JSON.stringify(consent));
    assert.equal((await api.post('/api/applications/install', { token: consent.token, consent: true })).status, 200);
  };
  const kb = await packKbSourcesPlugin();
  await install('Knowledge-Base.oepapp', kb.bytes);
  // packBiPlugin() is the frozen 1.9.8 package: its page cannot change, so the host's refusal text is what it shows.
  await install('BI-Knowledge.oepapp', (await packBiPlugin()).bytes);
  const page = await api.get(`/api/applications/oep.kb-sources/pages/oep.kb-sources.build/${kb.digest}`);
  assert.equal(page.status, 200, await page.clone().text());
  const grant = (await page.json()).token as string;
  const call = async <T>(method: string, params: Record<string, unknown> = {}) => {
    const response = await api.post('/api/applications/oep.kb-sources/runtime', { method, params }, undefined, { 'x-oep-plugin': grant });
    assert.equal(response.status, 200, method + ' ' + await response.clone().text());
    return await response.json() as T;
  };
  type Choice = { vault: string; title: string; builtin: boolean; working: boolean; id: string };
  const builtin = (await call<{ choices: Choice[] }>('bi.catalog')).choices.find(choice => choice.builtin)!;
  const picked = await call<{ path: string }>('bi.sourcepick', { kind: 'folder', locale: 'en' });
  const created = await call<{ choices: Choice[] }>('bi.create', { title: 'Synthetic KB schedule', schema: builtin.id, allowModel: true,
    source: { kind: 'local', path: picked.path } });
  const kbVault = created.choices.find(choice => choice.working && choice.title === 'Synthetic KB schedule')!.vault;
  assert.equal((await call<{ owner?: string }>('bi.inboxschedule', { vault: kbVault, zone: 'UTC', time: '01:00' })).owner, 'oep.kb-sources');

  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  const screenshot = screenshots(browser);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: oep.app.pairURL() });
  await browser.ready('document.readyState === "complete"');
  await selectLocale(browser, 'zh-TW');
  const frame = await openBuilder(browser, biEntry, 'oep.bi-knowledge');
  await frameFill(frame, '#bi-builder-title', 'Synthetic BI schedule workspace');
  await frameClick(frame, '#bi-builder-create-workspace');
  await frame.ready('document.querySelector("#bi-builder-source-status")?.textContent.includes("Synthetic BI schedule workspace")', 60_000);
  // 1.9.8 keeps 儲存排程 enabled while another Application holds the schedule (its section sits in another stage).
  assert.equal(await frame.dom(`document.querySelector('#bi-builder-inbox-save').disabled`), false);
  await frame.dom(`document.querySelector('#bi-builder-inbox-save').click()`);
  await frame.ready(`document.querySelector('#bi-builder-status')?.textContent.includes('Telegram 收件排程目前由另一個知識庫應用程式負責')`, 30_000)
    .catch(async error => { throw new Error('Status: ' + await frame.dom(`document.querySelector('#bi-builder-status')?.textContent`), { cause: error }); });
  await screenshot('bi-frozen-inbox-owned-zh-TW');
  // The schedule is unchanged: Knowledge-Base still holds it.
  assert.equal((await call<{ schedule: { target: string } }>('bi.inbox')).schedule.target, kbVault);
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

  // Importing the current version is the whole update: same OEP process, and the page now runs in its frame without the
  // notice. Read from the manifest, so a round's version bump needs no edit here.
  const kbVersion = JSON.parse(readFileSync(join('plugins', 'kb-sources', 'manifest.json'), 'utf8')).version as string;
  const current = await packKbSourcesPlugin();
  await importPackage(current.bytes);
  assert.equal(await installedVersion(), kbVersion);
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

  // A UI-only fix (built here: a changed label in the page code) needs nothing but the import, also from the rolled-back
  // 1.1.1. (The registry keeps the current version as one already tried, so the way forward is a newer version.) Its
  // patch number is the current one plus 1000, which no real round uses (rounds bump the patch by one).
  const [major, minor, patch] = kbVersion.split('.').map(Number);
  const fixVersion = `${major}.${minor}.${patch + 1000}`;
  const ui = await buildBuilderUi({ multiSource: true });
  const script = ui['ui/main.js'].toString('utf8');
  assert.ok(script.includes('"輸入與轉檔"'));
  const fixed = packPlugin(join('plugins', 'kb-sources'), { ...ui, 'ui/main.js': Buffer.from(script.replaceAll('"輸入與轉檔"', '"輸入與轉檔（修正版）"')) },
    manifest => ({ ...manifest, version: fixVersion }));
  await importPackage(fixed.bytes);
  assert.equal(await installedVersion(), fixVersion);
  frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  await frame.ready(`document.querySelector('#bi-builder-step-convert').innerText.includes('輸入與轉檔（修正版）')`);
  await screenshot('kb-sources-ui-fix-import');
});

/** A leaf like the one `kb-server cert renew` writes with Gitea's `cert` command (see tests/contract/kb-marketplace.test.ts). */
function giteaLeaf(root: string, name: string) {
  const git = join(process.env.ProgramFiles ?? '', 'Git/usr/bin/openssl.exe');
  const key = join(root, name + '.key');
  const cert = join(root, name + '.pem');
  execFileSync(existsSync(git) ? git : 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '2', '-subj', '/O=Acme Co/CN=Gitea', '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment', '-addext', 'extendedKeyUsage=serverAuth',
    '-addext', 'subjectKeyIdentifier=none', '-addext', 'authorityKeyIdentifier=none'], { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
}

/**
 * A synthetic Knowledge Server on loopback: service info, the Marketplace ticket exchange (the ticket is redeemed at the
 * synthetic Marketplace for this server's own origin, as the real server does), the member check and an empty KB list.
 */
async function syntheticKnowledgeServer(tls: { key: Buffer; cert: string }, market: { origin: string; cert: string }) {
  const serviceId = randomUUID();
  const tokens = new Map<string, string>();
  const redeem = (body: string) => new Promise<{ status: number; actor?: string }>((resolve, reject) => {
    const req = httpsRequest(market.origin + '/v1/member/tickets/identity/redeem', { method: 'POST', ca: market.cert, agent: false,
      headers: { 'Content-Type': 'application/json' } }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk)).on('end', () => resolve({ status: response.statusCode ?? 502,
        actor: (JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { actor?: string }).actor }));
    });
    req.once('error', reject);
    req.end(body);
  });
  const server = createHttpsServer(tls, async (req, res) => {
    const json = (value: object, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.url === '/v1/info') {
      json({ serviceId, version: '0.1.3', giteaVersion: 'synthetic', features: { git: true, branches: true, events: false, maxPushBytes: 1000 } });
    } else if (req.url === '/v1/auth/marketplace' && req.method === 'POST') {
      const { ticket } = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { ticket?: string };
      const redeemed = await redeem(JSON.stringify({ ticket, audience: origin }));
      if (redeemed.status !== 200 || !redeemed.actor) { json({ error: 'The Marketplace sign-in ticket is not valid.' }, 401); return; }
      const token = randomBytes(20).toString('hex');
      const username = 'mp-synthetic-builder-0a1b2c3d';
      tokens.set(token, username);
      json({ actor: redeemed.actor, username, token, expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString() });
    } else {
      const username = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (!username) res.writeHead(401).end();
      else if (req.url === '/v1/me') json({ username });
      else if (req.url === '/v1/kbs') json({ kbs: [] });
      else res.writeHead(404).end();
    }
  });
  const origin = 'https://127.0.0.1:' + await listen(server);
  return { server, origin, close: () => close(server) };
}

test('after kb-server renews its certificate, both pages show the new and the old fingerprint, and OEP\'s dialog trusts it', { timeout: 360_000 }, async context => {
  // Field report 2026-12-13 (company test PC, 1.0.61): 「伺服器憑證已更換」 with no fingerprint and hidden trust buttons.
  const root = dataDirectory();
  const local = join(root, 'folder');
  mkdirSync(local, { recursive: true });
  const marketTls = giteaLeaf(root, 'market');
  const market = await syntheticMarketplace(marketTls);
  context.after(() => market.close());
  const account = 'Synthetic_Builder';
  const password = 'synthetic-' + randomUUID();
  market.account(account, password);
  const firstTls = giteaLeaf(root, 'kb-first');
  const renewedTls = giteaLeaf(root, 'kb-renewed');
  const kbServer = await syntheticKnowledgeServer(firstTls, { origin: market.origin, cert: marketTls.cert });
  context.after(() => kbServer.close());
  const firstPrint = new X509Certificate(firstTls.cert).fingerprint256;
  const renewedPrint = new X509Certificate(renewedTls.cert).fingerprint256;
  const address = new URL(kbServer.origin).host;

  const oep = await launch(join(root, 'oep'), local, memoryCredentials());
  context.after(() => oep.close());
  const api = await webAPI(oep.app.pairURL());
  const share = '/api/capabilities/share';
  assert.equal((await api.post(share + '/configure', { portal: market.origin, bridge: '' })).status, 200);
  const trusted = await api.post(share + '/trust', { endpoint: 'portal', origin: market.origin,
    fingerprint: new X509Certificate(marketTls.cert).fingerprint256 });
  assert.equal(trusted.status, 200, await trusted.clone().text());
  const signedIn = await api.post(share + '/sign-in', { mode: 'password', account, password });
  assert.equal(signedIn.status, 200, await signedIn.clone().text());
  const kb = await packKbSourcesPlugin();
  const preview = await api.bytes('/api/applications/preview', 'Knowledge-Base.oepapp', Uint8Array.from(kb.bytes));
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
  const settingsText = `document.querySelector('${serverFields}').innerText`;
  const action = (name: string) => `document.querySelector('${serverFields} [data-service-action=${name}]')`;
  const idle = `!${action('connect')}.disabled`;

  // First connection to this address: trust on first use pins the certificate and names its fingerprint.
  let frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  await frameFill(frame, sourceKind, 'service');
  await frameClick(frame, serverGear);
  await frame.ready(`document.querySelector('${serverFields} [name=service-url]')?.checkVisibility()`);
  await frameFill(frame, `${serverFields} [name=service-url]`, address);
  await frameClick(frame, `${serverFields} [data-service-action=connect]`);
  await frame.ready(`${idle} && ${JSON.stringify([firstPrint, 'OEP 已信任這台伺服器的憑證', account])}.every(value => ${settingsText}.includes(value))`, 60_000)
    .catch(async error => { throw new Error('First connection: ' + await frame.dom(settingsText), { cause: error }); });

  // The operator runs `kb-server cert renew`.
  kbServer.server.setSecureContext(renewedTls);

  // The Knowledge page's import form (OEP's own page) shows both fingerprints and its in-page trust action.
  const form = '#kb-import-source';
  const formText = `document.querySelector('${form}').innerText`;
  const formAction = (name: string) => `document.querySelector('${form} [data-service-action=${name}]')`;
  const click = async (selector: string) => {
    await browser.ready(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility() && !document.querySelector(${JSON.stringify(selector)}).disabled`);
    await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const fill = (selector: string, value: string) => browser.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await frame.detach().catch(() => {});
  await openKnowledgeBuild(browser);
  await click('#knowledge-tab-overview');
  await click('#knowledge-source-import summary');
  await browser.ready(`document.querySelector('${form} [name=kind]')?.checkVisibility()`);
  await fill(`${form} [name=kind]`, 'service');
  await browser.ready(`document.querySelector('${form} [name=service-url]')?.checkVisibility()`);
  await fill(`${form} [name=service-url]`, address);
  await click(`${form} [data-service-action=connect]`);
  const changed = ['伺服器憑證已更換', '新憑證指紋（SHA-256）：' + renewedPrint, '先前信任的憑證指紋（SHA-256）：' + firstPrint];
  await browser.ready(`!${formAction('connect')}.disabled && ${formAction('trust')}.checkVisibility() && ` +
    `${JSON.stringify(changed)}.every(value => ${formText}.includes(value))`, 60_000)
    .catch(async error => { throw new Error('Import form: ' + await browser.evaluate(formText), { cause: error }); });
  // Removing the pin for system trust is offered only for a certificate that Windows trusts, which this one is not.
  assert.equal(await browser.evaluate(`${formAction('unpin')}.checkVisibility()`), false);
  await screenshot('kb-certificate-renewed-import-form');

  // The builder (the Application's page): OEP's own dialog names the server and both fingerprints, Cancel first.
  frame = await openBuilder(browser, kbEntry, 'oep.kb-sources');
  await frameClick(frame, serverGear);
  await frame.ready(`document.querySelector('${serverFields} [name=service-url]')?.value === ${JSON.stringify(kbServer.origin)}`);
  await frameClick(frame, `${serverFields} [data-service-action=connect]`);
  const dialog = 'document.querySelector("#application-confirm")';
  await browser.ready(`${dialog}?.open`, 60_000);
  const dialogText = await browser.evaluate<string>(`${dialog}.innerText`);
  for (const value of [kbServer.origin, renewedPrint, firstPrint, '先前信任的指紋（SHA-256）', '知識庫（多來源）']) {
    assert.ok(dialogText.includes(value), value + ' in ' + dialogText);
  }
  assert.equal(await browser.evaluate('document.activeElement?.id'), 'application-confirm-cancel');
  await screenshot('kb-certificate-renewed-confirm');
  await browser.evaluate('document.querySelector("#application-confirm-cancel").click()');
  // Declined: the page itself shows both fingerprints and 「信任新憑證」.
  await frame.ready(`${idle} && ${action('trust')}.checkVisibility() && ${JSON.stringify(changed)}.every(value => ${settingsText}.includes(value))`)
    .catch(async error => { throw new Error('Builder after Cancel: ' + await frame.dom(settingsText), { cause: error }); });
  assert.equal(await frame.dom(`${action('unpin')}.checkVisibility()`), false);
  await screenshot('kb-certificate-renewed-builder');

  // 「信任新憑證」 asks again in OEP's dialog; trusting there reconnects with the renewed certificate.
  await frameClick(frame, `${serverFields} [data-service-action=trust]`);
  await browser.ready(`${dialog}?.open`, 60_000);
  assert.ok((await browser.evaluate<string>(`${dialog}.innerText`)).includes(renewedPrint));
  await browser.evaluate('document.querySelector("#application-confirm-accept").click()');
  await frame.ready(`${idle} && !${action('trust')}.checkVisibility() && ` +
    `${JSON.stringify([renewedPrint, 'OEP 已信任這台伺服器的憑證', account])}.every(value => ${settingsText}.includes(value))`, 60_000)
    .catch(async error => { throw new Error('Builder after Trust: ' + await frame.dom(settingsText), { cause: error }); });
  assert.equal((await frame.dom<string>(settingsText)).includes('伺服器憑證已更換'), false);
});
