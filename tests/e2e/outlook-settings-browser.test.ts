import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { assertLanguage, selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';

// The three Outlook switches under 設定 → 本機工作台 (owner decision 2026-12-10): on by default, saved per switch and
// kept after a reload. Screenshots (zh-TW, 1440 px) are written when OEP_OUTLOOK_SCREENSHOTS names a folder.
test('Outlook switches in Settings start on, save per switch and survive a reload, in zh-TW and en', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'outlook-settings-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const alias = 'synthetic-outlook-settings';
  const shots = process.env.OEP_OUTLOOK_SCREENSHOTS;
  const runtime = await startRuntime(root, {
    url: 'http://example.invalid/v1', alias, key: randomUUID(), isolatedJob: true,
    fetch: async target => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    },
  }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false);
    try {
      const page = await chromium(join(root, 'chromium'));
      const run = (script: string) => page.evaluate(`(() => { ${script} })()`);
      const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click();`);
      const modes = () => page.evaluate<Record<string, boolean>>(`(async () => {
        const { request } = await import('/api.js');
        return (await request('/api/settings/outlook')).outlook;
      })()`);
      const switches = () => page.evaluate<Record<string, boolean>>(
        "Object.fromEntries([...document.querySelectorAll('[data-outlook-mode]')].map(input => [input.dataset.outlookMode, input.checked]))");
      const openSection = async () => {
        // Right after a reload the entry ignores clicks until the page has finished starting: click until it opens.
        await page.ready("(document.querySelector('#settings-view').hidden && document.querySelector('#open-settings').click(), " +
          "!document.querySelector('#settings-view').hidden)");
        await click('[data-section=host-grants]');
        await page.ready("document.querySelector('#outlook-modes').checkVisibility() && " +
          "[...document.querySelectorAll('[data-outlook-mode]')].every(input => !input.disabled)");
      };
      try {
        await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
        await page.command('Page.navigate', { url: app.pairURL() });
        // 「已連線」 appears once the page has its pairing token. Settings opened before that send their requests without the
        // token and show 「無法驗證這次操作」 (#open-capabilities is never disabled, so it is no readiness signal).
        await page.ready("location.hash === '' && /^(?:已連線|Connected)$/.test(document.querySelector('#connection').textContent.trim())");
        assert.deepEqual(await modes(), { read: true, calendar: true, send: true });
        for (const locale of ['zh-TW', 'en'] as const) {
          await selectLocale(page, locale);
          await openSection();
          await page.ready("[...document.querySelectorAll('[data-outlook-mode]')].every(input => input.checked)");
          assert.deepEqual(await switches(), { read: true, calendar: true, send: true });
          const labels = await page.evaluate<string[]>("[...document.querySelectorAll('#outlook-modes legend, #outlook-modes label')].map(node => node.textContent.trim())");
          assert.deepEqual(labels, locale === 'zh-TW'
            ? ['Outlook 郵件與行事曆', '搜尋與閱讀郵件、儲存回覆草稿', '讀取行事曆', '寄送郵件']
            : ['Outlook mail and calendar', 'Search and read mail, save reply drafts', 'Read the calendar', 'Send mail']);
          assertLanguage(await page.evaluate<string>("document.querySelector('#outlook-modes').textContent"), locale, '#settings-host-grants #outlook-modes');
          assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
          if (shots && locale === 'zh-TW') {
            await run("document.querySelector('#outlook-modes').scrollIntoView({ block: 'center' });");
            mkdirSync(shots, { recursive: true });
            const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
            writeFileSync(join(shots, 'outlook-settings-zh-TW-1440.png'), Buffer.from(data, 'base64'));
          }
          // Turning send off saves only that switch and says so.
          await click('[data-outlook-mode=send]');
          const saved = locale === 'zh-TW' ? '已儲存' : 'Saved';
          await page.ready(`document.querySelector('#outlook-status').textContent === ${JSON.stringify(saved)}`);
          assert.deepEqual(await modes(), { read: true, calendar: true, send: false });
          await run('window.oepBeforeReload = true; location.reload();');
          await page.ready("!window.oepBeforeReload && location.hash === '' && /^(?:已連線|Connected)$/.test(document.querySelector('#connection').textContent.trim())");
          await openSection();
          // The switches start unchecked until load() has the saved modes: wait for its marker, not just send === false.
          await page.ready("document.querySelector('#outlook-modes').dataset.loaded === 'true' && " +
            "document.querySelector('[data-outlook-mode=send]').checked === false");
          assert.deepEqual(await switches(), { read: true, calendar: true, send: false });
          if (shots && locale === 'zh-TW') {
            await run("document.querySelector('#outlook-modes').scrollIntoView({ block: 'center' });");
            const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
            writeFileSync(join(shots, 'outlook-settings-send-off-zh-TW-1440.png'), Buffer.from(data, 'base64'));
          }
          await click('[data-outlook-mode=send]');
          await page.ready(`document.querySelector('#outlook-status').textContent === ${JSON.stringify(saved)}`);
          assert.deepEqual(await modes(), { read: true, calendar: true, send: true });
          await click('#close-settings');
        }
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
