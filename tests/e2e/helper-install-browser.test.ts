import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { cursorVersion, helperSettings, installedBy, installerSecret, success, withHelperInstaller } from './helper-install-fixture.ts';

const installer = (provider: string) => `[data-external-installer="${provider}"]`;
const toggle = (provider: string) => `#provider-${provider}-enabled`;
const providers = ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'];

for (const locale of ['zh-TW', 'en'] as const) {
  test(`Chromium checks helpers when the provider list opens and installs a missing helper when it is turned on in ${locale}`, { timeout: 120_000 }, async () => {
    const finish = Promise.withResolvers<void>();
    const chinese = locale === 'zh-TW';
    await withHelperInstaller({ run: async ({ args }) => {
      const provider = installedBy(args);
      if (provider === 'claude_code') {
        return { ...success, exit: 1, stdout: '', stderr: `Invoke-RestMethod : The remote name could not be resolved: 'claude.ai'\n${installerSecret}` };
      }
      if (provider === 'codex_cli') await finish.promise;
      return success;
    } }, async ({ calls, checks, root, pairURL }) => {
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
      const missing = chinese ? '找不到命令列程式' : 'CLI not found';
      try {
        await page.command('Page.navigate', { url: pairURL() });
        await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''");
        await selectLocale(page, locale, '#menu-locale');
        // Opening the provider list checks every helper by itself; nothing shows as unchecked and every switch is usable.
        await click('#open-settings');
        await click('#settings-nav [data-section="model"]');
        await page.ready(`${JSON.stringify(providers)}.every(provider => document.getElementById('provider-' + provider)?.textContent
          .includes(${JSON.stringify(missing)}))`);
        for (const provider of providers) assert.ok((checks as string[]).includes(provider), provider);
        assert.equal(await page.evaluate(`document.getElementById('provider-list').textContent.includes(${JSON.stringify(chinese ? '尚未檢查' : 'unchecked')})`), false);
        assert.equal(await page.evaluate(`${JSON.stringify(providers)}.some(provider => document.querySelector('#provider-' + provider + '-enabled').disabled)`), false);
        assert.equal(calls.length, 0);

        // OEP cannot install Antigravity: turning it on says so and points to the guide instead of promising an install.
        const manual = chinese ? 'OEP 無法自動安裝它' : 'OEP can’t install it for you';
        await click(toggle('antigravity_cli'));
        await page.ready(`document.getElementById('external-helper-settings-status')?.textContent.includes(${JSON.stringify(manual)})`);
        assert.equal(await page.evaluate(`Boolean(${query(installer('antigravity_cli'))})`), false);
        assert.equal(await page.evaluate(`${query(toggle('antigravity_cli'))}.checked`), false);
        assert.equal(calls.length, 0);

        if (chinese) {
          // Codex is missing: turning it on installs it, enables it and continues with sign-in.
          await click(toggle('codex_cli'));
          await page.ready(`${query(installer('codex_cli'))}?.open`);
          assert.equal(await label(installer('codex_cli') + ' h2'), '為目前的使用者安裝 Codex');
          await page.ready(`${query(installer('codex_cli') + ' [role="status"]')}.textContent.includes('Codex 安裝程式正在執行')`);
          assert.equal(calls.length, 1);
          assert.match(calls[0].args.join(' '), /install-codex\.ps1/);
          finish.resolve();
          await page.ready(`!${query(installer('codex_cli'))} && ${query('dialog.external-dialog[open] button[type="submit"]')}?.disabled === false`);
          assert.equal(await label('dialog.external-dialog[open] button[type="submit"]'), '使用 ChatGPT 帳號登入');
          await page.evaluate(`Array.from(${query('dialog.external-dialog[open]')}.querySelectorAll('button')).find(button => button.textContent === '關閉').click()`);
          await page.ready(`!${query('dialog.external-dialog[open]')} && ${query(toggle('codex_cli'))}?.checked`);
          await page.ready(`document.getElementById('provider-codex_cli').textContent.includes('1.2.3')`);
          const settings = await page.evaluate<{ provider: string; enabled: boolean }[]>(`fetch(${JSON.stringify(helperSettings)}).then(r => r.json())`);
          assert.equal(settings.find(({ provider }) => provider === 'codex_cli')?.enabled, true);

          // Doctor offers the same installation for a missing helper, and it starts right away.
          await click('#settings-nav [data-section="about"]');
          await click('#open-doctor');
          await page.ready(`${query('#doctor-panel')}?.open`);
          await click('[data-doctor-area="helpers"] > summary');
          await click('[data-doctor-area="helpers"] details > summary');
          await click('[data-doctor-install="cursor_agent"]');
          await page.ready(`${query(installer('cursor_agent'))}?.open && ${query(installer('cursor_agent'))}.textContent.includes(${JSON.stringify(cursorVersion)}) &&
            Array.from(${query(installer('cursor_agent'))}.querySelectorAll('button')).some(button => button.textContent === '關閉')`);
          assert.equal(calls.length, 2);
          await action(installer('cursor_agent'), '關閉');
          await page.ready(`!${query(installer('cursor_agent'))}`);
        } else {
          // Claude Code cannot be downloaded: the dialog says why, links the manual guide and leaves the helper off.
          await click(toggle('claude_code'));
          await page.ready(`${query(installer('claude_code') + ' pre')}?.textContent.includes('could not be resolved')`);
          assert.match(await label(installer('claude_code') + ' [role="status"]'), /^Couldn’t install Claude Code: the download site can’t be reached\./);
          assert.equal(await label(installer('claude_code') + ' pre'), "Invoke-RestMethod : The remote name could not be resolved: 'claude.ai'\n[redacted]");
          assert.equal(await label(installer('claude_code') + ' [data-install-guide]'), 'Claude Code installation guide');
          assert.equal(await page.evaluate(`${query(installer('claude_code') + ' [data-install-guide]')}.checkVisibility()`), true);
          assert.equal(await page.evaluate(`${query(installer('claude_code') + ' [data-install-guide]')}.href`),
            'https://docs.anthropic.com/en/docs/claude-code/setup');
          assert.equal(calls.length, 1);
          // The install button stays for another try.
          await action(installer('claude_code'), 'Try again');
          for (const deadline = Date.now() + 20_000; calls.length < 2;) {
            assert.ok(Date.now() < deadline, 'second installation attempt');
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          await page.ready(`${query(installer('claude_code') + ' [role="status"]')}.textContent.startsWith('Couldn’t install Claude Code:')`);
          await action(installer('claude_code'), 'Close');
          await page.ready(`!${query(installer('claude_code'))} && ${query(toggle('claude_code'))}?.checked === false`);

          // Gemini still needs the user's Node.js.
          await click('#provider-gemini_cli-install');
          await page.ready(`${query(installer('gemini_cli') + ' a')}?.checkVisibility()`);
          assert.equal(await label(installer('gemini_cli') + ' a'), 'Download Node.js');
          assert.match(await label(installer('gemini_cli') + ' [role="status"]'), /requires Node\.js/);
        }
      } finally {
        finish.resolve();
        await page.close();
      }
    });
  });
}
