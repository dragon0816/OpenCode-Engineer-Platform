// The SOP plan card in the workbench (docs/design/PROPOSAL_SOP_PLAN_THEN_BUILD.md), in Chromium with a synthetic model:
// the plan shows its steps grouped under the Workflow's three steps (as in the run log), values (the missing TWD rate as
// 待補) and question in both languages. The model claims "build directly" and tries to assemble in the same turn, but the
// owner never said so: OEP answers "waiting" and the card keeps 「照這個計畫建置」 (field report on 1.0.38). The owner edits
// it by reply and the first card says it was replaced; the button sends that sentence as the owner's message, OEP assembles
// and trials the draft, and the result card offers Run, which opens the draft's run panel.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { salesWorkbookTarget } from '../../apps/adapter/src/runs/workflow-sales-workbook.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { salesSopMapping } from '../fixtures/workflows/sales-sop.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker } from './web-api.ts';

const alias = 'synthetic-plan-card';
const crm = 'https://crm.synthetic.example';
// Six plan parts for the template's three Workflow steps; two leave template_step out and belong to the step of their capability.
const steps = [
  { text: '在 CRM 搜尋前先請你確認', capability: targets.checkpoint, template_step: 0 },
  { text: '開啟 CRM 訂單清單', capability: targets.web },
  { text: '依文件日期篩選訂單', capability: targets.web, template_step: 1 },
  { text: '讀取每一頁訂單', capability: targets.web, template_step: 1 },
  { text: '用對照表把 Owner 換成部門', capability: salesWorkbookTarget, template_step: 2 },
  { text: '產生 Owner × 月份 EUR 活頁簿', capability: salesWorkbookTarget },
];
const operations = [{ op: 'set', path: ['web', 'origins'], value: [crm] }];
const known = [{ name: 'date_from', value: '2026-07-01', source: 'sop' }, { name: 'date_to', value: '2027-06-30', source: 'sop' },
  { name: 'usd', value: 0.92, source: 'sop' }];

function toolJson(text: string): Record<string, unknown> {
  let value: unknown = text;
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth++) value = JSON.parse(value);
  const inner = (value as { error?: { message?: unknown } }).error?.message;
  return typeof inner === 'string' && inner.trim().startsWith('{') ? toolJson(inner) : value as Record<string, unknown>;
}

test('the plan card shows the plan in both languages, follows edits by reply, builds on 「照這個計畫建置」 and offers Run',
  { timeout: 400_000 }, async () => {
    const root = mkdtempSync(join(dataDirectory(), 'plan-card-'));
    const audit = join(root, 'run');
    mkdirSync(audit, { recursive: true });
    let build = '';
    let failure: unknown;
    const retry = Promise.withResolvers<void>();
    const synthetic: typeof fetch = async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      const body = String(init?.body);
      if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      try {
        const { model, messages } = JSON.parse(body) as WireRequest;
        const lastUser = messages.findLastIndex(message => message.role === 'user');
        const prompt = JSON.stringify(messages[lastUser].content);
        const results = messages.slice(lastUser + 1).filter(message => message.role === 'tool').map(message => String(message.content));
        const call = (name: string, args: object) => completion(model, toolCall(0, randomUUID(), name, args), 'tool_calls');
        const done = (text: string) => completion(model, [{ role: 'assistant', content: text }], 'stop');
        if (prompt.includes('CARD-PLAN')) {
          // The model wrongly claims the owner asked to build directly and assembles at once; OEP makes the plan wait.
          if (results.length === 1) { build = String(toolJson(results[0]).build); return call('oep_build_assemble', { build }); }
          if (results.length === 2) {
            const waiting = toolJson(results[1]);
            assert.deepEqual([waiting.stage, waiting.result], ['plan', 'waiting'], JSON.stringify(waiting));
            return done('計畫如上。TWD 匯率要用多少？');
          }
          return call('oep_build_plan', { name: 'sales-oi-card', title: 'Sales OI 報表', template: 'sales-orders', steps, operations,
            parameters: known, questions: ['SOP 沒寫 TWD 匯率，要用多少？'], build_directly: true });
        }
        if (prompt.includes('CARD-EDIT')) {
          if (results.length) return done('已更新計畫。');
          return call('oep_build_plan', { build, title: 'Sales OI 報表', template: 'sales-orders', steps,
            parameters: [...known, { name: 'twd', value: 0.029, source: 'owner' }] });
        }
        if (prompt.includes('照這個計畫建置')) {
          if (!results.length) return call('oep_build_assemble', { build, operations: [{ op: 'remove_step', step: 1 }] });
          if (results.length === 1) {
            const failed = toolJson(results[0]);
            assert.deepEqual([failed.stage, failed.result], ['check', 'fail']);
            await retry.promise;
            return call('oep_build_assemble', { build, operations: [] });
          }
          const built = toolJson(results[1]);
          assert.deepEqual([built.stage, built.result], ['done', 'pass']);
          return done('試跑通過，可以按「執行」。');
        }
        return done('OK');
      } catch (error) {
        failure ??= error;
        throw error;
      }
    };
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic, isolatedJob: true },
      join(root, 'profile'));
    try {
      const web = await startAdapter(root, runtime, () => {}, true);
      try {
        const page = await chromium(join(root, 'br'));
        try {
          await page.command('Page.navigate', { url: web.pairURL() });
          await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''", 60_000);
          await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 890, deviceScaleFactor: 1, mobile: false });
          await selectLocale(page, 'zh-TW');
          const active = "document.querySelector('[aria-current=true][data-session]')?.dataset.session";
          await page.evaluate("document.querySelector('#new-session').click()");
          await page.ready(`${active} && !document.querySelector('#pick').disabled`);
          const session = await page.evaluate<string>(active);
          await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
          const idle = "!document.querySelector('#send').disabled";
          const submit = async (text: string) => {
            await page.ready(idle, 60_000);
            await page.evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(text)};
              document.querySelector('#composer').requestSubmit();`);
          };
          // The owner attaches the mapping (pasted like any file) and sends the SOP request.
          await page.evaluate(`(() => {
            const bytes = Uint8Array.from(atob(${JSON.stringify(Buffer.from(salesSopMapping()).toString('base64'))}), char => char.charCodeAt(0));
            const clipboardData = new DataTransfer();
            clipboardData.items.add(new File([bytes], 'owner-map.xlsx',
              { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
            const prompt = document.querySelector('#prompt');
            prompt.focus();
            prompt.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
          })()`);
          await page.ready("document.querySelector('#composer-attachment-chips li')");
          await submit('CARD-PLAN 請依附件的 SOP 建立 Workflow，會計年度 2026，輸出到 C:/Reports');
          const card = '.build-plan-card[data-current=true]';
          await page.ready(`document.querySelector('${card} [data-build-plan-action=build]')`, 90_000);
          await page.ready(idle, 60_000);
          assert.equal(failure, undefined);
          const read = (selector: string) => page.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
          assert.equal(await read(`${card} [data-build-plan-action=build]`), '照這個計畫建置');
          assert.doesNotMatch(await read(card), /依你的指示直接建置/, 'the owner never asked to build directly');
          assert.equal(await page.evaluate<number>("document.querySelectorAll('.build-result-card').length"), 0, 'nothing was built');
          assert.equal(await read(`${card} [data-parameter=twd] .build-plan-missing`), '待補');
          assert.equal(await read(`${card} [data-parameter=mapping] .build-plan-value`), 'owner-map.xlsx');
          assert.equal(await read(`${card} [data-parameter=mapping] .build-plan-name`), '負責人與部門對照表（.xlsx） (mapping)');
          assert.match(await read(`${card} .build-plan-questions`), /TWD 匯率/);
          // The card shows the Workflow's three steps, numbered as in the run log, with the six plan parts under them.
          assert.deepEqual(await page.evaluate<string[]>(`[...document.querySelectorAll('${card} .build-plan-steps > li')]
            .map(item => item.firstElementChild.textContent + ' · ' + item.children[1].textContent)`),
          ['步驟 1 · 搜尋 CRM 前確認', '步驟 2 · 搜尋 CRM 銷售訂單並讀取每一頁', '步驟 3 · 對應負責人部門並寫出 EUR 活頁簿']);
          assert.deepEqual(await page.evaluate<number[]>(`[...document.querySelectorAll('${card} .build-plan-steps > li')]
            .map(item => item.querySelectorAll('.build-plan-parts li').length)`), [1, 3, 2]);
          assert.match(await read(card), /有 3 個步驟，編號與執行紀錄相同/);
          assert.match(await read(`${card} .build-plan-hint`), /直接回覆/);
          await selectLocale(page, 'en');
          assert.equal(await read(`${card} [data-build-plan-action=build]`), 'Build from this plan');
          assert.equal(await read(`${card} [data-parameter=twd] .build-plan-missing`), 'To be provided');
          assert.equal(await read(`${card} .build-plan-steps > li:nth-child(2) > span`), 'Search the CRM sales orders and read every page');
          assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, 'no horizontal scroll at 390 px');
          await selectLocale(page, 'zh-TW');

          // Edit by reply: a new plan revision; the first card is replaced and loses its button.
          await submit('CARD-EDIT TWD 用 0.029');
          await page.ready(`document.querySelectorAll('.build-plan-card').length === 2 &&
            document.querySelector('${card} [data-parameter=twd] .build-plan-value')?.textContent === '0.029'`, 90_000);
          assert.equal(await read('.build-plan-card[data-current=false] .build-plan-actions'), '已由較新的計畫取代。');
          assert.equal(await page.evaluate("document.querySelectorAll('[data-build-plan-action=build]').length"), 1);

          // The button sends the sentence as the owner's message; OEP assembles and trials, and the result offers Run.
          await page.ready(idle, 60_000);
          await page.evaluate(`document.querySelector('${card} [data-build-plan-action=build]').click()`);
          const pass = '.build-result-card[data-build-result=pass]';
          const lines = () => page.evaluate<string[]>("[...document.querySelectorAll('.workflow-conclusion')].map(line => line.innerText)");
          await page.ready("document.querySelector('.workflow-conclusion')", 90_000);
          assert.equal((await lines())[0], '第 1 輪 · 靜態檢查 · 失敗 · 第 2 個步驟未通過驗證');
          assert.equal((await lines()).length, 1, 'the first conclusion is visible while the model waits to repair it');
          retry.resolve();
          await page.ready(`document.querySelector('${pass} [data-build-plan-action=run]') &&
            document.querySelector('.workflow-conclusion[data-workflow-final]')`, 120_000);
          assert.equal(failure, undefined);
          assert.ok((await page.evaluate<string[]>("[...document.querySelectorAll('.message.user')].map(item => item.textContent)"))
            .some(text => text.includes('照這個計畫建置')), 'the button sent the sentence as the owner message');
          assert.equal(await read(`${card} .build-plan-actions`), '已依這個計畫建置。');
          assert.match(await read(pass), /試跑通過[\s\S]*既有報表/);
          const conclusions = await lines();
          assert.equal(conclusions.length, 3);
          assert.match(conclusions[1], /^第 2 輪 · 組裝、檢查與試跑 · 通過/);
          assert.match(conclusions[2], /^結論：工作流程草稿已通過檢查及試跑/);
          // Mark the old document: Page.reload returns before it unloads, so a check could still pass on the old page.
          await page.evaluate('window.__beforeReload = true');
          await page.command('Page.reload');
          // The transcript can render again right after the reload, so wait for the exact lines instead of reading once.
          await page.ready(`!window.__beforeReload && JSON.stringify([...document.querySelectorAll('.workflow-conclusion')].map(line => line.innerText)) ===
            ${JSON.stringify(JSON.stringify(conclusions))}`, 60_000).catch(async (error) => {
            throw new Error(error.message + ' · ' + JSON.stringify(await lines()));
          });
          assert.deepEqual(await lines(), conclusions);
          await selectLocale(page, 'en');
          assert.deepEqual((await lines()).map(line => line.split(' · ')[0]), ['Round 1', 'Round 2',
            'Conclusion — The Workflow draft passed the check and trial. You can review the draft.']);
          await selectLocale(page, 'zh-TW');
          // A wide screenshot of the cards stays in the test data folder for review.
          await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1500, deviceScaleFactor: 1, mobile: false });
          await page.evaluate(`document.querySelector('${card}').scrollIntoView({ block: 'start' })`);
          const shot = await page.command('Page.captureScreenshot', { format: 'png' }) as { data: string };
          writeFileSync(join(root, 'plan-card.png'), Buffer.from(shot.data, 'base64'));
          await page.evaluate("document.querySelector('[data-build-plan-action=run]').click()");
          await page.ready("document.querySelector('.workflow-preview')", 30_000);
          assert.equal(await page.evaluate("document.querySelector('#error').innerText"), '');
        } finally { retry.resolve(); await page.close(); }
      } finally { await web.close(); }
    } finally {
      assert.equal((await runtime.stop()).orphans, 0);
    }
  });
