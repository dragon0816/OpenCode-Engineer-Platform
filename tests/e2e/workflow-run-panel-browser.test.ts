import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { putBrowserFile } from './capabilities-browser.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// A synthetic Workflow with the shape of the owner's weekly report (field report on 1.0.59): a connector profile setting,
// an optional week whose help documents the current-week default, a repository URL and a preview-only switch.
const workflow = (id: string) => ({
  kind: 'workflow', metadata: { identity: id, title: 'Synthetic weekly shape' }, description: 'Synthetic weekly report shape.',
  parameters: [
    { name: 'profile', label: '連接設定 / Connector profile', kind: 'text', scope: 'static', required: true, min_length: 1 },
    { name: 'week', label: '報告週次（YYYY_WW）/ Report week', kind: 'text', required: false, min_length: 1,
      description: 'Defaults to the current week when left empty.' },
    { name: 'github_repo', label: 'GitHub 儲存庫 / GitHub repository', kind: 'text', required: true, min_length: 1 },
    { name: 'dry_run', label: '執行方式 / Execution mode', kind: 'boolean', default: true,
      true_label: '只試跑 / Preview only', false_label: '執行 / Apply' },
  ],
  steps: [{ capability: targets.value, inputs: { value: { source: 'run', path: ['github_repo'] } } }],
});
const repository = 'https://github.com/sample/repository';

test('paired Chromium runs an installed Workflow from Run and View with a default grant, remembered values and an empty week', async t => {
  const root = mkdtempSync(join(dataDirectory(), 'workflow-run-panel-'));
  const alias = 'synthetic-run-panel';
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const runtime = await startRuntime(root, {
    url: 'http://example.invalid/v1', alias, key: randomUUID(), isolatedJob: true,
    fetch: async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      if (String(init?.body).includes('Reply with exactly OEP-READY.')) {
        return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      }
      assert.fail('The Workflow panel does not require a model request');
    },
  }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false);
    try {
      // A second Gateway assistant: an installed Workflow is not tied to the assistant that installed or drafted it.
      const api = await webAPI(app.pairURL());
      const { revision } = await (await api.get('/api/agents')).json();
      const created = await api.post('/api/agents', { revision, name: 'Synthetic reviewer' });
      assert.equal(created.status, 201);
      const reviewer = (await created.json()).agent.id as string;
      // The Workflows a form listed only qualify a Workflow choice sent with them.
      const listedOnly = await api.post('/api/agents', { revision: (await (await api.get('/api/agents')).json()).revision,
        name: 'Synthetic listed only', workflowsShown: [] });
      assert.equal(listedOnly.status, 400);
      const page = await chromium(join(root, 'chromium'));
      const js = JSON.stringify;
      const click = (selector: string) => page.evaluate('document.querySelector(' + js(selector) + ').click()');
      const value = <T>(expression: string) => page.evaluate<T>(expression);
      const set = (selector: string, text: string, event = 'input') => page.evaluate(`{
        const element = document.querySelector(${js(selector)});
        element.value = ${js(text)};
        element.dispatchEvent(new Event(${js(event)}, { bubbles: true }));
      }`);
      const fits = () => value<boolean>('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
      const screenshot = async (name: string) => {
        const directory = join('docs', 'validation', 'workflow-run-panel');
        mkdirSync(directory, { recursive: true });
        await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(directory, name + '.png'), Buffer.from(data, 'base64'));
      };
      try {
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready("location.hash === '' && !document.querySelector('#open-capabilities').disabled");
        await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
        for (const locale of ['zh-TW', 'en'] as const) {
          await t.test(locale, async () => {
            const en = locale === 'en';
            const suffix = locale.toLowerCase();
            await selectLocale(page, locale);
            await click('#open-capabilities');
            await click('#capability-workflows');
            const id = 'synthetic/weekly-shape-' + suffix + '@1.0.0';
            const fixture = join(root, suffix + '.json');
            writeFileSync(fixture, JSON.stringify(workflow(id)));
            await putBrowserFile(page, '#workflow-file', fixture);
            const card = '[data-feature-focus="workflow-' + id + '"]';
            await page.ready('Boolean(document.querySelector(' + js(card) + '))');
            // A draft card keeps its single Review draft button.
            assert.equal(await value(`document.querySelector(${js(card)}).dataset.workflowCard ?? null`), null);
            assert.equal(await value(`document.querySelector(${js(card)}).textContent`), en ? 'Review draft' : '檢閱草稿');
            await click(card);
            const mark = async (name: string) => {
              const panelExpression = 'Array.from(document.querySelectorAll(".workflow-preview")).find(body => !body.dataset.testPanel && ' +
                'body.dataset.workflowLayout && body.closest("[role=tabpanel]")?.checkVisibility())';
              await page.ready('Boolean(' + panelExpression + ')');
              await page.evaluate(panelExpression + '.dataset.testPanel = ' + js(name));
              return '.workflow-preview[data-test-panel="' + name + '"] ';
            };
            const close = (panel: string) => page.evaluate(`{
              const tab = document.querySelector(${js(panel)}).closest('[role=tabpanel]');
              document.querySelector('[aria-controls="' + tab.id + '"]').parentElement.querySelector('.close-tab').click();
            }`);
            let panel = await mark(suffix + '-draft');
            const week = panel + '[data-workflow-field=week]';
            await page.ready('Boolean(document.querySelector(' + js(week) + '))');
            // The week documents its default, so it is optional.
            assert.equal(await value(`document.querySelector(${js(week)}).required`), false);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-field=github_repo]')}).required`), true);
            await set(panel + '[data-workflow-field=profile]', 'sample');
            await set(panel + '[data-workflow-field=github_repo]', repository);
            await click(panel + '[data-workflow-action=settings]');
            const status = panel + 'p[role=status]';
            await page.ready(`document.querySelector(${js(status)}).textContent.startsWith(${js(en ? 'Saved: ' : '已儲存：')})`);
            const saved = await value<string>(`document.querySelector(${js(status)}).textContent`);
            assert.match(saved, /Connector profile/);
            assert.match(saved, /GitHub repository/);
            // The saved fields are listed with the separator of the interface language.
            assert.match(saved, en ? /Connector profile, / : /Connector profile、/);
            // Run with the week left empty; the draft is installed by this owner run.
            await click(panel + '[data-workflow-action=run]');
            const result = panel + '[data-workflow-result]';
            await page.ready('["succeeded","failed","cancelled","timed-out","interrupted"].includes(document.querySelector(' +
              js(result) + ')?.dataset.workflowResult)', 40_000);
            assert.equal(await value(`document.querySelector(${js(result)}).dataset.workflowResult`), 'succeeded');
            await screenshot('run-empty-week-' + suffix);
            await close(panel);

            // An installed card offers Run and View, each with an accessible name.
            const run = '[data-workflow-card=run][data-feature-focus="workflow-' + id + '"]';
            await page.ready('Boolean(document.querySelector(' + js(run) + '))');
            const view = `document.querySelector(${js(run)}).parentElement.querySelector('[data-workflow-card=view]')`;
            assert.equal(await value(`document.querySelector(${js(run)}).textContent`), en ? 'Run' : '執行');
            assert.equal(await value(view + '.textContent'), en ? 'View' : '檢視');
            assert.equal(await value(`document.querySelector(${js(run)}).getAttribute('aria-label')`),
              (en ? 'Run ' : '執行 ') + 'Synthetic weekly shape');
            assert.equal(await value(view + ".getAttribute('aria-label')"), (en ? 'View ' : '檢視 ') + 'Synthetic weekly shape');
            await screenshot('cards-' + suffix);

            // View: description, steps, settings with Save settings, version and source, and a switch to Run.
            await page.evaluate(view + '.click()');
            panel = await mark(suffix + '-view');
            await page.ready(`document.querySelector(${js(panel)}).dataset.workflowLayout === 'view'`);
            assert.match(await value<string>(`document.querySelector(${js(panel + '[data-workflow-source]')}).textContent`),
              en ? /Version 1\.0\.0 · Source: Imported Workflow/ : /版本 1\.0\.0 · 來源：匯入的工作流程/);
            assert.equal(await value(`document.querySelectorAll(${js(panel + '[data-workflow-steps] li')}).length`), 1);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-action=settings]')}).checkVisibility()`), true);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-field=github_repo]')})?.checkVisibility() ?? false`), false);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-action=run]')}).checkVisibility()`), false);
            assert.equal(await value(`document.querySelector(${js(panel + '.capability-description')}).textContent`), 'Synthetic weekly report shape.');
            await screenshot('view-' + suffix);
            await click(panel + '[data-workflow-mode=run]');
            await page.ready(`document.querySelector(${js(panel)}).dataset.workflowLayout === 'run'`);
            await close(panel);

            // Run: remembered parameters first, then the assistant, the default grant and a prominent Run button.
            await click(run);
            panel = await mark(suffix + '-run');
            await page.ready(`document.querySelector(${js(panel)}).dataset.workflowLayout === 'run'`);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-field=github_repo]')}).value`), repository);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-field=week]')}).value`), '');
            const order = await value<string[]>(`Array.from(document.querySelector(${js(panel)}).children).filter(node => node.checkVisibility())
              .map(node => node.matches('fieldset.workflow-fields') ? 'input' : node.querySelector('[data-workflow-assistant]') ? 'assistant' :
                node.matches('.workflow-chat-permission') ? 'grant' : node.querySelector('[data-workflow-action=run]') ? 'run' :
                node.matches('[data-workflow-settings-disclosure]') ? 'settings' : '').filter(Boolean)`);
            assert.deepEqual(order, ['input', 'assistant', 'grant', 'run', 'settings']);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-action=run]')}).classList.contains('button-primary')`), true);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-settings-disclosure]')}).open`), false);
            const chooser = panel + '[data-workflow-assistant]';
            const grant = panel + '.workflow-chat-permission input[type=checkbox]';
            assert.equal(await value(`document.querySelector(${js(chooser)}).value`), 'main');
            assert.equal(await value(`document.querySelector(${js(grant)}).checked`), true);
            assert.match(await value<string>(`document.querySelector(${js(panel + '[data-workflow-default-grant]')}).textContent`),
              en ? /LLM Gateway can run every installed Workflow by default/ : /LLM Gateway 的智能體預設可執行所有已安裝的工作流程/);
            await screenshot('run-' + suffix);
            // Any assistant the owner selects has it and can run it; no assistant name is required.
            await set(chooser, reviewer, 'change');
            await page.ready(`document.querySelector(${js(grant)}).checked === true`);
            assert.doesNotMatch(await value<string>(`document.querySelector(${js(panel)}).textContent`), /ex4-rpn|需要.*才能使用|only be used by/);
            await click(panel + '[data-workflow-action=run]');
            await page.ready('["succeeded","failed","cancelled","timed-out","interrupted"].includes(document.querySelector(' +
              js(panel + '[data-workflow-result]') + ')?.dataset.workflowResult) && document.querySelectorAll(' +
              js(panel + 'ol li') + ').length >= 2', 40_000);
            assert.equal(await value(`document.querySelector(${js(panel + '[data-workflow-result]')}).dataset.workflowResult`), 'succeeded');
            // The owner can still turn it off for this assistant.
            await click(grant);
            await page.ready(`document.querySelector(${js(grant)}).checked === false && !document.querySelector(${js(grant)}).disabled`);
            assert.equal(await fits(), true);
            // The run panel also fits a phone-width window.
            await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
            assert.equal(await fits(), true);
            await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
            await close(panel);
          });
        }
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
