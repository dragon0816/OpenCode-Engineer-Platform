// 上傳到市集 in paired Chromium, in Traditional Chinese and English (design O6, O7): a plugin file is chosen, declared,
// previewed and sent; the page shows the upload, the Marketplace check and the review. After approval the plugin
// installs through the Marketplace consent dialog and its settings open. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import en from '../../apps/web/src/i18n/en.js';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { actor, startSyntheticMarketplace, syntheticAgentPlugin } from '../fixtures/marketplace/synthetic-marketplace.ts';
import { putBrowserFile } from './capabilities-browser.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// zh-TW.js has no type declaration (en.d.ts describes both), so it is loaded untyped.
const zhTW = (await import('../../apps/web/src/i18n/zh-TW.js' as string)).default as Record<string, string>;
const texts = { en, 'zh-TW': zhTW } as Record<'en' | 'zh-TW', Record<string, string>>;
const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));
const base = '/api/capabilities/share';

test('paired Chromium uploads a plugin to the Marketplace and installs it back, in both languages', { timeout: 300_000 }, async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const cleanup: (() => Promise<unknown> | unknown)[] = [];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  const market = await startSyntheticMarketplace(root);
  cleanup.push(() => market.close());
  const credentials = new Map<string, string>();
  const credentialStore = {
    readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, credentials.get(name)])),
    writeCredential: (name: string, value: string | null) => { if (value === null) credentials.delete(name); else credentials.set(name, value); },
  };
  const runtime = { root, version: '2.3.2', alias: 'synthetic-share', aliases: ['synthetic-share'], builtInAliases: ['synthetic-share'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, credentialStore, undefined,
    { dataRoot: root, version: '0.8.0', agentPluginDailyChecks: false, shareTiming: { retryDelays: [40, 40, 40], pollFast: 30,
      pollFastFor: 300, pollSlow: 60, verifyLimit: 30_000, autoResume: 150, chunkTimeout: 15_000, idle: 10_000 } });
  cleanup.push(() => app.close());
  const api = await webAPI(app.pairURL());
  const post = async (action: string, data: object = {}) => {
    const response = await api.post(base + '/' + action, data);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  await post('configure', { portal: market.portal.origin, bridge: market.bridge.origin });
  for (const [name, endpoint] of [['portal', market.portal], ['bridge', market.bridge]] as const) {
    await post('trust', { endpoint: name, origin: endpoint.origin, fingerprint: endpoint.pin });
  }
  await post('sign-in', { mode: 'password', account: actor, password: market.password });

  const page = await chromium(join(root, 'chromium'));
  cleanup.push(() => page.close());
  const evaluate = <T = unknown>(code: string) => page.evaluate<T>(code);
  const click = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const text = (selector: string) => evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
  const set = (selector: string, value: string) => evaluate(`{
    const control = document.querySelector(${JSON.stringify(selector)});
    control.value = ${JSON.stringify(value)};
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  await page.command('Page.navigate', { url: app.pairURL() });
  await page.ready('document.querySelector("#connection")?.textContent === "已連線"', 30_000);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await evaluate('window.confirm = () => true');

  for (const locale of ['zh-TW', 'en'] as const) {
    await t.test(locale, async () => {
      const say = texts[locale];
      const name = 'synthetic-browser-' + locale.toLowerCase();
      const zip = join(root, name + '-1.0.0.zip');
      writeFileSync(zip, syntheticAgentPlugin('1.0.0', 1024 * 1024 + 2048, name));
      await selectLocale(page, locale);
      await click('#open-capabilities');
      await click('#capability-share');
      await page.ready(`document.querySelector('#share-settings [name=portal]').value.startsWith('https:') &&
        !document.querySelector('#share-workspace').hasAttribute('aria-busy')`, 20_000);
      await page.ready(`(document.querySelector('#share-open-publish').click(), document.querySelector('#share-publish-pane').checkVisibility())`, 20_000);
      await page.ready(`!document.querySelector('#share-choose-plugin').hidden &&
        document.querySelector('#share-choose-plugin').textContent === ${JSON.stringify(say['share.choose-package-file'])}`, 20_000)
        .catch(async (error) => {
          throw new Error(error.message + ' · ' + JSON.stringify(await evaluate(`[document.querySelector('#share-choose-plugin').hidden,
            document.querySelector('#share-choose-plugin').textContent, document.querySelector('#share-feedback').innerText,
            document.querySelector('#share-publish-status').innerText, document.querySelector('#share-publish-pane').hidden]`)));
        });

      // 選擇套件檔案: the plugin ZIP streams to OEP, which reads it and chooses it in the form.
      await putBrowserFile(page, '#share-plugin-file', zip);
      await page.ready(`(() => {
        const value = document.querySelector('#share-publish-source').value;
        return Boolean(value) && JSON.parse(value).kind === 'agent_plugin';
      })()`, 30_000);
      assert.equal(await evaluate('document.querySelector("#share-declaration-submission").hidden'), false);
      assert.equal(await evaluate('document.querySelector("#share-change-field").hidden'), true, 'A plugin keeps its own version');
      const form = await text('#share-publish-form');
      assert.ok(form.includes(say['share.declaration-side-effects']) && form.includes(say['share.declaration-data-scope']), form);
      await set('#share-publish-form [name=namespace]', 'synthetic');
      await set('#share-publish-form [name=declarationSideEffects]', 'Starts no program. Reads its bundled synthetic index.');
      await set('#share-publish-form [name=declarationDataScope]', 'Search terms typed by the assistant.');
      const idle = () => page.ready(`!document.querySelector('#share-workspace').hasAttribute('aria-busy')`, 20_000);
      await idle();
      await evaluate('document.querySelector("#share-publish-form").requestSubmit()');
      await page.ready('!document.querySelector("#share-publish-detail").hidden', 20_000).catch(async (error) => {
        throw new Error(error.message + ' · ' + JSON.stringify(await evaluate(`[document.querySelector('#share-feedback').innerText,
          document.querySelector('#share-publish-source').value, document.querySelector('#share-publish-status').innerText,
          [...document.querySelectorAll('#share-publish-form :invalid')].map(node => node.name)]`)));
      });
      const preview = await text('#share-publish-detail');
      assert.ok(preview.includes(say['share.review-administrator']), preview);
      assert.ok(preview.includes(name + '-1.0.0.zip'), preview);
      await evaluate(`{
        const box = document.querySelector('#share-publish-authorization');
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }`);
      await idle();
      await click('#share-submit');

      // 上傳中的套件: progress, the check and then the review state, in the page's language.
      const row = `[...document.querySelectorAll('#share-upload-list .share-upload')].find(node => node.innerText.includes(${JSON.stringify(name)}))`;
      await page.ready(`${row}?.dataset.state === 'submitted'`, 60_000);
      const uploaded = await evaluate<string>(`${row}.innerText`);
      assert.ok(uploaded.includes(say['share.upload.submitted']), uploaded);
      assert.ok(uploaded.includes(say['share.upload.waiting-administrator']), uploaded);
      assert.ok(uploaded.includes(fill(say['share.inspection-summary'], { files: 3, executables: 0, hooks: 0 })), uploaded);
      assert.ok(uploaded.includes(say['share.upload.antivirus-not-configured']), uploaded);
      assert.equal(await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
      await page.ready(`[...document.querySelectorAll('#share-submission-list li')].some(node =>
        node.innerText.includes(${JSON.stringify(name + '@1.0.0')}) && node.innerText.includes(${JSON.stringify(say['share.review.pending'])}))`, 20_000);

      // After an administrator approves it, the catalog installs it through the Marketplace consent dialog.
      market.approve(market.state.submissions.find(entry => entry.identity.name === name)!.submission_id);
      await page.ready(`!document.querySelector('#share-workspace').hasAttribute('aria-busy') &&
        (document.querySelector('#share-open-catalog').click(), document.querySelector('#share-catalog-pane').checkVisibility())`, 20_000);
      // The catalog shows what was last read; 重新整理 reads the newly approved plugin.
      await page.ready(`!document.querySelector('#share-workspace').hasAttribute('aria-busy') &&
        !document.querySelector('#share-refresh-catalog').disabled`, 20_000);
      await click('#share-refresh-catalog');
      const title = name.replace(/(^|-)([a-z])/g, (_, join: string, letter: string) => (join ? ' ' : '') + letter.toUpperCase());
      const action = `[...document.querySelectorAll('.share-catalog-card')].find(node => node.querySelector('h3').textContent === ${JSON.stringify(title)})?.querySelector('.share-card-action')`;
      await page.ready(`${action}?.textContent === ${JSON.stringify(say['share.install'])} && !document.querySelector('#share-workspace').hasAttribute('aria-busy')`, 20_000);
      await evaluate(`${action}.click()`);
      await page.ready('document.querySelector("#share-agent-plugin-dialog").open', 30_000);
      const consent = await text('#share-agent-plugin-dialog');
      assert.ok(consent.includes(say['share.agent-plugin-consent-title']), consent);
      assert.ok(consent.includes('Starts no program. Reads its bundled synthetic index.'), consent);
      assert.ok(consent.includes(say['share.agent-plugin-marketplace']), consent);
      assert.ok(consent.includes(say['share.upload.antivirus-not-configured']), consent);
      await evaluate('document.querySelector("#share-agent-plugin-dialog .settings-actions button:last-child").click()');
      // Owner decision Q7: the plugin's settings open right after the install.
      await page.ready('!document.querySelector("#share-agent-plugin-dialog").open && document.querySelector("#agent-plugin-dialog").open', 30_000)
        .catch(async (error) => {
          throw new Error(error.message + ' · ' + JSON.stringify(await evaluate(`[document.querySelector('#share-agent-plugin-dialog').open,
            document.querySelector('#share-agent-plugin-dialog .plugin-dialog-error')?.innerText, document.querySelector('#share-feedback').innerText,
            document.querySelector('#agent-plugins-status')?.innerText]`)));
        });
      assert.equal(await text('#share-feedback'), say['share.agent-plugin-installed-settings']);
      assert.equal(await evaluate('Boolean(document.querySelector("#agent-plugin-setting-SYNTHETIC_API_KEY"))'), true);
      await evaluate('document.querySelector("#agent-plugin-dialog").close()');
      await page.ready(`${action}?.textContent === ${JSON.stringify(say['share.installed-ok'])}`, 20_000);

      // 上傳到市集 on the plugin's own card opens the publish form with that plugin chosen.
      await click('#capability-agent-plugins');
      const share = `document.querySelector('[data-share-agent-plugin=${JSON.stringify(name)}]')`;
      await page.ready(`Boolean(${share})`, 20_000);
      assert.equal(await evaluate(`${share}.textContent`), say['share.upload-to-marketplace']);
      await evaluate(`${share}.click()`);
      await page.ready(`(() => {
        const value = document.querySelector('#share-publish-source').value;
        return document.querySelector('#share-publish-pane').checkVisibility() && Boolean(value) &&
          JSON.parse(value).id === ${JSON.stringify('installed:' + name)};
      })()`, 20_000);
    });
  }

  // An older Marketplace without contract v2 (features answers 404): 上傳到市集 says the Marketplace does not take this
  // kind yet instead of hinting at sign-in, and the plugin installed from it stays installed.
  await t.test('older Marketplace', async () => {
    const say = texts.en;
    const name = 'synthetic-browser-en';
    market.state.features = undefined;
    const view = await post('catalog');
    assert.equal(view.features.agent_plugin?.submit ?? false, false);
    await click('#capability-agent-plugins');
    const share = `document.querySelector('[data-share-agent-plugin=${JSON.stringify(name)}]')`;
    await page.ready(`Boolean(${share})`, 20_000);
    await evaluate(`${share}.click()`);
    const expected = fill(say['share.kind-not-supported-yet'], { kind: say['share.kind.agent-plugin'] });
    await page.ready(`document.querySelector('#share-publish-pane').checkVisibility() &&
      document.querySelector('#share-publish-status').innerText === ${JSON.stringify(expected)}`, 20_000)
      .catch(async (error) => {
        throw new Error(error.message + ' · ' + JSON.stringify(await text('#share-publish-status')));
      });
    assert.equal(await evaluate(`document.querySelector('#share-publish-availability').hidden`), false);
    assert.equal(await text('#share-publish-availability'), say['share.publish-availability']);
  });
});
