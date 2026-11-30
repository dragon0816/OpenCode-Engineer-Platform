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

// Since the owner directive of 2026-11-30 Office steps take any local path: no folder permission, checkbox or second dialog.
test('paired Chromium installs an Office Workflow with local paths without permissions, checkboxes or a second dialog', async t => {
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
              locale === 'en' ? 'Local workbench' : '本機工作台');
            assert.match(await page.evaluate<string>("document.querySelector('#settings-host-grants .settings-help').textContent"),
              locale === 'en' ? /need no permission/ : /不需要另外授權/);
            assert.equal(await page.evaluate("document.querySelector('#host-folder-form, #host-outlook-form') === null"), true);
            const folders = ['workbooks', 'archives'].map(part => join(synthetic, suffix + '-' + part));
            for (const folder of folders) mkdirSync(folder);
            assert.equal(await fits(), true);
            await click('#close-settings');
            await click('#open-capabilities');
            await click('#capability-workflows');
            const id = 'synthetic/permissions-' + suffix + '@1.0.0';
            const fixture = join(root, suffix + '.json');
            const fixed = (value: unknown) => ({ source: 'fixed', value });
            writeFileSync(fixture, JSON.stringify({
              metadata: { identity: id }, description: 'Preview access to synthetic legacy workbooks.',
              steps: folders.map(folder => ({ capability: officeTargets.excelRead,
                inputs: { request: fixed({ path: join(folder, 'sample.xls'), sheet: 'Input', range: 'A1' }) } })),
            }));
            await putBrowserFile(page, '#workflow-file', fixture);
            const selector = '[data-feature-focus="workflow-' + id + '"]';
            await page.ready('Boolean(document.querySelector(' + JSON.stringify(selector) + '))');
            await click(selector);
            const approve = '[data-workflow-action=approve]:not([hidden])';
            // Mark this Workflow's panel: earlier runs of the loop may have left other panels in the page.
            const visible = 'Array.from(document.querySelectorAll(".workflow-preview")).find(body => !body.dataset.testPanel && ' +
              'body.querySelector("[data-workflow-action=check]")?.checkVisibility())';
            await page.ready('Boolean(' + visible + ')');
            await page.evaluate(visible + '.dataset.testPanel = ' + JSON.stringify(suffix));
            const panel = '.workflow-preview[data-test-panel="' + suffix + '"] ';
            await page.ready('Boolean(document.querySelector(' + JSON.stringify(panel + '[data-workflow-action=check]') + '))');
            assert.equal(await page.evaluate('document.querySelectorAll("[data-workflow-host-grant]").length'), 0);
            await click(panel + '[data-workflow-action=check]');
            await page.ready('Boolean(document.querySelector(' + JSON.stringify(panel + '[data-workflow-action=preview].button-primary:not(:disabled)') + '))');
            await click(panel + '[data-workflow-action=preview]');
            const result = panel + '[data-workflow-result]';
            // Use the existing Workflow browser gate's preview allowance for AppContainer teardown.
            await page.ready('["succeeded","failed","cancelled","timed-out","interrupted"].includes(document.querySelector(' +
              JSON.stringify(result) + ')?.dataset.workflowResult)', 40_000);
            assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(result) + ').dataset.workflowResult'), 'succeeded');
            assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(panel + approve) + ').disabled'), false);
            assert.equal(await fits(), true);
            // Approving is one click: a confirm dialog would fail this test.
            await page.evaluate('window.confirm = () => { throw new Error("Unexpected confirmation dialog"); }');
            await click(panel + approve);
            await page.ready('document.querySelector(' + JSON.stringify(panel + '[data-workflow-action=run]') + ')?.checkVisibility()');
          });
        }
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
