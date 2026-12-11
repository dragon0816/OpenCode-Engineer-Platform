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
import { FakeTeamsDriver } from '../fixtures/teams/fake-driver.ts';

// The Teams card under 設定 → 本機工作台 (owner decision 2026-12-11): the 「讀取 Teams」 switch starts on (like Outlook read),
// is saved and kept after a reload; 「登入 Teams」 opens the sign-in window and the card says it is open. Screenshots (zh-TW,
// 1440 px) are written when OEP_TEAMS_SCREENSHOTS names a folder.
test('the Teams switch starts on, saves and survives a reload, and the sign-in button opens the window, in zh-TW and en', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'teams-settings-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const alias = 'synthetic-teams-settings';
  const shots = process.env.OEP_TEAMS_SCREENSHOTS;
  const driver = new FakeTeamsDriver();
  const runtime = await startRuntime(root, {
    url: 'http://example.invalid/v1', alias, key: randomUUID(), isolatedJob: true,
    fetch: async target => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    },
  }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined, { teams: { driver } });
    try {
      const page = await chromium(join(root, 'chromium'));
      const run = (script: string) => page.evaluate(`(() => { ${script} })()`);
      const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click();`);
      // A real mouse click: the sign-in button only answers trusted clicks.
      const press = async (selector: string) => {
        const point = await page.evaluate<{ x: number; y: number }>(`(() => {
          const target = document.querySelector(${JSON.stringify(selector)});
          target.scrollIntoView({ block: 'center' });
          const { left, top, width, height } = target.getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        })()`);
        for (const type of ['mousePressed', 'mouseReleased']) {
          await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
        }
      };
      const view = () => page.evaluate<Record<string, any>>(`(async () => {
        const { request } = await import('/api.js');
        return request('/api/settings/teams');
      })()`);
      const openSection = async () => {
        await page.ready("(document.querySelector('#settings-view').hidden && document.querySelector('#open-settings').click(), " +
          "!document.querySelector('#settings-view').hidden)");
        await click('[data-section=host-grants]');
        await page.ready("document.querySelector('#teams-modes').checkVisibility() && document.querySelector('#teams-modes').dataset.loaded === 'true'");
      };
      try {
        await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
        await page.command('Page.navigate', { url: app.pairURL() });
        // 「已連線」 appears once the page has its pairing token. Settings opened before that send their requests without the
        // token and show 「無法驗證這次操作」 (#open-capabilities is never disabled, so it is no readiness signal).
        await page.ready("location.hash === '' && /^(?:已連線|Connected)$/.test(document.querySelector('#connection').textContent.trim())");
        assert.deepEqual((await view()).teams, { read: true });
        for (const locale of ['zh-TW', 'en'] as const) {
          await selectLocale(page, locale);
          await openSection();
          assert.equal(await page.evaluate("document.querySelector('[data-teams-mode=read]').checked"), true);
          const labels = await page.evaluate<string[]>("[...document.querySelectorAll('#teams-modes legend, #teams-modes label, #teams-sign-in')].map(node => node.textContent.trim())");
          assert.deepEqual(labels, locale === 'zh-TW' ? ['Microsoft Teams（唯讀）', '讀取 Teams', '登入 Teams'] : ['Microsoft Teams (read-only)', 'Read Teams', 'Sign in to Teams']);
          assert.equal(await page.evaluate<string>("document.querySelector('#teams-sign-in-state').textContent"),
            locale === 'zh-TW' ? '尚未確認 Teams 登入狀態，下次智能體讀取 Teams 時會確認。' : 'Teams sign-in not checked yet. It is checked the next time an assistant reads Teams.');
          assertLanguage(await page.evaluate<string>("document.querySelector('#teams-modes').textContent"), locale, '#settings-host-grants #teams-modes');
          assert.equal(await page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
          if (shots && locale === 'zh-TW') {
            await run("document.querySelector('#teams-modes').scrollIntoView({ block: 'center' });");
            mkdirSync(shots, { recursive: true });
            const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
            writeFileSync(join(shots, 'teams-settings-zh-TW-1440.png'), Buffer.from(data, 'base64'));
          }
          await click('[data-teams-mode=read]');
          const saved = locale === 'zh-TW' ? '已儲存' : 'Saved';
          await page.ready(`document.querySelector('#teams-status').textContent === ${JSON.stringify(saved)}`);
          assert.deepEqual((await view()).teams, { read: false });
          assert.deepEqual((await view()).signIn.state, 'unknown');
          await run('window.oepBeforeReload = true; location.reload();');
          await page.ready("!window.oepBeforeReload && location.hash === '' && /^(?:已連線|Connected)$/.test(document.querySelector('#connection').textContent.trim())");
          await openSection();
          assert.equal(await page.evaluate("document.querySelector('[data-teams-mode=read]').checked"), false);
          await click('[data-teams-mode=read]');
          await page.ready(`document.querySelector('#teams-status').textContent === ${JSON.stringify(saved)}`);
          assert.deepEqual((await view()).teams, { read: true });
          await click('#close-settings');
        }
        // 「登入 Teams」 asks the driver to open its window, and the card says the window is open.
        await openSection();
        await press('#teams-sign-in');
        await page.ready("document.querySelector('#teams-sign-in').disabled === true && document.querySelector('#teams-sign-in-state').textContent.includes('sign-in window is open')");
        assert.deepEqual(driver.calls, ['sign-in']);
        assert.equal((await view()).signIn.signInOpen, true);
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
