// The consent card for a Gateway assistant's request to use a path outside the project (owner decision 2026-12-10), in
// Chromium and in both languages: the card asks 「<agent> 要讀取 <path>，是否允許？」, Allow continues the turn and Deny
// tells the assistant. Set OEP_CAPTURE_AGENT_PATH_CARD=1 to save before and after screenshots to
// docs/validation/agent-path-card. Synthetic fixtures only: the requested paths do not exist and nothing is read there.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { readFileTool, writeFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { projectSessionTransport } from '../fixtures/project-session-runtime.ts';
import { chromium } from './chromium.ts';
import { assertUiText } from './forbidden-shell-text.ts';
import { webAPI } from './web-api.ts';

type Json = Record<string, any>;
const plan = 'C:\\OEP-Synthetic\\shared\\plan.txt';

test('the outside-path card allows or denies in both languages', { timeout: 300_000, skip: process.platform !== 'win32' }, async () => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'agent-path-card-'));
  const alias = 'synthetic-path-card';
  const toolTickets = new ToolTickets();
  const broker = await startBrokerMcp(toolTickets, await discoverRemoteMcp([], text => text));
  const told: string[] = [];
  const model = projectSessionTransport({ root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    toolTickets, redact: (text: string) => text,
    endpoint: { prewarm: async () => {}, request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime, join(root, 'transcript.json'), async (text, _tools, invoke) => {
    if (/已允許|Allowed/.test(text)) return text.includes('Allowed') ? 'Thanks, continuing with the plan.' : '謝謝，我繼續處理這份計畫。';
    if (/拒絕|refused/.test(text)) {
      told.push(text);
      return text.includes('refused') ? 'Understood, I will continue without it.' : '了解，我會在沒有這個檔案的情況下繼續。';
    }
    const result = await invoke(text.includes('update') || text.includes('更新') ? writeFileTool : readFileTool,
      text.includes('update') || text.includes('更新') ? { path: plan, content: 'Synthetic plan' } : { path: plan }) as Json;
    assert.equal(result.status, 'waiting-for-owner');
    return /[a-z]/.test(text.slice(0, 6)) ? 'I asked for permission; please answer on the card.' : '我已提出權限要求，請在卡片上回覆。';
  });
  const app = await startAdapter(root, model, () => {});
  const capture = process.env.OEP_CAPTURE_AGENT_PATH_CARD === '1';
  const shots = join('docs', 'validation', 'agent-path-card');
  const page = await chromium(join(root, 'chromium'));
  try {
    const api = await webAPI(app.pairURL());
    const json = async (response: Response, status = 200) => {
      const body = await response.json() as Json;
      assert.equal(response.status, status, JSON.stringify(body));
      return body;
    };
    const [name, ...cookie] = api.cookie.split('=');
    await page.command('Network.setCookie', { name, value: cookie.join('='), url: api.origin + '/', httpOnly: true });
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await page.command('Page.navigate', { url: api.origin + '/' });
    await page.ready("!document.querySelector('#new-session')?.disabled");
    const screenshot = async (file: string) => {
      if (!capture) return;
      // The latest message at the bottom, as the owner sees it after the page settles.
      await page.evaluate("document.querySelector('#messages').scrollTop = document.querySelector('#messages').scrollHeight");
      await new Promise(resolve => setTimeout(resolve, 400));
      mkdirSync(shots, { recursive: true });
      const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(join(shots, file + '.png'), Buffer.from(data, 'base64'));
    };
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

    for (const locale of ['zh-TW', 'en'] as const) {
      const en = locale === 'en';
      const { id: session } = await json(await api.post('/api/sessions', {}), 201);
      const route = '/api/sessions/' + session;
      const turn = async (text: string) => {
        const id = randomUUID();
        await json(await api.post(route + '/turns', { id, text, attachments: [], workbook: false }), 202);
        await until(async () => {
          const run = (await json(await api.get(route + '/state'))).runs.find((item: Json) => item.id === id);
          if (run?.state === 'failed') assert.fail(JSON.stringify(run));
          return run?.state === 'verified' || undefined;
        }, 30_000);
        return id;
      };
      const asked = await turn(en ? `Please read ${plan}` : `請讀取 ${plan}`);
      await page.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
      await page.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && !document.querySelector('#new-session')?.disabled`);
      await page.ready(`document.querySelector('[data-session="${session}"]') !== null`);
      await page.evaluate(`document.querySelector('[data-session="${session}"]').click()`);
      const card = `[data-agent-path-request="${asked}"]`;
      await page.ready(`document.querySelector('${card}') !== null`, 30_000);
      const question = en ? `wants to read ${plan}. Allow it?` : `要讀取 ${plan}，是否允許？`;
      const cardText = await page.evaluate<string>(`document.querySelector('${card}').innerText`);
      assert.ok(cardText.includes(question), `${locale}: ${cardText}`);
      assert.ok(cardText.startsWith(en ? 'Main assistant ' : '主智能體 '), cardText);
      assertUiText(cardText.replace(plan, ''), 'outside-path card ' + locale);
      const buttons = await page.evaluate<string[]>(`[...document.querySelectorAll('${card} button')].map(button => button.textContent)`);
      assert.deepEqual(buttons, en ? ['Allow', 'Deny'] : ['允許', '拒絕']);
      await screenshot(`${locale}-read-before`);
      // A language switch without reloading changes the whole card, the assistant's name included (review 2026-12-10).
      if (!en) {
        const live = (value: string) => page.evaluate(`import('/i18n.js').then(({ setLocale }) => setLocale(${JSON.stringify(value)}))`);
        await live('en');
        await page.ready(`document.querySelector('${card}').innerText.startsWith('Main assistant wants to read')`, 10_000);
        await live('zh-TW');
        await page.ready(`document.querySelector('${card}').innerText.startsWith('主智能體 要讀取')`, 10_000);
      }

      // Allow: the turn that carries the answer runs and the card shows it.
      await press(`${card} button:first-of-type`);
      await page.ready(`document.querySelector('${card}')?.dataset.decision === 'allowed'`, 30_000);
      await page.ready(`document.querySelector('#messages').innerText.includes(${JSON.stringify(en ? 'continuing with the plan' : '我繼續處理這份計畫')})`, 30_000);
      assert.ok((await page.evaluate<string>(`document.querySelector('${card}').innerText`)).includes(en ? 'Allowed for this conversation.' : '已允許，這段對話內有效。'));
      assert.equal(await page.evaluate<number>(`document.querySelectorAll('${card} button').length`), 0);
      await screenshot(`${locale}-read-after-allow`);

      // Deny: a write asks its own card (a read grant does not cover it); Deny tells the assistant.
      const write = await turn(en ? `Please update ${plan}` : `請更新 ${plan}`);
      const writeCard = `[data-agent-path-request="${write}"]`;
      await page.ready(`document.querySelector('${writeCard}') !== null`, 30_000);
      assert.ok((await page.evaluate<string>(`document.querySelector('${writeCard}').innerText`))
        .includes(en ? `wants to write ${plan}. Allow it?` : `要寫入 ${plan}，是否允許？`));
      await screenshot(`${locale}-write-before`);
      await press(`${writeCard} button:last-of-type`);
      await page.ready(`document.querySelector('${writeCard}')?.dataset.decision === 'denied'`, 30_000);
      await page.ready(`document.querySelector('#messages').innerText.includes(${JSON.stringify(en ? 'continue without it' : '沒有這個檔案的情況下繼續')})`, 30_000);
      assert.ok((await page.evaluate<string>(`document.querySelector('${writeCard}').innerText`))
        .includes(en ? 'Denied. The assistant continues without this path.' : '已拒絕，助理會在沒有這個位置的情況下繼續。'));
      assert.ok(told.at(-1)!.includes(plan));
      await screenshot(`${locale}-write-after-deny`);
    }
  } finally {
    try { await page.close(); await app.close(); await broker.close(); toolTickets.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});
