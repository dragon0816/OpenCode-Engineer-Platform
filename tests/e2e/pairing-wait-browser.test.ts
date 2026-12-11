import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

// Owner-approved 2026-12-11: Settings → 本機工作台 opened right after a reload, before the page has its pairing token, used
// to send host-grants without X-OEP-CSRF and show 「無法驗證這次操作」 for good. Requests that need the token now wait for
// pairing. The page's bootstrap is held in the browser so the section is certainly opened before 「已連線」.
const holdBootstrap = `(() => {
  const release = Promise.withResolvers();
  window.oepReleaseBootstrap = release.resolve;
  window.oepTokenRequests = [];
  const original = window.fetch;
  window.fetch = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
    if (path === '/api/bootstrap') await release.promise;
    if (path === '/api/settings/host-grants') window.oepTokenRequests.push(Boolean(init.headers?.['X-OEP-CSRF']));
    return original(input, init);
  };
})()`;

test('Settings → 本機工作台 opened before pairing finishes waits for the token instead of failing', { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'pairing-wait-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const alias = 'synthetic-pairing-wait';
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
      const connected = "/^(?:已連線|Connected)$/.test(document.querySelector('#connection').textContent.trim())";
      try {
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready(`location.hash === '' && ${connected}`);
        await page.evaluate("localStorage.setItem('oep.locale', 'zh-TW')");
        await page.command('Page.enable');
        await page.command('Page.addScriptToEvaluateOnNewDocument', { source: holdBootstrap });
        await page.evaluate('window.oepBeforeReload = true; location.reload();');
        await page.ready("!window.oepBeforeReload && typeof window.oepReleaseBootstrap === 'function'");
        // Open 設定 → 本機工作台 while bootstrap is still held: the page is paired by cookie but has no token yet.
        await page.ready("(document.querySelector('#settings-view').hidden && document.querySelector('#open-settings').click(), " +
          "!document.querySelector('#settings-view').hidden)");
        await page.evaluate("document.querySelector('[data-section=host-grants]').click()");
        await page.ready("document.querySelector('#settings-host-grants').checkVisibility()");
        // Give an unguarded request time to come back with pairing-expired before pairing is allowed to finish.
        await new Promise(resolve => setTimeout(resolve, 2_000));
        assert.equal(await page.evaluate<boolean>(connected), false, 'the section must be opened before 已連線');
        assert.equal(await page.evaluate<string>("document.querySelector('#host-grant-status').textContent"), '');
        await page.evaluate('window.oepReleaseBootstrap()');
        await page.ready(connected);
        await page.ready("document.querySelector('#outlook-modes').dataset.loaded === 'true' && " +
          "[...document.querySelectorAll('[data-outlook-mode]')].every(input => !input.disabled && input.checked)");
        const status = await page.evaluate<string>("document.querySelector('#host-grant-status').textContent");
        assert.doesNotMatch(status, /無法驗證這次操作|Couldn’t verify this request/);
        assert.deepEqual(await page.evaluate<boolean[]>('window.oepTokenRequests'), [true], 'host-grants is sent once, with its token');
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
