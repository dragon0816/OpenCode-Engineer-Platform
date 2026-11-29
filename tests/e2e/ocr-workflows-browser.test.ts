// Chromium: the questionnaire sample Workflow on a synthetic image, with the low-confidence field confirmed in the
// generated checkpoint form, in zh-TW and en; and the website allowlist shown in the install review (B1-B, D6).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ocrLanguages } from '../../apps/adapter/src/bi/windows-ocr.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { questionnaireWorkflow } from '../../apps/adapter/src/runs/sample-workflows.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { questionnaireImages } from '../fixtures/ocr/questionnaire.ts';
import { putBrowserFile } from './capabilities-browser.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';

const alias = 'synthetic-ocr-workflows';
const reply = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const catalogs = Object.fromEntries(await Promise.all(['zh-TW', 'en'].map(async locale =>
  [locale, (await import(new URL('../../apps/web/src/i18n/' + locale + '.js', import.meta.url).href)).default as Record<string, string>])));

test('Chromium runs the questionnaire sample and confirms a low-confidence field in zh-TW and en; the review shows website allowlists',
  { timeout: 300_000 }, async t => {
    if (!(await ocrLanguages(AbortSignal.timeout(30_000))).includes('en-US')) return t.skip('Windows.Media.Ocr en-US recognition language is unavailable');
    const root = mkdtempSync(join(dataDirectory(), 'ocr-workflows-'));
    const profile = join(root, 'profile');
    mkdirSync(profile);
    const images = mkdtempSync(join(root, 'images-'));
    const { png } = questionnaireImages(images);
    let fieldRequests = 0;
    const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, isolatedJob: true, key: randomUUID(),
      async fetch(target, init) {
        if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
        const body = String(init?.body);
        if (body.includes('Reply with exactly OEP-READY.')) return reply('OEP-READY');
        // The Gateway may help with uncertain fields; this synthetic model finds nothing, so a person must confirm them.
        if (body.includes('Read the requested fields from OCR text lines')) { fieldRequests++; return reply('{"fields":{}}'); }
        return assert.fail('Unexpected Gateway request from the OCR Workflow');
      } }, profile);
    try {
      const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
        { colleaguePreview: true });
      try {
        const page = await chromium(join(root, 'chromium'));
        try {
          const click = (query: string) => page.evaluate('document.querySelector(' + JSON.stringify(query) + ').click()');
          const field = (name: string) => '[data-workflow-field=' + JSON.stringify(name) + ']';
          const action = (name: string) => '[data-workflow-action=' + name + ']';
          const result = (state: string) => 'document.querySelector("[data-workflow-result=' + state + ']")';
          const target = (id: string) => '[data-feature-focus=' + JSON.stringify('workflow-' + id) + ']';
          const openWorkflow = async (id: string) => {
            await click('#open-capabilities');
            await click('#capability-workflows');
            await page.ready('document.querySelector(' + JSON.stringify(target(id)) + ')');
            await click(target(id));
            await page.ready('document.querySelector("[data-workflow-action=preview]")');
          };
          const closePanel = () => click('#panel-tabs [aria-selected=true] + .close-tab');
          await page.command('Page.navigate', { url: app.pairURL() });
          await page.ready("location.hash === '' && !document.querySelector('#open-capabilities').disabled");
          await click('#open-capabilities');
          await click('#capability-workflows');
          await click('#workflow-add summary');
          await page.ready('document.querySelector("#import-oep-samples").checkVisibility()');
          assert.equal(await page.evaluate('document.querySelector("#import-oep-samples").textContent'), 'OCR 範例');
          await click('#import-oep-samples');
          const id = questionnaireWorkflow.metadata.identity;

          for (const locale of ['zh-TW', 'en'] as const) {
            const text = (key: string) => catalogs[locale][key];
            if (locale === 'en') await selectLocale(page, 'en', '#menu-locale');
            await openWorkflow(id);
            // A sample is a draft: it needs the owner's preview and approval, and no assistant has it enabled.
            if (locale === 'zh-TW') await page.ready('document.querySelector("[data-workflow-state]")?.textContent === "草稿" && document.querySelector("[data-workflow-action=approve]").disabled');
            assert.equal(await page.evaluate(`document.querySelector('[data-workflow-action=preview]').textContent`), text('capabilities.workflow-preview'));
            await page.ready('document.querySelector(' + JSON.stringify(field('form')) + ')?.type === "file"');
            const { root: document } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
            const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: document.nodeId, selector: field('form') });
            await page.command('DOM.setFileInputFiles', { nodeId, files: [png] });
            await page.ready('document.querySelector(' + JSON.stringify(field('form')) + ').files.length === 1 && !document.querySelector(' +
              JSON.stringify(field('form')) + ').disabled');
            await click(action('preview'));
            await page.ready(result('awaiting-input') + ' && document.querySelector("[data-workflow-action=resume]")', 90_000);
            // The generated checkpoint form asks only about uncertain fields, prefilled with what OCR read.
            const form = await page.evaluate<{ legend: string; email: string; label: string; resume: string; names: string[] }>(`(() => {
              const email = document.querySelector(${JSON.stringify(field('email'))});
              const fieldset = email.closest('fieldset');
              return { legend: fieldset.querySelector('legend').textContent, email: email.value,
                label: email.closest('label')?.textContent ?? fieldset.textContent,
                resume: document.querySelector('[data-workflow-action=resume]').textContent,
                names: [...fieldset.querySelectorAll('[data-workflow-field]')].map(control => control.dataset.workflowField) };
            })()`);
            assert.equal(form.legend, '請確認辨識信心不足的欄位。 / Confirm the fields OCR was unsure about.');
            assert.match(form.email, /^alice\s*at\s*example\.test$/i);
            assert.match(form.label, /電子郵件 \/ Email/);
            assert.equal(form.resume, text('capabilities.workflow-resume'));
            assert.ok(!form.names.includes('respondent'), 'A confidently read field is not asked again: ' + form.names.join(','));
            assert.match(await page.evaluate<string>(`document.querySelector(${JSON.stringify(field('email'))}).closest('fieldset').textContent`),
              /信心 48%.*confidence 48%/s);
            await page.evaluate(`(() => {
              const email = document.querySelector(${JSON.stringify(field('email'))});
              email.value = 'alice@example.test';
              email.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
            await click(action('resume'));
            await page.ready(result('succeeded') + ' && !document.querySelector("[data-workflow-action=approve]").disabled', 90_000);
            const output = JSON.parse(await page.evaluate<string>('document.querySelector("[data-workflow-output]").textContent'));
            assert.equal(output.values.email, 'alice@example.test');
            assert.equal(output.values.respondent, 'Alice Example');
            assert.deepEqual([output.file.name, output.file.bytes > 0], ['questionnaire.csv', true]);
            await closePanel();
          }
          assert.ok(fieldRequests >= 2, 'The Gateway was asked about the uncertain fields');

          // Install review of a Workflow that operates intranet pages lists its allowlist.
          const site = 'http://127.0.0.1:41999';
          const web = {
            kind: 'workflow', metadata: { identity: 'oep/synthetic-intranet-review@1.0.0', title: 'Synthetic intranet review' },
            description: 'Read a synthetic intranet table.', web: { origins: [site, 'https://intranet.example.test'] }, parameters: [],
            steps: [{ capability: targets.web, inputs: { actions: { source: 'fixed', value: [{ do: 'open', url: site + '/orders' },
              { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'orders' }] } } }],
          };
          const definitionFile = join(images, 'synthetic-intranet-review.json');
          writeFileSync(definitionFile, JSON.stringify(web));
          await putBrowserFile(page, '#workflow-file', definitionFile);
          await page.ready('document.querySelector(' + JSON.stringify(target(web.metadata.identity)) + ')');
          for (const locale of ['en', 'zh-TW'] as const) {
            if (locale === 'zh-TW') await selectLocale(page, 'zh-TW', '#menu-locale');
            await openWorkflow(web.metadata.identity);
            await page.ready('!document.querySelector("[data-workflow-web]").hidden');
            const review = await page.evaluate<{ title: string; origins: string[]; text: string }>(`(() => {
              const section = document.querySelector('[data-workflow-web]');
              return { title: section.querySelector('h3').textContent, text: section.textContent,
                origins: [...section.querySelectorAll('[data-workflow-web-origins] code')].map(code => code.textContent) };
            })()`);
            assert.equal(review.title, catalogs[locale]['capabilities.workflow-web-title']);
            assert.deepEqual(review.origins, [site + '', 'https://intranet.example.test:443']);
            assert.ok(review.text.includes(catalogs[locale]['capabilities.workflow-web-http']));
            assert.ok(review.text.includes(catalogs[locale]['capabilities.workflow-web-note']));
            await closePanel();
          }
          // A Workflow without website steps shows no allowlist.
          await openWorkflow(id);
          assert.equal(await page.evaluate('document.querySelector("[data-workflow-web]").hidden'), true);
        } finally { await page.close(); }
      } finally { await app.close(); }
    } finally { await runtime.stop(); }
  });
