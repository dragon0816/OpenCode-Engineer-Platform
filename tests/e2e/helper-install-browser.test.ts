import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { cursorVersion, helperSettings, installerSecret, success, withHelperInstaller } from './helper-install-fixture.ts';

const cursor = '[data-external-installer="cursor_agent"]';
const gemini = '[data-external-installer="gemini_cli"]';
const cursorToggle = '#provider-cursor_agent-enabled';

for (const locale of ['zh-TW', 'en'] as const) {
  test(`Chromium opens the helper installer from Settings and Doctor in ${locale}`, { timeout: 90_000 }, async () => {
    const finish = Promise.withResolvers<void>();
    const chinese = locale === 'zh-TW';
    await withHelperInstaller({ run: async () => {
      await finish.promise;
      return chinese ? success : { ...success, exit: 1, stdout: '', stderr: `${installerSecret}\nSynthetic Cursor download failed.` };
    } }, async ({ calls, root, pairURL }) => {
      const page = await chromium(join(root, 'c'));
      const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
      const click = async (selector: string) => {
        const target = query(selector);
        await page.ready(`${target}?.checkVisibility() && !${target}.disabled`);
        await page.evaluate(`${target}.click()`);
      };
      const label = async (selector: string) => (await page.evaluate<string>(`${query(selector)}.textContent`)).trim();
      const action = (dialog: string, name: string) => page.evaluate(`Array.from(${query(dialog)}.querySelectorAll('button'))
        .find(button => !button.hidden && !button.disabled && button.textContent === ${JSON.stringify(name)}).click()`);
      const cancelText = chinese ? '取消' : 'Cancel';
      const installText = chinese ? '安裝' : 'Install';
      const prompt = chinese ? '電腦上還沒有 Cursor Agent，要現在安裝嗎？' : 'Cursor Agent isn’t installed on this computer. Install it now?';
      try {
        await page.command('Page.navigate', { url: pairURL() });
        await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''");
        await selectLocale(page, locale, '#menu-locale');
        await click('#open-settings');
        await click('#settings-nav [data-section="model"]');
        const configure = (provider: string) => page.evaluate(`(async () => {
          const { csrf } = await (await fetch('/api/bootstrap')).json();
          const url = ${JSON.stringify(helperSettings)};
          const settings = await (await fetch(url)).json();
          const { revision } = settings.find(item => item.provider === ${JSON.stringify(provider)});
          const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf },
            body: JSON.stringify({ provider: ${JSON.stringify(provider)}, revision, enabled: false }) });
          return response.status;
        })()`);
        assert.equal(await configure('cursor_agent'), 200);
        await click('#recheck-providers');
        await page.ready(`${query('#provider-cursor_agent-install')}?.checkVisibility()`);
        assert.equal(await label('#provider-cursor_agent-install'), installText);

        await click(cursorToggle);
        await page.ready(`${query(cursor)}?.open`);
        assert.equal(await label(cursor + ' h2'), prompt);
        assert.deepEqual(await page.evaluate(`${query(cursor)}.querySelector('h2').id === ${query(cursor)}.getAttribute('aria-labelledby')`), true);
        await action(cursor, cancelText);
        await page.ready(`!${query(cursor)} && ${query(cursorToggle)}?.checked === false`);
        assert.equal(calls.length, 0);

        await click('#settings-nav [data-section="about"]');
        await click('#open-doctor');
        await page.ready(`${query('#doctor-panel')}?.open`);
        await click('[data-doctor-area="helpers"] > summary');
        await click('[data-doctor-area="helpers"] details > summary');
        await click('[data-doctor-install="cursor_agent"]');
        await page.ready(`${query(cursor)}?.open`);
        assert.equal(await label(cursor + ' h2'), prompt);
        assert.equal(calls.length, 0);
        await action(cursor, cancelText);
        await page.ready(`!${query(cursor)}`);
        await page.evaluate(`${query('#doctor-panel')}.close()`);
        await click('#settings-nav [data-section="model"]');

        if (chinese) await click(cursorToggle);
        else await click('#provider-cursor_agent-install');
        await action(cursor, installText);
        await page.ready(`${query(cursor + ' [role="status"]')}.textContent.includes(${JSON.stringify(chinese ? '安裝程式正在執行' : 'installer is running')})`);
        assert.equal(calls.length, 1);
        finish.resolve();
        if (chinese) {
          await page.ready(`${query(cursor)}.textContent.includes(${JSON.stringify(cursorVersion)}) && ${query(cursorToggle)}?.checked`);
          await action(cursor, '管理登入');
          await page.ready(`${query('dialog.external-dialog[open] button[type="submit"]')}?.disabled === false`);
          assert.equal(await label('dialog.external-dialog[open] button[type="submit"]'), '使用 Cursor 訂閱登入');
        } else {
          await page.ready(`${query(cursor + ' pre')}.textContent.includes('Synthetic Cursor download failed.')`);
          assert.equal(await label(cursor + ' pre'), '[redacted]\nSynthetic Cursor download failed.');
          assert.equal(await label(cursor + ' [role="status"]'), 'Couldn’t install Cursor Agent.');
          await action(cursor, 'Close');
          await click('#provider-gemini_cli-install');
          await action(gemini, installText);
          await page.ready(`${query(gemini + ' a')}?.checkVisibility()`);
          assert.equal(await label(gemini + ' a'), 'Download Node.js');
          assert.equal(await page.evaluate(`${query(gemini + ' a')}.href`), 'https://nodejs.org/en/download');
          assert.match(await label(gemini + ' [role="status"]'), /requires Node\.js/);
          assert.equal(calls.length, 1);
        }
      } finally {
        finish.resolve();
        await page.close();
      }
    });
  });
}
