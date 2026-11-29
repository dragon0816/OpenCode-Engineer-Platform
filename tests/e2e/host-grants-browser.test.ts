import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { officeTargets } from '../../apps/adapter/src/runs/office-input.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { putBrowserFile } from './capabilities-browser.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';

test('paired Chromium approves folders and checks each required grant before installing a Workflow', async t => {
  const root = mkdtempSync(join(dataDirectory(), 'host-grants-browser-'));
  const synthetic = guardedFixtureDirectory('oep-hg-');
  t.after(() => rmSync(synthetic, { force: true, recursive: true }));
  const alias = 'synthetic-host-grants';
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const runtime = await startRuntime(root, {
    url: 'http://example.invalid/v1', alias, key: randomUUID(), isolatedJob: true,
    fetch: async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      if (String(init?.body).includes('Reply with exactly OEP-READY.')) {
        return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      }
      assert.fail('The host grant workbench does not require a model request');
    },
  }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { colleaguePreview: true });
    try {
      const page = await chromium(join(root, 'chromium'));
      const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
      const realClick = async (selector: string) => {
        const point = await page.evaluate<{ x: number; y: number }>('(() => {const e=document.querySelector(' + JSON.stringify(selector) +
          '); e.scrollIntoView({block:"center"}); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
        await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
      };
      const ready = () => page.ready("location.hash === '' && !document.querySelector('#open-capabilities').disabled");
      const fits = () => page.evaluate<boolean>('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
      try {
        await page.command('Page.navigate', { url: app.pairURL() });
        await ready();
        for (const locale of ['zh-TW', 'en'] as const) for (const width of [390, 1440]) {
          await t.test(locale + ' at ' + width + ' px', async () => {
            const suffix = locale.toLowerCase() + '-' + width;
            await page.command('Emulation.setDeviceMetricsOverride', { width, height: 920, deviceScaleFactor: 1, mobile: false });
            await selectLocale(page, locale);
            await click('#open-settings');
            if (width === 390) {
              await page.evaluate("{ const hostPicker = document.querySelector('#settings-section'); hostPicker.value = 'host-grants'; hostPicker.dispatchEvent(new Event('change', {bubbles: true})); }");
            } else await click('[data-section=host-grants]');
            await page.ready("document.querySelector('#settings-host-grants').checkVisibility()");
            assert.equal(await page.evaluate("document.querySelector('#settings-host-grants-title').textContent"),
              locale === 'en' ? 'Host permissions' : '主機權限');
            const grantIds: string[] = [];
            for (const part of ['workbooks', 'archives']) {
              const folder = join(synthetic, suffix + '-' + part);
              mkdirSync(folder);
              await page.evaluate('document.querySelector("#host-folder-path").value=' + JSON.stringify(folder));
              await realClick('#host-folder-form button');
              await page.ready('Array.from(document.querySelectorAll("[data-host-grant]")).some(e => e.textContent.includes(' + JSON.stringify(folder) + '))');
              grantIds.push(await page.evaluate<string>('Array.from(document.querySelectorAll("[data-host-grant]")).find(e => e.textContent.includes(' +
                JSON.stringify(folder) + ')).dataset.hostGrant'));
            }
            assert.equal(await fits(), true);
            await click('#close-settings');
            await click('#open-capabilities');
            await click('#capability-workflows');
            const id = 'synthetic/permissions-' + suffix + '@1.0.0';
            const fixture = join(root, suffix + '.json');
            const fixed = (value: unknown) => ({ source: 'fixed', value });
            writeFileSync(fixture, JSON.stringify({
              metadata: { identity: id }, description: 'Preview access to synthetic legacy workbooks.',
              steps: grantIds.map(grant => ({ capability: officeTargets.excelRead,
                inputs: { grant: fixed(grant), request: fixed({ path: 'sample.xls', sheet: 'Input', range: 'A1' }) } })),
            }));
            await putBrowserFile(page, '#workflow-file', fixture);
            const selector = '[data-feature-focus="workflow-' + id + '"]';
            await page.ready('Boolean(document.querySelector(' + JSON.stringify(selector) + '))');
            await click(selector);
            const approve = '[data-workflow-action=approve]:not([hidden])';
            await page.ready('document.querySelectorAll("[data-workflow-host-grant]").length >= 2');
            const panel = '.workflow-preview:has([data-workflow-host-grant="' + grantIds[0] + '"]) ';
            const first = '[data-workflow-host-grant="' + grantIds[0] + '"]';
            const second = '[data-workflow-host-grant="' + grantIds[1] + '"]';
            await click(panel + '[data-workflow-action=check]');
            await page.ready('Boolean(document.querySelector(' + JSON.stringify(panel + '[data-workflow-action=preview].button-primary:not(:disabled)') + '))');
            await click(panel + '[data-workflow-action=preview]');
            const result = panel + '[data-workflow-result]';
            // Use the existing Workflow browser gate's preview allowance for AppContainer teardown.
            await page.ready('["succeeded","failed","cancelled","timed-out","interrupted"].includes(document.querySelector(' +
              JSON.stringify(result) + ')?.dataset.workflowResult)', 40_000);
            assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(result) + ').dataset.workflowResult'), 'succeeded');
            assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(panel + approve) + ').disabled'), true);
            await click(first);
            assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(panel + approve) + ').disabled'), true);
            await click(second);
            assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(panel + approve) + ').disabled'), false);
            assert.equal(await fits(), true);
            await page.evaluate('window.confirm = () => true');
            await click(panel + approve);
            await page.ready('document.querySelector(' + JSON.stringify(panel + '[data-workflow-action=run]') + ')?.checkVisibility()');
          });
        }
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
