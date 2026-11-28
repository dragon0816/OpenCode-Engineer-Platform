import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { PluginEvent } from '../../apps/adapter/src/plugins/package.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const ownerEvent: PluginEvent = { type: sampleID + '.ready', description: { en: 'Synthetic ready', 'zh-TW': '合成就緒' },
  importance: 'normal', handler: { kind: 'owner' } };
const importantEvent: PluginEvent = { type: sampleID + '.failure', description: { en: 'Synthetic alert', 'zh-TW': '合成警示' },
  importance: 'important', handler: { kind: 'owner' } };
const version = '0.8.0';

function postEvent(root: string, event: PluginEvent) {
  const store = new WebStore(join(root, 'web.sqlite'));
  try { return store.pluginEvents().post(sampleID, event, '{"text":"Synthetic document body"}', Date.now()); }
  finally { store.close(); }
}

test('new items show badges and a top bar list that clear when opened, in zh-TW and en', async () => {
  const root = dataDirectory();
  {
    const store = new WebStore(join(root, 'web.sqlite'));
    try {
      const registry = store.pluginRegistry(root, version);
      const preview = registry.preview(samplePlugin({ events: [ownerEvent, importantEvent] }), 'synthetic owner');
      registry.install(preview.token, true, false, 'synthetic owner');
    } finally { store.close(); }
  }
  postEvent(root, ownerEvent);
  postEvent(root, importantEvent);
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-main', aliases: ['synthetic-main'], builtInAliases: ['synthetic-main'],
    redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime;
  const server = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { version });
  try {
    const api = await webAPI(server.pairURL());
    const { version: releaseVersion } = await (await api.get('/api/settings/about')).json();
    const displayedVersion = 'v' + releaseVersion.replace(/-preview$/, '');
    const summary = await (await api.get('/api/attention')).json();
    assert.equal(summary.total, 2);
    assert.equal(summary.plugins[sampleID].important, 1);
    assert.ok(!JSON.stringify(summary).includes('Synthetic document body'));
    assert.equal((await api.post('/api/attention/seen', { scope: 'plugin:../../etc' })).status, 400);
    const page = await chromium(join(root, 'chromium'));
    try {
      const text = (selector: string) => page.evaluate<string | null>(
        `document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
      const attribute = (selector: string, name: string) => page.evaluate<string | null>(
        `document.querySelector(${JSON.stringify(selector)})?.getAttribute(${JSON.stringify(name)}) ?? null`);
      async function assertIdentityLayout(width: number) {
        const { versionRect, toggle, top } = await page.evaluate<{ versionRect: DOMRect; toggle: DOMRect; top: DOMRect }>(`(() => ({
          versionRect: document.querySelector('.top-identity > #top-version').getBoundingClientRect().toJSON(),
          toggle: document.querySelector('#attention-toggle').getBoundingClientRect().toJSON(),
          top: document.querySelector('header.top').getBoundingClientRect().toJSON(),
        }))()`);
        assert.equal(await text('#top-version'), displayedVersion);
        assert.ok(versionRect.width > 0 && versionRect.height > 0 && versionRect.left >= 0 &&
          versionRect.top >= top.top && versionRect.bottom <= top.bottom &&
          versionRect.right <= toggle.left && toggle.right <= width, JSON.stringify({ versionRect, toggle, top }));
      }
      const refresh = () => page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
      const pluginBadge = `#plugin-navigation [data-plugin-id="${sampleID}"] .attention-badge`;
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await page.command('Page.navigate', { url: server.pairURL() });
      await page.ready("document.querySelector('#attention-toggle .attention-count')?.hidden === false");
      await selectLocale(page, 'zh-TW');
      await page.ready("document.querySelector('#top-version')?.hidden === false");

      await assertIdentityLayout(1440);

      // The indicator sits in the top bar identity block, next to the connection status.
      assert.equal(await page.evaluate("document.querySelector('#attention').parentElement.className"), 'top-identity');
      assert.equal(await text('#attention-toggle .attention-count'), '2');
      assert.equal(await attribute('#attention-toggle', 'aria-label'), '新訊息，2 則未讀');
      assert.equal(await attribute('#attention-toggle', 'aria-expanded'), 'false');
      assert.ok(await page.evaluate("document.querySelector('#attention-toggle').hasAttribute('data-important')"));
      await page.ready(`document.querySelector(${JSON.stringify(pluginBadge)})`);
      assert.equal(await text(pluginBadge + ' [aria-hidden]'), '2');
      assert.equal(await text(pluginBadge + ' .attention-hidden'), '2 項新項目，含重要項目');
      assert.ok(await page.evaluate(`document.querySelector(${JSON.stringify(pluginBadge)}).hasAttribute('data-important')`));
      assert.equal(await text('#rail-plugins > summary .attention-badge [aria-hidden]'), '2');
      assert.equal(await attribute('#attention-live', 'aria-live'), 'polite');

      // The list opens from the keyboard-reachable button, moves focus to its heading and closes with Escape.
      await page.evaluate("document.querySelector('#attention-toggle').click()");
      assert.equal(await attribute('#attention-toggle', 'aria-expanded'), 'true');
      assert.equal(await page.evaluate("document.activeElement.id"), 'attention-panel-title');
      assert.equal(await page.evaluate("document.querySelectorAll('#attention-panel li').length"), 2);
      const items = await page.evaluate<string[]>("Array.from(document.querySelectorAll('#attention-panel li .attention-text'), node => node.textContent)");
      assert.ok(items.some(item => /合成外掛|oep\.synthetic|Synthetic/.test(item) && item.includes('重要訊息：合成警示')), items.join(' | '));
      assert.ok(items.some(item => item.endsWith('：合成就緒')), items.join(' | '));
      await page.evaluate("document.querySelector('#attention').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
      assert.equal(await page.evaluate("document.querySelector('#attention-panel').hidden"), true);
      assert.equal(await page.evaluate("document.activeElement.id"), 'attention-toggle');

      // Opening an item opens the plugin mailbox and clears the badges, while the events remain listed.
      await page.evaluate("document.querySelector('#attention-toggle').click()");
      await page.evaluate("document.querySelector('#attention-panel li[data-important] button').click()");
      await page.ready("!document.querySelector('#plugin-page-view').hidden && document.querySelector('[data-plugin-mailbox] li')");
      await page.ready("document.querySelector('#attention-toggle .attention-count').hidden");
      await page.ready(`!document.querySelector(${JSON.stringify(pluginBadge)})`);
      assert.equal(await attribute('#attention-toggle', 'aria-label'), '新訊息，沒有未讀項目');
      assert.equal(await page.evaluate("document.querySelector('[data-plugin-mailbox]').dataset.pluginMailbox"), sampleID);
      const cleared = await (await api.get('/api/attention')).json();
      assert.deepEqual([cleared.total, cleared.plugins[sampleID].count], [0, 2]);

      // A new important event appears without a reload and is announced.
      postEvent(root, importantEvent);
      await refresh();
      await page.ready("document.querySelector('#attention-toggle .attention-count').textContent === '1'");
      assert.equal(await text('#attention-live'), '有 1 則新訊息，其中 1 則重要');
      await page.ready(`document.querySelector(${JSON.stringify(pluginBadge)})`);

      // English uses the same counts.
      await selectLocale(page, 'en');
      assert.equal(await attribute('#attention-toggle', 'aria-label'), 'New items, 1 unread');
      assert.equal(await text(pluginBadge + ' .attention-hidden'), '1 new, including important items');
      assert.equal(await text('#attention-toggle .attention-label'), 'New items');
      await page.evaluate("document.querySelector('#attention-toggle').click()");
      assert.equal(await text('#attention-panel-title'), 'New items');
      assert.ok((await text('#attention-panel li[data-unseen] .attention-flags'))?.includes('New'));
      await page.evaluate("document.querySelector('#attention-toggle').click()");

      // Opening the plugin from the navigation clears its badge too.
      await page.evaluate(`document.querySelector('#plugin-navigation [data-plugin-id="${sampleID}"]').click()`);
      await page.ready(`!document.querySelector(${JSON.stringify(pluginBadge)}) && document.querySelector('#attention-toggle .attention-count').hidden`);

      // Settings → Appearance → Notifications turns badges off and keeps the indicator itself.
      postEvent(root, ownerEvent);
      await refresh();
      await page.ready(`document.querySelector(${JSON.stringify(pluginBadge)})`);
      assert.equal(await text('#attention-settings h3'), 'Notifications');
      assert.equal(await page.evaluate("document.querySelector('#attention-settings').parentElement.id"), 'settings-appearance');
      await page.evaluate("document.querySelector('#attention-settings [name=badges]').click()");
      await page.ready("document.querySelector('#attention-settings [role=status]').textContent === 'Notification settings saved.'");
      await page.ready(`!document.querySelector(${JSON.stringify(pluginBadge)}) && document.querySelector('#attention-toggle .attention-count').hidden`);
      assert.equal(await attribute('#attention-toggle', 'aria-label'), 'New items, 1 unread');
      assert.deepEqual((await (await api.get('/api/attention')).json()).settings, { badges: false, desktop: true });
      await page.evaluate("document.querySelector('#attention-settings [name=badges]').click()");
      await page.ready(`document.querySelector(${JSON.stringify(pluginBadge)})`);
      await selectLocale(page, 'zh-TW');
      assert.equal(await text('#attention-settings [role=status]'), '通知設定已儲存。');

      // At phone width the indicator stays in the top bar and its list fits the screen.
      await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
      await page.ready('innerWidth === 390');
      await assertIdentityLayout(390);
      await page.evaluate("document.querySelector('#attention-toggle').click()");
      const layout = await page.evaluate<{ toggle: DOMRect; top: DOMRect; panel: DOMRect; scroll: number; width: number; label: string }>(`(() => ({
        toggle: document.querySelector('#attention-toggle').getBoundingClientRect().toJSON(),
        top: document.querySelector('header.top').getBoundingClientRect().toJSON(),
        panel: document.querySelector('#attention-panel').getBoundingClientRect().toJSON(),
        scroll: document.documentElement.scrollWidth,
        width: document.documentElement.clientWidth,
        label: getComputedStyle(document.querySelector('#attention-toggle .attention-label')).display,
      }))()`);
      assert.ok(layout.toggle.left >= 0 && layout.toggle.right <= 390 && layout.toggle.top >= layout.top.top &&
        layout.toggle.bottom <= layout.top.bottom, JSON.stringify(layout));
      assert.ok(layout.panel.top >= layout.toggle.bottom, JSON.stringify(layout));
      assert.ok(layout.toggle.width >= 40 && layout.toggle.height >= 40, JSON.stringify(layout.toggle));
      assert.ok(layout.panel.left >= 0 && layout.panel.right <= 390, JSON.stringify(layout.panel));
      // No horizontal scrolling: the page is exactly as wide as the visible area.
      assert.equal(layout.scroll, layout.width);
      assert.equal(layout.label, 'none');
    } finally { await page.close(); }
  } finally { await server.close(); }
});
